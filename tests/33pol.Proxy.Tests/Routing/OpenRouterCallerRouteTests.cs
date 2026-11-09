using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Pol33.Core.Routing;
using Pol33.Proxy.Forwarding;
using Pol33.Proxy.Middleware;
using Pol33.Proxy.Parsing;
using Pol33.Proxy.Routing;

namespace Pol33.Proxy.Tests.Routing;

/// <summary>
/// The pieces that let easy-agent-api send its OpenRouter traffic through the gateway: the
/// provider prefix, the Decisions route, and the <c>models</c> fallback list.
/// </summary>
public sealed class OpenRouterCallerRouteTests
{
    [Theory]
    [InlineData("/openrouter/v1/chat/completions", "/v1/chat/completions")]
    [InlineData("/OpenRouter/v1/models", "/v1/models")]
    [InlineData("/openrouter/v1/models/google/gemini-3.8-flash/endpoints", "/v1/models/google/gemini-3.8-flash/endpoints")]
    [InlineData("/openrouter/alpha/decisions", "/alpha/decisions")]
    [InlineData("/openrouter/v1/key", "/v1/key")]
    public void TrySplit_ProviderPrefix_IsMovedOff(string path, string rest)
    {
        ProviderRoutePrefixMiddleware.TrySplit(new PathString(path), out var prefix, out var remaining, out var provider)
            .Should().BeTrue();

        prefix.Value.Should().Be("/openrouter");
        remaining.Value.Should().Be(rest);
        provider.Should().Be("openrouter");
    }

    [Theory]
    [InlineData("/v1/chat/completions")]
    [InlineData("/openrouter/admin/api/keys")]
    [InlineData("/openrouter/health/ready")]
    [InlineData("/openrouterx/v1/chat/completions")]
    [InlineData("/deepseek/v1/chat/completions")]
    public void TrySplit_NoCallerRouteUnderAPrefix_IsLeftAlone(string path)
    {
        ProviderRoutePrefixMiddleware.TrySplit(new PathString(path), out _, out _, out _).Should().BeFalse();
    }

    [Fact]
    public async Task Middleware_RecordsScopeAndPathBase_AndFoldsTheDecisionsAlias()
    {
        var context = new DefaultHttpContext();
        context.Request.Path = "/openrouter/v1/alpha/decisions";
        PathString seenPath = default;
        var middleware = new ProviderRoutePrefixMiddleware(ctx =>
        {
            seenPath = ctx.Request.Path;
            return Task.CompletedTask;
        });

        await middleware.InvokeAsync(context);

        seenPath.Value.Should().Be("/alpha/decisions");
        context.Request.PathBase.Value.Should().Be("/openrouter");
        ProviderRouteScope.Get(context.Items).Should().Be("openrouter");
    }

    [Fact]
    public async Task Middleware_UnprefixedRequest_HasNoScope()
    {
        var context = new DefaultHttpContext();
        context.Request.Path = "/v1/chat/completions";
        var middleware = new ProviderRoutePrefixMiddleware(_ => Task.CompletedTask);

        await middleware.InvokeAsync(context);

        context.Request.Path.Value.Should().Be("/v1/chat/completions");
        ProviderRouteScope.Get(context.Items).Should().BeNull();
    }

    [Fact]
    public void Classifier_DecisionsIsRoutable_AndKeyIsControlPlane()
    {
        InferenceRouteClassifier.IsRoutablePath("/alpha/decisions").Should().BeTrue();
        InferenceRouteClassifier.IsDecisionsPath("/alpha/decisions/").Should().BeTrue();
        InferenceRouteClassifier.IsRoutablePath("/v1/alpha/decisions").Should().BeFalse("the alias is folded before routing");
        InferenceRouteClassifier.CanonicalizeAlias("/v1/alpha/decisions").Value.Should().Be("/alpha/decisions");
        InferenceRouteClassifier.CanonicalizeAlias("/v1/chat/completions").Value.Should().Be("/v1/chat/completions");

        var context = new DefaultHttpContext();
        context.Request.Path = "/v1/key";
        InferenceRouteClassifier.IsControlPlane(context).Should().BeTrue();
    }

    [Theory]
    [InlineData(null, "self-hosted", true)]
    [InlineData("openrouter", "openrouter", true)]
    [InlineData("openrouter", "OpenRouter", true)]
    [InlineData("openrouter", "self-hosted", false)]
    [InlineData("openrouter", "deepseek", false)]
    public void Scope_AdmitsOnlyItsProvider(string? scope, string provider, bool admitted)
    {
        ProviderRouteScope.Admits(scope, provider).Should().Be(admitted);
    }

    [Fact]
    public async Task Parser_ReadsTheModelsFallbackList_WithEachRange()
    {
        const string json = """{"model":"a","models":["qwen/x", "b\/c"],"provider":{"order":["x"]}}""";
        var bytes = Encoding.UTF8.GetBytes(json);
        await using var body = new MemoryStream(bytes);

        var info = await InferenceRequestParser.ParseAsync(body);

        info.FallbackModelsMalformed.Should().BeFalse();
        info.FallbackModels.Should().NotBeNull();
        info.FallbackModels!.Select(m => m.Id).Should().Equal("qwen/x", "b/c");
        foreach (var entry in info.FallbackModels)
        {
            var token = Encoding.UTF8.GetString(bytes, (int)entry.ValueRange.Start, (int)entry.ValueRange.Length);
            JsonSerializer.Deserialize<string>(token).Should().Be(entry.Id);
        }
    }

