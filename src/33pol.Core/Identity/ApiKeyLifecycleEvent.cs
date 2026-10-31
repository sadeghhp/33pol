namespace Pol33.Core.Identity;

/// <summary>
/// A transition in an API key's life, recorded in <c>api_key_lifecycle_events</c>.
/// </summary>
/// <remarks>
/// These rows outlive the key: a permanently deleted key leaves its <see cref="Deleted"/> tombstone
/// behind so the history of a credential that once existed remains answerable. That is why the
/// lifecycle table carries snapshots of the prefix and label rather than a foreign key.
/// </remarks>
public enum ApiKeyLifecycleEvent
{
    Created,
    Revoked,
    Archived,
    Unarchived,
    Deleted,

    /// <summary>The key left this tenant for another. Recorded under the tenant it left.</summary>
    MovedOut,

    /// <summary>The key arrived from another tenant. Recorded under the tenant it joined.</summary>
    MovedIn,

    /// <summary>
    /// The key was replaced by a successor. Recorded on the old key; it keeps working until its
    /// grace window ends (its new expiry), or is revoked at once when the grace window is zero.
    /// </summary>
    Rotated,
}
