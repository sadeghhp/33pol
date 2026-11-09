using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Options;
using Pol33.Core.Abstractions;
using Pol33.Core.Configuration;
using Pol33.Core.Errors;
using Pol33.Core.Identity;
using Pol33.Core.Models;
using Pol33.Core.Observability;
using Pol33.Core.RateLimiting;
using Pol33.Core.Security;
using Pol33.Core.Usage;
using Pol33.Proxy.Diagnostics;
using Pol33.Proxy.Errors;
using Pol33.Proxy.Parsing;
using Pol33.Proxy.Routing;

namespace Pol33.Proxy.Middleware;

/// <summary>
/// Admits or refuses an inference request against every rate-limit scope that applies to it.
/// </summary>
/// <remarks>
/// <para><b>Scopes compose.</b> Global, tenant, key, model, tenant×model and key×model each hold
/// their own token bucket, and a request needs a token from every one that is configured. Adding a
/// narrower rule can only ever tighten what a caller may do, so the outcome does not depend on the
/// order an operator configured things in. The one place precedence exists is <em>inside</em> the
/// tenant scope, where a per-tenant override beats the tenant's plan, which beats the default.</para>
///
/// <para><b>Two stages, and why.</b> The model lives in the request body, and reading it means
/// buffering and parsing what the client sent. A caller already over its tenant or key budget must
/// not be able to make the gateway do that work: it would turn the cheapest thing a limiter does —
/// saying no — into the most expensive. So the model-independent scopes are evaluated first and gate
/// the parse; the model-dependent ones follow. If the second stage refuses, the tokens the first
/// stage took are handed back, so being blocked by a narrow model limit does not also burn the
/// caller's tenant-wide budget.</para>
///
/// <para>The parse is skipped entirely when no model-scoped rule is configured anywhere, which is
/// the default. A deployment that does not use per-model limits pays nothing for them.</para>
///
/// <para><b>Only granted models are charged.</b> The <c>model</c> bucket is shared by every caller
/// of that model, and grants are enforced downstream in the router. Charging the bucket before the
/// grant is checked meant any authenticated key could drain a model's gateway-wide budget with
/// requests it was always going to be refused — a tenant denying a model to every other tenant at
/// its own request rate. Stage two is therefore skipped for a caller the model is not granted to;
/// its identity scopes are still charged, so the attempts are not free, and the router still gives
/// the 403.</para>
///
/// <para><b>Tokens are a third stage.</b> A tokens-per-minute limit needs the request's size and
/// its <c>max_tokens</c>, so it is decided after the parse, and only when some tier sets one. It
/// reserves an estimate — prompt bytes over four, plus <c>max_tokens</c> — and settles the
/// difference when the response ends and its usage is known. A refusal here hands back the
/// request tokens both earlier stages took, for the reason stage two does.</para>
///
/// <para><b>The control plane is metered too.</b> The admin API and the model listing are requests
/// the gateway answers itself rather than forwards, and nothing bounded them: a key could poll them
/// as fast as it liked, and several of them read the database. They are charged one token against a
/// bucket of the caller's own, sized by <see cref="RateLimitingOptions.ControlPlane"/> — not by the
/// caller's inference tier, which is an economics decision about forwarded traffic and would mean an
/// operator who tightened it could no longer reach the console to loosen it again. There is no body
/// to parse and no model to scope by, the global rule is untouched so it stays what it is documented
/// as, and neither the usage report nor the governor hears about it: both describe inference, and
/// console traffic in either would be describing the wrong thing.</para>
/// </remarks>
public sealed class RateLimitMiddleware
{
    private readonly RequestDelegate _next;
    private readonly IRateLimitPlanResolver _planResolver;
    private readonly IDistributedRateLimitStore _rateLimitStore;
    private readonly IErrorResponseWriter _errors;
    private readonly IGatewayMetricsCollector _metrics;
    private readonly IModelRegistry _registry;
    private readonly IAdaptiveRateLimitGovernor? _governor;
    private readonly IRateLimitUsageTracker? _usage;
    private readonly TimeProvider _timeProvider;

