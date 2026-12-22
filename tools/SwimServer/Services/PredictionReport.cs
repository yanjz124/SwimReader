using System.Globalization;

namespace SwimServer;

/// <summary>
/// How close the arrival predictions came to the actual landing (<c>/tbfm/accuracy</c>), from the
/// recorded <see cref="FlowOutcome"/>s. Pure over its inputs so the rules can be pinned by tests.
///
/// <para><b>Error is actual minus predicted</b>, in minutes: + landed later than predicted.
/// "Actual" is TFMS's runway arrival, which TFMS sets only once a flight has landed and which is
/// whole minutes, so nothing here means anything finer than about a minute.</para>
///
/// <para><b>TBFM's last runway time is never scored.</b> TBFM keeps updating a flight up to, and
/// often past, touchdown, so its last value is close to an observation, not a prediction. For the
/// same reason a prediction first seen at or after landing is dropped.</para>
///
/// <para><b>TBFM's category is ignored.</b> About 3 in 10 flights TFMS saw land at ATL carry some
/// category other than ARRIVAL there. A landing at the airport is what makes it an arrival.</para>
///
/// <para><b>TBFM and TFMS are compared on the same flights at the same moment</b>
/// (<see cref="FlowOutcome.Leads"/>): a flight counts at a mark only when all three times were
/// there. Scoring each on whatever it had would compare different traffic.</para>
/// </summary>
static class PredictionReport
{
    /// <summary>A national month is ~200,000 flights; more than that is too much for the Pi.</summary>
    public const int MaxDays = 30;
    /// <summary>An error past this is a different leg or a bad join, not a prediction. The count
    /// dropped is reported beside every score.</summary>
    public const double MaxErrMin = 120;
    /// <summary>Fewest scored flights an airport needs for a row in the airport table.</summary>
    public const int MinAirport = 20;
    private const int MinGroup = 5;

    public sealed record Score(int N, int Dropped, double? LeadMin, double? BiasMin, double? MeanAbsMin,
                               double? MedAbsMin, double? P90AbsMin, double? Within2Pct, double? Within5Pct);
    public sealed record LeadRow(int Lead, int N, Score Sta, Score Eta, Score Tfms);
    public sealed record SpanRow(int Lo, int? Hi, Score Sta, Score Eta);
    public sealed record GroupRow(string Key, Score First, Score Frozen);
    public sealed record Bin(int? Lo, int? Hi, int N);

    /// <summary>One landed flight reduced to its errors. A national month is held as these.</summary>
    private sealed record Row(string Aid, string Apt, string? Dep, string? Type, string? Rwy, string? Gate,
        DateTime On, double? Peak, double? First, double? FirstEta, double FirstLead, bool? FirstAirborne,
        double? Frozen, double? FrozenLead, double? Plan, (int Mark, double Sta, double Eta, double Tfms)[] Leads);

    private static double R1(double v) => Math.Round(v, 1);

    // ── TFMS's live ETAs, for the recorder ───────────────────────────────────

    /// <summary>Callsign and destination as both feeds can spell it: TBFM uses the FAA id (HNL),
    /// TFMS the ICAO one (PHNL).</summary>
    public static string EtaKey(string aid, string? apt)
    {
        var a = (apt ?? "").ToUpperInvariant();
        if (a.Length == 4 && (a[0] is 'K' or 'P')) a = a[1..];
        return aid.ToUpperInvariant() + "|" + a;
    }

    /// <summary>TFMS's current runway ETA per callsign and destination, for flights that have not
    /// landed. One dictionary per pass, since looking flights up one at a time can scan them all.
    /// When a callsign has two legs to one airport the airborne one wins, else the sooner.</summary>
    public static Dictionary<string, DateTime> TfmsEtas(IEnumerable<TfmsFlight> flights, DateTime now)
    {
        var best = new Dictionary<string, (bool Active, DateTime Eta)>();
        foreach (var f in flights)
        {
            if (string.IsNullOrEmpty(f.Callsign) || string.IsNullOrEmpty(f.ArrArpt)) continue;
            if (f.Eta is not { } eta || f.RunwayArrival != null) continue;
            if (Is(f.EtaType, "ACTUAL") || Is(f.FlightStatus, "COMPLETED") || Is(f.FlightStatus, "CANCELED")) continue;
            bool active = Is(f.FlightStatus, "ACTIVE");
            var key = EtaKey(f.Callsign, f.ArrArpt);
            if (best.TryGetValue(key, out var have)
                && (have.Active != active ? have.Active : have.Eta <= eta)) continue;
            best[key] = (active, eta);
        }
        return best.ToDictionary(kv => kv.Key, kv => kv.Value.Eta);
        static bool Is(string? a, string b) => string.Equals(a, b, StringComparison.OrdinalIgnoreCase);
    }

    // ── scoring ──────────────────────────────────────────────────────────────

