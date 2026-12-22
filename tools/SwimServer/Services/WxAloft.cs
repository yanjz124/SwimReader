using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace SwimServer;

/// <summary>
/// Weather for the EDST SIG view and Wind Grid Display (TI 6110.101 ch. 10 and ch. 7).
/// ERAM gets SIGMETs and CWAs over its own weather links and winds from a gridded model; neither
/// is on SWIM, so they come from public APIs the Pi can reach. From the Aviation Weather Center:
///   - SIGMETs: /api/data/airsigmet?format=json (domestic SIGMETs, convective and not).
///   - CWAs:    /api/data/cwa?format=json (Center Weather Advisories, one CWSU per ARTCC).
/// From Open-Meteo (CC BY 4.0, free for non-commercial use): NOAA GFS winds and temperatures on
/// pressure levels. The FD text product used first was retired with the NAM model in November
/// 2026; the AWC endpoint now only answers that it is discontinued.
/// The parsers here are pure so they can be tested without the network.
/// </summary>
static partial class WxAloft
{
    // ── Winds and temperatures aloft ────────────────────────────────────────────

    public sealed record WindLevel(int Ft, int? Dir, int Spd, int? Temp, bool LightVariable);
    /// <summary>One grid point: its levels for each hour of <see cref="WindGrid.Hours"/>.</summary>
    public sealed record WindPoint(string Id, double Lat, double Lon, List<List<WindLevel>> ByHour);
    public sealed record WindGrid(List<DateTime> Hours, List<WindPoint> Points);

    /// <summary>
    /// GFS pressure levels and their pressure altitude in the standard atmosphere. Above the
    /// transition altitude that is exactly the flight level; below it is off by the altimeter setting.
    /// </summary>
    public static readonly (int Hpa, int Ft)[] WindLevels =
    {
        (925, 2500), (850, 4780), (700, 9880), (600, 13800), (500, 18290), (400, 23570),
        (300, 30070), (250, 34000), (200, 38660), (150, 44650), (100, 53080),
    };

    /// <summary>Levels closer to the ground than this are dropped, as the FD product did: the model
    /// fills pressure levels under the terrain with invented values.</summary>
    const double WindMinAglFt = 1500;

    /// <summary>The wind grid: every 2 degrees of latitude and longitude over the lower 48 (420
    /// points; about 120 NM north-south and 95 NM east-west). Was 3 by 3.5 degrees (153 points),
    /// which left a sector-sized Wind Grid Display with two or three arrows.</summary>
    public static List<(double Lat, double Lon)> WindGridPoints()
    {
        var pts = new List<(double, double)>();
        for (var a = 24.0; a <= 50; a += 2)
            for (var o = -125.0; o <= -67; o += 2)
                pts.Add((a, o));
        return pts;
    }

    /// <summary>The Open-Meteo GFS request for <paramref name="pts"/> (the whole grid when null):
    /// every <see cref="WindLevels"/> value for the 28 hours from <paramref name="nowUtc"/>. One
    /// request covers the current hour and forecasts to 24 hours for as long as it is kept.</summary>
    public static string WindUrl(DateTime nowUtc, IEnumerable<(double Lat, double Lon)>? pts = null)
    {
        var la = new List<string>(); var lo = new List<string>();
        foreach (var (a, o) in pts ?? WindGridPoints())
        {
            la.Add(a.ToString(CultureInfo.InvariantCulture));
            lo.Add(o.ToString(CultureInfo.InvariantCulture));
        }
        var vars = WindLevels.SelectMany(l => new[]
            { $"wind_speed_{l.Hpa}hPa", $"wind_direction_{l.Hpa}hPa", $"temperature_{l.Hpa}hPa" });
        static string H(DateTime t) => t.ToString("yyyy-MM-dd'T'HH':00'", CultureInfo.InvariantCulture);
        return "https://api.open-meteo.com/v1/gfs?latitude=" + string.Join(',', la) + "&longitude=" + string.Join(',', lo)
             + "&hourly=" + string.Join(',', vars) + "&wind_speed_unit=kn&timezone=GMT"
             + "&start_hour=" + H(nowUtc) + "&end_hour=" + H(nowUtc.AddHours(28));
    }

