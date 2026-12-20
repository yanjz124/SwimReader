using System.Globalization;

namespace SwimServer;

/// <summary>
/// Aggregates recorded <see cref="FlowOutcome"/>s into the metering report (<c>/tbfm/report</c>,
/// <c>/tbfm/{apt}/report</c>). Pure over its inputs so the rules can be pinned by tests.
///
/// <para><b>"Metered" means a governing hold of at least <see cref="MeteredMin"/> minute.</b>
/// Most scheduled flights carry 0-30 s, which is TBFM sequencing, not holding. Counting those as
/// metered makes every airport look 90% metered.</para>
///
/// <para><b>Totals use the peak hold, which is the chain maximum at the worst moment.</b> It is
/// what the flight was asked to absorb at most; what it actually flew is not in the feed. It is
/// therefore an upper bound on delay absorbed, and the page says so.</para>
///
/// <para><b>STA accuracy needs TFMS's runway arrival time</b>, which is only present when TFMS
/// still had the flight 15 minutes after TBFM let go. The report says how many it could score.</para>
/// </summary>
static class FlowReport
{
    public const double MeteredMin = 1.0;
    /// <summary>An EDCT is "complied with" if the flight took off within this window of it, the
    /// FAA's -5/+5 EDCT window.</summary>
    public const double EdctEarlyMin = -5, EdctLateMin = 5;

    private static readonly double[] DelayBins = { 0, 1, 2, 5, 10, 15, 20, 30, 45, 60 };

    public static double? Pct(IList<double> sorted, double p)
    {
        if (sorted.Count == 0) return null;
        var i = (int)Math.Ceiling(p / 100.0 * sorted.Count) - 1;
        return Math.Round(sorted[Math.Clamp(i, 0, sorted.Count - 1)], 1);
    }

    private static double R1(double v) => Math.Round(v, 1);

    private static bool Metered(FlowOutcome o) => o.PeakMin is >= MeteredMin;

    /// <summary>Arrival time used to put a flight in an hour: actual landing, else last runway STA,
    /// else when TBFM last scheduled it.</summary>
    public static DateTime ArrivalTime(FlowOutcome o) => o.On ?? o.StaRwyLast ?? o.Last;

    // ── directory ────────────────────────────────────────────────────────────

    public static object Summary(IEnumerable<FlowOutcome> all, int dayCount, string[] days)
    {
        var rows = all.Where(o => o.Cat is null or "ARRIVAL" or "SATELLITE_ARRIVAL")
            .GroupBy(o => o.Apt)
            .Select(g =>
            {
                var peaks = g.Where(Metered).Select(o => o.PeakMin!.Value).OrderBy(v => v).ToList();
                int n = g.Count();
                return new
                {
                    apt = g.Key,
                    flights = n,
                    metered = peaks.Count,
                    meteredPct = n == 0 ? 0 : R1(100.0 * peaks.Count / n),
                    holdHours = R1(peaks.Sum() / 60.0),
                    meanMin = peaks.Count == 0 ? (double?)null : R1(peaks.Average()),
                    p90Min = Pct(peaks, 90),
                    maxMin = peaks.Count == 0 ? (double?)null : R1(peaks[^1]),
                    frozenPct = n == 0 ? 0 : R1(100.0 * g.Count(o => o.FrozenAt.HasValue) / n),
                };
            })
            .OrderByDescending(r => r.holdHours).ThenByDescending(r => r.flights)
            .ToList();
        return new { days, dayCount, airports = rows, flights = rows.Sum(r => r.flights) };
    }

    // ── one airport ──────────────────────────────────────────────────────────

    public static object Airport(string apt, IEnumerable<FlowOutcome> all, string[] days,
                                 TimeZoneInfo? tz, string? tzName, Func<string, string>? mask = null)
    {
        mask ??= s => s;
        var fl = all.Where(o => string.Equals(o.Apt, apt, StringComparison.OrdinalIgnoreCase)).ToList();
        int n = fl.Count;
        var met = fl.Where(Metered).ToList();
        var peaks = met.Select(o => o.PeakMin!.Value).OrderBy(v => v).ToList();

        int LocalHour(DateTime u) => tz == null ? u.Hour : TimeZoneInfo.ConvertTimeFromUtc(
            DateTime.SpecifyKind(u, DateTimeKind.Utc), tz).Hour;
        string LocalDay(DateTime u) => (tz == null ? u : TimeZoneInfo.ConvertTimeFromUtc(
            DateTime.SpecifyKind(u, DateTimeKind.Utc), tz)).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);

