using Microsoft.Extensions.Options;

namespace Pol33.App.Panels;

/// <param name="PathPrefix">Where the panel is served on the gateway, without a trailing slash.</param>
/// <param name="StripPrefix">
/// Whether <paramref name="PathPrefix"/> is removed before forwarding. Grafana serves from the
/// sub-path itself (<c>serve_from_sub_path</c>) and receives the path unchanged; Prometheus keeps
/// serving from its root (<c>--web.route-prefix=/</c>), so its scrape, health and datasource URLs
/// are the ones they always were, and only knows the prefix for the links it writes.
/// </param>
/// <param name="HealthPath">Relative to the panel root.</param>
internal sealed record GatewayPanel(
    string Id,
    string Label,
    string PathPrefix,
    bool StripPrefix,
    string HealthPath,
    Uri Upstream)
{
    /// <summary>The path sent upstream for a request path under <see cref="PathPrefix"/>.</summary>
    public PathString UpstreamPath(PathString requestPath)
    {
        if (!StripPrefix)
        {
            return requestPath;
        }

        return requestPath.StartsWithSegments(PathPrefix, StringComparison.OrdinalIgnoreCase, out var rest) && rest.HasValue
            ? rest
            : new PathString("/");
    }
}

internal sealed class GatewayPanelCatalog
{
    public const string GrafanaId = "grafana";
    public const string GrafanaPrefix = "/admin/grafana";
    public const string PrometheusPrefix = "/admin/prometheus";

    /// <summary>Every prefix a panel can be served from, configured or not.</summary>
    public static readonly string[] PathPrefixes = [GrafanaPrefix, PrometheusPrefix];

    public GatewayPanelCatalog(IOptions<GatewayPanelsOptions> options)
    {
        var settings = options.Value;
        var panels = new List<GatewayPanel>(2);
        Add(panels, GrafanaId, "Grafana", GrafanaPrefix, stripPrefix: false, "api/health", settings.GrafanaUrl);
        Add(panels, "prometheus", "Prometheus", PrometheusPrefix, stripPrefix: true, "-/healthy", settings.PrometheusUrl);
        Panels = panels;
    }

    public IReadOnlyList<GatewayPanel> Panels { get; }

    public GatewayPanel? Find(PathString path)
    {
        foreach (var panel in Panels)
        {
            if (path.StartsWithSegments(panel.PathPrefix, StringComparison.OrdinalIgnoreCase))
            {
                return panel;
            }
        }

        return null;
    }

    public static bool IsPanelPath(PathString path)
    {
        foreach (var prefix in PathPrefixes)
        {
            if (path.StartsWithSegments(prefix, StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }
        }

        return false;
    }

    private static void Add(
        List<GatewayPanel> panels,
        string id,
        string label,
        string prefix,
        bool stripPrefix,
        string healthPath,
        string? upstream)
    {
        if (!string.IsNullOrWhiteSpace(upstream))
        {
            panels.Add(new GatewayPanel(id, label, prefix, stripPrefix, healthPath, new Uri(upstream.Trim())));
        }
    }
}
