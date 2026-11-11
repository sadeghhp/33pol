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
/// OpenRouter's speech through the gateway, on the OpenAI-shaped audio routes: the model is in the
/// body (a multipart field for an upload), a transcription is billed by the cost it reports, and
/// text to speech by the characters of its input.
/// </summary>
public sealed class OpenRouterSpeechForwardingTests
{
    private const string Boundary = "----easyBoundary7MA4YWxk";

    [Theory]
    [InlineData("/v1/audio/transcriptions", SpeechRoute.Transcription)]
    [InlineData("/V1/AUDIO/TRANSCRIPTIONS/", SpeechRoute.Transcription)]
    [InlineData("/v1/audio/speech", SpeechRoute.Synthesis)]
    [InlineData("/v1/audio/translations", SpeechRoute.None)]
    [InlineData("/x/v1/audio/speech", SpeechRoute.None)]
    public void Classify_MatchesTheExactPaths(string path, SpeechRoute expected)
    {
        SpeechRoutes.Classify(new PathString(path)).Should().Be(expected);
    }

    [Theory]
    [InlineData("/v1/audio/transcriptions")]
    [InlineData("/v1/audio/speech")]
    public void AudioPaths_AreRoutableInference(string path)
    {
        var context = new DefaultHttpContext();
        context.Request.Method = HttpMethods.Post;
        context.Request.Path = path;

        InferenceRouteClassifier.IsRoutableInference(context).Should().BeTrue();
    }

    [Fact]
    public void OnlyDeepgramsRoutes_NameTheModelInTheQuery()
    {
        SpeechRoutes.ModelInQuery(SpeechRoute.Listen).Should().BeTrue();
        SpeechRoutes.ModelInQuery(SpeechRoute.Speak).Should().BeTrue();
        SpeechRoutes.ModelInQuery(SpeechRoute.Transcription).Should().BeFalse();
        SpeechRoutes.ModelInQuery(SpeechRoute.Synthesis).Should().BeFalse();
        SpeechRoutes.ModelInQuery(SpeechRoute.None).Should().BeFalse();
    }

    [Fact]
    public void EstimateMaxUnits_ReservesTranscriptionsInSeconds_AndSynthesisInCharacters()
    {
        SpeechRoutes.EstimateMaxUnits(SpeechRoute.Transcription, 1_000_000).Should().Be(1_000);
        SpeechRoutes.EstimateMaxUnits(SpeechRoute.Synthesis, 300).Should().Be(300);
    }

    [Fact]
    public void ACallbackParameter_IsOnlyRefusedOnDeepgramsRoutes()
    {
        var context = new DefaultHttpContext();
        context.Request.Path = "/v1/audio/transcriptions";
        context.Request.QueryString = new QueryString("?callback=https://example.test");

        SpeechRoutes.HasCallback(context.Request).Should().BeNull();
    }

    [Fact]
    public async Task Reader_ReadsTheModelField_OfAMultipartUpload_AndDrainsIt()
    {
        var body = Multipart("openai/whisper-large-v3");
        var context = TranscriptionContext(body);

        var info = await InferenceRequestReader.ReadAsync(context, CancellationToken.None);

        info.Model.Should().Be("openai/whisper-large-v3");
        info.Stream.Should().BeFalse();
        context.Request.Body.Length.Should().Be(body.Length);
    }

    [Fact]
    public async Task Reader_AnUploadWithoutAModelField_HasNoModel()
    {
        var context = TranscriptionContext(Multipart(model: null));

        (await InferenceRequestReader.ReadAsync(context, CancellationToken.None)).Model.Should().BeNull();
    }

    [Fact]
    public async Task Reader_ABodyThatIsNotMultipart_HasNoModel()
    {
        var context = TranscriptionContext(Encoding.ASCII.GetBytes("no parts here"));

        (await InferenceRequestReader.ReadAsync(context, CancellationToken.None)).Model.Should().BeNull();
    }

    [Fact]
    public async Task Reader_AJsonTranscription_ReadsTheModelFromTheBody()
    {
        var context = new DefaultHttpContext();
        context.Request.Path = "/v1/audio/transcriptions";
        context.Request.ContentType = "application/json";
        context.Request.Body = new MemoryStream(Encoding.UTF8.GetBytes(
            """{"model":"openai/whisper-large-v3","input_audio":{"data":"UklGRg==","format":"wav"}}"""));

        (await InferenceRequestReader.ReadAsync(context, CancellationToken.None)).Model.Should().Be("openai/whisper-large-v3");
    }

    [Fact]
    public async Task Reader_TextToSpeech_ReadsTheModelFromTheBody()
    {
        var context = new DefaultHttpContext();
        context.Request.Path = "/v1/audio/speech";
        context.Request.Body = new MemoryStream(Encoding.UTF8.GetBytes(
            """{"model":"google/gemini-3.8-flash-tts","input":"hello","response_format":"pcm"}"""));

        (await InferenceRequestReader.ReadAsync(context, CancellationToken.None)).Model.Should().Be("google/gemini-3.8-flash-tts");
    }

    [Fact]
    public async Task TransformRequest_TheCanonicalName_ForwardsTheUploadAsItCame()
    {
        var context = TranscriptionContext(Multipart("openai/whisper-large-v3"));
        var original = new StreamContent(context.Request.Body);
        var proxyRequest = new HttpRequestMessage(HttpMethod.Post, (Uri?)null) { Content = original };
        var transformer = new StreamingHttpTransformer(false, "openai/whisper-large-v3", "openai/whisper-large-v3", upstreamBearerToken: "or-key")
        {
            Speech = SpeechRoute.Transcription,
        };

        await transformer.TransformRequestAsync(context, proxyRequest, "https://openrouter.ai/api", CancellationToken.None);

        proxyRequest.RequestUri!.AbsoluteUri.Should().Be("https://openrouter.ai/api/v1/audio/transcriptions");
        proxyRequest.Headers.Authorization!.Scheme.Should().Be("Bearer");
        proxyRequest.Content.Should().BeSameAs(original, "nothing in the body changes");
    }

