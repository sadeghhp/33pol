using Microsoft.AspNetCore.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using Pol33.Core.Usage;
using Pol33.Proxy.Parsing;
using Pol33.Proxy.Routing;
using Yarp.ReverseProxy.Forwarder;

namespace Pol33.Proxy.Forwarding;

public sealed class StreamingHttpTransformer : HttpTransformer
{
    private readonly bool _isStreaming;
    private readonly string? _clientModelName;
    private readonly string _canonicalModelId;
    private readonly InferenceUsageCapture? _usageCapture;
    private readonly bool _stripClientAuthHeaders;
    private readonly string? _upstreamBearerToken;
    private readonly JsonValueRange? _modelValueRange;

    /// <param name="modelValueRange">
    /// Where the client's <c>model</c> value sits in the buffered request body, as reported by
    /// <see cref="InferenceRequestParser"/>. Supplying it lets an alias be rewritten by splicing
    /// bytes; when it is absent the transformer recovers it with one more streaming scan rather than
    /// falling back to materialising the body.
    /// </param>
    public StreamingHttpTransformer(
        bool isStreaming,
        string? clientModelName,
        string canonicalModelId,
        InferenceUsageCapture? usageCapture = null,
        bool stripClientAuthHeaders = true,
        string? upstreamBearerToken = null,
        JsonValueRange? modelValueRange = null)
    {
        _isStreaming = isStreaming;
        _clientModelName = clientModelName;
        _canonicalModelId = canonicalModelId;
        _usageCapture = usageCapture;
        _stripClientAuthHeaders = stripClientAuthHeaders;
        _upstreamBearerToken = upstreamBearerToken;
        _modelValueRange = modelValueRange;
    }

    /// <summary>
    /// Whether the upstream exchange outlives the client: when the client goes away, the forwarder
    /// stops writing to it but reads the upstream response to its end, so its usage is captured.
    /// </summary>
    /// <remarks>
    /// For a paid provider. It charges for every request it accepted whether or not anyone reads the
    /// answer, so cancelling the upstream when the client leaves saves nothing and loses the only
    /// record of what was charged: DeepSeek billed requests a client timed out on while the gateway
    /// recorded no usage for them at all. The read stays bound by the usual upstream deadlines.
    /// A self-hosted backend is cancelled as before, because there stopping does save the work.
    /// </remarks>
    public bool CompleteUpstreamOnClientCancel { get; init; }

    /// <summary>The scheme the upstream key is sent under: <c>Bearer</c>, or <c>Token</c> for Deepgram.</summary>
    public string UpstreamAuthScheme { get; init; } = "Bearer";

    /// <summary>
    /// Which speech route this is, if any. A Deepgram request names its model in the query string
    /// and carries audio, so the model is rewritten there and usage is read in Deepgram's terms. An
    /// OpenAI-shaped one names it in the body (JSON, or a multipart field for a transcription).
    /// </summary>
    public SpeechRoute Speech { get; init; } = SpeechRoute.None;
    /// <summary>
    /// Other ids in the body to replace besides <c>model</c>: the entries of a <c>models</c>
    /// fallback list, each with its upstream id. Only entries whose id changes need be given.
    /// </summary>
    public IReadOnlyList<BodyValueRewrite>? AdditionalRewrites { get; init; }

    public override async ValueTask TransformRequestAsync(
        HttpContext httpContext,
        HttpRequestMessage proxyRequest,
        string destinationPrefix,
        CancellationToken cancellationToken)
    {
        // The upstream knows the model by its canonical name; an alias is swapped in the query.
        var query = SpeechRoutes.ModelInQuery(Speech)
            ? SpeechRoutes.WithModel(httpContext.Request.QueryString, _canonicalModelId)
            : httpContext.Request.QueryString;

        // The transformer owns the outbound URI; the forwarder hands over a request without one.
        proxyRequest.RequestUri = InferenceDestinationBuilder.BuildOutboundUri(
            destinationPrefix,
            httpContext.Request.Path,
            query);

        CopyAllowedRequestHeaders(httpContext.Request, proxyRequest);

        if (_stripClientAuthHeaders)
        {
            proxyRequest.Headers.Authorization = null;
            proxyRequest.Headers.Remove("Authorization");
            proxyRequest.Headers.Remove("X-API-Key");
        }

        if (!string.IsNullOrWhiteSpace(_upstreamBearerToken))
        {
            proxyRequest.Headers.Authorization = new AuthenticationHeaderValue(UpstreamAuthScheme, _upstreamBearerToken);
        }

        // The body of a Deepgram request is audio, or JSON with no model in it: nothing to splice.
        if (SpeechRoutes.ModelInQuery(Speech))
        {
            return;
        }

        if (!httpContext.Request.Body.CanSeek)
        {
            return;
        }

        // A multipart upload is not JSON: its model field is rewritten by re-emitting the parts.
        if (Speech == SpeechRoute.Transcription &&
            MultipartModelField.TryGetBoundary(httpContext.Request.ContentType, out var boundary))
        {
            await RewriteMultipartModelAsync(httpContext.Request.Body, boundary, proxyRequest, cancellationToken)
                .ConfigureAwait(false);
            return;
        }

        var rewrites = new List<BodyValueRewrite>(1 + (AdditionalRewrites?.Count ?? 0));
        if (_clientModelName is not null &&
            !string.Equals(_clientModelName, _canonicalModelId, StringComparison.OrdinalIgnoreCase))
        {
            var modelValueRange = _modelValueRange
                ?? await LocateModelValueAsync(httpContext.Request.Body, cancellationToken).ConfigureAwait(false);
            if (modelValueRange is not null)
            {
                rewrites.Add(new BodyValueRewrite(modelValueRange.Value, _canonicalModelId));
            }
        }

        if (AdditionalRewrites is not null)
        {
            rewrites.AddRange(AdditionalRewrites);
        }

        if (rewrites.Count == 0)
        {
            // Nothing to splice — forward the body untouched rather than guess at its shape.
            return;
        }

        var rewritten = ModelRewritingHttpContent.TryCreate(
            httpContext.Request.Body,
            rewrites,
            proxyRequest.Content?.Headers.ContentType);
        if (rewritten is not null)
        {
            proxyRequest.Content = rewritten;
        }
    }

