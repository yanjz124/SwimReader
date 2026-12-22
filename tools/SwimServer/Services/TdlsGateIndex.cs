using System.Collections.Concurrent;
using System.Text;
using System.Text.Json;

namespace SwimServer;

/// <summary>
/// Gate lookups from the persisted TDLS history (tdls-history/YYYY-MM-DD.jsonl): for each airport +
/// callsign, the tower departure events of the last <see cref="Days"/> days with their gate and times.
/// Live TDLS state starts empty on every restart, so the Route Finder needs the day files.
///
/// <b>A lookup never touches the disk.</b> It used to load whole day files (now ~30 MB each) inside
/// the search request, three per flight, and that was ~77% of the time of searches that took minutes
/// on the Pi. One background thread reads them instead, only the part added since last time, and keeps
/// the few fields that matter in a small {date}.gates file beside each day, so a restart does not read
/// the big files again. Until a day is loaded its lookups miss, and callers fall back to the gate saved
/// with the flight.
/// </summary>
static class TdlsGateIndex
{
    public readonly record struct Dep(DateTime Time, string Gate, string? Runway);

    // The Route Finder's 7-day window plus the neighbors a lookup checks either side of it.
    internal const int Days = 9;
    private const string Header = "#gates\tv1";
    private static readonly TimeSpan Poll = TimeSpan.FromMinutes(1);
    // The day still being written is saved this often, not on every poll: the card has enough to write.
    private static readonly TimeSpan SaveEvery = TimeSpan.FromMinutes(10);

    private sealed class Day
    {
        public readonly ConcurrentDictionary<string, Dep[]> ByKey = new();
        public long Covered;                          // bytes of the .jsonl already read
        public readonly StringBuilder Unsaved = new();
        public long SavedTo;
        public DateTime SavedAt = DateTime.UtcNow;
    }

    private static readonly ConcurrentDictionary<string, Day> Loaded = new();
    private static int _started;

    private static string Apt(string a)
    {
        a = a.ToUpperInvariant();
        return a.Length == 4 && (a[0] == 'K' || a[0] == 'P') ? a[1..] : a;
    }
    private static string Key(string airport, string callsign) => Apt(airport) + "|" + callsign.ToUpperInvariant();

    /// <summary>Start the background reader. When the gates are in, it also loads the flight-history
    /// day indexes the same search needs, so the first search after a restart does not wait for them.</summary>
    public static void Start(string dir, string flightHistoryDir)
    {
        if (Interlocked.Exchange(ref _started, 1) != 0) return;
        new Thread(() =>
        {
            var first = true;
            while (true)
            {
                try
                {
                    var sw = System.Diagnostics.Stopwatch.StartNew();
                    RefreshAll(dir, DateTime.UtcNow);
                    if (first)
                    {
                        Console.WriteLine($"[TdlsGates] {Loaded.Count} days ready in {sw.Elapsed.TotalSeconds:F1}s");
                        FlightHistoryIndex.Warm(flightHistoryDir);
                        first = false;
                    }
                }
                catch (Exception ex) { Console.Error.WriteLine($"[TdlsGates] {ex.Message}"); }
                Thread.Sleep(Poll);
            }
        })
        { IsBackground = true, Name = "TdlsGateIndex", Priority = ThreadPriority.BelowNormal }.Start();
    }

    /// <summary>The departure of <paramref name="callsign"/> from <paramref name="airport"/> closest to
    /// <paramref name="near"/> within <paramref name="window"/>, searching that UTC day and its neighbors.
    /// Answers from memory; null when there is none or the day is not loaded yet.</summary>
    public static Dep? Find(string airport, string callsign, DateTime near, TimeSpan window)
    {
        if (string.IsNullOrEmpty(airport) || string.IsNullOrEmpty(callsign)) return null;
        var key = Key(airport, callsign);
        Dep? best = null; double bestGap = double.MaxValue;
        for (var i = -1; i <= 1; i++)
        {
            if (!Loaded.TryGetValue(near.Date.AddDays(i).ToString("yyyy-MM-dd"), out var day)
                || !day.ByKey.TryGetValue(key, out var list)) continue;
            foreach (var dep in list)
            {
                var gap = Math.Abs((dep.Time - near).TotalMinutes);
                if (gap <= window.TotalMinutes && gap < bestGap) { best = dep; bestGap = gap; }
            }
        }
        return best;
    }

    /// <summary>Bring the last <see cref="Days"/> days up to date, newest first. One thread only.</summary>
    internal static void RefreshAll(string dir, DateTime now)
    {
        var dates = Enumerable.Range(0, Days).Select(i => now.Date.AddDays(-i).ToString("yyyy-MM-dd")).ToList();
        foreach (var date in dates) Refresh(dir, date, stillOpen: date == dates[0]);
        foreach (var old in Loaded.Keys.Where(k => !dates.Contains(k)).ToList()) Loaded.TryRemove(old, out _);
    }

