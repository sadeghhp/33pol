using Microsoft.EntityFrameworkCore;
using Pol33.Core.Abstractions;
using Pol33.Core.Identity;
using Pol33.Persistence.Entities;

namespace Pol33.Persistence.Repositories;

public sealed class ProviderAccessRepository : IProviderAccessRepository
{
    private readonly GatewayDbContext _db;

    public ProviderAccessRepository(GatewayDbContext db) => _db = db;

    /// <remarks>
    /// A key's switch counts only while the key is still in the tenant that set it. A key moved to
    /// another tenant starts closed there: the tenant that opened it is not the one now paying.
    /// </remarks>
    public async Task<IReadOnlyList<ProviderAccessRecord>> ListByTenantAsync(
        Guid tenantId,
        CancellationToken cancellationToken = default)
    {
        var entities = await _db.ProviderAccess
            .AsNoTracking()
            .Where(p => p.TenantId == tenantId)
            .Where(p => p.ApiKeyId == null || _db.ApiKeys.Any(k => k.Id == p.ApiKeyId && k.TenantId == tenantId))
            .ToListAsync(cancellationToken);

        return entities
            .Select(p => new ProviderAccessRecord(p.Id, p.TenantId, p.ApiKeyId, p.Provider, p.IsOpen))
            .ToList();
    }

    public async Task<bool> SetAsync(
        Guid tenantId,
        Guid? apiKeyId,
        string provider,
        bool isOpen,
        CancellationToken cancellationToken = default)
    {
        var rows = await _db.ProviderAccess
            .Where(p => p.TenantId == tenantId && p.ApiKeyId == apiKeyId && p.Provider == provider)
            .ToListAsync(cancellationToken);

        var previous = rows.Count > 0 && rows[0].IsOpen;
        var now = DateTimeOffset.UtcNow;

        if (rows.Count == 0)
        {
            _db.ProviderAccess.Add(new ProviderAccessEntity
            {
                Id = Guid.NewGuid(),
                TenantId = tenantId,
                ApiKeyId = apiKeyId,
                Provider = provider,
                IsOpen = isOpen,
                UpdatedAt = now,
            });
        }
        else
        {
            rows[0].IsOpen = isOpen;
            rows[0].UpdatedAt = now;

            // Two writers racing the first write can each have added a row; keep one.
            _db.ProviderAccess.RemoveRange(rows.Skip(1));
        }

        await _db.SaveChangesAsync(cancellationToken);
        return previous;
    }
}