    /// <summary>
    /// Answers "may this key use this model?" from an in-memory cache, so the check that keeps an
    /// ungranted caller off a shared model bucket costs two cache lookups on the hot path. Optional
    /// only so the tests that build this middleware by hand keep compiling; when either it or
    /// <see cref="_authState"/> is absent no grant check is made and every model scope is charged,
    /// which is the behaviour these two exist to correct.
    /// </summary>
    private readonly IModelGrantService? _modelGrants;

    private readonly IGatewayAuthenticationState? _authState;

    /// <summary>
    /// The per-caller budget for admin-API and model-listing requests. Read once: it is an
    /// appsettings guard rail rather than an admin-editable tier, so it cannot change under a
    /// running process.
    /// </summary>
    private readonly RateLimitPolicy _controlPlanePolicy;

    /// <summary>Completion tokens reserved for a request that sets no <c>max_tokens</c>.</summary>
    private readonly int _defaultReservedOutputTokens;

    public RateLimitMiddleware(
        RequestDelegate next,
        IRateLimitPlanResolver planResolver,
        IDistributedRateLimitStore rateLimitStore,
        IErrorResponseWriter errors,
        IGatewayMetricsCollector metrics,
        IModelRegistry registry,
        IAdaptiveRateLimitGovernor? governor = null,
        IRateLimitUsageTracker? usage = null,
        TimeProvider? timeProvider = null,
        IModelGrantService? modelGrants = null,
        IGatewayAuthenticationState? authState = null,
        IOptions<RateLimitingOptions>? options = null)
    {
        _next = next;
        _planResolver = planResolver;
        _rateLimitStore = rateLimitStore;
        _errors = errors;
        _metrics = metrics;
        _registry = registry;
        _governor = governor;
        _usage = usage;
        _timeProvider = timeProvider ?? TimeProvider.System;
        _modelGrants = modelGrants;
        _authState = authState;

        var controlPlane = options?.Value.ControlPlane ?? new RateLimitTierOptions();
        _controlPlanePolicy = new RateLimitPolicy(
            Math.Max(0, controlPlane.Rpm),
            Math.Max(0, controlPlane.Burst),
            MaxConcurrentStreams: 0);

        _defaultReservedOutputTokens = Math.Max(
            0,
            options?.Value.TokenReservationDefaultMaxTokens ?? new RateLimitingOptions().TokenReservationDefaultMaxTokens);
    }

