namespace SwimServer.Tests;

/// <summary>
/// The departure queue's phase rules. Every one of these renders as a plausible queue when wrong:
/// a flight TFDM never closed out shown taxiing all afternoon, an arrival listed as a departure,
/// or one airplane twice. Nothing throws, so these are the only check that can see it.
/// </summary>
public class DepartureQueueTests
{
    static readonly DateTime Now = new(2026, 12, 15, 18, 0, 0, DateTimeKind.Utc);
    static string Iso(DateTime t) => t.ToString("yyyy-MM-ddTHH:mm:ss.fffZ");

    static TfdmFlight F(string cs, string? mae = null, string? rwyEntry = null, string? est = null,
        string origin = "KATL", string? seq = null, string? fix = null, string rwy = "26L",
        DateTime? seen = null)
    {
        return new TfdmFlight
        {
            Airport = "KATL",
            TfdmId = cs + (seen?.Ticks ?? 0),
            Callsign = cs,
            Origin = origin,
            Dest = "KDFW",
            MoveAreaEntryTime = mae,
            RunwayActualEntry = rwyEntry,
            EstDepartureTime = est,
            RunwayPredicted = rwy,
            DepSeq = seq,
            DepartureFix = fix,
            LastSeen = seen ?? Now,
        };
    }

    [Fact]
    public void PhaseComesFromTimestamps()
    {
        Assert.Equal(DepartureQueue.Taxi, DepartureQueue.Classify(F("A", mae: Iso(Now.AddMinutes(-8))), Now)!.Phase);
        Assert.Equal(DepartureQueue.Departed,
            DepartureQueue.Classify(F("B", mae: Iso(Now.AddMinutes(-20)), rwyEntry: Iso(Now.AddMinutes(-12))), Now)!.Phase);
        Assert.Equal(DepartureQueue.Gate, DepartureQueue.Classify(F("C", est: Iso(Now.AddMinutes(25))), Now)!.Phase);
    }

    /// <summary>TFDM keeps updating flights it never closed out; they must not sit in the queue.</summary>
    [Fact]
    public void StaleRecordsAreDropped()
    {
        Assert.Null(DepartureQueue.Classify(F("A", mae: Iso(Now.AddMinutes(-(DepartureQueue.TaxiStaleMin + 5)))), Now));
        Assert.Null(DepartureQueue.Classify(F("B", est: Iso(Now.AddMinutes(-(DepartureQueue.GatePastMin + 5)))), Now));
        Assert.Null(DepartureQueue.Classify(F("C", rwyEntry: Iso(Now.AddMinutes(-200))), Now, departedWindowMin: 120));
        Assert.Null(DepartureQueue.Classify(F("D", est: Iso(Now.AddMinutes(200))), Now, gateAheadMin: 120));
    }

    [Fact]
    public void ArrivalsAreNotDepartures()
    {
        Assert.Null(DepartureQueue.Classify(F("A", mae: Iso(Now.AddMinutes(-5)), origin: "KDFW"), Now));
        // TFDM keys by ICAO; a LID origin is the same field.
        Assert.NotNull(DepartureQueue.Classify(F("B", mae: Iso(Now.AddMinutes(-5)), origin: "ATL"), Now));
    }

    /// <summary>One flight under two tfdmIds is one row: the most recently updated record.</summary>
    [Fact]
    public void OneRowPerCallsign()
    {
        var list = DepartureQueue.Build(new[]
        {
            F("DAL186", est: Iso(Now.AddMinutes(20)), seen: Now.AddMinutes(-10)),
            F("DAL186", mae: Iso(Now.AddMinutes(-3)), seen: Now.AddMinutes(-1)),
        }, Now);
        var e = Assert.Single(list);
        Assert.Equal(DepartureQueue.Taxi, e.Phase);
    }

    [Fact]
    public void QueueOrderIsSequenceThenEstimate()
    {
        var es = DepartureQueue.Build(new[]
        {
            F("C", mae: Iso(Now.AddMinutes(-9)), est: Iso(Now.AddMinutes(2))),
            F("B", mae: Iso(Now.AddMinutes(-2)), seq: "2"),
            F("A", mae: Iso(Now.AddMinutes(-1)), seq: "1"),
            F("D", mae: Iso(Now.AddMinutes(-9)), est: Iso(Now.AddMinutes(1))),
        }, Now);
        Assert.Equal(new[] { "A", "B", "D", "C" }, DepartureQueue.Order(es).Select(e => e.Callsign));
    }

    [Fact]
    public void MeasuredTaxiIsRampToRunwayAndBounded()
    {
        var ok = DepartureQueue.Classify(F("A", mae: Iso(Now.AddMinutes(-20)), rwyEntry: Iso(Now.AddMinutes(-14))), Now)!;
        Assert.Equal(6, DepartureQueue.MeasuredTaxi(ok)!.Value, 3);
        var silly = DepartureQueue.Classify(F("B", mae: Iso(Now.AddMinutes(-115)), rwyEntry: Iso(Now.AddMinutes(-5))), Now)!;
        Assert.Null(DepartureQueue.MeasuredTaxi(silly));
    }

    [Fact]
    public void IsoDurations()
    {
        Assert.Equal(13, DepartureQueue.Minutes("PT13M"));
        Assert.Equal(62.5, DepartureQueue.Minutes("PT1H2M30S"));
        Assert.Equal(0, DepartureQueue.Minutes("PT0S"));
        Assert.Null(DepartureQueue.Minutes("13 min"));
        Assert.Null(DepartureQueue.Minutes(null));
    }

    [Fact]
    public void Median()
    {
        Assert.Null(DepartureQueue.Median(Array.Empty<double>()));
        Assert.Equal(4, DepartureQueue.Median(new double[] { 9, 1, 4 }));
        Assert.Equal(5, DepartureQueue.Median(new double[] { 9, 1, 4, 6 }));
    }

    [Fact]
    public void BearingIsTrueAndClockwiseFromNorth()
    {
        // The taxi sequencer's course is this bearing; a sign or axis swap would split
        // departures that fly the same way and trail ones that diverge.
        Assert.Equal(0, DepartureQueue.Bearing(33.6, -84.4, 34.6, -84.4), 1);
        Assert.Equal(90, DepartureQueue.Bearing(0, -84.4, 0, -83.4), 1);
        Assert.Equal(180, DepartureQueue.Bearing(34.6, -84.4, 33.6, -84.4), 1);
        Assert.Equal(270, DepartureQueue.Bearing(0, -84.4, 0, -85.4), 1);
    }
}
