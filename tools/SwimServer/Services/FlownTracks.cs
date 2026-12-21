using System.Globalization;
using System.IO.Compression;
using System.Text.Json;

namespace SwimServer;

/// <summary>
/// Flown tracks for the POET Map window (POET v2.2 User Guide, "Analysis Using the Map").
///
/// Nothing new is recorded. The ERAM replay recording already holds every SFDPS position, and the
/// heatmap already reads each closed ERAM hour once to reduce it (HeatmapRoutes.BuildHour). That
/// same pass now also keeps every flight whole, keyed by GUFI rather than split by center, at one
/// point a minute (ETMS track data, which POET draws, is once a minute too), and writes it here
/// as one file per hour: callsign → that hour's pieces. A POET request then reads a few small
/// files instead of a few hundred MB of recording.
///
/// History is the replay recording's: an hour's index is deleted once its recording has been
/// trimmed by the replay budget, so the Map reaches exactly as far back as replay does, and the
/// page says where that is. The hour still being recorded is never indexed.
/// </summary>
static class FlownTracks
{
    /// <summary>Seconds between kept points. ETMS position updates are once a minute.</summary>
    internal const int StepSec = 60;

    /// <summary>One flight's piece of track within one hour. P is flat [lat*1e5, lon*1e5,
    /// altHundreds|-1, ...]; F and L are the first and last record, Unix ms.</summary>
    internal sealed class Seg
    {
        public string? O { get; set; }
        public string? D { get; set; }
        public long F { get; set; }
        public long L { get; set; }
        public List<int> P { get; set; } = new();
        /// <summary>Owners seen ("ZDC" or "ZDC/32", controlling facility and sector), and the
        /// owner of each point as an index into Ow (-1 none). Null in an index from before v2.</summary>
        public List<string>? Ow { get; set; }
        public List<int>? Oi { get; set; }
        /// <summary>Seconds from F of each point. Null in an index from before v2.</summary>
        public List<int>? T { get; set; }

        public int Count => P.Count / 3;

        /// <summary>Unix ms of point i: recorded, or spread evenly from F to L in an old index.</summary>
        public long TimeAt(int i)
        {
            if (T != null && i < T.Count) return F + T[i] * 1000L;
            int n = Count;
            return n <= 1 ? F : F + (L - F) * i / (n - 1);
        }

        /// <summary>Point i's owner, upper case, or null.</summary>
        public string? OwnerAt(int i) =>
            Ow != null && Oi != null && i < Oi.Count && Oi[i] >= 0 && Oi[i] < Ow.Count ? Ow[Oi[i]] : null;
    }

