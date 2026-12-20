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

    // ── The rules. Each says what it accepts, so a wrong one is visible in the debug view. ──
    public static string? Iobt(IReadOnlyDictionary<string, string> t) => Pick(t, k => Under(k, "offblocktime", "initial"));
    public static string? Eobt(IReadOnlyDictionary<string, string> t) => Pick(t, k => Under(k, "offblocktime", "earliest"));
    public static string? Tobt(IReadOnlyDictionary<string, string> t) =>
        Pick(t, k => Under(k, "offblocktime", "target") || Has(k, "targetoffblock"));
    public static string? Aobt(IReadOnlyDictionary<string, string> t) => Pick(t, k => Under(k, "offblocktime", "actual"));
    public static string? Tmat(IReadOnlyDictionary<string, string> t) =>
        Pick(t, k => (Has(k, "movementarea") && Has(k, "target")) || Has(k, "tmat") || Has(k, "meteringtime"));
    public static string? Ttot(IReadOnlyDictionary<string, string> t) => Pick(t, k => Under(k, "runwaydeparturetime", "target"));
    public static string? Atot(IReadOnlyDictionary<string, string> t) => Pick(t, k => Under(k, "runwaydeparturetime", "actual"));
    public static string? QueueWait(IReadOnlyDictionary<string, string> d) => Pick(d, k => Has(k, "queue"));
    public static string? MeteringHold(IReadOnlyDictionary<string, string> d) =>
        Pick(d, k => Has(k, "metering") || (Has(k, "hold") && !Has(k, "queue")));
    public static string? Exot(IReadOnlyDictionary<string, string> d) =>
        Pick(d, k => Has(k, "taxiout") && Has(k, "estimated"));
}

/// <summary>A TFDM Surface Metering Program, from the TTP SMP service (User Guide 5.1.5 and 7.1).
/// The element names are read loosely for the same reason as <see cref="TfdmTtp"/>.</summary>
class TfdmSmp
{
    public string Id = "";
    public string? Status, Constraint, ConstraintType, Reason, StartTime, EndTime, FlightsAffected;
    public string? TargetQueue, TargetQueueLower, TargetQueueUpper, AvgHold, MaxHold, ExtensionProbability;
    public DateTime LastSeen;

    public bool Ended => Status is { } s &&
        (s.Contains("TERMINAT", StringComparison.OrdinalIgnoreCase) || s.Contains("REJECT", StringComparison.OrdinalIgnoreCase)
         || s.Contains("CANCEL", StringComparison.OrdinalIgnoreCase) || s.Contains("EXPIRE", StringComparison.OrdinalIgnoreCase)
         || s.Contains("COMPLETE", StringComparison.OrdinalIgnoreCase));

    public object ToJson() => new
    {
        id = Id, status = Status, constraint = Constraint, constraintType = ConstraintType, reason = Reason,
        start = StartTime, end = EndTime, flightsAffected = FlightsAffected,
        targetQueue = TargetQueue, targetQueueLower = TargetQueueLower, targetQueueUpper = TargetQueueUpper,
        avgHold = TfdmTtp.TryMinutes(AvgHold), maxHold = TfdmTtp.TryMinutes(MaxHold),
        extensionProbability = ExtensionProbability,
        ageSec = (int)(DateTime.UtcNow - LastSeen).TotalSeconds,
    };

    /// <summary>Read every program in an SMP message. A program is any element whose name says it
    /// is one; its fields are matched by name fragment and the first match inside it wins.</summary>
    public static List<TfdmSmp> Parse(XElement root, DateTime now)
    {
        var outp = new List<TfdmSmp>();
        var progs = root.DescendantsAndSelf()
            .Where(e => e.HasElements && IsProgram(e.Name.LocalName))
            // Innermost only: a wrapper named like a program (smpData) around the programs
            // themselves would otherwise read as one more copy of the first program in it.
            .Where(e => !e.Descendants().Any(d => d.HasElements && IsProgram(d.Name.LocalName)))
            .ToList();
        foreach (var p in progs)
        {
            var leaves = p.Descendants().Where(e => !e.HasElements && e.Value.Trim().Length > 0)
                .Select(e => (Name: e.Name.LocalName.ToLowerInvariant(), Path: PathOf(p, e), Value: e.Value.Trim())).ToList();
            string? F(Func<string, string, bool> rule) => leaves.FirstOrDefault(l => rule(l.Name, l.Path)).Value;
            var id = F((n, _) => n.Contains("identifier") || n == "smpid" || n.EndsWith("programid") || n == "id")
                ?? Attr(p, "identifier") ?? Attr(p, "smpId");
            if (id == null) continue;
            outp.Add(new TfdmSmp
            {
                Id = id,
                Status = F((n, _) => n.Contains("status")),
                ConstraintType = F((n, _) => n.Contains("constraint") && n.Contains("type")),
                Constraint = F((n, p2) => p2.Contains("constraint") && !n.Contains("type")),
                Reason = F((n, _) => n.Contains("reason")),
                StartTime = F((n, p2) => p2.Contains("start") && LooksTime(leaves, p2)),
                EndTime = F((n, p2) => p2.Contains("end") && !p2.Contains("extension") && LooksTime(leaves, p2)),
                FlightsAffected = F((n, _) => n.Contains("flightsaffected") || (n.Contains("number") && n.Contains("flight"))),
                TargetQueueLower = F((n, _) => n.Contains("queue") && n.Contains("lower")),
                TargetQueueUpper = F((n, _) => n.Contains("queue") && n.Contains("upper")),
                TargetQueue = F((n, _) => n.Contains("targetqueue") && !n.Contains("lower") && !n.Contains("upper")),
                AvgHold = F((n, _) => n.Contains("average") && n.Contains("hold")),
                MaxHold = F((n, _) => n.Contains("maximum") && n.Contains("hold")),
                ExtensionProbability = F((n, _) => n.Contains("extension") && n.Contains("probab")),
                LastSeen = now,
            });
        }
        return outp;
    }

    static bool LooksTime(List<(string Name, string Path, string Value)> leaves, string path)
    {
        var v = leaves.First(l => l.Path == path).Value;
        return v.Length >= 16 && char.IsDigit(v[0]);
    }

    static string? Attr(XElement e, string a) => e.Attributes().FirstOrDefault(x => x.Name.LocalName == a)?.Value;

    public static bool IsProgram(string localName)
    {
        var n = localName.ToLowerInvariant();
        return n.Contains("surfacemeteringprogram") || n == "smp" || n.EndsWith("smpdata") || n.EndsWith("smpinformation");
    }

    public static bool LooksLikeSmpMessage(XElement root) =>
        IsProgram(root.Name.LocalName) || root.Name.LocalName.Contains("Smp", StringComparison.Ordinal)
        || root.Name.LocalName.Contains("SurfaceMetering", StringComparison.OrdinalIgnoreCase)
        || root.Descendants().Take(400).Any(e => IsProgram(e.Name.LocalName));

    static string PathOf(XElement top, XElement e)
    {
        var parts = new List<string>();
        for (var x = e; x != null && x != top; x = x.Parent) parts.Add(x.Name.LocalName.ToLowerInvariant());
        parts.Reverse();
        return string.Join('/', parts);
    }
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
