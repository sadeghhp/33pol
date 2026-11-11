using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.AspNetCore.Http.Extensions;

namespace Pol33.Proxy.Routing;

public enum SpeechRoute
{
    None,

    /// <summary>Deepgram speech to text: <c>POST /v1/listen?model=…</c> with audio, or JSON naming a URL.</summary>
    Listen,

    /// <summary>Deepgram text to speech: <c>POST /v1/speak?model=…</c> with <c>{"text": …}</c>; answers audio.</summary>
    Speak,

    /// <summary>
    /// OpenAI-shaped speech to text (OpenRouter): <c>POST /v1/audio/transcriptions</c>, multipart
    /// with a <c>model</c> field and the audio as <c>file</c>, or JSON with <c>input_audio</c>.
    /// Answers JSON whose <c>usage</c> carries the cost.
    /// </summary>
    Transcription,

    /// <summary>
    /// OpenAI-shaped text to speech (OpenRouter): <c>POST /v1/audio/speech</c> with
    /// <c>{"model": …, "input": …}</c>; answers audio with no usage in it.
    /// </summary>
    Synthesis,
}

/// <summary>
/// The speech routes the gateway forwards, each in its provider's own shape so a client only needs
/// its base address and key changed.
/// </summary>
/// <remarks>
/// Deepgram's (<c>/v1/listen</c>, <c>/v1/speak</c>) name the model in the query string: the body is
/// audio, and the gateway never reads it. The OpenAI-shaped ones OpenRouter serves
/// (<c>/v1/audio/transcriptions</c>, <c>/v1/audio/speech</c>) name it in the body: a JSON
/// <c>model</c>, or a multipart <c>model</c> field (see <see cref="Pol33.Proxy.Parsing.MultipartModelField"/>).
/// </remarks>
public static class SpeechRoutes
{
    public const string ListenPath = "/v1/listen";
    public const string SpeakPath = "/v1/speak";
    public const string TranscriptionsPath = "/v1/audio/transcriptions";
    public const string AudioSpeechPath = "/v1/audio/speech";

    private const string ModelParameter = "model";

    /// <summary>
    /// The least audio a byte of request body can hold, for reserving against a cap before the
    /// length is known: 1,000 bytes a second is 8 kbit/s, below any codec Deepgram accepts for
    /// speech. A body that only names a URL reserves a second and is settled at its real length.
    /// </summary>
    private const long MinAudioBytesPerSecond = 1_000;

    public static SpeechRoute Classify(PathString path)
    {
        var value = path.Value;
        if (string.IsNullOrEmpty(value))
        {
            return SpeechRoute.None;
        }

        if (value.Length > 1 && value[^1] == '/')
        {
            value = value[..^1];
        }

        if (string.Equals(value, ListenPath, StringComparison.OrdinalIgnoreCase))
        {
            return SpeechRoute.Listen;
        }

        if (string.Equals(value, SpeakPath, StringComparison.OrdinalIgnoreCase))
        {
            return SpeechRoute.Speak;
        }

        if (string.Equals(value, TranscriptionsPath, StringComparison.OrdinalIgnoreCase))
        {
            return SpeechRoute.Transcription;
        }

        return string.Equals(value, AudioSpeechPath, StringComparison.OrdinalIgnoreCase)
            ? SpeechRoute.Synthesis
            : SpeechRoute.None;
    }

    /// <summary>
    /// Whether the route is one of Deepgram's, which name the model in the query string. The
    /// OpenAI-shaped routes name it in the body, so their query is forwarded as it came.
    /// </summary>
    public static bool ModelInQuery(SpeechRoute route) => route is SpeechRoute.Listen or SpeechRoute.Speak;

    /// <summary>The <c>model</c> query parameter, or null when there is none.</summary>
    public static string? ReadModel(IQueryCollection query)
    {
        ArgumentNullException.ThrowIfNull(query);
        return query.TryGetValue(ModelParameter, out var values)
            ? values.FirstOrDefault(v => !string.IsNullOrWhiteSpace(v))?.Trim()
            : null;
    }

    /// <summary>
    /// The name of a callback parameter on a Deepgram speech request, or null when there is none (or
    /// this is not one). Deepgram takes <c>callback</c> and <c>callback_method</c>.
    /// </summary>
    public static string? HasCallback(HttpRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);
        if (!ModelInQuery(Classify(request.Path)))
        {
            return null;
        }

        foreach (var name in request.Query.Keys)
        {
            if (name.StartsWith("callback", StringComparison.OrdinalIgnoreCase))
            {
                return name;
            }
        }

        return null;
    }

    /// <summary>
    /// The query string with <c>model</c> set to <paramref name="upstreamModel"/>, every other
    /// parameter kept in order. How an alias reaches Deepgram as the name it knows.
    /// </summary>
    public static QueryString WithModel(QueryString query, string upstreamModel)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(upstreamModel);

        var parsed = QueryHelpers.ParseQuery(query.Value);
        var builder = new QueryBuilder();
        var written = false;
        foreach (var (name, values) in parsed)
        {
            if (string.Equals(name, ModelParameter, StringComparison.OrdinalIgnoreCase))
            {
                if (!written)
                {
                    builder.Add(ModelParameter, upstreamModel);
                    written = true;
                }

                continue;
            }

            foreach (var value in values)
            {
                builder.Add(name, value ?? string.Empty);
            }
        }

        if (!written)
        {
            builder.Add(ModelParameter, upstreamModel);
        }

        return builder.ToQueryString();
    }

    /// <summary>
    /// The most units (audio seconds, or characters) a request body of this size can be billed
    /// for, used to reserve against budgets, caps and token limits before the answer says.
    /// </summary>
    /// <remarks>
    /// A transcription is reserved like a listen, in audio seconds. OpenRouter reports what it cost
    /// (<c>usage.cost</c>), and that is what is settled; the estimate only has to bound it, and an
    /// audio second is billed as more than a token by every ASR model it lists.
    /// </remarks>
    public static long EstimateMaxUnits(SpeechRoute route, long requestBodyBytes) => route switch
    {
        SpeechRoute.Listen or SpeechRoute.Transcription => Math.Max(1, requestBodyBytes / MinAudioBytesPerSecond),
        // A character is at least one byte of UTF-8, so the body bounds the text it carries.
        SpeechRoute.Speak or SpeechRoute.Synthesis => Math.Max(1, requestBodyBytes),
        _ => 0,
    };
}
