using Pol33.Integration.Tests.Support;

namespace Pol33.Integration.Tests.Admin;

/// <summary>
/// Models and GPUs bundle delivery invariants (stop/start behaviour covered by Playwright E2E).
/// </summary>
public sealed class AdminConsoleModelStopActionTests
{
    [Fact]
    public async Task ModelsAndGpusPageChunk_IsPublishedAndLoadable()
    {
        using var factory = GatewayWebApplicationFactory.Create();
        using var client = factory.CreateClient();

        var chunk = await AdminAssetTestHelpers.GetLazyChunkAsync(client, "ModelsAndGpusPage");

        chunk.Length.Should().BeGreaterThan(500, "Models and GPUs page chunk must ship in the build output");
    }
}
