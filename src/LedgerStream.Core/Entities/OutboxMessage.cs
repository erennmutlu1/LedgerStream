namespace LedgerStream.Core.Entities;

public enum OutboxStatus
{
    Pending = 1,
    Published = 2,
    DeadLettered = 3
}

public sealed class OutboxMessage
{
    public Guid Id { get; init; } = Guid.NewGuid();
    public required string EventType { get; init; }
    public required string AggregateId { get; init; }
    public required string Payload { get; init; }
    public string? TraceParent { get; set; }
    public OutboxStatus Status { get; set; } = OutboxStatus.Pending;
    public int RetryCount { get; set; }
    public string? LastError { get; set; }
    public DateTimeOffset CreatedAtUtc { get; init; } = DateTimeOffset.UtcNow;
    public DateTimeOffset? PublishedAtUtc { get; set; }
}
