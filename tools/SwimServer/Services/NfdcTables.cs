using System.Globalization;

namespace SwimServer;

/// <summary>
/// The NFDC Tool's reference tables in the Route Management Tool (RMT 1.50 User's Guide,
/// "Searching in the NFDC Tool", "Query Fields in the NFDC Tool" and "Query Results in the NFDC
/// Tool"), built from the NASR 28-day subscription files the server already downloads
/// (nasr-data/{cycle}). PrefRoutes is served by FaaRouteService; this class covers LocID, Fixes,
/// Airways, Navaids, Airports, DPs and STARs. AwyIntxn is not built (see docs/fidelity/rmt.md).
///
/// NASR column names are looked up from a list of candidates, and a column no candidate names is
/// left blank and reported in <see cref="Table.Missing"/>, so the response shows which ones the
/// live files lack. A table is read on first use and kept for its cycle (at most three at a time).
/// </summary>
static class NfdcTables
{
    public sealed record Table(string Name, string[] Cols, List<string[]> Rows, List<string> Missing, string Cycle);

    /// <summary>A query field: parameter name, the column it searches, and how it matches.</summary>
    public enum Match { Whole, Contains }
    public sealed record Field(string Param, string Col, Match How);

    public static readonly IReadOnlyDictionary<string, string[]> Columns = new Dictionary<string, string[]>
    {
        ["locid"] = new[] { "locid", "name", "location", "fltwo", "tie", "center" },
        ["fixes"] = new[] { "name", "state", "lat", "lon", "category", "center", "use", "pitch", "catch", "sua", "ext" },
        ["airways"] = new[] { "airway", "lat", "lon", "minalt", "fix", "type", "rnav", "seq" },
        ["navaids"] = new[] { "name", "lat", "lon", "type", "center", "class", "pitch", "catch", "sua" },
        ["airports"] = new[] { "airport", "name", "lat", "lon", "elev", "city", "state", "center" },
        ["dps"] = new[] { "proc", "trans", "tname", "lat", "lon", "type", "fix", "ext", "seq" },
        ["stars"] = new[] { "proc", "trans", "tname", "lat", "lon", "type", "fix", "ext", "seq" },
    };

    // The guide's query fields per table. Fields the files cannot answer are absent here and grayed
    // on the page (LocID FLTWO and Tie-in Facility, Airways Minimum Altitude).
    public static readonly IReadOnlyDictionary<string, Field[]> Fields = new Dictionary<string, Field[]>
    {
        ["locid"] = new Field[] { new("locid", "locid", Match.Whole), new("name", "name", Match.Contains),
            new("location", "location", Match.Contains), new("center", "center", Match.Whole) },
        ["fixes"] = new Field[] { new("name", "name", Match.Whole), new("state", "state", Match.Whole),
            new("category", "category", Match.Whole), new("center", "center", Match.Whole), new("use", "use", Match.Contains),
            new("pitch", "pitch", Match.Whole), new("catch", "catch", Match.Whole), new("sua", "sua", Match.Whole),
            new("ext", "ext", Match.Contains) },
        ["airways"] = new Field[] { new("airway", "airway", Match.Whole), new("fix", "fix", Match.Whole),
            new("type", "type", Match.Whole), new("rnav", "rnav", Match.Whole) },
        ["navaids"] = new Field[] { new("name", "name", Match.Whole), new("type", "type", Match.Contains),
            new("center", "center", Match.Whole), new("class", "class", Match.Contains), new("pitch", "pitch", Match.Whole),
            new("catch", "catch", Match.Whole), new("sua", "sua", Match.Whole) },
        ["airports"] = new Field[] { new("airport", "airport", Match.Whole), new("name", "name", Match.Contains),
            new("city", "city", Match.Contains), new("state", "state", Match.Whole), new("center", "center", Match.Whole) },
        ["dps"] = ProcFields(), ["stars"] = ProcFields(),
    };
    static Field[] ProcFields() => new Field[] { new("proc", "proc", Match.Whole), new("trans", "trans", Match.Whole),
        new("tname", "tname", Match.Whole), new("type", "type", Match.Whole), new("fix", "fix", Match.Whole),
        new("ext", "ext", Match.Contains) };

    static readonly object _lock = new();
    static readonly Dictionary<string, (Table T, DateTime Used)> _cache = new();

