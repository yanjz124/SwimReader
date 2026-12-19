using System.Text.Json;

namespace SwimServer.Tests;

/// <summary>
/// The metering outcome recorder and the report built on it. The rules worth pinning are the
/// ones that render as a plausible number when wrong: the recorded hold is the chain MAXIMUM at
/// its peak (never a sum, never the last value), a flight is closed only after TBFM has let go of
/// it for 15 minutes, "metered" starts at 1 minute, and accuracy is actual minus predicted.
/// </summary>
public class FlowOutcomeTests
{
    private const string Ns = "urn:us:gov:dot:faa:atm:tfm:tbfmmeteringpublication:1.1.0";
    private static readonly DateTime T0 = new(2026, 12, 18, 14, 0, 0, DateTimeKind.Utc);

    private static string T(double minutesFromNow) =>
        DateTime.UtcNow.AddMinutes(minutesFromNow).ToString("yyyy-MM-ddTHH:mm:ssZ");

    private static string Link(string ctr, string aid, string apt, string point, double staMin, double etaMin,
                               double? staRwyMin = null, double? etaRwyMin = null, string tracon = "EDC",
                               string? rwy = null, bool frozen = false)
    {
        var sta = $"<sta><mfx>{point}</mfx><sta_sfx>{T(staMin)}</sta_sfx><sta_dfx>{T(staMin)}</sta_dfx>"
                + (staRwyMin is { } sr ? $"<sta_rwy>{T(sr)}</sta_rwy>" : "") + "</sta>";
        var eta = $"<eta><mfx>{point}</mfx><eta_sfx>{T(etaMin)}</eta_sfx><eta_dfx>{T(etaMin)}</eta_dfx>"
                + (etaRwyMin is { } er ? $"<eta_rwy>{T(er)}</eta_rwy>" : "") + "</eta>";
        var mrp = $"<mrp><mfx>{point}</mfx><sfx>{point}</sfx><dfx>{point}</dfx><tra>{tracon}</tra>"
                + $"<gat>{ctr}_GATE</gat><scn>{apt}_{point}</scn><cat>ARRIVAL</cat>"
                + (rwy is null ? "" : $"<rwy>{rwy}</rwy><cfg>EAST</cfg>") + "</mrp>";
        var flt = $"<flt><aid>{aid}</aid><apt>{apt}</apt><dap>JFK</dap><typ>H/B763/L</typ></flt>";
        var sch = $"<sch><sfz>{(frozen ? "YES" : "NO")}</sfz><sus>NO</sus><man>NO</man></sch>";
        return $"<env xmlns=\"{Ns}\" envSrce=\"TMA.{ctr}.FAA.GOV\" envTime=\"{T(0)}\">"
             + $"<tma msgId=\"1\" msgTime=\"{T(0)}\">"
             + $"<air airType=\"AMD\" aid=\"{aid}\" dap=\"JFK\" apt=\"{apt}\" tmaId=\"{ctr}{aid}\" gufi=\"KX000000AA\">"
             + flt + mrp + sch + sta + eta + "</air></tma></env>";
    }

    private static FlowSample S(string aid, double? delay, string? ctr = "ZAU", bool frozen = false,
                                DateTime? staRwy = null, string apt = "PHX") =>
        new(aid, apt, "JFK", "B738", "ARRIVAL", "P50", "8", "G1", "MFX", "STR", "EAST",
            delay, ctr, "PT", delay, frozen, false, false, staRwy, staRwy?.AddMinutes(-(delay ?? 0)),
            new List<(string, double?)> { (ctr ?? "", delay) });

