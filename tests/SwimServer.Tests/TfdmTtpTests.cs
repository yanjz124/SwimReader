using System.Text.Json;
using System.Xml.Linq;

namespace SwimServer.Tests;

/// <summary>
/// The TTP surface-metering terms (TFDM User Guide, March 2024, 5.1) and the SMP service. Element
/// names follow the TFDM Data Operational User Guide and the Surface CDM tech talk on SMP; the ones
/// verified on the live feed (2026-12-20) are offBlockTime/initial, runwayDepartureTime/estimated,
/// departureTaxiTime/*, tfdmFlightState/@value and the airportInformationData blocks. Callsigns
/// and times are made up.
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
          <departureTaxiTime>
            <estimatedDepartureQueueWaitingTime>PT6M</estimatedDepartureQueueWaitingTime>
            <estimatedDepartureRampTransitTime>PT4M</estimatedDepartureRampTransitTime>
            <estimatedSpotToQueueTaxiOutTime>PT10M</estimatedSpotToQueueTaxiOutTime>
            <totalEstimatedTaxiOutTime>PT23M</totalEstimatedTaxiOutTime>
          </departureTaxiTime>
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
        Assert.Equal("PT4M", TfdmTtp.RampTransit(d));
        Assert.Equal("PT10M", TfdmTtp.SpotToQueue(d));
        Assert.Null(TfdmTtp.MeteringHold(d));   // no element: it is TOBT - EOBT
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
        Assert.Equal(7, e.MeteringHoldMin!.Value, 3);   // TOBT 14:12 - EOBT 14:05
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

    const string SmpMsg = """
        <surfaceMeteringProgram><smpDataMessage>
          <smp>
            <smpData>
              <smpIdentifier><identification>202612200042</identification><aerodrome>KCLT</aerodrome></smpIdentifier>
              <smpStartTime>2026-12-20T15:00:00Z</smpStartTime>
              <smpEndTime>2026-12-20T17:00:00Z</smpEndTime>
              <smpConstraint>18C</smpConstraint>
              <smpConstraintType>Runway</smpConstraintType>
              <smpReason>Demand</smpReason>
              <smpStatus>Affirmed</smpStatus>
              <flightList>
                <flightListTimeStamp>2026-12-20T14:40:00Z</flightListTimeStamp>
                <flightData><aircraftIdentification>TST9</aircraftIdentification>
                  <targetMovementAreaEntryTime>2026-12-20T15:22:00Z</targetMovementAreaEntryTime></flightData>
              </flightList>
              <numberOfFlightsAffected>37</numberOfFlightsAffected>
              <averageMeteringHoldWithSMP>PT7M</averageMeteringHoldWithSMP>
              <averageMeteringHoldWithoutSMP>PT0M</averageMeteringHoldWithoutSMP>
              <gateConflictsWithSMP>2</gateConflictsWithSMP>
              <probabilityOfExtension>Medium</probabilityOfExtension>
            </smpData>
            <smpAdjustmentData>
              <smpIdentifier><identification>202612200042</identification><aerodrome>KCLT</aerodrome></smpIdentifier>
              <smpAdjustmentType>Extension</smpAdjustmentType>
              <smpAdjustmentStatus>Recommended</smpAdjustmentStatus>
              <smpEndTime>2026-12-20T17:30:00Z</smpEndTime>
            </smpAdjustmentData>
          </smp>
          <configuration><currentConfiguration>
            <startTime>2026-12-20T12:00:00Z</startTime>
            <airportSingleMultipleQueueMetering>MULTIPLE_RUNWAY</airportSingleMultipleQueueMetering>
            <meteringResources><entry>
              <constraint>18C</constraint>
              <departureTargetQueueLengthData>8</departureTargetQueueLengthData>
              <departureTargetQueueLengthLowerThresholdData>5</departureTargetQueueLengthLowerThresholdData>
              <departureTargetQueueLengthUpperThresholdData>11</departureTargetQueueLengthUpperThresholdData>
            </entry></meteringResources>
          </currentConfiguration></configuration>
          <parameters><staticTimeHorizon>PT10M</staticTimeHorizon><cfrMeteringExempt>true</cfrMeteringExempt></parameters>
        </smpDataMessage></surfaceMeteringProgram>
        """;

    [Fact]
    public void Smp_follows_the_documented_schema()
    {
        var x = XElement.Parse(SmpMsg);
        Assert.True(TfdmSmp.LooksLikeSmpMessage(x));
        var m = TfdmSmp.Parse(x, DateTime.UtcNow);
        Assert.Equal("KCLT", m.Airport);
        Assert.Equal(2, m.Programs.Count);
        var p = m.Programs.Single(q => !q.IsAdjustment);
        Assert.Equal("202612200042", p.Id);
        Assert.Equal("Affirmed", p.Status);
        Assert.Equal("Runway", p.ConstraintType);
        Assert.Equal("18C", p.Constraint);
        Assert.Equal("2026-12-20T15:00:00Z", p.StartTime);
        Assert.Equal("2026-12-20T17:00:00Z", p.EndTime);
        Assert.Equal("37", p.FlightsAffected);
        Assert.Equal("PT7M", p.AvgHoldWith);
        Assert.Equal("PT0M", p.AvgHoldWithout);   // the With/Without pair is not confused
        Assert.Equal("Medium", p.ExtensionProbability);
        Assert.Equal("2026-12-20T15:22:00Z", Assert.Single(p.Flights).Tmat);
        Assert.False(p.Ended);
        var adj = m.Programs.Single(q => q.IsAdjustment);
        Assert.Equal("202612200042/Extension", adj.Key);
        var r = Assert.Single(m.Config!.Resources);
        Assert.Equal(("18C", "8", "5", "11"), (r.Constraint, r.Tql, r.Lower, r.Upper));
        Assert.Equal("MULTIPLE RUNWAY", m.Config.Mode);
        Assert.Equal("PT10M", m.Parameters!["staticTimeHorizon"]);
    }

    [Fact]
    public void Smp_flight_list_TMAT_reaches_the_flight_and_deletion_removes_the_program()
    {
        var b = new TfdmBridge("", "", "", "", "", new JsonSerializerOptions());
        b.Process("""
            <NasMessage><flight><flightIdentification aircraftIdentification="TST9">
              <tfdmId>19</tfdmId><tfdmIdCreatorAirport locationIndicator="KCLT"/>
            </flightIdentification><departure departurePointText="KCLT">
              <offBlockTime><initial>2026-12-20T15:00:00Z</initial></offBlockTime></departure></flight></NasMessage>
            """);
        b.Process(SmpMsg);
        Assert.Equal(2, b.SmpsFor("CLT").Count);
        Assert.Equal("2026-12-20T15:22:00Z", Assert.Single(b.FlightsByCallsign("TST9")).Tmat);
        b.Process("""
            <surfaceMeteringProgram><smpDataMessage><smp><smpDeletionData>
              <smpIdentifier><identification>202612200042</identification><aerodrome>KCLT</aerodrome></smpIdentifier>
            </smpDeletionData></smp></smpDataMessage></surfaceMeteringProgram>
            """);
        Assert.Empty(b.SmpsFor("CLT"));
        Assert.NotNull(b.SmpStateFor("KCLT")!.Config);   // the configuration outlives the program
    }

    [Fact]
    public void Flight_state_is_the_value_attribute_not_the_timestamp()
    {
        var b = new TfdmBridge("", "", "", "", "", new JsonSerializerOptions());
        var ts = DateTime.UtcNow.ToString("yyyy-MM-ddTHH:mm:ss.fffZ");
        b.Process($"""
            <NasMessage><flight><flightIdentification aircraftIdentification="TST5">
              <tfdmId>5</tfdmId><tfdmIdCreatorAirport locationIndicator="KATL"/>
            </flightIdentification>
            <flightStatus><tfdmFlightState value="AMA_TAXI_OUT" source="TFDM">{ts}</tfdmFlightState>
              <tfdmAtcFlightState value="GC" source="TFDM">{ts}</tfdmAtcFlightState></flightStatus>
            <departure departurePointText="KATL"><smpExemptionIndicator>true</smpExemptionIndicator>
              <runwayPredicted runwayDesignator="26L"/>
              <runwayDepartureTime><estimated><time>{DateTime.UtcNow.AddMinutes(9):yyyy-MM-ddTHH:mm:ssZ}</time></estimated></runwayDepartureTime>
            </departure></flight></NasMessage>
            """);
        var f = Assert.Single(b.FlightsByCallsign("TST5"));
        Assert.Equal("AMA TAXI OUT", f.FlightState);
        Assert.Equal("GC", f.AtcState);
        Assert.True(f.IsExempt);
        // No movement-area time, but the state says it is taxiing.
        var e = DepartureQueue.Classify(f, DateTime.UtcNow)!;
        Assert.Equal(DepartureQueue.Taxi, e.Phase);
        Assert.Equal("AMA TAXI OUT", e.State);
    }

    [Theory]
    [InlineData("AMA_TAXI_OUT", "AMA TAXI OUT")]
    [InlineData("AmaTaxiOut", "AMA TAXI OUT")]
    [InlineData("AMATaxiOut", "AMA TAXI OUT")]
    [InlineData("In Departure Queue", "IN DEPARTURE QUEUE")]
    [InlineData("LUAW", "LUAW")]
    public void Enum_values_normalize(string raw, string want) => Assert.Equal(want, TfdmTtp.Enum(raw));

    [Fact]
    public void Airport_info_keeps_actual_and_predicted_queues_apart()
    {
        var b = new TfdmBridge("", "", "", "", "", new JsonSerializerOptions());
        b.Process("""
            <airportInformationData><aerodrome>KATL</aerodrome>
              <actualQueueLengths>
                <departureAirportQueueLength>12</departureAirportQueueLength>
                <departureRunwayQueueLength><runwayDesignator>26L</runwayDesignator><departureRunwayQueueLength>7</departureRunwayQueueLength></departureRunwayQueueLength>
                <queueLengthTime>2026-12-20T15:00:00Z</queueLengthTime>
              </actualQueueLengths>
              <predictedQueueLengthList>
                <predictedQueueLength><startTime>2026-12-20T15:15:00Z</startTime><endTime>2026-12-20T15:30:00Z</endTime>
                  <departureAirportQueueLength>20</departureAirportQueueLength>
                  <departureRunwayQueueLength><runwayDesignator>26L</runwayDesignator><departureRunwayQueueLength>15</departureRunwayQueueLength></departureRunwayQueueLength>
                </predictedQueueLength>
              </predictedQueueLengthList>
              <currentAirportConfiguration><configName>WEST FLOW</configName>
                <configId><aerodrome>KATL</aerodrome><identification>W1</identification></configId>
                <startTime>2026-12-20T10:00:00Z</startTime>
                <airportArrivalRate><aircraftPerHour>126</aircraftPerHour></airportArrivalRate>
                <airportDepartureRate><aircraftPerHour>110</aircraftPerHour></airportDepartureRate>
                <runwayDepartureRates><runwayRate><rate><aircraftPerHour>55</aircraftPerHour></rate><runway runwayDesignator="26L"/></runwayRate></runwayDepartureRates>
              </currentAirportConfiguration>
              <closures><closureData><closureName>TWY F</closureName><closureState>ACTIVE</closureState>
                <closedRegions><taxiwayRegions><region name="F"><segment name="F3"/></region></taxiwayRegions></closedRegions>
              </closureData></closures>
            </airportInformationData>
            """);
        var i = b.InfoFor("ATL")!;
        Assert.Equal(12, i.AirportQueue);
        Assert.Equal(7, i.RunwayQueues!["26L"]);      // not the predicted 15
        var p = Assert.Single(i.PredictedQueues!);
        Assert.Equal(20, p.Airport);
        Assert.Equal(15, p.Runways["26L"]);
        Assert.Equal("WEST FLOW", i.Config);
        Assert.Equal("126", i.Aar);
        Assert.Equal("55", Assert.Single(i.Current!.RunwayDep).Rate);
        var c = Assert.Single(i.Closures!);
        Assert.Contains("F", c.Regions);
        Assert.Contains("taxiway", c.Kinds);
        Assert.Empty(i.ClosedRunways!);               // a taxiway closure closes no runway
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
    // Shapes below follow the DOUG field names (meteredPredictedQueueLengthList,
    // proposedPredictedQueueLengthList, udbPercentageList, the TMR fields); the exact nesting of
    // the queue lists and UDB entries is assumed, not seen live.
    [Fact]
    public void Smp_carries_its_metered_and_proposed_queue_and_runway_UDB_shares()
    {
        var x = XElement.Parse("""
            <surfaceMeteringProgram><smpDataMessage><smp><smpData>
              <smpIdentifier><identification>202612200043</identification><aerodrome>KCLT</aerodrome></smpIdentifier>
              <smpStatus>Recommended</smpStatus><smpConstraint>36R</smpConstraint><smpConstraintType>Runway</smpConstraintType>
              <meteredPredictedQueueLengthList><predictedQueueLength>
                <startTime>2026-12-20T15:00:00Z</startTime><endTime>2026-12-20T15:15:00Z</endTime>
                <departureRunwayQueueLength><runwayDesignator>36R</runwayDesignator><departureRunwayQueueLength>14</departureRunwayQueueLength></departureRunwayQueueLength>
              </predictedQueueLength></meteredPredictedQueueLengthList>
              <proposedPredictedQueueLengthList><predictedQueueLength>
                <startTime>2026-12-20T15:00:00Z</startTime><endTime>2026-12-20T15:15:00Z</endTime>
                <departureRunwayQueueLength><runwayDesignator>36R</runwayDesignator><departureRunwayQueueLength>8</departureRunwayQueueLength></departureRunwayQueueLength>
              </predictedQueueLength></proposedPredictedQueueLengthList>
            </smpData></smp>
            <parameters><udbPercentageList>
              <udbPercentage><runway runwayDesignator="36R"/><percentage>60</percentage></udbPercentage>
              <udbPercentage><runway>36C</runway><percentage>40</percentage></udbPercentage>
            </udbPercentageList></parameters>
            </smpDataMessage></surfaceMeteringProgram>
            """);
        var m = TfdmSmp.Parse(x, DateTime.UtcNow);
        var p = Assert.Single(m.Programs);
        Assert.Equal(14, Assert.Single(p.Metered).Runways["36R"]);
        Assert.Equal(8, Assert.Single(p.Proposed).Runways["36R"]);
        Assert.Equal("60", m.UdbPercent["36R"]);
        Assert.Equal("40", m.UdbPercent["36C"]);
        Assert.False(m.Parameters!.ContainsKey("udbPercentageList"));
    }

    [Fact]
    public void Tmi_keeps_the_DOUG_fields_the_TMI_dialog_shows()
    {
        var b = new TfdmBridge("", "", "", "", "", new JsonSerializerOptions());
        b.Process("""
            <trafficManagementRestrictions><aerodrome>KLAS</aerodrome><tmi>
              <tfdmTmiId><identification>77</identification></tfdmTmiId>
              <tmiName>BARMY4/KILNS4 10 MIT</tmiName><tmiType>MIT</tmiType><tmiStatus>ACTIVE</tmiStatus>
              <controlledElement>ATL</controlledElement><nasElement>BARMY4/KILNS4</nasElement>
              <milesInTrailSpacing>10</milesInTrailSpacing><engineType>ALL</engineType>
              <startTime>2026-12-20T15:00:00Z</startTime><endTime>2026-12-20T18:00:00Z</endTime>
              <asOne>true</asOne><requestingFacility>ZTL</requestingFacility><lastProducer>TFMS</lastProducer>
            </tmi></trafficManagementRestrictions>
            """);
        var j = JsonSerializer.Serialize(Assert.Single(b.TmisFor("LAS")));
        Assert.Contains("\"nasElement\":\"BARMY4/KILNS4\"", j);
        Assert.Contains("\"endTime\":\"2026-12-20T18:00:00Z\"", j);
        Assert.Contains("\"engineType\":\"ALL\"", j);
        Assert.Contains("\"asOne\":true", j);
        Assert.Contains("\"requestingFacility\":\"ZTL\"", j);
        Assert.Contains("\"producer\":\"TFMS\"", j);
    }

    [Fact]
    public void Demand_is_read_per_interval_for_the_airport_and_each_runway()
    {
        var root = XElement.Parse("""
            <airportInformationData><airportDemand>
              <demandInformation>
                <airportDemandInformation><arrivalDemandCount>9</arrivalDemandCount><departureDemandCount>14</departureDemandCount></airportDemandInformation>
                <endTime>2026-12-20T14:15:00Z</endTime>
                <runwayDemands>
                  <runwayDemand><runwayArrivalDemandCount>0</runwayArrivalDemandCount><runwayDepartureDemandCount>8</runwayDepartureDemandCount><runwayIdentifier>27R</runwayIdentifier></runwayDemand>
                  <runwayDemand><runwayArrivalDemandCount>9</runwayArrivalDemandCount><runwayDepartureDemandCount>6</runwayDepartureDemandCount><runwayIdentifier>26R</runwayIdentifier></runwayDemand>
                </runwayDemands>
                <startTime>2026-12-20T14:00:00Z</startTime>
              </demandInformation>
            </airportDemand></airportInformationData>
            """);
        var d = Assert.Single(TfdmBridge.DemandList(root));
        Assert.Equal((9, 14), (d.Arr, d.Dep));
        Assert.Equal("2026-12-20T14:00:00Z", d.Start);
        Assert.Equal(new[] { "26R", "27R" }, d.Runways.Select(r => r.Rwy));
        Assert.Equal(8, d.Runways[1].Dep);
    }
}
