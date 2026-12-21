namespace SwimServer;

/// <summary>
/// Trial plans for the D-side (TI 6110.101 3.2.1: Plan Options &gt; Altitude, Speed and Route
/// Menus in Trial Plan mode). A trial plan changes one thing about a flight and probes the result
/// without amending anything; the result is posted to the Plans Display (6.x). ERAM builds the
/// trial trajectory from its route and performance models, which SWIM does not carry, so these
/// change the straight-line track <see cref="ConflictProbe"/> already uses:
/// <list type="bullet">
/// <item>altitude: the cleared altitude the track climbs or descends to;</item>
/// <item>speed: the track's ground speed, keeping today's wind (ground speed minus filed true
/// airspeed) when the filed speed is known; a Mach entry is converted with the ISA speed of sound
/// at the track's altitude;</item>
/// <item>direct to a fix: the track turns toward the fix and keeps its speed;</item>
/// <item>a route (APR or graphic trial): the track joins the route and flies its points at its
/// present ground speed (<see cref="ViaPath"/>).</item>
/// </list>
/// Pure, so the rules can be pinned by tests.
/// </summary>
internal static class EdstTrial
{
    /// <summary>Slowest trial ground speed. Anything below is not a jet route speed.</summary>
    public const double MinGs = 60;

    /// <summary>Altitude choices of the Altitude Menu (TI 6110.101 3.2.1.1): 1,000 ft steps below
    /// FL410 and 2,000 ft steps above it, around the flight's altitude, highest first.</summary>
    public static List<int> AltitudeChoices(double? currentFt, int each = 6)
    {
        var cur = (int)Math.Round((currentFt ?? 10000) / 100.0);
        var list = new SortedSet<int>();
        static int Up(int fl) => fl >= 410 ? fl + 20 : fl + 10;
        static int Down(int fl) => fl > 410 ? fl - 20 : fl - 10;
        // Snap onto the grid so the steps line up with real levels.
        var start = cur > 410 ? 410 + (int)Math.Round((cur - 410) / 20.0) * 20 : (int)Math.Round(cur / 10.0) * 10;
        list.Add(start);
        var u = start; var d = start;
        for (var i = 0; i < each; i++)
        {
            u = Up(u); if (u <= 600) list.Add(u);
            d = Down(d); if (d >= 10) list.Add(d);
        }
        return list.Reverse().ToList();
    }

    /// <summary>ISA speed of sound in knots at a pressure altitude (troposphere lapse, constant
    /// above the tropopause at 36,089 ft).</summary>
    public static double SpeedOfSoundKt(double altFt)
    {
        var tK = Math.Max(216.65, 288.15 - 0.0019812 * altFt);
        return 38.967854 * Math.Sqrt(tK);
    }

    /// <summary>True airspeed for an indicated airspeed, by the pilot's rule of thumb of 2% per
    /// 1,000 ft. The probe has no temperature or pressure data, so this is all it can do.</summary>
    public static double IasToTas(double ias, double altFt) => ias * (1 + 0.02 * Math.Max(0, altFt) / 1000);

    /// <summary>Parses a trial speed entry as true airspeed in knots: <c>450</c> knots (indicated
    /// when <paramref name="ias"/>, as the Speed Menu's IAS column is), <c>M78</c>, <c>.78</c> or
    /// <c>78</c> below 100 as Mach. Null when it is not a speed.</summary>
    public static double? ParseSpeed(string? entry, double altFt, bool ias = false)
    {
        var s = (entry ?? "").Trim().ToUpperInvariant();
        if (s.Length == 0) return null;
        double mach;
        if (s.StartsWith('M') && double.TryParse(s[1..], System.Globalization.NumberStyles.Float,
                System.Globalization.CultureInfo.InvariantCulture, out var m1))
            mach = m1 >= 1 ? m1 / 100.0 : m1;
        else if (s.StartsWith('.') && double.TryParse("0" + s, System.Globalization.NumberStyles.Float,
                     System.Globalization.CultureInfo.InvariantCulture, out var m2))
            mach = m2;
        else if (double.TryParse(s, System.Globalization.NumberStyles.Float,
                     System.Globalization.CultureInfo.InvariantCulture, out var v))
        {
            if (v >= 100) return v <= 999 ? (ias ? IasToTas(v, altFt) : v) : null;
            mach = v / 100.0;
        }
        else return null;
        if (mach < 0.1 || mach > 3) return null;
        return mach * SpeedOfSoundKt(altFt);
    }

    /// <summary>The track with a new cleared altitude.</summary>
    public static ConflictProbe.Track WithAltitude(ConflictProbe.Track t, double clearedFt) =>
        t with { ClearedFt = clearedFt };

    /// <summary>The track flying a new true airspeed. Wind (ground speed minus filed TAS) is
    /// kept when the filed TAS is known; otherwise the new speed is taken as the ground speed.</summary>
    public static ConflictProbe.Track WithSpeed(ConflictProbe.Track t, double newTasKt, double? filedTasKt)
    {
        var gs = Math.Sqrt(t.Vx * t.Vx + t.Vy * t.Vy);
        if (gs < 1) return t;
        var wind = filedTasKt is double f && f > 50 ? gs - f : 0;
        var newGs = Math.Max(MinGs, newTasKt + wind);
        var k = newGs / gs;
        return t with { Vx = t.Vx * k, Vy = t.Vy * k };
    }

    /// <summary>The track turned toward a point at its present ground speed.</summary>
    public static ConflictProbe.Track DirectTo(ConflictProbe.Track t, double lat, double lon)
    {
        var gs = Math.Sqrt(t.Vx * t.Vx + t.Vy * t.Vy);
        var dn = (lat - t.Lat) * 60;
        var de = (lon - t.Lon) * 60 * Math.Cos(t.Lat * Math.PI / 180);
        var d = Math.Sqrt(dn * dn + de * de);
        if (d < 0.5 || gs < 1) return t;
        return t with { Vx = gs * de / d, Vy = gs * dn / d };
    }

