using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace SwimServer;

/// <summary>
/// One controlled flight as the feeds show it in one sampler pass: every SFDPS copy of the leg
/// (same callsign, origin and destination) already merged by the caller. <paramref name="Edct"/>
/// is SFDPS's <c>departure/runwayTime/controlled</c>, the EDCT/CTD a GDP, AFP or ground stop
/// assigned. <paramref name="Atd"/> is the actual runway departure (SFDPS, else TFMS).
/// <paramref name="Fca"/> is the FCA whose TMI flight list holds this flight, when there is one
/// (an AFP); otherwise the controlling element is taken to be the destination.
/// <paramref name="Ctl"/> is the control type this EDCT came from as far as the caller can tell
/// (GS, AFP or GDP; null when no program explains it), and <paramref name="GsStart"/>/
/// <paramref name="GsEnd"/> the ground stop's period when it is a ground stop's CTD.
/// <paramref name="Held"/> is true when the EDCT is the one SFDPS showed up to the departure message
/// (<see cref="FlightState.EdctAtDeparture"/>), which is known to predate that message.
/// </summary>
sealed record CtlSample(string Aid, string Dep, string Apt, string? Type, DateTime Edct,
                        DateTime? Atd, string? Tmi, string? Status, string? Fca,
                        string? Ctl = null, DateTime? GsStart = null, DateTime? GsEnd = null,
                        bool Held = false);

/// <summary>
/// One line of <c>ctl-outcomes/YYYY-MM-DD.jsonl</c>: one flight that carried an EDCT, written once
/// it has departed and settled or dropped out of SFDPS. <b>Add fields at will; never change a
/// field's meaning</b>, old days are read with the same type.
/// </summary>
sealed class CtlOutcome
{
    public string Aid { get; set; } = "";
    /// <summary>Origin and destination as FAA LIDs where the leading K is dropped.</summary>
    public string Dep { get; set; } = "";
    public string Apt { get; set; } = "";
    public string? Type { get; set; }
    /// <summary>Departure center (NASR's ARTCC for the origin). Null for an origin NASR does
    /// not know, which is what <see cref="Intl"/> marks.</summary>
    public string? Dctr { get; set; }
    /// <summary>Origin outside NASR: RT-FSA leaves international departures out of compliance,
    /// and so does the report.</summary>
    public bool Intl { get; set; }

    public DateTime First { get; set; }
    public DateTime Last { get; set; }
    public int Samples { get; set; }

    /// <summary>First EDCT seen, the latest one seen before departure, and how many distinct
    /// values it took (a revision or a substitution is a new value).</summary>
    public DateTime? EdctFirst { get; set; }
    public int Edcts { get; set; }

    /// <summary>The CTD compliance is measured against: the EDCT the flight held when it
    /// departed (RT-FSA's rule): the last one first seen at or before its departure time. SFDPS's
    /// departure message can run minutes behind the takeoff, and an EDCT revised in between is not
    /// one the flight held.</summary>
    public DateTime? Ctd { get; set; }
    /// <summary>False when <see cref="Ctd"/> was only ever seen after departure (we started
    /// watching late, or the EDCT appeared after takeoff), so a revision just before takeoff
    /// could have been missed.</summary>
    public bool CtdPre { get; set; }
    /// <summary>The EDCTs seen so far and when, while the flight is still open and on the ground.
    /// Dropped once it departs or closes, so day files never carry it.</summary>
    public List<CtdStep>? Steps { get; set; }

    public DateTime? Atd { get; set; }
    /// <summary>When the departure time first appeared, which starts the settle clock.</summary>
    public DateTime? AtdSeen { get; set; }

    /// <summary>Raw SFDPS <c>TMI_IDS</c>, kept so the program can be identified later.</summary>
    public string? Tmi { get; set; }
    /// <summary>FCA id when the flight sat on an FCA's TMI list (AFP).</summary>
    public string? Fca { get; set; }
    public string? Status { get; set; }

