using SwimReader.Core.Events;

namespace SwimReader.Server.AdsbFi;

/// <summary>
/// The position/altitude gate behind the squawk and position-only enrichment tiers, with every
/// candidate moved to the TRACON track's own time before it is measured.
///
/// <para><b>Why the time alignment is the whole point.</b> The gate is 1.5 NM for position-only
/// matches, and every candidate source hands over a position that is already old by the time it
/// is matched: an ADS-B region sweep is fetched once and then held for the whole refresh
/// interval (60 s), plus its own <c>seen_pos</c>; SFDPS lags its radar fix by a few seconds to a
/// minute; a neighbouring facility's track is kept for two minutes after its last report. At
/// 150 kt, 36 s is 1.5 NM. So comparing raw positions made the position tier close to a coin
/// flip: a real match fell outside the gate about half the time (counted as "no candidate"),
/// and, worse, a stale ADS-B position of one aircraft could sit exactly where a different,
/// non-ADS-B target now is, and be handed over as its callsign with nothing to contradict it.
/// The decline-on-ambiguity rule cannot catch that, because the real aircraft is no longer in the
/// gate to make it ambiguous.</para>
///
/// <para>Each candidate is therefore dead-reckoned along its own ground track and speed (and its
/// altitude along its vertical rate) to the track's fix time. A candidate whose age is unknown,
/// or older than <see cref="MaxAgeSec"/>, or that has no velocity and is more than
/// <see cref="MaxAgeWithoutVelocitySec"/> off, is not a candidate at all: a position that cannot
/// be placed in time is not evidence of where anything is now.</para>
/// </summary>
internal static class EnrichmentGate
{
    /// <summary>Oldest candidate position that may be projected. A region refresh is held for
    /// 60 s and <c>seen_pos</c> adds a few more; beyond that, straight-line dead reckoning in a
    /// terminal area (turns, vectors, pattern work) is not worth trusting with a 1.5 NM gate.</summary>
    internal const double MaxAgeSec = 75;

    /// <summary>Without a velocity a position can only be used close to when it was true.</summary>
    internal const double MaxAgeWithoutVelocitySec = 10;

    /// <summary>Largest altitude change the vertical rate is allowed to project.</summary>
    private const int MaxAltProjectionFeet = 3000;

    /// <summary>The instant a TRACON track's position was true.</summary>
    internal static DateTime TrackTime(TrackPositionEvent track) => track.FixTime ?? track.Timestamp;

    /// <summary>
    /// Where <paramref name="ac"/> was at <paramref name="at"/>, or false if its position cannot
    /// be placed in time (no position, unknown age, too old, or too old to use without velocity).
    /// <paramref name="alt"/> is null when the candidate reports no altitude.
    /// </summary>
    internal static bool Project(AdsbFiAircraft ac, DateTime at,
        out double lat, out double lon, out int? alt)
    {
        lat = lon = 0; alt = null;
        if (!ac.Lat.HasValue || !ac.Lon.HasValue || !ac.PositionTime.HasValue) return false;

        var dt = (at - ac.PositionTime.Value).TotalSeconds;
        if (Math.Abs(dt) > MaxAgeSec) return false;

        lat = ac.Lat.Value;
        lon = ac.Lon.Value;
        alt = ac.ParsedAltBaro;

        var hasVelocity = ac.GroundSpeed.HasValue && ac.Track.HasValue;
        if (!hasVelocity)
            return Math.Abs(dt) <= MaxAgeWithoutVelocitySec;

        var nm = ac.GroundSpeed!.Value * dt / 3600.0;
        if (nm != 0)
        {
            var brg = ac.Track!.Value * Math.PI / 180;
            lat += nm * Math.Cos(brg) / 60.0;
            var cosLat = Math.Cos(ac.Lat.Value * Math.PI / 180);
            if (Math.Abs(cosLat) > 1e-6)
                lon += nm * Math.Sin(brg) / (60.0 * cosLat);
        }

        if (alt.HasValue && ac.BaroRate is { } fpm && fpm != 0)
        {
            var dAlt = (int)Math.Round(fpm * dt / 60.0);
            alt += Math.Clamp(dAlt, -MaxAltProjectionFeet, MaxAltProjectionFeet);
        }
        return true;
    }

    /// <summary>
    /// Every candidate inside the gate at the track's own time, nearest first.
    ///
    /// <para>TAIS reports altitude 0 to mean "no Mode-C data" (a primary-only return), NOT ground
    /// level, so the altitude test is skipped for those rather than comparing against 0 and
    /// rejecting every airborne candidate.</para>
    ///
    /// <para>A tagged track from the SAME facility is not independent evidence — it is this
    /// facility's own radar picture, so a hit means two of its tracks are within the gate of each
    /// other, which is a duplicate or a genuinely different airplane, never a correlation.</para>
    /// </summary>
    internal static List<AdsbFiAircraft> Within(
        IEnumerable<AdsbFiAircraft> candidates, TrackPositionEvent track, double nm, int feet,
        out int unplaceable)
    {
        unplaceable = 0;
        var at = TrackTime(track);
        var hasAltitude = track.AltitudeFeet is > 0;
        var hits = new List<(AdsbFiAircraft Ac, double Nm)>();

        foreach (var ac in candidates)
        {
            if (ac.SyntheticFacility is { } sf && sf == track.Facility) continue;
            if (!Project(ac, at, out var lat, out var lon, out var alt))
            {
                if (ac.Lat.HasValue) unplaceable++;
                continue;
            }
            var d = GeoDistanceNm(track.Position.Latitude, track.Position.Longitude, lat, lon);
            if (d > nm) continue;
            if (hasAltitude && (!alt.HasValue || Math.Abs(alt.Value - track.AltitudeFeet!.Value) > feet))
                continue;
            hits.Add((ac, d));
        }

        return hits.OrderBy(h => h.Nm).Select(h => h.Ac).ToList();
    }

    internal static double GeoDistanceNm(double lat1, double lon1, double lat2, double lon2)
    {
        const double R = 3440.065; // Earth radius in NM
        var dLat = (lat2 - lat1) * Math.PI / 180;
        var dLon = (lon2 - lon1) * Math.PI / 180;
        var a = Math.Sin(dLat / 2) * Math.Sin(dLat / 2) +
                Math.Cos(lat1 * Math.PI / 180) * Math.Cos(lat2 * Math.PI / 180) *
                Math.Sin(dLon / 2) * Math.Sin(dLon / 2);
        return R * 2 * Math.Atan2(Math.Sqrt(a), Math.Sqrt(1 - a));
    }
}
