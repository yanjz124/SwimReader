using System.Text;
using System.Text.Json;

namespace SwimServer;

/// <summary>
/// Per-day index for flight-history/{date}.jsonl. Records callsign / computerId
/// / origin / destination / registration / aircraftType plus a byte offset into the data file.
/// Stored alongside the .jsonl as {date}.idx (one tab-separated line per record), led by a
/// version line. Anything a search can filter on needs to be HERE: a field the index doesn't
/// carry falls back to a residual scan that only ever examined the first page of the day.
///
/// Search becomes O(records-per-day) over a ~7MB index instead of scanning a
/// ~700MB JSONL file every time.
/// </summary>
static class FlightHistoryIndex
{
    public sealed class IndexEntry
    {
        public string Callsign = "";
        public string ComputerId = "";
        public string Origin = "";
        public string Destination = "";
        public string Registration = "";
        public string AircraftType = "";
        public long Offset;       // byte offset into {date}.jsonl where the record line starts
        public int Length;        // length of the record line in bytes (without newline)
    }

    // Bump when the column layout changes — an older .idx is deleted and rebuilt from the .jsonl
    // rather than read with missing fields, which would make searches quietly incomplete.
    private const string IdxVersion = "#fhidx\tv2";

    // How many day indexes to keep resident. Each is ~50k entries of six strings — roughly 8 MB
    // of permanently-retained heap per day — and an un-evicted cache quietly pinned hundreds of
    // MB across 48 days of history, which is why this is bounded at all.
    //
    // It must be >= the widest window any caller asks for, or the cache does strictly negative
    // work. It was 3 while both callers scan **7** days — the flight table (HIST_MAX_DATES) as you
    // type, and /api/dispatch/search at days=7 — so every request walked days 1..7, evicting the
    // early ones before it finished and re-reading all seven .idx files from the SD card next
    // time, under this class's single global lock. Measured: 100% miss, a city-pair dispatch
    // search 0.008 s at days=1 but **2.5-3.3 s at days=7, no faster on repeat**, and 98 eviction
    // log lines in 30 minutes. An airline search stayed fast only because it fills its result cap
    // on the first day-file and breaks out before touching the rest.
    //
    // 8 = the 7-day window plus today (never a victim, so it occupies a slot). Still bounded,
    // which is what the original fix was actually about: ~80 MB, not the 400 MB+ of 48 days.
    // If a caller ever wants a wider window, raise this with it.
    private const int MaxCachedDates = 8;

    // date → entries (lazily loaded). Cached in memory after first build.
    private static readonly Dictionary<string, List<IndexEntry>> _cache = new();
    // date → when it was last searched, for eviction.
    private static readonly Dictionary<string, DateTime> _lastUsed = new();
    // date → bytes of .jsonl already indexed (so EnsureBuilt can resume)
    private static readonly Dictionary<string, long> _builtUpTo = new();
    private static readonly object _lock = new();

    private static string IdxPath(string historyDir, string date) =>
        Path.Combine(historyDir, $"{date}.idx");
    private static string JsonlPath(string historyDir, string date) =>
        Path.Combine(historyDir, $"{date}.jsonl");

    /// <summary>Get the index for a date, building from disk + .jsonl scan if needed.</summary>
    public static List<IndexEntry> GetOrBuild(string historyDir, string date)
    {
        // A finished day is read and parsed outside the global lock: on a busy SD card that is seconds
        // per day, and holding the lock made every other search, and every flight being purged, wait.
        // Today still loads inside it, because AppendEntry is adding to the same file.
        if (string.CompareOrdinal(date, DateTime.UtcNow.ToString("yyyy-MM-dd")) >= 0) return GetLocked(historyDir, date);
        lock (_dayGates.GetOrAdd(date, _ => new object()))     // one reader per day; others wait for it
        {
            bool have;
            lock (_lock) have = _cache.ContainsKey(date);
            if (have || !File.Exists(JsonlPath(historyDir, date))) return GetLocked(historyDir, date);
            var entries = new List<IndexEntry>();
            var upTo = LoadFromIdx(historyDir, date, entries);
            lock (_lock)
                if (_cache.TryAdd(date, entries)) _builtUpTo[date] = upTo;
            return GetLocked(historyDir, date);
        }
    }

