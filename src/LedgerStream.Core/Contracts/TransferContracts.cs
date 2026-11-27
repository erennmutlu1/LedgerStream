namespace LedgerStream.Core.Contracts;

public sealed class LedgerInvariantException(string message) : Exception(message);

public sealed record TransferCommand(
    string IdempotencyKey,
    Guid SourceAccountId,
    Guid DestinationAccountId,
    long AmountMinorUnits,
    string Currency,
    string ReferenceId,
    string Description,
    string? TraceParent = null);

public enum TransferStatus
{
    Completed = 1,
    DuplicateReplayed = 2,
    Conflict = 3,
    InsufficientFunds = 4,
    InvalidRequest = 5,
    IdempotencyKeyPayloadMismatch = 6,
    AccountNotFound = 7,
    CurrencyMismatch = 8
}

public sealed record TransferResult(
    TransferStatus Status,
    Guid? JournalEntryId,
    long? SourceBalanceMinorUnits,
    long? DestinationBalanceMinorUnits,
    string? ErrorMessage = null);

public sealed record AccountBalanceSnapshot(
    Guid AccountId,
    string Code,
    string Name,
    string Currency,
    long StoredBalanceMinorUnits,
    long ComputedLedgerSumMinorUnits,
    long DriftMinorUnits);

public sealed record ReconciliationReport(
    DateTimeOffset GeneratedAtUtc,
    int AccountsChecked,
    int JournalEntriesChecked,
    long TotalDebitsMinorUnits,
    long TotalCreditsMinorUnits,
    long NetLedgerDriftMinorUnits,
    bool IsBalanced,
    IReadOnlyList<AccountBalanceSnapshot> DriftedAccounts);

public sealed record ChaosState(
    bool SimulateKafkaOutage,
    int InjectedLatencyMs,
    bool SimulateDbTransientFailure);
