using System.Collections.Concurrent;
using System.Globalization;
using System.Xml;
using System.Xml.Linq;

namespace SwimServer;

/// <summary>
/// The TFDM Terminal Publication (TTP) vocabulary, read off the live XML without hardcoding paths
/// we have never seen.
///
/// <para><b>Why the paths are collected rather than named.</b> The TTP JMSDDs that name every
/// element live on the NSRR, behind a registration. What this repo has verified on the live feed is
/// a handful of paths (<c>offBlockTime/initial</c>, <c>runwayDepartureTime/estimated</c>,
/// <c>movementAreaActualEntryTime</c>). The FAA TFDM User Guide (March 2024, section 5.1.1) names
/// the rest by meaning only: TOBT, TMAT, ETOT, EXOT, predicted queue waiting time. So every
/// timestamp and duration under <c>departure</c> is kept under its path from there, and the TTP
/// terms are picked from those paths by rule (<see cref="Pick"/>). A path that does not match any
/// rule still shows in <c>/api/tfdm/debug</c>, which is how a rule gets fixed.</para>
///
/// <para>Terms, from the guide:</para>
/// <list type="bullet">
/// <item><b>IOBT</b> initial off-block time: the first EOBT the operator gave.</item>
/// <item><b>EOBT</b> earliest off-block time: when the operator says it can push.</item>
/// <item><b>TOBT</b> target off-block time = TMAT minus ramp transit time. No compliance.</item>
/// <item><b>TMAT</b> target movement area entry time. Published only for flights in a surface
/// metering program; compliance is measured against it.</item>
/// <item><b>ETOT</b> estimated takeoff time, from TFDM's runway schedule.</item>
/// <item><b>EXOT</b> total estimated taxi-out, stand to takeoff.</item>
/// </list>
/// </summary>
internal static class TfdmTtp
{
    /// <summary>Every timestamp and ISO duration under <paramref name="dep"/>, keyed by its path of
    /// local names relative to it (a trailing <c>/time</c> leaf dropped), lower-cased.</summary>
    public static (Dictionary<string, string> Times, Dictionary<string, string> Durations) Collect(XElement? dep)
    {
        var times = new Dictionary<string, string>(StringComparer.Ordinal);
        var durs = new Dictionary<string, string>(StringComparer.Ordinal);
        if (dep == null) return (times, durs);
        foreach (var e in dep.Descendants())
        {
            if (e.HasElements) continue;
            var v = e.Value.Trim();
            if (v.Length == 0) continue;
            var path = PathFrom(dep, e);
            if (IsDuration(v)) durs[path] = v;
            else if (v.Length >= 16 && char.IsDigit(v[0]) && v[4] == '-' && IsTime(v)) times[path] = v;
        }
        return (times, durs);
    }

    static string PathFrom(XElement top, XElement e)
    {
        var parts = new List<string>();
        for (var x = e; x != null && x != top; x = x.Parent) parts.Add(x.Name.LocalName.ToLowerInvariant());
        parts.Reverse();
        if (parts.Count > 1 && parts[^1] == "time") parts.RemoveAt(parts.Count - 1);
        return string.Join('/', parts);
    }

    static bool IsDuration(string v) =>
        (v.StartsWith("P", StringComparison.Ordinal) || v.StartsWith("-P", StringComparison.Ordinal))
        && TryMinutes(v) != null;

    static bool IsTime(string v) =>
        DateTime.TryParse(v, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out _);

    public static double? TryMinutes(string? s)
    {
        if (string.IsNullOrWhiteSpace(s)) return null;
        try { return XmlConvert.ToTimeSpan(s.Trim()).TotalMinutes; }
        catch (FormatException) { return null; }
    }

    /// <summary>The first key that satisfies the rule, in a stable order (shortest path first, so
    /// <c>offblocktime/target</c> beats something nested deeper that happens to mention both).</summary>
    public static string? Pick(IReadOnlyDictionary<string, string> d, Func<string, bool> rule)
    {
        foreach (var k in d.Keys.OrderBy(k => k.Length).ThenBy(k => k, StringComparer.Ordinal))
            if (rule(k)) return d[k];
        return null;
    }

    static bool Has(string k, params string[] all) => all.All(s => k.Contains(s, StringComparison.Ordinal));
    // A segment named <paramref name="parent"/> anywhere in the path, followed somewhere below it
    // by a segment starting with <paramref name="leaf"/>.
    static bool Under(string k, string parent, string leaf)
    {
        var seg = k.Split('/');
        var i = Array.IndexOf(seg, parent);
        return i >= 0 && seg.Skip(i + 1).Any(p => p.StartsWith(leaf, StringComparison.Ordinal));
    }

