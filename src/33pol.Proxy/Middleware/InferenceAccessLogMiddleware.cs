using System.Diagnostics;
using System.Globalization;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;
using Pol33.Core.Errors;
using Pol33.Core.Identity;
using Pol33.Core.Observability;
using Pol33.Proxy.Diagnostics;
using Pol33.Proxy.Parsing;
using Pol33.Proxy.Routing;

namespace Pol33.Proxy.Middleware;

/// <summary>
/// Writes one line per inference request, whoever answered it: the rate limiter, the router, the
/// upstream or authentication.
/// </summary>
/// <remarks>
/// <para>The line is <c>inference_request</c> followed by <c>name=value</c> pairs, so it reads the
/// same in a terminal, in Loki and in a log platform that extracts fields from pairs. The values an
/// operator or a client chose (tenant, key label, model, X-Forwarded-For, User-Agent) are quoted,
/// because they may hold spaces. Every value is also a structured property for a sink that keeps
/// them.</para>
///
/// <para><c>client</c>, <c>forwarded_for</c> and <c>user_agent</c> come last and say which machine
/// and program sent the request, so two callers sharing one key can be told apart. They are new
/// fields at the end of the line; a parser that reads pairs by name is unaffected.</para>
///
/// <para>Registered outside the exception handler, so the status logged is the one the handler
/// settled on. <c>tenant</c> and <c>key</c> are the slug and the key's label, the same values the
/// Prometheus series carry: never the secret, its hash or its prefix.</para>
/// </remarks>
public sealed partial class InferenceAccessLogMiddleware(
    RequestDelegate next,
    ILogger<InferenceAccessLogMiddleware> logger)
{
    public async Task InvokeAsync(HttpContext context)
    {
        if (!InferenceRouteClassifier.IsRoutableInference(context))
        {
            await next(context).ConfigureAwait(false);
            return;
        }

        var started = Stopwatch.GetTimestamp();
        try
        {
            await next(context).ConfigureAwait(false);
        }
        finally
        {
            Write(context, Stopwatch.GetElapsedTime(started));
        }
    }

    private void Write(HttpContext context, TimeSpan elapsed)
    {
        var caller = MetricCaller.From(
            context.Items.TryGetValue(TenantContextKeys.HttpContextItemKey, out var tenant)
                ? tenant as TenantContext
                : null);

        InferenceRequestParseCache.TryGet(context, out var parsed);
        var model = InferenceAccessLog.Read(
            context,
            InferenceAccessLog.ModelKey,
            string.IsNullOrWhiteSpace(parsed?.Model) ? InferenceAccessLog.Unknown : parsed.Value.Model!);

        var statusCode = context.Response.StatusCode;
        var outcome = InferenceAccessLog.Read(context, InferenceAccessLog.OutcomeKey, ResolveOutcome(context, statusCode));
        var limitDecision = InferenceAccessLog.Read(context, InferenceAccessLog.LimitDecisionKey, InferenceAccessLog.None);
        var limitScope = InferenceAccessLog.Read(context, InferenceAccessLog.LimitScopeKey, InferenceAccessLog.None);
        var upstreamStatus =
            context.Items.TryGetValue(InferenceAccessLog.UpstreamStatusKey, out var upstream) && upstream is int upstreamCode
                ? upstreamCode.ToString(CultureInfo.InvariantCulture)
                : InferenceAccessLog.None;
        var requestId = context.Items.TryGetValue(RequestIdKeys.HttpContextItemKey, out var id)
            ? id?.ToString() ?? InferenceAccessLog.Unknown
            : InferenceAccessLog.Unknown;
        var client = ResolveClientAddress(context);
        // The header as it arrived, captured before the forwarded-headers middleware consumed it;
        // the live header when that middleware is off. Never X-Original-For: that is the proxy
        // directly in front (the edge, with a port), which says nothing about the caller.
        var forwardedFor = Safe(
                context.Items.TryGetValue(InferenceAccessLog.ForwardedForKey, out var captured)
                    ? captured as string
                    : context.Request.Headers["X-Forwarded-For"].ToString(),
                MaxForwardedForLength)
            ?? InferenceAccessLog.None;
        var userAgent = Safe(context.Request.Headers.UserAgent.ToString(), MaxUserAgentLength)
            ?? InferenceAccessLog.None;

        // The same facts on the request's span, when one is being recorded.
        if (Activity.Current is { IsAllDataRequested: true } activity)
        {
            activity.SetTag("gateway.request_id", requestId);
            activity.SetTag("gateway.tenant", caller.Tenant);
            activity.SetTag("gateway.key", caller.Key);
            activity.SetTag("gateway.model", model);
            activity.SetTag("gateway.outcome", outcome);
            activity.SetTag("gateway.limit_decision", limitDecision);
            activity.SetTag("gateway.limit_scope", limitScope);
            activity.SetTag("client.address", client);
            activity.SetTag("user_agent.original", userAgent);
        }

        LogRequest(
            logger,
            requestId,
            Quotable(caller.Tenant),
            Quotable(caller.Key),
            Quotable(model),
            parsed?.Stream ?? false,
            statusCode,
            outcome,
            limitDecision,
            limitScope,
            upstreamStatus,
            (long)elapsed.TotalMilliseconds,
            client,
            forwardedFor,
            userAgent);
    }

    /// <summary>Longest user agent kept; real clients send well under this, and a line must stay one line.</summary>
    private const int MaxUserAgentLength = 160;

    /// <summary>Longest X-Forwarded-For kept: enough for a chain of several hops.</summary>
    private const int MaxForwardedForLength = 120;

    /// <summary>
    /// The peer the gateway trusts as the caller: the connection's address, already replaced by the
    /// forwarded one when <c>Gateway:ForwardedHeaders</c> trusts the proxy in front. An IPv4 peer on
    /// a dual-stack socket is written as IPv4.
    /// </summary>
    private static string ResolveClientAddress(HttpContext context)
    {
        var address = context.Connection.RemoteIpAddress;
        if (address is null)
        {
            return InferenceAccessLog.Unknown;
        }

        return (address.IsIPv4MappedToIPv6 ? address.MapToIPv4() : address).ToString();
    }

    /// <summary>
    /// A header value as one safe quoted value: control characters and double quotes replaced, cut
    /// to <paramref name="maxLength"/>. Null when absent or blank. These values come from the
    /// caller, so nothing in them may start a new line or end the quoted value early.
    /// </summary>
    private static string? Safe(string? value, int maxLength)
    {
        var raw = value?.Trim() ?? string.Empty;
        if (raw.Length == 0)
        {
            return null;
        }

        var length = Math.Min(raw.Length, maxLength);
        return string.Create(length, raw, static (span, source) =>
        {
            for (var i = 0; i < span.Length; i++)
            {
                var c = source[i];
                span[i] = c == '"' ? '\'' : char.IsControl(c) ? ' ' : c;
            }
        });
    }

    /// <summary>
    /// A key label and a model name are free text and are written between double quotes, so a
    /// double quote inside one would end the value early for whatever parses the line.
    /// </summary>
    private static string Quotable(string value) =>
        value.Contains('"', StringComparison.Ordinal) ? value.Replace('"', '\'') : value;

    /// <summary>
    /// The outcome of a request nothing on the path named one for: the gateway's own error code
    /// when it answered with one, otherwise whether the status is an error.
    /// </summary>
    private static string ResolveOutcome(HttpContext context, int statusCode)
    {
        if (context.Response.Headers.TryGetValue(GatewayHeaders.ErrorCode, out var code) &&
            code.ToString() is { Length: > 0 } errorCode)
        {
            return errorCode;
        }

        return statusCode >= StatusCodes.Status400BadRequest ? "error" : "success";
    }

    [LoggerMessage(
        EventId = 3300,
        EventName = "InferenceRequest",
        Level = LogLevel.Information,
        Message = "inference_request request_id={RequestId} tenant=\"{Tenant}\" key=\"{Key}\" model=\"{Model}\" "
            + "stream={Stream} status={StatusCode} outcome={Outcome} limit_decision={LimitDecision} "
            + "limit_scope={LimitScope} upstream_status={UpstreamStatus} duration_ms={DurationMs} "
            + "client={Client} forwarded_for=\"{ForwardedFor}\" user_agent=\"{UserAgent}\"")]
    private static partial void LogRequest(
        ILogger logger,
        string requestId,
        string tenant,
        string key,
        string model,
        bool stream,
        int statusCode,
        string outcome,
        string limitDecision,
        string limitScope,
        string upstreamStatus,
        long durationMs,
        string client,
        string forwardedFor,
        string userAgent);
}
