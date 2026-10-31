using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Pol33.Core.Abstractions;
using Pol33.Core.Configuration;
using Pol33.Core.Identity;
using Pol33.Core.Models;
using Pol33.Core.RateLimiting;
using Pol33.Persistence;
using Pol33.Persistence.Repositories;
using Pol33.Security.Configuration;
using Pol33.Security.Services;
using TenantRepository = Pol33.Persistence.Repositories.TenantRepository;

namespace Pol33.Security.Tests.Services;

public sealed class ApiKeyRotationServiceTests : IAsyncDisposable
{
    private const string Pepper = "test-pepper";

    private readonly GatewayDbContext _db;
    private readonly Guid _tenantId = Guid.NewGuid();
    private readonly ApiKeyRepository _apiKeys;
    private readonly ApiKeyValidator _validator;
    private readonly AdminKeyService _adminKeys;
    private readonly ApiKeyModelGrantRepository _keyGrants;
    private readonly ProviderAccessRepository _providerAccess;
    private readonly ApiKeySecretTargetRepository _targets;
    private readonly ApiKeyLifecycleEventRepository _lifecycle;
    private readonly FakeSecretStore _store = new();
    private readonly IModelGrantService _grantService = Substitute.For<IModelGrantService>();
    private readonly IRateLimitConfigAdminService _rateLimits = Substitute.For<IRateLimitConfigAdminService>();
    private RateLimitAdminConfig _rateConfig = new() { Version = 1 };

    public ApiKeyRotationServiceTests()
    {
        _db = new GatewayDbContext(new DbContextOptionsBuilder<GatewayDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString())
            .Options);
        _db.Tenants.Add(new Persistence.Entities.TenantEntity
        {
            Id = _tenantId,
            Slug = "t1",
            Name = "Tenant",
            IsActive = true,
            CreatedAt = DateTimeOffset.UtcNow,
            UpdatedAt = DateTimeOffset.UtcNow,
        });
        _db.SaveChanges();

        _apiKeys = new ApiKeyRepository(_db);
        var securityOptions = Options.Create(new GatewaySecurityOptions { KeyPepper = Pepper });
        _validator = new ApiKeyValidator(
            _apiKeys,
            new TenantRepository(_db),
            new Microsoft.Extensions.Caching.Memory.MemoryCache(new Microsoft.Extensions.Caching.Memory.MemoryCacheOptions()),
            securityOptions);
        _lifecycle = new ApiKeyLifecycleEventRepository(_db);
        _adminKeys = new AdminKeyService(
            _apiKeys,
            _validator,
            new BillingEventRepository(_db),
            _lifecycle,
            securityOptions,
            new GatewayErrorRepository(_db));
        _keyGrants = new ApiKeyModelGrantRepository(_db);
        _providerAccess = new ProviderAccessRepository(_db);
        _targets = new ApiKeySecretTargetRepository(_db);

