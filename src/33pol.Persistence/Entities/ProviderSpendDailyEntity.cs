namespace Pol33.Persistence.Entities;

/// <summary>
/// One day's spend of one key on one model at one paid provider. Written by the usage writer
/// beside the ledger row; read for the monthly caps and the Spend tab.
/// </summary>
public sealed class ProviderSpendDailyEntity
{
    public Guid Id { get; set; }

    public DateOnly UsageDate { get; set; }

    /// <summary><see cref="Guid.Empty"/> for keyless traffic (never NULL, so the unique index holds).</summary>
    public Guid TenantId { get; set; }

    /// <inheritdoc cref="TenantId"/>
    public Guid ApiKeyId { get; set; }

    public required string Provider { get; set; }

    public required string ModelId { get; set; }

    public decimal Cost { get; set; }

    public int RequestCount { get; set; }

    public DateTimeOffset UpdatedAt { get; set; }
}

/// <summary>An operator's settings for one paid provider. A provider with no row has the defaults.</summary>
public sealed class ProviderSettingsEntity
{
    public required string Provider { get; set; }

    public decimal? LowBalanceUsd { get; set; }

    public bool NewModelsStartStopped { get; set; }

    public DateTimeOffset UpdatedAt { get; set; }
}

/// <summary>One successful read of a paid provider's remaining credit, kept to reconcile against the gateway's charges.</summary>
public sealed class ProviderBalanceReadingEntity
{
    public Guid Id { get; set; }

    public required string Provider { get; set; }

    public DateTimeOffset ReadAt { get; set; }

    public decimal Remaining { get; set; }

    public required string Currency { get; set; }
}
