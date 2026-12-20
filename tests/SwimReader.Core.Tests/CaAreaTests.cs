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

    [Fact]
    public void OffTheCaptureBoxIsNearOrFar()
    {
        Assert.Equal(CaAreaType.Near, Map.Classify(At(5, 180), 5000).Type);     // above the glideslope box
        Assert.Equal(CaAreaType.Near, Map.Classify(At(5, 150), 1600).Type);     // 2.5 NM off the centerline
        Assert.Equal(CaAreaType.Near, Map.Classify(At(12, 180), 2000).Type);    // past the initiate point
        Assert.Equal(CaAreaType.Far, Map.Classify(At(5, 180), 9000).Type);      // high
        Assert.Equal(CaAreaType.Far, Map.Classify(At(30, 90), 2000).Type);      // distant
        Assert.Null(Map.Classify(At(12, 180), 2000).Tag);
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
