/// <summary>
/// A what-if Ground Delay Program over live TFMS demand: the slot allocation FSM runs when a
/// specialist models a GDP, simplified to what SWIM can feed it. Behind <c>/api/tfms/gdp</c>.
///
/// <para><b>What it follows</b> is FSM's Ration-By-Schedule (RBS++) as its algorithm appendix
/// describes it:</para>
/// <list type="number">
/// <item>Flights arriving in the program window are <b>included</b>; landed ones are not demand.</item>
/// <item>Included flights are <b>exempt</b> if airborne, departing before data time + the
/// "plus" buffer (FSM's exempt-by-departure-time), or departing outside the scope (centers or
/// distance).</item>
/// <item>Slots are cut from the program rate, per hour, evenly spaced. A rate of 0 is a stop.</item>
/// <item>Exempt flights take slots first, in ETA order; then everyone else, in order of their
/// <b>original</b> arrival time (that is the "by schedule" part: a flight that was late before
/// the program does not keep its place). Each flight takes the first free slot at or after the
/// earliest time it could arrive.</item>
/// <item>A controlled flight's EDCT is its slot minus its en route time. An exempt flight
/// consumes capacity but is not delayed.</item>
/// <item>An optional delay ceiling caps a flight's delay at the ceiling, leaving its slot free,
/// which is how FSM's ceiling over-subscribes the rate.</item>
/// </list>
///
/// <para><b>What it leaves out</b>, so the numbers are a model and not an FSM run: pop-up
/// factor, compression (there are no cancellations to fill), substitutions, the GAAP/UDP
/// unassigned-slot list, and existing control times (an existing EDCT is not honored as a
/// slot). Past the program end, slots continue at <see cref="Params.AfterRate"/>, and arrivals
/// already planned after the end take theirs first, so a program that cannot be served by its
/// end time shows the spill instead of hiding it.</para>
/// </summary>
internal static class GdpModel
{
    public sealed record Flight(
        string Key, DateTime Eta, DateTime? Etd, DateTime? OrigArr,
        bool Airborne, string? DepCenter, double? DistNm);

    public sealed record Params(
        DateTime Start, DateTime End, IReadOnlyList<int> HourlyRates, int AfterRate,
        DateTime Now, int PlusMin, int? DelayCeilingMin,
        IReadOnlySet<string>? Centers, double? DistanceNm);

    public const string ExActive = "active", ExDeparting = "departing", ExScope = "scope", ExAfter = "after";

    public sealed record Assigned(
        string Key, bool Included, string? Exempt, DateTime Eta, DateTime? Etd,
        DateTime Cta, DateTime? Edct, int DelayMin, bool Capped);

    public sealed record Result(
        List<Assigned> Flights, int Included, int Controlled, int Delayed,
        int TotalDelayMin, int MaxDelayMin, double AvgDelayMin,
        Dictionary<string, int> Exempt, int PastEnd, DateTime? LastCta);

    /// <summary>Slot times from <paramref name="start"/> to <paramref name="end"/>, hour by hour.</summary>
    public static List<DateTime> Slots(DateTime start, DateTime end, IReadOnlyList<int> rates)
    {
        var slots = new List<DateTime>();
        for (var k = 0; ; k++)
        {
            var segStart = start.AddHours(k);
            if (segStart >= end) break;
            var segEnd = segStart.AddHours(1) < end ? segStart.AddHours(1) : end;
            var rate = rates.Count == 0 ? 0 : rates[Math.Min(k, rates.Count - 1)];
            if (rate <= 0) continue;
            var span = segEnd - segStart;
            var n = (int)Math.Round(rate * span.TotalHours);
            for (var i = 0; i < n; i++)
                slots.Add(segStart + TimeSpan.FromTicks(span.Ticks * i / n));
        }
        return slots;
    }

    /// <summary>Why a flight is exempt, or null if it is controlled.</summary>
    public static string? ExemptReason(Flight f, Params p)
    {
        if (f.Airborne) return ExActive;
        if (f.Etd is { } etd && etd < p.Now.AddMinutes(p.PlusMin)) return ExDeparting;
        if (p.Centers is { Count: > 0 } c && (f.DepCenter is null || !c.Contains(f.DepCenter))) return ExScope;
        if (p.DistanceNm is { } d && (f.DistNm is null || f.DistNm > d)) return ExScope;
        return null;
    }