    /// <summary>Parses the Open-Meteo answer (one object per point), or null when it holds no winds.</summary>
    public static WindGrid? ParseWinds(string json)
    {
        using var doc = TryParse(json);
        if (doc is null || doc.RootElement.ValueKind != JsonValueKind.Array) return null;
        List<DateTime>? hours = null;
        var points = new List<WindPoint>();
        foreach (var e in doc.RootElement.EnumerateArray())
        {
            if (Num(e, "latitude") is not { } lat || Num(e, "longitude") is not { } lon) continue;
            if (!e.TryGetProperty("hourly", out var h) || h.ValueKind != JsonValueKind.Object
                || !h.TryGetProperty("time", out var tm) || tm.ValueKind != JsonValueKind.Array) continue;
            hours ??= tm.EnumerateArray().Select(t => ParseHour(t.GetString())).ToList();
            var groundFt = (Num(e, "elevation") ?? 0) / 0.3048;
            var byHour = hours.Select(_ => new List<WindLevel>()).ToList();
            foreach (var (hpa, ft) in WindLevels)
            {
                if (ft < groundFt + WindMinAglFt) continue;
                var spd = Series(h, $"wind_speed_{hpa}hPa");
                var dir = Series(h, $"wind_direction_{hpa}hPa");
                var temp = Series(h, $"temperature_{hpa}hPa");
                for (var i = 0; i < hours.Count; i++)
                {
                    if (At(spd, i) is not { } s || At(dir, i) is not { } d) continue;
                    var kt = (int)Math.Round(s);
                    byHour[i].Add(new WindLevel(ft, kt == 0 ? null : (int)Math.Round(d), kt,
                        At(temp, i) is { } t ? (int)Math.Round(t) : null, kt == 0));
                }
            }
            if (byHour.Any(l => l.Count > 0))
                points.Add(new WindPoint("G" + points.Count.ToString("000", CultureInfo.InvariantCulture), lat, lon, byHour));
        }
        return hours is { Count: > 0 } && points.Count > 0 ? new WindGrid(hours, points) : null;

        static DateTime ParseHour(string? s) => DateTime.Parse(s ?? "", CultureInfo.InvariantCulture,
            DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal);
        static JsonElement? Series(JsonElement h, string name) =>
            h.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Array ? v : null;
        static double? At(JsonElement? a, int i) =>
            a is { } v && i < v.GetArrayLength() && v[i].ValueKind == JsonValueKind.Number ? v[i].GetDouble() : null;
    }

    /// <summary>Index of the hour nearest <paramref name="want"/>, or -1 when the grid ends more
    /// than 90 minutes away from it (a stale copy that has run out).</summary>
    public static int HourIndex(WindGrid g, DateTime want)
    {
        var best = -1; var off = TimeSpan.FromMinutes(90);
        for (var i = 0; i < g.Hours.Count; i++)
            if ((g.Hours[i] - want).Duration() < off) { best = i; off = (g.Hours[i] - want).Duration(); }
        return best;
    }

    // ── SIGMETs and CWAs ──────────────────────────────────────────────────────

    public sealed record SigItem(string Id, string Kind, string Header, DateTime Receipt, DateTime? From, DateTime? To,
        string Text, string? Cwsu, List<double[]> Coords);

    /// <summary>AWC airsigmet JSON: keeps SIGMETs (convective or not), drops AIRMETs and outlooks.</summary>
    public static List<SigItem> ParseAirSigmet(string json, DateTime nowUtc)
    {
        var list = new List<SigItem>();
        foreach (var e in Items(json))
        {
            var type = Str(e, "airSigmetType", "type") ?? "";
            var raw = Str(e, "rawAirSigmet", "rawSigmet", "rawText", "text") ?? "";
            if (type.Contains("AIRMET", StringComparison.OrdinalIgnoreCase)
                || type.Contains("OUTLOOK", StringComparison.OrdinalIgnoreCase)) continue;
            if (!type.Contains("SIGMET", StringComparison.OrdinalIgnoreCase)
                && !raw.Contains("SIGMET", StringComparison.OrdinalIgnoreCase)) continue;
            var hazard = Str(e, "hazard") ?? "";
            var convective = hazard.Contains("CONVECTIVE", StringComparison.OrdinalIgnoreCase)
                || raw.Contains("CONVECTIVE SIGMET", StringComparison.OrdinalIgnoreCase);
            var from = Time(e, "validTimeFrom");
            var to = Time(e, "validTimeTo");
            if (to is { } tt && tt < nowUtc) continue;
            var receipt = Time(e, "receiptTime", "creationTime", "issueTime") ?? from ?? nowUtc;
            var text = Body(raw, "SIGMET");
            if (text.Length == 0) continue;
            var series = Str(e, "seriesId", "alphaChar") ?? "";
            list.Add(new SigItem($"S:{series}:{(from ?? receipt):yyyyMMddHHmm}:{Hash(text)}", "SIGMET",
                convective ? "WST SIGMET" : "WS SIGMET", receipt, from, to, text, null, Coords(e)));
        }
        return list;
    }

