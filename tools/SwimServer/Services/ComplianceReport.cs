using System.Text.RegularExpressions;

namespace SwimServer;

/// <summary>
/// The RT-FSA style EDCT compliance report (<c>/tfm/compliance</c>) over recorded
/// <see cref="CtlOutcome"/>s. Pure over its inputs so the rules can be pinned by tests.
///
/// <para><b>The rules are RT-FSA 9.0's</b> (User's Guide for Real-Time FSA Version 9.0, May 2011:
/// "Compliance Report", "Exclusions" and "How RT-FSA Measures Compliance"; 9.0 changed nothing in
/// compliance from 8.4, its new features are pop-up and compression reports):</para>
/// <list type="bullet">
/// <item>GDP or AFP at departure: compliant if it departed within the compliance window of the CTD it
/// held when it departed, (-5, +5) minutes by default.</item>
/// <item>GS at departure: compliant if it departed at or after the CTD the ground stop assigned
/// (ARTD &gt;= CTD, no late bound), even if an airline substitution moved the CTD, as long as the
/// substituted CTD stayed inside the stop. A substitution outside the stop, an EDCT update or a
/// blanket is measured on that CTD with the window, and still shows as GS.</item>
/// <item>Left out: international departures, flights with a data anomaly, departed flights with no
/// departure time (no DZ), and flights that never departed. Ours: a flight whose CTD we first saw
/// after it had taken off, since the CTD it held at departure is not known.</item>
/// </list>
/// <para>Times are compared to the whole minute, as ADL times are, so ETD-CTD is an integer.</para>
/// <para><b>What this cannot do:</b> the FCA Arrival Compliance report (CTA compliance, +/-5 at FCA
/// entry): the feeds carry no CTA. Cancels That Flew are not detected beyond SFDPS's own status.
/// The control type is inferred, not read (see <see cref="CtlOutcomeRecorder.FromFlights"/>).</para>
/// </summary>
static class ComplianceReport
{
    public const int DefaultEarly = 5, DefaultLate = 5;
    public const int MaxFlights = 1000;

    public sealed record Query(int Early = DefaultEarly, int Late = DefaultLate,
                               string? Apt = null, string? Dep = null, string? Dctr = null, string? Carrier = null);

    public sealed record HistBin(string Label, int Count);

    public sealed class Row
    {
        public string Key { get; init; } = "";
        public int Measured { get; set; }
        public int Compliant { get; set; }
        public int Early { get; set; }
        public int Late { get; set; }
        public double? Pct => Measured == 0 ? null : Math.Round(100.0 * Compliant / Measured, 1);
    }

    public sealed class Flight
    {
        public string Aid { get; init; } = "";
        public string? Type { get; init; }
        public string Dep { get; init; } = "";
        public string Apt { get; init; } = "";
        public string? Dctr { get; init; }
        public string Element { get; init; } = "";
        public string Ctl { get; init; } = "";
        /// <summary>The CTD compliance is measured against (for a GS flight inside the stop, the
        /// CTD the stop assigned), and the CTD it held when it departed.</summary>
        public DateTime Ctd { get; init; }
        public DateTime? CtdHeld { get; init; }
        /// <summary>First CTD it was given (OCTD in the airline compliance workbook).</summary>
        public DateTime? Octd { get; init; }
        /// <summary>True when measured with RT-FSA's ground stop rule (ARTD &gt;= CTD).</summary>
        public bool GsRule { get; init; }
        /// <summary>A GS flight measured on a later CTD (update, blanket, substitution outside the stop).</summary>
        public bool GsUpdate { get; init; }
        public DateTime? Atd { get; init; }
        public double? DiffMin { get; init; }
        /// <summary>Key for non-compliance reasons; null when the callsign is masked.</summary>
        public string? Key { get; init; }
        public string? Reason { get; init; }
        public string? Comments { get; init; }
        public int Reasons { get; init; }
        /// <summary>early / late / overdue (still on the ground past the window).</summary>
        public string Kind { get; init; } = "";
        public int Edcts { get; init; }
        public bool CtdPre { get; init; }
        public string? Tmi { get; init; }
    }