    /// <summary>
    /// The track flying a new route (an APR or a graphic trial): it joins the route at the nearest
    /// segment, flies the points ahead of it in order at its present ground speed, and goes straight
    /// on along the last leg. Points within 0.5 NM of the aircraft are dropped. Null when nothing
    /// of the route is ahead.
    /// </summary>
    public static ConflictProbe.Track? ViaPath(ConflictProbe.Track t, IReadOnlyList<(double Lat, double Lon)> route)
    {
        var ahead = JoinAhead(route, t.Lat, t.Lon)
            .Where(p => ConflictProbe.Nm(t.Lat, t.Lon, p.Lat, p.Lon) >= 0.5).ToList();
        if (ahead.Count == 0) return null;
        var turned = DirectTo(t, ahead[0].Lat, ahead[0].Lon);
        return turned with { Path = ahead };
    }

    /// <summary>The route's points after the segment nearest the aircraft (the whole route when
    /// it has one point).</summary>
    public static List<(double Lat, double Lon)> JoinAhead(IReadOnlyList<(double Lat, double Lon)> route, double lat, double lon)
    {
        if (route.Count < 2) return route.ToList();
        var cos = Math.Cos(lat * Math.PI / 180);
        (double x, double y) P((double Lat, double Lon) p) => ((p.Lon - lon) * 60 * cos, (p.Lat - lat) * 60);
        double best = double.MaxValue; var first = 1;
        for (var i = 0; i + 1 < route.Count; i++)
        {
            var (ax, ay) = P(route[i]); var (bx, by) = P(route[i + 1]);
            var dx = bx - ax; var dy = by - ay;
            var len2 = dx * dx + dy * dy;
            var tt = len2 < 1e-9 ? 1 : Math.Clamp(-(ax * dx + ay * dy) / len2, 0, 1);
            var cx = ax + tt * dx; var cy = ay + tt * dy;
            var dd = cx * cx + cy * cy;
            if (dd < best) { best = dd; first = i + 1; }
        }
        return route.Skip(first).ToList();
    }

    /// <summary>Parses a path parameter, <c>lat,lon;lat,lon;...</c>. Null when malformed, out of
    /// range or over <paramref name="max"/> points.</summary>
    public static List<(double Lat, double Lon)>? ParsePath(string? s, int max = 200)
    {
        if (string.IsNullOrWhiteSpace(s)) return null;
        var outp = new List<(double Lat, double Lon)>();
        foreach (var part in s.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            var xy = part.Split(',');
            if (xy.Length != 2
                || !double.TryParse(xy[0], System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var la)
                || !double.TryParse(xy[1], System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var lo)
                || la is < -90 or > 90 || lo is < -180 or > 180) return null;
            outp.Add((la, lo));
            if (outp.Count > max) return null;
        }
        return outp.Count > 0 ? outp : null;
    }

    /// <summary>One point of a route still ahead of the aircraft, with its estimated time.</summary>
    public sealed record AheadFix(string Id, double Lat, double Lon, double DistNm, DateTime? Eta);

    /// <summary>
    /// The named points of a resolved route that lie ahead of an aircraft, with the along-route
    /// distance and the time at ground speed. The aircraft joins the route at the nearest segment;
    /// a point is behind it when the aircraft is past its perpendicular on that segment. Without a
    /// position the whole route is ahead of the first point.
    /// </summary>
    public static List<AheadFix> Ahead(IReadOnlyList<NavPoint> route, double? lat, double? lon, double? gsKt,
        DateTime now, string? origin = null, string? dest = null, int max = 30)
    {
        var outp = new List<AheadFix>();
        if (route.Count == 0) return outp;
        int first = 0;
        double lead = 0;    // distance from the aircraft to route[first]
        if (lat is double la && lon is double lo && route.Count > 1)
        {
            // Nearest segment by perpendicular distance, flat earth around the aircraft.
            var cos = Math.Cos(la * Math.PI / 180);
            (double x, double y) P(NavPoint p) => ((p.Lon - lo) * 60 * cos, (p.Lat - la) * 60);
            double best = double.MaxValue;
            for (var i = 0; i + 1 < route.Count; i++)
            {
                var (ax, ay) = P(route[i]); var (bx, by) = P(route[i + 1]);
                var dx = bx - ax; var dy = by - ay;
                var len2 = dx * dx + dy * dy;
                var tt = len2 < 1e-9 ? 1 : Math.Clamp(-(ax * dx + ay * dy) / len2, 0, 1);
                var cx = ax + tt * dx; var cy = ay + tt * dy;
                var dd = cx * cx + cy * cy;
                if (dd < best) { best = dd; first = i + 1; lead = Math.Sqrt(bx * bx + by * by); }
            }
        }
        double dist = lead;
        for (var i = first; i < route.Count && outp.Count < max; i++)
        {
            if (i > first) dist += ConflictProbe.Nm(route[i - 1].Lat, route[i - 1].Lon, route[i].Lat, route[i].Lon);
            var id = route[i].Ident;
            if (string.IsNullOrEmpty(id)) continue;
            if (origin is not null && string.Equals(id, origin, StringComparison.OrdinalIgnoreCase)) continue;
            DateTime? eta = gsKt is double g && g > 30 ? now.AddHours(dist / g) : null;
            outp.Add(new AheadFix(id, route[i].Lat, route[i].Lon, Math.Round(dist, 1), eta));
        }
        return outp;
    }
}
