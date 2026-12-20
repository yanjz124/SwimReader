using SwimServer;
using Xunit;

namespace SwimServer.Tests;

/// <summary>STARS emergency airport readout and Hospital list (TI 6191.409 §7.1-7.6), from NASR rows.</summary>
public class EmergencyAirportsTests
{
    static AirportInfo Apt(string id, string name, double lat, double lon, string site = "A", string use = "PU",
        string status = "O", double elev = 108, double magVar = -15) =>
        new(id, "K" + id, name, "", "MA", lat, lon, elev, magVar, "ZBW", "", site, use, status);

    static RunwayDef Rwy(string id, int len, int wid, string surf, string lgt) =>
        new(id, len, wid, surf, lgt, new List<RunwayEnd>());

    static List<EmergencyAirports.Field> Fields()
    {
        var apts = new[]
        {
            Apt("BVY", "BEVERLY RGNL", 42.584, -70.916),
            Apt("BOS", "GENERAL EDWARD LAWRENCE LOGAN INTL", 42.363, -71.006, elev: 19),
            Apt("6B6", "MINUTE MAN AIR FIELD", 42.460, -71.518),
            Apt("PVT", "SOMEONES PRIVATE STRIP", 42.5, -71.2, use: "PR"),
            Apt("CLO", "CLOSED FIELD", 42.5, -71.2, status: "CI"),
            Apt("1MA1", "BOSTON MEDICAL CENTER HELIPORT", 42.335, -71.073, site: "H", use: "PR", elev: 60),
            Apt("2MA2", "WBZ TV HELIPORT", 42.36, -71.15, site: "H", use: "PR"),
        };
        var rwys = new Dictionary<string, List<RunwayDef>>
        {
            ["BVY"] = new() { Rwy("16/34", 5001, 100, "ASPH-G", "MED"), Rwy("09/27", 4755, 100, "ASPH", "MED") },
            ["BOS"] = new() { Rwy("04R/22L", 10005, 150, "ASPH-CONC-G", "HIGH"), Rwy("H1", 60, 60, "CONC", "PERI") },
            ["6B6"] = new() { Rwy("03/21", 2770, 50, "ASPH", "NONE") },
            ["PVT"] = new() { Rwy("18/36", 2000, 40, "TURF", "") },
            ["1MA1"] = new() { Rwy("H1", 50, 50, "ROOFTOP", "PERI") },
            ["2MA2"] = new() { Rwy("H1", 40, 40, "CONC", "") },
        };
        var unicom = new Dictionary<string, string> { ["BVY"] = "122.950" };
        return EmergencyAirports.Build(apts, rwys, unicom);
    }

    [Fact]
    public void OnlyOperationalPublicAirportsAndHeliportsAreFields()
    {
        var ids = Fields().Select(f => f.Id).ToHashSet();
        Assert.Contains("BVY", ids);
        Assert.Contains("1MA1", ids);
        Assert.Contains("2MA2", ids);
        Assert.DoesNotContain("PVT", ids);
        Assert.DoesNotContain("CLO", ids);
    }

    [Fact]
    public void CategoryFollowsLongestHardRunway()
    {
        var f = Fields().ToDictionary(x => x.Id);
        Assert.Equal(1, f["BOS"].Category);
        Assert.Equal(2, f["BVY"].Category);
        Assert.Equal(4, f["6B6"].Category);
        Assert.Equal(0, f["1MA1"].Category);
        Assert.True(f["BOS"].Helipad);
        Assert.False(f["BVY"].Helipad);
    }

    [Fact]
    public void CategoryRequestReturnsFieldsThatTakeThatCategoryClosestFirst()
    {
        var fields = Fields();
        // Category 2 from near BVY: BVY (cat 2) and BOS (cat 1), not 6B6 (cat 4).
        var two = EmergencyAirports.Closest(fields, 42.55, -70.95, 2, false, 250).Select(x => x.f.Id).ToList();
        Assert.Equal(new[] { "BVY", "BOS" }, two);
        var one = EmergencyAirports.Closest(fields, 42.55, -70.95, 1, false, 250).Select(x => x.f.Id).ToList();
        Assert.Equal(new[] { "BOS" }, one);
        Assert.Contains("6B6", EmergencyAirports.Closest(fields, 42.55, -70.95, 4, false, 250).Select(x => x.f.Id));
        Assert.DoesNotContain("6B6", EmergencyAirports.Closest(fields, 42.55, -70.95, 4, true, 250).Select(x => x.f.Id));
        // Category 0: anything with a helipad; L drops the unlit one.
        var heli = EmergencyAirports.Closest(fields, 42.36, -71.1, 0, false, 250).Select(x => x.f.Id).ToList();
        Assert.Contains("2MA2", heli);
        Assert.Contains("BOS", heli);
        Assert.DoesNotContain("2MA2", EmergencyAirports.Closest(fields, 42.36, -71.1, 0, true, 250).Select(x => x.f.Id));
    }

    [Fact]
    public void ReadoutFollowsFigure7_1()
    {
        var bvy = Fields().Single(f => f.Id == "BVY");
        var lines = EmergencyAirports.Readout(bvy, 42.56, -70.95, helipad: false);
        Assert.StartsWith("BVY(BEVERLY)0108 ", lines[0]);
        Assert.Matches(@"^BVY\(BEVERLY\)0108 \d{3}/\d+\.\d\d$", lines[0]);
        Assert.Equal("16/34 5001x100/L/ASPHALT 122.950", lines[1]);
        // Under 1 nm: no bearing / range.
        Assert.Equal("BVY(BEVERLY)0108", EmergencyAirports.Readout(bvy, 42.584, -70.917, false)[0]);
    }

    [Fact]
    public void HeliportReadoutPrintsTheHelipad()
    {
        var h = Fields().Single(f => f.Id == "1MA1");
        var lines = EmergencyAirports.Readout(h, 42.335, -71.073, helipad: true);
        Assert.Equal("1MA1(BOSTON MEDIC)0060", lines[0]);
        Assert.Equal("H1 L/ROOFTOP", lines[1]);
    }

    [Fact]
    public void BearingIsMagnetic()
    {
        // Due north true with 15 W declination reads 015.
        var f = Fields().Single(x => x.Id == "BVY");
        Assert.Equal(15, EmergencyAirports.MagBearing(f, f.Lat - 0.5, f.Lon));
    }

    [Fact]
    public void HospitalsAreHospitalHeliportsNearby()
    {
        var list = EmergencyAirports.Hospitals(Fields(), 42.36, -71.06, 40, 20);
        var h = Assert.Single(list);
        Assert.Equal("BOSTON MEDICAL", h.Name);
        Assert.True(h.Helipad);
        Assert.True(h.Lit);
        Assert.Empty(EmergencyAirports.Hospitals(Fields(), 40.0, -75.0, 40, 20));
    }

    [Theory]
    [InlineData("ASPH-CONC-G", "ASPHALT")]
    [InlineData("CONC", "CONCRETE")]
    [InlineData("TURF", "TURF")]
    [InlineData("GRVL", "GRAVEL")]
    [InlineData("", "")]
    public void SurfaceWords(string code, string word) => Assert.Equal(word, EmergencyAirports.Surface(code));
}
