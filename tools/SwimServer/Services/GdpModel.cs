/// <summary>
/// A what-if Ground Delay Program over live TFMS demand: the slot allocation FSM runs when a
/// specialist models a GDP, simplified to what SWIM can feed it. Behind <c>/api/tfms/gdp</c>.
///
/// <para><b>What it follows</b> is FSM's Ration-By-Schedule (RBS++) as its algorithm appendix
/// describes it:</para>
/// <list type="number">
/// <item>A flight is <b>included</b> if its ETA or its scheduled (original) arrival falls in the
/// program window (FSM v8.4 C.3 Step 1c: Wheel_Arrival_Time in the window, or the ETA in it);
/// landed ones are not demand.</item>
/// <item>Included flights are <b>exempt</b> if airborne, departing before data time + the
/// "plus" buffer (FSM's exempt-by-departure-time), departing outside the scope (centers or
/// distance), or scheduled to arrive before the program start but delayed into it (Step 2g,
/// "to avoid double penalty").</item>
/// <item>Slots are cut from the effective program rate, the rate minus the pop-up factor
/// (Step 6a), per hour, evenly spaced on whole minutes. A rate of 0 is a stop.</item>
/// <item>Exempt flights take slots first, in ETA order; then everyone else, in order of their
/// <b>original</b> arrival time (that is the "by schedule" part: a flight that was late before
/// the program does not keep its place). Each flight takes the first free slot at or after the
/// earliest time it could arrive.</item>
/// <item>A controlled flight's EDCT is its slot minus its en route time. An exempt flight
/// consumes capacity but is not delayed.</item>
/// <item>An optional delay ceiling caps a flight's delay at the ceiling, measured from its
/// base ETA (Step 8b-i: slot minus BETA), leaving its slot free, which is how FSM's ceiling
/// over-subscribes the rate.</item>
/// </list>
///
/// <para><b>Revisions.</b> A flight that already holds an EDCT (<see cref="Flight.Ctd"/>) is
/// treated as previously controlled, as C.3 does for a flight with a slot ID: it is included when
/// its ETA is after the start even outside the window (Step 1c-ii), its departure-time exemption
/// tests the CTD (Step 2b), its scheduled arrival for Step 2g is its old CTA, and it is rationed
/// in Q2 by that old slot time ahead of everyone never controlled (Q3, by schedule), so a
/// revision keeps the order the first program gave. Its earliest arrival and its delay are
/// measured from its base departure, not from an ETA that already carries the old delay.</para>
///
/// <para><b>Include Only Options</b> (C.3 inputs d-f, Step 1b): arrival fix, jet or prop, and
/// carrier. A flight that does not fit is not demand and gets no EDCT, but one that would have
/// been exempt still holds its slot and the slot is thrown away (Step 1e and 8a-i, the
/// "exclude_and_exempted" flight).</para>
///
/// <para><b>What it leaves out</b>, so the numbers are a model and not an FSM run: pop-up
/// compression (there are no cancellations to fill), substitutions, the GAAP/UDP
/// unassigned-slot list, and the purge flags. The control element of an EDCT is read from
/// TFMS's FCA flight lists: on one, it is an AFP's (<see cref="Flight.OtherElement"/>); on none,
/// it is taken as this airport's, since SFDPS does not say which program issued it.
/// Past the program end, slots continue at <see cref="Params.AfterRate"/>, and arrivals already
/// planned after the end take theirs first, so a program that cannot be served by its end time
/// shows the spill instead of hiding it.</para>
/// </summary>
/// <summary>
/// FSM's "Include Only Options" (GDT Setup; FSM v8.4 C.3 inputs d-f, C.5.7 inputs b-d):
/// one arrival fix, all / jet only / prop only, and one carrier. Null or ALL is no filter.
/// </summary>
internal sealed record ProgramFilter(string? Afix, string? AcType, string? Carrier)
{
    static bool All(string? v) => string.IsNullOrWhiteSpace(v) || v.Trim().Equals("ALL", StringComparison.OrdinalIgnoreCase);

    public bool IsAll => All(Afix) && All(AcType) && All(Carrier);

