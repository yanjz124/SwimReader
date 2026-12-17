using System.Text.Json;
using SwimServer;
using Xunit;

namespace SwimServer.Tests;

/// <summary>APDS runway visual range and ISMC link status, driven by messages shaped like the
/// live feed (2026-12-17 samples; values changed).</summary>
public class StddsAuxTests
{
    static readonly DateTime T0 = new(2026, 12, 17, 15, 0, 0, DateTimeKind.Utc);

    const string Rvr =
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>" +
        "<ns2:RVRDataUpdateMessage xmlns:ns2=\"urn:us:gov:dot:faa:atm:terminal:entities:v4-0:apds:rvrdataupdatemessage\">" +
        "<airport>KGSP</airport>" +
        "<runwayData><runwayID><numericRunwayID>04</numericRunwayID><runwaySubID> </runwaySubID></runwayID>" +
        "<touchdownVisualRange>18</touchdownVisualRange><touchdownTrend>-</touchdownTrend>" +
        "<midpointVisualRange>  </midpointVisualRange><midpointTrend> </midpointTrend>" +
        "<rolloutVisualRange>60</rolloutVisualRange><rolloutTrend>+</rolloutTrend>" +
        "<runwayEdgeLightSetting>5</runwayEdgeLightSetting><runwayCenterLineLightSetting> </runwayCenterLineLightSetting></runwayData>" +
        "<runwayData><runwayID><numericRunwayID>22</numericRunwayID><runwaySubID>L</runwaySubID></runwayID>" +
        "<touchdownVisualRange>24</touchdownVisualRange><touchdownTrend> </touchdownTrend>" +
        "<midpointVisualRange>  </midpointVisualRange><midpointTrend> </midpointTrend>" +
        "<rolloutVisualRange>  </rolloutVisualRange><rolloutTrend> </rolloutTrend>" +
        "<runwayEdgeLightSetting>0</runwayEdgeLightSetting><runwayCenterLineLightSetting>0</runwayCenterLineLightSetting></runwayData>" +
        "</ns2:RVRDataUpdateMessage>";

    [Fact]
    public void RvrIsHundredsOfFeetAndBlankIsNotZero()
    {
        var rvr = new ApdsRvr();
        rvr.Process(Rvr, T0);
        var rwys = rvr.ForAirport("KGSP", T0);
        Assert.Equal(2, rwys.Count);
        var r4 = rwys.Single(r => r.Id == "4");
        Assert.Equal(1800, r4.Touchdown.Ft);
        Assert.Equal("-", r4.Touchdown.Trend);
        Assert.Null(r4.Midpoint.Ft);           // spaces: no sensor, not 0
        Assert.Null(r4.Midpoint.Trend);
        Assert.Equal(6000, r4.Rollout.Ft);
        Assert.Equal(5, r4.EdgeLights);
        Assert.Null(r4.CenterlineLights);
        Assert.Equal(2400, rwys.Single(r => r.Id == "22L").Touchdown.Ft);
    }

    [Fact]
    public void ANonNumericValueIsKeptAsACode()
    {
        var rvr = new ApdsRvr();
        rvr.Process(Rvr.Replace("<rolloutVisualRange>60<", "<rolloutVisualRange>FF<"), T0);
        var r4 = rvr.ForAirport("KGSP", T0).Single(r => r.Id == "4");
        Assert.Null(r4.Rollout.Ft);
        Assert.Equal("FF", r4.Rollout.Code);
        Assert.Null(r4.Midpoint.Code);         // blank is still no sensor
    }

    [Fact]
    public void RvrAcceptsTheFaaLidAndAgesOut()
    {
        var rvr = new ApdsRvr();
        rvr.Process(Rvr, T0);
        Assert.Equal(2, rvr.ForAirport("GSP", T0).Count);
        Assert.Empty(rvr.ForAirport("GSP", T0.AddSeconds(ApdsRvr.PurgeSec)));
        rvr.Purge(T0.AddSeconds(ApdsRvr.PurgeSec));
        Assert.Empty(rvr.Airports);
    }

    [Fact]
    public void ALaterMessageReplacesARunwayAndKeepsTheOthers()
    {
        var rvr = new ApdsRvr();
        rvr.Process(Rvr, T0);
        rvr.Process(Rvr.Replace("<touchdownVisualRange>18<", "<touchdownVisualRange>06<")
                       .Replace("<numericRunwayID>22</numericRunwayID>", "<numericRunwayID>99</numericRunwayID>"), T0.AddMinutes(1));
        var rwys = rvr.ForAirport("KGSP", T0.AddMinutes(1));
        Assert.Equal(600, rwys.Single(r => r.Id == "4").Touchdown.Ft);
        Assert.Contains(rwys, r => r.Id == "22L");
    }

    [Theory]
    [InlineData("04", " ", "4")]
    [InlineData("4", null, "4")]
    [InlineData("04L", null, "4L")]
    [InlineData("22", "R", "22R")]
    [InlineData("36", "", "36")]
    [InlineData(" ", " ", null)]
    public void RunwayKeyMatchesHowNasrWritesAnEnd(string num, string? sub, string? want) =>
        Assert.Equal(want, ApdsRvr.RunwayKey(num, sub));

