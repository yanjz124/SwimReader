using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

/// <summary>
/// POET-style post-operations history: one line per flown leg with its planned-versus-actual
/// performance metrics, after the FAA's Post Operations Evaluation Tool (POET v2.2 User Guide,
/// "Available FAA Performance Metrics"; not in the repo).
///
/// <para>POET's metrics, and what stands in for each here:</para>
/// <list type="bullet">
/// <item><b>Departure Time (OFF)</b>: actual OFF minus planned OFF. POET's plan is the ETMS-modeled
/// OFF from the filed plan; here it is TFMS's <c>originalDeparture</c>, else the first ETD seen.
/// Actual is TFMS's runway departure, else SFDPS's actual departure.</item>
/// <item><b>Arrival Time (ON)</b>: TFMS runway arrival minus <c>originalArrival</c> (else first ETA).</item>
/// <item><b>Air Time</b>: (ON - OFF) minus the planned air time (original arrival minus original
/// departure). + is longer than planned.</item>
/// <item><b>Changed Arrival Fix</b>: the TFMS arrival fix last seen differs from the first seen.</item>
/// <item><b>Circular Holding</b>: <see cref="ArrivalWatch"/> saw the flight hold (radar-derived).</item>
/// <item><b>NRP</b>: NRP in the SFDPS remarks.</item>
/// <item><b>EDCT</b>: SFDPS carried an EDCT; compliant when OFF minus EDCT is within -5/+5.</item>
/// </list>
/// <para>POET's Distance metric (filed versus flown track length) is not computed.</para>
///
/// <para>Only legs that departed are written. A leg is closed 20 minutes after TFMS stops sending
/// it, or 15 minutes after its runway arrival. History starts at deploy.</para>
/// </summary>
sealed class PostOpsFlight
{
    public string Aid { get; set; } = "";
    public string Dep { get; set; } = "";
    public string Arr { get; set; } = "";
    public string? Type { get; set; }
    public DateTime First { get; set; }
    public DateTime Last { get; set; }
    public DateTime? Off { get; set; }
    public DateTime? On { get; set; }
    public DateTime? PlanOff { get; set; }
    public DateTime? PlanOn { get; set; }
    public string? FixFirst { get; set; }
    public string? FixLast { get; set; }
    public bool Hold { get; set; }
    public bool Nrp { get; set; }
    public DateTime? Edct { get; set; }
    public string? Status { get; set; }
}

/// <summary>One TFMS flight on one pass.</summary>
sealed record PostOpsSample(string Aid, string Dep, string Arr, string? Type, DateTime? Off, DateTime? On,
    DateTime? OrigDep, DateTime? OrigArr, DateTime? Etd, DateTime? Eta, string? ArrFix, string? Status, bool Holding);

/// <summary>What SFDPS adds at close: the EDCT, NRP, and an actual departure when TFMS has none.</summary>
sealed record PostOpsJoin(DateTime? Edct, bool Nrp, DateTime? Atd);

sealed class PostOpsRecorder
{
    public static readonly TimeSpan GoneAfter = TimeSpan.FromMinutes(20);
    public static readonly TimeSpan AfterOn = TimeSpan.FromMinutes(15);
    public const int KeepDays = 90;
    private const string PendingFile = "postops-pending.json";

    private readonly string _dir;
    private readonly Func<string, string, string, PostOpsJoin?>? _join;
    private readonly Dictionary<(string, string, string), PostOpsFlight> _open = new();
    private readonly object _lock = new();
    private long _written;

    public static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    public PostOpsRecorder(string dir, Func<string, string, string, PostOpsJoin?>? join)
    {
        _dir = dir;
        _join = join;
        Directory.CreateDirectory(dir);
    }

    public string Dir => _dir;
    public int OpenCount { get { lock (_lock) return _open.Count; } }
    public long Written => Interlocked.Read(ref _written);

