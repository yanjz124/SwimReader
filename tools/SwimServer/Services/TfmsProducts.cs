using System.Collections.Concurrent;
using System.Globalization;
using System.Text.Json;
using System.Xml.Linq;

namespace SwimServer;

/// <summary>
/// Three TFMS flow information products that arrive on the queue beside the TMIs: RAPT departure
/// route timelines (<c>raptTimelineMessage</c>), airport deicing status (<c>deicingMessage</c>)
/// and the state of reroute amendments TFMS sent to ERAM (<c>eramAmendmentStatusUpdate</c>).
///
/// <para>Fields are read by local name, since the TFMData schema is not in this repo. A value whose
/// meaning is not documented to us (the deicing status number) is passed on as sent.</para>
/// </summary>
sealed class TfmsProducts
{
    /// <summary>One RAPT bin: a departure time and what a flight leaving then would meet.</summary>
    public sealed record RaptCell(int Seq, string? Time, string? Status, string? Phase, string? EchoTop);
    public sealed record RaptRoute(string Metroplex, string Route, string? ProductTime, string? Trend,
        string? Pig, List<RaptCell> Cells, List<RaptHistory> History, DateTime Seen);
    public sealed record RaptHistory(string? Time, string? Status, string? EchoTop);

    public sealed record Deicing(string Airport, string? Facility, string? Status, string? Remarks,
        DateTime? EventTime, DateTime? EntryTime, DateTime Seen);

    /// <summary>One reroute amendment for one flight, as last reported.</summary>
    public sealed record Amendment(string Acid, string? Gufi, string? TmiId, string? RequestType, string? Route,
        string? Status, string? EramStatus, string? Detail, string? Sector,
        DateTime? Time, DateTime? StatusTime, DateTime Seen)
    {
        /// <summary>Sent to ERAM and not yet acted on: the state ERAM marks with a cyan T. The
        /// feed's states (2026-12-24): PEND, APLD (applied), DROP (rejected, or the route changed),
        /// and HELD, which carries no ERAM status, so it is taken as not yet with ERAM.</summary>
        public bool Pending => string.Equals(Status, "PEND", StringComparison.OrdinalIgnoreCase);
    }

    private readonly ConcurrentDictionary<string, RaptRoute> _rapt = new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, Deicing> _deicing = new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, Amendment> _amend = new(StringComparer.OrdinalIgnoreCase);
    private volatile bool _dirty;

    /// <summary>A route not refreshed for this long is no longer a forecast (its bins reach 30
    /// minutes ahead).</summary>
    public static readonly TimeSpan RaptStale = TimeSpan.FromMinutes(30);
    /// <summary>Deicing is an event, not a heartbeat, so it is kept for a day.</summary>
    public static readonly TimeSpan DeicingKeep = TimeSpan.FromHours(24);
    public static readonly TimeSpan AmendmentKeep = TimeSpan.FromHours(8);

    // ── ingest ──────────────────────────────────────────────────────────────

    public void Ingest(XElement fiMessage, DateTime now)
    {
        foreach (var e in fiMessage.Elements())
            switch (e.Name.LocalName)
            {
                case "raptTimelineMessage": foreach (var r in ParseRapt(e, now)) _rapt[r.Metroplex + "|" + r.Route] = r; break;
                case "deicingMessage":
                    if (ParseDeicing(e, now) is { } d) { _deicing[d.Airport] = d; _dirty = true; }
                    break;
                case "eramAmendmentStatusUpdate":
                    foreach (var a in ParseAmendments(e, now)) { _amend[(a.Gufi ?? a.Acid) + "|" + a.TmiId] = a; _dirty = true; }
                    break;
            }
    }