    public sealed class Result
    {
        public int Early { get; init; }
        public int Late { get; init; }
        public int Controlled { get; set; }
        public int Departed { get; set; }
        public int Measured { get; set; }
        public int Compliant { get; set; }
        public int EarlyCount { get; set; }
        public int LateCount { get; set; }
        public double? CompliantPct => Measured == 0 ? null : Math.Round(100.0 * Compliant / Measured, 1);
        public double? EarlyPct => Measured == 0 ? null : Math.Round(100.0 * EarlyCount / Measured, 1);
        public double? LatePct => Measured == 0 ? null : Math.Round(100.0 * LateCount / Measured, 1);
        public double? MedianMin { get; set; }
        /// <summary>Left out of compliance: international origin, never departed, departed with no
        /// departure time, and a CTD only seen after departure.</summary>
        public int Intl { get; set; }
        public int NoDeparture { get; set; }
        public int CtdAfterDep { get; set; }
        public int Anomaly { get; set; }
        public int Afp { get; set; }
        public int Gs { get; set; }
        public int Gdp { get; set; }
        public List<Row> ByDctr { get; set; } = new();
        public List<Row> ByDep { get; set; } = new();
        public List<Row> ByCarrier { get; set; } = new();
        public List<Row> ByElement { get; set; } = new();
        /// <summary>By control type at departure: GDP, AFP, GS.</summary>
        public List<Row> ByCtl { get; set; } = new();
        /// <summary>By UTC departure hour (RT-FSA's grouping), 24 rows.</summary>
        public List<Row> ByHour { get; set; } = new();
        /// <summary>Departure minus CTD in 5-minute bins: [-inf,-30), [-30,-25) ... [60, inf).</summary>
        public List<HistBin> Hist { get; set; } = new();
        public List<Flight> Flights { get; set; } = new();
        public bool FlightsCapped { get; set; }
        public List<Flight> Overdue { get; set; } = new();
    }

    private static readonly Regex AirlineCs = new(@"^[A-Z]{3}\d", RegexOptions.Compiled);

    /// <summary>The operator, from the callsign shape (three letters and a digit), else GA/other.
    /// Same rule the heatmap and airport research use; no feed states it.</summary>
    public static string Carrier(string aid) =>
        AirlineCs.IsMatch(aid ?? "") ? aid![..3] : "GA/OTHER";

    /// <summary>The controlling element: the FCA for an AFP flight, else the destination.</summary>
    public static string Element(CtlOutcome o) => Ctl(o) == "AFP" && o.Fca != null ? o.Fca : o.Apt;

    /// <summary>Control type at departure (RT-FSA's Control Action). Records from before the
    /// field existed are AFP when they sat on an FCA list, else GDP.</summary>
    public static string Ctl(CtlOutcome o) => o.Ctl ?? (o.Fca != null ? "AFP" : "GDP");

    /// <summary>
    /// The CTD a flight is measured against and whether RT-FSA's ground stop rule applies. A GS
    /// flight is measured against the stop's CTD while the CTD it departed with is still inside the
    /// stop (start to end plus a minute); otherwise against the CTD it held, with the window.
    /// </summary>
    public static (DateTime? Ctd, bool GsRule) Measure(CtlOutcome o)
    {
        if (Ctl(o) == "GS" && o.GsCtd is { } g && o.GsStart is { } s && o.GsEnd is { } e && o.Ctd is { } c
            && c >= Minute(s) && c <= Minute(e).AddMinutes(1))
            return (g, true);
        return (o.Ctd, false);
    }

    private static DateTime Minute(DateTime t) => new(t.Ticks - t.Ticks % TimeSpan.TicksPerMinute, t.Kind);

    /// <summary>Departure minus measured CTD in whole minutes (both truncated to the minute, as
    /// ADL times are), positive = late. Null when not measurable.</summary>
    public static double? Diff(CtlOutcome o) =>
        o.Atd is { } a && Measure(o).Ctd is { } c ? (Minute(a) - Minute(c)).TotalMinutes : null;

