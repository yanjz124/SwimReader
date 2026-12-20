using SwimServer;

/// <summary>
/// The departure side of TBFM at one airport, laid out like the IDST's Flights to Work pane
/// (TBFM System Reference Manual TI 6480.10G, 4.6): an <b>Unscheduled Flights</b> list (flights
/// TBFM is scheduling across a meter point that have no scheduled departure time yet) and a
/// <b>Scheduled Flights</b> table (Status, ACID, Destination, Aircraft Type, Scheduled Departure
/// Time, CSP, STA to the CSP). A flight leaves the pane once it has departed; here it moves to a
/// recent-departures list checked against its release time.
///
/// <para><b>What the feed can and cannot say.</b> TBFM MIS carries the result of a negotiation,
/// not the negotiation: <c>flt/std</c> (scheduled departure, the release time) and the meter
/// point's STA. So the only status shown is SCHD; SENT, ACK and SWAP happen between IDST and TGUI
/// and are not published. Approval mode (Automatic / Semi Automatic / Call For Release, the
/// manual's blue / white / violet) is set per super stream class at the ARTCC and is not in the
/// feed either.</para>
///
/// <para><b>Departure window.</b> The manual's Notification Center alerts on a departure "outside
/// a departure conformance window" without giving one. The default here is 2 minutes early to 1
/// minute late, the TMA Departure Window named in the FAA's de-icing CDM brief (which proposes 5
/// early / 1 late during de-icing); both ends are query parameters.</para>
/// </summary>
internal static class TbfmDepartures
{
    public const double DefaultEarlyMin = 2, DefaultLateMin = 1;

    /// <summary>One flight, merged over every center's record of it.</summary>
    public sealed record Flight(string Acid, string? Dest, string? Type, DateTime? Etd, DateTime? Sdt,
        string? Csp, DateTime? CspSta, string? Center, string? Fps, DateTime? Atd);

    public sealed record Board(List<Flight> Unscheduled, List<Flight> Scheduled,
        List<(Flight F, double? OffMin, string Conformance)> Departed);

    /// <summary>"in", "early", "late", or "none" (departed with no release time).</summary>
    public static (double? OffMin, string Conformance) Conform(Flight f, double early, double late)
    {
        if (f.Atd is not { } atd || f.Sdt is not { } sdt) return (null, "none");
        // Whole minutes, as release times are given.
        var off = (Trunc(atd) - Trunc(sdt)).TotalMinutes;
        return (off, off < -early ? "early" : off > late ? "late" : "in");
    }

    static DateTime Trunc(DateTime t) => new(t.Ticks - t.Ticks % TimeSpan.TicksPerMinute, t.Kind);

    public static bool Departed(Flight f) =>
        f.Atd != null || string.Equals(f.Fps, "DEPARTED", StringComparison.OrdinalIgnoreCase);

    /// <summary>Sort the flights into the three lists. Unscheduled flights show once their ETD is
    /// within <paramref name="aheadMin"/> (the manual's adapted display window) and are dropped
    /// once it is more than <paramref name="staleMin"/> past; scheduled flights stay until they
    /// depart or their release time is <paramref name="staleMin"/> past; departures are kept for
    /// <paramref name="backMin"/>.</summary>
    public static Board Build(IEnumerable<Flight> flights, DateTime now, int aheadMin, int backMin,
        double early = DefaultEarlyMin, double late = DefaultLateMin, int staleMin = 30)
    {
        var uns = new List<Flight>();
        var sch = new List<Flight>();
        var dep = new List<(Flight, double?, string)>();
        foreach (var f in flights)
        {
            if (Departed(f))
            {
                var t = f.Atd ?? f.Sdt ?? f.Etd;
                if (t is { } tt && now - tt <= TimeSpan.FromMinutes(backMin) && tt <= now.AddMinutes(5))
                {
                    var (off, c) = Conform(f, early, late);
                    dep.Add((f, off, c));
                }
                continue;
            }
            if (f.Sdt is { } s)
            {
                if (s >= now.AddMinutes(-staleMin)) sch.Add(f);
                continue;
            }
            if (f.Etd is { } e && e <= now.AddMinutes(aheadMin) && e >= now.AddMinutes(-staleMin)) uns.Add(f);
        }
        return new Board(
            uns.OrderBy(f => f.Etd).ThenBy(f => f.Acid, StringComparer.Ordinal).ToList(),
            sch.OrderBy(f => f.Sdt).ThenBy(f => f.Acid, StringComparer.Ordinal).ToList(),
            dep.OrderByDescending(d => d.Item1.Atd ?? d.Item1.Sdt).ToList());
    }

