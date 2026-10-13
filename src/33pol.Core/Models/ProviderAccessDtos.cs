namespace Pol33.Core.Models;

public sealed class ProviderAccessResponse
{
    public required IReadOnlyList<ProviderAccessItem> Providers { get; init; }
}

public sealed class ProviderAccessItem
{
    public required string Provider { get; init; }

    public required string DisplayName { get; init; }

    /// <summary>True for a provider that bills per request; its switches start closed.</summary>
    public bool Paid { get; init; }

    /// <summary>Whether the provider is open at the level asked about: the tenant, or the key.</summary>
    public bool Open { get; init; }

    /// <summary>
    /// Whether the tenant is opened for the provider. A key's switch has no effect, and cannot be
    /// turned on, while this is false.
    /// </summary>
    public bool TenantOpen { get; init; }

    /// <summary>For a tenant: how many of its keys are opened for the provider.</summary>
    public int OpenKeyCount { get; init; }

    /// <summary>
    /// USD the level asked about (the tenant, or the key) may spend at the provider in a calendar
    /// month; null for no cap of its own.
    /// </summary>
    public decimal? MonthlyCapUsd { get; init; }

    /// <summary>What that level has spent at the provider this month (UTC).</summary>
    public decimal SpentThisMonthUsd { get; init; }

    /// <summary>The tenant's cap, which a key's cap cannot exceed; null when the tenant has none.</summary>
    public decimal? TenantMonthlyCapUsd { get; init; }

    public decimal TenantSpentThisMonthUsd { get; init; }

    /// <summary>
    /// False for a provider whose API the gateway does not forward yet (speech). Its switches and
    /// caps are kept, and nothing can be called through them.
    /// </summary>
    public bool Forwardable { get; init; } = true;
}

public sealed class SetProviderAccessRequest
{
    public bool Open { get; init; }

    /// <summary>The monthly cap in USD. Left out, the cap stays as it is.</summary>
    public decimal? MonthlyCapUsd { get; init; }

    /// <summary>True removes the cap; <see cref="MonthlyCapUsd"/> is then ignored.</summary>
    public bool ClearCap { get; init; }

    public bool ChangesCap => ClearCap || MonthlyCapUsd is not null;
}

/// <summary>The result of a cap change, with the value it replaced for the audit log.</summary>
public sealed record ProviderCapChange(string Provider, decimal? MonthlyCapUsd, decimal? PreviousMonthlyCapUsd);

/// <summary>The result of a switch change, with the value it replaced for the audit log.</summary>
public sealed record ProviderAccessChange(string Provider, bool Open, bool PreviousOpen);

public sealed class AccessCheckResponse
{
    public bool Allowed { get; init; }

    /// <summary>The refusal reason (<c>provider_closed_for_key</c>, …), or null when allowed.</summary>
    public string? Reason { get; init; }

    public required string Message { get; init; }

    /// <summary>The canonical id the name resolved to, or null when no such model is registered.</summary>
    public string? ModelId { get; init; }

    public string? Provider { get; init; }

    /// <summary>The list entry that allowed or denied the model, when one did.</summary>
    public string? Rule { get; init; }
}
