using System.Xml.Linq;

namespace SwimServer.Tests;

/// <summary>
/// TFMS program messages rendered as ATCSCC advisory text. Every rule here renders as a plausible
/// advisory when wrong (a proposed program labeled actual, a cancel left "in force", a refresh
/// listed as a second advisory), so these are the check that can see it. The messages are
/// synthetic, shaped after the documented TFMData Flow Information examples.
/// </summary>
public class TmiAdvisoryTests
{
    static readonly DateTime Now = new(2026, 12, 20, 18, 0, 0, DateTimeKind.Utc);

    static XElement Fi(string type, string body) =>
        XElement.Parse($"<fiMessage msgType=\"{type}\" sourceTimeStamp=\"2026-12-20T17:58:00Z\">{body}</fiMessage>");

    static string Gdp(string status = "ACTUAL", string update = "2026-12-20T17:55:00Z") => $@"
<gdpAdvisory>
  <updateTime>{update}</updateTime>
  <tmiStatus>{status}</tmiStatus>
  <airportId>ATL</airportId><center>ZTL</center>
  <pgmExpTime>2026-12-21T02:59:00Z</pgmExpTime>
  <elementType>APT</elementType>
  <adlTime>2026-12-20T17:50:00Z</adlTime>
  <delayAssignmentMode>UDP</delayAssignmentMode>
  <arrivalsEstimatedFor><startTime>2026-12-20T19:00:00Z</startTime><endTime>2026-12-21T02:59:00Z</endTime></arrivalsEstimatedFor>
  <cumulativeProgramPeriod><startTime>2026-12-20T19:00:00Z</startTime><endTime>2026-12-21T02:59:00Z</endTime></cumulativeProgramPeriod>
  <programRateList><programRate>48</programRate><programRate>48</programRate><programRate>52</programRate></programRateList>
  <departureScope><keyword>1stTier</keyword><center>ZTL</center><center>ZJX</center><center>ZDC</center></departureScope>
  <departureFacilitiesIncludedList><facilityId>ZTL</facilityId><facilityId>ZJX</facilityId><facilityId>ZDC</facilityId><facilityId>ZNY</facilityId><facilityId>CYYZ</facilityId></departureFacilitiesIncludedList>
  <exemptDepartureFacilitiesList><facilityId>KPDK</facilityId></exemptDepartureFacilitiesList>
  <delayAssignmentTableAppliesTo>ALL</delayAssignmentTableAppliesTo>
  <maxDelay>96.4</maxDelay><avgDelay>41.6</avgDelay>
  <impactingCondition>WEATHER / LOW CEILINGS</impactingCondition>
  <advisoryValidPeriod><startTime>2026-12-20T18:00:00Z</startTime><endTime>2026-12-21T02:59:00Z</endTime></advisoryValidPeriod>
</gdpAdvisory>";

    [Fact]
    public void ActualGdpIsLaidOutInTheAtcsccFormat()
    {
        var t = new TmiAdvisories();
        var a = t.Ingest(Fi("GDP", Gdp()), Now)!;
        Assert.Equal("GDP", a.Program);
        Assert.False(a.AsIssued);
        var lines = a.Text.Split('\n');
        Assert.Equal("ATCSCC ADVZY ### ATL/ZTL 12/20/2026 CDM GROUND DELAY PROGRAM", lines[0]);
        Assert.Contains("CTL ELEMENT: ATL", lines);
        Assert.Contains("ADL TIME: 1750Z", lines);
        Assert.Contains("ARRIVALS ESTIMATED FOR: 20/1900Z - 21/0259Z", lines);
        Assert.Contains("PROGRAM RATE: 48/48/52", lines);
        Assert.Contains("FLT INCL: ALL CONTIGUOUS US DEP", lines);
        Assert.Contains("DEP SCOPE: (1STTIER) ZTL ZJX ZDC", lines);
        Assert.Contains("ADDITIONAL DEP FACILITIES INCLUDED: ZNY", lines);
        Assert.Contains("EXEMPT DEP FACILITIES: KPDK", lines);
        Assert.Contains("CANADIAN DEP ARPTS INCLUDED: CYYZ", lines);
        Assert.Contains("MAXIMUM DELAY: 96", lines);
        Assert.Contains("AVERAGE DELAY: 42", lines);
        Assert.Equal("201800-210259", lines[^1]);
        Assert.All(lines.Skip(1), l => Assert.True(l.Length <= AdvisoryFormat.LineMax, l));
    }

