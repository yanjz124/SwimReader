using System.Buffers;
using System.IO.Compression;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Threading.Channels;

namespace SwimServer;

/// <summary>
/// Records real-time flight/ASDE-X data to gzipped JSONL files for replay.
/// Non-blocking: uses a bounded channel so the real-time pipeline is never stalled.
/// </summary>
public sealed class ReplayRecorder : IDisposable
{
    private readonly string _baseDir;
    private readonly string _cleanupDir;  // dir to enforce budget on (may be parent for shared budget)
    private readonly Channel<RecordEntry> _channel;
    private readonly Task _writerTask;
    private readonly CancellationTokenSource _cts = new();
    private readonly long _maxTotalBytes;

    public ReplayRecorder(string baseDir, long maxTotalBytes = 0, string? cleanupDir = null)
    {
        _baseDir = baseDir;
        _cleanupDir = cleanupDir ?? baseDir;
        _maxTotalBytes = maxTotalBytes > 0 ? maxTotalBytes : 30L * 1024 * 1024 * 1024; // default 30 GB
        Directory.CreateDirectory(_baseDir);

        _channel = Channel.CreateBounded<RecordEntry>(
            new BoundedChannelOptions(4000)
            {
                FullMode = BoundedChannelFullMode.DropOldest,
                SingleReader = true
            });

        _writerTask = Task.Run(WriterLoop);
    }

    /// <summary>Record a batch of flight/track summaries (already-serialized objects).</summary>
    public void RecordBatch(object[] summaries, DateTime utcNow)
    {
        if (summaries.Length == 0) return;
        _channel.Writer.TryWrite(new RecordEntry('B', summaries, utcNow));
    }

    /// <summary>Record a full snapshot for seek support.</summary>
    public void RecordSnapshot(object[] summaries, DateTime utcNow)
    {
        if (summaries.Length == 0) return;
        _channel.Writer.TryWrite(new RecordEntry('S', summaries, utcNow));
    }

    /// <summary>Record a flight/track removal.</summary>
    public void RecordRemove(object removeData, DateTime utcNow)
    {
        _channel.Writer.TryWrite(new RecordEntry('R', removeData, utcNow));
    }

    /// <summary>Record holdbar state (ASDE-X only).</summary>
    public void RecordHoldbar(object holdbarData, DateTime utcNow)
    {
        _channel.Writer.TryWrite(new RecordEntry('H', holdbarData, utcNow));
    }

    /// <summary>Get the list of available hourly replay files with time ranges.</summary>
    public List<ReplayFileInfo> GetAvailableFiles(string? subDir = null)
    {
        var dir = subDir != null ? Path.Combine(_baseDir, subDir) : _baseDir;
        if (!Directory.Exists(dir)) return new();

        var files = ReplayFiles.List(dir)
            .Select(f =>
            {
                // Parse "2026-04-01T14.jsonl.gz" / ".jsonl.zst" → DateTime
                var stem = ReplayFiles.Stem(f);
                if (DateTime.TryParseExact(stem, "yyyy-MM-dd'T'HH",
                    System.Globalization.CultureInfo.InvariantCulture,
                    System.Globalization.DateTimeStyles.AssumeUniversal | System.Globalization.DateTimeStyles.AdjustToUniversal,
                    out var hour))
                {
                    return new ReplayFileInfo { Path = f, Hour = hour, Size = new FileInfo(f).Length };
                }
                return null;
            })
            .Where(f => f != null)
            .OrderBy(f => f!.Hour)
            .ToList()!;

        return files!;
    }

    /// <summary>Flush interval for the open hour file. A crash loses at most this much of it.
    /// Applied on a clock, not only when a record arrives: a quiet facility used to sit with
    /// minutes of recording in the gzip buffer, because the old check only ran on the next record.</summary>
    internal static readonly TimeSpan FlushInterval = TimeSpan.FromSeconds(30);

    public void Dispose() => Dispose(TimeSpan.FromSeconds(5));

    /// <summary>
    /// Stop taking records, write what is already queued, close the file, and give up after
    /// <paramref name="budget"/>. The old order cancelled the writer first, which threw away
    /// everything still in the channel (up to 4,000 records) on every restart.
    /// </summary>
    public void Dispose(TimeSpan budget)
    {
        if (Interlocked.Exchange(ref _disposed, 1) != 0) return;
        _channel.Writer.TryComplete();
        if (!_writerTask.Wait(budget))
        {
            _cts.Cancel();   // past the budget: abandon the queue, the finally block still closes the file
            _writerTask.Wait(TimeSpan.FromSeconds(1));
        }
        _cts.Dispose();
    }

    private int _disposed;