    public void Observe(IEnumerable<PostOpsSample> samples, DateTime now)
    {
        lock (_lock)
            foreach (var s in samples)
            {
                var key = (s.Aid.ToUpperInvariant(), s.Dep, s.Arr);
                if (!_open.TryGetValue(key, out var o))
                    _open[key] = o = new PostOpsFlight { Aid = s.Aid.ToUpperInvariant(), Dep = s.Dep, Arr = s.Arr, First = now };
                o.Last = now;
                o.Type = s.Type ?? o.Type;
                o.Off = s.Off ?? o.Off;
                o.On = s.On ?? o.On;
                o.PlanOff ??= s.OrigDep ?? s.Etd;
                o.PlanOn ??= s.OrigArr ?? s.Eta;
                // TFMS's original times win over a first-seen estimate once they arrive.
                if (s.OrigDep.HasValue) o.PlanOff = s.OrigDep;
                if (s.OrigArr.HasValue) o.PlanOn = s.OrigArr;
                if (!string.IsNullOrWhiteSpace(s.ArrFix))
                {
                    o.FixFirst ??= s.ArrFix;
                    o.FixLast = s.ArrFix;
                }
                o.Status = s.Status ?? o.Status;
                o.Hold |= s.Holding;
            }
    }

    public List<PostOpsFlight> TakeSettled(DateTime now)
    {
        var done = new List<PostOpsFlight>();
        lock (_lock)
        {
            foreach (var (k, o) in _open)
                if (now - o.Last >= GoneAfter || (o.On is { } on && now - on >= AfterOn)) done.Add(o);
            foreach (var o in done) _open.Remove((o.Aid, o.Dep, o.Arr));
        }
        if (_join != null)
            foreach (var o in done)
            {
                PostOpsJoin? j = null;
                try { j = _join(o.Aid, o.Dep, o.Arr); } catch { }
                if (j == null) continue;
                o.Edct = j.Edct;
                o.Nrp = j.Nrp;
                o.Off ??= j.Atd;
            }
        // A leg that never left the ground is not a flown leg.
        done.RemoveAll(o => o.Off == null && o.On == null);
        return done;
    }

    public void Tick(IEnumerable<PostOpsSample> samples, DateTime now)
    {
        Observe(samples, now);
        var done = TakeSettled(now);
        if (done.Count == 0) return;
        foreach (var g in done.GroupBy(DayOf))
        {
            var sb = new StringBuilder();
            foreach (var o in g) sb.Append(JsonSerializer.Serialize(o, Json)).Append('\n');
            SwimServer.JsonlFile.Append(Path.Combine(_dir, g.Key + ".jsonl"), sb.ToString());
        }
        Interlocked.Add(ref _written, done.Count);
    }

    /// <summary>UTC day of the leg: arrival, else departure, else last seen.</summary>
    public static string DayOf(PostOpsFlight o) =>
        (o.On ?? o.Off ?? o.Last).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);

    public List<string> Days(int days)
    {
        if (!Directory.Exists(_dir)) return new();
        return Directory.GetFiles(_dir, "????-??-??.jsonl")
            .Select(f => Path.GetFileNameWithoutExtension(f))
            .OrderByDescending(d => d, StringComparer.Ordinal)
            .Take(Math.Max(1, days)).ToList();
    }

    /// <summary>Every recorded PostOpsFlight in the given day files, one per flight: a crash after an
    /// append but before the pending save closes the same flight twice (see
    /// <see cref="SwimServer.JsonlFile.DistinctBy"/>).</summary>
    public IEnumerable<PostOpsFlight> Read(IEnumerable<string> days) =>
        SwimServer.JsonlFile.DistinctBy(ReadAll(days), o => o.Aid + "|" + o.Dep + "|" + o.Arr + "|" + o.First.Ticks);

    private IEnumerable<PostOpsFlight> ReadAll(IEnumerable<string> days)
    {
        foreach (var d in days)
        {
            var path = Path.Combine(_dir, d + ".jsonl");
            if (!File.Exists(path)) continue;
            foreach (var line in File.ReadLines(path))
            {
                if (line.Length < 2) continue;
                PostOpsFlight? o = null;
                try { o = JsonSerializer.Deserialize<PostOpsFlight>(line, Json); } catch { }
                if (o != null) yield return o;
            }
        }
    }

    public void Prune(DateTime now)
    {
        var cut = now.Date.AddDays(-KeepDays).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        foreach (var d in Days(int.MaxValue))
            if (string.CompareOrdinal(d, cut) < 0)
                try { File.Delete(Path.Combine(_dir, d + ".jsonl")); } catch { }
    }

    public void SavePending(string cacheDir)
    {
        List<PostOpsFlight> list;
        lock (_lock) list = _open.Values.ToList();
        var path = Path.Combine(cacheDir, PendingFile);
        var tmp = path + ".tmp";
        File.WriteAllText(tmp, JsonSerializer.Serialize(list, Json));
        File.Move(tmp, path, overwrite: true);
    }

    public void LoadPending(string cacheDir)
    {
        var path = Path.Combine(cacheDir, PendingFile);
        if (!File.Exists(path)) return;
        try
        {
            var list = JsonSerializer.Deserialize<List<PostOpsFlight>>(File.ReadAllText(path), Json);
            if (list == null) return;
            lock (_lock)
                foreach (var o in list)
                    if (!string.IsNullOrEmpty(o.Aid)) _open[(o.Aid, o.Dep, o.Arr)] = o;
            Console.WriteLine($"[POSTOPS] restored {list.Count} in-progress legs");
        }
        catch (Exception ex) { Console.WriteLine($"[POSTOPS] pending load failed: {ex.Message}"); }
    }
}

