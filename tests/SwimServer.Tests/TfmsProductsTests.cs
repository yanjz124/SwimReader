using System.Xml.Linq;

namespace SwimServer.Tests;

/// <summary>RAPT, deicing and ERAM reroute amendments. Element names are the live feed's
/// (2026-12-23); values are made up.</summary>
public class TfmsProductsTests
{
    static readonly DateTime Now = new(2026, 12, 24, 15, 0, 0, DateTimeKind.Utc);

    static XElement Rapt(string status) => XElement.Parse($"""
        <fiMessage><raptTimelineMessage><RAPTData><Metroplex>PHL</Metroplex><CIWSProductTime>2026-12-24T14:55:00Z</CIWSProductTime>
          <RAPTTimelineData><RouteName>DQO_MOL</RouteName><RouteTrend>STABLE</RouteTrend><PIGTimer>-1</PIGTimer>
          <RAPTBlockageData><SequenceNumber>2</SequenceNumber><DepartureTime>15:05</DepartureTime><BlockageStatus>{status}</BlockageStatus><BlockagePhase>TRANSITION</BlockagePhase><EchoTop>34</EchoTop></RAPTBlockageData>
          <RAPTBlockageData><SequenceNumber>1</SequenceNumber><DepartureTime>15:00</DepartureTime><BlockageStatus>LIGHT_GREEN</BlockageStatus></RAPTBlockageData>
          </RAPTTimelineData></RAPTData>
        </raptTimelineMessage></fiMessage>
        """);

    [Fact]
    public void Rapt_keeps_the_newest_timeline_per_route_in_bin_order_and_expires_it()
    {
        var p = new TfmsProducts();
        p.Ingest(Rapt("YELLOW"), Now);
        p.Ingest(Rapt("RED"), Now.AddMinutes(1));
        var r = Assert.Single(p.Rapt(Now.AddMinutes(1)));
        Assert.Equal(("PHL", "DQO_MOL", "STABLE"), (r.Metroplex, r.Route, r.Trend));
        Assert.Equal(new[] { "LIGHT_GREEN", "RED" }, r.Cells.Select(c => c.Status));
        Assert.Equal("34", r.Cells[1].EchoTop);
        Assert.Empty(p.Rapt(Now.AddHours(1)));
    }

    [Fact]
    public void Deicing_is_found_by_either_airport_id_and_survives_a_restart()
    {
        var p = new TfmsProducts();
        p.Ingest(XElement.Parse("<fiMessage><deicingMessage><eventTime>2026-12-24T14:00:00Z</eventTime><entryTime>2026-12-24T14:02:00Z</entryTime><facility>ZMP</facility><airport>MSP</airport><status>2</status><remarks>30S WITH -SN</remarks></deicingMessage></fiMessage>"), Now);
        Assert.Equal("30S WITH -SN", p.DeicingAt("KMSP", Now)?.Remarks);
        Assert.Null(p.DeicingAt("KORD", Now));

        var dir = Directory.CreateTempSubdirectory().FullName;
        try
        {
            p.SaveIfDirty(dir);
            var q = new TfmsProducts();
            q.Load(dir, Now.AddHours(1));
            Assert.Equal("2", q.DeicingAt("MSP", Now.AddHours(1))?.Status);
            Assert.Null(q.DeicingAt("MSP", Now.AddHours(25)));
        }
        finally { Directory.Delete(dir, true); }
    }

    static XElement Amend(string status, long at) => XElement.Parse($"""
        <fiMessage><eramAmendmentStatusUpdate><rrAmendment><acid>ABC12</acid><gufi>KT1</gufi><amendmentRequestType>UPDATE</amendmentRequestType>
          <controllingSector>ZTL02</controllingSector><flightAmendmentStatus><tmiId>TRZTL</tmiId><tmiIdSuffix>1</tmiIdSuffix>
          <routeAmendment>KORD./.GRGIA..MGMRY.SHFTY6.KRSW</routeAmendment><amendmentStatus>{status}</amendmentStatus><eramStatus>SUCCESS</eramStatus>
          <amendmentTime>2026-12-24T14:50:00Z</amendmentTime><amendmentStatusUpdTime>{at}</amendmentStatusUpdTime></flightAmendmentStatus></rrAmendment></eramAmendmentStatusUpdate></fiMessage>
        """);

    [Fact]
    public void Amendment_reads_the_epoch_time_and_a_later_status_settles_it()
    {
        var p = new TfmsProducts();
        p.Ingest(Amend("PEND", 1798124708785), Now);
        var a = p.AmendmentFor("KT1", null, null, Now)!;
        Assert.True(a.Pending);
        Assert.Equal(("TRZTL1", "ZTL02", "KORD./.GRGIA..MGMRY.SHFTY6.KRSW"), (a.TmiId, a.Sector, a.Route));
        Assert.Equal(new DateTime(2026, 12, 24, 15, 5, 8, 785, DateTimeKind.Utc), a.StatusTime);
        p.Ingest(Amend("SUCCESS", 1798124800000), Now.AddMinutes(2));
        Assert.False(p.AmendmentFor("KT1", null, null, Now.AddMinutes(2))!.Pending);
    }

    [Fact]
    public void Amendment_matches_by_callsign_but_not_another_leg()
    {
        var p = new TfmsProducts();
        p.Ingest(Amend("PEND", 1798124708785), Now);
        Assert.NotNull(p.AmendmentFor("other", "ABC12", "ORD", Now));
        Assert.Null(p.AmendmentFor("other", "ABC12", "KRSW", Now));
    }
}
