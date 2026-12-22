using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace SwimServer;

/// <summary>
/// One metered flight as TBFM shows it at one instant: the roll-up of its chain (see
/// <c>TbfmBridge.GroupFlights</c>) reduced to what the outcome record needs. Built by
/// <c>TbfmBridge.OutcomeSamples</c>.
/// </summary>
sealed record FlowSample(
    string Aid, string Apt, string? Dep, string? Type, string? Cat, string? Tracon,
    string? Rwy, string? Gate, string? MeterFix, string? Stream, string? Cfg,
    double? DelayMin, string? HoldCtr, string? HoldPoint, double? RwyDelayMin,
    bool Frozen, bool Suspended, bool Manual,
    DateTime? StaRwy, DateTime? EtaRwy,
    IReadOnlyList<(string Ctr, double? DelayMin)> Links,
    DateTime? StaMfx = null, DateTime? EtaMfx = null);

/// <summary>What the other feeds say about a flight once TBFM is done with it.</summary>
sealed record FlowJoin(DateTime? On, DateTime? Off, DateTime? OrigArr, DateTime? OrigDep,
                       DateTime? Edct, string? TfmsStatus);

/// <summary>
/// One line of <c>flow-outcomes/YYYY-MM-DD.jsonl</c>: a metered flight's whole TBFM life, written
/// once when TBFM stops scheduling it. Field names are short on purpose (one line per flight,
/// read back in bulk by the report). <b>Add fields at will; never change a field's meaning</b> —
/// old days are read with the same type.
/// </summary>
sealed class FlowOutcome
{
    public string Aid { get; set; } = "";
    public string Apt { get; set; } = "";
    public string? Dep { get; set; }
    public string? Type { get; set; }
    public string? Cat { get; set; }
    public string? Tracon { get; set; }
    public string? Rwy { get; set; }
    public string? Gate { get; set; }
    public string? Mfx { get; set; }
    public string? Stream { get; set; }
    public string? Cfg { get; set; }

    /// <summary>First and last time TBFM had a live schedule for it.</summary>
    public DateTime First { get; set; }
    public DateTime Last { get; set; }
    public int Samples { get; set; }

    /// <summary>The governing hold (chain maximum, never the sum) at first sight, at its peak,
    /// and in the last sample.</summary>
    public double? FirstMin { get; set; }
    public double? PeakMin { get; set; }
    public DateTime? PeakAt { get; set; }
    public string? PeakCtr { get; set; }
    public string? PeakPoint { get; set; }
    public double? LastMin { get; set; }
    public double? RwyPeakMin { get; set; }

    /// <summary>Largest delay each center's own point ever carried. Not additive (TBFM
    /// distributes the hold upstream), so this says who was asked, not who paid.</summary>
    public Dictionary<string, double>? Ctrs { get; set; }

    public DateTime? FrozenAt { get; set; }
    public bool Suspended { get; set; }
    public bool Manual { get; set; }

    /// <summary>Runway STA when first seen, when the schedule first froze, and last; runway ETA
    /// when first seen and last.</summary>
    public DateTime? StaRwyFirst { get; set; }
    public DateTime? StaRwyFrozen { get; set; }
    public DateTime? StaRwyLast { get; set; }
    public DateTime? EtaRwyFirst { get; set; }
    public DateTime? EtaRwyLast { get; set; }

    /// <summary>The terminal meter fix's last STA and ETA (added 2026-12-21 for the TGUI's
    /// Traffic Count history and delay periods, which close out after the last delayed flight
    /// crosses the meter fix). Older lines have neither.</summary>
    public DateTime? StaMfxLast { get; set; }
    public DateTime? EtaMfxLast { get; set; }

    /// <summary>What each source predicted for the runway at fixed times to go (added 2026-12-22 for
    /// the accuracy page), keyed by <see cref="FlowOutcomeRecorder.LeadMarks"/>. Each value is
    /// [taken, TBFM STA, TBFM ETA, TFMS ETA] in whole seconds after <see cref="First"/>, null where
    /// that source had nothing. "To go" is read off TBFM's own runway time as it stood then, so the
    /// snapshot is what a user looking at the display would have been told. Null on older lines.</summary>
    public Dictionary<int, int?[]>? Leads { get; set; }