    [Fact]
    public async Task Parser_LargeFallbackList_ReadsAcrossBufferRefills()
    {
        var ids = Enumerable.Range(0, 2000).Select(i => $"vendor/model-{i:0000}").ToList();
        var json = JsonSerializer.Serialize(new { model = "a", models = ids, messages = new[] { new { content = new string('x', 20_000) } } });
        await using var body = new MemoryStream(Encoding.UTF8.GetBytes(json));

        var info = await InferenceRequestParser.ParseAsync(body);

        info.FallbackModels!.Select(m => m.Id).Should().Equal(ids);
    }

    [Theory]
    [InlineData("""{"model":"a","models":"qwen/x"}""")]
    [InlineData("""{"model":"a","models":["qwen/x",3]}""")]
    [InlineData("""{"model":"a","models":[["qwen/x"]]}""")]
    [InlineData("""{"model":"a","models":[{"id":"qwen/x"}]}""")]
    public async Task Parser_ModelsThatIsNotAListOfStrings_IsMalformed(string json)
    {
        await using var body = new MemoryStream(Encoding.UTF8.GetBytes(json));

        var info = await InferenceRequestParser.ParseAsync(body);

        info.FallbackModelsMalformed.Should().BeTrue();
    }

    [Theory]
    [InlineData("""{"model":"a"}""")]
    [InlineData("""{"model":"a","models":null}""")]
    [InlineData("""{"model":"a","messages":[{"models":["x"]}]}""")]
    public async Task Parser_NoTopLevelModelsList_IsNone(string json)
    {
        await using var body = new MemoryStream(Encoding.UTF8.GetBytes(json));

        var info = await InferenceRequestParser.ParseAsync(body);

        info.FallbackModels.Should().BeNull();
        info.FallbackModelsMalformed.Should().BeFalse();
    }

    [Fact]
    public async Task Parser_DuplicateModelsKey_IsRejected()
    {
        await using var body = new MemoryStream(Encoding.UTF8.GetBytes("""{"model":"a","models":["x"],"models":["y"]}"""));

        var act = () => InferenceRequestParser.ParseAsync(body);

        await act.Should().ThrowAsync<JsonException>();
    }

    [Fact]
    public async Task Transformer_RewritesModelAndEveryFallbackId_LeavingTheRestByteForByte()
    {
        const string json = """{"model":"alias", "models":["alias","other"] ,"provider":{"order":["google-ai-studio"]}}""";
        var context = new DefaultHttpContext();
        context.Request.Path = "/v1/chat/completions";
        context.Request.Body = new MemoryStream(Encoding.UTF8.GetBytes(json));
        context.Request.Body.Position = 0;
        var info = await InferenceRequestParser.ParseAsync(context.Request.Body);
        context.Request.Body.Position = 0;

        var transformer = new StreamingHttpTransformer(
            isStreaming: false,
            clientModelName: info.Model,
            canonicalModelId: "vendor/canonical",
            modelValueRange: info.ModelValueRange)
        {
            AdditionalRewrites =
            [
                new BodyValueRewrite(info.FallbackModels![0].ValueRange, "vendor/canonical"),
                new BodyValueRewrite(info.FallbackModels![1].ValueRange, "vendor/other"),
            ],
        };
        var proxyRequest = new HttpRequestMessage(HttpMethod.Post, "http://upstream")
        {
            Content = new StreamContent(context.Request.Body),
        };

        await transformer.TransformRequestAsync(context, proxyRequest, "https://openrouter.ai/api", CancellationToken.None);

        const string expected = """{"model":"vendor/canonical", "models":["vendor/canonical","vendor/other"] ,"provider":{"order":["google-ai-studio"]}}""";
        (await proxyRequest.Content!.ReadAsStringAsync()).Should().Be(expected);
        proxyRequest.Content.Headers.ContentLength.Should().Be(Encoding.UTF8.GetByteCount(expected));
    }

    [Fact]
    public async Task Transformer_OnlyFallbackIdsChange_StillRewrites()
    {
        const string json = """{"model":"vendor/a","models":["alias-b"]}""";
        var context = new DefaultHttpContext();
        context.Request.Path = "/v1/chat/completions";
        context.Request.Body = new MemoryStream(Encoding.UTF8.GetBytes(json));
        var info = await InferenceRequestParser.ParseAsync(context.Request.Body);
        context.Request.Body.Position = 0;

        var transformer = new StreamingHttpTransformer(false, info.Model, "vendor/a", modelValueRange: info.ModelValueRange)
        {
            AdditionalRewrites = [new BodyValueRewrite(info.FallbackModels![0].ValueRange, "vendor/b")],
        };
        var proxyRequest = new HttpRequestMessage(HttpMethod.Post, "http://upstream")
        {
            Content = new StreamContent(context.Request.Body),
        };

        await transformer.TransformRequestAsync(context, proxyRequest, "https://openrouter.ai/api", CancellationToken.None);

        (await proxyRequest.Content!.ReadAsStringAsync()).Should().Be("""{"model":"vendor/a","models":["vendor/b"]}""");
    }

    [Fact]
    public async Task Transformer_DecisionsPath_GoesToTheBackendsAlphaDecisions()
    {
        var context = new DefaultHttpContext();
        context.Request.Path = "/alpha/decisions";
        var transformer = new StreamingHttpTransformer(false, null, "cloudflare/clef");
        var proxyRequest = new HttpRequestMessage(HttpMethod.Post, "http://upstream");

        await transformer.TransformRequestAsync(context, proxyRequest, "https://openrouter.ai/api", CancellationToken.None);

        proxyRequest.RequestUri!.AbsoluteUri.Should().Be("https://openrouter.ai/api/alpha/decisions");
    }
}
