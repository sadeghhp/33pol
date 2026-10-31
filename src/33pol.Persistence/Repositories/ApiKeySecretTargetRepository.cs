using Microsoft.EntityFrameworkCore;
using Pol33.Core.Abstractions;
using Pol33.Core.Identity;
using Pol33.Persistence.Entities;

namespace Pol33.Persistence.Repositories;

public sealed class ApiKeySecretTargetRepository : IApiKeySecretTargetRepository
{
    private readonly GatewayDbContext _db;

    public ApiKeySecretTargetRepository(GatewayDbContext db) => _db = db;

    public async Task<ApiKeySecretTarget?> GetAsync(Guid apiKeyId, CancellationToken cancellationToken = default)
    {
        var entity = await _db.ApiKeySecretTargets
            .AsNoTracking()
            .FirstOrDefaultAsync(t => t.ApiKeyId == apiKeyId, cancellationToken);
        return entity is null ? null : ToRecord(entity);
    }

    public async Task<IReadOnlyList<ApiKeySecretTarget>> ListByTenantAsync(
        Guid tenantId,
        CancellationToken cancellationToken = default)
    {
        var entities = await _db.ApiKeySecretTargets
            .AsNoTracking()
            .Where(t => t.TenantId == tenantId)
            .ToListAsync(cancellationToken);
        return entities.Select(ToRecord).ToList();
    }

    public async Task<ApiKeySecretTarget> SetAsync(ApiKeySecretTarget target, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(target);

        var entity = await _db.ApiKeySecretTargets
            .FirstOrDefaultAsync(t => t.ApiKeyId == target.ApiKeyId, cancellationToken);
        if (entity is null)
        {
            entity = new ApiKeySecretTargetEntity
            {
                ApiKeyId = target.ApiKeyId,
                SecretPath = target.SecretPath,
                SecretName = target.SecretName,
            };
            _db.ApiKeySecretTargets.Add(entity);
        }

        entity.TenantId = target.TenantId;
        entity.ProjectId = target.ProjectId;
        entity.Environment = target.Environment;
        entity.SecretPath = target.SecretPath;
        entity.SecretName = target.SecretName;
        entity.UpdatedAt = target.UpdatedAt;
        entity.LastPushedAt = target.LastPushedAt;
        entity.LastPushedKeyPrefix = target.LastPushedKeyPrefix;

        await _db.SaveChangesAsync(cancellationToken);
        return ToRecord(entity);
    }

    public async Task<bool> DeleteAsync(Guid apiKeyId, CancellationToken cancellationToken = default)
    {
        var entity = await _db.ApiKeySecretTargets
            .FirstOrDefaultAsync(t => t.ApiKeyId == apiKeyId, cancellationToken);
        if (entity is null)
        {
            return false;
        }

        _db.ApiKeySecretTargets.Remove(entity);
        await _db.SaveChangesAsync(cancellationToken);
        return true;
    }

    public async Task<ApiKeySecretTarget> MoveAsync(
        Guid fromApiKeyId,
        Guid toApiKeyId,
        DateTimeOffset pushedAt,
        string pushedKeyPrefix,
        CancellationToken cancellationToken = default)
    {
        var source = await _db.ApiKeySecretTargets
            .FirstOrDefaultAsync(t => t.ApiKeyId == fromApiKeyId, cancellationToken)
            ?? throw new KeyNotFoundException($"API key '{fromApiKeyId}' has no secret target.");

        var existing = await _db.ApiKeySecretTargets
            .FirstOrDefaultAsync(t => t.ApiKeyId == toApiKeyId, cancellationToken);
        if (existing is not null)
        {
            _db.ApiKeySecretTargets.Remove(existing);
        }

        // The primary key is the key id, so a move is a remove and an insert in one save.
        var moved = new ApiKeySecretTargetEntity
        {
            ApiKeyId = toApiKeyId,
            TenantId = source.TenantId,
            ProjectId = source.ProjectId,
            Environment = source.Environment,
            SecretPath = source.SecretPath,
            SecretName = source.SecretName,
            UpdatedAt = source.UpdatedAt,
            LastPushedAt = pushedAt,
            LastPushedKeyPrefix = pushedKeyPrefix,
        };
        _db.ApiKeySecretTargets.Remove(source);
        _db.ApiKeySecretTargets.Add(moved);

        await _db.SaveChangesAsync(cancellationToken);
        return ToRecord(moved);
    }

    private static ApiKeySecretTarget ToRecord(ApiKeySecretTargetEntity entity) =>
        new(
            entity.ApiKeyId,
            entity.TenantId,
            entity.ProjectId,
            entity.Environment,
            entity.SecretPath,
            entity.SecretName,
            entity.UpdatedAt,
            entity.LastPushedAt,
            entity.LastPushedKeyPrefix);
}
