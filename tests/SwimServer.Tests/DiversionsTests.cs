namespace SwimServer.Tests;

public class DiversionsTests
{
    static readonly DateTime Now = new(2026, 12, 20, 15, 0, 0, DateTimeKind.Utc);

    static Diversions.Rec R(string acid, string orig, string dest, string? rmk = null, string status = "ACTIVE",
        DateTime? atd = null, bool pos = false, int ageMin = 0, DateTime? etd = null, DateTime? eta = null, DateTime? ctd = null) =>
        new(acid, orig, dest, "B738", status, rmk, atd, etd, ctd, eta, pos, Now.AddMinutes(-ageMin));

    [Theory]
    [InlineData("DVRSN", true)]
    [InlineData("RMK/DVRSN TCAS", true)]
    [InlineData("dvrsn", true)]
    [InlineData("DVRSNX", false)]
    [InlineData("XDVRSN", false)]
    [InlineData(null, false)]
    public void DvrsnMustBeAWord(string? rmk, bool want) => Assert.Equal(want, Diversions.IsRecovery(rmk));

    [Fact]
    public void LandedAndCancelledLeaveTheList()
    {
        Assert.Null(Diversions.State(R("A", "CLT", "ATL", "DVRSN", "COMPLETED")));
        Assert.Null(Diversions.State(R("A", "CLT", "ATL", "DVRSN", "CANCELLED")));
        Assert.Equal("FILED", Diversions.State(R("A", "CLT", "ATL", "DVRSN")));
        Assert.Equal("AIRBORNE", Diversions.State(R("A", "CLT", "ATL", "DVRSN", pos: true)));
    }

    [Fact]
    public void FindsTheOriginalLegAndFillsTheColumns()
    {
        var rows = Diversions.Build(new[]
        {
            R("ABC123", "KJFK", "KCLT", ageMin: 30),                   // the original, diverted to CLT
            R("ABC123", "KCLT", "KATL", "DVRSN", etd: Now.AddMinutes(20), eta: Now.AddMinutes(95)),
            R("XYZ9", "KBOS", "KDCA"),                                   // not a recovery
        }, apt => Diversions.Lid(apt) switch { "CLT" => "ZTL", "ATL" => "ZTL", _ => null });
        var r = Assert.Single(rows);
        Assert.Equal("ABC123", r.Acid);
        Assert.Equal("KCLT", r.DivertedTo);
        Assert.Equal("KJFK", r.Orig);
        Assert.Equal(75, r.EteMin);
        Assert.Equal("ZTL", r.DCenter);
        Assert.Equal("FILED", r.State);
    }

    [Fact]
    public void CopiesOfOneLegCollapseAndFiledSortsFirst()
    {
        var rows = Diversions.Build(new[]
        {
            R("B1", "DEN", "ORD", "DVRSN", ageMin: 5),
            R("B1", "KDEN", "KORD", "DVRSN", ageMin: 1),
            R("A1", "MSP", "DTW", "DVRSN", atd: Now.AddMinutes(-10)),
        }, _ => null);
        Assert.Equal(new[] { "B1", "A1" }, rows.Select(r => r.Acid));
        Assert.Null(rows[0].Orig);
    }
}