    public async Task InvokeAsync(HttpContext context)
    {
        var metering = Classify(context);
        if (metering == MeteredKind.None)
        {
            await _next(context).ConfigureAwait(false);
            return;
        }

        // Global master switch, read from the live snapshot so the admin toggle applies without a
        // restart. With it off, nothing below runs — including the early answer for unroutable
        // bodies, which the router gives identically a few frames later.
        if (!_planResolver.IsEnabled())
        {
            await _next(context).ConfigureAwait(false);
            return;
        }

        var subject = RateLimitPartition.ResolveSubject(context);
        var now = _timeProvider.GetUtcNow();

        if (metering == MeteredKind.ControlPlane)
        {
            // One bucket, no stages: no body to parse, no model to scope by, and no unroutable-body
            // answer to give — the endpoint behind this reads its own payload.
            var control = AcquireControlPlane(subject, now);
            RateLimitResponseHeaders.Write(context, control, refused: !control.IsAcquired);

            if (!control.IsAcquired)
            {
                await RejectControlPlaneAsync(context, subject, control).ConfigureAwait(false);
                return;
            }

            await _next(context).ConfigureAwait(false);
            return;
        }

        // --- Stage one: the scopes that do not need the body. ---
        //
        // Kept in a synchronous helper because the rule set is a span over the cached plan, and a
        // span cannot live across an await. Holding it only inside a non-async frame is also what
        // guarantees no rule set outlives the decision it was built for.
        // The plan is held across both stages, not re-resolved for the refund. It is immutable and
        // cached, so holding the reference costs nothing — and re-resolving meant that a config edit
        // or a schedule boundary landing during the body parse handed stage two a different rule set
        // to refund against than stage one had charged.
        var identityPlan = _planResolver.Resolve(subject, modelId: null);

        var tightest = AcquireIdentityScopes(identityPlan, now);
        if (!tightest.IsAcquired)
        {
            RecordIdentityStage(identityPlan, RateLimitStageOutcome.Refused, tightest.PartitionKey);
            await RejectAsync(context, subject, modelId: null, tightest, now).ConfigureAwait(false);
            return;
        }

        var modelId = (string?)null;

        // The plan a token reservation was made under, held until the response ends so the
        // settlement goes to the very buckets the reservation came from.
        RateLimitPlan? tokenPlan = null;
        var reservedTokens = 0L;

        var tokenRules = _planResolver.HasTokenRules();
        if (tokenRules || _planResolver.HasModelScopedRules())
        {
            // The canonical id, not what the client typed: per-model rules are configured against
            // canonical ids, so matching on the raw name would let an alias walk straight past the
            // limit set for the model behind it.
            var (request, model) = await ResolveRequestAsync(context).ConfigureAwait(false);
            modelId = model?.Id;

            // Charged only for a model this caller may actually use. The grant is re-checked by the
            // router, which is what produces the 403; this one exists purely so an ungranted request
            // cannot spend a bucket shared with every other tenant.
            if (model is not null && await IsModelChargeableAsync(context, model).ConfigureAwait(false))
            {
                // Resolved once for both remaining stages, and held for the settlement.
                var plan = _planResolver.Resolve(subject, model.Id);

                // --- Stage two: the scopes that do. ---
                var modelScopes = AcquireModelScopes(plan, identityPlan, now);
                if (!modelScopes.IsAcquired)
                {
                    RecordIdentityStage(identityPlan, RateLimitStageOutcome.RefundedByLaterStage);
                    await RejectAsync(context, subject, model.Id, modelScopes, now).ConfigureAwait(false);
                    return;
                }

                tightest = Tighter(tightest, modelScopes);

                // --- Stage three: tokens, in every scope that limits them. ---
                if (tokenRules && plan.HasTokenRules)
                {
                    var estimate = EstimateTokens(context, request, model);
                    var tokens = ReserveTokens(plan, identityPlan, estimate, now);
                    if (!tokens.IsAcquired)
                    {
                        RecordIdentityStage(identityPlan, RateLimitStageOutcome.RefundedByLaterStage);
                        RecordModelStage(plan, RateLimitStageOutcome.RefundedByLaterStage);
                        await RejectAsync(context, subject, model.Id, tokens, now).ConfigureAwait(false);
                        return;
                    }

                    tokenPlan = plan;
                    reservedTokens = estimate;
                }

                RecordModelStage(plan, RateLimitStageOutcome.Charged);
            }
        }

        try
        {
            RateLimitResponseHeaders.Write(context, tightest);
            RecordIdentityStage(identityPlan, RateLimitStageOutcome.Charged);
            RecordAdmission(context, subject, modelId, tightest);

            // Answered here, after the debit, when the cached parse already says the router is going
            // to refuse this body: it saves the rest of the pipeline for a request that cannot be
            // served. The debit has to come first — answering ahead of it made an unroutable body a
            // free request, so a tenant could send malformed 25 MB payloads at any rate it liked and
            // never be limited.
            if (await RejectUnroutableBodyAsync(context).ConfigureAwait(false))
            {
                return;
            }

            await _next(context).ConfigureAwait(false);
        }
        finally
        {
            if (tokenPlan is not null)
            {
                SettleTokens(context, tokenPlan, reservedTokens);
            }
        }
    }

