using System.Diagnostics;
using LedgerStream.Core.Abstractions;

namespace LedgerStream.Worker;

/// <summary>
/// Polls the transactional outbox and dispatches pending domain events to Kafka.
/// </summary>
public sealed class OutboxBackgroundWorker(
    IServiceScopeFactory scopeFactory,
    ILogger<OutboxBackgroundWorker> logger) : BackgroundService
{
    internal static readonly ActivitySource ActivitySource = new("LedgerStream.Worker");
    private static readonly TimeSpan PollInterval = TimeSpan.FromSeconds(1);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        logger.LogInformation("OutboxBackgroundWorker started; polling every {PollIntervalMs}ms.", PollInterval.TotalMilliseconds);

        using var timer = new PeriodicTimer(PollInterval);

        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                await DispatchBatchAsync(stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
            catch (Exception ex)
            {
                logger.LogError(ex, "Unhandled error while dispatching outbox batch.");
            }

            try
            {
                if (!await timer.WaitForNextTickAsync(stoppingToken))
                {
                    break;
                }
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
        }

        logger.LogInformation("OutboxBackgroundWorker stopping gracefully.");
    }

    private async Task DispatchBatchAsync(CancellationToken cancellationToken)
    {
        using var activity = ActivitySource.StartActivity("outbox.poll_batch", ActivityKind.Internal);
        await using var scope = scopeFactory.CreateAsyncScope();
        var dispatcher = scope.ServiceProvider.GetRequiredService<IOutboxDispatcher>();

        int dispatched = await dispatcher.DispatchPendingAsync(batchSize: 50, cancellationToken);
        activity?.SetTag("outbox.dispatched_count", dispatched);

        if (dispatched > 0)
        {
            logger.LogInformation("Dispatched {DispatchedCount} outbox message(s).", dispatched);
        }
    }
}