    /// <summary>The table for the NASR cycle in <paramref name="cycleDir"/>, read on first use.</summary>
    public static Table? Get(string name, string cycleDir, NasrData? nasr)
    {
        if (!Columns.ContainsKey(name) || !Directory.Exists(cycleDir)) return null;
        var cycle = Path.GetFileName(cycleDir.TrimEnd(Path.DirectorySeparatorChar));
        lock (_lock)
        {
            if (_cache.TryGetValue(name, out var hit) && hit.T.Cycle == cycle)
            {
                _cache[name] = (hit.T, DateTime.UtcNow);
                return hit.T;
            }
        }
        TextReader? Open(string file)
        {
            var p = Path.Combine(cycleDir, file);
            return File.Exists(p) && new FileInfo(p).Length > 0 ? new StreamReader(p) : null;
        }
        var t = Build(name, Open, Locator(nasr), cycle);
        lock (_lock)
        {
            _cache[name] = (t, DateTime.UtcNow);
            while (_cache.Count > 3)
                _cache.Remove(_cache.MinBy(kv => kv.Value.Used).Key);
        }
        return t;
    }

    /// <summary>Position of a fix, navaid or airport identifier from the loaded NASR data.</summary>
    public static Func<string, (double Lat, double Lon)?> Locator(NasrData? nasr) => id =>
    {
        if (nasr is null || string.IsNullOrEmpty(id)) return null;
        if (nasr.Fixes.TryGetValue(id, out var f) && f.Count > 0) return (f[0].Lat, f[0].Lon);
        if (nasr.Navaids.TryGetValue(id, out var n) && n.Count > 0) return (n[0].Lat, n[0].Lon);
        if (nasr.Airports.TryGetValue(id, out var a)) return (a.Lat, a.Lon);
        if (nasr.AirportsIcao.TryGetValue(id, out var ai)) return (ai.Lat, ai.Lon);
        return null;
    };

    /// <summary>Builds one table from the NASR CSV files <paramref name="open"/> returns.</summary>
    public static Table Build(string name, Func<string, TextReader?> open, Func<string, (double Lat, double Lon)?> locate, string cycle)
    {
        var missing = new List<string>();
        var rows = name switch
        {
            "airports" => Airports(open, missing),
            "navaids" => Navaids(open, missing),
            "fixes" => Fixes(open, missing),
            "airways" => Airways(open, locate, missing),
            "dps" => Procedures(open, "DP", locate, missing),
            "stars" => Procedures(open, "STAR", locate, missing),
            "locid" => LocIds(open, missing),
            _ => new List<string[]>(),
        };
        return new Table(name, Columns[name], rows, missing, cycle);
    }

    /// <summary>The rows whose fields match every query field (RMT wildcards and operators).</summary>
    public static (List<string[]> Rows, int Matched) Search(Table t, Func<string, string?> q, int limit)
    {
        var idx = t.Cols.Select((c, i) => (c, i)).ToDictionary(x => x.c, x => x.i);
        var fields = Fields[t.Name].Where(f => !string.IsNullOrWhiteSpace(q(f.Param))).ToList();
        var all = t.Rows.Where(r => fields.All(f =>
        {
            var v = r[idx[f.Col]];
            return f.How == Match.Whole ? RmtQuery.Field(v, q(f.Param)) : RmtQuery.Contains(v, q(f.Param));
        })).ToList();
        return (all.Take(Math.Clamp(limit, 1, 2000)).ToList(), all.Count);
    }

    // ── CSV access ──────────────────────────────────────────────────────────────────────────

    sealed class Csv
    {
        readonly List<string> _h;
        public Csv(List<string> headers) => _h = headers.Select(h => h.Trim()).ToList();
        /// <summary>Index of the first candidate column present, else -1 (and the first candidate
        /// is recorded as missing).</summary>
        public int Col(List<string> missing, params string[] names)
        {
            foreach (var n in names)
            {
                int i = _h.FindIndex(h => h.Equals(n, StringComparison.OrdinalIgnoreCase));
                if (i >= 0) return i;
            }
            missing.Add(names[0]);
            return -1;
        }
    }

