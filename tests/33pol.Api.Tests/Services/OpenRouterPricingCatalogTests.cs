using System.Net;
using System.Text;
using System.Text.Json;
using FluentAssertions;
using Microsoft.Extensions.Logging.Abstractions;
using Pol33.Api.Services;

namespace Pol33.Api.Tests.Services;

public sealed class OpenRouterPricingCatalogTests
{
    private const string Catalog = """
        {"data":[
          {"id":"google/gemini-3.8-flash","pricing":{"prompt":"0.00000075","completion":"0.00000375","input_cache_read":"0.000000075"}},
          {"id":"openrouter/auto","pricing":{"prompt":"-1","completion":"-1"}},
          {"id":"vendor/unpriced"},
          {"id":"vendor/null-price","pricing":null},
          {"pricing":{"prompt":"1","completion":"1"}}
        ]}
        """;

    [Fact]
    public void Parse_KeepsEachPricingObjectAsSent_AndSkipsModelsWithout()
    {
        using var doc = JsonDocument.Parse(Catalog);

        var pricing = OpenRouterPricingCatalog.Parse(doc.RootElement);

        pricing.Keys.Should().BeEquivalentTo(["google/gemini-3.8-flash", "openrouter/auto"]);
        pricing["google/gemini-3.8-flash"].GetRawText()
            .Should().Be("""{"prompt":"0.00000075","completion":"0.00000375","input_cache_read":"0.000000075"}""");
        pricing["openrouter/auto"].GetProperty("prompt").GetString().Should().Be("-1", "a router's -1 is passed on for the caller to refuse");
    }

    [Theory]
    [InlineData("[]")]
    [InlineData("""{"data":{}}""")]
    [InlineData("""{"object":"list"}""")]
    public void Parse_AnythingButADataArray_IsEmpty(string json)
    {
        using var doc = JsonDocument.Parse(json);
        OpenRouterPricingCatalog.Parse(doc.RootElement).Should().BeEmpty();
    }

    [Theory]
    [InlineData("https://openrouter.ai/api", "https://openrouter.ai/api/v1/models")]
    [InlineData("https://openrouter.ai/api/", "https://openrouter.ai/api/v1/models")]
    [InlineData("http://127.0.0.1:18080", "http://127.0.0.1:18080/v1/models")]
    public void CatalogUri_IsTheBackendsV1Models(string backendUrl, string expected)
    {
        OpenRouterPricingCatalog.TryBuildCatalogUri(backendUrl, out var uri).Should().BeTrue();
        uri.AbsoluteUri.Should().Be(expected);
    }

    [Theory]
    [InlineData("")]
    [InlineData("not a url")]
    [InlineData("file:///etc/passwd")]
    public void CatalogUri_RefusesAnythingButHttp(string backendUrl) =>
        OpenRouterPricingCatalog.TryBuildCatalogUri(backendUrl, out _).Should().BeFalse();

    [Fact]
    public async Task Get_ReadsOnce_ForTenMinutes_ThenAgain_WithTheBackendsToken()
    {
        var handler = new StubHandler(_ => Ok(Catalog));
        var clock = new ManualClock(DateTimeOffset.Parse("2026-11-22T10:00:00Z"));
        var catalog = new OpenRouterPricingCatalog(new StubFactory(handler), NullLogger<OpenRouterPricingCatalog>.Instance, clock);

        (await catalog.GetAsync("https://openrouter.ai/api", "sk-upstream", default)).Should().ContainKey("google/gemini-3.8-flash");
        clock.Now += TimeSpan.FromMinutes(9);
        (await catalog.GetAsync("https://openrouter.ai/api", "sk-upstream", default)).Should().NotBeNull();
        handler.Requests.Should().HaveCount(1);
        handler.Requests[0].RequestUri!.AbsoluteUri.Should().Be("https://openrouter.ai/api/v1/models");
        handler.Requests[0].Headers.Authorization!.Parameter.Should().Be("sk-upstream");

        clock.Now += TimeSpan.FromMinutes(2);
        (await catalog.GetAsync("https://openrouter.ai/api", "sk-upstream", default)).Should().NotBeNull();
        handler.Requests.Should().HaveCount(2, "a changed (say, discounted) price is read again after ten minutes");
    }

    [Fact]
    public async Task Get_AFailedRead_IsNull_AndNotKept()
    {
        var fail = true;
        var handler = new StubHandler(_ => fail
            ? new HttpResponseMessage(HttpStatusCode.BadGateway)
            : Ok(Catalog));
        var catalog = new OpenRouterPricingCatalog(new StubFactory(handler), NullLogger<OpenRouterPricingCatalog>.Instance);

        (await catalog.GetAsync("https://openrouter.ai/api", null, default)).Should().BeNull();
        fail = false;
        (await catalog.GetAsync("https://openrouter.ai/api", null, default)).Should().ContainKey("google/gemini-3.8-flash");
        handler.Requests.Should().HaveCount(2);
        handler.Requests[0].Headers.Authorization.Should().BeNull();
    }

    [Fact]
    public async Task Get_ABodyThatIsNotJson_IsNull()
    {
        var handler = new StubHandler(_ => Ok("<html>gateway timeout</html>"));
        var catalog = new OpenRouterPricingCatalog(new StubFactory(handler), NullLogger<OpenRouterPricingCatalog>.Instance);

        (await catalog.GetAsync("https://openrouter.ai/api", null, default)).Should().BeNull();
    }

    private static HttpResponseMessage Ok(string body) =>
        new(HttpStatusCode.OK) { Content = new StringContent(body, Encoding.UTF8, "application/json") };

    private sealed class StubHandler(Func<HttpRequestMessage, HttpResponseMessage> respond) : HttpMessageHandler
    {
        public List<HttpRequestMessage> Requests { get; } = [];

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Requests.Add(request);
            return Task.FromResult(respond(request));
        }
    }

    private sealed class StubFactory(HttpMessageHandler handler) : IHttpClientFactory
    {
        public HttpClient CreateClient(string name) => new(handler, disposeHandler: false);
    }

    private sealed class ManualClock(DateTimeOffset start) : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = start;

        public override DateTimeOffset GetUtcNow() => Now;
    }
}
