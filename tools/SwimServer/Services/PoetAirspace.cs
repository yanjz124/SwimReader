using System.Globalization;
using System.Text.Json;

namespace SwimServer;

/// <summary>
/// POET's airspace-based searches and the track-based Advanced Charts (POET v2.2 User Guide,
/// "Creating an Airspace-Based Search" pp 61-67 and "Advanced Charts" pp 30-39), run over the
/// flown tracks the ERAM replay recording already holds (FlownTracks, one point a minute with
/// its controlling facility and sector).
///
/// <para>Real POET reads ETMS TZ track messages and its own dynamic sector table. Here a flight
/// is "in" a center or sector when ERAM's controlling facility and sector say so, which is the
/// sector that worked it, not a polygon test against the sector's airspace. FCA/FEA algorithms,
/// FPA changes, and filed, scheduled or amended route types need data that is not recorded.</para>
/// </summary>
static class PoetAirspace
{
    public static readonly string[] Algorithms = { "sector", "fix", "area", "center", "fca", "fcalist" };

    /// <summary>Most hours one search or chart may read: a whole NAS hour is parsed per hour.</summary>
    public const int MaxHours = 24;

    /// <summary>A minute's gap or more between points is normal; past this the flight is taken to
    /// have left coverage, and the time between is not counted.</summary>
    private const long GapMs = 5 * 60_000;

    /// <summary>Fca and At name an FCA/FEA and the moment whose definition to use (the route turns
    /// them into an area search over its outline). Line: the outline is a flow line to cross.</summary>
    public sealed record Spec(string Alg, List<string> Items, bool Or, double Nm, List<double[]>? Poly,
        int? AltMin, int? AltMax, DateTime From, DateTime To, string? Fca = null, DateTime? At = null, bool Line = false);

