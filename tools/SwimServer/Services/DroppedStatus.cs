namespace SwimServer;

/// <summary>
/// SFDPS's DROPPED status, and the one case where our copy of it goes stale.
///
/// <para>DROPPED is real: it is the <c>fdpsFlightStatus</c> attribute, copied verbatim. The FIXM
/// US Extension defines it as "data updates terminated before the flight landed; it is unknown
/// whether the flight is still airborne" (left FAA airspace, went VFR, or a center dropped its
/// track at a handoff). It does NOT mean the airplane is on the ground.</para>
///
/// <para>We only change a flight's status when a message carries the attribute, so if radar
/// positions keep arriving on the same GUFI after SFDPS said DROPPED and no message re-states
/// ACTIVE, the record keeps reading DROPPED while it is plainly being tracked, which contradicts
/// the definition above. After <see cref="ResumeFixes"/> radar fixes timed strictly AFTER we
/// received the drop, the status goes back to ACTIVE and <see cref="FlightState.StatusInferred"/>
/// is set so the correction is visible. Fix time, not receipt time, is what is compared: with
/// several SFDPS flows a position from before the drop can be delivered after it, and its fix time
/// (a few seconds older than our receipt) gives it away.</para>
///
/// <para>A DROPPED record that receives no further positions is left alone: that is the case the
/// status describes. The common in-the-air example is the losing center's GUFI at a handoff, while
/// the gaining center tracks the flight under another GUFI (see eram.js activeCallsignSet).</para>
/// </summary>
static class DroppedStatus
{
    public const int ResumeFixes = 2;
    public static long Reverted;

    /// <summary>A message carried <c>fdpsFlightStatus</c>.</summary>
    public static void OnStatus(FlightState s, string status, DateTime nowUtc)
    {
        if (status == "DROPPED")
        {
            if (s.FlightStatus != "DROPPED" || s.DroppedAt is null)
            {
                s.DroppedAt = nowUtc;
                s.FixesAfterDrop = 0;
            }
        }
        else
        {
            s.DroppedAt = null;
            s.FixesAfterDrop = 0;
        }
        s.StatusInferred = false;
        s.FlightStatus = status;
    }

    /// <summary>A radar position was stored. True when this reverted DROPPED to ACTIVE.</summary>
    public static bool OnPosition(FlightState s, DateTime? fixUtc)
    {
        if (s.FlightStatus != "DROPPED" || s.DroppedAt is not { } dropped || fixUtc is not { } fix)
            return false;
        if (fix <= dropped) return false;
        if (++s.FixesAfterDrop < ResumeFixes) return false;
        s.FlightStatus = "ACTIVE";
        s.StatusInferred = true;
        s.DroppedAt = null;
        s.FixesAfterDrop = 0;
        Interlocked.Increment(ref Reverted);
        return true;
    }
}
