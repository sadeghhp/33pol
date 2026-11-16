using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Options;

namespace Pol33.App.Panels;

/// <summary>
/// <c>GET /admin/api/logs/history</c>: a search of the logs Loki keeps, for the console's History
/// source, request trace and the "Recent requests" blocks.
/// </summary>
/// <remarks>
/// Loki has no published port and no authentication, so the gateway is the only way in, and it
/// only sends the one query it built from the parameters (<see cref="LogsHistoryQuery"/>), with a
/// line limit, a range limit and a timeout.
/// </remarks>
internal static class LogsHistoryEndpoint
{
    public const string Route = "/admin/api/logs/history";

    /// <summary>The most a Loki answer may weigh before the gateway stops reading it.</summary>
    private const int MaxResponseBytes = 32 * 1024 * 1024;

    /// <summary>Lines past this are cut: a multi-line stack trace can run to hundreds of lines.</summary>
    internal const int MaxLineChars = 16 * 1024;

    public static Uri? LokiUpstream(GatewayPanelsOptions options)
    {
        var url = options.LokiUrl?.Trim();
        if (string.IsNullOrEmpty(url))
        {
            return null;
        }

        return new Uri(url.EndsWith('/') ? url : url + "/");
    }

    public static TimeSpan MaxRange(GatewayPanelsOptions options) =>
        LogDuration.TryParse(options.LokiRetention, out var retention) ? retention : TimeSpan.FromDays(60);

    public static async Task<IResult> SearchAsync(
        HttpContext context,
        IOptions<GatewayPanelsOptions> options,
        PanelUpstreamClient upstream,
        TimeProvider clock,
        ILoggerFactory loggers,
        CancellationToken cancellationToken)
    {
        context.Response.Headers.CacheControl = "no-store";
        var settings = options.Value;
        var loki = LokiUpstream(settings);
        if (loki is null)
        {
            return Error(
                StatusCodes.Status404NotFound,
                "logs_history_not_configured",
                "Log history is off: Gateway:Panels:LokiUrl is not set (compose: GATEWAY_PANELS_LOKI_URL).");
        }

        if (!LogsHistoryQuery.TryParse(context.Request.Query, clock.GetUtcNow(), MaxRange(settings), out var query, out var invalid))
        {
            return Error(StatusCodes.Status400BadRequest, "invalid_request", invalid!);
        }

        var logql = query!.ToLogQl();
        var url = new Uri(
            loki,
            "loki/api/v1/query_range"
            + "?query=" + Uri.EscapeDataString(logql)
            + "&start=" + UnixNanos(query.From)
            + "&end=" + UnixNanos(query.To)
            + "&limit=" + query.Limit.ToString(CultureInfo.InvariantCulture)
            + "&direction=backward");

        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(settings.LokiTimeoutSeconds));
        var logger = loggers.CreateLogger(typeof(LogsHistoryEndpoint));

