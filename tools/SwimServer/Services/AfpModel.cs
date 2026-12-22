/// <summary>
/// A what-if Airspace Flow Program over a TFMS FEA/FCA, after FSM v8.4 Appendix C.4 ("AFP
/// Algorithm"). Behind <c>/api/tfms/afp/{fcaId}</c>.
///
/// <para>C.4 is the GDP algorithm (C.3) with the element's <b>entry time</b> in place of the
/// arrival time: ENTRY for ETA, IENTRY for the wheel arrival time, BENTRY for the base ETA, and
/// ETE = ENTRY - ETD. So the slot allocation here is <see cref="GdpModel.Run"/>, fed entry times.
/// What C.4 changes is the inputs and two exemptions:</para>
/// <list type="bullet">
/// <item>No arrival fix filter (C.4 inputs d-e: aircraft type and carrier only).</item>
/// <item>No distance scope; departure centers only (input n).</item>
/// <item>Exempt arrival airports (input m, Step 2h).</item>
/// <item>A flight already controlled by an airport GDP, or by another FCA's AFP, is exempt by
/// control element (Step 2n, 2o) and its slot is removed (Step 7a). Ours reads the control
/// element from TFMS's FCA flight lists: on this FCA's list it is this program's, on another
/// FCA's it is that AFP's, on none it is taken as an airport program's.</item>
/// </list>
///
/// <para><b>Entry time</b> is TFMS's own when the FCA has a TFMS flight list (fxaFlightData
/// entryTm). Otherwise it is worked out here from the TFMS route traversal: the first point where
/// the timed waypoints cross into the polygon, or across the line, time interpolated between the
/// waypoints. The FCA's altitude band is not applied, since the traversal has no altitudes.</para>
/// </summary>
internal static class AfpModel
{
    public const string ExControl = "ctl", ExArrival = "arrapt";

    /// <summary>A timed route point: position and seconds after the traversal base.</summary>
    public readonly record struct RoutePoint(double Lat, double Lon, int? Sec);

    /// <summary>
    /// When the route first enters the area: a polygon (ring not closed) or a line. Null if it
    /// never does or the route has fewer than two timed points. A route that starts inside a
    /// polygon enters at its first point.
    /// </summary>
    public static DateTime? EntryTime(IReadOnlyList<RoutePoint> route, DateTime @base,
                                      IReadOnlyList<double[]> area, bool isLine)
    {
        // Only timed points can be interpolated; an untimed first point is the departure (0 s).
        var pts = new List<(double lat, double lon, double sec)>();
        for (var i = 0; i < route.Count; i++)
        {
            var s = route[i].Sec ?? (i == 0 ? 0 : (int?)null);
            if (s is null) continue;
            if (pts.Count > 0 && s < pts[^1].sec) continue;
            pts.Add((route[i].Lat, route[i].Lon, s.Value));
        }
        if (pts.Count < 2 || area.Count < 2) return null;

        // Planar coordinates, longitude scaled by the cosine of the area's mean latitude: good
        // enough to find a crossing, which is all this needs.
        var k = Math.Cos(area.Average(a => a[0]) * Math.PI / 180);
        (double x, double y) P(double lat, double lon) => (lon * k, lat);
        var poly = area.Select(a => P(a[0], a[1])).ToList();
        var edges = new List<((double x, double y) a, (double x, double y) b)>();
        for (var i = 0; i + 1 < poly.Count; i++) edges.Add((poly[i], poly[i + 1]));
        if (!isLine && poly.Count >= 3) edges.Add((poly[^1], poly[0]));

        if (!isLine && Inside(P(pts[0].lat, pts[0].lon), poly)) return @base.AddSeconds(pts[0].sec);
        for (var i = 0; i + 1 < pts.Count; i++)
        {
            var a = P(pts[i].lat, pts[i].lon);
            var b = P(pts[i + 1].lat, pts[i + 1].lon);
            double? best = null;
            foreach (var (e0, e1) in edges)
                if (Cross(a, b, e0, e1) is { } t && (best is null || t < best)) best = t;
            if (best is { } u)
                return @base.AddSeconds(pts[i].sec + u * (pts[i + 1].sec - pts[i].sec));
        }
        return null;
    }

    /// <summary>Where along a→b (0..1) it crosses c→d, or null.</summary>
    static double? Cross((double x, double y) a, (double x, double y) b, (double x, double y) c, (double x, double y) d)
    {
        double rx = b.x - a.x, ry = b.y - a.y, sx = d.x - c.x, sy = d.y - c.y;
        var den = rx * sy - ry * sx;
        if (Math.Abs(den) < 1e-12) return null;
        var t = ((c.x - a.x) * sy - (c.y - a.y) * sx) / den;
        var u = ((c.x - a.x) * ry - (c.y - a.y) * rx) / den;
        return t is >= 0 and <= 1 && u is >= 0 and <= 1 ? t : null;
    }

    static bool Inside((double x, double y) p, List<(double x, double y)> poly)
    {
        var inside = false;
        for (int i = 0, j = poly.Count - 1; i < poly.Count; j = i++)
            if ((poly[i].y > p.y) != (poly[j].y > p.y)
                && p.x < (poly[j].x - poly[i].x) * (p.y - poly[i].y) / (poly[j].y - poly[i].y) + poly[i].x)
                inside = !inside;
        return inside;
    }

    /// <summary>Which element controls a flight holding an EDCT, from the FCA flight lists.</summary>
    public enum Control { None, This, OtherAfp, Airport }

    /// <summary>A program's default end: the area's own end when it is ahead of the start and within
    /// the 24 hours a program may run, else four hours. Many live areas stay up for days.</summary>
    public static DateTime DefaultEnd(DateTime? areaEnd, DateTime start) =>
        areaEnd is { } e && e > start && e <= start.AddHours(24) ? e : start.AddHours(4);

    public static Control ControlOf(bool hasEdct, string? onFca, string thisFca) =>
        !hasEdct ? Control.None
        : onFca is null ? Control.Airport
        : string.Equals(onFca, thisFca, StringComparison.OrdinalIgnoreCase) ? Control.This
        : Control.OtherAfp;

    /// <summary>C.4 Step 2h, 2n, 2o: the exemptions the GDP rules do not have, or null.</summary>
    public static string? AfpExempt(Control c, string? arrArpt, IReadOnlySet<string>? exemptArr)
    {
        if (c is Control.Airport or Control.OtherAfp) return ExControl;
        if (exemptArr is { Count: > 0 } && arrArpt is not null && exemptArr.Contains(SwimServer.NasRoutes.Lid(arrArpt)))
            return ExArrival;
        return null;
    }
}
