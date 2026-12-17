using System.Collections.Concurrent;
using System.Xml.Linq;

namespace SwimServer;

/// <summary>
/// The FAA's own view of whether each STDDS site is connected, from the ISMC
/// <c>*ServiceStatus</c> messages.
///
/// One root per service — <c>TerminalAutomationInformationServiceStatus</c> (TAIS: one
/// <c>starsLink</c> per STARS facility), <c>SurfaceMovementEventServiceStatus</c> (SMES:
/// <c>asdexLink</c> per airport), <c>AirportDataServiceStatus</c> (APDS: <c>rvrLink</c>),
/// <c>TowerDepartureEventServiceStatus</c> (TDES: <c>tdlsLink</c> and <c>efstsLink</c>). Each
/// carries a service status and some of that service's links, each link with a status, a mode
/// and (usually) an A and a B connection. <b>A message lists only a subset of the links</b>
/// (live: one SMES message names only KSTL), so links are merged by name and kept by when they
/// were last reported.
///
/// What this is for: telling "the FAA is not publishing this site" apart from "our side is
/// broken". A TAIS facility with no tracks and a link reading <c>Normal/Online</c> is a quiet
/// facility; the same facility with a link reading anything else is an outage upstream.
///
/// <c>AssetMessage</c> (a heartbeat) and <c>STDDSStatus</c> (versions and rate meters) are not
/// modeled. Live state rebuilt from the feed; nothing is persisted.
/// </summary>
class StddsStatus
{
    /// <summary>A link not reported for this long is shown as stale, not as down.</summary>
    public const int StaleSec = 15 * 60;
    public const int PurgeSec = 6 * 60 * 60;

    public sealed record Connection(string Name, string? Status, string? State, string? Mode);

    public sealed class Link
    {
        public required string Service { get; init; }
        public required string Name { get; init; }
        public required string Kind { get; init; }
        public string? Status { get; set; }
        public string? Mode { get; set; }
        public List<Connection> Connections { get; set; } = new();
        public DateTime LastSeen { get; set; }
        /// <summary>When status or mode last changed (first sighting counts).</summary>
        public DateTime Since { get; set; }

        /// <summary>The site id the rest of the app uses: <c>PCT_STARS</c> → <c>PCT</c>,
        /// <c>KSTL_ASDE-X</c> → <c>KSTL</c>.</summary>
        public string Site => Name.Split('_')[0].ToUpperInvariant();

        /// <summary>Not Normal/Online, or a connection not Normal. A B connection on
        /// Standby is the normal shape of a redundant pair and is not a fault.</summary>
        public bool Degraded =>
            !string.Equals(Status, "Normal", StringComparison.OrdinalIgnoreCase)
            || !string.Equals(Mode, "Online", StringComparison.OrdinalIgnoreCase)
            || Connections.Any(c => c.Status is not null
                && !string.Equals(c.Status, "Normal", StringComparison.OrdinalIgnoreCase));
    }

    public sealed record Service(string Name, string? Status, DateTime At);

    static readonly Dictionary<string, string> ServiceByRoot = new(StringComparer.Ordinal)
    {
        ["TerminalAutomationInformationServiceStatus"] = "TAIS",
        ["SurfaceMovementEventServiceStatus"] = "SMES",
        ["AirportDataServiceStatus"] = "APDS",
        ["TowerDepartureEventServiceStatus"] = "TDES",
    };

    private readonly ConcurrentDictionary<string, Service> _services = new();
    // "SERVICE/LINKNAME" → link
    private readonly ConcurrentDictionary<string, Link> _links = new(StringComparer.OrdinalIgnoreCase);
    private readonly object _gate = new();
    private long _messages;

    public long Messages => Interlocked.Read(ref _messages);

