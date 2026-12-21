using System.Globalization;
using System.IO.Compression;

namespace SwimServer;

/// <summary>
/// Replay hour files come in two encodings:
///   {hour}.jsonl.gz   — what ReplayRecorder writes (gzip Fastest, flushed often so the live hour is readable)
///   {hour}.jsonl.zst  — the same data re-encoded by <see cref="ReplayCompactor"/> once the hour is finished
/// zstd's multi-MB window sees the repetition between track records that gzip's 32 KB window can't:
/// a STARS hour goes 25 MB → ~2.5 MB, and it decompresses faster than gzip too. Every reader goes
/// through here so it doesn't care which one a given hour is in.
/// </summary>
static class ReplayFiles
{
    public const string Gz = ".jsonl.gz";
    public const string Zst = ".jsonl.zst";
    /// <summary>Glob matching both encodings (the compactor's temp files end in .partial, so they don't match).</summary>
    public const string Pattern = "*.jsonl.*";

    public static bool IsReplayFile(string name) =>
        name.EndsWith(Gz, StringComparison.Ordinal) || name.EndsWith(Zst, StringComparison.Ordinal);

    /// <summary>"2026-09-28T14-2.jsonl.zst" → "2026-09-28T14-2".</summary>
    public static string Stem(string pathOrName)
    {
        var n = Path.GetFileName(pathOrName);
        if (n.EndsWith(Gz, StringComparison.Ordinal)) return n[..^Gz.Length];
        if (n.EndsWith(Zst, StringComparison.Ordinal)) return n[..^Zst.Length];
        return n;
    }

    /// <summary>The hour a file covers, from the first 13 chars of its stem ("yyyy-MM-ddTHH").</summary>
    public static DateTime? Hour(string pathOrName)
    {
        var s = Stem(pathOrName);
        if (s.Length < 13) return null;
        return DateTime.TryParseExact(s[..13], "yyyy-MM-dd'T'HH", CultureInfo.InvariantCulture,
            DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out var h) ? h : null;
    }

    /// <summary>Restart number of a file: 0 for "2026-09-28T14", N for "2026-09-28T14-N" (the
    /// recorder starts a "-N" file beside the first when the process restarts mid-hour).</summary>
    public static int Suffix(string pathOrName)
    {
        var s = Stem(pathOrName);
        if (s.Length <= 14 || s[13] != '-') return 0;
        return int.TryParse(s.AsSpan(14), NumberStyles.None, CultureInfo.InvariantCulture, out var n) ? n : 0;
    }

    /// <summary>Files in recorded order: by hour, then restart number.
    ///
    /// <para>An ordinal sort is NOT that order: '-' sorts before '.', so "T14-1.jsonl.gz" came
    /// ahead of "T14.jsonl.gz", and "-10" ahead of "-2". Every reader that sorted by name played
    /// the part after a restart before the part before it, so an incident sliced across a
    /// restart had its records out of time order and the heatmap joined trails backwards.</para></summary>
    public static List<string> Chronological(IEnumerable<string> files) =>
        files.OrderBy(f => Hour(f) ?? DateTime.MaxValue).ThenBy(Suffix)
             .ThenBy(f => Path.GetFileName(f), StringComparer.Ordinal).ToList();

    /// <summary>Every file for one hour, base file first and then each restart's in order. Built
    /// from the listing, so it is not capped and does not stop at a missing number (a busy deploy
    /// day restarts more than ten times an hour often enough to matter, and the budget can trim
    /// one file of an hour before another).</summary>
    public static List<string> ForHour(string dir, DateTime hourUtc)
    {
        var baseName = hourUtc.ToString("yyyy-MM-dd'T'HH", CultureInfo.InvariantCulture);
        if (!Directory.Exists(dir)) return new();
        return Chronological(List(dir).Where(f =>
        {
            var st = Stem(f);
            return st == baseName || (st.Length > baseName.Length + 1 && st.StartsWith(baseName + "-", StringComparison.Ordinal));
        }));
    }

