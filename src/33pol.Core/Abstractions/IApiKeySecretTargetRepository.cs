using Pol33.Core.Identity;

namespace Pol33.Core.Abstractions;

/// <summary>Stores where each key's secret value lives outside the gateway (see <see cref="ApiKeySecretTarget"/>).</summary>
public interface IApiKeySecretTargetRepository
{
    Task<ApiKeySecretTarget?> GetAsync(Guid apiKeyId, CancellationToken cancellationToken = default);

    /// <summary>Every binding of the tenant's keys, for the key list.</summary>
    Task<IReadOnlyList<ApiKeySecretTarget>> ListByTenantAsync(Guid tenantId, CancellationToken cancellationToken = default);

    /// <summary>Creates or replaces the key's binding.</summary>
    Task<ApiKeySecretTarget> SetAsync(ApiKeySecretTarget target, CancellationToken cancellationToken = default);

    /// <returns>False when the key had no binding.</returns>
    Task<bool> DeleteAsync(Guid apiKeyId, CancellationToken cancellationToken = default);

    /// <summary>
    /// Moves the binding from a rotated key to its successor and records the push. Replaces any
    /// binding the successor already had.
    /// </summary>
    Task<ApiKeySecretTarget> MoveAsync(
        Guid fromApiKeyId,
        Guid toApiKeyId,
        DateTimeOffset pushedAt,
        string pushedKeyPrefix,
        CancellationToken cancellationToken = default);
}
