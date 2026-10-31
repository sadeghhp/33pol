using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Pol33.Core.Abstractions;
using Pol33.Core.Identity;
using Pol33.Security.Configuration;

namespace Pol33.Security.Secrets;

/// <summary>
/// Writes key values to Infisical through its REST API (<c>/api/v3/secrets/raw</c>), signed in as
/// a Universal Auth machine identity.
/// </summary>
/// <remarks>
/// Singleton. The access token is cached until shortly before it expires; the lock makes sure two
/// rotations at the same moment sign in once. No secret value ever reaches a log line or an
/// exception message.
/// </remarks>
public sealed class InfisicalSecretWriter : ISecretStoreWriter
{
    public const string HttpClientName = "infisical";

    private static readonly TimeSpan TokenRefreshMargin = TimeSpan.FromMinutes(1);

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    private readonly IHttpClientFactory _httpClients;
    private readonly InfisicalOptions _options;
    private readonly TimeProvider _time;
    private readonly ILogger<InfisicalSecretWriter> _logger;
    private readonly SemaphoreSlim _tokenLock = new(1, 1);
    private string? _accessToken;
    private DateTimeOffset _accessTokenExpiresAt;

    public InfisicalSecretWriter(
        IHttpClientFactory httpClients,
        IOptions<InfisicalOptions> options,
        ILogger<InfisicalSecretWriter> logger,
        TimeProvider? time = null)
    {
        _httpClients = httpClients;
        _options = options.Value;
        _logger = logger;
        _time = time ?? TimeProvider.System;
    }

    public bool IsConfigured => _options.IsConfigured;

    public string Kind => "infisical";

    public string? SiteUrl => string.IsNullOrWhiteSpace(_options.SiteUrl) ? null : _options.SiteUrl.TrimEnd('/');

    public string? DefaultProjectId => Blank(_options.DefaultProjectId);

    public string? DefaultEnvironment => Blank(_options.DefaultEnvironment);

    public SecretLocation Resolve(ApiKeySecretTarget target)
    {
        ArgumentNullException.ThrowIfNull(target);

        var project = Blank(target.ProjectId) ?? DefaultProjectId
            ?? throw new ArgumentException(
                "The secret target names no Infisical project and Gateway:Infisical:DefaultProjectId is not set.");
        var environment = Blank(target.Environment) ?? DefaultEnvironment
            ?? throw new ArgumentException(
                "The secret target names no Infisical environment and Gateway:Infisical:DefaultEnvironment is not set.");

        return new SecretLocation(project, environment, NormalizePath(target.SecretPath), target.SecretName.Trim());
    }

    public async Task WriteAsync(SecretLocation location, string value, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(location);
        ArgumentException.ThrowIfNullOrEmpty(value);

        if (!IsConfigured)
        {
            throw new SecretStoreException(
                "Infisical is not configured (Gateway:Infisical:SiteUrl, ClientId and ClientSecret).");
        }

        var client = CreateClient();
        var token = await GetAccessTokenAsync(client, cancellationToken).ConfigureAwait(false);

        var existing = await ReadAsync(client, token, location, cancellationToken).ConfigureAwait(false);
        var body = new SecretWriteBody(location.ProjectId, location.Environment, location.SecretPath, value, "shared");
        using (var request = new HttpRequestMessage(existing.Found ? HttpMethod.Patch : HttpMethod.Post, SecretUri(location.SecretName)))
        {
            request.Headers.Authorization = new("Bearer", token);
            request.Content = JsonContent.Create(body, options: Json);
            using var response = await SendAsync(client, request, "write", location, cancellationToken).ConfigureAwait(false);
            await EnsureSuccessAsync(response, existing.Found ? "update" : "create", location, cancellationToken).ConfigureAwait(false);
        }

        // Read back: a 200 from the write is not proof the folder, environment and project we
        // meant are the ones that changed, and callers would otherwise find out at their next restart.
        var stored = await ReadAsync(client, token, location, cancellationToken).ConfigureAwait(false);
        if (!stored.Found || stored.Value is null || !FixedTimeEquals(stored.Value, value))
        {
            throw new SecretStoreException(
                $"Infisical accepted the write to {location} but reading it back returned a different value.");
        }

        _logger.LogInformation(
            "Wrote a rotated API key to Infisical at {SecretLocation} ({Action}).",
            location.ToString(),
            existing.Found ? "updated" : "created");
    }

    private HttpClient CreateClient()
    {
        var client = _httpClients.CreateClient(HttpClientName);
        client.BaseAddress ??= new Uri(SiteUrl! + "/");
        client.Timeout = TimeSpan.FromSeconds(Math.Clamp(_options.TimeoutSeconds, 1, 120));
        return client;
    }

    private async Task<(bool Found, string? Value)> ReadAsync(
        HttpClient client,
        string token,
        SecretLocation location,
        CancellationToken cancellationToken)
    {
        var query = $"?workspaceId={Uri.EscapeDataString(location.ProjectId)}"
            + $"&environment={Uri.EscapeDataString(location.Environment)}"
            + $"&secretPath={Uri.EscapeDataString(location.SecretPath)}"
            + "&type=shared&include_imports=false";
        using var request = new HttpRequestMessage(HttpMethod.Get, SecretUri(location.SecretName) + query);
        request.Headers.Authorization = new("Bearer", token);
        using var response = await SendAsync(client, request, "read", location, cancellationToken).ConfigureAwait(false);

        if (response.StatusCode == HttpStatusCode.NotFound)
        {
            return (false, null);
        }

        await EnsureSuccessAsync(response, "read", location, cancellationToken).ConfigureAwait(false);
        var payload = await response.Content
            .ReadFromJsonAsync<SecretReadResponse>(Json, cancellationToken)
            .ConfigureAwait(false);
        return (true, payload?.Secret?.SecretValue);
    }