    /// <summary>Replay files in a directory, one per stem. While the compactor is mid-swap both encodings
    /// of an hour can exist for a moment; the .zst wins so no hour is read twice.</summary>
    public static List<string> List(string dir, SearchOption opt = SearchOption.TopDirectoryOnly)
    {
        if (!Directory.Exists(dir)) return new();
        var byStem = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var f in Directory.GetFiles(dir, Pattern, opt))
        {
            if (!IsReplayFile(f)) continue;
            var key = Path.Combine(Path.GetDirectoryName(f) ?? "", Stem(f));
            if (!byStem.ContainsKey(key) || f.EndsWith(Zst, StringComparison.Ordinal))
                byStem[key] = f;
        }
        return byStem.Values.ToList();
    }

    /// <summary>Path of the file for a stem in either encoding, or null.</summary>
    public static string? Find(string dir, string stem)
    {
        var z = Path.Combine(dir, stem + Zst);
        if (File.Exists(z)) return z;
        var g = Path.Combine(dir, stem + Gz);
        return File.Exists(g) ? g : null;
    }

    /// <summary>Open a replay file for reading as decompressed JSONL. A file that ends mid-stream
    /// reads as ending there (see <see cref="TruncationTolerantStream"/>).</summary>
    public static Stream OpenRead(string path)
    {
        var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete, 1 << 16);
        try
        {
            Stream z = path.EndsWith(Zst, StringComparison.Ordinal)
                ? new ZstdSharp.DecompressionStream(fs, leaveOpen: false)
                : new GZipStream(fs, CompressionMode.Decompress, leaveOpen: false);
            return new TruncationTolerantStream(z);
        }
        catch { fs.Dispose(); throw; }
    }
}

/// <summary>
/// A read-only wrapper that turns a decompressor's "the data stops here" error into end of
/// stream.
///
/// <para>Two kinds of replay file legitimately end in the middle of a compressed block: the hour
/// still being recorded (flushed every 30 s, the rest still in the writer's buffer), and any hour
/// the process did not get to close, because of a crash, a SIGKILL past the stop timeout, or a
/// watchdog or power reset. The decompressor throws at that point. Callers that caught it (the
/// compactor, the heatmap) kept everything before it; the replay player did not, so playing into
/// or across such an hour threw out of the session and the socket closed. Everything before the
/// tear is intact, so the right reading is "the file ends here".</para>
/// </summary>
sealed class TruncationTolerantStream : Stream
{
    private readonly Stream _inner;
    private bool _ended;

    public TruncationTolerantStream(Stream inner) => _inner = inner;

    /// <summary>True once the underlying data ended with an error rather than cleanly.</summary>
    public bool Truncated { get; private set; }

    public override int Read(byte[] buffer, int offset, int count) => Read(buffer.AsSpan(offset, count));

    public override int Read(Span<byte> buffer)
    {
        if (_ended) return 0;
        try { return _inner.Read(buffer); }
        catch (Exception ex) when (ex is InvalidDataException or IOException || IsZstdError(ex))
        {
            _ended = true;
            Truncated = true;
            return 0;
        }
    }

    public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken ct = default)
    {
        if (_ended) return 0;
        try { return await _inner.ReadAsync(buffer, ct).ConfigureAwait(false); }
        catch (Exception ex) when (ex is InvalidDataException or IOException || IsZstdError(ex))
        {
            _ended = true;
            Truncated = true;
            return 0;
        }
    }

    public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken ct) =>
        ReadAsync(buffer.AsMemory(offset, count), ct).AsTask();

    // ZstdSharp reports a damaged or cut-off frame with its own exception type.
    private static bool IsZstdError(Exception ex) => ex.GetType().Namespace?.StartsWith("ZstdSharp", StringComparison.Ordinal) == true;

    public override bool CanRead => true;
    public override bool CanSeek => false;
    public override bool CanWrite => false;
    public override long Length => throw new NotSupportedException();
    public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
    public override void Flush() { }
    public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
    public override void SetLength(long value) => throw new NotSupportedException();
    public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();

    protected override void Dispose(bool disposing)
    {
        if (disposing) _inner.Dispose();
        base.Dispose(disposing);
    }
}

