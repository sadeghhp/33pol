using Pol33.Core.Abstractions;
using Pol33.Core.Configuration;
using Pol33.Core.RateLimiting;
using Pol33.Policy.RateLimiting;

namespace Pol33.Policy.Tests.RateLimiting;

/// <summary>
/// Which rules apply to a request, in which order, and what happens when several sources could name
/// a tier for the same caller.
/// </summary>
public sealed class RateLimitPlanResolverTests
{
    private static readonly RateLimitSubject Acme =
        new("acme", null, "pro", "key-1", "acme");

    /// <summary>
    /// The shape a real authenticated request has: the id is a GUID, the slug is what an operator
    /// calls the customer, and the partition key is the id.
    /// </summary>
    private static readonly RateLimitSubject TenantSubject = new(
        "11111111-1111-1111-1111-111111111111",
        "acme",
        PlanSlug: null,
        ApiKeyId: null,
        "11111111-1111-1111-1111-111111111111");

    [Fact]
    public void Resolve_WithNothingConfigured_ProducesTheTenantRuleAlone()
    {
        var plan = Create(new RateLimitsConfigSection { Default = new RateLimitPolicy(60, 10, 5) })
            .Resolve(Acme, modelId: "gpt-4");

        plan.Rules.Should().ContainSingle();
        plan.Rules[0].Scope.Should().Be(RateLimitScope.Tenant);
        plan.Rules[0].PartitionKey.Should().Be(RateLimitKeys.Tenant("acme"));
        plan.ModelRules.Length.Should().Be(0);
    }

    /// <summary>
    /// The scopes compose: every one that is configured produces a rule, and they are ordered with
    /// the model-independent ones first so the first stage can be evaluated before the body is read.
    /// </summary>
    [Fact]
    public void Resolve_WithEveryScopeConfigured_ProducesAllSixInStageOrder()
    {
        var resolver = Create(new RateLimitsConfigSection
        {
            Default = new RateLimitPolicy(60, 10, 5),
            Global = new RateLimitPolicy(10_000, 0, 0),
            ApiKeys = Map(("key-1", new RateLimitPolicy(30, 0, 0))),
            Models = Map(("gpt-4", new RateLimitPolicy(500, 0, 0))),
            TenantModels = Map(("acme|gpt-4", new RateLimitPolicy(20, 0, 0))),
            ApiKeyModels = Map(("key-1|gpt-4", new RateLimitPolicy(10, 0, 0))),
        });

        var plan = resolver.Resolve(Acme, modelId: "gpt-4");

        plan.Rules.Select(r => r.Scope).Should().Equal(
            RateLimitScope.Global,
            RateLimitScope.Tenant,
            RateLimitScope.ApiKey,
            RateLimitScope.Model,
            RateLimitScope.TenantModel,
            RateLimitScope.ApiKeyModel);

        plan.IdentityRules.Length.Should().Be(3, "the first three need nothing from the body");
        plan.ModelRules.Length.Should().Be(3);
    }

    /// <summary>
    /// Every scope namespaces its own bucket key. Without that, a tenant whose id happened to equal
    /// a model id would share that model's bucket.
    /// </summary>
    [Fact]
    public void Resolve_KeysAreNamespacedPerScope()
    {
        var resolver = Create(new RateLimitsConfigSection
        {
            Default = new RateLimitPolicy(60, 10, 5),
            Models = Map(("acme", new RateLimitPolicy(500, 0, 0))),
        });

        // A tenant called "acme" and a model called "acme".
        var plan = resolver.Resolve(new RateLimitSubject("acme", null, null, null, "acme"), modelId: "acme");

        plan.Rules.Select(r => r.PartitionKey).Should().OnlyHaveUniqueItems();
    }

    /// <summary>
    /// Precedence exists in exactly one place: the tenant scope, where an override beats the plan,
    /// which beats the default.
    /// </summary>
    [Theory]
    [InlineData("acme", "pro", 5)]     // per-tenant override
    [InlineData("other", "pro", 50)]   // plan tier
    [InlineData("other", "free", 60)]  // default
    public void Resolve_TenantScope_AppliesOverrideThenPlanThenDefault(
        string tenantId,
        string planSlug,
        int expectedRpm)
    {
        var resolver = Create(new RateLimitsConfigSection
        {
            Default = new RateLimitPolicy(60, 0, 0),
            Plans = Map(("pro", new RateLimitPolicy(50, 0, 0))),
            TenantOverrides = Map(("acme", new RateLimitPolicy(5, 0, 0))),
        });

        var plan = resolver.Resolve(new RateLimitSubject(tenantId, null, planSlug, null, tenantId), modelId: null);

        plan.Rules.Single(r => r.Scope == RateLimitScope.Tenant).Policy.Rpm.Should().Be(expectedRpm);
    }

