using SwimServer;
using Xunit;

public class ConflictProbeTests
{
    // 1 degree of latitude is 60 NM; at the equator a degree of longitude is too.
    static ConflictProbe.Track T(string k, double lat, double lon, double alt, double vx, double vy,
        double? cleared = null, bool nonRvsm = false) =>
        new(k, lat, lon, alt, cleared, vx, vy, nonRvsm);

    [Fact]
    public void HeadOnAtTheSameAltitudeIsRed()
    {
        // 60 NM apart, closing at 960 kt: they meet after 3.75 min.
        var a = T("AAL1", 0, 0, 35000, 480, 0);
        var b = T("DAL2", 0, 1, 35000, -480, 0);
        var c = Assert.Single(ConflictProbe.Probe(a, new[] { a, b }));
        Assert.True(c.Red);
        Assert.Equal("DAL2", c.Other);
        Assert.InRange(c.MinNm, 0, 1.5);   // sampled every 10 s at 16 NM/min
        // The 5 NM ring is broken 55 NM into the closure.
        Assert.InRange(c.StartSec, 200, 210);
    }

    [Fact]
    public void ThousandFeetApartBelowFl410IsNoConflict()
    {
        var a = T("AAL1", 0, 0, 35000, 480, 0);
        var b = T("DAL2", 0, 1, 36000, -480, 0);
        Assert.Empty(ConflictProbe.Probe(a, new[] { b }));
    }

    [Fact]
    public void AboveFl410TwoThousandFeetAreNeeded()
    {
        var a = T("AAL1", 0, 0, 43000, 480, 0);
        var b = T("DAL2", 0, 1, 44000, -480, 0);
        Assert.Single(ConflictProbe.Probe(a, new[] { b }));
    }

    [Fact]
    public void NonRvsmAtFl290AndAboveNeedsTwoThousandFeet()
    {
        var a = T("N1", 0, 0, 33000, 300, 0, nonRvsm: true);
        var b = T("DAL2", 0, 1, 34000, -480, 0);
        Assert.Single(ConflictProbe.Probe(a, new[] { b }));
        Assert.Empty(ConflictProbe.Probe(T("N1", 0, 0, 33000, 300, 0), new[] { b }));
    }

    [Fact]
    public void PassingBetweenFiveAndTwelveMilesIsYellow()
    {
        // Parallel, opposite directions, 8 NM apart laterally.
        var a = T("AAL1", 0, 0, 35000, 480, 0);
        var b = T("DAL2", 8.0 / 60, 1, 35000, -480, 0);
        var c = Assert.Single(ConflictProbe.Probe(a, new[] { b }));
        Assert.False(c.Red);
        Assert.InRange(c.MinNm, 7.5, 8.5);
    }

    [Fact]
    public void ClimbIntoTheOtherAltitudeIsFound()
    {
        // A climbs from FL300 to FL350 at 2,000 fpm; B level at FL350 coming the other way.
        var a = T("AAL1", 0, 0, 30000, 480, 0, cleared: 35000);
        var b = T("DAL2", 0, 1, 35000, -480, 0);
        Assert.True(Assert.Single(ConflictProbe.Probe(a, new[] { b })).Red);
        // Level at FL300 it would pass 5,000 ft below.
        Assert.Empty(ConflictProbe.Probe(T("AAL1", 0, 0, 30000, 480, 0), new[] { b }));
    }

    [Fact]
    public void AltitudeStopsAtTheClearedAltitude()
    {
        var a = T("AAL1", 0, 0, 30000, 0, 0, cleared: 33000);
        Assert.Equal(32000, ConflictProbe.At(a, 60).Alt, 0);
        Assert.Equal(33000, ConflictProbe.At(a, 600).Alt, 0);
        var d = T("AAL1", 0, 0, 30000, 0, 0, cleared: 24000);
        Assert.Equal(24000, ConflictProbe.At(d, 600).Alt, 0);
    }

    [Fact]
    public void BeyondTheLookAheadIsIgnored()
    {
        // 400 NM apart closing at 960 kt: 25 min, past the 20 minute look-ahead.
        var a = T("AAL1", 0, 0, 35000, 480, 0);
        var b = T("DAL2", 0, 400.0 / 60, 35000, -480, 0);
        Assert.Empty(ConflictProbe.Probe(a, new[] { b }));
    }

    [Fact]
    public void BelowTheFloorIsNotCounted()
    {
        var a = T("AAL1", 0, 0, 2000, 150, 0);
        var b = T("DAL2", 0, 0.05, 2000, 150, 0);
        Assert.Empty(ConflictProbe.Probe(a, new[] { b }));
    }

    [Fact]
    public void ACopyOfTheSameFlightIsNotAConflict()
    {
        var a = T("AAL1", 0, 0, 35000, 480, 0);
        var copy = T("aal1", 0, 0.001, 35000, 480, 0);
        Assert.Empty(ConflictProbe.Probe(a, new[] { a, copy }));
    }

    [Fact]
    public void RedSortsBeforeYellow()
    {
        var a = T("AAL1", 0, 0, 35000, 480, 0);
        var y = T("YEL", 8.0 / 60, 0.5, 35000, -480, 0);
        var r = T("RED", 0, 1, 35000, -480, 0);
        var list = ConflictProbe.Probe(a, new[] { y, r });
        Assert.Equal(new[] { "RED", "YEL" }, list.Select(c => c.Other));
    }
}
