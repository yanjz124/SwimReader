using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace SwimServer;

/// <summary>The arrival and departure rate in force at one airport and which feed it came from.</summary>
sealed record AirportRate(int? Aar, int? Adr, string? Src);

/// <summary>One landing or takeoff as TFMS shows it on one pass. <paramref name="Est"/>: TFMS says
/// it happened but sent no runway time, so <paramref name="T"/> is its last estimate.</summary>
sealed record Movement(string Aid, string Dep, string Arr, bool Arrival, DateTime T, bool Est);

/// <summary>
/// One line of <c>demand-history/YYYY-MM-DD.jsonl</c>: one airport, one clock hour (UTC), what was
/// forecast for it at each lead and what happened. <b>Add fields at will; never change a field's
/// meaning</b>, old days are read with the same type. Counts only, no flight identities.
/// </summary>
sealed class DemandHour
{
    /// <summary>Start of the hour, UTC.</summary>
    public DateTime H { get; set; }
    /// <summary>FAA LID (<see cref="NasRoutes.Lid"/>).</summary>
    public string Apt { get; set; } = "";
    /// <summary>Minutes of the hour with the TFMS feed alive. Under
    /// <see cref="DemandHistory.FullMinutes"/> the actual counts are short and are not scored.</summary>
    public int Min { get; set; }
    /// <summary>Mean of the hourly rates in force through the hour, sampled every 15 minutes.</summary>
    public double? Aar { get; set; }
    public double? Adr { get; set; }
    /// <summary>Feed the last rate came from: tfms, tfdm or tbfm.</summary>
    public string? Src { get; set; }
    /// <summary>Landings and takeoffs in the hour, and how many of them carried no runway time.</summary>
    public int Arr { get; set; }
    public int ArrEst { get; set; }
    public int Dep { get; set; }
    public int DepEst { get; set; }
    /// <summary>Forecast arrivals and departures for the hour, one per
    /// <see cref="DemandHistory.Leads"/> entry; null where no forecast was held then.</summary>
    public int?[] Fa { get; set; } = Array.Empty<int?>();
    public int?[] Fd { get; set; } = Array.Empty<int?>();
}

/// <summary>
/// Keeps what the live demand chart forgets: the forecast as it stood hours earlier, and the rate
/// in force. TFMS only ever sends the current estimate and the bridge drops a flight 30 minutes
/// after its last message, so neither can be rebuilt afterwards.
///
/// <para>Every quarter hour it copies the demand counts of <c>/tfm/demand</c> (same rules,
/// <see cref="DemandChart.Classify"/>) for the next <see cref="Bins"/> quarter hours; every minute
/// it notes landings and takeoffs. <see cref="Settle"/> after an hour ends it writes one line per
/// airport. Forecasts are not taken until the feed has run <see cref="WarmMinutes"/>, because
/// after a restart the flight table starts empty and would forecast a quiet day.</para>
/// </summary>
sealed class DemandHistory
{
    /// <summary>Hours before the start of the hour at which its forecast is read.</summary>
    public static readonly int[] Leads = { 1, 2, 4, 6 };
    public const int BinMin = 15;
    /// <summary>Six hours of lead, the hour itself, and room for a forecast taken late.</summary>
    public const int Bins = 30;
    public const int WarmMinutes = 30;
    /// <summary>Minutes in a row without a TFMS message after which the table is stale and warms again.</summary>
    public const int QuietMinutes = 5;
    public const int FullMinutes = 50;
    /// <summary>A forecast missing at its exact time may be taken from this far either side.</summary>
    public const int SlipMinutes = 30;
    public const int KeepDays = 180;
    /// <summary>Movements (arrivals plus departures) in the look-ahead that make an airport with no
    /// published rate worth recording.</summary>
    public const int MinMovements = 40;
    public static readonly TimeSpan Settle = TimeSpan.FromMinutes(45);
    private const string PendingFile = "demand-pending.json";

