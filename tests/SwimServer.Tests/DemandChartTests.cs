namespace SwimServer.Tests;

/// <summary>
/// The demand chart's firmness rules. A wrong rule here draws a perfectly plausible bar chart:
/// airborne arrivals counted as schedule-only, or a cancelled flight still standing in a bin.
/// Nothing throws, so these are the only check that can see it.
/// </summary>
public class DemandChartTests
{
    static readonly DateTime Eta = new(2026, 12, 15, 3, 10, 0, DateTimeKind.Utc);
    static readonly DateTime Etd = new(2026, 12, 15, 1, 40, 0, DateTimeKind.Utc);
    static readonly DateTime Act = new(2026, 12, 15, 1, 37, 0, DateTimeKind.Utc);

    static (string Cat, DateTime T)? A(string? status, DateTime? rwyDep = null, DateTime? rwyArr = null,
                                       bool route = true, bool pos = false) =>
        DemandChart.Classify(status, Eta, Etd, rwyDep, rwyArr, route, pos, arrival: true);

    static (string Cat, DateTime T)? D(string? status, DateTime? rwyDep = null, bool route = true, bool pos = false) =>
        DemandChart.Classify(status, Eta, Etd, rwyDep, null, route, pos, arrival: false);

    [Fact]
    public void CancelledFlightsAreNotDemand()
    {
        Assert.Null(A("CANCELED"));     // what TFMS actually sends
        Assert.Null(A("CANCELLED"));
        Assert.Null(D("CANCELED"));
    }

    /// <summary>TFMS sends no SCHEDULED/PROPOSED; a route of flight is what says a plan exists.</summary>
    [Fact]
    public void PlannedSplitsOnWhetherAFlightPlanExists()
    {
        Assert.Equal(DemandChart.Proposed, A("PLANNED", route: true)!.Value.Cat);
        Assert.Equal(DemandChart.Scheduled, A("PLANNED", route: false)!.Value.Cat);
        Assert.Equal(DemandChart.Scheduled, D("PLANNED", route: false)!.Value.Cat);
        Assert.Equal(Eta, A("PLANNED")!.Value.T);
        Assert.Equal(Etd, D("PLANNED")!.Value.T);
    }

    [Fact]
    public void AnAirborneArrivalIsActiveAtItsEta()
    {
        Assert.Equal((DemandChart.Active, Eta), A("ACTIVE")!.Value);
        Assert.Equal((DemandChart.Active, Eta), A("PLANNED", rwyDep: Act)!.Value);
        // No status but a position: an HCS track message that beat the status.
        Assert.Equal((DemandChart.Active, Eta), A(null, pos: true)!.Value);
        Assert.Equal(DemandChart.Proposed, A(null, pos: false)!.Value.Cat);
    }

    /// <summary>A flown leg is binned when it actually happened, not when it was estimated.</summary>
    [Fact]
    public void ActualTimesWinForCompletedLegs()
    {
        var on = new DateTime(2026, 12, 15, 3, 2, 0, DateTimeKind.Utc);
        Assert.Equal((DemandChart.Done, on), A("ACTIVE", rwyDep: Act, rwyArr: on)!.Value);
        Assert.Equal((DemandChart.Done, Eta), A("COMPLETED")!.Value);
        Assert.Equal((DemandChart.Done, Act), D("ACTIVE", rwyDep: Act)!.Value);
        Assert.Equal((DemandChart.Done, Etd), D("ACTIVE")!.Value);
        Assert.Equal((DemandChart.Done, Etd), D(null, pos: true)!.Value);
    }

    [Fact]
    public void NoTimeMeansNoBin()
    {
        Assert.Null(DemandChart.Classify("PLANNED", null, Etd, null, null, true, false, arrival: true));
        Assert.Null(DemandChart.Classify("PLANNED", Eta, null, null, null, true, false, arrival: false));
    }

    [Theory]
    [InlineData(3, 0, 0, 3, 0)]
    [InlineData(3, 14, 59, 3, 0)]
    [InlineData(3, 15, 0, 3, 15)]
    [InlineData(3, 59, 59, 3, 45)]
    public void BinsStartOnTheQuarterHour(int h, int m, int s, int eh, int em)
    {
        var t = new DateTime(2026, 12, 15, h, m, s, DateTimeKind.Utc);
        Assert.Equal(new DateTime(2026, 12, 15, eh, em, 0, DateTimeKind.Utc), DemandChart.BinStart(t, 15));
    }
}
