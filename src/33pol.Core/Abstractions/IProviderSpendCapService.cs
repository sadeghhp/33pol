namespace Pol33.Core.Abstractions;

/// <summary>Which monthly cap refused a request, or would be the first to.</summary>
public enum ProviderSpendScope
{
    None,
    ApiKey,
    Tenant,
}

/// <summary>The answer to "may this key spend more at this provider this month?".</summary>
/// <param name="CapUsd">The cap that refused; null when allowed.</param>
/// <param name="SpentUsd">What that scope has spent this month, in-flight requests included.</param>
public sealed record ProviderSpendDecision(
    bool IsAllowed,
    ProviderSpendScope Scope = ProviderSpendScope.None,
    decimal? CapUsd = null,
    decimal SpentUsd = 0m)
{
    public static ProviderSpendDecision Allowed { get; } = new(true);
}

/// <summary>What a tenant and its keys have spent at one provider in the current calendar month (UTC).</summary>
public sealed record ProviderMonthSpend(decimal TenantTotal, IReadOnlyDictionary<Guid, decimal> ByApiKey)
{
    public static ProviderMonthSpend Empty { get; } = new(0m, new Dictionary<Guid, decimal>());

    public decimal ForKey(Guid apiKeyId) => ByApiKey.TryGetValue(apiKeyId, out var spent) ? spent : 0m;
}

/// <summary>
/// The monthly spend caps on paid providers, per key and per tenant.
/// </summary>
/// <remarks>
/// A request reserves its estimated cost before it is forwarded, as hard-stop budgets do, so
/// requests in flight together cannot each see the full headroom and overshoot the cap between
/// them. The reservation is released once the request's real cost has reached the spend table, or
/// at once when the request produced no usage.
/// </remarks>
public interface IProviderSpendCapService
{
    ValueTask<ProviderSpendDecision> TryReserveAsync(
        Guid tenantId,
        Guid apiKeyId,
        string provider,
        string requestId,
        string canonicalModelId,
        long? requestedMaxTokens,
        long requestBodyBytes,
        CancellationToken cancellationToken = default);

    /// <summary>Releases a reservation (no-op if unknown).</summary>
    void Release(string requestId);

    /// <summary>
    /// Discards the cached spend and caps of a tenant at a provider: after spend was written, and
    /// after a cap or a switch changed.
    /// </summary>
    void Invalidate(Guid tenantId, string provider);

    /// <summary>This month's persisted spend, read from the database.</summary>
    Task<ProviderMonthSpend> GetMonthSpendAsync(
        Guid tenantId,
        string provider,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// One key's caps and persisted spend at a provider: this UTC day, ISO week (from Monday) and
    /// calendar month, for the key and for its tenant. Read for the caller's own <c>GET /v1/key</c>.
    /// </summary>
    Task<ProviderKeySpendStatus> GetKeySpendStatusAsync(
        Guid tenantId,
        Guid apiKeyId,
        string provider,
        CancellationToken cancellationToken = default) =>
        Task.FromResult(ProviderKeySpendStatus.Empty);
}

/// <summary>Spend in USD over the windows OpenRouter's <c>/key</c> reports.</summary>
public sealed record ProviderSpendWindows(decimal Daily, decimal Weekly, decimal Monthly)
{
    public static ProviderSpendWindows Zero { get; } = new(0m, 0m, 0m);
}

/// <summary>A key's caps and spend at one provider, and its tenant's.</summary>
/// <param name="KeyCapUsd">The key's own monthly cap; null when it has none.</param>
/// <param name="TenantCapUsd">The tenant's monthly cap; null when it has none.</param>
public sealed record ProviderKeySpendStatus(
    decimal? KeyCapUsd,
    decimal? TenantCapUsd,
    ProviderSpendWindows KeySpend,
    ProviderSpendWindows TenantSpend)
{
    public static ProviderKeySpendStatus Empty { get; } =
        new(null, null, ProviderSpendWindows.Zero, ProviderSpendWindows.Zero);

    /// <summary>
    /// The cap that binds the key: of the two that are set, the one with less left. Null when
    /// neither is set. Ties go to the key's own.
    /// </summary>
    public ProviderSpendScope BindingScope
    {
        get
        {
            var keyLeft = KeyCapUsd - KeySpend.Monthly;
            var tenantLeft = TenantCapUsd - TenantSpend.Monthly;
            return (keyLeft, tenantLeft) switch
            {
                (null, null) => ProviderSpendScope.None,
                ({ }, null) => ProviderSpendScope.ApiKey,
                (null, { }) => ProviderSpendScope.Tenant,
                ({ } k, { } t) => k <= t ? ProviderSpendScope.ApiKey : ProviderSpendScope.Tenant,
            };
        }
    }
}

/// <summary>Stands in where there is no database: nothing is capped and nothing is spent.</summary>
public sealed class NoOpProviderSpendCapService : IProviderSpendCapService
{
    public ValueTask<ProviderSpendDecision> TryReserveAsync(
        Guid tenantId,
        Guid apiKeyId,
        string provider,
        string requestId,
        string canonicalModelId,
        long? requestedMaxTokens,
        long requestBodyBytes,
        CancellationToken cancellationToken = default) =>
        ValueTask.FromResult(ProviderSpendDecision.Allowed);

    public void Release(string requestId)
    {
    }

    public void Invalidate(Guid tenantId, string provider)
    {
    }

    public Task<ProviderMonthSpend> GetMonthSpendAsync(
        Guid tenantId,
        string provider,
        CancellationToken cancellationToken = default) =>
        Task.FromResult(ProviderMonthSpend.Empty);
}
