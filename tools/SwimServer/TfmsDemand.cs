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

    // ── FSM bar-graph status ────────────────────────────────────────────────
    // The colors FSM's Status tab uses (from real FSM bar graphs): Arrived black, Flight Active
    // red, EDCT Issued brown, Departing bright green, Past Dept Time dark green, Irregular yellow.
    public const string StArrived = "arrived", StActive = "active", StEdct = "edct",
        StDeparting = "departing", StPastDep = "pastdep", StIrregular = "irregular";

    /// <summary>
    /// FSM's status for one flight on the arrival or departure graph.
    /// <list type="bullet">
    /// <item><b>arrived</b>: a runway arrival time, or COMPLETED.</item>
    /// <item><b>active</b>: airborne (departed and not yet landed).</item>
    /// <item><b>irregular</b>: TFMS flags a diversion. FSM's Irregular also covers other cases
    /// (time-outs, data anomalies) that SWIM does not publish.</item>
    /// <item><b>edct</b>: not departed, and SFDPS carries a controlled departure time.</item>
    /// <item><b>pastdep</b>: not departed, no EDCT, and its departure estimate is already behind
    /// <paramref name="now"/>: a late flight still sitting at its origin.</item>
    /// <item><b>departing</b>: everything else, i.e. a proposed flight not yet due out.</item>
    /// </list>
    /// </summary>
    public static string FsmStatus(string? status, bool airborne, DateTime? rwyArr, bool diverted,
                                   DateTime? edct, DateTime? etd, DateTime now)
    {
        var s = (status ?? "").Trim().ToUpperInvariant();
        if (rwyArr.HasValue || s == "COMPLETED") return StArrived;
        if (airborne) return StActive;
        if (diverted) return StIrregular;
        if (edct.HasValue) return StEdct;
        if (etd.HasValue && etd.Value < now) return StPastDep;
        return StDeparting;
    }

    /// <summary>
    /// FSM's ETD prefix (ADL spec v14.1 item 7), as far as the feeds show it, and whether it came
    /// from TFMS's own type attribute (<c>fed</c>) or was worked out here. Derived: A has a runway
    /// departure time; E is airborne without one (TFMS modeled the OFF time backwards); P has a
    /// filed route; S otherwise (schedule data only). L and T need CDM messages, N an early intent
    /// and R a reroute: none is visible here, so a flight in any of those states reads P or S.
    /// The feed's values, seen live 2026-12-22, are ACTUAL, PROPOSED, SCHEDULED, ESTIMATED and
    /// METERED (a TBFM release time, the ADL's M). ESTIMATED is the ADL's E, which is an airborne
    /// flight only, so on the ground it falls back to the derived letter.
    /// </summary>
    public static (string Pre, bool Fed) EtdPrefix(string? etdType, DateTime? rwyDep, bool airborne, bool hasRoute)
    {
        switch ((etdType ?? "").Trim().ToUpperInvariant())
        {
            case "ACTUAL": return ("A", true);
            case "PROPOSED": return ("P", true);
            case "SCHEDULED": return ("S", true);
            case "METERED": return ("M", true);
            case "ESTIMATED" when airborne: return ("E", true);
        }
        if (rwyDep.HasValue) return ("A", false);
        if (airborne) return ("E", false);
        return (hasRoute ? "P" : "S", false);
    }

    /// <summary>
    /// FSM's ETA prefix (ADL item 10): A landed, E airborne, C controlled on the ground (an EDCT),
    /// else E. L (airline arrival estimate) needs CDM data and is not produced. Only ACTUAL is
    /// mapped from TFMS's attribute: its other live values (ESTIMATED, SCHEDULED) say nothing the
    /// flight's own state does not, and would hide the C of a controlled flight.
    /// </summary>
    public static (string Pre, bool Fed) EtaPrefix(string? etaType, string? status, DateTime? rwyArr,
                                                  bool departed, bool controlled)
    {
        if (string.Equals((etaType ?? "").Trim(), "ACTUAL", StringComparison.OrdinalIgnoreCase)) return ("A", true);
        if (rwyArr.HasValue || string.Equals((status ?? "").Trim(), "COMPLETED", StringComparison.OrdinalIgnoreCase))
            return ("A", false);
        if (departed) return ("E", false);
        return (controlled ? "C" : "E", false);
    }

    /// <summary>
    /// ADL user category letter (C air carrier, F freight, G general aviation, M military,
    /// T air taxi, O other) from TFMS's <c>userCategory</c>, falling back to the callsign's
    /// shape: an operator callsign (three letters and a digit) reads as C, an N-number as G.
    /// </summary>
    public static string UserCategory(string? tfms, string? callsign)
    {
        var u = (tfms ?? "").Trim().ToUpperInvariant();
        if (u.Length > 0)
        {
            if (u.Contains("FREIGHT") || u.Contains("CARGO")) return "F";
            if (u.Contains("MIL")) return "M";
            if (u.Contains("TAXI")) return "T";
            if (u.Contains("GENERAL") || u == "GA" || u == "G") return "G";
            if (u.Contains("CARRIER") || u.Contains("COMMERCIAL") || u == "C") return "C";
            if (u is "F" or "M" or "T" or "O") return u;
        }
        var cs = (callsign ?? "").Trim().ToUpperInvariant();
        if (cs.Length >= 2 && cs[0] == 'N' && char.IsDigit(cs[1])) return "G";
        if (cs.Length >= 4 && char.IsLetter(cs[0]) && char.IsLetter(cs[1]) && char.IsLetter(cs[2]) && char.IsDigit(cs[3]))
            return "C";
        return "O";
    }

    /// <summary>ADL aircraft category: J jet, T turboprop, P piston/prop, or null if unknown.</summary>
    public static string? AircraftCategory(string? engine, string? category)
    {
        foreach (var v in new[] { engine, category })
        {
            var e = (v ?? "").Trim().ToUpperInvariant();
            if (e.Length == 0) continue;
            if (e.StartsWith("JET") || e == "J") return "J";
            if (e.StartsWith("TURBO") || e == "T") return "T";
            if (e.StartsWith("PISTON") || e.StartsWith("PROP") || e == "P") return "P";
        }
        return null;
    }

    /// <summary>
    /// The ADL's DVREC letter (spec v14.1 item 61) for TFMS's diversion indicator, or null: A when
    /// the destination was changed while the flight was active, G while it was still proposed. The
    /// live values are <c>NO_DIVERSION</c>, <c>AIRBORN_NOCTL</c> and <c>GROUND_NOCTL</c>; reading
    /// the first word as that letter is ours (no document lists them), and fits the flights seen
    /// carrying them. NOCTL looks like "not controlled" and is not interpreted.
    /// </summary>
    public static string? Dvrec(string? indicator)
    {
        var d = (indicator ?? "").Trim().ToUpperInvariant();
        return d.StartsWith("AIRBORN") ? "A" : d.StartsWith("GROUND") ? "G" : null;
    }

    /// <summary>The indicator in words for a status page, or null when there is no diversion.</summary>
    public static string? DiversionText(string? indicator) => Dvrec(indicator) switch
    {
        "A" => "destination changed in flight",
        "G" => "destination changed before departure",
        _ => IsDiverted(indicator) ? indicator!.Trim() : null,
    };

    /// <summary>TFMS's diversion indicator says a diversion. Its negative is <c>NO_DIVERSION</c>,
    /// so anything blank or starting with NO is not one.</summary>
    public static bool IsDiverted(string? indicator)
    {
        var d = (indicator ?? "").Trim().ToUpperInvariant();
        return d.Length > 0 && !d.StartsWith("NO") && d != "FALSE";
    }

    /// <summary>The carrier code: TFMS's airline if it sent one, else an operator callsign's
    /// three-letter prefix, else null (a GA tail has no carrier).</summary>
    public static string? Carrier(string? airline, string? callsign)
    {
        if (!string.IsNullOrWhiteSpace(airline)) return airline.Trim().ToUpperInvariant();
        var cs = (callsign ?? "").Trim().ToUpperInvariant();
        if (cs.Length >= 4 && char.IsLetter(cs[0]) && char.IsLetter(cs[1]) && char.IsLetter(cs[2]) && char.IsDigit(cs[3]))
            return cs[..3];
        return null;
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
                                      string Cat, bool Arrival, string? Status)
    {
        /// <summary>The raw callsign, for joining to SFDPS. Never sent to a client (LADD).</summary>
        public string? RawCallsign { get; init; }
        public string? DepArpt { get; init; }
        public string? ArrArpt { get; init; }
        public string? Carrier { get; init; }
        public string UserCat { get; init; } = "O";
        public string? AcCat { get; init; }
        public string? Afix { get; init; }
        public string? Dfix { get; init; }
        /// <summary>First center on the predicted route (the departure center).</summary>
        public string? DepCenter { get; init; }
        /// <summary>Last center on the predicted route (the arrival center).</summary>
        public string? ArrCenter { get; init; }
        public DateTime? Eta { get; init; }
        public DateTime? Etd { get; init; }
        public DateTime? OrigArr { get; init; }
        /// <summary>TFMS original departure: the departure before any control moved it.</summary>
        public DateTime? OrigDep { get; init; }
        public DateTime? RwyArr { get; init; }
        public bool Airborne { get; init; }
        public bool Diverted { get; init; }
        public DateTime? RwyDep { get; init; }
        public bool HasRoute { get; init; }
        public string? EtdType { get; init; }
        public string? EtaType { get; init; }
    }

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
            foreach (var isArr in new[] { true, false })
            {
                if (isArr ? !arr : !dep) continue;
                var c = DemandChart.Classify(f.FlightStatus, f.Eta, f.Etd, f.RunwayDeparture, f.RunwayArrival,
                    !string.IsNullOrEmpty(f.RouteOfFlight), f.Latitude != 0 || f.Longitude != 0, isArr);
                if (c is null || c.Value.T < from || c.Value.T >= to) continue;
                outp.Add(ToDemand(f, isArr, c.Value.T, c.Value.Cat, reveal));
            }
        }
        foreach (var p in _parked.Values)
        {
            foreach (var isArr in new[] { true, false })
            {
                if (NasRoutes.Lid(isArr ? p.Arr : p.Dep) != lid || _flights.ContainsKey(p.Ref)) continue;
                var c = DemandChart.Classify("PLANNED", p.Eta, p.Etd, null, null, p.Route is not null, false, isArr);
                if (c is null || c.Value.T < from || c.Value.T >= to) continue;
                outp.Add(ToDemand(p.ToFlight(), isArr, c.Value.T, c.Value.Cat, reveal));
            }
        }
        return outp;
    }

    /// <summary>One TFMS flight as a demand row: an arrival or departure at time t.</summary>
    static DemandFlight ToDemand(TfmsFlight f, bool isArr, DateTime t, string cat, bool reveal)
    {
        var st = (f.FlightStatus ?? "").Trim().ToUpperInvariant();
        var centers = f.Centers;
        string? firstCtr = centers is { Count: > 0 } ? centers[0].Name : f.ParkedCenters?.First;
        string? lastCtr = centers is { Count: > 0 } ? centers[^1].Name : f.ParkedCenters?.Last;
        return new DemandFlight(LaddService.MaskCallsign(f.Callsign, null, reveal), f.AircraftType,
                                isArr ? f.DepArpt : f.ArrArpt, t, cat, isArr, f.FlightStatus)
        {
            RawCallsign = f.Callsign,
            DepArpt = f.DepArpt,
            ArrArpt = f.ArrArpt,
            Carrier = DemandChart.Carrier(f.Airline, f.Callsign),
            UserCat = DemandChart.UserCategory(f.UserCategory, f.Callsign),
            AcCat = DemandChart.AircraftCategory(f.AircraftEngineClass, f.AircraftCategory),
            Afix = NullIfBlank(f.ArrivalFix) ?? NullIfBlank(f.StarTransitionFix),
            Dfix = NullIfBlank(f.DepartureFix) ?? NullIfBlank(f.DpTransitionFix),
            DepCenter = firstCtr,
            ArrCenter = lastCtr,
            Eta = f.Eta,
            Etd = f.Etd,
            OrigArr = f.OriginalArrival,
            OrigDep = f.OriginalDeparture,
            RwyArr = f.RunwayArrival,
            Airborne = !f.RunwayArrival.HasValue && st != "COMPLETED"
                       && (st == "ACTIVE" || f.RunwayDeparture.HasValue
                           || (st.Length == 0 && (f.Latitude != 0 || f.Longitude != 0))),
            Diverted = DemandChart.IsDiverted(f.DiversionIndicator),
            RwyDep = f.RunwayDeparture,
            HasRoute = !string.IsNullOrEmpty(f.RouteOfFlight),
            EtdType = f.EtdType,
            EtaType = f.EtaType,
        };
    }

    /// <summary>LIDs of the airports whose TFMS configuration carries an arrival or departure
    /// rate (0 is "not set").</summary>
    public IEnumerable<string> RatedAirports() =>
        _aptc.Values.Where(c => c.ArrRate is > 0 || c.DepRate is > 0).Select(c => NasRoutes.Lid(c.Airport));

    static string? NullIfBlank(string? v) => string.IsNullOrWhiteSpace(v) ? null : v.Trim();

    /// <summary>This airport's TFMS airport configuration (rates, runways, weather), by LID.</summary>
    public AirportConfig? AirportConfigFor(string lid)
    {
        lid = NasRoutes.Lid(lid);
        foreach (var c in _aptc.Values)
            if (NasRoutes.Lid(c.Airport) == lid) return c;
        return null;
    }
}
