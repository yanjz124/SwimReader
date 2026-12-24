using System.Collections.Concurrent;
using System.Text.Json;

namespace SwimServer;

/// <summary>
/// Persists the in-memory FlightState dictionary to disk so flights survive
/// process restarts. Saves to {cacheDir}/flights.json (atomic via temp + rename),
/// and loads on startup if the cache is fresh (less than 60 minutes old).
/// </summary>
static class FlightCacheService
{
    // On a slow disk a save can outlast its 5-minute timer. A second one would then fight over the
    // same .tmp file, and hold a second copy of every flight in memory, so it is skipped instead.
    private static readonly object SaveGate = new();

    public static void Save(
        ConcurrentDictionary<string, FlightState> flights,
        string cacheDir,
        JsonSerializerOptions cacheJsonOpts,
        bool backfill = true)
    {
        if (!Monitor.TryEnter(SaveGate))
        {
            Console.WriteLine("[Cache] save skipped: the last one is still running");
            return;
        }
        try
        {
            Directory.CreateDirectory(cacheDir);
            // Backfill fields from stored event XML before snapshotting. Re-parses XML for every
            // flight, which dominates the cost of this save — skipped on shutdown, where the
            // budget buys queued messages that would otherwise expire at the broker. The
            // 15-minute periodic save still does it.
            if (backfill)
                foreach (var f in flights.Values) f.BackfillFromEvents();
            var cache = new FlightCache
            {
                SavedAt = DateTime.UtcNow,
                Flights = flights.Values
                    .Where(f => f.FlightStatus != "CANCELLED")
                    .Select(f => f.ToSnapshot())
                    .ToList()
            };
            var tmpPath = Path.Combine(cacheDir, "flights.json.tmp");
            var finalPath = Path.Combine(cacheDir, "flights.json");
            using (var fs = File.Create(tmpPath))
                JsonSerializer.Serialize(fs, cache, cacheJsonOpts);
            File.Move(tmpPath, finalPath, overwrite: true);
            Console.WriteLine($"[Cache] Saved {cache.Flights.Count} flights ({new FileInfo(finalPath).Length / 1024}KB)");
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine($"[Cache] Save error: {ex.Message}");
        }
        finally { Monitor.Exit(SaveGate); }
    }

    public static void Load(
        ConcurrentDictionary<string, FlightState> flights,
        string cacheDir,
        JsonSerializerOptions cacheJsonOpts,
        Action<FlightState>? archiveStale = null)
    {
        try
        {
            var cachePath = Path.Combine(cacheDir, "flights.json");
            if (!File.Exists(cachePath))
            {
                Console.WriteLine("[Cache] No cached flight data found");
                return;
            }
            var ageMinutes = (DateTime.UtcNow - File.GetLastWriteTimeUtc(cachePath)).TotalMinutes;
            if (ageMinutes > 60)
            {
                // Every flight in it is past the 60-minute purge, so none is loaded. But none of
                // them was archived either: the purge timer that writes flight history never ran
                // for them, because the process was down when they expired. Dropping the file
                // here used to lose the whole last hour before any long outage from history.
                // In the background: thousands of history appends must not hold up startup, where
                // every second is queued messages expiring at the broker.
                Console.WriteLine($"[Cache] Cache is {ageMinutes:F0} min old, not resumed; archiving its flights to history");
                if (archiveStale != null)
                    Task.Run(() => Console.WriteLine($"[Cache] {ArchiveStale(cachePath, cacheJsonOpts, archiveStale)} stale flights archived"));
                return;
            }
            using var fs = File.OpenRead(cachePath);
            var cache = JsonSerializer.Deserialize<FlightCache>(fs, cacheJsonOpts);
            if (cache?.Flights is null || cache.Flights.Count == 0)
            {
                Console.WriteLine("[Cache] Cache file empty");
                return;
            }
            int loaded = 0;
            foreach (var snapshot in cache.Flights)
            {
                if (string.IsNullOrEmpty(snapshot.Gufi)) continue;
                flights[snapshot.Gufi] = FlightState.FromSnapshot(snapshot);
                loaded++;
            }
            // Backfill FlightType from event summaries (survives cache via [TYPE] in summary text)
            int backfilled = 0;
            foreach (var f in flights.Values)
            {
                if (f.FlightType is null) { f.BackfillFromEvents(); if (f.FlightType is not null) backfilled++; }
            }
            Console.WriteLine($"[Cache] Restored {loaded} flights (saved {ageMinutes:F0} min ago){(backfilled > 0 ? $", backfilled {backfilled} flight types" : "")}");
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine($"[Cache] Load error: {ex.Message}");
        }
    }

    /// <summary>Hand every flight in a stale cache to <paramref name="archive"/>, once: the file is
    /// renamed first, so a second restart cannot archive the same flights again and the periodic
    /// save writing a fresh flights.json meanwhile is never touched.</summary>
    internal static int ArchiveStale(string cachePath, JsonSerializerOptions cacheJsonOpts, Action<FlightState>? archive)
    {
        if (archive == null) return 0;
        int n = 0;
        try
        {
            var taken = cachePath + ".archived";
            File.Move(cachePath, taken, overwrite: true);
            FlightCache? cache;
            using (var fs = File.OpenRead(taken))
                cache = JsonSerializer.Deserialize<FlightCache>(fs, cacheJsonOpts);
            foreach (var snapshot in cache?.Flights ?? new())
            {
                if (string.IsNullOrEmpty(snapshot.Gufi)) continue;
                try { archive(FlightState.FromSnapshot(snapshot)); n++; }
                catch (Exception ex) { Console.Error.WriteLine($"[Cache] archive {snapshot.Gufi}: {ex.Message}"); }
            }
        }
        catch (Exception ex) { Console.Error.WriteLine($"[Cache] stale archive failed: {ex.Message}"); }
        return n;
    }
}
