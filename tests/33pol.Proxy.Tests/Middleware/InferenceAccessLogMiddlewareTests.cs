using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;
using Pol33.Core.Errors;
using Pol33.Core.Identity;
using Pol33.Core.RateLimiting;
using Pol33.Proxy.Diagnostics;
using Pol33.Proxy.Middleware;

namespace Pol33.Proxy.Tests.Middleware;

public sealed class InferenceAccessLogMiddlewareTests
{
    [Fact]
    public async Task InvokeAsync_ForwardedRequest_WritesOneLineWithWhoWhatAndHowItEnded()
    {
        var logger = new CapturingLogger();
        var middleware = new InferenceAccessLogMiddleware(
            context =>
            {
                context.Items[TenantContextKeys.HttpContextItemKey] = new TenantContext
                {
                    TenantId = Guid.NewGuid().ToString(),
                    TenantSlug = "easy",
                    ApiKeyId = Guid.NewGuid().ToString(),
                    ApiKeyLabel = "easy prod 1",
                };
                InferenceAccessLog.SetLimitDecision(context, admitted: true, scope: null);
                InferenceAccessLog.SetModel(context, "qwen3");
                InferenceAccessLog.SetUpstreamStatus(context, 200);
                InferenceAccessLog.SetOutcome(context, "success");
                context.Response.StatusCode = StatusCodes.Status200OK;
                return Task.CompletedTask;
            },
            logger);
        var context = CreateContext("/v1/chat/completions");
        context.Items[RequestIdKeys.HttpContextItemKey] = "req_abc";

        await middleware.InvokeAsync(context);

        logger.Lines.Should().ContainSingle();
        var line = logger.Lines[0];
        line.Level.Should().Be(LogLevel.Information);
        line.Message.Should().StartWith("inference_request request_id=req_abc tenant=\"easy\" key=\"easy prod 1\" model=\"qwen3\" ");
        line.Message.Should().Contain("status=200 outcome=success limit_decision=admitted limit_scope=none upstream_status=200 ");
        line.Properties["Tenant"].Should().Be("easy");
        line.Properties["UpstreamStatus"].Should().Be("200");
    }

    [Fact]
    public async Task InvokeAsync_RefusedByTheRateLimiter_NamesTheScopeAndHasNoUpstreamStatus()
    {
        var logger = new CapturingLogger();
        var middleware = new InferenceAccessLogMiddleware(
            context =>
            {
                InferenceAccessLog.SetLimitDecision(context, admitted: false, RateLimitScope.ApiKey);
                context.Response.StatusCode = StatusCodes.Status429TooManyRequests;
                context.Response.Headers[GatewayHeaders.ErrorCode] = "rate_limit_exceeded";
                return Task.CompletedTask;
            },
            logger);

        await middleware.InvokeAsync(CreateContext("/v1/embeddings"));

        var message = logger.Lines.Should().ContainSingle().Subject.Message;
        message.Should().Contain("tenant=\"anonymous\" key=\"(none)\" model=\"unknown\" ");
        message.Should().Contain("status=429 outcome=rate_limit_exceeded limit_decision=refused limit_scope=api_key upstream_status=none ");
    }

    /// <summary>A stream cap refuses after the rate stage admitted: the line reads as refused.</summary>
    [Fact]
    public async Task InvokeAsync_LaterRefusalReplacesAnEarlierAdmission()
    {
        var logger = new CapturingLogger();
        var middleware = new InferenceAccessLogMiddleware(
            context =>
            {
                InferenceAccessLog.SetLimitDecision(context, admitted: true, scope: null);
                InferenceAccessLog.SetLimitDecision(context, admitted: false, RateLimitScope.Tenant);
                return Task.CompletedTask;
            },
            logger);

        await middleware.InvokeAsync(CreateContext("/v1/chat/completions"));

        logger.Lines[0].Message.Should().Contain("limit_decision=refused limit_scope=tenant ");
    }

    [Fact]
    public async Task InvokeAsync_QuoteInsideAKeyLabel_CannotEndTheValueEarly()
    {
        var logger = new CapturingLogger();
        var middleware = new InferenceAccessLogMiddleware(
            context =>
            {
                context.Items[TenantContextKeys.HttpContextItemKey] = new TenantContext
                {
                    TenantId = Guid.NewGuid().ToString(),
                    TenantSlug = "easy",
                    ApiKeyId = Guid.NewGuid().ToString(),
                    ApiKeyLabel = "the \"main\" key",
                };
                return Task.CompletedTask;
            },
            logger);

        await middleware.InvokeAsync(CreateContext("/v1/chat/completions"));

        logger.Lines[0].Message.Should().Contain(" key=\"the 'main' key\" ");
    }

