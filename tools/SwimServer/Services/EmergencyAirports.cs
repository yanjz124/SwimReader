using System.Text.RegularExpressions;

namespace SwimServer;

/// <summary>
/// STARS emergency airport / heliport readout and Hospital list, TI 6191.409 §7.1, §7.2, §7.5-7.7.
///
/// Real STARS reads both from site adaptation, which is not published. Ours come from NASR:
/// - an emergency field is an operational public-use airport, or any operational heliport;
/// - the aircraft category it can take (1 = most demanding, 4 = least) is ours, from its longest
///   hard-surface runway: 8,000 ft and up 1, 5,000 2, 3,000 3, any other usable runway 4;
/// - a field "has a helipad" when it is a heliport or lists an H runway (NASR names helipads H1...);
/// - the Hospital list is the heliports whose name says hospital / medical / health, so every entry
///   has a helipad (the real list can name hospitals without one).
/// Pilot controlled lighting is not in the NASR fields we read, so the PL indicator stays blank.
/// </summary>
static class EmergencyAirports
{
    public sealed record Field(string Id, string Name, double Lat, double Lon, int? ElevFt,
        bool Heliport, int Category, bool Helipad, bool HelipadLit,
        string? Rwy, int? RwyLen, int? RwyWid, bool RwyLit, string RwySurface,
        string? Pad, string PadSurface, string Unicom, double MagVarDeg = 0);

    public sealed record Hospital(string Id, string Name, double Lat, double Lon, bool Helipad, bool Lit);

    static readonly string[] HardSurfaces = { "ASPH", "CONC", "PEM", "BITU", "TRTD" };

    public static List<Field> Build(IEnumerable<AirportInfo> airports,
        IReadOnlyDictionary<string, List<RunwayDef>> runways, IReadOnlyDictionary<string, string> unicom)
    {
        var list = new List<Field>();
        foreach (var a in airports)
        {
            if (!a.Status.Equals("O", StringComparison.OrdinalIgnoreCase)) continue;
            bool heli = a.SiteType.Equals("H", StringComparison.OrdinalIgnoreCase);
            bool airport = a.SiteType.Equals("A", StringComparison.OrdinalIgnoreCase);
            if (!heli && !(airport && a.FacilityUse.Equals("PU", StringComparison.OrdinalIgnoreCase))) continue;
            runways.TryGetValue(a.Lid, out var rl);
            rl ??= new List<RunwayDef>();
            var pads = rl.Where(IsPad).ToList();
            var strips = rl.Where(r => !IsPad(r) && !IsWater(r)).ToList();
            var longest = strips.OrderByDescending(r => r.LenFt ?? 0).FirstOrDefault();
            var longestHard = strips.Where(IsHard).Max(r => r.LenFt) ?? 0;
            int cat = 0;
            if (!heli && longest is not null)
                cat = longestHard >= 8000 ? 1 : longestHard >= 5000 ? 2 : longestHard >= 3000 ? 3 : 4;
            var pad = pads.FirstOrDefault();
            bool helipad = heli || pad is not null;
            if (cat == 0 && !helipad) continue;
            unicom.TryGetValue(a.Lid, out var uni);
            list.Add(new Field(a.Lid, a.Name, a.Lat, a.Lon,
                a.ElevFt is { } e ? (int)Math.Round(e) : null,
                heli, cat, helipad, pad is not null && Lit(pad.Lights),
                longest?.Id, longest?.LenFt, longest?.WidthFt, longest is not null && Lit(longest.Lights),
                Surface(longest?.Surface), pad?.Id, Surface(pad?.Surface), uni ?? "", a.MagVarDeg ?? 0));
        }
        return list;
    }

