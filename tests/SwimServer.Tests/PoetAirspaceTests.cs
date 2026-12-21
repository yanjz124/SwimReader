using SwimServer;

namespace SwimServer.Tests;

/// <summary>POET airspace-based searches and volume charts over flown tracks (PoetAirspace).</summary>
public class PoetAirspaceTests
{
    private static readonly DateTime T0 = new(2026, 12, 3, 14, 0, 0, DateTimeKind.Utc);
    private static long Ms(DateTime t) => new DateTimeOffset(t).ToUnixTimeMilliseconds();

    // A flight going east along 38N, one point a minute, ZDC/32 then ZDC/34 then ZOB/48.
    private static FlownTracks.Seg Seg(int startMin = 0) => new()
    {
        O = "KIAD", D = "KORD", F = Ms(T0.AddMinutes(startMin)), L = Ms(T0.AddMinutes(startMin + 5)),
        P = new() { 3800000, -7800000, 350, 3800000, -7790000, 350, 3800000, -7780000, 350,
                    3800000, -7770000, 350, 3800000, -7760000, 350, 3800000, -7750000, 350 },
        Ow = new() { "ZDC/32", "ZDC/34", "ZOB/48" }, Oi = new() { 0, 0, 1, 1, 2, 2 },
        T = new() { 0, 60, 120, 180, 240, 300 },
    };

    private static Dictionary<string, List<FlownTracks.Seg>> Hour(params (string aid, FlownTracks.Seg seg)[] f) =>
        f.GroupBy(x => x.aid).ToDictionary(g => g.Key, g => g.Select(x => x.seg).ToList(), StringComparer.OrdinalIgnoreCase);

    private static PoetAirspace.Spec Spec(string json) => PoetAirspace.Parse(json)!;

    [Fact]
    public void ParseChecksTheAlgorithmTheItemsAndTheWindow()
    {
        Assert.Null(PoetAirspace.Parse("""{"alg":"fca","items":"X","from":"2026-12-03T14:00Z","to":"2026-12-03T15:00Z"}"""));
        Assert.Null(PoetAirspace.Parse("""{"alg":"sector","items":"","from":"2026-12-03T14:00Z","to":"2026-12-03T15:00Z"}"""));
        Assert.Null(PoetAirspace.Parse("""{"alg":"center","items":"ZDC","from":"2026-12-03T14:00Z","to":"2026-12-05T15:00Z"}"""));   // > 24 h
        Assert.Null(PoetAirspace.Parse("""{"alg":"area","from":"2026-12-03T14:00Z","to":"2026-12-03T15:00Z","poly":[[1,2],[3,4]]}"""));
        var s = Spec("""{"alg":"sector","items":"zob48, zdc032","or":false,"from":"2026-12-03T14:00Z","to":"2026-12-03T15:00Z"}""");
        Assert.False(s.Or);
        Assert.Equal(new[] { "ZOB48", "ZDC032" }, s.Items);
        Assert.Equal("ZDC/32", PoetAirspace.SectorKey("ZDC032"));
        Assert.Equal(T0, s.From);
    }

    [Fact]
    public void CenterAndSectorSearchesUseTheOwnerAndHonorAndOr()
    {
        var h = Hour(("UAL1", Seg()), ("DAL2", Seg(30)));
        var or = PoetAirspace.Find(Spec("""{"alg":"sector","items":"ZOB48,ZDC99","from":"2026-12-03T14:00Z","to":"2026-12-03T14:20Z"}"""), new[] { h }, new Dictionary<string, (double, double)>());
        var hit = Assert.Single(or);   // DAL2 is in ZOB48 only after 14:20
        Assert.Equal("UAL1", hit.Aid);
        Assert.Equal(T0.AddMinutes(4), hit.At);
        var and = PoetAirspace.Find(Spec("""{"alg":"sector","items":"ZOB48,ZDC99","or":false,"from":"2026-12-03T14:00Z","to":"2026-12-03T14:20Z"}"""), new[] { h }, new Dictionary<string, (double, double)>());
        Assert.Empty(and);
        var center = PoetAirspace.Find(Spec("""{"alg":"center","items":"ZDC,ZOB","or":false,"from":"2026-12-03T14:00Z","to":"2026-12-03T16:00Z"}"""), new[] { h }, new Dictionary<string, (double, double)>());
        Assert.Equal(2, center.Count);
        Assert.Equal(T0, center.Single(x => x.Aid == "UAL1").At);
    }

    [Fact]
    public void FixSearchMeasuresToTheLegBetweenPointsAndFiltersAltitude()
    {
        // A fix 2 NM north of the track, halfway between two one-minute points.
        var fixes = new Dictionary<string, (double, double)> { ["SWANN"] = (38.0333, -77.85) };
        var h = Hour(("UAL1", Seg()));
        Assert.Single(PoetAirspace.Find(Spec("""{"alg":"fix","items":"SWANN","nm":3,"from":"2026-12-03T14:00Z","to":"2026-12-03T15:00Z"}"""), new[] { h }, fixes));
        Assert.Empty(PoetAirspace.Find(Spec("""{"alg":"fix","items":"SWANN","nm":1,"from":"2026-12-03T14:00Z","to":"2026-12-03T15:00Z"}"""), new[] { h }, fixes));
        Assert.Empty(PoetAirspace.Find(Spec("""{"alg":"fix","items":"SWANN","nm":3,"altf":true,"amin":0,"amax":30000,"from":"2026-12-03T14:00Z","to":"2026-12-03T15:00Z"}"""), new[] { h }, fixes));
    }

