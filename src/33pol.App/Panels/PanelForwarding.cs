using Pol33.Core.Security;
using Yarp.ReverseProxy.Forwarder;

namespace Pol33.App.Panels;

/// <summary>What the request handler decided, read by <see cref="PanelRequestTransformer"/>.</summary>
/// <param name="StripAuthorization">
/// True when <c>Authorization</c> carried the gateway key. Otherwise it is left for the panel:
/// Grafana accepts its own service-account tokens there.
/// </param>
internal sealed record PanelForward(GatewayPanel Panel, bool StripAuthorization)
{
    public static readonly object ItemKey = new();
}

/// <summary>The connection pool shared by the panel proxy and its reachability probe.</summary>
internal sealed class PanelUpstreamClient : IDisposable
{
    private static readonly TimeSpan ProbeTimeout = TimeSpan.FromSeconds(2);

    public HttpMessageInvoker Invoker { get; } = new(new SocketsHttpHandler
    {
        UseProxy = false,
        AllowAutoRedirect = false,
        // The panels compress their own responses and the browser decodes them.
        AutomaticDecompression = System.Net.DecompressionMethods.None,
        UseCookies = false,
        ConnectTimeout = TimeSpan.FromSeconds(5),
    });

    public Task<bool> IsReachableAsync(GatewayPanel panel, CancellationToken cancellationToken)
    {
        var root = panel.StripPrefix ? "/" : panel.PathPrefix + "/";
        return IsReachableAsync(
            RequestUtilities.MakeDestinationAddress(
                panel.Upstream.ToString(),
                new PathString(root + panel.HealthPath),
                QueryString.Empty),
            cancellationToken);
    }

    /// <summary>Whether a GET of <paramref name="healthUrl"/> answers 2xx within the probe timeout.</summary>
    public async Task<bool> IsReachableAsync(Uri healthUrl, CancellationToken cancellationToken)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, healthUrl);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(ProbeTimeout);

        try
        {
            using var response = await Invoker.SendAsync(request, timeout.Token).ConfigureAwait(false);
            return response.IsSuccessStatusCode;
        }
        catch (Exception ex) when (ex is HttpRequestException or OperationCanceledException)
        {
            return false;
        }
    }

    public void Dispose() => Invoker.Dispose();
}

internal sealed class PanelRequestTransformer : HttpTransformer
{
    public static readonly PanelRequestTransformer Instance = new();

    public override async ValueTask TransformRequestAsync(
        HttpContext httpContext,
        HttpRequestMessage proxyRequest,
        string destinationPrefix,
        CancellationToken cancellationToken)
    {
        await base.TransformRequestAsync(httpContext, proxyRequest, destinationPrefix, cancellationToken)
            .ConfigureAwait(false);

        var forward = (PanelForward)httpContext.Items[PanelForward.ItemKey]!;
        proxyRequest.RequestUri = RequestUtilities.MakeDestinationAddress(
            destinationPrefix,
            forward.Panel.UpstreamPath(httpContext.Request.Path),
            httpContext.Request.QueryString);

        // The browser's Host, not the container's. Grafana compares it with Origin before it
        // accepts a write, and both panels build absolute redirects from it.
        proxyRequest.Headers.Host = httpContext.Request.Host.Value;

        // Gateway credentials stop here: the panels have no use for them.
        proxyRequest.Headers.Remove(GatewayCredential.ApiKeyHeader);
        if (forward.StripAuthorization)
        {
            proxyRequest.Headers.Remove("Authorization");
        }

        var cookies = WithoutSessionCookie(httpContext.Request.Headers.Cookie.ToString());
        proxyRequest.Headers.Remove("Cookie");
        if (cookies.Length > 0)
        {
            proxyRequest.Headers.TryAddWithoutValidation("Cookie", cookies);
        }
    }

    /// <summary>The <c>Cookie</c> header minus the panel session, every other pair untouched.</summary>
    internal static string WithoutSessionCookie(string cookieHeader)
    {
        if (cookieHeader.Length == 0)
        {
            return cookieHeader;
        }

        var kept = cookieHeader
            .Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Where(pair => !pair.StartsWith(PanelSessionTokens.CookieName + "=", StringComparison.Ordinal));
        return string.Join("; ", kept);
    }
}