    /// <summary>
    /// A resolved plan is reused, so the hot path is a lookup rather than a rebuild — and an admin
    /// edit, which bumps the config version, invalidates it immediately rather than after a TTL.
    /// </summary>
    [Fact]
    public void Resolve_SameSubjectAndVersion_ReturnsTheCachedPlan()
    {
        var provider = new MutableConfigProvider(new GatewayConfigSnapshot
        {
            Version = 1,
            RateLimits = new RateLimitsConfigSection { Default = new RateLimitPolicy(60, 0, 0) },
        });
        var resolver = new RateLimitPlanResolver(provider);

        var first = resolver.Resolve(Acme, "gpt-4");
        resolver.Resolve(Acme, "gpt-4").Should().BeSameAs(first);

        provider.Current = new GatewayConfigSnapshot
        {
            Version = 2,
            RateLimits = new RateLimitsConfigSection { Default = new RateLimitPolicy(5, 0, 0) },
        };

        var afterEdit = resolver.Resolve(Acme, "gpt-4");
        afterEdit.Should().NotBeSameAs(first);
        afterEdit.Rules[0].Policy.Rpm.Should().Be(5);
    }

    /// <summary>
    /// A token limit needs the body, so the request path asks this before reading it. Any tier can
    /// carry one, the default included.
    /// </summary>
    [Fact]
    public void HasTokenRules_IsFalseUntilSomeTierLimitsTokens()
    {
        Create(new RateLimitsConfigSection { Models = Map(("gpt-4", new RateLimitPolicy(1, 0, 0))) })
            .HasTokenRules().Should().BeFalse();

        Create(new RateLimitsConfigSection { Default = new RateLimitPolicy(60, 0, 0) { Tpm = 1000 } })
            .HasTokenRules().Should().BeTrue();

        Create(new RateLimitsConfigSection { ApiKeys = Map(("key-1", new RateLimitPolicy(0, 0, 0) { Tpm = 1000 })) })
            .HasTokenRules().Should().BeTrue();
    }

    /// <summary>A rule that limits only tokens is still a rule, and names its own token bucket.</summary>
    [Fact]
    public void Resolve_ATokenOnlyRule_IsInThePlanWithATokenBucketOfItsOwn()
    {
        var plan = Create(new RateLimitsConfigSection
            {
                Default = new RateLimitPolicy(60, 10, 5),
                TenantModels = Map(("acme|gpt-4", new RateLimitPolicy(0, 0, 0) { Tpm = 200_000 })),
            })
            .Resolve(Acme, "gpt-4");

        plan.HasTokenRules.Should().BeTrue();
        var rule = plan.ModelRules.ToArray().Should().ContainSingle().Subject;
        rule.Scope.Should().Be(RateLimitScope.TenantModel);
        rule.TokenPartitionKey.Should().Be(RateLimitKeys.Tokens(rule.PartitionKey));
        plan.IdentityRules.ToArray().Should().OnlyContain(r => r.TokenPartitionKey == null);
    }

    /// <summary>
    /// The request path uses this to decide whether it needs to parse the body at all, so a gateway
    /// with no per-model rules must answer false and pay nothing for the feature.
    /// </summary>
    [Fact]
    public void HasModelScopedRules_IsFalseUntilAModelScopedRuleExists()
    {
        Create(new RateLimitsConfigSection()).HasModelScopedRules().Should().BeFalse();

        Create(new RateLimitsConfigSection { Models = Map(("gpt-4", new RateLimitPolicy(1, 0, 0))) })
            .HasModelScopedRules().Should().BeTrue();

        Create(new RateLimitsConfigSection { ApiKeyModels = Map(("k|m", new RateLimitPolicy(1, 0, 0))) })
            .HasModelScopedRules().Should().BeTrue();
    }

