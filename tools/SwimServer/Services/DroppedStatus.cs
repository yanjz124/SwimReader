namespace SwimServer;

/// <summary>
/// SFDPS's DROPPED status, and why an airborne flight showed it.
///
/// <para>DROPPED is real: it is the <c>fdpsFlightStatus</c> attribute, copied as sent and kept
/// as sent in <see cref="FlightState.FlightStatus"/>. The FIXM US Extension defines it as "data
/// updates terminated before the flight landed; it is unknown whether the flight is still
/// airborne".</para>
///
/// <para><b>On the live feed it also appears while updates continue.</b> Measured on DAL459
/// (KSEA-KBOS, FL350): ZLC sent a CL as it released the flight plan after handing off, and from
/// then on every TH from ZMP, the center controlling the flight (ZMP/23) with a fix every 12 s,
/// carried DROPPED. The status in each message is SFDPS's one status for the flight, not that
/// center's view, and nothing re-stated ACTIVE.</para>
///
/// <para>So for DISPLAY a DROPPED flight reads ACTIVE (with <c>statusInferred</c> set) while radar
/// positions have kept arriving for at least <see cref="TrackedFor"/> after we got the drop and
/// the latest is under <see cref="FreshFor"/> old. Server logic keeps reading the raw value.</para>
///
/// <para>Two earlier versions were wrong and are worth not repeating: restoring ACTIVE in the
/// state after two fixes flipped back on the very next TH (which carries DROPPED again), 771
/// times in five minutes; and reading the flips as per-center statuses was a misreading of
/// those flips.</para>
/// </summary>
static class DroppedStatus
{
    public static readonly TimeSpan TrackedFor = TimeSpan.FromSeconds(30);
    public static readonly TimeSpan FreshFor = TimeSpan.FromSeconds(30);

    /// <summary>A message carried <c>fdpsFlightStatus</c>; stored as sent.</summary>
    public static void OnStatus(FlightState s, string status, DateTime nowUtc)
    {
        if (status == "DROPPED") s.DroppedAt ??= nowUtc;
        else s.DroppedAt = null;
        s.FlightStatus = status;
    }

    /// <summary>DROPPED, but radar positions are still arriving well after the drop.</summary>
    public static bool StillTracked(FlightState s, DateTime nowUtc) =>
        s.FlightStatus == "DROPPED"
        && s.DroppedAt is { } d
        && s.LastPositionTime - d >= TrackedFor
        && nowUtc - s.LastPositionTime <= FreshFor;

    /// <summary>The status to show: ACTIVE for a DROPPED flight that is still being tracked.</summary>
    public static string? Display(FlightState s, DateTime nowUtc) =>
        StillTracked(s, nowUtc) ? "ACTIVE" : s.FlightStatus;
}