    /// <summary>
    /// What a request is expected to cost in tokens, before anything is known about the answer.
    /// </summary>
    /// <remarks>
    /// <para>The prompt is approximated from the body's size, at the same four bytes a token the
    /// usage capture falls back on. The completion is what the client asked for in
    /// <c>max_tokens</c>, or the configured default when it asked for nothing; an embeddings request
    /// produces no completion, so it reserves none.</para>
    ///
    /// <para>Held to the model's context length where one is configured. A prompt and its completion
    /// cannot together exceed it, and without the cap a request carrying an image — megabytes of
    /// base64 that the model reads as a few hundred tokens — or an absurd <c>max_tokens</c> would
    /// reserve far more than the backend can spend on it.</para>
    /// </remarks>
    private long EstimateTokens(HttpContext context, InferenceRequestInfo? request, ModelConfig model)
    {
        var body = context.Request.Body;
        var bodyBytes = body.CanSeek ? body.Length : context.Request.ContentLength ?? 0;

        // A speech request is metered in audio seconds or characters, and produces no completion.
        // Four bytes a token would read a minute of audio as hundreds of thousands of tokens.
        var speech = SpeechRoutes.Classify(context.Request.Path);
        if (speech != SpeechRoute.None)
        {
            return SpeechRoutes.EstimateMaxUnits(speech, bodyBytes);
        }

        var prompt = UsageEventFactory.EstimatePromptTokens(bodyBytes);

        var completion = request?.MaxTokens is > 0
            ? request.Value.MaxTokens!.Value
            : IsEmbeddings(context) ? 0 : _defaultReservedOutputTokens;

        var estimate = prompt + completion;
        if (model.MaxContextLength > 0)
        {
            estimate = Math.Min(estimate, model.MaxContextLength);
        }

        return Math.Max(1, estimate);
    }

    private static bool IsEmbeddings(HttpContext context) =>
        context.Request.Path.Value?.EndsWith("/embeddings", StringComparison.OrdinalIgnoreCase) == true;

    /// <summary>
    /// Reserves the estimate in every scope that limits tokens, handing back the request tokens of
    /// both earlier stages if one of them refuses.
    /// </summary>
    private RateLimitAcquireResult ReserveTokens(
        RateLimitPlan plan,
        RateLimitPlan identityPlan,
        long estimate,
        DateTimeOffset now)
    {
        var result = _rateLimitStore.TryReserveTokens(plan.Rules, estimate, now);
        if (!result.IsAcquired)
        {
            _rateLimitStore.RefundAll(identityPlan.IdentityRules, now);
            _rateLimitStore.RefundAll(plan.ModelRules, now);
        }

        return result;
    }

    /// <summary>Replaces the reservation with what the response used, once the router has returned.</summary>
    private void SettleTokens(HttpContext context, RateLimitPlan plan, long reserved)
    {
        if (RateLimitTokenUsage.TryGetActual(context, out var actual))
        {
            _rateLimitStore.SettleTokens(plan.Rules, reserved, actual, _timeProvider.GetUtcNow());
        }
        else if (!RateLimitTokenUsage.WasServed(context))
        {
            // Refused further down the pipeline, or failed upstream: nothing was generated.
            _rateLimitStore.SettleTokens(plan.Rules, reserved, actual: 0, _timeProvider.GetUtcNow());
        }

        // Served but not measured: the reservation stands as the charge.
    }

    /// <summary>Tells the per-limit report what became of the model-scoped request tokens.</summary>
    private void RecordModelStage(RateLimitPlan plan, RateLimitStageOutcome outcome)
    {
        if (plan.ModelRules.Length > 0)
        {
            _usage?.RecordRateStage(plan.ModelRules, outcome);
        }
    }