    /// <summary>
    /// Dispose many recorders at once, sharing one budget. Shutdown has ~180 of them (one per
    /// ASDE-X airport and STARS facility). Every writer is told to finish first, then all of them
    /// are awaited against ONE deadline, and only the ones still running at it are cancelled.
    /// The previous version ran <see cref="Dispose(TimeSpan)"/> per recorder on four pool threads,
    /// so each slow writer held a thread for its own full budget plus a second, and the step was
    /// abandoned by the shutdown deadline on 13 of 14 restarts measured on the Pi (2026-12-20).
    /// Blocking pool threads also starved the very continuations the writers needed to finish.
    /// </summary>
    public static void DisposeAll(IEnumerable<ReplayRecorder> recorders, TimeSpan budget)
    {
        var list = recorders.Where(r => Interlocked.Exchange(ref r._disposed, 1) == 0).ToList();
        if (list.Count == 0) return;
        foreach (var r in list) r._channel.Writer.TryComplete();
        var tasks = list.Select(r => r._writerTask).ToArray();
        if (!WaitQuietly(tasks, budget))
        {
            // Past the budget: abandon what is still queued. The writers' finally blocks still
            // flush and close their files.
            foreach (var r in list) if (!r._writerTask.IsCompleted) try { r._cts.Cancel(); } catch { }
            WaitQuietly(tasks, TimeSpan.FromSeconds(1));
        }
        foreach (var r in list) if (r._writerTask.IsCompleted) r._cts.Dispose();
    }

    static bool WaitQuietly(Task[] tasks, TimeSpan timeout)
    {
        try { return Task.WaitAll(tasks, timeout); }
        catch (AggregateException) { return true; }   // a faulted writer is finished too
    }

    // ── Background writer ──────────────────────────────────────────────────

    private async Task WriterLoop()
    {
        string? currentFilePath = null;
        FileStream? fs = null;
        GZipStream? gz = null;
        DateTime currentHour = default;
        int recordCount = 0;
        bool dirty = false;
        var lastFlush = DateTime.UtcNow;

        // Drop null properties from every recorded object. Live broadcast uses a SEPARATE
        // options instance (Program.cs), so this only slims the on-disk replay/incident files.
        // The replay client full-replaces on snapshots and merges on batches, and both treat an
        // absent key like an explicit null — so omitting nulls is lossless for playback while
        // cutting file size (and therefore incident-slice decompress time on the Pi) by ~3x.
        var jsonOpts = new JsonSerializerOptions
        {
            PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
            DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        };
        // Records are serialized straight to UTF-8 in one reused buffer, not to a string that a
        // StreamWriter then transcodes: one copy less per record, and no per-record string garbage.
        var buffer = new ArrayBufferWriter<byte>(64 * 1024);
        using var json = new Utf8JsonWriter(buffer);
        var reader = _channel.Reader;
        Task<bool>? waiting = null;
        Task? flushDue = null;

        try
        {
            while (true)
            {
                waiting ??= reader.WaitToReadAsync(_cts.Token).AsTask();
                // One timer per flush period, reused across wakes, rather than one per wake.
                if (flushDue != null && await Task.WhenAny(waiting, flushDue) != waiting)
                {
                    flushDue = null;
                    if (dirty)
                    {
                        await gz!.FlushAsync();
                        dirty = false;
                        lastFlush = DateTime.UtcNow;
                    }
                    continue;
                }
                if (!await waiting) break;   // completed and drained
                waiting = null;

                while (reader.TryRead(out var entry))
                {
                    var hour = new DateTime(entry.Timestamp.Year, entry.Timestamp.Month, entry.Timestamp.Day,
                        entry.Timestamp.Hour, 0, 0, DateTimeKind.Utc);

                    // Rotate file on hour boundary
                    if (hour != currentHour || gz == null)
                    {
                        if (gz != null)
                        {
                            await gz.FlushAsync();
                            await fs!.FlushAsync();
                            gz.Dispose(); fs!.Dispose();
                            Console.WriteLine($"[REPLAY] Closed {Path.GetFileName(currentFilePath)} ({recordCount} records)");
                        }

                        currentHour = hour;
                        recordCount = 0;
                        var baseName = hour.ToString("yyyy-MM-dd'T'HH");
                        var fileName = baseName + ".jsonl.gz";
                        currentFilePath = Path.Combine(_baseDir, fileName);
                        // If file already exists (restart within same hour), use a suffix
                        if (ReplayFiles.Find(_baseDir, baseName) != null)   // either encoding (compacted .zst too)
                        {
                            for (int i = 1; ; i++)
                            {
                                var altName = $"{baseName}-{i}.jsonl.gz";
                                var altPath = Path.Combine(_baseDir, altName);
                                if (ReplayFiles.Find(_baseDir, $"{baseName}-{i}") == null) { currentFilePath = altPath; fileName = altName; break; }
                            }
                        }
                        fs = new FileStream(currentFilePath, FileMode.Create, FileAccess.Write, FileShare.Read);
                        gz = new GZipStream(fs, CompressionLevel.Fastest, leaveOpen: true);
                        Console.WriteLine($"[REPLAY] Writing to {fileName}");
                    }

                    // Write JSONL record: {"t":millis,"k":"B","d":[...]}
                    var millis = new DateTimeOffset(entry.Timestamp).ToUnixTimeMilliseconds();
                    WriteRecord(json, buffer, millis, entry.Kind, entry.Data, jsonOpts);
                    gz.Write(buffer.WrittenSpan);
                    recordCount++;
                    dirty = true;
                }

                if (dirty && DateTime.UtcNow - lastFlush >= FlushInterval)
                {
                    await gz!.FlushAsync();
                    dirty = false;
                    lastFlush = DateTime.UtcNow;
                    flushDue = null;
                }
                else if (dirty && flushDue == null)
                {
                    var remaining = FlushInterval - (DateTime.UtcNow - lastFlush);
                    flushDue = Task.Delay(remaining > TimeSpan.Zero ? remaining : TimeSpan.Zero, _cts.Token);
                }

                // Disk budget enforcement is centralized in PersistenceBudget — no per-recorder cleanup.
            }
        }
        catch (OperationCanceledException) { }
        catch (Exception ex)
        {
            Console.WriteLine($"[REPLAY] Writer error: {ex.Message}");
        }
        finally
        {
            // Flush in order: gzip → file. Each layer must be flushed before its underlying
            // stream is disposed, or the compressed buffer is lost and the file becomes
            // unreadable from that point.
            if (gz != null) { try { await gz.FlushAsync(); } catch { } }
            if (fs != null) { try { await fs.FlushAsync(); } catch { } }
            if (gz != null) { try { gz.Dispose(); } catch { } }
            if (fs != null) { try { fs.Dispose(); } catch { } }
        }
    }

