using System.Buffers;
using System.IO.Compression;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using SwimServer;

namespace SwimServer.Tests;

/// <summary>
/// Restarts, crashes and reboots are routine on the Pi (auto-deploy restarts on every backend
/// merge, and the watchdog has rebooted it mid-hour). Each rule here is about what the replay
/// and history files look like after one of those, and every one of them failed silently before:
/// a replay that closed, a seek that played the wrong minutes, a history search that returned
/// garbage, or records lost on the way down.
/// </summary>
public class ReplayRobustnessTests : IDisposable
{
    private readonly string _dir = Path.Combine(Path.GetTempPath(), "swim-robust-" + Guid.NewGuid().ToString("N"));

    public ReplayRobustnessTests() => Directory.CreateDirectory(_dir);

    public void Dispose()
    {
        try { Directory.Delete(_dir, recursive: true); } catch { }
    }

    // ── Hour files split by a restart ──────────────────────────────────────

    [Fact]
    public void SuffixReadsTheRestartNumber()
    {
        Assert.Equal(0, ReplayFiles.Suffix("2026-12-20T14.jsonl.gz"));
        Assert.Equal(1, ReplayFiles.Suffix("/x/2026-12-20T14-1.jsonl.zst"));
        Assert.Equal(12, ReplayFiles.Suffix("2026-12-20T14-12.jsonl.gz"));
    }

    [Fact]
    public void ChronologicalPutsTheFirstPartOfAnHourBeforeItsRestartParts()
    {
        // Ordinal order puts '-' (0x2D) before '.' (0x2E), so "T14-1" sorted ahead of "T14" and a
        // replay or incident slice played the minutes after a restart before the ones before it.
        var files = new[]
        {
            "2026-12-20T15.jsonl.gz",
            "2026-12-20T14-10.jsonl.gz",
            "2026-12-20T14-2.jsonl.zst",
            "2026-12-20T14-1.jsonl.gz",
            "2026-12-20T14.jsonl.zst",
        };
        Assert.Equal(new[]
        {
            "2026-12-20T14.jsonl.zst",
            "2026-12-20T14-1.jsonl.gz",
            "2026-12-20T14-2.jsonl.zst",
            "2026-12-20T14-10.jsonl.gz",
            "2026-12-20T15.jsonl.gz",
        }, ReplayFiles.Chronological(files));
        Assert.True(string.CompareOrdinal("2026-12-20T14-1.jsonl.gz", "2026-12-20T14.jsonl.zst") < 0,
            "the ordinal trap this guards against");
    }

    [Fact]
    public void ForHourFindsEveryPartPastTheOldCapOfTen()
    {
        var hour = new DateTime(2026, 12, 20, 14, 0, 0, DateTimeKind.Utc);
        File.WriteAllText(Path.Combine(_dir, "2026-12-20T14.jsonl.gz"), "");
        for (int i = 1; i <= 12; i++)
            File.WriteAllText(Path.Combine(_dir, $"2026-12-20T14-{i}.jsonl.gz"), "");
        File.WriteAllText(Path.Combine(_dir, "2026-12-20T15.jsonl.gz"), "");

        var got = ReplayFiles.ForHour(_dir, hour).Select(Path.GetFileName).ToList();
        Assert.Equal(13, got.Count);
        Assert.Equal("2026-12-20T14.jsonl.gz", got[0]);
        Assert.Equal("2026-12-20T14-12.jsonl.gz", got[^1]);
    }

    // ── A file the process never closed ────────────────────────────────────

    private string WriteGzip(string name, int lines, bool truncate)
    {
        var path = Path.Combine(_dir, name);
        using (var fs = File.Create(path))
        using (var gz = new GZipStream(fs, CompressionLevel.Fastest))
        using (var sw = new StreamWriter(gz))
            for (int i = 0; i < lines; i++)
                sw.WriteLine($"{{\"t\":{1700000000000L + i},\"k\":\"B\",\"d\":[{{\"n\":{i},\"pad\":\"{new string('x', 200)}\"}}]}}");
        if (truncate)
        {
            // What a reboot mid-hour leaves: no trailer and the tail of the data gone.
            using var fs = new FileStream(path, FileMode.Open);
            fs.SetLength(fs.Length * 2 / 3);
        }
        return path;
    }