    static IEnumerable<(Csv H, List<string> F)> Read(Func<string, TextReader?> open, string file, List<string> missing)
    {
        using var r = open(file);
        if (r is null) { missing.Add(file); yield break; }
        var head = r.ReadLine();
        if (head is null) { missing.Add(file); yield break; }
        var h = new Csv(NasrService.ParseCsvLine(head));
        while (r.ReadLine() is { } line) yield return (h, NasrService.ParseCsvLine(line));
    }

    static string At(List<string> f, int i) => i >= 0 && i < f.Count ? f[i].Trim() : "";
    static string Deg(double v) => v.ToString("0.0000", CultureInfo.InvariantCulture);
    static string Deg(string s) => double.TryParse(s, NumberStyles.Float, CultureInfo.InvariantCulture, out var v) ? Deg(v) : s;

    sealed class Cols
    {
        public int[] I = Array.Empty<int>();
        public bool Set;
    }

    static List<string[]> Airports(Func<string, TextReader?> open, List<string> missing)
    {
        var rows = new List<string[]>();
        var c = new Cols();
        foreach (var (h, f) in Read(open, "APT_BASE.csv", missing))
        {
            if (!c.Set)
            {
                c.I = new[] { h.Col(missing, "ARPT_ID"), h.Col(missing, "ARPT_NAME"), h.Col(missing, "LAT_DECIMAL"),
                    h.Col(missing, "LONG_DECIMAL"), h.Col(missing, "ELEV"), h.Col(missing, "CITY"),
                    h.Col(missing, "STATE_CODE"), h.Col(missing, "RESP_ARTCC_ID") };
                c.Set = true;
            }
            var id = At(f, c.I[0]);
            if (id.Length == 0) continue;
            var elev = At(f, c.I[4]);
            if (double.TryParse(elev, NumberStyles.Float, CultureInfo.InvariantCulture, out var e)) elev = Math.Round(e).ToString(CultureInfo.InvariantCulture);
            rows.Add(new[] { id, At(f, c.I[1]), Deg(At(f, c.I[2])), Deg(At(f, c.I[3])), elev, At(f, c.I[5]), At(f, c.I[6]), At(f, c.I[7]) });
        }
        return rows;
    }

    static List<string[]> Navaids(Func<string, TextReader?> open, List<string> missing)
    {
        var rows = new List<string[]>();
        var c = new Cols();
        foreach (var (h, f) in Read(open, "NAV_BASE.csv", missing))
        {
            if (!c.Set)
            {
                c.I = new[] { h.Col(missing, "NAV_ID"), h.Col(missing, "LAT_DECIMAL"), h.Col(missing, "LONG_DECIMAL"),
                    h.Col(missing, "NAV_TYPE"), h.Col(missing, "HIGH_ALT_ARTCC_ID", "ARTCC_ID", "LOW_ALT_ARTCC_ID"),
                    h.Col(missing, "ALT_CODE", "NAV_CLASS", "CLASS"), h.Col(missing, "PITCH_FLAG"),
                    h.Col(missing, "CATCH_FLAG"), h.Col(missing, "SUA_ATCAA_FLAG") };
                c.Set = true;
            }
            var id = At(f, c.I[0]);
            if (id.Length == 0) continue;
            rows.Add(new[] { id, Deg(At(f, c.I[1])), Deg(At(f, c.I[2])), At(f, c.I[3]), At(f, c.I[4]), At(f, c.I[5]),
                At(f, c.I[6]), At(f, c.I[7]), At(f, c.I[8]) });
        }
        return rows;
    }

    /// <summary>FIX_USE_CODE spelled out in the guide's words where the NASR code is one of its
    /// abbreviations; anything else is shown as sent.</summary>
    internal static string FixUse(string code) => code.ToUpperInvariant() switch
    {
        "RP" => "REP-PT",
        "WP" => "WAYPOINT",
        "MR" => "MIL-REP-PT",
        "MW" => "MIL-WAYPOINT",
        "CN" => "COORDN-FIX",
        "AB" => "ARTCC-BDRY",
        "AI" => "AWY-INTXN",
        "TP" => "TURN-PT",
        var x => x,
    };

