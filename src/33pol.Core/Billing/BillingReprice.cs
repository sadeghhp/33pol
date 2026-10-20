namespace Pol33.Core.Billing;

/// <summary>
/// A request to price a model's stored usage again at its current rate card: every request the
/// ledger holds for the model on the UTC days <paramref name="From"/> to <paramref name="To"/>,
/// both included.
/// </summary>
/// <param name="DryRun">Report what would change and write nothing.</param>
public sealed record BillingRepriceRequest(string ModelId, DateOnly From, DateOnly To, bool DryRun);

/// <summary>The new price of one ledger row.</summary>
public sealed record BillingEventCostUpdate(Guid EventId, decimal InputCost, decimal OutputCost, decimal TotalCost);

/// <summary>What a reprice found, and what it changed when it was not a dry run.</summary>
public sealed class BillingRepriceReport
{
    public required string ModelId { get; init; }

    public DateOnly From { get; init; }

    public DateOnly To { get; init; }

    public bool DryRun { get; init; }

    /// <summary>Whether the new costs were written.</summary>
    public bool Applied { get; init; }

    public required RateCardRecord RateCard { get; init; }

    /// <summary>Ledger rows for the model in the range.</summary>
    public int Events { get; init; }

    /// <summary>Rows whose cost changes.</summary>
    public int Repriced { get; init; }

    /// <summary>Rows left alone because the upstream reported what it charged; that figure is the invoice.</summary>
    public int SkippedReported { get; init; }

    /// <summary>Rows with no token split to price (an upstream that reported only a total, or nothing).</summary>
    public int SkippedNoTokens { get; init; }

    /// <summary>Repriced rows that ran in the serving provider's peak hours, priced at its peak rate.</summary>
    public int PeakEvents { get; init; }

    public long PromptTokens { get; init; }

    public long CachedPromptTokens { get; init; }

    public long CompletionTokens { get; init; }

    /// <summary>Stored cost of the rows in the range before the reprice.</summary>
    public decimal OldTotalUsd { get; init; }

    /// <summary>Their cost at the current rate card (rows that were skipped keep their stored cost).</summary>
    public decimal NewTotalUsd { get; init; }

    public required IReadOnlyList<BillingRepriceDay> Daily { get; init; }

    public required IReadOnlyList<BillingRepriceTenant> ByTenant { get; init; }
}

public sealed record BillingRepriceDay(DateOnly Date, int Events, decimal OldUsd, decimal NewUsd);

/// <param name="TenantId">Null for keyless traffic.</param>
public sealed record BillingRepriceTenant(Guid? TenantId, int Events, decimal OldUsd, decimal NewUsd);

/// <summary>Thrown for a reprice that cannot run as asked; carries the status to answer with.</summary>
public sealed class BillingRepriceException(string message, int statusCode = 400) : Exception(message)
{
    public int StatusCode { get; } = statusCode;
}