    [Fact]
    public void AreaSearchFindsPointsInsideAndLegsThatCutACorner()
    {
        var h = Hour(("UAL1", Seg()));
        var box = """{"alg":"area","from":"2026-12-03T14:00Z","to":"2026-12-03T15:00Z","poly":[[37.9,-77.72],[38.1,-77.72],[38.1,-77.68],[37.9,-77.68]]}""";
        Assert.Equal(T0.AddMinutes(3), Assert.Single(PoetAirspace.Find(Spec(box), new[] { h }, new Dictionary<string, (double, double)>())).At);
        // A sliver between two points: no point inside, but the leg crosses it.
        var sliver = """{"alg":"area","from":"2026-12-03T14:00Z","to":"2026-12-03T15:00Z","poly":[[37.9,-77.86],[38.1,-77.86],[38.1,-77.84],[37.9,-77.84]]}""";
        Assert.Single(PoetAirspace.Find(Spec(sliver), new[] { h }, new Dictionary<string, (double, double)>()));
    }

    [Fact]
    public void VolumeIsTheMostFlightsAtOneMinuteOfEachBin()
    {
        var h = Hour(("UAL1", Seg()), ("DAL2", Seg(1)), ("AAL3", Seg(20)));
        var v = PoetAirspace.Volume(true, new List<string> { "ZDC32" }, T0, T0.AddMinutes(30), 15, new[] { h });
        // UAL1 is in ZDC/32 for minutes 0-1, DAL2 for 1-2: two at once at minute 1. AAL3 at 20-21.
        Assert.Equal(new[] { 2, 1 }, v["ZDC32"]);
        var c = PoetAirspace.Volume(false, new List<string> { "ZOB" }, T0, T0.AddMinutes(30), 30, new[] { h });
        Assert.Equal(new[] { 2 }, c["ZOB"]);
    }

    [Fact]
    public void AnOldIndexSpreadsPointTimesEvenly()
    {
        var s = Seg();
        s.T = null; s.Ow = null; s.Oi = null;
        Assert.Equal(Ms(T0.AddMinutes(5)), s.TimeAt(5));
        Assert.Equal(Ms(T0.AddMinutes(2)), s.TimeAt(2));
        Assert.Null(s.OwnerAt(0));
    }

    [Fact]
    public void FcaSpecNeedsAnAreaAndAFlowLineIsCrossed()
    {
        Assert.Null(PoetAirspace.Parse("""{"alg":"fca","from":"2026-12-03T14:00Z","to":"2026-12-03T15:00Z"}"""));
        var f = Spec("""{"alg":"fcalist","fca":"FCA_ZOB1","at":"2026-12-03T14:30Z","from":"2026-12-03T14:00Z","to":"2026-12-03T15:00Z"}""");
        Assert.Equal("FCA_ZOB1", f.Fca);
        Assert.Equal(T0.AddMinutes(30), f.At);
        // A north-south line at 77.75W, crossed between minutes 2 and 3 (77.8W to 77.7W).
        var line = f with { Alg = "area", Line = true, Poly = new() { new[] { 37.0, -77.75 }, new[] { 39.0, -77.75 } } };
        var hit = Assert.Single(PoetAirspace.Find(line, new[] { Hour(("UAL1", Seg())) }, new Dictionary<string, (double, double)>()));
        Assert.Equal(T0.AddMinutes(2), hit.At);
    }
}

public class FcaHistoryTests : IDisposable
{
    private readonly string _dir = Path.Combine(Path.GetTempPath(), "fca-test-" + Guid.NewGuid().ToString("N"));
    public void Dispose() { try { Directory.Delete(_dir, true); } catch { } }
    private static readonly DateTime T0 = new(2026, 12, 3, 14, 0, 0, DateTimeKind.Utc);

    private static FcaHistory.Rec Area(string id, string name, DateTime updated, int floor = 100) =>
        new(id, name, "FCA", "WEATHER", "ACTIVE", "DCC", T0, T0.AddHours(4), floor * 100, 60000, "polygon",
            new() { new[] { 38.0, -78.0 }, new[] { 39.0, -78.0 }, new[] { 39.0, -77.0 } }, 12, updated);

    [Fact]
    public void RecordsChangesOnlyAndFindsAreasInForce()
    {
        var h = new FcaHistory(_dir);
        Assert.Equal(1, h.Record(new[] { Area("A1", "FCA_ZOB1", T0) }, T0));
        Assert.Equal(0, h.Record(new[] { Area("A1", "FCA_ZOB1", T0.AddMinutes(1)) }, T0.AddMinutes(1)));   // same definition
        Assert.Equal(1, h.Record(new[] { Area("A1", "FCA_ZOB1", T0.AddMinutes(30), floor: 240) }, T0.AddMinutes(30)));
        h.Record(new[] { Area("B2", "FEA_LANNA", T0.AddMinutes(40)) }, T0.AddMinutes(40));

        var all = h.Find("", T0, T0.AddHours(1));
        Assert.Equal(2, all.Count);
        Assert.Equal(24000, all.Single(r => r.Id == "A1").FloorFt);          // the latest copy
        Assert.Single(h.Find("fca_*", T0, T0.AddHours(1)));
        Assert.Empty(h.Find("", T0.AddHours(5), T0.AddHours(6)));             // ended at T0+4h
        Assert.Equal(10000, h.AsOf("A1", T0.AddMinutes(10))!.FloorFt);       // as defined then
        Assert.Equal(24000, h.AsOf("A1", T0.AddHours(2))!.FloorFt);
        Assert.Equal("2026-12-03", h.FirstDay());
    }
}

