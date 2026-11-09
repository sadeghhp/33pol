using System.Collections.Concurrent;
using System.Net.Http.Headers;
using System.Security.Claims;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Pol33.Core.Abstractions;
using Pol33.Core.Errors;
using Pol33.Core.Http;
using Pol33.Core.Identity;
using Pol33.Core.Models;
using Pol33.Core.Providers;
using Pol33.Core.Routing;
using Pol33.Core.Security;
using Pol33.Security.Identity;

namespace Pol33.Api.Endpoints;

/// <summary>
/// What a caller key can read about its own standing at a paid provider: <c>GET /v1/key</c>, in the
/// shape of OpenRouter's own <c>GET /api/v1/key</c>, and OpenRouter's per-model endpoint list.
/// </summary>
/// <remarks>
/// <para>A caller that used to hold an OpenRouter key polled OpenRouter's <c>/key</c> for how much
/// it had left. Behind the gateway that figure is the gateway's own: the monthly cap set for the
/// key or its tenant, and what the ledger counted against it. The answer names only the caller's
/// own tenant and key, plus the one account-level figure every tenant shares — the provider
/// account's remaining credit, as the gateway last read it.</para>
/// </remarks>
public static class CallerProviderEndpoints
{
    public static IEndpointRouteBuilder MapCallerProviderEndpoints(this IEndpointRouteBuilder endpoints)
    {
        var group = endpoints.MapGroup("")
            .RequireAuthorization(GatewayAuthPolicies.Inference);

        group.MapGet("/v1/key", GetKey);
        group.MapGet("/v1/models/{author}/{slug}/endpoints", GetModelEndpoints);
        return endpoints;
    }

    private static async Task<IResult> GetKey(
        HttpContext httpContext,
        string? provider,
        IProviderSpendCapService spendCaps,
        IServiceProvider services,
        IErrorResponseWriter errors)
    {
        if (!TryResolveCallerIds(httpContext, out var tenantId, out var apiKeyId))
        {
            return Error(httpContext, errors.Write(GatewayErrorCode.InvalidApiKey));
        }

        // The prefix names the provider (/openrouter/v1/key); otherwise ?provider=, OpenRouter by default.
        var requested = ProviderRouteScope.Get(httpContext.Items) ??
                        (string.IsNullOrWhiteSpace(provider) ? ModelProviders.OpenRouter : provider);
        if (!ModelProviders.TryGetPaid(requested, out var definition))
        {
            return Error(httpContext, errors.Write(
                GatewayErrorCode.InvalidJson,
                message: $"provider '{requested}' is not a paid provider. Expected one of: {string.Join(", ", ModelProviders.Paid.Select(p => p.Id))}.",
                param: "provider"));
        }

        var status = await spendCaps
            .GetKeySpendStatusAsync(tenantId, apiKeyId, definition.Id, httpContext.RequestAborted)
            .ConfigureAwait(false);

        var open = false;
        await using (var scope = services.CreateAsyncScope())
        {
            var grants = scope.ServiceProvider.GetService<IModelGrantService>();
            open = grants is not null && await grants
                .IsProviderOpenAsync(tenantId, apiKeyId, definition.Id, httpContext.RequestAborted)
                .ConfigureAwait(false);
        }

        var account = services.GetService<ProviderStatusStore>()?.GetBalance(definition.Id);
        return Results.Json(new CallerKeyResponse(BuildKeyData(definition.Id, status, open, account)));
    }

    /// <summary>The <c>data</c> object of <c>GET /v1/key</c>.</summary>
    /// <remarks>
    /// <c>limit</c> is the cap that would refuse the key first: of the key's own and its tenant's,
    /// the one with less left. <c>usage*</c> is the spend counted against that cap — the tenant's
    /// whole spend when it is the tenant's cap — and the key's own spend when neither is set.
    /// </remarks>
    internal static CallerKeyData BuildKeyData(
        string provider,
        ProviderKeySpendStatus status,
        bool providerOpen,
        ProviderBalanceReading? account)
    {
        var scope = status.BindingScope;
        var (limit, spend) = scope switch
        {
            ProviderSpendScope.Tenant => (status.TenantCapUsd, status.TenantSpend),
            ProviderSpendScope.ApiKey => (status.KeyCapUsd, status.KeySpend),
            _ => ((decimal?)null, status.KeySpend),
        };

        return new CallerKeyData
        {
            Provider = provider,
            ProviderOpen = providerOpen,
            Limit = limit,
            LimitRemaining = limit is { } cap ? Math.Max(0m, cap - spend.Monthly) : null,
            LimitScope = scope switch
            {
                ProviderSpendScope.Tenant => "tenant",
                ProviderSpendScope.ApiKey => "api_key",
                _ => null,
            },
            Usage = spend.Monthly,
            UsageDaily = spend.Daily,
            UsageWeekly = spend.Weekly,
            UsageMonthly = spend.Monthly,
            KeyLimit = status.KeyCapUsd,
            KeyUsageMonthly = status.KeySpend.Monthly,
            TenantLimit = status.TenantCapUsd,
            TenantUsageMonthly = status.TenantSpend.Monthly,
            AccountCreditRemainingUsd = account?.Remaining,
            AccountCreditReadAt = account?.ReadAt,
        };
    }

