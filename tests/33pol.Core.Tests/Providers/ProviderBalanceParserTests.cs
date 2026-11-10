using System.Text.Json;
using Pol33.Core.Providers;

namespace Pol33.Core.Tests.Providers;

public sealed class ProviderBalanceParserTests
{
    [Fact]
    public void OpenRouterKey_WithALimit_ReportsWhatIsLeftOfIt()
    {
        using var doc = JsonDocument.Parse(
            """{"data":{"label":"sk-or-v1-abc","usage":12.5,"limit":50,"limit_remaining":37.5,"is_free_tier":false}}""");

        ProviderBalanceParser.TryParseOpenRouterKey(doc.RootElement, out var reading, out var hasLimit).Should().BeTrue();

        hasLimit.Should().BeTrue();
        reading.Remaining.Should().Be(37.5m);
        reading.Limit.Should().Be(50m);
        reading.Used.Should().Be(12.5m);
        reading.Currency.Should().Be("USD");
    }

    /// <summary>A key with no limit of its own spends the account's credits, read from the other endpoint.</summary>
    [Fact]
    public void OpenRouterKey_WithoutALimit_SaysSo()
    {
        using var doc = JsonDocument.Parse("""{"data":{"usage":3.2,"limit":null,"limit_remaining":null}}""");

        ProviderBalanceParser.TryParseOpenRouterKey(doc.RootElement, out var reading, out var hasLimit).Should().BeTrue();

        hasLimit.Should().BeFalse();
        reading.Remaining.Should().BeNull();
        reading.Used.Should().Be(3.2m);
    }

    [Fact]
    public void OpenRouterCredits_ReportsBoughtMinusUsed()
    {
        using var doc = JsonDocument.Parse("""{"data":{"total_credits":100,"total_usage":42.25}}""");

        ProviderBalanceParser.TryParseOpenRouterCredits(doc.RootElement, out var reading).Should().BeTrue();

        reading.Remaining.Should().Be(57.75m);
    }

    [Fact]
    public void DeepSeek_PrefersTheUsdEntry_AndReadsAmountsWrittenAsStrings()
    {
        using var doc = JsonDocument.Parse(
            """{"is_available":true,"balance_infos":[{"currency":"CNY","total_balance":"110.00"},{"currency":"USD","total_balance":"15.30"}]}""");

        ProviderBalanceParser.TryParseDeepSeek(doc.RootElement, out var reading).Should().BeTrue();

        reading.Remaining.Should().Be(15.30m);
        reading.Currency.Should().Be("USD");
    }

    [Fact]
    public void DeepSeek_WithNoUsdEntry_ReportsTheCurrencyItHas()
    {
        using var doc = JsonDocument.Parse("""{"balance_infos":[{"currency":"CNY","total_balance":"110.00"}]}""");

        ProviderBalanceParser.TryParseDeepSeek(doc.RootElement, out var reading).Should().BeTrue();

        reading.Currency.Should().Be("CNY");
    }

    [Theory]
    [InlineData("""{"error":{"message":"No auth credentials found"}}""")]
    [InlineData("""[]""")]
    [InlineData("""{"data":"nope"}""")]
    public void AnAnswerThatIsNotABalance_IsNotParsed(string json)
    {
        using var doc = JsonDocument.Parse(json);

        ProviderBalanceParser.TryParseOpenRouterKey(doc.RootElement, out _, out _).Should().BeFalse();
        ProviderBalanceParser.TryParseOpenRouterCredits(doc.RootElement, out _).Should().BeFalse();
        ProviderBalanceParser.TryParseDeepSeek(doc.RootElement, out _).Should().BeFalse();
    }

    [Fact]
    public void Deepgram_ListsTheProjectsTheKeyReaches()
    {
        using var doc = JsonDocument.Parse(
            """{"projects":[{"project_id":"p-1","name":"Main"},{"project_id":"p-2","name":"Other"},{"name":"no id"}]}""");

        ProviderBalanceParser.DeepgramProjectIds(doc.RootElement).Should().Equal("p-1", "p-2");
    }

    [Fact]
    public void Deepgram_AddsUpTheUsdBalances_AndLeavesHoursOut()
    {
        using var doc = JsonDocument.Parse(
            """{"balances":[{"balance_id":"b1","amount":150.25,"units":"usd"},{"balance_id":"b2","amount":"49.75","units":"USD"},{"balance_id":"b3","amount":10,"units":"hour"}]}""");

        ProviderBalanceParser.TryParseDeepgramBalances(doc.RootElement, out var amount).Should().BeTrue();
        amount.Should().Be(200m);
    }

    [Fact]
    public void Deepgram_WithNoUsdBalance_ReportsNone()
    {
        using var doc = JsonDocument.Parse("""{"balances":[{"amount":10,"units":"hour"}]}""");

        ProviderBalanceParser.TryParseDeepgramBalances(doc.RootElement, out _).Should().BeFalse();
    }

    [Fact]
    public void StatusStore_AFailedRead_KeepsTheLastFiguresAndSaysWhy()
    {
        var store = new ProviderStatusStore();
        var readAt = DateTimeOffset.UtcNow;
        store.SetWatched("openrouter", true);
        store.SetBalance("openrouter", new ProviderBalanceReading(20m, 50m, 30m, "USD", readAt, null));

        store.SetBalanceError("openrouter", "The provider answered HTTP 503.");

        var reading = store.GetBalance("openrouter")!;
        reading.Remaining.Should().Be(20m);
        reading.ReadAt.Should().Be(readAt);
        reading.Error.Should().Be("The provider answered HTTP 503.");
    }

    [Fact]
    public void StatusStore_AForbiddenRead_SaysTheKeyWorks_UntilAnotherFailure()
    {
        var store = new ProviderStatusStore();
        store.SetWatched("deepgram", true);

        store.SetBalanceError("deepgram", "The key works but may not read the balance (HTTP 403).", keyWorks: true);
        store.GetBalance("deepgram")!.KeyWorks.Should().BeTrue();

        store.SetBalanceError("deepgram", "The provider answered HTTP 401.");
        store.GetBalance("deepgram")!.KeyWorks.Should().BeFalse();
    }

    [Fact]
    public void StatusStore_AProviderThatLosesItsKey_IsNoLongerWatched()
    {
        var store = new ProviderStatusStore();
        store.SetWatched("openrouter", true);
        store.SetBalance("openrouter", new ProviderBalanceReading(20m, null, null, "USD", DateTimeOffset.UtcNow, null));

        store.SetWatched("openrouter", false);

        store.Watched.Should().BeEmpty();
        store.GetBalance("openrouter").Should().BeNull();
    }
}
