namespace Pol33.Core.Models;

/// <summary>
/// How the gateway reads a paid provider's remaining credit.
/// </summary>
public enum ProviderBalanceKind
{
    /// <summary>The provider has no balance endpoint a plain API key can read.</summary>
    None,

    /// <summary>OpenRouter: the key's own limit, or the account's credits when the key has none.</summary>
    OpenRouter,

    /// <summary>DeepSeek: <c>GET /user/balance</c>.</summary>
    DeepSeek,

    /// <summary>Deepgram: <c>GET /v1/projects</c>, then each project's <c>/balances</c>.</summary>
    Deepgram,
}

/// <summary>
/// One provider the gateway tells apart: who it is, where it is reached, and what the gateway can
/// read from it.
/// </summary>
/// <param name="Hosts">A backend address on one of these hosts, or under one, belongs to the provider.</param>
/// <param name="DefaultEnvVar">The environment variable the company key is read from.</param>
/// <param name="CatalogUrl">The model list, when the provider publishes one in the OpenAI shape.</param>
/// <param name="ReportsCost">Whether responses carry the charge in <c>usage.cost</c>.</param>
/// <param name="Forwardable">
/// False for a provider whose API is not one of the routes the gateway forwards (the gateway
/// forwards chat, completions, embeddings, rerank, the OpenAI-shaped <c>/v1/audio/transcriptions</c>
/// and <c>/v1/audio/speech</c>, and Deepgram's <c>/v1/listen</c> and
/// <c>/v1/speak</c>). Such a provider is still gated, capped and listed, so a backend registered at
/// its address is never open by default.
/// </param>
/// <param name="UpstreamAuthScheme">
/// The <c>Authorization</c> scheme the company key is sent under. Deepgram takes <c>Token</c>;
/// the others take <c>Bearer</c>.
/// </param>
public sealed record ModelProviderDefinition(
    string Id,
    string DisplayName,
    IReadOnlyList<string> Hosts,
    string UpstreamBaseUrl,
    string DefaultEnvVar,
    string? CatalogUrl,
    bool ReportsCost,
    ProviderBalanceKind Balance,
    bool Forwardable = true,
    string UpstreamAuthScheme = "Bearer");

/// <summary>
/// Who serves a model: the company's own hardware, or a provider that bills per request. Access
/// to a paid provider is closed until it is opened for a tenant and for a key
/// (see <c>ModelGrantEvaluator</c>); a self-hosted model needs only its place on the key's list.
/// </summary>
public static class ModelProviders
{
    public const string SelfHosted = "self-hosted";

    public const string OpenRouter = "openrouter";

    public const string OpenAi = "openai";

    public const string DeepSeek = "deepseek";

    public const string Deepgram = "deepgram";

    public const string ElevenLabs = "elevenlabs";

    private static readonly ModelProviderDefinition[] PaidDefinitions =
    [
        new(
            OpenRouter,
            "OpenRouter",
            ["openrouter.ai"],
            "https://openrouter.ai/api",
            "OPENROUTER_API_KEY",
            "https://openrouter.ai/api/v1/models",
            ReportsCost: true,
            ProviderBalanceKind.OpenRouter),
        new(
            OpenAi,
            "OpenAI",
            ["api.openai.com"],
            "https://api.openai.com",
            "OPENAI_API_KEY",
            "https://api.openai.com/v1/models",
            ReportsCost: false,
            ProviderBalanceKind.None),
        new(
            DeepSeek,
            "DeepSeek",
            ["api.deepseek.com"],
            "https://api.deepseek.com",
            "DEEPSEEK_API_KEY",
            "https://api.deepseek.com/v1/models",
            ReportsCost: false,
            ProviderBalanceKind.DeepSeek),
        new(
            Deepgram,
            "Deepgram",
            ["api.deepgram.com"],
            "https://api.deepgram.com",
            "DEEPGRAM_API_KEY",
            CatalogUrl: null,
            ReportsCost: false,
            ProviderBalanceKind.Deepgram,
            UpstreamAuthScheme: "Token"),
        new(
            ElevenLabs,
            "ElevenLabs",
            ["api.elevenlabs.io"],
            "https://api.elevenlabs.io",
            "ELEVENLABS_API_KEY",
            CatalogUrl: null,
            ReportsCost: false,
            ProviderBalanceKind.None,
            Forwardable: false),
    ];

