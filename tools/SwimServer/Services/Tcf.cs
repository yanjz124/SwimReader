using System.Globalization;
using System.Text.Json;

namespace SwimServer;

/// <summary>
/// The TFM Convective Forecast (TCF) from the Aviation Weather Center, for the TSD's Select Weather
/// dialog (TSD-C RM 9.6 pp. 5-124..5-130 describe the CCFP, which the TCF replaced). Source:
/// aviationweather.gov /api/data/tcf?format=geojson, one FeatureCollection holding every polygon of
/// the latest issuance for its three valid times, plus top-level issueTime and validTimes. Times
/// come as "20260715_2100". Outside the convective season the collection is simply empty.
/// Observed values (2026): coverage sparse or medium, confidence high, tops "290", "340", "390"
/// or ">400" (the schema says a number). Pure, so it is tested without the network.
/// </summary>
static class Tcf
{
    public sealed record Area(string Valid, string Coverage, string Confidence, string Tops,
        double[]? Label, List<double[]> Ring);

    public sealed record Product(string? Issue, List<string> Valid, List<Area> Areas);

    /// <summary>"20260715_2100" to "2026-07-15T21:00:00Z"; null when it does not parse.</summary>
    public static string? IsoTime(string? s)
    {
        if (string.IsNullOrWhiteSpace(s)) return null;
        return DateTime.TryParseExact(s.Trim(), "yyyyMMdd_HHmm", CultureInfo.InvariantCulture,
            DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var t)
            ? t.ToString("yyyy-MM-ddTHH:mm:ssZ", CultureInfo.InvariantCulture)
            : null;
    }

    static string Str(JsonElement o, string name)
    {
        if (o.ValueKind != JsonValueKind.Object || !o.TryGetProperty(name, out var v)) return "";
        return v.ValueKind switch
        {
            JsonValueKind.String => v.GetString() ?? "",
            JsonValueKind.Number => v.GetRawText(),
            _ => "",
        };
    }

    static double[]? Pair(JsonElement e)
    {
        if (e.ValueKind != JsonValueKind.Array || e.GetArrayLength() < 2) return null;
        if (e[0].ValueKind != JsonValueKind.Number || e[1].ValueKind != JsonValueKind.Number) return null;
        return new[] { Math.Round(e[0].GetDouble(), 3), Math.Round(e[1].GetDouble(), 3) };
    }

    /// <summary>Parses the GeoJSON. Null only when the text is not a FeatureCollection.</summary>
    public static Product? Parse(string json)
    {
        JsonDocument doc;
        try { doc = JsonDocument.Parse(json); }
        catch (JsonException) { return null; }
        using (doc)
        {
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("features", out var feats)
                || feats.ValueKind != JsonValueKind.Array)
                return null;

            var valid = new List<string>();
            if (root.TryGetProperty("validTimes", out var vt) && vt.ValueKind == JsonValueKind.Array)
                foreach (var v in vt.EnumerateArray())
                    if (IsoTime(v.ValueKind == JsonValueKind.String ? v.GetString() : null) is { } iso) valid.Add(iso);

            var areas = new List<Area>();
            foreach (var f in feats.EnumerateArray())
            {
                if (f.ValueKind != JsonValueKind.Object) continue;
                if (!f.TryGetProperty("geometry", out var geo) || Str(geo, "type") != "Polygon") continue;
                if (!geo.TryGetProperty("coordinates", out var coords) || coords.ValueKind != JsonValueKind.Array
                    || coords.GetArrayLength() == 0 || coords[0].ValueKind != JsonValueKind.Array)
                    continue;
                var ring = new List<double[]>();
                foreach (var p in coords[0].EnumerateArray())
                    if (Pair(p) is { } xy) ring.Add(xy);
                if (ring.Count < 3) continue;
                f.TryGetProperty("properties", out var pr);
                var at = IsoTime(Str(pr, "validTime"));
                if (at is null) continue;
                if (!valid.Contains(at)) valid.Add(at);
                double[]? label = pr.ValueKind == JsonValueKind.Object && pr.TryGetProperty("labelpos", out var lp) ? Pair(lp) : null;
                areas.Add(new Area(at, Str(pr, "coverage").ToLowerInvariant(), Str(pr, "confidence").ToLowerInvariant(),
                    Str(pr, "tops"), label, ring));
            }
            valid.Sort(StringComparer.Ordinal);
            var issue = IsoTime(root.TryGetProperty("issueTime", out var it) && it.ValueKind == JsonValueKind.String ? it.GetString() : null);
            return new Product(issue, valid, areas);
        }
    }
}