    /// <summary>RT-FSA's verdict: -1 early, 0 compliant, +1 late.</summary>
    public static int Verdict(double diff, bool gsRule, Query q) =>
        gsRule ? (diff < 0 ? -1 : 0) : diff < -q.Early ? -1 : diff > q.Late ? 1 : 0;

    /// <summary>Key a non-compliance reason is stored under: callsign, origin, destination and the
    /// CTD held at departure, so a reason stays with the one leg it was written for.</summary>
    public static string ReasonKey(CtlOutcome o) =>
        $"{o.Aid}|{o.Dep}|{o.Apt}|{(o.Ctd ?? o.First):yyyyMMddHHmm}";

    public static bool Matches(CtlOutcome o, Query q)
    {
        static bool Eq(string? a, string? b) => string.Equals(a, b, StringComparison.OrdinalIgnoreCase);
        if (!string.IsNullOrEmpty(q.Apt) && !Eq(o.Apt, CtlOutcomeRecorder.Lid(q.Apt)) && !Eq(o.Fca, q.Apt)) return false;
        if (!string.IsNullOrEmpty(q.Dep) && !Eq(o.Dep, CtlOutcomeRecorder.Lid(q.Dep))) return false;
        if (!string.IsNullOrEmpty(q.Dctr) && !Eq(o.Dctr, q.Dctr)) return false;
        if (!string.IsNullOrEmpty(q.Carrier) && !Eq(Carrier(o.Aid), q.Carrier)) return false;
        return true;
    }

    /// <param name="closed">Settled outcomes from the day files.</param>
    /// <param name="open">Flights still open: the departed ones are measured like settled ones
    /// (so today fills in at once), the ones on the ground feed <see cref="Result.Overdue"/>.</param>
    public static Result Build(IEnumerable<CtlOutcome> closed, IEnumerable<CtlOutcome> open, Query q,
                               DateTime now, Func<string, string>? mask = null,
                               Func<string, ComplianceReasons.Entry[]>? reasons = null)
    {
        mask ??= s => s;
        var r = new Result { Early = q.Early, Late = q.Late };
        var dctr = new Dictionary<string, Row>();
        var dep = new Dictionary<string, Row>();
        var car = new Dictionary<string, Row>();
        var elem = new Dictionary<string, Row>();
        var ctl = new Dictionary<string, Row>();
        var hour = Enumerable.Range(0, 24).Select(h => new Row { Key = h.ToString("00") }).ToList();
        var bins = new int[20];   // see Bin()
        var diffs = new List<double>();
        var flights = new List<Flight>();

        var openList = open.ToList();
        var seen = new HashSet<(string, string, string)>();
        var all = closed.Concat(openList.Where(o => o.Atd.HasValue));
        foreach (var o in all)
        {
            if (!Matches(o, q)) continue;
            if (!seen.Add((o.Aid, o.Dep, o.Apt + "|" + o.Ctd?.Ticks))) continue;   // closed and open both hold it
            r.Controlled++;
            switch (Ctl(o)) { case "AFP": r.Afp++; break; case "GS": r.Gs++; break; default: r.Gdp++; break; }
            if (o.Atd is null) { r.NoDeparture++; continue; }
            r.Departed++;
            if (o.Intl) { r.Intl++; continue; }
            if (o.Anomaly != null) { r.Anomaly++; continue; }
            if (o.Ctd is null) { r.NoDeparture++; continue; }
            // No CTD was seen until after takeoff, so what the flight held when it left is unknown.
            if (!o.CtdPre) { r.CtdAfterDep++; continue; }
            var d = Diff(o)!.Value;
            var gsRule = Measure(o).GsRule;
            r.Measured++;
            diffs.Add(d);
            bins[Bin(d)]++;
            var v = Verdict(d, gsRule, q);
            bool early = v < 0, late = v > 0;
            if (early) r.EarlyCount++; else if (late) r.LateCount++; else r.Compliant++;

            void Tally(Dictionary<string, Row>? map, Row? row, string? key)
            {
                if (row is null)
                {
                    key = string.IsNullOrEmpty(key) ? "?" : key;
                    if (!map!.TryGetValue(key, out row)) map[key] = row = new Row { Key = key };
                }
                row.Measured++;
                if (early) row.Early++; else if (late) row.Late++; else row.Compliant++;
            }
            Tally(dctr, null, o.Dctr);
            Tally(dep, null, o.Dep);
            Tally(car, null, Carrier(o.Aid));
            Tally(elem, null, Element(o));
            Tally(ctl, null, Ctl(o));
            Tally(null, hour[o.Atd!.Value.Hour], null);

            if (early || late)
                flights.Add(ToFlight(o, d, early ? "early" : "late", mask, reasons));
        }

        // On the ground past the window. A ground-stopped flight has no late bound, so it is
        // never overdue.
        foreach (var o in openList)
        {
            if (o.Atd.HasValue || o.Ctd is null || o.Intl || !Matches(o, q)) continue;
            if (Measure(o).GsRule) continue;
            var over = Math.Floor((now - o.Ctd.Value).TotalMinutes);
            if (over > q.Late) r.Overdue.Add(ToFlight(o, over, "overdue", mask, reasons, atd: false));
        }
        r.Overdue = r.Overdue.OrderByDescending(f => f.DiffMin).ToList();

        diffs.Sort();
        r.MedianMin = FlowReport.Pct(diffs, 50);
        r.ByDctr = Top(dctr, 30);
        r.ByDep = Top(dep, 30);
        r.ByCarrier = Top(car, 30);
        r.ByElement = Top(elem, 30);
        r.ByCtl = Top(ctl, 3);
        r.ByHour = hour;
        r.Hist = Enumerable.Range(0, bins.Length).Select(i => new HistBin(BinLabel(i), bins[i])).ToList();
        // RT-FSA's default sort: departure hour.
        flights = flights.OrderBy(f => f.Atd).ToList();
        r.FlightsCapped = flights.Count > MaxFlights;
        r.Flights = flights.Count > MaxFlights ? flights.Skip(flights.Count - MaxFlights).ToList() : flights;
        return r;
    }

