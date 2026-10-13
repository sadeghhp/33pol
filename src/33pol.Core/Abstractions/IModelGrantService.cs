using Pol33.Core.Identity;

namespace Pol33.Core.Abstractions;

public interface IModelGrantService
{
    Task<bool> IsModelAllowedAsync(
        Guid tenantId,
        Guid apiKeyId,
        string canonicalModelId,
        CancellationToken cancellationToken = default);

    /// <summary>The same decision with the rule that made it, for a refusal that names its cause.</summary>
    Task<ModelAccessDecision> EvaluateAsync(
        Guid tenantId,
        Guid apiKeyId,
        string canonicalModelId,
        CancellationToken cancellationToken = default);

    void InvalidateTenantGrants(Guid tenantId);

    /// <summary>Drops the cached provider switches of a tenant and its keys.</summary>
    void InvalidateProviderAccess(Guid tenantId);

    void InvalidateApiKeyGrants(Guid apiKeyId);
}
