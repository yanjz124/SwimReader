using SwimServer;

/// <summary>
/// Airport demand against capacity, the FSM-style bar chart behind <c>/tfm/demand</c>.
///
/// <para><b>Demand is TFMS's own estimate</b>: a flight's ETA for arrivals, its ETD for
/// departures, binned into quarter hours and split by how firm it is. TFMS publishes those times
/// from the moment a flight is scheduled, hours before it files and long before SFDPS knows it
/// exists, which is what makes a forward-looking demand count possible at all.</para>
///
/// <para><b>The past is partial by construction.</b> The bridge drops a flight 30 minutes after
/// its last message, so a landed or departed flight stays countable for about half an hour. The
/// response says so (<c>pastRetainedMin</c>) rather than letting an empty bar an hour ago read as
/// a quiet hour.</para>
/// </summary>
internal static class DemandChart
{
    /// <summary>How firm one flight's demand is. Order is the stacking order, firmest first.</summary>
    public const string Done = "done", Active = "active", Proposed = "proposed", Scheduled = "scheduled";

    /// <summary>
    /// Category and the time to bin it at, or null to leave it out (cancelled, or no time).
    ///
    /// <para>The status words TFMS actually sends, measured over 10,298 live flights: PLANNED
    /// 4,434, ACTIVE 3,851, COMPLETED 830, CANCELED (one L) 7, and <b>none at all</b> on 1,176.
    /// There is no SCHEDULED or PROPOSED, so firmness has to come from elsewhere:</para>
    /// <list type="bullet">
    /// <item><b>done</b>: an arrival with a runway arrival time or COMPLETED; a departure with a
    /// runway departure time, ACTIVE or COMPLETED. Binned at the actual time where there is one.</item>
    /// <item><b>active</b>: an arrival that is airborne (ACTIVE, a runway departure time, or no
    /// status but a position: most status-less flights are HCS track messages that arrived
    /// before a status did). Binned at its ETA.</item>
    /// <item><b>proposed</b>: has a route of flight, i.e. a flight plan was received.</item>
    /// <item><b>scheduled</b>: no route of flight. About two thirds of PLANNED flights are
    /// airline schedule data with no plan behind them yet.</item>
    /// </list>
    /// </summary>
    public static (string Cat, DateTime T)? Classify(
        string? status, DateTime? eta, DateTime? etd, DateTime? rwyDep, DateTime? rwyArr,
        bool hasRoute, bool hasPosition, bool arrival)
    {
        var s = (status ?? "").Trim().ToUpperInvariant();
        if (s is "CANCELED" or "CANCELLED") return null;
        var airborne = s == "ACTIVE" || rwyDep.HasValue || (s.Length == 0 && hasPosition);
        var plan = hasRoute ? Proposed : Scheduled;
        if (arrival)
        {
            if (rwyArr.HasValue) return (Done, rwyArr.Value);
            if (s == "COMPLETED") return eta.HasValue ? (Done, eta.Value) : null;
            if (!eta.HasValue) return null;
            return (airborne ? Active : plan, eta.Value);
        }
        if (rwyDep.HasValue) return (Done, rwyDep.Value);
        if (!etd.HasValue) return null;
        if (airborne || s == "COMPLETED") return (Done, etd.Value);
        return (plan, etd.Value);
    }

    /// <summary>Start of the quarter hour (or <paramref name="binMin"/>) containing t.</summary>
    public static DateTime BinStart(DateTime t, int binMin)
    {
        var ticks = TimeSpan.FromMinutes(binMin).Ticks;
        return new DateTime(t.Ticks - t.Ticks % ticks, DateTimeKind.Utc);
    }
}

partial class TfmsBridge
{
    public sealed record DemandFlight(string? Callsign, string? Type, string? Other, DateTime T,
                                      string Cat, bool Arrival, string? Status);

    /// <summary>
    /// Every TFMS flight arriving at or departing <paramref name="lid"/> (any form: KATL or ATL)
    /// whose demand time falls in [from, to). LADD callsigns are masked as elsewhere.
    /// </summary>
    public List<DemandFlight> DemandFlights(string lid, DateTime from, DateTime to, bool reveal)
    {
        lid = NasRoutes.Lid(lid);
        var outp = new List<DemandFlight>();
        foreach (var f in _flights.Values)
        {
            var arr = f.ArrArpt is { Length: > 0 } a && NasRoutes.Lid(a) == lid;
            var dep = f.DepArpt is { Length: > 0 } d && NasRoutes.Lid(d) == lid;
            if (!arr && !dep) continue;
            var cs = LaddService.MaskCallsign(f.Callsign, null, reveal);
            foreach (var isArr in new[] { true, false })
            {
                if (isArr ? !arr : !dep) continue;
                var c = DemandChart.Classify(f.FlightStatus, f.Eta, f.Etd, f.RunwayDeparture, f.RunwayArrival,
                    !string.IsNullOrEmpty(f.RouteOfFlight), f.Latitude != 0 || f.Longitude != 0, isArr);
                if (c is null || c.Value.T < from || c.Value.T >= to) continue;
                outp.Add(new DemandFlight(cs, f.AircraftType, isArr ? f.DepArpt : f.ArrArpt,
                                          c.Value.T, c.Value.Cat, isArr, f.FlightStatus));
            }
        }
        return outp;
    }

    /// <summary>This airport's TFMS airport configuration (rates, runways, weather), by LID.</summary>
    public AirportConfig? AirportConfigFor(string lid)
    {
        lid = NasRoutes.Lid(lid);
        foreach (var c in _aptc.Values)
            if (NasRoutes.Lid(c.Airport) == lid) return c;
        return null;
    }
}