    public sealed class Counts { public int[] A { get; set; } = new int[Bins]; public int[] D { get; set; } = new int[Bins]; }
    public sealed class Snapshot
    {
        public DateTime T { get; set; }
        public Dictionary<string, Counts> Apts { get; set; } = new();
        public Dictionary<string, AirportRate> Rates { get; set; } = new();
    }
    public sealed class Pending
    {
        public List<Snapshot> Snaps { get; set; } = new();
        public List<Movement> Moves { get; set; } = new();
        public Dictionary<DateTime, int> Live { get; set; } = new();
        public DateTime? Written { get; set; }
    }

    public static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    private readonly string _dir;
    private readonly Func<string, bool> _known;
    private readonly object _lock = new();
    private readonly List<Snapshot> _snaps = new();
    private readonly Dictionary<(string, string, string, bool), Movement> _moves = new();
    private readonly Dictionary<DateTime, int> _live = new();   // hour -> minutes the feed was alive
    private DateTime? _written;                                 // last hour written
    private long _lastCount = -1;
    private int _warm, _quiet;

    /// <param name="known">Whether a LID is a US airport (NASR). TFMS also carries foreign fields,
    /// whose landings it sees only in part.</param>
    public DemandHistory(string dir, Func<string, bool> known)
    {
        _dir = dir;
        _known = known;
        Directory.CreateDirectory(dir);
    }

    public bool Warm { get { lock (_lock) return _warm >= WarmMinutes; } }
    public int SnapshotCount { get { lock (_lock) return _snaps.Count; } }

    static DateTime HourOf(DateTime t) => DemandChart.BinStart(t, 60);

