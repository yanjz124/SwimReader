using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text;
using System.Text.Json;

namespace SwimServer.Tests;

public sealed class SaveFileTests : IDisposable
{
    private readonly string _dir = Directory.CreateTempSubdirectory("savefile-").FullName;
    private static readonly JsonSerializerOptions Opts = new()
    { PropertyNamingPolicy = JsonNamingPolicy.CamelCase, PropertyNameCaseInsensitive = true };

    public void Dispose() => Directory.Delete(_dir, true);

    private string Flights => Path.Combine(_dir, "flights.json");

    private void WritePlain(string callsign, int minutesOld)
    {
        File.WriteAllText(Flights, $$"""{"savedAt":"2026-12-26T10:00:00Z","flights":[{"gufi":"G1","callsign":"{{callsign}}"}]}""");
        File.SetLastWriteTimeUtc(Flights, DateTime.UtcNow.AddMinutes(-minutesOld));
    }

    private string? LoadedCallsign(Action<FlightState>? stale = null)
    {
        var flights = new ConcurrentDictionary<string, FlightState>();
        FlightCacheService.Load(flights, _dir, Opts, stale);
        return flights.TryGetValue("G1", out var f) ? f.Callsign : null;
    }

    private void SaveNow(string callsign)
    {
        var flights = new ConcurrentDictionary<string, FlightState>();
        flights["G1"] = new FlightState { Gufi = "G1", Callsign = callsign };
        FlightCacheService.Save(flights, _dir, Opts);
    }

    [Fact]
    public void The_old_plain_save_is_loaded_until_a_compressed_one_replaces_it()
    {
        WritePlain("OLD1", 5);
        Assert.Equal("OLD1", LoadedCallsign());

        SaveNow("NEW1");
        Assert.True(File.Exists(Flights + ".gz"));
        Assert.True(File.Exists(Flights));             // kept as the fallback
        Assert.Equal("NEW1", LoadedCallsign());
    }

    [Fact]
    public void A_plain_save_written_later_by_an_older_build_wins()
    {
        SaveNow("NEW1");
        File.SetLastWriteTimeUtc(Flights + ".gz", DateTime.UtcNow.AddMinutes(-10));
        WritePlain("ROLLED", 2);
        Assert.Equal("ROLLED", LoadedCallsign());
    }

    [Fact]
    public void A_damaged_save_falls_back_to_the_other_copy()
    {
        WritePlain("OLD1", 5);
        SaveNow("NEW1");
        var bytes = File.ReadAllBytes(Flights + ".gz");
        File.WriteAllBytes(Flights + ".gz", bytes[..(bytes.Length / 2)]);
        Assert.Equal("OLD1", LoadedCallsign());
    }

    [Fact]
    public void Stale_copies_are_archived_once()
    {
        WritePlain("OLD1", 300);
        SaveNow("NEW1");
        File.SetLastWriteTimeUtc(Flights + ".gz", DateTime.UtcNow.AddMinutes(-90));
        var got = new List<string?>();
        Assert.Equal(1, FlightCacheService.ArchiveStale(Flights + ".gz", Opts, f => got.Add(f.Callsign)));
        Assert.Equal(["NEW1"], got);
        Assert.Empty(SaveFile.Copies(Flights));
    }

    [Fact]
    public void Aircraft_survive_the_change_of_format_and_a_damaged_file()
    {
        var file = Path.Combine(_dir, "aircraft-db", "aircraft.jsonl");
        Directory.CreateDirectory(Path.GetDirectoryName(file)!);
        File.WriteAllText(file, string.Concat(Enumerable.Range(0, 500).Select(i =>
            $$"""{"key":"A{{i:X5}}","icao24":"A{{i:X5}}","registration":"N{{i + 100}}","sightings":{{i}}}""" + "\n")));
        File.SetLastWriteTimeUtc(file, DateTime.UtcNow.AddMinutes(-5));

        var db = new AircraftDb(_dir, _dir);
        db.Load();
        Assert.Equal(500, db.Count);

        // The same rows, compressed, then cut short.
        var text = File.ReadAllText(file);
        var gz = SaveFile.Write(file, s => s.Write(Encoding.UTF8.GetBytes(text)), plain: false);
        db = new AircraftDb(_dir, _dir);
        db.Load();
        Assert.Equal(500, db.Count);
        var bytes = File.ReadAllBytes(gz);
        File.WriteAllBytes(gz, bytes[..(bytes.Length / 2)]);
        db = new AircraftDb(_dir, _dir);
        db.Load();
        Assert.Equal(500, db.Count);
    }

    [Fact]
    public void The_rollback_script_leaves_plain_files_an_older_build_can_read()
    {
        if (OperatingSystem.IsWindows()) return;
        var repo = AppContext.BaseDirectory;
        while (!File.Exists(Path.Combine(repo, "SwimReader.sln"))) repo = Path.GetDirectoryName(repo)!;
        var server = Path.Combine(_dir, "tools", "SwimServer");
        var flights = Path.Combine(server, "flight-cache", "flights.json");
        var aircraft = Path.Combine(server, "aircraft-db", "aircraft.jsonl");
        foreach (var f in new[] { flights, aircraft })
        {
            Directory.CreateDirectory(Path.GetDirectoryName(f)!);
            File.WriteAllText(f, "old");
            File.SetLastWriteTimeUtc(f, DateTime.UtcNow.AddMinutes(-5));
        }
        SaveFile.Write(flights, s => s.Write("new"u8), plain: false);   // aircraft has no compressed copy

        using var p = Process.Start(new ProcessStartInfo("bash")
        {
            WorkingDirectory = _dir,
            ArgumentList = { "-euc", $"source '{repo}/deploy/deploy-paths.sh'; plain_saves; test -f tools/SwimServer/plain-saves; compressed_saves; test ! -e tools/SwimServer/plain-saves" },
        })!;
        p.WaitForExit();
        Assert.Equal(0, p.ExitCode);
        Assert.Equal("new", File.ReadAllText(flights));
        Assert.Equal("old", File.ReadAllText(aircraft));
    }
}
