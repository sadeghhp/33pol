using Microsoft.AspNetCore.Http;
using Pol33.Core.Routing;
using Pol33.Proxy.Routing;

namespace Pol33.Proxy.Middleware;

/// <summary>
/// Serves the gateway's caller routes under a provider prefix as well: <c>/openrouter/v1/...</c>
/// and <c>/openrouter/alpha/decisions</c>.
/// </summary>
/// <remarks>
/// <para>The prefix is moved into <c>PathBase</c>, the way <c>UsePathBase</c> does, and the
/// provider is recorded in <see cref="ProviderRouteScope"/>. Everything after this sees the plain
/// path, so no policy or limit has a second spelling to miss. The router and the model listing read
/// the scope and keep the request to that provider's models.</para>
///
/// <para>Only <c>/v1</c> and <c>/alpha</c> are moved. Anything else under a prefix (the admin API,
/// health, metrics) stays where it is and is not found, so the prefix cannot become a second way
/// into the control plane.</para>
///
/// <para>Registered before routing, so endpoint matching sees the rewritten path.</para>
/// </remarks>
public sealed class ProviderRoutePrefixMiddleware(RequestDelegate next)
{
    public Task InvokeAsync(HttpContext context)
    {
        var path = context.Request.Path;
        if (TrySplit(path, out var prefix, out var rest, out var provider))
        {
            context.Request.PathBase = context.Request.PathBase.Add(prefix);
            path = rest;
            ProviderRouteScope.Set(context.Items, provider!);
        }

        context.Request.Path = InferenceRouteClassifier.CanonicalizeAlias(path);
        return next(context);
    }

    /// <summary>
    /// Splits <c>/openrouter/v1/chat/completions</c> into <c>/openrouter</c> and
    /// <c>/v1/chat/completions</c>. False for a path with no provider prefix, or whose remainder is
    /// not a caller route.
    /// </summary>
    internal static bool TrySplit(PathString path, out PathString prefix, out PathString rest, out string? provider)
    {
        foreach (var candidate in ProviderRouteScope.Prefixed)
        {
            var segment = new PathString("/" + candidate);
            if (path.StartsWithSegments(segment, StringComparison.OrdinalIgnoreCase, out var remaining) &&
                (remaining.StartsWithSegments("/v1", StringComparison.OrdinalIgnoreCase) ||
                 remaining.StartsWithSegments("/alpha", StringComparison.OrdinalIgnoreCase)))
            {
                prefix = segment;
                rest = remaining;
                provider = candidate;
                return true;
            }
        }

        prefix = default;
        rest = default;
        provider = null;
        return false;
    }
}