    private static void Refresh(string dir, string date, bool stillOpen)
    {
        var path = Path.Combine(dir, date + ".jsonl");
        var side = Path.Combine(dir, date + ".gates");
        var fi = new FileInfo(path);
        if (!fi.Exists) return;

        var fresh = !Loaded.TryGetValue(date, out var day);
        if (fresh || fi.Length < day!.Covered) { day = LoadSaved(side); fresh = true; }
        if (fi.Length < day.Covered)      // the day file was replaced by a shorter one: start over
        {
            day = new Day();
            try { File.Delete(side); } catch { /* rebuilt below either way */ }
        }
        if (fi.Length > day.Covered) ReadNew(path, day);
        // Published only when whole, so a half-read day never looks like "no gate on record".
        if (fresh) Loaded[date] = day;
        if (day.Covered > day.SavedTo && (!stillOpen || fresh || DateTime.UtcNow - day.SavedAt >= SaveEvery))
            Save(side, day);
    }

    /// <summary>Read the whole lines past <see cref="Day.Covered"/>.</summary>
    private static void ReadNew(string path, Day day)
    {
        // Large reads: each request to a busy SD card waits ~0.3 s whatever its size.
        using var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite, 1);
        fs.Position = day.Covered;
        var buf = new byte[4 << 20];
        int have = 0, n;
        while ((n = fs.Read(buf, have, buf.Length - have)) > 0)
        {
            have += n;
            int start = 0, nl;
            while ((nl = buf.AsSpan(start, have - start).IndexOf((byte)'\n')) >= 0)
            {
                Line(buf.AsSpan(start, nl), day);
                start += nl + 1;
            }
            day.Covered += start;
            buf.AsSpan(start, have - start).CopyTo(buf);
            have -= start;
            if (have == buf.Length) { day.Covered += have; have = 0; }   // no line is 4 MB: skip garbage
        }
    }

    private static void Line(ReadOnlySpan<byte> line, Day day)
    {
        if (line.IndexOf("\"DEPART\""u8) < 0 || line.IndexOf("\"gate\""u8) < 0) return;
        try
        {
            var r = JsonSerializer.Deserialize<JsonElement>(line);
            string S(string p) => r.TryGetProperty(p, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() ?? "" : "";
            var gate = Clean(S("gate")); var apt = Clean(S("airport")); var cs = Clean(S("aircraftId"));
            if (gate.Length == 0 || apt.Length == 0 || cs.Length == 0) return;
            DateTime t = default;
            foreach (var p in new[] { "takeoffTime", "taxiTime", "time" })
                if (DateTime.TryParse(S(p), null, System.Globalization.DateTimeStyles.AdjustToUniversal, out t)) break;
            if (t == default) return;
            var rwy = Clean(S("runway"));
            var key = Key(apt, cs);
            Add(day, key, new Dep(t, gate, rwy.Length > 0 ? rwy : null));
            day.Unsaved.Append(key).Append('\t').Append(t.Ticks).Append('\t').Append(gate).Append('\t').Append(rwy).Append('\n');
        }
        catch { /* torn / partial line */ }
    }

    // Tabs and newlines separate the saved fields.
    private static string Clean(string s) => s.Replace('\t', ' ').Replace('\n', ' ').Replace('\r', ' ').Trim();

    private static void Add(Day day, string key, Dep dep) =>
        day.ByKey.AddOrUpdate(key, _ => [dep], (_, old) => old.Contains(dep) ? old : [.. old, dep]);

    /// <summary>Append what is new, then a "#to" line saying how far into the day file it reaches. Rows
    /// a crash left without one are read again from the day file, and <see cref="Add"/> drops repeats.</summary>
    private static void Save(string side, Day day)
    {
        try
        {
            // The leading newline closes a line a crash may have torn.
            File.AppendAllText(side, (File.Exists(side) ? "\n" : Header + "\n") + day.Unsaved + "#to\t" + day.Covered + "\t.\n");
            day.Unsaved.Clear();
            day.SavedTo = day.Covered;
        }
        catch (Exception ex) { Console.Error.WriteLine($"[TdlsGates] save {side}: {ex.Message}"); }
        day.SavedAt = DateTime.UtcNow;
    }

    private static Day LoadSaved(string side)
    {
        var day = new Day();
        try
        {
            if (!File.Exists(side)) return day;
            var lines = Encoding.UTF8.GetString(File.ReadAllBytes(side)).Split('\n');
            if (lines[0] != Header) { File.Delete(side); return day; }
            foreach (var line in lines)
            {
                var p = line.Split('\t');
                if (p.Length == 3 && p[0] == "#to" && p[2] == "." && long.TryParse(p[1], out var to))
                    day.Covered = day.SavedTo = to;
                else if (p.Length == 4 && long.TryParse(p[1], out var ticks) && ticks > 0 && ticks < DateTime.MaxValue.Ticks)
                    Add(day, p[0], new Dep(new DateTime(ticks, DateTimeKind.Utc), p[2], p[3].Length > 0 ? p[3] : null));
            }
        }
        catch (Exception ex) { Console.Error.WriteLine($"[TdlsGates] load {side}: {ex.Message}"); return new Day(); }
        return day;
    }

    internal static void ResetForTests() => Loaded.Clear();
}