/// <summary>
/// Background re-encoder: turns finished replay hours (.jsonl.gz) into .jsonl.zst, one file at a time on a
/// below-normal-priority thread (the Pi's CPU is shared). The hour being recorded is never touched — a
/// file is only compacted once its hour ended over 20 minutes ago and it hasn't been written for 20 minutes.
/// The swap is write-temp → rename → delete .gz, and the new file keeps the original's mtime because the
/// budget enforcer trims oldest-by-mtime.
/// </summary>
static class ReplayCompactor
{
    // Settings measured on real hours (desktop timings):
    //   STARS F11 hour, 113 MB raw:  L6 2.4 MB · L9 2.2 MB (0.7 s) · L3+LDM 3.5 MB — LDM hurts here
    //   ERAM 13Z hour, 1.07 GB raw:  L6 110 MB (10.7 s) · L9 69 MB (13 s) · L3+LDM/128MB 70 MB (7.3 s)
    // ERAM's full snapshots repeat hundreds of MB apart, beyond a normal window; long-distance matching
    // finds them. Terminal/surface hours are small and repetitive at short range, where plain L9 wins
    // and keeps the decoder's window (memory per replay session) at a few MB.
    private static int? _levelOverride;
    private static long _savedBytes, _files;
    // Files that failed to convert (corrupt source, verify mismatch) — not retried until restart.
    private static readonly System.Collections.Concurrent.ConcurrentDictionary<string, byte> _skip = new();
    public static long SavedBytes => Interlocked.Read(ref _savedBytes);
    public static long FilesCompacted => Interlocked.Read(ref _files);

    public static void Start(string replayDir, CancellationToken ct)
    {
        if (int.TryParse(Environment.GetEnvironmentVariable("REPLAY_ZSTD_LEVEL"), out var lv)) _levelOverride = Math.Clamp(lv, 1, 19);
        if (Environment.GetEnvironmentVariable("REPLAY_COMPACT") == "0") { Console.WriteLine("[COMPACT] disabled"); return; }
        var t = new Thread(() => Loop(replayDir, ct)) { IsBackground = true, Priority = ThreadPriority.BelowNormal, Name = "replay-compactor" };
        t.Start();
    }

    private static void Loop(string replayDir, CancellationToken ct)
    {
        // Let startup (cache load, NASR, Solace) settle first.
        if (ct.WaitHandle.WaitOne(TimeSpan.FromMinutes(2))) return;
        // Read, re-encode and verify runs nearly around the clock on the Pi; it must yield the SD card.
        Console.WriteLine($"[COMPACT] thread priority: {BackgroundPriority.Demote()}");
        RemoveStalePartials(replayDir);
        while (!ct.IsCancellationRequested)
        {
            int done = 0;
            try
            {
                var now = DateTime.UtcNow;
                var todo = Directory.Exists(replayDir)
                    ? Directory.GetFiles(replayDir, "*" + ReplayFiles.Gz, SearchOption.AllDirectories)
                        .Where(f => !_skip.ContainsKey(f) && ReplayFiles.Hour(f) is { } h && h.AddHours(1) < now.AddMinutes(-20))
                        .Where(f => { try { return File.GetLastWriteTimeUtc(f) < now.AddMinutes(-20); } catch { return false; } })
                        // Newest finished hours first: the most-replayed data gets small soonest, and the
                        // oldest may be trimmed by the budget before it's worth re-encoding.
                        .OrderByDescending(f => ReplayFiles.Hour(f))
                        .ToList()
                    : new List<string>();
                foreach (var f in todo)
                {
                    if (ct.IsCancellationRequested) return;
                    var sw = System.Diagnostics.Stopwatch.StartNew();
                    if (Compact(f)) done++;
                    // Breathe at least as long as the file took (≤ ~half a core) so the co-tenant services
                    // and the live feed keep their CPU while the backlog is worked through.
                    if (ct.WaitHandle.WaitOne(TimeSpan.FromMilliseconds(Math.Max(2000, sw.ElapsedMilliseconds)))) return;
                }
            }
            catch (Exception ex) { Console.WriteLine($"[COMPACT] pass error: {ex.Message}"); }
            if (done > 0)
                Console.WriteLine($"[COMPACT] {done} file(s) this pass; {FilesCompacted} total, saved {SavedBytes / (1024 * 1024)} MB");
            if (ct.WaitHandle.WaitOne(TimeSpan.FromMinutes(done > 0 ? 1 : 10))) return;
        }
    }

