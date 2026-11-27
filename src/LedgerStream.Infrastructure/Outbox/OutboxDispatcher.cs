using LedgerStream.Core.Abstractions;
using LedgerStream.Core.Entities;
using LedgerStream.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;

namespace LedgerStream.Infrastructure.Outbox;

public sealed class OutboxDispatcher(
    LedgerDbContext dbContext,
    IOutboxPublisher publisher,
    ILogger<OutboxDispatcher> logger) : IOutboxDispatcher
{
    public const int MaxRetryAttempts = 3;

    public async Task<int> DispatchPendingAsync(int batchSize = 50, CancellationToken cancellationToken = default)
    {
        int safeBatchSize = Math.Clamp(batchSize, 1, 500);

        var pendingMessages = await dbContext.OutboxMessages
            .Where(m => m.Status == OutboxStatus.Pending)
            .OrderBy(m => m.CreatedAtUtc)
            .Take(safeBatchSize)
            .ToListAsync(cancellationToken);

        int publishedCount = 0;

        foreach (var message in pendingMessages)
        {
            try
            {
                await publisher.PublishAsync(message, cancellationToken);
                message.Status = OutboxStatus.Published;
                message.PublishedAtUtc = DateTimeOffset.UtcNow;
                message.LastError = null;
                publishedCount++;
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception ex)
            {
                message.RetryCount += 1;
                message.LastError = ex.Message;

                if (message.RetryCount >= MaxRetryAttempts)
                {
                    message.Status = OutboxStatus.DeadLettered;
                    logger.LogWarning(
                        ex,
                        "Outbox message {MessageId} exceeded {MaxRetries} retries and was dead-lettered.",
                        message.Id,
                        MaxRetryAttempts);
                }
                else
                {
                    logger.LogWarning(
                        ex,
                        "Failed to publish outbox message {MessageId} (attempt {RetryCount}/{MaxRetries}).",
                        message.Id,
                        message.RetryCount,
                        MaxRetryAttempts);
                }
            }
        }

        if (pendingMessages.Count > 0)
        {
            await dbContext.SaveChangesAsync(cancellationToken);
        }

        return publishedCount;
    }

    public async Task<int> ReplayDeadLettersAsync(int maxCount = 50, CancellationToken cancellationToken = default)
    {
        int safeMaxCount = Math.Clamp(maxCount, 1, 500);

        var deadLetters = await dbContext.OutboxMessages
            .Where(m => m.Status == OutboxStatus.DeadLettered)
            .OrderBy(m => m.CreatedAtUtc)
            .Take(safeMaxCount)
            .ToListAsync(cancellationToken);

        int replayedCount = 0;

        foreach (var message in deadLetters)
        {
            try
            {
                await publisher.PublishAsync(message, cancellationToken);
                message.Status = OutboxStatus.Published;
                message.PublishedAtUtc = DateTimeOffset.UtcNow;
                message.LastError = null;
                replayedCount++;
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception ex)
            {
                message.RetryCount += 1;
                message.LastError = ex.Message;
                logger.LogWarning(
                    ex,
                    "Failed to replay dead-letter outbox message {MessageId}.",
                    message.Id);
            }
        }

        if (deadLetters.Count > 0)
        {
            await dbContext.SaveChangesAsync(cancellationToken);
        }

        return replayedCount;
    }
}