    private async Task<string> GetAccessTokenAsync(HttpClient client, CancellationToken cancellationToken)
    {
        await _tokenLock.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            if (_accessToken is not null && _time.GetUtcNow() < _accessTokenExpiresAt - TokenRefreshMargin)
            {
                return _accessToken;
            }

            using var request = new HttpRequestMessage(HttpMethod.Post, "api/v1/auth/universal-auth/login")
            {
                Content = JsonContent.Create(new LoginBody(_options.ClientId!, _options.ClientSecret!), options: Json),
            };
            using var response = await SendAsync(client, request, "sign in", location: null, cancellationToken).ConfigureAwait(false);
            if (!response.IsSuccessStatusCode)
            {
                throw new SecretStoreException(
                    $"Infisical refused the machine identity sign-in (HTTP {(int)response.StatusCode}). "
                    + "Check Gateway:Infisical:ClientId and ClientSecret.",
                    (int)response.StatusCode);
            }

            var login = await response.Content
                .ReadFromJsonAsync<LoginResponse>(Json, cancellationToken)
                .ConfigureAwait(false);
            if (string.IsNullOrEmpty(login?.AccessToken))
            {
                throw new SecretStoreException("Infisical sign-in answered without an access token.");
            }

            _accessToken = login.AccessToken;
            _accessTokenExpiresAt = _time.GetUtcNow().AddSeconds(Math.Max(login.ExpiresIn, 60));
            return _accessToken;
        }
        finally
        {
            _tokenLock.Release();
        }
    }

    private static async Task<HttpResponseMessage> SendAsync(
        HttpClient client,
        HttpRequestMessage request,
        string action,
        SecretLocation? location,
        CancellationToken cancellationToken)
    {
        try
        {
            return await client.SendAsync(request, cancellationToken).ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException && !cancellationToken.IsCancellationRequested)
        {
            var where = location is null ? string.Empty : $" for {location}";
            throw new SecretStoreException(
                $"Could not reach Infisical to {action}{where}: {ex.Message}",
                inner: ex);
        }
    }

    private static async Task EnsureSuccessAsync(
        HttpResponseMessage response,
        string action,
        SecretLocation location,
        CancellationToken cancellationToken)
    {
        if (response.IsSuccessStatusCode)
        {
            return;
        }

        // Infisical's error bodies carry a message and never echo the submitted value, but cap the
        // length anyway: this text ends up in the console and the audit trail.
        var detail = await ReadErrorMessageAsync(response, cancellationToken).ConfigureAwait(false);
        var hint = response.StatusCode is HttpStatusCode.Forbidden or HttpStatusCode.Unauthorized
            ? " The machine identity may lack access to this project, environment or folder."
            : string.Empty;
        throw new SecretStoreException(
            $"Infisical refused to {action} {location} (HTTP {(int)response.StatusCode}){(detail is null ? "" : ": " + detail)}.{hint}",
            (int)response.StatusCode);
    }

    private static async Task<string?> ReadErrorMessageAsync(HttpResponseMessage response, CancellationToken cancellationToken)
    {
        try
        {
            var text = await response.Content.ReadAsStringAsync(cancellationToken).ConfigureAwait(false);
            if (string.IsNullOrWhiteSpace(text))
            {
                return null;
            }

            using var document = JsonDocument.Parse(text);
            if (document.RootElement.ValueKind == JsonValueKind.Object &&
                document.RootElement.TryGetProperty("message", out var message) &&
                message.ValueKind == JsonValueKind.String)
            {
                var value = message.GetString();
                return value is { Length: > 200 } ? value[..200] : value;
            }
        }
        catch (JsonException)
        {
        }

        return null;
    }

    private static string SecretUri(string secretName) => "api/v3/secrets/raw/" + Uri.EscapeDataString(secretName);

    public static string NormalizePath(string? path)
    {
        var trimmed = (path ?? string.Empty).Trim();
        if (trimmed.Length == 0 || trimmed == "/")
        {
            return "/";
        }

        trimmed = "/" + trimmed.Trim('/');
        return trimmed;
    }

    private static bool FixedTimeEquals(string left, string right) =>
        CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(left), Encoding.UTF8.GetBytes(right));

    private static string? Blank(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();

    private sealed record LoginBody(string ClientId, string ClientSecret);

    private sealed record LoginResponse(string? AccessToken, long ExpiresIn);

    private sealed record SecretWriteBody(
        string WorkspaceId,
        string Environment,
        string SecretPath,
        string SecretValue,
        string Type);

    private sealed record SecretReadResponse(SecretPayload? Secret);

    private sealed record SecretPayload(string? SecretKey, string? SecretValue);
}

/// <summary>Stands in when Infisical is not configured: rotation then only hands the value back.</summary>
public sealed class NullSecretStoreWriter : ISecretStoreWriter
{
    public bool IsConfigured => false;

    public string Kind => "infisical";

    public string? SiteUrl => null;

    public string? DefaultProjectId => null;

    public string? DefaultEnvironment => null;

    public SecretLocation Resolve(ApiKeySecretTarget target) =>
        throw new ArgumentException("No secret store is configured (Gateway:Infisical).");

    public Task WriteAsync(SecretLocation location, string value, CancellationToken cancellationToken = default) =>
        throw new SecretStoreException("No secret store is configured (Gateway:Infisical).");
}
