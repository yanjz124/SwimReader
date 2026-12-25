using System.Collections.Concurrent;

namespace SwimServer;

/// <summary>
/// A light record of this process's memory over time. A 21-hour run on the Pi peaked at 6.8 GB
/// (2026-12-25) and nothing said when, or what the server was doing. Samples stay in memory and are
/// served by <c>/api/debug/memory-log</c>; the log gets one line every ten minutes, plus one for each
/// new high, because the SD card is the slowest part of that machine.
/// </summary>
static class MemoryLog
{
    public sealed record Sample(DateTime At, long RssMB, long PeakMB, long SwapMB, long AvailableMB,
        long HeapMB, long CommittedMB, long FragmentedMB, long AllocatedMB, int Gen2, int WebSockets,
        string Running, string Started);

    internal static readonly TimeSpan SampleEvery = TimeSpan.FromSeconds(15);
    private static readonly TimeSpan LineEvery = TimeSpan.FromMinutes(10);
    private const int HighStepMB = 200;     // a new high is logged when it beats the last by this much
    private const int Kept = 24 * 60;       // one a minute for a day
    private const int KeptHighs = 100;

    private static readonly object Gate = new();
    private static readonly Queue<Sample> Minutes = new();
    private static readonly Queue<Sample> Highs = new();
    private static long _high;
    private static DateTime _lastLine, _lastKept;

    private static long _nextRequest;
    private static readonly ConcurrentDictionary<long, (string Route, long Since)> Active = new();
    private static readonly ConcurrentDictionary<string, int> StartedCounts = new();
    private static int _webSockets;

    /// <summary>Notes which routes are being served, by pattern: no callsigns, no query strings.</summary>
    public static void Track(WebApplication app) => app.Use(async (ctx, next) =>
    {
        if (ctx.WebSockets.IsWebSocketRequest)
        {
            Interlocked.Increment(ref _webSockets);
            try { await next(); }
            finally { Interlocked.Decrement(ref _webSockets); }
            return;
        }
        // Static files have no route and are not worth recording.
        if ((ctx.GetEndpoint() as RouteEndpoint)?.RoutePattern.RawText is not { } route) { await next(); return; }
        var id = Interlocked.Increment(ref _nextRequest);
        Active[id] = (route, Environment.TickCount64);
        StartedCounts.AddOrUpdate(route, 1, (_, n) => n + 1);
        try { await next(); }
        finally { Active.TryRemove(id, out _); }
    });

    /// <summary>Timer callback: take one sample, and log it if it is due or a new high.</summary>
    public static void Tick()
    {
        try
        {
            if (Record(Take()) is { } line) Console.WriteLine(line);
        }
        catch (Exception ex) { Console.Error.WriteLine($"[Mem] {ex.Message}"); }
    }

    internal static Sample Take()
    {
        var gc = GC.GetGCMemoryInfo();
        var self = Fields("/proc/self/status");
        var rss = Environment.WorkingSet / 1048576;
        var now = Environment.TickCount64;
        var running = Active.Values.OrderBy(a => a.Since).Take(4)
            .Select(a => $"{a.Route} {(now - a.Since) / 1000.0:F0}s");
        // Taken one key at a time: clearing the whole dictionary could lose a count added meanwhile.
        var started = StartedCounts.Keys.Select(k => (Route: k, N: StartedCounts.TryRemove(k, out var n) ? n : 0))
            .OrderByDescending(s => s.N).Take(4).Select(s => $"{s.Route} x{s.N}");
        return new Sample(DateTime.UtcNow, rss, Math.Max(rss, self.GetValueOrDefault("VmHWM")),
            self.GetValueOrDefault("VmSwap"), Fields("/proc/meminfo").GetValueOrDefault("MemAvailable"),
            GC.GetTotalMemory(false) / 1048576, gc.TotalCommittedBytes / 1048576, gc.FragmentedBytes / 1048576,
            GC.GetTotalAllocatedBytes(false) / 1048576, GC.CollectionCount(2), Volatile.Read(ref _webSockets),
            string.Join(", ", running), string.Join(", ", started));
    }

    /// <summary>Keeps a sample and returns the line to log for it, or null.</summary>
    internal static string? Record(Sample s)
    {
        lock (Gate)
        {
            // The kernel's own high-water mark, so a spike between two samples still counts.
            var isHigh = s.PeakMB >= _high + HighStepMB;
            if (isHigh)
            {
                _high = s.PeakMB;
                Highs.Enqueue(s);
                while (Highs.Count > KeptHighs) Highs.Dequeue();
            }
            if (s.At - _lastKept >= TimeSpan.FromMinutes(1))
            {
                _lastKept = s.At;
                Minutes.Enqueue(s);
                while (Minutes.Count > Kept) Minutes.Dequeue();
            }
            if (!isHigh && s.At - _lastLine < LineEvery) return null;
            _lastLine = s.At;
            return $"[Mem] {(isHigh ? "NEW HIGH " : "")}rss={s.RssMB} peak={s.PeakMB} swap={s.SwapMB} avail={s.AvailableMB} "
                + $"heap={s.HeapMB} committed={s.CommittedMB} free-in-heap={s.FragmentedMB} allocated={s.AllocatedMB} "
                + $"gen2={s.Gen2} ws={s.WebSockets}"
                + (isHigh ? $" running=[{s.Running}] last {SampleEvery.TotalSeconds:F0}s=[{s.Started}]" : "");
        }
    }

    public static (Sample[] Highs, Sample[] Minutes) Snapshot()
    {
        lock (Gate) return (Highs.ToArray(), Minutes.ToArray());
    }

    internal static void ResetForTest()
    {
        lock (Gate) { Minutes.Clear(); Highs.Clear(); _high = 0; _lastLine = _lastKept = default; }
    }

    /// <summary>The "Name:  123 kB" lines of a /proc file, in MB. Empty where there is no /proc.</summary>
    private static Dictionary<string, long> Fields(string path)
    {
        var found = new Dictionary<string, long>();
        if (!File.Exists(path)) return found;
        foreach (var line in File.ReadLines(path))
        {
            var colon = line.IndexOf(':');
            if (colon < 0 || !line.EndsWith(" kB", StringComparison.Ordinal)) continue;
            if (long.TryParse(line.AsSpan(colon + 1, line.Length - colon - 4).Trim(), out var kb))
                found[line[..colon]] = kb / 1024;
        }
        return found;
    }
}
