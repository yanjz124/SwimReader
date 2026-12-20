namespace SwimServer.Tests;

/// <summary>
/// The ground stop modeler against FSM v8.4 C.5.7. Every rule here produces a plausible-looking
/// list when wrong (an airborne flight "held", a flight released at the wrong statement's end),
/// so these are the check.
/// </summary>
public class GsModelTests
{
    static readonly DateTime Now = new(2026, 12, 20, 14, 0, 0, DateTimeKind.Utc);
    static readonly DateTime T0 = Now.AddMinutes(15), T1 = Now.AddMinutes(75);

    static GsModel.Flight F(string key, int etdMin, int eteMin = 90, bool air = false, int? ctdMin = null,
                            int? origArrMin = null, string ctr = "ZNY", string apt = "LGA") =>
        new(key, Now.AddMinutes(etdMin + eteMin), Now.AddMinutes(etdMin), ctdMin is { } c ? Now.AddMinutes(c) : null,
            origArrMin is { } o ? Now.AddMinutes(o) : null, air, ctr, apt);

    static GsModel.Params P(int plus = 0, ISet<string>? fac = null, params GsModel.Statement[] st) =>
        new(st.Length > 0 ? st : new[] { new GsModel.Statement(T0, T1) }, Now, plus,
            fac is null ? null : new HashSet<string>(fac, StringComparer.OrdinalIgnoreCase));

    [Fact]
    public void AFlightDepartingInTheStopIsReleasedAtEndPlusOneAndKeepsItsEnRouteTime()
    {
        var r = GsModel.Run(new[] { F("a", 30, 90) }, P());
        var a = Assert.Single(r.Flights);
        Assert.Null(a.Exempt);
        Assert.Equal(T1.AddMinutes(1), a.NewEtd);
        Assert.Equal(T1.AddMinutes(1 + 90), a.Cta);
        Assert.Equal(46, a.DelayMin);
    }

    [Fact]
    public void FlightsDepartingOutsideTheStopAreNotIncluded()
    {
        var r = GsModel.Run(new[] { F("early", 10), F("late", 80) }, P());
        Assert.Empty(r.Flights);
    }

    [Fact]
    public void DepartureTimeUsesTheCtdAndPlusTime()
    {
        // ETD inside the stop, but an EDCT before now+plus: exempt.
        var r = GsModel.Run(new[] { F("a", 30, ctdMin: 5) }, P(plus: 10));
        Assert.Equal(GsModel.ExDeparting, Assert.Single(r.Flights).Exempt);
    }

    [Fact]
    public void AirborneFlightsAreNeverHeld()
    {
        var r = GsModel.Run(new[] { F("a", 20, air: true) }, P());
        Assert.Equal(GsModel.ExActive, Assert.Single(r.Flights).Exempt);
    }

    [Fact]
    public void ScopeTakesCentersOrDepartureAirports()
    {
        var fac = new HashSet<string> { "ZDC", "BOS" };
        var r = GsModel.Run(new[] { F("ny", 30), F("dc", 30, ctr: "ZDC"), F("bos", 30, ctr: "ZBW", apt: "KBOS") }, P(fac: fac));
        Assert.Equal(GsModel.ExScope, r.Flights.Single(a => a.Key == "ny").Exempt);
        Assert.Null(r.Flights.Single(a => a.Key == "dc").Exempt);
        Assert.Null(r.Flights.Single(a => a.Key == "bos").Exempt);
    }

    [Fact]
    public void ScheduledBeforeTheStopButDelayedIntoItIsExempt()
    {
        var r = GsModel.Run(new[] { F("a", 30, 10, origArrMin: 10) }, P());
        Assert.Equal(GsModel.ExSchedule, Assert.Single(r.Flights).Exempt);
    }

    [Fact]
    public void VariableReleaseTakesTheLatestEnd()
    {
        var s1 = new GsModel.Statement(T0, T1);
        var s2 = new GsModel.Statement(T0, T1.AddMinutes(30));
        var r = GsModel.Run(new[] { F("a", 30) }, P(0, null, s2, s1));   // order must not matter
        Assert.Equal(T1.AddMinutes(31), Assert.Single(r.Flights).NewEtd);
    }

    [Fact]
    public void ParsesStatements()
    {
        var l = GsModel.ParseStatements("1415-1515,1415-1545", Now)!;
        Assert.Equal(2, l.Count);
        Assert.Equal(new DateTime(2026, 12, 20, 15, 45, 0, DateTimeKind.Utc), l[1].End);
        Assert.Null(GsModel.ParseStatements("1415", Now));
        Assert.Null(GsModel.ParseStatements("1-2,3-4,5-6,7-8,9-10", Now));
    }

    [Fact]
    public void SummaryCountsAffectedFlightsAndDelays()
    {
        var r = GsModel.Run(new[] { F("a", 20), F("b", 60), F("c", 30, air: true) }, P());
        Assert.Equal(3, r.Included);
        Assert.Equal(2, r.Affected);
        Assert.Equal(56 + 16, r.TotalDelayMin);
        Assert.Equal(56, r.MaxDelayMin);
        Assert.Equal(16, r.MinDelayMin);
    }
}