    // ── The rules. The documented path is tried first (TFDM Data Operational User Guide and the
    // Surface CDM Tech Talk on SMP, 2024: offBlockTime/target, movementAreaTargetEntryTime,
    // runwayDepartureTime/target, departureTaxiTime/*); a looser match is the fallback, so a
    // renamed element still lands somewhere visible in the debug view. ──
    static string? Exact(IReadOnlyDictionary<string, string> d, params string[] keys)
    {
        foreach (var k in keys) if (d.TryGetValue(k, out var v)) return v;
        return null;
    }
    public static string? Iobt(IReadOnlyDictionary<string, string> t) =>
        Exact(t, "offblocktime/initial") ?? Pick(t, k => Under(k, "offblocktime", "initial"));
    public static string? Eobt(IReadOnlyDictionary<string, string> t) =>
        Exact(t, "offblocktime/earliest") ?? Pick(t, k => Under(k, "offblocktime", "earliest"));
    public static string? Tobt(IReadOnlyDictionary<string, string> t) =>
        Exact(t, "offblocktime/target") ?? Pick(t, k => Under(k, "offblocktime", "target") || Has(k, "targetoffblock"));
    public static string? Aobt(IReadOnlyDictionary<string, string> t) =>
        Exact(t, "offblocktime/actual") ?? Pick(t, k => Under(k, "offblocktime", "actual"));
    public static string? Tmat(IReadOnlyDictionary<string, string> t) =>
        Exact(t, "movementareatargetentrytime", "targetmovementareaentrytime")
        ?? Pick(t, k => (Has(k, "movementarea") && Has(k, "target")) || Has(k, "tmat"));
    public static string? Ttot(IReadOnlyDictionary<string, string> t) =>
        Exact(t, "runwaydeparturetime/target") ?? Pick(t, k => Under(k, "runwaydeparturetime", "target"));
    public static string? Atot(IReadOnlyDictionary<string, string> t) =>
        Exact(t, "runwaydeparturetime/actual") ?? Pick(t, k => Under(k, "runwaydeparturetime", "actual"));
    /// <summary>Runway queue entry, actual (AQET in the guide).</summary>
    public static string? QueueEntry(IReadOnlyDictionary<string, string> t) => Exact(t, "runwayqueueactualentrytime");
    public static string? QueueWait(IReadOnlyDictionary<string, string> d) =>
        Exact(d, "departuretaxitime/estimateddeparturequeuewaitingtime") ?? Pick(d, k => Has(k, "queue"));
    public static string? RampTransit(IReadOnlyDictionary<string, string> d) =>
        Exact(d, "departuretaxitime/estimateddepartureramptransittime");
    public static string? SpotToQueue(IReadOnlyDictionary<string, string> d) =>
        Exact(d, "departuretaxitime/estimatedspottoqueuetaxiouttime");
    /// <summary>Metering hold has no element of its own in the guide: it is TOBT minus EOBT, the
    /// time the program keeps a flight at its stand. A duration that names it is still taken.</summary>
    public static string? MeteringHold(IReadOnlyDictionary<string, string> d) =>
        Pick(d, k => Has(k, "metering") || (Has(k, "hold") && !Has(k, "queue")));
    public static string? Exot(IReadOnlyDictionary<string, string> d) =>
        Exact(d, "departuretaxitime/totalestimatedtaxiouttime") ?? Pick(d, k => Has(k, "taxiout") && Has(k, "estimated"));

    static readonly System.Text.RegularExpressions.Regex Words =
        new(@"(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])", System.Text.RegularExpressions.RegexOptions.Compiled);

    /// <summary>A TFDM enumerated value as the User Guide writes it, upper case: "AMA_TAXI_OUT",
    /// "AmaTaxiOut" and "AMA Taxi Out" all become "AMA TAXI OUT".</summary>
    public static string? Enum(string? v)
    {
        if (string.IsNullOrWhiteSpace(v)) return null;
        var s = Words.Replace(v.Trim().Replace('_', ' ').Replace('-', ' '), " ");
        return string.Join(' ', s.Split(' ', StringSplitOptions.RemoveEmptyEntries)).ToUpperInvariant();
    }
}

/// <summary>One flight in an SMP flight list: the flight-matching fields TFDM sends (DOUG 5.1) and
/// the TMAT the program gave it.</summary>
record TfdmSmpFlight(string? Callsign, string? Origin, string? Dest, string? Tmat);

