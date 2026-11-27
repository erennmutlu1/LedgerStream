using LedgerStream.Infrastructure.DependencyInjection;
using LedgerStream.Worker;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using OpenTelemetry.Metrics;
using OpenTelemetry.Resources;
using OpenTelemetry.Trace;

var builder = Host.CreateApplicationBuilder(args);

builder.Services.AddLedgerStreamInfrastructure(builder.Configuration);
builder.Services.AddHostedService<OutboxBackgroundWorker>();

var otlpEndpoint = builder.Configuration["OpenTelemetry:OtlpEndpoint"] ?? "http://localhost:4317";

builder.Services.AddOpenTelemetry()
    .ConfigureResource(resource => resource.AddService("LedgerStream.Worker"))
    .WithTracing(tracing => tracing
        .AddSource(OutboxBackgroundWorker.ActivitySource.Name)
        .AddOtlpExporter(options => options.Endpoint = new Uri(otlpEndpoint)))
    .WithMetrics(metrics => metrics
        .AddOtlpExporter(options => options.Endpoint = new Uri(otlpEndpoint)));

var host = builder.Build();
host.Run();