    private static readonly System.Collections.Concurrent.ConcurrentDictionary<string, object> _dayGates = new();

    /// <summary>Load the newest seven days, the window every search uses, so that the first search
    /// after a restart does not have to.</summary>
    public static void Warm(string historyDir)
    {
        if (!Directory.Exists(historyDir)) return;
        var sw = System.Diagnostics.Stopwatch.StartNew();
        var dates = Directory.GetFiles(historyDir, "*.jsonl").Select(Path.GetFileNameWithoutExtension)
            .Where(d => d is not null && d != "pinned").OrderByDescending(d => d, StringComparer.Ordinal).Take(7).ToList();
        foreach (var d in dates) GetOrBuild(historyDir, d!);
        Console.WriteLine($"[HistIdx] {dates.Count} days ready in {sw.Elapsed.TotalSeconds:F1}s");
    }

    private static List<IndexEntry> GetLocked(string historyDir, string date)
    {
        lock (_lock)
        {
            var jsonl = JsonlPath(historyDir, date);
            if (!File.Exists(jsonl))
            {
                _cache[date] = new();
                _builtUpTo[date] = 0;
                return _cache[date];
            }

            // Lazy-load .idx if cache is empty for this date
            if (!_cache.TryGetValue(date, out var entries))
            {
                entries = new();
                _cache[date] = entries;
                _builtUpTo[date] = LoadFromIdx(historyDir, date, entries);
            }

            // Catch up: if .jsonl grew past last indexed offset, scan the tail
            var fi = new FileInfo(jsonl);
            var alreadyIndexed = _builtUpTo.GetValueOrDefault(date);
            if (fi.Length > alreadyIndexed)
            {
                ScanFromOffset(historyDir, date, alreadyIndexed, entries);
                _builtUpTo[date] = fi.Length;
            }
            _lastUsed[date] = DateTime.UtcNow;
            EvictStale(keep: date);
            // AppendEntry adds to this list as flights purge, and callers enumerate it outside the
            // lock: a purge landing mid-search threw "Collection was modified" and failed the whole
            // search. A day that can still grow is handed out as a copy; finished days are not.
            return string.CompareOrdinal(date, DateTime.UtcNow.AddDays(-1).ToString("yyyy-MM-dd")) >= 0
                ? new List<IndexEntry>(entries) : entries;
        }
    }

    /// <summary>
    /// Drop the least-recently-searched day indexes beyond <see cref="MaxCachedDates"/>. Today is
    /// never evicted: it is appended to on every flight purge, so dropping it would mean reloading
    /// it seconds later.
    /// </summary>
    private static void EvictStale(string keep)
    {
        if (_cache.Count <= MaxCachedDates) return;
        var today = DateTime.UtcNow.ToString("yyyy-MM-dd");
        var victims = _cache.Keys
            .Where(d => d != keep && d != today)
            .OrderBy(d => _lastUsed.TryGetValue(d, out var t) ? t : DateTime.MinValue)
            .Take(_cache.Count - MaxCachedDates)
            .ToList();
        foreach (var d in victims)
        {
            _cache.Remove(d);
            _builtUpTo.Remove(d);
            _lastUsed.Remove(d);
        }
        if (victims.Count > 0)
            Console.WriteLine($"[HistIdx] evicted {victims.Count} day index(es) from memory: {string.Join(", ", victims)}");
    }

