using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Pol33.Api.Models;
using Pol33.Api.Services;
using Pol33.Core.Abstractions;
using Pol33.Core.Errors;
using Pol33.Core.Identity;
using Pol33.Core.Models;
using Pol33.Core.Routing;
using Pol33.Core.Security;
using Pol33.Security.Identity;
using System.Security.Claims;

namespace Pol33.Api.Endpoints;

public static class ModelsEndpoints
{
    public static IEndpointRouteBuilder MapModelsEndpoints(this IEndpointRouteBuilder endpoints)
    {
        var group = endpoints.MapGroup("")
            .RequireAuthorization(GatewayAuthPolicies.Inference);

        group.MapGet("/v1/models", ListModels);
        group.MapGet("/v1/models/{model}", GetModel);
        return endpoints;
    }

    private static async Task<IResult> ListModels(
        HttpContext httpContext,
        ModelsApiService modelsApi,
        IGatewayAuthenticationState authState,
        IErrorResponseWriter errors,
        IModelRegistry registry,
        IUpstreamBearerTokenResolver tokens,
        OpenRouterPricingCatalog pricing)
    {
        // /openrouter/v1/models lists OpenRouter's models only, each with OpenRouter's price.
        var provider = ProviderRouteScope.Get(httpContext.Items);
        OpenAiModelListResponse list;
        if (!TryResolveCallerIds(httpContext, out var tenantId, out var apiKeyId))
        {
            list = authState.IsAuthenticationRequired
                ? modelsApi.ListAnonymousHealthyModels(provider)
                : modelsApi.ListHealthyModels(provider);
        }
        else
        {
            list = await modelsApi
                .ListHealthyModelsAsync(tenantId, apiKeyId, httpContext.RequestAborted, provider)
                .ConfigureAwait(false);
        }

        if (string.Equals(provider, ModelProviders.OpenRouter, StringComparison.OrdinalIgnoreCase))
        {
            await AttachOpenRouterPricingAsync(list.Data, registry, tokens, pricing, httpContext.RequestAborted)
                .ConfigureAwait(false);
        }

        return Results.Json(list);
    }

    /// <summary>
    /// Sets each listed model's <c>pricing</c> to OpenRouter's catalogue entry for the model it is
    /// sent to upstream (its OpenRouter backend's upstream model, else its own id). A model with no
    /// such entry keeps none.
    /// </summary>
    internal static async Task AttachOpenRouterPricingAsync(
        IReadOnlyList<OpenAiModelResponse> models,
        IModelRegistry registry,
        IUpstreamBearerTokenResolver tokens,
        OpenRouterPricingCatalog pricing,
        CancellationToken cancellationToken)
    {
        foreach (var listed in models)
        {
            if (!registry.TryGetModel(listed.Id, out var model) || model is null)
            {
                continue;
            }

            var backends = model.GetBackends()
                .Where(b => b.IsServing() &&
                            string.Equals(ModelProviders.ResolveBackend(model, b), ModelProviders.OpenRouter, StringComparison.OrdinalIgnoreCase))
                .ToList();
            var backend = backends.FirstOrDefault(b => !b.IsStandby()) ?? backends.FirstOrDefault();
            if (backend is null)
            {
                continue;
            }

            var catalog = await pricing
                .GetAsync(backend.Url, tokens.ResolveBearerToken(backend.UpstreamAuth), cancellationToken)
                .ConfigureAwait(false);
            var upstreamId = string.IsNullOrWhiteSpace(backend.UpstreamModel) ? model.Id : backend.UpstreamModel;
            if (catalog is not null && catalog.TryGetValue(upstreamId, out var price))
            {
                listed.Pricing = price;
            }
        }
    }

    private static async Task<IResult> GetModel(
        string model,
        HttpContext httpContext,
        ModelsApiService modelsApi,
        IGatewayAuthenticationState authState,
        IErrorResponseWriter errors)
    {
        var provider = ProviderRouteScope.Get(httpContext.Items);
        if (!TryResolveCallerIds(httpContext, out var tenantId, out var apiKeyId))
        {
            if (authState.IsAuthenticationRequired)
            {
                var (publicResponse, publicError) = modelsApi.TryGetPublicModel(model, provider);
                if (publicError is not null)
                {
                    return Results.Json(publicError, statusCode: StatusCodes.Status404NotFound);
                }

                return Results.Json(publicResponse);
            }

            var (syncResponse, syncError) = modelsApi.TryGetModel(model, provider);
            if (syncError is not null)
            {
                return Results.Json(syncError, statusCode: StatusCodes.Status404NotFound);
            }

            return Results.Json(syncResponse);
        }

        var (response, error) = await modelsApi
            .TryGetModelAsync(model, tenantId, apiKeyId, httpContext.RequestAborted, provider)
            .ConfigureAwait(false);
        if (error is not null)
        {
            return Results.Json(error, statusCode: StatusCodes.Status404NotFound);
        }

        return Results.Json(response);
    }

    private static bool TryResolveCallerIds(HttpContext context, out Guid tenantId, out Guid apiKeyId)
    {
        tenantId = default;
        apiKeyId = default;

        if (context.GetTenantContext() is TenantContext tenant &&
            Guid.TryParse(tenant.TenantId, out tenantId) &&
            Guid.TryParse(tenant.ApiKeyId, out apiKeyId))
        {
            return true;
        }

        if (context.User.Identity?.IsAuthenticated == true &&
            Guid.TryParse(context.User.FindFirstValue(GatewayAuthClaims.TenantId), out tenantId) &&
            Guid.TryParse(context.User.FindFirstValue(GatewayAuthClaims.ApiKeyId), out apiKeyId))
        {
            return true;
        }

        return false;
    }

    private static IResult Unauthorized(IErrorResponseWriter errors)
    {
        var response = errors.Write(GatewayErrorCode.InvalidApiKey);
        return Results.Content(response.Json, "application/json", statusCode: response.HttpStatusCode);
    }
}
