using LedgerStream.Core.Contracts;
using LedgerStream.Core.Entities;
using LedgerStream.Infrastructure.Chaos;
using LedgerStream.Infrastructure.Outbox;
using LedgerStream.Infrastructure.Persistence;
using LedgerStream.Infrastructure.Security;
using LedgerStream.Infrastructure.Services;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;

namespace LedgerStream.Tests;

public sealed class LedgerAdversarialTests
{
    private static async Task<(SqliteConnection Connection, LedgerDbContext Db, ChaosController Chaos, LedgerService Service)>
        CreateSqliteInMemoryHarnessAsync()
    {
        var connection = new SqliteConnection("DataSource=:memory:");
        await connection.OpenAsync();

        var options = new DbContextOptionsBuilder<LedgerDbContext>()
            .UseSqlite(connection)
            .Options;

        var db = new LedgerDbContext(options);
        await db.Database.EnsureCreatedAsync();

        var chaos = new ChaosController();
        var service = new LedgerService(db, chaos);
        return (connection, db, chaos, service);
    }

    [Fact]
    public async Task DuplicateIdempotencyKey_ReplaysWithoutDoubleDebit()
    {
        var (connection, db, _, service) = await CreateSqliteInMemoryHarnessAsync();
        await using var _ = connection;
        await using var __ = db;

        var source = await service.CreateAccountAsync("ACC-SRC", "Source", "USD", 10_000);
        var dest = await service.CreateAccountAsync("ACC-DST", "Dest", "USD", 1_000);

        var cmd = new TransferCommand(
            IdempotencyKey: "idem-dup-001",
            SourceAccountId: source.Id,
            DestinationAccountId: dest.Id,
            AmountMinorUnits: 2_500,
            Currency: "USD",
            ReferenceId: "REF-001",
            Description: "Initial transfer");

        var first = await service.PostTransferAsync(cmd);
        var second = await service.PostTransferAsync(cmd);

        Assert.Equal(TransferStatus.Completed, first.Status);
        Assert.Equal(TransferStatus.DuplicateReplayed, second.Status);
        Assert.Equal(first.JournalEntryId, second.JournalEntryId);

        var accounts = await service.GetAccountsAsync();
        Assert.Equal(7_500, accounts.Single(a => a.Id == source.Id).BalanceMinorUnits);
        Assert.Equal(3_500, accounts.Single(a => a.Id == dest.Id).BalanceMinorUnits);

        var report = await service.ReconcileAsync();
        Assert.True(report.IsBalanced);
        Assert.Equal(0, report.NetLedgerDriftMinorUnits);
    }

    [Fact]
    public async Task SameIdempotencyKey_DifferentPayload_ReturnsPayloadMismatch()
    {
        var (connection, db, _, service) = await CreateSqliteInMemoryHarnessAsync();
        await using var _ = connection;
        await using var __ = db;

        var source = await service.CreateAccountAsync("ACC-SRC", "Source", "USD", 10_000);
        var dest1 = await service.CreateAccountAsync("ACC-DST1", "Dest 1", "USD", 0);
        var dest2 = await service.CreateAccountAsync("ACC-DST2", "Dest 2", "USD", 0);

        var original = new TransferCommand(
            IdempotencyKey: "idem-mismatch-001",
            SourceAccountId: source.Id,
            DestinationAccountId: dest1.Id,
            AmountMinorUnits: 1_500,
            Currency: "USD",
            ReferenceId: "REF-100",
            Description: "Original");

        var firstResult = await service.PostTransferAsync(original);
        Assert.Equal(TransferStatus.Completed, firstResult.Status);

        var tamperedAmount = original with { AmountMinorUnits = 9_999 };
        var amountMismatch = await service.PostTransferAsync(tamperedAmount);
        Assert.Equal(TransferStatus.IdempotencyKeyPayloadMismatch, amountMismatch.Status);

        var tamperedDest = original with { DestinationAccountId = dest2.Id };
        var destMismatch = await service.PostTransferAsync(tamperedDest);
        Assert.Equal(TransferStatus.IdempotencyKeyPayloadMismatch, destMismatch.Status);

        var accounts = await service.GetAccountsAsync();
        Assert.Equal(8_500, accounts.Single(a => a.Id == source.Id).BalanceMinorUnits);
        Assert.Equal(1_500, accounts.Single(a => a.Id == dest1.Id).BalanceMinorUnits);
        Assert.Equal(0, accounts.Single(a => a.Id == dest2.Id).BalanceMinorUnits);
    }