    /// <summary>Re-encode one .jsonl.gz as .jsonl.zst. Returns true when swapped.</summary>
    public static bool Compact(string gzPath)
    {
        var dir = Path.GetDirectoryName(gzPath)!;
        var stem = ReplayFiles.Stem(gzPath);
        var zst = Path.Combine(dir, stem + ReplayFiles.Zst);
        var tmp = Path.Combine(dir, stem + ".partial");
        try
        {
            if (File.Exists(zst)) { TryDelete(gzPath); return false; }   // an earlier swap was interrupted after rename
            var mtime = File.GetLastWriteTimeUtc(gzPath);
            long before = new FileInfo(gzPath).Length;
            long lines = 0;
            bool eram = string.Equals(Path.GetFileName(dir), "eram", StringComparison.OrdinalIgnoreCase);
            using (var src = ReplayFiles.OpenRead(gzPath))
            using (var outFs = new FileStream(tmp, FileMode.Create, FileAccess.Write, FileShare.None, 1 << 16))
            using (var z = new ZstdSharp.CompressionStream(outFs, _levelOverride ?? (eram ? 3 : 9), leaveOpen: false))
            {
                if (eram)
                {
                    z.SetParameter(ZstdSharp.Unsafe.ZSTD_cParameter.ZSTD_c_enableLongDistanceMatching, 1);
                    z.SetParameter(ZstdSharp.Unsafe.ZSTD_cParameter.ZSTD_c_windowLog, 27);   // decoders accept ≤ 27 by default
                }
                // Copy line-wise-agnostic: bytes are the same JSONL. A gzip file cut short by a crash
                // throws at the torn end — keep everything before it, like the readers do.
                var buf = new byte[1 << 16];
                try
                {
                    int n;
                    while ((n = src.Read(buf, 0, buf.Length)) > 0)
                    {
                        z.Write(buf, 0, n);
                        for (int i = 0; i < n; i++) if (buf[i] == (byte)'\n') lines++;
                    }
                }
                catch (InvalidDataException) { /* truncated gzip tail */ }
                catch (IOException) { /* truncated gzip tail */ }
            }
            if (lines == 0) { TryDelete(tmp); _skip[gzPath] = 0; return false; }
            // Verify before the original goes: the new file must decode to the same number of lines.
            long check = 0;
            using (var v = new ZstdSharp.DecompressionStream(File.OpenRead(tmp), leaveOpen: false))
            {
                var buf = new byte[1 << 16]; int n;
                while ((n = v.Read(buf, 0, buf.Length)) > 0)
                    for (int i = 0; i < n; i++) if (buf[i] == (byte)'\n') check++;
            }
            if (check != lines)
            {
                Console.WriteLine($"[COMPACT] {Path.GetFileName(gzPath)}: verify failed ({check} vs {lines} lines) — kept .gz");
                _skip[gzPath] = 0;
                TryDelete(tmp);
                return false;
            }
            File.SetLastWriteTimeUtc(tmp, mtime);
            File.Move(tmp, zst);
            File.SetLastWriteTimeUtc(zst, mtime);
            long after = new FileInfo(zst).Length;
            TryDelete(gzPath);
            Interlocked.Add(ref _savedBytes, before - after);
            Interlocked.Increment(ref _files);
            return true;
        }
        catch (Exception ex)
        {
            Console.WriteLine($"[COMPACT] {Path.GetFileName(gzPath)}: {ex.Message}");
            _skip[gzPath] = 0;
            TryDelete(tmp);
            return false;
        }
    }

    private static void TryDelete(string p) { try { if (File.Exists(p)) File.Delete(p); } catch { } }

    /// <summary>A reboot in the middle of <see cref="Compact"/> leaves its "{hour}.partial" temp
    /// behind, and nothing else ever deletes it: up to a full hour's compressed size each, outside
    /// every budget (the budget only counts .jsonl.*). The .gz it came from is still there and is
    /// compacted again, so the temp is pure waste. Only ones untouched for an hour go, so a
    /// compaction in progress is never pulled out from under itself.</summary>
    internal static int RemoveStalePartials(string replayDir)
    {
        int n = 0;
        try
        {
            if (!Directory.Exists(replayDir)) return 0;
            var cut = DateTime.UtcNow.AddHours(-1);
            foreach (var f in Directory.GetFiles(replayDir, "*.partial", SearchOption.AllDirectories))
            {
                try
                {
                    if (File.GetLastWriteTimeUtc(f) >= cut) continue;
                    File.Delete(f);
                    n++;
                }
                catch { }
            }
            if (n > 0) Console.WriteLine($"[COMPACT] removed {n} leftover .partial file(s) from an interrupted compaction");
        }
        catch { }
        return n;
    }
}