    // Joined at write time from TFMS (runway times) and SFDPS (EDCT).
    public DateTime? On { get; set; }
    public DateTime? Off { get; set; }
    public DateTime? OrigArr { get; set; }
    public DateTime? OrigDep { get; set; }
    public DateTime? Edct { get; set; }
    public string? Tfms { get; set; }
}

/// <summary>
/// Records the outcome of every flight TBFM meters, one JSON line per flight per day.
///
/// <para><b>Why this exists:</b> TBFM, TFMS and TFDM keep no history. TBFM's state is live
/// only and TFMS/TFDM drop a flight 30 minutes after its last message, so any question shaped
/// "over the last week" had no data under it. Re-reading raw feed messages to answer one would
/// be the expensive way (TBFM alone is 300-500 msg/s); instead a 60 s sampler folds what the
/// metering board already computes into one accumulator per flight, and the line is written
/// once, when TBFM stops scheduling it. Roughly 3,000 lines and 2-3 MB a day.</para>
///
/// <para><b>Finalization waits <see cref="SettleAfter"/></b> after the last live sample, so TFMS
/// has had time to send the runway arrival time (it purges 30 min after its last message, so
/// the join must happen well inside that).</para>
///
/// <para>LADD flights never get here: <c>GroupFlights</c> drops them through <c>IsLive</c>.</para>
///
/// <para>The in-progress accumulators are saved beside the flight cache, so a restart costs the
/// samples taken while it was down, not every flight in the air.</para>
/// </summary>
sealed class FlowOutcomeRecorder
{
    public static readonly TimeSpan SettleAfter = TimeSpan.FromMinutes(15);
    /// <summary>Oldest day kept on disk. At ~2-3 MB a day this is under a gigabyte.</summary>
    public const int KeepDays = 365;
    private const string PendingFile = "flow-pending.json";
    /// <summary>Minutes to go at which the predictions are snapshotted (<see cref="FlowOutcome.Leads"/>).</summary>
    public static readonly int[] LeadMarks = { 120, 90, 60, 45, 30, 20, 10 };
    /// <summary>A snapshot is only taken this close below its mark. A flight first seen 40 minutes
    /// out has no 60-minute prediction, and must not be given one.</summary>
    public const double LeadSlackMin = 5;

    private readonly string _dir;
    private readonly Func<string, string, string?, FlowJoin?>? _join;
    private readonly Dictionary<(string, string), FlowOutcome> _open = new();
    private readonly object _lock = new();
    private long _written;

    public static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    public FlowOutcomeRecorder(string dir, Func<string, string, string?, FlowJoin?>? join)
    {
        _dir = dir;
        _join = join;
        Directory.CreateDirectory(dir);
    }

    public string Dir => _dir;
    public int OpenCount { get { lock (_lock) return _open.Count; } }
    public long Written => Interlocked.Read(ref _written);

    /// <summary>Fold one sample pass into the accumulators. Pure over its inputs (no I/O).
    /// <paramref name="tfmsEta"/> gives TFMS's current runway ETA for (callsign, destination).</summary>
    public void Observe(IEnumerable<FlowSample> samples, DateTime now, Func<string, string, DateTime?>? tfmsEta = null)
    {
        lock (_lock)
            foreach (var s in samples)
            {
                var key = (s.Aid, s.Apt);
                if (!_open.TryGetValue(key, out var o))
                {
                    _open[key] = o = new FlowOutcome
                    {
                        Aid = s.Aid, Apt = s.Apt, First = now,
                        FirstMin = s.DelayMin, StaRwyFirst = s.StaRwy, EtaRwyFirst = s.EtaRwy,
                    };
                }
                Fold(o, s, now);
                TakeLead(o, s, now, tfmsEta);
            }
    }

    private static void TakeLead(FlowOutcome o, FlowSample s, DateTime now, Func<string, string, DateTime?>? tfmsEta)
    {
        if ((s.StaRwy ?? s.EtaRwy) is not { } due) return;
        var toGo = (due - now).TotalMinutes;
        foreach (var m in LeadMarks)
        {
            if (toGo > m || toGo <= m - LeadSlackMin) continue;
            if (o.Leads?.ContainsKey(m) == true) return;   // the first look at each mark stands
            int? Sec(DateTime? t) => t is { } v ? (int)Math.Round((v - o.First).TotalSeconds) : null;
            (o.Leads ??= new())[m] = new[] { Sec(now), Sec(s.StaRwy), Sec(s.EtaRwy), Sec(tfmsEta?.Invoke(s.Aid, s.Apt)) };
            return;
        }
    }

