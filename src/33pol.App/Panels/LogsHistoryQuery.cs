using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace Pol33.App.Panels;

/// <summary>
/// A history search as the console asks for it, checked, and the LogQL the gateway runs for it.
/// </summary>
/// <remarks>
/// <para>The console never sends LogQL. Every value it sends ends up either in a label matcher
/// whose value is restricted to a small alphabet, or inside a LogQL string literal, escaped. So a
/// value can only narrow the search; it cannot change its shape.</para>
///
/// <para>Only the labels Alloy sets are used (<c>service</c>, <c>level</c>); tenant, key, model and
/// request id are text filters on the <c>inference_request</c> line
/// (<c>docs/observability.md</c>, "One line per request").</para>
/// </remarks>
internal sealed record LogsHistoryQuery(
    DateTimeOffset From,
    DateTimeOffset To,
    string? Service,
    IReadOnlyList<string> Levels,
    string? Search,
    string? Tenant,
    string? Key,
    string? Model,
    string? RequestId,
    int Limit)
{
    public const string DefaultService = "gateway";
    public const string AnyService = "*";
    public const int DefaultLimit = 100;
    public const int MaxLimit = 1000;
    public const int MaxTextLength = 200;
    public static readonly TimeSpan DefaultRange = TimeSpan.FromHours(1);

    private static readonly Regex LabelValue = new("^[a-z0-9][a-z0-9_.-]{0,63}$", RegexOptions.CultureInvariant);
    private static readonly Regex LevelValue = new("^[a-z]{1,16}$", RegexOptions.CultureInvariant);

    /// <summary>The <c>logql</c> the search runs.</summary>
    public string ToLogQl()
    {
        var selector = new StringBuilder("{");
        selector.Append(Service is null ? "service=~\".+\"" : $"service=\"{Service}\"");
        if (Levels.Count == 1)
        {
            selector.Append(CultureInfo.InvariantCulture, $", level=\"{Levels[0]}\"");
        }
        else if (Levels.Count > 1)
        {
            selector.Append(CultureInfo.InvariantCulture, $", level=~\"{string.Join('|', Levels)}\"");
        }

        selector.Append('}');

        var filters = new List<string>();
        if (Tenant is not null || Key is not null || Model is not null)
        {
            filters.Add("inference_request");
        }

        if (RequestId is not null)
        {
            filters.Add(RequestId);
        }

        // The line writes these three quoted: tenant="easy" key="easy-prod-1" model="qwen3".
        if (Tenant is not null)
        {
            filters.Add($"tenant=\"{Tenant}\"");
        }

        if (Key is not null)
        {
            filters.Add($"key=\"{Key}\"");
        }

        if (Model is not null)
        {
            filters.Add($"model=\"{Model}\"");
        }

        if (Search is not null)
        {
            filters.Add(Search);
        }

        foreach (var filter in filters)
        {
            selector.Append(" |= ").Append(Quote(filter));
        }

        return selector.ToString();
    }

    /// <summary>
    /// <paramref name="value"/> as a LogQL double-quoted string literal (Go string syntax): the
    /// quote and the backslash escaped, control characters written as escapes.
    /// </summary>
    internal static string Quote(string value)
    {
        var quoted = new StringBuilder(value.Length + 2);
        quoted.Append('"');
        foreach (var c in value)
        {
            switch (c)
            {
                case '"':
                    quoted.Append("\\\"");
                    break;
                case '\\':
                    quoted.Append("\\\\");
                    break;
                case '\n':
                    quoted.Append("\\n");
                    break;
                case '\r':
                    quoted.Append("\\r");
                    break;
                case '\t':
                    quoted.Append("\\t");
                    break;
                default:
                    if (char.IsControl(c))
                    {
                        quoted.Append(CultureInfo.InvariantCulture, $"\\u{(int)c:x4}");
                    }
                    else
                    {
                        quoted.Append(c);
                    }

                    break;
            }
        }

        quoted.Append('"');
        return quoted.ToString();
    }

    /// <summary>Reads and checks the query string. <paramref name="error"/> says what is wrong.</summary>
    public static bool TryParse(
        IQueryCollection query,
        DateTimeOffset now,
        TimeSpan maxRange,
        out LogsHistoryQuery? parsed,
        out string? error)
    {
        parsed = null;

        if (!TryParseTime(query["to"], "to", out var to, out error) ||
            !TryParseTime(query["from"], "from", out var from, out error))
        {
            return false;
        }

        var end = to ?? now;
        var start = from ?? end - (DefaultRange < maxRange ? DefaultRange : maxRange);
        if (start >= end)
        {
            error = "from must be earlier than to.";
            return false;
        }

        if (end - start > maxRange)
        {
            error = $"The range may span at most {Describe(maxRange)}, the time Loki keeps logs.";
            return false;
        }

        string? service = DefaultService;
        var serviceText = Text(query["service"]);
        if (serviceText is not null)
        {
            if (serviceText == AnyService)
            {
                service = null;
            }
            else if (LabelValue.IsMatch(serviceText))
            {
                service = serviceText;
            }
            else
            {
                error = "service must be a service name such as gateway, or * for every service.";
                return false;
            }
        }

        var levels = new List<string>();
        var levelText = Text(query["level"]);
        if (levelText is not null)
        {
            foreach (var level in levelText.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
            {
                var lower = level.ToLowerInvariant();
                if (!LevelValue.IsMatch(lower))
                {
                    error = "level must be one or more of trace, debug, info, warn, error, fatal, separated by commas.";
                    return false;
                }

                if (!levels.Contains(lower))
                {
                    levels.Add(lower);
                }
            }
        }

        var limit = DefaultLimit;
        var limitText = Text(query["limit"]);
        if (limitText is not null &&
            (!int.TryParse(limitText, NumberStyles.None, CultureInfo.InvariantCulture, out limit) ||
             limit is < 1 or > MaxLimit))
        {
            error = $"limit must be a whole number from 1 to {MaxLimit}.";
            return false;
        }

        if (!TryFilter(query, "search", out var search, out error) ||
            !TryFilter(query, "tenant", out var tenant, out error) ||
            !TryFilter(query, "key", out var key, out error) ||
            !TryFilter(query, "model", out var model, out error) ||
            !TryFilter(query, "requestId", out var requestId, out error))
        {
            return false;
        }

        parsed = new LogsHistoryQuery(start, end, service, levels, search, tenant, key, model, requestId, limit);
        return true;
    }

    private static bool TryFilter(IQueryCollection query, string name, out string? value, out string? error)
    {
        value = query[name].ToString();
        error = null;
        if (value.Length == 0)
        {
            value = null;
            return true;
        }

        if (value.Length > MaxTextLength)
        {
            error = $"{name} may be at most {MaxTextLength} characters.";
            return false;
        }

        // Kept as typed, spaces included: a key label may begin or end with one.
        if (string.IsNullOrWhiteSpace(value))
        {
            value = null;
        }

        return true;
    }

    private static bool TryParseTime(string? text, string name, out DateTimeOffset? value, out string? error)
    {
        value = null;
        error = null;
        text = Text(text);
        if (text is null)
        {
            return true;
        }

        // Unix milliseconds, what Grafana and the console's charts use.
        if (long.TryParse(text, NumberStyles.None, CultureInfo.InvariantCulture, out var ms))
        {
            try
            {
                value = DateTimeOffset.FromUnixTimeMilliseconds(ms);
                return true;
            }
            catch (ArgumentOutOfRangeException)
            {
                error = $"{name} is out of range.";
                return false;
            }
        }

        if (DateTimeOffset.TryParse(
                text,
                CultureInfo.InvariantCulture,
                DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal,
                out var parsed))
        {
            value = parsed;
            return true;
        }

        error = $"{name} must be an ISO 8601 time (2026-11-16T10:00:00Z) or Unix milliseconds.";
        return false;
    }

    private static string? Text(string? value)
    {
        var trimmed = value?.Trim();
        return string.IsNullOrEmpty(trimmed) ? null : trimmed;
    }

    internal static string Describe(TimeSpan span) =>
        span.TotalDays >= 1 && span.TotalDays == Math.Floor(span.TotalDays)
            ? $"{span.TotalDays:0} days"
            : $"{span.TotalHours:0.#} hours";
}

/// <summary>Durations in the Prometheus and Loki syntax: <c>60d</c>, <c>8w</c>, <c>1d12h</c>.</summary>
internal static class LogDuration
{
    private static readonly Regex Part = new(@"(\d+)(ms|s|m|h|d|w|y)", RegexOptions.CultureInvariant);
    private static readonly Regex Whole = new(@"^(\d+(ms|s|m|h|d|w|y))+$", RegexOptions.CultureInvariant);

    public static bool TryParse(string? text, out TimeSpan value)
    {
        value = TimeSpan.Zero;
        text = text?.Trim();
        if (string.IsNullOrEmpty(text) || !Whole.IsMatch(text))
        {
            return false;
        }

        try
        {
            foreach (Match part in Part.Matches(text))
            {
                var n = long.Parse(part.Groups[1].Value, CultureInfo.InvariantCulture);
                value += part.Groups[2].Value switch
                {
                    "ms" => TimeSpan.FromMilliseconds(n),
                    "s" => TimeSpan.FromSeconds(n),
                    "m" => TimeSpan.FromMinutes(n),
                    "h" => TimeSpan.FromHours(n),
                    "d" => TimeSpan.FromDays(n),
                    "w" => TimeSpan.FromDays(7 * n),
                    _ => TimeSpan.FromDays(365 * n),
                };
            }

            return true;
        }
        catch (Exception ex) when (ex is OverflowException or ArgumentOutOfRangeException)
        {
            return false;
        }
    }
}