    /// <summary>AWC CWA JSON (Center Weather Advisories, issued by each ARTCC's CWSU).</summary>
    public static List<SigItem> ParseCwa(string json, DateTime nowUtc)
    {
        var list = new List<SigItem>();
        foreach (var e in Items(json))
        {
            var raw = Str(e, "cwaText", "rawCwa", "rawCWA", "rawText", "text") ?? "";
            var from = Time(e, "validTimeFrom");
            var to = Time(e, "validTimeTo");
            if (to is { } tt && tt < nowUtc) continue;
            var receipt = Time(e, "receiptTime", "creationTime", "issueTime") ?? from ?? nowUtc;
            var cwsu = (Str(e, "cwsu", "cwsuId", "icaoId") ?? "").ToUpperInvariant();
            if (cwsu.Length == 4 && cwsu[0] == 'K') cwsu = cwsu[1..];
            var text = Body(raw, "CWA");
            if (text.Length == 0) continue;
            var series = Str(e, "seriesId", "name") ?? "";
            list.Add(new SigItem($"C:{cwsu}:{series}:{(from ?? receipt):yyyyMMddHHmm}:{Hash(text)}", "CWA", "CWA",
                receipt, from, to, text, cwsu.Length > 0 ? cwsu : null, Coords(e)));
        }
        return list;
    }

    [GeneratedRegex(@"^[A-Z]{4}\d{2}\s+[A-Z]{4}\s+\d{6}")]
    private static partial Regex WmoRx();

    /// <summary>
    /// The product text on one line: WMO heading and AWIPS lines dropped (everything before the
    /// first line naming the product, when there is one), whitespace collapsed.
    /// </summary>
    public static string Body(string raw, string product)
    {
        var lines = raw.Replace("\r", "").Split('\n').Select(l => l.Trim()).Where(l => l.Length > 0).ToList();
        var at = lines.FindIndex(l => l.Contains(product, StringComparison.OrdinalIgnoreCase));
        if (at > 0) lines = lines.Skip(at).ToList();
        else if (lines.Count > 0 && WmoRx().IsMatch(lines[0])) lines = lines.Skip(1).ToList();
        return string.Join(' ', string.Join(' ', lines).Split(' ', StringSplitOptions.RemoveEmptyEntries));
    }

    static string Hash(string s)
    {
        unchecked
        {
            uint h = 2166136261;
            foreach (var c in s) { h ^= c; h *= 16777619; }
            return h.ToString("x8", CultureInfo.InvariantCulture);
        }
    }

    static IEnumerable<JsonElement> Items(string json)
    {
        var doc = TryParse(json);
        if (doc is null) yield break;
        using (doc)
        {
            var root = doc.RootElement;
            if (root.ValueKind == JsonValueKind.Object)
            {
                // GeoJSON FeatureCollection, or an object wrapping a list.
                if (root.TryGetProperty("features", out var feats) && feats.ValueKind == JsonValueKind.Array)
                {
                    foreach (var f in feats.EnumerateArray())
                        if (f.TryGetProperty("properties", out var p)) yield return MergeGeometry(p, f);
                    yield break;
                }
                foreach (var prop in root.EnumerateObject())
                    if (prop.Value.ValueKind == JsonValueKind.Array) { root = prop.Value; break; }
            }
            if (root.ValueKind != JsonValueKind.Array) yield break;
            foreach (var e in root.EnumerateArray())
                if (e.ValueKind == JsonValueKind.Object) yield return e.Clone();
        }
    }

    static JsonDocument? TryParse(string json)
    {
        try { return JsonDocument.Parse(json); }
        catch (JsonException) { return null; }
    }

