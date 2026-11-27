using System.Diagnostics;
using Grpc.Core;
using LedgerStream.Api.Grpc;
using LedgerStream.Core.Abstractions;
using LedgerStream.Core.Contracts;

namespace LedgerStream.Api.Services;

/// <summary>
/// gRPC gateway exposing double-entry ledger transfer and reconciliation operations.
/// </summary>
public sealed class LedgerGrpcService(ILedgerService ledgerService) : LedgerGateway.LedgerGatewayBase
{
    public override async Task<PostTransferResponse> PostTransfer(
        PostTransferRequest request,
        ServerCallContext context)
    {
        if (!Guid.TryParse(request.SourceAccountId, out var sourceId) ||
            !Guid.TryParse(request.DestinationAccountId, out var destinationId))
        {
            throw new RpcException(new Status(StatusCode.InvalidArgument, "Invalid source or destination account GUID."));
        }

        var command = new TransferCommand(
            IdempotencyKey: request.IdempotencyKey,
            SourceAccountId: sourceId,
            DestinationAccountId: destinationId,
            AmountMinorUnits: request.AmountMinorUnits,
            Currency: request.Currency,
            ReferenceId: request.ReferenceId,
            Description: request.Description,
            TraceParent: Activity.Current?.Id);

        var result = await ledgerService.PostTransferAsync(command, context.CancellationToken);

        return new PostTransferResponse
        {
            Status = result.Status.ToString(),
            JournalEntryId = result.JournalEntryId?.ToString() ?? string.Empty,
            SourceBalanceMinorUnits = result.SourceBalanceMinorUnits ?? 0,
            DestinationBalanceMinorUnits = result.DestinationBalanceMinorUnits ?? 0,
            ErrorMessage = result.ErrorMessage ?? string.Empty
        };
    }

    public override async Task<ReconcileResponse> Reconcile(
        ReconcileRequest request,
        ServerCallContext context)
    {
        var report = await ledgerService.ReconcileAsync(context.CancellationToken);

        var response = new ReconcileResponse
        {
            GeneratedAtUtc = report.GeneratedAtUtc.ToString("O"),
            AccountsChecked = report.AccountsChecked,
            JournalEntriesChecked = report.JournalEntriesChecked,
            TotalDebitsMinorUnits = report.TotalDebitsMinorUnits,
            TotalCreditsMinorUnits = report.TotalCreditsMinorUnits,
            NetLedgerDriftMinorUnits = report.NetLedgerDriftMinorUnits,
            IsBalanced = report.IsBalanced
        };

        foreach (var account in report.DriftedAccounts)
        {
            response.DriftedAccounts.Add(new AccountDrift
            {
                AccountId = account.AccountId.ToString(),
                Code = account.Code,
                Name = account.Name,
                Currency = account.Currency,
                StoredBalanceMinorUnits = account.StoredBalanceMinorUnits,
                ComputedLedgerSumMinorUnits = account.ComputedLedgerSumMinorUnits,
                DriftMinorUnits = account.DriftMinorUnits
            });
        }

        return response;
    }
}
