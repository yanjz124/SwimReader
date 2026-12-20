using System.Globalization;
using System.Xml;

namespace SwimServer;

/// <summary>
/// The departure queue at one TFDM airport: who is taxiing to which runway and in what order,
/// who is still at the gate, and how long taxi-out is actually taking.
///
/// <para><b>The phase is derived from timestamps, not from TFDM's flight state.</b> The
/// <c>tfdmAtcFlightState</c> value we parse comes out as a timestamp on the live feed, so it
/// cannot say "taxiing". The movement-area entry and runway entry times can, and they are what
/// TFDM itself stamps when the flight crosses each line.</para>
///
/// <para><b>TFDM does not close out every flight.</b> At ATL a few thousand records sit there
/// with departure estimates hours old, still being updated. A flight that entered the movement
/// area more than <see cref="TaxiStaleMin"/> ago and never reached a runway is therefore dropped
/// rather than shown taxiing for the rest of the day, and a gate flight whose estimate is more
/// than <see cref="GatePastMin"/> behind is dropped the same way.</para>
///
/// <para>Measured taxi-out is runway entry minus movement-area entry: ramp exit to the runway, not
/// gate to runway. TFDM's own <c>taxiOutEst</c> is a gate-to-runway estimate, so the two are
/// reported side by side and never mixed.</para>
/// </summary>
internal static class DepartureQueue
{
    public const string Gate = "gate", Taxi = "taxi", Departed = "departed";
    public const int TaxiStaleMin = 60;      // movement-area entry older than this, no runway: dropped
    public const int GatePastMin = 30;       // gate flight whose estimate is this far behind: dropped
    public const int MaxMeasuredTaxiMin = 90;

    public sealed record Entry(
        string Phase, string? Callsign, string? Dest, string? Runway, string? Fix, string? Spot,
        int? Seq, DateTime? MoveArea, DateTime? RunwayEntry, DateTime? EstDep, DateTime? OffBlock,
        DateTime? Clearance, double? DelayMin, double? TfdmTaxiOutMin, double? TfdmElapsedMin,
        string? Apreq, string? Tmi, DateTime LastSeen,
        // TTP surface-metering terms (TFDM User Guide 5.1.1); null where TFDM did not send them.
        // TMAT and TOBT exist only for flights in a surface metering program.
        DateTime? Eobt = null, DateTime? Tobt = null, DateTime? Tmat = null,
        double? QueueWaitMin = null, double? MeteringHoldMin = null);

    public static DateTime? Time(string? s) =>
        DateTime.TryParse(s, CultureInfo.InvariantCulture,
            DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var t) ? t : null;

    /// <summary>An ISO-8601 duration (PT13M, PT1H2M30S) in minutes, or null.</summary>
    public static double? Minutes(string? s)
    {
        if (string.IsNullOrWhiteSpace(s)) return null;
        try { return XmlConvert.ToTimeSpan(s.Trim()).TotalMinutes; }
        catch (FormatException) { return null; }
    }

    /// <summary>Initial true bearing from point 1 to point 2, 0-360.</summary>
    public static double Bearing(double lat1, double lon1, double lat2, double lon2)
    {
        static double R(double d) => d * Math.PI / 180;
        var y = Math.Sin(R(lon2 - lon1)) * Math.Cos(R(lat2));
        var x = Math.Cos(R(lat1)) * Math.Sin(R(lat2)) - Math.Sin(R(lat1)) * Math.Cos(R(lat2)) * Math.Cos(R(lon2 - lon1));
        return (Math.Atan2(y, x) * 180 / Math.PI + 360) % 360;
    }

    static int? Seq(string? s) => int.TryParse(s, NumberStyles.Integer, CultureInfo.InvariantCulture, out var n) ? n : null;

    /// <summary>True when the record is a departure from <paramref name="airport"/>. An unknown
    /// origin counts when the record carries departure-side times and no arrival spot.</summary>
    public static bool IsDeparture(TfdmFlight f, string airport)
    {
        if (!string.IsNullOrEmpty(f.Origin))
            return NasRoutes.Lid(f.Origin) == NasRoutes.Lid(airport);
        return f.ArrivalSpot == null
            && (f.MoveAreaEntryTime != null || f.OffBlockTime != null || f.EstDepartureTime != null);
    }