/// <summary>A Surface Metering Program or a proposed adjustment to one, from the SMP portion of the
/// TTP SMP Data message (TFDM Data Operational User Guide 2.3.4.1). Element names are the
/// guide's: <c>smpIdentifier/{identification, aerodrome}</c>, <c>smpStartTime</c>,
/// <c>smpEndTime</c>, <c>smpConstraint</c>, <c>smpConstraintType</c>, <c>smpReason</c>,
/// <c>smpStatus</c>, <c>flightList</c>, <c>numberOfFlightsAffected</c>, the with/without-SMP
/// pairs, <c>probabilityOfExtension</c>; an adjustment adds <c>smpAdjustmentType</c> and
/// <c>smpAdjustmentStatus</c>. No program has run on our queue yet (checked 2026-12-20), so this is
/// pinned by tests built from the guide, not from a capture.</summary>
class TfdmSmp
{
    public string Id = "";
    public string? Airport, Status, Constraint, ConstraintType, Reason, StartTime, EndTime, FlightsAffected;
    public string? AdjustmentType, AdjustmentStatus, ExtensionProbability, FlightListTime;
    public string? AvgHoldWith, AvgHoldWithout, MaxHoldWith, MaxHoldWithout, AvgQueueWith, AvgQueueWithout;
    public string? GateConflictsWith, GateConflictsWithout;
    public List<TfdmSmpFlight> Flights = new();
    /// <summary>DOUG: meteredPredictedQueueLengthList is the queue without this SMP,
    /// proposedPredictedQueueLengthList the queue with it (maximum per interval).</summary>
    public List<TfdmPredictedQueue> Metered = new(), Proposed = new();
    public DateTime LastSeen;
    public bool IsAdjustment => AdjustmentType != null || AdjustmentStatus != null;
    /// <summary>The key a program is stored under: an adjustment shares its program's id.</summary>
    public string Key => IsAdjustment ? Id + "/" + (AdjustmentType ?? "ADJ") : Id;

    static readonly string[] EndedStatus = { "REJECTED", "EXPIRED", "OBSOLETE", "COMPLETED" };
    public bool Ended
    {
        get
        {
            var s = TfdmTtp.Enum(IsAdjustment ? AdjustmentStatus ?? Status : Status);
            return s != null && EndedStatus.Contains(s);
        }
    }

    public object ToJson() => new
    {
        id = Id, key = Key, airport = Airport, status = TfdmTtp.Enum(Status),
        adjustmentType = TfdmTtp.Enum(AdjustmentType), adjustmentStatus = TfdmTtp.Enum(AdjustmentStatus),
        constraint = Constraint, constraintType = TfdmTtp.Enum(ConstraintType), reason = Reason,
        start = StartTime, end = EndTime, flightsAffected = FlightsAffected, ended = Ended,
        avgHold = TfdmTtp.TryMinutes(AvgHoldWith), avgHoldWithout = TfdmTtp.TryMinutes(AvgHoldWithout),
        maxHold = TfdmTtp.TryMinutes(MaxHoldWith), maxHoldWithout = TfdmTtp.TryMinutes(MaxHoldWithout),
        avgQueue = TfdmTtp.TryMinutes(AvgQueueWith), avgQueueWithout = TfdmTtp.TryMinutes(AvgQueueWithout),
        gateConflicts = GateConflictsWith, gateConflictsWithout = GateConflictsWithout,
        extensionProbability = TfdmTtp.Enum(ExtensionProbability),
        flightListTime = FlightListTime, flightCount = Flights.Count,
        flights = Flights.Take(200).Select(f => new { cs = f.Callsign, dep = f.Origin, dest = f.Dest, tmat = f.Tmat }),
        metered = Metered.Select(q => new { start = q.Start, end = q.End, airport = q.Airport, runways = q.Runways }),
        proposed = Proposed.Select(q => new { start = q.Start, end = q.End, airport = q.Airport, runways = q.Runways }),
        ageSec = (int)(DateTime.UtcNow - LastSeen).TotalSeconds,
    };

