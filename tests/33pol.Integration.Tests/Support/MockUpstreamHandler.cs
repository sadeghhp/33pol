using System.Net;
using System.Text;

namespace Pol33.Integration.Tests.Support;

internal sealed class MockUpstreamHandler : HttpMessageHandler
{
    public HttpRequestMessage? LastRequest { get; private set; }

    public string? LastRequestBody { get; private set; }

    public int SendCount { get; private set; }

    /// <summary>
    /// When set, the body of a <c>GET .../v1/models</c> (a provider's model catalogue); otherwise
    /// every request gets the chat answer below.
    /// </summary>
    public string? ModelCatalogBody { get; set; }

    /// <summary>Forgets what was sent so far, so a test reads only its own requests.</summary>
    public void Reset()
    {
        SendCount = 0;
        LastRequest = null;
        LastRequestBody = null;
    }

    protected override async Task<HttpResponseMessage> SendAsync(
        HttpRequestMessage request,
        CancellationToken cancellationToken)
    {
        SendCount++;
        LastRequest = request;
        LastRequestBody = request.Content is null
            ? null
            : await request.Content.ReadAsStringAsync(cancellationToken).ConfigureAwait(false);

        if (ModelCatalogBody is not null &&
            request.Method == HttpMethod.Get &&
            request.RequestUri!.AbsolutePath.EndsWith("/v1/models", StringComparison.Ordinal))
        {
            return new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent(ModelCatalogBody, Encoding.UTF8, "application/json"),
            };
        }

        if (IsStreamingRequest(LastRequestBody))
        {
            return new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent(
                    """
                    data: {"id":"chunk-1","choices":[]}

                    data: {"usage":{"prompt_tokens":8,"completion_tokens":2}}

                    data: [DONE]

                    """,
                    Encoding.UTF8,
                    "text/event-stream"),
            };
        }

        return new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent(
                """
                {
                  "id": "upstream-1",
                  "object": "chat.completion",
                  "model": "local-mock",
                  "usage": { "prompt_tokens": 12, "completion_tokens": 6 }
                }
                """,
                Encoding.UTF8,
                "application/json"),
        };
    }

    private static bool IsStreamingRequest(string? body) =>
        body is not null &&
        (body.Contains("\"stream\":true", StringComparison.Ordinal) ||
         body.Contains("\"stream\": true", StringComparison.Ordinal));
}
