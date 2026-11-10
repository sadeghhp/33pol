using System.Collections.Concurrent;
using Pol33.Core.Models;

namespace Pol33.Core.Providers;

/// <summary>The last reading of a paid provider's credit.</summary>
/// <param name="Remaining">Null when the provider reported usage but no limit to subtract it from.</param>
/// <param name="ReadAt">When figures were last read successfully; null when they never were.</param>
/// <param name="Error">Why the most recent attempt failed; null when it succeeded.</param>
/// <param name="KeyWorks">
/// True when the attempt failed only because the key may not read billing: the provider accepted
/// the key, so calls still go through.
/// </param>
public sealed record ProviderBalanceReading(
    decimal? Remaining,
    decimal? Limit,
    decimal? Used,
    string Currency,
    DateTimeOffset? ReadAt,
    string? Error,
    bool KeyWorks = false);

/// <summary>
/// The provider accepted the key but refused it the balance: the key lacks a billing scope.
/// Calls through the gateway are not affected.
/// </summary>
public sealed class ProviderBalanceForbiddenException(string message, Exception? inner = null)
    : InvalidOperationException(message, inner);

/// <summary>How much of its monthly cap a tenant has used at a provider.</summary>
public sealed record ProviderTenantCapUsage(string Provider, string TenantSlug, double Ratio);

/// <summary>
/// What the gateway last learned about each paid provider: its credit, the alert level an
/// operator set, and how close each capped tenant is to its cap. Written by the refresh service,
/// read by the Providers page and the metrics exporter.
/// </summary>
public sealed class ProviderStatusStore
{
    private readonly ConcurrentDictionary<string, ProviderBalanceReading> _balances = new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, decimal> _lowBalance = new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, bool> _watched = new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, ProviderReconciliationReport> _reconciliation = new(StringComparer.OrdinalIgnoreCase);
    private volatile IReadOnlyList<ProviderTenantCapUsage> _capUsage = [];

    /// <summary>
    /// When this process started. A provider whose balance has never been read is reported as last
    /// read then, so "not read for 30 minutes" also fires for one that never answered.
    /// </summary>
    public DateTimeOffset StartedAt { get; } = DateTimeOffset.UtcNow;

    public ProviderBalanceReading? GetBalance(string provider) =>
        _balances.TryGetValue(provider, out var reading) ? reading : null;

    public void SetBalance(string provider, ProviderBalanceReading reading) => _balances[provider] = reading;

    /// <summary>Keeps the last good figures and records why the newest attempt failed.</summary>
    public void SetBalanceError(string provider, string error, bool keyWorks = false) =>
        _balances.AddOrUpdate(
            provider,
            _ => new ProviderBalanceReading(null, null, null, "USD", null, error, keyWorks),
            (_, previous) => previous with { Error = error, KeyWorks = keyWorks });

    /// <summary>The providers whose balance the gateway is reading: a key is configured and the provider has a balance to read.</summary>
    public IReadOnlyCollection<string> Watched => _watched.Where(p => p.Value).Select(p => p.Key).ToList();

    public void SetWatched(string provider, bool watched)
    {
        _watched[provider] = watched;
        if (!watched)
        {
            _balances.TryRemove(provider, out _);
        }
    }

    public decimal? GetLowBalance(string provider) =>
        _lowBalance.TryGetValue(provider, out var level) ? level : null;

    public void SetLowBalance(string provider, decimal? level)
    {
        if (level is { } value)
        {
            _lowBalance[provider] = value;
        }
        else
        {
            _lowBalance.TryRemove(provider, out _);
        }
    }

    public IReadOnlyList<ProviderTenantCapUsage> CapUsage => _capUsage;

    public void SetCapUsage(IReadOnlyList<ProviderTenantCapUsage> usage) => _capUsage = usage;

    /// <summary>This month's reconciliation of the provider's balance against the gateway's charges, as of the last poll.</summary>
    public ProviderReconciliationReport? GetReconciliation(string provider) =>
        _reconciliation.TryGetValue(provider, out var report) ? report : null;

    public void SetReconciliation(string provider, ProviderReconciliationReport report) => _reconciliation[provider] = report;
}

/// <summary>Reads the credit figures out of a provider's balance response.</summary>
public static class ProviderBalanceParser
{
    /// <summary>
    /// OpenRouter <c>GET /api/v1/key</c>: the key's own usage and limit. A key without a limit
    /// reports <c>limit: null</c>, and the remaining credit is then the account's, read separately.
    /// </summary>
    public static bool TryParseOpenRouterKey(System.Text.Json.JsonElement root, out ProviderBalanceReading reading, out bool hasLimit)
    {
        reading = null!;
        hasLimit = false;
        if (!TryData(root, out var data))
        {
            return false;
        }

        var used = Number(data, "usage");
        var limit = Number(data, "limit");
        var remaining = Number(data, "limit_remaining");
        hasLimit = limit is not null;
        if (limit is not null && remaining is null && used is not null)
        {
            remaining = limit - used;
        }

        reading = new ProviderBalanceReading(remaining, limit, used, "USD", DateTimeOffset.UtcNow, null);
        return used is not null || limit is not null;
    }

