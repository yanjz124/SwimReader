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
/// <para>Only legs that departed are written. A leg is closed 15 minutes after its runway arrival, or
/// 20 minutes after TFMS stops sending it once it is an hour past its planned arrival, and
/// written once. History starts at deploy.</para>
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
    // Filed (first) route and the latest amended route when it differs, from SFDPS at close.
    public string? Filed { get; set; }
    public string? Route { get; set; }
    // Length of the filed route and of the flown track, nautical miles (POET's Distance metric).
    public int? FiledNm { get; set; }
    public int? FlownNm { get; set; }
    // Centers the filed route passes through, in order, space separated ("ZTL ZDC ZNY").
    public string? Ctrs { get; set; }
}

/// <summary>One TFMS flight on one pass.</summary>
sealed record PostOpsSample(string Aid, string Dep, string Arr, string? Type, DateTime? Off, DateTime? On,
    DateTime? OrigDep, DateTime? OrigArr, DateTime? Etd, DateTime? Eta, string? ArrFix, string? Status, bool Holding);

/// <summary>What SFDPS adds at close: the EDCT, NRP, an actual departure when TFMS has none, and the
/// filed and amended routes with the filed and flown distances and the filed centers.</summary>
sealed record PostOpsJoin(DateTime? Edct, bool Nrp, DateTime? Atd, string? Filed = null, string? Route = null,
    int? FiledNm = null, int? FlownNm = null, string? Ctrs = null);

sealed class PostOpsRecorder
{
    public static readonly TimeSpan GoneAfter = TimeSpan.FromMinutes(20);
    public static readonly TimeSpan AfterOn = TimeSpan.FromMinutes(15);
    public const int KeepDays = 90;
    private const string PendingFile = "postops-pending.json";
    private const string ClosedFile = "postops-closed.json";
    /// <summary>How long a written leg is remembered after TFMS last sent it.</summary>
    public static readonly TimeSpan Remember = TimeSpan.FromHours(3);

    private readonly string _dir;
    private readonly Func<string, string, string, PostOpsJoin?>? _join;
    private readonly Dictionary<(string, string, string), PostOpsFlight> _open = new();
    // Legs already written. TFMS keeps sending a flight long after it lands, and without this each
    // pass reopened the leg and wrote it again (up to 48 copies of one landing, 2026-12-22).
    private readonly Dictionary<(string, string, string), Closed> _closed = new();
    private readonly object _lock = new();
    private long _written;

    public static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    private sealed record Closed(string Aid, string Dep, string Arr, DateTime? Off, DateTime? On, DateTime Seen);

    /// <summary>Whether two sightings of one callsign and city pair are the same leg: arrivals (or,
    /// when either has none, departures) within an hour, since TFMS may correct a time.</summary>
    public static bool SameLeg(DateTime? off1, DateTime? on1, DateTime? off2, DateTime? on2)
    {
        static bool Near(DateTime a, DateTime b) => (a - b).Duration() < TimeSpan.FromHours(1);
        if (on1 is { } a && on2 is { } b) return Near(a, b);
        return off1 is { } c && off2 is { } d && Near(c, d);
    }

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
                // A leg closed before its landing was known is taken up again when the landing comes.
                if (_closed.TryGetValue(key, out var was) && SameLeg(was.Off, was.On, s.Off, s.On)
                    && (was.On.HasValue || !s.On.HasValue))
                {
                    _closed[key] = was with { Seen = now };
                    continue;
                }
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

    /// <summary>A leg that took off, has not landed and is not yet an hour past its planned arrival.
    /// TFMS going quiet on it is no reason to close it: after a restart the TFMS picture starts
    /// empty, and every airborne leg would be closed without its arrival.</summary>
    static bool StillFlying(PostOpsFlight o, DateTime now) =>
        o.Off is { } off && o.On == null && now < (o.PlanOn is { } p && p > off ? p.AddHours(1) : off.AddHours(6));

