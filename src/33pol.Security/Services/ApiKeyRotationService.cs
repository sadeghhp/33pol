using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Pol33.Core.Abstractions;
using Pol33.Core.Identity;
using Pol33.Core.Models;
using Pol33.Core.RateLimiting;
using Pol33.Security.Configuration;
using Pol33.Security.Secrets;

namespace Pol33.Security.Services;

/// <summary>
/// Key rotation: a successor with the same settings, its value written to Infisical, and the old
/// key left to run out after a grace window. See <see cref="IApiKeyRotationService.RotateAsync"/>.
/// </summary>
public sealed class ApiKeyRotationService : IApiKeyRotationService
{
    private readonly IAdminKeyService _adminKeys;
    private readonly IApiKeyRepository _apiKeys;
    private readonly IApiKeyValidator _validator;
    private readonly IApiKeyLifecycleEventRepository _lifecycle;
    private readonly IApiKeyModelGrantRepository _keyGrants;
    private readonly IProviderAccessRepository _providerAccess;
    private readonly IApiKeySecretTargetRepository _targets;
    private readonly ISecretStoreWriter _secretStore;
    private readonly IModelGrantService _grantService;
    private readonly IRateLimitConfigAdminService? _rateLimits;
    private readonly InfisicalOptions _options;
    private readonly TimeProvider _time;
    private readonly ILogger<ApiKeyRotationService> _logger;

    public ApiKeyRotationService(
        IAdminKeyService adminKeys,
        IApiKeyRepository apiKeys,
        IApiKeyValidator validator,
        IApiKeyLifecycleEventRepository lifecycle,
        IApiKeyModelGrantRepository keyGrants,
        IProviderAccessRepository providerAccess,
        IApiKeySecretTargetRepository targets,
        ISecretStoreWriter secretStore,
        IModelGrantService grantService,
        IOptions<InfisicalOptions> options,
        ILogger<ApiKeyRotationService> logger,
        IRateLimitConfigAdminService? rateLimits = null,
        TimeProvider? time = null)
    {
        _adminKeys = adminKeys;
        _apiKeys = apiKeys;
        _validator = validator;
        _lifecycle = lifecycle;
        _keyGrants = keyGrants;
        _providerAccess = providerAccess;
        _targets = targets;
        _secretStore = secretStore;
        _grantService = grantService;
        _options = options.Value;
        _logger = logger;
        // Optional: without a database-backed rate-limit store there are no per-key rules to copy.
        _rateLimits = rateLimits;
        _time = time ?? TimeProvider.System;
    }

    public async Task<ApiKeyRotationResponse> RotateAsync(
        Guid tenantId,
        Guid keyId,
        RotateApiKeyRequest request,
        Guid? actorKeyId,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);

        var old = await RequireTenantKeyAsync(tenantId, keyId, cancellationToken).ConfigureAwait(false);
        var now = _time.GetUtcNow();
        EnsureActive(old, now);

        var grace = ResolveGrace(request.GraceHours);
        if (grace == TimeSpan.Zero && old.Id == actorKeyId)
        {
            // Revoking the key that signed this request would end the operator's session halfway
            // through the rotation, before they have the new value.
            throw ApiKeyLifecycleException.SelfAction("rotate with no grace window");
        }

        var newExpiry = ResolveNewExpiry(old, request.ExpiresAt, now);
        var location = await ResolveLocationAsync(old, request, cancellationToken).ConfigureAwait(false);

        // 1. The successor, with the old key's settings. Nothing outside the gateway knows it yet,
        //    so any failure from here to the secret store write is undone by deleting it.
        var created = await _adminKeys.CreateAsync(
            tenantId,
            new CreateAdminApiKeyRequest
            {
                Role = old.Role,
                Scopes = old.Scopes,
                Label = old.Label,
                Assignee = old.Assignee,
                Description = old.Description,
                CostCenter = old.CostCenter,
                ExpiresAt = newExpiry,
            },
            cancellationToken).ConfigureAwait(false);

