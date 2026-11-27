using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using LedgerStream.Core.Abstractions;
using LedgerStream.Core.Contracts;
using LedgerStream.Core.Entities;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace LedgerStream.Tests;

public sealed class LedgerApiFactory : WebApplicationFactory<Program>, IAsyncLifetime
{
    private readonly string _dbPath = Path.Combine(
        Path.GetTempPath(),
        $"ledgerstream-api-test-{Guid.NewGuid():N}.db");

    protected override void ConfigureWebHost(Microsoft.AspNetCore.Hosting.IWebHostBuilder builder)
    {
        builder.ConfigureAppConfiguration((_, config) =>
        {
            config.AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["ConnectionStrings:Sqlite"] = $"Data Source={_dbPath}",
                ["ConnectionStrings:Postgres"] = "",
                ["Kafka:BootstrapServers"] = "",
                ["Outbox:InlineDispatchInApi"] = "true"
            });
        });
    }

    public Task InitializeAsync() => Task.CompletedTask;

    public new async Task DisposeAsync()
    {
        await base.DisposeAsync();
        TryDeleteFile(_dbPath);
        TryDeleteFile($"{_dbPath}-wal");
        TryDeleteFile($"{_dbPath}-shm");
    }

    private static void TryDeleteFile(string path)
    {
        try
        {
            if (File.Exists(path))
            {
                File.Delete(path);
            }
        }
        catch
        {
            // Best-effort cleanup of temp SQLite file.
        }
    }
}

