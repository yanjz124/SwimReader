using System.Globalization;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;

namespace SwimServer;

// Parsers for the route data the FAA publishes on fly.faa.gov. All pure, so the tests can feed them
// pages captured from the live site.
//
//   ATCSCC advisories   /adv/adv_list (one day's list) and /adv/adv_otherdis (one advisory). A
//                       ROUTE RQD/RMD/FYI advisory is a reroute: a name, a validity window, the
//                       traffic it applies to and a fixed-width table of routes. This is where the
//                       reroutes on a real TSD come from. TFMS's SWIM feed carries no reroutes at all
//                       (its message types were checked on the live feed: FXA, RSTR, APTC and the
//                       TMI flight lists, nothing else), so the advisories are the only public source.
//   National Playbook   /playbook/playbookMenu (the list) and /playbook/playbook?playkey= (one play).
//   CDRs                /rmt/data_file/codedswap_db.csv
//   Preferred routes    /rmt/data_file/prefroutes_db.csv

/// <summary>One route line from an advisory, a play, a CDR or a preferred route.</summary>
sealed record FaaRouteLine(string? Orig, string? Dest, string Text, string? Required, string Kind,
    string? Filters = null, string? Remarks = null);

/// <summary>A reroute advisory, as published.</summary>
sealed class FaaReroute
{
    public string DateKey = "";          // MMddyyyy, as the advisory database keys it
    public int Number;
    public string Header = "";
    public string? Name, TmiId, Action, ConstrainedArea, Reason, IncludeTraffic, Facilities, FlightStatus,
        Remarks, Modifications, Restrictions, ValidKind;
    public DateTime? Start, End;
    public List<FaaRouteLine> Routes = new();
    public List<string> Origins = new(), Dests = new();

    /// <summary>Later advisories replace earlier ones; this is the order.</summary>
    public long Seq => long.Parse(DateKey[4..8] + DateKey[0..4], CultureInfo.InvariantCulture) * 1000 + Number;
    public string Key => !string.IsNullOrEmpty(TmiId) ? TmiId! : (Name ?? DateKey + "/" + Number);
}

sealed record FaaAdvisoryRef(string DateKey, int Number, string Title);
sealed record FaaCancellation(string? Name, int? CancelsAdvisory);
sealed record PlaybookPlay(string Key, string Name, string Category);
sealed class PlaybookDetail
{
    public string Key = "", Name = "";
    public string? Impacted, Facilities;
    public List<FaaRouteLine> Routes = new();
}
sealed record CdrRow(string Code, string Orig, string Dest, string DepFix, string Route,
    string DCenter, string ACenter, string Centers, string Coord, string Play, string NavEqp);
sealed record PrefRouteRow(string Orig, string Route, string Dest, string Hours, string Type, string Area,
    string Altitude, string Aircraft, string Direction, string Seq, string DCenter, string ACenter);

static class FaaRouteParsers
{
    static readonly Regex Tag = new("<[^>]+>", RegexOptions.Compiled);
    static readonly Regex Ws = new(@"\s+", RegexOptions.Compiled);

    /// <summary>Tags stripped, entities decoded, whitespace collapsed.</summary>
    public static string Clean(string html) =>
        Ws.Replace(WebUtility.HtmlDecode(Tag.Replace(html, " ")).Replace('\u00A0', ' '), " ").Trim();

    // ── Advisories ─────────────────────────────────────────────────────────

    static readonly Regex ListLink = new(@"adv_otherdis\?adv_date=(\d{8})&(?:amp;)?advn=(\d+)",
        RegexOptions.Compiled | RegexOptions.IgnoreCase);
    static readonly Regex Row = new(@"<tr\b[^>]*>(.*?)</tr>", RegexOptions.Compiled | RegexOptions.IgnoreCase | RegexOptions.Singleline);

