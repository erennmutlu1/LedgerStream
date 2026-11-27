using LedgerStream.Core.Contracts;

namespace LedgerStream.Core.Entities;

public sealed class JournalEntry
{
    public Guid Id { get; init; } = Guid.NewGuid();
    public required string ReferenceId { get; init; }
    public required string IdempotencyKey { get; init; }
    public required string Description { get; init; }
    public DateTimeOffset CreatedAtUtc { get; init; } = DateTimeOffset.UtcNow;
    public List<LedgerEntry> Entries { get; init; } = [];

    /// <summary>
    /// Enforces the double-entry bookkeeping invariant per currency:
    /// every line must be strictly positive and total debits must equal total credits.
    /// </summary>
    public void ValidateBalanced()
    {
        if (Entries.Count < 2)
        {
            throw new LedgerInvariantException("A journal entry requires at least one debit and one credit line.");
        }

        foreach (var entry in Entries)
        {
            if (entry.AmountMinorUnits <= 0)
            {
                throw new LedgerInvariantException($"Ledger entry amount must be positive; got {entry.AmountMinorUnits}.");
            }
            if (string.IsNullOrWhiteSpace(entry.Currency) || entry.Currency.Length != 3)
            {
                throw new LedgerInvariantException($"Invalid ISO currency code '{entry.Currency}'.");
            }
        }

        var currencyGroups = Entries.GroupBy(e => e.Currency, StringComparer.OrdinalIgnoreCase);
        foreach (var group in currencyGroups)
        {
            long debits = group.Where(e => e.Direction == EntryDirection.Debit).Sum(e => e.AmountMinorUnits);
            long credits = group.Where(e => e.Direction == EntryDirection.Credit).Sum(e => e.AmountMinorUnits);
            if (debits != credits)
            {
                throw new LedgerInvariantException(
                    $"Unbalanced journal entry for currency {group.Key}: debits ({debits}) != credits ({credits}).");
            }
        }
    }
}
