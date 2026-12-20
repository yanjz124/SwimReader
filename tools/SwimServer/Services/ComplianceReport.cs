using System.Text.RegularExpressions;

namespace SwimServer;

/// <summary>
/// The RT-FSA style EDCT compliance report (<c>/tfm/compliance</c>) over recorded
/// <see cref="CtlOutcome"/>s. Pure over its inputs so the rules can be pinned by tests.
///
/// <para><b>The rules are RT-FSA's</b> (RT-FSA User's Guide 8.4, "Compliance Report" and "How RT-FSA
/// Measures Compliance"): a flight complies if it departed within the compliance window of the CTD it
/// held when it departed, by default (-5, +5) minutes; international departures, flights that never
/// departed, and departed flights with no departure time are left out. Early and late are counted
/// apart because they have different causes: early is almost always the airport releasing a flight
/// it should have held, late is a mix of airline delay and local initiatives at the origin.</para>
///
/// <para><b>What this cannot do yet:</b> RT-FSA treats a ground-stopped flight as compliant if it
/// departs at or after the end of the stop (no late bound). Nothing here tells a GS CTD from a GDP
/// one, so every flight is measured on the two-sided window, and a late GS release reads late. The
/// raw SFDPS <c>TMI_IDS</c> is recorded on every flight so this can be split once its format is
/// known. AFP flights are identified from TFMS FCA lists.</para>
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
        public DateTime Ctd { get; init; }
        public DateTime? Atd { get; init; }
        public double? DiffMin { get; init; }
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
        /// departure time. And measured on a CTD only seen after departure (still counted).</summary>
        public int Intl { get; set; }
        public int NoDeparture { get; set; }
        public int CtdAfterDep { get; set; }
        public int Afp { get; set; }
        public List<Row> ByDctr { get; set; } = new();
        public List<Row> ByDep { get; set; } = new();
        public List<Row> ByCarrier { get; set; } = new();
        public List<Row> ByElement { get; set; } = new();
        /// <summary>By UTC hour of CTD, 24 rows.</summary>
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

    /// <summary>The controlling element: the FCA for an AFP flight, else the destination
    /// (GDP or GS, which this cannot tell apart).</summary>
    public static string Element(CtlOutcome o) => o.Fca ?? o.Apt;
    public static string Ctl(CtlOutcome o) => o.Fca != null ? "AFP" : "APT";

    /// <summary>Departure minus CTD in minutes, positive = late. Null when not measurable.</summary>
    public static double? Diff(CtlOutcome o) =>
        o.Atd is { } a && o.Ctd is { } c ? Math.Round((a - c).TotalMinutes, 1) : null;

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
                               DateTime now, Func<string, string>? mask = null)
    {
        mask ??= s => s;
        var r = new Result { Early = q.Early, Late = q.Late };
        var dctr = new Dictionary<string, Row>();
        var dep = new Dictionary<string, Row>();
        var car = new Dictionary<string, Row>();
        var elem = new Dictionary<string, Row>();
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
            if (o.Fca != null) r.Afp++;
            if (o.Atd is null) { r.NoDeparture++; continue; }
            r.Departed++;
            if (o.Intl) { r.Intl++; continue; }
            if (o.Ctd is null) { r.NoDeparture++; continue; }
            var d = Diff(o)!.Value;
            r.Measured++;
            if (!o.CtdPre) r.CtdAfterDep++;
            diffs.Add(d);
            bins[Bin(d)]++;
            bool early = d < -q.Early, late = d > q.Late;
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
            Tally(null, hour[o.Ctd!.Value.Hour], null);

            if (early || late)
                flights.Add(ToFlight(o, d, early ? "early" : "late", mask));
        }

        foreach (var o in openList)
        {
            if (o.Atd.HasValue || o.Ctd is null || o.Intl || !Matches(o, q)) continue;
            var over = (now - o.Ctd.Value).TotalMinutes;
            if (over > q.Late) r.Overdue.Add(ToFlight(o, Math.Round(over, 1), "overdue", mask, atd: false));
        }
        r.Overdue = r.Overdue.OrderByDescending(f => f.DiffMin).ToList();

        diffs.Sort();
        r.MedianMin = FlowReport.Pct(diffs, 50);
        r.ByDctr = Top(dctr, 30);
        r.ByDep = Top(dep, 30);
        r.ByCarrier = Top(car, 30);
        r.ByElement = Top(elem, 30);
        r.ByHour = hour;
        r.Hist = Enumerable.Range(0, bins.Length).Select(i => new HistBin(BinLabel(i), bins[i])).ToList();
        // RT-FSA's default sort: departure hour. Here CTD, which is the hour it was due.
        flights = flights.OrderBy(f => f.Ctd).ToList();
        r.FlightsCapped = flights.Count > MaxFlights;
        r.Flights = flights.Count > MaxFlights ? flights.Skip(flights.Count - MaxFlights).ToList() : flights;
        return r;
    }

    private static Flight ToFlight(CtlOutcome o, double diff, string kind, Func<string, string> mask, bool atd = true) => new()
    {
        Aid = mask(o.Aid), Type = o.Type, Dep = o.Dep, Apt = o.Apt, Dctr = o.Dctr,
        Element = Element(o), Ctl = Ctl(o), Ctd = o.Ctd!.Value, Atd = atd ? o.Atd : null,
        DiffMin = diff, Kind = kind, Edcts = o.Edcts, CtdPre = o.CtdPre, Tmi = o.Tmi,
    };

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
