using SwimServer;

namespace SwimServer.Tests;

public class SplitHistoryTests
{
    static readonly DateTime T = new(2026, 12, 16, 14, 20, 0, DateTimeKind.Utc);

    static SplitPosition P(string id, params string[] favs) => new() { PrimarySector = id, FavNumbers = favs };

    static string[] Text(SplitPosition[] before, SplitPosition[] after) =>
        SplitHistory.Diff("ZKC", before, after, T)!.Lines.Select(l => l.Text).ToArray();

    [Fact]
    public void Same_assignments_are_not_a_change()
    {
        // Order, the feed's duplicate rows and a missing leading zero are not changes.
        SplitPosition[] a = [P("62", "6201", "0301"), P("68", "6801")];
        SplitPosition[] b = [P("68", "06801"), P("62", "0301", "6201"), P("62", "0301", "6201")];
        Assert.Null(SplitHistory.Diff("ZKC", a, b, T));
    }

    [Fact]
    public void Opening_a_position_is_a_split() =>
        Assert.Equal(["62 split into 62 and 03"],
            Text([P("62", "6201", "0301")], [P("62", "6201"), P("03", "0301")]));

    [Fact]
    public void Splitting_away_entirely_leaves_the_old_name_out() =>
        Assert.Equal(["62 split into 03 and 97"],
            Text([P("62", "0301", "9701")], [P("03", "0301"), P("97", "9701")]));

    [Fact]
    public void Closing_into_another_position_is_a_combine() =>
        Assert.Equal(["03 combined into 62"],
            Text([P("62", "6201"), P("03", "0301")], [P("62", "6201", "0301")]));

    [Fact]
    public void Airspace_can_move_with_both_positions_staying_open() =>
        Assert.Equal(["sector 003 moved from 62 to 97"],
            Text([P("62", "6201", "0301"), P("97", "9701")], [P("62", "6201"), P("97", "9701", "0301")]));

    [Fact]
    public void Renamed_closed_opened_and_dropped()
    {
        Assert.Equal(["62 became 97"], Text([P("62", "6201")], [P("97", "6201")]));
        Assert.Equal(["62 closed"], Text([P("62", "6201"), P("97", "9701")], [P("97", "9701")]));
        Assert.Equal(["62 opened with sector 062"], Text([P("97", "9701")], [P("97", "9701"), P("62", "6201")]));
        Assert.Equal(["sector 003 dropped by 62"], Text([P("62", "6201", "0301")], [P("62", "6201")]));
    }

    [Fact]
    public void Undoing_the_moves_restores_the_earlier_map()
    {
        SplitPosition[] before = [P("62", "6201", "0301", "7201"), P("44", "4401"), P("05", "0501")];
        SplitPosition[] after = [P("62", "6201"), P("03", "0301"), P("44", "4401", "7201"), P("98", "9801")];
        var own = SplitHistory.Owners(after);
        foreach (var m in SplitHistory.Diff("ZKC", before, after, T)!.Moves)
            if (m.From is null) own.Remove(m.Volume); else own[m.Volume] = m.From;
        Assert.Equal(SplitHistory.Owners(before).OrderBy(k => k.Key), own.OrderBy(k => k.Key));
    }

    [Fact]
    public void Log_survives_a_restart_and_drops_what_is_too_old()
    {
        var dir = Directory.CreateTempSubdirectory("split-history").FullName;
        try
        {
            SplitChange At(DateTime t) => SplitHistory.Diff("ZKC", [P("62", "6201")], [P("97", "6201")], t, t.AddHours(-3))!;
            var log = new SplitHistory();
            log.Load(dir, T);
            log.Add(At(T.AddHours(-20)));
            log.Add(At(T));
            File.AppendAllText(Path.Combine(dir, "split-changes.jsonl"), "{\"Facility\":\"ZK");   // hard stop mid-write

            var back = new SplitHistory();
            back.Load(dir, T.AddHours(30));
            var got = Assert.Single(back.Get("zkc", TimeSpan.FromHours(48), T.AddHours(30)));
            Assert.Equal(T, got.At);
            Assert.Equal(T.AddHours(-3), got.Since);
            Assert.Equal("62 became 97", got.Lines[0].Text);
            Assert.Empty(back.Get("ZKC", TimeSpan.FromHours(24), T.AddHours(30)));
            Assert.Single(File.ReadAllLines(Path.Combine(dir, "split-changes.jsonl")));
        }
        finally { Directory.Delete(dir, true); }
    }
}