    static bool IsPad(RunwayDef r) => r.Id.StartsWith('H') && r.Id.Length > 1 && char.IsDigit(r.Id[1]);
    static bool IsWater(RunwayDef r) => (r.Surface ?? "").StartsWith("WATER", StringComparison.OrdinalIgnoreCase);
    static bool IsHard(RunwayDef r) => HardSurfaces.Any(s => (r.Surface ?? "").StartsWith(s, StringComparison.OrdinalIgnoreCase));
    static bool Lit(string? code) => !string.IsNullOrWhiteSpace(code) &&
        !code.Trim().Equals("NONE", StringComparison.OrdinalIgnoreCase);

    /// <summary>NASR surface code to the readout's word (up to 8 characters).</summary>
    public static string Surface(string? code)
    {
        if (string.IsNullOrWhiteSpace(code)) return "";
        var first = code.Trim().ToUpperInvariant().Split('-', '/', ' ')[0];
        var word = first switch
        {
            "ASPH" => "ASPHALT",
            "CONC" => "CONCRETE",
            "GRVL" => "GRAVEL",
            "TRTD" => "TREATED",
            "ROOFTOP" or "ROOF" => "ROOFTOP",
            "BITU" => "BITUMIN",
            "MATS" => "MATS",
            _ => first,
        };
        return word.Length > 8 ? word[..8] : word;
    }

    static readonly string[] NameNoise = { "AIRPORT", "ARPT", "FLD", "FIELD", "MUNI", "RGNL", "INTL", "HELIPORT", "HELISTOP" };

    /// <summary>Up to 12 characters, as the readout allows. Generic words are dropped first.</summary>
    public static string ShortName(string name, int max = 12)
    {
        var words = name.ToUpperInvariant().Split(' ', StringSplitOptions.RemoveEmptyEntries).ToList();
        var kept = words.Where(w => !NameNoise.Contains(w)).ToList();
        var s = string.Join(' ', kept.Count > 0 ? kept : words);
        return s.Length > max ? s[..max].TrimEnd() : s;
    }

    /// <summary>
    /// Fields that meet the entered criteria, closest first (§7.2). <paramref name="cat"/> 0 = helipad,
    /// 1-4 = fields that take that category (a category 2 request also returns category 1 fields).
    /// <paramref name="lit"/> requires the longest runway (helipad for 0) to be lighted.
    /// </summary>
    public static IEnumerable<(Field f, double nm)> Closest(IEnumerable<Field> fields, double lat, double lon,
        int cat, bool lit, double maxNm)
    {
        return fields
            .Where(f => cat == 0 ? f.Helipad && (!lit || f.HelipadLit || (f.Heliport && f.RwyLit))
                                 : f.Category > 0 && f.Category <= cat && (!lit || f.RwyLit))
            .Select(f => (f, nm: Geo.Nm(lat, lon, f.Lat, f.Lon)))
            .Where(x => x.nm <= maxNm)
            .OrderBy(x => x.nm);
    }

    /// <summary>Every field within <paramref name="maxNm"/>, closest first (§7.1's second slew).</summary>
    public static IEnumerable<(Field f, double nm)> Within(IEnumerable<Field> fields, double lat, double lon, double maxNm) =>
        fields.Select(f => (f, nm: Geo.Nm(lat, lon, f.Lat, f.Lon))).Where(x => x.nm <= maxNm).OrderBy(x => x.nm);

