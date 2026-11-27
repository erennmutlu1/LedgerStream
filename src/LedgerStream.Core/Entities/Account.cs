namespace LedgerStream.Core.Entities;

public enum AccountKind
{
    Asset = 1,
    Liability = 2,
    Equity = 3,
    Revenue = 4,
    Expense = 5
}

public sealed class Account
{
    public Guid Id { get; init; } = Guid.NewGuid();
    public required string Code { get; init; }
    public required string Name { get; init; }
    public required string Currency { get; init; }
    public AccountKind Kind { get; init; } = AccountKind.Asset;
    public long BalanceMinorUnits { get; set; }
    public bool AllowNegativeBalance { get; init; }
    public long Version { get; set; }
    public DateTimeOffset CreatedAtUtc { get; init; } = DateTimeOffset.UtcNow;
}