    /// <summary>The advisories on one day's list page, each with the row's text as its title.</summary>
    public static List<FaaAdvisoryRef> ParseList(string html)
    {
        var list = new List<FaaAdvisoryRef>();
        var seen = new HashSet<string>();
        foreach (Match r in Row.Matches(html))
        {
            var m = ListLink.Match(r.Groups[1].Value);
            if (!m.Success) continue;
            var key = m.Groups[1].Value + "/" + m.Groups[2].Value;
            if (!seen.Add(key)) continue;
            list.Add(new FaaAdvisoryRef(m.Groups[1].Value, int.Parse(m.Groups[2].Value, CultureInfo.InvariantCulture),
                Clean(r.Groups[1].Value)));
        }
        return list;
    }

    static readonly Regex HeaderTh = new(@"<th[^>]*class=""?header""?[^>]*>(.*?)</th>",
        RegexOptions.Compiled | RegexOptions.IgnoreCase | RegexOptions.Singleline);
    static readonly Regex Pre = new(@"<pre[^>]*>(.*?)</pre>", RegexOptions.Compiled | RegexOptions.IgnoreCase | RegexOptions.Singleline);

    /// <summary>An advisory page's header line and the text of its first PRE block, which is the
    /// message itself (later PRE blocks are the effective time and the signature).</summary>
    public static (string header, string text)? ParseAdvisoryPage(string html)
    {
        var p = Pre.Match(html);
        if (!p.Success) return null;
        var h = HeaderTh.Match(html);
        var text = WebUtility.HtmlDecode(Tag.Replace(p.Groups[1].Value, "")).Replace('\u00A0', ' ').Replace("\r", "");
        return (h.Success ? Clean(h.Groups[1].Value) : "", text);
    }

    static readonly Regex Field = new(@"^([A-Z][A-Z ]+):\s?(.*)$", RegexOptions.Compiled);
    static readonly Regex Valid = new(@"\b(ETD|ETA)\s+(\d{6})\s+TO\s+(\d{6})", RegexOptions.Compiled);
    static readonly Regex Action = new(@"\bROUTE\s+(RQD|RMD|FYI|PLN|PLAN)\b", RegexOptions.Compiled);
    static readonly Regex TmiId = new(@"^TMI ID:\s*(\S+)", RegexOptions.Compiled | RegexOptions.Multiline);

    /// <summary>A reroute advisory, or null when the text is not one (a closure notice, a
    /// cancellation, a TCA activation all share the route category).</summary>
    public static FaaReroute? ParseReroute(string dateKey, int number, string header, string text)
    {
        var lines = text.Split('\n');
        int i = 0;
        while (i < lines.Length && string.IsNullOrWhiteSpace(lines[i])) i++;
        if (i >= lines.Length || !lines[i].StartsWith("NAME:", StringComparison.Ordinal)) return null;

        var rr = new FaaReroute { DateKey = dateKey, Number = number, Header = header };
        var fields = new Dictionary<string, string>(StringComparer.Ordinal);
        string? cur = null;
        for (; i < lines.Length; i++)
        {
            var raw = lines[i];
            if (raw.StartsWith("ROUTES:", StringComparison.Ordinal)) { i++; break; }
            var m = Field.Match(raw);
            if (m.Success && !raw.StartsWith(' '))
            {
                cur = m.Groups[1].Value.Trim();
                fields[cur] = m.Groups[2].Value;
                continue;
            }
            if (cur is null || string.IsNullOrWhiteSpace(raw)) continue;
            // The fields wrap at a fixed width, often inside a word ("KMDW/KMKE/K" + "ORD"), so a
            // continuation joins with no space unless the line before ended in one.
            var prev = fields[cur];
            fields[cur] = prev.EndsWith(' ') ? prev.TrimEnd() + " " + raw.Trim() : prev + raw.Trim();
        }
        string? F(string k) => fields.TryGetValue(k, out var v) && !string.IsNullOrWhiteSpace(v) ? Ws.Replace(v.Trim(), " ") : null;
        rr.Name = F("NAME");
        rr.ConstrainedArea = F("CONSTRAINED AREA");
        rr.Reason = F("REASON");
        rr.IncludeTraffic = F("INCLUDE TRAFFIC");
        rr.Facilities = F("FACILITIES INCLUDED");
        rr.FlightStatus = F("FLIGHT STATUS");
        rr.Remarks = F("REMARKS");
        rr.Restrictions = F("ASSOCIATED RESTRICTIONS");
        rr.Modifications = F("MODIFICATIONS");
        var am = Action.Match(header);
        rr.Action = am.Success ? (am.Groups[1].Value == "PLAN" ? "PLN" : am.Groups[1].Value) : null;

        var vm = Valid.Match(F("VALID") ?? "");
        if (vm.Success)
        {
            rr.ValidKind = vm.Groups[1].Value;
            rr.Start = DdHhMm(vm.Groups[2].Value, dateKey);
            rr.End = DdHhMm(vm.Groups[3].Value, dateKey);
            if (rr.Start is { } s && rr.End is { } e && e < s) rr.End = e.AddMonths(1);
        }
        var tm = TmiId.Match(text);
        if (tm.Success) rr.TmiId = tm.Groups[1].Value;

        var body = new List<string>();
        for (; i < lines.Length; i++)
        {
            if (lines[i].StartsWith("TMI ID:", StringComparison.Ordinal)) break;
            body.Add(lines[i]);
        }
        rr.Routes = ParseRouteTables(body);
        (rr.Origins, rr.Dests) = ParseInclude(rr.IncludeTraffic);
        return rr;
    }

