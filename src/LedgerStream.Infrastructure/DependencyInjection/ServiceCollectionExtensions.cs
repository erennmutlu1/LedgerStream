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

        string? postgresConnection = configuration.GetConnectionString("Postgres");
        if (!string.IsNullOrWhiteSpace(postgresConnection))
        {
            services.AddDbContext<LedgerDbContext>(options =>
                options.UseNpgsql(postgresConnection));
        }
        else
        {
            string sqliteConnection = configuration.GetConnectionString("Sqlite")
                ?? "Data Source=ledgerstream.db";
            services.AddDbContext<LedgerDbContext>(options =>
                options.UseSqlite(sqliteConnection));
        }

        services.AddSingleton<IChaosController, ChaosController>();
        services.AddScoped<ILedgerService, LedgerService>();
        services.AddSingleton<IOutboxPublisher, KafkaOutboxPublisher>();
        services.AddScoped<IOutboxDispatcher, OutboxDispatcher>();

        return services;
    }
}