    public void Process(string body, DateTime? now = null)
    {
        var at = now ?? DateTime.UtcNow;
        XElement root;
        try { root = XElement.Parse(body); }
        catch { return; }
        if (!ServiceByRoot.TryGetValue(root.Name.LocalName, out var svc)) return;
        Interlocked.Increment(ref _messages);

        _services[svc] = new Service(svc, Child(root, "serviceStatus")?.Trim(), at);

        // <starsLinks><starsLink>…, <tdlsLinks>, <efstsLinks/>: any "*Links" container.
        foreach (var group in root.Elements().Where(e => e.Name.LocalName.EndsWith("Links", StringComparison.Ordinal)))
            foreach (var le in group.Elements())
            {
                var name = Child(le, "name")?.Trim();
                if (string.IsNullOrEmpty(name)) continue;
                var kind = le.Name.LocalName.EndsWith("Link", StringComparison.Ordinal)
                    ? le.Name.LocalName[..^4] : le.Name.LocalName;
                var status = Child(le, "linkStatus")?.Trim();
                var mode = Child(le, "linkMode")?.Trim();
                var conns = le.Elements().Where(e => e.Name.LocalName == "connections")
                    .SelectMany(c => c.Elements())
                    .Select(c => new Connection(
                        Child(c, "name")?.Trim() ?? "",
                        Child(c, "connectionStatus")?.Trim(),
                        Child(c, "connectionState")?.Trim(),
                        Child(c, "connectionMode")?.Trim()))
                    .ToList();

                lock (_gate)
                {
                    var key = svc + "/" + name;
                    if (!_links.TryGetValue(key, out var l))
                    {
                        l = new Link { Service = svc, Name = name, Kind = kind, Since = at };
                        _links[key] = l;
                    }
                    else if (!string.Equals(l.Status, status, StringComparison.OrdinalIgnoreCase)
                          || !string.Equals(l.Mode, mode, StringComparison.OrdinalIgnoreCase))
                        l.Since = at;
                    l.Status = status;
                    l.Mode = mode;
                    l.Connections = conns;
                    l.LastSeen = at;
                }
            }
    }

    public IReadOnlyList<Link> Links(DateTime? now = null)
    {
        var t = now ?? DateTime.UtcNow;
        lock (_gate)
            return _links.Values.Where(l => (t - l.LastSeen).TotalSeconds < PurgeSec)
                .OrderBy(l => l.Service, StringComparer.Ordinal)
                .ThenBy(l => l.Name, StringComparer.Ordinal).ToList();
    }

    /// <summary>The worst state of a site's links for one service, or null when the FAA has
    /// not reported that site: <c>down</c>, <c>stale</c> or <c>ok</c>.</summary>
    public string? SiteState(string service, string site, DateTime? now = null)
    {
        var t = now ?? DateTime.UtcNow;
        site = (site ?? "").Trim().ToUpperInvariant();
        var mine = Links(t).Where(l => l.Service == service
            && (l.Site == site || (site.Length == 3 && l.Site == "K" + site))).ToList();
        return mine.Count == 0 ? null : SiteStateOf(mine, t);
    }

    public void Purge(DateTime? now = null)
    {
        var t = now ?? DateTime.UtcNow;
        lock (_gate)
            foreach (var (k, l) in _links)
                if ((t - l.LastSeen).TotalSeconds >= PurgeSec) _links.TryRemove(k, out _);
    }

    public object ToJson(DateTime? now = null)
    {
        var t = now ?? DateTime.UtcNow;
        var links = Links(t);
        object Row(Link l) => new
        {
            service = l.Service,
            kind = l.Kind,
            name = l.Name,
            site = l.Site,
            status = l.Status,
            mode = l.Mode,
            degraded = l.Degraded,
            stale = (t - l.LastSeen).TotalSeconds >= StaleSec,
            ageSec = (int)(t - l.LastSeen).TotalSeconds,
            sinceSec = (int)(t - l.Since).TotalSeconds,
            connections = l.Connections.Select(c => new { name = c.Name, status = c.Status, state = c.State, mode = c.Mode }),
        };
        return new
        {
            messages = Messages,
            services = _services.Values.OrderBy(s => s.Name, StringComparer.Ordinal).Select(s => new
            {
                service = s.Name,
                status = s.Status,
                ageSec = (int)(t - s.At).TotalSeconds,
                links = links.Count(l => l.Service == s.Name),
                degraded = links.Count(l => l.Service == s.Name && l.Degraded
                    && (t - l.LastSeen).TotalSeconds < StaleSec),
            }),
            // What is wrong right now, first, so a reader does not have to filter 200 rows.
            problems = links.Where(l => l.Degraded && (t - l.LastSeen).TotalSeconds < StaleSec).Select(Row),
            // Compact per-site state for directory badges: service → site → ok|down|stale.
            sites = links.GroupBy(l => l.Service).ToDictionary(g => g.Key,
                g => g.GroupBy(l => l.Site).ToDictionary(s => s.Key,
                    s => SiteStateOf(s, t))),
            links = links.Select(Row),
        };
    }

    static string SiteStateOf(IEnumerable<Link> links, DateTime t)
    {
        var fresh = links.Where(l => (t - l.LastSeen).TotalSeconds < StaleSec).ToList();
        if (fresh.Count == 0) return "stale";
        return fresh.Any(l => l.Degraded) ? "down" : "ok";
    }

    static string? Child(XElement? e, string local) =>
        e?.Elements().FirstOrDefault(x => x.Name.LocalName == local)?.Value;
}
