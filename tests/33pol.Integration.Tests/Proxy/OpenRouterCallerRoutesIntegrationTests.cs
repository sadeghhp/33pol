using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using Pol33.Integration.Tests.Support;

namespace Pol33.Integration.Tests.Proxy;

/// <summary>
/// The routes easy-agent-api uses to send its OpenRouter traffic through the gateway: the
/// <c>/openrouter</c> prefix, the <c>models</c> fallback list, the Decisions API, <c>GET /v1/key</c>
/// and the per-model endpoint list.
/// </summary>
public sealed class OpenRouterCallerRoutesIntegrationTests
{
    private const string AdminKey = "sk-33pol-openrouter-routes-admin";
    private const string PaidModel = "qwen/paid-mock";
    private const string FallbackModel = "qwen/paid-fallback";
    private const string UngrantedModel = "qwen/paid-ungranted";
    private const string SelfHostedModel = "local-mock";

    [Fact]
    public async Task PrefixedRoute_ServesOpenRouterModels_AndRefusesOthers()
    {
        var (factory, upstream, caller, _) = await ArrangeAsync();
        await using var lifetime = factory;

        var served = await ChatAsync(caller, "/openrouter/v1/chat/completions", PaidModel);
        served.Status.Should().Be(HttpStatusCode.OK);
        upstream.LastRequest!.RequestUri!.AbsolutePath.Should().Be("/v1/chat/completions");

        (await ChatAsync(caller, "/openrouter/v1/chat/completions", SelfHostedModel))
            .Should().Be((HttpStatusCode.BadRequest, "model_not_on_provider_route"));

        // The unprefixed route is unchanged: every provider, as before.
        (await ChatAsync(caller, "/v1/chat/completions", SelfHostedModel)).Status.Should().Be(HttpStatusCode.OK);
        (await ChatAsync(caller, "/v1/chat/completions", PaidModel)).Status.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task PrefixedRoute_IsNoWayIntoTheAdminApi()
    {
        var (factory, _, _, admin) = await ArrangeAsync();
        await using var lifetime = factory;

        (await admin.GetAsync("/openrouter/admin/api/keys")).StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task FallbackList_EveryIdIsGrantChecked_AndForwarded()
    {
        var (factory, upstream, caller, _) = await ArrangeAsync();
        await using var lifetime = factory;

        (await ChatAsync(caller, "/openrouter/v1/chat/completions", PaidModel, models: new[] { PaidModel, UngrantedModel }))
            .Should().Be((HttpStatusCode.Forbidden, "fallback_model_not_allowed"));
        (await ChatAsync(caller, "/openrouter/v1/chat/completions", PaidModel, models: new[] { "vendor/not-registered" }))
            .Should().Be((HttpStatusCode.Forbidden, "fallback_model_not_allowed"));
        (await ChatAsync(caller, "/v1/chat/completions", PaidModel, models: new[] { FallbackModel, SelfHostedModel }))
            .Should().Be((HttpStatusCode.Forbidden, "fallback_model_not_allowed"));
        (await ChatAsync(caller, "/v1/chat/completions", PaidModel, models: "not-a-list"))
            .Should().Be((HttpStatusCode.BadRequest, "invalid_json"));
        upstream.LastRequest.Should().BeNull("no refused request reaches the provider");

        var served = await ChatAsync(caller, "/openrouter/v1/chat/completions", PaidModel, models: new[] { PaidModel, FallbackModel });
        served.Status.Should().Be(HttpStatusCode.OK);
        using var forwarded = JsonDocument.Parse(upstream.LastRequestBody!);
        forwarded.RootElement.GetProperty("models").EnumerateArray().Select(e => e.GetString())
            .Should().Equal(PaidModel, FallbackModel);
        forwarded.RootElement.GetProperty("provider").GetProperty("order")[0].GetString().Should().Be("google-ai-studio");
    }

    [Fact]
    public async Task FallbackList_RefusalNamesTheModelAndReason()
    {
        var (factory, _, caller, _) = await ArrangeAsync();
        await using var lifetime = factory;

        using var body = ChatBody(PaidModel, new[] { UngrantedModel });
        var response = await caller.PostAsync("/v1/chat/completions", body);

        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        var details = doc.RootElement.GetProperty("error").GetProperty("details");
        details.GetProperty("model").GetString().Should().Be(UngrantedModel);
        details.GetProperty("reason").GetString().Should().Be("model_not_on_key_list");
    }

    [Fact]
    public async Task Decisions_IsForwardedToAlphaDecisions_ForOpenRouterModelsOnly()
    {
        var (factory, upstream, caller, _) = await ArrangeAsync();
        await using var lifetime = factory;

        foreach (var path in new[] { "/openrouter/alpha/decisions", "/alpha/decisions", "/v1/alpha/decisions" })
        {
            using var body = new StringContent(
                $$$"""{"model":"{{{PaidModel}}}","state":{},"questions":[{"id":"q1"}],"provider":{"data_collection":"deny","zdr":true}}""",
                Encoding.UTF8,
                "application/json");
            var response = await caller.PostAsync(path, body);

            response.StatusCode.Should().Be(HttpStatusCode.OK, path);
            upstream.LastRequest!.RequestUri!.AbsolutePath.Should().Be("/alpha/decisions", path);
            upstream.LastRequestBody.Should().Contain("\"zdr\":true");
        }

        using var selfHosted = new StringContent($$"""{"model":"{{SelfHostedModel}}"}""", Encoding.UTF8, "application/json");
        var refused = await caller.PostAsync("/alpha/decisions", selfHosted);
        refused.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        refused.Headers.GetValues("X-33pol-Error-Code").Single().Should().Be("model_not_on_provider_route");
    }

    [Fact]
    public async Task Decisions_WithoutAKey_IsRefused()
    {
        var (factory, _, _, _) = await ArrangeAsync();
        await using var lifetime = factory;
        var anonymous = factory.CreateClient();

        using var body = new StringContent($$"""{"model":"{{PaidModel}}"}""", Encoding.UTF8, "application/json");
        (await anonymous.PostAsync("/openrouter/alpha/decisions", body)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    [Fact]
    public async Task PrefixedModelList_HoldsOpenRouterModelsOnly()
    {
        var (factory, _, caller, _) = await ArrangeAsync();
        await using var lifetime = factory;

        (await ListModelIdsAsync(caller, "/openrouter/v1/models")).Should().BeEquivalentTo([PaidModel, FallbackModel]);
        (await ListModelIdsAsync(caller, "/v1/models")).Should().Contain([SelfHostedModel, PaidModel, FallbackModel]);
    }

    [Fact]
    public async Task PrefixedModelList_CarriesOpenRoutersPricing_Unchanged_AndNeverAZero()
    {
        var (factory, upstream, caller, _) = await ArrangeAsync();
        await using var lifetime = factory;
        upstream.ModelCatalogBody = $$$"""
            {"data":[
              {"id":"{{{PaidModel}}}","pricing":{"prompt":"0.00000075","completion":"0.00000375","input_cache_read":"0.000000075","discount":0.5}},
              {"id":"{{{FallbackModel}}}","name":"listed without a price"},
              {"id":"{{{UngrantedModel}}}","pricing":{"prompt":"0.000001","completion":"0.000002"}}
            ]}
            """;

        var response = await caller.GetAsync("/openrouter/v1/models");

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        upstream.LastRequest!.Method.Should().Be(HttpMethod.Get);
        upstream.LastRequest.RequestUri!.AbsolutePath.Should().Be("/v1/models");
        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        var byId = doc.RootElement.GetProperty("data").EnumerateArray()
            .ToDictionary(e => e.GetProperty("id").GetString()!);
        byId.Keys.Should().BeEquivalentTo([PaidModel, FallbackModel], "only the key's granted models are listed");

        var pricing = byId[PaidModel].GetProperty("pricing");
        pricing.GetProperty("prompt").GetString().Should().Be("0.00000075");
        pricing.GetProperty("completion").GetString().Should().Be("0.00000375");
        pricing.GetProperty("input_cache_read").GetString().Should().Be("0.000000075");
        pricing.GetProperty("discount").GetDouble().Should().Be(0.5);
        byId[FallbackModel].TryGetProperty("pricing", out _).Should().BeFalse("a missing price is omitted, not zero");

        // Read once, then served from the cache.
        upstream.Reset();
        (await caller.GetAsync("/openrouter/v1/models")).StatusCode.Should().Be(HttpStatusCode.OK);
        upstream.SendCount.Should().Be(0);

        // The unprefixed list is unchanged: no pricing.
        using var plain = JsonDocument.Parse(await caller.GetStringAsync("/v1/models"));
        plain.RootElement.GetProperty("data").EnumerateArray()
            .Where(e => e.TryGetProperty("pricing", out _))
            .Should().BeEmpty();
    }

    [Fact]
    public async Task Key_AnswersInOpenRoutersShape()
    {
        var (factory, _, caller, _) = await ArrangeAsync();
        await using var lifetime = factory;

        foreach (var path in new[] { "/openrouter/v1/key", "/v1/key", "/v1/key?provider=openrouter" })
        {
            var response = await caller.GetAsync(path);
            response.StatusCode.Should().Be(HttpStatusCode.OK, path);
            using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
            var data = doc.RootElement.GetProperty("data");
            data.GetProperty("provider").GetString().Should().Be("openrouter");
            data.GetProperty("provider_open").GetBoolean().Should().BeTrue();
            data.TryGetProperty("limit", out _).Should().BeTrue();
            data.TryGetProperty("limit_remaining", out _).Should().BeTrue();
            data.GetProperty("usage").ValueKind.Should().Be(JsonValueKind.Number);
            data.GetProperty("usage_daily").ValueKind.Should().Be(JsonValueKind.Number);
            data.GetProperty("usage_weekly").ValueKind.Should().Be(JsonValueKind.Number);
            data.GetProperty("usage_monthly").ValueKind.Should().Be(JsonValueKind.Number);
            data.TryGetProperty("account_credit_remaining_usd", out _).Should().BeTrue();
        }

        (await caller.GetAsync("/v1/key?provider=self-hosted")).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await factory.CreateClient().GetAsync("/openrouter/v1/key")).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    [Fact]
    public async Task ModelEndpoints_AreReadFromTheBackend_ForGrantedModels()
    {
        var (factory, upstream, caller, _) = await ArrangeAsync();
        await using var lifetime = factory;

        var response = await caller.GetAsync($"/openrouter/v1/models/{PaidModel}/endpoints");

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        upstream.LastRequest!.Method.Should().Be(HttpMethod.Get);
        upstream.LastRequest.RequestUri!.AbsolutePath.Should().Be($"/v1/models/{PaidModel}/endpoints");
        upstream.LastRequest.Headers.Authorization?.Parameter.Should().NotBe(caller.DefaultRequestHeaders.Authorization!.Parameter);
        (await response.Content.ReadAsStringAsync()).Should().Contain("upstream-1", "the body is passed through");

        (await caller.GetAsync($"/openrouter/v1/models/{UngrantedModel}/endpoints")).StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await caller.GetAsync("/openrouter/v1/models/vendor/nothing/endpoints")).StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task UnprefixedModelList_CarriesTheGatewaysOwnPrice_ForNonOpenRouterModels()
    {
        const string PricedSelfHosted = "easy-qwen-priced";
        const string UnpricedSelfHosted = "easy-qwen-unpriced";
        var (factory, _, caller, admin) = await ArrangeAsync(PricedSelfHosted, UnpricedSelfHosted);
        await using var lifetime = factory;

        (await admin.PatchAsJsonAsync($"/admin/api/models/{PricedSelfHosted}", new
        {
            model = new { id = PricedSelfHosted, url = "http://127.0.0.1:18080", maxContextLength = 8192 },
            pricing = new { inputPricePerMillionTokens = 0.018m, outputPricePerMillionTokens = 0.75m },
        })).EnsureSuccessStatusCode();
        (await admin.PatchAsJsonAsync($"/admin/api/models/{Uri.EscapeDataString(PaidModel)}", new
        {
            model = new { id = PaidModel, url = "http://127.0.0.1:18080", maxContextLength = 8192, provider = "openrouter" },
            pricing = new { inputPricePerMillionTokens = 9m, outputPricePerMillionTokens = 9m },
        })).EnsureSuccessStatusCode();

        using var doc = JsonDocument.Parse(await caller.GetStringAsync("/v1/models"));
        var byId = doc.RootElement.GetProperty("data").EnumerateArray()
            .ToDictionary(e => e.GetProperty("id").GetString()!);

        var pricing = byId[PricedSelfHosted].GetProperty("pricing");
        pricing.GetProperty("prompt").GetString().Should().Be("0.000000018");
        pricing.GetProperty("completion").GetString().Should().Be("0.00000075");
        pricing.GetProperty("input_cache_read").GetString().Should().Be("0.000000018", "a card without a cached price bills cached tokens as input");
        pricing.GetProperty("request").GetString().Should().Be("0");
        byId[UnpricedSelfHosted].TryGetProperty("pricing", out _).Should().BeFalse("a missing price is omitted, not zero");
        byId[PaidModel].TryGetProperty("pricing", out _).Should().BeFalse("OpenRouter models are priced on /openrouter/v1/models");
    }

    private static async Task<(WebApplicationFactory<Program> Factory, MockUpstreamHandler Upstream, HttpClient Caller, HttpClient Admin)> ArrangeAsync(
        params string[] extraSelfHostedModels)
    {
        var upstream = new MockUpstreamHandler();
        var configPath = IntegrationModelsConfig.WriteStandardModelsConfig();
        var factory = GatewayWebApplicationFactory.CreateWithInMemoryDatabase(
            AdminKey,
            upstreamHandler: upstream,
            configureSettings: settings => IntegrationModelsConfig.ApplyStandardModelsSettings(settings, configPath));
        await GatewayWebApplicationFactory.EnsureAuthReadyAsync(factory);

        var admin = CreateClient(factory, AdminKey);
        foreach (var id in new[] { PaidModel, FallbackModel, UngrantedModel })
        {
            var registered = await admin.PostAsJsonAsync("/admin/api/models", new
            {
                model = new { id, url = "http://127.0.0.1:18080", maxContextLength = 8192, provider = "openrouter" },
            });
            registered.StatusCode.Should().Be(HttpStatusCode.OK, await registered.Content.ReadAsStringAsync());
        }

        foreach (var id in extraSelfHostedModels)
        {
            var registered = await admin.PostAsJsonAsync("/admin/api/models", new
            {
                model = new { id, url = "http://127.0.0.1:18080", maxContextLength = 8192 },
            });
            registered.StatusCode.Should().Be(HttpStatusCode.OK, await registered.Content.ReadAsStringAsync());
        }

        var created = await admin.PostAsJsonAsync("/admin/api/keys", new { role = "Inference" });
        created.EnsureSuccessStatusCode();
        using var key = JsonDocument.Parse(await created.Content.ReadAsStringAsync());
        var keyId = key.RootElement.GetProperty("id").GetGuid();
        var secret = key.RootElement.GetProperty("secret").GetString()!;

        (await admin.PutAsJsonAsync(
            $"/admin/api/keys/{keyId}/model-grants",
            new { modelIds = new[] { SelfHostedModel, PaidModel, FallbackModel }.Concat(extraSelfHostedModels).ToArray() })).EnsureSuccessStatusCode();
        (await admin.PutAsJsonAsync("/admin/api/tenant/provider-access/openrouter", new { open = true })).EnsureSuccessStatusCode();
        (await admin.PutAsJsonAsync($"/admin/api/keys/{keyId}/provider-access/openrouter", new { open = true })).EnsureSuccessStatusCode();

        var caller = CreateClient(factory, secret);
        upstream.Reset();
        return (factory, upstream, caller, admin);
    }

    private static StringContent ChatBody(string model, object? models)
    {
        var body = new Dictionary<string, object?>
        {
            ["model"] = model,
            ["stream"] = false,
            ["provider"] = new { order = new[] { "google-ai-studio" }, allow_fallbacks = false },
        };
        if (models is not null)
        {
            body["models"] = models;
        }

        return new StringContent(JsonSerializer.Serialize(body), Encoding.UTF8, "application/json");
    }

    private static async Task<(HttpStatusCode Status, string? Code)> ChatAsync(
        HttpClient caller,
        string path,
        string model,
        object? models = null)
    {
        using var body = ChatBody(model, models);
        var response = await caller.PostAsync(path, body);
        var code = response.Headers.TryGetValues("X-33pol-Error-Code", out var values) ? values.Single() : null;
        return (response.StatusCode, code);
    }

    private static async Task<List<string?>> ListModelIdsAsync(HttpClient caller, string path)
    {
        using var doc = JsonDocument.Parse(await caller.GetStringAsync(path));
        return doc.RootElement.GetProperty("data").EnumerateArray().Select(e => e.GetProperty("id").GetString()).ToList();
    }

    private static HttpClient CreateClient(WebApplicationFactory<Program> factory, string apiKey)
    {
        var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", apiKey);
        return client;
    }
}
