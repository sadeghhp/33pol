using System.Net;
using System.Text;
using Microsoft.AspNetCore.Http;
using NSubstitute;
using Pol33.Core.Abstractions;
using Pol33.Core.Models;
using Pol33.Proxy.Forwarding;
using Pol33.Proxy.Parsing;
using Pol33.Proxy.Routing;

namespace Pol33.Proxy.Tests.Forwarding;

/// <summary>
/// Deepgram's speech routes through the gateway: the model is named in the query string, the key
/// is sent as <c>Token</c>, and usage is billed in audio seconds or characters.
/// </summary>
public sealed class SpeechForwardingTests
{
    [Theory]
    [InlineData("/v1/listen", SpeechRoute.Listen)]
    [InlineData("/v1/listen/", SpeechRoute.Listen)]
    [InlineData("/V1/SPEAK", SpeechRoute.Speak)]
    [InlineData("/v1/listen/x", SpeechRoute.None)]
    [InlineData("/x/v1/listen", SpeechRoute.None)]
    [InlineData("/v1/chat/completions", SpeechRoute.None)]
    public void Classify_MatchesTheExactPaths(string path, SpeechRoute expected)
    {
        SpeechRoutes.Classify(new PathString(path)).Should().Be(expected);
    }

    [Theory]
    [InlineData("/v1/listen")]
    [InlineData("/v1/speak")]
    public void SpeechPaths_AreRoutableInference(string path)
    {
        var context = new DefaultHttpContext();
        context.Request.Method = HttpMethods.Post;
        context.Request.Path = path;

        InferenceRouteClassifier.IsRoutableInference(context).Should().BeTrue();
    }

    [Theory]
    [InlineData("?model=alias&smart_format=true", "?model=nova-3&smart_format=true")]
    [InlineData("?smart_format=true&model=alias&language=fa", "?smart_format=true&model=nova-3&language=fa")]
    [InlineData("?smart_format=true", "?smart_format=true&model=nova-3")]
    [InlineData("", "?model=nova-3")]
    public void WithModel_SetsTheModelAndKeepsTheRest(string query, string expected)
    {
        SpeechRoutes.WithModel(new QueryString(query.Length == 0 ? null : query), "nova-3").Value.Should().Be(expected);
    }

    [Fact]
    public void EstimateMaxUnits_ReservesFromTheBodySize()
    {
        // A megabyte of audio cannot be more than 1,000 seconds at 8 kbit/s.
        SpeechRoutes.EstimateMaxUnits(SpeechRoute.Listen, 1_000_000).Should().Be(1_000);
        SpeechRoutes.EstimateMaxUnits(SpeechRoute.Listen, 120).Should().Be(1);
        SpeechRoutes.EstimateMaxUnits(SpeechRoute.Speak, 300).Should().Be(300);
    }

    /// <summary>The reader takes the model from the query and never parses the audio as JSON.</summary>
    [Fact]
    public async Task Reader_ReadsTheModelFromTheQuery_AndDrainsTheAudio()
    {
        var context = new DefaultHttpContext();
        context.Request.Method = HttpMethods.Post;
        context.Request.Path = "/v1/listen";
        context.Request.QueryString = new QueryString("?model=nova-3&punctuate=true");
        var audio = new byte[] { 0x52, 0x49, 0x46, 0x46, 0x00, 0xff, 0x7b };
        context.Request.Body = new MemoryStream(audio);
        context.Request.EnableBuffering();

        var info = await InferenceRequestReader.ReadAsync(context, CancellationToken.None);

        info.Model.Should().Be("nova-3");
        info.Stream.Should().BeFalse();
        context.Request.Body.Length.Should().Be(audio.Length);
    }

    [Fact]
    public async Task Reader_WithoutAModel_ReportsNone()
    {
        var context = new DefaultHttpContext();
        context.Request.Path = "/v1/speak";
        context.Request.Body = new MemoryStream(Encoding.UTF8.GetBytes("""{"text":"hi"}"""));

        (await InferenceRequestReader.ReadAsync(context, CancellationToken.None)).Model.Should().BeNull();
    }