    /// <summary>An anonymous caller has no tenant or key, so only the scopes it can be identified by apply.</summary>
    [Fact]
    public void Resolve_AnonymousSubject_SkipsTheKeyAndCombinedScopes()
    {
        var resolver = Create(new RateLimitsConfigSection
        {
            Default = new RateLimitPolicy(60, 0, 0),
            ApiKeys = Map(("key-1", new RateLimitPolicy(1, 0, 0))),
            TenantModels = Map(("acme|gpt-4", new RateLimitPolicy(1, 0, 0))),
        });

        var plan = resolver.Resolve(new RateLimitSubject(null, null, null, null, "anon:203.0.113.7"), "gpt-4");

        plan.Rules.Should().ContainSingle();
        plan.Rules[0].PartitionKey.Should().Be(RateLimitKeys.Tenant("anon:203.0.113.7"));
    }

    /// <summary>
    /// An anonymous caller's tenant-scope bucket is held to the anonymous tier, not the one sized
    /// for a paying tenant. The bucket key does not change: it is the tier that does.
    /// </summary>
    [Fact]
    public void Resolve_AnonymousSubject_UsesTheAnonymousTier()
    {
        var resolver = Create(
            new RateLimitsConfigSection
            {
                Default = new RateLimitPolicy(3000, 500, 256),
                Anonymous = new RateLimitPolicy(60, 20, 2),
            },
            authenticationRequired: true);

        var rule = resolver.Resolve(new RateLimitSubject(null, null, null, null, "anon:203.0.113.7"), modelId: null)
            .Rules.Single();

        rule.Scope.Should().Be(RateLimitScope.Tenant);
        rule.PartitionKey.Should().Be(RateLimitKeys.Tenant("anon:203.0.113.7"));
        rule.Policy.Should().Be(new RateLimitPolicy(60, 20, 2));
        rule.ConfiguredRpm.Should().Be(60);
    }

    /// <summary>With no anonymous tier configured, anonymous callers keep the default tier as before.</summary>
    [Fact]
    public void Resolve_AnonymousSubject_WithNoAnonymousTier_FallsBackToTheDefault()
    {
        var resolver = Create(
            new RateLimitsConfigSection { Default = new RateLimitPolicy(3000, 500, 256) },
            authenticationRequired: true);

        resolver.Resolve(new RateLimitSubject(null, null, null, null, "anon:203.0.113.7"), modelId: null)
            .Rules.Single().Policy.Should().Be(new RateLimitPolicy(3000, 500, 256));
    }

    /// <summary>
    /// With authentication off nobody could have presented a key, so nobody is anonymous in the
    /// sense the tier exists for: every caller keeps the default tier, as such deployments always have.
    /// </summary>
    [Fact]
    public void Resolve_SubjectWithoutATenant_WhenAuthenticationIsNotRequired_UsesTheDefault()
    {
        var resolver = Create(
            new RateLimitsConfigSection
            {
                Default = new RateLimitPolicy(3000, 500, 256),
                Anonymous = new RateLimitPolicy(60, 20, 2),
            },
            authenticationRequired: false);

        resolver.Resolve(new RateLimitSubject(null, null, null, null, "anon:203.0.113.7"), modelId: null)
            .Rules.Single().Policy.Should().Be(new RateLimitPolicy(3000, 500, 256));
    }

    /// <summary>
    /// The flag is set at startup, possibly after the first plans were resolved, so it has to be
    /// part of the cache key rather than baked into whichever plan was built first.
    /// </summary>
    [Fact]
    public void Resolve_AfterAuthenticationBecomesRequired_DoesNotServeTheDefaultTierPlan()
    {
        var authState = new StubAuthState { IsAuthenticationRequired = false };
        var resolver = new RateLimitPlanResolver(
            new MutableConfigProvider(new GatewayConfigSnapshot
            {
                RateLimits = new RateLimitsConfigSection
                {
                    Default = new RateLimitPolicy(3000, 500, 256),
                    Anonymous = new RateLimitPolicy(60, 20, 2),
                },
            }),
            governor: null,
            authState);
        var subject = new RateLimitSubject(null, null, null, null, "anon:203.0.113.7");

        resolver.Resolve(subject, modelId: null).Rules.Single().Policy.Rpm.Should().Be(3000);

        authState.IsAuthenticationRequired = true;

        resolver.Resolve(subject, modelId: null).Rules.Single().Policy.Rpm.Should().Be(60);
    }