    private static List<string> ReadAllLines(string path)
    {
        var lines = new List<string>();
        using var r = new StreamReader(ReplayFiles.OpenRead(path));
        while (r.ReadLine() is { } l) lines.Add(l);
        return lines;
    }

    [Fact]
    public void ACompleteFileReadsWhole()
    {
        var path = WriteGzip("2026-12-20T14.jsonl.gz", 2000, truncate: false);
        Assert.Equal(2000, ReadAllLines(path).Count);
    }

    [Fact]
    public void ATornFileReadsUpToTheTearWithoutThrowing()
    {
        var path = WriteGzip("2026-12-20T14.jsonl.gz", 2000, truncate: true);
        var lines = ReadAllLines(path);   // threw out of the replay session before
        Assert.NotEmpty(lines);
        Assert.True(lines.Count < 2000);
        Assert.StartsWith("{\"t\":1700000000000,", lines[0]);
    }

    [Fact]
    public void StalePartialsGoAndFreshOnesStay()
    {
        var sub = Path.Combine(_dir, "tais", "PCT");
        Directory.CreateDirectory(sub);
        var stale = Path.Combine(sub, "2026-12-20T10.partial");
        var fresh = Path.Combine(sub, "2026-12-20T13.partial");
        File.WriteAllText(stale, "x");
        File.WriteAllText(fresh, "x");
        File.SetLastWriteTimeUtc(stale, DateTime.UtcNow.AddHours(-3));

        Assert.Equal(1, ReplayCompactor.RemoveStalePartials(_dir));
        Assert.False(File.Exists(stale));
        Assert.True(File.Exists(fresh));
    }

    // ── The recorder ───────────────────────────────────────────────────────

    [Fact]
    public void RecordBytesMatchTheOldStringSerializer()
    {
        var opts = new JsonSerializerOptions
        {
            PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
            DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        };
        object data = new object[] { new { Gufi = "G1", Callsign = "AAL1", Alt = (int?)null, Name = "caf\u00e9" } };
        var buffer = new ArrayBufferWriter<byte>();
        using var json = new Utf8JsonWriter(buffer);
        ReplayRecorder.WriteRecord(json, buffer, 1700000000123, 'B', data, opts);

        var old = JsonSerializer.Serialize(new { t = 1700000000123L, k = "B", d = data }, opts) + "\n";
        Assert.Equal(old, Encoding.UTF8.GetString(buffer.WrittenSpan));
    }

    [Fact]
    public void DisposeWritesWhatWasStillQueued()
    {
        // The old Dispose cancelled the writer before draining, so a restart threw away whatever
        // was still in the channel.
        var dir = Path.Combine(_dir, "eram");
        var rec = new ReplayRecorder(dir, long.MaxValue, _dir);
        var t = new DateTime(2026, 12, 20, 14, 30, 0, DateTimeKind.Utc);
        for (int i = 0; i < 1500; i++)
            rec.RecordBatch(new object[] { new { n = i } }, t.AddMilliseconds(i));
        rec.Dispose();

        var file = Assert.Single(ReplayFiles.List(dir));
        Assert.Equal(1500, ReadAllLines(file).Count);
    }

    [Fact]
    public void DisposeAllClosesEveryRecorder()
    {
        var t = new DateTime(2026, 12, 20, 14, 30, 0, DateTimeKind.Utc);
        var recs = Enumerable.Range(0, 12)
            .Select(i => new ReplayRecorder(Path.Combine(_dir, "asdex", "A" + i), long.MaxValue, _dir))
            .ToList();
        foreach (var r in recs)
            for (int i = 0; i < 50; i++) r.RecordBatch(new object[] { new { n = i } }, t);
        ReplayRecorder.DisposeAll(recs, TimeSpan.FromSeconds(10));

        for (int i = 0; i < 12; i++)
        {
            var file = Assert.Single(ReplayFiles.List(Path.Combine(_dir, "asdex", "A" + i)));
            Assert.Equal(50, ReadAllLines(file).Count);
        }
    }