    /// <summary>The flight's phase at <paramref name="now"/>, or null when it does not belong on
    /// the queue (an arrival, stale, departed longer ago than <paramref name="departedWindowMin"/>,
    /// or at the gate further ahead than <paramref name="gateAheadMin"/>).</summary>
    public static Entry? Classify(TfdmFlight f, DateTime now, int departedWindowMin = 120, int gateAheadMin = 120)
    {
        if (!IsDeparture(f, f.Airport)) return null;
        var mae = Time(f.MoveAreaEntryTime);
        var rwyEntry = Time(f.RunwayActualEntry);
        var est = Time(f.EstDepartureTime);
        var obt = Time(f.OffBlockTime);

        string phase;
        if (rwyEntry is { } re)
        {
            if (re > now.AddMinutes(1) || now - re > TimeSpan.FromMinutes(departedWindowMin)) return null;
            phase = Departed;
        }
        else if (mae is { } m)
        {
            if (m > now.AddMinutes(1) || now - m > TimeSpan.FromMinutes(TaxiStaleMin)) return null;
            phase = Taxi;
        }
        else
        {
            var refT = est ?? obt;
            if (refT is not { } r) return null;
            if (r < now.AddMinutes(-GatePastMin) || r > now.AddMinutes(gateAheadMin)) return null;
            phase = Gate;
        }

        return new Entry(phase, f.Callsign, f.Dest,
            f.RunwayActual ?? f.RunwayPredicted ?? f.RunwayAssigned,
            f.DepartureFix, f.ActualSpot ?? f.PredictedSpot, Seq(f.DepSeq),
            mae, rwyEntry, est, obt, Time(f.ClearanceDeliveryTime),
            Minutes(f.DelayActual ?? f.DelayCurrent ?? f.DelayPredicted),
            Minutes(f.TaxiOutEst), Minutes(f.ElapsedTaxi), f.ApreqReleaseTime, f.TmiType, f.LastSeen,
            Time(f.Eobt), Time(f.Tobt), Time(f.Tmat), Minutes(f.QueueWait), Minutes(f.MeteringHold));
    }

    /// <summary>Classify every record and keep one per callsign. TFDM can hold one flight under
    /// two <c>tfdmId</c>s; the most recently updated record wins.</summary>
    public static List<Entry> Build(IEnumerable<TfdmFlight> flights, DateTime now,
        int departedWindowMin = 120, int gateAheadMin = 120)
    {
        var byCs = new Dictionary<string, Entry>(StringComparer.OrdinalIgnoreCase);
        var noCs = new List<Entry>();
        foreach (var f in flights)
        {
            var e = Classify(f, now, departedWindowMin, gateAheadMin);
            if (e == null) continue;
            if (string.IsNullOrEmpty(e.Callsign)) { noCs.Add(e); continue; }
            if (!byCs.TryGetValue(e.Callsign, out var prev) || e.LastSeen > prev.LastSeen)
                byCs[e.Callsign] = e;
        }
        return byCs.Values.Concat(noCs).ToList();
    }

    /// <summary>A runway's taxi queue in departure order: TFDM's sequence number first, then the
    /// departure estimate, then who entered the movement area first.</summary>
    public static List<Entry> Order(IEnumerable<Entry> taxi) =>
        taxi.OrderBy(e => e.Seq ?? int.MaxValue)
            .ThenBy(e => e.EstDep ?? DateTime.MaxValue)
            .ThenBy(e => e.MoveArea ?? DateTime.MaxValue)
            .ThenBy(e => e.Callsign, StringComparer.Ordinal)
            .ToList();

    /// <summary>Measured ramp-to-runway minutes, or null when either time is missing or the
    /// result is not plausible (negative, or past <see cref="MaxMeasuredTaxiMin"/>).</summary>
    public static double? MeasuredTaxi(Entry e)
    {
        if (e.MoveArea is not { } m || e.RunwayEntry is not { } r) return null;
        var min = (r - m).TotalMinutes;
        return min < 0 || min > MaxMeasuredTaxiMin ? null : min;
    }

    /// <summary>Minutes the flight entered the movement area after (+) or before (-) its TMAT, or
    /// null when it has no TMAT or has not entered yet. The compliance window itself is a local
    /// adaptation parameter that the feed does not carry, so the board shows the number.</summary>
    public static double? TmatDelta(Entry e) =>
        e.Tmat is { } t && e.MoveArea is { } m ? (m - t).TotalMinutes : null;

    /// <summary>TFDM's predicted runway schedule binned: flights not yet airborne with an
    /// estimated takeoff (ETOT) in each <paramref name="binMin"/>-minute bin from now, per runway.
    /// This is TFDM's own prediction; it is what a recommended surface metering program is
    /// computed from.</summary>
    public static List<(DateTime T, Dictionary<string, int> ByRunway)> Schedule(
        IEnumerable<Entry> entries, DateTime now, int aheadMin, int binMin = 15)
    {
        var start = new DateTime(now.Ticks - now.Ticks % TimeSpan.FromMinutes(binMin).Ticks, DateTimeKind.Utc);
        var bins = new List<(DateTime, Dictionary<string, int>)>();
        for (var t = start; t < now.AddMinutes(aheadMin); t = t.AddMinutes(binMin))
            bins.Add((t, new Dictionary<string, int>(StringComparer.Ordinal)));
        foreach (var e in entries)
        {
            if (e.Phase == Departed || e.EstDep is not { } est || est < start) continue;
            var i = (int)((est - start).TotalMinutes / binMin);
            if (i < 0 || i >= bins.Count) continue;
            var r = e.Runway ?? "";
            var d = bins[i].Item2;
            d[r] = d.TryGetValue(r, out var c) ? c + 1 : 1;
        }
        return bins;
    }

    public static double? Median(IReadOnlyList<double> xs)
    {
        if (xs.Count == 0) return null;
        var s = xs.OrderBy(x => x).ToArray();
        return s.Length % 2 == 1 ? s[s.Length / 2] : (s[s.Length / 2 - 1] + s[s.Length / 2]) / 2;
    }
}