    /// <summary>Takes a token from every scope that can be decided without the request body.</summary>
    private RateLimitAcquireResult AcquireIdentityScopes(RateLimitPlan identityPlan, DateTimeOffset now) =>
        _rateLimitStore.TryAcquireAll(identityPlan.IdentityRules, now);

    /// <summary>
    /// Tells the per-limit report what stage one did to each control, once the request's fate is
    /// known: a stage-one token is only <em>charged</em> if stage two did not hand it back.
    /// </summary>
    private void RecordIdentityStage(
        RateLimitPlan identityPlan,
        RateLimitStageOutcome outcome,
        string? refusedPartitionKey = null) =>
        _usage?.RecordRateStage(identityPlan.IdentityRules, outcome, refusedPartitionKey);

    /// <summary>
    /// Takes the caller's one token for an admin-API or model-listing request.
    /// </summary>
    /// <remarks>
    /// One bucket per credential — per client address block when there is none — in a partition of
    /// its own so console polling and inference cannot spend each other's budget, and so one console
    /// session cannot refuse every other operator. No scope is stamped on the result: every
    /// <see cref="RateLimitScope"/> names a dimension an operator can write a rule against, and this
    /// budget is not one of them — labelling the answer <c>tenant</c> would point a client at the
    /// tenant tier, which is not the number it was just refused by.
    /// </remarks>
    private RateLimitAcquireResult AcquireControlPlane(in RateLimitSubject subject, DateTimeOffset now)
    {
        if (!_controlPlanePolicy.EnforcesRate)
        {
            return RateLimitAcquireResult.Unlimited;
        }

        return _rateLimitStore.TryAcquireRequest(
            RateLimitKeys.ControlPlane(subject.PartitionKey, subject.ApiKeyId),
            _controlPlanePolicy,
            now);
    }

    /// <summary>Answers a control-plane request that is over its budget.</summary>
    /// <remarks>
    /// <para>Deliberately not routed through <see cref="RejectAsync"/>, and the admitted case is
    /// deliberately not recorded at all. Both of those feed machinery that is about inference.</para>
    ///
    /// <para>The usage report's rate columns are last-writer-wins, so a console poll passing through
    /// them would leave the tenant's "usage against limit" describing the control-plane budget
    /// rather than the tier its traffic is actually held to — the same trap a stream-concurrency
    /// refusal fell into once already. And the governor lengthens a partition's <c>Retry-After</c>
    /// the longer it keeps being refused: routing this through it would have a tenant's inference
    /// calls told to wait because its console was polling too fast, which is the cross-contamination
    /// this budget's separate partition exists to prevent.</para>
    ///
    /// <para>The refusal is still counted, under a reason of its own so an operator can tell it
    /// apart from a tenant hitting its inference tier.</para>
    /// </remarks>
    private async Task RejectControlPlaneAsync(
        HttpContext context,
        RateLimitSubject subject,
        RateLimitAcquireResult acquire)
    {
        _metrics.RecordRateLimitRejection("rate_limit:control_plane", subject.PartitionKey, modelId: null);

        await context.WriteGatewayErrorAsync(
            _errors.Write(GatewayErrorCode.RateLimitExceeded),
            context.RequestAborted,
            acquire.RetryAfterSeconds ?? 1).ConfigureAwait(false);
    }

    /// <summary>What this request is metered as, if anything.</summary>
    private enum MeteredKind
    {
        /// <summary>Not metered here: static files, health, metrics, the root document.</summary>
        None,

        /// <summary>A forwarded inference request: every scope, both stages.</summary>
        Inference,

        /// <summary>An admin-API or model-listing request: the caller's own scopes only.</summary>
        ControlPlane,
    }

    private static MeteredKind Classify(HttpContext context) =>
        InferenceRouteClassifier.IsRoutableInference(context) ? MeteredKind.Inference
        : InferenceRouteClassifier.IsControlPlane(context) ? MeteredKind.ControlPlane
        : MeteredKind.None;