    /// <summary>
    /// OpenRouter's <c>GET /api/v1/models/{author}/{slug}/endpoints</c> for a model the key may
    /// call: which upstream providers serve it, with their context lengths. Read-only and free.
    /// </summary>
    /// <remarks>
    /// Not found for a model that is not registered, not OpenRouter's, or not available to the key,
    /// so the route never says more about the registry than <c>GET /v1/models</c> does.
    /// </remarks>
    private static async Task<IResult> GetModelEndpoints(
        string author,
        string slug,
        HttpContext httpContext,
        IModelRegistry registry,
        IGatewayAuthenticationState authState,
        IUpstreamBearerTokenResolver tokens,
        IHttpClientFactory httpClients,
        ProviderModelEndpointsCache cache,
        IServiceProvider services,
        IErrorResponseWriter errors,
        ILoggerFactory loggers)
    {
        var id = author + "/" + slug;
        var notFound = errors.Write(GatewayErrorCode.ModelNotFound, message: $"Model '{id}' not found.");

        var hasCaller = TryResolveCallerIds(httpContext, out var tenantId, out var apiKeyId);
        if (authState.IsAuthenticationRequired && !hasCaller)
        {
            return Error(httpContext, errors.Write(GatewayErrorCode.InvalidApiKey));
        }

        if (!registry.TryGetModel(id, out var model) || model is null || !model.IsInService() ||
            !string.Equals(ModelProviders.Resolve(model), ModelProviders.OpenRouter, StringComparison.OrdinalIgnoreCase))
        {
            return Error(httpContext, notFound);
        }

        if (authState.IsAuthenticationRequired && !model.AllowsPublicGatewayAccess())
        {
            await using var scope = services.CreateAsyncScope();
            var grants = scope.ServiceProvider.GetRequiredService<IModelGrantService>();
            var access = await grants
                .EvaluateAsync(tenantId, apiKeyId, model.Id, httpContext.RequestAborted)
                .ConfigureAwait(false);
            if (!access.IsAllowed)
            {
                return Error(httpContext, notFound);
            }
        }

        var backend = model.GetBackends().FirstOrDefault(b =>
            b.IsServing() && !b.IsStandby() &&
            string.Equals(ModelProviders.ResolveBackend(model, b), ModelProviders.OpenRouter, StringComparison.OrdinalIgnoreCase));
        if (backend is null)
        {
            return Error(httpContext, errors.Write(
                GatewayErrorCode.BackendUnhealthy,
                message: $"Model '{model.Id}' has no OpenRouter backend in service."));
        }

        var upstreamId = string.IsNullOrWhiteSpace(backend.UpstreamModel) ? model.Id : backend.UpstreamModel;
        if (cache.TryGet(upstreamId, out var cached))
        {
            return Results.Bytes(cached.Body, cached.ContentType);
        }

        if (!TryBuildEndpointsUri(backend.Url, upstreamId, out var uri))
        {
            return Error(httpContext, notFound);
        }

        using var request = new HttpRequestMessage(HttpMethod.Get, uri);
        var token = tokens.ResolveBearerToken(backend.UpstreamAuth);
        if (!string.IsNullOrWhiteSpace(token))
        {
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        }

        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(httpContext.RequestAborted);
        timeout.CancelAfter(TimeSpan.FromSeconds(15));
        try
        {
            using var response = await httpClients
                .CreateClient(UpstreamHttpClientNames.Inference)
                .SendAsync(request, timeout.Token)
                .ConfigureAwait(false);
            var body = await response.Content.ReadAsByteArrayAsync(timeout.Token).ConfigureAwait(false);
            var contentType = response.Content.Headers.ContentType?.ToString() ?? "application/json";
            if (response.IsSuccessStatusCode)
            {
                cache.Set(upstreamId, new ProviderModelEndpointsCache.Entry(body, contentType));
                return Results.Bytes(body, contentType);
            }

            // A refusal is passed on with its own status; its body is the provider's error JSON.
            return Results.Content(
                System.Text.Encoding.UTF8.GetString(body),
                contentType,
                System.Text.Encoding.UTF8,
                (int)response.StatusCode);
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException && !httpContext.RequestAborted.IsCancellationRequested)
        {
            // The type only: an HTTP error message can carry the upstream URL, never the token.
            loggers.CreateLogger(typeof(CallerProviderEndpoints)).LogWarning(
                "Endpoint list for model {ModelId} could not be read from OpenRouter ({Error})",
                model.Id,
                ex.GetType().Name);
            return Error(httpContext, errors.Write(
                GatewayErrorCode.UpstreamError,
                message: "OpenRouter did not answer the endpoint list request."));
        }
    }