    /// <summary>
    /// Swaps an alias for the canonical id in a multipart upload's <c>model</c> field. The body goes
    /// unchanged when the name is already the one the upstream knows, or holds no such field.
    /// </summary>
    private async Task RewriteMultipartModelAsync(
        Stream body,
        string boundary,
        HttpRequestMessage proxyRequest,
        CancellationToken cancellationToken)
    {
        if (_clientModelName is null ||
            string.Equals(_clientModelName, _canonicalModelId, StringComparison.OrdinalIgnoreCase))
        {
            return;
        }

        var rewritten = await MultipartModelField.RewriteModelAsync(body, boundary, _canonicalModelId, cancellationToken)
            .ConfigureAwait(false);
        if (rewritten is null)
        {
            return;
        }

        var contentType = proxyRequest.Content?.Headers.ContentType;
        var content = new ByteArrayContent(rewritten);
        if (contentType is not null)
        {
            content.Headers.ContentType = contentType;
        }
        else if (MediaTypeHeaderValue.TryParse($"multipart/form-data; boundary=\"{boundary}\"", out var parsed))
        {
            content.Headers.ContentType = parsed;
        }

        proxyRequest.Content = content;
    }

    /// <summary>
    /// Re-derives the <c>model</c> value's byte range for callers that constructed the transformer
    /// without one. Costs one more bounded streaming scan — never a copy of the body.
    /// </summary>
    private static async Task<JsonValueRange?> LocateModelValueAsync(
        Stream body,
        CancellationToken cancellationToken)
    {
        try
        {
            body.Position = 0;
            var info = await InferenceRequestParser.ParseAsync(body, cancellationToken).ConfigureAwait(false);
            return info.ModelValueRange;
        }
        catch (JsonException)
        {
            return null;
        }
        finally
        {
            if (body.CanSeek)
            {
                body.Position = 0;
            }
        }
    }

    public override async ValueTask<bool> TransformResponseAsync(
        HttpContext httpContext,
        HttpResponseMessage? proxyResponse,
        CancellationToken cancellationToken)
    {
        if (_usageCapture is not null && proxyResponse is not null)
        {
            _usageCapture.ResponseSucceeded = proxyResponse.IsSuccessStatusCode;
        }

        if (_usageCapture is not null && proxyResponse?.Content is not null)
        {
            if (SpeechRoutes.ModelInQuery(Speech))
            {
                await PrepareSpeechUsageAsync(httpContext, proxyResponse, cancellationToken).ConfigureAwait(false);
            }
            else if (Speech == SpeechRoute.Synthesis)
            {
                await PrepareSynthesisUsageAsync(httpContext, proxyResponse, cancellationToken).ConfigureAwait(false);
            }
            else
            {
                await PrepareUsageCapturingContentAsync(proxyResponse, cancellationToken).ConfigureAwait(false);
            }
        }

        // Response headers and body copy are handled by InferenceHttpForwarder for both
        // streaming and non-streaming responses.
        // Calling YARP's default response transform here can re-apply transfer headers
        // before we copy the response body ourselves.
        _ = httpContext;
        _ = proxyResponse;
        _ = cancellationToken;
        return true;
    }