    /// <summary>ddhhmm in UTC, placed in the month of the advisory, or the next month when the day
    /// is well before the advisory's own day (a window that crosses month end).</summary>
    internal static DateTime? DdHhMm(string s, string dateKey)
    {
        if (s.Length != 6 || dateKey.Length != 8) return null;
        if (!int.TryParse(s[..2], out var d) || !int.TryParse(s[2..4], out var h) || !int.TryParse(s[4..], out var mi)) return null;
        if (!int.TryParse(dateKey[..2], out var mo) || !int.TryParse(dateKey[2..4], out var ad) || !int.TryParse(dateKey[4..], out var y)) return null;
        if (h > 23 || mi > 59 || d < 1 || d > 31) return null;
        var baseMonth = new DateTime(y, mo, 1, 0, 0, 0, DateTimeKind.Utc);
        if (d < ad - 15) baseMonth = baseMonth.AddMonths(1);
        else if (d > ad + 15) baseMonth = baseMonth.AddMonths(-1);
        if (d > DateTime.DaysInMonth(baseMonth.Year, baseMonth.Month)) return null;
        return baseMonth.AddDays(d - 1).AddHours(h).AddMinutes(mi);
    }

    /// <summary>The fixed-width route tables of an advisory. Two layouts are in use: one table of
    /// ORIG / DEST / ROUTE, or a FROM table of origin segments and a TO table of destination
    /// segments that meet at a common fix. Columns are found from the dash line under each
    /// header, and a row whose first column is blank continues the row above it.</summary>
    internal static List<FaaRouteLine> ParseRouteTables(IReadOnlyList<string> lines)
    {
        var routes = new List<FaaRouteLine>();
        string section = "";
        for (int i = 0; i < lines.Count; i++)
        {
            var t = lines[i].Trim();
            if (t == "FROM:") { section = "orig"; continue; }
            if (t == "TO:") { section = "dest"; continue; }
            if (!(t.StartsWith("ORIG", StringComparison.Ordinal) || t.StartsWith("DEST", StringComparison.Ordinal))
                || i + 1 >= lines.Count || !lines[i + 1].TrimStart().StartsWith("--", StringComparison.Ordinal)) continue;

            var header = lines[i];
            var dash = lines[i + 1];
            var starts = new List<int>();
            for (int c = 0; c < dash.Length; c++)
                if (dash[c] == '-' && (c == 0 || dash[c - 1] == ' ')) starts.Add(c);
            if (starts.Count < 2) continue;
            var names = starts.Select((s, n) => Cut(header, s, n + 1 < starts.Count ? starts[n + 1] : int.MaxValue).ToUpperInvariant()).ToList();
            int oCol = names.FindIndex(n => n.StartsWith("ORIG")), dCol = names.FindIndex(n => n.StartsWith("DEST")),
                rCol = names.FindIndex(n => n.StartsWith("ROUTE"));
            if (rCol < 0) continue;

            var rows = new List<string[]>();
            int j = i + 2;
            for (; j < lines.Count; j++)
            {
                var l = lines[j];
                if (string.IsNullOrWhiteSpace(l)) break;
                var lt = l.Trim();
                if (lt is "FROM:" or "TO:") break;
                var cells = starts.Select((s, n) => Cut(l, s, n + 1 < starts.Count ? starts[n + 1] : int.MaxValue)).ToArray();
                if (cells[0].Length > 0 || rows.Count == 0) rows.Add(cells);
                else
                {
                    var last = rows[^1];
                    for (int c = 0; c < cells.Length; c++)
                        if (cells[c].Length > 0) last[c] = last[c].Length == 0 ? cells[c] : last[c] + " " + cells[c];
                }
            }
            i = j - 1;

            var kind = oCol >= 0 && dCol >= 0 ? "full" : oCol >= 0 ? "orig" : dCol >= 0 ? "dest" : section;
            foreach (var r in rows)
            {
                var (txt, req) = RouteText(r[rCol]);
                if (txt.Length == 0) continue;
                routes.Add(new FaaRouteLine(oCol >= 0 ? NullIfEmpty(r[oCol]) : null, dCol >= 0 ? NullIfEmpty(r[dCol]) : null,
                    txt, req, kind.Length > 0 ? kind : "full"));
            }
        }
        return routes;
    }

