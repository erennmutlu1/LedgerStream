using LedgerStream.Core.Contracts;
using LedgerStream.Core.Entities;

namespace LedgerStream.Core.Abstractions;

public interface ILedgerService
{
    Task<TransferResult> PostTransferAsync(TransferCommand command, CancellationToken cancellationToken = default);
    Task<Account> CreateAccountAsync(string code, string name, string currency, long initialBalanceMinorUnits, bool allowNegativeBalance = false, CancellationToken cancellationToken = default);
    Task<IReadOnlyList<Account>> GetAccountsAsync(CancellationToken cancellationToken = default);
    Task<IReadOnlyList<JournalEntry>> GetRecentJournalsAsync(int limit = 25, CancellationToken cancellationToken = default);
    Task<ReconciliationReport> ReconcileAsync(CancellationToken cancellationToken = default);
}

public interface IOutboxPublisher
{
    Task PublishAsync(OutboxMessage message, CancellationToken cancellationToken = default);
}

public interface IOutboxDispatcher
{
    Task<int> DispatchPendingAsync(int batchSize = 50, CancellationToken cancellationToken = default);
    Task<int> ReplayDeadLettersAsync(int maxCount = 50, CancellationToken cancellationToken = default);
}

public interface IChaosController
{
    ChaosState GetState();
    ChaosState UpdateState(ChaosState newState);
}