    private static string TempDir()
    {
        var d = Path.Combine(Path.GetTempPath(), "flowtest-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(d);
        return d;
    }

    // ── sampling from the TBFM state ─────────────────────────────────────────

    [Fact]
    public void Sample_TakesTheChainMaximum_AndItsCenter_AndTerminalStructure()
    {
        var b = new TbfmBridge("u", "p", "q", "h", "v");
        b.Process(Link("ZOB", "TST200", "PHX", "ZAU_N", staMin: 20, etaMin: 20));
        b.Process(Link("ZAU", "TST200", "PHX", "BFFMP", staMin: 45, etaMin: 39));   // +6 here
        b.Process(Link("ZAB", "TST200", "PHX", "ZDVPHXX", staMin: 70, etaMin: 70,
                       staRwyMin: 86, etaRwyMin: 85.5, tracon: "P50", rwy: "8"));
        var s = Assert.Single(b.OutcomeSamples(DateTime.UtcNow));
        Assert.Equal(6.0, s.DelayMin);           // max, not 6 + 0 + 0
        Assert.Equal("ZAU", s.HoldCtr);
        Assert.Equal("BFFMP", s.HoldPoint);
        Assert.Equal("P50", s.Tracon);           // the terminal link's, not "EDC"
        Assert.Equal("8", s.Rwy);
        Assert.Equal("B763", s.Type);            // not the wake prefix "H"
        Assert.Equal(3, s.Links.Count);
        Assert.Equal(0.5, s.RwyDelayMin);
    }

    // ── accumulating ─────────────────────────────────────────────────────────

    [Fact]
    public void Recorder_KeepsFirstPeakAndLast_AndClosesOnlyAfterSettling()
    {
        var r = new FlowOutcomeRecorder(TempDir(), null);
        var sta1 = T0.AddMinutes(40);
        var sta2 = T0.AddMinutes(44);
        r.Observe(new[] { S("A1", 1.0, "ZOB", staRwy: sta1) }, T0);
        r.Observe(new[] { S("A1", 7.5, "ZAU", frozen: true, staRwy: sta2) }, T0.AddMinutes(1));
        r.Observe(new[] { S("A1", 0.2, "ZAB", frozen: true, staRwy: sta2) }, T0.AddMinutes(2));

        // Still inside the settle window: nothing closes.
        Assert.Empty(r.TakeSettled(T0.AddMinutes(2) + FlowOutcomeRecorder.SettleAfter - TimeSpan.FromSeconds(1)));
        var o = Assert.Single(r.TakeSettled(T0.AddMinutes(2) + FlowOutcomeRecorder.SettleAfter));

        Assert.Equal(1.0, o.FirstMin);
        Assert.Equal(7.5, o.PeakMin);
        Assert.Equal("ZAU", o.PeakCtr);
        Assert.Equal(0.2, o.LastMin);
        Assert.Equal(T0.AddMinutes(1), o.FrozenAt);
        Assert.Equal(sta2, o.StaRwyFrozen);
        Assert.Equal(sta1, o.StaRwyFirst);
        Assert.Equal(sta2, o.StaRwyLast);
        Assert.Equal(3, o.Samples);
        Assert.Equal(3, o.Ctrs!.Count);
        Assert.Equal(0, r.OpenCount);
    }

    [Fact]
    public void Tick_JoinsOtherFeeds_AndWritesOneLinePerFlight_OnItsLandingDay()
    {
        var dir = TempDir();
        var on = new DateTime(2026, 12, 19, 0, 5, 0, DateTimeKind.Utc);   // lands after midnight UTC
        var r = new FlowOutcomeRecorder(dir, (aid, apt, dep) =>
            aid == "A1" ? new FlowJoin(on, on.AddHours(-3), null, null, on.AddHours(-3).AddMinutes(-2), "COMPLETED") : null);
        r.Tick(new[] { S("A1", 3), S("B2", 0.1) }, T0);
        r.Tick(Array.Empty<FlowSample>(), T0 + FlowOutcomeRecorder.SettleAfter);

        var days = r.Days(10);
        var all = r.Read(days).ToList();
        Assert.Equal(2, all.Count);
        var a = all.Single(o => o.Aid == "A1");
        Assert.Equal(on, a.On);
        Assert.Equal("COMPLETED", a.Tfms);
        Assert.Contains("2026-12-19", days);     // A1 by its landing day
        Assert.Contains("2026-12-18", days);     // B2 by its last-seen day
        Assert.Null(all.Single(o => o.Aid == "B2").On);
    }

    [Fact]
    public void Pending_SurvivesARestart()
    {
        var cache = TempDir();
        var r1 = new FlowOutcomeRecorder(TempDir(), null);
        r1.Observe(new[] { S("A1", 4) }, T0);
        r1.SavePending(cache);

        var r2 = new FlowOutcomeRecorder(TempDir(), null);
        r2.LoadPending(cache);
        r2.Observe(new[] { S("A1", 9) }, T0.AddMinutes(1));
        var o = Assert.Single(r2.TakeSettled(T0.AddMinutes(1) + FlowOutcomeRecorder.SettleAfter));
        Assert.Equal(4.0, o.FirstMin);
        Assert.Equal(9.0, o.PeakMin);
        Assert.Equal(T0, o.First);
    }

    // ── the report ───────────────────────────────────────────────────────────

    private static FlowOutcome O(string aid, double? peak, DateTime on, string ctr = "ZAU",
                                 DateTime? staLast = null, DateTime? edct = null, DateTime? off = null) =>
        new()
        {
            Aid = aid, Apt = "PHX", PeakMin = peak, FirstMin = peak, PeakCtr = ctr, PeakPoint = "PT",
            First = on.AddHours(-1), Last = on.AddMinutes(-5), On = on, StaRwyLast = staLast,
            Edct = edct, Off = off, Ctrs = peak is { } p ? new Dictionary<string, double> { [ctr] = p } : null,
        };

    private static JsonElement J(object o) => JsonSerializer.SerializeToElement(o);

    [Fact]
    public void Report_CountsMeteredFromOneMinute_AndSumsPeaks()
    {
        var on = new DateTime(2026, 12, 18, 18, 30, 0, DateTimeKind.Utc);
        var rows = new[] { O("A", 0.5, on), O("B", 1.0, on), O("C", 11.0, on, "ZDV"), O("D", null, on) };
        var j = J(FlowReport.Airport("PHX", rows, new[] { "2026-12-18" }, null, null));
        Assert.Equal(4, j.GetProperty("flights").GetInt32());
        Assert.Equal(2, j.GetProperty("metered").GetInt32());
        Assert.Equal(0.2, j.GetProperty("holdHours").GetDouble());   // (1 + 11) / 60
        Assert.Equal(11.0, j.GetProperty("maxMin").GetDouble());
        var hour = j.GetProperty("hours")[18];
        Assert.Equal(4, hour.GetProperty("flights").GetDouble());
        Assert.Equal(12, hour.GetProperty("holdMin").GetDouble());
        var top = j.GetProperty("byCtr")[0];
        Assert.Equal("ZDV", top.GetProperty("Key").GetString());
    }

    [Fact]
    public void Report_HourIsLocalWhenTheAirportHasAZone()
    {
        var tz = TimeZoneInfo.FindSystemTimeZoneById("America/Phoenix");   // UTC-7, no DST
        var on = new DateTime(2026, 12, 18, 18, 30, 0, DateTimeKind.Utc);
        var j = J(FlowReport.Airport("PHX", new[] { O("A", 5, on) }, new[] { "2026-12-18" }, tz, "America/Phoenix"));
        Assert.Equal(1, j.GetProperty("hours")[11].GetProperty("flights").GetDouble());
        Assert.Equal(0, j.GetProperty("hours")[18].GetProperty("flights").GetDouble());
    }

    [Fact]
    public void Report_AccuracyIsActualMinusPredicted_AndEdctWindowIsPlusMinusFive()
    {
        var on = new DateTime(2026, 12, 18, 18, 30, 0, DateTimeKind.Utc);
        var e = on.AddHours(-3);
        var rows = new[]
        {
            O("A", 2, on, staLast: on.AddMinutes(-3), edct: e, off: e.AddMinutes(4)),   // landed 3 late; EDCT ok
            O("B", 2, on, staLast: on.AddMinutes(-1), edct: e, off: e.AddMinutes(9)),   // 1 late; EDCT late
            O("C", 2, on, staLast: on.AddMinutes(500)),                                 // >2 h off: a bad join, ignored
        };
        var j = J(FlowReport.Airport("PHX", rows, new[] { "2026-12-18" }, null, null));
        var last = j.GetProperty("accuracy").GetProperty("staLast");
        Assert.Equal(2, last.GetProperty("n").GetInt32());
        Assert.True(last.GetProperty("medianMin").GetDouble() > 0);   // + = landed later than predicted
        var g = j.GetProperty("ground");
        Assert.Equal(2, g.GetProperty("withEdct").GetInt32());
        Assert.Equal(50, g.GetProperty("compliantPct").GetDouble());
        Assert.Equal(50, g.GetProperty("latePct").GetDouble());
    }

    [Fact]
    public void Report_MasksCallsignsThroughTheGivenFunction()
    {
        var on = new DateTime(2026, 12, 18, 18, 30, 0, DateTimeKind.Utc);
        var j = J(FlowReport.Airport("PHX", new[] { O("N123AB", 5, on) }, new[] { "2026-12-18" }, null, null,
                                      cs => "MASKED"));
        Assert.Equal("MASKED", j.GetProperty("worst")[0].GetProperty("aid").GetString());
    }

    [Fact]
    public void Summary_RanksAirportsByHoldHours()
    {
        var on = new DateTime(2026, 12, 18, 18, 30, 0, DateTimeKind.Utc);
        var a = O("A", 30, on); a.Apt = "ORD";
        var b = O("B", 2, on);
        var j = J(FlowReport.Summary(new[] { a, b }, 7, new[] { "2026-12-18" }));
        Assert.Equal("ORD", j.GetProperty("airports")[0].GetProperty("apt").GetString());
    }
}
