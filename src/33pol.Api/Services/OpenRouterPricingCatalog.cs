using System.Collections.Concurrent;
using System.Net.Http.Headers;
using System.Text.Json;
using Microsoft.Extensions.Logging;
using Pol33.Core.Http;

namespace Pol33.Api.Services;

/// <summary>
/// OpenRouter's per-model <c>pricing</c> objects, read from its <c>GET /api/v1/models</c> catalogue
/// and kept for ten minutes, so <c>GET /openrouter/v1/models</c> can name each model's list price.
/// </summary>
/// <remarks>
/// <para>The objects are kept exactly as OpenRouter sent them: its prices are decimal strings in USD
/// per token, and a caller that bills from them (easy-agent-api's rate cards) parses them itself.
/// A model OpenRouter lists without a <c>pricing</c> object has none here; nothing is ever read as
/// zero.</para>
/// <para>A failed read is not kept, so the next listing tries again; the last good catalogue is
/// served until then only while it is still fresh.</para>
/// </remarks>
public sealed class OpenRouterPricingCatalog(
    IHttpClientFactory httpClients,
    ILogger<OpenRouterPricingCatalog> logger,
    TimeProvider? time = null)
{
    internal static readonly TimeSpan Ttl = TimeSpan.FromMinutes(10);
    private static readonly TimeSpan FetchTimeout = TimeSpan.FromSeconds(20);

    private readonly TimeProvider _time = time ?? TimeProvider.System;
    private readonly ConcurrentDictionary<string, (IReadOnlyDictionary<string, JsonElement> Pricing, DateTimeOffset ExpiresAt)> _byCatalogUrl =
        new(StringComparer.OrdinalIgnoreCase);

    // One read per catalogue at a time: concurrent listings wait for it rather than each fetching
    // OpenRouter's whole model list.
    private readonly SemaphoreSlim _fetchGate = new(1, 1);

    /// <summary>
    /// <c>{model id: pricing}</c> from the catalogue under <paramref name="backendUrl"/>
    /// (<c>{backend url}/v1/models</c>), or null when it could not be read.
    /// </summary>
    public async Task<IReadOnlyDictionary<string, JsonElement>?> GetAsync(
        string backendUrl,
        string? bearerToken,
        CancellationToken cancellationToken)
    {
        if (!TryBuildCatalogUri(backendUrl, out var uri))
        {
            return null;
        }

        var key = uri.AbsoluteUri;
        if (TryGetFresh(key, out var cached))
        {
            return cached;
        }

        await _fetchGate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            if (TryGetFresh(key, out cached))
            {
                return cached;
            }

            var pricing = await FetchAsync(uri, bearerToken, cancellationToken).ConfigureAwait(false);
            if (pricing is not null)
            {
                _byCatalogUrl[key] = (pricing, _time.GetUtcNow() + Ttl);
            }

            return pricing;
        }
        finally
        {
            _fetchGate.Release();
        }
    }

    private bool TryGetFresh(string key, out IReadOnlyDictionary<string, JsonElement> pricing)
    {
        if (_byCatalogUrl.TryGetValue(key, out var entry) && entry.ExpiresAt > _time.GetUtcNow())
        {
            pricing = entry.Pricing;
            return true;
        }

        pricing = null!;
        return false;
    }

    private async Task<IReadOnlyDictionary<string, JsonElement>?> FetchAsync(
        Uri uri,
        string? bearerToken,
        CancellationToken cancellationToken)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, uri);
        if (!string.IsNullOrWhiteSpace(bearerToken))
        {
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", bearerToken);
        }

        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(FetchTimeout);
        try
        {
            using var response = await httpClients
                .CreateClient(UpstreamHttpClientNames.Inference)
                .SendAsync(request, timeout.Token)
                .ConfigureAwait(false);
            if (!response.IsSuccessStatusCode)
            {
                logger.LogWarning(
                    "OpenRouter model catalogue answered {StatusCode}; model prices are not listed",
                    (int)response.StatusCode);
                return null;
            }

            await using var stream = await response.Content.ReadAsStreamAsync(timeout.Token).ConfigureAwait(false);
            using var json = await JsonDocument.ParseAsync(stream, cancellationToken: timeout.Token).ConfigureAwait(false);
            return Parse(json.RootElement);
        }
        catch (Exception ex) when (
            ex is HttpRequestException or TaskCanceledException or JsonException &&
            !cancellationToken.IsCancellationRequested)
        {
            // The type only: an HTTP error message can carry the upstream URL, never the token.
            logger.LogWarning(
                "OpenRouter model catalogue could not be read ({Error}); model prices are not listed",
                ex.GetType().Name);
            return null;
        }
    }

    /// <summary>
    /// <c>data[].id</c> → <c>data[].pricing</c> for every entry whose pricing is an object, each
    /// object copied unchanged.
    /// </summary>
    internal static IReadOnlyDictionary<string, JsonElement> Parse(JsonElement root)
    {
        var result = new Dictionary<string, JsonElement>(StringComparer.Ordinal);
        if (root.ValueKind != JsonValueKind.Object ||
            !root.TryGetProperty("data", out var data) ||
            data.ValueKind != JsonValueKind.Array)
        {
            return result;
        }

        foreach (var item in data.EnumerateArray())
        {
            if (item.ValueKind == JsonValueKind.Object &&
                item.TryGetProperty("id", out var id) && id.ValueKind == JsonValueKind.String &&
                !string.IsNullOrWhiteSpace(id.GetString()) &&
                item.TryGetProperty("pricing", out var pricing) && pricing.ValueKind == JsonValueKind.Object)
            {
                result[id.GetString()!] = pricing.Clone();
            }
        }

        return result;
    }

    /// <summary><c>{backend url}/v1/models</c>, as the endpoint list builds its URL.</summary>
    internal static bool TryBuildCatalogUri(string backendUrl, out Uri uri)
    {
        uri = null!;
        if (string.IsNullOrWhiteSpace(backendUrl) ||
            !Uri.TryCreate(backendUrl.TrimEnd('/') + "/", UriKind.Absolute, out var baseUri) ||
            (baseUri.Scheme != Uri.UriSchemeHttp && baseUri.Scheme != Uri.UriSchemeHttps))
        {
            return false;
        }

        uri = new Uri(baseUri, "v1/models");
        return true;
    }
}