    /// <summary>The flight fits every option set. A flight with the field unknown does not fit
    /// an option that names a value.</summary>
    public bool Fits(string? afix, string? acCat, string? carrier)
    {
        if (!All(Afix) && !string.Equals(afix?.Trim(), Afix!.Trim(), StringComparison.OrdinalIgnoreCase)) return false;
        if (!All(Carrier) && !string.Equals(carrier?.Trim(), Carrier!.Trim(), StringComparison.OrdinalIgnoreCase)) return false;
        if (!All(AcType))
        {
            var jet = AcType!.Trim().StartsWith("J", StringComparison.OrdinalIgnoreCase);
            // TFMS engine class: J jet, T turboprop, P piston. "Prop Only" is the last two.
            if (jet ? acCat != "J" : acCat is not ("T" or "P")) return false;
        }
        return true;
    }

    /// <summary>Normalized from query values: ALL or blank becomes null, JET/PROP upper case.</summary>
    public static ProgramFilter? From(string? afix, string? actype, string? carrier)
    {
        string? N(string? v) => All(v) ? null : v!.Trim().ToUpperInvariant();
        var t = N(actype);
        t = t is null ? null : t.StartsWith('J') ? "JET" : t.StartsWith('P') ? "PROP" : null;
        var f = new ProgramFilter(N(afix), t, N(carrier));
        return f.IsAll ? null : f;
    }
}

internal static class GdpModel
{
    public sealed record Flight(
        string Key, DateTime Eta, DateTime? Etd, DateTime? OrigArr,
        bool Airborne, string? DepCenter, double? DistNm)
    {
        /// <summary>An EDCT the flight already holds: it is previously controlled.</summary>
        public DateTime? Ctd { get; init; }
        /// <summary>Its departure before any control (TFMS original departure), when the ETD
        /// has already been moved to the EDCT.</summary>
        public DateTime? BaseEtd { get; init; }
        public string? Afix { get; init; }
        public string? Carrier { get; init; }
        public string? AcCat { get; init; }
        /// <summary>Its EDCT was issued by another control element (an AFP, by TFMS's FCA
        /// flight lists): it goes in Q3, not Q2 (C.3 Step 3c-b).</summary>
        public bool OtherElement { get; init; }
        /// <summary>An exemption decided by the caller before the GDP rules (an AFP's exempt
        /// arrival airport or control element, FSM C.4 Step 2).</summary>
        public string? ForcedExempt { get; init; }

        /// <summary>En route time, ETA less ETD, when both are known and in order.</summary>
        public TimeSpan? Ete => Etd is { } d && Eta > d ? Eta - d : null;

        /// <summary>The CTA of the slot it holds now: its EDCT plus its en route time.</summary>
        public DateTime? PrevCta => Ctd is { } c && Ete is { } e ? c + e : null;

        /// <summary>Base departure (BETD): the ETD, or for a controlled flight its original
        /// departure if that is earlier, since its ETD may already be its EDCT.</summary>
        public DateTime? Betd => Ctd is not null && BaseEtd is { } b && Etd is { } d && b < d ? b : Etd;

        /// <summary>Base arrival (BETA): the arrival without control delay.</summary>
        public DateTime Beta => Betd is { } b && Ete is { } e ? b + e : Eta;
    }

    public sealed record Params(
        DateTime Start, DateTime End, IReadOnlyList<int> HourlyRates, int AfterRate,
        DateTime Now, int PlusMin, int? DelayCeilingMin,
        IReadOnlySet<string>? Centers, double? DistanceNm,
        IReadOnlyList<int>? PopupRates = null, ProgramFilter? Include = null);

    public const string ExActive = "active", ExDeparting = "departing", ExScope = "scope", ExAfter = "after",
                        ExSchedule = "sched", ExExcluded = "excl";

    public sealed record Assigned(
        string Key, bool Included, string? Exempt, DateTime Eta, DateTime? Etd,
        DateTime Cta, DateTime? Edct, int DelayMin, bool Capped)
    {
        /// <summary>The EDCT it held before this run (a revision), if any.</summary>
        public DateTime? PrevEdct { get; init; }
    }