    [Fact]
    public async Task ConcurrentTransfersOnSameAccount_PreserveExactBalanceAndZeroDrift()
    {
        string dbName = $"concurrent_{Guid.NewGuid():N}";
        string connString = $"Data Source={dbName};Mode=Memory;Cache=Shared";

        await using var anchorConnection = new SqliteConnection(connString);
        await anchorConnection.OpenAsync();

        var chaos = new ChaosController();
        var options = new DbContextOptionsBuilder<LedgerDbContext>()
            .UseSqlite(connString)
            .Options;

        Guid sourceId;
        Guid destId;

        await using (var setupDb = new LedgerDbContext(options))
        {
            await setupDb.Database.EnsureCreatedAsync();
            var setupService = new LedgerService(setupDb, chaos);
            var source = await setupService.CreateAccountAsync("ACC-CONC-SRC", "Concurrent Source", "USD", 100_000);
            var dest = await setupService.CreateAccountAsync("ACC-CONC-DST", "Concurrent Dest", "USD", 0);
            sourceId = source.Id;
            destId = dest.Id;
        }

        const int transferCount = 12;
        const long transferAmount = 500;

        var tasks = Enumerable.Range(0, transferCount).Select(async i =>
        {
            for (int attempt = 0; attempt < 25; attempt++)
            {
                await using var db = new LedgerDbContext(options);
                await db.Database.ExecuteSqlRawAsync("PRAGMA busy_timeout = 5000;");
                var svc = new LedgerService(db, chaos);

                var cmd = new TransferCommand(
                    IdempotencyKey: $"idem-conc-{i}",
                    SourceAccountId: sourceId,
                    DestinationAccountId: destId,
                    AmountMinorUnits: transferAmount,
                    Currency: "USD",
                    ReferenceId: $"REF-CONC-{i}",
                    Description: $"Concurrent transfer {i}");

                var result = await svc.PostTransferAsync(cmd);
                if (result.Status is TransferStatus.Completed or TransferStatus.DuplicateReplayed)
                {
                    return result;
                }

                await Task.Delay(10);
            }

            throw new InvalidOperationException($"Transfer {i} did not settle after retries.");
        });

        var results = await Task.WhenAll(tasks);
        Assert.All(results, r => Assert.True(
            r.Status is TransferStatus.Completed or TransferStatus.DuplicateReplayed));

        await using var verifyDb = new LedgerDbContext(options);
        var verifyService = new LedgerService(verifyDb, chaos);
        var accounts = await verifyService.GetAccountsAsync();

        long expectedSource = 100_000 - (transferCount * transferAmount);
        long expectedDest = transferCount * transferAmount;

        Assert.Equal(expectedSource, accounts.Single(a => a.Id == sourceId).BalanceMinorUnits);
        Assert.Equal(expectedDest, accounts.Single(a => a.Id == destId).BalanceMinorUnits);

        var report = await verifyService.ReconcileAsync();
        Assert.True(report.IsBalanced);
        Assert.Equal(0, report.NetLedgerDriftMinorUnits);
        Assert.Empty(report.DriftedAccounts);
    }

    [Fact]
    public async Task InsufficientFunds_RollsBackCleanly_WritesZeroJournalAndOutboxRows()
    {
        var (connection, db, _, service) = await CreateSqliteInMemoryHarnessAsync();
        await using var _ = connection;
        await using var __ = db;

        var source = await service.CreateAccountAsync("ACC-LOW", "Low Balance", "USD", 500);
        var dest = await service.CreateAccountAsync("ACC-RCV", "Receiver", "USD", 0);

        int journalsBefore = await db.JournalEntries.CountAsync();
        int outboxBefore = await db.OutboxMessages.CountAsync();
        int idemBefore = await db.IdempotencyRecords.CountAsync();

        var cmd = new TransferCommand(
            IdempotencyKey: "idem-nsf-001",
            SourceAccountId: source.Id,
            DestinationAccountId: dest.Id,
            AmountMinorUnits: 1_000,
            Currency: "USD",
            ReferenceId: "REF-NSF",
            Description: "Should fail");

        var result = await service.PostTransferAsync(cmd);

        Assert.Equal(TransferStatus.InsufficientFunds, result.Status);
        Assert.Equal(journalsBefore, await db.JournalEntries.CountAsync());
        Assert.Equal(outboxBefore, await db.OutboxMessages.CountAsync());
        Assert.Equal(idemBefore, await db.IdempotencyRecords.CountAsync());

        var accounts = await service.GetAccountsAsync();
        Assert.Equal(500, accounts.Single(a => a.Id == source.Id).BalanceMinorUnits);
        Assert.Equal(0, accounts.Single(a => a.Id == dest.Id).BalanceMinorUnits);
    }

