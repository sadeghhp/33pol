using Microsoft.AspNetCore.Http;
using Pol33.Proxy.Routing;

namespace Pol33.Proxy.Parsing;

/// <summary>
/// Reads the routing scalars of an inference request, whichever route it came in on: from the JSON
/// body for the OpenAI-shaped routes, from the query string for Deepgram's speech routes, and from
/// the <c>model</c> form field of a multipart transcription upload.
/// </summary>
/// <remarks>
/// One entry point for every middleware that needs the model before the router, so none of them
/// can try to read an audio upload as JSON. The caller has enabled buffering and seeks back to 0.
/// </remarks>
public static class InferenceRequestReader
{
    /// <exception cref="System.Text.Json.JsonException">The JSON body of a JSON route is malformed.</exception>
    public static async Task<InferenceRequestInfo> ReadAsync(HttpContext context, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(context);

        var body = context.Request.Body;
        var speech = SpeechRoutes.Classify(context.Request.Path);

        if (speech == SpeechRoute.Transcription &&
            MultipartModelField.TryGetBoundary(context.Request.ContentType, out var boundary))
        {
            var model = await MultipartModelField.ReadModelAsync(body, boundary, cancellationToken).ConfigureAwait(false);
            await DrainAsync(body, cancellationToken).ConfigureAwait(false);
            return new InferenceRequestInfo(model, Stream: false);
        }

        // A JSON transcription ({"input_audio": …}) and text to speech carry "model" like chat does.
        if (!SpeechRoutes.ModelInQuery(speech))
        {
            return await InferenceRequestParser.ParseAsync(body, cancellationToken).ConfigureAwait(false);
        }

        await DrainAsync(body, cancellationToken).ConfigureAwait(false);
        return new InferenceRequestInfo(SpeechRoutes.ReadModel(context.Request.Query), Stream: false);
    }

    /// <summary>
    /// Reads to the end without looking, for the same reason the JSON parser drains: the forwarder
    /// sends the buffered body and takes its Length as the Content-Length, and a buffered stream only
    /// knows its length once it has been read through.
    /// </summary>
    private static Task DrainAsync(Stream body, CancellationToken cancellationToken) =>
        body.CopyToAsync(Stream.Null, cancellationToken);
}