    /// <summary>One JSONL record, <c>{"t":millis,"k":"B","d":...}</c> plus a newline, into
    /// <paramref name="buffer"/> (cleared first). Byte-identical to the old string path.</summary>
    internal static void WriteRecord(Utf8JsonWriter json, ArrayBufferWriter<byte> buffer,
        long millis, char kind, object data, JsonSerializerOptions opts)
    {
        buffer.Clear();
        json.Reset(buffer);
        json.WriteStartObject();
        json.WriteNumber("t", millis);
        json.WriteString("k", kind.ToString());
        json.WritePropertyName("d");
        JsonSerializer.Serialize(json, data, data.GetType(), opts);
        json.WriteEndObject();
        json.Flush();
        buffer.Write("\n"u8);
    }

    private void CleanupOldFiles()
    {
        try
        {
            // Size-based retention: delete oldest files across ALL sibling recorders (shared budget)
            if (!Directory.Exists(_cleanupDir)) return;
            var files = Directory.GetFiles(_cleanupDir, ReplayFiles.Pattern, SearchOption.AllDirectories)
                .Where(ReplayFiles.IsReplayFile)
                .Select(f => new FileInfo(f))
                .OrderBy(f => f.Name) // chronological by filename (yyyy-MM-ddTHH)
                .ToList();

            var totalBytes = files.Sum(f => f.Length);
            if (totalBytes <= _maxTotalBytes) return;

            Console.WriteLine($"[REPLAY] Cleanup: {totalBytes / (1024 * 1024)} MB exceeds {_maxTotalBytes / (1024 * 1024)} MB budget in {_cleanupDir}");
            foreach (var fi in files)
            {
                if (totalBytes <= _maxTotalBytes) break;
                totalBytes -= fi.Length;
                try { fi.Delete(); Console.WriteLine($"[REPLAY] Deleted: {Path.GetRelativePath(_cleanupDir, fi.FullName)} ({fi.Length / 1024} KB)"); }
                catch (Exception ex) { Console.WriteLine($"[REPLAY] Delete failed {fi.FullName}: {ex.Message}"); }
            }
        }
        catch (Exception ex)
        {
            Console.WriteLine($"[REPLAY] Cleanup error: {ex.Message}");
        }
    }

    private readonly record struct RecordEntry(char Kind, object Data, DateTime Timestamp);
}

public class ReplayFileInfo
{
    public string Path { get; set; } = "";
    public DateTime Hour { get; set; }
    public long Size { get; set; }
}
