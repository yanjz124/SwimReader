namespace SwimServer.Tests;

/// <summary>
/// The preferred-route check ported from vatflow (shared/prd-check.js, shared/edst-apr.js).
/// Routes and city pairs are shaped like prefroutes_db.csv rows; the fixes are real names but the
/// rows are made up.
/// </summary>
public class PrdCheckTests
{
    static PrefRouteRow Row(string orig, string route, string dest, string type = "H", string alt = "",
        string aircraft = "", string hours = "", string seq = "1") =>
        new(orig, route, dest, hours, type, "", alt, aircraft, "", seq, "", "");

    static readonly PrdCheck.Flight Jet = new("jet", "L", 450, 350);
    static readonly DateTime Noon = new(2026, 12, 20, 12, 0, 0, DateTimeKind.Utc);

    [Fact]
    public void RouteParts_DropsAirportsDctAndSpeedLevel_SplitsDots_DropsProcedureVersion()
    {
        var parts = PrdCheck.RouteParts("KDCA..N0450F350 JCOBY4 DCT FLASK.J48.ODF KATL/0130", "KDCA", "KATL")
            .Select(p => p.T).ToList();
        Assert.Equal(new[] { "JCOBY#", "FLASK", "J48", "ODF" }, parts);
    }

    [Fact]
    public void Exact_IsOk_AndASidThePreferredRouteLeavesOpenIsAccepted()
    {
        var rows = new[] { Row("DCA", "DCA FLASK J48 ODF ATL", "ATL") };
        var r = PrdCheck.Check("KDCA", "KATL", "JCOBY4 FLASK J48 ODF", Jet, rows, Noon);
        Assert.Equal("ok", r.Status);
        Assert.Equal("match", r.Best!.Cmp.Level);
    }

    [Fact]
    public void ExtraFix_IsCheck_AndAnotherRoute_IsFlag()
    {
        var rows = new[] { Row("DCA", "FLASK J48 ODF", "ATL") };
        Assert.Equal("check", PrdCheck.Check("DCA", "ATL", "FLASK J48 SPA ODF", Jet, rows, Noon).Status);
        var off = PrdCheck.Check("DCA", "ATL", "SWANN J61 HUBBS", Jet, rows, Noon);
        Assert.Equal("flag", off.Status);
        Assert.Equal(new[] { "FLASK", "J48", "ODF" }, off.Best!.Cmp.Missing);
    }

    [Fact]
    public void NoRowForCityPair_IsNone()
    {
        var rows = new[] { Row("DCA", "FLASK J48 ODF", "ATL") };
        Assert.Equal("none", PrdCheck.Check("DCA", "BOS", "SWANN", Jet, rows, Noon).Status);
    }

    [Fact]
    public void LowAltitudeRouteDoesNotApplyToAJetAtFl350_ButAHighOneDoes()
    {
        var low = Row("DCA", "OTT V16 ATL", "ATL", type: "L", seq: "1");
        var high = Row("DCA", "FLASK J48 ODF", "ATL", type: "H", seq: "2");
        var r = PrdCheck.Check("DCA", "ATL", "OTT V16", Jet, new[] { low, high }, Noon);
        // The filed route matches the low route, but only the high one is eligible.
        Assert.Equal("flag", r.Status);
        Assert.Equal("FLASK J48 ODF", r.Best!.Row.Route);
        Assert.Contains(r.Prefs, p => p.Row == low && p.Problems.Contains("ALTITUDE"));
    }

    [Fact]
    public void OnlyIneligibleRoutes_IsNa()
    {
        var rows = new[] { Row("DCA", "FLASK J48 ODF", "ATL", alt: "FL180-FL240") };
        Assert.Equal("na", PrdCheck.Check("DCA", "ATL", "SWANN", Jet, rows, Noon).Status);
    }

    [Fact]
    public void RnavRoute_NeedsAnRnavSuffix_ButAnUnknownSuffixIsNotFailed()
    {
        var row = Row("DCA", "FLASK Q22 ODF", "ATL", aircraft: "RNAV EQUIPPED");
        Assert.Contains("EQUIPMENT", PrdCheck.Problems(row, Jet with { EquipSuffix = "A" }, Noon));
        Assert.Empty(PrdCheck.Problems(row, Jet with { EquipSuffix = "L" }, Noon));
        Assert.Empty(PrdCheck.Problems(row, Jet with { EquipSuffix = null }, Noon));
    }

    [Fact]
    public void Suffix_PrefersThePlansLetter_ThenPbnMeansRnav()
    {
        Assert.Equal("G", PrdCheck.Suffix("G", "L", null));
        Assert.Equal("L", PrdCheck.Suffix(null, "L", null));
        Assert.Equal("L", PrdCheck.Suffix(null, null, "A1B1D1"));
        Assert.Null(PrdCheck.Suffix(null, "SDE2E3", null));
    }

    [Fact]
    public void TecClassLimits()
    {
        var a = PrdCheck.ParseAltitude("JM100P080")!;
        Assert.Equal(100, a.Classes!['J']);
        Assert.Equal(100, a.Classes!['M']);
        Assert.Equal(80, a.Classes!['P']);
        var row = Row("TEB", "DIXIE V16 ENO", "BWI", type: "TEC", alt: "JM100P080");
        Assert.Empty(PrdCheck.Problems(row, new("jet", "L", 400, 100), Noon));
        Assert.Contains("ALTITUDE", PrdCheck.Problems(row, new("jet", "L", 400, 120), Noon));
        Assert.Contains("AIRCRAFT CLASS", PrdCheck.Problems(row, new("piston", "G", 150, 60), Noon));
    }

    [Fact]
    public void AltitudeText()
    {
        Assert.Equal<(int?, int?)>((180, 240), Pair(PrdCheck.ParseAltitude("FL180-FL240")!));
        Assert.Equal<(int?, int?)>((null, 170), Pair(PrdCheck.ParseAltitude("AOB 17000")!));
        Assert.Equal<(int?, int?)>((230, null), Pair(PrdCheck.ParseAltitude("230 AND ABOVE")!));
        Assert.Null(PrdCheck.ParseAltitude("SEE REMARKS"));
        static (int?, int?) Pair(PrdCheck.Alt a) => (a.Min, a.Max);
    }

    [Fact]
    public void Hours_WrapPastMidnight()
    {
        Assert.True(PrdCheck.InHours("2300-0600", new DateTime(2026, 12, 20, 2, 0, 0)));
        Assert.False(PrdCheck.InHours("2300-0600", Noon));
        Assert.True(PrdCheck.InHours("", Noon));
    }

    [Fact]
    public void JetOnlyRoute_RefusesAProp_AndTurbojetsAndTurbopropsTakesBoth()
    {
        var jets = Row("DCA", "FLASK J48 ODF", "ATL", aircraft: "JETS");
        var both = Row("DCA", "FLASK J48 ODF", "ATL", aircraft: "TURBOJETS & TURBOPROPS");
        var prop = new PrdCheck.Flight("turboprop", "G", 280, 200);
        Assert.Contains("AIRCRAFT CLASS", PrdCheck.Problems(jets, prop, Noon));
        Assert.Empty(PrdCheck.Problems(both, prop, Noon));
    }

    [Fact]
    public void EngineClass_FromTfms()
    {
        Assert.Equal("jet", PrdCheck.EngineClass("JET"));
        Assert.Equal("turboprop", PrdCheck.EngineClass("TURBO_PROP"));
        Assert.Equal("piston", PrdCheck.EngineClass("PISTON"));
        Assert.Null(PrdCheck.EngineClass(null));
    }
}
