using SwimServer;
using Xunit;

namespace SwimServer.Tests;

// STARS significant point readout, TI 6191.409 §6.18 / Figure 6-20.
public class SignificantPointsTests
{
    static readonly List<SignificantPoints.Point> Pts = new()
    {
        new("AAA", "FIX", 40.00, -75.00),
        new("BBB", "FIX", 40.01, -75.00),   // 0.6 nm north of AAA
        new("CCC", "VORTAC", 40.10, -75.00), // 6 nm north
        new("DDD", "FIX", 42.00, -75.00),   // far
    };

    [Fact]
    public void NearestIsTakenWhateverTheDistance()
    {
        var r = SignificantPoints.NearestWithNeighbors(Pts, 41.9, -75.0);
        Assert.Equal("DDD", r[0].Id);
        Assert.Single(r);
    }

    [Fact]
    public void NeighborsWithinOneMileFollowTheNearest()
    {
        var r = SignificantPoints.NearestWithNeighbors(Pts, 39.99, -75.0);
        Assert.Equal(new[] { "AAA", "BBB" }, r.Select(p => p.Id));
    }

    [Fact]
    public void NeighborsAreCappedAtFive()
    {
        var many = Enumerable.Range(0, 9).Select(i => new SignificantPoints.Point($"P{i}", "FIX", 30 + i * 0.001, -80)).ToList();
        Assert.Equal(6, SignificantPoints.NearestWithNeighbors(many, 30, -80).Count);
    }

    [Fact]
    public void ReadoutCarriesMagneticBearingRangeAndName()
    {
        var p = new SignificantPoints.Point("CCC", "VORTAC", 40.10, -75.00);
        var l = SignificantPoints.Readout(p, 40.00, -75.00, magVarDeg: -12);   // 12 W
        Assert.Equal("012/6.00 CCC", l[0]);
        Assert.Equal("VORTAC", l[1]);
    }

    [Fact]
    public void ReadoutDropsBearingUnderOneMile()
    {
        var p = new SignificantPoints.Point("BBB", "FIX", 40.01, -75.00);
        Assert.Equal("BBB", SignificantPoints.Readout(p, 40.00, -75.00, 0)[0]);
    }

    [Fact]
    public void DueNorthReadsThreeSixty()
    {
        Assert.Equal(360, SignificantPoints.MagBearing(40, -75, 41, -75, 0));
    }
}
