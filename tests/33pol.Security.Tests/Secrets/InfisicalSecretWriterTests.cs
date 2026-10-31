using System.Net;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Pol33.Core.Abstractions;
using Pol33.Core.Identity;
using Pol33.Security.Configuration;
using Pol33.Security.Secrets;

namespace Pol33.Security.Tests.Secrets;

public sealed class InfisicalSecretWriterTests
{
    private const string Value = "sk-33pol-0123456789abcdef";
    private static readonly SecretLocation Location = new("proj-1", "prod", "/easy", "GATEWAY_API_KEY");

    [Fact]
    public async Task Write_SignsIn_CreatesMissingSecret_AndReadsItBack()
    {
        var infisical = new FakeInfisical();
        var sut = CreateSut(infisical);

        await sut.WriteAsync(Location, Value);

        infisical.Requests.Select(r => $"{r.Method} {r.Path}").Should().Equal(
            "POST /api/v1/auth/universal-auth/login",
            "GET /api/v3/secrets/raw/GATEWAY_API_KEY",
            "POST /api/v3/secrets/raw/GATEWAY_API_KEY",
            "GET /api/v3/secrets/raw/GATEWAY_API_KEY");
        var write = infisical.Requests[2];
        write.Authorization.Should().Be("Bearer token-1");
        using var body = JsonDocument.Parse(write.Body!);
        body.RootElement.GetProperty("workspaceId").GetString().Should().Be("proj-1");
        body.RootElement.GetProperty("environment").GetString().Should().Be("prod");
        body.RootElement.GetProperty("secretPath").GetString().Should().Be("/easy");
        body.RootElement.GetProperty("secretValue").GetString().Should().Be(Value);
        infisical.Requests[1].Query.Should().Contain("workspaceId=proj-1").And.Contain("secretPath=%2Feasy");
    }

    [Fact]
    public async Task Write_UpdatesExistingSecret_AndReusesToken()
    {
        var infisical = new FakeInfisical { Stored = "sk-33pol-old" };
        var sut = CreateSut(infisical);

        await sut.WriteAsync(Location, Value);
        await sut.WriteAsync(Location, Value + "2");

        infisical.Requests.Count(r => r.Path.EndsWith("/login", StringComparison.Ordinal)).Should().Be(1);
        infisical.Requests.Where(r => r.Method == "PATCH").Should().HaveCount(2);
        infisical.Stored.Should().Be(Value + "2");
    }

    [Fact]
    public async Task Write_WhenReadBackDiffers_Throws()
    {
        var infisical = new FakeInfisical { IgnoreWrites = true, Stored = "something-else" };

        var act = () => CreateSut(infisical).WriteAsync(Location, Value);

        var thrown = await act.Should().ThrowAsync<SecretStoreException>();
        thrown.Which.Message.Should().Contain("reading it back").And.NotContain(Value);
    }

    [Fact]
    public async Task Write_Forbidden_ExplainsAccess_AndNeverEchoesTheValue()
    {
        var infisical = new FakeInfisical { WriteStatus = HttpStatusCode.Forbidden };

        var act = () => CreateSut(infisical).WriteAsync(Location, Value);

        var thrown = await act.Should().ThrowAsync<SecretStoreException>();
        thrown.Which.StatusCode.Should().Be(403);
        thrown.Which.Message.Should().Contain("HTTP 403").And.Contain("lack access").And.NotContain(Value);
    }

    [Fact]
    public async Task Write_BadCredentials_FailsAtSignIn()
    {
        var infisical = new FakeInfisical { LoginStatus = HttpStatusCode.Unauthorized };

        var act = () => CreateSut(infisical).WriteAsync(Location, Value);

        (await act.Should().ThrowAsync<SecretStoreException>()).Which.Message.Should().Contain("sign-in");
        infisical.Requests.Should().ContainSingle();
    }

    [Fact]
    public async Task Write_NotConfigured_Throws()
    {
        var sut = new InfisicalSecretWriter(
            new StubFactory(new FakeInfisical()),
            Options.Create(new InfisicalOptions()),
            NullLogger<InfisicalSecretWriter>.Instance);

        sut.IsConfigured.Should().BeFalse();
        await sut.Invoking(s => s.WriteAsync(Location, Value)).Should().ThrowAsync<SecretStoreException>();
    }