    /// <summary>
    /// Reads what a Deepgram answer is billed by. Only a success is billed: Deepgram charges
    /// nothing for a refused request, and its error body has no figures to read.
    /// </summary>
    /// <remarks>
    /// <c>/v1/listen</c> answers JSON whose <c>metadata</c> leads the body, so the first part of the
    /// body is enough even for a long transcript. <c>/v1/speak</c> answers audio, and its character
    /// count comes in the <c>dg-char-count</c> header; the request's own text is the fallback.
    /// </remarks>
    private async Task PrepareSpeechUsageAsync(
        HttpContext httpContext,
        HttpResponseMessage proxyResponse,
        CancellationToken cancellationToken)
    {
        if (!proxyResponse.IsSuccessStatusCode)
        {
            return;
        }

        if (Speech == SpeechRoute.Speak)
        {
            var counted = SpeechUsageParser.FromSpeakCharacterCount(ReadHeader(proxyResponse, SpeakCharacterCountHeader));
            if (!counted.HasUsage)
            {
                counted = await CountSpeakRequestCharactersAsync(httpContext.Request.Body, cancellationToken).ConfigureAwait(false);
            }

            _usageCapture!.CaptureSpeech(counted);
            return;
        }

        var originalHeaders = proxyResponse.Content!.Headers;
        if (HasNonIdentityContentEncoding(originalHeaders))
        {
            _usageCapture!.OnBodyNotParseable();
            return;
        }

        var originalStream = await proxyResponse.Content.ReadAsStreamAsync(cancellationToken).ConfigureAwait(false);
        var capturingStream = new UsageCapturingStream(
            originalStream,
            (head, _, _) => _usageCapture!.CaptureSpeech(SpeechUsageParser.ParseListenResponse(head)),
            isStreaming: false,
            onCaptureFailed: _usageCapture!.OnCaptureFailed);
        proxyResponse.Content = CopyContentHeaders(originalHeaders, new StreamContent(capturingStream));
    }

    /// <summary>
    /// What an OpenAI-shaped text-to-speech answer is billed by: the characters of the request's
    /// <c>input</c>, since the answer is audio and OpenRouter puts no usage or cost on it.
    /// </summary>
    /// <remarks>
    /// The body is passed through untouched; parsing audio as JSON would only count a failure.
    /// A transcription needs nothing of its own: it answers JSON with <c>usage.cost</c>, read like a
    /// chat completion's.
    /// </remarks>
    private async Task PrepareSynthesisUsageAsync(
        HttpContext httpContext,
        HttpResponseMessage proxyResponse,
        CancellationToken cancellationToken)
    {
        if (!proxyResponse.IsSuccessStatusCode)
        {
            return;
        }

        var body = await ReadSmallRequestBodyAsync(httpContext.Request.Body, cancellationToken).ConfigureAwait(false);
        _usageCapture!.CaptureSpeech(
            body is null ? ParsedUsage.None : SpeechUsageParser.FromSynthesisRequestBody(body));
    }

    private const string SpeakCharacterCountHeader = "dg-char-count";

    // A speak request is a line of JSON; anything past this is not one worth counting by hand.
    private const int MaxSpeakBodyBytesToCount = 1024 * 1024;

    private static string? ReadHeader(HttpResponseMessage response, string name) =>
        response.Headers.TryGetValues(name, out var values) ||
        (response.Content is not null && response.Content.Headers.TryGetValues(name, out values))
            ? values.FirstOrDefault()
            : null;

    private static async Task<ParsedUsage> CountSpeakRequestCharactersAsync(
        Stream body,
        CancellationToken cancellationToken)
    {
        var buffer = await ReadSmallRequestBodyAsync(body, cancellationToken).ConfigureAwait(false);
        return buffer is null ? ParsedUsage.None : SpeechUsageParser.FromSpeakRequestBody(buffer);
    }

    /// <summary>The buffered request body, or null when it is empty, unseekable or too large to be a line of text.</summary>
    private static async Task<byte[]?> ReadSmallRequestBodyAsync(Stream body, CancellationToken cancellationToken)
    {
        if (!body.CanSeek || body.Length is <= 0 or > MaxSpeakBodyBytesToCount)
        {
            return null;
        }

        body.Position = 0;
        var buffer = new byte[body.Length];
        await body.ReadExactlyAsync(buffer, cancellationToken).ConfigureAwait(false);
        return buffer;
    }

    private static StreamContent CopyContentHeaders(HttpContentHeaders from, StreamContent to)
    {
        foreach (var header in from)
        {
            if (!string.Equals(header.Key, "Content-Length", StringComparison.OrdinalIgnoreCase))
            {
                to.Headers.TryAddWithoutValidation(header.Key, header.Value);
            }
        }

        return to;
    }

