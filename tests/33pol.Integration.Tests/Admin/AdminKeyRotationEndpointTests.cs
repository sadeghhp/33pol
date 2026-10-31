using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pol33.Core.Abstractions;
using Pol33.Core.Identity;
using Pol33.Integration.Tests.Support;

namespace Pol33.Integration.Tests.Admin;

/// <summary>
/// Key rotation over HTTP, on a real SQLite schema so the new table's migration runs too. The
/// Infisical writer is replaced by an in-memory one.
/// </summary>
public sealed class AdminKeyRotationEndpointTests
{
    private const string AdminKey = "sk-33pol-integration-admin-key";

    [Fact]
    public async Task Rotate_BoundKey_PushesNewValue_AndBothKeysWorkDuringGrace()
    {
        var store = new RecordingSecretStore();
        await using var factory = CreateFactory(store);
        var admin = Client(factory, AdminKey);
        var (keyId, oldSecret) = await CreateInferenceKeyAsync(admin);

        var bind = await admin.PutAsJsonAsync(
            $"/admin/api/keys/{keyId}/secret-target",
            new { secretPath = "/easy", secretName = "GATEWAY_API_KEY" });
        bind.StatusCode.Should().Be(HttpStatusCode.OK, await bind.Content.ReadAsStringAsync());

        var rotate = await admin.PostAsJsonAsync($"/admin/api/keys/{keyId}/rotate", new { graceHours = 2 });
        var body = await rotate.Content.ReadAsStringAsync();
        rotate.StatusCode.Should().Be(HttpStatusCode.Created, body);

        using var json = JsonDocument.Parse(body);
        json.RootElement.GetProperty("secretStoreUpdated").GetBoolean().Should().BeTrue();
        json.RootElement.GetProperty("secretLocation").GetString().Should().Be("proj-1/prod/easy/GATEWAY_API_KEY");
        json.RootElement.GetProperty("newKeySecret").ValueKind.Should().Be(JsonValueKind.Null);
        var newKeyId = json.RootElement.GetProperty("newKeyId").GetGuid();

        store.Writes.Should().ContainSingle();
        var newSecret = store.Writes[0];
        (await Client(factory, newSecret).GetAsync("/v1/models")).StatusCode.Should().Be(HttpStatusCode.OK);
        (await Client(factory, oldSecret).GetAsync("/v1/models")).StatusCode.Should().Be(HttpStatusCode.OK);

        var target = await admin.GetAsync($"/admin/api/keys/{newKeyId}/secret-target");
        target.StatusCode.Should().Be(HttpStatusCode.OK);
        (await admin.GetAsync($"/admin/api/keys/{keyId}/secret-target")).StatusCode.Should().Be(HttpStatusCode.NoContent);
    }