    /// <summary>
    /// One pass a minute. <paramref name="feedCount"/> is TFMS's running message count (a pass in
    /// which it did not move is not a live minute). <paramref name="demand"/> and
    /// <paramref name="rates"/> are only called when a quarter-hour snapshot is due.
    /// </summary>
    public void Tick(DateTime now, long feedCount, IEnumerable<Movement> moves,
        Func<DateTime, DateTime, IEnumerable<AirportLoad.Item>> demand, Func<Dictionary<string, AirportRate>> rates)
    {
        List<DemandHour> done;
        lock (_lock)
        {
            bool live = _lastCount >= 0 ? feedCount != _lastCount : feedCount > 0;
            _lastCount = feedCount;
            if (live)
            {
                _quiet = 0;
                _warm++;
                var h = HourOf(now);
                _live[h] = Math.Min(60, _live.GetValueOrDefault(h) + 1);
            }
            else if (++_quiet >= QuietMinutes) _warm = 0;

            foreach (var m in moves) Fold(m, now);

            var q = DemandChart.BinStart(now, BinMin);
            // Only just after the quarter hour: one taken later would pass as older than it is.
            if (live && _warm >= WarmMinutes && now - q < TimeSpan.FromMinutes(3) && (_snaps.Count == 0 || _snaps[^1].T < q))
                _snaps.Add(Take(q, demand(q, q.AddMinutes(Bins * BinMin)), rates()));

            done = CloseHours(now);
            Forget(now);
        }
        foreach (var g in done.GroupBy(r => r.H.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)))
        {
            var sb = new StringBuilder();
            foreach (var r in g) sb.Append(JsonSerializer.Serialize(r, Json)).Append('\n');
            JsonlFile.Append(Path.Combine(_dir, g.Key + ".jsonl"), sb.ToString());
        }
    }

    // The latest time wins, except that an estimate never replaces a runway time. Movements older
    // than the settle window are left out: TFMS keeps sending a takeoff time all through a flight.
    private void Fold(Movement m, DateTime now)
    {
        if (m.T > now || m.T < now - TimeSpan.FromHours(3)) return;
        var key = (m.Aid, m.Dep, m.Arr, m.Arrival);
        if (m.Est && _moves.TryGetValue(key, out var old) && !old.Est) return;
        _moves[key] = m;
    }

    private Snapshot Take(DateTime q, IEnumerable<AirportLoad.Item> items, Dictionary<string, AirportRate> rates)
    {
        var s = new Snapshot { T = q, Rates = rates };
        foreach (var (apt, c) in AirportLoad.Bins(items, q, Bins, BinMin))
            if (rates.ContainsKey(apt) || (c.Arr.Sum() + c.Dep.Sum() >= MinMovements && _known(apt)))
                s.Apts[apt] = new Counts { A = c.Arr, D = c.Dep };
        // An airport with a rate and no traffic ahead was forecast at zero, not "not forecast".
        foreach (var apt in rates.Keys) s.Apts.TryAdd(apt, new Counts());
        return s;
    }

    private List<DemandHour> CloseHours(DateTime now)
    {
        var rows = new List<DemandHour>();
        var last = HourOf(now - Settle).AddHours(-1);     // newest hour that has ended and settled
        if (_live.Count == 0) return rows;
        var first = _live.Keys.Min();
        if (_written is { } w && w >= first) first = w.AddHours(1);
        for (var h = first; h <= last; h = h.AddHours(1))
        {
            rows.AddRange(Build(h));
            _written = h;
        }
        return rows;
    }

    private IEnumerable<DemandHour> Build(DateTime h)
    {
        var end = h.AddHours(1);
        var min = _live.GetValueOrDefault(h);
        var inHour = _snaps.Where(s => s.T >= h && s.T < end).ToList();
        var leads = Leads.Select(l => Forecast(h, l)).ToArray();
        var apts = new SortedSet<string>(StringComparer.Ordinal);
        foreach (var s in leads.Concat(inHour)) if (s != null) apts.UnionWith(s.Apts.Keys);
        if (apts.Count == 0 || min == 0) yield break;
        var moves = _moves.Values.Where(m => m.T >= h && m.T < end)
            .ToLookup(m => (m.Arrival ? m.Arr : m.Dep, m.Arrival));
        foreach (var apt in apts)
        {
            var rates = inHour.Select(s => s.Rates.GetValueOrDefault(apt)).Where(r => r != null).ToList();
            var arr = moves[(apt, true)].ToList();
            var dep = moves[(apt, false)].ToList();
            yield return new DemandHour
            {
                H = h, Apt = apt, Min = min,
                Aar = Mean(rates.Select(r => r!.Aar)), Adr = Mean(rates.Select(r => r!.Adr)),
                Src = rates.LastOrDefault()?.Src,
                Arr = arr.Count, ArrEst = arr.Count(m => m.Est), Dep = dep.Count, DepEst = dep.Count(m => m.Est),
                Fa = leads.Select(s => Sum(s, apt, h, true)).ToArray(),
                Fd = leads.Select(s => Sum(s, apt, h, false)).ToArray(),
            };
        }
    }

    static double? Mean(IEnumerable<int?> v)
    {
        var l = v.Where(x => x is > 0).Select(x => x!.Value).ToList();
        return l.Count == 0 ? null : Math.Round(l.Average(), 1);
    }

    /// <summary>The forecast held <paramref name="lead"/> hours before <paramref name="h"/>, or the
    /// nearest one within <see cref="SlipMinutes"/>; the earlier of two equally near, so a missing
    /// forecast is never replaced by a better informed one when there is a choice.</summary>
    private Snapshot? Forecast(DateTime h, int lead)
    {
        var at = h.AddHours(-lead);
        return _snaps.Where(s => Math.Abs((s.T - at).TotalMinutes) <= SlipMinutes)
            .OrderBy(s => Math.Abs((s.T - at).TotalMinutes)).ThenBy(s => s.T).FirstOrDefault();
    }

    private static int? Sum(Snapshot? s, string apt, DateTime h, bool arr)
    {
        if (s is null || !s.Apts.TryGetValue(apt, out var c)) return null;
        int i = (int)((h - s.T).TotalMinutes / BinMin), n = 60 / BinMin;
        var v = arr ? c.A : c.D;
        return i < 0 || i + n > v.Length ? null : v.Skip(i).Take(n).Sum();
    }

    private void Forget(DateTime now)
    {
        // The oldest hour still open needs its longest-lead forecast.
        var open = HourOf(now - Settle);
        _snaps.RemoveAll(s => s.T < open.AddHours(-Leads[^1]).AddMinutes(-SlipMinutes));
        foreach (var k in _moves.Where(kv => kv.Value.T < open.AddHours(-2)).Select(kv => kv.Key).ToList()) _moves.Remove(k);
        foreach (var k in _live.Keys.Where(k => k < open).ToList()) _live.Remove(k);
    }

    // ── reading back ─────────────────────────────────────────────────────────

    public List<string> Days()
    {
        if (!Directory.Exists(_dir)) return new();
        return Directory.GetFiles(_dir, "????-??-??.jsonl").Select(f => Path.GetFileNameWithoutExtension(f))
            .OrderByDescending(d => d, StringComparer.Ordinal).ToList();
    }

    /// <summary>Recorded hours starting at or after <paramref name="from"/>, for one airport or all.
    /// One per airport and hour: a crash between the append and the pending save writes an hour twice.</summary>
    public List<DemandHour> Read(DateTime from, string? apt = null)
    {
        var first = from.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        var needle = apt is null ? null : $"\"apt\":\"{apt}\"";
        IEnumerable<DemandHour> All()
        {
            foreach (var d in Days().Where(d => string.CompareOrdinal(d, first) >= 0).Reverse())
                foreach (var line in File.ReadLines(Path.Combine(_dir, d + ".jsonl")))
                {
                    if (line.Length < 2 || (needle != null && !line.Contains(needle, StringComparison.Ordinal))) continue;
                    DemandHour? r = null;
                    try { r = JsonSerializer.Deserialize<DemandHour>(line, Json); } catch { }
                    if (r != null && r.H >= from && (apt is null || r.Apt == apt)) yield return r;
                }
        }
        return JsonlFile.DistinctBy(All(), r => r.Apt + "|" + r.H.Ticks).ToList();
    }

    public void Prune(DateTime now)
    {
        var cut = now.Date.AddDays(-KeepDays).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        foreach (var d in Days())
            if (string.CompareOrdinal(d, cut) < 0)
                try { File.Delete(Path.Combine(_dir, d + ".jsonl")); } catch { }
    }

    // ── restart survival ─────────────────────────────────────────────────────

    public void SavePending(string cacheDir)
    {
        string text;
        lock (_lock)
            text = JsonSerializer.Serialize(new Pending
            {
                Snaps = _snaps, Moves = _moves.Values.ToList(), Live = _live, Written = _written,
            }, Json);
        var path = Path.Combine(cacheDir, PendingFile);
        File.WriteAllText(path + ".tmp", text);
        File.Move(path + ".tmp", path, overwrite: true);
    }

    public void LoadPending(string cacheDir)
    {
        var path = Path.Combine(cacheDir, PendingFile);
        if (!File.Exists(path)) return;
        try
        {
            if (JsonSerializer.Deserialize<Pending>(File.ReadAllText(path), Json) is not { } p) return;
            lock (_lock)
            {
                _snaps.AddRange(p.Snaps.OrderBy(s => s.T));
                foreach (var m in p.Moves) _moves[(m.Aid, m.Dep, m.Arr, m.Arrival)] = m;
                foreach (var (h, n) in p.Live) _live[h] = n;
                _written = p.Written;
            }
            Console.WriteLine($"[DEMAND] restored {p.Snaps.Count} forecasts, {p.Moves.Count} movements");
        }
        catch (Exception ex) { Console.WriteLine($"[DEMAND] pending load failed: {ex.Message}"); }
    }
}