    /// <summary>Read a day's .idx into <paramref name="entries"/>; returns how far into the .jsonl it reaches.</summary>
    private static long LoadFromIdx(string historyDir, string date, List<IndexEntry> entries)
    {
        var idx = IdxPath(historyDir, date);
        if (!File.Exists(idx)) return 0;
        long maxOffset = 0;
        try
        {
            // A pre-v2 index has no version line. Drop it and let the catch-up scan rebuild from
            // offset 0 — cheaper than carrying a second parse path forever, and it happens once.
            using (var probe = new StreamReader(idx))
            {
                var first = probe.ReadLine();
                if (first is null || !first.StartsWith("#fhidx", StringComparison.Ordinal) || first != IdxVersion)
                {
                    probe.Dispose();
                    Console.WriteLine($"[HistIdx] {date}: index predates aircraftType, rebuilding");
                    File.Delete(idx);
                    File.AppendAllText(idx, IdxVersion + "\n");
                    return 0;
                }
            }

            // One large read. ReadLines asked for it piecemeal, and each request to a busy card waits
            // ~0.3 s whatever its size: seven 4 MB indexes took up to 75 s.
            foreach (var line in Encoding.UTF8.GetString(File.ReadAllBytes(idx)).Split('\n'))
            {
                if (line.Length == 0 || line[0] == '#') continue;
                var parts = line.Split('\t');
                if (parts.Length < 8) continue;
                if (!long.TryParse(parts[6], out var off)) continue;
                if (!int.TryParse(parts[7], out var len)) continue;
                entries.Add(new IndexEntry
                {
                    Callsign = parts[0],
                    ComputerId = parts[1],
                    Origin = parts[2],
                    Destination = parts[3],
                    Registration = parts[4],
                    AircraftType = parts[5],
                    Offset = off,
                    Length = len
                });
                if (off + len > maxOffset) maxOffset = off + len;
            }
            // The .idx covers up to the highest offset seen.
            // The catch-up scan in GetOrBuild will index any .jsonl tail beyond this.
        }
        catch (Exception ex) { Console.Error.WriteLine($"[HistIdx] Load {date}: {ex.Message}"); }
        return maxOffset;
    }