/// <summary>Per-leg metrics and grouped summaries over recorded legs (pure).</summary>
static class PostOpsReport
{
    public const int EdctEarly = 5, EdctLate = 5;

    public sealed record Metrics(double? OffMin, double? OnMin, double? AirMin, bool FixChanged, bool? EdctOk);

    public static Metrics Of(PostOpsFlight f)
    {
        static double? D(DateTime? a, DateTime? b) => a is { } x && b is { } y ? Math.Round((x - y).TotalMinutes, 1) : null;
        var off = D(f.Off, f.PlanOff);
        var on = D(f.On, f.PlanOn);
        double? air = f.On is { } n && f.Off is { } o && f.PlanOn is { } pn && f.PlanOff is { } po && n > o && pn > po
            ? Math.Round((n - o).TotalMinutes - (pn - po).TotalMinutes, 1) : null;
        // Implausible differences are a wrong-leg join, not performance.
        if (off is { } a && Math.Abs(a) > 720) off = null;
        if (on is { } b && Math.Abs(b) > 720) on = null;
        if (air is { } c && Math.Abs(c) > 300) air = null;
        bool fix = f.FixFirst != null && f.FixLast != null
                   && !string.Equals(f.FixFirst, f.FixLast, StringComparison.OrdinalIgnoreCase);
        bool? edct = null;
        if (f.Edct is { } e && f.Off is { } off2)
        {
            static DateTime T(DateTime t) => new(t.Ticks - t.Ticks % TimeSpan.TicksPerMinute, t.Kind);
            var m = (T(off2) - T(e)).TotalMinutes;
            edct = m >= -EdctEarly && m <= EdctLate;
        }
        return new Metrics(off, on, air, fix, edct);
    }

    public sealed record Query(string? Dep, string? Arr, string? Carrier, string? Type, string? Aid);

    /// <summary>Carrier = the three-letter prefix of an airline callsign, else null.</summary>
    public static string? Carrier(string aid) =>
        aid.Length >= 4 && char.IsLetter(aid[0]) && char.IsLetter(aid[1]) && char.IsLetter(aid[2]) && char.IsDigit(aid[3])
            ? aid[..3].ToUpperInvariant() : null;

    /// <summary>Each field may hold a comma-separated list, matched as "any of" (POET's search logic:
    /// several values in one field are OR, separate fields are AND).</summary>
    public static bool Matches(PostOpsFlight f, Query q) =>
        Any(q.Dep, v => Eq(f.Dep, v)) && Any(q.Arr, v => Eq(f.Arr, v))
        && Any(q.Carrier, v => string.Equals(Carrier(f.Aid), v, StringComparison.OrdinalIgnoreCase))
        && Any(q.Type, v => string.Equals(f.Type, v, StringComparison.OrdinalIgnoreCase))
        && Any(q.Aid, v => string.Equals(f.Aid, v, StringComparison.OrdinalIgnoreCase));

