namespace Pol33.Core.Models;

/// <summary>Body of <c>POST /admin/api/keys/{id}/rotate</c>. Every field is optional.</summary>
public sealed class RotateApiKeyRequest
{
    /// <summary>
    /// How long the old key keeps working, in hours. Null uses
    /// <c>Gateway:Infisical:DefaultGraceHours</c> (24). Zero revokes the old key at once — for a
    /// leaked key, at the cost of every caller failing until it has the new value.
    /// </summary>
    public double? GraceHours { get; init; }

    /// <summary>
    /// Expiry of the new key. Null gives it the old key's lifetime again when the old key had an
    /// expiry (created-to-expiry, counted from now), and no expiry otherwise.
    /// </summary>
    public DateTimeOffset? ExpiresAt { get; init; }

    /// <summary>
    /// Where to write the new value. Null uses the key's stored binding. When given, it is also
    /// stored as the binding of the new key.
    /// </summary>
    public ApiKeySecretTargetRequest? SecretTarget { get; init; }

    /// <summary>
    /// True to rotate without writing to the secret store even when a binding exists. The new
    /// value is then returned in the response, once.
    /// </summary>
    public bool SkipSecretStore { get; init; }
}

/// <summary>Body of <c>PUT /admin/api/keys/{id}/secret-target</c>.</summary>
public sealed class ApiKeySecretTargetRequest
{
    /// <summary>Infisical project id; null uses <c>Gateway:Infisical:DefaultProjectId</c>.</summary>
    public string? ProjectId { get; init; }

    /// <summary>Infisical environment slug; null uses <c>Gateway:Infisical:DefaultEnvironment</c>.</summary>
    public string? Environment { get; init; }

    /// <summary>Folder path; null or empty means <c>/</c>.</summary>
    public string? SecretPath { get; init; }

    public string? SecretName { get; init; }
}

public sealed class ApiKeySecretTargetResponse
{
    public required Guid ApiKeyId { get; init; }

    /// <summary>What was stored; null fields fall back to the defaults below.</summary>
    public string? ProjectId { get; init; }

    public string? Environment { get; init; }

    public required string SecretPath { get; init; }

    public required string SecretName { get; init; }

    /// <summary>The project and environment a push would use now, defaults filled in; null when unresolvable.</summary>
    public string? ResolvedProjectId { get; init; }

    public string? ResolvedEnvironment { get; init; }

    public required DateTimeOffset UpdatedAt { get; init; }

    public DateTimeOffset? LastPushedAt { get; init; }

    public string? LastPushedKeyPrefix { get; init; }
}

/// <summary>Answer of <c>GET /admin/api/secret-store</c>: whether rotation can write to Infisical.</summary>
public sealed class SecretStoreStatusResponse
{
    public required bool Configured { get; init; }

    public required string Kind { get; init; }

    public string? SiteUrl { get; init; }

    public string? DefaultProjectId { get; init; }

    public string? DefaultEnvironment { get; init; }

    public required double DefaultGraceHours { get; init; }
}

public sealed class ApiKeyRotationResponse
{
    /// <summary>The key that was rotated.</summary>
    public required Guid OldKeyId { get; init; }

    public required string OldKeyPrefix { get; init; }

    /// <summary>When the old key stops working. Equal to the rotation time when it was revoked at once.</summary>
    public required DateTimeOffset OldKeyValidUntil { get; init; }

    /// <summary>True when the grace window was zero and the old key was revoked.</summary>
    public required bool OldKeyRevoked { get; init; }

    public required Guid NewKeyId { get; init; }

    public required string NewKeyPrefix { get; init; }

    public DateTimeOffset? NewKeyExpiresAt { get; init; }

    /// <summary>
    /// The new key's value, shown once — only when it was not written to the secret store. When it
    /// was, the value lives in Infisical alone and this is null.
    /// </summary>
    public string? NewKeySecret { get; init; }

    /// <summary>True when the new value was written to the secret store and read back.</summary>
    public required bool SecretStoreUpdated { get; init; }

    /// <summary>Where it was written, as <c>project/env/path/NAME</c>; null when not written.</summary>
    public string? SecretLocation { get; init; }

    /// <summary>
    /// The new key's settings that were copied from the old one: model grants, provider switches,
    /// provider caps and rate-limit rules.
    /// </summary>
    public required ApiKeyRotationCopySummary Copied { get; init; }

    /// <summary>Things that did not go as planned but did not stop the rotation.</summary>
    public IReadOnlyList<string> Warnings { get; init; } = [];
}

public sealed class ApiKeyRotationCopySummary
{
    public int ModelGrants { get; init; }

    public int ProviderSettings { get; init; }

    public int RateLimitRules { get; init; }
}