    private static void ScanFromOffset(string historyDir, string date, long startOffset, List<IndexEntry> entries)
    {
        var jsonl = JsonlPath(historyDir, date);
        var idx = IdxPath(historyDir, date);
        try
        {
            var sw = System.Diagnostics.Stopwatch.StartNew();
            int added = 0;
            using var fs = new FileStream(jsonl, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
            fs.Seek(startOffset, SeekOrigin.Begin);
            var idxAppend = new StringBuilder();

            // Read line by line, tracking byte offsets.
            // Each line is a JSON object — we extract a few fields with shallow string scanning.
            byte[] buf = new byte[1 << 20];   // 1 MB read buffer
            long fileOffset = startOffset;
            var lineBuf = new MemoryStream();
            int n;
            while ((n = fs.Read(buf, 0, buf.Length)) > 0)
            {
                int lineStart = 0;
                for (int i = 0; i < n; i++)
                {
                    if (buf[i] == (byte)'\n')
                    {
                        // Line spans from lineStart..i inclusive of the '\n'
                        if (lineBuf.Length > 0)
                        {
                            // Continuing a line from a previous read
                            // A line that started in an earlier read and ends at i here (lineStart
                            // is 0). It began lineLen bytes before this '\n', i.e. at
                            // fileOffset + i - lineLen. This used to pass fileOffset - lineLen,
                            // i bytes too early, so every record straddling a 1 MB read boundary
                            // was indexed at the wrong offset and came back from a search as
                            // garbage (dropped) whenever the catch-up scan built the index.
                            lineBuf.Write(buf, lineStart, i - lineStart);
                            var bytes = lineBuf.ToArray();
                            var lineLen = (int)lineBuf.Length;
                            ProcessLine(bytes, 0, lineLen, ContinuedLineOffset(fileOffset, i, lineLen), entries, idxAppend, ref added);
                            lineBuf.SetLength(0);
                        }
                        else
                        {
                            int lineLen = i - lineStart;
                            long lineOff = fileOffset + lineStart;
                            ProcessLine(buf, lineStart, lineLen, lineOff, entries, idxAppend, ref added);
                        }
                        lineStart = i + 1;
                    }
                }
                // Carry trailing partial line
                if (lineStart < n)
                {
                    lineBuf.Write(buf, lineStart, n - lineStart);
                }
                fileOffset += n;
            }

            if (added > 0 && idxAppend.Length > 0)
            {
                if (!File.Exists(idx) || new FileInfo(idx).Length == 0)
                    File.AppendAllText(idx, IdxVersion + "\n");
                File.AppendAllText(idx, idxAppend.ToString());
            }
            sw.Stop();
            if (added > 0)
                Console.WriteLine($"[HistIdx] {date}: indexed {added} records from offset {startOffset:N0} in {sw.ElapsedMilliseconds}ms");
        }
        catch (Exception ex) { Console.Error.WriteLine($"[HistIdx] Scan {date}: {ex.Message}"); }
    }

    /// <summary>File offset of a line that began in an earlier read buffer and ends at index
    /// <paramref name="newlineIndex"/> of the buffer read at <paramref name="bufferOffset"/>.</summary>
    internal static long ContinuedLineOffset(long bufferOffset, int newlineIndex, int lineLen) =>
        bufferOffset + newlineIndex - lineLen;

    // Extract callsign/computerId/origin/destination/registration from a JSON line,
    // using shallow string searches (no full JSON parse — much faster for 600MB scans).
    private static void ProcessLine(byte[] data, int start, int len, long lineOffset,
        List<IndexEntry> entries, StringBuilder idxAppend, ref int added)
    {
        if (len < 10) return;
        var line = Encoding.UTF8.GetString(data, start, len);
        var entry = new IndexEntry
        {
            Callsign = ExtractField(line, "\"callsign\":\"") ?? "",
            ComputerId = ExtractField(line, "\"computerId\":\"") ?? "",
            Origin = ExtractField(line, "\"origin\":\"") ?? "",
            Destination = ExtractField(line, "\"destination\":\"") ?? "",
            Registration = ExtractField(line, "\"registration\":\"") ?? "",
            AircraftType = ExtractField(line, "\"aircraftType\":\"") ?? "",
            Offset = lineOffset,
            Length = len
        };
        entries.Add(entry);
        idxAppend.Append(entry.Callsign).Append('\t')
                 .Append(entry.ComputerId).Append('\t')
                 .Append(entry.Origin).Append('\t')
                 .Append(entry.Destination).Append('\t')
                 .Append(entry.Registration).Append('\t')
                 .Append(entry.AircraftType).Append('\t')
                 .Append(entry.Offset).Append('\t')
                 .Append(entry.Length).Append('\n');
        added++;
    }

    private static string? ExtractField(string line, string key)
    {
        int i = line.IndexOf(key, StringComparison.Ordinal);
        if (i < 0) return null;
        i += key.Length;
        int end = line.IndexOf('"', i);
        if (end < 0) return null;
        return line.Substring(i, end - i);
    }

    /// <summary>Append an index entry for a record just written by FlightHistoryService.</summary>
    public static void AppendEntry(string historyDir, string date, string callsign, string computerId,
        string origin, string destination, string registration, string aircraftType, long offset, int length)
    {
        lock (_lock)
        {
            if (!_cache.TryGetValue(date, out var entries))
            {
                entries = new();
                _cache[date] = entries;
                _builtUpTo[date] = LoadFromIdx(historyDir, date, entries);
            }
            var entry = new IndexEntry
            {
                Callsign = callsign ?? "", ComputerId = computerId ?? "",
                Origin = origin ?? "", Destination = destination ?? "",
                Registration = registration ?? "", AircraftType = aircraftType ?? "",
                Offset = offset, Length = length
            };
            entries.Add(entry);
            try
            {
                var idxPath = IdxPath(historyDir, date);
                if (!File.Exists(idxPath) || new FileInfo(idxPath).Length == 0)
                    File.AppendAllText(idxPath, IdxVersion + "\n");
                using var sw = File.AppendText(idxPath);
                sw.Write(entry.Callsign); sw.Write('\t');
                sw.Write(entry.ComputerId); sw.Write('\t');
                sw.Write(entry.Origin); sw.Write('\t');
                sw.Write(entry.Destination); sw.Write('\t');
                sw.Write(entry.Registration); sw.Write('\t');
                sw.Write(entry.AircraftType); sw.Write('\t');
                sw.Write(entry.Offset); sw.Write('\t');
                sw.Write(entry.Length); sw.Write('\n');
            }
            catch (Exception ex) { Console.Error.WriteLine($"[HistIdx] Append {date}: {ex.Message}"); }
            _builtUpTo[date] = Math.Max(_builtUpTo.GetValueOrDefault(date), offset + length);
        }
    }

    /// <summary>Read N matching records from the .jsonl using the index entries.</summary>
    /// <summary>
    /// Read the records behind the given index entries, newest-file order preserved.
    ///
    /// **Lazy on purpose.** Callers filter what comes back (aircraft type, callsign dedup,
    /// residual clauses) and stop at their own result cap, so materialising a list meant reading
    /// records nobody looked at: the dispatch search read up to 1,000 per day-file across 7 days
    /// to produce at most 200 results. Each one is a seek plus a read in a ~300 MB file on an SD
    /// card, which is where the remaining latency outliers lived. Yielding lets the caller's
    /// `break` stop the I/O.
    ///
    /// Every caller enumerates exactly once with foreach; none re-enumerates or takes .Count.
    /// If you add one that does, materialise at that call site, not here.
    ///
    /// Entries arrive in ascending offset order (the index is built by scanning the file), so
    /// these are forward seeks rather than random ones — worth preserving if this is ever
    /// re-sorted.
    /// </summary>
    public static IEnumerable<JsonElement> ReadMatching(string historyDir, string date, IEnumerable<IndexEntry> matches, int max)
    {
        var jsonl = JsonlPath(historyDir, date);
        if (!File.Exists(jsonl)) yield break;

        Microsoft.Win32.SafeHandles.SafeFileHandle file;
        try { file = File.OpenHandle(jsonl, FileMode.Open, FileAccess.Read, FileShare.ReadWrite); }
        catch (Exception ex) { Console.Error.WriteLine($"[HistIdx] Read {date}: {ex.Message}"); yield break; }

        // A few at a time, handed back in order. On the Pi a read mostly waits in the card's queue, over
        // a second under load, so one after another 20 records took 32 s. A caller that stops early
        // wastes at most the rest of one batch.
        using (file)
        {
            int emitted = 0;
            foreach (var batch in matches.Chunk(ReadBatch))
            {
                var got = new JsonElement?[batch.Length];
                Parallel.For(0, batch.Length, new ParallelOptions { MaxDegreeOfParallelism = ReadBatch }, i =>
                {
                    try
                    {
                        var buf = new byte[batch[i].Length];
                        int read = 0, n;
                        while (read < buf.Length && (n = RandomAccess.Read(file, buf.AsSpan(read), batch[i].Offset + read)) > 0)
                            read += n;
                        if (read > 0) got[i] = JsonSerializer.Deserialize<JsonElement>(buf.AsSpan(0, read));
                    }
                    catch { /* skip malformed or unreadable record */ }
                });
                foreach (var el in got)
                {
                    if (el is null) continue;
                    if (emitted++ >= max) yield break;
                    yield return el.Value;
                }
            }
        }
    }

    private const int ReadBatch = 8;
}
