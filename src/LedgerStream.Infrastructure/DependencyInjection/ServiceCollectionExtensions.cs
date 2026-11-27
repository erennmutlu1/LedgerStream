using LedgerStream.Core.Abstractions;
using LedgerStream.Infrastructure.Chaos;
using LedgerStream.Infrastructure.Outbox;
using LedgerStream.Infrastructure.Persistence;
using LedgerStream.Infrastructure.Services;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace LedgerStream.Infrastructure.DependencyInjection;

public static class ServiceCollectionExtensions
{
    public static IServiceCollection AddLedgerStreamInfrastructure(
        this IServiceCollection services,
        IConfiguration configuration)
    {
        ArgumentNullException.ThrowIfNull(services);
        ArgumentNullException.ThrowIfNull(configuration);

        services.AddDbContext<LedgerDbContext>((sp, options) =>
        {
            var cfg = sp.GetRequiredService<IConfiguration>();
            string? postgresConnection = cfg.GetConnectionString("Postgres");
            if (!string.IsNullOrWhiteSpace(postgresConnection))
            {
                options.UseNpgsql(postgresConnection);
            }
            else
            {
                string sqliteConnection = cfg.GetConnectionString("Sqlite")
                    ?? "Data Source=ledgerstream.db";
                options.UseSqlite(sqliteConnection);
            }
        });

        services.AddSingleton<IChaosController, ChaosController>();
        services.AddScoped<ILedgerService, LedgerService>();
        services.AddSingleton<IOutboxPublisher, KafkaOutboxPublisher>();
        services.AddScoped<IOutboxDispatcher, OutboxDispatcher>();

        return services;
    }
}
