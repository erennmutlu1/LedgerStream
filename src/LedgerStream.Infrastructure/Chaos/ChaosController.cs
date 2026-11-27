using LedgerStream.Core.Abstractions;
using LedgerStream.Core.Contracts;

namespace LedgerStream.Infrastructure.Chaos;

public sealed class ChaosController : IChaosController
{
    private ChaosState _state = new(
        SimulateKafkaOutage: false,
        InjectedLatencyMs: 0,
        SimulateDbTransientFailure: false);

    public ChaosState GetState() => Volatile.Read(ref _state);

    public ChaosState UpdateState(ChaosState newState)
    {
        ArgumentNullException.ThrowIfNull(newState);
        Volatile.Write(ref _state, newState);
        return newState;
    }
}
