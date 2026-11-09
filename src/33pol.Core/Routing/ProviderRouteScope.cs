using Pol33.Core.Models;

namespace Pol33.Core.Routing;

/// <summary>
/// The provider a request was addressed to by its path prefix: <c>/openrouter/v1/...</c> serves
/// the same routes as <c>/v1/...</c>, limited to that provider's models.
/// </summary>
/// <remarks>
/// A caller that keeps a self-hosted section and an OpenRouter section apart by base URL (as
/// easy-agent-api does) can point both at the gateway this way. The prefix is moved into
/// <c>PathBase</c> before routing, so authorization, rate limits, quotas and the router see the
/// plain <c>/v1/...</c> path they always have; only this item says where it came from.
/// </remarks>
public static class ProviderRouteScope
{
    /// <summary>The <c>HttpContext.Items</c> key holding the provider id.</summary>
    public const string ItemKey = "33pol.ProviderRouteScope";

    /// <summary>The providers that have a path prefix of their own, keyed by the prefix segment.</summary>
    public static IReadOnlyList<string> Prefixed { get; } = [ModelProviders.OpenRouter];

    /// <summary>The provider the request's path prefix named, or null for an unprefixed request.</summary>
    public static string? Get(IDictionary<object, object?> items) =>
        items.TryGetValue(ItemKey, out var value) ? value as string : null;

    public static void Set(IDictionary<object, object?> items, string provider) => items[ItemKey] = provider;

    /// <summary>
    /// Whether a model of <paramref name="modelProvider"/> may be served on a request scoped to
    /// <paramref name="scope"/>. An unscoped request may use any provider.
    /// </summary>
    public static bool Admits(string? scope, string modelProvider) =>
        scope is null || string.Equals(scope, modelProvider, StringComparison.OrdinalIgnoreCase);
}
