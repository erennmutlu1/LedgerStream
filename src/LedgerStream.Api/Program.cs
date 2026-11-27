using System.Diagnostics;
using System.Diagnostics.Metrics;
using System.Text.Json.Serialization;
using LedgerStream.Api.Services;
using LedgerStream.Core.Abstractions;
using LedgerStream.Core.Contracts;
using LedgerStream.Core.Entities;
using LedgerStream.Infrastructure.DependencyInjection;
using LedgerStream.Infrastructure.Persistence;
using Microsoft.AspNetCore.Diagnostics;
using Microsoft.EntityFrameworkCore;
using OpenTelemetry.Metrics;
using OpenTelemetry.Resources;
using OpenTelemetry.Trace;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddProblemDetails();

builder.Services.ConfigureHttpJsonOptions(options =>
{
    options.SerializerOptions.Converters.Add(new JsonStringEnumConverter());
});

builder.Services.AddCors(options =>
{
    options.AddPolicy("ViteDev", policy =>
        policy.WithOrigins("http://localhost:5173", "http://127.0.0.1:5173")
            .AllowAnyHeader()
            .AllowAnyMethod());
});

builder.Services.AddLedgerStreamInfrastructure(builder.Configuration);
builder.Services.AddGrpc();

var meter = new Meter("LedgerStream.Api", "1.0.0");
var dlqDepthGauge = meter.CreateGauge<long>("ledgerstream_outbox_dlq_depth");
var netDriftGauge = meter.CreateGauge<long>("ledgerstream_reconciliation_net_drift_minor_units");

var otlpEndpoint = builder.Configuration["OpenTelemetry:OtlpEndpoint"] ?? "http://localhost:4317";

builder.Services.AddOpenTelemetry()
    .ConfigureResource(resource => resource.AddService("LedgerStream.Api"))
    .WithTracing(tracing => tracing
        .AddAspNetCoreInstrumentation()
        .AddHttpClientInstrumentation()
        .AddEntityFrameworkCoreInstrumentation()
        .AddOtlpExporter(options => options.Endpoint = new Uri(otlpEndpoint)))
    .WithMetrics(metrics => metrics
        .AddMeter(meter.Name)
        .AddAspNetCoreInstrumentation()
        .AddHttpClientInstrumentation()
        .AddPrometheusExporter()
        .AddOtlpExporter(options => options.Endpoint = new Uri(otlpEndpoint)));

var app = builder.Build();

app.UseExceptionHandler(exceptionHandlerApp =>
{
    exceptionHandlerApp.Run(async context =>
    {
        var exception = context.Features.Get<IExceptionHandlerFeature>()?.Error;
        int statusCode = exception switch
        {
            InvalidOperationException ex when ex.Message.Contains("chaos", StringComparison.OrdinalIgnoreCase)
                => StatusCodes.Status503ServiceUnavailable,
            _ => StatusCodes.Status500InternalServerError
        };

        context.Response.StatusCode = statusCode;
        await Results.Problem(
            statusCode: statusCode,
            title: statusCode == StatusCodes.Status503ServiceUnavailable
                ? "Service Unavailable"
                : "An unexpected error occurred.",
            detail: exception?.Message).ExecuteAsync(context);
    });
});

app.UseCors("ViteDev");

await EnsureDatabaseSeededAsync(app.Services);

app.MapPrometheusScrapingEndpoint();
app.MapGrpcService<LedgerGrpcService>();

app.MapGet("/health", () => Results.Ok(new
{
    status = "Healthy",
    timestampUtc = DateTimeOffset.UtcNow
}));

app.MapGet("/api/accounts", async (ILedgerService ledgerService, CancellationToken ct) =>
{
    var accounts = await ledgerService.GetAccountsAsync(ct);
    return Results.Ok(accounts);
});