    static List<string[]> Fixes(Func<string, TextReader?> open, List<string> missing)
    {
        var rows = new List<string[]>();
        var c = new Cols();
        foreach (var (h, f) in Read(open, "FIX_BASE.csv", missing))
        {
            if (!c.Set)
            {
                c.I = new[] { h.Col(missing, "FIX_ID"), h.Col(missing, "STATE_CODE"), h.Col(missing, "LAT_DECIMAL"),
                    h.Col(missing, "LONG_DECIMAL"), h.Col(missing, "ARTCC_ID_HIGH", "ARTCC_ID_LOW", "ARTCC_ID"),
                    h.Col(missing, "FIX_USE_CODE"), h.Col(missing, "PITCH_FLAG"), h.Col(missing, "CATCH_FLAG"),
                    h.Col(missing, "SUA_ATCAA_FLAG") };
                c.Set = true;
            }
            var id = At(f, c.I[0]);
            if (id.Length == 0) continue;
            var use = FixUse(At(f, c.I[5]));
            // The guide's Category is mil or fix; NASR has no such column, so it follows the fix use.
            var cat = use.StartsWith("MIL", StringComparison.OrdinalIgnoreCase) ? "MIL" : "FIX";
            rows.Add(new[] { id, At(f, c.I[1]), Deg(At(f, c.I[2])), Deg(At(f, c.I[3])), cat, At(f, c.I[4]), use,
                At(f, c.I[6]), At(f, c.I[7]), At(f, c.I[8]), "" });
        }
        return rows;
    }

    static List<string[]> Airways(Func<string, TextReader?> open, Func<string, (double Lat, double Lon)?> locate, List<string> missing)
    {
        var rows = new List<string[]>();
        var c = new Cols();
        foreach (var (h, f) in Read(open, "AWY_BASE.csv", missing))
        {
            if (!c.Set)
            {
                c.I = new[] { h.Col(missing, "AWY_ID"), h.Col(missing, "AIRWAY_STRING"), h.Col(missing, "AWY_LOCATION") };
                c.Set = true;
            }
            var id = At(f, c.I[0]);
            if (id.Length == 0) continue;
            var loc = At(f, c.I[2]).ToUpperInvariant();
            var type = loc is "A" or "H" ? loc : "";
            // RNAV routes are the Q, T, Y and TK routes; NASR's base file carries no RNAV flag.
            var rnav = id.Length > 1 && (id[0] is 'Q' or 'T' or 'Y' || id.StartsWith("TK", StringComparison.OrdinalIgnoreCase)) && char.IsDigit(id[^1]) ? "R" : "";
            int seq = 0;
            foreach (var fix in At(f, c.I[1]).Split(' ', StringSplitOptions.RemoveEmptyEntries))
            {
                seq += 10;
                var p = locate(fix);
                rows.Add(new[] { id, p is { } a ? Deg(a.Lat) : "", p is { } b ? Deg(b.Lon) : "", "", fix, type, rnav, seq.ToString(CultureInfo.InvariantCulture) });
            }
        }
        return rows;
    }

