using System.Diagnostics;
using LedgerStream.Core.Contracts;
using LedgerStream.Infrastructure.Chaos;
using LedgerStream.Infrastructure.Persistence;
using LedgerStream.Infrastructure.Services;
using Microsoft.EntityFrameworkCore;
using Testcontainers.PostgreSql;

namespace LedgerStream.Tests;

public sealed class PostgresIntegrationTests
{
    private static async Task<bool> IsDockerAvailableAsync()
    {
        try
        {
            using var process = Process.Start(new ProcessStartInfo
            {
                FileName = "docker",
                Arguments = "info",
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                UseShellExecute = false,
                CreateNoWindow = true
            });

            if (process is null)
            {
                return false;
            }

            await process.WaitForExitAsync();
            return process.ExitCode == 0;
        }
        catch
        {
            return false;
        }
    }

    [Fact]
    public async Task Postgres17Container_EnsureCreatedAndPostTransfer_ReconcilesCleanly()
    {
        if (!await IsDockerAvailableAsync())
        {
            // Docker is not running in this environment; return cleanly rather than failing the suite.
            return;
        }

        await using var container = new PostgreSqlBuilder()
            .WithImage("postgres:17-alpine")
            .Build();

        await container.StartAsync();

        var options = new DbContextOptionsBuilder<LedgerDbContext>()
            .UseNpgsql(container.GetConnectionString())
            .Options;

        await using var db = new LedgerDbContext(options);
        await db.Database.EnsureCreatedAsync();

        var chaos = new ChaosController();
        var service = new LedgerService(db, chaos);

        var source = await service.CreateAccountAsync("PG-SRC", "Postgres Source", "USD", 50_000);
        var dest = await service.CreateAccountAsync("PG-DST", "Postgres Dest", "USD", 1_000);

        var result = await service.PostTransferAsync(new TransferCommand(
            IdempotencyKey: "pg-idem-001",
            SourceAccountId: source.Id,
            DestinationAccountId: dest.Id,
            AmountMinorUnits: 12_500,
            Currency: "USD",
            ReferenceId: "PG-REF-1",
            Description: "Postgres 17 integration transfer"));

        Assert.Equal(TransferStatus.Completed, result.Status);
        Assert.Equal(37_500, result.SourceBalanceMinorUnits);
        Assert.Equal(13_500, result.DestinationBalanceMinorUnits);

        var report = await service.ReconcileAsync();
        Assert.True(report.IsBalanced);
        Assert.Equal(0, report.NetLedgerDriftMinorUnits);
        Assert.Empty(report.DriftedAccounts);
    }
}
