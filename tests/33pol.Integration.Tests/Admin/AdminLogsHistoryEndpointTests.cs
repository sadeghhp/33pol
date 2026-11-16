using System.Globalization;
using System.Net;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Primitives;
using Pol33.App.Panels;
using Pol33.Integration.Tests.Support;

namespace Pol33.Integration.Tests.Admin;

/// <summary>
/// <c>GET /admin/api/logs/history</c> against a stand-in Loki: the query the gateway builds, the
/// limits it enforces, who may call it and what a failing Loki turns into.
/// </summary>
public sealed class AdminLogsHistoryEndpointTests : IAsyncLifetime
{
    private const string Route = "/admin/api/logs/history";

    private readonly StubLoki _loki = new();

    public Task InitializeAsync() => _loki.StartAsync();

    public Task DisposeAsync() => _loki.DisposeAsync().AsTask();

    [Fact]
    public async Task Search_WithoutLokiUrl_SaysItIsNotConfigured_AndThePanelListAgrees()
    {
        await using var factory = await CreateFactoryAsync(lokiUrl: null);
        using var client = factory.CreateAdminClient();

        var response = await client.GetAsync(Route);

        response.StatusCode.Should().Be(HttpStatusCode.NotFound);
        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        body.RootElement.GetProperty("code").GetString().Should().Be("logs_history_not_configured");

        using var panels = JsonDocument.Parse(await client.GetStringAsync("/admin/api/panels"));
        var history = panels.RootElement.GetProperty("logsHistory");
        history.GetProperty("configured").GetBoolean().Should().BeFalse();
        history.GetProperty("reachable").GetBoolean().Should().BeFalse();
    }

    [Fact]
    public async Task PanelList_ReportsHistoryAsConfiguredAndReachable_WithItsLimits()
    {
        await using var factory = await CreateFactoryAsync(_loki.Address, settings => settings["Gateway:Panels:LokiRetention"] = "30d");
        using var client = factory.CreateAdminClient();

        using var panels = JsonDocument.Parse(await client.GetStringAsync("/admin/api/panels"));

        var history = panels.RootElement.GetProperty("logsHistory");
        history.GetProperty("configured").GetBoolean().Should().BeTrue();
        history.GetProperty("reachable").GetBoolean().Should().BeTrue();
        history.GetProperty("path").GetString().Should().Be(Route);
        history.GetProperty("maxRangeDays").GetInt32().Should().Be(30);
        history.GetProperty("maxLimit").GetInt32().Should().Be(1000);
        _loki.Requests.Should().Contain(r => r.Path == "/ready");
    }

    [Fact]
    public async Task Search_WithoutACredential_IsRefusedBeforeLokiIsCalled()
    {
        await using var factory = await CreateFactoryAsync(_loki.Address);
        using var client = factory.CreateClient();

        var response = await client.GetAsync(Route);

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        _loki.Requests.Should().BeEmpty();
    }

    [Fact]
    public async Task Search_WithANonOperatorKey_IsForbidden()
    {
        await using var factory = await CreateFactoryAsync(_loki.Address);
        using var admin = factory.CreateAdminClient();
        using var inference = await factory.CreateInferenceClientAsync(admin);

        var response = await inference.GetAsync(Route);

        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        _loki.Requests.Should().BeEmpty();
    }

    [Fact]
    public async Task Search_BuildsTheLogQlFromTheFilters_AndSendsItWithTheRangeAndLimit()
    {
        await using var factory = await CreateFactoryAsync(_loki.Address);
        using var client = factory.CreateAdminClient();

        var response = await client.GetAsync(
            Route + "?from=2026-11-16T09:00:00Z&to=2026-11-16T10:00:00Z&level=warn,ERROR&tenant=easy&key=easy-prod-1"
            + "&model=qwen3&requestId=req_abc&search=timeout&limit=50");

        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
        const string expected =
            "{service=\"gateway\", level=~\"warn|error\"} |= \"inference_request\" |= \"req_abc\" "
            + "|= \"tenant=\\\"easy\\\"\" |= \"key=\\\"easy-prod-1\\\"\" |= \"model=\\\"qwen3\\\"\" |= \"timeout\"";
        var seen = _loki.Requests.Should().ContainSingle(r => r.Path == "/loki/api/v1/query_range").Subject;
        seen.Query["query"].ToString().Should().Be(expected);
        seen.Query["start"].ToString().Should().Be(Nanos("2026-11-16T09:00:00Z"));
        seen.Query["end"].ToString().Should().Be(Nanos("2026-11-16T10:00:00Z"));
        seen.Query["limit"].ToString().Should().Be("50");
        seen.Query["direction"].ToString().Should().Be("backward");

        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        body.RootElement.GetProperty("logql").GetString().Should().Be(expected);
        body.RootElement.GetProperty("limit").GetInt32().Should().Be(50);
    }

