using SwimServer;
using Xunit;

public class TcfTests
{
    // Shaped like aviationweather.gov /api/data/tcf?format=geojson (one 2026 issuance, trimmed).
    const string Json = """
        {"type":"FeatureCollection","features":[
          {"type":"Feature","properties":{"validTime":"20260715_2100","issueTime":"20260715_1700","coverage":"sparse","confidence":"high","tops":"340","labelpos":[-103.2,37.8],"data":"tcf"},
           "geometry":{"type":"Polygon","coordinates":[[[-105.5,37],[-105.1,37],[-105,36.9],[-105.9,34.6],[-105.5,37]]]}},
          {"type":"Feature","properties":{"validTime":"20260715_2300","issueTime":"20260715_1700","coverage":"medium","confidence":"high","tops":">400","labelpos":[-96.4,29.1],"data":"tcf"},
           "geometry":{"type":"Polygon","coordinates":[[[-95.4,29.1],[-95.7,28.8],[-96,28.6],[-95.4,29.1]]]}},
          {"type":"Feature","properties":{"validTime":"20260716_0100","coverage":"sparse","confidence":"high","tops":390},
           "geometry":{"type":"Point","coordinates":[-95.4,29.1]}}
        ],"validTimes":["20260715_2100","20260715_2300","20260716_0100"],"issueTime":"20260715_1700","canTimes":[]}
        """;

    [Fact]
    public void Parses_issue_valid_times_and_polygons()
    {
        var p = Tcf.Parse(Json)!;
        Assert.Equal("2026-07-15T17:00:00Z", p.Issue);
        Assert.Equal(new[] { "2026-07-15T21:00:00Z", "2026-07-15T23:00:00Z", "2026-07-16T01:00:00Z" }, p.Valid);
        Assert.Equal(2, p.Areas.Count);   // the Point feature is skipped
        var a = p.Areas[0];
        Assert.Equal("2026-07-15T21:00:00Z", a.Valid);
        Assert.Equal("sparse", a.Coverage);
        Assert.Equal("high", a.Confidence);
        Assert.Equal("340", a.Tops);
        Assert.Equal(new[] { -103.2, 37.8 }, a.Label);
        Assert.Equal(5, a.Ring.Count);
        Assert.Equal(">400", p.Areas[1].Tops);
    }

    [Fact]
    public void Off_season_collection_is_empty_not_a_failure()
    {
        var p = Tcf.Parse("""{"type":"FeatureCollection","features":[],"validTimes":["20261221_0800"],"issueTime":"20261221_0400","canTimes":[]}""");
        Assert.NotNull(p);
        Assert.Empty(p!.Areas);
        Assert.Equal("2026-12-21T04:00:00Z", p.Issue);
    }

    [Theory]
    [InlineData("not json")]
    [InlineData("""{"status":"error"}""")]
    public void Bad_text_is_null(string text) => Assert.Null(Tcf.Parse(text));

    [Theory]
    [InlineData("20260715_2100", "2026-07-15T21:00:00Z")]
    [InlineData("2026-07-15", null)]
    [InlineData(null, null)]
    public void IsoTime_reads_awc_stamps(string? s, string? iso) => Assert.Equal(iso, Tcf.IsoTime(s));
}
