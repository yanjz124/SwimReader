
namespace SwimServer.Tests;

public class TbfmDeparturesTests
{
    static readonly DateTime Now = new(2026, 12, 20, 15, 0, 0, DateTimeKind.Utc);
    static DateTime T(int min) => Now.AddMinutes(min);

    static TbfmDepartures.Flight F(string acid, DateTime? etd = null, DateTime? sdt = null,
        DateTime? atd = null, string? fps = null, string? csp = null, DateTime? sta = null, string? ctr = null) =>
        new(acid, "ORD", "B738", etd, sdt, csp, sta, ctr, fps, atd);

    [Theory]
    [InlineData(0, "in")]
    [InlineData(-2, "in")]
    [InlineData(1, "in")]
    [InlineData(-3, "early")]
    [InlineData(2, "late")]
    public void ConformanceWindowIsInclusiveWholeMinutes(int offset, string want)
    {
        var f = F("AAL1", sdt: T(0), atd: T(offset).AddSeconds(45));
        var (off, c) = TbfmDepartures.Conform(f, 2, 1);
        Assert.Equal(offset, off);
        Assert.Equal(want, c);
    }

    [Fact]
    public void NoReleaseTimeIsNotJudged() =>
        Assert.Equal("none", TbfmDepartures.Conform(F("AAL1", atd: T(0)), 2, 1).Conformance);

    [Fact]
    public void FlightsSortIntoThePaneLists()
    {
        var b = TbfmDepartures.Build(new[]
        {
            F("UNS1", etd: T(20)),
            F("FAR", etd: T(200)),                       // past the display window
            F("OLD", etd: T(-60)),                       // stale
            F("SCH2", etd: T(5), sdt: T(12)),
            F("SCH1", etd: T(5), sdt: T(8)),
            F("DEP1", sdt: T(-10), atd: T(-9)),
            F("DEP2", sdt: T(-20), fps: "DEPARTED"),     // departed, no time from TFMS
            F("GONE", sdt: T(-200), atd: T(-190)),       // past the departed window
        }, Now, aheadMin: 90, backMin: 60);
        Assert.Equal(new[] { "UNS1" }, b.Unscheduled.Select(f => f.Acid));
        Assert.Equal(new[] { "SCH1", "SCH2" }, b.Scheduled.Select(f => f.Acid));
        Assert.Equal(new[] { "DEP1", "DEP2" }, b.Departed.Select(d => d.F.Acid));
        Assert.Equal("in", b.Departed[0].Conformance);
        Assert.Equal("none", b.Departed[1].Conformance);
    }

    [Fact]
    public void MergeTakesTheReleaseFromTheRecordThatCarriesIt()
    {
        var m = TbfmDepartures.Merge("DAL5", new[]
        {
            F("DAL5", etd: T(10), csp: "UPSTREAM", sta: T(30), ctr: "ZOB"),
            F("DAL5", etd: T(10), sdt: T(14), csp: "CSPFX", sta: T(40), ctr: "ZNY"),
        });
        Assert.Equal(T(14), m.Sdt);
        Assert.Equal("CSPFX", m.Csp);
        Assert.Equal("ZNY", m.Center);
    }

    [Fact]
    public void WithoutAReleaseTheCspIsTheEarliestConstraint()
    {
        var m = TbfmDepartures.Merge("DAL5", new[]
        {
            F("DAL5", etd: T(10), csp: "LATER", sta: T(50), ctr: "ZNY"),
            F("DAL5", etd: T(10), csp: "FIRST", sta: T(30), ctr: "ZOB", fps: "DEPARTED"),
        });
        Assert.Null(m.Sdt);
        Assert.Equal("FIRST", m.Csp);
        Assert.Equal("DEPARTED", m.Fps);
    }
}