        List<LogsHistoryLine> lines;
        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, url);
            using var response = await upstream.Invoker.SendAsync(request, timeout.Token).ConfigureAwait(false);
            var body = await ReadCappedAsync(response.Content, timeout.Token).ConfigureAwait(false);
            if (body is null)
            {
                return Error(StatusCodes.Status502BadGateway, "loki_error", "Loki's answer was too large. Narrow the search or lower the limit.");
            }

            if (!response.IsSuccessStatusCode)
            {
                var detail = Detail(body);
                logger.LogWarning("Loki answered {Status} to a history search: {Detail}", (int)response.StatusCode, detail);
                return Error(
                    StatusCodes.Status502BadGateway,
                    "loki_error",
                    $"Loki refused the search ({(int)response.StatusCode}): {detail}");
            }

            lines = ParseStreams(body);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            return Error(
                StatusCodes.Status504GatewayTimeout,
                "loki_timeout",
                $"Loki did not answer within {settings.LokiTimeoutSeconds} seconds. Narrow the range or add a filter.");
        }
        catch (HttpRequestException ex)
        {
            logger.LogWarning(ex, "Loki at {Upstream} did not answer a history search", loki);
            return Error(
                StatusCodes.Status502BadGateway,
                "loki_unreachable",
                $"Loki did not answer the gateway at {loki}. Check that the observability services are running "
                + "(COMPOSE_PROFILES=observability) and that Gateway:Panels:LokiUrl points at Loki.");
        }
        catch (JsonException)
        {
            return Error(StatusCodes.Status502BadGateway, "loki_error", "Loki's answer was not the JSON the gateway expected.");
        }

        // Each stream comes back newest first; across streams they are interleaved here.
        lines.Sort((a, b) => b.Time.CompareTo(a.Time));
        if (lines.Count > query.Limit)
        {
            lines.RemoveRange(query.Limit, lines.Count - query.Limit);
        }

        return Results.Json(new LogsHistoryResult(
            lines,
            logql,
            query.From,
            query.To,
            query.Limit,
            Truncated: lines.Count >= query.Limit,
            ExploreUrl: string.IsNullOrWhiteSpace(settings.GrafanaUrl) ? null : ExploreUrl(settings, logql, query)));
    }

    /// <summary>
    /// The same search in Grafana Explore, under the gateway's Grafana panel: Grafana 11's
    /// <c>panes</c> URL with the Loki datasource and the range in Unix milliseconds.
    /// </summary>
    internal static string ExploreUrl(GatewayPanelsOptions settings, string logql, LogsHistoryQuery query)
    {
        var datasource = new { type = "loki", uid = settings.LokiDatasourceUid };
        var panes = new Dictionary<string, object>
        {
            ["history"] = new
            {
                datasource = settings.LokiDatasourceUid,
                queries = new[]
                {
                    new { refId = "A", expr = logql, queryType = "range", editorMode = "code", datasource },
                },
                range = new
                {
                    from = query.From.ToUnixTimeMilliseconds().ToString(CultureInfo.InvariantCulture),
                    to = query.To.ToUnixTimeMilliseconds().ToString(CultureInfo.InvariantCulture),
                },
            },
        };

        return GatewayPanelCatalog.GrafanaPrefix + "/explore?schemaVersion=1&orgId=1&panes="
            + Uri.EscapeDataString(JsonSerializer.Serialize(panes));
    }

    internal static List<LogsHistoryLine> ParseStreams(byte[] body)
    {
        using var json = JsonDocument.Parse(body);
        var lines = new List<LogsHistoryLine>();
        if (!json.RootElement.TryGetProperty("data", out var data) ||
            !data.TryGetProperty("result", out var result) ||
            result.ValueKind != JsonValueKind.Array)
        {
            return lines;
        }

        foreach (var stream in result.EnumerateArray())
        {
            string? Label(string name) =>
                stream.TryGetProperty("stream", out var labels) &&
                labels.TryGetProperty(name, out var value) &&
                value.ValueKind == JsonValueKind.String
                    ? value.GetString()
                    : null;

            var level = Label("level");
            var service = Label("service");
            var container = Label("container");
            if (!stream.TryGetProperty("values", out var values) || values.ValueKind != JsonValueKind.Array)
            {
                continue;
            }

            foreach (var entry in values.EnumerateArray())
            {
                if (entry.ValueKind != JsonValueKind.Array || entry.GetArrayLength() < 2 ||
                    !long.TryParse(entry[0].GetString(), NumberStyles.None, CultureInfo.InvariantCulture, out var nanos))
                {
                    continue;
                }

                var text = entry[1].GetString() ?? string.Empty;
                var cut = text.Length > MaxLineChars;
                lines.Add(new LogsHistoryLine(
                    DateTimeOffset.UnixEpoch.AddTicks(nanos / 100),
                    level,
                    service,
                    container,
                    cut ? text[..MaxLineChars] : text,
                    cut,
                    InferenceRequestFields.TryParse(text)));
            }
        }

        return lines;
    }

    private static async Task<byte[]?> ReadCappedAsync(HttpContent content, CancellationToken cancellationToken)
    {
        if (content.Headers.ContentLength > MaxResponseBytes)
        {
            return null;
        }

        await using var stream = await content.ReadAsStreamAsync(cancellationToken).ConfigureAwait(false);
        using var buffer = new MemoryStream();
        var chunk = new byte[81920];
        int read;
        while ((read = await stream.ReadAsync(chunk, cancellationToken).ConfigureAwait(false)) > 0)
        {
            if (buffer.Length + read > MaxResponseBytes)
            {
                return null;
            }

            buffer.Write(chunk, 0, read);
        }

        return buffer.ToArray();
    }

    private static string Detail(byte[] body)
    {
        var text = System.Text.Encoding.UTF8.GetString(body).Trim();
        return text.Length > 300 ? text[..300] + "…" : text;
    }

    private static string UnixNanos(DateTimeOffset time) =>
        ((time.UtcTicks - DateTimeOffset.UnixEpoch.UtcTicks) * 100).ToString(CultureInfo.InvariantCulture);

    private static IResult Error(int status, string code, string message) =>
        Results.Json(new { code, message }, statusCode: status);
}