    /// <summary>OpenRouter <c>GET /api/v1/credits</c>: credits bought and credits used, for the account.</summary>
    public static bool TryParseOpenRouterCredits(System.Text.Json.JsonElement root, out ProviderBalanceReading reading)
    {
        reading = null!;
        if (!TryData(root, out var data))
        {
            return false;
        }

        var total = Number(data, "total_credits");
        var used = Number(data, "total_usage");
        if (total is null || used is null)
        {
            return false;
        }

        reading = new ProviderBalanceReading(total - used, total, used, "USD", DateTimeOffset.UtcNow, null);
        return true;
    }

    /// <summary>
    /// DeepSeek <c>GET /user/balance</c>: one entry per currency, amounts as strings. The USD
    /// entry is preferred; an account topped up in another currency is reported in that currency.
    /// </summary>
    public static bool TryParseDeepSeek(System.Text.Json.JsonElement root, out ProviderBalanceReading reading)
    {
        reading = null!;
        if (root.ValueKind != System.Text.Json.JsonValueKind.Object ||
            !root.TryGetProperty("balance_infos", out var infos) ||
            infos.ValueKind != System.Text.Json.JsonValueKind.Array)
        {
            return false;
        }

        ProviderBalanceReading? first = null;
        foreach (var info in infos.EnumerateArray())
        {
            if (info.ValueKind != System.Text.Json.JsonValueKind.Object || Number(info, "total_balance") is not { } balance)
            {
                continue;
            }

            var currency = info.TryGetProperty("currency", out var c) && c.ValueKind == System.Text.Json.JsonValueKind.String
                ? c.GetString() ?? "USD"
                : "USD";
            var parsed = new ProviderBalanceReading(balance, null, null, currency.ToUpperInvariant(), DateTimeOffset.UtcNow, null);
            if (string.Equals(currency, "USD", StringComparison.OrdinalIgnoreCase))
            {
                reading = parsed;
                return true;
            }

            first ??= parsed;
        }

        if (first is null)
        {
            return false;
        }

        reading = first;
        return true;
    }

    private static bool TryData(System.Text.Json.JsonElement root, out System.Text.Json.JsonElement data)
    {
        data = default;
        return root.ValueKind == System.Text.Json.JsonValueKind.Object &&
               root.TryGetProperty("data", out data) &&
               data.ValueKind == System.Text.Json.JsonValueKind.Object;
    }

    /// <summary>Deepgram <c>GET /v1/projects</c>: the id of every project the key can see.</summary>
    public static IReadOnlyList<string> DeepgramProjectIds(System.Text.Json.JsonElement root)
    {
        if (root.ValueKind != System.Text.Json.JsonValueKind.Object ||
            !root.TryGetProperty("projects", out var projects) ||
            projects.ValueKind != System.Text.Json.JsonValueKind.Array)
        {
            return [];
        }

        var ids = new List<string>();
        foreach (var project in projects.EnumerateArray())
        {
            if (project.ValueKind == System.Text.Json.JsonValueKind.Object &&
                project.TryGetProperty("project_id", out var id) &&
                id.ValueKind == System.Text.Json.JsonValueKind.String &&
                !string.IsNullOrWhiteSpace(id.GetString()))
            {
                ids.Add(id.GetString()!);
            }
        }

        return ids;
    }

    /// <summary>
    /// Deepgram <c>GET /v1/projects/{id}/balances</c>: the sum of the project's balances held in
    /// USD. A balance held in hours of audio is not money and is left out.
    /// </summary>
    public static bool TryParseDeepgramBalances(System.Text.Json.JsonElement root, out decimal amount)
    {
        amount = 0m;
        if (root.ValueKind != System.Text.Json.JsonValueKind.Object ||
            !root.TryGetProperty("balances", out var balances) ||
            balances.ValueKind != System.Text.Json.JsonValueKind.Array)
        {
            return false;
        }

        var found = false;
        foreach (var balance in balances.EnumerateArray())
        {
            if (balance.ValueKind != System.Text.Json.JsonValueKind.Object || Number(balance, "amount") is not { } value)
            {
                continue;
            }

            var units = balance.TryGetProperty("units", out var u) && u.ValueKind == System.Text.Json.JsonValueKind.String
                ? u.GetString()
                : "usd";
            if (!string.Equals(units, "usd", StringComparison.OrdinalIgnoreCase))
            {
                continue;
            }

            amount += value;
            found = true;
        }

        return found;
    }

    /// <summary>A number, or a string holding one; anything else is "not reported".</summary>
    private static decimal? Number(System.Text.Json.JsonElement parent, string name)
    {
        if (!parent.TryGetProperty(name, out var element))
        {
            return null;
        }

        if (element.ValueKind == System.Text.Json.JsonValueKind.Number && element.TryGetDecimal(out var number))
        {
            return number;
        }

        return element.ValueKind == System.Text.Json.JsonValueKind.String &&
               decimal.TryParse(
                   element.GetString(),
                   System.Globalization.NumberStyles.Float,
                   System.Globalization.CultureInfo.InvariantCulture,
                   out var parsed)
            ? parsed
            : null;
    }
}
