namespace Pol33.Core.Models;

public sealed class CreateAdminTenantRequest
{
    /// <summary>
    /// The tenant's permanent identifier: lowercase letters, digits and hyphens, at most 64
    /// characters. It is the target of <c>tenant</c> rate-limit rules and the <c>tenant</c> metric
    /// label, so it cannot be changed after creation.
    /// </summary>
    public string? Slug { get; init; }

    public string? Name { get; init; }

    /// <summary>A configured rate-limit plan. Omit for the default tier.</summary>
    public string? PlanSlug { get; init; }

    public string? CostCenter { get; init; }
}

/// <summary>
/// Replaces the tenant's editable fields as a set: a null <see cref="PlanSlug"/> or
/// <see cref="CostCenter"/> clears the stored value.
/// </summary>
public sealed class UpdateAdminTenantRequest
{
    public string? Name { get; init; }

    public string? PlanSlug { get; init; }

    public string? CostCenter { get; init; }
}

public sealed class AdminTenantListItem
{
    public Guid Id { get; init; }

    public string Slug { get; init; } = string.Empty;

    public string Name { get; init; } = string.Empty;

    public string? PlanSlug { get; init; }

    public string? CostCenter { get; init; }

    public bool IsActive { get; init; }

    /// <summary>Admin keys of this tenant hold the gateway-wide Operator policy.</summary>
    public bool IsOperatorTenant { get; init; }

    public DateTimeOffset CreatedAt { get; init; }

    public DateTimeOffset UpdatedAt { get; init; }

    /// <summary>Keys the tenant owns, archived ones excluded.</summary>
    public int KeyCount { get; init; }

    /// <summary>Of <see cref="KeyCount"/>, those that can still authenticate.</summary>
    public int ActiveKeyCount { get; init; }
}

public sealed class MoveAdminApiKeysRequest
{
    public IReadOnlyList<Guid> KeyIds { get; init; } = [];
}

public sealed class MoveAdminApiKeysResponse
{
    public Guid TenantId { get; init; }

    public string TenantSlug { get; init; } = string.Empty;

    public IReadOnlyList<MovedAdminApiKey> Moved { get; init; } = [];

    /// <summary>Keys left where they were, each with the reason.</summary>
    public IReadOnlyList<SkippedAdminApiKey> Skipped { get; init; } = [];
}

public sealed class MovedAdminApiKey
{
    public Guid Id { get; init; }

    public string KeyPrefix { get; init; } = string.Empty;

    public string? Label { get; init; }

    public Guid FromTenantId { get; init; }

    public string? FromTenantSlug { get; init; }
}

public sealed class SkippedAdminApiKey
{
    public Guid Id { get; init; }

    /// <summary>One of the <see cref="MoveApiKeySkipCodes"/>.</summary>
    public string Code { get; init; } = string.Empty;

    public string Message { get; init; } = string.Empty;
}

public static class MoveApiKeySkipCodes
{
    public const string NotFound = "not_found";

    public const string AlreadyInTenant = "already_in_tenant";

    /// <summary>The key the caller is authenticating with.</summary>
    public const string SelfAction = "self_action";

    /// <summary>The key is its current tenant's last way into its own control plane.</summary>
    public const string LastAdminKey = "last_admin_key";
}
