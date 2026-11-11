using System.Text.Json;

namespace Pol33.Core.Usage;

/// <summary>
/// Reads what a speech request is billed by. Speech has no tokens, so the unit is carried in the
/// prompt-token field: seconds of audio for Deepgram's <c>/v1/listen</c>, characters of text for
/// <c>/v1/speak</c> and for the OpenAI-shaped <c>/v1/audio/speech</c>. A rate card for a speech
/// model is priced per million of that unit, which leaves cost, caps, budgets and repricing
/// working unchanged.
/// </summary>
/// <remarks>
/// An OpenAI-shaped transcription (<c>/v1/audio/transcriptions</c>) is not read here: it answers
/// JSON with a <c>usage</c> object carrying the cost, which <see cref="UsageJsonParser"/> reads.
/// </remarks>
public static class SpeechUsageParser
{
    /// <summary>
    /// Billable audio seconds from a <c>/v1/listen</c> response: <c>metadata.duration</c> times
    /// <c>metadata.channels</c>, rounded up to whole seconds. Deepgram bills each channel.
    /// </summary>
    /// <remarks>
    /// <paramref name="head"/> may be the first part of a body too large to keep whole. The
    /// metadata object comes first, so the scan stops as soon as it closes and never needs the rest.
    /// </remarks>
    public static ParsedUsage ParseListenResponse(ReadOnlySpan<byte> head)
    {
        if (head.IsEmpty)
        {
            return ParsedUsage.None;
        }

        double? duration = null;
        long channels = 1;
        try
        {
            var reader = new Utf8JsonReader(head, isFinalBlock: false, state: default);
            var inMetadata = false;
            while (reader.Read())
            {
                if (reader.TokenType != JsonTokenType.PropertyName)
                {
                    if (inMetadata && reader.TokenType == JsonTokenType.EndObject && reader.CurrentDepth == 1)
                    {
                        break;
                    }

                    continue;
                }

                if (!inMetadata)
                {
                    if (reader.CurrentDepth == 1 && reader.ValueTextEquals("metadata"u8))
                    {
                        if (!reader.Read() || reader.TokenType != JsonTokenType.StartObject)
                        {
                            return ParsedUsage.None;
                        }

                        inMetadata = true;
                    }
                    else if (reader.CurrentDepth == 1)
                    {
                        // Some other top-level member came first. Skip its value whole; a partial
                        // one ends the read, which is the same as not finding metadata.
                        if (!reader.TrySkip())
                        {
                            break;
                        }
                    }

                    continue;
                }

                if (reader.CurrentDepth != 2)
                {
                    continue;
                }

                if (reader.ValueTextEquals("duration"u8))
                {
                    if (reader.Read() && reader.TokenType == JsonTokenType.Number && reader.TryGetDouble(out var d))
                    {
                        duration = d;
                    }
                }
                else if (reader.ValueTextEquals("channels"u8))
                {
                    if (reader.Read() && reader.TokenType == JsonTokenType.Number && reader.TryGetInt64(out var c) && c > 0)
                    {
                        channels = c;
                    }
                }
            }
        }
        catch (JsonException)
        {
            // Malformed or cut short before the figures: fall through with what was read.
        }

        if (duration is not { } seconds || double.IsNaN(seconds) || seconds < 0 || seconds > MaxPlausibleSeconds)
        {
            return ParsedUsage.None;
        }

        var billable = (long)Math.Ceiling(seconds) * Math.Min(channels, MaxPlausibleChannels);
        return ParsedUsage.Split(Math.Max(1, billable), 0);
    }

    /// <summary>
    /// Billable characters for a <c>/v1/speak</c> request: Deepgram's own count from the
    /// <c>dg-char-count</c> response header.
    /// </summary>
    public static ParsedUsage FromSpeakCharacterCount(string? headerValue) =>
        long.TryParse(headerValue, System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out var count) && count > 0
            ? ParsedUsage.Split(count, 0)
            : ParsedUsage.None;

    /// <summary>
    /// Characters in the <c>text</c> of a <c>/v1/speak</c> request body, for when the response
    /// does not carry Deepgram's count. Counted as Unicode scalar values, as Deepgram counts them.
    /// </summary>
    public static ParsedUsage FromSpeakRequestBody(ReadOnlySpan<byte> body) => CountTextProperty(body, "text");

    /// <summary>
    /// Characters in the <c>input</c> of an OpenAI-shaped <c>/v1/audio/speech</c> request: a string,
    /// or a list of turns (strings, or objects with a <c>text</c>) for multi-speaker input.
    /// Counted as Unicode scalar values. The answer is audio and carries no usage, so this is all
    /// there is to bill from.
    /// </summary>
    public static ParsedUsage FromSynthesisRequestBody(ReadOnlySpan<byte> body) => CountTextProperty(body, "input");

    private static ParsedUsage CountTextProperty(ReadOnlySpan<byte> body, string property)
    {
        if (body.IsEmpty)
        {
            return ParsedUsage.None;
        }

        try
        {
            var reader = new Utf8JsonReader(body);
            using var document = JsonDocument.ParseValue(ref reader);
            if (document.RootElement.ValueKind != JsonValueKind.Object ||
                !document.RootElement.TryGetProperty(property, out var value))
            {
                return ParsedUsage.None;
            }

            var count = CountCharacters(value);
            return count > 0 ? ParsedUsage.Split(count, 0) : ParsedUsage.None;
        }
        catch (JsonException)
        {
            return ParsedUsage.None;
        }
    }

    private static long CountCharacters(JsonElement value)
    {
        switch (value.ValueKind)
        {
            case JsonValueKind.String:
                var count = 0L;
                foreach (var _ in (value.GetString() ?? string.Empty).EnumerateRunes())
                {
                    count++;
                }

                return count;
            case JsonValueKind.Array:
                var total = 0L;
                foreach (var item in value.EnumerateArray())
                {
                    total += item.ValueKind == JsonValueKind.Object
                        ? item.TryGetProperty("text", out var text) && text.ValueKind == JsonValueKind.String ? CountCharacters(text) : 0
                        : item.ValueKind == JsonValueKind.String ? CountCharacters(item) : 0;
                }

                return total;
            default:
                return 0;
        }
    }

    // A day of audio and 32 channels: anything larger is not a figure to bill from.
    private const double MaxPlausibleSeconds = 86_400;
    private const long MaxPlausibleChannels = 32;
}
