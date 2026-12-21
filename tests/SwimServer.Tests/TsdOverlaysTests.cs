using SwimServer;
using Xunit;

public class TsdOverlaysTests
{
    [Theory]
    [InlineData("VORTAC", "H", "H")]
    [InlineData("VOR/DME", "VH", "H")]
    [InlineData("VOR/DME", "VL", "L")]
    [InlineData("VOR", "T", "T")]
    [InlineData("NDB", "", "O")]
    [InlineData("TACAN", "", "O")]
    [InlineData("FAN MARKER", "", null)]
    [InlineData("VOT", "", null)]
    [InlineData("MARINE NDB", "", null)]
    public void Navaid_class_from_service_volume(string type, string alt, string? cls)
        => Assert.Equal(cls, TsdOverlays.NavClass(type, alt));

    [Theory]
    [InlineData("IAP", "")]
    [InlineData("ENROUTE LOW,STAR", "AE")]
    [InlineData("SID,ENROUTE HIGH", "DE")]
    [InlineData("MILITARY SID", "D")]
    [InlineData("SPECIAL DP", "D")]
    [InlineData("MILITARY STAR,IAP", "A")]
    [InlineData("CONTROLLER LOW", "")]
    public void Fix_classes_from_charts(string charts, string cls)
        => Assert.Equal(cls, TsdOverlays.FixClasses(charts));

    [Fact]
    public void Reads_nasr_csv_rows()
    {
        var nav = Path.GetTempFileName();
        var fix = Path.GetTempFileName();
        try
        {
            File.WriteAllText(nav, "\"NAV_ID\",\"NAV_TYPE\",\"LAT_DECIMAL\",\"LONG_DECIMAL\",\"ALT_CODE\"\n"
                + "\"DCA\",\"VOR/DME\",38.85,-77.03,\"T\"\n\"AA\",\"FAN MARKER\",47,-96,\"\"\n");
            File.WriteAllText(fix, "\"FIX_ID\",\"LAT_DECIMAL\",\"LONG_DECIMAL\",\"CHARTS\"\n"
                + "\"AAALL\",42.12,-71.14,\"IAP\"\n\"BUCKO\",39.1,-77.5,\"ENROUTE LOW,STAR\"\n");
            var n = Assert.Single(TsdOverlays.ReadNavaids(nav));
            Assert.Equal(("DCA", "T"), (n.Id, n.Cls));
            var f = Assert.Single(TsdOverlays.ReadFixes(fix));
            Assert.Equal(("BUCKO", "AE", 39.1), (f.Id, f.Cls, f.Lat));
        }
        finally { File.Delete(nav); File.Delete(fix); }
    }

    [Theory]
    [InlineData("0", "FT", "SFC", "SFC")]
    [InlineData("5000", "FT", "MSL", "5000")]
    [InlineData("1500", "FT", "AGL", "1500 AGL")]
    [InlineData("180", "FL", "STD", "FL180")]
    [InlineData("-9998", "", "UNL", "UNL")]
    public void Altitude_prints_like_the_chart(string val, string uom, string code, string text)
        => Assert.Equal(text, TsdOverlays.Altitude(val, uom, code));

    [Fact]
    public void Sua_keeps_us_drawn_types_and_outer_ring()
    {
        const string json = """
            {"type":"FeatureCollection","features":[
             {"type":"Feature","properties":{"NAME":"ABEL EAST MOA","TYPE_CODE":"MOA","LOWER_VAL":"5000","LOWER_UOM":"FT","LOWER_CODE":"MSL","UPPER_VAL":"13000","UPPER_UOM":"FT","UPPER_CODE":"MSL","TIMESOFUSE":"INTERMITTENT BY NOTAM","COUNTRY":"UNITED STATES"},
              "geometry":{"type":"Polygon","coordinates":[[[-117,35],[-116,35],[-116,36],[-117,35]],[[-116.5,35.2],[-116.4,35.2],[-116.4,35.3],[-116.5,35.2]]]}},
             {"type":"Feature","properties":{"NAME":"CYD-101","TYPE_CODE":"D","COUNTRY":"CANADA"},"geometry":{"type":"Polygon","coordinates":[[[-80,45],[-79,45],[-79,46],[-80,45]]]}},
             {"type":"Feature","properties":{"NAME":"CYR-1","TYPE_CODE":"R","COUNTRY":"CANADA"},"geometry":{"type":"Polygon","coordinates":[[[-80,45],[-79,45],[-79,46],[-80,45]]]}},
             {"type":"Feature","properties":{"NAME":"R-2508","TYPE_CODE":"R","LOWER_VAL":"0","LOWER_CODE":"SFC","UPPER_VAL":"-9998","UPPER_CODE":"UNL","COUNTRY":"UNITED STATES"},
              "geometry":{"type":"MultiPolygon","coordinates":[[[[-118,35],[-117,35],[-117,36],[-118,35]]]]}}
            ]}
            """;
        var list = TsdOverlays.ParseSua(json);
        Assert.Equal(2, list.Count);
        Assert.Equal(("ABEL EAST MOA", "MOA", "5000", "13000"), (list[0].Name, list[0].Type, list[0].Lower, list[0].Upper));
        Assert.Equal(4, list[0].Ring.Count);
        Assert.Equal(("R", "SFC", "UNL"), (list[1].Type, list[1].Lower, list[1].Upper));
    }
}
