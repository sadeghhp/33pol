namespace Pol33.Core.Models;

/// <summary>
/// Who serves a model: the company's own hardware, or a provider that bills per request. Access
/// to a paid provider is closed until it is opened for a tenant and for a key
/// (see <c>ModelGrantEvaluator</c>); a self-hosted model needs only its place on the key's list.
/// </summary>
public static class ModelProviders
{
    public const string SelfHosted = "self-hosted";

    public const string OpenRouter = "openrouter";

    /// <summary>Every recognised provider, self-hosted first.</summary>
    public static readonly IReadOnlyList<string> All = [SelfHosted, OpenRouter];

    private const string OpenRouterHost = "openrouter.ai";

    public static bool IsPaid(string provider) =>
        !string.Equals(provider, SelfHosted, StringComparison.OrdinalIgnoreCase);

    public static string DisplayName(string provider) =>
        string.Equals(provider, OpenRouter, StringComparison.OrdinalIgnoreCase) ? "OpenRouter" : "Self-hosted";

    /// <summary>
    /// Folds <paramref name="provider"/> onto a recognised id. Blank is valid and comes back as
    /// null: the provider is then read from the model's backend addresses.
    /// </summary>
    public static bool TryNormalize(string? provider, out string? normalized, out string? error)
    {
        normalized = null;
        error = null;

        if (string.IsNullOrWhiteSpace(provider))
        {
            return true;
        }

        var trimmed = provider.Trim();
        normalized = All.FirstOrDefault(p => string.Equals(p, trimmed, StringComparison.OrdinalIgnoreCase));
        if (normalized is not null)
        {
            return true;
        }

        error = $"provider '{trimmed}' is not recognised. Expected one of: {string.Join(", ", All)}.";
        return false;
    }

    /// <summary>
    /// The provider to treat <paramref name="model"/> as: the one an operator set, otherwise the
    /// one its backend addresses say.
    /// </summary>
    /// <remarks>
    /// One OpenRouter backend is enough to make the model an OpenRouter model. Backends of a model
    /// share its traffic, so a model with a self-hosted and an OpenRouter backend sends some of
    /// every caller's requests to the paid one; reading it as self-hosted would open that spend to
    /// every key on the model's list.
    /// </remarks>
    public static string Resolve(ModelConfig model)
    {
        ArgumentNullException.ThrowIfNull(model);

        if (TryNormalize(model.Provider, out var set, out _) && set is not null)
        {
            return set;
        }

        return model.GetBackends().Any(b => IsOpenRouterUrl(b.Url)) ? OpenRouter : SelfHosted;
    }

    private static bool IsOpenRouterUrl(string? url) =>
        Uri.TryCreate(url, UriKind.Absolute, out var uri) &&
        (string.Equals(uri.Host, OpenRouterHost, StringComparison.OrdinalIgnoreCase) ||
         uri.Host.EndsWith("." + OpenRouterHost, StringComparison.OrdinalIgnoreCase));
}
