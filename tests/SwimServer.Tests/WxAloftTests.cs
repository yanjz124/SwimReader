using SwimServer;
using Xunit;

public class WxAloftTests
{
    static readonly DateTime Now = new(2026, 12, 21, 3, 0, 0, DateTimeKind.Utc);

    // Shaped like the FD text product (values made up).
    const string Fd = """
        000
        FBUS31 KWNO 210156
        FD1US1
        DATA BASED ON 210000Z
        VALID 210600Z   FOR USE 0200-0900Z. TEMPS NEG ABV 24000

        FT  3000    6000    9000   12000   18000   24000  30000  34000  39000
        ABI      2109+12 2616+02 2620-04 2635-17 2652-28 274943 276353 277061
        BHM 2510 2307+08 2616+02 2620-04 2635-17 2652-28 274943 760553 779960
        DEN              9900-05 2620-04 2635-17 2652-28 274943 276353 277061
        """;

    [Fact]
    public void ParsesTimesLevelsAndStations()
    {
        var p = WxAloft.ParseFd(Fd, Now);
        Assert.Equal(new DateTime(2026, 12, 21, 0, 0, 0, DateTimeKind.Utc), p.Based);
        Assert.Equal(new DateTime(2026, 12, 21, 6, 0, 0, DateTimeKind.Utc), p.Valid);
        Assert.Equal(new DateTime(2026, 12, 21, 2, 0, 0, DateTimeKind.Utc), p.UseFrom);
        Assert.Equal(new DateTime(2026, 12, 21, 9, 0, 0, DateTimeKind.Utc), p.UseTo);
        Assert.Equal(new[] { 3000, 6000, 9000, 12000, 18000, 24000, 30000, 34000, 39000 }, p.LevelsFt);
        Assert.Equal(new[] { "ABI", "BHM", "DEN" }, p.Stations.Select(s => s.Id));
    }

    [Fact]
    public void BlankLowLevelsAlignGroupsToTheHighestLevels()
    {
        var p = WxAloft.ParseFd(Fd, Now);
        var abi = p.Stations.Single(s => s.Id == "ABI");
        Assert.Equal(6000, abi.Levels[0].Ft);
        Assert.Equal(210, abi.Levels[0].Dir);
        Assert.Equal(9, abi.Levels[0].Spd);
        Assert.Equal(12, abi.Levels[0].Temp);
        var den = p.Stations.Single(s => s.Id == "DEN");
        Assert.Equal(9000, den.Levels[0].Ft);
        Assert.True(den.Levels[0].LightVariable);
        Assert.Equal(-5, den.Levels[0].Temp);
    }

    [Fact]
    public void DecodesTheHundredKnotFormAndNegativeHighTemps()
    {
        var p = WxAloft.ParseFd(Fd, Now);
        var bhm = p.Stations.Single(s => s.Id == "BHM");
        var at34 = bhm.Levels.Single(l => l.Ft == 34000);
        Assert.Equal(260, at34.Dir);       // 76 - 50 = 26
        Assert.Equal(105, at34.Spd);       // 05 + 100
        Assert.Equal(-53, at34.Temp);
        var at39 = bhm.Levels.Single(l => l.Ft == 39000);
        Assert.Equal(270, at39.Dir);
        Assert.Equal(199, at39.Spd);       // 7799: 199 kt or more
        Assert.Equal(-60, at39.Temp);
        var at3 = bhm.Levels.Single(l => l.Ft == 3000);
        Assert.Null(at3.Temp);             // no temperature at 3,000 ft
        Assert.Equal(250, at3.Dir);
    }

    [Fact]
    public void RejectsNonWindGroups()
    {
        Assert.Null(WxAloft.Decode("ABCD", 3000));
        Assert.Null(WxAloft.Decode("0010", 3000));   // direction 00 is not a wind
        Assert.NotNull(WxAloft.Decode("3610", 3000));
    }

    [Fact]
    public void ParsesSigmetsAndDropsAirmetsAndExpired()
    {
        const string json = """
        [
          {"airSigmetType":"SIGMET","hazard":"CONVECTIVE","seriesId":"45C","receiptTime":"2026-12-21T01:55:00.000Z",
           "validTimeFrom":1797818100,"validTimeTo":1797832500,
           "rawAirSigmet":"WSUS32 KKCI 210155\nSIGC\nCONVECTIVE SIGMET 45C\nVALID UNTIL 0355Z\nKS OK\nFROM 30E ICT-40SW TUL\nAREA SEV TS MOV FROM 24025KT. TOPS ABV FL450.",
           "coords":[{"lat":37.6,"lon":-96.7},{"lat":35.8,"lon":-96.4},{"lat":36.0,"lon":-98.0}]},
          {"airSigmetType":"AIRMET","hazard":"TURB","rawAirSigmet":"AIRMET TANGO","validTimeTo":1797832500},
          {"airSigmetType":"SIGMET","hazard":"TURB","rawAirSigmet":"SIGMET NOVEMBER 2 VALID UNTIL 0100Z","validTimeTo":1797811200}
        ]
        """;
        var items = WxAloft.ParseAirSigmet(json, Now);
        var s = Assert.Single(items);
        Assert.Equal("WST SIGMET", s.Header);
        Assert.StartsWith("CONVECTIVE SIGMET 45C VALID UNTIL 0355Z", s.Text);
        Assert.Equal(3, s.Coords.Count);
        Assert.Equal(37.6, s.Coords[0][0]);
        Assert.Equal(new DateTime(2026, 12, 21, 1, 55, 0, DateTimeKind.Utc), s.Receipt);
    }

    [Fact]
    public void ParsesCwaFromGeoJson()
    {
        const string json = """
        {"type":"FeatureCollection","features":[
          {"type":"Feature","properties":{"cwsu":"ZDC","seriesId":"101","validTimeFrom":"2026-12-21T02:00:00Z",
            "validTimeTo":"2026-12-21T04:00:00Z","cwaText":"ZDC1 CWA 210200\nZDC CWA 101 VALID UNTIL 210400\nFROM 20N DCA-..."},
           "geometry":{"type":"Polygon","coordinates":[[[-77.0,39.2],[-76.5,38.9],[-77.3,38.6],[-77.0,39.2]]]}}
        ]}
        """;
        var c = Assert.Single(WxAloft.ParseCwa(json, Now));
        Assert.Equal("CWA", c.Header);
        Assert.Equal("ZDC", c.Cwsu);
        Assert.StartsWith("ZDC1 CWA 210200", c.Text);
        Assert.Equal(4, c.Coords.Count);
        Assert.Equal(39.2, c.Coords[0][0]);
        Assert.Equal(-77.0, c.Coords[0][1]);
    }

    [Fact]
    public void BodyDropsTheWmoHeading()
    {
        Assert.Equal("SIGMET NOVEMBER 2 VALID UNTIL 0100Z",
            WxAloft.Body("WSUS01 KKCI 210000\nSFON WS 210000\nSIGMET NOVEMBER 2\nVALID UNTIL 0100Z", "SIGMET"));
    }
}