    [Fact]
    public async Task Search_WithNoFilters_IsTheLastHourOfTheGatewayService()
    {
        await using var factory = await CreateFactoryAsync(_loki.Address);
        using var client = factory.CreateAdminClient();

        var response = await client.GetAsync(Route);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var seen = _loki.Requests.Should().ContainSingle(r => r.Path == "/loki/api/v1/query_range").Subject;
        seen.Query["query"].ToString().Should().Be("{service=\"gateway\"}");
        seen.Query["limit"].ToString().Should().Be("100");
        var start = long.Parse(seen.Query["start"]!, CultureInfo.InvariantCulture);
        var end = long.Parse(seen.Query["end"]!, CultureInfo.InvariantCulture);
        (end - start).Should().Be((long)TimeSpan.FromHours(1).TotalMilliseconds * 1_000_000);
    }

    [Fact]
    public async Task Search_EscapesValuesInsideTheirStringLiterals()
    {
        await using var factory = await CreateFactoryAsync(_loki.Address);
        using var client = factory.CreateAdminClient();

        var response = await client.GetAsync(
            Route + "?service=*&tenant=" + Uri.EscapeDataString("a\"} |~ \".*") + "&search=" + Uri.EscapeDataString("back\\slash\nline"));

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var seen = _loki.Requests.Should().ContainSingle(r => r.Path == "/loki/api/v1/query_range").Subject;
        seen.Query["query"].ToString().Should().Be(
            "{service=~\".+\"} |= \"inference_request\" |= \"tenant=\\\"a\\\"} |~ \\\".*\\\"\" |= \"back\\\\slash\\nline\"");
    }

    [Theory]
    [InlineData("limit=1001")]
    [InlineData("limit=0")]
    [InlineData("limit=ten")]
    [InlineData("service=gateway\"}")]
    [InlineData("level=err.r")]
    [InlineData("from=2026-11-16T10:00:00Z&to=2026-11-16T09:00:00Z")]
    [InlineData("from=yesterday")]
    [InlineData("from=2026-11-01T00:00:00Z&to=2026-11-16T00:00:00Z")]
    public async Task Search_OutsideTheLimits_IsRefusedWithoutCallingLoki(string query)
    {
        await using var factory = await CreateFactoryAsync(_loki.Address, settings => settings["Gateway:Panels:LokiRetention"] = "14d");
        using var client = factory.CreateAdminClient();

        var response = await client.GetAsync(Route + "?" + query);

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        body.RootElement.GetProperty("code").GetString().Should().Be("invalid_request");
        _loki.Requests.Should().BeEmpty();
    }

    [Fact]
    public async Task Search_RefusesAFilterLongerThanTheCap()
    {
        await using var factory = await CreateFactoryAsync(_loki.Address);
        using var client = factory.CreateAdminClient();

        var response = await client.GetAsync(Route + "?search=" + new string('x', LogsHistoryQuery.MaxTextLength + 1));

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        _loki.Requests.Should().BeEmpty();
    }

