namespace Pol33.Core.Identity;

/// <summary>
/// Where a key's secret value is kept outside the gateway, so a rotation can write the new value
/// there itself. Today that is always an Infisical secret.
/// </summary>
/// <param name="ApiKeyId">The key this binding belongs to. A rotation moves it to the successor.</param>
/// <param name="TenantId">The key's tenant, for scoping reads.</param>
/// <param name="ProjectId">Infisical project (workspace) id; null uses the configured default.</param>
/// <param name="Environment">Infisical environment slug (<c>prod</c>, <c>staging</c>); null uses the default.</param>
/// <param name="SecretPath">Folder path inside the environment, <c>/</c> for the root.</param>
/// <param name="SecretName">The secret's key, e.g. <c>GATEWAY_API_KEY</c>.</param>
/// <param name="UpdatedAt">When the binding was last set.</param>
/// <param name="LastPushedAt">When a rotation last wrote a value to it; null if never.</param>
/// <param name="LastPushedKeyPrefix">Prefix of the key whose value was last written.</param>
public sealed record ApiKeySecretTarget(
    Guid ApiKeyId,
    Guid TenantId,
    string? ProjectId,
    string? Environment,
    string SecretPath,
    string SecretName,
    DateTimeOffset UpdatedAt,
    DateTimeOffset? LastPushedAt = null,
    string? LastPushedKeyPrefix = null);

/// <summary>A fully resolved secret location: every default filled in.</summary>
public sealed record SecretLocation(string ProjectId, string Environment, string SecretPath, string SecretName)
{
    public override string ToString() => $"{ProjectId}/{Environment}{SecretPath.TrimEnd('/')}/{SecretName}";
}
