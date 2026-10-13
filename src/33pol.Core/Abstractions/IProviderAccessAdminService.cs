using Pol33.Core.Models;

namespace Pol33.Core.Abstractions;

public interface IProviderAccessAdminService
{
    Task<ProviderAccessResponse> GetTenantAccessAsync(Guid tenantId, CancellationToken cancellationToken = default);

    Task<ProviderAccessChange> SetTenantAccessAsync(
        Guid tenantId,
        string provider,
        bool open,
        CancellationToken cancellationToken = default);

    Task<ProviderAccessResponse> GetApiKeyAccessAsync(
        Guid tenantId,
        Guid apiKeyId,
        CancellationToken cancellationToken = default);

    Task<ProviderAccessChange> SetApiKeyAccessAsync(
        Guid tenantId,
        Guid apiKeyId,
        string provider,
        bool open,
        CancellationToken cancellationToken = default);

    /// <summary>What the gateway would answer if this key asked for this model now, and why.</summary>
    Task<AccessCheckResponse> CheckAsync(
        Guid tenantId,
        Guid apiKeyId,
        string model,
        CancellationToken cancellationToken = default);
}
