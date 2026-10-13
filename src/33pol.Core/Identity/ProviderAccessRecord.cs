namespace Pol33.Core.Identity;

/// <summary>
/// Whether a paid provider is open for a tenant (<see cref="ApiKeyId"/> null) or for one of its
/// keys. No record means closed.
/// </summary>
public sealed record ProviderAccessRecord(
    Guid Id,
    Guid TenantId,
    Guid? ApiKeyId,
    string Provider,
    bool IsOpen);
