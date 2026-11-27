using System.Text;
using Confluent.Kafka;
using LedgerStream.Core.Abstractions;
using LedgerStream.Core.Entities;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;

namespace LedgerStream.Infrastructure.Outbox;

public sealed class KafkaOutboxPublisher(
    IChaosController chaosController,
    IConfiguration configuration,
    ILogger<KafkaOutboxPublisher> logger) : IOutboxPublisher, IDisposable
{
    private readonly string? _bootstrapServers = configuration["Kafka:BootstrapServers"];
    private readonly string _topic = configuration["Kafka:Topic"] ?? "ledger.events";
    private readonly Lock _producerLock = new();
    private IProducer<string, string>? _producer;

    public async Task PublishAsync(OutboxMessage message, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(message);

        if (chaosController.GetState().SimulateKafkaOutage)
        {
            throw new InvalidOperationException("Simulated Kafka outage (chaos enabled).");
        }

        if (string.IsNullOrWhiteSpace(_bootstrapServers))
        {
            logger.LogDebug(
                "Kafka:BootstrapServers not configured; skipping live publish for outbox message {MessageId} ({EventType}).",
                message.Id,
                message.EventType);
            return;
        }

        var producer = GetOrCreateProducer();
        var kafkaMessage = new Message<string, string>
        {
            Key = message.AggregateId,
            Value = message.Payload,
            Headers =
            [
                new Header("event-type", Encoding.UTF8.GetBytes(message.EventType))
            ]
        };

        if (!string.IsNullOrWhiteSpace(message.TraceParent))
        {
            kafkaMessage.Headers.Add("traceparent", Encoding.UTF8.GetBytes(message.TraceParent));
        }

        await producer.ProduceAsync(_topic, kafkaMessage, cancellationToken);
    }

    private IProducer<string, string> GetOrCreateProducer()
    {
        if (_producer is not null)
        {
            return _producer;
        }

        lock (_producerLock)
        {
            if (_producer is not null)
            {
                return _producer;
            }

            var config = new ProducerConfig
            {
                BootstrapServers = _bootstrapServers,
                Acks = Acks.All,
                EnableIdempotence = true,
                MessageTimeoutMs = 2000
            };
            _producer = new ProducerBuilder<string, string>(config).Build();
            return _producer;
        }
    }

    public void Dispose()
    {
        _producer?.Flush(TimeSpan.FromSeconds(2));
        _producer?.Dispose();
    }
}