    static string Cut(string s, int from, int to)
    {
        if (from >= s.Length) return "";
        return s.Substring(from, Math.Min(s.Length, to) - from).Trim();
    }
    static string? NullIfEmpty(string s) => s.Length == 0 ? null : Ws.Replace(s, " ");

    /// <summary>A route as written in an advisory: '&gt;' opens the required portion and '&lt;'
    /// closes it. Returns the route with the marks removed, and the required portion alone.</summary>
    internal static (string text, string? required) RouteText(string s)
    {
        s = Ws.Replace(s.Trim(), " ");
        int a = s.IndexOf('>'), b = s.IndexOf('<');
        string? req = null;
        if (a >= 0 || b >= 0)
        {
            int from = a >= 0 ? a + 1 : 0, to = b >= 0 && b >= from ? b : s.Length;
            req = Ws.Replace(s[from..to].Trim(), " ");
            if (req.Length == 0) req = null;
        }
        var text = Ws.Replace(s.Replace(">", " ").Replace("<", " ").Trim(), " ");
        return (text, req);
    }

    static readonly Regex Include = new(@"^(.*?)\s*\b(DEPARTURES|ARRIVALS)\b(?:\s+TO\s+(.*))?$", RegexOptions.Compiled);
    static readonly Regex Paren = new(@"\([^)]*\)", RegexOptions.Compiled);

    /// <summary>"KAPF/KMKY/ZMA DEPARTURES TO KCLE/KORD" as two lists of airports and centers.
    /// Exclusions in parentheses are dropped: they narrow a list, and a flight matched a little too
    /// widely is a better failure here than a flight missed.</summary>
    internal static (List<string> origins, List<string> dests) ParseInclude(string? s)
    {
        var o = new List<string>(); var d = new List<string>();
        if (string.IsNullOrWhiteSpace(s)) return (o, d);
        var m = Include.Match(Paren.Replace(s, " ").Trim());
        if (!m.Success) return (o, d);
        static List<string> Split(string x) => x.Split(new[] { '/', ' ', ',' }, StringSplitOptions.RemoveEmptyEntries)
            .Select(t => t.Trim().ToUpperInvariant()).Where(t => t.Length is >= 2 and <= 5 && t.All(char.IsLetterOrDigit)).Distinct().ToList();
        if (m.Groups[2].Value == "DEPARTURES") { o = Split(m.Groups[1].Value); d = Split(m.Groups[3].Value); }
        else { o = Split(m.Groups[1].Value); d = Split(m.Groups[3].Value); if (d.Count == 0) (o, d) = (d, o); }
        return (o, d);
    }