    /// <summary>
    /// Takes a token from every model-scoped rule, refunding the first stage if one of them refuses.
    /// </summary>
    /// <remarks>
    /// The first stage's rule set is carried in as a <see cref="RateLimitPlan"/> rather than a span:
    /// a span cannot live across the await between the two stages, but the plan behind it is an
    /// immutable cached object and holding the reference is free. Re-resolving here instead read
    /// whatever configuration was current *after* the parse, so an admin write or a schedule boundary
    /// arriving during it refunded a different set of buckets than the ones stage one charged.
    /// </remarks>
    private RateLimitAcquireResult AcquireModelScopes(
        RateLimitPlan plan,
        RateLimitPlan identityPlan,
        DateTimeOffset now)
    {
        var modelRules = plan.ModelRules;
        if (modelRules.Length == 0)
        {
            return RateLimitAcquireResult.Unlimited;
        }

        var result = _rateLimitStore.TryAcquireAll(modelRules, now);
        if (!result.IsAcquired)
        {
            // Hand back what the first stage took — from the very rule set it took it with. Without
            // this, a caller pinned by a narrow per-model limit would still spend its tenant-wide
            // budget on every attempt, so one throttled model would eventually rate-limit that tenant
            // everywhere.
            _rateLimitStore.RefundAll(identityPlan.IdentityRules, now);

            // A refusal is final for these limits. An admission is not: the token stage may still
            // hand it back, so the caller records that outcome once it is known.
            _usage?.RecordRateStage(modelRules, RateLimitStageOutcome.Refused, result.PartitionKey);
        }

        return result;
    }

    /// <summary>
    /// The model this request asks for, resolved through the registry so an alias lands on the same
    /// entry the canonical id does, or null when the body is unparseable, names no model, or names
    /// one the registry does not know.
    /// </summary>
    /// <remarks>
    /// A null is not an error here. An unroutable body is answered a few lines later by
    /// <see cref="RejectUnroutableBodyAsync"/> or by the router, and an unknown model has no
    /// per-model rule to apply by definition — in both cases the request has already been charged
    /// against the scopes that do apply to it, which is the point: a caller cannot get free requests
    /// by naming a model that does not exist.
    /// </remarks>
    private async Task<(InferenceRequestInfo? Request, ModelConfig? Model)> ResolveRequestAsync(HttpContext context)
    {
        if (!InferenceRequestParseCache.TryGet(context, out var cached))
        {
            cached = await ParseBodyAsync(context).ConfigureAwait(false);
        }

        var requested = cached?.Model;
        if (string.IsNullOrWhiteSpace(requested))
        {
            return (cached, null);
        }

        return (cached, _registry.TryGetModel(requested, out var model) ? model : null);
    }

    /// <summary>
    /// Whether this caller's request may be charged against the model-scoped buckets — that is,
    /// whether the router is going to let it through the grant check rather than answering 403.
    /// </summary>
    /// <remarks>
    /// <para>The <c>model</c> scope's bucket is shared by every caller of that model. Charging it
    /// for a request that will be refused is a cross-tenant denial of service: one key can spend a
    /// model's entire gateway-wide budget on requests it has no access to, and every other tenant
    /// sees 429s for a model they are granted.</para>
    ///
    /// <para>The same conditions as the router's own check, so the two cannot disagree about who is
    /// granted what: grants only apply where authentication is required and the model is not public.
    /// A request carrying no usable identity is not chargeable either — the router refuses it, and
    /// treating it as chargeable would hand the same denial of service to unauthenticated traffic.
    /// The check is an in-memory cache lookup on all but the first request for a key.</para>
    /// </remarks>
    private async Task<bool> IsModelChargeableAsync(HttpContext context, ModelConfig model)
    {
        if (_modelGrants is null || _authState is null)
        {
            return true;
        }

        if (!_authState.IsAuthenticationRequired || model.AllowsPublicGatewayAccess())
        {
            return true;
        }

        if (context.User.Identity?.IsAuthenticated != true ||
            !Guid.TryParse(context.User.FindFirstValue(GatewayAuthClaims.TenantId), out var tenantId) ||
            !Guid.TryParse(context.User.FindFirstValue(GatewayAuthClaims.ApiKeyId), out var apiKeyId))
        {
            return false;
        }

        return await _modelGrants
            .IsModelAllowedAsync(tenantId, apiKeyId, model.Id, context.RequestAborted)
            .ConfigureAwait(false);
    }

