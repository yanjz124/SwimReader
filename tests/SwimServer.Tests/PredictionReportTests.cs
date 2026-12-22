using System.Text.Json;

namespace SwimServer.Tests;

/// <summary>
/// The prediction accuracy report and the snapshots it is built on. Pinned: the sign of the error,
/// that nothing seen at or after touchdown is scored as a prediction, that a snapshot belongs to its
/// mark, and that TBFM and TFMS are scored on the same flights.
/// </summary>
public class PredictionReportTests
{
    private static readonly DateTime T0 = new(2026, 12, 21, 14, 0, 0, DateTimeKind.Utc);
    private static JsonElement J(object o) => JsonSerializer.SerializeToElement(o);

    private static FlowSample S(DateTime? sta, DateTime? eta, string aid = "A1") =>
        new(aid, "PHX", "JFK", "B738", "ARRIVAL", "P50", "8", "G1", "MFX", "STR", "EAST", 0, "ZAB", "PT", 0,
            false, false, false, sta, eta, new List<(string, double?)>());

    private static FlowOutcomeRecorder Rec(DateTime on)
    {
        var dir = Path.Combine(Path.GetTempPath(), "acctest-" + Guid.NewGuid().ToString("N"));
        return new FlowOutcomeRecorder(dir, (_, _, _) => new FlowJoin(on, null, null, null, null, "COMPLETED"));
    }

    private static FlowOutcome O(DateTime on, DateTime first, DateTime? sta, string apt = "PHX") =>
        new() { Aid = "A", Apt = apt, First = first, Last = on, On = on, StaRwyFirst = sta, EtaRwyFirst = sta };

    private static JsonElement Build(params FlowOutcome[] rows) =>
        J(PredictionReport.Build("PHX", rows, new[] { "2026-12-21" }, null, null));

    [Fact]
    public void Recorder_SnapshotsOncePerMark_OnlyJustBelowIt()
    {
        var r = Rec(T0.AddMinutes(41));
        var sta = T0.AddMinutes(40);
        for (int i = 0; i <= 30; i++)      // 40 minutes to go down to 10
            r.Observe(new[] { S(sta, sta.AddMinutes(-2)) }, T0.AddMinutes(i), (_, _) => sta.AddMinutes(5));
        var o = Assert.Single(r.TakeSettled(T0.AddHours(1)));
        // First seen at 40 to go, and the 45 mark's window is (40, 45], so 45 stays empty.
        Assert.Equal(new[] { 10, 20, 30 }, o.Leads!.Keys.OrderBy(k => k));
        Assert.Equal(new int?[] { 600, 2400, 2280, 2700 }, o.Leads[30]);
    }

    [Fact]
    public void Snapshots_SurviveTheDayFile_AndScoreAgainstTheLanding()
    {
        var on = T0.AddMinutes(43);
        var r = Rec(on);
        var sta = T0.AddMinutes(40);
        r.Tick(new[] { S(sta, sta.AddMinutes(-2)) }, T0.AddMinutes(10), (_, _) => sta.AddMinutes(5));
        r.Tick(Array.Empty<FlowSample>(), T0.AddHours(2));
        var j = J(PredictionReport.Build("PHX", r.Read(r.Days(5)), new[] { "d" }, null, null));
        var row = j.GetProperty("leads").EnumerateArray().Single(x => x.GetProperty("Lead").GetInt32() == 30);
        Assert.Equal(1, row.GetProperty("N").GetInt32());
        Assert.Equal(3, row.GetProperty("Sta").GetProperty("BiasMin").GetDouble());     // landed 3 later than the STA
        Assert.Equal(5, row.GetProperty("Eta").GetProperty("BiasMin").GetDouble());
        Assert.Equal(-2, row.GetProperty("Tfms").GetProperty("BiasMin").GetDouble());   // and 2 before TFMS's ETA
    }

    [Fact]
    public void Leads_CountOnlyFlightsBothSystemsPredicted()
    {
        var a = O(T0.AddHours(1), T0, T0.AddHours(1));
        a.Leads = new() { [30] = new int?[] { 1800, 3600, 3600, null } };
        var j = Build(a);
        Assert.All(j.GetProperty("leads").EnumerateArray(), x => Assert.Equal(0, x.GetProperty("N").GetInt32()));
    }

