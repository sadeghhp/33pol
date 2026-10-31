namespace Pol33.Persistence.Entities;

/// <summary>Where a key's secret value lives outside the gateway. One row per key at most.</summary>
public sealed class ApiKeySecretTargetEntity
{
    /// <summary>Primary key and foreign key: a key has one binding, and loses it when deleted.</summary>
    public Guid ApiKeyId { get; set; }

    public ApiKeyEntity ApiKey { get; set; } = null!;

    public Guid TenantId { get; set; }

    public string? ProjectId { get; set; }

    public string? Environment { get; set; }

    public required string SecretPath { get; set; }

    public required string SecretName { get; set; }

    public DateTimeOffset UpdatedAt { get; set; }

    public DateTimeOffset? LastPushedAt { get; set; }

    public string? LastPushedKeyPrefix { get; set; }
}
