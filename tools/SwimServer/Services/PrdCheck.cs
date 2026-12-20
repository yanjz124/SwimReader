// Preferred route check: compares a departure's filed route with the FAA National Preferred
// Routes (prefroutes_db.csv, held by FaaRouteService) for its city pair, and the eligibility test
// (altitude, aircraft class, equipment, hours) that decides whether a preferred route applies.
//
// Ported from vatflow's shared/prd-check.js and shared/edst-apr.js
// (github.com/djbrombizzle/vatflow, by Matt, used with his permission). The eligibility half is
// what ERAM's EDST Route Menu uses for ATC Preferred Routes (TI 6110.101 3.2.1.2); ERAM's APRs
// are facility adaptation, and the FAA preferred routes are the closest public data.

using System.Text.RegularExpressions;

namespace SwimServer;

static class PrdCheck
{
    static readonly HashSet<string> Rnav = new() { "G", "L", "Z", "I", "C", "Y", "V", "S" };

    /// <summary>A SID or STAR with its version digit dropped (OZZZI2 -> OZZZI#), so a new chart number still matches.</summary>
    public static string ProcBase(string tok)
    {
        var m = Regex.Match(tok, @"^([A-Z]{3,6})\d([A-Z]?)$");
        return m.Success ? $"{m.Groups[1].Value}#{m.Groups[2].Value}" : tok;
    }
    static bool IsProc(string t) => t.Contains('#');

    /// <summary>KATL -> ATL; anything else unchanged (PANC keeps its id).</summary>
    public static string ShortApt(string? a)
    {
        var s = (a ?? "").Trim().ToUpperInvariant();
        return s.Length == 4 && s[0] == 'K' ? s[1..] : s;
    }

    /// <summary>Route string -> comparable tokens: airports, DCT, speed/level groups and "/..." suffixes dropped, ERAM dots split, procedure versions dropped, repeats collapsed.</summary>
    public static List<(string T, string Raw)> RouteParts(string? route, string? dep, string? arr)
    {
        var drop = new HashSet<string> { "DCT", "IFR", "VFR", "SID", "STAR", "" };
        foreach (var a in new[] { dep, arr })
        {
            var s = (a ?? "").Trim().ToUpperInvariant();
            if (s.Length > 0) { drop.Add(s); drop.Add(ShortApt(s)); drop.Add("K" + s); }
        }
        var outp = new List<(string, string)>();
        foreach (var piece in Regex.Split((route ?? "").ToUpperInvariant(), @"[\s.]+"))
        {
            var raw = Regex.Replace(piece.Split('/')[0], "[^A-Z0-9]", "");
            if (drop.Contains(raw)) continue;
            if (Regex.IsMatch(raw, @"^[NKM]\d{3,4}(?:[FASM]\d{3,4}|VFR)?$") && Regex.IsMatch(raw, @"\d{3}")) continue;
            var t = ProcBase(raw);
            if (outp.Count == 0 || outp[^1].Item1 != t) outp.Add((t, raw));
        }
        return outp;
    }

    public sealed record Cmp(string Level, double Score, List<int> FiledOff, List<string> Missing);

    /// <summary>Compare filed tokens with one preferred route's. A SID first or STAR last that the preferred route leaves open is accepted.</summary>
    public static Cmp CompareRoute(IReadOnlyList<string> filed, IReadOnlyList<string> pref)
    {
        int lo = 0, hi = filed.Count;
        if (filed.Count > 0 && IsProc(filed[0]) && !(pref.Count > 0 && IsProc(pref[0])) && !pref.Contains(filed[0])) lo = 1;
        if (hi > lo && IsProc(filed[hi - 1]) && !(pref.Count > 0 && IsProc(pref[^1])) && !pref.Contains(filed[hi - 1])) hi--;
        var core = filed.Skip(lo).Take(hi - lo).ToList();
        int n = core.Count, m = pref.Count;
        var d = new int[n + 1, m + 1];
        for (int i = n - 1; i >= 0; i--)
            for (int j = m - 1; j >= 0; j--)
                d[i, j] = core[i] == pref[j] ? d[i + 1, j + 1] + 1 : Math.Max(d[i + 1, j], d[i, j + 1]);
        var ia = new HashSet<int>(); var ib = new HashSet<int>();
        for (int i = 0, j = 0; i < n && j < m;)
        {
            if (core[i] == pref[j]) { ia.Add(i); ib.Add(j); i++; j++; }
            else if (d[i + 1, j] >= d[i, j + 1]) i++;
            else j++;
        }
        var filedOff = Enumerable.Range(0, n).Where(i => !ia.Contains(i)).Select(i => i + lo).ToList();
        var missing = pref.Where((_, j) => !ib.Contains(j)).ToList();
        var level = "mismatch";
        if (filedOff.Count == 0 && missing.Count == 0) level = "match";
        else if (missing.Count == 0 && n > 0) level = "close";              // every preferred item, in order, plus extras
        else if (m >= 3 && missing.Count == 1 && filedOff.Count <= 1 && n > 0) level = "close";
        return new Cmp(level, 2.0 * d[0, 0] / Math.Max(1, n + m), filedOff, missing);
    }