    static List<string[]> Procedures(Func<string, TextReader?> open, string kind, Func<string, (double Lat, double Lon)?> locate, List<string> missing)
    {
        var codeCol = kind + "_COMPUTER_CODE";
        var names = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var bc = new Cols();
        foreach (var (h, f) in Read(open, kind + "_BASE.csv", missing))
        {
            if (!bc.Set) { bc.I = new[] { h.Col(missing, codeCol), h.Col(missing, kind + "_NAME") }; bc.Set = true; }
            var code = At(f, bc.I[0]);
            if (code.Length > 0) names.TryAdd(code, At(f, bc.I[1]));
        }
        var raw = new List<(string Code, string Portion, string Route, string Trans, int Seq, string Point, string Type)>();
        var c = new Cols();
        foreach (var (h, f) in Read(open, kind + "_RTE.csv", missing))
        {
            if (!c.Set)
            {
                c.I = new[] { h.Col(missing, codeCol), h.Col(missing, "ROUTE_PORTION_TYPE"), h.Col(missing, "ROUTE_NAME"),
                    h.Col(missing, "TRANSITION_COMPUTER_CODE"), h.Col(missing, "POINT_SEQ"), h.Col(missing, "POINT"),
                    h.Col(missing, "POINT_TYPE") };
                c.Set = true;
            }
            var code = At(f, c.I[0]);
            var pt = At(f, c.I[5]);
            if (code.Length == 0 || pt.Length == 0) continue;
            int.TryParse(At(f, c.I[4]), out var s);
            raw.Add((code, At(f, c.I[1]), At(f, c.I[2]), At(f, c.I[3]), s, pt, At(f, c.I[6])));
        }
        var rows = new List<string[]>();
        foreach (var g in raw.GroupBy(r => r.Code, StringComparer.OrdinalIgnoreCase))
        {
            var code = g.Key;
            var proc = code.Contains('.') ? (kind == "DP" ? code[..code.IndexOf('.')] : code[(code.IndexOf('.') + 1)..]) : code;
            // RMT numbers each procedure's transitions itself ("assigned by RMT"); here in file order,
            // the common route first.
            int n = 0;
            foreach (var t in g.GroupBy(r => (r.Portion, r.Route, r.Trans)).OrderBy(t => t.Key.Portion.Equals("BODY", StringComparison.OrdinalIgnoreCase) ? 0 : 1))
            {
                n++;
                var tname = t.Key.Trans.Length > 0 ? t.Key.Trans : code;
                var ext = names.TryGetValue(code, out var nm) && nm.Length > 0 ? nm : "";
                if (t.Key.Route.Length > 0) ext = ext.Length > 0 ? ext + " " + t.Key.Route : t.Key.Route;
                foreach (var p in t.OrderBy(p => p.Seq))
                {
                    var loc = locate(p.Point);
                    rows.Add(new[] { proc, n.ToString(CultureInfo.InvariantCulture), tname, loc is { } a ? Deg(a.Lat) : "",
                        loc is { } b ? Deg(b.Lon) : "", p.Type, p.Point, ext, p.Seq.ToString(CultureInfo.InvariantCulture) });
                }
            }
        }
        return rows;
    }

    /// <summary>LocID: airports and navaids by identifier, with the facility name and type, city
    /// and state, and controlling center. FLTWO and the tie-in station are not in these files.</summary>
    static List<string[]> LocIds(Func<string, TextReader?> open, List<string> missing)
    {
        var rows = new List<string[]>();
        var c = new Cols();
        foreach (var (h, f) in Read(open, "APT_BASE.csv", missing))
        {
            if (!c.Set)
            {
                c.I = new[] { h.Col(missing, "ARPT_ID"), h.Col(missing, "ARPT_NAME"), h.Col(missing, "SITE_TYPE_CODE"),
                    h.Col(missing, "CITY"), h.Col(missing, "STATE_CODE"), h.Col(missing, "RESP_ARTCC_ID") };
                c.Set = true;
            }
            var id = At(f, c.I[0]);
            if (id.Length == 0) continue;
            var type = At(f, c.I[2]).ToUpperInvariant() switch
            {
                "A" => "AIRPORT",
                "H" => "HELIPORT",
                "S" => "SEAPLANE BASE",
                "B" => "BALLOONPORT",
                "G" => "GLIDERPORT",
                "U" => "ULTRALIGHT",
                var x => x,
            };
            rows.Add(new[] { id, Join(At(f, c.I[1]), type), Join(At(f, c.I[3]), At(f, c.I[4]), ", "), "", "", At(f, c.I[5]) });
        }
        var n = new Cols();
        foreach (var (h, f) in Read(open, "NAV_BASE.csv", missing))
        {
            if (!n.Set)
            {
                n.I = new[] { h.Col(missing, "NAV_ID"), h.Col(missing, "NAME"), h.Col(missing, "NAV_TYPE"), h.Col(missing, "CITY"),
                    h.Col(missing, "STATE_CODE"), h.Col(missing, "HIGH_ALT_ARTCC_ID", "ARTCC_ID", "LOW_ALT_ARTCC_ID") };
                n.Set = true;
            }
            var id = At(f, n.I[0]);
            if (id.Length == 0) continue;
            rows.Add(new[] { id, Join(At(f, n.I[1]), At(f, n.I[2])), Join(At(f, n.I[3]), At(f, n.I[4]), ", "), "", "", At(f, n.I[5]) });
        }
        rows.Sort((a, b) => string.CompareOrdinal(a[0], b[0]));
        return rows;
    }

    static string Join(string a, string b, string sep = " ") => a.Length == 0 ? b : b.Length == 0 ? a : a + sep + b;
}