    public sealed record Result(
        List<Assigned> Flights, int Included, int Controlled, int Delayed,
        int TotalDelayMin, int MaxDelayMin, double AvgDelayMin,
        Dictionary<string, int> Exempt, int PastEnd, DateTime? LastCta)
    {
        /// <summary>Included flights that already held an EDCT: non-zero makes this a revision.</summary>
        public int PrevControlled { get; init; }
        /// <summary>Flights left out by the Include Only Options.</summary>
        public int Excluded { get; init; }
    }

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
            // FSM slot times are whole minutes ("the smallest slot time increment is one minute").
            for (var i = 0; i < n; i++)
                slots.Add(segStart.AddMinutes(Math.Floor(span.TotalMinutes * i / n)));
        }
        return slots;
    }

    /// <summary>Why a flight is exempt, or null if it is controlled.</summary>
    public static string? ExemptReason(Flight f, Params p)
    {
        if (f.ForcedExempt is not null) return f.ForcedExempt;
        if (f.Airborne) return ExActive;
        // Step 2b: the CTD if it has one, else its departure time.
        if ((f.Ctd ?? f.Etd) is { } dep && dep < p.Now.AddMinutes(p.PlusMin)) return ExDeparting;
        if (p.Centers is { Count: > 0 } c && (f.DepCenter is null || !c.Contains(f.DepCenter))) return ExScope;
        if (p.DistanceNm is { } d && (f.DistNm is null || f.DistNm > d)) return ExScope;
        // Step 2g: scheduled before the program but delayed into it, already penalized once. A
        // controlled flight's scheduled arrival is its CTA.
        if ((f.PrevCta ?? f.OrigArr) is { } o && o < p.Start && f.Eta >= p.Start) return ExSchedule;
        return null;
    }

    /// <summary>In the program's time frame: ETA or scheduled arrival inside [Start, End), or
    /// it holds a slot and its ETA is after the start (Step 1c-ii).</summary>
    public static bool InWindow(Flight f, Params p) =>
        (f.Eta >= p.Start && f.Eta < p.End) || (f.OrigArr is { } o && o >= p.Start && o < p.End)
        || (f.Ctd is not null && f.Eta > p.Start);

    /// <summary>Included: in the time frame and fits the Include Only Options.</summary>
    public static bool InProgram(Flight f, Params p) =>
        InWindow(f, p) && (p.Include is null || p.Include.Fits(f.Afix, f.AcCat, f.Carrier));

    /// <summary>The program rate per hour less the pop-up factor for that hour, never below 0.</summary>
    public static List<int> EffectiveRates(IReadOnlyList<int> rates, IReadOnlyList<int>? popup)
    {
        var outp = new List<int>();
        for (var k = 0; k < rates.Count || (popup is not null && k < popup.Count); k++)
        {
            var r = rates.Count == 0 ? 0 : rates[Math.Min(k, rates.Count - 1)];
            var pu = popup is null || popup.Count == 0 ? 0 : popup[Math.Min(k, popup.Count - 1)];
            outp.Add(Math.Max(0, r - pu));
        }
        return outp;
    }

    public static Result Run(IEnumerable<Flight> flights, Params p)
    {
        var all = flights.ToList();
        var inProgram = all.Where(f => InProgram(f, p)).ToList();
        // Left out by the Include Only Options but would be exempt: holds its slot (Step 1e).
        var exclExempt = all.Where(f => !InProgram(f, p) && InWindow(f, p) && f.Eta >= p.Start
                                        && ExemptReason(f, p) is not null).ToList();
        var excluded = all.Count(f => InWindow(f, p) && !InProgram(f, p));
        // Arrivals already planned after the end use the after-rate slots before any spill.
        var after = all.Where(f => !InWindow(f, p) && f.Eta >= p.End
                                   && (p.Include is null || p.Include.Fits(f.Afix, f.AcCat, f.Carrier))).ToList();

        var slots = Slots(p.Start, p.End, EffectiveRates(p.HourlyRates, p.PopupRates));
        // After the end, slots continue at the after-rate for long enough to absorb everything.
        var afterRate = Math.Max(1, p.AfterRate);
        var need = inProgram.Count + after.Count + exclExempt.Count;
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

        // Q1: exempt flights in the program, and the excluded-but-exempt ones, in ETA order.
        // They hold capacity, no delay; an excluded one's slot is thrown away (Step 8a-i).
        var q1 = inProgram.Select(f => (f, why: ExemptReason(f, p), excl: false))
                          .Where(x => x.why is not null)
                          .Concat(exclExempt.Select(f => (f, why: (string?)ExExcluded, excl: true)))
                          .OrderBy(x => x.f.Eta).ThenBy(x => x.f.Key, StringComparer.Ordinal).ToList();
        foreach (var (f, why, excl) in q1)
        {
            var i = FirstFree(f.Eta);
            if (i >= 0) taken[i] = true;
            if (!excl) exempt[why!] = exempt.GetValueOrDefault(why!) + 1;
            outp.Add(new Assigned(f.Key, !excl, why, f.Eta, f.Etd, f.Eta, null, 0, false) { PrevEdct = f.Ctd });
        }

        // Arrivals after the end are not in the program, but they hold the after-end slots
        // ahead of any flight the program pushes past its end.
        foreach (var f in after.OrderBy(f => f.Eta).ThenBy(f => f.Key, StringComparer.Ordinal))
        {
            var i = FirstFree(f.Eta);
            if (i >= 0) taken[i] = true;
            outp.Add(new Assigned(f.Key, false, ExAfter, f.Eta, f.Etd, f.Eta, null, 0, false));
        }

        // Q2: previously controlled, by the slot they hold. Q3: everyone else, by original
        // (scheduled) arrival. Q2 goes first, so a revision keeps the first program's order.
        var nonExempt = inProgram.Where(f => ExemptReason(f, p) is null).ToList();
        var q2 = nonExempt.Where(f => f.PrevCta is not null && !f.OtherElement)
                          .OrderBy(f => f.PrevCta).ThenBy(f => f.Key, StringComparer.Ordinal);
        // Q3 by Wheel_Arrival_Time; a flight controlled by another element sorts by its CTA.
        var q3 = nonExempt.Where(f => f.PrevCta is null || f.OtherElement)
                          .OrderBy(f => f.OtherElement ? f.PrevCta : f.OrigArr ?? f.Eta).ThenBy(f => f.Eta).ThenBy(f => f.Key, StringComparer.Ordinal);
        int controlled = 0, delayed = 0, total = 0, max = 0, pastEnd = 0;
        DateTime? last = null;
        var earliestDep = p.Now.AddMinutes(p.PlusMin);
        foreach (var f in q2.Concat(q3))
        {
            // Step 3c: the earliest it can arrive. If it cannot leave before data time + plus,
            // that time plus its en route time; otherwise its base arrival, which for a
            // controlled flight is earlier than an ETA that already carries the old delay.
            var beta = f.Beta;
            var earliest = f.Ete is { } e && f.Betd is { } betd && earliestDep > betd ? earliestDep + e : beta;
            var i = FirstFree(earliest);
            var cta = i >= 0 ? slots[i] : earliest;
            var capped = false;
            // The ceiling is measured from the base ETA (Step 8b-i: slot - BETA), but a flight
            // still cannot arrive before it can get there.
            if (p.DelayCeilingMin is { } ceil && (cta - beta).TotalMinutes > ceil)
            {
                var capAt = beta.AddMinutes(ceil);
                cta = capAt > earliest ? capAt : earliest;
                capped = true;
            }
            else if (i >= 0) taken[i] = true;

            var delay = Math.Max(0, (int)Math.Round((cta - beta).TotalMinutes));
            DateTime? edct = f.Ete is { } ee ? cta - ee : null;
            controlled++;
            if (delay > 0) delayed++;
            total += delay;
            if (delay > max) max = delay;
            if (cta >= p.End) pastEnd++;
            if (last is null || cta > last) last = cta;
            outp.Add(new Assigned(f.Key, true, null, f.Eta, f.Etd, cta, edct, delay, capped) { PrevEdct = f.Ctd });
        }

        return new Result(outp, inProgram.Count, controlled, delayed, total, max,
            controlled == 0 ? 0 : Math.Round((double)total / controlled, 1), exempt, pastEnd, last)
        {
            PrevControlled = inProgram.Count(f => f.Ctd is not null),
            Excluded = excluded,
        };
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