    [Fact]
    public async Task TransformRequest_SendsTheKeyAsToken_AndTheCanonicalModel()
    {
        var transformer = new StreamingHttpTransformer(
            isStreaming: false,
            clientModelName: "dg-stt",
            canonicalModelId: "nova-3",
            upstreamBearerToken: "dg-secret")
        {
            UpstreamAuthScheme = "Token",
            Speech = SpeechRoute.Listen,
        };
        var context = new DefaultHttpContext();
        context.Request.Path = "/v1/listen";
        context.Request.QueryString = new QueryString("?model=dg-stt&smart_format=true");
        context.Request.Headers.Authorization = "Bearer caller-gateway-key";
        context.Request.Body = new MemoryStream([1, 2, 3]);
        context.Request.EnableBuffering();
        var original = new StreamContent(context.Request.Body);
        var proxyRequest = new HttpRequestMessage(HttpMethod.Post, (Uri?)null) { Content = original };

        await transformer.TransformRequestAsync(context, proxyRequest, "https://api.deepgram.com", CancellationToken.None);

        proxyRequest.RequestUri!.AbsoluteUri.Should().Be("https://api.deepgram.com/v1/listen?model=nova-3&smart_format=true");
        proxyRequest.Headers.Authorization!.Scheme.Should().Be("Token");
        proxyRequest.Headers.Authorization.Parameter.Should().Be("dg-secret");
        proxyRequest.Content.Should().BeSameAs(original, "the audio is forwarded as it came");
    }

    [Fact]
    public async Task Listen_BillsTheAudioSeconds()
    {
        var (transformer, recorder) = Create(SpeechRoute.Listen);
        var response = new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent(
                """{"metadata":{"duration":9.4,"channels":1},"results":{"channels":[]}}""",
                Encoding.UTF8,
                "application/json"),
        };

        await transformer.TransformResponseAsync(new DefaultHttpContext(), response, CancellationToken.None);
        _ = await response.Content.ReadAsByteArrayAsync();
        response.Dispose();

        recorder.Received(1).Enqueue(Arg.Is<UsageEvent>(e => e.PromptTokens == 10 && e.CompletionTokens == 0));
    }

    [Fact]
    public async Task Speak_BillsDeepgramsCharacterCount_AndLeavesTheAudioAlone()
    {
        var (transformer, recorder) = Create(SpeechRoute.Speak);
        var audio = new ByteArrayContent([0x49, 0x44, 0x33, 0x04]);
        audio.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue("audio/mpeg");
        var response = new HttpResponseMessage(HttpStatusCode.OK) { Content = audio };
        response.Headers.TryAddWithoutValidation("dg-char-count", "57");

        await transformer.TransformResponseAsync(SpeakContext("""{"text":"ignored"}"""), response, CancellationToken.None);

        response.Content.Should().BeSameAs(audio);
        recorder.Received(1).Enqueue(Arg.Is<UsageEvent>(e => e.PromptTokens == 57));
    }

    [Fact]
    public async Task Speak_WithoutTheHeader_CountsTheRequestText()
    {
        var (transformer, recorder) = Create(SpeechRoute.Speak);
        var response = new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent([1, 2]) };

        await transformer.TransformResponseAsync(SpeakContext("""{"text":"hello"}"""), response, CancellationToken.None);

        recorder.Received(1).Enqueue(Arg.Is<UsageEvent>(e => e.PromptTokens == 5));
    }

    [Fact]
    public async Task ARefusedRequest_IsNotBilled()
    {
        var (transformer, recorder) = Create(SpeechRoute.Speak);
        var response = new HttpResponseMessage(HttpStatusCode.Unauthorized)
        {
            Content = new StringContent("""{"err_code":"INVALID_AUTH"}"""),
        };
        response.Headers.TryAddWithoutValidation("dg-char-count", "57");

        await transformer.TransformResponseAsync(SpeakContext("""{"text":"hello"}"""), response, CancellationToken.None);

        recorder.DidNotReceive().Enqueue(Arg.Any<UsageEvent>());
    }

    private static DefaultHttpContext SpeakContext(string body)
    {
        var context = new DefaultHttpContext();
        context.Request.Path = "/v1/speak";
        context.Request.Body = new MemoryStream(Encoding.UTF8.GetBytes(body));
        return context;
    }

    private static (StreamingHttpTransformer Transformer, IUsageRecorder Recorder) Create(SpeechRoute route)
    {
        var recorder = Substitute.For<IUsageRecorder>();
        recorder.Enqueue(Arg.Any<UsageEvent>()).Returns(true);
        var capture = new InferenceUsageCapture(
            recorder,
            Substitute.For<IGatewayMetricsCollector>(),
            "nova-3",
            "req-1",
            DateTimeOffset.UtcNow,
            tenant: null);
        var transformer = new StreamingHttpTransformer(false, "nova-3", "nova-3", capture) { Speech = route };
        return (transformer, recorder);
    }
}