    // ── XML helpers by local name, case-insensitive (the guide capitalizes some flight fields) ──
    internal static bool Is(XElement e, string n) => e.Name.LocalName.Equals(n, StringComparison.OrdinalIgnoreCase);
    internal static XElement? C(XElement? p, string n) => p?.Elements().FirstOrDefault(e => Is(e, n));
    internal static XElement? D(XElement? p, string n) => p?.Descendants().FirstOrDefault(e => Is(e, n));
    internal static string? V(XElement? e)
    {
        if (e == null) return null;
        var v = e.HasElements ? (C(e, "time") ?? C(e, "value"))?.Value : e.Value;
        if (string.IsNullOrWhiteSpace(v))
            v = e.Attributes().FirstOrDefault(a => !a.IsNamespaceDeclaration)?.Value;
        return string.IsNullOrWhiteSpace(v) ? null : v.Trim();
    }
    // A field as a child element or as an attribute, as FIXM does both.
    internal static string? F(XElement? p, string n) =>
        p == null ? null : V(C(p, n)) ?? p.Attributes().FirstOrDefault(a => a.Name.LocalName.Equals(n, StringComparison.OrdinalIgnoreCase))?.Value;

    /// <summary>The id and airport of an <c>smpIdentifier</c>.</summary>
    internal static (string? Id, string? Airport) Ident(XElement? sid)
    {
        if (sid == null) return (null, null);
        if (!sid.HasElements && !sid.HasAttributes) return (V(sid), null);
        var id = F(sid, "identification") ?? F(sid, "identifier");
        var ad = C(sid, "aerodrome");
        var apt = ad == null ? null
            : ad.Attributes().FirstOrDefault(a => a.Name.LocalName is "locationIndicator" or "code")?.Value ?? V(ad);
        return (id, apt);
    }

    internal static List<TfdmSmpFlight> FlightList(XElement? list, out string? time)
    {
        time = F(list, "flightListTimeStamp");
        var outp = new List<TfdmSmpFlight>();
        if (list == null) return outp;
        foreach (var fd in list.Descendants().Where(e => Is(e, "flightData")))
        {
            var cs = F(fd, "aircraftIdentification") ?? V(D(fd, "aircraftIdentification"));
            var tmat = V(D(fd, "targetMovementAreaEntryTime")) ?? V(D(fd, "movementAreaTargetEntryTime"));
            outp.Add(new TfdmSmpFlight(cs, F(fd, "departurePoint") ?? V(D(fd, "departurePoint")),
                F(fd, "destinationPoint") ?? V(D(fd, "destinationPoint")), tmat));
        }
        return outp;
    }

    static TfdmSmp? Read(XElement entry, DateTime now)
    {
        var (id, apt) = Ident(C(entry, "smpIdentifier"));
        if (id == null) return null;
        var p = new TfdmSmp
        {
            Id = id, Airport = apt, LastSeen = now,
            Status = F(entry, "smpStatus"), StartTime = F(entry, "smpStartTime"), EndTime = F(entry, "smpEndTime"),
            Constraint = F(entry, "smpConstraint"), ConstraintType = F(entry, "smpConstraintType"),
            Reason = F(entry, "smpReason"), FlightsAffected = F(entry, "numberOfFlightsAffected"),
            AdjustmentType = F(entry, "smpAdjustmentType"), AdjustmentStatus = F(entry, "smpAdjustmentStatus"),
            ExtensionProbability = F(entry, "probabilityOfExtension"),
            AvgHoldWith = F(entry, "averageMeteringHoldWithSMP"), AvgHoldWithout = F(entry, "averageMeteringHoldWithoutSMP"),
            MaxHoldWith = F(entry, "maximumMeteringHoldWithSMP"), MaxHoldWithout = F(entry, "maximumMeteringHoldWithoutSMP"),
            AvgQueueWith = F(entry, "averageTimeInQueueWithSMP"), AvgQueueWithout = F(entry, "averageTimeInQueueWithoutSMP"),
            GateConflictsWith = F(entry, "gateConflictsWithSMP"), GateConflictsWithout = F(entry, "gateConflictsWithoutSMP"),
        };
        p.Flights = FlightList(C(entry, "flightList"), out var lt);
        p.FlightListTime = lt;
        p.Metered = TfdmBridge.PredictedList(D(entry, "meteredPredictedQueueLengthList"));
        p.Proposed = TfdmBridge.PredictedList(D(entry, "proposedPredictedQueueLengthList"));
        return p;
    }