        var warnings = new List<string>();
        ApiKeyRotationCopySummary copied;
        try
        {
            copied = await CopySettingsAsync(old, created.Id, grace, warnings, cancellationToken).ConfigureAwait(false);

            // 2. The secret store. Read back inside WriteAsync, so a success here means callers that
            //    reload from Infisical will get the new key.
            if (location is not null)
            {
                await _secretStore.WriteAsync(location, created.Secret, cancellationToken).ConfigureAwait(false);
            }
        }
        catch (Exception ex)
        {
            await DiscardSuccessorAsync(created, tenantId, actorKeyId, ex).ConfigureAwait(false);
            throw;
        }

        // 3. Only now does the old key start running out. From here on a failure must not undo the
        //    successor: its value may already be in Infisical and on its way to the callers.
        var validUntil = grace == TimeSpan.Zero ? now : now + grace;
        var revoked = false;
        try
        {
            if (grace == TimeSpan.Zero)
            {
                // Through the admin service, so the last-admin-key and self-revoke guards apply.
                // The successor already exists, so an admin key is never the tenant's last here.
                await _adminKeys.RevokeAsync(tenantId, old.Id, actorKeyId, cancellationToken).ConfigureAwait(false);
                revoked = true;
            }
            else if (old.ExpiresAt is null || old.ExpiresAt > validUntil)
            {
                await _apiKeys.UpdateMetadataAsync(
                    old.Id,
                    new ApiKeyMetadataUpdate(old.Label, old.Assignee, old.Description, old.CostCenter, validUntil, UpdateExpiry: true),
                    cancellationToken).ConfigureAwait(false);
                _validator.InvalidateCache(old.Id);
            }
            else
            {
                // The old key was due to expire inside the grace window anyway; keep the earlier date.
                validUntil = old.ExpiresAt.Value;
            }

            await _lifecycle.AppendAsync(
                new ApiKeyLifecycleEventRecord(
                    Guid.NewGuid(),
                    old.Id,
                    tenantId,
                    old.KeyPrefix,
                    ApiKeyLifecycleEvent.Rotated,
                    now,
                    old.Label,
                    actorKeyId,
                    HadUsage: old.LastUsedAt is not null),
                cancellationToken).ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogError(
                ex,
                "Rotated API key {OldKeyPrefix} to {NewKeyPrefix}, but could not shorten the old key; it is still valid.",
                old.KeyPrefix,
                created.KeyPrefix);
            warnings.Add(
                $"The new key is in place, but the old key {old.KeyPrefix} could not be expired ({ex.Message}). "
                + "Revoke it by hand once callers use the new key.");
            validUntil = old.ExpiresAt ?? DateTimeOffset.MaxValue;
            revoked = false;
        }

        // 4. The binding follows the successor, so the next rotation targets the right key.
        if (location is not null)
        {
            try
            {
                if (request.SecretTarget is not null)
                {
                    await _targets.SetAsync(
                        ToTarget(created.Id, tenantId, request.SecretTarget, now) with
                        {
                            LastPushedAt = now,
                            LastPushedKeyPrefix = created.KeyPrefix,
                        },
                        cancellationToken).ConfigureAwait(false);
                    await _targets.DeleteAsync(old.Id, cancellationToken).ConfigureAwait(false);
                }
                else
                {
                    await _targets.MoveAsync(old.Id, created.Id, now, created.KeyPrefix, cancellationToken).ConfigureAwait(false);
                }
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                _logger.LogError(ex, "Could not move the secret target of {OldKeyPrefix} to {NewKeyPrefix}.", old.KeyPrefix, created.KeyPrefix);
                warnings.Add($"The secret target was not moved to the new key ({ex.Message}); set it again before the next rotation.");
            }
        }