    private static void Fold(FlowOutcome o, FlowSample s, DateTime now)
    {
        o.Last = now;
        o.Samples++;
        o.Dep = s.Dep ?? o.Dep; o.Type = s.Type ?? o.Type; o.Cat = s.Cat ?? o.Cat;
        o.Tracon = s.Tracon ?? o.Tracon; o.Rwy = s.Rwy ?? o.Rwy; o.Gate = s.Gate ?? o.Gate;
        o.Mfx = s.MeterFix ?? o.Mfx; o.Stream = s.Stream ?? o.Stream; o.Cfg = s.Cfg ?? o.Cfg;
        o.FirstMin ??= s.DelayMin;
        o.StaRwyFirst ??= s.StaRwy;
        o.EtaRwyFirst ??= s.EtaRwy;
        if (s.StaRwy.HasValue) o.StaRwyLast = s.StaRwy;
        if (s.EtaRwy.HasValue) o.EtaRwyLast = s.EtaRwy;
        if (s.StaMfx.HasValue) o.StaMfxLast = s.StaMfx;
        if (s.EtaMfx.HasValue) o.EtaMfxLast = s.EtaMfx;
        if (s.DelayMin.HasValue)
        {
            o.LastMin = s.DelayMin;
            if (!o.PeakMin.HasValue || s.DelayMin > o.PeakMin)
            {
                o.PeakMin = s.DelayMin; o.PeakAt = now;
                o.PeakCtr = s.HoldCtr; o.PeakPoint = s.HoldPoint;
            }
        }
        if (s.RwyDelayMin.HasValue && (!o.RwyPeakMin.HasValue || s.RwyDelayMin > o.RwyPeakMin))
            o.RwyPeakMin = s.RwyDelayMin;
        if (s.Frozen && !o.FrozenAt.HasValue) { o.FrozenAt = now; o.StaRwyFrozen = s.StaRwy; }
        o.Suspended |= s.Suspended;
        o.Manual |= s.Manual;
        foreach (var (ctr, d) in s.Links)
        {
            if (string.IsNullOrEmpty(ctr) || !d.HasValue) continue;
            o.Ctrs ??= new();
            if (!o.Ctrs.TryGetValue(ctr, out var have) || d.Value > have) o.Ctrs[ctr] = d.Value;
        }
    }

    /// <summary>Close every flight TBFM has not scheduled for <see cref="SettleAfter"/>, joining
    /// the other feeds. Returns them; <see cref="Tick"/> also writes them.</summary>
    public List<FlowOutcome> TakeSettled(DateTime now)
    {
        var done = new List<FlowOutcome>();
        lock (_lock)
        {
            foreach (var o in _open.Values)
                if (now - o.Last >= SettleAfter) done.Add(o);
            foreach (var o in done) _open.Remove((o.Aid, o.Apt));
        }
        if (_join != null)
            foreach (var o in done)
            {
                FlowJoin? j = null;
                try { j = _join(o.Aid, o.Apt, o.Dep); } catch { }
                if (j == null) continue;
                o.On = j.On; o.Off = j.Off; o.OrigArr = j.OrigArr; o.OrigDep = j.OrigDep;
                o.Edct = j.Edct; o.Tfms = j.TfmsStatus;
            }
        return done;
    }

    /// <summary>One sampler pass: observe, close what settled, append it to the day file.</summary>
    public void Tick(IEnumerable<FlowSample> samples, DateTime now, Func<string, string, DateTime?>? tfmsEta = null)
    {
        Observe(samples, now, tfmsEta);
        var done = TakeSettled(now);
        if (done.Count == 0) return;
        foreach (var g in done.GroupBy(o => DayOf(o)))
        {
            var sb = new StringBuilder();
            foreach (var o in g) sb.Append(JsonSerializer.Serialize(o, Json)).Append('\n');
            JsonlFile.Append(Path.Combine(_dir, g.Key + ".jsonl"), sb.ToString());
        }
        Interlocked.Add(ref _written, done.Count);
    }

