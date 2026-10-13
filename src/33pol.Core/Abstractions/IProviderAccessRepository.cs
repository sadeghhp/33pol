using Pol33.Core.Identity;

namespace Pol33.Core.Abstractions;

public interface IProviderAccessRepository
{
    /// <summary>Every provider switch of a tenant: its own and those of its keys.</summary>
    Task<IReadOnlyList<ProviderAccessRecord>> ListByTenantAsync(
        Guid tenantId,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Opens or closes a provider for a tenant (<paramref name="apiKeyId"/> null) or one of its keys.
    /// </summary>
    /// <returns>What the switch was before; false when it had never been set.</returns>
    Task<bool> SetAsync(
        Guid tenantId,
        Guid? apiKeyId,
        string provider,
        bool isOpen,
        CancellationToken cancellationToken = default);
}