    /// <summary>Control type when it departed: GDP, AFP or GS (RT-FSA's Control Action column).
    /// Null on records written before this field existed; read those as AFP when
    /// <see cref="Fca"/> is set, else GDP.</summary>
    public string? Ctl { get; set; }
    /// <summary>The CTD the ground stop assigned (its end plus one minute), and the stop's period.
    /// RT-FSA measures a ground-stopped flight against this CTD even after an airline
    /// substitution moves it, as long as the substituted CTD stays inside the stop.</summary>
    public DateTime? GsCtd { get; set; }
    public DateTime? GsStart { get; set; }
    public DateTime? GsEnd { get; set; }
    /// <summary>Set when the departure data contradicted itself the way RT-FSA's data anomaly
    /// checks catch (Appendix B): the departure time changed after it was received. RT-FSA leaves such flights out of the Compliance report.</summary>
    public string? Anomaly { get; set; }
}

/// <summary>One EDCT a flight was seen holding: when it was first seen, and the control it came from.</summary>
sealed record CtdStep(DateTime At, DateTime Ctd, string? Ctl, string? Fca, DateTime? GsStart, DateTime? GsEnd);

/// <summary>
/// Records the outcome of every flight that carries an EDCT, one JSON line per flight, for the
/// RT-FSA style compliance report (<see cref="ComplianceReport"/>, <c>/tfm/compliance</c>).
///
/// <para><b>Why not the metering recorder:</b> <see cref="FlowOutcomeRecorder"/> sees only flights
/// TBFM meters, and most EDCT flights are never metered (a GDP into SFO holds them at the origin,
/// which is the point). So this one samples SFDPS directly: once a minute it takes every flight
/// with an EDCT, which is a few hundred on a program day and none on a quiet one.</para>
///
/// <para><b>Closing:</b> a flight is written <see cref="SettleAfter"/> after its departure time first
/// appeared, or once no SFDPS copy has carried it for <see cref="SettleAfter"/> (cancelled,
/// purged, or released from the program before departing), or after <see cref="MaxOpen"/>.
/// SFDPS keeps a departed flight (and we its EDCT) for up to an hour, so a closed leg is remembered
/// and its later samples are ignored rather than opening a second record.</para>
///
/// <para>LADD flights never reach it: the caller omits them, as every other consumer does.</para>
/// </summary>
sealed class CtlOutcomeRecorder
{
    public static readonly TimeSpan SettleAfter = TimeSpan.FromMinutes(20);
    public static readonly TimeSpan MaxOpen = TimeSpan.FromHours(24);
    private static readonly TimeSpan Remember = TimeSpan.FromHours(12);
    public const int KeepDays = 365;
    private const string PendingFile = "ctl-pending.json";

    private readonly string _dir;
    private readonly Func<string, (string? Artcc, bool Known)>? _origin;
    private readonly Dictionary<(string, string, string), CtlOutcome> _open = new();
    private readonly Dictionary<(string, string, string), (DateTime? Atd, DateTime At)> _closed = new();
    private readonly object _lock = new();
    private long _written;

    public static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    /// <param name="origin">Looks an origin LID up in NASR: its ARTCC, and whether NASR knows it
    /// at all (an unknown origin is international).</param>
    public CtlOutcomeRecorder(string dir, Func<string, (string? Artcc, bool Known)>? origin)
    {
        _dir = dir;
        _origin = origin;
        Directory.CreateDirectory(dir);
    }

    public string Dir => _dir;
    public int OpenCount { get { lock (_lock) return _open.Count; } }
    public long Written => Interlocked.Read(ref _written);

    /// <summary>ICAO to FAA LID the way every TFM page does it: only a leading K is dropped, so
    /// PANC and PHNL keep all four letters.</summary>
    public static string Lid(string? a)
    {
        a = (a ?? "").Trim().ToUpperInvariant();
        return a.Length == 4 && a[0] == 'K' ? a[1..] : a;
    }