    /// <summary>Merge one flight's records (one per center scheduling it). The release time and
    /// its CSP come from the record that carries <c>std</c>; any record fills the rest.</summary>
    public static Flight Merge(string acid, IReadOnlyList<Flight> recs)
    {
        var withSdt = recs.Where(r => r.Sdt != null).OrderByDescending(r => r.Sdt).FirstOrDefault();
        T? First<T>(Func<Flight, T?> g) where T : class => recs.Select(g).FirstOrDefault(v => v != null);
        DateTime? FirstT(Func<Flight, DateTime?> g) => recs.Select(g).FirstOrDefault(v => v != null);
        // The first constraint the flight meets is the CSP: the earliest STA among its records.
        var csp = withSdt ?? recs.Where(r => r.CspSta != null).OrderBy(r => r.CspSta).FirstOrDefault();
        return new Flight(acid, First(r => r.Dest), First(r => r.Type), FirstT(r => r.Etd), withSdt?.Sdt,
            csp?.Csp, csp?.CspSta, csp?.Center,
            recs.Any(r => string.Equals(r.Fps, "DEPARTED", StringComparison.OrdinalIgnoreCase)) ? "DEPARTED" : First(r => r.Fps),
            FirstT(r => r.Atd));
    }
}

partial class TbfmBridge
{
    /// <summary>The flights TBFM holds that depart <paramref name="airport"/>, one per callsign,
    /// merged over every center scheduling them. Read-only over the live state; LADD flights and
    /// landed tracks are left out. <paramref name="atd"/> supplies an actual departure time from
    /// another feed (TFMS) when TBFM has none.</summary>
    public List<TbfmDepartures.Flight> DeparturesFrom(string airport, Func<string, string, DateTime?>? atd = null)
    {
        var apt = Short(airport);
        var byAcid = new Dictionary<string, List<TbfmDepartures.Flight>>(StringComparer.OrdinalIgnoreCase);
        foreach (var f in _flights.Values)
        {
            if (f.Departure is null || Short(f.Departure) != apt) continue;
            if (LaddService.IsBlocked(f.Aid, null)) continue;
            if (f.Flt.TryGetValue("acs", out var acs) && acs == "LANDED") continue;
            string? Get(string k) => f.Flt.TryGetValue(k, out var v) && !string.IsNullOrWhiteSpace(v) ? v.Trim() : null;
            var typ = Get("typ");
            if (typ != null) typ = typ.Split('/').FirstOrDefault(p => p.Length > 1) ?? typ;
            var rec = new TbfmDepartures.Flight(f.Aid, f.Arrival, typ,
                ParseTime(Get("etd")), ParseTime(Get("std")),
                ScheduledPoint(f), f.StaMeterFix, CenterOf(f.Source), Get("fps"), null);
            if (!byAcid.TryGetValue(f.Aid, out var l)) byAcid[f.Aid] = l = new();
            l.Add(rec);
        }
        var list = new List<TbfmDepartures.Flight>(byAcid.Count);
        foreach (var (acid, recs) in byAcid)
        {
            var m = TbfmDepartures.Merge(acid, recs);
            if (m.Atd is null && atd?.Invoke(acid, apt) is { } t) m = m with { Atd = t };
            list.Add(m);
        }
        return list;

        static string Short(string a)
        {
            a = a.Trim().ToUpperInvariant();
            return a.Length == 4 && a[0] == 'K' ? a[1..] : a;
        }
    }
}
