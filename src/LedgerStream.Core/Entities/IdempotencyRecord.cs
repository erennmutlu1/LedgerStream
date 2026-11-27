namespace LedgerStream.Core.Entities;

public enum IdempotencyStatus
{
    Processing = 1,
    Completed = 2,
    Failed = 3
}

public sealed class IdempotencyRecord
{
    public required string Key { get; init; }
    public required string RequestHash { get; set; }
    public IdempotencyStatus Status { get; set; } = IdempotencyStatus.Processing;
    public string? ResponsePayload { get; set; }
    public int? HttpStatusCode { get; set; }
    public DateTimeOffset CreatedAtUtc { get; init; } = DateTimeOffset.UtcNow;
    public DateTimeOffset? CompletedAtUtc { get; set; }
}
