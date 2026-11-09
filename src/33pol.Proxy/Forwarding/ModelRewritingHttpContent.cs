using System.Buffers;
using System.Net;
using System.Net.Http.Headers;
using System.Text.Json;
using Pol33.Proxy.Parsing;

namespace Pol33.Proxy.Forwarding;

/// <summary>A JSON string token in the request body to replace, and the id to put in its place.</summary>
public readonly record struct BodyValueRewrite(JsonValueRange ValueRange, string Replacement);

/// <summary>
/// Forwards the buffered request body with the client's <c>model</c> value (and, when present, the
/// ids of its <c>models</c> fallback list) replaced by upstream ids, streaming straight from the
/// buffer instead of materialising a rewritten copy.
/// </summary>
/// <remarks>
/// <para>The rewrite it replaces read the body into a <see cref="string"/>, re-parsed it into a
/// <see cref="JsonDocument"/>, wrote it back through a growing <c>MemoryStream</c>, copied that with
/// <c>ToArray()</c>, decoded the result to another string and finally re-encoded it into a
/// <c>StringContent</c>. Measured at ~13x the body size in allocations, essentially all of it on the
/// Large Object Heap, per aliased request — which at the default 25 MB body cap and 64 concurrent
/// forwards per model is several times the memory a gateway pod is given.</para>
///
/// <para>Only the replaced tokens move, so everything else — key order, whitespace, escape
/// sequences, non-ASCII content — reaches the upstream byte for byte. The previous rewrite
/// round-tripped the body through UTF-16, which silently replaced malformed UTF-8 with U+FFFD.</para>
///
/// <para>Serialisation is repeatable: the body is seeked from the start each time, so a request that
/// <see cref="HttpClient"/> retries on a fresh connection still sends a complete payload.</para>
/// </remarks>
internal sealed class ModelRewritingHttpContent : HttpContent
{
    private const int CopyBufferBytes = 64 * 1024;

    private readonly Stream _body;

    /// <summary>Ordered by position, non-overlapping.</summary>
    private readonly (JsonValueRange Range, byte[] Replacement)[] _splices;

    private ModelRewritingHttpContent(Stream body, (JsonValueRange Range, byte[] Replacement)[] splices)
    {
        _body = body;
        _splices = splices;
    }

    /// <summary>
    /// Builds the rewritten content, or returns null when <paramref name="modelValueRange"/> does not
    /// describe a range inside <paramref name="body"/> — in which case the caller must forward the
    /// body unchanged rather than send something truncated.
    /// </summary>
    public static ModelRewritingHttpContent? TryCreate(
        Stream body,
        JsonValueRange modelValueRange,
        string canonicalModelId,
        MediaTypeHeaderValue? contentType) =>
        TryCreate(body, [new BodyValueRewrite(modelValueRange, canonicalModelId)], contentType);

    /// <summary>
    /// Builds content with every one of <paramref name="rewrites"/> applied, or returns null when
    /// any of them does not describe a range inside <paramref name="body"/>, or two overlap.
    /// </summary>
    public static ModelRewritingHttpContent? TryCreate(
        Stream body,
        IReadOnlyList<BodyValueRewrite> rewrites,
        MediaTypeHeaderValue? contentType)
    {
        if (!body.CanSeek || rewrites.Count == 0)
        {
            return null;
        }

        var splices = rewrites
            .OrderBy(r => r.ValueRange.Start)
            .Select(r => (r.ValueRange, EncodeJsonString(r.Replacement)))
            .ToArray();

        long previousEnd = 0;
        foreach (var (range, _) in splices)
        {
            if (range.Start < previousEnd ||
                range.End <= range.Start ||
                range.End > body.Length)
            {
                return null;
            }

            previousEnd = range.End;
        }

        var content = new ModelRewritingHttpContent(body, splices);
        content.Headers.ContentType = contentType ?? new MediaTypeHeaderValue("application/json")
        {
            CharSet = "utf-8",
        };

        return content;
    }

    /// <summary>Encodes the canonical id as a complete JSON string token, quotes included.</summary>
    private static byte[] EncodeJsonString(string value)
    {
        var encoded = JsonEncodedText.Encode(value).EncodedUtf8Bytes;
        var buffer = new byte[encoded.Length + 2];
        buffer[0] = (byte)'"';
        encoded.CopyTo(buffer.AsSpan(1));
        buffer[^1] = (byte)'"';
        return buffer;
    }

    protected override Task SerializeToStreamAsync(Stream stream, TransportContext? context) =>
        SerializeToStreamAsync(stream, context, CancellationToken.None);

    protected override async Task SerializeToStreamAsync(
        Stream stream,
        TransportContext? context,
        CancellationToken cancellationToken)
    {
        _body.Position = 0;

        var buffer = ArrayPool<byte>.Shared.Rent(CopyBufferBytes);
        try
        {
            long position = 0;
            foreach (var (range, replacement) in _splices)
            {
                await CopyExactlyAsync(_body, stream, range.Start - position, buffer, cancellationToken)
                    .ConfigureAwait(false);

                await stream.WriteAsync(replacement, cancellationToken).ConfigureAwait(false);

                _body.Position = range.End;
                position = range.End;
            }

            await CopyExactlyAsync(
                    _body,
                    stream,
                    _body.Length - position,
                    buffer,
                    cancellationToken)
                .ConfigureAwait(false);
        }
        finally
        {
            ArrayPool<byte>.Shared.Return(buffer);
        }
    }

    protected override bool TryComputeLength(out long length)
    {
        length = _body.Length;
        foreach (var (range, replacement) in _splices)
        {
            length += replacement.Length - range.Length;
        }

        return true;
    }

    private static async Task CopyExactlyAsync(
        Stream source,
        Stream destination,
        long count,
        byte[] buffer,
        CancellationToken cancellationToken)
    {
        var remaining = count;
        while (remaining > 0)
        {
            var toRead = (int)Math.Min(buffer.Length, remaining);
            var read = await source.ReadAsync(buffer.AsMemory(0, toRead), cancellationToken).ConfigureAwait(false);
            if (read == 0)
            {
                throw new IOException("Buffered request body ended before the expected number of bytes.");
            }

            await destination.WriteAsync(buffer.AsMemory(0, read), cancellationToken).ConfigureAwait(false);
            remaining -= read;
        }
    }
}