    [Fact]
    public void DisposeAllSharesOneDeadline()
    {
        // ~180 recorders at shutdown on the Pi: the step must end near its budget, not one budget
        // per recorder per pool thread.
        var t = new DateTime(2026, 12, 20, 14, 30, 0, DateTimeKind.Utc);
        var recs = Enumerable.Range(0, 200)
            .Select(i => new ReplayRecorder(Path.Combine(_dir, "tais", "F" + i), long.MaxValue, _dir))
            .ToList();
        foreach (var r in recs)
            for (int i = 0; i < 20; i++) r.RecordBatch(new object[] { new { n = i } }, t);
        var sw = System.Diagnostics.Stopwatch.StartNew();
        ReplayRecorder.DisposeAll(recs, TimeSpan.FromSeconds(2));
        Assert.True(sw.Elapsed < TimeSpan.FromSeconds(3.5), $"took {sw.Elapsed}");
        Assert.Equal(20, ReadAllLines(Assert.Single(ReplayFiles.List(Path.Combine(_dir, "tais", "F199")))).Count);
    }

    // ── Playback ───────────────────────────────────────────────────────────

    [Fact]
    public void HeaderIsReadFromTheFrontOfAHugeLine()
    {
        var line = "{\"t\":1700000000000,\"k\":\"S\",\"d\":[" + string.Join(",", Enumerable.Repeat("{\"a\":1}", 50000)) + "]}";
        Assert.Equal((1700000000000L, "S"), ReplayServer.ParseRecordHeader(line));
    }

    [Fact]
    public void HeaderStillFoundWhenItIsNotAtTheFront()
    {
        var line = "{\"d\":[" + string.Join(",", Enumerable.Repeat("{\"a\":1}", 100)) + "],\"t\":5,\"k\":\"R\"}";
        Assert.Equal((5L, "R"), ReplayServer.ParseRecordHeader(line));
    }

    [Fact]
    public void RawEnvelopeMatchesTheLiveMessageShape()
    {
        var line = "{\"t\":1700000000000,\"k\":\"B\",\"d\":[{\"gufi\":\"G1\",\"alt\":350}]}"u8.ToArray();
        var outp = ReplayServer.RawEnvelope(line);
        Assert.NotNull(outp);
        using var doc = JsonDocument.Parse(outp!);
        var root = doc.RootElement;
        Assert.Equal("batch", root.GetProperty("type").GetString());
        Assert.Equal("[{\"gufi\":\"G1\",\"alt\":350}]", root.GetProperty("data").GetRawText());
        Assert.Equal(DateTimeOffset.FromUnixTimeMilliseconds(1700000000000).ToString("o"),
            root.GetProperty("replayTime").GetString());
    }

    [Theory]
    [InlineData("{\"t\":1700000000000,\"k\":\"B\",\"d\":[{\"gufi\":\"G1\",\"al")]   // torn
    [InlineData("{\"t\":1700000000000,\"k\":\"B\"}")]                             // no d
    [InlineData("{\"t\":1700000000000,\"k\":\"B\",\"d\":[]}garbage")]              // trailing junk
    [InlineData("")]
    public void RawEnvelopeDeclinesWhatItCannotVouchFor(string line)
    {
        Assert.Null(ReplayServer.RawEnvelope(Encoding.UTF8.GetBytes(line)));
    }
}

/// <summary>The JSONL day files (flight history, TDLS, flow/EDCT/post-ops outcomes) after a crash.</summary>
public class JsonlRobustnessTests : IDisposable
{
    private readonly string _dir = Path.Combine(Path.GetTempPath(), "swim-jsonl-" + Guid.NewGuid().ToString("N"));

    public JsonlRobustnessTests() => Directory.CreateDirectory(_dir);

    public void Dispose()
    {
        try { Directory.Delete(_dir, recursive: true); } catch { }
    }