    [Fact]
    public void Resolve_FillsDefaults_AndNormalizesPath()
    {
        var sut = CreateSut(new FakeInfisical());

        var location = sut.Resolve(new ApiKeySecretTarget(Guid.NewGuid(), Guid.NewGuid(), null, null, "easy/", " KEY ", DateTimeOffset.UtcNow));

        location.Should().Be(new SecretLocation("proj-default", "prod", "/easy", "KEY"));
    }

    [Fact]
    public void Resolve_WithoutProjectOrDefault_Throws()
    {
        var sut = new InfisicalSecretWriter(
            new StubFactory(new FakeInfisical()),
            Options.Create(new InfisicalOptions { SiteUrl = "https://infisical.test", ClientId = "id", ClientSecret = "s" }),
            NullLogger<InfisicalSecretWriter>.Instance);

        sut.Invoking(s => s.Resolve(new ApiKeySecretTarget(Guid.NewGuid(), Guid.NewGuid(), null, "prod", "/", "K", DateTimeOffset.UtcNow)))
            .Should().Throw<ArgumentException>().WithMessage("*project*");
    }

    [Theory]
    [InlineData(null, "/")]
    [InlineData("", "/")]
    [InlineData("/", "/")]
    [InlineData("a/b/", "/a/b")]
    [InlineData("/a", "/a")]
    public void NormalizePath(string? input, string expected) =>
        InfisicalSecretWriter.NormalizePath(input).Should().Be(expected);

    private static InfisicalSecretWriter CreateSut(FakeInfisical infisical) =>
        new(
            new StubFactory(infisical),
            Options.Create(new InfisicalOptions
            {
                SiteUrl = "https://infisical.test/",
                ClientId = "client-id",
                ClientSecret = "client-secret",
                DefaultProjectId = "proj-default",
                DefaultEnvironment = "prod",
            }),
            NullLogger<InfisicalSecretWriter>.Instance);

    private sealed class StubFactory(HttpMessageHandler handler) : IHttpClientFactory
    {
        public HttpClient CreateClient(string name) => new(handler, disposeHandler: false);
    }

    private sealed record SeenRequest(string Method, string Path, string Query, string? Authorization, string? Body);

    /// <summary>Just enough of the Infisical API: login, read, create and update one secret.</summary>
    private sealed class FakeInfisical : HttpMessageHandler
    {
        public string? Stored { get; set; }

        public bool IgnoreWrites { get; init; }

        public HttpStatusCode LoginStatus { get; init; } = HttpStatusCode.OK;

        public HttpStatusCode WriteStatus { get; init; } = HttpStatusCode.OK;

        public List<SeenRequest> Requests { get; } = [];

        private int _tokens;

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var body = request.Content is null ? null : await request.Content.ReadAsStringAsync(cancellationToken);
            Requests.Add(new SeenRequest(
                request.Method.Method,
                request.RequestUri!.AbsolutePath,
                request.RequestUri.Query,
                request.Headers.Authorization?.ToString(),
                body));

            var path = request.RequestUri.AbsolutePath;
            if (path == "/api/v1/auth/universal-auth/login")
            {
                return LoginStatus != HttpStatusCode.OK
                    ? new HttpResponseMessage(LoginStatus)
                    : Json(new { accessToken = $"token-{++_tokens}", expiresIn = 7200, tokenType = "Bearer" });
            }

            if (request.Method == HttpMethod.Get)
            {
                return Stored is null
                    ? Json(new { message = "Secret not found" }, HttpStatusCode.NotFound)
                    : Json(new { secret = new { secretKey = "GATEWAY_API_KEY", secretValue = Stored } });
            }

            if (WriteStatus != HttpStatusCode.OK)
            {
                return Json(new { message = "You are not allowed to edit secrets" }, WriteStatus);
            }

            if (!IgnoreWrites)
            {
                using var document = JsonDocument.Parse(body!);
                Stored = document.RootElement.GetProperty("secretValue").GetString();
            }

            return Json(new { secret = new { secretKey = "GATEWAY_API_KEY" } });
        }

        private static HttpResponseMessage Json(object payload, HttpStatusCode status = HttpStatusCode.OK) =>
            new(status) { Content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json") };
    }
}
