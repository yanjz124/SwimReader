using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace SwimServer;

/// <summary>
/// Weather for the EDST SIG view and Wind Grid Display (TI 6110.101 ch. 10 and ch. 7).
/// ERAM gets SIGMETs and CWAs over its own weather links and winds from a gridded model; neither
/// is on SWIM, so both come from the Aviation Weather Center's public API, which the Pi can reach:
///   - SIGMETs: /api/data/airsigmet?format=json (domestic SIGMETs, convective and not).
///   - CWAs:    /api/data/cwa?format=json (Center Weather Advisories, one CWSU per ARTCC).
///   - Winds:   /api/data/windtemp (the FD winds and temperatures aloft text product).
/// The parsers here are pure so they can be tested without the network.
/// </summary>
static partial class WxAloft
{
    // ── FD winds and temperatures aloft ─────────────────────────────────────────

    public sealed record WindLevel(int Ft, int? Dir, int Spd, int? Temp, bool LightVariable);
    public sealed record WindStation(string Id, List<WindLevel> Levels);
    public sealed record WindProduct(DateTime? Based, DateTime? Valid, DateTime? UseFrom, DateTime? UseTo,
        List<int> LevelsFt, List<WindStation> Stations);

    [GeneratedRegex(@"DATA BASED ON (\d{2})(\d{2})(\d{2})Z")]
    private static partial Regex BasedRx();
    [GeneratedRegex(@"VALID (\d{2})(\d{2})(\d{2})Z(?:\s+FOR USE (\d{4})-(\d{4})Z)?")]
    private static partial Regex ValidRx();
    [GeneratedRegex(@"^\d{4}(?:[+-]\d{2}|\d{2})?$")]
    private static partial Regex WindTokRx();

    /// <summary>
    /// Parses one or more FD blocks. Each "FT" line gives the levels of the rows under it. A row
    /// is a 3-character station and one group per level; a group is left blank where the level is
    /// within 1,500 ft of the station (and for temperature at 3,000 ft), which only ever happens at
    /// the low end, so the groups present are aligned to the highest levels.
    /// </summary>
    public static WindProduct ParseFd(string text, DateTime nowUtc)
    {
        DateTime? based = null, valid = null, from = null, to = null;
        var levels = new List<int>();
        var allLevels = new SortedSet<int>();
        var stations = new Dictionary<string, WindStation>(StringComparer.OrdinalIgnoreCase);
        foreach (var raw in text.Replace("\r", "").Split('\n'))
        {
            var line = raw.TrimEnd();
            if (line.Length == 0) continue;
            var b = BasedRx().Match(line);
            if (b.Success && based is null) based = DayHourMin(b, nowUtc);
            var v = ValidRx().Match(line);
            if (v.Success && valid is null)
            {
                valid = DayHourMin(v, nowUtc);
                if (v.Groups[4].Success && valid is { } vd)
                {
                    from = NearHhmm(v.Groups[4].Value, vd);
                    to = NearHhmm(v.Groups[5].Value, vd);
                    if (from is { } f && to is { } t && t <= f) to = t.AddDays(1);
                }
            }
            var tok = line.Split(' ', StringSplitOptions.RemoveEmptyEntries);
            if (tok.Length > 1 && tok[0] == "FT")
            {
                levels = tok.Skip(1).Select(s => int.TryParse(s, NumberStyles.None, CultureInfo.InvariantCulture, out var n) ? n : -1)
                    .Where(n => n > 0).ToList();
                foreach (var l in levels) allLevels.Add(l);
                continue;
            }
            if (levels.Count == 0 || tok.Length < 2 || tok[0].Length != 3 || !tok[0].All(char.IsLetterOrDigit)) continue;
            var groups = tok.Skip(1).ToList();
            if (groups.Count > levels.Count || !groups.All(g => WindTokRx().IsMatch(g))) continue;
            var id = tok[0].ToUpperInvariant();
            if (!stations.TryGetValue(id, out var st)) stations[id] = st = new WindStation(id, new List<WindLevel>());
            var off = levels.Count - groups.Count;
            for (var i = 0; i < groups.Count; i++)
            {
                var ft = levels[off + i];
                if (Decode(groups[i], ft) is not { } w) continue;
                st.Levels.RemoveAll(x => x.Ft == ft);
                st.Levels.Add(w);
            }
        }
        foreach (var s in stations.Values) s.Levels.Sort((a, c) => a.Ft.CompareTo(c.Ft));
        return new WindProduct(based, valid, from, to, allLevels.ToList(),
            stations.Values.Where(s => s.Levels.Count > 0).OrderBy(s => s.Id, StringComparer.Ordinal).ToList());
    }

    /// <summary>
    /// One FD group: DDSS, DDSS+TT / DDSS-TT, or DDSSTT above 24,000 ft where temperatures are
    /// negative and the sign is left off. 9900 is light and variable. A direction of 51-86 means
    /// the speed is 100 kt or more (subtract 50 from the direction, add 100 to the speed), and
    /// 99 kt in that form is 199 kt or more.
    /// </summary>
    public static WindLevel? Decode(string g, int ft)
    {
        if (!WindTokRx().IsMatch(g)) return null;
        var dd = int.Parse(g[..2], CultureInfo.InvariantCulture);
        var ss = int.Parse(g.Substring(2, 2), CultureInfo.InvariantCulture);
        int? temp = null;
        if (g.Length == 7) temp = int.Parse(g.Substring(5, 2), CultureInfo.InvariantCulture) * (g[4] == '-' ? -1 : 1);
        else if (g.Length == 6) temp = -int.Parse(g.Substring(4, 2), CultureInfo.InvariantCulture);
        if (dd == 99 && ss == 0) return new WindLevel(ft, null, 0, temp, true);
        if (dd >= 51 && dd <= 86) { dd -= 50; ss += 100; }
        if (dd < 1 || dd > 36) return null;
        return new WindLevel(ft, dd * 10, ss, temp, false);
    }

    static DateTime? DayHourMin(Match m, DateTime now)
    {
        var day = int.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture);
        var hh = int.Parse(m.Groups[2].Value, CultureInfo.InvariantCulture);
        var mm = int.Parse(m.Groups[3].Value, CultureInfo.InvariantCulture);
        if (day < 1 || day > 31 || hh > 23 || mm > 59) return null;
        // The day of month nearest to now: this month, or the one before/after at a month's edge.
        DateTime? best = null;
        foreach (var mo in new[] { -1, 0, 1 })
        {
            var b = new DateTime(now.Year, now.Month, 1, 0, 0, 0, DateTimeKind.Utc).AddMonths(mo);
            if (day > DateTime.DaysInMonth(b.Year, b.Month)) continue;
            var t = b.AddDays(day - 1).AddHours(hh).AddMinutes(mm);
            if (best is null || Math.Abs((t - now).TotalHours) < Math.Abs((best.Value - now).TotalHours)) best = t;
        }
        return best;
    }

    static DateTime? NearHhmm(string hhmm, DateTime near)
    {
        if (hhmm.Length != 4 || !int.TryParse(hhmm, NumberStyles.None, CultureInfo.InvariantCulture, out var n)) return null;
        var h = n / 100 % 24; var m = n % 100;
        if (m > 59) return null;
        var t = near.Date.AddHours(h).AddMinutes(m);
        if ((t - near).TotalHours > 12) t = t.AddDays(-1);
        else if ((near - t).TotalHours > 12) t = t.AddDays(1);
        return t;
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
