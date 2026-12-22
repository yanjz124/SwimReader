using SwimServer;
using Xunit;

public class WxAloftTests
{
    static readonly DateTime Now = new(2026, 12, 21, 3, 0, 0, DateTimeKind.Utc);

    // One point as Open-Meteo answers it (values made up): two hours, ground at 1,000 m, so 925
    // and 850 hPa are under or too close to the terrain.
    const string Winds = """
        [{"latitude":39.0,"longitude":-104.5,"elevation":1000,"hourly":{
          "time":["2026-12-21T03:00","2026-12-21T04:00"],
          "wind_speed_925hPa":[9,9],"wind_direction_925hPa":[200,200],"temperature_925hPa":[9,9],
          "wind_speed_850hPa":[9,9],"wind_direction_850hPa":[200,200],"temperature_850hPa":[9,9],
          "wind_speed_700hPa":[0.2,19.6],"wind_direction_700hPa":[227,230],"temperature_700hPa":[4.4,4.0],
          "wind_speed_250hPa":[129.8,null],"wind_direction_250hPa":[272,270],"temperature_250hPa":[-50.5,-50]}}]
        """;

    [Fact]
    public void ParsesTheGridAndDropsLevelsNearTheGround()
    {
        var g = WxAloft.ParseWinds(Winds)!;
        Assert.Equal(new[] { Now, Now.AddHours(1) }, g.Hours);
        var p = Assert.Single(g.Points);
        Assert.Equal(new[] { 9880, 34000 }, p.ByHour[0].Select(l => l.Ft));
        Assert.True(p.ByHour[0][0].LightVariable);
        Assert.Equal(new WxAloft.WindLevel(34000, 272, 130, -50, false), p.ByHour[0][1]);
        Assert.Equal(new WxAloft.WindLevel(9880, 230, 20, 4, false), Assert.Single(p.ByHour[1]));   // null at 250
    }

    [Fact]
    public void PicksTheNearestHour_AndNoneOnceTheGridHasRunOut()
    {
        var g = WxAloft.ParseWinds(Winds)!;
        Assert.Equal(0, WxAloft.HourIndex(g, Now.AddMinutes(20)));
        Assert.Equal(1, WxAloft.HourIndex(g, Now.AddMinutes(50)));
        Assert.Equal(-1, WxAloft.HourIndex(g, Now.AddHours(4)));
    }

    [Fact]
    public void AnErrorAnswerIsNoWinds()
    {
        Assert.Null(WxAloft.ParseWinds("""{"error":true,"reason":"limit"}"""));
        Assert.Null(WxAloft.ParseWinds("<html>"));
        Assert.Null(WxAloft.ParseWinds("[]"));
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

    [Fact]
    public void WindGridIsTwoDegreesAndAPieceAsksOnlyForItsPoints()
    {
        var pts = WxAloft.WindGridPoints();
        Assert.Equal(14 * 30, pts.Count);
        Assert.Contains((38.0, -77.0), pts);
        var url = WxAloft.WindUrl(Now, pts.Take(2));
        Assert.Contains("latitude=24,24&", url);
        Assert.Contains("longitude=-125,-123&", url);
    }
}