    private static readonly JsonSerializerOptions Json = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase };
    private static string _dir = Path.Combine(Directory.GetCurrentDirectory(), "flown-tracks");
    private static DateTime _lastPrune = DateTime.MinValue;

    internal static void SetDirectory(string dir) => _dir = dir;

    // v2 (12-21) added owners and point times. An hour indexed before that still draws on the Map
    // (Read falls back to it), but counts as not indexed, so the preload and on-request builds
    // redo it once for the airspace searches and volume charts that need owners.
    private const string Ext = ".v2.json.gz", OldExt = ".json.gz";

    private static string PathFor(DateTime hour, string ext = Ext) =>
        Path.Combine(_dir, hour.ToString("yyyy-MM-dd'T'HH", CultureInfo.InvariantCulture) + ext);

    public static bool Has(DateTime hour) => File.Exists(PathFor(hour));

    /// <summary>Whole flights (one Trk per GUFI) to callsign → pieces. Tracks without a callsign
    /// (LADD-masked) are left out: POET finds a flight by its callsign.</summary>
    internal static Dictionary<string, List<Seg>> FromFlights(IEnumerable<HeatmapRoutes.Trk> flights)
    {
        var map = new Dictionary<string, List<Seg>>(StringComparer.OrdinalIgnoreCase);
        foreach (var t in flights)
        {
            if (t.C == null || t.P.Count < 3) continue;
            if (!map.TryGetValue(t.C, out var l)) map[t.C] = l = new List<Seg>();
            l.Add(new Seg
            {
                O = t.O, D = t.D, F = t.FirstMs, L = Math.Max(t.LastSeenMs, t.FirstMs), P = t.P,
                Ow = t.Ow.Count > 0 ? t.Ow : null, Oi = t.Ow.Count > 0 ? t.OI : null, T = t.Ts,
            });
        }
        return map;
    }

    public static void Write(DateTime hour, Dictionary<string, List<Seg>> index)
    {
        try
        {
            var p = PathFor(hour);
            Directory.CreateDirectory(_dir);
            var tmp = p + ".tmp";
            using (var fs = File.Create(tmp))
            using (var gz = new GZipStream(fs, CompressionLevel.Fastest))
                JsonSerializer.Serialize(gz, index, Json);
            File.Move(tmp, p, overwrite: true);
            File.Delete(PathFor(hour, OldExt));
            lock (_recentLock)
                for (var n = _recent.First; n != null; n = n.Next)
                    if (n.Value.Hour == hour) { _recent.Remove(n); break; }
        }
        catch (Exception ex) { Console.WriteLine($"[POET] flown-track write failed: {ex.Message}"); }
    }

    // The last few hours read, kept parsed: a page asks again for the same hours as each group is
    // opened, and parsing an hour (every flight in the NAS) is the expensive part on the Pi.
    private const int ReadCacheHours = 6;
    private static readonly LinkedList<(DateTime Hour, Dictionary<string, List<Seg>> Index)> _recent = new();
    private static readonly object _recentLock = new();

    public static Dictionary<string, List<Seg>>? Read(DateTime hour)
    {
        lock (_recentLock)
            for (var n = _recent.First; n != null; n = n.Next)
                if (n.Value.Hour == hour) { _recent.Remove(n); _recent.AddFirst(n); return n.Value.Index; }
        var d = ReadFile(hour);
        if (d != null)
            lock (_recentLock)
            {
                _recent.AddFirst((hour, d));
                while (_recent.Count > ReadCacheHours) _recent.RemoveLast();
            }
        return d;
    }

    private static Dictionary<string, List<Seg>>? ReadFile(DateTime hour)
    {
        var p = PathFor(hour);
        if (!File.Exists(p)) p = PathFor(hour, OldExt);
        if (!File.Exists(p)) return null;
        try
        {
            using var fs = File.OpenRead(p);
            using var gz = new GZipStream(fs, CompressionMode.Decompress);
            var d = JsonSerializer.Deserialize<Dictionary<string, List<Seg>>>(gz, Json);
            return d == null ? null : new Dictionary<string, List<Seg>>(d, StringComparer.OrdinalIgnoreCase);
        }
        catch { return null; }   // a torn file is rebuilt from the recording
    }

    /// <summary>Hours that have an index, of either version.</summary>
    public static List<DateTime> Hours()
    {
        var set = new HashSet<DateTime>();
        if (!Directory.Exists(_dir)) return new List<DateTime>();
        foreach (var f in Directory.EnumerateFiles(_dir, "*.json.gz"))
        {
            var name = Path.GetFileName(f);
            var stem = name.EndsWith(Ext, StringComparison.Ordinal) ? name[..^Ext.Length] : name[..^OldExt.Length];
            if (DateTime.TryParseExact(stem, "yyyy-MM-dd'T'HH", CultureInfo.InvariantCulture,
                    DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var h))
                set.Add(DateTime.SpecifyKind(h, DateTimeKind.Utc));
        }
        return set.ToList();
    }

    /// <summary>Deletes indexed hours older than the oldest recorded ERAM hour, at most hourly.
    /// Nothing is deleted when there is no recording at all (a box that never recorded, or a
    /// replay folder moved away), so an index is never lost to a misconfiguration.</summary>
    public static void PruneTo(DateTime? oldestRecorded)
    {
        if (oldestRecorded is not DateTime oldest || DateTime.UtcNow - _lastPrune < TimeSpan.FromHours(1)) return;
        _lastPrune = DateTime.UtcNow;
        foreach (var h in Hours())
            if (h < oldest)
                try { File.Delete(PathFor(h)); File.Delete(PathFor(h, OldExt)); } catch { }
    }

    /// <summary>The hours a flight's track can fall in: from 20 minutes before OFF to 20 minutes
    /// after ON. A flight with only one of the two is given eighteen hours on the other side.</summary>
    internal static (DateTime from, DateTime to)? Window(DateTime? off, DateTime? on)
    {
        if (off == null && on == null) return null;
        // A time with no zone is UTC here (TFMS times are); ToUniversalTime would treat it as the
        // server's local time and shift the window by the time zone.
        static DateTime U(DateTime t) => t.Kind == DateTimeKind.Local ? t.ToUniversalTime() : DateTime.SpecifyKind(t, DateTimeKind.Utc);
        var a = U(off ?? on!.Value.AddHours(-18)).AddMinutes(-20);
        var b = U(on ?? off!.Value.AddHours(18)).AddMinutes(20);
        return b < a ? null : (a, b);
    }

    internal static DateTime Floor(DateTime t) => new(t.Year, t.Month, t.Day, t.Hour, 0, 0, DateTimeKind.Utc);

    /// <summary>A flight's pieces from its hours, matched by origin and destination where both
    /// sides have them, and by time, then joined in time order.</summary>
    internal static List<int> Stitch(IEnumerable<Seg> pieces, string? dep, string? arr, DateTime from, DateTime to,
        List<long>? times = null)
    {
        long a = new DateTimeOffset(from).ToUnixTimeMilliseconds(), b = new DateTimeOffset(to).ToUnixTimeMilliseconds();
        string? d0 = HeatmapRoutes.Lid(dep), a0 = HeatmapRoutes.Lid(arr);
        var keep = pieces
            .Where(s => s.L >= a && s.F <= b)
            .Where(s => d0 == null || HeatmapRoutes.Lid(s.O) is not { } o || o == d0)
            .Where(s => a0 == null || HeatmapRoutes.Lid(s.D) is not { } d || d == a0)
            .OrderBy(s => s.F);
        var outp = new List<int>();
        foreach (var s in keep)
            for (int i = 0; i + 2 < s.P.Count; i += 3)
            {
                if (outp.Count >= 3 && outp[^3] == s.P[i] && outp[^2] == s.P[i + 1]) continue;
                outp.Add(s.P[i]); outp.Add(s.P[i + 1]); outp.Add(s.P[i + 2]);
                times?.Add(s.TimeAt(i / 3) / 1000);
            }
        return outp;
    }
}
