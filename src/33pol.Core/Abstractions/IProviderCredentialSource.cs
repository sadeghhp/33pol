using Pol33.Core.Models;

namespace Pol33.Core.Abstractions;

/// <summary>Where a paid provider's company key comes from.</summary>
public enum ProviderCredentialOrigin
{
    /// <summary>No key is configured; the provider cannot be called.</summary>
    None,

    /// <summary>The environment variable the provider is known by (<c>OPENROUTER_API_KEY</c>, …).</summary>
    Environment,

    /// <summary>A key an operator stored from the Providers page; it takes precedence.</summary>
    Stored,
}

/// <summary>
/// The one company key the gateway holds for each paid provider.
/// </summary>
/// <remarks>
/// The key belongs to the provider, not to a model: every backend at that provider that names the
/// provider's environment variable is sent the same key, and replacing it replaces it for all of
/// them at once.
/// </remarks>
public interface IProviderCredentialSource
{
    string? Resolve(string provider);

    ProviderCredentialOrigin OriginOf(string provider);

    /// <summary>Stores a key that takes precedence over the environment variable.</summary>
    Task StoreAsync(string provider, string apiKey, CancellationToken cancellationToken = default);

    /// <summary>Removes the stored key, so the environment variable is used again.</summary>
    Task ClearStoredAsync(string provider, CancellationToken cancellationToken = default);
}

public static class ProviderSecretKeys
{
    private const string Prefix = "@provider:";

    /// <summary>The key a provider's stored credential is filed under in the secret store.</summary>
    public static string StoreKey(string provider) => Prefix + provider.Trim().ToLowerInvariant();

    public static bool IsProviderKey(string storeKey) =>
        storeKey.StartsWith(Prefix, StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// The paid provider whose company key <paramref name="upstreamAuth"/> asks for: the one whose
    /// environment variable it names. Null for a credential of the model's own.
    /// </summary>
    public static string? ProviderNamedBy(UpstreamAuthConfig? upstreamAuth)
    {
        var envVar = upstreamAuth?.EnvVar?.Trim();
        if (string.IsNullOrEmpty(envVar))
        {
            return null;
        }

        foreach (var definition in ModelProviders.Paid)
        {
            if (string.Equals(definition.DefaultEnvVar, envVar, StringComparison.OrdinalIgnoreCase))
            {
                return definition.Id;
            }
        }

        return null;
    }
}
