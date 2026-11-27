namespace LedgerStream.Core.Entities;

public enum EntryDirection
{
    Debit = 1,
    Credit = 2
}

public sealed class LedgerEntry
{
    public Guid Id { get; init; } = Guid.NewGuid();
    public Guid JournalEntryId { get; init; }
    public Guid AccountId { get; init; }
    public EntryDirection Direction { get; init; }
    public long AmountMinorUnits { get; init; }
    public required string Currency { get; init; }
    public DateTimeOffset CreatedAtUtc { get; init; } = DateTimeOffset.UtcNow;
}