        // Hour of day: flights, metered, hold. Averaged per day, so a week reads per day.
        var nDays = Math.Max(1, fl.Select(o => LocalDay(ArrivalTime(o))).Distinct().Count());
        var hours = Enumerable.Range(0, 24).Select(h =>
        {
            var inH = fl.Where(o => LocalHour(ArrivalTime(o)) == h).ToList();
            var m = inH.Where(Metered).ToList();
            return new
            {
                hour = h,
                flights = R1((double)inH.Count / nDays),
                metered = R1((double)m.Count / nDays),
                holdMin = R1(m.Sum(o => o.PeakMin!.Value) / nDays),
                meanMin = m.Count == 0 ? (double?)null : R1(m.Average(o => o.PeakMin!.Value)),
            };
        }).ToList();

        var byDay = fl.GroupBy(o => LocalDay(ArrivalTime(o))).OrderBy(g => g.Key).Select(g =>
        {
            var m = g.Where(Metered).ToList();
            return new
            {
                day = g.Key, flights = g.Count(), metered = m.Count,
                holdHours = R1(m.Sum(o => o.PeakMin!.Value) / 60.0),
                maxMin = m.Count == 0 ? (double?)null : R1(m.Max(o => o.PeakMin!.Value)),
            };
        }).ToList();

        // Where the governing hold sat at its peak: which center, which point.
        var byCtr = Group(met, o => o.PeakCtr ?? "?");
        var byPoint = Group(met, o => (o.PeakCtr ?? "?") + "/" + (o.PeakPoint ?? "?"));
        // How the arrivals spread over the structure, all flights (metered or not).
        var byGate = Group(fl, o => o.Gate ?? o.Mfx ?? "?", all: true);
        var byRwy = Group(fl, o => o.Rwy ?? "?", all: true);
        var byCfg = Group(fl, o => o.Cfg ?? "?", all: true);
        var byDep = Group(fl, o => o.Dep ?? "?", all: true, top: 15);
        var byType = Group(fl, o => o.Type ?? "?", all: true, top: 15);

        // How often each center was asked to hold (its own point carried >= 1 min), and how
        // much. Not additive: TBFM moves a hold upstream, so these overlap by design.
        var asked = fl.Where(o => o.Ctrs != null)
            .SelectMany(o => o.Ctrs!.Where(kv => kv.Value >= MeteredMin))
            .GroupBy(kv => kv.Key)
            .Select(g => new { ctr = g.Key, flights = g.Count(), meanMin = R1(g.Average(kv => kv.Value)) })
            .OrderByDescending(r => r.flights).ToList();

        var hist = new List<object>();
        for (int i = 0; i < DelayBins.Length; i++)
        {
            double lo = DelayBins[i], hi = i + 1 < DelayBins.Length ? DelayBins[i + 1] : double.MaxValue;
            int c = fl.Count(o => (o.PeakMin ?? 0) >= lo && (o.PeakMin ?? 0) < hi);
            hist.Add(new { lo, hi = hi == double.MaxValue ? (double?)null : hi, flights = c });
        }

        // Prediction: actual landing (TFMS) against TBFM's runway STA at three moments.
        object Acc(Func<FlowOutcome, DateTime?> pred, Func<FlowOutcome, DateTime?>? asOf = null)
        {
            var errs = new List<double>();
            var leads = new List<double>();
            foreach (var o in fl)
            {
                if (o.On is not { } on || pred(o) is not { } p) continue;
                var e = (on - p).TotalMinutes;
                if (Math.Abs(e) > 120) continue;   // a different leg, or a bad join
                errs.Add(e);
                if (asOf?.Invoke(o) is { } a) leads.Add((on - a).TotalMinutes);
            }
            var abs = errs.Select(Math.Abs).OrderBy(v => v).ToList();
            errs.Sort();
            leads.Sort();
            return new
            {
                n = errs.Count,
                medianMin = Pct(errs, 50),          // + means landed later than predicted
                meanAbsMin = errs.Count == 0 ? (double?)null : R1(abs.Average()),
                p90AbsMin = Pct(abs, 90),
                within2Pct = errs.Count == 0 ? (double?)null : R1(100.0 * abs.Count(v => v <= 2) / errs.Count),
                leadMin = Pct(leads, 50),           // median minutes before landing the prediction was made
            };
        }
        var accuracy = new
        {
            withLanding = fl.Count(o => o.On.HasValue),
            staFirst = Acc(o => o.StaRwyFirst, o => o.First),
            staFrozen = Acc(o => o.StaRwyFrozen, o => o.FrozenAt),
            staLast = Acc(o => o.StaRwyLast),
            etaFirst = Acc(o => o.EtaRwyFirst, o => o.First),
        };

