/// <summary>
/// A what-if Ground Stop over live TFMS demand, after FSM's Ground Stop algorithm (FSM v8.4,
/// Appendix C.5.7). Behind <c>/api/tfms/gs</c>.
///
/// <list type="number">
/// <item>Statements (start t0, end t1; up to four for a late start or variable release) are sorted
/// by end time, so a flight caught by several gets the latest release (Step 1).</item>
/// <item>A flight belongs to a statement when its ETD is within [t0, t1] (Loop 2). The stop is
/// on <b>departures</b>: that is the whole difference from a GDP, which rations arrivals.</item>
/// <item>It is exempt if its departure time (the CTD when it has one, else the ETD) is before
/// data time + Plus_Time, if it departs from a facility outside the scope, or if it was scheduled
/// to arrive before t0 and is delayed into the stop ("to avoid double penalty"). Airborne flights
/// have departed, so the departure-time rule exempts them.</item>
/// <item>Everyone else gets new ETD = t1 + 1 minute and CTA = new ETD + ETE (Step 3).</item>
/// </list>
///
/// <para>Include Only Options (inputs b-d, Loop 1 a-2): arrival fix, jet or prop, and carrier, as
/// <see cref="ProgramFilter"/>; a flight that does not fit is not in the stop at all. An existing
/// EDCT is the departure time for the exemption test, and its CTA (EDCT plus en route time) is
/// the scheduled arrival for the double-penalty test, as the algorithm says.</para>
///
/// <para>Left out: user-category filters, specific flight and airport exemptions, and Step 0's
/// purge of previously controlled flights.</para>
/// </summary>
internal static class GsModel
{
    public sealed record Flight(string Key, DateTime Eta, DateTime? Etd, DateTime? Ctd, DateTime? OrigArr,
                                bool Airborne, string? DepCenter, string? DepArpt)
    {
        public string? Afix { get; init; }
        public string? Carrier { get; init; }
        public string? AcCat { get; init; }

        /// <summary>The CTA of an existing EDCT: the EDCT plus the en route time.</summary>
        public DateTime? PrevCta => Ctd is { } c && Etd is { } d && Eta > d ? c + (Eta - d) : null;
    }

    public sealed record Statement(DateTime Start, DateTime End);

    public sealed record Params(IReadOnlyList<Statement> Statements, DateTime Now, int PlusMin,
                                IReadOnlySet<string>? Facilities, ProgramFilter? Include = null);

    public const string ExActive = "active", ExDeparting = "departing", ExScope = "scope", ExSchedule = "sched";

    public sealed record Assigned(string Key, bool Included, string? Exempt, DateTime Eta, DateTime? Etd,
                                  DateTime Cta, DateTime? NewEtd, int DelayMin);

    public sealed record Result(List<Assigned> Flights, int Included, int Affected, int TotalDelayMin,
                                int MaxDelayMin, int MinDelayMin, double AvgDelayMin, Dictionary<string, int> Exempt);

    /// <summary>Why a flight a statement covers is exempt from it, or null.</summary>
    public static string? ExemptReason(Flight f, Statement s, Params p)
    {
        var t = f.Ctd ?? f.Etd;
        if (t is { } d && d < p.Now.AddMinutes(p.PlusMin)) return f.Airborne ? ExActive : ExDeparting;
        if (f.Airborne) return ExActive;
        if (p.Facilities is { Count: > 0 } fac
            && !(f.DepCenter is not null && fac.Contains(f.DepCenter))
            && !(f.DepArpt is not null && fac.Contains(SwimServer.NasRoutes.Lid(f.DepArpt))))
            return ExScope;
        // Step aa: the CTA is the scheduled arrival of a controlled flight.
        if ((f.PrevCta ?? f.OrigArr) is { } o && o < s.Start && f.Eta >= s.Start) return ExSchedule;
        return null;
    }

    public static Result Run(IEnumerable<Flight> flights, Params p)
    {
        var stmts = p.Statements.OrderBy(s => s.End).ToList();
        var outp = new List<Assigned>();
        var exempt = new Dictionary<string, int>();
        foreach (var f in flights)
        {
            if (f.Etd is not { } etd) continue;
            if (p.Include is { } inc && !inc.Fits(f.Afix, f.AcCat, f.Carrier)) continue;
            DateTime? newEtd = null;
            string? why = null;
            var covered = false;
            foreach (var s in stmts)
            {
                if (etd < s.Start || etd > s.End) continue;
                covered = true;
                var r = ExemptReason(f, s, p);
                if (r is not null) { why ??= r; continue; }
                newEtd = s.End.AddMinutes(1);   // sorted by end, so the last one wins
            }
            if (!covered) continue;
            if (newEtd is { } ne)
            {
                var ete = f.Eta - etd;
                if (ete < TimeSpan.Zero) ete = TimeSpan.Zero;
                var delay = (int)Math.Round((ne - etd).TotalMinutes);
                outp.Add(new Assigned(f.Key, true, null, f.Eta, etd, ne + ete, ne, Math.Max(0, delay)));
            }
            else
            {
                exempt[why!] = exempt.GetValueOrDefault(why!) + 1;
                outp.Add(new Assigned(f.Key, true, why, f.Eta, etd, f.Eta, null, 0));
            }
        }
        var hit = outp.Where(a => a.Exempt is null).ToList();
        var delays = hit.Select(a => a.DelayMin).Where(d => d > 0).ToList();
        return new Result(outp, outp.Count, hit.Count, delays.Sum(), delays.Count > 0 ? delays.Max() : 0,
            delays.Count > 0 ? delays.Min() : 0, delays.Count > 0 ? Math.Round(delays.Average(), 1) : 0, exempt);
    }

    /// <summary>"1400-1500,1400-1530" (HHMM or ISO each side) into statements; null if malformed.</summary>
    public static List<Statement>? ParseStatements(string? v, DateTime now)
    {
        if (string.IsNullOrWhiteSpace(v)) return null;
        var outp = new List<Statement>();
        foreach (var part in v.Split(new[] { ',', ';' }, StringSplitOptions.RemoveEmptyEntries))
        {
            var ab = part.Split('-', 2);
            if (ab.Length != 2) return null;
            var a = GdpModel.ParseTime(ab[0], now); var b = GdpModel.ParseTime(ab[1], now);
            if (a is null || b is null) return null;
            var end = b.Value;
            while (end <= a.Value) end = end.AddDays(1);
            outp.Add(new Statement(a.Value, end));
        }
        return outp.Count is > 0 and <= 4 ? outp : null;
    }
}