    static readonly Regex Cancelled = new(@"^(?:[A-Z0-9]+:)?(\S+)\s+HAS BEEN CANCEL+ED", RegexOptions.Compiled | RegexOptions.Multiline);
    static readonly Regex Cancels = new(@"CANCELS ADVZY\s+(\d+)", RegexOptions.Compiled);

    /// <summary>A reroute cancellation names the reroute it ends, and sometimes the advisory.</summary>
    public static FaaCancellation? ParseCancellation(string header, string text)
    {
        var m = Cancelled.Match(text.Trim());
        var c = Cancels.Match(text);
        if (!m.Success && !c.Success) return null;
        if (!header.Contains("CANCEL", StringComparison.OrdinalIgnoreCase) && !m.Success) return null;
        return new FaaCancellation(m.Success ? m.Groups[1].Value : null,
            c.Success ? int.Parse(c.Groups[1].Value, CultureInfo.InvariantCulture) : null);
    }

    // ── Playbook ───────────────────────────────────────────────────────────

    static readonly Regex MenuItem = new(
        @"<summary>\s*([^<]+?)\s*</summary>|<a[^>]*class=""playname""[^>]*href=""[^""]*playkey=(\d+)""[^>]*>([^<]+)</a>",
        RegexOptions.Compiled | RegexOptions.IgnoreCase);

    /// <summary>Every play on the menu page, under the category heading it sits in.</summary>
    public static List<PlaybookPlay> ParsePlaybookMenu(string html)
    {
        var list = new List<PlaybookPlay>();
        var cat = "";
        var seen = new HashSet<string>();
        foreach (Match m in MenuItem.Matches(html))
        {
            if (m.Groups[1].Success) { cat = Clean(m.Groups[1].Value); continue; }
            var key = m.Groups[2].Value;
            if (seen.Add(key)) list.Add(new PlaybookPlay(key, Clean(m.Groups[3].Value), cat));
        }
        return list;
    }

    static readonly Regex H1 = new(@"<h1[^>]*>(.*?)</h1>", RegexOptions.Compiled | RegexOptions.IgnoreCase | RegexOptions.Singleline);
    static readonly Regex Td = new(@"<td\b[^>]*>(.*?)</td>", RegexOptions.Compiled | RegexOptions.IgnoreCase | RegexOptions.Singleline);

    /// <summary>One play: its name, the flow it addresses, and its route table (ORIGIN, FILTERS,
    /// ROUTE, DEST, REMARKS; DEST is not on every play).</summary>
    public static PlaybookDetail ParsePlay(string key, string html)
    {
        var p = new PlaybookDetail { Key = key };
        var h = H1.Match(html);
        if (h.Success) p.Name = Clean(h.Groups[1].Value);
        var plain = Clean(html);
        var ia = Regex.Match(plain, @"Impacted Area or Flow:\s*(.*?)\s*(?:Facilities Included:|$)");
        if (ia.Success) p.Impacted = ia.Groups[1].Value.Trim();
        var fi = Regex.Match(plain, @"Facilities Included:\s*([A-Z0-9 ]+?)\s*(?:\bORIGIN\b|\bROUTE\b|$)");
        if (fi.Success) p.Facilities = fi.Groups[1].Value.Trim();

        List<string>? cols = null;
        foreach (Match r in Row.Matches(html))
        {
            var cells = Td.Matches(r.Groups[1].Value).Select(c => Clean(c.Groups[1].Value)).ToList();
            if (cells.Count < 2) continue;
            if (cols is null)
            {
                if (cells.Any(c => c.Equals("ROUTE", StringComparison.OrdinalIgnoreCase)) &&
                    cells.Any(c => c.Equals("ORIGIN", StringComparison.OrdinalIgnoreCase)))
                    cols = cells.Select(c => c.ToUpperInvariant()).ToList();
                continue;
            }
            string? C(string n) { var x = cols.IndexOf(n); return x >= 0 && x < cells.Count && cells[x].Length > 0 ? cells[x] : null; }
            var route = C("ROUTE");
            if (route is null) continue;
            var (txt, req) = RouteText(route);
            p.Routes.Add(new FaaRouteLine(C("ORIGIN"), C("DEST"), txt, req, "full", C("FILTERS"), C("REMARKS")));
        }
        return p;
    }

