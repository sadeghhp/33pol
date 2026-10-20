using System.Buffers;
using System.Diagnostics;
using System.Net.Http.Headers;
using System.Runtime.ExceptionServices;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Pol33.Core.Abstractions;
using Pol33.Core.Configuration;
using Pol33.Core.Errors;
using Pol33.Core.Forwarding;
using Pol33.Proxy.Routing;
using Yarp.ReverseProxy.Forwarder;

namespace Pol33.Proxy.Forwarding;

public interface IInferenceHttpForwarder
{
    /// <summary>
    /// Forwards the current request to <paramref name="modelUrl"/>.
    /// </summary>
    /// <param name="timeouts">
    /// Header and stream-idle deadlines. The forwarder owns both, so the caller must pass an
    /// undeadlined <paramref name="cancellationToken"/> (normally <c>HttpContext.RequestAborted</c>)
    /// and rely on the returned <see cref="ForwarderError"/> to tell the two apart.
    /// </param>
    /// <param name="cancellationToken">
    /// Client-disconnect / shutdown token only. It must NOT carry a total-duration deadline —
    /// doing so is what previously truncated healthy long streams.
    /// </param>
    /// <returns>
    /// <see cref="ForwarderError.None"/> on success;
    /// <see cref="ForwarderError.Request"/> when the upstream could not be reached or rejected the
    /// request before answering (a backend health signal);
    /// <see cref="ForwarderError.RequestTimedOut"/> when headers did not arrive in time (a backend
    /// health signal);
    /// <see cref="ForwarderError.ResponseBodyCanceled"/> when a body stalled past the idle timeout
    /// (inconclusive — abandon the probe);
    /// <see cref="ForwarderError.ResponseBodyDestination"/> when the upstream answered but its body
    /// then failed mid-transfer — connection reset, premature EOF, malformed framing (a backend
    /// health signal; the client may already have received part of the body);
    /// <see cref="ForwarderError.RequestCanceled"/> when the client went away.
    /// </returns>
    /// <remarks>
    /// When an error is reported before the response has started, any upstream headers already
    /// copied onto the response have been removed again, so the caller can write a gateway error
    /// over a clean header set.
    /// </remarks>
    Task<ForwarderError> SendAsync(
        HttpContext context,
        string modelUrl,
        string? upstreamBearerToken,
        StreamingHttpTransformer transformer,
        bool isStreaming,
        InferenceForwardTimeouts timeouts,
        CancellationToken cancellationToken);
}

