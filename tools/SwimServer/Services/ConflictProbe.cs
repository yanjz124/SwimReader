namespace SwimServer;

/// <summary>
/// An approximation of ERAM's Automated Problem Detection (the conflict probe behind the red and
/// yellow alert boxes of the D-side Aircraft List and the Graphic Plan Display), built from what
/// SWIM carries. Pure, so the rules can be pinned by tests.
///
/// <para><b>What the real one does</b> (TI 6110.101 3.1.3.2): a red alert means the aircraft is
/// predicted to come within 5 NM of another, a yellow alert between 5 and 12 NM, both within the
/// probe's look-ahead (the GPD can look 20 minutes ahead, 5.1.2). ERAM builds each trajectory
/// from the cleared route, winds and the aircraft's performance model. None of that is published
/// on SWIM.</para>
///
/// <para><b>What this does instead.</b> Each track is projected straight ahead along its SFDPS
/// track velocity, and its altitude moves from the radar (Mode C) altitude to its cleared altitude
/// (the interim altitude if one is assigned, else the assigned altitude) at <see cref="VertFpm"/>.
/// A straight line is a fair stand-in over the first few minutes and a poor one past a turn, so a
/// later alert is less trustworthy than an early one. Because only cleared altitudes are flown,
/// the muted alerts (a conflict during an altitude change not yet cleared) never occur here.</para>
///
/// <para>Two tracks conflict at a step when the horizontal distance is under the alert range and
/// the vertical distance is under the minimum: 1,000 ft, or 2,000 ft above FL410 or when either
/// aircraft is not RVSM approved at FL290 and above (FAA JO 7110.65 4-5-1). Conflicts are not
/// counted while either aircraft is below <see cref="FloorFt"/>: terminal traffic on approach is
/// separated by the TRACON, and a straight-line projection through a final approach only makes
/// noise. VFR aircraft are neither probed nor probed against, as in ERAM.</para>
/// </summary>
internal static class ConflictProbe
{
    public const double RedNm = 5, YellowNm = 12;
    public const int HorizonSec = 20 * 60, StepSec = 10;
    /// <summary>Assumed climb and descent rate. Ours; real performance models vary by type.</summary>
    public const double VertFpm = 2000;
    /// <summary>Below this altitude a conflict is not counted.</summary>
    public const double FloorFt = 3000;

    /// <summary>One probed track. Vx/Vy are knots east and north; altitudes in feet.</summary>
    public sealed record Track(string Key, double Lat, double Lon, double AltFt, double? ClearedFt,
        double Vx, double Vy, bool NonRvsm)
    {
        /// <summary>Points to fly through in order at the track's ground speed, then straight on
        /// along the last leg. Null for the usual straight-line projection. Set by route trials
        /// (<see cref="EdstTrial.ViaPath"/>).</summary>
        public IReadOnlyList<(double Lat, double Lon)>? Path { get; init; }
    }

    /// <summary>One predicted conflict, as seen from the subject. Times are seconds from now.</summary>
    public sealed record Conflict(string Other, bool Red, int StartSec, int EndSec, double MinNm, int MinAtSec,
        int VertFt, double Lat, double Lon, double OtherLat, double OtherLon);

    /// <summary>The track's position and altitude <paramref name="sec"/> seconds ahead.</summary>
    public static (double Lat, double Lon, double Alt) At(Track t, double sec)
    {
        var h = sec / 3600.0;
        var (lat, lon) = t.Path is { Count: > 0 } path ? AlongPath(t, path, Gs(t) * h) : Straight(t.Lat, t.Lon, t.Vx, t.Vy, h);
        var alt = t.AltFt;
        if (t.ClearedFt is double c && Math.Abs(c - alt) > 1)
        {
            var dz = VertFpm * sec / 60.0;
            alt = c > alt ? Math.Min(c, alt + dz) : Math.Max(c, alt - dz);
        }
        return (lat, lon, alt);
    }

    static (double Lat, double Lon) Straight(double lat, double lon, double vx, double vy, double h)
    {
        var cos = Math.Cos(lat * Math.PI / 180);
        return (lat + vy * h / 60.0, lon + (cos > 0.01 ? vx * h / 60.0 / cos : 0));
    }