public sealed class ApiIntegrationTests(LedgerApiFactory factory) : IClassFixture<LedgerApiFactory>
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web)
    {
        Converters = { new JsonStringEnumConverter() }
    };

    private readonly HttpClient _client = factory.CreateClient();

    [Fact]
    public async Task GetAccounts_ReturnsSeededAccountsAndOpeningBalances()
    {
        await using var isolatedFactory = new LedgerApiFactory();
        using var client = isolatedFactory.CreateClient();
        var accounts = await client.GetFromJsonAsync<List<Account>>("/api/accounts", JsonOptions);
        Assert.NotNull(accounts);

        var byCode = accounts.ToDictionary(a => a.Code);

        Assert.True(byCode.ContainsKey("TREASURY-USD"));
        Assert.True(byCode.ContainsKey("ESCROW-USD"));
        Assert.True(byCode.ContainsKey("SETTLEMENT-USD"));
        Assert.True(byCode.ContainsKey("FEES-USD"));
        Assert.True(byCode.ContainsKey("SYSTEM:OPENING"));

        Assert.Equal(987_500_00, byCode["TREASURY-USD"].BalanceMinorUnits);
        Assert.Equal(550_00, byCode["ESCROW-USD"].BalanceMinorUnits);
        Assert.Equal(11_591_50, byCode["SETTLEMENT-USD"].BalanceMinorUnits);
        Assert.Equal(358_50, byCode["FEES-USD"].BalanceMinorUnits);
        Assert.Equal(-1_000_000_00, byCode["SYSTEM:OPENING"].BalanceMinorUnits);
    }

    [Fact]
    public async Task PostTransfer_ValidThenDuplicateThenMutatedAmount_Returns201Then200Then409()
    {
        var accounts = await _client.GetFromJsonAsync<List<Account>>("/api/accounts", JsonOptions);
        Assert.NotNull(accounts);

        var treasury = accounts.Single(a => a.Code == "TREASURY-USD");
        var settlement = accounts.Single(a => a.Code == "SETTLEMENT-USD");

        string idempotencyKey = $"api-idem-{Guid.NewGuid():N}";
        var request = new PostTransferHttpRequest(
            IdempotencyKey: idempotencyKey,
            SourceAccountId: treasury.Id,
            DestinationAccountId: settlement.Id,
            AmountMinorUnits: 2_500_00,
            Currency: "USD",
            ReferenceId: "API-TX-001",
            Description: "API integration transfer");

        var firstResponse = await _client.PostAsJsonAsync("/api/transfers", request);
        Assert.Equal(HttpStatusCode.Created, firstResponse.StatusCode);
        var firstResult = await firstResponse.Content.ReadFromJsonAsync<TransferResult>(JsonOptions);
        Assert.NotNull(firstResult);
        Assert.Equal(TransferStatus.Completed, firstResult.Status);
        Assert.NotNull(firstResult.JournalEntryId);

        var duplicateResponse = await _client.PostAsJsonAsync("/api/transfers", request);
        Assert.Equal(HttpStatusCode.OK, duplicateResponse.StatusCode);
        var duplicateResult = await duplicateResponse.Content.ReadFromJsonAsync<TransferResult>(JsonOptions);
        Assert.NotNull(duplicateResult);
        Assert.Equal(TransferStatus.DuplicateReplayed, duplicateResult.Status);
        Assert.Equal(firstResult.JournalEntryId, duplicateResult.JournalEntryId);

        var mutatedRequest = request with { AmountMinorUnits = 2_500_01 };
        var mutatedResponse = await _client.PostAsJsonAsync("/api/transfers", mutatedRequest);
        Assert.Equal(HttpStatusCode.Conflict, mutatedResponse.StatusCode);
        var mutatedResult = await mutatedResponse.Content.ReadFromJsonAsync<TransferResult>(JsonOptions);
        Assert.NotNull(mutatedResult);
        Assert.Equal(TransferStatus.IdempotencyKeyPayloadMismatch, mutatedResult.Status);
    }

    [Fact]
    public async Task PostTransfer_InsufficientFunds_Returns422()
    {
        var accounts = await _client.GetFromJsonAsync<List<Account>>("/api/accounts", JsonOptions);
        Assert.NotNull(accounts);

        var fees = accounts.Single(a => a.Code == "FEES-USD");
        var settlement = accounts.Single(a => a.Code == "SETTLEMENT-USD");

        var request = new PostTransferHttpRequest(
            IdempotencyKey: $"api-insuff-{Guid.NewGuid():N}",
            SourceAccountId: fees.Id,
            DestinationAccountId: settlement.Id,
            AmountMinorUnits: 999_999_99,
            Currency: "USD",
            ReferenceId: "API-INSUFF-001",
            Description: "Exceeds fees balance");

        var response = await _client.PostAsJsonAsync("/api/transfers", request);
        Assert.Equal(HttpStatusCode.UnprocessableEntity, response.StatusCode);
        var result = await response.Content.ReadFromJsonAsync<TransferResult>(JsonOptions);
        Assert.NotNull(result);
        Assert.Equal(TransferStatus.InsufficientFunds, result.Status);
    }

    [Fact]
    public async Task ChaosKafkaOutage_DeadLettersOutboxAndReplaysCleanly()
    {
        var accounts = await _client.GetFromJsonAsync<List<Account>>("/api/accounts", JsonOptions);
        Assert.NotNull(accounts);

        var treasury = accounts.Single(a => a.Code == "TREASURY-USD");
        var escrow = accounts.Single(a => a.Code == "ESCROW-USD");

        try
        {
            var outageResponse = await _client.PostAsJsonAsync(
                "/api/chaos",
                new ChaosState(SimulateKafkaOutage: true, InjectedLatencyMs: 0, SimulateDbTransientFailure: false));
            Assert.Equal(HttpStatusCode.OK, outageResponse.StatusCode);

            var transferRequest = new PostTransferHttpRequest(
                IdempotencyKey: $"api-chaos-{Guid.NewGuid():N}",
                SourceAccountId: treasury.Id,
                DestinationAccountId: escrow.Id,
                AmountMinorUnits: 1_000_00,
                Currency: "USD",
                ReferenceId: "API-CHAOS-001",
                Description: "Transfer during simulated Kafka outage");

            var transferResponse = await _client.PostAsJsonAsync("/api/transfers", transferRequest);
            Assert.Equal(HttpStatusCode.Created, transferResponse.StatusCode);

            // Inline dispatch ran attempt 1; run 2 more dispatch cycles to hit MaxRetryAttempts (3) and dead-letter.
            await using (var scope = factory.Services.CreateAsyncScope())
            {
                var dispatcher = scope.ServiceProvider.GetRequiredService<IOutboxDispatcher>();
                await dispatcher.DispatchPendingAsync(10);
                await dispatcher.DispatchPendingAsync(10);
            }

            var outboxBeforeReplay = await _client.GetFromJsonAsync<OutboxResponse>("/api/outbox", JsonOptions);
            Assert.NotNull(outboxBeforeReplay);
            Assert.True(outboxBeforeReplay.Summary.DeadLettered >= 1);

            var recoverResponse = await _client.PostAsJsonAsync(
                "/api/chaos",
                new ChaosState(SimulateKafkaOutage: false, InjectedLatencyMs: 0, SimulateDbTransientFailure: false));
            Assert.Equal(HttpStatusCode.OK, recoverResponse.StatusCode);

            var replayResponse = await _client.PostAsync("/api/dlq/replay", null);
            Assert.Equal(HttpStatusCode.OK, replayResponse.StatusCode);
            var replayBody = await replayResponse.Content.ReadFromJsonAsync<ReplayResponse>(JsonOptions);
            Assert.NotNull(replayBody);
            Assert.True(replayBody.ReplayedCount >= 1);

            var outboxAfterReplay = await _client.GetFromJsonAsync<OutboxResponse>("/api/outbox", JsonOptions);
            Assert.NotNull(outboxAfterReplay);
            Assert.Equal(0, outboxAfterReplay.Summary.DeadLettered);
            Assert.True(outboxAfterReplay.Summary.Published >= 4);
        }
        finally
        {
            await _client.PostAsJsonAsync(
                "/api/chaos",
                new ChaosState(SimulateKafkaOutage: false, InjectedLatencyMs: 0, SimulateDbTransientFailure: false));
        }
    }

    [Fact]
    public async Task GetReconcile_ReturnsZeroDrift()
    {
        var report = await _client.GetFromJsonAsync<ReconciliationReport>("/api/reconcile", JsonOptions);
        Assert.NotNull(report);
        Assert.True(report.IsBalanced);
        Assert.Equal(0, report.NetLedgerDriftMinorUnits);
        Assert.Equal(report.TotalDebitsMinorUnits, report.TotalCreditsMinorUnits);
        Assert.Empty(report.DriftedAccounts);
    }

    private sealed record OutboxSummary(int Pending, int Published, int DeadLettered, int Total);
    private sealed record OutboxResponse(OutboxSummary Summary, List<OutboxMessage> Messages);
    private sealed record ReplayResponse(int ReplayedCount);
}