    /// <summary>Everything in one SMP service message.</summary>
    public static TfdmSmpMessage Parse(XElement root, DateTime now)
    {
        var m = new TfdmSmpMessage();
        // An entry is any element with an smpIdentifier child, classed by the list it sits in.
        foreach (var e in root.DescendantsAndSelf().Where(e => C(e, "smpIdentifier") != null))
        {
            var lists = e.AncestorsAndSelf().Select(a => a.Name.LocalName.ToLowerInvariant()).ToList();
            if (lists.Contains("smpdeletiondata"))
            {
                var (id, apt) = Ident(C(e, "smpIdentifier"));
                if (id != null) { m.Deleted.Add(id); m.Airport ??= apt; }
            }
            else if (lists.Contains("smpupdate") || lists.Contains("smpflightlistupdate"))
            {
                var (id, apt) = Ident(C(e, "smpIdentifier"));
                if (id == null) continue;
                m.Airport ??= apt;
                m.FlightUpdates.Add((id, F(e, "smpAdjustmentIdentifier"), FlightList(C(e, "flightList"), out _)));
            }
            else if (Read(e, now) is { } p)
            {
                m.Programs.Add(p);
                m.Airport ??= p.Airport;
            }
        }
        var cfg = D(root, "configuration");
        if (cfg != null)
        {
            m.Config = TfdmSmpConfig.Read(C(cfg, "currentConfiguration"));
            foreach (var s in cfg.Descendants().Where(e => Is(e, "scheduledConfiguration")))
                if (TfdmSmpConfig.Read(s) is { } sc) m.Scheduled.Add(sc);
        }
        var pars = D(root, "parameters");
        if (pars != null)
        {
            m.Parameters = new Dictionary<string, string>(StringComparer.Ordinal);
            foreach (var e in pars.Elements())
            {
                if (Is(e, "departureFixQueuePercentageList"))
                {
                    foreach (var fx in e.Descendants().Where(x => x.Elements().Any(c => Is(c, "fix"))))
                        if (F(fx, "fix") is { } fix) m.FixPercent[fix] = F(fx, "departureFixQueuePercentage") ?? "";
                }
                else if (Is(e, "udbPercentageList"))
                {
                    // Per runway share of the UDB (the RwyUDB % column). Read by shape: an entry
                    // with a runway child and a percentage child.
                    foreach (var u in e.Descendants().Where(x => x.HasElements))
                    {
                        var rw = u.Elements().FirstOrDefault(c => c.Name.LocalName.Contains("runway", StringComparison.OrdinalIgnoreCase));
                        var pc = u.Elements().FirstOrDefault(c => c.Name.LocalName.Contains("ercent", StringComparison.OrdinalIgnoreCase));
                        var rwy = rw == null ? null
                            : rw.Attributes().FirstOrDefault(a => a.Name.LocalName == "runwayDesignator")?.Value
                              ?? (rw.HasElements ? V(D(rw, "runwayDesignator")) : V(rw));
                        if (rwy != null && V(pc) is { } pv) m.UdbPercent[rwy] = pv;
                    }
                }
                else if (V(e) is { } v) m.Parameters[e.Name.LocalName] = v;
            }
        }
        foreach (var n in root.Descendants().Where(e => e.Parent is { } par && Is(par, "notifications") && e.HasElements))
            m.Notifications.Add((n.Name.LocalName, V(D(n, "text")) ?? V(D(n, "notificationText"))
                ?? string.Join(" ", n.Descendants().Where(x => !x.HasElements).Select(x => x.Value.Trim()).Where(x => x.Length > 0).Take(6))));
        m.Airport ??= V(D(root, "aerodrome"));
        return m;
    }

    public static bool LooksLikeSmpMessage(XElement root) =>
        root.Name.LocalName.Contains("smp", StringComparison.OrdinalIgnoreCase)
        || root.Name.LocalName.Contains("SurfaceMetering", StringComparison.OrdinalIgnoreCase)
        || root.Descendants().Take(400).Any(e =>
            e.Name.LocalName is "smpDataMessage" or "smpFlightListUpdate" or "smpIdentifier" or "surfaceMeteringProgram");
}

/// <summary>One SMP service message, parsed.</summary>
class TfdmSmpMessage
{
    public string? Airport;
    public List<TfdmSmp> Programs = new();
    public List<string> Deleted = new();
    public List<(string Id, string? AdjustmentId, List<TfdmSmpFlight> Flights)> FlightUpdates = new();
    public TfdmSmpConfig? Config;
    public List<TfdmSmpConfig> Scheduled = new();
    public Dictionary<string, string>? Parameters;
    public Dictionary<string, string> FixPercent = new(StringComparer.Ordinal);
    public Dictionary<string, string> UdbPercent = new(StringComparer.Ordinal);
    public List<(string Kind, string? Text)> Notifications = new();
}

