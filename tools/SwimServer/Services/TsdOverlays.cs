using System.Globalization;
using System.Text.Json;

namespace SwimServer;

/// <summary>
/// Map overlay classes for the TSD's Map Overlays dialog (TSD-C RM 9.6 pp. 5-34..5-37), which
/// splits NAVAIDs into High, Low, Terminal and Other and fixes into Departure, Arrival and Enroute,
/// and draws Alert, MOA, NSA, Prohibited, Restricted and Warning SUAs. The RM does not define the
/// classes; they are read from NASR the nearest way:
///   - NAVAID: NAV_BASE ALT_CODE, the standard service volume: H or VH is High, L or VL is Low,
///     T is Terminal, and every other facility (NDB, TACAN or DME with no class) is Other. Fan
///     markers and VOT test facilities are not navigation aids and are left out.
///   - Fix: FIX_BASE CHARTS, the charts a fix appears on: a SID or DP chart makes it a Departure
///     fix, a STAR an Arrival fix, an en route chart an Enroute fix. A fix can be all three.
///   - SUA: the FAA's ADDS Special_Use_Airspace layer (the AIS publication of FAA JO 7400.10,
///     derived from NASR), types A, MOA, P, R and W. ADDS has no NSAs.
/// Pure readers and parsers, tested without NASR files or the network.
/// </summary>
static class TsdOverlays
{
    public sealed record ClassedPoint(string Id, double Lat, double Lon, string Cls);

    public sealed record SuaArea(string Name, string Type, string Lower, string Upper, string Times,
        List<double[]> Ring);

    /// <summary>"H", "L", "T" or "O"; null for a facility that is not drawn.</summary>
    public static string? NavClass(string type, string altCode)
    {
        var t = (type ?? "").Trim().ToUpperInvariant();
        if (t.Length == 0 || t == "FAN MARKER" || t == "VOT" || t.StartsWith("MARINE", StringComparison.Ordinal)) return null;
        return (altCode ?? "").Trim().ToUpperInvariant() switch
        {
            "H" or "VH" => "H",
            "L" or "VL" => "L",
            "T" => "T",
            _ => "O",
        };
    }

    /// <summary>Some of "D", "A", "E" from FIX_BASE CHARTS; "" when the fix is on none of them.</summary>
    public static string FixClasses(string charts)
    {
        bool d = false, a = false, e = false;
        foreach (var raw in (charts ?? "").Split(','))
        {
            var c = raw.Trim().ToUpperInvariant();
            if (c.EndsWith("SID", StringComparison.Ordinal) || c.EndsWith(" DP", StringComparison.Ordinal) || c == "DP") d = true;
            else if (c.EndsWith("STAR", StringComparison.Ordinal)) a = true;
            else if (c.StartsWith("ENROUTE", StringComparison.Ordinal) || c == "SPECIAL ENROUTE") e = true;
        }
        return (d ? "D" : "") + (a ? "A" : "") + (e ? "E" : "");
    }

    static int Col(List<string> h, string name) => h.FindIndex(x => x.Equals(name, StringComparison.OrdinalIgnoreCase));

    static IEnumerable<(List<string> head, List<string> row)> Rows(string path)
    {
        using var reader = new StreamReader(path);
        var first = reader.ReadLine();
        if (first is null) yield break;
        var head = NasrService.ParseCsvLine(first);
        while (reader.ReadLine() is { } line) yield return (head, NasrService.ParseCsvLine(line));
    }

    public static List<ClassedPoint> ReadNavaids(string navBasePath)
    {
        var list = new List<ClassedPoint>();
        foreach (var (h, f) in Rows(navBasePath))
        {
            string C(string n) { var i = Col(h, n); return i >= 0 && i < f.Count ? f[i].Trim() : ""; }
            var cls = NavClass(C("NAV_TYPE"), C("ALT_CODE"));
            if (cls is null || C("NAV_ID").Length == 0) continue;
            if (!double.TryParse(C("LAT_DECIMAL"), NumberStyles.Float, CultureInfo.InvariantCulture, out var lat)
                || !double.TryParse(C("LONG_DECIMAL"), NumberStyles.Float, CultureInfo.InvariantCulture, out var lon))
                continue;
            list.Add(new ClassedPoint(C("NAV_ID"), lat, lon, cls));
        }
        return list;
    }

