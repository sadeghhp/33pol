using FluentAssertions;
using Pol33.Api.Endpoints;
using Pol33.Core.Billing;

namespace Pol33.Api.Tests.Endpoints;

public sealed class RateCardPricingShapeTests
{
    [Fact]
    public void RateCard_IsWrittenPerToken_AsPlainDecimalStrings()
    {
        var pricing = ModelsEndpoints.ToOpenRouterShape(new ModelPricing
        {
            InputPricePerMillionTokens = 0.018m,
            OutputPricePerMillionTokens = 0.750000m,
            CachedInputPricePerMillionTokens = 0.0045m,
            PricePerRequest = 0.002m,
        });

        pricing.GetProperty("prompt").GetString().Should().Be("0.000000018");
        pricing.GetProperty("completion").GetString().Should().Be("0.00000075");
        pricing.GetProperty("input_cache_read").GetString().Should().Be("0.0000000045");
        pricing.GetProperty("request").GetString().Should().Be("0.002");
    }

    [Fact]
    public void NoCachedOrRequestPrice_CachedIsTheInputPrice_AndRequestIsZero()
    {
        var pricing = ModelsEndpoints.ToOpenRouterShape(new ModelPricing
        {
            InputPricePerMillionTokens = 1m,
            OutputPricePerMillionTokens = 0m,
        });

        pricing.GetProperty("prompt").GetString().Should().Be("0.000001");
        pricing.GetProperty("completion").GetString().Should().Be("0");
        pricing.GetProperty("input_cache_read").GetString().Should().Be("0.000001");
        pricing.GetProperty("request").GetString().Should().Be("0");
    }
}