    [Fact]
    public void AppendAfterATornLineStartsOnItsOwnLine()
    {
        var path = Path.Combine(_dir, "a.jsonl");
        File.WriteAllText(path, "{\"ok\":1}\n{\"torn\":");
        long off = JsonlFile.Append(path, "{\"next\":2}\n");
        var text = File.ReadAllText(path);
        Assert.Equal("{\"ok\":1}\n{\"torn\":\n{\"next\":2}\n", text);
        Assert.Equal(text.IndexOf("{\"next\"", StringComparison.Ordinal), off);
    }

    [Fact]
    public void AppendToACleanOrMissingFileAddsNothingExtra()
    {
        var path = Path.Combine(_dir, "b.jsonl");
        Assert.Equal(0, JsonlFile.Append(path, "{\"a\":1}\n"));
        Assert.Equal(8, JsonlFile.Append(path, "{\"b\":2}\n"));
        Assert.Equal("{\"a\":1}\n{\"b\":2}\n", File.ReadAllText(path));
    }

    [Fact]
    public void DistinctByKeepsTheFirstCopy()
    {
        var items = new[] { ("AAL1", 1), ("aal1", 2), ("DAL2", 3) };
        Assert.Equal(new[] { 1, 3 }, JsonlFile.DistinctBy(items, i => i.Item1).Select(i => i.Item2));
    }

    [Fact]
    public void ContinuedLineOffsetIsWhereTheLineStarted()
    {
        // A line that began 76 bytes before a 1 MB buffer boundary and ends at index 24 of the
        // next buffer is 100 bytes long and starts at 1,048,500. The old arithmetic subtracted
        // the newline's index once more and landed 24 bytes early, inside the previous record.
        Assert.Equal(1_048_500, FlightHistoryIndex.ContinuedLineOffset(1_048_576, 24, 100));
    }

    [Fact]
    public void ALineAcrossTheReadBufferIsIndexedAtItsRealOffset()
    {
        var date = "test-" + Guid.NewGuid().ToString("N");
        var path = Path.Combine(_dir, date + ".jsonl");
        var first = "{\"callsign\":\"FIRST\",\"remarks\":\"" + new string('r', (1 << 20) - 100) + "\"}";
        var second = "{\"callsign\":\"STRADDLE\",\"remarks\":\"" + new string('s', 300) + "\"}";
        var third = "{\"callsign\":\"THIRD\"}";
        File.WriteAllText(path, first + "\n" + second + "\n" + third + "\n");

        var entries = FlightHistoryIndex.GetOrBuild(_dir, date);
        var bytes = File.ReadAllBytes(path);
        foreach (var cs in new[] { "FIRST", "STRADDLE", "THIRD" })
        {
            var e = Assert.Single(entries, x => x.Callsign == cs);
            var line = Encoding.UTF8.GetString(bytes, (int)e.Offset, e.Length);
            Assert.StartsWith("{\"callsign\":\"" + cs + "\"", line);
            Assert.EndsWith("}", line);
        }
    }

    [Fact]
    public void AStaleCacheIsArchivedOnceNotDropped()
    {
        var cache = Path.Combine(_dir, "flights.json");
        File.WriteAllText(cache,
            "{\"savedAt\":\"2026-12-20T10:00:00Z\",\"flights\":[{\"gufi\":\"G1\",\"callsign\":\"AAL1\"},{\"gufi\":\"G2\",\"callsign\":\"DAL2\"}]}");
        var opts = new JsonSerializerOptions { PropertyNamingPolicy = JsonNamingPolicy.CamelCase, PropertyNameCaseInsensitive = true };
        var got = new List<string?>();

        Assert.Equal(2, FlightCacheService.ArchiveStale(cache, opts, f => got.Add(f.Callsign)));
        Assert.Equal(new[] { "AAL1", "DAL2" }, got);
        Assert.False(File.Exists(cache));   // a second restart cannot archive them again
        Assert.Equal(0, FlightCacheService.ArchiveStale(cache, opts, f => got.Add(f.Callsign)));
    }
}
