using System.Diagnostics;
using System.Text.Json;
using LedgerStream.Core.Abstractions;
using LedgerStream.Core.Contracts;
using LedgerStream.Core.Entities;
using LedgerStream.Infrastructure.Persistence;
using LedgerStream.Infrastructure.Security;
using Microsoft.EntityFrameworkCore;

namespace LedgerStream.Infrastructure.Services;

public sealed class LedgerService(
    LedgerDbContext dbContext,
    IChaosController chaosController) : ILedgerService
{
    private const string OpeningAccountCode = "SYSTEM:OPENING";

    public async Task<Account> CreateAccountAsync(
        string code,
        string name,
        string currency,
        long initialBalanceMinorUnits,
        bool allowNegativeBalance = false,
        CancellationToken cancellationToken = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(code);
        ArgumentException.ThrowIfNullOrWhiteSpace(name);
        ArgumentException.ThrowIfNullOrWhiteSpace(currency);

        string normalizedCurrency = currency.Trim().ToUpperInvariant();
        if (normalizedCurrency.Length != 3)
        {
            throw new ArgumentException("Currency must be a 3-letter ISO code.", nameof(currency));
        }

        if (initialBalanceMinorUnits < 0 && !allowNegativeBalance)
        {
            throw new ArgumentOutOfRangeException(
                nameof(initialBalanceMinorUnits),
                "Initial balance cannot be negative unless allowNegativeBalance is true.");
        }

        await using var transaction = await dbContext.Database.BeginTransactionAsync(cancellationToken);

        var account = new Account
        {
            Code = code.Trim(),
            Name = name.Trim(),
            Currency = normalizedCurrency,
            Kind = AccountKind.Asset,
            BalanceMinorUnits = initialBalanceMinorUnits,
            AllowNegativeBalance = allowNegativeBalance,
            Version = 1
        };

        dbContext.Accounts.Add(account);

        if (initialBalanceMinorUnits > 0)
        {
            var openingAccount = await GetOrCreateOpeningAccountAsync(normalizedCurrency, cancellationToken);
            openingAccount.BalanceMinorUnits -= initialBalanceMinorUnits;
            openingAccount.Version += 1;

            var openingJournal = new JournalEntry
            {
                ReferenceId = $"OPENING:{account.Code}",
                IdempotencyKey = $"OPENING:{account.Id:D}",
                Description = $"Opening balance for {account.Code}",
                Entries =
                [
                    new LedgerEntry
                    {
                        AccountId = openingAccount.Id,
                        Direction = EntryDirection.Credit,
                        AmountMinorUnits = initialBalanceMinorUnits,
                        Currency = normalizedCurrency
                    },
                    new LedgerEntry
                    {
                        AccountId = account.Id,
                        Direction = EntryDirection.Debit,
                        AmountMinorUnits = initialBalanceMinorUnits,
                        Currency = normalizedCurrency
                    }
                ]
            };

            openingJournal.ValidateBalanced();
            dbContext.JournalEntries.Add(openingJournal);
        }

        await dbContext.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        return account;
    }

    public async Task<TransferResult> PostTransferAsync(
        TransferCommand command,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(command);

        var chaos = chaosController.GetState();
        if (chaos.InjectedLatencyMs > 0)
        {
            await Task.Delay(chaos.InjectedLatencyMs, cancellationToken);
        }

        if (chaos.SimulateDbTransientFailure)
        {
            throw new InvalidOperationException("Simulated database transient failure (chaos enabled).");
        }

        var validationError = ValidateCommand(command);
        if (validationError is not null)
        {
            return new TransferResult(TransferStatus.InvalidRequest, null, null, null, validationError);
        }

        string requestHash = CanonicalRequestHasher.ComputeTransferHashSpan(command);

        var existingIdempotency = await dbContext.IdempotencyRecords
            .AsNoTracking()
            .FirstOrDefaultAsync(r => r.Key == command.IdempotencyKey, cancellationToken);

        if (existingIdempotency is not null)
        {
            return ResolveExistingIdempotency(existingIdempotency, requestHash);
        }

        string normalizedCurrency = command.Currency.Trim().ToUpperInvariant();

        await using var transaction = await dbContext.Database.BeginTransactionAsync(cancellationToken);

        try
        {
            // Fetch accounts in deterministic Guid order to prevent deadlocks on concurrent opposing transfers.
            Guid firstId = command.SourceAccountId.CompareTo(command.DestinationAccountId) < 0
                ? command.SourceAccountId
                : command.DestinationAccountId;
            Guid secondId = firstId == command.SourceAccountId
                ? command.DestinationAccountId
                : command.SourceAccountId;

            var firstAccount = await dbContext.Accounts
                .FirstOrDefaultAsync(a => a.Id == firstId, cancellationToken);
            var secondAccount = await dbContext.Accounts
                .FirstOrDefaultAsync(a => a.Id == secondId, cancellationToken);

            var sourceAccount = firstAccount?.Id == command.SourceAccountId ? firstAccount : secondAccount;
            var destinationAccount = firstAccount?.Id == command.DestinationAccountId ? firstAccount : secondAccount;

            if (sourceAccount is null || destinationAccount is null)
            {
                await transaction.RollbackAsync(cancellationToken);
                return new TransferResult(
                    TransferStatus.AccountNotFound,
                    null,
                    null,
                    null,
                    "Source or destination account was not found.");
            }

            if (!string.Equals(sourceAccount.Currency, normalizedCurrency, StringComparison.OrdinalIgnoreCase) ||
                !string.Equals(destinationAccount.Currency, normalizedCurrency, StringComparison.OrdinalIgnoreCase))
            {
                await transaction.RollbackAsync(cancellationToken);
                return new TransferResult(
                    TransferStatus.CurrencyMismatch,
                    null,
                    sourceAccount.BalanceMinorUnits,
                    destinationAccount.BalanceMinorUnits,
                    "Account currency does not match transfer currency.");
            }

            if (!sourceAccount.AllowNegativeBalance && sourceAccount.BalanceMinorUnits < command.AmountMinorUnits)
            {
                await transaction.RollbackAsync(cancellationToken);
                return new TransferResult(
                    TransferStatus.InsufficientFunds,
                    null,
                    sourceAccount.BalanceMinorUnits,
                    destinationAccount.BalanceMinorUnits,
                    "Insufficient funds in source account.");
            }

            sourceAccount.BalanceMinorUnits -= command.AmountMinorUnits;
            sourceAccount.Version += 1;

            destinationAccount.BalanceMinorUnits += command.AmountMinorUnits;
            destinationAccount.Version += 1;

            var journalEntry = new JournalEntry
            {
                ReferenceId = command.ReferenceId,
                IdempotencyKey = command.IdempotencyKey,
                Description = command.Description,
                Entries =
                [
                    new LedgerEntry
                    {
                        AccountId = sourceAccount.Id,
                        Direction = EntryDirection.Credit,
                        AmountMinorUnits = command.AmountMinorUnits,
                        Currency = normalizedCurrency
                    },
                    new LedgerEntry
                    {
                        AccountId = destinationAccount.Id,
                        Direction = EntryDirection.Debit,
                        AmountMinorUnits = command.AmountMinorUnits,
                        Currency = normalizedCurrency
                    }
                ]
            };

            journalEntry.ValidateBalanced();
            dbContext.JournalEntries.Add(journalEntry);

            var outboxPayload = JsonSerializer.Serialize(new
            {
                JournalEntryId = journalEntry.Id,
                command.IdempotencyKey,
                command.SourceAccountId,
                command.DestinationAccountId,
                command.AmountMinorUnits,
                Currency = normalizedCurrency,
                command.ReferenceId,
                OccurredAtUtc = journalEntry.CreatedAtUtc
            });

            var outboxMessage = new OutboxMessage
            {
                EventType = "TransferPosted",
                AggregateId = journalEntry.Id.ToString("D"),
                Payload = outboxPayload,
                TraceParent = command.TraceParent ?? Activity.Current?.Id,
                Status = OutboxStatus.Pending
            };

            dbContext.OutboxMessages.Add(outboxMessage);

            var result = new TransferResult(
                TransferStatus.Completed,
                journalEntry.Id,
                sourceAccount.BalanceMinorUnits,
                destinationAccount.BalanceMinorUnits);

            var idempotencyRecord = new IdempotencyRecord
            {
                Key = command.IdempotencyKey,
                RequestHash = requestHash,
                Status = IdempotencyStatus.Completed,
                ResponsePayload = JsonSerializer.Serialize(result),
                HttpStatusCode = 200,
                CompletedAtUtc = DateTimeOffset.UtcNow
            };

            dbContext.IdempotencyRecords.Add(idempotencyRecord);

            await dbContext.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);

            return result;
        }
        catch (DbUpdateConcurrencyException)
        {
            await transaction.RollbackAsync(cancellationToken);
            dbContext.ChangeTracker.Clear();
            return new TransferResult(
                TransferStatus.Conflict,
                null,
                null,
                null,
                "Concurrent modification detected; please retry.");
        }
        catch (DbUpdateException)
        {
            await transaction.RollbackAsync(cancellationToken);
            dbContext.ChangeTracker.Clear();

            var raceRecord = await dbContext.IdempotencyRecords
                .AsNoTracking()
                .FirstOrDefaultAsync(r => r.Key == command.IdempotencyKey, cancellationToken);

            if (raceRecord is not null)
            {
                return ResolveExistingIdempotency(raceRecord, requestHash);
            }

            return new TransferResult(
                TransferStatus.Conflict,
                null,
                null,
                null,
                "Database conflict occurred while posting transfer.");
        }
    }

    public async Task<IReadOnlyList<Account>> GetAccountsAsync(CancellationToken cancellationToken = default)
    {
        return await dbContext.Accounts
            .AsNoTracking()
            .OrderBy(a => a.Code)
            .ToListAsync(cancellationToken);
    }

    public async Task<IReadOnlyList<JournalEntry>> GetRecentJournalsAsync(
        int limit = 25,
        CancellationToken cancellationToken = default)
    {
        int safeLimit = Math.Clamp(limit, 1, 500);
        return await dbContext.JournalEntries
            .AsNoTracking()
            .Include(j => j.Entries)
            .OrderByDescending(j => j.CreatedAtUtc)
            .Take(safeLimit)
            .ToListAsync(cancellationToken);
    }

    public async Task<ReconciliationReport> ReconcileAsync(CancellationToken cancellationToken = default)
    {
        var accounts = await dbContext.Accounts
            .AsNoTracking()
            .ToListAsync(cancellationToken);

        var allEntries = await dbContext.LedgerEntries
            .AsNoTracking()
            .ToListAsync(cancellationToken);

        int journalCount = await dbContext.JournalEntries
            .CountAsync(cancellationToken);

        var entriesByAccount = allEntries
            .GroupBy(e => e.AccountId)
            .ToDictionary(g => g.Key, g => g.ToList());

        long totalDebits = 0;
        long totalCredits = 0;

        foreach (var entry in allEntries)
        {
            if (entry.Direction == EntryDirection.Debit)
            {
                totalDebits += entry.AmountMinorUnits;
            }
            else if (entry.Direction == EntryDirection.Credit)
            {
                totalCredits += entry.AmountMinorUnits;
            }
        }

        var driftedAccounts = new List<AccountBalanceSnapshot>();

        foreach (var account in accounts)
        {
            long debits = 0;
            long credits = 0;

            if (entriesByAccount.TryGetValue(account.Id, out var accountEntries))
            {
                foreach (var entry in accountEntries)
                {
                    if (entry.Direction == EntryDirection.Debit)
                    {
                        debits += entry.AmountMinorUnits;
                    }
                    else if (entry.Direction == EntryDirection.Credit)
                    {
                        credits += entry.AmountMinorUnits;
                    }
                }
            }

            long computedSum = debits - credits;
            long drift = account.BalanceMinorUnits - computedSum;

            if (drift != 0)
            {
                driftedAccounts.Add(new AccountBalanceSnapshot(
                    account.Id,
                    account.Code,
                    account.Name,
                    account.Currency,
                    account.BalanceMinorUnits,
                    computedSum,
                    drift));
            }
        }

        long globalImbalance = totalDebits - totalCredits;
        long accountDriftSum = driftedAccounts.Sum(d => d.DriftMinorUnits);
        long netDrift = globalImbalance != 0 ? globalImbalance : accountDriftSum;
        bool isBalanced = globalImbalance == 0 && driftedAccounts.Count == 0;

        return new ReconciliationReport(
            GeneratedAtUtc: DateTimeOffset.UtcNow,
            AccountsChecked: accounts.Count,
            JournalEntriesChecked: journalCount,
            TotalDebitsMinorUnits: totalDebits,
            TotalCreditsMinorUnits: totalCredits,
            NetLedgerDriftMinorUnits: netDrift,
            IsBalanced: isBalanced,
            DriftedAccounts: driftedAccounts);
    }

    private async Task<Account> GetOrCreateOpeningAccountAsync(
        string currency,
        CancellationToken cancellationToken)
    {
        var primary = await dbContext.Accounts
            .FirstOrDefaultAsync(a => a.Code == OpeningAccountCode, cancellationToken);

        if (primary is not null)
        {
            if (string.Equals(primary.Currency, currency, StringComparison.OrdinalIgnoreCase))
            {
                return primary;
            }

            string currencyCode = $"{OpeningAccountCode}:{currency}";
            var perCurrency = await dbContext.Accounts
                .FirstOrDefaultAsync(a => a.Code == currencyCode, cancellationToken);

            if (perCurrency is not null)
            {
                return perCurrency;
            }

            var createdPerCurrency = new Account
            {
                Code = currencyCode,
                Name = $"System Opening Equity ({currency})",
                Currency = currency,
                Kind = AccountKind.Equity,
                BalanceMinorUnits = 0,
                AllowNegativeBalance = true,
                Version = 1
            };
            dbContext.Accounts.Add(createdPerCurrency);
            return createdPerCurrency;
        }

        var createdPrimary = new Account
        {
            Code = OpeningAccountCode,
            Name = "System Opening Equity",
            Currency = currency,
            Kind = AccountKind.Equity,
            BalanceMinorUnits = 0,
            AllowNegativeBalance = true,
            Version = 1
        };
        dbContext.Accounts.Add(createdPrimary);
        return createdPrimary;
    }

    private static string? ValidateCommand(TransferCommand command)
    {
        if (string.IsNullOrWhiteSpace(command.IdempotencyKey))
        {
            return "IdempotencyKey is required.";
        }
        if (command.SourceAccountId == Guid.Empty || command.DestinationAccountId == Guid.Empty)
        {
            return "SourceAccountId and DestinationAccountId must be non-empty.";
        }
        if (command.SourceAccountId == command.DestinationAccountId)
        {
            return "SourceAccountId and DestinationAccountId must be different.";
        }
        if (command.AmountMinorUnits <= 0)
        {
            return "AmountMinorUnits must be strictly positive.";
        }
        if (string.IsNullOrWhiteSpace(command.Currency) || command.Currency.Trim().Length != 3)
        {
            return "Currency must be a 3-letter ISO code.";
        }
        if (string.IsNullOrWhiteSpace(command.ReferenceId))
        {
            return "ReferenceId is required.";
        }
        return null;
    }

    private static TransferResult ResolveExistingIdempotency(
        IdempotencyRecord record,
        string requestHash)
    {
        if (!string.Equals(record.RequestHash, requestHash, StringComparison.Ordinal))
        {
            return new TransferResult(
                TransferStatus.IdempotencyKeyPayloadMismatch,
                null,
                null,
                null,
                "Idempotency key was already used with a different request payload.");
        }

        if (record.Status == IdempotencyStatus.Completed && !string.IsNullOrWhiteSpace(record.ResponsePayload))
        {
            var cached = JsonSerializer.Deserialize<TransferResult>(record.ResponsePayload);
            if (cached is not null)
            {
                return cached with { Status = TransferStatus.DuplicateReplayed };
            }
        }

        if (record.Status == IdempotencyStatus.Processing)
        {
            return new TransferResult(
                TransferStatus.Conflict,
                null,
                null,
                null,
                "A request with this idempotency key is currently processing.");
        }

        return new TransferResult(
            TransferStatus.DuplicateReplayed,
            null,
            null,
            null,
            "Duplicate request replayed.");
    }
}