    private static Score Of(IEnumerable<(double? Err, double? Lead)> preds)
    {
        var errs = new List<double>();
        var leads = new List<double>();
        int dropped = 0;
        foreach (var (e, lead) in preds)
        {
            if (e is not { } v) continue;
            if (Math.Abs(v) > MaxErrMin) { dropped++; continue; }
            errs.Add(v);
            if (lead is { } l) leads.Add(l);
        }
        int n = errs.Count;
        if (n == 0) return new Score(0, dropped, null, null, null, null, null, null, null);
        errs.Sort();
        leads.Sort();
        var abs = errs.Select(Math.Abs).OrderBy(v => v).ToList();
        return new Score(n, dropped, FlowReport.Pct(leads, 50), FlowReport.Pct(errs, 50), R1(abs.Average()),
            FlowReport.Pct(abs, 50), FlowReport.Pct(abs, 90),
            R1(100.0 * abs.Count(v => v <= 2) / n), R1(100.0 * abs.Count(v => v <= 5) / n));
    }

    private static Score FirstOf(IEnumerable<Row> r) => Of(r.Select(x => (x.First, (double?)x.FirstLead)));
    private static Score FirstEtaOf(IEnumerable<Row> r) => Of(r.Select(x => (x.FirstEta, (double?)x.FirstLead)));
    private static Score FrozenOf(IEnumerable<Row> r) => Of(r.Select(x => (x.Frozen, x.FrozenLead)));

    private static Row? Reduce(FlowOutcome o, Func<string?, string?> pool)
    {
        if (o.On is not { } on) return null;
        double? Err(DateTime? p) => p is { } t ? (on - t).TotalMinutes : null;
        var firstLead = (on - o.First).TotalMinutes;
        double? frozenLead = o.FrozenAt is { } fa ? (on - fa).TotalMinutes : null;
        var leads = new List<(int, double, double, double)>();
        if (o.Leads != null)
            foreach (var (mark, v) in o.Leads)
            {
                if (v is not [{ } at, { } sta, { } eta, { } tfms]) continue;
                double E(int sec) => (on - o.First.AddSeconds(sec)).TotalMinutes;
                if (E(at) <= 0) continue;
                var (a, b, c) = (E(sta), E(eta), E(tfms));
                if (Math.Abs(a) > MaxErrMin || Math.Abs(b) > MaxErrMin || Math.Abs(c) > MaxErrMin) continue;
                leads.Add((mark, a, b, c));
            }
        return new Row(o.Aid, pool(o.Apt)!, pool(o.Dep), pool(o.Type), pool(o.Rwy), pool(o.Gate), on, o.PeakMin,
            firstLead > 0 ? Err(o.StaRwyFirst) : null, firstLead > 0 ? Err(o.EtaRwyFirst) : null, firstLead,
            o.Off is { } off ? o.First >= off : null,
            frozenLead > 0 ? Err(o.StaRwyFrozen) : null, frozenLead > 0 ? frozenLead : null,
            Err(o.OrigArr), leads.ToArray());
    }

    // ── the report ───────────────────────────────────────────────────────────

    private static readonly int[] Spans = { 0, 15, 30, 45, 60, 90, 120, 180 };

