using System.Net.Http.Headers;
using System.Text.Json;
using Pol33.Core.Models;
using Pol33.Core.Providers;

namespace Pol33.Api.Services;

/// <summary>
/// Reads a paid provider's remaining credit with the company key. These are account endpoints,
/// not inference: they cost nothing.
/// </summary>
public sealed class ProviderBalanceReader(HttpClient http)
{
    public async Task<ProviderBalanceReading> ReadAsync(
        ModelProviderDefinition provider,
        string apiKey,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(provider);
        var baseUrl = provider.UpstreamBaseUrl.TrimEnd('/');

        switch (provider.Balance)
        {
            case ProviderBalanceKind.OpenRouter:
            {
                using var key = await GetAsync($"{baseUrl}/v1/key", apiKey, cancellationToken).ConfigureAwait(false);
                if (!ProviderBalanceParser.TryParseOpenRouterKey(key.RootElement, out var reading, out var hasLimit))
                {
                    throw new InvalidOperationException("The provider's key endpoint returned no usage figures.");
                }

                if (hasLimit)
                {
                    return reading;
                }

                // A key without a limit of its own spends the account's credits.
                using var credits = await GetAsync($"{baseUrl}/v1/credits", apiKey, cancellationToken).ConfigureAwait(false);
                return ProviderBalanceParser.TryParseOpenRouterCredits(credits.RootElement, out var account)
                    ? account
                    : reading;
            }

            case ProviderBalanceKind.DeepSeek:
            {
                using var balance = await GetAsync($"{baseUrl}/user/balance", apiKey, cancellationToken).ConfigureAwait(false);
                return ProviderBalanceParser.TryParseDeepSeek(balance.RootElement, out var reading)
                    ? reading
                    : throw new InvalidOperationException("The provider's balance endpoint returned no balance.");
            }

            default:
                throw new NotSupportedException($"{provider.DisplayName} has no balance the gateway can read.");
        }
    }

    private async Task<JsonDocument> GetAsync(string url, string apiKey, CancellationToken cancellationToken)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, url);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", apiKey);

        using var response = await http.SendAsync(request, cancellationToken).ConfigureAwait(false);
        if (!response.IsSuccessStatusCode)
        {
            // The status only: a provider's error body can echo the key it was sent.
            throw new HttpRequestException($"The provider answered HTTP {(int)response.StatusCode}.");
        }

        await using var stream = await response.Content.ReadAsStreamAsync(cancellationToken).ConfigureAwait(false);
        return await JsonDocument.ParseAsync(stream, cancellationToken: cancellationToken).ConfigureAwait(false);
    }
}