    /// <summary>Fold one pass. Pure over its inputs (no I/O).</summary>
    public void Observe(IEnumerable<CtlSample> samples, DateTime now)
    {
        lock (_lock)
            foreach (var s in samples)
            {
                var key = (s.Aid.ToUpperInvariant(), Lid(s.Dep), Lid(s.Apt));
                if (_closed.TryGetValue(key, out var c) && Echo(c.Atd, s)) continue;
                if (!_open.TryGetValue(key, out var o))
                {
                    _open[key] = o = new CtlOutcome
                    {
                        Aid = key.Item1, Dep = key.Item2, Apt = key.Item3, First = now, EdctFirst = s.Edct,
                    };
                    if (_origin != null)
                    {
                        var (artcc, known) = _origin(o.Dep);
                        o.Dctr = artcc;
                        o.Intl = !known;
                    }
                }
                Fold(o, s, now);
            }
    }

    /// <summary>A sample of a leg already written: the same departure, or a copy that never got a
    /// departure time but whose EDCT is no later than shortly after the recorded one.</summary>
    private static bool Echo(DateTime? closedAtd, CtlSample s)
    {
        if (closedAtd is not { } atd) return false;
        if (s.Atd is { } a) return Math.Abs((a - atd).TotalMinutes) < 30;
        return s.Edct <= atd.AddHours(2);
    }

    private static void Fold(CtlOutcome o, CtlSample s, DateTime now)
    {
        o.Last = now;
        o.Samples++;
        o.Type = s.Type ?? o.Type;
        o.Tmi = s.Tmi ?? o.Tmi;
        o.Status = s.Status ?? o.Status;
        o.Fca = s.Fca ?? o.Fca;

        if (o.Atd is null)
        {
            // A pending record from before Steps existed: its CTD was seen no later than its last pass.
            if (o.Steps is null && o.Ctd is { } old)
                o.Steps = new() { new(o.First, old, o.Ctl, o.Fca, o.GsStart, o.GsEnd) };
            bool first = o.Steps is null;
            o.Steps ??= new();
            var last = o.Steps.Count > 0 ? o.Steps[^1] : null;
            if (last is null || last.Ctd != s.Edct || last.Ctl != s.Ctl || last.Fca != s.Fca)
            {
                if (last?.Ctd != s.Edct) o.Edcts++;
                o.Steps.Add(new(now, s.Edct, s.Ctl, s.Fca, s.GsStart, s.GsEnd));
            }
            if (s.Atd is not { } atd)
            {
                // Still on the ground: this is the CTD it would be measured against if it left now.
                o.Ctd = s.Edct;
                o.CtdPre = true;
                Control(o, o.Steps[^1]);
                return;
            }
            o.Atd = atd;
            o.AtdSeen = now;
            var held = o.Steps.Where(x => x.At <= atd).ToList();
            // Seen for the first time already airborne, but SFDPS had it on the flight before the
            // departure message (we restarted, or the EDCT came and the flight left between passes).
            if (held.Count == 0 && first && s.Held) held = o.Steps;
            o.CtdPre = held.Count > 0;
            var upTo = o.CtdPre ? held : o.Steps.Take(1).ToList();
            o.Ctd = upTo[^1].Ctd;
            o.Ctl = null; o.GsCtd = o.GsStart = o.GsEnd = null;
            foreach (var x in upTo) Control(o, x);
            o.Steps = null;
            return;
        }
        // After departure the CTD is frozen: RT-FSA measures against the CTD held at departure,
        // and a later amendment is not something the flight could have complied with. What is
        // still checked is the departure time itself (RT-FSA Appendix B: "ETD changes after the
        // ARTD has been received"). Appendix B's "ARTD disappears" is not applied: one SFDPS copy
        // dropping out can take the departure time with it while the flight is fine.
        if (s.Atd is not null && Math.Abs((s.Atd.Value - o.Atd.Value).TotalMinutes) >= AtdTolerance)
            o.Anomaly ??= "ARTD changed after it was received";
    }

    /// <summary>Minutes a later departure time may differ from the first before it counts as a
    /// change. SFDPS and TFMS stamp the same takeoff a little differently, and the first one seen
    /// may be either.</summary>
    public const double AtdTolerance = 5;