    /// <summary>{"alg","items":"ZOB48,ZOB49","or":true,"nm":5,"poly":[[lat,lon],...],"amin","amax",
    /// "from":ISO,"to":ISO}. Null when anything required is missing or out of range.</summary>
    public static Spec? Parse(string? json)
    {
        if (string.IsNullOrWhiteSpace(json) || json.Length > 8000) return null;
        try
        {
            using var doc = JsonDocument.Parse(json);
            var r = doc.RootElement;
            string alg = Str(r, "alg")?.ToLowerInvariant() ?? "";
            if (!Algorithms.Contains(alg)) return null;
            var items = (Str(r, "items") ?? "").ToUpperInvariant()
                .Split(new[] { ',', ' ', ';' }, StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                .Where(x => x.Length <= 12 && x.All(char.IsLetterOrDigit)).Distinct().Take(20).ToList();
            string? fca = alg is "fca" or "fcalist" ? Str(r, "fca")?.Trim() : null;
            if (fca != null && (fca.Length is 0 or > 64)) return null;
            if (alg is "fca" or "fcalist" && fca == null) return null;
            if (alg is "sector" or "fix" or "center" && items.Count == 0) return null;
            if (!DateTime.TryParse(Str(r, "from"), CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var from)
                || !DateTime.TryParse(Str(r, "to"), CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var to)
                || to <= from || to - from > TimeSpan.FromHours(MaxHours)) return null;
            List<double[]>? poly = null;
            if (alg == "area")
            {
                if (!r.TryGetProperty("poly", out var pe) || pe.ValueKind != JsonValueKind.Array) return null;
                poly = new();
                foreach (var v in pe.EnumerateArray())
                    if (v.ValueKind == JsonValueKind.Array && v.GetArrayLength() == 2
                        && v[0].TryGetDouble(out var la) && v[1].TryGetDouble(out var lo)
                        && Math.Abs(la) <= 90 && Math.Abs(lo) <= 180)
                        poly.Add(new[] { la, lo });
                if (poly.Count < 3 || poly.Count > 200) return null;
            }
            double nm = r.TryGetProperty("nm", out var ne) && ne.TryGetDouble(out var n) ? Math.Clamp(n, 0.1, 200) : 5;
            bool alt = r.TryGetProperty("altf", out var ae) && ae.ValueKind == JsonValueKind.True;
            int? amin = alt && r.TryGetProperty("amin", out var a1) && a1.TryGetInt32(out var x1) ? x1 : null;
            int? amax = alt && r.TryGetProperty("amax", out var a2) && a2.TryGetInt32(out var x2) ? x2 : null;
            bool or = !(r.TryGetProperty("or", out var oe) && oe.ValueKind == JsonValueKind.False);
            DateTime? at = DateTime.TryParse(Str(r, "at"), CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var a0)
                ? DateTime.SpecifyKind(a0, DateTimeKind.Utc) : null;
            return new Spec(alg, items, or, nm, poly, amin, amax, DateTime.SpecifyKind(from, DateTimeKind.Utc), DateTime.SpecifyKind(to, DateTimeKind.Utc), fca, at);
        }
        catch (JsonException) { return null; }
    }

    private static string? Str(JsonElement r, string k) =>
        r.TryGetProperty(k, out var v) ? v.ValueKind == JsonValueKind.String ? v.GetString() : v.ToString() : null;

    /// <summary>"ZOB48" → "ZOB/48"; leading zeros of the sector dropped on both sides, so
    /// "ZOB/048" and "ZOB48" are the same sector.</summary>
    public static string? SectorKey(string s)
    {
        s = s.Trim().ToUpperInvariant().Replace("/", "");
        if (s.Length < 4 || !s[..3].All(char.IsLetter)) return null;
        var sec = s[3..].TrimStart('0');
        return s[..3] + "/" + (sec.Length == 0 ? "0" : sec);
    }

    private static string? OwnerSector(string? owner)
    {
        if (owner == null) return null;
        int i = owner.IndexOf('/');
        if (i < 0) return null;
        var sec = owner[(i + 1)..].Trim().ToUpperInvariant();
        // ERAM sometimes sends the sector with its center in front ("ZOB48"); keep only the sector.
        if (sec.Length > 3 && sec.StartsWith(owner[..i], StringComparison.OrdinalIgnoreCase)) sec = sec[i..];
        sec = sec.TrimStart('0');
        return owner[..i].ToUpperInvariant() + "/" + (sec.Length == 0 ? "0" : sec);
    }

    private static string? OwnerCenter(string? owner) =>
        owner == null ? null : (owner.IndexOf('/') is var i and >= 0 ? owner[..i] : owner).ToUpperInvariant();

    /// <summary>One flight piece that met the search: callsign, origin, destination, first time
    /// in the airspace.</summary>
    public sealed record Hit(string Aid, string? O, string? D, DateTime At);

    /// <summary>The hours a spec reads: indexed (v2), recorded but not yet indexed, and indexed
    /// before owners were kept (v1, usable for fix and area searches only).</summary>
    public static List<DateTime> HoursOf(DateTime from, DateTime to)
    {
        var l = new List<DateTime>();
        for (var h = FlownTracks.Floor(from); h < to; h = h.AddHours(1)) l.Add(h);
        return l;
    }

    /// <summary>Runs one search over the given hour indexes. fixes: ident → (lat, lon).</summary>
    public static List<Hit> Find(Spec s, IEnumerable<Dictionary<string, List<FlownTracks.Seg>>> hours,
        IReadOnlyDictionary<string, (double Lat, double Lon)> fixes)
    {
        long a = Ms(s.From), b = Ms(s.To);
        // One flight may show up in several hours (one piece per hour); hits are merged per piece key.
        var best = new Dictionary<(string, string?, string?), (long At, HashSet<string> Got)>();
        var sectors = s.Alg == "sector" ? s.Items.Select(SectorKey).Where(x => x != null).Select(x => x!).ToList() : null;
        var items = s.Alg switch { "sector" => sectors!, "area" => new List<string> { "AREA" }, _ => s.Items };
        if (items.Count == 0) return new();
        foreach (var idx in hours)
            foreach (var (aid, segs) in idx)
                foreach (var seg in segs)
                {
                    if (seg.L < a || seg.F > b) continue;
                    var got = new Dictionary<string, long>();
                    Test(s, seg, a, b, items, fixes, got);
                    if (got.Count == 0) continue;
                    var k = (aid.ToUpperInvariant(), seg.O, seg.D);
                    if (!best.TryGetValue(k, out var e)) best[k] = e = (long.MaxValue, new HashSet<string>());
                    foreach (var g in got.Keys) e.Got.Add(g);
                    best[k] = (Math.Min(e.At, got.Values.Min()), e.Got);
                }
        return best.Where(kv => s.Or || kv.Value.Got.Count >= items.Count)
            .Select(kv => new Hit(kv.Key.Item1, kv.Key.Item2, kv.Key.Item3, DateTimeOffset.FromUnixTimeMilliseconds(kv.Value.At).UtcDateTime))
            .ToList();
    }

    private static void Test(Spec s, FlownTracks.Seg seg, long a, long b, List<string> items,
        IReadOnlyDictionary<string, (double Lat, double Lon)> fixes, Dictionary<string, long> got)
    {
        int n = seg.Count;
        bool AltOk(int i)
        {
            if (s.AltMin == null && s.AltMax == null) return true;
            int h = seg.P[i * 3 + 2];
            if (h < 0) return false;
            int ft = h * 100;
            return (s.AltMin == null || ft >= s.AltMin) && (s.AltMax == null || ft <= s.AltMax);
        }
        double La(int i) => seg.P[i * 3] / 1e5;
        double Lo(int i) => seg.P[i * 3 + 1] / 1e5;
        void Mark(string item, long t) { if (!got.TryGetValue(item, out var o) || t < o) got[item] = t; }

        for (int i = 0; i < n; i++)
        {
            long t = seg.TimeAt(i);
            if (t < a || t > b) continue;
            switch (s.Alg)
            {
                case "center":
                    if (OwnerCenter(seg.OwnerAt(i)) is { } c && items.Contains(c)) Mark(c, t);
                    break;
                case "sector":
                    if (OwnerSector(seg.OwnerAt(i)) is { } k && items.Contains(k)) Mark(k, t);
                    break;
                case "fix":
                    foreach (var f in items)
                    {
                        if (!fixes.TryGetValue(f, out var p)) continue;
                        // The leg from this point to the next, so a fix between two one-minute
                        // points (eight miles apart at cruise) is not missed.
                        int j = i + 1 < n && seg.TimeAt(i + 1) - t <= GapMs ? i + 1 : i;
                        if (SegNm(p.Lat, p.Lon, La(i), Lo(i), La(j), Lo(j)) <= s.Nm && (AltOk(i) || AltOk(j))) Mark(f, t);
                    }
                    break;
                case "area" when s.Line:
                    // A flow line: crossed by the leg from this point to the next.
                    if (i + 1 < n && seg.TimeAt(i + 1) - t <= GapMs && (AltOk(i) || AltOk(i + 1))
                        && CrossesLine(s.Poly!, La(i), Lo(i), La(i + 1), Lo(i + 1))) Mark("AREA", t);
                    break;
                case "area":
                    if (!AltOk(i)) break;
                    bool hit = Inside(s.Poly!, La(i), Lo(i));
                    // A leg that cuts a corner with neither end inside; a leg that ends inside is
                    // counted at its next point, the first one in the area.
                    if (!hit && i + 1 < n && seg.TimeAt(i + 1) - t <= GapMs && !Inside(s.Poly!, La(i + 1), Lo(i + 1)))
                        hit = Crosses(s.Poly!, La(i), Lo(i), La(i + 1), Lo(i + 1));
                    if (hit) Mark("AREA", t);
                    break;
            }
        }
    }

    internal static long Ms(DateTime t) => new DateTimeOffset(DateTime.SpecifyKind(t, DateTimeKind.Utc)).ToUnixTimeMilliseconds();

    /// <summary>Nautical miles from (la, lo) to the segment (la1, lo1)-(la2, lo2), on a plane
    /// tangent at the point: good to well under a mile at search-threshold distances.</summary>
    internal static double SegNm(double la, double lo, double la1, double lo1, double la2, double lo2)
    {
        double k = Math.Cos(la * Math.PI / 180);
        double x1 = (lo1 - lo) * 60 * k, y1 = (la1 - la) * 60, x2 = (lo2 - lo) * 60 * k, y2 = (la2 - la) * 60;
        double dx = x2 - x1, dy = y2 - y1, len = dx * dx + dy * dy;
        double u = len == 0 ? 0 : Math.Clamp(-(x1 * dx + y1 * dy) / len, 0, 1);
        double px = x1 + u * dx, py = y1 + u * dy;
        return Math.Sqrt(px * px + py * py);
    }

    /// <summary>Point in polygon ([lat, lon] ring, not closed), by ray casting.</summary>
    internal static bool Inside(List<double[]> poly, double la, double lo)
    {
        bool c = false;
        for (int i = 0, j = poly.Count - 1; i < poly.Count; j = i++)
        {
            double yi = poly[i][0], xi = poly[i][1], yj = poly[j][0], xj = poly[j][1];
            if ((yi > la) != (yj > la) && lo < (xj - xi) * (la - yi) / (yj - yi) + xi) c = !c;
        }
        return c;
    }

    /// <summary>True when the segment crosses any polygon edge (a corner cut between two points).</summary>
    internal static bool Crosses(List<double[]> poly, double la1, double lo1, double la2, double lo2) =>
        Crosses(poly, la1, lo1, la2, lo2, closed: true);

    /// <summary>True when the segment crosses the open polyline.</summary>
    internal static bool CrossesLine(List<double[]> line, double la1, double lo1, double la2, double lo2) =>
        Crosses(line, la1, lo1, la2, lo2, closed: false);

    private static bool Crosses(List<double[]> poly, double la1, double lo1, double la2, double lo2, bool closed)
    {
        static double Cr(double ax, double ay, double bx, double by, double cx, double cy) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
        for (int i = closed ? 0 : 1, j = closed ? poly.Count - 1 : 0; i < poly.Count; j = i++)
        {
            double ex1 = poly[j][1], ey1 = poly[j][0], ex2 = poly[i][1], ey2 = poly[i][0];
            double d1 = Cr(ex1, ey1, ex2, ey2, lo1, la1), d2 = Cr(ex1, ey1, ex2, ey2, lo2, la2);
            double d3 = Cr(lo1, la1, lo2, la2, ex1, ey1), d4 = Cr(lo1, la1, lo2, la2, ex2, ey2);
            if (((d1 > 0) != (d2 > 0)) && ((d3 > 0) != (d4 > 0))) return true;
        }
        return false;
    }

    /// <summary>Sector or Center Volume (guide pp 31-34, 38-39): the most flights in the
    /// airspace at any one minute of each time bin. A flight occupies the minutes from one of its
    /// points to the next while that point's owner is the airspace.</summary>
    public static Dictionary<string, int[]> Volume(bool sectors, List<string> items, DateTime from, DateTime to, int binMin,
        IEnumerable<Dictionary<string, List<FlownTracks.Seg>>> hours)
    {
        var keys = sectors ? items.Select(SectorKey).Where(k => k != null).Select(k => k!).Distinct().ToList() : items;
        long a = Ms(from), b = Ms(to);
        int minutes = (int)Math.Ceiling((b - a) / 60000.0);
        int bins = (int)Math.Ceiling(minutes / (double)binMin);
        var occ = keys.ToDictionary(k => k, _ => new Dictionary<string, HashSet<int>>());
        foreach (var idx in hours)
            foreach (var (aid, segs) in idx)
                foreach (var seg in segs)
                {
                    if (seg.L < a || seg.F > b) continue;
                    int n = seg.Count;
                    for (int i = 0; i < n; i++)
                    {
                        var ow = seg.OwnerAt(i);
                        var k = sectors ? OwnerSector(ow) : OwnerCenter(ow);
                        if (k == null || !occ.TryGetValue(k, out var byFlight)) continue;
                        long t0 = seg.TimeAt(i);
                        long t1 = i + 1 < n && seg.TimeAt(i + 1) - t0 <= GapMs ? seg.TimeAt(i + 1) : t0 + 60_000;
                        int m0 = (int)Math.Max(0, (t0 - a) / 60000), m1 = (int)Math.Min(minutes - 1, (t1 - 1 - a) / 60000);
                        if (m1 < m0) continue;
                        if (!byFlight.TryGetValue(aid, out var set)) byFlight[aid] = set = new HashSet<int>();
                        for (int m = m0; m <= m1; m++) set.Add(m);
                    }
                }
        var outp = new Dictionary<string, int[]>();
        foreach (var (k, byFlight) in occ)
        {
            var perMin = new int[Math.Max(minutes, 1)];
            foreach (var set in byFlight.Values) foreach (var m in set) perMin[m]++;
            var v = new int[Math.Max(bins, 1)];
            for (int m = 0; m < minutes; m++) v[m / binMin] = Math.Max(v[m / binMin], perMin[m]);
            outp[k.Replace("/", "")] = v;
        }
        return outp;
    }
}