    [Fact]
    public async Task Search_ReturnsLinesNewestFirst_WithInferenceFieldsAndAnExploreLink()
    {
        _loki.Body = """
            {"status":"success","data":{"resultType":"streams","result":[
              {"stream":{"service":"gateway","container":"33pol-gateway-1","level":"info"},
               "values":[["1794826031000000000","[10:47:11 INF] inference_request request_id=req_1 tenant=\"easy\" key=\"easy prod\" model=\"qwen3\" stream=True status=429 outcome=rate_limit_exceeded limit_decision=refused limit_scope=tenant upstream_status=none duration_ms=3"]]},
              {"stream":{"service":"gateway","container":"33pol-gateway-1","level":"warn"},
               "values":[["1794826032000000000","[10:47:12 WRN] Backend slow"],["1794826030000000000","[10:47:10 WRN] Earlier"]]}
            ]}}
            """;
        await using var factory = await CreateFactoryAsync(_loki.Address, settings => settings["Gateway:Panels:GrafanaUrl"] = _loki.Address);
        using var client = factory.CreateAdminClient();

        using var body = JsonDocument.Parse(await client.GetStringAsync(Route + "?limit=2"));

        var lines = body.RootElement.GetProperty("lines").EnumerateArray().ToArray();
        lines.Should().HaveCount(2);
        lines[0].GetProperty("text").GetString().Should().Be("[10:47:12 WRN] Backend slow");
        lines[1].GetProperty("text").GetString().Should().StartWith("[10:47:11 INF] inference_request");
        lines[0].GetProperty("level").GetString().Should().Be("warn");
        lines[0].GetProperty("request").ValueKind.Should().Be(JsonValueKind.Null);
        lines[0].GetProperty("time").GetDateTimeOffset().Should().Be(DateTimeOffset.FromUnixTimeSeconds(1794826032));

        var request = lines[1].GetProperty("request");
        request.GetProperty("requestId").GetString().Should().Be("req_1");
        request.GetProperty("key").GetString().Should().Be("easy prod");
        request.GetProperty("stream").GetBoolean().Should().BeTrue();
        request.GetProperty("status").GetInt32().Should().Be(429);
        request.GetProperty("limitScope").GetString().Should().Be("tenant");
        request.GetProperty("upstreamStatus").ValueKind.Should().Be(JsonValueKind.Null);
        request.GetProperty("durationMs").GetInt64().Should().Be(3);

        body.RootElement.GetProperty("truncated").GetBoolean().Should().BeTrue();
        var explore = body.RootElement.GetProperty("exploreUrl").GetString()!;
        explore.Should().StartWith("/admin/grafana/explore?schemaVersion=1&orgId=1&panes=");
        var panes = Uri.UnescapeDataString(explore[(explore.IndexOf("panes=", StringComparison.Ordinal) + 6)..]);
        using var panesJson = JsonDocument.Parse(panes);
        var pane = panesJson.RootElement.EnumerateObject().Single().Value;
        pane.GetProperty("queries")[0].GetProperty("expr").GetString().Should().Be("{service=\"gateway\"}");
        pane.GetProperty("queries")[0].GetProperty("datasource").GetProperty("uid").GetString().Should().Be("loki");
    }

    [Fact]
    public async Task Search_WithoutGrafana_HasNoExploreLink()
    {
        await using var factory = await CreateFactoryAsync(_loki.Address);
        using var client = factory.CreateAdminClient();

        using var body = JsonDocument.Parse(await client.GetStringAsync(Route));

        body.RootElement.GetProperty("exploreUrl").ValueKind.Should().Be(JsonValueKind.Null);
        body.RootElement.GetProperty("lines").GetArrayLength().Should().Be(0);
        body.RootElement.GetProperty("truncated").GetBoolean().Should().BeFalse();
    }

    [Fact]
    public async Task Search_WhenLokiFails_IsABadGatewayWithLokisReason()
    {
        _loki.Status = StatusCodes.Status400BadRequest;
        _loki.Body = "the query time range exceeds the limit (query length: 721h, limit: 720h)";
        await using var factory = await CreateFactoryAsync(_loki.Address);
        using var client = factory.CreateAdminClient();

        var response = await client.GetAsync(Route);

        response.StatusCode.Should().Be(HttpStatusCode.BadGateway);
        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        body.RootElement.GetProperty("code").GetString().Should().Be("loki_error");
        body.RootElement.GetProperty("message").GetString().Should().Contain("query time range exceeds");
    }

    [Fact]
    public async Task Search_WhenLokiIsSlow_TimesOutAsAGatewayTimeout()
    {
        _loki.Delay = TimeSpan.FromSeconds(5);
        await using var factory = await CreateFactoryAsync(_loki.Address, settings => settings["Gateway:Panels:LokiTimeoutSeconds"] = "1");
        using var client = factory.CreateAdminClient();

        var response = await client.GetAsync(Route);

        response.StatusCode.Should().Be(HttpStatusCode.GatewayTimeout);
        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        body.RootElement.GetProperty("code").GetString().Should().Be("loki_timeout");
    }

