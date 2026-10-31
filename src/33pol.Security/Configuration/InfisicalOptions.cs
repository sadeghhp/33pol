namespace Pol33.Security.Configuration;

/// <summary>
/// The Infisical instance key rotation writes new key values to. Rotation still works without it;
/// the new value is then only returned to the operator.
/// </summary>
/// <remarks>
/// Authentication is an Infisical machine identity with Universal Auth. Give that identity write
/// access only to the folders that hold gateway keys: anything it can write, an operator of this
/// gateway can overwrite with a rotation.
/// </remarks>
public sealed class InfisicalOptions
{
    public const string SectionName = "Gateway:Infisical";

    /// <summary>Base URL, e.g. <c>https://infisical.example.com</c> (no <c>/api</c>).</summary>
    public string? SiteUrl { get; set; }

    /// <summary>Universal Auth client id of the machine identity.</summary>
    public string? ClientId { get; set; }

    /// <summary>Universal Auth client secret. Pass it as an environment variable, never in a file in Git.</summary>
    public string? ClientSecret { get; set; }

    /// <summary>Project used when a key's binding names none.</summary>
    public string? DefaultProjectId { get; set; }

    /// <summary>Environment slug used when a key's binding names none, e.g. <c>prod</c>.</summary>
    public string? DefaultEnvironment { get; set; }

    /// <summary>How long a rotated key keeps working when the request does not say.</summary>
    public double DefaultGraceHours { get; set; } = 24;

    /// <summary>Upper bound on the grace window, so a typo cannot leave the old key alive for a year.</summary>
    public double MaxGraceHours { get; set; } = 24 * 30;

    public int TimeoutSeconds { get; set; } = 15;

    public bool IsConfigured =>
        !string.IsNullOrWhiteSpace(SiteUrl) &&
        !string.IsNullOrWhiteSpace(ClientId) &&
        !string.IsNullOrWhiteSpace(ClientSecret);
}