    /// <summary>The day a flight belongs to: when it landed if TFMS said, else its last runway
    /// STA, else the last time TBFM scheduled it. UTC.</summary>
    public static string DayOf(FlowOutcome o) =>
        (o.On ?? o.StaRwyLast ?? o.Last).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);

    // ── reading back ─────────────────────────────────────────────────────────

    /// <summary>The newest <paramref name="days"/> day files that exist, newest first.</summary>
    public List<string> Days(int days)
    {
        if (!Directory.Exists(_dir)) return new();
        return Directory.GetFiles(_dir, "????-??-??.jsonl")
            .Select(f => Path.GetFileNameWithoutExtension(f))
            .OrderByDescending(d => d, StringComparer.Ordinal)
            .Take(Math.Max(1, days)).ToList();
    }

    /// <summary>Every recorded FlowOutcome in the given day files, one per flight: a crash after an
    /// append but before the pending save closes the same flight twice (see
    /// <see cref="JsonlFile.DistinctBy"/>). With <paramref name="apt"/>, only that airport's, and
    /// the other airports' lines are skipped without being parsed.</summary>
    public IEnumerable<FlowOutcome> Read(IEnumerable<string> days, string? apt = null) =>
        JsonlFile.DistinctBy(ReadAll(days, apt), o => o.Aid + "|" + o.Apt + "|" + o.First.Ticks);

    private IEnumerable<FlowOutcome> ReadAll(IEnumerable<string> days, string? apt)
    {
        var needle = apt is null ? null : $"\"apt\":\"{apt}\"";
        foreach (var d in days)
        {
            var path = Path.Combine(_dir, d + ".jsonl");
            if (!File.Exists(path)) continue;
            foreach (var line in File.ReadLines(path))
            {
                if (line.Length < 2 || (needle != null && !line.Contains(needle, StringComparison.Ordinal))) continue;
                FlowOutcome? o = null;
                try { o = JsonSerializer.Deserialize<FlowOutcome>(line, Json); } catch { }
                if (o != null) yield return DropBadDelays(o);
            }
        }
    }

    /// <summary>Clears delays no real schedule can have (<see cref="TbfmBridge.MaxDelayMin"/>).
    /// Files written before the bound existed hold a few from bad timestamps.</summary>
    internal static FlowOutcome DropBadDelays(FlowOutcome o)
    {
        static double? Ok(double? v) => v is { } d && Math.Abs(d) > TbfmBridge.MaxDelayMin ? null : v;
        o.FirstMin = Ok(o.FirstMin); o.LastMin = Ok(o.LastMin);
        o.PeakMin = Ok(o.PeakMin); o.RwyPeakMin = Ok(o.RwyPeakMin);
        return o;
    }

    /// <summary>Flights still being scheduled, for "today so far" (copies, safe to read).</summary>
    public List<FlowOutcome> OpenSnapshot()
    {
        lock (_lock)
            return _open.Values.Select(o => JsonSerializer.Deserialize<FlowOutcome>(
                JsonSerializer.Serialize(o, Json), Json)!).ToList();
    }

    public void Prune(DateTime now)
    {
        var cut = now.Date.AddDays(-KeepDays).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        foreach (var d in Days(int.MaxValue))
            if (string.CompareOrdinal(d, cut) < 0)
                try { File.Delete(Path.Combine(_dir, d + ".jsonl")); } catch { }
    }

    // ── restart survival ─────────────────────────────────────────────────────

    public void SavePending(string cacheDir)
    {
        List<FlowOutcome> list;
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
            var list = JsonSerializer.Deserialize<List<FlowOutcome>>(File.ReadAllText(path), Json);
            if (list == null) return;
            lock (_lock)
                foreach (var o in list)
                    if (!string.IsNullOrEmpty(o.Aid)) _open[(o.Aid, o.Apt)] = o;
            Console.WriteLine($"[FLOW] restored {list.Count} in-progress metered flights");
        }
        catch (Exception ex) { Console.WriteLine($"[FLOW] pending load failed: {ex.Message}"); }
    }

    /// <summary>Parses SFDPS's ISO time strings (EDCT, actual departure).</summary>
    public static DateTime? ParseIso(string? s) =>
        DateTime.TryParse(s, CultureInfo.InvariantCulture,
            DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var t) ? t : null;
}