    /// <summary>
    /// <c>{backend url}/v1/models/{author}/{slug}/endpoints</c>, each id segment escaped, refused
    /// when the result would leave the backend's host.
    /// </summary>
    internal static bool TryBuildEndpointsUri(string backendUrl, string upstreamId, out Uri uri)
    {
        uri = null!;
        if (!Uri.TryCreate(backendUrl.TrimEnd('/') + "/", UriKind.Absolute, out var baseUri))
        {
            return false;
        }

        var segments = upstreamId.Split('/');
        if (segments.Length == 0 || segments.Any(s => s.Length == 0 || s is "." or ".."))
        {
            return false;
        }

        var relative = "v1/models/" + string.Join("/", segments.Select(Uri.EscapeDataString)) + "/endpoints";
        var resolved = new Uri(baseUri, relative);
        if (!string.Equals(resolved.Authority, baseUri.Authority, StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }

        uri = resolved;
        return true;
    }

    private static IResult Error(HttpContext context, WrittenErrorResponse response)
    {
        context.Response.Headers[GatewayHeaders.ErrorCode] = response.Body.Error.Code;
        return Results.Content(response.Json, "application/json", statusCode: response.HttpStatusCode);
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

        return context.User.Identity?.IsAuthenticated == true &&
               Guid.TryParse(context.User.FindFirstValue(GatewayAuthClaims.TenantId), out tenantId) &&
               Guid.TryParse(context.User.FindFirstValue(GatewayAuthClaims.ApiKeyId), out apiKeyId);
    }
}

/// <summary>The body of <c>GET /v1/key</c>: OpenRouter's shape, a <c>data</c> object.</summary>
public sealed record CallerKeyResponse([property: JsonPropertyName("data")] CallerKeyData Data);

/// <summary>
/// OpenRouter's <c>/key</c> fields (<c>limit</c>, <c>limit_remaining</c>, <c>usage</c>,
/// <c>usage_daily</c>, <c>usage_weekly</c>, <c>usage_monthly</c>) for the gateway's cap, and the
/// gateway's own beside them. All amounts are USD.
/// </summary>
public sealed record CallerKeyData
{
    [JsonPropertyName("provider")]
    public required string Provider { get; init; }

    /// <summary>Whether the provider is opened for the key and its tenant.</summary>
    [JsonPropertyName("provider_open")]
    public bool ProviderOpen { get; init; }

    [JsonPropertyName("limit")]
    public decimal? Limit { get; init; }

    [JsonPropertyName("limit_remaining")]
    public decimal? LimitRemaining { get; init; }

    /// <summary><c>api_key</c> or <c>tenant</c>: whose cap <c>limit</c> is; null when there is none.</summary>
    [JsonPropertyName("limit_scope")]
    public string? LimitScope { get; init; }

    [JsonPropertyName("usage")]
    public decimal Usage { get; init; }

    [JsonPropertyName("usage_daily")]
    public decimal UsageDaily { get; init; }

    [JsonPropertyName("usage_weekly")]
    public decimal UsageWeekly { get; init; }

    [JsonPropertyName("usage_monthly")]
    public decimal UsageMonthly { get; init; }

    [JsonPropertyName("key_limit")]
    public decimal? KeyLimit { get; init; }

    [JsonPropertyName("key_usage_monthly")]
    public decimal KeyUsageMonthly { get; init; }

    [JsonPropertyName("tenant_limit")]
    public decimal? TenantLimit { get; init; }

    [JsonPropertyName("tenant_usage_monthly")]
    public decimal TenantUsageMonthly { get; init; }

    /// <summary>The shared provider account's remaining credit as last read; what <c>gateway_provider_credit_remaining</c> exports.</summary>
    [JsonPropertyName("account_credit_remaining_usd")]
    public decimal? AccountCreditRemainingUsd { get; init; }

    [JsonPropertyName("account_credit_read_at")]
    public DateTimeOffset? AccountCreditReadAt { get; init; }
}

/// <summary>
/// Endpoint lists already read from OpenRouter, for five minutes. Small and bounded: there are as
/// many entries as OpenRouter models are registered.
/// </summary>
public sealed class ProviderModelEndpointsCache(TimeProvider? time = null)
{
    private const int MaxEntries = 512;
    private static readonly TimeSpan Ttl = TimeSpan.FromMinutes(5);

    private readonly TimeProvider _time = time ?? TimeProvider.System;
    private readonly ConcurrentDictionary<string, (Entry Entry, DateTimeOffset ExpiresAt)> _entries =
        new(StringComparer.OrdinalIgnoreCase);

    public sealed record Entry(byte[] Body, string ContentType);

    public bool TryGet(string upstreamId, out Entry entry)
    {
        if (_entries.TryGetValue(upstreamId, out var cached) && cached.ExpiresAt > _time.GetUtcNow())
        {
            entry = cached.Entry;
            return true;
        }

        entry = null!;
        return false;
    }

    public void Set(string upstreamId, Entry entry)
    {
        if (_entries.Count >= MaxEntries)
        {
            _entries.Clear();
        }

        _entries[upstreamId] = (entry, _time.GetUtcNow() + Ttl);
    }
}