    // ── RMT CSV files ──────────────────────────────────────────────────────

    /// <summary>One CSV line; quoted fields may hold commas.</summary>
    internal static List<string> SplitCsv(string line)
    {
        var r = new List<string>();
        var sb = new StringBuilder();
        bool q = false;
        for (int i = 0; i < line.Length; i++)
        {
            var c = line[i];
            if (q)
            {
                if (c == '"' && i + 1 < line.Length && line[i + 1] == '"') { sb.Append('"'); i++; }
                else if (c == '"') q = false;
                else sb.Append(c);
            }
            else if (c == '"') q = true;
            else if (c == ',') { r.Add(sb.ToString().Trim()); sb.Clear(); }
            else sb.Append(c);
        }
        r.Add(sb.ToString().Trim());
        return r;
    }

    static IEnumerable<Dictionary<string, string>> Csv(string text)
    {
        using var rd = new StringReader(text);
        var head = rd.ReadLine();
        if (head is null) yield break;
        var cols = SplitCsv(head);
        string? line;
        while ((line = rd.ReadLine()) is not null)
        {
            if (line.Length == 0) continue;
            var f = SplitCsv(line);
            var d = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            for (int i = 0; i < cols.Count; i++) d[cols[i]] = i < f.Count ? f[i] : "";
            yield return d;
        }
    }

    /// <summary>codedswap_db.csv: RCode, Orig, Dest, DepFix, Route String, DCNTR, ACNTR, TCNTRs,
    /// CoordReq, Play, NavEqp.</summary>
    public static List<CdrRow> ParseCdrs(string text) =>
        Csv(text).Where(d => d.GetValueOrDefault("RCode", "").Length > 0)
            .Select(d => new CdrRow(d["RCode"], d.GetValueOrDefault("Orig", ""), d.GetValueOrDefault("Dest", ""),
                d.GetValueOrDefault("DepFix", ""), d.GetValueOrDefault("Route String", ""), d.GetValueOrDefault("DCNTR", ""),
                d.GetValueOrDefault("ACNTR", ""), d.GetValueOrDefault("TCNTRs", ""), d.GetValueOrDefault("CoordReq", ""),
                d.GetValueOrDefault("Play", ""), d.GetValueOrDefault("NavEqp", "")))
            .ToList();

    /// <summary>prefroutes_db.csv: Orig, Route String, Dest, Hours1-3, Type, Area, Altitude,
    /// Aircraft, Direction, Seq, DCNTR, ACNTR.</summary>
    public static List<PrefRouteRow> ParsePrefRoutes(string text) =>
        Csv(text).Where(d => d.GetValueOrDefault("Route String", "").Length > 0)
            .Select(d => new PrefRouteRow(d.GetValueOrDefault("Orig", ""), d["Route String"], d.GetValueOrDefault("Dest", ""),
                string.Join(" ", new[] { "Hours1", "Hours2", "Hours3" }.Select(h => d.GetValueOrDefault(h, "")).Where(h => h.Length > 0)),
                d.GetValueOrDefault("Type", ""), d.GetValueOrDefault("Area", ""), d.GetValueOrDefault("Altitude", ""),
                d.GetValueOrDefault("Aircraft", ""), d.GetValueOrDefault("Direction", ""), d.GetValueOrDefault("Seq", ""),
                d.GetValueOrDefault("DCNTR", ""), d.GetValueOrDefault("ACNTR", "")))
            .ToList();

