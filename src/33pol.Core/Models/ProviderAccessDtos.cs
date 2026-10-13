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
}

public sealed class SetProviderAccessRequest
{
    public bool Open { get; init; }
}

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