    /// <summary>
    /// A per-tenant rule may name the tenant by id or by slug.
    /// </summary>
    /// <remarks>
    /// The request carries the id — a GUID — and that is what the bucket is keyed on, but an
    /// operator knows the customer as "acme". A slug-targeted rule used to be accepted by
    /// validation, written to the database, listed by the admin API and shown in the UI, and then
    /// silently never match: configuration that looks applied and is not, which is the failure this
    /// whole scope system exists to avoid.
    /// </remarks>
    [Theory]
    [InlineData("11111111-1111-1111-1111-111111111111")]
    [InlineData("acme")]
    public void Resolve_TenantScope_MatchesARuleWrittenAgainstEitherTheIdOrTheSlug(string target)
    {
        var resolver = Create(new RateLimitsConfigSection
        {
            Default = new RateLimitPolicy(600, 0, 0),
            TenantOverrides = Map((target, new RateLimitPolicy(5, 0, 0))),
        });

        var plan = resolver.Resolve(TenantSubject, modelId: null);

        plan.Rules.Single(r => r.Scope == RateLimitScope.Tenant).Policy.Rpm.Should().Be(5);
    }

    [Theory]
    [InlineData("11111111-1111-1111-1111-111111111111|gpt-4")]
    [InlineData("acme|gpt-4")]
    public void Resolve_TenantModelScope_MatchesARuleWrittenAgainstEitherTheIdOrTheSlug(string target)
    {
        var resolver = Create(new RateLimitsConfigSection
        {
            Default = new RateLimitPolicy(600, 0, 0),
            TenantModels = Map((target, new RateLimitPolicy(3, 0, 0))),
        });

        var plan = resolver.Resolve(TenantSubject, modelId: "gpt-4");

        var rule = plan.Rules.Single(r => r.Scope == RateLimitScope.TenantModel);
        rule.Policy.Rpm.Should().Be(3);
        rule.PartitionKey.Should().Be(
            RateLimitKeys.TenantModel(TenantSubject.PartitionKey, "gpt-4"),
            "which spelling the rule was found by must never change which bucket it counts against");
    }

    /// <summary>
    /// With both spellings configured the id wins, so the more specific identifier is the one an
    /// operator can rely on when a slug has been reused.
    /// </summary>
    [Fact]
    public void Resolve_TenantScope_PrefersTheIdRuleOverTheSlugRule()
    {
        var resolver = Create(new RateLimitsConfigSection
        {
            Default = new RateLimitPolicy(600, 0, 0),
            TenantOverrides = Map(
                ("11111111-1111-1111-1111-111111111111", new RateLimitPolicy(5, 0, 0)),
                ("acme", new RateLimitPolicy(90, 0, 0))),
        });

        var plan = resolver.Resolve(TenantSubject, modelId: null);

        plan.Rules.Single(r => r.Scope == RateLimitScope.Tenant).Policy.Rpm.Should().Be(5);
    }

    /// <summary>
    /// Renaming a tenant changes which rule matches it, and nothing else in the cache key moves when
    /// it does — so the slug has to be part of that key or the old plan would be served on.
    /// </summary>
    [Fact]
    public void Resolve_AfterATenantIsRenamed_DoesNotServeTheCachedPlan()
    {
        var resolver = Create(new RateLimitsConfigSection
        {
            Default = new RateLimitPolicy(600, 0, 0),
            TenantOverrides = Map(("renamed", new RateLimitPolicy(5, 0, 0))),
        });

        resolver.Resolve(TenantSubject, modelId: null)
            .Rules.Single(r => r.Scope == RateLimitScope.Tenant).Policy.Rpm.Should().Be(600);

        var renamed = TenantSubject with { TenantSlug = "renamed" };

        resolver.Resolve(renamed, modelId: null)
            .Rules.Single(r => r.Scope == RateLimitScope.Tenant).Policy.Rpm.Should().Be(5);
    }

