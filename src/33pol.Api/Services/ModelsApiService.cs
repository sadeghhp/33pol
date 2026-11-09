using Pol33.Api.Models;
using Pol33.Core.Abstractions;
using Pol33.Core.Errors;
using Pol33.Core.Identity;
using Pol33.Core.Models;

namespace Pol33.Api.Services;

public sealed class ModelsApiService(
    IModelRegistry registry,
    IBackendHealthStore healthStore,
    IModelGrantService modelGrants)
{
    public OpenAiModelListResponse ListHealthyModels(string? provider = null) =>
        ListHealthyModelsCore(model => OfProvider(model, provider));

    /// <summary>
    /// Whether <paramref name="model"/> is listed on a route scoped to <paramref name="provider"/>
    /// (<c>/openrouter/v1/models</c>). Every model is, on an unscoped route.
    /// </summary>
    private static bool OfProvider(ModelConfig model, string? provider) =>
        provider is null || string.Equals(ModelProviders.Resolve(model), provider, StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// Listing for callers with no usable credential on a gateway that requires one.
    /// <c>data</c> keeps the OpenAI shape and holds only the models the caller can actually use
    /// (public ones). <c>models</c> is a minimal inventory of every healthy model with an
    /// <c>api_key_required</c> flag, so the caller can see what exists and that a key is needed.
    /// </summary>
    public OpenAiModelListResponse ListAnonymousHealthyModels(string? provider = null)
    {
        var healthy = registry.GetAllModels()
            .Where(model => model.IsInService() && healthStore.IsBackendHealthy(model.Id) && OfProvider(model, provider))
            .ToList();

        return new OpenAiModelListResponse
        {
            Data = healthy
                .Where(model => model.AllowsPublicGatewayAccess())
                .Select(model => OpenAiModelMapper.ToResponse(model, available: true))
                .ToList(),
            Models = healthy
                .Select(model => new ModelAvailabilityHint
                {
                    Id = model.Id,
                    ApiKeyRequired = !model.AllowsPublicGatewayAccess(),
                })
                .ToList(),
        };
    }

    public async Task<OpenAiModelListResponse> ListHealthyModelsAsync(
        Guid tenantId,
        Guid apiKeyId,
        CancellationToken cancellationToken = default,
        string? provider = null)
    {
        var allowed = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var model in registry.GetAllModels())
        {
            if (!model.IsInService() || !healthStore.IsBackendHealthy(model.Id) || !OfProvider(model, provider))
            {
                continue;
            }

            if (model.AllowsPublicGatewayAccess())
            {
                allowed.Add(model.Id);
                continue;
            }

            if (await modelGrants.IsModelAllowedAsync(tenantId, apiKeyId, model.Id, cancellationToken)
                    .ConfigureAwait(false))
            {
                allowed.Add(model.Id);
            }
        }

        return ListHealthyModelsCore(model => allowed.Contains(model.Id));
    }

    public (OpenAiModelResponse? Model, ErrorResult? Error) TryGetModel(string name, string? provider = null) =>
        TryGetModelCore(name, _ => true, provider);

    public (OpenAiModelResponse? Model, ErrorResult? Error) TryGetPublicModel(string name, string? provider = null)
    {
        if (!registry.TryGetModel(name, out var model) || model is null || !model.IsInService() || !model.AllowsPublicGatewayAccess() || !OfProvider(model, provider))
        {
            return (null, ErrorResult.FromCode(
                GatewayErrorCode.ModelNotFound,
                $"Model '{name}' not found",
                "invalid_request_error"));
        }

        return TryGetModelCore(name, id => string.Equals(id, model.Id, StringComparison.OrdinalIgnoreCase));
    }

    public async Task<(OpenAiModelResponse? Model, ErrorResult? Error)> TryGetModelAsync(
        string name,
        Guid tenantId,
        Guid apiKeyId,
        CancellationToken cancellationToken = default,
        string? provider = null)
    {
        if (!registry.TryGetModel(name, out var model) || model is null || !model.IsInService() || !OfProvider(model, provider))
        {
            return (null, ErrorResult.FromCode(
                GatewayErrorCode.ModelNotFound,
                $"Model '{name}' not found",
                "invalid_request_error"));
        }

        if (!model.AllowsPublicGatewayAccess() &&
            !await modelGrants.IsModelAllowedAsync(tenantId, apiKeyId, model.Id, cancellationToken)
                .ConfigureAwait(false))
        {
            return (null, ErrorResult.FromCode(
                GatewayErrorCode.ModelNotFound,
                $"Model '{name}' not found",
                "invalid_request_error"));
        }

        return TryGetModelCore(name, id => string.Equals(id, model.Id, StringComparison.OrdinalIgnoreCase));
    }

    private OpenAiModelListResponse ListHealthyModelsCore(Func<ModelConfig, bool> includeModel)
    {
        var data = registry.GetAllModels()
            .Where(model => model.IsInService() && healthStore.IsBackendHealthy(model.Id) && includeModel(model))
            .Select(model => OpenAiModelMapper.ToResponse(model, available: true))
            .ToList();

        return new OpenAiModelListResponse { Data = data };
    }

    private (OpenAiModelResponse? Model, ErrorResult? Error) TryGetModelCore(
        string name,
        Func<string, bool> includeModel,
        string? provider = null)
    {
        // A stopped route — or one with no backend in service — is invisible here for the same
        // reason it is absent from the listing: the
        // gateway will not forward to it, so reporting it as an available model would hand callers a
        // model id that answers 404 on first use.
        if (!registry.TryGetModel(name, out var model) || model is null || !model.IsInService() || !OfProvider(model, provider))
        {
            return (null, ErrorResult.FromCode(
                GatewayErrorCode.ModelNotFound,
                $"Model '{name}' not found",
                "invalid_request_error"));
        }

        if (!includeModel(model.Id))
        {
            return (null, ErrorResult.FromCode(
                GatewayErrorCode.ModelNotFound,
                $"Model '{name}' not found",
                "invalid_request_error"));
        }

        var available = healthStore.IsBackendHealthy(model.Id);
        return (OpenAiModelMapper.ToResponse(model, available), null);
    }
}
