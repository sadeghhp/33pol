using Pol33.Core.Models;

namespace Pol33.Core.Abstractions;

/// <summary>
/// Replaces a key with a successor that has the same settings, writes the successor's value to the
/// secret store the callers read, and lets the old key run out after a grace window.
/// </summary>
public interface IApiKeyRotationService
{
    /// <summary>
    /// Rotates the key. Order: create the successor and copy its settings, write the secret store,
    /// and only then shorten the old key. If anything before the last step fails the successor is
    /// removed and the old key is left exactly as it was.
    /// </summary>
    /// <exception cref="KeyNotFoundException">No such key.</exception>
    /// <exception cref="UnauthorizedAccessException">The key belongs to another tenant.</exception>
    /// <exception cref="Identity.ApiKeyLifecycleException">The key is revoked, archived or expired, or the rotation would lock the caller out.</exception>
    /// <exception cref="ArgumentException">Bad grace window, expiry or secret target.</exception>
    /// <exception cref="SecretStoreException">The secret store refused the new value; nothing was changed.</exception>
    Task<ApiKeyRotationResponse> RotateAsync(
        Guid tenantId,
        Guid keyId,
        RotateApiKeyRequest request,
        Guid? actorKeyId,
        CancellationToken cancellationToken = default);

    Task<ApiKeySecretTargetResponse?> GetSecretTargetAsync(
        Guid tenantId,
        Guid keyId,
        CancellationToken cancellationToken = default);

    Task<ApiKeySecretTargetResponse> SetSecretTargetAsync(
        Guid tenantId,
        Guid keyId,
        ApiKeySecretTargetRequest request,
        CancellationToken cancellationToken = default);

    Task<bool> DeleteSecretTargetAsync(
        Guid tenantId,
        Guid keyId,
        CancellationToken cancellationToken = default);

    SecretStoreStatusResponse GetSecretStoreStatus();
}
