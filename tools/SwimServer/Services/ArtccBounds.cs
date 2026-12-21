using System.Text.Json;

namespace SwimServer;

/// <summary>
/// FAA ARTCC high boundaries (wwwroot/ARTCC_BOUND.geojson, the same file the maps draw) as polygons,
/// for naming the center a point is in and the centers a filed route passes through. POET's filed
/// departure/arrival center and filed centers criteria read these. Loaded once, on first use.
/// </summary>
sealed class ArtccBounds
{
    private readonly List<(string id, double[] lat, double[] lon, double s, double w, double n, double e)> _polys = new();

    public ArtccBounds(string geojsonPath)
    {
        try
        {
            using var doc = JsonDocument.Parse(File.ReadAllText(geojsonPath));
            foreach (var f in doc.RootElement.GetProperty("features").EnumerateArray())
            {
                var id = f.GetProperty("properties").TryGetProperty("IDENT", out var p) ? p.GetString() : null;
                if (string.IsNullOrEmpty(id)) continue;
                var g = f.GetProperty("geometry");
                var type = g.GetProperty("type").GetString();
                var rings = type == "Polygon" ? new[] { g.GetProperty("coordinates")[0] }
                    : type == "MultiPolygon" ? g.GetProperty("coordinates").EnumerateArray().Select(x => x[0]).ToArray()
                    : Array.Empty<JsonElement>();
                foreach (var r in rings) Add(id, r.EnumerateArray().Select(c => (c[1].GetDouble(), c[0].GetDouble())).ToList());
            }
        }
        catch (Exception ex) { Console.Error.WriteLine($"[ARTCC] {geojsonPath}: {ex.Message}"); }
    }

    internal ArtccBounds(IEnumerable<(string id, List<(double lat, double lon)> ring)> rings)
    {
        foreach (var (id, ring) in rings) Add(id, ring);
    }

    private void Add(string id, List<(double lat, double lon)> ring)
    {
        if (ring.Count < 3) return;
        var la = ring.Select(p => p.lat).ToArray();
        var lo = ring.Select(p => p.lon).ToArray();
        _polys.Add((id, la, lo, la.Min(), lo.Min(), la.Max(), lo.Max()));
    }

    public int Count => _polys.Count;

    /// <summary>The center containing a point, or null outside every boundary.</summary>
    public string? CenterAt(double lat, double lon)
    {
        foreach (var p in _polys)
        {
            if (lat < p.s || lat > p.n || lon < p.w || lon > p.e) continue;
            bool inside = false;
            for (int i = 0, j = p.lat.Length - 1; i < p.lat.Length; j = i++)
                if ((p.lat[i] > lat) != (p.lat[j] > lat)
                    && lon < (p.lon[j] - p.lon[i]) * (lat - p.lat[i]) / (p.lat[j] - p.lat[i]) + p.lon[i])
                    inside = !inside;
            if (inside) return p.id;
        }
        return null;
    }

    /// <summary>
    /// The centers a path passes through, in order, each named once per entry. Legs are sampled
    /// every <paramref name="stepNm"/> nautical miles so a short corner clip between two fixes is
    /// still seen.
    /// </summary>
    public List<string> CentersAlong(IReadOnlyList<(double lat, double lon)> pts, double stepNm = 10)
    {
        var outp = new List<string>();
        void See(double la, double lo)
        {
            if (CenterAt(la, lo) is { } c && (outp.Count == 0 || outp[^1] != c)) outp.Add(c);
        }
        for (int i = 0; i < pts.Count; i++)
        {
            if (i > 0)
            {
                var (a, b) = (pts[i - 1], pts[i]);
                var nm = NasrService.HaversineNm(a.lat, a.lon, b.lat, b.lon);
                int n = (int)Math.Min(400, Math.Floor(nm / stepNm));
                for (int k = 1; k <= n; k++)
                {
                    double t = k / (double)(n + 1);
                    See(a.lat + (b.lat - a.lat) * t, a.lon + (b.lon - a.lon) * t);
                }
            }
            See(pts[i].lat, pts[i].lon);
        }
        return outp;
    }

    /// <summary>Length of a path in nautical miles.</summary>
    public static double PathNm(IReadOnlyList<(double lat, double lon)> pts)
    {
        double nm = 0;
        for (int i = 1; i < pts.Count; i++) nm += NasrService.HaversineNm(pts[i - 1].lat, pts[i - 1].lon, pts[i].lat, pts[i].lon);
        return nm;
    }
}