    /// <summary>
    /// A tenant rule with rpm 0 reaches the request path as the plan's rate plus the rule's stream
    /// cap, and reports the inherited rate as the configured one. It used to reach it as 1 rpm.
    /// </summary>
    [Fact]
    public void Resolve_TenantRuleWithZeroRpm_ProducesTheComposedTenantRule()
    {
        var resolver = Create(new RateLimitsConfigSection
        {
            Default = new RateLimitPolicy(600, 50, 0),
            Plans = Map(("pro", new RateLimitPolicy(120, 20, 10))),
            TenantOverrides = Map(("acme", new RateLimitPolicy(0, 0, 3))),
        });

        var rule = resolver.Resolve(Acme, modelId: null).Rules.Single(r => r.Scope == RateLimitScope.Tenant);

        rule.Policy.Should().Be(new RateLimitPolicy(120, 20, 3));
        rule.ConfiguredRpm.Should().Be(120);
        rule.IsAdapted.Should().BeFalse();
    }

    /// <summary>
    /// The model bucket is shared by everyone who uses the model, so with a publicAccess model the
    /// internet at large was spending the budget authenticated tenants depend on — each anonymous
    /// caller inside its own per-address tier, and the model's own budget gone all the same.
    /// </summary>
    [Fact]
    public void Resolve_AnonymousSubject_CountsTheModelScopeInItsOwnBucket()
    {
        var rateLimits = new RateLimitsConfigSection
        {
            Default = new RateLimitPolicy(3000, 0, 0),
            Anonymous = new RateLimitPolicy(60, 0, 0),
            Models = Map(("gpt-4", new RateLimitPolicy(500, 0, 0))),
        };

        var anonymous = Create(rateLimits, authenticationRequired: true)
            .Resolve(new RateLimitSubject(null, null, null, null, "anon:203.0.113.7"), "gpt-4")
            .Rules.Single(rule => rule.Scope == RateLimitScope.Model);

        var tenant = Create(rateLimits, authenticationRequired: true)
            .Resolve(new RateLimitSubject("acme", null, null, null, "acme"), "gpt-4")
            .Rules.Single(rule => rule.Scope == RateLimitScope.Model);

        anonymous.PartitionKey.Should().Be(RateLimitKeys.AnonymousModel("gpt-4"));
        tenant.PartitionKey.Should().Be(RateLimitKeys.Model("gpt-4"));
        anonymous.PartitionKey.Should().NotBe(tenant.PartitionKey);
        anonymous.Policy.Should().Be(tenant.Policy, "the same rule sizes both buckets");
    }

    /// <summary>
    /// With authentication off nobody is anonymous in the sense the split exists for, so the model
    /// bucket stays the single shared one it has always been.
    /// </summary>
    [Fact]
    public void Resolve_WithoutAuthentication_KeepsTheOneSharedModelBucket()
    {
        var resolver = Create(
            new RateLimitsConfigSection
            {
                Default = new RateLimitPolicy(3000, 0, 0),
                Anonymous = new RateLimitPolicy(60, 0, 0),
                Models = Map(("gpt-4", new RateLimitPolicy(500, 0, 0))),
            },
            authenticationRequired: false);

        resolver.Resolve(new RateLimitSubject(null, null, null, null, "anon:203.0.113.7"), "gpt-4")
            .Rules.Single(rule => rule.Scope == RateLimitScope.Model)
            .PartitionKey.Should().Be(RateLimitKeys.Model("gpt-4"));
    }

    private static RateLimitPlanResolver Create(RateLimitsConfigSection rateLimits) =>
        new(new MutableConfigProvider(new GatewayConfigSnapshot { RateLimits = rateLimits }));

    private static RateLimitPlanResolver Create(RateLimitsConfigSection rateLimits, bool authenticationRequired) =>
        new(
            new MutableConfigProvider(new GatewayConfigSnapshot { RateLimits = rateLimits }),
            governor: null,
            new StubAuthState { IsAuthenticationRequired = authenticationRequired });

    private sealed class StubAuthState : IGatewayAuthenticationState
    {
        public bool IsAuthenticationRequired { get; set; }
    }

    private static IReadOnlyDictionary<string, RateLimitPolicy> Map(
        params (string Key, RateLimitPolicy Policy)[] entries) =>
        entries.ToDictionary(e => e.Key, e => e.Policy, StringComparer.OrdinalIgnoreCase);

    private sealed class MutableConfigProvider(GatewayConfigSnapshot snapshot) : IGatewayConfigProvider
    {
        public GatewayConfigSnapshot Current { get; set; } = snapshot;
    }
}