    public static Result Run(IEnumerable<Flight> flights, Params p)
    {
        var all = flights.ToList();
        var inProgram = all.Where(f => f.Eta >= p.Start && f.Eta < p.End).ToList();
        // Arrivals already planned after the end use the after-rate slots before any spill.
        var after = all.Where(f => f.Eta >= p.End).ToList();

        var slots = Slots(p.Start, p.End, p.HourlyRates);
        // After the end, slots continue at the after-rate for long enough to absorb everything.
        var afterRate = Math.Max(1, p.AfterRate);
        var need = inProgram.Count + after.Count;
        var afterSlots = Slots(p.End, p.End.AddHours(Math.Max(1, (need + afterRate - 1) / afterRate) + 1), new[] { afterRate });
        slots.AddRange(afterSlots);
        var taken = new bool[slots.Count];

        int FirstFree(DateTime earliest)
        {
            // Slots are sorted; a binary search finds the first one at or after earliest.
            int lo = 0, hi = slots.Count;
            while (lo < hi) { var mid = (lo + hi) / 2; if (slots[mid] < earliest) lo = mid + 1; else hi = mid; }
            for (var i = lo; i < slots.Count; i++) if (!taken[i]) return i;
            return -1;
        }

        var outp = new List<Assigned>();
        var exempt = new Dictionary<string, int>();

        // Q1: exempt flights in the program, in ETA order. They hold capacity, no delay.
        var q1 = inProgram.Select(f => (f, why: ExemptReason(f, p))).Where(x => x.why is not null)
                          .OrderBy(x => x.f.Eta).ThenBy(x => x.f.Key, StringComparer.Ordinal).ToList();
        foreach (var (f, why) in q1)
        {
            var i = FirstFree(f.Eta);
            if (i >= 0) taken[i] = true;
            exempt[why!] = exempt.GetValueOrDefault(why!) + 1;
            outp.Add(new Assigned(f.Key, true, why, f.Eta, f.Etd, f.Eta, null, 0, false));
        }

        // Arrivals after the end are not in the program, but they hold the after-end slots
        // ahead of any flight the program pushes past its end.
        foreach (var f in after.OrderBy(f => f.Eta).ThenBy(f => f.Key, StringComparer.Ordinal))
        {
            var i = FirstFree(f.Eta);
            if (i >= 0) taken[i] = true;
            outp.Add(new Assigned(f.Key, false, ExAfter, f.Eta, f.Etd, f.Eta, null, 0, false));
        }

        // Q2: everyone else, by original (scheduled) arrival.
        var q2 = inProgram.Where(f => ExemptReason(f, p) is null)
                          .OrderBy(f => f.OrigArr ?? f.Eta).ThenBy(f => f.Eta).ThenBy(f => f.Key, StringComparer.Ordinal).ToList();
        int controlled = 0, delayed = 0, total = 0, max = 0, pastEnd = 0;
        DateTime? last = null;
        foreach (var f in q2)
        {
            var ete = f.Etd is { } etd0 && f.Eta > etd0 ? f.Eta - etd0 : (TimeSpan?)null;
            // The earliest it can arrive: its ETA, or later if it cannot leave before data time + plus.
            var earliest = f.Eta;
            if (ete is { } e && f.Etd is { } etd)
            {
                var dep = etd > p.Now.AddMinutes(p.PlusMin) ? etd : p.Now.AddMinutes(p.PlusMin);
                if (dep + e > earliest) earliest = dep + e;
            }
            var i = FirstFree(earliest);
            var cta = i >= 0 ? slots[i] : earliest;
            var capped = false;
            if (p.DelayCeilingMin is { } ceil && (cta - earliest).TotalMinutes > ceil)
            {
                cta = earliest.AddMinutes(ceil);
                capped = true;
            }
            else if (i >= 0) taken[i] = true;

            var delay = Math.Max(0, (int)Math.Round((cta - f.Eta).TotalMinutes));
            DateTime? edct = ete is { } ee ? cta - ee : null;
            controlled++;
            if (delay > 0) delayed++;
            total += delay;
            if (delay > max) max = delay;
            if (cta >= p.End) pastEnd++;
            if (last is null || cta > last) last = cta;
            outp.Add(new Assigned(f.Key, true, null, f.Eta, f.Etd, cta, edct, delay, capped));
        }

        return new Result(outp, inProgram.Count, controlled, delayed, total, max,
            controlled == 0 ? 0 : Math.Round((double)total / controlled, 1), exempt, pastEnd, last);
    }

    /// <summary>
    /// "1500" → the next 15:00Z at or after now minus 2 hours (a time just behind now still means
    /// today); also accepts an ISO time. Null if unparseable.
    /// </summary>
    public static DateTime? ParseTime(string? v, DateTime now)
    {
        if (string.IsNullOrWhiteSpace(v)) return null;
        v = v.Trim().TrimEnd('Z', 'z');
        if (v.Length == 4 && v.All(char.IsDigit))
        {
            var hhmm = int.Parse(v);
            if (hhmm / 100 >= 24 || hhmm % 100 >= 60) return null;
            var t = new DateTime(now.Year, now.Month, now.Day, hhmm / 100, hhmm % 100, 0, DateTimeKind.Utc);
            if (t < now.AddHours(-2)) t = t.AddDays(1);
            return t;
        }
        if (DateTime.TryParse(v, System.Globalization.CultureInfo.InvariantCulture,
                System.Globalization.DateTimeStyles.AdjustToUniversal | System.Globalization.DateTimeStyles.AssumeUniversal, out var d))
            return DateTime.SpecifyKind(d, DateTimeKind.Utc);
        return null;
    }

    /// <summary>"30,30,36" or "30/30/36" → per-hour rates; null if any part is not a 0-300 integer.</summary>
    public static List<int>? ParseRates(string? v)
    {
        if (string.IsNullOrWhiteSpace(v)) return null;
        var outp = new List<int>();
        foreach (var part in v.Split(new[] { ',', '/', ' ' }, StringSplitOptions.RemoveEmptyEntries))
        {
            if (!int.TryParse(part, out var r) || r < 0 || r > 300) return null;
            outp.Add(r);
        }
        return outp.Count == 0 ? null : outp;
    }
}
