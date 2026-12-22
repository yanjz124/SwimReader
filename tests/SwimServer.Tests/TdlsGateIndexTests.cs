using Xunit;

namespace SwimServer.Tests;

/// <summary>Gate lookups must answer from memory, follow a growing day file and survive a restart
/// without reading the big day files again.</summary>
public class TdlsGateIndexTests : IDisposable
{
    private readonly string _dir = Directory.CreateTempSubdirectory("gates-test").FullName;
    private static readonly DateTime Now = new(2031, 3, 5, 18, 0, 0, DateTimeKind.Utc);
    private static readonly TimeSpan Window = TimeSpan.FromHours(3);
    private string Day(string ext = ".jsonl") => Path.Combine(_dir, "2031-03-05" + ext);

    public TdlsGateIndexTests() => TdlsGateIndex.ResetForTests();
    public void Dispose() { TdlsGateIndex.ResetForTests(); Directory.Delete(_dir, true); }

    private static string Depart(string cs, string gate, int hour) =>
        $"{{\"type\":\"DEPART\",\"airport\":\"KILM\",\"aircraftId\":\"{cs}\",\"gate\":\"{gate}\",\"runway\":\"24\",\"takeoffTime\":\"2031-03-05T{hour:00}:00:00Z\"}}\n";

    private static string? Gate(string cs, int hour) =>
        TdlsGateIndex.Find("ILM", cs, new DateTime(2031, 3, 5, hour, 0, 0, DateTimeKind.Utc), Window)?.Gate;

    [Fact]
    public void Follows_a_growing_file_and_ignores_a_half_written_line()
    {
        var next = Depart("JIA2", "7", 15);
        File.WriteAllText(Day(), Depart("JIA1", "4", 12) + "{\"type\":\"CLEARANCE\"}\n" + next[..40]);
        TdlsGateIndex.RefreshAll(_dir, Now);
        Assert.Equal("4", Gate("JIA1", 13));
        Assert.Null(Gate("JIA1", 17));
        Assert.Null(Gate("JIA2", 15));

        File.AppendAllText(Day(), next[40..]);
        TdlsGateIndex.RefreshAll(_dir, Now);
        Assert.Equal("7", Gate("JIA2", 15));
    }

    [Fact]
    public void A_restart_reads_the_saved_gates_and_only_the_new_part_of_the_day()
    {
        File.WriteAllText(Day(), Depart("JIA1", "4", 12));
        TdlsGateIndex.RefreshAll(_dir, Now);
        // Same length, different gate: visible only if the already-covered part were read again.
        File.WriteAllText(Day(), Depart("JIA1", "9", 12) + Depart("JIA2", "7", 15));

        TdlsGateIndex.ResetForTests();
        TdlsGateIndex.RefreshAll(_dir, Now);
        Assert.Equal("4", Gate("JIA1", 12));
        Assert.Equal("7", Gate("JIA2", 15));
    }

    [Fact]
    public void A_torn_save_loses_nothing()
    {
        File.WriteAllText(Day(), Depart("JIA1", "4", 12));
        TdlsGateIndex.RefreshAll(_dir, Now);
        var saved = File.ReadAllText(Day(".gates"));
        File.WriteAllText(Day(".gates"), saved[..^5]);      // the crash cut the "#to" line
        for (var i = 0; i < 2; i++)                         // the second pass reads the repaired file
        {
            TdlsGateIndex.ResetForTests();
            TdlsGateIndex.RefreshAll(_dir, Now);
            Assert.Equal("4", Gate("JIA1", 12));
        }
    }

    [Fact]
    public void Days_out_of_the_window_are_dropped()
    {
        File.WriteAllText(Day(), Depart("JIA1", "4", 12));
        TdlsGateIndex.RefreshAll(_dir, Now);
        TdlsGateIndex.RefreshAll(_dir, Now.AddDays(TdlsGateIndex.Days));
        Assert.Null(Gate("JIA1", 12));
    }
}