    [Fact]
    public async Task TransformRequest_AnAlias_RewritesOnlyTheModelField()
    {
        var context = TranscriptionContext(Multipart("stt"));
        var original = new StreamContent(context.Request.Body);
        original.Headers.ContentType = System.Net.Http.Headers.MediaTypeHeaderValue.Parse(context.Request.ContentType!);
        var proxyRequest = new HttpRequestMessage(HttpMethod.Post, (Uri?)null) { Content = original };
        var transformer = new StreamingHttpTransformer(false, "stt", "openai/whisper-large-v3")
        {
            Speech = SpeechRoute.Transcription,
        };

        await transformer.TransformRequestAsync(context, proxyRequest, "https://openrouter.ai/api", CancellationToken.None);

        proxyRequest.Content.Should().NotBeSameAs(original);
        proxyRequest.Content!.Headers.ContentType!.MediaType.Should().Be("multipart/form-data");

        // What OpenRouter receives parses back to the canonical model and the same audio.
        var forwarded = await proxyRequest.Content.ReadAsByteArrayAsync();
        var check = TranscriptionContext(forwarded);
        (await InferenceRequestReader.ReadAsync(check, CancellationToken.None)).Model.Should().Be("openai/whisper-large-v3");
        forwarded.AsSpan().IndexOf(Audio.AsSpan()).Should().BeGreaterThan(0, "the audio part is carried over byte for byte");
        context.Request.Body.Position.Should().Be(0);
    }

    [Fact]
    public async Task Transcription_IsBilledByTheCostItReports()
    {
        var (transformer, recorder) = Create(SpeechRoute.Transcription);
        var response = new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent(
                """{"text":"سلام","usage":{"cost":0.000508,"input_tokens":83,"output_tokens":30,"seconds":9.2,"total_tokens":113}}""",
                Encoding.UTF8,
                "application/json"),
        };

        await transformer.TransformResponseAsync(TranscriptionContext(Multipart("openai/whisper-large-v3")), response, CancellationToken.None);
        _ = await response.Content.ReadAsByteArrayAsync();
        response.Dispose();

        recorder.Received(1).Enqueue(Arg.Is<UsageEvent>(e => e.PromptTokens == 83 && e.CompletionTokens == 30));
    }

    [Fact]
    public async Task Synthesis_BillsTheInputCharacters_AndLeavesTheAudioAlone()
    {
        var (transformer, recorder) = Create(SpeechRoute.Synthesis);
        var audio = new ByteArrayContent([0x00, 0x01, 0x02, 0x03]);
        audio.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue("audio/pcm");
        var response = new HttpResponseMessage(HttpStatusCode.OK) { Content = audio };

        await transformer.TransformResponseAsync(
            SynthesisContext("""{"model":"google/gemini-3.8-flash-tts","input":"hello there"}"""),
            response,
            CancellationToken.None);

        response.Content.Should().BeSameAs(audio);
        recorder.Received(1).Enqueue(Arg.Is<UsageEvent>(e => e.PromptTokens == 11 && e.CompletionTokens == 0));
    }

    [Fact]
    public async Task ARefusedSynthesis_IsNotBilled()
    {
        var (transformer, recorder) = Create(SpeechRoute.Synthesis);
        var response = new HttpResponseMessage(HttpStatusCode.PaymentRequired)
        {
            Content = new StringContent("""{"error":{"code":402,"message":"Insufficient credits"}}"""),
        };

        await transformer.TransformResponseAsync(SynthesisContext("""{"input":"hello"}"""), response, CancellationToken.None);

        recorder.DidNotReceive().Enqueue(Arg.Any<UsageEvent>());
    }

    private static readonly byte[] Audio = [0x1a, 0x45, 0xdf, 0xa3, 0x0d, 0x0a, 0x2d, 0x2d, 0xff, 0x00];

    /// <summary>A transcription upload shaped the way easy-agent-api sends it.</summary>
    private static byte[] Multipart(string? model)
    {
        using var stream = new MemoryStream();
        void Text(string s) => stream.Write(Encoding.UTF8.GetBytes(s));

        if (model is not null)
        {
            Text($"--{Boundary}\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\n{model}\r\n");
        }

        Text($"--{Boundary}\r\nContent-Disposition: form-data; name=\"language\"\r\n\r\nfa\r\n");
        Text($"--{Boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"voice.webm\"\r\nContent-Type: audio/webm\r\n\r\n");
        stream.Write(Audio);
        Text($"\r\n--{Boundary}--\r\n");
        return stream.ToArray();
    }

    private static DefaultHttpContext TranscriptionContext(byte[] body)
    {
        var context = new DefaultHttpContext();
        context.Request.Method = HttpMethods.Post;
        context.Request.Path = "/v1/audio/transcriptions";
        context.Request.ContentType = $"multipart/form-data; boundary={Boundary}";
        context.Request.Body = new MemoryStream(body);
        context.Request.EnableBuffering();
        return context;
    }

    private static DefaultHttpContext SynthesisContext(string body)
    {
        var context = new DefaultHttpContext();
        context.Request.Path = "/v1/audio/speech";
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
            "openai/whisper-large-v3",
            "req-1",
            DateTimeOffset.UtcNow,
            tenant: null);
        var transformer = new StreamingHttpTransformer(false, "openai/whisper-large-v3", "openai/whisper-large-v3", capture)
        {
            Speech = route,
        };
        return (transformer, recorder);
    }
}
