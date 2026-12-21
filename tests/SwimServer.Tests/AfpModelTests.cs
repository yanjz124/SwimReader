namespace SwimServer.Tests;

/// <summary>
/// The AFP modeler's own parts (FSM v8.4 C.4): when a route enters an FEA/FCA, and the
/// exemptions an AFP adds to the GDP rules. The slot allocation is GdpModel's, tested there.
/// </summary>
public class AfpModelTests
{
    static readonly DateTime B = new(2026, 12, 21, 14, 0, 0, DateTimeKind.Utc);

    // A box from 40N to 42N, 80W to 78W (ring not closed, as TFMS sends it).
    static readonly double[][] Box = { new[] { 40.0, -80.0 }, new[] { 40.0, -78.0 }, new[] { 42.0, -78.0 }, new[] { 42.0, -80.0 } };

    static AfpModel.RoutePoint R(double lat, double lon, int? sec) => new(lat, lon, sec);

    [Fact]
    public void EntryIsInterpolatedWhereTheRouteCrossesIntoThePolygon()
    {
        // Due east along 41N from 82W (t=0) to 78W (t=4000 s): crosses 80W halfway, at 2000 s.
        var t = AfpModel.EntryTime(new[] { R(41, -82, 0), R(41, -78, 4000) }, B, Box, false);
        Assert.NotNull(t);
        Assert.Equal(B.AddSeconds(2000), t!.Value, TimeSpan.FromSeconds(1));
    }

    [Fact]
    public void ARouteThatStartsInsideEntersAtItsFirstPoint()
    {
        var t = AfpModel.EntryTime(new[] { R(41, -79, null), R(45, -79, 3000) }, B, Box, false);
        Assert.Equal(B, t);
    }

    [Fact]
    public void ARouteThatMissesHasNoEntry()
    {
        Assert.Null(AfpModel.EntryTime(new[] { R(45, -82, 0), R(45, -70, 4000) }, B, Box, false));
    }

    [Fact]
    public void ALineIsCrossedNotEntered()
    {
        // A north-south line at 80W, 40N to 42N. A route starting "inside" the would-be box does
        // not count: a line has no inside.
        var line = new[] { new[] { 40.0, -80.0 }, new[] { 42.0, -80.0 } };
        var t = AfpModel.EntryTime(new[] { R(41, -82, 0), R(41, -78, 4000) }, B, line, true);
        Assert.Equal(B.AddSeconds(2000), t!.Value, TimeSpan.FromSeconds(1));
        Assert.Null(AfpModel.EntryTime(new[] { R(41, -79, 0), R(41, -77, 4000) }, B, line, true));
    }

    [Fact]
    public void UntimedPointsPastTheFirstAreSkipped()
    {
        var t = AfpModel.EntryTime(new[] { R(41, -82, 0), R(41, -81, null), R(41, -78, 4000) }, B, Box, false);
        Assert.Equal(B.AddSeconds(2000), t!.Value, TimeSpan.FromSeconds(1));
    }

    [Fact]
    public void ControlElementComesFromTheFcaFlightLists()
    {
        Assert.Equal(AfpModel.Control.None, AfpModel.ControlOf(false, "FCA001", "FCA001"));
        Assert.Equal(AfpModel.Control.This, AfpModel.ControlOf(true, "fca001", "FCA001"));
        Assert.Equal(AfpModel.Control.OtherAfp, AfpModel.ControlOf(true, "FCA002", "FCA001"));
        Assert.Equal(AfpModel.Control.Airport, AfpModel.ControlOf(true, null, "FCA001"));
    }

    [Fact]
    public void AnotherElementsFlightAndAnExemptArrivalAirportAreExempt()
    {
        var ex = new HashSet<string>(new[] { "BOS" }, StringComparer.OrdinalIgnoreCase);
        Assert.Equal(AfpModel.ExControl, AfpModel.AfpExempt(AfpModel.Control.Airport, "KLGA", ex));
        Assert.Equal(AfpModel.ExControl, AfpModel.AfpExempt(AfpModel.Control.OtherAfp, "KLGA", ex));
        Assert.Equal(AfpModel.ExArrival, AfpModel.AfpExempt(AfpModel.Control.None, "KBOS", ex));
        Assert.Null(AfpModel.AfpExempt(AfpModel.Control.This, "KLGA", ex));
    }

    [Fact]
    public void AForcedExemptionTakesItsSlotWithoutDelay()
    {
        // One entry slot an hour. The control-element flight holds 16:00 (C.4 Step 7a removes it),
        // so the AFP's own flight gets 17:00.
        var t0 = B.AddHours(2);
        var p = new GdpModel.Params(t0, t0.AddHours(2), new[] { 1 }, 1, B, 0, null, null, null);
        var a = new GdpModel.Flight("gdp", t0, t0.AddHours(-1), t0, false, "ZOB", null)
        { Ctd = t0.AddHours(-1), ForcedExempt = AfpModel.ExControl };
        var b = new GdpModel.Flight("afp", t0, t0.AddHours(-1), t0, false, "ZOB", null);
        var r = GdpModel.Run(new[] { a, b }, p).Flights.ToDictionary(f => f.Key);
        Assert.Equal(AfpModel.ExControl, r["gdp"].Exempt);
        Assert.Equal(0, r["gdp"].DelayMin);
        Assert.Equal(t0.AddHours(1), r["afp"].Cta);
    }
}