    /// <summary>
    /// Buffers and parses the body once, publishing the result for the router so it never parses the
    /// same bytes twice.
    /// </summary>
    private static async Task<InferenceRequestInfo?> ParseBodyAsync(HttpContext context)
    {
        context.Request.EnableBuffering();
        context.Request.Body.Position = 0;

        try
        {
            var info = await InferenceRequestReader
                .ReadAsync(context, context.RequestAborted)
                .ConfigureAwait(false);
            InferenceRequestParseCache.SetParsed(context, info);
            return info;
        }
        catch (JsonException)
        {
            InferenceRequestParseCache.SetInvalidJson(context);
            return null;
        }
        finally
        {
            // Guarded so a failure that aborted the body read (an oversized payload, above all)
            // propagates to the exception middleware instead of being masked by a seek that throws.
            if (context.Request.Body.CanSeek)
            {
                context.Request.Body.Position = 0;
            }
        }
    }

    /// <summary>
    /// The reading a client should pace itself against: the scope with the smallest share of its
    /// budget left. Reporting the roomier of two limits would have the client pacing against a
    /// budget that is not the one about to refuse it.
    /// </summary>
    private static RateLimitAcquireResult Tighter(RateLimitAcquireResult a, RateLimitAcquireResult b)
    {
        if (a.Limit is not { } limitA || limitA <= 0)
        {
            return b;
        }

        if (b.Limit is not { } limitB || limitB <= 0)
        {
            return a;
        }

        return (double)(b.Remaining ?? 0) / limitB < (double)(a.Remaining ?? 0) / limitA ? b : a;
    }

    /// <summary>
    /// Writes the same <c>invalid_json</c> / <c>missing_model</c> answer the router would, when the
    /// cached parse already says the body cannot be routed. Returns false when the body is routable
    /// or nothing is cached yet.
    /// </summary>
    /// <remarks>
    /// The parse is cached when <c>PublicModelDetectionMiddleware</c> ran a parse of its own (it does
    /// so only while at least one model is public), or when this middleware ran one to resolve the
    /// model for a per-model rule. With neither, nothing is cached and the router answers instead —
    /// same status, same body, one middleware later.
    /// </remarks>
    private async Task<bool> RejectUnroutableBodyAsync(HttpContext context)
    {
        if (!InferenceRequestParseCache.TryGet(context, out var cached))
        {
            return false;
        }

        if (cached is null)
        {
            await context.WriteGatewayErrorAsync(
                _errors.Write(GatewayErrorCode.InvalidJson),
                context.RequestAborted).ConfigureAwait(false);
            return true;
        }

        if (string.IsNullOrWhiteSpace(cached.Value.Model))
        {
            await context.WriteGatewayErrorAsync(
                _errors.Write(GatewayErrorCode.MissingModel),
                context.RequestAborted).ConfigureAwait(false);
            return true;
        }

        return false;
    }