    /// <summary><paramref name="apt"/> null = every airport, with a row for each.</summary>
    public static object Build(string? apt, IEnumerable<FlowOutcome> all, string[] days,
                               TimeZoneInfo? tz, string? tzName, Func<string, string>? mask = null)
    {
        mask ??= x => x;
        var names = new Dictionary<string, string>();
        string? Pool(string? s) => s == null ? null : names.TryGetValue(s, out var h) ? h : names[s] = s;
        int flights = 0;
        DateTime? leadsFrom = null;
        var rows = new List<Row>();
        foreach (var o in all)
        {
            if (apt != null && !string.Equals(o.Apt, apt, StringComparison.OrdinalIgnoreCase)) continue;
            flights++;
            foreach (var v in o.Leads?.Values.ToArray() ?? [])
                if (v is [{ } at, ..] && o.First.AddSeconds(at) is var t && (leadsFrom is null || t < leadsFrom)) leadsFrom = t;
            if (Reduce(o, Pool) is { } r) rows.Add(r);
        }
        DateTime Local(DateTime t) => tz == null ? t : TimeZoneInfo.ConvertTimeFromUtc(DateTime.SpecifyKind(t, DateTimeKind.Utc), tz);

        var leadRows = FlowOutcomeRecorder.LeadMarks.Select(m =>
        {
            var at = rows.SelectMany(r => r.Leads).Where(l => l.Mark == m).ToList();
            return new LeadRow(m, at.Count, Of(at.Select(l => ((double?)l.Sta, (double?)null))),
                Of(at.Select(l => ((double?)l.Eta, (double?)null))), Of(at.Select(l => ((double?)l.Tfms, (double?)null))));
        }).ToList();

        var spans = Spans.Select((lo, i) =>
        {
            int? hi = i + 1 < Spans.Length ? Spans[i + 1] : null;
            var g = rows.Where(r => r.FirstLead > lo && (hi == null || r.FirstLead <= hi)).ToList();
            return new SpanRow(lo, hi, FirstOf(g), FirstEtaOf(g));
        }).ToList();

        return new
        {
            apt = apt?.ToUpperInvariant(), days, tz = tzName,
            flights, landed = rows.Count, maxErrMin = MaxErrMin, minAirport = MinAirport,
            first = FirstOf(rows), firstEta = FirstEtaOf(rows), frozen = FrozenOf(rows),
            // TFMS's own original plan. Off by hours when the flight left late, which is the plan
            // being wrong rather than a bad join, but the same cut applies and is counted.
            plan = Of(rows.Select(r => (r.Plan, (double?)null))),
            leadsFrom, leads = leadRows, spans,
            airborne = FirstOf(rows.Where(r => r.FirstAirborne == true)),
            onGround = FirstOf(rows.Where(r => r.FirstAirborne == false)),
            histFirst = Hist(rows.Select(r => r.First)), histFrozen = Hist(rows.Select(r => r.Frozen)),
            byHour = rows.GroupBy(r => Local(r.On).Hour).OrderBy(g => g.Key)
                .Select(g => new GroupRow(g.Key.ToString("00", CultureInfo.InvariantCulture), FirstOf(g), FrozenOf(g))).ToList(),
            byDay = rows.GroupBy(r => Local(r.On).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)).OrderBy(g => g.Key, StringComparer.Ordinal)
                .Select(g => new GroupRow(g.Key, FirstOf(g), FrozenOf(g))).ToList(),
            byHold = rows.GroupBy(r => HoldBand(r.Peak)).OrderBy(g => g.Key)
                .Select(g => new GroupRow(HoldNames[g.Key], FirstOf(g), FrozenOf(g))).ToList(),
            byRwy = apt == null ? null : Group(rows, r => r.Rwy),
            byGate = apt == null ? null : Group(rows, r => r.Gate),
            byDep = Group(rows, r => r.Dep), byType = Group(rows, r => r.Type),
            airports = apt != null ? null : rows.GroupBy(r => r.Apt).Where(g => g.Count() >= MinAirport)
                .Select(g => new
                {
                    apt = g.Key, landed = g.Count(), first = FirstOf(g), frozen = FrozenOf(g),
                    lead30 = Of(g.SelectMany(r => r.Leads).Where(l => l.Mark == 30).Select(l => ((double?)l.Sta, (double?)null))),
                    lead30Tfms = Of(g.SelectMany(r => r.Leads).Where(l => l.Mark == 30).Select(l => ((double?)l.Tfms, (double?)null))),
                }).OrderByDescending(a => a.landed).ToList(),
            // The misses worth looking at: frozen schedules where the field freezes, else first ones.
            worst = apt == null ? null : rows
                .Select(r => (R: r, Err: r.Frozen ?? r.First, Lead: r.Frozen != null ? r.FrozenLead : r.FirstLead))
                .Where(x => x.Err is { } e && Math.Abs(e) <= MaxErrMin)
                .OrderByDescending(x => Math.Abs(x.Err!.Value)).Take(25).Select(x => new
                {
                    aid = mask(x.R.Aid), dep = x.R.Dep, type = x.R.Type, rwy = x.R.Rwy, on = x.R.On,
                    errMin = R1(x.Err!.Value), leadMin = R1(x.Lead ?? 0), frozen = x.R.Frozen != null, peakMin = x.R.Peak,
                }).ToList(),
        };
    }

    private static readonly string[] HoldNames = { "under 1 min", "1 to 5 min", "5 to 15 min", "15 min or more", "unknown" };
    private static int HoldBand(double? p) => p switch { null => 4, < 1 => 0, < 5 => 1, < 15 => 2, _ => 3 };

    private static List<GroupRow> Group(List<Row> rows, Func<Row, string?> key) =>
        rows.Where(r => !string.IsNullOrEmpty(key(r))).GroupBy(r => key(r)!).Where(g => g.Count() >= MinGroup)
            .OrderByDescending(g => g.Count()).Take(25)
            .Select(g => new GroupRow(g.Key, FirstOf(g), FrozenOf(g))).ToList();

    /// <summary>Two-minute bins centered on zero, so "on time" (-1 to +1) is one bar, open at both
    /// ends past 15 minutes.</summary>
    public static List<Bin> Hist(IEnumerable<double?> errs)
    {
        var e = errs.Where(v => v is { } x && Math.Abs(x) <= MaxErrMin).Select(v => v!.Value).ToList();
        var bins = new List<Bin> { new(null, -15, e.Count(v => v < -15)) };
        for (int lo = -15; lo < 15; lo += 2) bins.Add(new(lo, lo + 2, e.Count(v => v >= lo && v < lo + 2)));
        bins.Add(new(15, null, e.Count(v => v >= 15)));
        return bins;
    }
}