    static int? Hundreds(string s)
    {
        var t = s.Replace("FL", "").Replace(" ", "");
        if (!int.TryParse(t, out var v)) return null;
        return v >= 1000 ? (int)Math.Round(v / 100.0) : v;
    }

    /// <summary>The Altitude column: a range in hundreds of feet, or TEC class limits (J jet, M turboprop, P non-jet 190 kt+, Q non-jet under 190 kt), or null when it says nothing checkable.</summary>
    public sealed record Alt(int? Min, int? Max, Dictionary<char, int>? Classes);

    public static Alt? ParseAltitude(string? text)
    {
        var s = Regex.Replace((text ?? "").ToUpperInvariant(), @"\s+", " ").Trim();
        if (s.Length == 0) return null;
        if (Regex.IsMatch(s, @"^(?:[JMPQ]+\d{2,3})+$"))
        {
            var classes = new Dictionary<char, int>();
            var pend = new List<char>();
            foreach (Match m in Regex.Matches(s, @"([JMPQ])|(\d{2,3})"))
            {
                if (m.Groups[1].Success) pend.Add(m.Groups[1].Value[0]);
                else { foreach (var c in pend) classes[c] = int.Parse(m.Groups[2].Value); pend.Clear(); }
            }
            return new Alt(null, null, classes);
        }
        const string num = @"(FL ?\d{2,3}|\d{2,5})";
        Match mm;
        if ((mm = Regex.Match(s, $"^{num} ?(?:-|TO) ?{num}")).Success) return new Alt(Hundreds(mm.Groups[1].Value), Hundreds(mm.Groups[2].Value), null);
        if ((mm = Regex.Match(s, $"^(?:AOA|AT OR ABOVE) {num}$")).Success || (mm = Regex.Match(s, $"^{num} AND ABOVE$")).Success)
            return new Alt(Hundreds(mm.Groups[1].Value), null, null);
        if ((mm = Regex.Match(s, $"^(?:AOB|AT OR BELOW) {num}$")).Success || (mm = Regex.Match(s, $"^{num} AND BELOW$")).Success)
            return new Alt(null, Hundreds(mm.Groups[1].Value), null);
        if (Regex.IsMatch(s, $"^{num}(?: ?(?:OR|/) ?{num})*$"))
        {
            var all = Regex.Matches(s, @"FL ?\d{2,3}|\d{2,5}").Select(x => Hundreds(x.Value) ?? 0).ToList();
            return new Alt(null, all.Max(), null);
        }
        return null;
    }

    /// <summary>"jet" | "turboprop" | "piston" | null, from TFMS's engine class (JET, TURBO..., PISTON / PROP).</summary>
    public static string? EngineClass(string? tfmsEngine)
    {
        var e = (tfmsEngine ?? "").Trim().ToUpperInvariant();
        if (e.StartsWith("JET") || e == "J") return "jet";
        if (e.StartsWith("TURBO") || e == "T") return "turboprop";
        if (e.StartsWith("PISTON") || e.StartsWith("PROP") || e == "P") return "piston";
        return null;
    }

    static char? TecClass(string? cls, int tas) => cls switch
    {
        "jet" => 'J',
        "turboprop" => 'M',
        "piston" => tas >= 190 ? 'P' : 'Q',
        _ => null,
    };

    public static bool InHours(string? hours, DateTime now)
    {
        var spans = Regex.Matches(hours ?? "", @"(\d{2})(\d{2})-(\d{2})(\d{2})");
        if (spans.Count == 0) return true;
        var t = now.Hour * 60 + now.Minute;
        foreach (Match sp in spans)
        {
            int a = int.Parse(sp.Groups[1].Value) * 60 + int.Parse(sp.Groups[2].Value);
            int b = int.Parse(sp.Groups[3].Value) * 60 + int.Parse(sp.Groups[4].Value);
            if (a <= b ? t >= a && t <= b : t >= a || t <= b) return true;
        }
        return false;
    }

    /// <summary>
    /// The FAA equipment suffix for the RNAV test: the one the plan carries, else "L" when the ICAO
    /// plan has PBN codes (RNAV approved), else null, which leaves the equipment test out rather
    /// than failing a flight whose capability is simply unknown.
    /// </summary>
    public static string? Suffix(string? sfdps, string? tfms, string? pbn)
    {
        foreach (var e in new[] { sfdps, tfms })
        {
            var t = (e ?? "").Trim().ToUpperInvariant();
            if (t.Length == 1 && char.IsLetter(t[0])) return t;
        }
        return string.IsNullOrWhiteSpace(pbn) ? null : "L";
    }

