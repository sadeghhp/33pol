namespace Pol33.Core.Billing;

/// <summary>
/// What one key spent at one paid provider on one model in one day. The table behind the monthly
/// caps and the Spend tab; a day's rows are summed for a month's spend.
/// </summary>
/// <param name="TenantId">Null for keyless traffic to a public model.</param>
public sealed record ProviderSpendRecord(
    DateOnly UsageDate,
    Guid? TenantId,
    Guid? ApiKeyId,
    string Provider,
    string ModelId,
    decimal Cost,
    int RequestCount);

/// <summary>An addition to one <see cref="ProviderSpendRecord"/> bucket.</summary>
public sealed record ProviderSpendDelta(
    DateOnly UsageDate,
    Guid? TenantId,
    Guid? ApiKeyId,
    string Provider,
    string ModelId,
    decimal Cost,
    int RequestCount);

/// <summary>What an operator set for one paid provider on the Providers page.</summary>
/// <param name="LowBalanceUsd">Remaining credit below which the low-credit alert fires; null for no alert.</param>
/// <param name="NewModelsStartStopped">Whether a model added from the catalogue starts stopped.</param>
public sealed record ProviderSettingsRecord(
    string Provider,
    decimal? LowBalanceUsd,
    bool NewModelsStartStopped);
