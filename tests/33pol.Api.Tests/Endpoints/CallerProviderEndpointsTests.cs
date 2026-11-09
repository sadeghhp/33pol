using System.Text.Json;
using FluentAssertions;
using Pol33.Api.Endpoints;
using Pol33.Core.Abstractions;
using Pol33.Core.Providers;

namespace Pol33.Api.Tests.Endpoints;

public sealed class CallerProviderEndpointsTests
{
    [Fact]
    public void KeyData_TenantCapOnly_ReportsTheTenantsCapAndSpend()
    {
        var status = new ProviderKeySpendStatus(
            KeyCapUsd: null,
            TenantCapUsd: 220m,
            KeySpend: new ProviderSpendWindows(1m, 5m, 20m),
            TenantSpend: new ProviderSpendWindows(4m, 30m, 130m));

        var data = CallerProviderEndpoints.BuildKeyData("openrouter", status, providerOpen: true, account: null);

        data.Limit.Should().Be(220m);
        data.LimitScope.Should().Be("tenant");
        data.Usage.Should().Be(130m);
        data.UsageMonthly.Should().Be(130m);
        data.UsageWeekly.Should().Be(30m);
        data.UsageDaily.Should().Be(4m);
        data.LimitRemaining.Should().Be(90m);
        data.KeyUsageMonthly.Should().Be(20m);
        data.TenantUsageMonthly.Should().Be(130m);
        data.AccountCreditRemainingUsd.Should().BeNull();
    }

    [Fact]
    public void KeyData_KeyCapWithLessLeft_BindsOverTheTenants()
    {
        var status = new ProviderKeySpendStatus(
            KeyCapUsd: 25m,
            TenantCapUsd: 220m,
            KeySpend: new ProviderSpendWindows(1m, 5m, 20m),
            TenantSpend: new ProviderSpendWindows(4m, 30m, 130m));

        var data = CallerProviderEndpoints.BuildKeyData("openrouter", status, true, null);

        data.LimitScope.Should().Be("api_key");
        data.Limit.Should().Be(25m);
        data.LimitRemaining.Should().Be(5m);
        data.Usage.Should().Be(20m);
    }

    [Fact]
    public void KeyData_NoCap_HasNullLimitAndTheKeysOwnSpend()
    {
        var status = new ProviderKeySpendStatus(null, null, new ProviderSpendWindows(1m, 2m, 3m), new ProviderSpendWindows(9m, 9m, 9m));

        var data = CallerProviderEndpoints.BuildKeyData("openrouter", status, false, null);

        data.Limit.Should().BeNull();
        data.LimitRemaining.Should().BeNull();
        data.LimitScope.Should().BeNull();
        data.Usage.Should().Be(3m);
        data.ProviderOpen.Should().BeFalse();
    }

    [Fact]
    public void KeyData_OverspentCap_RemainingIsZeroNotNegative()
    {
        var status = new ProviderKeySpendStatus(null, 100m, ProviderSpendWindows.Zero, new ProviderSpendWindows(0m, 0m, 104m));

        CallerProviderEndpoints.BuildKeyData("openrouter", status, true, null).LimitRemaining.Should().Be(0m);
    }

    [Fact]
    public void KeyResponse_SerialisesInOpenRoutersShape()
    {
        var readAt = new DateTimeOffset(2026, 11, 9, 10, 0, 0, TimeSpan.Zero);
        var data = CallerProviderEndpoints.BuildKeyData(
            "openrouter",
            new ProviderKeySpendStatus(null, 220m, ProviderSpendWindows.Zero, new ProviderSpendWindows(1m, 2m, 3m)),
            true,
            new ProviderBalanceReading(512.5m, 1000m, 487.5m, "USD", readAt, null));

        using var doc = JsonDocument.Parse(JsonSerializer.Serialize(new CallerKeyResponse(data)));
        var root = doc.RootElement.GetProperty("data");

        foreach (var name in new[]
                 {
                     "limit", "limit_remaining", "usage", "usage_daily", "usage_weekly", "usage_monthly",
                     "provider", "provider_open", "limit_scope", "key_limit", "key_usage_monthly",
                     "tenant_limit", "tenant_usage_monthly", "account_credit_remaining_usd", "account_credit_read_at",
                 })
        {
            root.TryGetProperty(name, out _).Should().BeTrue(name);
        }

        root.GetProperty("limit").GetDecimal().Should().Be(220m);
        root.GetProperty("limit_remaining").GetDecimal().Should().Be(217m);
        root.GetProperty("account_credit_remaining_usd").GetDecimal().Should().Be(512.5m);
        root.GetProperty("account_credit_read_at").GetDateTimeOffset().Should().Be(readAt);
    }

    [Theory]
    [InlineData("https://openrouter.ai/api", "google/gemini-3.8-flash", "https://openrouter.ai/api/v1/models/google/gemini-3.8-flash/endpoints")]
    [InlineData("https://openrouter.ai/api/", "qwen/qwen3.8-27b", "https://openrouter.ai/api/v1/models/qwen/qwen3.8-27b/endpoints")]
    public void EndpointsUri_IsUnderTheBackend(string backend, string id, string expected)
    {
        CallerProviderEndpoints.TryBuildEndpointsUri(backend, id, out var uri).Should().BeTrue();
        uri.AbsoluteUri.Should().Be(expected);
    }

    [Theory]
    [InlineData("a/../../x")]
    [InlineData("a//b")]
    [InlineData("./b")]
    public void EndpointsUri_RefusesTraversal(string id)
    {
        CallerProviderEndpoints.TryBuildEndpointsUri("https://openrouter.ai/api", id, out _).Should().BeFalse();
    }

    [Fact]
    public void EndpointsUri_EscapesSegments()
    {
        CallerProviderEndpoints.TryBuildEndpointsUri("https://openrouter.ai/api", "a/b?c=1", out var uri).Should().BeTrue();
        uri.Host.Should().Be("openrouter.ai");
        uri.Query.Should().BeEmpty();
    }
}