    public List<PostOpsFlight> TakeSettled(DateTime now)
    {
        var done = new List<PostOpsFlight>();
        lock (_lock)
        {
            foreach (var (k, o) in _open)
                if ((now - o.Last >= GoneAfter && !StillFlying(o, now)) || (o.On is { } on && now - on >= AfterOn)) done.Add(o);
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
                o.Filed = j.Filed;
                o.Route = j.Route;
                o.FiledNm = j.FiledNm;
                o.FlownNm = j.FlownNm;
                o.Ctrs = j.Ctrs;
            }
        // A leg that never left the ground is not a flown leg.
        done.RemoveAll(o => o.Off == null && o.On == null);
        lock (_lock)
        {
            foreach (var o in done) _closed[(o.Aid, o.Dep, o.Arr)] = new(o.Aid, o.Dep, o.Arr, o.Off, o.On, now);
            foreach (var k in _closed.Where(kv => now - kv.Value.Seen > Remember).Select(kv => kv.Key).ToList())
                _closed.Remove(k);
        }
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

    /// <summary>Every recorded PostOpsFlight in the given day files, one per flight. Files written
    /// before the recorder remembered closed legs hold many copies of each landing, and a leg closed
    /// before it landed has a second copy with the arrival; <see cref="Merge"/> joins them. Lines
    /// <paramref name="want"/> turns down are skipped without being parsed.</summary>
    public List<PostOpsFlight> Read(IEnumerable<string> days, Func<string, bool>? want = null)
    {
        var all = new List<PostOpsFlight>();
        var seen = new Dictionary<(string, string, string), List<PostOpsFlight>>();
        foreach (var o in ReadAll(days, want))
        {
            var key = (o.Aid, o.Dep, o.Arr);
            if (!seen.TryGetValue(key, out var legs)) seen[key] = legs = new(1);
            if (legs.Find(l => SameLeg(l.Off, l.On, o.Off, o.On)) is { } same) { Merge(same, o); continue; }
            legs.Add(o);
            all.Add(o);
        }
        return all;
    }

    /// <summary>Fold another copy of the same leg into <paramref name="a"/>. The copy that started
    /// earlier has the first arrival fix and plan; what either one lacks comes from the other.</summary>
    private static void Merge(PostOpsFlight a, PostOpsFlight b)
    {
        if (b.First < a.First)
        {
            a.First = b.First;
            a.PlanOff = b.PlanOff ?? a.PlanOff;
            a.PlanOn = b.PlanOn ?? a.PlanOn;
            a.FixFirst = b.FixFirst ?? a.FixFirst;
        }
        if (b.Last > a.Last)
        {
            a.Last = b.Last;
            a.FixLast = b.FixLast ?? a.FixLast;
            a.Status = b.Status ?? a.Status;
            // The flown track is complete only in a copy that saw the landing.
            if (a.On == null && b.On != null) a.FlownNm = b.FlownNm ?? a.FlownNm;
        }
        a.Type ??= b.Type;
        a.Off ??= b.Off;
        a.On ??= b.On;
        a.PlanOff ??= b.PlanOff;
        a.PlanOn ??= b.PlanOn;
        a.FixFirst ??= b.FixFirst;
        a.FixLast ??= b.FixLast;
        a.Hold |= b.Hold;
        a.Nrp |= b.Nrp;
        a.Edct ??= b.Edct;
        a.Filed ??= b.Filed;
        a.Route ??= b.Route;
        a.FiledNm ??= b.FiledNm;
        a.FlownNm ??= b.FlownNm;
        a.Ctrs ??= b.Ctrs;
    }

    private IEnumerable<PostOpsFlight> ReadAll(IEnumerable<string> days, Func<string, bool>? want)
    {
        foreach (var d in days)
        {
            var path = Path.Combine(_dir, d + ".jsonl");
            if (!File.Exists(path)) continue;
            foreach (var line in File.ReadLines(path))
            {
                if (line.Length < 2 || want?.Invoke(line) == false) continue;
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
        List<Closed> closed;
        lock (_lock) { list = _open.Values.ToList(); closed = _closed.Values.ToList(); }
        Save(PendingFile, list);
        Save(ClosedFile, closed);

        void Save<T>(string file, T what)
        {
            var path = Path.Combine(cacheDir, file);
            var tmp = path + ".tmp";
            File.WriteAllText(tmp, JsonSerializer.Serialize(what, Json));
            File.Move(tmp, path, overwrite: true);
        }
    }

    public void LoadPending(string cacheDir)
    {
        var closedPath = Path.Combine(cacheDir, ClosedFile);
        if (File.Exists(closedPath))
            try
            {
                var closed = JsonSerializer.Deserialize<List<Closed>>(File.ReadAllText(closedPath), Json);
                lock (_lock)
                    foreach (var c in closed ?? new()) _closed[(c.Aid, c.Dep, c.Arr)] = c;
            }
            catch (Exception ex) { Console.WriteLine($"[POSTOPS] closed legs load failed: {ex.Message}"); }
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

    public sealed record Metrics(double? OffMin, double? OnMin, double? AirMin, bool FixChanged, bool? EdctOk, double? DistNm = null);

    /// <summary>POET's Distance: flown minus filed ground track, nautical miles. A flown track
    /// shorter than 70% of the filed route was not tracked end to end (a restart, or a flight that
    /// entered the NAS from outside), so it is left out.</summary>
    public static double? Distance(PostOpsFlight f) =>
        f.FiledNm is { } p && f.FlownNm is { } a && p > 0 && a >= 0.7 * p && a <= 3 * p + 200 ? a - p : null;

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
        return new Metrics(off, on, air, fix, edct, Distance(f));
    }

    /// <summary>Route: comma-separated route segments, any of which the filed route must contain
    /// ("TXO.UKW3"); DepCtr/ArrCtr: the center of the filed route's first and last point; Ctrs: centers
    /// the filed route passes through (POET guide pp 47-48, Figure 38).</summary>
    public sealed record Query(string? Dep, string? Arr, string? Carrier, string? Type, string? Aid,
        string? Route = null, string? DepCtr = null, string? ArrCtr = null, string? Ctrs = null);

    /// <summary>Carrier = the three-letter prefix of an airline callsign, else null.</summary>
    public static string? Carrier(string aid) =>
        aid.Length >= 4 && char.IsLetter(aid[0]) && char.IsLetter(aid[1]) && char.IsLetter(aid[2]) && char.IsDigit(aid[3])
            ? aid[..3].ToUpperInvariant() : null;

    /// <summary>Each field may hold a comma-separated list, matched as "any of" (POET's search logic:
    /// several values in one field are OR, separate fields are AND).</summary>
    /// <summary>False only when the raw line cannot match the query's airports or callsign, so
    /// most of a day file needs no parsing for a one-airport search. <see cref="Matches"/> decides.</summary>
    public static bool MayMatch(string line, Query q)
    {
        bool Has(string v) => line.Contains(v, StringComparison.OrdinalIgnoreCase);
        return Any(q.Dep, v => Has(Lid(v))) && Any(q.Arr, v => Has(Lid(v))) && Any(q.Aid, Has);
    }

    public static bool Matches(PostOpsFlight f, Query q) =>
        Any(q.Dep, v => Eq(f.Dep, v)) && Any(q.Arr, v => Eq(f.Arr, v))
        && Any(q.Carrier, v => string.Equals(Carrier(f.Aid), v, StringComparison.OrdinalIgnoreCase))
        && Any(q.Type, v => string.Equals(f.Type, v, StringComparison.OrdinalIgnoreCase))
        && Any(q.Aid, v => string.Equals(f.Aid, v, StringComparison.OrdinalIgnoreCase))
        && Any(q.Route, v => RouteHas(f.Filed, v))
        && Any(q.DepCtr, v => string.Equals(FiledCenters(f).FirstOrDefault(), v, StringComparison.OrdinalIgnoreCase))
        && Any(q.ArrCtr, v => string.Equals(FiledCenters(f).LastOrDefault(), v, StringComparison.OrdinalIgnoreCase))
        && Any(q.Ctrs, v => FiledCenters(f).Contains(v, StringComparer.OrdinalIgnoreCase));

    public static string[] FiledCenters(PostOpsFlight f) =>
        f.Ctrs?.Split(' ', StringSplitOptions.RemoveEmptyEntries) ?? Array.Empty<string>();

    /// <summary>Route elements, with DCT and the '.'/'..' and space separators dropped and a
    /// "/time" or "/speed-altitude" suffix cut off.</summary>
    public static string[] RouteTokens(string? route) =>
        (route ?? "").ToUpperInvariant().Split(new[] { ' ', '.' }, StringSplitOptions.RemoveEmptyEntries)
            .Select(t => t.IndexOf('/') is > 0 and var i ? t[..i] : t)
            .Where(t => t != "DCT" && t != "/" && t.Length > 0).ToArray();

    /// <summary>True when the route holds the segment's elements consecutively ("TXO.UKW3").</summary>
    public static bool RouteHas(string? route, string seg)
    {
        var r = RouteTokens(route);
        var s = RouteTokens(seg);
        if (s.Length == 0 || r.Length < s.Length) return false;
        for (int i = 0; i + s.Length <= r.Length; i++)
        {
            int k = 0;
            while (k < s.Length && r[i + k] == s[k]) k++;
            if (k == s.Length) return true;
        }
        return false;
    }

    static bool Any(string? list, Func<string, bool> match) =>
        list == null || list.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).Any(match);

    static bool Eq(string a, string b) => string.Equals(Lid(a), Lid(b), StringComparison.OrdinalIgnoreCase);

    public static string Lid(string? a)
    {
        a = (a ?? "").Trim().ToUpperInvariant();
        return a.Length == 4 && a[0] == 'K' ? a[1..] : a;
    }

    public static readonly string[] GroupBys = { "arr", "dep", "carrier", "type", "pair", "hour", "day", "fix", "all", "depctr", "arrctr", "route" };

    /// <summary>A grouping may name several fields, comma-separated (POET's Selected flight
    /// groupings, in order); the key is their values joined by ", ".</summary>
    public static string KeyOf(PostOpsFlight f, string by, int bin = 60) =>
        by.Contains(',') ? string.Join(", ", by.Split(',').Select(b => KeyOf1(f, b, bin))) : KeyOf1(f, by, bin);

    /// <summary>A time bin of actual ON (POET Properties "Bin Size for Time Data", default 60):
    /// the hour as "14Z" for 60-minute bins, else the bin's start as "1415Z".</summary>
    static string Bin(DateTime? t, int bin)
    {
        if (t is not { } x) return "(none)";
        if (bin == 60) return x.ToString("HH", CultureInfo.InvariantCulture) + "Z";
        int m = (x.Hour * 60 + x.Minute) / bin * bin;
        return $"{m / 60:00}{m % 60:00}Z";
    }

    static string KeyOf1(PostOpsFlight f, string by, int bin) => by switch
    {
        "all" => "Flights",
        "day" => (f.On ?? f.Off ?? f.Last).ToString("MM/dd/yyyy", CultureInfo.InvariantCulture),
        "fix" => f.FixLast ?? "(none)",
        "dep" => Lid(f.Dep),
        "carrier" => Carrier(f.Aid) ?? "(none)",
        "type" => f.Type ?? "(none)",
        "pair" => Lid(f.Dep) + "-" + Lid(f.Arr),
        "hour" => Bin(f.On ?? f.Off, bin),
        "depctr" => FiledCenters(f).FirstOrDefault() ?? "(none)",
        "arrctr" => FiledCenters(f).LastOrDefault() ?? "(none)",
        "route" => string.Join(' ', RouteTokens(f.Filed)) is { Length: > 0 } r ? r : "(none)",
        _ => Lid(f.Arr),
    };

    public sealed record Group(string Key, int Flights, double? AvgOff, double? AvgOn, double? AvgAir,
        int Hold, int FixChanged, int Nrp, int Edct, int EdctOk, double? AvgPlanAir = null, double? AvgActAir = null,
        int NOff = 0, int NOn = 0, int NAir = 0, int Deleted = 0, double? AvgDist = null, int NDist = 0,
        double? AvgPlanDist = null, double? AvgActDist = null);

    // ---- Expressions for Additional Selection Criteria and Data Quality (POET v2.2 User Guide
    // pp 53-54, 60-64, Figures 53, 59, 60): an Expression, an Operator and a Value. Only the
    // expressions this recorder can fill are offered. Times of day compare as hhmm.

    public static readonly string[] Expressions =
    {
        "airPlan", "airAct", "airDiff", "offPlan", "offAct", "offDiff", "onPlan", "onAct", "onDiff",
        "hold", "fixChg", "nrp", "edct", "edctOk", "fixFirst", "fixLast", "type",
        "distPlan", "distAct", "distDiff", "route", "ctrs",
    };
    static readonly HashSet<string> TextExpr = new() { "fixFirst", "fixLast", "type", "route", "ctrs" };
    public static readonly string[] Operators = { ">", ">=", "=", "<=", "<", "<>", "between", "contains" };

    /// <summary>One criterion. J joins it to the ones before it ("and"/"or", Additional Selection
    /// Criteria only); V2 is the "And" value of Between.</summary>
    public sealed record Rule(string? J, string E, string O, string? V, string? V2);

    static double? Hhmm(DateTime? t) => t is { } x ? x.Hour * 100 + x.Minute : null;
    static double B(bool b) => b ? 1 : 0;

    /// <summary>The value of an expression for a leg: a number, a string, or null when the leg has none.</summary>
    public static object? Value(PostOpsFlight f, Metrics m, string e)
    {
        double? planAir = f.PlanOn is { } pn && f.PlanOff is { } po && pn > po ? Math.Round((pn - po).TotalMinutes, 1) : null;
        double? actAir = f.On is { } n && f.Off is { } o && n > o ? Math.Round((n - o).TotalMinutes, 1) : null;
        return e switch
        {
            "airPlan" => planAir,
            "airAct" => actAir,
            "airDiff" => m.AirMin,
            "offPlan" => Hhmm(f.PlanOff),
            "offAct" => Hhmm(f.Off),
            "offDiff" => m.OffMin,
            "onPlan" => Hhmm(f.PlanOn),
            "onAct" => Hhmm(f.On),
            "onDiff" => m.OnMin,
            "hold" => B(f.Hold),
            "fixChg" => B(m.FixChanged),
            "nrp" => B(f.Nrp),
            "edct" => B(f.Edct != null),
            "edctOk" => m.EdctOk is { } ok ? B(ok) : null,
            "fixFirst" => f.FixFirst,
            "fixLast" => f.FixLast,
            "type" => f.Type,
            "distPlan" => m.DistNm != null ? f.FiledNm : null,
            "distAct" => m.DistNm != null ? f.FlownNm : null,
            "distDiff" => m.DistNm,
            "route" => f.Filed,
            "ctrs" => f.Ctrs,
            _ => null,
        };
    }

    static double? Num(string? v)
    {
        v = (v ?? "").Trim();
        if (v.Equals("yes", StringComparison.OrdinalIgnoreCase) || v.Equals("true", StringComparison.OrdinalIgnoreCase)) return 1;
        if (v.Equals("no", StringComparison.OrdinalIgnoreCase) || v.Equals("false", StringComparison.OrdinalIgnoreCase)) return 0;
        return double.TryParse(v, NumberStyles.Float, CultureInfo.InvariantCulture, out var d) ? d : null;
    }

    /// <summary>True when the leg meets one criterion. "Null" as the value tests for a missing
    /// value (= Null, &lt;&gt; Null), as in the Standard data quality setting (Figure 59).</summary>
    public static bool Test(PostOpsFlight f, Metrics m, Rule r)
    {
        var x = Value(f, m, r.E);
        bool isNull = string.Equals((r.V ?? "").Trim(), "null", StringComparison.OrdinalIgnoreCase);
        if (isNull) return r.O == "=" ? x == null : r.O == "<>" && x != null;
        if (x == null) return false;
        if (x is string s)
        {
            var v = (r.V ?? "").Trim();
            return r.O switch
            {
                "=" => string.Equals(s, v, StringComparison.OrdinalIgnoreCase),
                "<>" => !string.Equals(s, v, StringComparison.OrdinalIgnoreCase),
                "contains" => v.Length > 0 && s.Contains(v, StringComparison.OrdinalIgnoreCase),
                _ => false,
            };
        }
        var d = (double)x;
        if (r.O == "contains") return false;
        if (Num(r.V) is not { } a) return false;
        return r.O switch
        {
            ">" => d > a,
            ">=" => d >= a,
            "=" => d == a,
            "<=" => d <= a,
            "<" => d < a,
            "<>" => d != a,
            "between" => Num(r.V2) is { } b && d >= Math.Min(a, b) && d <= Math.Max(a, b),
            _ => false,
        };
    }

    /// <summary>Additional Selection Criteria: evaluated left to right, each joined to the result
    /// so far by its And/Or (the guide gives no precedence). No rules = every leg.</summary>
    public static bool Select(PostOpsFlight f, IReadOnlyList<Rule> rules)
    {
        if (rules.Count == 0) return true;
        var m = Of(f);
        bool res = Test(f, m, rules[0]);
        for (int i = 1; i < rules.Count; i++)
            res = string.Equals(rules[i].J, "or", StringComparison.OrdinalIgnoreCase) ? res || Test(f, m, rules[i]) : res && Test(f, m, rules[i]);
        return res;
    }

    /// <summary>Data quality: a leg passes when it meets every rule (Figure 59 lists requirements).</summary>
    public static bool Quality(PostOpsFlight f, IReadOnlyList<Rule> rules)
    {
        if (rules.Count == 0) return true;
        var m = Of(f);
        return rules.All(r => Test(f, m, r));
    }

    /// <summary>Rules from the page's JSON ([{j,e,o,v,v2}]); unknown expressions or operators are
    /// dropped, at most 20 kept.</summary>
    public static List<Rule> ParseRules(string? json)
    {
        var list = new List<Rule>();
        if (string.IsNullOrWhiteSpace(json) || json.Length > 4000) return list;
        try
        {
            using var doc = JsonDocument.Parse(json);
            if (doc.RootElement.ValueKind != JsonValueKind.Array) return list;
            foreach (var el in doc.RootElement.EnumerateArray())
            {
                if (el.ValueKind != JsonValueKind.Object) continue;
                string? S(string k) => el.TryGetProperty(k, out var p) ? p.ValueKind == JsonValueKind.String ? p.GetString() : p.ValueKind == JsonValueKind.Number ? p.GetRawText() : null : null;
                var e = S("e"); var o = S("o");
                if (e == null || o == null || !Expressions.Contains(e) || !Operators.Contains(o)) continue;
                if (o == "contains" && !TextExpr.Contains(e)) continue;
                list.Add(new Rule(S("j"), e, o, S("v"), S("v2")));
                if (list.Count == 20) break;
            }
        }
        catch (JsonException) { }
        return list;
    }

    /// <summary>"Time Constraints For Each Day" (Figure 39): an hhmm-hhmm window on the time of
    /// day of actual OFF or ON; a window past midnight (2200-0200) wraps.</summary>
    public static bool InWindow(DateTime? t, (int From, int To)? w)
    {
        if (w is not { } x) return true;
        if (t is not { } v) return false;
        int h = v.Hour * 100 + v.Minute;
        return x.From <= x.To ? h >= x.From && h <= x.To : h >= x.From || h <= x.To;
    }

    public static (int, int)? ParseWindow(string? v)
    {
        var p = (v ?? "").Split('-');
        return p.Length == 2 && int.TryParse(p[0], out var a) && int.TryParse(p[1], out var b)
               && a is >= 0 and <= 2359 && b is >= 0 and <= 2359 && a % 100 < 60 && b % 100 < 60 ? (a, b) : null;
    }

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

    public static List<Group> Summarize(IEnumerable<PostOpsFlight> flights, string by, int bin = 60)
    {
        var groups = new Dictionary<string, List<(PostOpsFlight F, Metrics M)>>(StringComparer.Ordinal);
        foreach (var f in flights)
        {
            var k = KeyOf(f, by, bin);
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
                g.Value.Count(x => x.M.OffMin != null), g.Value.Count(x => x.M.OnMin != null), g.Value.Count(x => x.M.AirMin != null),
                0, Avg(g.Value.Select(x => x.M.DistNm)), g.Value.Count(x => x.M.DistNm != null),
                Avg(g.Value.Where(x => x.M.DistNm != null).Select(x => (double?)x.F.FiledNm)),
                Avg(g.Value.Where(x => x.M.DistNm != null).Select(x => (double?)x.F.FlownNm))))
            .OrderByDescending(g => g.Flights).ThenBy(g => g.Key, StringComparer.Ordinal).ToList();
    }
}