    [Fact]
    public async Task Search_WhenNothingListens_IsABadGateway()
    {
        await using var factory = await CreateFactoryAsync("http://127.0.0.1:1");
        using var client = factory.CreateAdminClient();

        var response = await client.GetAsync(Route);

        response.StatusCode.Should().Be(HttpStatusCode.BadGateway);
        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        body.RootElement.GetProperty("code").GetString().Should().Be("loki_unreachable");
    }

    [Fact]
    public void Quote_EscapesQuotesBackslashesAndControlCharacters()
    {
        LogsHistoryQuery.Quote("a\"b\\c\td\u0001").Should().Be("\"a\\\"b\\\\c\\td\\u0001\"");
    }

    [Theory]
    [InlineData("60d", 60 * 24)]
    [InlineData("8w", 8 * 7 * 24)]
    [InlineData("1440h", 1440)]
    [InlineData("1d12h", 36)]
    public void LogDuration_ReadsLokiDurations(string text, int hours)
    {
        LogDuration.TryParse(text, out var value).Should().BeTrue();
        value.Should().Be(TimeSpan.FromHours(hours));
    }

    [Theory]
    [InlineData("")]
    [InlineData("60")]
    [InlineData("60 days")]
    [InlineData("-1d")]
    public void LogDuration_RefusesAnythingElse(string text) =>
        LogDuration.TryParse(text, out _).Should().BeFalse();

    [Fact]
    public void InferenceFields_AreNullForOtherLines()
    {
        InferenceRequestFields.TryParse("[10:00:00 INF] Request finished in 3 ms").Should().BeNull();
    }

    private static string Nanos(string iso) =>
        (DateTimeOffset.Parse(iso, CultureInfo.InvariantCulture).ToUnixTimeMilliseconds() * 1_000_000)
        .ToString(CultureInfo.InvariantCulture);

    private static async Task<WebApplicationFactory<Program>> CreateFactoryAsync(
        string? lokiUrl,
        Action<IDictionary<string, string?>>? configure = null)
    {
        var factory = GatewayWebApplicationFactory.CreateWithInMemoryDatabase(configureSettings: settings =>
        {
            if (lokiUrl is not null)
            {
                settings["Gateway:Panels:LokiUrl"] = lokiUrl;
            }

            configure?.Invoke(settings);
        });
        await GatewayWebApplicationFactory.EnsureAuthReadyAsync(factory);
        return factory;
    }

    private sealed record SeenRequest(string Path, Dictionary<string, StringValues> Query);

    /// <summary>Stands in for Loki: records each request and answers with <see cref="Body"/>.</summary>
    private sealed class StubLoki : IAsyncDisposable
    {
        private readonly List<SeenRequest> _requests = [];
        private WebApplication? _app;

        public string Address { get; private set; } = string.Empty;

        public int Status { get; set; } = StatusCodes.Status200OK;

        public string Body { get; set; } = """{"status":"success","data":{"resultType":"streams","result":[]}}""";

        public TimeSpan Delay { get; set; } = TimeSpan.Zero;

        public IReadOnlyList<SeenRequest> Requests
        {
            get
            {
                lock (_requests)
                {
                    return _requests.ToArray();
                }
            }
        }

        public async Task StartAsync()
        {
            var builder = WebApplication.CreateSlimBuilder();
            builder.Logging.ClearProviders();
            builder.WebHost.UseUrls("http://127.0.0.1:0");
            _app = builder.Build();
            _app.Run(async context =>
            {
                lock (_requests)
                {
                    _requests.Add(new SeenRequest(
                        context.Request.Path.Value ?? string.Empty,
                        context.Request.Query.ToDictionary(q => q.Key, q => q.Value)));
                }

                if (context.Request.Path == "/ready")
                {
                    await context.Response.WriteAsync("ready");
                    return;
                }

                if (Delay > TimeSpan.Zero)
                {
                    try
                    {
                        await Task.Delay(Delay, context.RequestAborted);
                    }
                    catch (OperationCanceledException)
                    {
                        return;
                    }
                }

                context.Response.StatusCode = Status;
                context.Response.ContentType = Status == StatusCodes.Status200OK ? "application/json" : "text/plain";
                await context.Response.WriteAsync(Body);
            });
            await _app.StartAsync();
            Address = _app.Urls.First();
        }

        public async ValueTask DisposeAsync()
        {
            if (_app is not null)
            {
                await _app.DisposeAsync();
            }
        }
    }
}