    private static Flight ToFlight(CtlOutcome o, double diff, string kind, Func<string, string> mask,
                                   Func<string, ComplianceReasons.Entry[]>? reasons, bool atd = true)
    {
        var aid = mask(o.Aid);
        var key = aid == o.Aid ? ReasonKey(o) : null;
        var rs = key != null && reasons != null ? reasons(key) : Array.Empty<ComplianceReasons.Entry>();
        var (ctd, gsRule) = Measure(o);
        return new()
        {
            Aid = aid, Type = o.Type, Dep = o.Dep, Apt = o.Apt, Dctr = o.Dctr,
            Element = Element(o), Ctl = Ctl(o), Ctd = ctd!.Value, CtdHeld = o.Ctd, Octd = o.EdctFirst,
            GsRule = gsRule, GsUpdate = Ctl(o) == "GS" && !gsRule,
            Atd = atd ? o.Atd : null,
            DiffMin = diff, Kind = kind, Edcts = o.Edcts, CtdPre = o.CtdPre, Tmi = o.Tmi,
            Key = key, Reasons = rs.Length,
            Reason = rs.Length > 0 ? rs[^1].Reason : null, Comments = rs.Length > 0 ? rs[^1].Comments : null,
        };
    }

    private static List<Row> Top(Dictionary<string, Row> m, int n) =>
        m.Values.OrderByDescending(x => x.Measured).ThenBy(x => x.Key, StringComparer.Ordinal).Take(n).ToList();

    /// <summary>Bin 0 is under -30; bins 1..18 are 5-minute steps from -30 to +60; bin 19 is +60
    /// and over. Lower edge inclusive.</summary>
    public static int Bin(double d)
    {
        if (d < -30) return 0;
        if (d >= 60) return 19;
        return 1 + (int)Math.Floor((d + 30) / 5);
    }

    public static string BinLabel(int i) => i switch
    {
        0 => "<-30",
        19 => "60+",
        _ => (-30 + (i - 1) * 5).ToString("+0;-0;0"),
    };
}
