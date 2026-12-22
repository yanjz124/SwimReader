namespace SwimServer.Tests;

public class PostOpsTests
{
    static readonly DateTime T0 = new(2026, 12, 20, 14, 0, 0, DateTimeKind.Utc);

    static PostOpsSample S(string aid = "DAL123", DateTime? off = null, DateTime? on = null, string? fix = "CHPPR",
        bool hold = false, DateTime? origDep = null, DateTime? origArr = null, DateTime? etd = null, DateTime? eta = null) =>
        new(aid, "BOS", "ATL", "B739", off, on, origDep, origArr, etd, eta, fix, "ACTIVE", hold);

    static string TempDir()
    {
        var d = Path.Combine(Path.GetTempPath(), "postops-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(d);
        return d;
    }

    [Fact]
    public void MetricsAreActualMinusPlannedInMinutes()
    {
        var f = new PostOpsFlight
        {
            PlanOff = T0, Off = T0.AddMinutes(12), PlanOn = T0.AddMinutes(150), On = T0.AddMinutes(170),
            FixFirst = "CHPPR", FixLast = "HOBTT",
        };
        var m = PostOpsReport.Of(f);
        Assert.Equal(12, m.OffMin);
        Assert.Equal(20, m.OnMin);
        Assert.Equal(8, m.AirMin);   // flew 158 min against 150 planned
        Assert.True(m.FixChanged);
        Assert.Null(m.EdctOk);
    }

    [Fact]
    public void ImplausibleDifferencesAreDropped()
    {
        var f = new PostOpsFlight { PlanOff = T0, Off = T0.AddHours(13), PlanOn = T0.AddHours(2), On = T0.AddHours(15) };
        var m = PostOpsReport.Of(f);
        Assert.Null(m.OffMin);
        Assert.Null(m.OnMin);
    }

    [Theory]
    [InlineData(-5, true)]
    [InlineData(5, true)]
    [InlineData(6, false)]
    [InlineData(-6, false)]
    public void EdctComplianceIsWholeMinutesInsideFiveEitherSide(int offset, bool ok)
    {
        var f = new PostOpsFlight { Edct = T0, Off = T0.AddMinutes(offset).AddSeconds(40) };
        Assert.Equal(ok, PostOpsReport.Of(f).EdctOk);
    }

    [Fact]
    public void OriginalTimesReplaceAFirstSeenEstimate()
    {
        var rec = new PostOpsRecorder(TempDir(), null);
        rec.Observe(new[] { S(etd: T0.AddMinutes(5), eta: T0.AddMinutes(130)) }, T0);
        rec.Observe(new[] { S(origDep: T0, origArr: T0.AddMinutes(120), etd: T0.AddMinutes(9)) }, T0.AddMinutes(1));
        rec.Observe(new[] { S(off: T0.AddMinutes(10), fix: "HOBTT", hold: true) }, T0.AddMinutes(2));
        var done = rec.TakeSettled(T0.AddMinutes(181));   // an hour past the planned arrival
        var f = Assert.Single(done);
        Assert.Equal(T0, f.PlanOff);
        Assert.Equal(T0.AddMinutes(120), f.PlanOn);
        Assert.Equal("CHPPR", f.FixFirst);
        Assert.Equal("HOBTT", f.FixLast);
        Assert.True(f.Hold);
    }

    [Fact]
    public void ALegClosesFifteenMinutesAfterItsArrivalNotBefore()
    {
        var rec = new PostOpsRecorder(TempDir(), null);
        rec.Observe(new[] { S(off: T0, on: T0.AddMinutes(100)) }, T0.AddMinutes(101));
        Assert.Empty(rec.TakeSettled(T0.AddMinutes(110)));
        Assert.Single(rec.TakeSettled(T0.AddMinutes(116)));
    }

    [Fact]
    public void ALegThatNeverDepartedIsNotWritten()
    {
        var rec = new PostOpsRecorder(TempDir(), (_, _, _) => new PostOpsJoin(null, false, null));
        rec.Observe(new[] { S() }, T0);
        Assert.Empty(rec.TakeSettled(T0.AddMinutes(25)));
    }

    [Fact]
    public void TheJoinAddsEdctNrpAndADepartureTfmsLacked()
    {
        var rec = new PostOpsRecorder(TempDir(), (aid, dep, arr) =>
            aid == "DAL123" && arr == "ATL" ? new PostOpsJoin(T0, true, T0.AddMinutes(3)) : null);
        rec.Observe(new[] { S() }, T0);
        var f = Assert.Single(rec.TakeSettled(T0.AddMinutes(25)));
        Assert.Equal(T0, f.Edct);
        Assert.True(f.Nrp);
        Assert.Equal(T0.AddMinutes(3), f.Off);
    }

    [Fact]
    public void ALandedFlightTfmsKeepsSendingIsWrittenOnce()
    {
        string dir = TempDir(), cache = TempDir();
        var rec = new PostOpsRecorder(dir, null);
        var on = T0.AddMinutes(100);
        for (int m = 100; m < 400; m++) rec.Tick(new[] { S(off: T0, on: on) }, T0.AddMinutes(m));
        rec.SavePending(cache);
        rec = new PostOpsRecorder(dir, null);   // a restart remembers it too
        rec.LoadPending(cache);
        for (int m = 400; m < 430; m++) rec.Tick(new[] { S(off: T0, on: on.AddMinutes(1)) }, T0.AddMinutes(m));
        Assert.Single(File.ReadAllLines(Path.Combine(dir, "2026-12-20.jsonl")));

        // The same callsign and city pair later in the day is another leg.
        rec.Tick(new[] { S(off: T0.AddMinutes(420), on: T0.AddMinutes(520)) }, T0.AddMinutes(540));
        Assert.Equal(2, File.ReadAllLines(Path.Combine(dir, "2026-12-20.jsonl")).Length);
        Assert.Equal(2, rec.Read(rec.Days(7)).Count());
    }

    [Fact]
    public void AnAirborneLegOutlivesTfmsSilenceAfterARestart()
    {
        string dir = TempDir(), cache = TempDir();
        var rec = new PostOpsRecorder(dir, null);
        rec.Tick(new[] { S(off: T0, origDep: T0, origArr: T0.AddMinutes(150)) }, T0.AddMinutes(5));
        rec.SavePending(cache);
        rec = new PostOpsRecorder(dir, null);
        rec.LoadPending(cache);
        rec.Tick(Array.Empty<PostOpsSample>(), T0.AddMinutes(60));   // TFMS has not sent it again yet
        Assert.Empty(rec.Days(7));
        rec.Tick(new[] { S(off: T0, on: T0.AddMinutes(155), fix: "HOBTT") }, T0.AddMinutes(175));
        var f = Assert.Single(rec.Read(rec.Days(7)));
        Assert.Equal(T0.AddMinutes(155), f.On);
        Assert.Equal("CHPPR", f.FixFirst);
    }

    [Fact]
    public void ALegClosedWithoutItsArrivalGetsItWhenTheLandingComes()
    {
        var dir = TempDir();
        var rec = new PostOpsRecorder(dir, null);
        rec.Tick(new[] { S(off: T0, origDep: T0, origArr: T0.AddMinutes(60)) }, T0);
        rec.Tick(Array.Empty<PostOpsSample>(), T0.AddMinutes(125));   // an hour past the plan: given up
        Assert.Null(Assert.Single(rec.Read(rec.Days(7))).On);
        rec.Tick(new[] { S(off: T0) }, T0.AddMinutes(130));
        for (int m = 180; m < 300; m++) rec.Tick(new[] { S(off: T0, on: T0.AddMinutes(170)) }, T0.AddMinutes(m));
        Assert.Equal(2, File.ReadAllLines(Path.Combine(dir, "2026-12-20.jsonl")).Length);
        var f = Assert.Single(rec.Read(rec.Days(7)));
        Assert.Equal(T0.AddMinutes(170), f.On);
        Assert.Equal(T0.AddMinutes(60), f.PlanOn);
    }

    [Fact]
    public void RepeatedCopiesOnFileReadAsOneLegAndTheFirstWins()
    {
        var dir = TempDir();
        var copies = Enumerable.Range(0, 40).Select(i => System.Text.Json.JsonSerializer.Serialize(new PostOpsFlight
        {
            Aid = "DAL123", Dep = "BOS", Arr = "ATL", First = T0.AddMinutes(i), Last = T0.AddMinutes(i),
            Off = T0, On = T0.AddMinutes(100), FixFirst = i == 0 ? "CHPPR" : "HOBTT", FixLast = "HOBTT",
        }, PostOpsRecorder.Json));
        File.WriteAllLines(Path.Combine(dir, "2026-12-20.jsonl"), copies);
        var rec = new PostOpsRecorder(dir, null);
        Assert.Equal("CHPPR", Assert.Single(rec.Read(rec.Days(7))).FixFirst);
    }

    [Fact]
    public void TickWritesTheArrivalDayAndReadsItBack()
    {
        var dir = TempDir();
        var rec = new PostOpsRecorder(dir, null);
        rec.Tick(new[] { S(off: T0, on: T0.AddMinutes(100)) }, T0.AddMinutes(100));
        rec.Tick(Array.Empty<PostOpsSample>(), T0.AddMinutes(130));
        Assert.True(File.Exists(Path.Combine(dir, "2026-12-20.jsonl")));
        var back = rec.Read(rec.Days(7)).ToList();
        Assert.Equal("DAL123", Assert.Single(back).Aid);
    }

    [Fact]
    public void PendingSurvivesARestart()
    {
        var dir = TempDir();
        var a = new PostOpsRecorder(dir, null);
        a.Observe(new[] { S(off: T0) }, T0);
        a.SavePending(dir);
        var b = new PostOpsRecorder(dir, null);
        b.LoadPending(dir);
        Assert.Equal(1, b.OpenCount);
    }

    [Fact]
    public void SummaryGroupsAndAverages()
    {
        var legs = new[]
        {
            new PostOpsFlight { Aid = "DAL1", Dep = "BOS", Arr = "ATL", PlanOn = T0, On = T0.AddMinutes(10), Hold = true },
            new PostOpsFlight { Aid = "DAL2", Dep = "LGA", Arr = "KATL", PlanOn = T0, On = T0.AddMinutes(20) },
            new PostOpsFlight { Aid = "UAL3", Dep = "BOS", Arr = "ORD", PlanOn = T0, On = T0.AddMinutes(-4) },
        };
        var byArr = PostOpsReport.Summarize(legs, "arr");
        var atl = byArr.First();
        Assert.Equal("ATL", atl.Key);      // KATL and ATL are one field
        Assert.Equal(2, atl.Flights);
        Assert.Equal(15, atl.AvgOn);
        Assert.Equal(1, atl.Hold);
        var byCarrier = PostOpsReport.Summarize(legs, "carrier");
        Assert.Equal(new[] { "DAL", "UAL" }, byCarrier.Select(g => g.Key));
        Assert.True(PostOpsReport.Matches(legs[1], new PostOpsReport.Query(null, "ATL", "DAL", null, null)));
        Assert.False(PostOpsReport.Matches(legs[2], new PostOpsReport.Query(null, "ATL", null, null, null)));
    }

    [Fact]
    public void SearchFieldsTakeListsAndGroupingsCombine()
    {
        var legs = new[]
        {
            new PostOpsFlight { Aid = "DAL1", Dep = "BOS", Arr = "ATL", Off = T0, On = T0.AddMinutes(130),
                PlanOff = T0, PlanOn = T0.AddMinutes(120), FixLast = "CHPPR" },
            new PostOpsFlight { Aid = "DAL2", Dep = "LGA", Arr = "KATL", FixLast = "CHPPR" },
            new PostOpsFlight { Aid = "UAL3", Dep = "BOS", Arr = "ORD" },
        };
        // Several values in one field are OR; separate fields are AND.
        var q = new PostOpsReport.Query("BOS,LGA", "ATL", null, null, null);
        Assert.Equal(2, legs.Count(f => PostOpsReport.Matches(f, q)));
        Assert.False(PostOpsReport.Matches(legs[2], q));

        Assert.Equal("BOS, ATL", PostOpsReport.KeyOf(legs[0], "dep,arr"));
        Assert.Equal("CHPPR", PostOpsReport.KeyOf(legs[1], "fix"));
        Assert.Equal("Flights", PostOpsReport.KeyOf(legs[2], "all"));
        Assert.Equal(3, PostOpsReport.Summarize(legs, "dep,arr").Count);

        var g = PostOpsReport.Summarize(legs.Take(1), "all").Single();
        Assert.Equal(120, g.AvgPlanAir);
        Assert.Equal(130, g.AvgActAir);
        Assert.Equal(10, g.AvgAir);

        Assert.Equal("dep,arr", PostOpsReport.ParseBy("DEP, arr"));
        Assert.Equal("arr", PostOpsReport.ParseBy("dep,bogus"));
        Assert.Equal("arr", PostOpsReport.ParseBy("dep,arr,type,day"));
    }

    [Fact]
    public void CriteriaAndDataQualityRules()
    {
        var ok = new PostOpsFlight
        {
            Aid = "DAL1", Dep = "BOS", Arr = "ATL", Off = T0, On = T0.AddMinutes(130),
            PlanOff = T0, PlanOn = T0.AddMinutes(120), FixFirst = "CHPPR", FixLast = "HOBTT", Hold = true
        };
        var noArr = new PostOpsFlight { Aid = "DAL2", Dep = "BOS", Arr = "ATL", Off = T0, PlanOff = T0 };

        // Standard data quality (Figure 59): planned and actual times exist, air times not zero.
        var std = PostOpsReport.ParseRules("""
            [{"e":"airPlan","o":">","v":"0"},{"e":"airAct","o":">","v":"0"},
             {"e":"offPlan","o":"<>","v":"Null"},{"e":"offAct","o":"<>","v":"Null"},
             {"e":"onPlan","o":"<>","v":"Null"},{"e":"onAct","o":"<>","v":"Null"}]
            """);
        Assert.Equal(6, std.Count);
        Assert.True(PostOpsReport.Quality(ok, std));
        Assert.False(PostOpsReport.Quality(noArr, std));

        // Additional criteria: air time difference >= 5 (guide p 54), joined left to right.
        var xc = PostOpsReport.ParseRules("""[{"e":"airDiff","o":">=","v":"5"}]""");
        Assert.True(PostOpsReport.Select(ok, xc));
        Assert.False(PostOpsReport.Select(noArr, xc));
        var or = PostOpsReport.ParseRules("""[{"e":"airDiff","o":">=","v":"50"},{"j":"or","e":"hold","o":"=","v":"Yes"}]""");
        Assert.True(PostOpsReport.Select(ok, or));
        var between = PostOpsReport.ParseRules("""[{"e":"onAct","o":"between","v":"1600","v2":"1700"}]""");
        Assert.True(PostOpsReport.Select(ok, between));   // ON 1610
        var contains = PostOpsReport.ParseRules("""[{"e":"fixLast","o":"contains","v":"HOB"}]""");
        Assert.True(PostOpsReport.Select(ok, contains));
        // Unknown expressions and contains on a number are dropped.
        Assert.Empty(PostOpsReport.ParseRules("""[{"e":"bogus","o":"=","v":"1"},{"e":"airDiff","o":"contains","v":"1"}]"""));

        // Time constraints for each day; a window past midnight wraps.
        Assert.True(PostOpsReport.InWindow(T0, PostOpsReport.ParseWindow("1300-1500")));
        Assert.False(PostOpsReport.InWindow(T0, PostOpsReport.ParseWindow("2200-0200")));
        Assert.Null(PostOpsReport.ParseWindow("2500-0100"));

        // Time bins of actual ON.
        Assert.Equal("16Z", PostOpsReport.KeyOf(ok, "hour"));
        Assert.Equal("1600Z", PostOpsReport.KeyOf(ok, "hour", 15));
    }
    [Fact]
    public void FiledRouteSegmentsCentersAndDistance()
    {
        var f = new PostOpsFlight
        {
            Aid = "USA1406", Dep = "CLT", Arr = "BWI", Filed = "KCLT PAN5 MERIL DCT RDU..RIC.OTT6 KBWI/0059",
            Ctrs = "ZTL ZDC", FiledNm = 300, FlownNm = 320,
        };
        Assert.True(PostOpsReport.RouteHas(f.Filed, "RIC.OTT6"));
        Assert.True(PostOpsReport.RouteHas(f.Filed, "MERIL RDU"));    // DCT is not an element
        Assert.False(PostOpsReport.RouteHas(f.Filed, "OTT6.RIC"));
        Assert.True(PostOpsReport.Matches(f, new PostOpsReport.Query(null, null, null, null, null, Route: "JEN,OTT6")));
        Assert.False(PostOpsReport.Matches(f, new PostOpsReport.Query(null, null, null, null, null, Route: "JEN")));
        Assert.True(PostOpsReport.Matches(f, new PostOpsReport.Query(null, null, null, null, null, DepCtr: "ZTL", ArrCtr: "ZDC", Ctrs: "ZDC")));
        Assert.False(PostOpsReport.Matches(f, new PostOpsReport.Query(null, null, null, null, null, DepCtr: "ZDC")));
        Assert.Equal("ZDC", PostOpsReport.KeyOf(f, "arrctr"));
        Assert.Equal(20, PostOpsReport.Of(f).DistNm);
        f.FlownNm = 150;   // tracked for half the route: not a whole flight
        Assert.Null(PostOpsReport.Of(f).DistNm);
    }

    [Fact]
    public void ArtccBoundsNameCentersAlongAPath()
    {
        var b = new ArtccBounds(new[]
        {
            ("ZAA", new List<(double, double)> { (30, -90), (30, -85), (35, -85), (35, -90) }),
            ("ZBB", new List<(double, double)> { (30, -85), (30, -80), (35, -80), (35, -85) }),
        });
        Assert.Equal("ZAA", b.CenterAt(32, -88));
        Assert.Null(b.CenterAt(40, -88));
        Assert.Equal(new[] { "ZAA", "ZBB" }, b.CentersAlong(new List<(double, double)> { (32, -89), (32, -81) }));
        Assert.InRange(ArtccBounds.PathNm(new List<(double, double)> { (32, -89), (33, -89) }), 59.9, 60.1);
    }

    [Theory]
    [InlineData("KDEN", null, true)]
    [InlineData("DEN", null, true)]
    [InlineData("ATL,DEN", null, true)]
    [InlineData("ATL", null, false)]
    [InlineData(null, "UAL1", true)]
    [InlineData(null, "UAL2", false)]
    [InlineData(null, null, true)]
    public void MayMatch_OnlyTurnsDownLinesThatCannotMatch(string? arr, string? aid, bool want)
    {
        var f = new PostOpsFlight { Aid = "UAL1", Dep = "IAD", Arr = "DEN" };
        var line = System.Text.Json.JsonSerializer.Serialize(f, PostOpsRecorder.Json);
        var q = new PostOpsReport.Query(null, arr, null, null, aid, null, null, null, null);
        Assert.Equal(want, PostOpsReport.MayMatch(line, q));
        Assert.True(PostOpsReport.MayMatch(line, q) || !PostOpsReport.Matches(f, q));
    }
}
