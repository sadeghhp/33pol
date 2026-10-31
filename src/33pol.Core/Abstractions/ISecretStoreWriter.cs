using Pol33.Core.Identity;

namespace Pol33.Core.Abstractions;

/// <summary>
/// Writes a key's new secret value to the external secret store the callers read from (Infisical).
/// </summary>
public interface ISecretStoreWriter
{
    /// <summary>False when no secret store is configured; rotation then only returns the new value.</summary>
    bool IsConfigured { get; }

    /// <summary>Short name of the store, for messages and the console (<c>infisical</c>).</summary>
    string Kind { get; }

    /// <summary>Base URL of the store, for display only; null when not configured.</summary>
    string? SiteUrl { get; }

    string? DefaultProjectId { get; }

    string? DefaultEnvironment { get; }

    /// <summary>
    /// Fills the configured defaults into <paramref name="target"/>.
    /// </summary>
    /// <exception cref="ArgumentException">A project or environment is missing and has no default.</exception>
    SecretLocation Resolve(ApiKeySecretTarget target);

    /// <summary>
    /// Creates or updates the secret with <paramref name="value"/>, then reads it back and checks it
    /// holds exactly that value.
    /// </summary>
    /// <exception cref="SecretStoreException">The store refused the write or the read-back did not match.</exception>
    Task WriteAsync(SecretLocation location, string value, CancellationToken cancellationToken = default);
}

/// <summary>A secret store call that failed. The message is safe to show: it never holds a secret value.</summary>
public sealed class SecretStoreException : Exception
{
    public SecretStoreException(string message, int? statusCode = null, Exception? inner = null)
        : base(message, inner) => StatusCode = statusCode;

    /// <summary>The store's HTTP status, when it answered.</summary>
    public int? StatusCode { get; }
}
