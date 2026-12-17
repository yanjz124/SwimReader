using System.Collections.Concurrent;

namespace SwimServer;

/// <summary>
/// SFDPS's DROPPED status, and why a flight showed it while plainly airborne.
///
/// <para>DROPPED is real: it is the <c>fdpsFlightStatus</c> attribute, copied as sent. The FIXM
/// US Extension defines it as "data updates terminated before the flight landed; it is unknown
/// whether the flight is still airborne". It does not mean the airplane is on the ground.</para>
///
/// <para><b>The status is per center, and we kept one.</b> Every SFDPS message carries it,
/// position (TH) messages included, and several centers publish on the same GUFI. Measured on
/// RPA4587: ZOB, ZNY and ZID all sent TH; a center that had dropped its track kept sending
/// DROPPED beside the others' ACTIVE, and our single field took whichever arrived last, so the
/// flight flipped between ACTIVE and DROPPED every few seconds. A center's own DROPPED is only
/// that center's view, so it does not override another center's ACTIVE seen within
/// <see cref="ActiveWindow"/>; the flight reads ACTIVE with <see cref="FlightState.StatusInferred"/>
/// set. Any other status (COMPLETED, CANCELLED, PROPOSED, ACTIVE) is taken as sent.</para>
///
/// <para>A first version instead restored ACTIVE after radar fixes arrived following a drop. That
/// was wrong: the dropping center's own TH carry positions, so it "resumed" on its own DROPPED
/// messages (771 flips in five minutes on the live feed).</para>
/// </summary>
static class DroppedStatus
{
    public static readonly TimeSpan ActiveWindow = TimeSpan.FromSeconds(60);
    /// <summary>DROPPED messages that were not applied because another center was ACTIVE.</summary>
    public static long HeldActive;

    public static void OnStatus(FlightState s, string status, string? center, DateTime nowUtc)
    {
        var key = string.IsNullOrEmpty(center) ? "?" : center;
        s.StatusByCenter[key] = new CenterStatus(status, nowUtc);
        if (status == "DROPPED" && ActiveElsewhere(s, key, nowUtc))
        {
            s.FlightStatus = "ACTIVE";
            s.StatusInferred = true;
            Interlocked.Increment(ref HeldActive);
            return;
        }
        s.FlightStatus = status;
        s.StatusInferred = false;
    }

    static bool ActiveElsewhere(FlightState s, string center, DateTime nowUtc)
    {
        foreach (var (c, st) in s.StatusByCenter)
            if (c != center && st.Status == "ACTIVE" && nowUtc - st.At <= ActiveWindow) return true;
        return false;
    }
}

readonly record struct CenterStatus(string Status, DateTime At);
