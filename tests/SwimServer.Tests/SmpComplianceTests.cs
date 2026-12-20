namespace SwimServer.Tests;

/// <summary>
/// Surface metering compliance per the Surface Working Group guide's scorecard definitions
/// (Metering Time and Metering Ready Time, by carrier group). Callsigns and times are made up.
/// </summary>
public class SmpComplianceTests
{
    static readonly DateTime T = new(2026, 12, 20, 14, 0, 0, DateTimeKind.Utc);

    static DepartureQueue.Entry E(string cs, DateTime? tmat, DateTime? moveArea = null, DateTime? aobt = null,
        string phase = DepartureQueue.Taxi, bool exempt = false, string? state = null, DateTime? rwy = null) =>
        new(phase, cs, "KBOS", "26L", null, null, null, moveArea, rwy, null, null, null, null, null, null,
            null, null, T, Tmat: tmat, Exempt: exempt, State: state, Aobt: aobt);

    [Fact]
    public void MtIsMovementAreaEntryInsideTheWindow()
    {
        Assert.Equal("C", SmpCompliance.Mt(E("DAL1", T, T.AddMinutes(4)), 5, 5, T.AddMinutes(10)));
        Assert.Equal("C", SmpCompliance.Mt(E("DAL1", T, T.AddMinutes(-5)), 5, 5, T.AddMinutes(10)));
        Assert.Equal("NC", SmpCompliance.Mt(E("DAL1", T, T.AddMinutes(6)), 5, 5, T.AddMinutes(10)));
        Assert.Equal("NC", SmpCompliance.Mt(E("DAL1", T, T.AddMinutes(-6)), 5, 5, T.AddMinutes(10)));
    }

    [Fact]
    public void LowerAndUpperWindowsAreSeparate()
    {
        Assert.Equal("NC", SmpCompliance.Mt(E("DAL1", T, T.AddMinutes(-3)), 2, 10, T.AddMinutes(20)));
        Assert.Equal("C", SmpCompliance.Mt(E("DAL1", T, T.AddMinutes(9)), 2, 10, T.AddMinutes(20)));
    }

    [Fact]
    public void UndecidedUntilTheWindowCloses()
    {
        var gate = E("DAL1", T, phase: DepartureQueue.Gate, state: "AT STAND");
        Assert.Null(SmpCompliance.Mt(gate, 5, 5, T.AddMinutes(3)));
        Assert.Null(SmpCompliance.Mrt(gate, 5, 5, T.AddMinutes(3)));
        Assert.Equal("NC", SmpCompliance.Mt(gate, 5, 5, T.AddMinutes(6)));
        Assert.Equal("NC", SmpCompliance.Mrt(gate, 5, 5, T.AddMinutes(6)));
    }

    [Fact]
    public void MrtSeparatesReadyOnTimeFromTaxiOnTime()
    {
        // Pushed in time, held at the spot, entered late: MRT compliant, MT not.
        var held = E("UAL1", T, T.AddMinutes(9), aobt: T.AddMinutes(-2));
        Assert.Equal("C", SmpCompliance.Mrt(held, 5, 5, T.AddMinutes(20)));
        Assert.Equal("NC", SmpCompliance.Mt(held, 5, 5, T.AddMinutes(20)));
        // Left the gate after the Compliance End Time.
        Assert.Equal("NC", SmpCompliance.Mrt(E("UAL1", T, T.AddMinutes(9), aobt: T.AddMinutes(6)), 5, 5, T.AddMinutes(20)));
        // Entered the movement area before the Compliance Start Time.
        Assert.Equal("NC", SmpCompliance.Mrt(E("UAL1", T, T.AddMinutes(-7)), 5, 5, T.AddMinutes(20)));
        // Pushed but not yet across the line: not decided.
        Assert.Null(SmpCompliance.Mrt(E("UAL1", T, aobt: T.AddMinutes(1)), 5, 5, T.AddMinutes(20)));
    }

    [Fact]
    public void NoTmatOrExemptIsNotMetered()
    {
        Assert.Equal("NM", SmpCompliance.Mt(E("SWA1", null, T), 5, 5, T));
        Assert.Equal("NM", SmpCompliance.Mrt(E("SWA1", T, T.AddMinutes(30), exempt: true), 5, 5, T));
    }

    [Fact]
    public void DepartedWithoutMovementAreaTimeIsNotMeasured() =>
        Assert.Null(SmpCompliance.Mt(E("JBU1", T, rwy: T.AddMinutes(20), phase: DepartureQueue.Departed), 5, 5, T.AddMinutes(30)));

    [Fact]
    public void WindowFromParametersElseTheSwgExample()
    {
        Assert.Equal((5.0, 5.0, false), SmpCompliance.Window(null));
        Assert.Equal((3.0, 3.0, true), SmpCompliance.Window(new Dictionary<string, string> { ["tmatComplianceWindow"] = "PT3M" }));
        var split = new Dictionary<string, string> { ["tmatComplianceLowerWindow"] = "2", ["tmatComplianceUpperWindow"] = "PT7M" };
        Assert.Equal((2.0, 7.0, true), SmpCompliance.Window(split));
    }

    [Theory]
    [InlineData("AAL123", "American")]
    [InlineData("ENY3301", "American")]
    [InlineData("DAL5", "Delta")]
    [InlineData("FDX1407", "Cargo")]
    [InlineData("SKW5012", "Other")]
    [InlineData("BAW217", "Other")]
    [InlineData("N123AB", "General Aviation")]
    [InlineData("EJA412", "Other")]
    public void CarrierGroups(string cs, string group) => Assert.Equal(group, SmpCompliance.GroupOf(cs));

    [Fact]
    public void TableCountsByGroupWithTotals()
    {
        var now = T.AddMinutes(30);
        var es = new[]
        {
            E("AAL1", T, T.AddMinutes(1)), E("AAL2", T, T.AddMinutes(8)), E("AAL3", null, T),
            E("DAL1", T, T.AddMinutes(2)),
            E("UAL1", T, phase: DepartureQueue.Gate, state: "AT STAND"),   // decided NC (past window)
            E("UAL2", T.AddMinutes(60), phase: DepartureQueue.Gate),         // not decided, left out
        };
        var (rows, tot) = SmpCompliance.Table(es, e => SmpCompliance.Mt(e, 5, 5, now));
        Assert.Equal(new[] { "American", "Delta", "United" }, rows.Select(r => r.Group));
        var aal = rows[0];
        Assert.Equal((1, 1, 1, 3, 2), (aal.C, aal.Nc, aal.Nm, aal.Total, aal.TotalCnc));
        Assert.Equal((2, 2, 1, 5, 4), (tot.C, tot.Nc, tot.Nm, tot.Total, tot.TotalCnc));
    }
}