        _logger.LogInformation(
            "Rotated API key {OldKeyPrefix} to {NewKeyPrefix}; old key valid until {ValidUntil}, secret store {SecretStoreState}.",
            old.KeyPrefix,
            created.KeyPrefix,
            validUntil,
            location is null ? "not written" : location.ToString());

        return new ApiKeyRotationResponse
        {
            OldKeyId = old.Id,
            OldKeyPrefix = old.KeyPrefix,
            OldKeyValidUntil = validUntil,
            OldKeyRevoked = revoked,
            NewKeyId = created.Id,
            NewKeyPrefix = created.KeyPrefix,
            NewKeyExpiresAt = created.ExpiresAt,
            NewKeySecret = location is null ? created.Secret : null,
            SecretStoreUpdated = location is not null,
            SecretLocation = location?.ToString(),
            Copied = copied,
            Warnings = warnings,
        };
    }

    public async Task<ApiKeySecretTargetResponse?> GetSecretTargetAsync(
        Guid tenantId,
        Guid keyId,
        CancellationToken cancellationToken = default)
    {
        await RequireTenantKeyAsync(tenantId, keyId, cancellationToken).ConfigureAwait(false);
        var target = await _targets.GetAsync(keyId, cancellationToken).ConfigureAwait(false);
        return target is null ? null : ToResponse(target);
    }

    public async Task<ApiKeySecretTargetResponse> SetSecretTargetAsync(
        Guid tenantId,
        Guid keyId,
        ApiKeySecretTargetRequest request,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        var key = await RequireTenantKeyAsync(tenantId, keyId, cancellationToken).ConfigureAwait(false);
        if (key.RevokedAt is not null || key.ArchivedAt is not null)
        {
            throw ApiKeyLifecycleException.NotActive("bound to a secret", ApiKeyStatus.Describe(key.ArchivedAt is not null, true, key.ExpiresAt));
        }

        var existing = await _targets.GetAsync(keyId, cancellationToken).ConfigureAwait(false);
        var target = ToTarget(keyId, tenantId, request, _time.GetUtcNow()) with
        {
            LastPushedAt = existing?.LastPushedAt,
            LastPushedKeyPrefix = existing?.LastPushedKeyPrefix,
        };
        var stored = await _targets.SetAsync(target, cancellationToken).ConfigureAwait(false);
        return ToResponse(stored);
    }

    public async Task<bool> DeleteSecretTargetAsync(
        Guid tenantId,
        Guid keyId,
        CancellationToken cancellationToken = default)
    {
        await RequireTenantKeyAsync(tenantId, keyId, cancellationToken).ConfigureAwait(false);
        return await _targets.DeleteAsync(keyId, cancellationToken).ConfigureAwait(false);
    }

    public SecretStoreStatusResponse GetSecretStoreStatus() =>
        new()
        {
            Configured = _secretStore.IsConfigured,
            Kind = _secretStore.Kind,
            SiteUrl = _secretStore.SiteUrl,
            DefaultProjectId = _secretStore.DefaultProjectId,
            DefaultEnvironment = _secretStore.DefaultEnvironment,
            DefaultGraceHours = _options.DefaultGraceHours,
        };

    private async Task<SecretLocation?> ResolveLocationAsync(
        ApiKeyRecord old,
        RotateApiKeyRequest request,
        CancellationToken cancellationToken)
    {
        if (request.SkipSecretStore)
        {
            return null;
        }

        var target = request.SecretTarget is not null
            ? ToTarget(old.Id, old.TenantId, request.SecretTarget, _time.GetUtcNow())
            : await _targets.GetAsync(old.Id, cancellationToken).ConfigureAwait(false);
        if (target is null)
        {
            return null;
        }

        if (!_secretStore.IsConfigured)
        {
            // A key bound to Infisical on a gateway that cannot reach it: say so instead of quietly
            // handing back a value the operator may assume was already pushed.
            throw new ArgumentException(
                "This key has an Infisical secret target, but Infisical is not configured on the gateway "
                + "(Gateway:Infisical). Configure it, or rotate with skipSecretStore to get the new value back instead.");
        }

        // Resolve before anything is created, so a missing default fails the request with nothing to undo.
        return _secretStore.Resolve(target);
    }

    private async Task<ApiKeyRotationCopySummary> CopySettingsAsync(
        ApiKeyRecord old,
        Guid newKeyId,
        TimeSpan grace,
        List<string> warnings,
        CancellationToken cancellationToken)
    {
        var grants = await _keyGrants.ListByApiKeyAsync(old.Id, cancellationToken).ConfigureAwait(false);
        if (grants.Count > 0)
        {
            await _keyGrants.ReplaceForApiKeyAsync(
                newKeyId,
                grants.Select(g => (g.ModelPattern, g.Effect)).ToList(),
                cancellationToken).ConfigureAwait(false);
            _grantService.InvalidateApiKeyGrants(newKeyId);
        }

        var access = (await _providerAccess.ListByTenantAsync(old.TenantId, cancellationToken).ConfigureAwait(false))
            .Where(a => a.ApiKeyId == old.Id)
            .ToList();
        foreach (var row in access)
        {
            await _providerAccess.SetAsync(old.TenantId, newKeyId, row.Provider, row.IsOpen, cancellationToken).ConfigureAwait(false);
            if (row.MonthlyCapUsd is not null)
            {
                await _providerAccess.SetCapAsync(old.TenantId, newKeyId, row.Provider, row.MonthlyCapUsd, cancellationToken).ConfigureAwait(false);
            }
        }

        if (access.Count > 0)
        {
            _grantService.InvalidateProviderAccess(old.TenantId);
            if (access.Any(a => a.MonthlyCapUsd is not null))
            {
                warnings.Add(
                    "Provider caps were copied, but spend so far this month stays on the old key, "
                    + "so the new key starts the month at zero.");
            }
        }

        var rules = await CopyRateLimitRulesAsync(old.Id, newKeyId, cancellationToken).ConfigureAwait(false);
        if (rules > 0 && grace > TimeSpan.Zero)
        {
            warnings.Add(
                "Per-key rate limits apply to each key separately, so during the grace window the old and "
                + "new key together can use up to twice the per-key limit (the tenant limit still holds).");
        }

        return new ApiKeyRotationCopySummary
        {
            ModelGrants = grants.Count,
            ProviderSettings = access.Count,
            RateLimitRules = rules,
        };
    }

    private async Task<int> CopyRateLimitRulesAsync(Guid oldKeyId, Guid newKeyId, CancellationToken cancellationToken)
    {
        if (_rateLimits is null || !_rateLimits.GetWriteAvailability().Writable)
        {
            return 0;
        }

        var oldId = oldKeyId.ToString();
        var newId = newKeyId.ToString().ToLowerInvariant();

        // Two attempts: the rule set is replaced wholesale under a version check, so an admin saving
        // limits at the same moment makes the first attempt stale. A second conflict is reported.
        for (var attempt = 0; ; attempt++)
        {
            var current = _rateLimits.GetCurrent();
            var copies = current.Rules
                .Select(rule => CopyRuleFor(rule, oldId, newId))
                .Where(copy => copy is not null)
                .Select(copy => copy!)
                .ToList();
            if (copies.Count == 0)
            {
                return 0;
            }

            var result = await _rateLimits.UpdateAsync(
                current.Enabled,
                current.AdaptiveEnabled,
                current.Default,
                current.Plans,
                current.Rules.Concat(copies).ToList(),
                current.Version,
                cancellationToken).ConfigureAwait(false);

            if (result.Success)
            {
                return copies.Count;
            }

            if (result.StatusCode != 409 || attempt >= 1)
            {
                throw new InvalidOperationException($"Could not copy the key's rate-limit rules: {result.Message}");
            }
        }
    }

    public static RateLimitRuleDefinition? CopyRuleFor(RateLimitRuleDefinition rule, string oldKeyId, string newKeyId)
    {
        if (string.Equals(rule.Scope, RateLimitScopeNames.ApiKey, StringComparison.OrdinalIgnoreCase) &&
            string.Equals(rule.TargetKey, oldKeyId, StringComparison.OrdinalIgnoreCase))
        {
            return rule with { TargetKey = newKeyId };
        }

        var prefix = oldKeyId + "|";
        if (string.Equals(rule.Scope, RateLimitScopeNames.ApiKeyModel, StringComparison.OrdinalIgnoreCase) &&
            rule.TargetKey.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
        {
            return rule with { TargetKey = newKeyId + "|" + rule.TargetKey[prefix.Length..] };
        }

        return null;
    }

    private async Task DiscardSuccessorAsync(
        AdminApiKeyCreatedResponse created,
        Guid tenantId,
        Guid? actorKeyId,
        Exception cause)
    {
        _logger.LogWarning(
            cause,
            "Rotation failed before the old key was touched; removing the unused successor {NewKeyPrefix}.",
            created.KeyPrefix);

        // Not the request's token: the caller may have given up, and leaving a live, unannounced key
        // behind is worse than finishing the cleanup.
        var cleanup = CancellationToken.None;
        try
        {
            var now = _time.GetUtcNow();
            await _apiKeys.RevokeAsync(created.Id, now, cleanup).ConfigureAwait(false);
            _validator.InvalidateCache(created.Id);
            await _lifecycle.AppendAsync(
                new ApiKeyLifecycleEventRecord(
                    Guid.NewGuid(),
                    created.Id,
                    tenantId,
                    created.KeyPrefix,
                    ApiKeyLifecycleEvent.Deleted,
                    now,
                    created.Label,
                    actorKeyId),
                cleanup).ConfigureAwait(false);
            await RemoveRateLimitRulesAsync(created.Id, cleanup).ConfigureAwait(false);
            // Deleting the row also removes its grants, provider rows and secret target.
            await _apiKeys.DeleteAsync(created.Id, cleanup).ConfigureAwait(false);
            _grantService.InvalidateApiKeyGrants(created.Id);
            _grantService.InvalidateProviderAccess(tenantId);
        }
        catch (Exception ex)
        {
            // Revoked first, so even a half-finished cleanup leaves nothing that authenticates.
            _logger.LogError(ex, "Could not fully remove the unused successor key {NewKeyPrefix}.", created.KeyPrefix);
        }
    }

    /// <summary>
    /// Takes the successor's copied rules out through the rate-limit service rather than leaving
    /// the key delete to drop the rows: the service also refreshes the live configuration, which
    /// would otherwise keep showing (and on the next save, write back) rules for a key that is gone.
    /// </summary>
    private async Task RemoveRateLimitRulesAsync(Guid keyId, CancellationToken cancellationToken)
    {
        if (_rateLimits is null || !_rateLimits.GetWriteAvailability().Writable)
        {
            return;
        }

        var id = keyId.ToString();
        var current = _rateLimits.GetCurrent();
        var kept = current.Rules
            .Where(rule => CopyRuleFor(rule, id, id) is null)
            .ToList();
        if (kept.Count == current.Rules.Count)
        {
            return;
        }

        var result = await _rateLimits.UpdateAsync(
            current.Enabled,
            current.AdaptiveEnabled,
            current.Default,
            current.Plans,
            kept,
            current.Version,
            cancellationToken).ConfigureAwait(false);
        if (!result.Success)
        {
            _logger.LogWarning("Could not remove the rate-limit rules of the discarded key {KeyId}: {Message}", keyId, result.Message);
        }
    }

    private TimeSpan ResolveGrace(double? requestedHours)
    {
        var hours = requestedHours ?? _options.DefaultGraceHours;
        if (double.IsNaN(hours) || hours < 0)
        {
            throw new ArgumentException("graceHours must be zero or more.");
        }

        if (hours > _options.MaxGraceHours)
        {
            throw new ArgumentException($"graceHours may not exceed {_options.MaxGraceHours}.");
        }

        return TimeSpan.FromHours(hours);
    }

    private static DateTimeOffset? ResolveNewExpiry(ApiKeyRecord old, DateTimeOffset? requested, DateTimeOffset now)
    {
        if (requested is { } explicitExpiry)
        {
            if (explicitExpiry <= now)
            {
                throw new ArgumentException("expiresAt must be in the future.");
            }

            return explicitExpiry;
        }

        // Same lifetime as the old key, so a key rotated because it is about to expire does not
        // get a successor that expires on the same day.
        if (old.ExpiresAt is { } oldExpiry && oldExpiry > old.CreatedAt)
        {
            return now + (oldExpiry - old.CreatedAt);
        }

        return null;
    }

    private static void EnsureActive(ApiKeyRecord key, DateTimeOffset now)
    {
        if (key.ArchivedAt is not null || key.RevokedAt is not null || (key.ExpiresAt is { } expiry && expiry <= now))
        {
            throw ApiKeyLifecycleException.NotActive(
                "rotated",
                ApiKeyStatus.Describe(key.ArchivedAt is not null, key.RevokedAt is not null, key.ExpiresAt));
        }
    }

    private static ApiKeySecretTarget ToTarget(Guid keyId, Guid tenantId, ApiKeySecretTargetRequest request, DateTimeOffset now)
    {
        var name = request.SecretName?.Trim();
        if (string.IsNullOrEmpty(name))
        {
            throw new ArgumentException("secretName is required.");
        }

        if (name.Length > 256 || name.Any(c => char.IsWhiteSpace(c) || c == '/'))
        {
            throw new ArgumentException("secretName may not contain spaces or '/' and may be at most 256 characters.");
        }

        var path = InfisicalSecretWriter.NormalizePath(request.SecretPath);
        if (path.Length > 256 || path.Contains("..", StringComparison.Ordinal))
        {
            throw new ArgumentException("secretPath must be a folder path such as /gateway, at most 256 characters.");
        }

        return new ApiKeySecretTarget(
            keyId,
            tenantId,
            Blank(request.ProjectId),
            Blank(request.Environment),
            path,
            name,
            now);
    }

    private ApiKeySecretTargetResponse ToResponse(ApiKeySecretTarget target)
    {
        string? project = null;
        string? environment = null;
        if (_secretStore.IsConfigured)
        {
            try
            {
                var resolved = _secretStore.Resolve(target);
                project = resolved.ProjectId;
                environment = resolved.Environment;
            }
            catch (ArgumentException)
            {
                // Left null: the console shows the binding as incomplete.
            }
        }

        return new ApiKeySecretTargetResponse
        {
            ApiKeyId = target.ApiKeyId,
            ProjectId = target.ProjectId,
            Environment = target.Environment,
            SecretPath = target.SecretPath,
            SecretName = target.SecretName,
            ResolvedProjectId = project,
            ResolvedEnvironment = environment,
            UpdatedAt = target.UpdatedAt,
            LastPushedAt = target.LastPushedAt,
            LastPushedKeyPrefix = target.LastPushedKeyPrefix,
        };
    }

    private async Task<ApiKeyRecord> RequireTenantKeyAsync(Guid tenantId, Guid keyId, CancellationToken cancellationToken)
    {
        var record = await _apiKeys.GetByIdAsync(keyId, cancellationToken).ConfigureAwait(false)
            ?? throw new KeyNotFoundException($"API key '{keyId}' was not found.");

        if (record.TenantId != tenantId)
        {
            throw new UnauthorizedAccessException("API key does not belong to the current tenant.");
        }

        return record;
    }

    private static string? Blank(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();
}
