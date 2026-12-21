using SwimReader.Server.Ca;

namespace SwimReader.Core.Tests;

// CA area types (TI 6191.409 §2.16.3) and the type 1 / type 2 zones they are tagged with (§8.4).
public class CaAreaTests
{
    // Runway 36 at a made-up KBOS: threshold at 42N 71W, landing north, so final is to the south.
    private static readonly RunwayEnd Rwy36 = new("KBOS", "36", 42.0, -71.0, 20, 360);
    private static readonly GeoPoint Thr = new(42.0, -71.0);
    private static GeoPoint At(double nm, double bearing) => Thr.FromPoint(nm, bearing);
    private static readonly CaAreaMap Map = new(new[] { Rwy36 });

    [Fact]
    public void ShortFinalAndTheRunwayAreType1()
    {
        var a = Map.Classify(At(0.5, 180), 300);
        Assert.Equal(CaAreaType.Runway, a.Type);
        Assert.Equal("BOS 36 1", a.Tag);
        Assert.Equal(CaAreaType.Runway, Map.Classify(At(1.5, 0), 100).Type);    // down the runway
    }

    [Fact]
    public void FinalBetweenCutoffAndInitiateIsType2()
    {
        var a = Map.Classify(At(5, 180), 1600);
        Assert.Equal(CaAreaType.Approach, a.Type);
        Assert.Equal("BOS 36 2", a.Tag);
        Assert.Equal(CaAreaType.Approach, Map.Classify(At(9.5, 180), 3000).Type);
    }

    // Parallel finals join 12-20 NM out, so type 2 reaches 20 NM and widens past 10 NM.
    [Fact]
    public void Type2ReachesTheJoinPointAndWidens()
    {
        var a15 = Map.Classify(At(15, 180), 4000);
        Assert.Equal(CaAreaType.Approach, a15.Type);
        Assert.Equal("BOS 36 2", a15.Tag);
        Assert.Equal(CaAreaType.Approach, Map.Classify(At(19, 180), 6000).Type);  // past 15 NM, so not "near"
        Assert.Equal(CaAreaType.Approach, Map.Classify(At(18, 180).FromPoint(1.3, 90), 5000).Type); // turning on
        Assert.Equal(CaAreaType.Near, Map.Classify(At(8, 180).FromPoint(1.3, 90), 2500).Type);     // 1 NM wide inside 10
        Assert.Equal(1.0, CaAreaMap.Type2HalfWidth(5));
        Assert.Equal(1.25, CaAreaMap.Type2HalfWidth(15), 3);
        Assert.Equal(1.5, CaAreaMap.Type2HalfWidth(20), 3);
    }

    // 7110.65 5-5-4 allows 2.5 NM only within 10 NM of the runway.
    [Fact]
    public void OuterType2KeepsThreeMiles()
    {
        Assert.Equal(2.5, CaAreaMap.LateralNm(Map.Classify(At(8, 180), 2500)));
        Assert.Equal(3.0, CaAreaMap.LateralNm(Map.Classify(At(15, 180), 4000)));
    }

    // Two aircraft side by side on parallel finals 1 NM apart, 15 NM out: inside both type 2 zones,
    // so the default (type 2 SET) suppresses the pair on the scope. Before, 15 NM was type 3.
    [Fact]
    public void SideBySideParallelFinalsAreInTheirZones()
    {
        var left = new RunwayEnd("KATL", "27L", 33.6, -84.4, 1000, 270);
        var right = new RunwayEnd("KATL", "27R", 33.6, -84.4, 1000, 270) with { Lat = 33.6 - 1.0 / 60 };
        var map = new CaAreaMap(new[] { left, right });
        var thrL = new GeoPoint(left.Lat, left.Lon);
        var thrR = new GeoPoint(right.Lat, right.Lon);
        var a = map.Classify(thrL.FromPoint(15, 90), 5000);
        var b = map.Classify(thrR.FromPoint(15, 90), 4000);
        Assert.Equal(CaAreaType.Approach, a.Type);
        Assert.Equal(CaAreaType.Approach, b.Type);
        Assert.NotNull(a.Tag);
        Assert.NotNull(b.Tag);
    }

    [Fact]
    public void OffTheCaptureBoxIsNearOrFar()
    {
        Assert.Equal(CaAreaType.Near, Map.Classify(At(5, 180), 5000).Type);     // above the glideslope box
        Assert.Equal(CaAreaType.Near, Map.Classify(At(5, 150), 1600).Type);     // 2.5 NM off the centerline
        Assert.Equal(CaAreaType.Far, Map.Classify(At(22, 180), 4000).Type);     // past the initiate point
        Assert.Equal(CaAreaType.Far, Map.Classify(At(5, 180), 9000).Type);      // high
        Assert.Equal(CaAreaType.Far, Map.Classify(At(30, 90), 2000).Type);      // distant
        Assert.Null(Map.Classify(At(22, 180), 4000).Tag);
    }

    [Fact]
    public void PrivateStripsGetNoZonesAndOnlyALeadingKIsDropped()
    {
        var map = new CaAreaMap(new[] { new RunwayEnd("00CA", "04", 42.0, -71.0, 0, 360) });
        Assert.Equal(CaAreaType.Far, map.Classify(At(0.5, 180), 300).Type);
        Assert.Empty(map.ZoneList());
        Assert.Equal("PANC", CaAreaMap.Lid("PANC"));
        Assert.Equal("BOS", CaAreaMap.Lid("KBOS"));
        Assert.Equal(new[] { "36" }, Map.ZoneList()["BOS"].Rwys);
    }

    [Fact]
    public void StandardsFollowJo7110()
    {
        Assert.Equal(1.0, CaAreaMap.LateralNm(CaAreaType.Runway));
        Assert.Equal(2.5, CaAreaMap.LateralNm(CaAreaType.Approach));
        Assert.Equal(3.0, CaAreaMap.LateralNm(CaAreaType.Near));
        Assert.Equal(3.0, CaAreaMap.LateralNm(CaAreaType.Far));
    }

    private static Aircraft Plane(GeoPoint p, int track) => new()
    {
        Guid = Guid.NewGuid(),
        Location = p,
        Altitude = new Altitude { TrueAltitude = 3000, AltitudeType = AltitudeType.Pressure },
        GroundSpeed = 200,
        GroundTrack = track,
        Owned = true,
        Associated = true,
    };

    [Fact]
    public void APairUsesTheSmallerOfItsTwoStandards()
    {
        var a = Plane(Thr, 90);
        var b = Plane(At(2, 90), 270);                 // 2 NM apart, closing, same altitude
        var ca = new ConflictAlertSystem();
        ca.Calculate(new List<Aircraft> { a, b }, new Radar());
        Assert.True(a.ConflictAlert);                  // flat 3 NM (no area map): conflict

        ca.LateralFor = x => ReferenceEquals(x, a) ? 1.0 : 3.0;
        ca.Calculate(new List<Aircraft> { a, b }, new Radar());
        Assert.False(a.ConflictAlert);                 // one is in a type 1 area: 1 NM applies

        ca.LateralFor = _ => 2.5;
        ca.Calculate(new List<Aircraft> { a, b }, new Radar());
        Assert.True(b.ConflictAlert);
    }
}
