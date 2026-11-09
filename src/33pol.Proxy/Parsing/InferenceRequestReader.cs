using Microsoft.AspNetCore.Http;
using Pol33.Proxy.Routing;

namespace Pol33.Proxy.Parsing;

/// <summary>
/// Reads the routing scalars of an inference request, whichever route it came in on: from the JSON
/// body for the OpenAI-shaped routes, from the query string for the speech routes.
/// </summary>
/// <remarks>
/// One entry point for every middleware that needs the model before the router, so none of them
/// can try to read an audio upload as JSON. The caller has enabled buffering and seeks back to 0.
/// </remarks>
public static class InferenceRequestReader
{
    /// <exception cref="System.Text.Json.JsonException">The JSON body of a non-speech route is malformed.</exception>
    public static async Task<InferenceRequestInfo> ReadAsync(HttpContext context, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(context);

        var body = context.Request.Body;
        if (SpeechRoutes.Classify(context.Request.Path) == SpeechRoute.None)
        {
            return await InferenceRequestParser.ParseAsync(body, cancellationToken).ConfigureAwait(false);
        }

        // Read to the end without looking at it, for the same reason the JSON parser drains: the
        // forwarder sends the buffered body and takes its Length as the Content-Length, and a
        // buffered stream only knows its length once it has been read through.
        await body.CopyToAsync(Stream.Null, cancellationToken).ConfigureAwait(false);
        return new InferenceRequestInfo(SpeechRoutes.ReadModel(context.Request.Query), Stream: false);
    }
}