    [Fact]
    public void ProposedProgramSaysProposedAndAnticipated()
    {
        var a = new TmiAdvisories().Ingest(Fi("GDP", Gdp("PROPOSED")), Now)!;
        Assert.Equal("ATCSCC ADVZY ### ATL/ZTL 12/20/2026 CDM PROPOSED GROUND DELAY PROGRAM", a.Text.Split('\n')[0]);
        Assert.Contains("ANTICIPATED PROGRAM RATE: 48/48/52", a.Text);
        Assert.Contains("ANTICIPATED MAXIMUM DELAY: 96", a.Text);
    }

    [Fact]
    public void EqualHourlyRatesCollapseToOne()
    {
        Assert.Equal("40", AdvisoryFormat.Rates(new() { "40", "40", "40" }));
        Assert.Equal("40/44", AdvisoryFormat.Rates(new() { "40", "44" }));
        Assert.Null(AdvisoryFormat.Rates(new()));
    }

    [Fact]
    public void RefreshOfTheSameProgramIsOneAdvisory()
    {
        var t = new TmiAdvisories();
        t.Ingest(Fi("GDP", Gdp()), Now);
        var again = t.Ingest(Fi("GDP", Gdp()), Now.AddMinutes(5))!;
        Assert.Equal(1, t.Count);
        Assert.Equal(2, again.Seen);
        // A revision (new update time) is a new advisory.
        t.Ingest(Fi("GDP", Gdp(update: "2026-12-20T18:30:00Z")), Now.AddMinutes(35));
        Assert.Equal(2, t.Count);
    }

