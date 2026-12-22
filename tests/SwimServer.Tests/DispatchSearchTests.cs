using Xunit;

namespace SwimServer.Tests;

/// <summary>What the Route Finder reads from the SD card to infer arrival gates, and that a search
/// survives flights being purged into history while it runs.</summary>
public class DispatchSearchTests
{
    private static FlightHistoryIndex.IndexEntry Leg(string reg, string orig, string cs) =>
        new() { Registration = reg, Origin = orig, Callsign = cs };

    [Fact]
    public void Only_the_arrival_day_and_the_next_are_searched_for_a_turn()
    {
        var wanted = DispatchRoutes.LegsWanted([("N1", "KCLT", "2026-12-15"), ("N2", "KCLT", "2026-12-18")]);
        Assert.Equal(["2026-12-19", "2026-12-18", "2026-12-16", "2026-12-15"], wanted.Select(w => w.date));
        Assert.Equal(["N2"], wanted[0].wanted.Keys);     // N1's turn cannot be four days later
        Assert.Equal(["N1"], wanted[3].wanted.Keys);
    }

    [Fact]
    public void Only_legs_leaving_the_airport_arrived_at_are_read()
    {
        var wanted = DispatchRoutes.LegsWanted([("N1", "KCLT", "2026-12-15")])[0].wanted;
        var index = new[]
        {
            Leg("N1", "KCLT", "TURN"), Leg("n1", "CLT", "TURN2"), Leg("N1", "KILM", "OTHER"),
            Leg("N9", "KCLT", "OTHERTAIL"), Leg("", "KCLT", "NOREG"),
        };
        Assert.Equal(["TURN", "TURN2"], DispatchRoutes.NextLegs(index, wanted).Select(e => e.Callsign));
    }

    [Fact]
    public void A_flight_purged_mid_search_does_not_break_the_search()
    {
        var dir = Directory.CreateTempSubdirectory("dispatch-test").FullName;
        try
        {
            var today = DateTime.UtcNow.ToString("yyyy-MM-dd");
            File.WriteAllText(Path.Combine(dir, today + ".jsonl"), "{\"callsign\":\"AAL1\"}\n{\"callsign\":\"AAL2\"}\n");
            var seen = 0;
            foreach (var _ in FlightHistoryIndex.GetOrBuild(dir, today))
            {
                seen++;
                FlightHistoryIndex.AppendEntry(dir, today, "AAL3", "", "", "", "", "", 1000, 20);
            }
            Assert.Equal(2, seen);
        }
        finally { Directory.Delete(dir, true); }
    }

    [Fact]
    public void Records_come_back_in_index_order_up_to_the_limit_and_skip_bad_ones()
    {
        var dir = Directory.CreateTempSubdirectory("dispatch-test").FullName;
        try
        {
            var lines = Enumerable.Range(0, 40).Select(i => i == 5 ? "{\"callsign\":\"BAD" : $"{{\"callsign\":\"C{i}\",\"pad\":\"{new string('x', i * 50)}\"}}").ToList();
            File.WriteAllText(Path.Combine(dir, "2020-01-01.jsonl"), string.Join("\n", lines) + "\n");
            long at = 0;
            var entries = lines.Select(l =>
            {
                var e = new FlightHistoryIndex.IndexEntry { Offset = at, Length = l.Length };
                at += l.Length + 1;
                return e;
            }).ToList();
            var got = FlightHistoryIndex.ReadMatching(dir, "2020-01-01", entries, 20)
                .Select(e => e.GetProperty("callsign").GetString()).ToList();
            Assert.Equal(Enumerable.Range(0, 21).Where(i => i != 5).Select(i => "C" + i), got);
        }
        finally { Directory.Delete(dir, true); }
    }
}
