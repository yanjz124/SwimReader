namespace SwimServer;

/// <summary>
/// How long a flight is kept after SFDPS stops sending anything about it. The rule is 60 minutes
/// since the last message, which is right for a flight in the air but drops a proposed plan whose
/// departure is delayed: SFDPS sends nothing between the plan being filed and the aircraft taking
/// off, so a flight filed an hour early, or held at the gate, vanished from the FDIO strips, the
/// EDST departure list and track pages while it was still on the ground (JIA5530 at PHL,
/// 2026-12-20: filed 2052Z for P2150, PDC 2120Z, purged 2152Z, still at the gate at 2340Z).
/// A proposed plan is kept until <see cref="ProposedKeepHours"/> past its proposed time. ERAM's
/// own removal interval for proposed plans is adaptation and not published; this one is ours.
/// </summary>
internal static class FlightRetention
{
    /// <summary>Hours past the proposed departure time a plan that has not departed is kept.</summary>
    public const int ProposedKeepHours = 3;
    /// <summary>Hours with no message at all after which even a proposed plan is let go.</summary>
    public const int ProposedMaxIdleHours = 8;

    public static bool KeepProposed(FlightState f, DateTime now)
    {
        if (!string.Equals(f.FlightStatus, "PROPOSED", StringComparison.OrdinalIgnoreCase)) return false;
        if (!string.IsNullOrEmpty(f.ActualDepartureTime) || f.LastPositionTime != default) return false;
        if (now - f.LastSeen > TimeSpan.FromHours(ProposedMaxIdleHours)) return false;
        // The proposed time is the coordination time when the coordination fix is the origin.
        if (!FdioStrips.SameAirport(f.CoordinationFix, f.Origin)) return false;
        return EdstLists.ParseUtc(f.CoordinationTime) is DateTime p && now < p.AddHours(ProposedKeepHours);
    }
}
