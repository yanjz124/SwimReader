namespace SwimServer.Tests;

/// <summary>
/// The history behind the TGUI's Traffic Count (past 24 hours) and Delay Reporting. What is worth
/// pinning: the recorder keeps the terminal meter fix's last STA (delay periods close out after
/// the last delayed flight crosses it), the range is cut on that crossing, and a flight both
/// finished and still open is listed once.
/// </summary>
public class TguiHistoryTests
{
    private static readonly DateTime T0 = new(2026, 12, 21, 14, 0, 0, DateTimeKind.Utc);

    private static FlowSample S(string aid, double delay, DateTime staMfx) =>
        new(aid, "PHL", "ORD", "B738", "ARRIVAL", "PCT", "27R", "G1", "BOJID", "STR", "WEST",
            delay, "ZNY", "BOJID", delay, false, false, false, staMfx.AddMinutes(20), staMfx.AddMinutes(20 - delay),
            new List<(string, double?)> { ("ZNY", delay) },
            StaMfx: staMfx, EtaMfx: staMfx.AddMinutes(-delay));

    [Fact]
    public void Recorder_KeepsTheLastMeterFixTimes()
    {
        var r = new FlowOutcomeRecorder(Path.Combine(Path.GetTempPath(), "tgh-" + Guid.NewGuid().ToString("N")), null);
        r.Observe(new[] { S("AAL1", 10, T0.AddMinutes(30)) }, T0);
        r.Observe(new[] { S("AAL1", 18, T0.AddMinutes(34)) }, T0.AddMinutes(1));
        var o = r.OpenSnapshot().Single();
        Assert.Equal(T0.AddMinutes(34), o.StaMfxLast);
        Assert.Equal(T0.AddMinutes(16), o.EtaMfxLast);
        Assert.Equal(18, o.PeakMin);
    }

    [Fact]
    public void Rows_CutOnTheMeterFixCrossing_OneRowPerFlight()
    {
        FlowOutcome O(string aid, DateTime mfx, string apt = "PHL") => new()
        {
            Aid = aid, Apt = apt, First = mfx.AddMinutes(-60), Last = mfx, StaMfxLast = mfx, PeakMin = 5,
        };
        var inside = O("IN1", T0.AddHours(1));
        var done = new[] { inside, O("OLD", T0.AddHours(-30)), O("ELSE", T0.AddHours(1), "BOS") };
        var open = new[] { O("IN1", T0.AddHours(1)), O("LIVE", T0.AddHours(2)) };
        open[0].First = inside.First;    // the same flight, still open
        var rows = TguiHistory.Rows(done, open, "PHL", T0.AddHours(-24), T0.AddHours(3), s => s);
        var json = System.Text.Json.JsonSerializer.Serialize(rows);
        Assert.Equal(2, rows.Length);
        Assert.Contains("\"IN1\"", json);
        Assert.Contains("\"LIVE\"", json);
        Assert.DoesNotContain("OLD", json);
        Assert.DoesNotContain("ELSE", json);
    }

    [Fact]
    public void Read_ForOneAirport_SkipsTheOthers()
    {
        var dir = Path.Combine(Path.GetTempPath(), "tgh-" + Guid.NewGuid().ToString("N"));
        var r = new FlowOutcomeRecorder(dir, null);
        File.WriteAllLines(Path.Combine(dir, "2026-12-21.jsonl"), new[] { "PHL", "BOS", "PHL" }.Select((apt, i) =>
            System.Text.Json.JsonSerializer.Serialize(new FlowOutcome { Aid = "F" + i, Apt = apt, Dep = "PHL", First = T0 }, FlowOutcomeRecorder.Json)));
        Assert.Equal(new[] { "F0", "F2" }, r.Read(new[] { "2026-12-21" }, "PHL").Select(o => o.Aid));
        Assert.Equal(3, r.Read(new[] { "2026-12-21" }).Count());
    }

    [Fact]
    public async Task SlowReport_AnAnswerPastTheStaleLimitIsNotServed()
    {
        int n = 0;
        var r = new SlowReports(TimeSpan.Zero, TimeSpan.FromSeconds(5), staleLimit: TimeSpan.FromMilliseconds(50));
        Assert.Equal(1, await r.Get("k", () => ++n));
        await Task.Delay(120);
        Assert.Equal(2, await r.Get("k", () => ++n));
    }

    [Fact]
    public void DayFiles_IncludeTheDayAfter()
    {
        var d = TguiHistory.DayFiles(T0.AddHours(-20), T0);
        Assert.Equal(new[] { "2026-12-20", "2026-12-21", "2026-12-22" }, d);
    }
}