    /// <summary>Two callers sharing one key are told apart by where they connect from and what they run.</summary>
    [Fact]
    public async Task InvokeAsync_WritesTheClientAddressForwardedForAndUserAgent()
    {
        var logger = new CapturingLogger();
        var middleware = new InferenceAccessLogMiddleware(_ => Task.CompletedTask, logger);
        var context = CreateContext("/v1/chat/completions");
        context.Connection.RemoteIpAddress = System.Net.IPAddress.Parse("::ffff:10.233.73.174");
        context.Request.Headers["X-Forwarded-For"] = "10.1.2.3, 10.4.5.6";
        context.Request.Headers.UserAgent = "AsyncOpenAI/Python 1.99.0";

        await middleware.InvokeAsync(context);

        var line = logger.Lines.Should().ContainSingle().Subject;
        line.Message.Should().EndWith(
            " client=10.233.73.174 forwarded_for=\"10.1.2.3, 10.4.5.6\" user_agent=\"AsyncOpenAI/Python 1.99.0\"");
        line.Properties["Client"].Should().Be("10.233.73.174");
    }

    /// <summary>
    /// Behind a trusted edge the forwarded-headers middleware consumes X-Forwarded-For and leaves
    /// X-Original-For naming the edge itself. The line keeps the header as it arrived, never the edge.
    /// </summary>
    [Fact]
    public async Task InvokeAsync_HeaderConsumedByForwardedHeaders_LogsItAsItArrived()
    {
        var logger = new CapturingLogger();
        var middleware = new InferenceAccessLogMiddleware(_ => Task.CompletedTask, logger);
        var context = CreateContext("/v1/chat/completions");
        context.Request.Headers["X-Forwarded-For"] = "87.107.38.130";
        InferenceAccessLog.CaptureForwardedFor(context);
        context.Request.Headers.Remove("X-Forwarded-For");
        context.Request.Headers["X-Original-For"] = "[::ffff:172.18.0.7]:38958";
        context.Connection.RemoteIpAddress = System.Net.IPAddress.Parse("87.107.38.130");

        await middleware.InvokeAsync(context);

        logger.Lines[0].Message.Should().Contain(" client=87.107.38.130 forwarded_for=\"87.107.38.130\" ");
        logger.Lines[0].Message.Should().NotContain("172.18.0.7");
    }

    [Fact]
    public async Task InvokeAsync_NoPeerOrHeaders_WritesUnknownAndNone()
    {
        var logger = new CapturingLogger();
        var middleware = new InferenceAccessLogMiddleware(_ => Task.CompletedTask, logger);

        await middleware.InvokeAsync(CreateContext("/v1/chat/completions"));

        logger.Lines[0].Message.Should().EndWith(" client=unknown forwarded_for=\"none\" user_agent=\"none\"");
    }

    /// <summary>The user agent is the caller's text: it may not break the line or the quoting, nor run on.</summary>
    [Fact]
    public async Task InvokeAsync_HostileUserAgent_IsKeptOnOneLineQuotedAndCut()
    {
        var logger = new CapturingLogger();
        var middleware = new InferenceAccessLogMiddleware(_ => Task.CompletedTask, logger);
        var context = CreateContext("/v1/chat/completions");
        context.Request.Headers.UserAgent = "evil\" status=200\tx" + new string('a', 400);

        await middleware.InvokeAsync(context);

        var message = logger.Lines[0].Message;
        message.Should().NotContain("\t").And.NotContain("evil\"");
        message.Should().Contain("user_agent=\"evil' status=200 x");
        var agent = (string)logger.Lines[0].Properties["UserAgent"]!;
        agent.Length.Should().Be(160);
    }

    [Fact]
    public async Task InvokeAsync_WhenThePipelineThrows_StillWritesTheLine()
    {
        var logger = new CapturingLogger();
        var middleware = new InferenceAccessLogMiddleware(_ => throw new InvalidOperationException("boom"), logger);

        var act = () => middleware.InvokeAsync(CreateContext("/v1/chat/completions"));

        await act.Should().ThrowAsync<InvalidOperationException>();
        logger.Lines.Should().ContainSingle();
    }

    [Theory]
    [InlineData("/admin/api/summary")]
    [InlineData("/v1/models")]
    [InlineData("/metrics")]
    public async Task InvokeAsync_NotAnInferenceRequest_WritesNothing(string path)
    {
        var logger = new CapturingLogger();
        var middleware = new InferenceAccessLogMiddleware(_ => Task.CompletedTask, logger);

        await middleware.InvokeAsync(CreateContext(path, HttpMethods.Get));

        logger.Lines.Should().BeEmpty();
    }

    private static DefaultHttpContext CreateContext(string path, string? method = null)
    {
        var context = new DefaultHttpContext();
        context.Request.Method = method ?? HttpMethods.Post;
        context.Request.Path = path;
        return context;
    }

    private sealed class CapturingLogger : ILogger<InferenceAccessLogMiddleware>
    {
        public List<(LogLevel Level, string Message, Dictionary<string, object?> Properties)> Lines { get; } = [];

        public IDisposable? BeginScope<TState>(TState state)
            where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(
            LogLevel logLevel,
            EventId eventId,
            TState state,
            Exception? exception,
            Func<TState, Exception?, string> formatter)
        {
            var properties = new Dictionary<string, object?>(StringComparer.Ordinal);
            if (state is IEnumerable<KeyValuePair<string, object?>> pairs)
            {
                foreach (var pair in pairs)
                {
                    properties[pair.Key] = pair.Value;
                }
            }

            Lines.Add((logLevel, formatter(state, exception), properties));
        }
    }
}