    // For a GeoJSON feature: its properties, with the geometry's ring as "coords".
    static JsonElement MergeGeometry(JsonElement props, JsonElement feature)
    {
        using var ms = new MemoryStream();
        using (var w = new Utf8JsonWriter(ms))
        {
            w.WriteStartObject();
            foreach (var p in props.EnumerateObject()) p.WriteTo(w);
            if (feature.TryGetProperty("geometry", out var g) && g.ValueKind == JsonValueKind.Object
                && g.TryGetProperty("coordinates", out var c))
            {
                // Polygon: [[ [lon,lat], ... ]]; LineString: [[lon,lat], ...].
                var ring = c;
                while (ring.ValueKind == JsonValueKind.Array && ring.GetArrayLength() > 0
                       && ring[0].ValueKind == JsonValueKind.Array && ring[0].GetArrayLength() > 0
                       && ring[0][0].ValueKind == JsonValueKind.Array) ring = ring[0];
                w.WritePropertyName("coords");
                w.WriteStartArray();
                if (ring.ValueKind == JsonValueKind.Array)
                    foreach (var pt in ring.EnumerateArray())
                        if (pt.ValueKind == JsonValueKind.Array && pt.GetArrayLength() >= 2)
                        {
                            w.WriteStartObject();
                            w.WriteNumber("lat", pt[1].GetDouble());
                            w.WriteNumber("lon", pt[0].GetDouble());
                            w.WriteEndObject();
                        }
                w.WriteEndArray();
            }
            w.WriteEndObject();
        }
        using var merged = JsonDocument.Parse(ms.ToArray());
        return merged.RootElement.Clone();
    }

    static string? Str(JsonElement e, params string[] names)
    {
        foreach (var n in names)
            if (e.TryGetProperty(n, out var v))
            {
                if (v.ValueKind == JsonValueKind.String && v.GetString() is { Length: > 0 } s) return s;
                if (v.ValueKind == JsonValueKind.Number) return v.GetRawText();
            }
        return null;
    }

    static DateTime? Time(JsonElement e, params string[] names)
    {
        foreach (var n in names)
        {
            if (!e.TryGetProperty(n, out var v)) continue;
            if (v.ValueKind == JsonValueKind.Number && v.TryGetInt64(out var secs))
                return DateTimeOffset.FromUnixTimeSeconds(secs > 100_000_000_000 ? secs / 1000 : secs).UtcDateTime;
            if (v.ValueKind == JsonValueKind.String && DateTime.TryParse(v.GetString(), CultureInfo.InvariantCulture,
                    DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var t))
                return t;
        }
        return null;
    }

    static List<double[]> Coords(JsonElement e)
    {
        var list = new List<double[]>();
        if (!e.TryGetProperty("coords", out var c)) return list;
        if (c.ValueKind == JsonValueKind.String)
        {
            // "lat,lon;lat,lon" or "lat lon, lat lon"
            foreach (var part in c.GetString()!.Split(new[] { ';', '|' }, StringSplitOptions.RemoveEmptyEntries))
            {
                var n = part.Split(new[] { ',', ' ' }, StringSplitOptions.RemoveEmptyEntries);
                if (n.Length >= 2 && double.TryParse(n[0], NumberStyles.Float, CultureInfo.InvariantCulture, out var la)
                    && double.TryParse(n[1], NumberStyles.Float, CultureInfo.InvariantCulture, out var lo))
                    list.Add(new[] { la, lo });
            }
            return list;
        }
        if (c.ValueKind != JsonValueKind.Array) return list;
        foreach (var p in c.EnumerateArray())
        {
            double? la = null, lo = null;
            if (p.ValueKind == JsonValueKind.Object)
            {
                la = Num(p, "lat"); lo = Num(p, "lon");
            }
            else if (p.ValueKind == JsonValueKind.Array && p.GetArrayLength() >= 2
                     && p[0].ValueKind == JsonValueKind.Number && p[1].ValueKind == JsonValueKind.Number)
            {
                // GeoJSON order is [lon, lat].
                lo = p[0].GetDouble(); la = p[1].GetDouble();
            }
            if (la is { } a && lo is { } o && Math.Abs(a) <= 90 && Math.Abs(o) <= 180) list.Add(new[] { a, o });
        }
        return list;
    }

    static double? Num(JsonElement e, string name)
    {
        if (!e.TryGetProperty(name, out var v)) return null;
        if (v.ValueKind == JsonValueKind.Number) return v.GetDouble();
        if (v.ValueKind == JsonValueKind.String && double.TryParse(v.GetString(), NumberStyles.Float, CultureInfo.InvariantCulture, out var d)) return d;
        return null;
    }
}
