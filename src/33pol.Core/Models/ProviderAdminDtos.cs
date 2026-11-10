namespace Pol33.Core.Models;

/// <summary>One paid provider as the Providers page shows it.</summary>
public sealed class ProviderOverviewItem
{
    public required string Provider { get; init; }

    public required string DisplayName { get; init; }

    public required string UpstreamBaseUrl { get; init; }

    /// <summary>The environment variable the company key is read from when none is stored.</summary>
    public required string EnvVar { get; init; }

    public bool KeyConfigured { get; init; }

    /// <summary><c>stored</c>, <c>environment</c> or <c>none</c>.</summary>
    public required string KeySource { get; init; }

    /// <summary>False for a provider whose API the gateway does not forward yet (speech).</summary>
    public bool Forwardable { get; init; }

    public bool SupportsCatalog { get; init; }

    /// <summary>Whether the provider reports each request's charge, so cost is not computed from a price.</summary>
    public bool ReportsCost { get; init; }

    public bool SupportsBalance { get; init; }

    public ProviderBalanceDto? Balance { get; init; }

    public decimal? LowBalanceUsd { get; init; }

    public bool NewModelsStartStopped { get; init; }

    public int ModelCount { get; init; }

    public int OpenTenantCount { get; init; }

    public int OpenKeyCount { get; init; }

    public decimal SpentThisMonthUsd { get; init; }

    public int RequestsThisMonth { get; init; }

    /// <summary>The hours the provider bills more for; null when it charges the same at every hour.</summary>
    public ProviderPeakPricingDto? PeakPricing { get; init; }
}

/// <summary>A provider's peak hours, from <c>Billing:PeakPricing</c>.</summary>
public sealed class ProviderPeakPricingDto
{
    /// <summary>Peak price over the rate card's price, which is the off-peak one.</summary>
    public decimal Multiplier { get; init; }

    public DateTimeOffset? EffectiveFromUtc { get; init; }

    /// <summary>English day names, Monday first.</summary>
    public required IReadOnlyList<string> Days { get; init; }

    /// <summary><c>HH:mm-HH:mm</c> in UTC, the end excluded.</summary>
    public required IReadOnlyList<string> WindowsUtc { get; init; }

    /// <summary>The holiday calendar whose days off have no peak hours; null for none.</summary>
    public string? HolidayCalendar { get; init; }

    /// <summary>Days with no peak hours from today to the end of next year: the calendar's and the configured ones.</summary>
    public required IReadOnlyList<DateOnly> UpcomingExcludedDates { get; init; }

    /// <summary>
    /// This year and the next, where the calendar has no holidays for them yet, so every weekday
    /// is priced with its peak hours.
    /// </summary>
    public required IReadOnlyList<int> YearsWithoutHolidays { get; init; }
}

public sealed class ProviderBalanceDto
{
    /// <summary>Credit left, in <see cref="Currency"/>; null when the provider reported no limit.</summary>
    public decimal? Remaining { get; init; }

    public decimal? Limit { get; init; }

    public decimal? Used { get; init; }

    public string Currency { get; init; } = "USD";

    /// <summary>When the figures were last read successfully.</summary>
    public DateTimeOffset? ReadAtUtc { get; init; }

    /// <summary>Why the last read failed; null when it succeeded.</summary>
    public string? Error { get; init; }

    /// <summary>True when the read failed only because the key may not see billing; calls still work.</summary>
    public bool KeyWorks { get; init; }
}

public sealed class ProviderListResponse
{
    public required IReadOnlyList<ProviderOverviewItem> Providers { get; init; }
}

/// <summary>One tenant's standing at a provider: the row of the Access tab.</summary>
public sealed class ProviderTenantAccessRow
{
    public Guid TenantId { get; init; }

    public required string TenantSlug { get; init; }

    public required string TenantName { get; init; }

    public bool Open { get; init; }

    public decimal? MonthlyCapUsd { get; init; }

    public decimal SpentThisMonthUsd { get; init; }

    public int OpenKeyCount { get; init; }
}

public sealed class ProviderTenantAccessResponse
{
    public required string Provider { get; init; }

    public required IReadOnlyList<ProviderTenantAccessRow> Tenants { get; init; }
}

public sealed class SetProviderSettingsRequest
{
    /// <summary>Remaining credit below which the low-credit alert fires. Null turns the alert off.</summary>
    public decimal? LowBalanceUsd { get; init; }

    public bool NewModelsStartStopped { get; init; }
}

public sealed class SetProviderKeyRequest
{
    public string? ApiKey { get; init; }
}

public sealed class ProviderSpendReport
{
    public required string Provider { get; init; }

    public DateOnly From { get; init; }

    public DateOnly To { get; init; }

    public decimal TotalUsd { get; init; }

    public int Requests { get; init; }

    public required IReadOnlyList<ProviderSpendDay> Daily { get; init; }

    public required IReadOnlyList<ProviderSpendSlice> ByTenant { get; init; }

    public required IReadOnlyList<ProviderSpendSlice> ByKey { get; init; }

    public required IReadOnlyList<ProviderSpendSlice> ByModel { get; init; }
}

public sealed record ProviderSpendDay(DateOnly Date, decimal CostUsd, int Requests);

/// <param name="Id">The tenant id, key id or model id the slice is for.</param>
/// <param name="Detail">For a key: its tenant's slug.</param>
public sealed record ProviderSpendSlice(string Id, string Label, string? Detail, decimal CostUsd, int Requests);

/// <summary>A model in a provider's catalogue, with the price the provider publishes for it.</summary>
public sealed class ProviderCatalogItem
{
    public required string Id { get; init; }

    public string? Name { get; init; }

    public int? ContextLength { get; init; }

    public decimal? InputPricePerMillionTokens { get; init; }

    public decimal? OutputPricePerMillionTokens { get; init; }

    public decimal? CachedInputPricePerMillionTokens { get; init; }

    public decimal? PricePerRequest { get; init; }

    /// <summary>Whether a model with this id is already registered.</summary>
    public bool Added { get; init; }
}

public sealed class ProviderCatalogResponse
{
    public required string Provider { get; init; }

    public int Total { get; init; }

    public required IReadOnlyList<ProviderCatalogItem> Models { get; init; }
}

public sealed class AddProviderModelsRequest
{
    public IReadOnlyList<string> Models { get; init; } = [];
}

public sealed record AddProviderModelResult(string Id, bool Added, string Message);

public sealed class AddProviderModelsResponse
{
    public required IReadOnlyList<AddProviderModelResult> Results { get; init; }
}