    [Fact]
    public void UnbalancedJournalEntry_ValidateBalanced_ThrowsLedgerInvariantException()
    {
        var unbalanced = new JournalEntry
        {
            ReferenceId = "REF-BAD",
            IdempotencyKey = "idem-bad",
            Description = "Unbalanced",
            Entries =
            [
                new LedgerEntry
                {
                    AccountId = Guid.NewGuid(),
                    Direction = EntryDirection.Debit,
                    AmountMinorUnits = 1_000,
                    Currency = "USD"
                },
                new LedgerEntry
                {
                    AccountId = Guid.NewGuid(),
                    Direction = EntryDirection.Credit,
                    AmountMinorUnits = 900,
                    Currency = "USD"
                }
            ]
        };

        Assert.Throws<LedgerInvariantException>(() => unbalanced.ValidateBalanced());
    }

    [Fact]
    public async Task SimulatedKafkaOutage_DeadLettersAfterThreeRetries_AndReplaysWhenCleared()
    {
        var (connection, db, chaos, service) = await CreateSqliteInMemoryHarnessAsync();
        await using var _ = connection;
        await using var __ = db;

        var source = await service.CreateAccountAsync("ACC-OUT-SRC", "Source", "USD", 5_000);
        var dest = await service.CreateAccountAsync("ACC-OUT-DST", "Dest", "USD", 0);

        var result = await service.PostTransferAsync(new TransferCommand(
            IdempotencyKey: "idem-outbox-001",
            SourceAccountId: source.Id,
            DestinationAccountId: dest.Id,
            AmountMinorUnits: 1_200,
            Currency: "USD",
            ReferenceId: "REF-OUT-1",
            Description: "Outbox outage test"));

        Assert.Equal(TransferStatus.Completed, result.Status);

        var config = new EmptyConfiguration();
        using var publisher = new KafkaOutboxPublisher(chaos, config, NullLogger<KafkaOutboxPublisher>.Instance);
        var dispatcher = new OutboxDispatcher(db, publisher, NullLogger<OutboxDispatcher>.Instance);

        chaos.UpdateState(new ChaosState(SimulateKafkaOutage: true, InjectedLatencyMs: 0, SimulateDbTransientFailure: false));

        Assert.Equal(0, await dispatcher.DispatchPendingAsync());
        Assert.Equal(0, await dispatcher.DispatchPendingAsync());
        Assert.Equal(0, await dispatcher.DispatchPendingAsync());

        var deadMessage = await db.OutboxMessages.SingleAsync();
        Assert.Equal(OutboxStatus.DeadLettered, deadMessage.Status);
        Assert.Equal(3, deadMessage.RetryCount);
        Assert.NotNull(deadMessage.LastError);

        // Clear outage and replay
        chaos.UpdateState(new ChaosState(SimulateKafkaOutage: false, InjectedLatencyMs: 0, SimulateDbTransientFailure: false));

        int replayed = await dispatcher.ReplayDeadLettersAsync();
        Assert.Equal(1, replayed);

        var publishedMessage = await db.OutboxMessages.SingleAsync();
        Assert.Equal(OutboxStatus.Published, publishedMessage.Status);
        Assert.NotNull(publishedMessage.PublishedAtUtc);
        Assert.Null(publishedMessage.LastError);
    }

    [Fact]
    public void CanonicalRequestHasher_SpanAndNaive_ProduceIdenticalHashes()
    {
        var cmd = new TransferCommand(
            IdempotencyKey: "idem-hash-1",
            SourceAccountId: Guid.Parse("11111111-1111-1111-1111-111111111111"),
            DestinationAccountId: Guid.Parse("22222222-2222-2222-2222-222222222222"),
            AmountMinorUnits: 123456,
            Currency: "usd",
            ReferenceId: "INV-2026-001",
            Description: "Payment for invoice");

        string spanHash = CanonicalRequestHasher.ComputeTransferHashSpan(cmd);
        string naiveHash = CanonicalRequestHasher.ComputeTransferHashNaive(cmd);

        Assert.Equal(64, spanHash.Length);
        Assert.Equal(naiveHash, spanHash);
    }

    private sealed class EmptyConfiguration : IConfiguration
    {
        public string? this[string key] { get => null; set { } }
        public IEnumerable<IConfigurationSection> GetChildren() => [];
        public Microsoft.Extensions.Primitives.IChangeToken GetReloadToken() => throw new NotImplementedException();
        public IConfigurationSection GetSection(string key) => throw new NotImplementedException();
    }
}
