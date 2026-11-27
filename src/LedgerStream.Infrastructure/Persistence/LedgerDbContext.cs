using LedgerStream.Core.Entities;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage.ValueConversion;

namespace LedgerStream.Infrastructure.Persistence;

public sealed class LedgerDbContext(DbContextOptions<LedgerDbContext> options) : DbContext(options)
{
    public DbSet<Account> Accounts => Set<Account>();
    public DbSet<JournalEntry> JournalEntries => Set<JournalEntry>();
    public DbSet<LedgerEntry> LedgerEntries => Set<LedgerEntry>();
    public DbSet<IdempotencyRecord> IdempotencyRecords => Set<IdempotencyRecord>();
    public DbSet<OutboxMessage> OutboxMessages => Set<OutboxMessage>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        base.OnModelCreating(modelBuilder);

        modelBuilder.Entity<Account>(entity =>
        {
            entity.HasKey(a => a.Id);
            entity.HasIndex(a => a.Code).IsUnique();
            entity.Property(a => a.Code).IsRequired().HasMaxLength(64);
            entity.Property(a => a.Name).IsRequired().HasMaxLength(200);
            entity.Property(a => a.Currency).IsRequired().HasMaxLength(3);
            entity.Property(a => a.Version).IsConcurrencyToken();
        });

        modelBuilder.Entity<JournalEntry>(entity =>
        {
            entity.HasKey(j => j.Id);
            entity.HasIndex(j => j.IdempotencyKey).IsUnique();
            entity.Property(j => j.IdempotencyKey).IsRequired().HasMaxLength(128);
            entity.Property(j => j.ReferenceId).IsRequired().HasMaxLength(128);
            entity.Property(j => j.Description).IsRequired().HasMaxLength(500);
            entity.HasMany(j => j.Entries)
                .WithOne()
                .HasForeignKey(e => e.JournalEntryId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<LedgerEntry>(entity =>
        {
            entity.HasKey(e => e.Id);
            entity.HasIndex(e => e.AccountId);
            entity.HasIndex(e => e.JournalEntryId);
            entity.Property(e => e.Currency).IsRequired().HasMaxLength(3);
        });

        modelBuilder.Entity<IdempotencyRecord>(entity =>
        {
            entity.HasKey(r => r.Key);
            entity.Property(r => r.Key).IsRequired().HasMaxLength(128);
            entity.Property(r => r.RequestHash).IsRequired().HasMaxLength(64);
        });

        modelBuilder.Entity<OutboxMessage>(entity =>
        {
            entity.HasKey(o => o.Id);
            entity.HasIndex(o => new { o.Status, o.CreatedAtUtc });
            entity.Property(o => o.EventType).IsRequired().HasMaxLength(128);
            entity.Property(o => o.AggregateId).IsRequired().HasMaxLength(128);
            entity.Property(o => o.TraceParent).HasMaxLength(128);
        });

        if (Database.IsSqlite())
        {
            var dateTimeOffsetConverter = new DateTimeOffsetToBinaryConverter();
            var nullableDateTimeOffsetConverter = new ValueConverter<DateTimeOffset?, long?>(
                v => v.HasValue ? v.Value.ToUniversalTime().Ticks : null,
                v => v.HasValue ? new DateTimeOffset(v.Value, TimeSpan.Zero) : null);

            foreach (var entityType in modelBuilder.Model.GetEntityTypes())
            {
                foreach (var property in entityType.GetProperties())
                {
                    if (property.ClrType == typeof(DateTimeOffset))
                    {
                        property.SetValueConverter(dateTimeOffsetConverter);
                    }
                    else if (property.ClrType == typeof(DateTimeOffset?))
                    {
                        property.SetValueConverter(nullableDateTimeOffsetConverter);
                    }
                }
            }
        }
    }
}
