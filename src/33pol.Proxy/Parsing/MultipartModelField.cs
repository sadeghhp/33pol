using System.Text;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Extensions.Primitives;
using Microsoft.Net.Http.Headers;

namespace Pol33.Proxy.Parsing;

/// <summary>
/// The <c>model</c> field of a <c>multipart/form-data</c> request body: an OpenAI-shaped
/// transcription upload (<c>POST /v1/audio/transcriptions</c>) names its model there, beside the
/// audio <c>file</c>.
/// </summary>
/// <remarks>
/// The audio is never looked at. <see cref="MultipartReader"/> skips over a part it is not asked to
/// read, so finding the model costs one pass over the buffered body and no copy of it. A body that
/// is not well-formed multipart has no model as far as the gateway is concerned, and the router
/// answers <c>missing_model</c>.
/// </remarks>
public static class MultipartModelField
{
    public const string FieldName = "model";

    /// <summary>A model id longer than this is not one.</summary>
    private const int MaxModelBytes = 512;

    /// <summary>RFC 2046 caps a boundary at 70 characters.</summary>
    private const int MaxBoundaryLength = 70;

    private static readonly byte[] CrLf = "\r\n"u8.ToArray();

    /// <summary>The boundary of a <c>multipart/form-data</c> content type, or false for any other type.</summary>
    public static bool TryGetBoundary(string? contentType, out string boundary)
    {
        boundary = string.Empty;
        if (!MediaTypeHeaderValue.TryParse(contentType, out var mediaType) ||
            !string.Equals(mediaType.MediaType.Value, "multipart/form-data", StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }

        var value = HeaderUtilities.RemoveQuotes(mediaType.Boundary).Value;
        if (string.IsNullOrWhiteSpace(value) || value.Length > MaxBoundaryLength)
        {
            return false;
        }

        boundary = value;
        return true;
    }

    /// <summary>
    /// The first <c>model</c> form field, trimmed, or null when there is none or the body is not
    /// well-formed multipart. Reads <paramref name="body"/> from where it stands to the end.
    /// </summary>
    public static async Task<string?> ReadModelAsync(Stream body, string boundary, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(body);

        string? model = null;
        try
        {
            var reader = new MultipartReader(boundary, body);
            while (await reader.ReadNextSectionAsync(cancellationToken).ConfigureAwait(false) is { } section)
            {
                if (model is null && IsModelField(section))
                {
                    model = await ReadSmallValueAsync(section.Body, cancellationToken).ConfigureAwait(false);
                }
            }
        }
        catch (Exception ex) when (IsMalformed(ex, cancellationToken))
        {
            return null;
        }

        return string.IsNullOrWhiteSpace(model) ? null : model.Trim();
    }

    /// <summary>
    /// The body again with the first <c>model</c> field's value replaced by <paramref name="model"/>,
    /// every other part kept byte for byte under the same boundary. Null when there is no such field
    /// or the body is not well-formed multipart, so the caller forwards it unchanged.
    /// </summary>
    /// <remarks>Only called for an alias, so the copy is paid only when the model's name changes.</remarks>
    public static async Task<byte[]?> RewriteModelAsync(
        Stream body,
        string boundary,
        string model,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(body);
        ArgumentException.ThrowIfNullOrWhiteSpace(model);
        if (!body.CanSeek)
        {
            return null;
        }

        var delimiter = Encoding.ASCII.GetBytes("--" + boundary);
        body.Position = 0;
        try
        {
            using var output = new MemoryStream(checked((int)Math.Min(body.Length + 256, Array.MaxLength)));
            var reader = new MultipartReader(boundary, body);
            var replaced = false;
            while (await reader.ReadNextSectionAsync(cancellationToken).ConfigureAwait(false) is { } section)
            {
                output.Write(delimiter);
                output.Write(CrLf);
                foreach (var (name, values) in section.Headers ?? new Dictionary<string, StringValues>())
                {
                    foreach (var value in values)
                    {
                        output.Write(Encoding.UTF8.GetBytes($"{name}: {value}"));
                        output.Write(CrLf);
                    }
                }

                output.Write(CrLf);
                if (!replaced && IsModelField(section))
                {
                    output.Write(Encoding.UTF8.GetBytes(model));
                    replaced = true;
                }
                else
                {
                    await section.Body.CopyToAsync(output, cancellationToken).ConfigureAwait(false);
                }

                output.Write(CrLf);
            }

            output.Write(delimiter);
            output.Write("--"u8);
            output.Write(CrLf);
            return replaced ? output.ToArray() : null;
        }
        catch (Exception ex) when (IsMalformed(ex, cancellationToken))
        {
            return null;
        }
        finally
        {
            body.Position = 0;
        }
    }

    private static bool IsModelField(MultipartSection section) =>
        ContentDispositionHeaderValue.TryParse(section.ContentDisposition, out var disposition) &&
        string.Equals(disposition.DispositionType.Value, "form-data", StringComparison.OrdinalIgnoreCase) &&
        StringSegment.IsNullOrEmpty(disposition.FileName) &&
        StringSegment.IsNullOrEmpty(disposition.FileNameStar) &&
        string.Equals(HeaderUtilities.RemoveQuotes(disposition.Name).Value, FieldName, StringComparison.Ordinal);

    private static async Task<string?> ReadSmallValueAsync(Stream part, CancellationToken cancellationToken)
    {
        var buffer = new byte[MaxModelBytes + 1];
        var read = 0;
        while (read < buffer.Length)
        {
            var n = await part.ReadAsync(buffer.AsMemory(read), cancellationToken).ConfigureAwait(false);
            if (n == 0)
            {
                break;
            }

            read += n;
        }

        return read > MaxModelBytes ? null : Encoding.UTF8.GetString(buffer, 0, read);
    }

    /// <summary>
    /// What <see cref="MultipartReader"/> throws for a body that is not well-formed multipart: a
    /// missing or wrong boundary, a truncated part, headers over its limit. Not a cancellation.
    /// </summary>
    private static bool IsMalformed(Exception ex, CancellationToken cancellationToken) =>
        !cancellationToken.IsCancellationRequested && ex is InvalidDataException or IOException;
}