    [Fact]
    public async Task Rotate_WithZeroGrace_OldKeyStopsAtOnce()
    {
        await using var factory = CreateFactory(new RecordingSecretStore());
        var admin = Client(factory, AdminKey);
        var (keyId, oldSecret) = await CreateInferenceKeyAsync(admin);

        var rotate = await admin.PostAsJsonAsync($"/admin/api/keys/{keyId}/rotate", new { graceHours = 0 });
        var body = await rotate.Content.ReadAsStringAsync();
        rotate.StatusCode.Should().Be(HttpStatusCode.Created, body);

        using var json = JsonDocument.Parse(body);
        json.RootElement.GetProperty("oldKeyRevoked").GetBoolean().Should().BeTrue();
        var newSecret = json.RootElement.GetProperty("newKeySecret").GetString();
        newSecret.Should().StartWith("sk-33pol-", "an unbound key gets its new value back");

        (await Client(factory, oldSecret).GetAsync("/v1/models")).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        (await Client(factory, newSecret!).GetAsync("/v1/models")).StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task Rotate_WhenStoreFails_Returns502_AndChangesNothing()
    {
        var store = new RecordingSecretStore { Fail = true };
        await using var factory = CreateFactory(store);
        var admin = Client(factory, AdminKey);
        var (keyId, oldSecret) = await CreateInferenceKeyAsync(admin);
        (await admin.PutAsJsonAsync($"/admin/api/keys/{keyId}/secret-target", new { secretName = "K" }))
            .EnsureSuccessStatusCode();
        var before = await CountKeysAsync(admin);

        var rotate = await admin.PostAsJsonAsync($"/admin/api/keys/{keyId}/rotate", new { });

        var body = await rotate.Content.ReadAsStringAsync();
        rotate.StatusCode.Should().Be(HttpStatusCode.BadGateway, body);
        body.Should().Contain("Nothing was changed");
        (await CountKeysAsync(admin)).Should().Be(before);
        (await Client(factory, oldSecret).GetAsync("/v1/models")).StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task Rotate_UnknownKey_Returns404()
    {
        await using var factory = CreateFactory(new RecordingSecretStore());
        var admin = Client(factory, AdminKey);

        var rotate = await admin.PostAsJsonAsync($"/admin/api/keys/{Guid.NewGuid()}/rotate", new { });

        rotate.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task Rotate_WithoutAuth_Returns401()
    {
        await using var factory = CreateFactory(new RecordingSecretStore());

        var rotate = await factory.CreateClient().PostAsJsonAsync($"/admin/api/keys/{Guid.NewGuid()}/rotate", new { });

        rotate.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    [Fact]
    public async Task SecretStoreStatus_ReportsConfiguration()
    {
        await using var factory = CreateFactory(new RecordingSecretStore());
        var admin = Client(factory, AdminKey);

        var response = await admin.GetAsync("/admin/api/secret-store");

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        json.RootElement.GetProperty("configured").GetBoolean().Should().BeTrue();
        json.RootElement.GetProperty("defaultProjectId").GetString().Should().Be("proj-1");
        json.RootElement.GetProperty("defaultGraceHours").GetDouble().Should().Be(24);
    }

    private static WebApplicationFactory<Program> CreateFactory(RecordingSecretStore store) =>
        GatewayWebApplicationFactory.CreateWithSqliteDatabase(AdminKey)
            .WithWebHostBuilder(builder => builder.ConfigureServices(services =>
            {
                services.RemoveAll<ISecretStoreWriter>();
                services.AddSingleton<ISecretStoreWriter>(store);
            }));

    private static HttpClient Client(WebApplicationFactory<Program> factory, string apiKey)
    {
        var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", apiKey);
        return client;
    }

    private static async Task<(Guid Id, string Secret)> CreateInferenceKeyAsync(HttpClient admin)
    {
        var created = await admin.PostAsJsonAsync("/admin/api/keys", new { role = "Inference", label = "easy-prod-main" });
        var body = await created.Content.ReadAsStringAsync();
        created.StatusCode.Should().Be(HttpStatusCode.Created, body);
        using var json = JsonDocument.Parse(body);
        return (json.RootElement.GetProperty("id").GetGuid(), json.RootElement.GetProperty("secret").GetString()!);
    }

    private static async Task<int> CountKeysAsync(HttpClient admin)
    {
        using var json = JsonDocument.Parse(await admin.GetStringAsync("/admin/api/keys?includeArchived=true"));
        return json.RootElement.GetArrayLength();
    }

    private sealed class RecordingSecretStore : ISecretStoreWriter
    {
        public bool Fail { get; init; }

        public List<string> Writes { get; } = [];

        public bool IsConfigured => true;

        public string Kind => "infisical";

        public string? SiteUrl => "https://infisical.test";

        public string? DefaultProjectId => "proj-1";

        public string? DefaultEnvironment => "prod";

        public SecretLocation Resolve(ApiKeySecretTarget target) =>
            new(target.ProjectId ?? "proj-1", target.Environment ?? "prod", target.SecretPath, target.SecretName);

        public Task WriteAsync(SecretLocation location, string value, CancellationToken cancellationToken = default)
        {
            if (Fail)
            {
                throw new SecretStoreException("Infisical refused to update (HTTP 403).", 403);
            }

            Writes.Add(value);
            return Task.CompletedTask;
        }
    }
}