    /// <summary>Every recognised provider, self-hosted first.</summary>
    public static readonly IReadOnlyList<string> All = [SelfHosted, .. PaidDefinitions.Select(d => d.Id)];

    /// <summary>The providers that bill per request, in the order the console lists them.</summary>
    public static IReadOnlyList<ModelProviderDefinition> Paid => PaidDefinitions;

    public static bool IsPaid(string provider) =>
        !string.Equals(provider, SelfHosted, StringComparison.OrdinalIgnoreCase);

    public static bool TryGetPaid(string? provider, out ModelProviderDefinition definition)
    {
        definition = PaidDefinitions.FirstOrDefault(
            d => string.Equals(d.Id, provider?.Trim(), StringComparison.OrdinalIgnoreCase))!;
        return definition is not null;
    }

    public static string DisplayName(string provider) =>
        TryGetPaid(provider, out var definition) ? definition.DisplayName : "Self-hosted";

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
    /// <para>Read from the primary backends, which share the model's traffic: one paid backend
    /// among them is enough to make the model a paid one, because some of every caller's requests
    /// go to it. Reading it as self-hosted would open that spend to every key on the model's
    /// list.</para>
    ///
    /// <para>A standby backend does not count. It takes a request only when no primary can, and
    /// only for a key opened for the standby's provider (see <see cref="ResolveBackend"/>), so a
    /// self-hosted model with a paid standby is still a self-hosted model to every other key. A
    /// model with nothing but standbys is read from those.</para>
    /// </remarks>
    public static string Resolve(ModelConfig model)
    {
        ArgumentNullException.ThrowIfNull(model);

        if (TryNormalize(model.Provider, out var set, out _) && set is not null)
        {
            return set;
        }

        var backends = model.GetBackends();
        var primaries = backends.Where(b => !b.IsStandby()).ToList();
        return (primaries.Count > 0 ? primaries : backends)
            .Select(b => FromUrl(b.Url))
            .FirstOrDefault(IsPaid) ?? SelfHosted;
    }

    /// <summary>
    /// The provider one backend's requests are billed by. A primary backend is billed as the
    /// model is, so an operator's correction on the model holds; a standby is read from its own
    /// address, since it is by definition somewhere else.
    /// </summary>
    public static string ResolveBackend(ModelConfig model, ModelBackendConfig backend)
    {
        ArgumentNullException.ThrowIfNull(model);
        ArgumentNullException.ThrowIfNull(backend);

        return backend.IsStandby() ? FromUrl(backend.Url) : Resolve(model);
    }

    /// <summary>
    /// The <c>Authorization</c> scheme for a key sent to <paramref name="url"/>. Read from the
    /// address the request goes to, not from the model's provider setting, because the scheme is
    /// what that host accepts.
    /// </summary>
    public static string UpstreamAuthScheme(string? url) =>
        TryGetPaid(FromUrl(url), out var definition) ? definition.UpstreamAuthScheme : "Bearer";

    /// <summary>The provider a backend address belongs to; self-hosted when it is none of the paid ones.</summary>
    public static string FromUrl(string? url)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri))
        {
            return SelfHosted;
        }

        foreach (var definition in PaidDefinitions)
        {
            foreach (var host in definition.Hosts)
            {
                if (string.Equals(uri.Host, host, StringComparison.OrdinalIgnoreCase) ||
                    uri.Host.EndsWith("." + host, StringComparison.OrdinalIgnoreCase))
                {
                    return definition.Id;
                }
            }
        }

        return SelfHosted;
    }
}