    /// <summary>
    /// Wraps the upstream body so usage can be read off it as it streams through to the client.
    /// </summary>
    /// <remarks>
    /// <para>The replacement content carries the original content headers (minus
    /// <c>Content-Length</c>, which the wrapper cannot honour and Kestrel replaces with chunking).
    /// Carrying only <c>Content-Type</c>, as this once did, silently dropped <c>Content-Encoding</c>,
    /// <c>Content-Language</c> and friends on the way to the client.</para>
    ///
    /// <para>The gateway never sends <c>Accept-Encoding</c> upstream, but some CDNs and proxies
    /// compress regardless. A body under a non-identity <c>Content-Encoding</c> is not JSON/SSE on
    /// the wire, so parsing it for usage would only ever fail (and be counted as a parse failure of a
    /// backend that did nothing wrong). It is passed through untouched and reported through the
    /// capture's failure hook so it stays visible in metrics.</para>
    /// </remarks>
    private async Task PrepareUsageCapturingContentAsync(
        HttpResponseMessage proxyResponse,
        CancellationToken cancellationToken)
    {
        var originalHeaders = proxyResponse.Content!.Headers;

        if (HasNonIdentityContentEncoding(originalHeaders))
        {
            _usageCapture!.OnBodyNotParseable();
            return;
        }

        var originalStream = await proxyResponse.Content.ReadAsStreamAsync(cancellationToken).ConfigureAwait(false);
        var capturingStream = _isStreaming
            ? new UsageCapturingStream(
                originalStream,
                // Stats carry how much was actually streamed, so a body cut short before its usage
                // frame can still be billed from an estimate rather than recorded as zero. SSE usage
                // arrives in the final frames, so only the tail is meaningful here.
                (_, tail, stats) => _usageCapture!.CaptureFromSseText(
                    Encoding.UTF8.GetString(tail), stats),
                isStreaming: true,
                onCaptureFailed: _usageCapture!.OnCaptureFailed)
            : new UsageCapturingStream(
                originalStream,
                // Head for bodies that fit (exact parse), tail as the fallback for bodies that do
                // not — the trailing usage object is what makes large responses billable at all.
                (head, tail, stats) => _usageCapture!.CaptureFromJsonBody(head, tail, stats),
                isStreaming: false,
                onCaptureFailed: _usageCapture!.OnCaptureFailed);

        var replacement = new StreamContent(capturingStream);
        foreach (var header in originalHeaders)
        {
            if (string.Equals(header.Key, "Content-Length", StringComparison.OrdinalIgnoreCase))
            {
                continue;
            }

            replacement.Headers.TryAddWithoutValidation(header.Key, header.Value);
        }

        proxyResponse.Content = replacement;
    }

    private static bool HasNonIdentityContentEncoding(HttpContentHeaders headers)
    {
        foreach (var encoding in headers.ContentEncoding)
        {
            if (!string.IsNullOrWhiteSpace(encoding) &&
                !string.Equals(encoding, "identity", StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }
        }

        return false;
    }

    /// <summary>
    /// Client request headers the gateway relays to the upstream.
    /// </summary>
    /// <remarks>
    /// <para>An allowlist, not a copy-everything. The forwarder builds a fresh request and this
    /// transformer never chained to <c>base.TransformRequestAsync</c>, so previously <em>no</em>
    /// client header reached the upstream at all. That silently broke any provider feature carried
    /// by a header — <c>OpenAI-Beta</c>, <c>OpenAI-Organization</c>, provider API versions — with no
    /// diagnostic beyond the feature not working.</para>
    ///
    /// <para>Deliberately excluded: anything that would let a client influence routing, identity or
    /// framing. <c>Authorization</c> and <c>X-API-Key</c> are the gateway's own credential to
    /// replace; <c>Host</c>, <c>Content-Length</c> and <c>Transfer-Encoding</c> belong to the new
    /// request; <c>Accept-Encoding</c> is omitted so upstream bodies arrive uncompressed and stay
    /// parseable for usage capture; forwarding headers (<c>X-Forwarded-*</c>) are not relayed
    /// because a client could otherwise spoof them.</para>
    /// </remarks>
    private static readonly string[] ForwardableRequestHeaders =
    [
        "Accept",
        "Accept-Language",
        "User-Agent",
        "OpenAI-Beta",
        "OpenAI-Organization",
        "OpenAI-Project",
        "anthropic-version",
        "anthropic-beta",
        "X-Stainless-Lang",
        "X-Stainless-Package-Version",
        "X-Stainless-Runtime",
        "X-Stainless-Runtime-Version",
    ];

    private static void CopyAllowedRequestHeaders(HttpRequest source, HttpRequestMessage destination)
    {
        foreach (var name in ForwardableRequestHeaders)
        {
            if (!source.Headers.TryGetValue(name, out var values) || values.Count == 0)
            {
                continue;
            }

            destination.Headers.TryAddWithoutValidation(name, values.ToArray());
        }
    }

}