    // The control type follows the CTD: a ground stop's CTD makes it GS, and a later CTD that no
    // program explains (an EDCT update, a blanket, a substitution) keeps the GS label, as RT-FSA
    // does ("If an update is issued for a GS flight, RT-FSA shows the update time").
    private static void Control(CtlOutcome o, CtdStep s)
    {
        if (s.Ctl == "GS" && s.GsEnd is not null)
        {
            o.GsCtd = s.Ctd;
            o.GsStart = s.GsStart;
            o.GsEnd = s.GsEnd;
        }
        o.Ctl = s.Ctl ?? (o.Ctl == "GS" ? "GS" : s.Fca != null ? "AFP" : "GDP");
    }

    /// <summary>Close what has settled. Returns them; <see cref="Tick"/> also writes them.</summary>
    public List<CtlOutcome> TakeSettled(DateTime now)
    {
        var done = new List<CtlOutcome>();
        lock (_lock)
        {
            foreach (var o in _open.Values)
                if ((o.AtdSeen is { } seen && now - seen >= SettleAfter)
                    || now - o.Last >= SettleAfter
                    || now - o.First >= MaxOpen)
                    done.Add(o);
            foreach (var o in done)
            {
                o.Steps = null;
                var k = (o.Aid, o.Dep, o.Apt);
                _open.Remove(k);
                _closed[k] = (o.Atd, now);
            }
            foreach (var k in _closed.Where(kv => now - kv.Value.At > Remember).Select(kv => kv.Key).ToList())
                _closed.Remove(k);
        }
        return done;
    }

    public void Tick(IEnumerable<CtlSample> samples, DateTime now)
    {
        Observe(samples, now);
        var done = TakeSettled(now);
        if (done.Count == 0) return;
        foreach (var g in done.GroupBy(DayOf))
        {
            var sb = new StringBuilder();
            foreach (var o in g) sb.Append(JsonSerializer.Serialize(o, Json)).Append('\n');
            JsonlFile.Append(Path.Combine(_dir, g.Key + ".jsonl"), sb.ToString());
        }
        Interlocked.Add(ref _written, done.Count);
    }