app.MapPost("/api/accounts", async (
    CreateAccountRequest request,
    ILedgerService ledgerService,
    CancellationToken ct) =>
{
    try
    {
        var account = await ledgerService.CreateAccountAsync(
            request.Code,
            request.Name,
            request.Currency,
            request.InitialBalanceMinorUnits,
            request.AllowNegativeBalance,
            ct);

        return Results.Created($"/api/accounts/{account.Id}", account);
    }
    catch (DbUpdateException)
    {
        return Results.Problem(
            statusCode: StatusCodes.Status409Conflict,
            title: "Account already exists",
            detail: $"An account with code '{request.Code}' already exists.");
    }
    catch (ArgumentException ex)
    {
        return Results.Problem(
            statusCode: StatusCodes.Status400BadRequest,
            title: "Invalid account request",
            detail: ex.Message);
    }
});

app.MapPost("/api/transfers", async (
    HttpContext httpContext,
    PostTransferHttpRequest request,
    ILedgerService ledgerService,
    IOutboxDispatcher outboxDispatcher,
    IChaosController chaosController,
    IConfiguration configuration,
    CancellationToken ct) =>
{
    var headerKey = httpContext.Request.Headers["Idempotency-Key"].FirstOrDefault();
    var idempotencyKey = !string.IsNullOrWhiteSpace(headerKey)
        ? headerKey.Trim()
        : request.IdempotencyKey?.Trim() ?? string.Empty;

    var command = new TransferCommand(
        IdempotencyKey: idempotencyKey,
        SourceAccountId: request.SourceAccountId,
        DestinationAccountId: request.DestinationAccountId,
        AmountMinorUnits: request.AmountMinorUnits,
        Currency: request.Currency,
        ReferenceId: request.ReferenceId ?? string.Empty,
        Description: request.Description ?? string.Empty,
        TraceParent: Activity.Current?.Id);

    var result = await ledgerService.PostTransferAsync(command, ct);

    if (result.Status == TransferStatus.Completed &&
        configuration.GetValue<bool>("Outbox:InlineDispatchInApi", true))
    {
        int attempts = chaosController.GetState().SimulateKafkaOutage ? 3 : 1;
        for (int attempt = 0; attempt < attempts; attempt++)
        {
            await outboxDispatcher.DispatchPendingAsync(10, ct);
        }
    }

    return result.Status switch
    {
        TransferStatus.Completed => Results.Created($"/api/journals/{result.JournalEntryId}", result),
        TransferStatus.DuplicateReplayed => Results.Ok(result),
        TransferStatus.Conflict or TransferStatus.IdempotencyKeyPayloadMismatch => Results.Conflict(result),
        TransferStatus.InsufficientFunds or TransferStatus.CurrencyMismatch => Results.UnprocessableEntity(result),
        TransferStatus.AccountNotFound => Results.NotFound(result),
        TransferStatus.InvalidRequest => Results.BadRequest(result),
        _ => Results.BadRequest(result)
    };
});

app.MapGet("/api/journals", async (int? limit, ILedgerService ledgerService, CancellationToken ct) =>
{
    int take = Math.Clamp(limit ?? 25, 1, 200);
    var journals = await ledgerService.GetRecentJournalsAsync(take, ct);
    return Results.Ok(journals);
});

app.MapGet("/api/reconcile", async (ILedgerService ledgerService, CancellationToken ct) =>
{
    var report = await ledgerService.ReconcileAsync(ct);
    netDriftGauge.Record(report.NetLedgerDriftMinorUnits);
    return Results.Ok(report);
});

app.MapGet("/api/outbox", async (LedgerDbContext db, CancellationToken ct) =>
{
    var counts = await db.OutboxMessages
        .AsNoTracking()
        .GroupBy(m => m.Status)
        .Select(g => new { Status = g.Key, Count = g.Count() })
        .ToListAsync(ct);

    int pending = counts.FirstOrDefault(c => c.Status == OutboxStatus.Pending)?.Count ?? 0;
    int published = counts.FirstOrDefault(c => c.Status == OutboxStatus.Published)?.Count ?? 0;
    int deadLettered = counts.FirstOrDefault(c => c.Status == OutboxStatus.DeadLettered)?.Count ?? 0;

    dlqDepthGauge.Record(deadLettered);

    var recent = await db.OutboxMessages
        .AsNoTracking()
        .OrderByDescending(m => m.CreatedAtUtc)
        .Take(50)
        .ToListAsync(ct);

    return Results.Ok(new
    {
        summary = new
        {
            pending,
            published,
            deadLettered,
            total = pending + published + deadLettered
        },
        messages = recent
    });
});