    private async Task RejectAsync(
        HttpContext context,
        RateLimitSubject subject,
        string? modelId,
        RateLimitAcquireResult acquire,
        DateTimeOffset now)
    {
        RateLimitResponseHeaders.Write(context, acquire, refused: true);

        var scope = acquire.Scope;
        var reason = acquire.Control switch
        {
            RateLimitControl.Concurrency => "stream_concurrency:",
            RateLimitControl.Tokens => "token_limit:",
            _ => "rate_limit:",
        } + (scope?.ToLabel() ?? "tenant");

        _metrics.RecordRateLimitRejection(reason, subject.PartitionKey, modelId);
        _metrics.RecordRateLimitDecision(CallerOf(context), modelId, scope, acquire.Control, admitted: false);
        InferenceAccessLog.SetLimitDecision(context, admitted: false, scope);
        if (modelId is not null)
        {
            InferenceAccessLog.SetModel(context, modelId);
        }

        // Only a limit this caller alone can exhaust says anything about how fast it is retrying. A
        // refusal from the global or model scope is the gateway being busy, and escalating this
        // partition's Retry-After for it told a tenant well inside its own tier to wait a minute.
        var callerScoped = scope?.IsCallerScoped() ?? true;
        if (callerScoped)
        {
            _governor?.RecordOutcome(subject.PartitionKey, admitted: false, now);
        }
        _usage?.Record(new RateLimitUsageEvent(
            subject.PartitionKey,
            subject.ApiKeyId,
            modelId,
            Admitted: false,
            scope,
            acquire.Control,
            acquire.ConfiguredRpm,
            acquire.EffectiveRpm));

        var code = acquire.RejectionReason switch
        {
            GatewayRateLimitReason.ConcurrencyLimitExceeded => GatewayErrorCode.ConcurrencyLimitExceeded,
            _ => GatewayErrorCode.RateLimitExceeded,
        };

        // The bucket says how long until the next token; the governor may lengthen that for a client
        // that keeps coming back, and jitters it so a crowd refused together does not return
        // together.
        var retryAfter = acquire.RetryAfterSeconds ?? 1;
        if (_governor is not null && callerScoped)
        {
            retryAfter = _governor.GetRetryAfterSeconds(subject.PartitionKey, retryAfter, now);
        }

        // The same 429 and error code as a request-rate refusal, so a client that already backs
        // off on it needs no change; the message and the unit header say which budget ran out.
        var response = acquire.Control == RateLimitControl.Tokens
            ? _errors.Write(
                code,
                message: "Tokens-per-minute limit exceeded. Retry after the indicated delay, or send a smaller prompt or a lower max_tokens.")
            : _errors.Write(code);

        await context.WriteGatewayErrorAsync(
            response,
            context.RequestAborted,
            retryAfter).ConfigureAwait(false);
    }

    private static MetricCaller CallerOf(HttpContext context) =>
        MetricCaller.From(
            context.Items.TryGetValue(TenantContextKeys.HttpContextItemKey, out var value)
                ? value as TenantContext
                : null);

    /// <summary>
    /// Records the admission for the usage report — but deliberately not for the governor.
    /// </summary>
    /// <remarks>
    /// An admission here is provisional. A streaming request still faces the concurrency cap in the
    /// router, and clearing the partition's retry backoff at this point would undo, a few frames
    /// early, the rejection the router is about to record: the counter would go to zero on every
    /// attempt and a client pinned on a concurrency cap could never escalate past one consecutive
    /// rejection. The router owns the governor's admitted signal because it is the last gate.
    /// </remarks>
    private void RecordAdmission(
        HttpContext context,
        RateLimitSubject subject,
        string? modelId,
        RateLimitAcquireResult acquire)
    {
        _metrics.RecordRateLimitDecision(CallerOf(context), modelId, scope: null, RateLimitControl.Rate, admitted: true);
        InferenceAccessLog.SetLimitDecision(context, admitted: true, scope: null);

        _usage?.Record(new RateLimitUsageEvent(
            subject.PartitionKey,
            subject.ApiKeyId,
            modelId,
            Admitted: true,
            acquire.Scope,
            acquire.Control,
            acquire.ConfiguredRpm,
            acquire.EffectiveRpm));
    }
}
