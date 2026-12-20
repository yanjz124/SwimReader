using System.Text.Json;
using System.Xml.Linq;

namespace SwimServer.Tests;

/// <summary>
/// The TTP surface-metering terms (TFDM User Guide, March 2024, 5.1). Their element names are not
/// public, so they are picked from collected paths by rule; these pin the rules. The XML is shaped
/// like the paths verified on the live feed (offBlockTime/initial, runwayDepartureTime/estimated)
/// and extended the same way for the terms not yet seen; callsigns and times are made up.
/// </summary>
public class TfdmTtpTests
{
    const string Dep = """
        <departure departurePointText="KATL">
          <offBlockTime>
            <initial>2026-12-20T14:00:00Z</initial>
            <earliest><time>2026-12-20T14:05:00Z</time></earliest>
            <target><time>2026-12-20T14:12:00Z</time></target>
          </offBlockTime>
          <movementAreaTargetEntryTime>2026-12-20T14:18:00Z</movementAreaTargetEntryTime>
          <movementAreaActualEntryTime>2026-12-20T14:21:00Z</movementAreaActualEntryTime>
          <runwayDepartureTime>
            <estimated><time>2026-12-20T14:35:00Z</time></estimated>
            <target><time>2026-12-20T14:33:00Z</time></target>
          </runwayDepartureTime>
          <departureTaxiTime><totalEstimatedTaxiOutTime>PT23M</totalEstimatedTaxiOutTime></departureTaxiTime>
          <predictedDepartureQueueWaitingTime>PT6M</predictedDepartureQueueWaitingTime>
          <meteringHoldTime>PT9M</meteringHoldTime>
          <departureSequenceNumber>4</departureSequenceNumber>
        </departure>
        """;

    [Fact]
    public void Collect_keys_times_and_durations_by_path()
    {
        var (t, d) = TfdmTtp.Collect(XElement.Parse(Dep));
        Assert.Equal("2026-12-20T14:00:00Z", t["offblocktime/initial"]);
        Assert.Equal("2026-12-20T14:12:00Z", t["offblocktime/target"]);      // trailing /time dropped
        Assert.Equal("2026-12-20T14:35:00Z", t["runwaydeparturetime/estimated"]);
        Assert.Equal("PT23M", d["departuretaxitime/totalestimatedtaxiouttime"]);
        Assert.False(t.ContainsKey("departuresequencenumber"));             // a number is neither
        Assert.False(d.ContainsKey("departuresequencenumber"));
    }

    [Fact]
    public void The_TTP_terms_are_picked_from_their_paths()
    {
        var (t, d) = TfdmTtp.Collect(XElement.Parse(Dep));
        Assert.Equal("2026-12-20T14:00:00Z", TfdmTtp.Iobt(t));
        Assert.Equal("2026-12-20T14:05:00Z", TfdmTtp.Eobt(t));
        Assert.Equal("2026-12-20T14:12:00Z", TfdmTtp.Tobt(t));
        Assert.Equal("2026-12-20T14:18:00Z", TfdmTtp.Tmat(t));   // not the actual entry
        Assert.Equal("2026-12-20T14:33:00Z", TfdmTtp.Ttot(t));
        Assert.Null(TfdmTtp.Aobt(t));
        Assert.Equal("PT6M", TfdmTtp.QueueWait(d));
        Assert.Equal("PT9M", TfdmTtp.MeteringHold(d));
        Assert.Equal("PT23M", TfdmTtp.Exot(d));
    }

    /// <summary>TOBT must not be confused with the initial off-block time, which the boards
    /// labelled TOBT before. IOBT is the first EOBT; TOBT exists only under metering.</summary>
    [Fact]
    public void Initial_off_block_is_not_TOBT()
    {
        var (t, _) = TfdmTtp.Collect(XElement.Parse(
            "<departure><offBlockTime><initial>2026-12-20T14:00:00Z</initial></offBlockTime></departure>"));
        Assert.Null(TfdmTtp.Tobt(t));
        Assert.Null(TfdmTtp.Tmat(t));
    }

    [Fact]
    public void Bridge_exposes_the_terms_on_the_flight()
    {
        var b = new TfdmBridge("", "", "", "", "", new JsonSerializerOptions());
        b.Process($"""
            <NasMessage><flight><flightIdentification aircraftIdentification="TST1">
              <tfdmId>9</tfdmId><tfdmIdCreatorAirport locationIndicator="KATL"/>
            </flightIdentification>{Dep}</flight></NasMessage>
            """);
        var f = Assert.Single(b.FlightsByCallsign("TST1"));
        Assert.Equal("2026-12-20T14:18:00Z", f.Tmat);
        Assert.Equal("2026-12-20T14:12:00Z", f.Tobt);
        Assert.Equal("2026-12-20T14:00:00Z", f.OffBlockTime);   // unchanged: still the initial time
        var e = DepartureQueue.Classify(f, new DateTime(2026, 12, 20, 14, 25, 0, DateTimeKind.Utc))!;
        Assert.Equal(DepartureQueue.Taxi, e.Phase);
        Assert.Equal(3, DepartureQueue.TmatDelta(e)!.Value, 3);   // entered 3 min after TMAT
        Assert.Equal(9, e.MeteringHoldMin!.Value, 3);
    }