    /// <summary>A flight belongs to the UTC day of its CTD (RT-FSA groups by departure hour).</summary>
    public static string DayOf(CtlOutcome o) =>
        (o.Ctd ?? o.EdctFirst ?? o.First).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);

    // ── reading back ─────────────────────────────────────────────────────────

    public List<string> Days(int days)
    {
        if (!Directory.Exists(_dir)) return new();
        return Directory.GetFiles(_dir, "????-??-??.jsonl")
            .Select(f => Path.GetFileNameWithoutExtension(f))
            .OrderByDescending(d => d, StringComparer.Ordinal)
            .Take(Math.Max(1, days)).ToList();
    }

    /// <summary>Every recorded CtlOutcome in the given day files, one per flight: a crash after an
    /// append but before the pending save closes the same flight twice (see
    /// <see cref="JsonlFile.DistinctBy"/>).</summary>
    public IEnumerable<CtlOutcome> Read(IEnumerable<string> days) =>
        JsonlFile.DistinctBy(ReadAll(days), o => o.Aid + "|" + o.Dep + "|" + o.Apt + "|" + o.First.Ticks);

    private IEnumerable<CtlOutcome> ReadAll(IEnumerable<string> days)
    {
        foreach (var d in days)
        {
            var path = Path.Combine(_dir, d + ".jsonl");
            if (!File.Exists(path)) continue;
            foreach (var line in File.ReadLines(path))
            {
                if (line.Length < 2) continue;
                CtlOutcome? o = null;
                try { o = JsonSerializer.Deserialize<CtlOutcome>(line, Json); } catch { }
                if (o != null) yield return o;
            }
        }
    }

    /// <summary>Flights still open, as copies: the report's live part (overdue, departed but not
    /// yet settled).</summary>
    public List<CtlOutcome> OpenSnapshot()
    {
        lock (_lock)
            return _open.Values.Select(o => JsonSerializer.Deserialize<CtlOutcome>(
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
        List<CtlOutcome> list;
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
            var list = JsonSerializer.Deserialize<List<CtlOutcome>>(File.ReadAllText(path), Json);
            if (list == null) return;
            lock (_lock)
                foreach (var o in list)
                    if (!string.IsNullOrEmpty(o.Aid)) _open[(o.Aid, o.Dep, o.Apt)] = o;
            Console.WriteLine($"[CTL] restored {list.Count} in-progress controlled flights");
        }
        catch (Exception ex) { Console.WriteLine($"[CTL] pending load failed: {ex.Message}"); }
    }

    /// <summary>
    /// Builds one pass of samples from SFDPS (plus TFMS for a departure time SFDPS lacks and for
    /// AFP membership). Copies of a leg are merged: the departure time is the earliest any copy
    /// has, the EDCT and the rest come from the copy <c>CurrentLegFirst</c> puts first among those
    /// carrying one. LADD aircraft are omitted.
    /// </summary>
    public static List<CtlSample> FromFlights(IEnumerable<FlightState> flights,
        Func<string, string, DateTime?>? tfmsOff, Func<string, string?>? fcaFor,
        Func<string, DateTime, (DateTime Start, DateTime End)?>? groundStop = null,
        Func<string, DateTime, bool>? gdpInForce = null, DateTime? now = null)
    {
        var groups = new Dictionary<(string, string, string), List<FlightState>>();
        foreach (var f in flights)
        {
            if (string.IsNullOrEmpty(f.EdctTime ?? f.EdctAtDeparture) || string.IsNullOrEmpty(f.Callsign)) continue;
            if (string.IsNullOrEmpty(f.Origin) || string.IsNullOrEmpty(f.Destination)) continue;
            if (f.FlightStatus is "CANCELLED") continue;
            if (LaddService.IsBlocked(f.Callsign, f.Registration, f.ModeSCode)) continue;
            var key = (f.Callsign.ToUpperInvariant(), Lid(f.Origin), Lid(f.Destination));
            if (!groups.TryGetValue(key, out var l)) groups[key] = l = new();
            l.Add(f);
        }
        var list = new List<CtlSample>(groups.Count);
        foreach (var ((aid, dep, apt), copies) in groups)
        {
            DateTime? edct = null; FlightState? lead = null;
            foreach (var f in TrackRoutes.CurrentLegFirst(copies))
                if (ParseIso(f.EdctTime ?? f.EdctAtDeparture) is { } e) { edct = e; lead = f; break; }
            if (edct is null || lead is null) continue;
            DateTime? atd = null;
            foreach (var f in copies)
                if (ParseIso(f.ActualDepartureTime) is { } a && (atd is null || a < atd)) atd = a;
            if (atd is null && tfmsOff != null) atd = tfmsOff(aid, dep);
            var fca = fcaFor?.Invoke(aid);
            var gs = groundStop?.Invoke(apt, edct.Value);
            // Which program the EDCT came from, in RT-FSA's order of precedence for the Control
            // Action column: a ground stop's CTD is unmistakable (its end plus one minute), an
            // AFP is a flight on an FCA's list, and otherwise a GDP in force for the destination.
            string? ctl = gs is not null ? "GS" : fca is not null ? "AFP"
                        : gdpInForce?.Invoke(apt, now ?? DateTime.UtcNow) == true ? "GDP" : null;
            list.Add(new CtlSample(aid, dep, apt, lead.AircraftType, edct.Value, atd,
                                   lead.TmiIds, lead.FlightStatus, fca, ctl, gs?.Start, gs?.End,
                                   Held: string.IsNullOrEmpty(lead.EdctTime)));
        }
        return list;
    }

    public static DateTime? ParseIso(string? s) =>
        DateTime.TryParse(s, CultureInfo.InvariantCulture,
            DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var t) ? t : null;
}