/// <summary>
/// Forecast against rate against actual, over recorded hours (pure). An hour is scored when the
/// feed was alive for most of it and a forecast was held at the chosen lead.
/// </summary>
static class DemandReview
{
    public sealed record Hour(DateTime H, int? Fcst, double? Rate, int? Actual, int Est, string? Src, int Min);

    /// <param name="Hours">Scored hours.</param>
    /// <param name="MissPerHour">Mean size of the forecast's miss, flights an hour, either way.</param>
    /// <param name="OverHours">Scored hours whose forecast exceeded the rate.</param>
    /// <param name="Delivered">Percent of the rate that was handled in those hours.</param>
    /// <param name="Score">Actual as a percent of the lesser of forecast and rate, over scored hours
    /// with a rate. The FAA's ASPM arrival efficiency rate has this form; ASPM's demand is each
    /// flight's wheels-off plus filed time en route, ours is the forecast.</param>
    public sealed record Stat(int Hours, int Fcst, int Actual, double? DiffPct, double? MissPerHour,
        int RateHours, int OverHours, double? Delivered, double? Score, int Peak);

    public static int LeadIndex(int lead) => Math.Max(0, Array.IndexOf(DemandHistory.Leads, lead));

    public static Hour Of(DemandHour r, int li, bool arr)
    {
        var f = arr ? r.Fa : r.Fd;
        return new Hour(r.H, li < f.Length ? f[li] : null, arr ? r.Aar : r.Adr,
            r.Min >= DemandHistory.FullMinutes ? (arr ? r.Arr : r.Dep) : null, arr ? r.ArrEst : r.DepEst, r.Src, r.Min);
    }