/// <summary>The SMP configuration of metering resources (Guide 2.3.4.2): single airport queue or
/// per-runway metering, and per resource the target queue length (TQL) with its lower and upper
/// thresholds (TQLLT, TQLUT).</summary>
record TfdmSmpResource(string? Constraint, string? Tql, string? Lower, string? Upper);
record TfdmSmpConfig(string? StartTime, string? Mode, List<TfdmSmpResource> Resources)
{
    public static TfdmSmpConfig? Read(XElement? c)
    {
        if (c == null) return null;
        var res = new List<TfdmSmpResource>();
        foreach (var r in c.Descendants().Where(e => e.Elements().Any(x => TfdmSmp.Is(x, "departureTargetQueueLengthData"))))
            res.Add(new TfdmSmpResource(TfdmSmp.F(r, "constraint"), TfdmSmp.F(r, "departureTargetQueueLengthData"),
                TfdmSmp.F(r, "departureTargetQueueLengthLowerThresholdData"), TfdmSmp.F(r, "departureTargetQueueLengthUpperThresholdData")));
        return new TfdmSmpConfig(TfdmSmp.F(c, "startTime"), TfdmTtp.Enum(TfdmSmp.F(c, "airportSingleMultipleQueueMetering")), res);
    }
    public object ToJson() => new
    {
        start = StartTime, mode = Mode,
        resources = Resources.Select(r => new { constraint = r.Constraint, tql = r.Tql, lower = r.Lower, upper = r.Upper }),
    };
}

/// <summary>What the TFDM feed actually sends: distinct element paths per message root, with a
/// count, and a few raw samples of each root. Operator-only (it holds callsigns un-masked). This
/// exists because the TTP field names are not public; see <see cref="TfdmTtp"/>.</summary>
class TfdmInventory
{
    const int MaxPaths = 3000, SamplesPerRoot = 3, MaxSampleChars = 24_000;
    readonly ConcurrentDictionary<string, ConcurrentDictionary<string, long>> _paths = new();
    readonly ConcurrentDictionary<string, long> _roots = new();
    readonly ConcurrentDictionary<string, ConcurrentQueue<string>> _samples = new();
    int _pathCount;

    public void Note(XElement root, string xml)
    {
        var rn = root.Name.LocalName;
        var n = _roots.AddOrUpdate(rn, 1, (_, c) => c + 1);
        // Sample every root early, then one in 500, so a rare root is still caught.
        if (n <= SamplesPerRoot || n % 500 == 0)
        {
            var q = _samples.GetOrAdd(rn, _ => new ConcurrentQueue<string>());
            q.Enqueue(xml.Length > MaxSampleChars ? xml[..MaxSampleChars] : xml);
            while (q.Count > SamplesPerRoot && q.TryDequeue(out _)) { }
        }
        // Paths: every message for the first 2000 of a root, then one in 50.
        if (n > 2000 && n % 50 != 0) return;
        var map = _paths.GetOrAdd(rn, _ => new ConcurrentDictionary<string, long>());
        foreach (var e in root.Descendants())
        {
            var p = Path(root, e);
            if (map.ContainsKey(p)) { map[p]++; }
            else if (Volatile.Read(ref _pathCount) < MaxPaths && map.TryAdd(p, 1)) Interlocked.Increment(ref _pathCount);
            foreach (var a in e.Attributes())
            {
                if (a.IsNamespaceDeclaration) continue;
                var pa = p + "/@" + a.Name.LocalName;
                if (map.ContainsKey(pa)) map[pa]++;
                else if (Volatile.Read(ref _pathCount) < MaxPaths && map.TryAdd(pa, 1)) Interlocked.Increment(ref _pathCount);
            }
        }
    }

    static string Path(XElement root, XElement e)
    {
        var parts = new List<string>();
        for (var x = e; x != null && x != root; x = x.Parent) parts.Add(x.Name.LocalName);
        parts.Reverse();
        return string.Join('/', parts);
    }

    public object Snapshot(string? filter) => new
    {
        roots = _roots.OrderByDescending(kv => kv.Value).ToDictionary(kv => kv.Key, kv => kv.Value),
        pathCount = _pathCount,
        paths = _paths.ToDictionary(kv => kv.Key, kv => kv.Value
            .Where(p => filter == null || p.Key.Contains(filter, StringComparison.OrdinalIgnoreCase))
            .OrderBy(p => p.Key, StringComparer.Ordinal).ToDictionary(p => p.Key, p => p.Value)),
        samples = _samples.ToDictionary(kv => kv.Key, kv => kv.Value.ToArray()),
    };
}
