using Pol33.Core.Abstractions;
using Pol33.Core.Identity;
using Pol33.Core.Models;

namespace Pol33.Security.Services;

/// <summary>
/// Opens and closes paid providers for a tenant and its keys, and answers what the access rules
/// would decide for one key and one model.
/// </summary>
public sealed class ProviderAccessAdminService : IProviderAccessAdminService
{
    private readonly IProviderAccessRepository _providerAccess;
    private readonly IModelGrantRepository _tenantGrants;
    private readonly IApiKeyModelGrantRepository _apiKeyGrants;
    private readonly IApiKeyRepository _apiKeys;
    private readonly IModelRegistry _registry;
    private readonly IModelGrantService _grantService;

    public ProviderAccessAdminService(
        IProviderAccessRepository providerAccess,
        IModelGrantRepository tenantGrants,
        IApiKeyModelGrantRepository apiKeyGrants,
        IApiKeyRepository apiKeys,
        IModelRegistry registry,
        IModelGrantService grantService)
    {
        _providerAccess = providerAccess;
        _tenantGrants = tenantGrants;
        _apiKeyGrants = apiKeyGrants;
        _apiKeys = apiKeys;
        _registry = registry;
        _grantService = grantService;
    }

    public async Task<ProviderAccessResponse> GetTenantAccessAsync(
        Guid tenantId,
        CancellationToken cancellationToken = default)
    {
        var access = await _providerAccess.ListByTenantAsync(tenantId, cancellationToken).ConfigureAwait(false);
        return Describe(access, apiKeyId: null);
    }

    public async Task<ProviderAccessChange> SetTenantAccessAsync(
        Guid tenantId,
        string provider,
        bool open,
        CancellationToken cancellationToken = default)
    {
        var paid = RequirePaidProvider(provider);
        var previous = await _providerAccess.SetAsync(tenantId, null, paid, open, cancellationToken)
            .ConfigureAwait(false);
        _grantService.InvalidateProviderAccess(tenantId);
        return new ProviderAccessChange(paid, open, previous);
    }

    public async Task<ProviderAccessResponse> GetApiKeyAccessAsync(
        Guid tenantId,
        Guid apiKeyId,
        CancellationToken cancellationToken = default)
    {
        await RequireInferenceKeyAsync(tenantId, apiKeyId, cancellationToken).ConfigureAwait(false);
        var access = await _providerAccess.ListByTenantAsync(tenantId, cancellationToken).ConfigureAwait(false);
        return Describe(access, apiKeyId);
    }

    public async Task<ProviderAccessChange> SetApiKeyAccessAsync(
        Guid tenantId,
        Guid apiKeyId,
        string provider,
        bool open,
        CancellationToken cancellationToken = default)
    {
        var paid = RequirePaidProvider(provider);
        await RequireInferenceKeyAsync(tenantId, apiKeyId, cancellationToken).ConfigureAwait(false);

        // Closing is always allowed. Opening a key under a closed tenant would do nothing now and
        // take effect by surprise the day an operator opens the tenant.
        if (open)
        {
            var access = await _providerAccess.ListByTenantAsync(tenantId, cancellationToken).ConfigureAwait(false);
            if (!ModelGrantEvaluator.IsProviderOpen(access, null, paid))
            {
                throw new InvalidOperationException(
                    $"The tenant is not opened for {ModelProviders.DisplayName(paid)}. An operator has to open "
                    + "the tenant before one of its keys can be opened.");
            }
        }

        var previous = await _providerAccess.SetAsync(tenantId, apiKeyId, paid, open, cancellationToken)
            .ConfigureAwait(false);
        _grantService.InvalidateProviderAccess(tenantId);
        return new ProviderAccessChange(paid, open, previous);
    }

    /// <remarks>
    /// Read from the database, not through the request path's cache, so the answer is the one a
    /// change made a moment ago will produce.
    /// </remarks>
    public async Task<AccessCheckResponse> CheckAsync(
        Guid tenantId,
        Guid apiKeyId,
        string model,
        CancellationToken cancellationToken = default)
    {
        await RequireInferenceKeyAsync(tenantId, apiKeyId, cancellationToken).ConfigureAwait(false);

        var name = model?.Trim() ?? string.Empty;
        if (name.Length == 0 || !_registry.TryGetModel(name, out var config) || config is null)
        {
            return new AccessCheckResponse
            {
                Allowed = false,
                Reason = "model_not_found",
                Message = $"No model named '{name}' is registered.",
            };
        }

        var provider = ModelProviders.Resolve(config);
        var decision = ModelGrantEvaluator.Evaluate(
            await _tenantGrants.ListByTenantAsync(tenantId, cancellationToken).ConfigureAwait(false),
            await _apiKeyGrants.ListByApiKeyAsync(apiKeyId, cancellationToken).ConfigureAwait(false),
            await _providerAccess.ListByTenantAsync(tenantId, cancellationToken).ConfigureAwait(false),
            apiKeyId,
            config.Id,
            provider);

        // The rules can pass a model the gateway still will not serve; saying "allowed" for it
        // would send the operator looking in the wrong place.
        var stopped = decision.IsAllowed && config.IsStopped();
        return new AccessCheckResponse
        {
            Allowed = decision.IsAllowed && !stopped,
            Reason = stopped ? "model_stopped" : decision.Refusal.ToReason(),
            Message = stopped
                ? $"The API key may call '{config.Id}', but the model has been stopped by an administrator."
                : decision.Describe(config.Id),
            ModelId = config.Id,
            Provider = provider,
            Rule = decision.Rule,
        };
    }

    private static ProviderAccessResponse Describe(IReadOnlyList<ProviderAccessRecord> access, Guid? apiKeyId) =>
        new()
        {
            Providers = ModelProviders.All
                .Select(provider => new ProviderAccessItem
                {
                    Provider = provider,
                    DisplayName = ModelProviders.DisplayName(provider),
                    Paid = ModelProviders.IsPaid(provider),
                    Open = ModelGrantEvaluator.IsProviderOpen(access, apiKeyId, provider),
                    TenantOpen = ModelGrantEvaluator.IsProviderOpen(access, null, provider),
                    OpenKeyCount = access.Count(a =>
                        a.ApiKeyId is not null && a.IsOpen &&
                        string.Equals(a.Provider, provider, StringComparison.OrdinalIgnoreCase)),
                })
                .ToList(),
        };

    private static string RequirePaidProvider(string provider)
    {
        if (!ModelProviders.TryNormalize(provider, out var normalized, out var error) || normalized is null)
        {
            throw new ArgumentException(error ?? "A provider is required.", nameof(provider));
        }

        if (!ModelProviders.IsPaid(normalized))
        {
            throw new ArgumentException(
                "Self-hosted models have no switch: a key reaches them through its model list alone.",
                nameof(provider));
        }

        return normalized;
    }

    private async Task RequireInferenceKeyAsync(Guid tenantId, Guid apiKeyId, CancellationToken cancellationToken)
    {
        var key = await _apiKeys.GetByIdAsync(apiKeyId, cancellationToken).ConfigureAwait(false)
            ?? throw new KeyNotFoundException($"API key '{apiKeyId}' was not found.");

        if (key.TenantId != tenantId)
        {
            throw new UnauthorizedAccessException("API key does not belong to the current tenant.");
        }

        if (key.Role is not ApiKeyRole.Inference and not ApiKeyRole.Both)
        {
            throw new InvalidOperationException("Provider access applies only to inference API keys.");
        }
    }
}