    // ── Matching flights to a reroute ──────────────────────────────────────

    /// <summary>Whether a flight from <paramref name="orig"/> to <paramref name="dest"/> is in a
    /// reroute's traffic. A list element is an airport (KATL or ATL) or a center (ZTL), matched
    /// against the center NASR puts the airport in. An empty list matches anything, but both empty
    /// matches nothing: an advisory whose traffic we could not read must not claim every flight.</summary>
    public static bool InTraffic(FaaReroute rr, string? orig, string? dest, Func<string, string?> centerOf)
    {
        if (rr.Origins.Count == 0 && rr.Dests.Count == 0) return false;
        return Hit(rr.Origins, orig, centerOf) && Hit(rr.Dests, dest, centerOf);
    }

    /// <summary>The reroute TMI ids a flight is assigned, from SFDPS's <c>TMI_IDS</c>
    /// ("RRDCC02401-": RR, then the advisory's TMI ID RRDCC024, then two more digits). Measured
    /// live 2026-12-22: the ids name today's ATCSCC reroute advisories by their TMI ID.</summary>
    public static IEnumerable<string> AssignedReroutes(string? tmiIds)
    {
        if (string.IsNullOrWhiteSpace(tmiIds)) yield break;
        foreach (var t in tmiIds.Split(new[] { ' ', ',', ';' }, StringSplitOptions.RemoveEmptyEntries))
        {
            var m = AssignedRe.Match(t.ToUpperInvariant());
            if (m.Success) yield return m.Groups[1].Value;
        }
    }
    static readonly Regex AssignedRe = new(@"^(RR[A-Z]{3}\d{3})", RegexOptions.Compiled);

    /// <summary>The advisory's route for one city pair, with its required (protected) part: the
    /// row whose ORIG and DEST cells name the flight's airports or centers, or an origin segment
    /// joined to a destination segment (the shared fix written once). Null when no row fits.</summary>
    public static (string route, string? required)? RouteFor(FaaReroute rr, string? orig, string? dest, Func<string, string?> centerOf)
    {
        static List<string> Cell(string? c) => (c ?? "").Split(' ', StringSplitOptions.RemoveEmptyEntries).ToList();
        bool Fits(string? cell, string? apt) => cell is null || Hit(Cell(cell), apt, centerOf);
        foreach (var l in rr.Routes)
            if (l.Kind == "full" && Fits(l.Orig, orig) && Fits(l.Dest, dest)) return (l.Text, l.Required);
        var o = rr.Routes.FirstOrDefault(l => l.Kind == "orig" && Fits(l.Orig, orig));
        var d = rr.Routes.FirstOrDefault(l => l.Kind == "dest" && Fits(l.Dest, dest));
        if (o is null && d is null) return null;
        if (o is null) return (d!.Text, d.Required);
        if (d is null) return (o.Text, o.Required);
        var a = o.Text.Split(' ');
        var b = d.Text.Split(' ');
        var joined = a[^1] == b[0] ? string.Join(' ', a.Concat(b.Skip(1))) : o.Text + " " + d.Text;
        return (joined, o.Required ?? d.Required);
    }

    static bool Hit(List<string> list, string? apt, Func<string, string?> centerOf)
    {
        if (list.Count == 0) return true;
        if (string.IsNullOrEmpty(apt)) return false;
        var a = apt.ToUpperInvariant();
        var lid = a.Length == 4 && a[0] == 'K' ? a[1..] : a;
        string? ctr = null;
        foreach (var e in list)
        {
            if (e == a || e == lid || (e.Length == 4 && e[0] == 'K' && e[1..] == lid)) return true;
            if (e.Length == 3 && e[0] == 'Z')
            {
                ctr ??= centerOf(a) ?? "";
                if (ctr == e) return true;
            }
        }
        return false;
    }
}