    /// <summary>The flight, as the eligibility test needs it. Alt in hundreds of feet (0 = unknown).</summary>
    public sealed record Flight(string? Cls, string? EquipSuffix, int Tas, int Alt);

    /// <summary>Why a preferred route does not fit the flight (empty = eligible).</summary>
    public static List<string> Problems(PrefRouteRow row, Flight f, DateTime now)
    {
        var outp = new List<string>();
        var alt = f.Alt;
        var pa = ParseAltitude(row.Altitude);
        var type = (row.Type ?? "").Trim().ToUpperInvariant();
        if (pa?.Classes is { } classes)
        {
            var k = TecClass(f.Cls, f.Tas);
            if (k is { } kk && !classes.ContainsKey(kk)) outp.Add("AIRCRAFT CLASS");
            else if (k is { } k2 && alt > 0 && alt > classes[k2]) outp.Add("ALTITUDE");
        }
        else if (pa is not null && alt > 0)
        {
            if ((pa.Min is { } mn && alt < mn) || (pa.Max is { } mx && alt > mx)) outp.Add("ALTITUDE");
        }
        else if (alt > 0)
        {
            if ((type is "H" or "SHD" or "HPD") && alt < 180) outp.Add("ALTITUDE");
            if ((type is "L" or "SLD" or "TEC") && alt >= 180) outp.Add("ALTITUDE");
        }
        var a = (row.Aircraft ?? "").ToUpperInvariant();
        var suffix = (f.EquipSuffix ?? "").Trim().ToUpperInvariant();
        if (suffix.Length > 0 && Regex.IsMatch(a, @"RNAV|GPS|DME/DME") && !Rnav.Contains(suffix)) outp.Add("EQUIPMENT");
        var noNonJet = Regex.Replace(a, @"NON[- ]?JETS?", "");
        bool jets = Regex.IsMatch(noNonJet, @"\bJETS?\b|TURBOJET"), props = Regex.IsMatch(a, @"NON[- ]?JET|PROP|PISTON|SINGLE ENGINE");
        if (props && !jets) { if (f.Cls == "jet") outp.Add("AIRCRAFT CLASS"); }   // "TURBOJETS & TURBOPROPS" takes both
        else if (jets && !props && f.Cls is not null && f.Cls != "jet") outp.Add("AIRCRAFT CLASS");
        if (!InHours(row.Hours, now)) outp.Add("TIME");
        return outp;
    }

    public sealed record Pref(PrefRouteRow Row, List<string> Tokens, bool Eligible, List<string> Problems, Cmp Cmp);

    /// <summary>
    /// ok (filed matches the best eligible preferred route), check (close: extras or one fix off),
    /// flag (does not follow it), none (no preferred route for the city pair), na (some, but none
    /// applies to this flight). None and na are not flagged.
    /// </summary>
    public sealed record Result(string Status, Pref? Best, List<Pref> Prefs, List<(string T, string Raw)> Filed);

    static readonly Dictionary<string, int> Rank = new() { ["match"] = 0, ["close"] = 1, ["mismatch"] = 2 };

    public static Result Check(string? dep, string? arr, string? route, Flight f, IEnumerable<PrefRouteRow> rows, DateTime at)
    {
        var depS = ShortApt(dep); var arrS = ShortApt(arr);
        var filedParts = RouteParts(route, dep, arr);
        var filed = filedParts.Select(p => p.T).ToList();
        var seen = new HashSet<string>();
        var prefs = new List<Pref>();
        foreach (var row in rows)
        {
            if (ShortApt(row.Orig) != depS || ShortApt(row.Dest) != arrS) continue;
            if (!seen.Add(row.Route)) continue;
            var tokens = RouteParts(row.Route, row.Orig, row.Dest).Select(p => p.T).ToList();
            var probs = Problems(row, f, at);
            prefs.Add(new Pref(row, tokens, probs.Count == 0, probs, CompareRoute(filed, tokens)));
        }
        static int Seq(PrefRouteRow r) => int.TryParse(r.Seq, out var s) ? s : 0;
        prefs = prefs.OrderByDescending(p => p.Eligible).ThenBy(p => Rank[p.Cmp.Level])
            .ThenByDescending(p => p.Cmp.Score).ThenBy(p => Seq(p.Row)).ToList();
        if (prefs.Count == 0) return new Result("none", null, prefs, filedParts);
        var best = prefs[0];
        if (!best.Eligible) return new Result("na", null, prefs, filedParts);
        var status = best.Cmp.Level switch { "match" => "ok", "close" => "check", _ => "flag" };
        return new Result(status, best, prefs, filedParts);
    }
}