internal sealed record LogsHistoryResult(
    IReadOnlyList<LogsHistoryLine> Lines,
    string Logql,
    DateTimeOffset From,
    DateTimeOffset To,
    int Limit,
    bool Truncated,
    string? ExploreUrl);

/// <param name="TextTruncated">The line was longer than the gateway returns and was cut.</param>
/// <param name="Request">The fields of an <c>inference_request</c> line; null for any other line.</param>
internal sealed record LogsHistoryLine(
    DateTimeOffset Time,
    string? Level,
    string? Service,
    string? Container,
    string Text,
    bool TextTruncated,
    InferenceRequestFields? Request);

/// <summary>The fields of one <c>inference_request</c> line (<c>docs/observability.md</c>).</summary>
internal sealed partial record InferenceRequestFields(
    string? RequestId,
    string? Tenant,
    string? Key,
    string? Model,
    bool? Stream,
    int? Status,
    string? Outcome,
    string? LimitDecision,
    string? LimitScope,
    int? UpstreamStatus,
    long? DurationMs)
{
    private const string Marker = "inference_request ";

    [GeneratedRegex("""(?<name>[a-z_]+)=(?:"(?<quoted>[^"]*)"|(?<bare>\S*))""", RegexOptions.CultureInvariant)]
    private static partial Regex Pair();

    public static InferenceRequestFields? TryParse(string line)
    {
        var at = line.IndexOf(Marker, StringComparison.Ordinal);
        if (at < 0)
        {
            return null;
        }

        var fields = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (Match match in Pair().Matches(line, at + Marker.Length))
        {
            var value = match.Groups["quoted"].Success ? match.Groups["quoted"].Value : match.Groups["bare"].Value;
            fields.TryAdd(match.Groups["name"].Value, value);
        }

        if (!fields.ContainsKey("request_id"))
        {
            return null;
        }

        string? Get(string name) => fields.TryGetValue(name, out var v) && v != "none" ? v : null;
        int? Int(string name) => int.TryParse(Get(name), NumberStyles.None, CultureInfo.InvariantCulture, out var v) ? v : null;

        return new InferenceRequestFields(
            Get("request_id"),
            fields.GetValueOrDefault("tenant"),
            fields.GetValueOrDefault("key"),
            fields.GetValueOrDefault("model"),
            bool.TryParse(Get("stream"), out var stream) ? stream : null,
            Int("status"),
            Get("outcome"),
            Get("limit_decision"),
            Get("limit_scope"),
            Int("upstream_status"),
            long.TryParse(Get("duration_ms"), NumberStyles.None, CultureInfo.InvariantCulture, out var ms) ? ms : null);
    }
}