        _rateLimits.GetWriteAvailability().Returns(RateLimitWriteAvailability.Available);
        _rateLimits.GetCurrent().Returns(_ => _rateConfig);
        _rateLimits
            .UpdateAsync(
                Arg.Any<bool>(),
                Arg.Any<bool>(),
                Arg.Any<RateLimitTierOptions>(),
                Arg.Any<IReadOnlyDictionary<string, RateLimitTierOptions>>(),
                Arg.Any<IReadOnlyList<RateLimitRuleDefinition>?>(),
                Arg.Any<long?>(),
                Arg.Any<CancellationToken>())
            .Returns(call =>
            {
                _rateConfig = new RateLimitAdminConfig
                {
                    Rules = call.ArgAt<IReadOnlyList<RateLimitRuleDefinition>?>(4) ?? _rateConfig.Rules,
                    Version = _rateConfig.Version + 1,
                };
                return RateLimitConfigUpdateResult.Ok("saved", _rateConfig.Version);
            });
    }

    public async ValueTask DisposeAsync() => await _db.DisposeAsync();

    [Fact]
    public async Task Rotate_CreatesSuccessorWithSameSettings_PushesToStore_AndStartsGraceWindow()
    {
        var old = await CreateKeyAsync("easy-prod-main");
        await _keyGrants.ReplaceForApiKeyAsync(old.Id, [("qwen-27b", GrantEffect.Allow), ("openrouter:*", GrantEffect.Allow)]);
        await _providerAccess.SetAsync(_tenantId, old.Id, "openrouter", true);
        await _providerAccess.SetCapAsync(_tenantId, old.Id, "openrouter", 50m);
        await BindAsync(old.Id);

        var result = await CreateSut().RotateAsync(_tenantId, old.Id, new RotateApiKeyRequest { GraceHours = 6 }, actorKeyId: null);

        result.SecretStoreUpdated.Should().BeTrue();
        result.SecretLocation.Should().Be("proj-1/prod/easy/GATEWAY_API_KEY");
        result.NewKeySecret.Should().BeNull("the value went to Infisical, not back to the caller");
        result.OldKeyRevoked.Should().BeFalse();
        result.OldKeyValidUntil.Should().BeCloseTo(DateTimeOffset.UtcNow.AddHours(6), TimeSpan.FromMinutes(1));
        result.Copied.ModelGrants.Should().Be(2);
        result.Copied.ProviderSettings.Should().Be(1);

        _store.Writes.Should().ContainSingle();
        var pushed = _store.Writes[0].Value;
        (await _validator.ValidateAsync(pushed, CancellationToken.None)).ApiKeyId.Should().Be(result.NewKeyId);
        (await _validator.ValidateAsync(old.Secret, CancellationToken.None)).IsSuccess.Should().BeTrue("the old key still works during the grace window");

        var successor = await _apiKeys.GetByIdAsync(result.NewKeyId);
        successor!.Label.Should().Be("easy-prod-main");
        successor.Assignee.Should().Be("easy-team");
        successor.Role.Should().Be(ApiKeyRole.Inference);
        (await _keyGrants.ListByApiKeyAsync(result.NewKeyId)).Select(g => g.ModelPattern)
            .Should().BeEquivalentTo("qwen-27b", "openrouter:*");
        (await _providerAccess.ListByTenantAsync(_tenantId)).Should().ContainSingle(a =>
            a.ApiKeyId == result.NewKeyId && a.Provider == "openrouter" && a.IsOpen && a.MonthlyCapUsd == 50m);

        (await _apiKeys.GetByIdAsync(old.Id))!.ExpiresAt.Should().Be(result.OldKeyValidUntil);
        (await _targets.GetAsync(old.Id)).Should().BeNull();
        var moved = await _targets.GetAsync(result.NewKeyId);
        moved!.SecretName.Should().Be("GATEWAY_API_KEY");
        moved.LastPushedKeyPrefix.Should().Be(result.NewKeyPrefix);

        (await _lifecycle.ListForKeyAsync(_tenantId, old.Id)).Select(e => e.Event)
            .Should().Contain(ApiKeyLifecycleEvent.Rotated);
    }

    [Fact]
    public async Task Rotate_WithZeroGrace_RevokesOldKeyAtOnce()
    {
        var old = await CreateKeyAsync("leaked");
        await BindAsync(old.Id);

        var result = await CreateSut().RotateAsync(_tenantId, old.Id, new RotateApiKeyRequest { GraceHours = 0 }, actorKeyId: Guid.NewGuid());

        result.OldKeyRevoked.Should().BeTrue();
        (await _validator.ValidateAsync(old.Secret, CancellationToken.None)).IsSuccess.Should().BeFalse();
    }

    [Fact]
    public async Task Rotate_WhenSecretStoreFails_RemovesSuccessorAndLeavesOldKeyAlone()
    {
        var old = await CreateKeyAsync("easy-prod-main");
        await _keyGrants.ReplaceForApiKeyAsync(old.Id, [("qwen-27b", GrantEffect.Allow)]);
        await BindAsync(old.Id);
        _store.FailWith = new SecretStoreException("Infisical refused to update (HTTP 403).", 403);

        var act = () => CreateSut().RotateAsync(_tenantId, old.Id, new RotateApiKeyRequest(), actorKeyId: null);

        await act.Should().ThrowAsync<SecretStoreException>();
        var keys = await _apiKeys.ListByTenantAsync(_tenantId, includeArchived: true);
        keys.Should().ContainSingle(k => k.Id == old.Id);
        var unchanged = keys.Single();
        unchanged.ExpiresAt.Should().BeNull();
        unchanged.RevokedAt.Should().BeNull();
        (await _targets.GetAsync(old.Id)).Should().NotBeNull("the binding stays with the old key");
    }

    [Fact]
    public async Task Rotate_WithoutBinding_ReturnsNewSecretOnce()
    {
        var old = await CreateKeyAsync("manual");

        var result = await CreateSut().RotateAsync(_tenantId, old.Id, new RotateApiKeyRequest(), actorKeyId: null);

        result.SecretStoreUpdated.Should().BeFalse();
        result.NewKeySecret.Should().StartWith("sk-33pol-");
        _store.Writes.Should().BeEmpty();
        result.OldKeyValidUntil.Should().BeCloseTo(DateTimeOffset.UtcNow.AddHours(24), TimeSpan.FromMinutes(1));
    }

    [Fact]
    public async Task Rotate_SkipSecretStore_DoesNotWrite_AndKeepsBindingOnOldKey()
    {
        var old = await CreateKeyAsync("k");
        await BindAsync(old.Id);

        var result = await CreateSut().RotateAsync(_tenantId, old.Id, new RotateApiKeyRequest { SkipSecretStore = true }, null);

        result.NewKeySecret.Should().NotBeNull();
        _store.Writes.Should().BeEmpty();
    }

    [Fact]
    public async Task Rotate_WithExplicitTarget_WritesThere_AndStoresItOnSuccessor()
    {
        var old = await CreateKeyAsync("k");

        var result = await CreateSut().RotateAsync(
            _tenantId,
            old.Id,
            new RotateApiKeyRequest
            {
                SecretTarget = new ApiKeySecretTargetRequest { Environment = "staging", SecretPath = "gw/", SecretName = "KEY" },
            },
            null);

        result.SecretLocation.Should().Be("proj-1/staging/gw/KEY");
        (await _targets.GetAsync(result.NewKeyId))!.Environment.Should().Be("staging");
    }

    [Fact]
    public async Task Rotate_BoundKey_WithoutConfiguredStore_FailsBeforeCreatingAnything()
    {
        var old = await CreateKeyAsync("k");
        await BindAsync(old.Id);
        _store.Configured = false;

        var act = () => CreateSut().RotateAsync(_tenantId, old.Id, new RotateApiKeyRequest(), null);

        await act.Should().ThrowAsync<ArgumentException>().WithMessage("*not configured*");
        (await _apiKeys.ListByTenantAsync(_tenantId)).Should().ContainSingle();
    }

    [Fact]
    public async Task Rotate_RevokedKey_IsRefused()
    {
        var old = await CreateKeyAsync("k");
        await _adminKeys.RevokeAsync(_tenantId, old.Id);

        var act = () => CreateSut().RotateAsync(_tenantId, old.Id, new RotateApiKeyRequest(), null);

        (await act.Should().ThrowAsync<ApiKeyLifecycleException>()).Which.Code.Should().Be("key_not_active");
    }

    [Fact]
    public async Task Rotate_OwnKeyWithZeroGrace_IsRefused()
    {
        var old = await CreateKeyAsync("k");

        var act = () => CreateSut().RotateAsync(_tenantId, old.Id, new RotateApiKeyRequest { GraceHours = 0 }, actorKeyId: old.Id);

        (await act.Should().ThrowAsync<ApiKeyLifecycleException>()).Which.Code.Should().Be("self_action");
    }

    [Theory]
    [InlineData(-1)]
    [InlineData(10_000)]
    public async Task Rotate_GraceOutOfRange_IsRefused(double hours)
    {
        var old = await CreateKeyAsync("k");

        var act = () => CreateSut().RotateAsync(_tenantId, old.Id, new RotateApiKeyRequest { GraceHours = hours }, null);

        await act.Should().ThrowAsync<ArgumentException>();
    }

    [Fact]
    public async Task Rotate_KeepsEarlierExpiry_AndGivesSuccessorTheSameLifetime()
    {
        var old = await CreateKeyAsync("k", expiresAt: DateTimeOffset.UtcNow.AddHours(2));

        var result = await CreateSut().RotateAsync(_tenantId, old.Id, new RotateApiKeyRequest { GraceHours = 24 }, null);

        result.OldKeyValidUntil.Should().BeCloseTo(DateTimeOffset.UtcNow.AddHours(2), TimeSpan.FromMinutes(1));
        result.NewKeyExpiresAt.Should().BeCloseTo(DateTimeOffset.UtcNow.AddHours(2), TimeSpan.FromMinutes(1));
    }

    [Fact]
    public async Task Rotate_CopiesPerKeyRateLimitRules()
    {
        var old = await CreateKeyAsync("k");
        var id = old.Id.ToString();
        _rateConfig = new RateLimitAdminConfig
        {
            Version = 7,
            Rules =
            [
                new RateLimitRuleDefinition(RateLimitScopeNames.ApiKey, id, 60, 5, 2) { Tpm = 2_000_000 },
                new RateLimitRuleDefinition(RateLimitScopeNames.ApiKeyModel, id + "|qwen-27b", 30, 3, 1),
                new RateLimitRuleDefinition(RateLimitScopeNames.Model, "qwen-27b", 300, 15, 30),
            ],
        };

        var result = await CreateSut().RotateAsync(_tenantId, old.Id, new RotateApiKeyRequest(), null);

        result.Copied.RateLimitRules.Should().Be(2);
        var newId = result.NewKeyId.ToString();
        _rateConfig.Rules.Should().HaveCount(5);
        _rateConfig.Rules.Should().Contain(r => r.Scope == RateLimitScopeNames.ApiKey && r.TargetKey == newId && r.Tpm == 2_000_000);
        _rateConfig.Rules.Should().Contain(r => r.Scope == RateLimitScopeNames.ApiKeyModel && r.TargetKey == newId + "|qwen-27b");
        result.Warnings.Should().Contain(w => w.Contains("twice the per-key limit"));
    }

    [Fact]
    public async Task Rotate_WhenStoreFailsAfterRulesCopied_RemovesCopiedRules()
    {
        var old = await CreateKeyAsync("k");
        await BindAsync(old.Id);
        _rateConfig = new RateLimitAdminConfig
        {
            Version = 1,
            Rules = [new RateLimitRuleDefinition(RateLimitScopeNames.ApiKey, old.Id.ToString(), 60, 5, 2)],
        };
        _store.FailWith = new SecretStoreException("down");

        var act = () => CreateSut().RotateAsync(_tenantId, old.Id, new RotateApiKeyRequest(), null);

        await act.Should().ThrowAsync<SecretStoreException>();
        _rateConfig.Rules.Should().ContainSingle(r => r.TargetKey == old.Id.ToString());
    }

    [Fact]
    public async Task SetSecretTarget_ValidatesName()
    {
        var old = await CreateKeyAsync("k");

        var act = () => CreateSut().SetSecretTargetAsync(_tenantId, old.Id, new ApiKeySecretTargetRequest { SecretName = "has space" });

        await act.Should().ThrowAsync<ArgumentException>();
    }

    [Fact]
    public async Task SetSecretTarget_ResolvesDefaults()
    {
        var old = await CreateKeyAsync("k");

        var target = await CreateSut().SetSecretTargetAsync(
            _tenantId,
            old.Id,
            new ApiKeySecretTargetRequest { SecretPath = "/easy/", SecretName = "GATEWAY_API_KEY" });

        target.SecretPath.Should().Be("/easy");
        target.ProjectId.Should().BeNull();
        target.ResolvedProjectId.Should().Be("proj-1");
        target.ResolvedEnvironment.Should().Be("prod");
    }

    [Fact]
    public async Task OtherTenantsKey_IsForbidden()
    {
        var old = await CreateKeyAsync("k");

        var act = () => CreateSut().RotateAsync(Guid.NewGuid(), old.Id, new RotateApiKeyRequest(), null);

        await act.Should().ThrowAsync<UnauthorizedAccessException>();
    }

    [Fact]
    public void CopyRuleFor_MatchesOnlyThisKeysRules()
    {
        var oldId = Guid.NewGuid().ToString();
        var other = Guid.NewGuid().ToString();

        ApiKeyRotationService.CopyRuleFor(new RateLimitRuleDefinition("api_key", oldId.ToUpperInvariant(), 1, 1, 1), oldId, "new")!
            .TargetKey.Should().Be("new");
        ApiKeyRotationService.CopyRuleFor(new RateLimitRuleDefinition("api_key_model", oldId + "|m|x", 1, 1, 1), oldId, "new")!
            .TargetKey.Should().Be("new|m|x");
        ApiKeyRotationService.CopyRuleFor(new RateLimitRuleDefinition("api_key", other, 1, 1, 1), oldId, "new").Should().BeNull();
        ApiKeyRotationService.CopyRuleFor(new RateLimitRuleDefinition("tenant", oldId, 1, 1, 1), oldId, "new").Should().BeNull();
    }

    private ApiKeyRotationService CreateSut() =>
        new(
            _adminKeys,
            _apiKeys,
            _validator,
            _lifecycle,
            _keyGrants,
            _providerAccess,
            _targets,
            _store,
            _grantService,
            Options.Create(new InfisicalOptions { DefaultGraceHours = 24, MaxGraceHours = 720 }),
            NullLogger<ApiKeyRotationService>.Instance,
            _rateLimits);

    private Task<AdminApiKeyCreatedResponse> CreateKeyAsync(string label, DateTimeOffset? expiresAt = null) =>
        _adminKeys.CreateAsync(
            _tenantId,
            new CreateAdminApiKeyRequest
            {
                Role = ApiKeyRole.Inference,
                Label = label,
                Assignee = "easy-team",
                ExpiresAt = expiresAt,
            });

    private Task BindAsync(Guid keyId) =>
        _targets.SetAsync(new ApiKeySecretTarget(keyId, _tenantId, null, null, "/easy", "GATEWAY_API_KEY", DateTimeOffset.UtcNow));

    private sealed class FakeSecretStore : ISecretStoreWriter
    {
        public bool Configured { get; set; } = true;

        public Exception? FailWith { get; set; }

        public List<(SecretLocation Location, string Value)> Writes { get; } = [];

        public bool IsConfigured => Configured;

        public string Kind => "infisical";

        public string? SiteUrl => "https://infisical.test";

        public string? DefaultProjectId => "proj-1";

        public string? DefaultEnvironment => "prod";

        public SecretLocation Resolve(ApiKeySecretTarget target) =>
            new(target.ProjectId ?? "proj-1", target.Environment ?? "prod", target.SecretPath, target.SecretName);

        public Task WriteAsync(SecretLocation location, string value, CancellationToken cancellationToken = default)
        {
            if (FailWith is not null)
            {
                throw FailWith;
            }

            Writes.Add((location, value));
            return Task.CompletedTask;
        }
    }
}
