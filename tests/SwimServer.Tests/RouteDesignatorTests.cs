using SwimServer;
using Xunit;

namespace SwimServer.Tests;

public class RouteDesignatorTests
{
    static NasrData Nasr()
    {
        var n = new NasrData();
        n.Fixes["KOOKI"] = new() { new NavPoint("KOOKI", 38.0, -75.0) };
        n.Fixes["SLATN"] = new() { new NavPoint("SLATN", 34.0, -68.0) };
        n.Navaids["SBY"] = new() { new NavPoint("SBY", 38.34, -75.51) };
        // A private Arkansas airfield whose LID matches the Atlantic Route designator.
        n.Airports["AR22"] = new NavPoint("AR22", 34.38, -91.96);
        return n;
    }

    [Fact]
    public void AtlanticRouteIsNotPlacedAtSameNamedAirport()
    {
        var (pts, bad) = NasrService.ResolveNamed("KOOKI AR22 SLATN", null, null, Nasr());
        Assert.Equal(new[] { "KOOKI", "SLATN" }, pts.Select(p => p.Ident));
        Assert.Contains("AR22", bad);

        var raw = NasrService.ResolveRoute("SBY KOOKI AR22 SLATN", null, null, Nasr());
        Assert.DoesNotContain(raw, p => Math.Abs(p[1] - -91.96) < 0.01);
    }

    [Fact]
    public void FixesAndNavaidsAreNotRouteDesignators()
    {
        var n = Nasr();
        Assert.True(NasrService.IsRouteDesignator("AR22", n));
        Assert.True(NasrService.IsRouteDesignator("J60", n));
        Assert.False(NasrService.IsRouteDesignator("SBY", n));
        Assert.False(NasrService.IsRouteDesignator("KOOKI", n));
    }
}