        // Ground delay programs: did flights with an EDCT take off inside -5/+5?
        var edct = fl.Where(o => o.Edct.HasValue).ToList();
        var comp = edct.Where(o => o.Off.HasValue).Select(o => (o.Off!.Value - o.Edct!.Value).TotalMinutes)
            .Where(v => Math.Abs(v) < 180).OrderBy(v => v).ToList();
        var ground = new
        {
            withEdct = edct.Count,
            scored = comp.Count,
            compliantPct = comp.Count == 0 ? (double?)null
                : R1(100.0 * comp.Count(v => v >= EdctEarlyMin && v <= EdctLateMin) / comp.Count),
            earlyPct = comp.Count == 0 ? (double?)null : R1(100.0 * comp.Count(v => v < EdctEarlyMin) / comp.Count),
            latePct = comp.Count == 0 ? (double?)null : R1(100.0 * comp.Count(v => v > EdctLateMin) / comp.Count),
            medianMin = Pct(comp, 50),
            // Flights that also took an airborne hold after a ground delay.
            alsoHeld = edct.Count(Metered),
        };

        var worst = met.OrderByDescending(o => o.PeakMin).Take(25).Select(o => new
        {
            aid = mask(o.Aid), dep = o.Dep, type = o.Type, peakMin = o.PeakMin, firstMin = o.FirstMin,
            ctr = o.PeakCtr, point = o.PeakPoint, rwy = o.Rwy, gate = o.Gate,
            at = ArrivalTime(o), edct = o.Edct.HasValue, frozen = o.FrozenAt.HasValue,
            centers = o.Ctrs?.Count ?? 0,
        }).ToList();

        return new
        {
            apt = apt.ToUpperInvariant(), days, tz = tzName,
            flights = n,
            metered = met.Count,
            meteredPct = n == 0 ? 0 : R1(100.0 * met.Count / n),
            holdHours = R1(peaks.Sum() / 60.0),
            meanMin = peaks.Count == 0 ? (double?)null : R1(peaks.Average()),
            medianMin = Pct(peaks, 50),
            p90Min = Pct(peaks, 90),
            maxMin = peaks.Count == 0 ? (double?)null : R1(peaks[^1]),
            frozenPct = n == 0 ? 0 : R1(100.0 * fl.Count(o => o.FrozenAt.HasValue) / n),
            suspended = fl.Count(o => o.Suspended),
            manual = fl.Count(o => o.Manual),
            // Hold first seen vs peak: grew = TBFM added delay after first scheduling it.
            grewPct = met.Count == 0 ? 0 : R1(100.0 * met.Count(o => (o.PeakMin ?? 0) - (o.FirstMin ?? 0) >= 1) / met.Count),
            hours, byDay, hist,
            byCtr, byPoint = byPoint.Take(20).ToList(), asked,
            byGate, byRwy, byCfg, byDep, byType,
            accuracy, ground, worst,
        };
    }

    private static List<GroupRow> Group(List<FlowOutcome> fl, Func<FlowOutcome, string> key,
                                        bool all = false, int top = 30) =>
        fl.GroupBy(key).Select(g =>
        {
            var m = g.Where(Metered).ToList();
            return new GroupRow(g.Key, g.Count(), m.Count,
                R1(m.Sum(o => o.PeakMin!.Value) / 60.0),
                m.Count == 0 ? null : R1(m.Average(o => o.PeakMin!.Value)));
        })
        .OrderByDescending(r => all ? r.Flights : 0).ThenByDescending(r => r.HoldHours)
        .Take(top).ToList();

    public sealed record GroupRow(string Key, int Flights, int Metered, double HoldHours, double? MeanMin);
}
