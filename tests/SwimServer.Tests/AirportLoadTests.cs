namespace SwimServer.Tests;

/// <summary>
/// Airport Monitor Alert counts (TSD-C Reference Manual 9.6): arrivals and departures counted
/// apart, every flight whose time falls in the interval, split into active and total. A wrong
/// rule here reads as a plausible count, so these are the check.
/// </summary>
public class AirportLoadTests
{
    static readonly DateTime From = new(2026, 12, 20, 14, 0, 0, DateTimeKind.Utc);

    [Fact]
    public void ArrivalsAndDeparturesAreCountedApartPerInterval()
    {
        var items = new[]
        {
            new AirportLoad.Item("ATL", true, From.AddMinutes(1), true),
            new AirportLoad.Item("ATL", true, From.AddMinutes(14), false),
            new AirportLoad.Item("ATL", false, From.AddMinutes(5), true),
            new AirportLoad.Item("ATL", true, From.AddMinutes(15), false),   // next interval
            new AirportLoad.Item("ORD", false, From.AddMinutes(44), false),
        };
        var b = AirportLoad.Bins(items, From, 4, 15);
        Assert.Equal(new[] { 2, 1, 0, 0 }, b["ATL"].Arr);
        Assert.Equal(new[] { 1, 0, 0, 0 }, b["ATL"].ArrAct);
        Assert.Equal(new[] { 1, 0, 0, 0 }, b["ATL"].Dep);
        Assert.Equal(new[] { 1, 0, 0, 0 }, b["ATL"].DepAct);
        Assert.Equal(new[] { 0, 0, 1, 0 }, b["ORD"].Dep);
        Assert.Equal(new[] { 0, 0, 0, 0 }, b["ORD"].Arr);
    }

    [Fact]
    public void ItemsOutsideTheWindowAreIgnored()
    {
        var items = new[]
        {
            new AirportLoad.Item("ATL", true, From.AddMinutes(-1), true),
            new AirportLoad.Item("ATL", true, From.AddMinutes(60), true),   // == end of 4 bins
        };
        Assert.Empty(AirportLoad.Bins(items, From, 4, 15));
    }

    [Fact]
    public void AirportKeysIgnoreCase()
    {
        var b = AirportLoad.Bins(new[] { new AirportLoad.Item("atl", true, From, false) }, From, 1, 15);
        Assert.True(b.ContainsKey("ATL"));
    }

    [Theory]
    [InlineData(132, 15, 33)]   // 132/hr is 33 a quarter hour
    [InlineData(30, 15, 8)]     // 7.5 rounds up: never alert below the published rate
    [InlineData(60, 60, 60)]
    public void PublishedRateBecomesAPerIntervalCount(int hourly, int bin, int expected) =>
        Assert.Equal(expected, AirportLoad.PerInterval(hourly, bin));

    [Theory]
    [InlineData(null)]
    [InlineData(0)]
    public void NoRateIsNoMap(int? hourly) => Assert.Null(AirportLoad.PerInterval(hourly, 15));

    [Fact]
    public void ActiveIsLandedOrAirborne()
    {
        Assert.True(AirportLoad.IsActive(DemandChart.Done));
        Assert.True(AirportLoad.IsActive(DemandChart.Active));
        Assert.False(AirportLoad.IsActive(DemandChart.Proposed));
    }
}