    private static bool Is(XElement e, string name) => e.Name.LocalName.Equals(name, StringComparison.OrdinalIgnoreCase);
    private static XElement? Child(XElement p, string name) => p.Elements().FirstOrDefault(e => Is(e, name));
    private static string? Text(XElement p, string name) =>
        p.DescendantsAndSelf().FirstOrDefault(e => Is(e, name) && !e.HasElements)?.Value.Trim() is { Length: > 0 } v ? v : null;
    private static string? Own(XElement p, string name) => Child(p, name) is { HasElements: false } e && e.Value.Trim() is { Length: > 0 } v ? v : null;
    private static DateTime? Time(string? s) =>
        DateTime.TryParse(s, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var t) ? t : null;

    /// <summary>A message can hold one route or several: each element with a RouteName of its own
    /// is a route, taking the metroplex and product time from the elements around it.</summary>
    internal static List<RaptRoute> ParseRapt(XElement msg, DateTime now)
    {
        var list = new List<RaptRoute>();
        foreach (var r in msg.DescendantsAndSelf().Where(e => Own(e, "RouteName") is not null))
        {
            string? Up(string n) => r.AncestorsAndSelf().Select(a => Own(a, n)).FirstOrDefault(v => v is not null);
            var cells = r.Descendants().Where(e => Is(e, "RAPTBlockageData"))
                .Select((e, i) => new RaptCell(int.TryParse(Own(e, "SequenceNumber"), out var n) ? n : i,
                    Own(e, "DepartureTime"), Own(e, "BlockageStatus"), Own(e, "BlockagePhase"), Own(e, "EchoTop")))
                .OrderBy(c => c.Seq).ToList();
            var hist = r.Descendants().Where(e => Is(e, "HistoricalRouteTrend"))
                .Select(e => new RaptHistory(Own(e, "Time"), Own(e, "StatusTrend"), Own(e, "EchoTopTrend"))).ToList();
            list.Add(new RaptRoute(Up("Metroplex") ?? "", Own(r, "RouteName")!, Up("CIWSProductTime"),
                Own(r, "RouteTrend"), Own(r, "PIGTimer"), cells, hist, now));
        }
        return list;
    }

    internal static Deicing? ParseDeicing(XElement e, DateTime now) =>
        Text(e, "airport") is not { } apt ? null
            : new Deicing(apt.ToUpperInvariant(), Text(e, "facility"), Text(e, "status"), Text(e, "remarks"),
                Time(Text(e, "eventTime")), Time(Text(e, "entryTime")), now);

    internal static List<Amendment> ParseAmendments(XElement msg, DateTime now)
    {
        // rrAmendment names the flight; each flightAmendmentStatus in it is one TMI's amendment.
        // msgId is not a key: two flights in one minute carried the same one.
        var list = new List<Amendment>();
        foreach (var rr in msg.DescendantsAndSelf().Where(e => Is(e, "rrAmendment")))
        {
            if (Own(rr, "acid") is not { } acid) continue;
            foreach (var a in rr.Elements().Where(e => Is(e, "flightAmendmentStatus")))
            {
                var tmi = Own(a, "tmiId") is { } id ? id + Own(a, "tmiIdSuffix") : null;
                var detail = string.Join(' ', new[] { Own(a, "detailOne"), Own(a, "detailTwo") }.Where(x => x is not null));
                list.Add(new Amendment(acid.ToUpperInvariant(), Own(rr, "gufi"), tmi, Own(rr, "amendmentRequestType"),
                    Own(a, "routeAmendment"), Own(a, "amendmentStatus"), Own(a, "eramStatus"),
                    detail.Length > 0 ? detail : null,
                    Own(rr, "controllingSector") ?? Own(a, "finalControllingSectorInCenter"),
                    Time(Own(a, "amendmentTime")), Epoch(Own(a, "amendmentStatusUpdTime")), now));
            }
        }
        return list;

        static DateTime? Epoch(string? s) => long.TryParse(s, out var ms) && ms > 0
            ? DateTimeOffset.FromUnixTimeMilliseconds(ms).UtcDateTime : Time(s);
    }

    // ── queries ─────────────────────────────────────────────────────────────

    public List<RaptRoute> Rapt(DateTime now) => _rapt.Values.Where(r => now - r.Seen < RaptStale)
        .OrderBy(r => r.Metroplex, StringComparer.Ordinal).ThenBy(r => r.Route, StringComparer.Ordinal).ToList();