    [Fact]
    public void CancelTakesTheProgramOutOfForce()
    {
        var t = new TmiAdvisories();
        t.Ingest(Fi("GDP", Gdp()), Now);
        Assert.Single(t.Active(Now));
        var cnx = t.Ingest(Fi("GDP", @"<gdpCancel><updateTime>2026-12-20T20:10:00Z</updateTime><tmiStatus>ACTUAL</tmiStatus>
            <airportId>ATL</airportId><center>ZTL</center>
            <advisoryValidPeriod><startTime>2026-12-20T20:10:00Z</startTime><endTime>2026-12-20T21:10:00Z</endTime></advisoryValidPeriod>
            </gdpCancel>"), Now.AddHours(2))!;
        Assert.Equal("CANCEL", cnx.Action);
        Assert.StartsWith("ATCSCC ADVZY ### ATL/ZTL 12/20/2026 CDM GROUND DELAY PROGRAM CNX", cnx.Text);
        Assert.Contains("GDP CNX PERIOD: 20/2010Z - 20/2110Z", cnx.Text);
        Assert.Contains("DISREGARD EDCTS FOR DEST ATL", cnx.Text);
        Assert.Empty(t.Active(Now.AddHours(2)));
    }

    [Fact]
    public void ExpiredProgramIsNotInForce()
    {
        var t = new TmiAdvisories();
        t.Ingest(Fi("GDP", Gdp()), Now);
        Assert.Empty(t.Active(new DateTime(2026, 12, 21, 3, 30, 0, DateTimeKind.Utc)));
    }

    [Fact]
    public void GroundStopCarriesScopeAndDelays()
    {
        var a = new TmiAdvisories().Ingest(Fi("GS", @"<gsAdvisory>
            <updateTime>2026-12-20T17:40:00Z</updateTime><tmiStatus>ACTUAL</tmiStatus>
            <airportId>EWR</airportId><center>ZNY</center><elementType>APT</elementType>
            <adlTime>2026-12-20T17:38:00Z</adlTime>
            <groundStopPeriod><startTime>2026-12-20T17:45:00Z</startTime><endTime>2026-12-20T19:00:00Z</endTime></groundStopPeriod>
            <departureScope><keyword>1stTier</keyword></departureScope>
            <departureFacilitiesIncludedList><facilityId>ZNY</facilityId><facilityId>ZBW</facilityId></departureFacilitiesIncludedList>
            <currentDelays><totalDelay>120</totalDelay><maxDelay>30</maxDelay><avgDelay>12.4</avgDelay></currentDelays>
            <anticipatedDelays><totalDelay>900</totalDelay><maxDelay>75</maxDelay><avgDelay>41</avgDelay></anticipatedDelays>
            <impactingCondition>THUNDERSTORMS</impactingCondition>
            <advisoryValidPeriod><startTime>2026-12-20T17:45:00Z</startTime><endTime>2026-12-20T19:00:00Z</endTime></advisoryValidPeriod>
            </gsAdvisory>"), Now)!;
        Assert.Equal("GS", a.Program);
        Assert.StartsWith("ATCSCC ADVZY ### EWR/ZNY 12/20/2026 CDM GROUND STOP", a.Text);
        Assert.Contains("GROUND STOP PERIOD: 20/1745Z - 20/1900Z", a.Text);
        Assert.Contains("DEP FACILITIES INCLUDED: (1STTIER) ZNY ZBW", a.Text);
        Assert.Contains("PREVIOUS TOTAL, MAXIMUM, AVERAGE DELAYS: 120 / 30 / 12", a.Text);
        Assert.Contains("NEW TOTAL, MAXIMUM, AVERAGE DELAYS: 900 / 75 / 41", a.Text);
        Assert.Contains("IMPACTING CONDITION: THUNDERSTORMS", a.Text);
    }

    [Fact]
    public void GroundStopsCtdIsItsEndPlusAMinute()
    {
        var t = new TmiAdvisories();
        t.Ingest(Fi("GS", @"<gsAdvisory>
            <updateTime>2026-12-20T17:40:00Z</updateTime><tmiStatus>ACTUAL</tmiStatus>
            <airportId>EWR</airportId><center>ZNY</center><elementType>APT</elementType>
            <groundStopPeriod><startTime>2026-12-20T17:45:00Z</startTime><endTime>2026-12-20T19:00:00Z</endTime></groundStopPeriod>
            <advisoryValidPeriod><startTime>2026-12-20T17:45:00Z</startTime><endTime>2026-12-20T19:00:00Z</endTime></advisoryValidPeriod>
            </gsAdvisory>"), Now);
        var ctd = new DateTime(2026, 12, 20, 19, 1, 0, DateTimeKind.Utc);
        var gs = t.GroundStopFor("EWR", ctd);
        Assert.NotNull(gs);
        Assert.Equal(new DateTime(2026, 12, 20, 17, 45, 0, DateTimeKind.Utc), gs!.Value.Start);
        Assert.Equal(new DateTime(2026, 12, 20, 19, 0, 0, DateTimeKind.Utc), gs.Value.End);
        Assert.Null(t.GroundStopFor("EWR", ctd.AddMinutes(20)));   // a GDP-style CTD
        Assert.Null(t.GroundStopFor("JFK", ctd));
    }

    [Fact]
    public void GdpIsInForceUntilCancelledOrExpired()
    {
        var t = new TmiAdvisories();
        t.Ingest(Fi("GDP", Gdp()), Now);
        Assert.True(t.GdpInForce("ATL", Now.AddHours(1)));
        Assert.False(t.GdpInForce("SFO", Now.AddHours(1)));
        Assert.False(t.GdpInForce("ATL", new DateTime(2026, 12, 21, 3, 30, 0, DateTimeKind.Utc)));
    }

    [Fact]
    public void AfpIsControlledByItsFca()
    {
        var a = new TmiAdvisories().Ingest(Fi("AFP", @"<afpAdvisory>
            <updateTime>2026-12-20T17:00:00Z</updateTime><tmiStatus>ACTUAL</tmiStatus>
            <afpName>FCAA08</afpName><elementType>FCA</elementType>
            <altitudesIncluded><lowerAltitude>FL180</lowerAltitude><upperAltitude>UNL</upperAltitude></altitudesIncluded>
            <delayAssignmentMode>UDP</delayAssignmentMode>
            <entryEstimatedFor><startTime>2026-12-20T19:00:00Z</startTime><endTime>2026-12-21T01:59:00Z</endTime></entryEstimatedFor>
            <programRateList><programRate>90</programRate></programRateList>
            </afpAdvisory>"), Now)!;
        Assert.Equal("FCAA08", a.Element);
        Assert.StartsWith("ATCSCC ADVZY ### FCAA08 12/20/2026 CDM AIRSPACE FLOW PROGRAM", a.Text);
        Assert.Contains("ELEMENT TYPE: FCA", a.Text);
        Assert.Contains("ALTITUDES INCLUDED: FL180 TO UNL", a.Text);
        Assert.Contains("ENTRY ESTIMATED FOR: 20/1900Z - 21/0159Z", a.Text);
        Assert.Contains("FLT INCL: ALL FLIGHTS IN FCAA08 DYNAMIC FLIGHT LIST", a.Text);
    }

    const string Ctop = @"<ctopDefinition>
        <ctopName>NYC_WEST</ctopName><ctopTmiId>CTP001</ctopTmiId><lastUpdate>2026-12-20T16:00:00Z</lastUpdate>
        <ctopRank>1</ctopRank><tmiStatus>ACTIVE</tmiStatus>
        <exemptCriteria><active>TRUE</active><arrivesAny>KBOS</arrivesAny><departsAny>KPHL KBWI</departsAny></exemptCriteria>
        <fcaList><fca><fcaId>FCA002</fcaId><fcaName>FCA002</fcaName><fcaBinSize>15</fcaBinSize><fcaBinList>
          <fcaBin><fcaBinTime>2026-12-20T19:00:00Z</fcaBinTime><fcaBinCapacity>20</fcaBinCapacity><fcaBinControlled>TRUE</fcaBinControlled></fcaBin>
          <fcaBin><fcaBinTime>2026-12-20T20:30:00Z</fcaBinTime><fcaBinCapacity>20</fcaBinCapacity><fcaBinControlled>TRUE</fcaBinControlled></fcaBin>
          <fcaBin><fcaBinTime>2026-12-20T21:00:00Z</fcaBinTime><fcaBinCapacity>40</fcaBinCapacity><fcaBinControlled>FALSE</fcaBinControlled></fcaBin>
        </fcaBinList></fca></fcaList>
        <flightList><flight>XYZ123</flight></flightList>
      </ctopDefinition>";

    [Fact]
    public void CtopProgramTimeSpansItsControlledBins()
    {
        var t = new TmiAdvisories();
        var a = t.Ingest(Fi("CTOP", Ctop), Now)!;
        Assert.Equal("CTP001", a.Element);
        Assert.StartsWith("ATCSCC ADVZY ### CTP001 12/20/2026 ACTUAL CTOP", a.Text);
        Assert.Contains("CTL PROGRAM: CTP001:NYC_WEST", a.Text);
        Assert.Contains("PROGRAM TIME: 20/1900Z - 20/2044Z", a.Text);
        Assert.Contains("FCAS INCLUDED: FCA002: 20/1900Z - 20/2044Z", a.Text);
        Assert.Contains("FLT EXEMPT: ARRIVAL: KBOS", a.Text);
        Assert.Contains("DEPARTURES: KPHL KBWI", a.Text);
        Assert.Contains("INCL (FLT STATUS): NON_AIRBORNE", a.Text);
        Assert.DoesNotContain("XYZ123", a.Text);

        // The cancel names the program only by name; the definition fills in its id.
        var cnx = t.Ingest(Fi("CTOP", "<ctopCancel><ctopName>NYC_WEST</ctopName><lastUpdate>2026-12-20T19:30:00Z</lastUpdate></ctopCancel>"), Now.AddHours(2))!;
        Assert.StartsWith("ATCSCC ADVZY ### CTP001 12/20/2026 ACTUAL CTOP CNX", cnx.Text);
        Assert.Equal("CTP001", cnx.Element);
        Assert.Empty(t.Active(Now.AddHours(2)));
    }

    [Fact]
    public void GeneralAdvisoryIsShownAsSentAndLendsItsNumber()
    {
        var t = new TmiAdvisories();
        var composed = t.Ingest(Fi("GDP", Gdp()), Now)!;
        var issued = t.Ingest(Fi("GADV", @"<generalAdvisory>
            <advisoryNumber>042</advisoryNumber>
            <advisoryTitle>ATL/ZTL CDM GROUND DELAY PROGRAM</advisoryTitle>
            <advisoryText>ATCSCC ADVZY 042 ATL/ZTL 12/20/2026 CDM GROUND DELAY PROGRAM
CTL ELEMENT: ATL</advisoryText>
            <dateSent>2026-12-20T17:57:00Z</dateSent><origin>DCC</origin>
            </generalAdvisory>"), Now)!;
        Assert.True(issued.AsIssued);
        Assert.Equal(42, issued.Number);
        Assert.StartsWith("ATCSCC ADVZY 042 ATL/ZTL", issued.Text);
        // The composed copy is tied to it, takes its number, and drops out of the default list.
        Assert.Equal(issued.Key, composed.IssuedKey);
        Assert.Equal(42, composed.Number);
        var list = t.List(Now);
        Assert.Single(list);
        Assert.Equal(2, t.List(Now, composedDuplicates: true).Count);
        // Filtering by airport finds issued text that mentions it, K prefix or not.
        Assert.Single(t.List(Now, element: "KATL"));
        Assert.Empty(t.List(Now, element: "EWR"));
    }

    [Fact]
    public void RerouteTextIsVerbatimAndKeyedByTmiId()
    {
        var a = new TmiAdvisories().Ingest(Fi("REROUTE", @"<reroute>
            <rerouteAdvisoryList><advisoryNumber>57</advisoryNumber><tmiId>RRDCC057</tmiId><advisoryAction>RQD</advisoryAction>
              <advisoryText>ATCSCC ADVZY 057 DCC 12/20/2026 PLAYBOOK - RQD/FL
NAME: ZOB_WEST
IMPACTED AREA: ZOB</advisoryText>
              <advisoryValidPeriod><startTime>2026-12-20T18:00:00Z</startTime><endTime>2026-12-20T23:59:00Z</endTime></advisoryValidPeriod>
            </rerouteAdvisoryList>
            <rerouteGeneralData><lastUpdateDateTime>2026-12-20T17:50:00Z</lastUpdateDateTime><rerouteStatus>ACTIVE</rerouteStatus><rerouteName>ZOB_WEST</rerouteName></rerouteGeneralData>
            </reroute>"), Now)!;
        Assert.Equal("REROUTE", a.Program);
        Assert.Equal("RRDCC057", a.Element);
        Assert.Equal(57, a.Number);
        Assert.True(a.AsIssued);
        Assert.Equal("ATCSCC ADVZY 057 DCC 12/20/2026 PLAYBOOK - RQD/FL\nNAME: ZOB_WEST\nIMPACTED AREA: ZOB", a.Text);
    }

    [Fact]
    public void FlightListsAndOtherMessagesAreIgnored()
    {
        var t = new TmiAdvisories();
        Assert.Null(t.Ingest(Fi("TMI_FLIGHT_LIST", "<tmiFlightDataList><tmiFlightData/></tmiFlightDataList>"), Now));
        Assert.Equal(0, t.Count);
    }

    [Fact]
    public void LongLinesWrapAt68OnSpaces()
    {
        var line = "ADDITIONAL DEP FACILITIES INCLUDED: " + string.Join(" ", Enumerable.Repeat("KABC", 20));
        var w = AdvisoryFormat.Wrap(line).ToList();
        Assert.True(w.Count > 1);
        Assert.All(w, l => Assert.True(l.Length <= AdvisoryFormat.LineMax));
        Assert.Equal(line, string.Join(" ", w));
    }

    [Fact]
    public void SavedAdvisoriesComeBackAfterARestart()
    {
        var dir = Path.Combine(Path.GetTempPath(), "tmiadv-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        try
        {
            var t = new TmiAdvisories();
            t.Ingest(Fi("GDP", Gdp()), Now);
            t.SaveIfDirty(dir);
            var u = new TmiAdvisories();
            u.Load(dir, Now.AddMinutes(10));
            Assert.Equal(1, u.Count);
            Assert.Single(u.Active(Now.AddMinutes(10)));
        }
        finally { Directory.Delete(dir, true); }
    }

    [Fact]
    public void InventoryCountsEveryKind()
    {
        var inv = new FiInventory();
        inv.Note(Fi("GDP", Gdp()), Now);
        inv.Note(Fi("GDP", Gdp()), Now);
        inv.Note(Fi("TMI_FLIGHT_LIST", "<tmiFlightDataList/>"), Now);
        var json = System.Text.Json.JsonSerializer.Serialize(inv.Snapshot(false));
        Assert.Contains("\"type\":\"GDP/gdpAdvisory\",\"count\":2", json);
        Assert.Contains("\"type\":\"TMI_FLIGHT_LIST/tmiFlightDataList\",\"count\":1", json);
    }
}