    public static List<ClassedPoint> ReadFixes(string fixBasePath)
    {
        var list = new List<ClassedPoint>();
        foreach (var (h, f) in Rows(fixBasePath))
        {
            string C(string n) { var i = Col(h, n); return i >= 0 && i < f.Count ? f[i].Trim() : ""; }
            var cls = FixClasses(C("CHARTS"));
            if (cls.Length == 0 || C("FIX_ID").Length == 0) continue;
            if (!double.TryParse(C("LAT_DECIMAL"), NumberStyles.Float, CultureInfo.InvariantCulture, out var lat)
                || !double.TryParse(C("LONG_DECIMAL"), NumberStyles.Float, CultureInfo.InvariantCulture, out var lon))
                continue;
            list.Add(new ClassedPoint(C("FIX_ID"), lat, lon, cls));
        }
        return list;
    }

    // ── SUA (ADDS GeoJSON) ───────────────────────────────────────────────────────

    static string Str(JsonElement o, string name)
    {
        if (o.ValueKind != JsonValueKind.Object || !o.TryGetProperty(name, out var v)) return "";
        return v.ValueKind switch
        {
            JsonValueKind.String => (v.GetString() ?? "").Trim(),
            JsonValueKind.Number => v.GetRawText(),
            _ => "",
        };
    }

    /// <summary>An ADDS altitude as the TSD would print it: SFC, UNL, or feet with its reference.</summary>
    public static string Altitude(string val, string uom, string code)
    {
        val = (val ?? "").Trim();
        uom = (uom ?? "").Trim().ToUpperInvariant();
        code = (code ?? "").Trim().ToUpperInvariant();
        if (code == "SFC" || val == "0") return "SFC";
        if (val is "" or "-9998" or "-9999") return code == "UNL" ? "UNL" : "";
        if (uom == "FL") return "FL" + val;
        return code is "" or "MSL" ? val : val + " " + code;
    }

    static readonly HashSet<string> SuaTypes = new(StringComparer.Ordinal) { "A", "MOA", "P", "R", "W" };

    /// <summary>US SUAs of the types the TSD draws, one outer ring each.</summary>
    public static List<SuaArea> ParseSua(string json)
    {
        var list = new List<SuaArea>();
        using var doc = JsonDocument.Parse(json);
        if (!doc.RootElement.TryGetProperty("features", out var feats) || feats.ValueKind != JsonValueKind.Array) return list;
        foreach (var f in feats.EnumerateArray())
        {
            if (f.ValueKind != JsonValueKind.Object || !f.TryGetProperty("properties", out var p)) continue;
            var type = Str(p, "TYPE_CODE").ToUpperInvariant();
            if (!SuaTypes.Contains(type)) continue;
            var country = Str(p, "COUNTRY");
            if (country.Length > 0 && !country.Equals("UNITED STATES", StringComparison.OrdinalIgnoreCase)) continue;
            if (!f.TryGetProperty("geometry", out var g) || g.ValueKind != JsonValueKind.Object) continue;
            if (!g.TryGetProperty("coordinates", out var co) || co.ValueKind != JsonValueKind.Array || co.GetArrayLength() == 0) continue;
            var outer = Str(g, "type") switch
            {
                "Polygon" => co[0],
                "MultiPolygon" when co[0].ValueKind == JsonValueKind.Array && co[0].GetArrayLength() > 0 => co[0][0],
                _ => default,
            };
            if (outer.ValueKind != JsonValueKind.Array) continue;
            var ring = new List<double[]>();
            foreach (var pt in outer.EnumerateArray())
                if (pt.ValueKind == JsonValueKind.Array && pt.GetArrayLength() >= 2
                    && pt[0].ValueKind == JsonValueKind.Number && pt[1].ValueKind == JsonValueKind.Number)
                    ring.Add(new[] { Math.Round(pt[0].GetDouble(), 4), Math.Round(pt[1].GetDouble(), 4) });
            if (ring.Count < 3) continue;
            list.Add(new SuaArea(Str(p, "NAME"), type,
                Altitude(Str(p, "LOWER_VAL"), Str(p, "LOWER_UOM"), Str(p, "LOWER_CODE")),
                Altitude(Str(p, "UPPER_VAL"), Str(p, "UPPER_UOM"), Str(p, "UPPER_CODE")),
                Str(p, "TIMESOFUSE"), ring));
        }
        return list;
    }
}