app.MapPost("/api/dlq/replay", async (
    int? maxCount,
    IOutboxDispatcher dispatcher,
    CancellationToken ct) =>
{
    int replayed = await dispatcher.ReplayDeadLettersAsync(Math.Clamp(maxCount ?? 50, 1, 500), ct);
    return Results.Ok(new { replayedCount = replayed });
});

app.MapGet("/api/chaos", (IChaosController chaosController) =>
    Results.Ok(chaosController.GetState()));

app.MapPost("/api/chaos", (ChaosState newState, IChaosController chaosController) =>
    Results.Ok(chaosController.UpdateState(newState)));

app.Run();

static async Task EnsureDatabaseSeededAsync(IServiceProvider services)
{
    await using var scope = services.CreateAsyncScope();
    var db = scope.ServiceProvider.GetRequiredService<LedgerDbContext>();
    await db.Database.EnsureCreatedAsync();

    if (!await db.Accounts.AnyAsync())
    {
        var ledgerService = scope.ServiceProvider.GetRequiredService<ILedgerService>();
        var outboxDispatcher = scope.ServiceProvider.GetRequiredService<IOutboxDispatcher>();

        var treasury = await ledgerService.CreateAccountAsync(
            code: "TREASURY-USD",
            name: "Treasury Operating Account (USD)",
            currency: "USD",
            initialBalanceMinorUnits: 1_000_000_00,
            allowNegativeBalance: false);

        var escrow = await ledgerService.CreateAccountAsync(
            code: "ESCROW-USD",
            name: "Escrow Clearing Account (USD)",
            currency: "USD",
            initialBalanceMinorUnits: 0,
            allowNegativeBalance: false);

        var settlement = await ledgerService.CreateAccountAsync(
            code: "SETTLEMENT-USD",
            name: "Merchant Settlement Account (USD)",
            currency: "USD",
            initialBalanceMinorUnits: 0,
            allowNegativeBalance: false);

        var fees = await ledgerService.CreateAccountAsync(
            code: "FEES-USD",
            name: "Platform Fee Revenue (USD)",
            currency: "USD",
            initialBalanceMinorUnits: 0,
            allowNegativeBalance: false);

        await ledgerService.PostTransferAsync(new TransferCommand(
            IdempotencyKey: "SEED-TX-001",
            SourceAccountId: treasury.Id,
            DestinationAccountId: escrow.Id,
            AmountMinorUnits: 12_500_00,
            Currency: "USD",
            ReferenceId: "SEED-TX-001",
            Description: "Initial treasury funding to escrow"));

        await ledgerService.PostTransferAsync(new TransferCommand(
            IdempotencyKey: "SEED-TX-002",
            SourceAccountId: escrow.Id,
            DestinationAccountId: settlement.Id,
            AmountMinorUnits: 11_950_00,
            Currency: "USD",
            ReferenceId: "SEED-TX-002",
            Description: "Escrow release to merchant settlement"));

        await ledgerService.PostTransferAsync(new TransferCommand(
            IdempotencyKey: "SEED-TX-003",
            SourceAccountId: settlement.Id,
            DestinationAccountId: fees.Id,
            AmountMinorUnits: 358_50,
            Currency: "USD",
            ReferenceId: "SEED-TX-003",
            Description: "Platform settlement fee"));

        await outboxDispatcher.DispatchPendingAsync(20);
    }
}

public sealed record CreateAccountRequest(
    string Code,
    string Name,
    string Currency,
    long InitialBalanceMinorUnits,
    bool AllowNegativeBalance = false);

public sealed record PostTransferHttpRequest(
    string? IdempotencyKey,
    Guid SourceAccountId,
    Guid DestinationAccountId,
    long AmountMinorUnits,
    string Currency,
    string? ReferenceId,
    string? Description);

public partial class Program;