    [Fact]
    public void Error_IsActualMinusPredicted_AndBadJoinsAreCountedNotScored()
    {
        var on = T0.AddHours(2);
        var f = Build(O(on, T0, on.AddMinutes(-4)), O(on, T0, on.AddMinutes(500))).GetProperty("first");
        Assert.Equal(1, f.GetProperty("N").GetInt32());
        Assert.Equal(1, f.GetProperty("Dropped").GetInt32());
        Assert.Equal(4, f.GetProperty("BiasMin").GetDouble());
        Assert.Equal(120, f.GetProperty("LeadMin").GetDouble());
    }

    [Fact]
    public void ATimeFirstSeenAfterTouchdown_IsNotAPrediction()
    {
        var on = T0.AddHours(1);
        var late = O(on, on.AddMinutes(1), on);
        late.FrozenAt = on.AddMinutes(2); late.StaRwyFrozen = on;
        var j = Build(late);
        Assert.Equal(1, j.GetProperty("landed").GetInt32());
        Assert.Equal(0, j.GetProperty("first").GetProperty("N").GetInt32());
        Assert.Equal(0, j.GetProperty("frozen").GetProperty("N").GetInt32());
    }

    [Fact]
    public void AFlightThatLandedThere_CountsWhateverTbfmCallsIt()
    {
        var on = T0.AddHours(1);
        var o = O(on, T0, on);
        o.Cat = "OVERFLIGHT";
        Assert.Equal(1, Build(o).GetProperty("landed").GetInt32());
    }

    [Fact]
    public async Task SlowReport_SaysStillBuilding_AndBuildsOnce()
    {
        var gate = new ManualResetEventSlim();
        int builds = 0;
        var r = new SlowReports(TimeSpan.FromMinutes(1), TimeSpan.FromMilliseconds(20));
        object Slow() { Interlocked.Increment(ref builds); gate.Wait(); return "done"; }
        Assert.Null(await r.Get("k", Slow));
        Assert.Null(await r.Get("k", Slow));
        gate.Set();
        object? body = null;
        for (int i = 0; i < 200 && body == null; i++) body = await r.Get("k", Slow);
        Assert.Equal("done", body);
        Assert.Equal(1, builds);
    }

    [Fact]
    public async Task SlowReport_AFailedBuildIsReported_ThenRetried()
    {
        var r = new SlowReports(TimeSpan.FromMinutes(1), TimeSpan.FromSeconds(5));
        await Assert.ThrowsAsync<InvalidOperationException>(() => r.Get("k", () => throw new IOException("disk")));
        Assert.Equal("ok", await r.Get("k", () => "ok"));
    }

    [Fact]
    public void Histogram_CountsEveryScoredFlightOnce_WithOnTimeInOneBar()
    {
        var h = PredictionReport.Hist(new double?[] { 0, -1, 0.9, 1, -40, 15, null, 300 });
        Assert.Equal(6, h.Sum(b => b.N));
        Assert.Equal(3, h.Single(b => b.Lo == -1).N);
        Assert.Equal(1, h[0].N);
        Assert.Equal(1, h[^1].N);
    }

    [Fact]
    public void National_ListsOnlyAirportsWithEnoughLandings()
    {
        var on = T0.AddHours(1);
        var rows = Enumerable.Range(0, PredictionReport.MinAirport).Select(_ => O(on, T0, on))
            .Append(O(on, T0, on, "XYZ"));
        var j = J(PredictionReport.Build(null, rows, new[] { "d" }, null, null));
        Assert.Equal("PHX", Assert.Single(j.GetProperty("airports").EnumerateArray()).GetProperty("apt").GetString());
    }

    [Fact]
    public void TfmsEtas_SkipLandedFlights_AndPreferTheAirborneLeg()
    {
        TfmsFlight F(string arr, string status, double etaMin, DateTime? on = null) => new()
        { Callsign = "AAL1", ArrArpt = arr, FlightStatus = status, Eta = T0.AddMinutes(etaMin), RunwayArrival = on };
        var e = PredictionReport.TfmsEtas(new[]
        {
            F("KPHX", "PLANNED", 10), F("KPHX", "ACTIVE", 50), F("KPHX", "PLANNED", 20),
            F("PHNL", "COMPLETED", 5, T0),
        }, T0);
        Assert.Equal(T0.AddMinutes(50), e[PredictionReport.EtaKey("aal1", "PHX")]);
        Assert.False(e.ContainsKey(PredictionReport.EtaKey("AAL1", "HNL")));
        Assert.Equal(PredictionReport.EtaKey("AAL1", "PHNL"), PredictionReport.EtaKey("AAL1", "HNL"));
    }
}