public sealed class InferenceHttpForwarder(
    IHttpClientFactory httpClientFactory,
    IGatewayMetricsCollector metricsCollector,
    ILogger<InferenceHttpForwarder> logger,
    IOptions<GatewayErrorTrackingOptions>? errorTracking = null) : IInferenceHttpForwarder
{
    public const string HttpClientName = Core.Http.UpstreamHttpClientNames.Inference;

    public async Task<ForwarderError> SendAsync(
        HttpContext context,
        string modelUrl,
        string? upstreamBearerToken,
        StreamingHttpTransformer transformer,
        bool isStreaming,
        InferenceForwardTimeouts timeouts,
        CancellationToken cancellationToken)
    {
        var destinationPrefix = InferenceDestinationBuilder.ToForwarderDestination(modelUrl);

        // Which token the upstream exchange observes. Normally the client's: a client that leaves
        // takes the upstream request with it. For a provider that charges whatever happens to the
        // answer, the client leaving only ends the writes to it; the response is still read to its
        // end, so its usage is captured (see StreamingHttpTransformer.CompleteUpstreamOnClientCancel).
        // The header and idle deadlines bound that read exactly as they bound any other.
        var completeUpstream = transformer.CompleteUpstreamOnClientCancel;
        var upstreamToken = completeUpstream ? CancellationToken.None : cancellationToken;

        // The outbound URI is derived once, by the transformer's request step below.
        using var requestMessage = new HttpRequestMessage(new HttpMethod(context.Request.Method), (Uri?)null);

        if (HasRequestBody(context.Request))
        {
            context.Request.Body.Position = 0;
            MediaTypeHeaderValue? contentType = null;
            if (!string.IsNullOrWhiteSpace(context.Request.ContentType))
            {
                MediaTypeHeaderValue.TryParse(context.Request.ContentType, out contentType);
            }

            // Replayable, matching the aliased path's ModelRewritingHttpContent. The body is
            // buffered and seekable, so there is no reason for the two to differ.
            requestMessage.Content =
                SeekableStreamContent.TryCreate(context.Request.Body, contentType)
                ?? BuildSingleReadContent(context.Request.Body, contentType);
        }

        if (!string.IsNullOrWhiteSpace(upstreamBearerToken))
        {
            requestMessage.Headers.Authorization = new AuthenticationHeaderValue("Bearer", upstreamBearerToken);
        }

        await transformer
            .TransformRequestAsync(context, requestMessage, destinationPrefix, cancellationToken)
            .ConfigureAwait(false);

        var client = httpClientFactory.CreateClient(HttpClientName);

        // ResponseHeadersRead in both modes. Buffering a non-streaming response held the whole body
        // in memory before a single byte could be forwarded, and — because the buffering happened
        // inside SendAsync — it charged the transfer of a large body against the header deadline,
        // where a breach is recorded as backend ill health.
        const HttpCompletionOption completionOption = HttpCompletionOption.ResponseHeadersRead;

        // Header phase. Only this stretch carries the header deadline; for both modes SendAsync
        // returns as soon as headers arrive, so it never reaches the body. The client is configured
        // with an infinite HttpClient.Timeout, so the two linked-token filters below are the only
        // cancellation sources here.
        using var headerCts = CancellationTokenSource.CreateLinkedTokenSource(upstreamToken);
        headerCts.CancelAfter(timeouts.HeaderTimeout);
        var headerPhaseStarted = Stopwatch.GetTimestamp();

        HttpResponseMessage responseMessage;
        try
        {
            responseMessage = await client
                .SendAsync(requestMessage, completionOption, headerCts.Token)
                .ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested && !completeUpstream)
        {
            return ForwarderError.RequestCanceled;
        }
        catch (OperationCanceledException) when (headerCts.IsCancellationRequested)
        {
            logger.LogWarning(
                "Upstream did not return response headers within {HeaderTimeoutSeconds}s for {Method} {Uri}",
                timeouts.HeaderTimeout.TotalSeconds,
                requestMessage.Method,
                requestMessage.RequestUri);
            StashException(context, new TimeoutException(
                $"Upstream did not return response headers within {timeouts.HeaderTimeout.TotalSeconds}s."));
            return ForwarderError.RequestTimedOut;
        }
        catch (HttpRequestException ex)
        {
            logger.LogWarning(ex, "Upstream HTTP request failed for {Method} {Uri}", requestMessage.Method, requestMessage.RequestUri);
            StashException(context, ex);
            return ForwarderError.Request;
        }

        // Headers are in, so the header allowance has done its job: disarm it rather than leaving a
        // timer to fire minutes later against a token nothing observes any more.
        //
        // Not a correctness fix on the current runtime — with ResponseHeadersRead, SocketsHttpHandler
        // does not tear the response body down when the send token is cancelled after the headers
        // have been read (verified against a real socket in InferenceHttpForwarderLoopbackTests).
        // It is still wrong to leave armed: it costs a pointless timer per in-flight request, and it
        // is the kind of latent whole-exchange deadline that client.Timeout was deliberately set to
        // Timeout.InfiniteTimeSpan to avoid.
        headerCts.CancelAfter(Timeout.InfiniteTimeSpan);

        using (responseMessage)
        {
            // Names of the upstream headers copied onto the response, so they can be removed again
            // if the body phase fails before anything reached the client. Without this a gateway 502
            // written over them carried the upstream's Content-Type/Content-Length and vendor headers.
            List<string>? copiedHeaderNames = null;
            BodyProgress? progress = null;

            // Set when the client left while the upstream exchange is being completed without it.
            var clientGone = completeUpstream && cancellationToken.IsCancellationRequested;
            try
            {
                context.Response.StatusCode = (int)responseMessage.StatusCode;

                if (isStreaming)
                {
                    context.Features.Get<IHttpResponseBodyFeature>()?.DisableBuffering();
                }

                var transformBody = await transformer
                    .TransformResponseAsync(context, responseMessage, upstreamToken)
                    .ConfigureAwait(false);

                if (!transformBody || responseMessage.Content is null)
                {
                    return ForwarderError.None;
                }

                copiedHeaderNames = CopyResponseHeaders(context, responseMessage, isStreaming);

                if (isStreaming && !clientGone)
                {
                    ApplyStreamingResponseHeaders(context);
                    try
                    {
                        await context.Response.StartAsync(cancellationToken).ConfigureAwait(false);
                    }
                    catch (Exception ex) when (completeUpstream && IsClientFailure(ex, cancellationToken))
                    {
                        clientGone = true;
                    }
                }

                // Body phase, for streaming and non-streaming alike. Two allowances govern it.
                //
                // The first byte gets whatever the header allowance left unused, and never less than
                // the idle gap. An SSE upstream returns its headers the moment it accepts the
                // request — before scheduling, before prefill — so for a streaming request the
                // header allowance was spent in milliseconds and the wait for the first token fell
                // to the idle gap alone: a hard 120 s time-to-first-token ceiling, however large the
                // prompt, and however far ForRequestBody had widened the header allowance for it.
                // The header allowance is what was sized for that wait, so it governs it.
                //
                // After the first byte, the idle deadline is rearmed after every chunk that reaches
                // the client, so a response of any total duration survives while the upstream keeps
                // producing. Only a genuine stall trips it, and a stall is inconclusive about backend
                // health because the backend already answered.
                //
                // The deadline covers the upstream read only. The write to the client carries its own,
                // separately classified bound (EffectiveDownstreamWriteTimeout), because the two
                // measure different faults: charging a client's refusal to read to the upstream — as
                // one shared token did — reported a slow client as an upstream stall, while leaving
                // the write on the client's abort token alone made it unbounded unless the host
                // happened to enforce a response data rate.
                var firstByteAllowance = timeouts.FirstByteTimeout(Stopwatch.GetElapsedTime(headerPhaseStarted));
                using var deadline = new UpstreamReadDeadline(upstreamToken, timeouts.StreamIdleTimeout);
                deadline.Arm(firstByteAllowance);

                // An upstream error body is the only thing that says *why* a model rejected a call
                // (unsupported parameter, context length, wrong role...). Without it every 400 in the
                // Errors tab read as "check your config". Only error responses are tee'd, capped at
                // the configured snippet size, so the success and streaming paths are untouched.
                var snippet = CreateSnippetBufferIfErrorResponse(responseMessage);
                progress = new BodyProgress();

                try
                {
                    await using var upstreamBody = await responseMessage.Content
                        .ReadAsStreamAsync(deadline.Token)
                        .ConfigureAwait(false);

                    await CopyStreamWithFlushAsync(
                            upstreamBody,
                            context.Response.Body,
                            snippet,
                            progress,
                            // Time to first token is a streaming notion; a buffered response has no
                            // meaningful first-token moment to report.
                            onFirstByteWritten: isStreaming
                                ? () => RecordTimeToFirstTokenIfNeeded(context)
                                : null,
                            deadline,
                            flushEachChunk: isStreaming,
                            timeouts.EffectiveDownstreamWriteTimeout,
                            cancellationToken,
                            readToEndWithoutClient: completeUpstream,
                            clientAlreadyGone: clientGone)
                        .ConfigureAwait(false);
                    StashSnippet(context, snippet);

                    // The whole answer was read, but the client had left: still a cancellation,
                    // with the usage of the answer it walked away from captured.
                    if (completeUpstream && cancellationToken.IsCancellationRequested)
                    {
                        return ForwarderError.RequestCanceled;
                    }
                }
                catch (OperationCanceledException) when (deadline.Fired)
                {
                    // Which allowance ran out is the fact an operator needs: a stall with nothing
                    // forwarded is a time-to-first-token failure (scheduling, prefill, a hung
                    // worker), a stall after N bytes is a generation that stopped mid-stream. The
                    // outcome name is the same for both; the message and the byte count are not.
                    if (progress.BytesForwarded == 0)
                    {
                        logger.LogWarning(
                            "Upstream returned headers but no response body byte within {FirstByteAllowanceSeconds}s for {Uri}",
                            firstByteAllowance.TotalSeconds,
                            requestMessage.RequestUri);
                        StashException(context, new TimeoutException(
                            $"Upstream returned response headers but no response body byte within {firstByteAllowance.TotalSeconds:0.#}s (time to first token exceeded the allowance)."));
                    }
                    else
                    {
                        logger.LogWarning(
                            "Upstream stalled for more than {StreamIdleTimeoutSeconds}s while sending the response body for {Uri}, after {BytesForwarded} bytes had reached the client",
                            timeouts.StreamIdleTimeout.TotalSeconds,
                            requestMessage.RequestUri,
                            progress.BytesForwarded);
                        StashException(context, new TimeoutException(
                            $"Upstream stalled for more than {timeouts.StreamIdleTimeout.TotalSeconds:0.#}s while sending the response body, after {progress.BytesForwarded} bytes had reached the client."));
                    }

                    RemoveCopiedHeadersIfNotStarted(context, copiedHeaderNames);
                    return ForwarderError.ResponseBodyCanceled;
                }
                catch (DownstreamWriteTimeoutException ex)
                {
                    // The client stopped reading. Backpressure reaches all the way to the upstream
                    // read, so the whole forward — upstream connection, bulkhead slot, budget
                    // reservation — was being held by the client rather than by the backend. Reported
                    // as a client-side body failure so it is never counted against the breaker, and
                    // kept distinct from a clean disconnect, which needs no operator attention.
                    logger.LogWarning(
                        "Client stopped reading the response body for {Method} {Uri}; gave up after {DownstreamWriteTimeoutSeconds}s with {BytesForwarded} bytes delivered",
                        requestMessage.Method,
                        requestMessage.RequestUri,
                        ex.Timeout.TotalSeconds,
                        progress.BytesForwarded);
                    RemoveCopiedHeadersIfNotStarted(context, copiedHeaderNames);
                    StashException(context, ex);
                    return ForwarderError.ResponseBodyClient;
                }
                catch (UpstreamBodyReadException ex) when (!cancellationToken.IsCancellationRequested)
                {
                    // The upstream answered and then broke the body off: connection reset, premature
                    // EOF, bad chunk framing. Unlike a client hang-up this is the backend's doing, so
                    // it is reported as a backend failure — otherwise a flapping backend that drops
                    // connections mid-response was invisible to the breaker and to the operator, and
                    // a non-streaming client got the upstream's 200 with a truncated body.
                    logger.LogWarning(
                        ex.InnerException,
                        "Upstream response body failed mid-transfer for {Method} {Uri}",
                        requestMessage.Method,
                        requestMessage.RequestUri);
                    RemoveCopiedHeadersIfNotStarted(context, copiedHeaderNames);
                    StashException(context, ex.InnerException ?? ex);
                    return ForwarderError.ResponseBodyDestination;
                }
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                return ForwarderError.RequestCanceled;
            }
            catch (UpstreamBodyReadException) when (cancellationToken.IsCancellationRequested)
            {
                // The upstream read failed as a consequence of the client going away (the aborted
                // request tears the upstream connection down too), so the client is the cause.
                return ForwarderError.RequestCanceled;
            }
            catch (IOException)
            {
                // Writing to the client failed: the client disconnected while receiving the body.
                // Reads from the upstream never surface here — they are wrapped above.
                return ForwarderError.RequestCanceled;
            }
            finally
            {
                // Recorded however the body phase ended, so the error record can say whether the
                // client got anything at all. Absent when the body phase was never entered.
                if (progress is not null)
                {
                    context.Items[InferenceForwardingContextKeys.ResponseBytesForwarded] = progress.BytesForwarded;
                }
            }
        }

        return ForwarderError.None;
    }

    /// <summary>
    /// Copies the upstream's response headers onto the client response and returns the names that
    /// were copied.
    /// </summary>
    /// <remarks>
    /// A denylist rather than a copy-everything: besides the hop-by-hop set, anything that would let
    /// the upstream speak for the gateway is dropped. <c>Access-Control-*</c> would overwrite the
    /// origin the gateway's own CORS policy chose; <c>Set-Cookie</c> and <c>WWW-Authenticate</c>
    /// belong to the upstream's session with the gateway, not to the client's session with the
    /// gateway; <c>Server</c>, <c>Via</c> and <c>X-Powered-By</c> only leak topology.
    /// </remarks>
    private static List<string> CopyResponseHeaders(
        HttpContext context,
        HttpResponseMessage response,
        bool isStreaming)
    {
        var copied = new List<string>();

        foreach (var header in response.Headers)
        {
            if (ShouldSkipResponseHeader(header.Key, isStreaming))
            {
                continue;
            }

            context.Response.Headers[header.Key] = header.Value.ToArray();
            copied.Add(header.Key);
        }

        if (response.Content is null)
        {
            return copied;
        }

        foreach (var header in response.Content.Headers)
        {
            if (ShouldSkipResponseHeader(header.Key, isStreaming))
            {
                continue;
            }

            context.Response.Headers[header.Key] = header.Value.ToArray();
            copied.Add(header.Key);
        }

        return copied;
    }

    private ErrorBodySnippet? CreateSnippetBufferIfErrorResponse(HttpResponseMessage response)
    {
        var options = errorTracking?.Value;
        if (options is null
            || !options.CaptureUpstreamBodySnippet
            || options.UpstreamBodySnippetBytes <= 0
            || (int)response.StatusCode < StatusCodes.Status400BadRequest
            || HasNonIdentityContentEncoding(response.Content?.Headers))
        {
            // A compressed body is not text on the wire; storing its first bytes would only put
            // binary noise in the Errors tab.
            return null;
        }

        return new ErrorBodySnippet(options.UpstreamBodySnippetBytes);
    }

    private static bool HasNonIdentityContentEncoding(HttpContentHeaders? headers)
    {
        if (headers is null)
        {
            return false;
        }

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
    /// Keeps the exception behind an outcome for the error record. The outcome alone says "upstream
    /// error"; the exception says "connection refused on 172.26.81.2:2216", which is what an
    /// operator needs.
    /// </summary>
    private static void StashException(HttpContext context, Exception exception) =>
        context.Items[GatewayErrorContextKeys.UpstreamException] = exception;

    private static void StashSnippet(HttpContext context, ErrorBodySnippet? snippet)
    {
        var text = snippet?.ToText();
        if (!string.IsNullOrWhiteSpace(text))
        {
            context.Items[GatewayErrorContextKeys.UpstreamBodySnippet] = text;
        }
    }

    /// <summary>
    /// Fixed-capacity copy of the first bytes of an upstream error body. Bytes past the cap are
    /// dropped, so a runaway error page costs at most the configured snippet size.
    /// </summary>
    private sealed class ErrorBodySnippet(int capacity)
    {
        private readonly byte[] _bytes = new byte[capacity];
        private int _length;

        public void Append(ReadOnlySpan<byte> chunk)
        {
            var room = _bytes.Length - _length;
            if (room <= 0)
            {
                return;
            }

            var take = Math.Min(room, chunk.Length);
            chunk[..take].CopyTo(_bytes.AsSpan(_length));
            _length += take;
        }

        public string ToText() =>
            _length == 0 ? string.Empty : System.Text.Encoding.UTF8.GetString(_bytes, 0, _length);
    }

    /// <summary>
    /// Undoes <see cref="CopyResponseHeaders"/> when the body phase failed before the response
    /// started, so the gateway error the caller writes next is not decorated with the upstream's
    /// headers.
    /// </summary>
    private static void RemoveCopiedHeadersIfNotStarted(HttpContext context, List<string>? copiedHeaderNames)
    {
        if (copiedHeaderNames is null || context.Response.HasStarted)
        {
            return;
        }

        foreach (var name in copiedHeaderNames)
        {
            context.Response.Headers.Remove(name);
        }
    }

    private static void ApplyStreamingResponseHeaders(HttpContext context)
    {
        context.Response.Headers.Remove("Content-Length");
        context.Response.Headers.CacheControl = "no-cache";
        context.Response.Headers["X-Accel-Buffering"] = "no";
    }

    private static readonly string[] NeverCopiedResponseHeaders =
    [
        // Hop-by-hop: describe the upstream connection, not the client's.
        "Connection",
        "Keep-Alive",
        "Proxy-Authenticate",
        "Proxy-Authorization",
        "TE",
        "Trailer",
        "Transfer-Encoding",
        "Upgrade",
        // The gateway's own concerns; an upstream value must not overwrite or leak.
        "Set-Cookie",
        "Set-Cookie2",
        "WWW-Authenticate",
        "Server",
        "Via",
        "X-Powered-By",
        "Alt-Svc",
    ];

    private static bool ShouldSkipResponseHeader(string headerName, bool isStreaming)
    {
        foreach (var never in NeverCopiedResponseHeaders)
        {
            if (string.Equals(headerName, never, StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }
        }

        if (headerName.StartsWith("Access-Control-", StringComparison.OrdinalIgnoreCase))
        {
            return true;
        }

        return isStreaming &&
               string.Equals(headerName, "Content-Length", StringComparison.OrdinalIgnoreCase);
    }

    private void RecordTimeToFirstTokenIfNeeded(HttpContext context)
    {
        if (!context.Items.TryGetValue(InferenceForwardingContextKeys.StartedUtc, out var startedValue) ||
            startedValue is not DateTimeOffset startedUtc)
        {
            return;
        }

        if (!context.Items.TryGetValue(InferenceForwardingContextKeys.ModelId, out var modelValue) ||
            modelValue is not string modelId ||
            string.IsNullOrWhiteSpace(modelId))
        {
            return;
        }

        if (context.Items.ContainsKey(InferenceForwardingContextKeys.TimeToFirstTokenRecorded))
        {
            return;
        }

        context.Items[InferenceForwardingContextKeys.TimeToFirstTokenRecorded] = true;
        var elapsedSeconds = Math.Max(0, (DateTimeOffset.UtcNow - startedUtc).TotalSeconds);
        // Kept on the context so the feed row can carry it; the router reads it at completion.
        context.Items[InferenceForwardingContextKeys.TimeToFirstTokenMs] = elapsedSeconds * 1_000d;
        metricsCollector.RecordTimeToFirstToken(modelId, elapsedSeconds);
    }

    /// <param name="flushEachChunk">
    /// Streaming responses must reach the client chunk by chunk. A buffered response has no such
    /// requirement, so it is left to the server's own flushing rather than paying a flush per read.
    /// </param>
    /// <param name="downstreamWriteTimeout">
    /// Longest a single write to the client may take. Armed per write, so a client that keeps
    /// consuming is never affected however long the whole response runs.
    /// </param>
    /// <param name="clientToken">
    /// The client's disconnect token. The write observes it alongside its own deadline; the upstream
    /// read observes <paramref name="deadline"/> instead.
    /// </param>
    /// <param name="readToEndWithoutClient">
    /// When the client goes away or stops reading, stop writing to it but keep reading the upstream
    /// to its end, then report the client's failure. The upstream deadline still governs every read.
    /// </param>
    /// <param name="clientAlreadyGone">The client left before the body phase; nothing is written.</param>
    /// <exception cref="DownstreamWriteTimeoutException">
    /// A single write to the client outlived <paramref name="downstreamWriteTimeout"/> without the
    /// client having disconnected — it is still holding the socket open and not reading.
    /// </exception>
    /// <exception cref="UpstreamBodyReadException">
    /// The upstream read failed with an <see cref="IOException"/> (which includes
    /// <see cref="HttpIOException"/>). Wrapped so the caller can tell an upstream failure from a
    /// client-side write failure, which surfaces as a bare <see cref="IOException"/>.
    /// </exception>
    private static async Task CopyStreamWithFlushAsync(
        Stream source,
        Stream destination,
        ErrorBodySnippet? snippet,
        BodyProgress progress,
        Action? onFirstByteWritten,
        UpstreamReadDeadline deadline,
        bool flushEachChunk,
        TimeSpan downstreamWriteTimeout,
        CancellationToken clientToken,
        bool readToEndWithoutClient = false,
        bool clientAlreadyGone = false)
    {
        var buffer = ArrayPool<byte>.Shared.Rent(16 * 1024);
        var firstByteWritten = false;

        // What ended the writes to the client, kept to be reported once the upstream is read out.
        var clientFailure = clientAlreadyGone
            ? ExceptionDispatchInfo.Capture(new OperationCanceledException(clientToken))
            : null;
        try
        {
            while (true)
            {
                int read;
                try
                {
                    // The token is fetched per read: the deadline replaces it after a client write
                    // outlived the gap, so a stale copy would cancel a read the upstream did not stall.
                    read = await source
                        .ReadAsync(buffer.AsMemory(0, buffer.Length), deadline.Token)
                        .ConfigureAwait(false);
                }
                catch (IOException ex)
                {
                    throw new UpstreamBodyReadException(ex);
                }

                if (read <= 0)
                {
                    break;
                }

                snippet?.Append(buffer.AsSpan(0, read));

                if (clientFailure is not null)
                {
                    // Reading out an answer nobody receives: the upstream producing is the only
                    // progress there is, so it rearms the deadline.
                    deadline.OnChunkForwarded();
                    continue;
                }

                try
                {
                    await WriteToClientAsync(destination, buffer.AsMemory(0, read), flushEachChunk, downstreamWriteTimeout, clientToken)
                        .ConfigureAwait(false);
                }
                catch (Exception ex) when (readToEndWithoutClient && IsClientFailure(ex, clientToken))
                {
                    clientFailure = ExceptionDispatchInfo.Capture(ex);
                    deadline.OnChunkForwarded();
                    continue;
                }

                // Counted only once the bytes are actually with the client, so a write that timed out
                // never inflates the total.
                progress.BytesForwarded += read;

                // Rearm only once the bytes are actually with the client: progress, not mere
                // upstream activity, is what proves the response is alive.
                deadline.OnChunkForwarded();

                if (!firstByteWritten)
                {
                    firstByteWritten = true;
                    onFirstByteWritten?.Invoke();
                }
            }

            clientFailure?.Throw();
        }
        finally
        {
            ArrayPool<byte>.Shared.Return(buffer);
        }
    }

    private static async Task WriteToClientAsync(
        Stream destination,
        ReadOnlyMemory<byte> chunk,
        bool flush,
        TimeSpan downstreamWriteTimeout,
        CancellationToken clientToken)
    {
        // A source per write rather than one re-armed across the loop: a shared source can be
        // cancelled by its timer in the instant between a write completing and the re-arm,
        // which would fail the *next* write for a client that is reading perfectly well. One
        // source per write cannot carry stale cancellation into a later operation at all.
        using var writeDeadline = CancellationTokenSource.CreateLinkedTokenSource(clientToken);
        writeDeadline.CancelAfter(downstreamWriteTimeout);
        try
        {
            await destination.WriteAsync(chunk, writeDeadline.Token).ConfigureAwait(false);
            if (flush)
            {
                await destination.FlushAsync(writeDeadline.Token).ConfigureAwait(false);
            }
        }
        catch (OperationCanceledException) when (!clientToken.IsCancellationRequested)
        {
            // The client is still connected and still not reading. A disconnect takes
            // precedence when both have happened: it is the root cause, and the caller
            // must keep reporting it as a cancellation rather than a gateway timeout.
            throw new DownstreamWriteTimeoutException(downstreamWriteTimeout);
        }
    }

    /// <summary>
    /// Whether a failure writing to the client is the client's doing: it disconnected (a write or
    /// start that failed, or the abort token), or it stopped reading.
    /// </summary>
    private static bool IsClientFailure(Exception exception, CancellationToken clientToken) =>
        exception is DownstreamWriteTimeoutException or IOException ||
        (exception is OperationCanceledException && clientToken.IsCancellationRequested);

    /// <summary>Response-body bytes delivered to the client so far. Mutable on purpose: the count must survive the exception that ends the copy.</summary>
    private sealed class BodyProgress
    {
        public long BytesForwarded;
    }

    /// <summary>
    /// The deadline on upstream body reads: a first-byte allowance, then an idle gap rearmed after
    /// every chunk that reaches the client.
    /// </summary>
    /// <remarks>
    /// <para>Only upstream reads observe <see cref="Token"/>. A client write that outlives the gap
    /// lets the timer fire against a token nothing is awaiting; <see cref="OnChunkForwarded"/> then
    /// replaces the source rather than trying to rearm a cancelled one (which is a no-op), because
    /// the upstream has just produced a chunk and is not the stalled party.</para>
    ///
    /// <para>Rearming reschedules a timer, and a token stream forwards a chunk several times a
    /// second, so a rearm is skipped while the last one is younger than a quarter of the gap (at most
    /// one second). Skipping only ever makes the deadline fire <em>earlier</em> than the configured
    /// gap — by at most that floor — so a healthy stream is never cut short by it. The switch from
    /// the first-byte allowance to the idle gap is never skipped.</para>
    /// </remarks>
    private sealed class UpstreamReadDeadline : IDisposable
    {
        private readonly CancellationToken _clientToken;
        private readonly TimeSpan _idleGap;
        private readonly TimeSpan _rearmFloor;
        private CancellationTokenSource _source;
        private long _lastArmed;
        private bool _firstByteSeen;

        public UpstreamReadDeadline(CancellationToken clientToken, TimeSpan idleGap)
        {
            _clientToken = clientToken;
            _idleGap = idleGap;
            _rearmFloor = TimeSpan.FromTicks(Math.Min(TimeSpan.TicksPerSecond, idleGap.Ticks / 4));
            _source = CancellationTokenSource.CreateLinkedTokenSource(clientToken);
        }

        /// <summary>The token the next upstream read must observe. Re-read before every read.</summary>
        public CancellationToken Token => _source.Token;

        /// <summary>True when the deadline, not the client, cancelled the current token.</summary>
        public bool Fired => _source.IsCancellationRequested && !_clientToken.IsCancellationRequested;

        public void Arm(TimeSpan allowance)
        {
            _source.CancelAfter(allowance);
            _lastArmed = Stopwatch.GetTimestamp();
        }

        public void OnChunkForwarded()
        {
            var now = Stopwatch.GetTimestamp();

            if (_source.IsCancellationRequested)
            {
                if (_clientToken.IsCancellationRequested)
                {
                    return;
                }

                // Ran out while the client write, not the upstream read, was in progress. A fresh
                // clock: the upstream just proved it is producing.
                _source.Dispose();
                _source = CancellationTokenSource.CreateLinkedTokenSource(_clientToken);
                _firstByteSeen = true;
                Arm(_idleGap);
                return;
            }

            if (!_firstByteSeen)
            {
                _firstByteSeen = true;
                Arm(_idleGap);
                return;
            }

            if (Stopwatch.GetElapsedTime(_lastArmed, now) < _rearmFloor)
            {
                return;
            }

            Arm(_idleGap);
        }

        public void Dispose() => _source.Dispose();
    }

    /// <summary>Fallback for a body that cannot be rewound; read once, as before.</summary>
    private static HttpContent BuildSingleReadContent(Stream body, MediaTypeHeaderValue? contentType)
    {
        var content = new StreamContent(body);
        if (contentType is not null)
        {
            content.Headers.ContentType = contentType;
        }

        return content;
    }

    private static bool HasRequestBody(HttpRequest request) =>
        HttpMethods.IsPost(request.Method) ||
        HttpMethods.IsPut(request.Method) ||
        HttpMethods.IsPatch(request.Method) ||
        request.ContentLength is > 0;

    /// <summary>
    /// An <see cref="IOException"/> raised while reading the upstream response body, as opposed to
    /// one raised while writing to the client.
    /// </summary>
    private sealed class UpstreamBodyReadException(IOException inner)
        : Exception("Reading the upstream response body failed.", inner);

    /// <summary>
    /// A single write of response-body bytes to the client outlived its deadline while the client was
    /// still connected.
    /// </summary>
    /// <remarks>
    /// Deliberately not a <see cref="TimeoutException"/>: <c>GatewayLogHints.ForException</c> reads
    /// that type as "the upstream did not respond", which would send an operator to the wrong system
    /// for a fault that is entirely downstream.
    /// </remarks>
    private sealed class DownstreamWriteTimeoutException(TimeSpan timeout)
        : Exception($"The client stopped reading the response body; no write completed within {timeout.TotalSeconds:0.#}s.")
    {
        public TimeSpan Timeout { get; } = timeout;
    }
}