    /// <summary>
    /// The two readout lines of Figure 7-1, e.g. <c>BVY(BEVERLY)0108 063/1.99</c> and
    /// <c>16/34 5001x100/L/ASPHALT 122.950</c>. Bearing and range are left off when the point is
    /// under 1 nm from the field (§7.1). <paramref name="helipad"/> prints the helipad instead of the
    /// longest runway (a heliport, or a category 0 request).
    /// </summary>
    public static string[] Readout(Field f, double fromLat, double fromLon, bool helipad)
    {
        var nm = Geo.Nm(fromLat, fromLon, f.Lat, f.Lon);
        var elev = f.ElevFt is { } e ? (e < 0 ? "-" + (-e).ToString("000") : e.ToString("0000")) : "----";
        var l1 = $"{f.Id}({ShortName(f.Name)}){elev}";
        if (nm >= 1) l1 += $" {MagBearing(f, fromLat, fromLon):000}/{nm:0.00}";
        string l2;
        if (helipad || f.Category == 0)
        {
            var id = f.Pad ?? f.Rwy ?? "H";
            var surf = f.Pad is not null ? f.PadSurface : f.RwySurface;
            bool lt = f.Pad is not null ? f.HelipadLit : f.RwyLit;
            l2 = $"{id} {(lt ? "L" : " ")}/{surf}";
        }
        else
        {
            var dims = f.RwyLen is { } len ? $"{len}x{f.RwyWid?.ToString() ?? ""}" : "";
            l2 = $"{f.Rwy} {dims}/{(f.RwyLit ? "L" : " ")}/{f.RwySurface}";
        }
        if (f.Unicom.Length > 0) l2 += " " + f.Unicom;
        return new[] { l1, l2 };
    }

    /// <summary>Magnetic bearing from the point to the field, 001-360, with the field's declination.</summary>
    public static int MagBearing(Field f, double fromLat, double fromLon)
    {
        var b = (int)Math.Round(((Geo.Bearing(fromLat, fromLon, f.Lat, f.Lon) - f.MagVarDeg) % 360 + 360) % 360);
        return b == 0 ? 360 : b;
    }

    static readonly Regex HospitalWords = new(
        @"\b(HOSP\w*|MEDICAL|MED|MC|MEDCTR|HEALTH\w*|CLINIC|TRAUMA|CHILDREN'?S|INFIRMARY)\b",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    /// <summary>Hospital heliports within <paramref name="maxNm"/>, closest first, at most <paramref name="max"/>.</summary>
    public static List<Hospital> Hospitals(IEnumerable<Field> fields, double lat, double lon, double maxNm, int max)
    {
        return fields
            .Where(f => f.Heliport && HospitalWords.IsMatch(f.Name))
            .Select(f => (f, nm: Geo.Nm(lat, lon, f.Lat, f.Lon)))
            .Where(x => x.nm <= maxNm)
            .OrderBy(x => x.nm).Take(max)
            .Select(x => new Hospital(x.f.Id, HospitalName(x.f.Name), x.f.Lat, x.f.Lon, true,
                x.f.HelipadLit || x.f.RwyLit))
            .ToList();
    }

    /// <summary>Figure 7-2 prints names like "BOSTON HOSPITAL" (15 characters): "HELIPORT" goes.</summary>
    public static string HospitalName(string name) => ShortName(name, 15);

    static class Geo
    {
        public static double Nm(double la1, double lo1, double la2, double lo2)
        {
            const double R = 3440.065;
            double p1 = la1 * Math.PI / 180, p2 = la2 * Math.PI / 180;
            double dp = p2 - p1, dl = (lo2 - lo1) * Math.PI / 180;
            double a = Math.Sin(dp / 2) * Math.Sin(dp / 2) + Math.Cos(p1) * Math.Cos(p2) * Math.Sin(dl / 2) * Math.Sin(dl / 2);
            return 2 * R * Math.Asin(Math.Min(1, Math.Sqrt(a)));
        }

        // TRUE bearing; MagBearing converts.
        public static double Bearing(double la1, double lo1, double la2, double lo2)
        {
            double p1 = la1 * Math.PI / 180, p2 = la2 * Math.PI / 180, dl = (lo2 - lo1) * Math.PI / 180;
            double y = Math.Sin(dl) * Math.Cos(p2);
            double x = Math.Cos(p1) * Math.Sin(p2) - Math.Sin(p1) * Math.Cos(p2) * Math.Cos(dl);
            return (Math.Atan2(y, x) * 180 / Math.PI + 360) % 360;
        }
    }
}