    /// <summary>The point <paramref name="nm"/> along the path from the track's position, and
    /// past its last point straight on along the last leg.</summary>
    static (double Lat, double Lon) AlongPath(Track t, IReadOnlyList<(double Lat, double Lon)> path, double nm)
    {
        double la = t.Lat, lo = t.Lon;
        foreach (var p in path)
        {
            var leg = Nm(la, lo, p.Lat, p.Lon);
            if (leg >= nm && leg > 1e-6)
            {
                var f = nm / leg;
                return (la + (p.Lat - la) * f, lo + (p.Lon - lo) * f);
            }
            nm -= leg; la = p.Lat; lo = p.Lon;
        }
        // Past the end: keep the heading of the last leg (or the track's own if there is one point).
        double pla = path.Count > 1 ? path[^2].Lat : t.Lat, plo = path.Count > 1 ? path[^2].Lon : t.Lon;
        var last = Nm(pla, plo, la, lo);
        if (last < 1e-6 || nm <= 0) return (la, lo);
        var cos = Math.Cos(la * Math.PI / 180);
        var dn = (la - pla) * 60; var de = (lo - plo) * 60 * cos;
        var dLat = dn / last * nm / 60.0;
        var dLon = cos > 0.01 ? de / last * nm / 60.0 / cos : 0;
        return (la + dLat, lo + dLon);
    }

    public static double Nm(double lat1, double lon1, double lat2, double lon2)
    {
        var dLat = (lat2 - lat1) * 60;
        var dLon = (lon2 - lon1) * 60 * Math.Cos((lat1 + lat2) / 2 * Math.PI / 180);
        return Math.Sqrt(dLat * dLat + dLon * dLon);
    }

    /// <summary>The vertical minimum between two aircraft at these altitudes.</summary>
    public static double VertMin(double a1, double a2, bool nonRvsm1, bool nonRvsm2)
    {
        var hi = Math.Max(a1, a2);
        if (hi > 41000) return 2000;
        if (hi >= 29000 && (nonRvsm1 || nonRvsm2)) return 2000;
        return 1000;
    }

    static double Gs(Track t) => Math.Sqrt(t.Vx * t.Vx + t.Vy * t.Vy);

    /// <summary>
    /// Every conflict between <paramref name="subject"/> and the other tracks within the
    /// look-ahead, at most one per other aircraft (red if it ever comes within 5 NM, else yellow).
    /// </summary>
    public static List<Conflict> Probe(Track subject, IEnumerable<Track> others, int horizonSec = HorizonSec)
    {
        var outp = new List<Conflict>();
        var gs = Gs(subject);
        foreach (var o in others)
        {
            if (ReferenceEquals(o, subject) || string.Equals(o.Key, subject.Key, StringComparison.OrdinalIgnoreCase)) continue;
            // Two aircraft cannot close faster than the sum of their speeds.
            var reach = (gs + Gs(o)) * horizonSec / 3600.0 + YellowNm;
            if (Nm(subject.Lat, subject.Lon, o.Lat, o.Lon) > reach) continue;
            var c = Pair(subject, o, horizonSec);
            if (c is not null) outp.Add(c);
        }
        return outp.OrderBy(c => c.Red ? 0 : 1).ThenBy(c => c.StartSec).ToList();
    }

    static Conflict? Pair(Track a, Track b, int horizonSec)
    {
        int start = -1, end = -1, minAt = 0, vert = 0;
        double min = double.MaxValue;
        bool red = false;
        (double Lat, double Lon, double Alt) sa = default, sb = default;
        for (var s = 0; s <= horizonSec; s += StepSec)
        {
            var pa = At(a, s);
            var pb = At(b, s);
            if (pa.Alt < FloorFt || pb.Alt < FloorFt) continue;
            var dz = Math.Abs(pa.Alt - pb.Alt);
            if (dz >= VertMin(pa.Alt, pb.Alt, a.NonRvsm, b.NonRvsm)) continue;
            var d = Nm(pa.Lat, pa.Lon, pb.Lat, pb.Lon);
            if (d >= YellowNm) continue;
            if (start < 0) { start = s; sa = pa; sb = pb; }
            end = s;
            if (d < RedNm && !red)
            {
                // A red alert starts where the 5 NM ring is first broken.
                red = true; start = s; sa = pa; sb = pb;
            }
            if (d < min) { min = d; minAt = s; vert = (int)Math.Round(dz); }
        }
        if (start < 0) return null;
        return new Conflict(b.Key, red, start, end, Math.Round(min, 1), minAt, vert,
            Math.Round(sa.Lat, 4), Math.Round(sa.Lon, 4), Math.Round(sb.Lat, 4), Math.Round(sb.Lon, 4));
    }
}
