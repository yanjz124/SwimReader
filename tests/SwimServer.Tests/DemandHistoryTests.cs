namespace SwimServer.Tests;

/// <summary>
/// The demand recorder and its scoring. What is pinned is what would still look plausible when
/// wrong: a forecast is the one held at its lead, never a later one; an empty table after a restart
/// is not a forecast of zero; and a half-seen hour is not scored as a quiet one.
/// </summary>
public class DemandHistoryTests
{
    private static readonly DateTime T0 = new(2026, 12, 21, 12, 0, 0, DateTimeKind.Utc);
    private static readonly AirportRate Rate = new(30, 40, "tfms");

    private sealed class Rig : IDisposable
    {
        public readonly string Dir = Directory.CreateTempSubdirectory("demand").FullName;
        public DemandHistory H;
        public DateTime Now = T0;
        public long Count;
        public Func<DateTime, List<AirportLoad.Item>> Demand = _ => new();
        public List<Movement> Moves = new();
        public Dictionary<string, AirportRate> Rates = new() { ["ATL"] = Rate };
        public Rig() => H = New();
        public DemandHistory New() => new(Path.Combine(Dir, "days"), a => a != "EGLL");
        public void Run(int minutes, bool feed = true)
        {
            for (int i = 0; i < minutes; i++, Now = Now.AddMinutes(1))
                H.Tick(Now, feed ? ++Count : Count, Moves, (_, _) => Demand(Now), () => Rates);
        }
        public List<DemandHour> Rows(string? apt = null) => H.Read(T0.AddDays(-1), apt);
        public void Dispose() => Directory.Delete(Dir, true);
    }

    static List<AirportLoad.Item> At(string apt, DateTime t, int n) =>
        Enumerable.Repeat(new AirportLoad.Item(apt, true, t, false), n).ToList();

    static Movement Land(string aid, DateTime t, bool est = false) => new(aid, "JFK", "ATL", true, t, est);

    [Fact]
    public void Each_lead_keeps_the_forecast_held_then()
    {
        using var r = new Rig();
        var h = T0.AddHours(8);
        // The forecast for the hour grows by ten every hour that passes.
        r.Demand = now => At("ATL", h.AddMinutes(20), 10 * (int)(now - T0).TotalHours);
        r.Run(60 * 10);
        var row = Assert.Single(r.Rows("ATL"), x => x.H == h);
        Assert.Equal(new int?[] { 70, 60, 40, 20 }, row.Fa);
        Assert.Equal(new int?[] { 0, 0, 0, 0 }, row.Fd);
        Assert.Equal(30, row.Aar);
        Assert.Equal(60, row.Min);
    }

    [Fact]
    public void No_forecast_until_the_table_has_warmed()
    {
        using var r = new Rig();
        r.Run(DemandHistory.WarmMinutes - 1);
        Assert.Equal(0, r.H.SnapshotCount);
        r.Run(16);
        Assert.Equal(1, r.H.SnapshotCount);
        r.Run(DemandHistory.QuietMinutes, feed: false);
        Assert.False(r.H.Warm);
    }

    [Fact]
    public void A_forecast_missing_at_its_time_slips_at_most_half_an_hour()
    {
        using var r = new Rig();
        r.Run(60 * 4);
        var row = r.Rows("ATL").Single(x => x.H == T0.AddHours(2));
        // Warm at 12:29, so the first forecast is 12:30: 1 h lead exact, 2 h lead slips from 12:00.
        Assert.Equal(new int?[] { 0, 0, null, null }, row.Fa);
        Assert.Null(r.Rows("ATL").Single(x => x.H == T0.AddHours(1)).Fa[1]);
    }

    [Fact]
    public void Landings_count_once_in_the_hour_of_their_runway_time()
    {
        using var r = new Rig();
        r.Run(60);
        r.Moves = new() { Land("DAL1", T0.AddMinutes(50), est: true), Land("DAL2", T0.AddMinutes(40)), Land("DAL3", T0.AddMinutes(45), est: true) };
        r.Run(5);
        // DAL1's runway time arrives and is in the next hour; an estimate never replaces DAL2's.
        r.Moves = new() { Land("DAL1", T0.AddMinutes(61)), Land("DAL2", T0.AddMinutes(63), est: true) };
        r.Run(60 * 3);
        var rows = r.Rows("ATL").ToDictionary(x => x.H);
        Assert.Equal((2, 1), (rows[T0].Arr, rows[T0].ArrEst));
        Assert.Equal((1, 0), (rows[T0.AddHours(1)].Arr, rows[T0.AddHours(1)].ArrEst));
    }

    [Fact]
    public void Only_rated_or_busy_us_airports_are_kept()
    {
        using var r = new Rig();
        r.Demand = now => At("EGLL", now.AddMinutes(30), 90).Concat(At("SAV", now.AddMinutes(30), 5))
            .Concat(At("MCO", now.AddMinutes(30), 60)).ToList();
        r.Run(60 * 3);
        Assert.Equal(new[] { "ATL", "MCO" }, r.Rows().Select(x => x.Apt).Distinct().Order());
    }

    [Fact]
    public void A_restart_keeps_forecasts_and_does_not_write_an_hour_twice()
    {
        using var r = new Rig();
        r.Demand = _ => At("ATL", T0.AddHours(8).AddMinutes(5), 25);
        r.Run(60 * 4);
        r.H.SavePending(r.Dir);
        r.H = r.New();
        r.H.LoadPending(r.Dir);
        r.Run(60 * 6);
        var rows = File.ReadLines(Directory.GetFiles(Path.Combine(r.Dir, "days")).Single()).ToList();
        Assert.Equal(rows.Count, rows.Distinct().Count());
        Assert.Equal(new int?[] { 25, 25, 25, 25 }, r.Rows("ATL").Single(x => x.H == T0.AddHours(8)).Fa);
    }

    [Fact]
    public void An_hour_the_feed_mostly_missed_has_no_actual()
    {
        var row = new DemandHour { H = T0, Apt = "ATL", Min = 20, Aar = 30, Arr = 3, Fa = new int?[] { 30, 30, 30, 30 } };
        Assert.Null(DemandReview.Of(row, 0, true).Actual);
        Assert.Equal(0, DemandReview.Score(new[] { DemandReview.Of(row, 0, true) }).Hours);
    }

    [Fact]
    public void Score_measures_against_the_lesser_of_demand_and_rate()
    {
        DemandReview.Hour H(int f, double? rate, int a) => new(T0, f, rate, a, 0, "tfms", 60);
        var s = DemandReview.Score(new[] { H(40, 30, 27), H(10, 30, 12), H(8, null, 8) });
        Assert.Equal(3, s.Hours);
        Assert.Equal(1, s.OverHours);
        Assert.Equal(90, s.Delivered);                 // 27 of 30
        Assert.Equal(97.5, s.Score);                   // (27 + 12) / (30 + 10)
        Assert.Equal(5, s.MissPerHour);                // (13 + 2 + 0) / 3
        Assert.Equal(-19, s.DiffPct);                  // 47 against 58
    }

    [Fact]
    public void Rate_takes_the_first_feed_with_a_real_number()
    {
        Assert.Equal(new AirportRate(132, 60, "tfdm"), AirportRates.Pick(0, 60, 132, null, 90));
        Assert.Equal(new AirportRate(36, null, "tbfm"), AirportRates.Pick(null, null, null, null, 36));
        Assert.Null(AirportRates.Pick(0, 0, null, null, null));
    }
}