    /// <summary>A later partial update must not erase a term an earlier message carried.</summary>
    [Fact]
    public void Partial_updates_merge()
    {
        var b = new TfdmBridge("", "", "", "", "", new JsonSerializerOptions());
        string Msg(string dep) => $"""
            <NasMessage><flight><flightIdentification aircraftIdentification="TST2">
              <tfdmId>7</tfdmId><tfdmIdCreatorAirport locationIndicator="KATL"/>
            </flightIdentification>{dep}</flight></NasMessage>
            """;
        b.Process(Msg(Dep));
        b.Process(Msg("<departure><departureSequenceNumber>5</departureSequenceNumber></departure>"));
        Assert.Equal("2026-12-20T14:18:00Z", Assert.Single(b.FlightsByCallsign("TST2")).Tmat);
    }

    [Fact]
    public void Smp_is_read_loosely()
    {
        var x = XElement.Parse("""
            <smpData><aerodrome>KCLT</aerodrome>
              <surfaceMeteringProgram>
                <smpIdentifier>CLT-0042</smpIdentifier>
                <smpStatus>AFFIRMED</smpStatus>
                <constraint><constraintType>RUNWAY</constraintType><runway>18C</runway></constraint>
                <startTime>2026-12-20T15:00:00Z</startTime>
                <endTime>2026-12-20T17:00:00Z</endTime>
                <smpReason>DEMAND</smpReason>
                <numberOfFlightsAffected>37</numberOfFlightsAffected>
                <departureTargetQueueLength>8</departureTargetQueueLength>
                <departureTargetQueueLengthLowerThreshold>5</departureTargetQueueLengthLowerThreshold>
                <departureTargetQueueLengthUpperThreshold>11</departureTargetQueueLengthUpperThreshold>
                <averageMeteringHold>PT7M</averageMeteringHold>
              </surfaceMeteringProgram>
            </smpData>
            """);
        Assert.True(TfdmSmp.LooksLikeSmpMessage(x));
        var p = Assert.Single(TfdmSmp.Parse(x, DateTime.UtcNow));
        Assert.Equal("CLT-0042", p.Id);
        Assert.Equal("AFFIRMED", p.Status);
        Assert.Equal("RUNWAY", p.ConstraintType);
        Assert.Equal("18C", p.Constraint);
        Assert.Equal("2026-12-20T15:00:00Z", p.StartTime);
        Assert.Equal("2026-12-20T17:00:00Z", p.EndTime);
        Assert.Equal("37", p.FlightsAffected);
        Assert.Equal("8", p.TargetQueue);
        Assert.Equal("5", p.TargetQueueLower);
        Assert.Equal("11", p.TargetQueueUpper);
        Assert.Equal("PT7M", p.AvgHold);
        Assert.False(p.Ended);

        var b = new TfdmBridge("", "", "", "", "", new JsonSerializerOptions());
        b.Process(x.ToString());
        Assert.Single(b.SmpsFor("CLT"));
    }

    [Fact]
    public void Ordinary_messages_are_not_programs()
    {
        Assert.False(TfdmSmp.LooksLikeSmpMessage(XElement.Parse("<TTP_FlightDelay><x/></TTP_FlightDelay>")));
    }

    [Fact]
    public void Schedule_bins_ETOT_per_runway_and_skips_departed()
    {
        var now = new DateTime(2026, 12, 20, 14, 7, 0, DateTimeKind.Utc);
        DepartureQueue.Entry E(string phase, int etotMin, string rwy) => new(phase, "X", null, rwy, null, null, null,
            null, null, now.AddMinutes(etotMin), null, null, null, null, null, null, null, now);
        var bins = DepartureQueue.Schedule(new[]
        {
            E(DepartureQueue.Gate, 3, "26L"), E(DepartureQueue.Taxi, 5, "26L"), E(DepartureQueue.Taxi, 6, "27R"),
            E(DepartureQueue.Gate, 20, "26L"), E(DepartureQueue.Departed, 2, "26L"),
        }, now, 60);
        Assert.Equal(new DateTime(2026, 12, 20, 14, 0, 0, DateTimeKind.Utc), bins[0].T);
        Assert.Equal(2, bins[0].ByRunway["26L"]);
        Assert.Equal(1, bins[0].ByRunway["27R"]);
        Assert.Equal(1, bins[1].ByRunway["26L"]);
    }

    [Fact]
    public void Queue_history_samples_the_taxiing_count()
    {
        var b = new TfdmBridge("", "", "", "", "", new JsonSerializerOptions());
        var mae = DateTime.UtcNow.AddMinutes(-4).ToString("yyyy-MM-ddTHH:mm:ssZ");
        b.Process($"""
            <NasMessage><flight><flightIdentification aircraftIdentification="TST3">
              <tfdmId>3</tfdmId><tfdmIdCreatorAirport locationIndicator="KATL"/>
            </flightIdentification><departure departurePointText="KATL">
              <movementAreaActualEntryTime>{mae}</movementAreaActualEntryTime>
              <runwayPredicted runwayDesignator="26L"/></departure></flight></NasMessage>
            """);
        b.SampleQueues();
        var h = Assert.Single(b.QueueHistoryFor("ATL"));
        Assert.Equal(1, h.Taxiing);
        Assert.Equal(1, h.TaxiByRunway["26L"]);
    }
}
