namespace Pol33.Core.Billing;

/// <summary>
/// A country's official days off, as its government announces them a year at a time: the holidays
/// and the weekdays joined to them, not the weekend days worked to make up for them.
/// </summary>
public interface IHolidayCalendar
{
    /// <summary>The name configuration refers to it by; one of <see cref="HolidayCalendars"/>.</summary>
    string Name { get; }

    /// <summary>The official days off in <paramref name="year"/>; empty for a year the calendar has no schedule for yet.</summary>
    IReadOnlySet<DateOnly> DaysOff(int year);
}

/// <summary>The holiday calendars a peak-hours schedule can name.</summary>
public static class HolidayCalendars
{
    /// <summary>
    /// Mainland China's public holidays as the State Council arranges them, which DeepSeek's
    /// off-peak days follow. The arrangement is announced late each year for the next.
    /// </summary>
    public const string China = "china";

    public static readonly IReadOnlyList<string> Known = [China];

    public static bool IsKnown(string? name) =>
        Known.Contains(name?.Trim() ?? string.Empty, StringComparer.OrdinalIgnoreCase);
}