    static bool Any(string? list, Func<string, bool> match) =>
        list == null || list.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).Any(match);

    static bool Eq(string a, string b) => string.Equals(Lid(a), Lid(b), StringComparison.OrdinalIgnoreCase);

    public static string Lid(string? a)
    {
        a = (a ?? "").Trim().ToUpperInvariant();
        return a.Length == 4 && a[0] == 'K' ? a[1..] : a;
    }

    public static readonly string[] GroupBys = { "arr", "dep", "carrier", "type", "pair", "hour", "day", "fix", "all" };

    /// <summary>A grouping may name several fields, comma-separated (POET's Selected flight
    /// groupings, in order); the key is their values joined by ", ".</summary>
    public static string KeyOf(PostOpsFlight f, string by) =>
        by.Contains(',') ? string.Join(", ", by.Split(',').Select(b => KeyOf1(f, b))) : KeyOf1(f, by);

    static string KeyOf1(PostOpsFlight f, string by) => by switch
    {
        "all" => "Flights",
        "day" => (f.On ?? f.Off ?? f.Last).ToString("MM/dd/yyyy", CultureInfo.InvariantCulture),
        "fix" => f.FixLast ?? "(none)",
        "dep" => Lid(f.Dep),
        "carrier" => Carrier(f.Aid) ?? "(none)",
        "type" => f.Type ?? "(none)",
        "pair" => Lid(f.Dep) + "-" + Lid(f.Arr),
        "hour" => (f.On ?? f.Off)?.ToString("HH", CultureInfo.InvariantCulture) + "Z",
        _ => Lid(f.Arr),
    };

    public sealed record Group(string Key, int Flights, double? AvgOff, double? AvgOn, double? AvgAir,
        int Hold, int FixChanged, int Nrp, int Edct, int EdctOk, double? AvgPlanAir = null, double? AvgActAir = null,
        int NOff = 0, int NOn = 0, int NAir = 0);

    /// <summary>Planned and flown air time in minutes, for legs whose air time difference is usable.</summary>
    public static (double? Plan, double? Act) AirTimes(PostOpsFlight f, Metrics m) =>
        m.AirMin != null && f.On is { } n && f.Off is { } o && f.PlanOn is { } pn && f.PlanOff is { } po
            ? (Math.Round((pn - po).TotalMinutes, 1), Math.Round((n - o).TotalMinutes, 1)) : (null, null);

    /// <summary>Validates a grouping: one to three known fields, comma-separated; else "arr".</summary>
    public static string ParseBy(string? by)
    {
        var parts = (by ?? "").ToLowerInvariant().Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        return parts.Length is > 0 and <= 3 && parts.All(GroupBys.Contains) ? string.Join(',', parts) : "arr";
    }

    public static List<Group> Summarize(IEnumerable<PostOpsFlight> flights, string by)
    {
        var groups = new Dictionary<string, List<(PostOpsFlight F, Metrics M)>>(StringComparer.Ordinal);
        foreach (var f in flights)
        {
            var k = KeyOf(f, by);
            if (!groups.TryGetValue(k, out var l)) groups[k] = l = new();
            l.Add((f, Of(f)));
        }
        static double? Avg(IEnumerable<double?> v)
        {
            var x = v.Where(d => d.HasValue).Select(d => d!.Value).ToList();
            return x.Count == 0 ? null : Math.Round(x.Average(), 1);
        }
        return groups.Select(g => new Group(g.Key, g.Value.Count,
                Avg(g.Value.Select(x => x.M.OffMin)), Avg(g.Value.Select(x => x.M.OnMin)), Avg(g.Value.Select(x => x.M.AirMin)),
                g.Value.Count(x => x.F.Hold), g.Value.Count(x => x.M.FixChanged), g.Value.Count(x => x.F.Nrp),
                g.Value.Count(x => x.F.Edct != null), g.Value.Count(x => x.M.EdctOk == true),
                Avg(g.Value.Select(x => AirTimes(x.F, x.M).Plan)), Avg(g.Value.Select(x => AirTimes(x.F, x.M).Act)),
                g.Value.Count(x => x.M.OffMin != null), g.Value.Count(x => x.M.OnMin != null), g.Value.Count(x => x.M.AirMin != null)))
            .OrderByDescending(g => g.Flights).ThenBy(g => g.Key, StringComparer.Ordinal).ToList();
    }
}