    public static Stat Score(IEnumerable<Hour> hours)
    {
        var s = hours.Where(h => h.Fcst.HasValue && h.Actual.HasValue).ToList();
        var rated = s.Where(h => h.Rate is > 0).ToList();
        var over = rated.Where(h => h.Fcst > h.Rate).ToList();
        int fc = s.Sum(h => h.Fcst!.Value), ac = s.Sum(h => h.Actual!.Value);
        return new Stat(s.Count, fc, ac, Pct(ac - fc, fc),
            s.Count == 0 ? null : Math.Round(s.Average(h => (double)Math.Abs(h.Actual!.Value - h.Fcst!.Value)), 1),
            rated.Count, over.Count,
            Pct(over.Sum(h => h.Actual!.Value), over.Sum(h => h.Rate!.Value)),
            Pct(rated.Sum(h => h.Actual!.Value), rated.Sum(h => Math.Min(h.Fcst!.Value, h.Rate!.Value))),
            s.Count == 0 ? 0 : s.Max(h => h.Actual!.Value));
    }

    static double? Pct(double a, double b) => b <= 0 ? null : Math.Round(100 * a / b, 1);

    public static object Summary(IEnumerable<DemandHour> rows, int lead, bool arr, int days)
    {
        var li = LeadIndex(lead);
        return new
        {
            days, lead = DemandHistory.Leads[li], leads = DemandHistory.Leads, side = arr ? "arr" : "dep",
            airports = rows.GroupBy(r => r.Apt)
                .Select(g => new { apt = g.Key, s = Score(g.Select(r => Of(r, li, arr))) })
                .Where(x => x.s.Hours > 0)
                .OrderByDescending(x => x.s.OverHours).ThenByDescending(x => x.s.Actual).ThenBy(x => x.apt, StringComparer.Ordinal)
                .ToList(),
        };
    }

    public static object Airport(string apt, IReadOnlyCollection<DemandHour> rows, int lead, bool arr, int days,
        TimeZoneInfo? tz, string? tzName)
    {
        var li = LeadIndex(lead);
        DateTime Local(DateTime t) => tz is null ? t : TimeZoneInfo.ConvertTimeFromUtc(DateTime.SpecifyKind(t, DateTimeKind.Utc), tz);
        var hours = rows.OrderBy(r => r.H).Select(r => Of(r, li, arr)).ToList();
        return new
        {
            apt, days, lead = DemandHistory.Leads[li], leads = DemandHistory.Leads, side = arr ? "arr" : "dep", tz = tzName,
            total = Score(hours),
            byLead = DemandHistory.Leads.Select((l, i) => new { lead = l, s = Score(rows.Select(r => Of(r, i, arr))) }),
            byDay = hours.GroupBy(h => Local(h.H).Date).OrderByDescending(g => g.Key)
                .Select(g => new
                {
                    day = g.Key.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
                    s = Score(g),
                    hours = g.Select(h => new
                    {
                        t = h.H, hour = Local(h.H).Hour, fcst = h.Fcst, rate = h.Rate, actual = h.Actual,
                        est = h.Est, src = h.Src, min = h.Min,
                    }),
                }),
        };
    }
}