    [Fact]
    public void RvrJsonCarriesStaleness()
    {
        var rvr = new ApdsRvr();
        rvr.Process(Rvr, T0);
        var r = rvr.ForAirport("KGSP", T0)[0];
        var fresh = JsonSerializer.SerializeToElement(ApdsRvr.ToJson(r, T0.AddMinutes(1)));
        var old = JsonSerializer.SerializeToElement(ApdsRvr.ToJson(r, T0.AddSeconds(ApdsRvr.StaleSec)));
        Assert.False(fresh.GetProperty("stale").GetBoolean());
        Assert.True(old.GetProperty("stale").GetBoolean());
    }

    static string Tais(string site, string link, string mode, string connB = "Normal") =>
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>" +
        "<ns2:TerminalAutomationInformationServiceStatus xmlns:ns2=\"urn:us:gov:dot:faa:atm:terminal:entities:v4-0:status\">" +
        "<serviceStatus>Available</serviceStatus><starsLinks>" +
        $"<starsLink><name>{site}_STARS</name><linkStatus>{link}</linkStatus><linkMode>{mode}</linkMode><connections>" +
        $"<connection><name>{site}_STARS_A</name><connectionStatus>Normal</connectionStatus><connectionState>Active</connectionState><connectionMode>Online</connectionMode></connection>" +
        $"<connection><name>{site}_STARS_B</name><connectionStatus>{connB}</connectionStatus><connectionState>Standby</connectionState><connectionMode>Online</connectionMode></connection>" +
        "</connections></starsLink></starsLinks></ns2:TerminalAutomationInformationServiceStatus>";

    [Fact]
    public void LinksMergeAcrossMessagesThatEachNameASubset()
    {
        var st = new StddsStatus();
        st.Process(Tais("PCT", "Normal", "Online"), T0);
        st.Process(Tais("N90", "Normal", "Online"), T0.AddSeconds(15));
        Assert.Equal(2, st.Links(T0.AddSeconds(15)).Count);
        Assert.Equal("ok", st.SiteState("TAIS", "PCT", T0.AddSeconds(15)));
        Assert.Null(st.SiteState("TAIS", "A80", T0.AddSeconds(15)));
    }

    [Fact]
    public void AStandbyBConnectionIsNotAFaultButAFailedOneIs()
    {
        var st = new StddsStatus();
        st.Process(Tais("PCT", "Normal", "Online"), T0);
        Assert.Equal("ok", st.SiteState("TAIS", "PCT", T0));
        st.Process(Tais("PCT", "Normal", "Online", connB: "Failed"), T0.AddSeconds(15));
        Assert.Equal("down", st.SiteState("TAIS", "PCT", T0.AddSeconds(15)));
    }

    [Fact]
    public void ALinkDownIsReportedWithWhenItChanged()
    {
        var st = new StddsStatus();
        st.Process(Tais("PCT", "Normal", "Online"), T0);
        st.Process(Tais("PCT", "Down", "Offline"), T0.AddMinutes(2));
        st.Process(Tais("PCT", "Down", "Offline"), T0.AddMinutes(3));
        var t = T0.AddMinutes(3);
        Assert.Equal("down", st.SiteState("TAIS", "PCT", t));
        var j = JsonSerializer.SerializeToElement(st.ToJson(t));
        var p = Assert.Single(j.GetProperty("problems").EnumerateArray());
        Assert.Equal("PCT", p.GetProperty("site").GetString());
        Assert.Equal(60, p.GetProperty("sinceSec").GetInt32());   // since the change, not the last report
        Assert.Equal("down", j.GetProperty("sites").GetProperty("TAIS").GetProperty("PCT").GetString());
    }

    [Fact]
    public void AnUnreportedLinkGoesStaleNotDown()
    {
        var st = new StddsStatus();
        st.Process(Tais("PCT", "Down", "Offline"), T0);
        Assert.Equal("stale", st.SiteState("TAIS", "PCT", T0.AddSeconds(StddsStatus.StaleSec)));
    }

    [Fact]
    public void AsdexAndTdlsSitesAndTheFaaLid()
    {
        var st = new StddsStatus();
        st.Process("<ns2:SurfaceMovementEventServiceStatus xmlns:ns2=\"x\"><serviceStatus>Available</serviceStatus><asdexLinks><asdexLink><name>KSTL_ASDE-X</name><linkStatus>Normal</linkStatus><linkMode>Online</linkMode><connections><connection><name>KSTL_ASDE-X_A</name><connectionStatus>Normal</connectionStatus><connectionState>Active</connectionState><connectionMode>Online</connectionMode></connection></connections></asdexLink></asdexLinks></ns2:SurfaceMovementEventServiceStatus>", T0);
        st.Process("<ns2:TowerDepartureEventServiceStatus xmlns:ns2=\"x\"><serviceStatus>Available</serviceStatus><tdlsLinks><tdlsLink><name>KMSP_TDLS</name><linkStatus>Normal</linkStatus><linkMode>Online</linkMode></tdlsLink></tdlsLinks><efstsLinks/></ns2:TowerDepartureEventServiceStatus>", T0);
        Assert.Equal("ok", st.SiteState("SMES", "KSTL", T0));
        Assert.Equal("ok", st.SiteState("SMES", "STL", T0));
        Assert.Equal("ok", st.SiteState("TDES", "KMSP", T0));
        Assert.Equal("tdls", st.Links(T0).Single(l => l.Service == "TDES").Kind);
    }

    [Fact]
    public void OtherIsmcMessagesAreIgnored()
    {
        var st = new StddsStatus();
        st.Process("<ns2:AssetMessage xmlns:ns2=\"x\"><a>1</a></ns2:AssetMessage>", T0);
        st.Process("not xml", T0);
        Assert.Equal(0, st.Messages);
    }
}