    public List<Deicing> AllDeicing(DateTime now) => _deicing.Values.Where(d => now - d.Seen < DeicingKeep)
        .OrderByDescending(d => d.EntryTime ?? d.Seen).ToList();

    /// <summary>By FAA or ICAO id: the feed names airports in either form.</summary>
    public Deicing? DeicingAt(string apt, DateTime now) =>
        AllDeicing(now).FirstOrDefault(d => NasRoutes.Lid(d.Airport) == NasRoutes.Lid(apt));

    /// <summary>Newest amendment for a flight, by GUFI or else by callsign. By callsign, a route that
    /// starts at another airport is another leg and does not match.</summary>
    public Amendment? AmendmentFor(string? gufi, string? callsign, string? origin, DateTime now)
    {
        if (_amend.IsEmpty) return null;
        Amendment? best = null;
        foreach (var a in _amend.Values)
        {
            if (now - a.Seen > AmendmentKeep) continue;
            var same = !string.IsNullOrEmpty(gufi) && string.Equals(a.Gufi, gufi, StringComparison.OrdinalIgnoreCase)
                || string.Equals(a.Acid, callsign, StringComparison.OrdinalIgnoreCase) && !OtherOrigin(a.Route, origin);
            if (same && (best is null || (a.StatusTime ?? a.Seen) > (best.StatusTime ?? best.Seen))) best = a;
        }
        return best;
    }

    static bool OtherOrigin(string? route, string? origin)
    {
        var first = route?.Split('.', 2)[0];
        return first is { Length: 4 } && first[0] == 'K' && !string.IsNullOrEmpty(origin) && NasRoutes.Lid(first) != NasRoutes.Lid(origin);
    }

    public List<Amendment> Amendments(DateTime now) => _amend.Values.Where(a => now - a.Seen < AmendmentKeep)
        .OrderByDescending(a => a.StatusTime ?? a.Seen).ToList();

    // ── housekeeping ────────────────────────────────────────────────────────

    public void Purge(DateTime now)
    {
        foreach (var (k, r) in _rapt) if (now - r.Seen > RaptStale) _rapt.TryRemove(k, out _);
        foreach (var (k, d) in _deicing) if (now - d.Seen > DeicingKeep) _deicing.TryRemove(k, out _);
        foreach (var (k, a) in _amend) if (now - a.Seen > AmendmentKeep) _amend.TryRemove(k, out _);
    }

    private sealed class Persisted
    {
        public List<Deicing> Deicing { get; set; } = new();
        public List<Amendment> Amendments { get; set; } = new();
    }
    private const string FileName = "tfms-products.json";

    /// <summary>Deicing and amendments are sent once each, so a restart would lose them.</summary>
    public void SaveIfDirty(string dir)
    {
        if (!_dirty) return;
        _dirty = false;
        try
        {
            Directory.CreateDirectory(dir);
            var path = Path.Combine(dir, FileName);
            File.WriteAllText(path + ".tmp", JsonSerializer.Serialize(new Persisted { Deicing = _deicing.Values.ToList(), Amendments = _amend.Values.ToList() }));
            File.Move(path + ".tmp", path, overwrite: true);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            _dirty = true;
            Console.Error.WriteLine($"[TFMS] products save failed: {ex.Message}");
        }
    }

    public void Load(string dir, DateTime now)
    {
        try
        {
            var path = Path.Combine(dir, FileName);
            if (!File.Exists(path)) return;
            var p = JsonSerializer.Deserialize<Persisted>(File.ReadAllText(path));
            foreach (var d in p?.Deicing ?? new()) _deicing.TryAdd(d.Airport, d);
            foreach (var a in p?.Amendments ?? new()) _amend.TryAdd((a.Gufi ?? a.Acid) + "|" + a.TmiId, a);
            Purge(now);
        }
        catch (Exception ex) when (ex is IOException or JsonException) { Console.Error.WriteLine($"[TFMS] products load failed: {ex.Message}"); }
    }
}
