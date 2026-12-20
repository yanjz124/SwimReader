namespace SwimServer;

/// <summary>
/// STARS significant point readout, TI 6191.409 §6.18 (Figure 6-20). Real STARS reads significant
/// points and their one or two readout lines from site adaptation, which is not published; ours are
/// NASR's fixes, navaids and airports, and the second line is the point's NASR type (or the airport
/// name). Pure, so <c>SignificantPointsTests</c> can pin it.
/// </summary>
static class SignificantPoints
{
    public record Point(string Id, string Kind, double Lat, double Lon);

    /// <summary>Every NASR point as a significant point. Built once per cycle by the caller.</summary>
    public static List<Point> Build(NasrData nasr)
    {
        var list = new List<Point>();
        foreach (var (id, pts) in nasr.Navaids)
            foreach (var p in pts) list.Add(new Point(id, string.IsNullOrWhiteSpace(p.Type) ? "NAVAID" : p.Type.ToUpperInvariant(), p.Lat, p.Lon));
        foreach (var (id, pts) in nasr.Fixes)
            foreach (var p in pts) list.Add(new Point(id, "FIX", p.Lat, p.Lon));
        foreach (var a in nasr.AirportInfo.Values)
            list.Add(new Point(a.Lid, ShortName(a.Name), a.Lat, a.Lon));
        return list;
    }

    static string ShortName(string name)
    {
        name = (name ?? "").Trim().ToUpperInvariant();
        return name.Length == 0 ? "AIRPORT" : name.Length > 20 ? name[..20].TrimEnd() : name;
    }

    /// <summary>
    /// §6.18 second slew: the point nearest <paramref name="lat"/>/<paramref name="lon"/> whatever
    /// the distance, then up to five more within 1.0 nm of it, nearest first.
    /// </summary>
    public static List<Point> NearestWithNeighbors(IReadOnlyList<Point> pts, double lat, double lon)
    {
        Point? best = null; double bestNm = double.MaxValue;
        foreach (var p in pts)
        {
            if (Math.Abs(p.Lat - lat) * 60 > bestNm) continue;   // a latitude gap alone already loses
            var d = Nm(lat, lon, p.Lat, p.Lon);
            if (d < bestNm) { bestNm = d; best = p; }
        }
        if (best is null) return new();
        var result = new List<Point> { best };
        result.AddRange(pts
            .Where(p => !ReferenceEquals(p, best) && Math.Abs(p.Lat - best.Lat) < 0.05)
            .Select(p => (p, d: Nm(best.Lat, best.Lon, p.Lat, p.Lon)))
            .Where(x => x.d <= 1.0)
            .OrderBy(x => x.d).ThenBy(x => x.p.Id, StringComparer.Ordinal)
            .Take(5).Select(x => x.p));
        return result;
    }

    /// <summary>
    /// The readout of Figure 6-20: line one is bearing/range from the first slew then the point's
    /// name (<c>134/21.18 21L</c>), line two its adapted information (ours: NASR type or airport
    /// name). Bearing and range are left off when the two slews are under 1 nm apart (§6.18).
    /// </summary>
    public static string[] Readout(Point p, double fromLat, double fromLon, double magVarDeg)
    {
        var nm = Nm(fromLat, fromLon, p.Lat, p.Lon);
        var l1 = nm >= 1 ? $"{MagBearing(fromLat, fromLon, p.Lat, p.Lon, magVarDeg):000}/{nm:0.00} {p.Id}" : p.Id;
        return new[] { l1, p.Kind };
    }

    /// <summary>Magnetic bearing 001-360; declination east-positive, as NASR stores it.</summary>
    public static int MagBearing(double la1, double lo1, double la2, double lo2, double magVarDeg)
    {
        double p1 = la1 * Math.PI / 180, p2 = la2 * Math.PI / 180, dl = (lo2 - lo1) * Math.PI / 180;
        double y = Math.Sin(dl) * Math.Cos(p2);
        double x = Math.Cos(p1) * Math.Sin(p2) - Math.Sin(p1) * Math.Cos(p2) * Math.Cos(dl);
        var t = (Math.Atan2(y, x) * 180 / Math.PI + 360) % 360;
        var b = (int)Math.Round(((t - magVarDeg) % 360 + 360) % 360);
        return b == 0 ? 360 : b;
    }

    /// <summary>Declination at a point: that of the nearest airport with one, within 150 nm, else 0.</summary>
    public static double MagVarNear(IEnumerable<AirportInfo> airports, double lat, double lon)
    {
        double best = 150, mv = 0;
        foreach (var a in airports)
        {
            if (a.MagVarDeg is not { } v || Math.Abs(a.Lat - lat) > 3) continue;
            var d = Nm(lat, lon, a.Lat, a.Lon);
            if (d < best) { best = d; mv = v; }
        }
        return mv;
    }

    public static double Nm(double la1, double lo1, double la2, double lo2)
    {
        const double R = 3440.065;
        double p1 = la1 * Math.PI / 180, p2 = la2 * Math.PI / 180;
        double dp = p2 - p1, dl = (lo2 - lo1) * Math.PI / 180;
        double a = Math.Sin(dp / 2) * Math.Sin(dp / 2) + Math.Cos(p1) * Math.Cos(p2) * Math.Sin(dl / 2) * Math.Sin(dl / 2);
        return 2 * R * Math.Asin(Math.Min(1, Math.Sqrt(a)));
    }
}
