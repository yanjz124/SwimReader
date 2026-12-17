using System.Collections.Concurrent;
using System.Xml.Linq;

namespace SwimServer;

/// <summary>
/// Runway visual range from STDDS APDS (<c>RVRDataUpdateMessage</c>).
///
/// One message covers one airport and lists one <c>runwayData</c> per runway that has RVR
/// sensors: touchdown, midpoint and rollout visual range, each with a trend (<c>+</c>/<c>-</c>),
/// plus the edge and centerline light settings. A blank field is sent as spaces, which means
/// that sensor does not exist or is not reporting, not zero.
///
/// The value is in hundreds of feet (<c>60</c> = 6,000 ft, the top of the scale). The message
/// does not say so; it was confirmed against METAR RVR groups on 2026-12-17 (KFLL 10L 2400 vs
/// <c>R10L/1200V2000FT</c>, KSMF 17R 1000 vs <c>R17R/0800FT</c>, KFAT 29R 6000 vs
/// <c>R29R/P6000FT</c>). <see cref="RawValues"/> keeps the distribution of raw values seen.
///
/// Live state rebuilt from the feed, like every other bridge. Nothing is persisted.
/// </summary>
class ApdsRvr
{
    /// <summary>A reading older than this is reported but marked stale.</summary>
    public const int StaleSec = 15 * 60;
    /// <summary>A runway not reported for this long is dropped.</summary>
    public const int PurgeSec = 2 * 60 * 60;

    /// <summary><c>Code</c> is a non-numeric value as sent (live: <c>FF</c>, on a few
    /// runways), kept rather than read as "no sensor" because what it means is not documented
    /// here; the board shows it as-is.</summary>
    public sealed record Sensor(int? Ft, string? Trend, string? Code = null);

    public sealed record Runway(string Id, Sensor Touchdown, Sensor Midpoint, Sensor Rollout,
        int? EdgeLights, int? CenterlineLights, DateTime At);

    // airport (ICAO, as sent) → runway id → latest reading
    private readonly ConcurrentDictionary<string, ConcurrentDictionary<string, Runway>> _state =
        new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, long> _raw = new();
    private long _messages, _rejected;

    public long Messages => Interlocked.Read(ref _messages);

    /// <summary>Raw RVR field values seen, value → count. For checking the units.</summary>
    public IReadOnlyDictionary<string, long> RawValues => _raw;

    public void Process(string body, DateTime? now = null)
    {
        var at = now ?? DateTime.UtcNow;
        XElement root;
        try { root = XElement.Parse(body); }
        catch { Interlocked.Increment(ref _rejected); return; }
        if (root.Name.LocalName != "RVRDataUpdateMessage") return;

        var apt = Child(root, "airport")?.Trim().ToUpperInvariant();
        if (string.IsNullOrEmpty(apt)) { Interlocked.Increment(ref _rejected); return; }
        Interlocked.Increment(ref _messages);

        var rwys = _state.GetOrAdd(apt, _ => new(StringComparer.OrdinalIgnoreCase));
        foreach (var rd in root.Elements().Where(e => e.Name.LocalName == "runwayData"))
        {
            var idEl = rd.Elements().FirstOrDefault(e => e.Name.LocalName == "runwayID");
            var id = RunwayKey(Child(idEl, "numericRunwayID"), Child(idEl, "runwaySubID"));
            if (id is null) continue;
            rwys[id] = new Runway(id,
                ReadSensor(rd, "touchdown"), ReadSensor(rd, "midpoint"), ReadSensor(rd, "rollout"),
                Int(Child(rd, "runwayEdgeLightSetting")), Int(Child(rd, "runwayCenterLineLightSetting")),
                at);
        }
    }

    Sensor ReadSensor(XElement rd, string name)
    {
        var raw = Child(rd, name + "VisualRange");
        var t = raw?.Trim();
        if (!string.IsNullOrEmpty(t)) _raw.AddOrUpdate(t, 1, (_, v) => v + 1);
        int? ft = int.TryParse(t, out var h) && h >= 0 ? h * 100 : null;
        var trend = Child(rd, name + "Trend")?.Trim();
        return new Sensor(ft, trend is "+" or "-" ? trend : null,
            ft is null && !string.IsNullOrEmpty(t) ? t : null);
    }

    /// <summary>Runway id as NASR writes the end: no leading zero on the number, then the
    /// L/C/R letter. APDS sends <c>04</c> and a blank sub id; NASR has <c>4</c>, <c>04</c> or
    /// <c>04L</c> depending on the airport, so both sides go through this.</summary>
    public static string? RunwayKey(string? number, string? sub = null)
    {
        var n = (number ?? "").Trim().ToUpperInvariant();
        var s = (sub ?? "").Trim().ToUpperInvariant();
        if (n.Length == 0) return null;
        // NASR ends can arrive as one string ("04L"); split a trailing letter off.
        if (s.Length == 0 && n.Length > 1 && char.IsLetter(n[^1]) && char.IsDigit(n[^2]))
        {
            s = n[^1..];
            n = n[..^1];
        }
        n = n.TrimStart('0');
        if (n.Length == 0) n = "0";
        return n + s;
    }

    /// <summary>Readings for one airport, accepting the FAA LID or the ICAO id.</summary>
    public IReadOnlyList<Runway> ForAirport(string id, DateTime? now = null)
    {
        var t = now ?? DateTime.UtcNow;
        id = (id ?? "").Trim().ToUpperInvariant();
        if (!_state.TryGetValue(id, out var rwys) && !(id.Length == 3 && _state.TryGetValue("K" + id, out rwys)))
            return Array.Empty<Runway>();
        return rwys.Values.Where(r => (t - r.At).TotalSeconds < PurgeSec)
            .OrderBy(r => r.Id, StringComparer.Ordinal).ToList();
    }

    public IEnumerable<string> Airports => _state.Keys;

    public void Purge(DateTime? now = null)
    {
        var t = now ?? DateTime.UtcNow;
        foreach (var (apt, rwys) in _state)
        {
            foreach (var (id, r) in rwys)
                if ((t - r.At).TotalSeconds >= PurgeSec) rwys.TryRemove(id, out _);
            if (rwys.IsEmpty) _state.TryRemove(apt, out _);
        }
    }

    public static object ToJson(Runway r, DateTime now) => new
    {
        runway = r.Id,
        touchdownFt = r.Touchdown.Ft, touchdownTrend = r.Touchdown.Trend, touchdownCode = r.Touchdown.Code,
        midpointFt = r.Midpoint.Ft, midpointTrend = r.Midpoint.Trend, midpointCode = r.Midpoint.Code,
        rolloutFt = r.Rollout.Ft, rolloutTrend = r.Rollout.Trend, rolloutCode = r.Rollout.Code,
        edgeLights = r.EdgeLights,
        centerlineLights = r.CenterlineLights,
        ageSec = (int)(now - r.At).TotalSeconds,
        stale = (now - r.At).TotalSeconds >= StaleSec,
    };

    public object Summary(DateTime? now = null)
    {
        var t = now ?? DateTime.UtcNow;
        return new
        {
            messages = Messages,
            rejected = Interlocked.Read(ref _rejected),
            airports = _state.Keys.OrderBy(k => k, StringComparer.Ordinal).Select(a => new
            {
                airport = a,
                runways = ForAirport(a, t).Select(r => ToJson(r, t)),
            }),
            rawValues = _raw.OrderByDescending(kv => kv.Value).Take(40)
                .ToDictionary(kv => kv.Key, kv => kv.Value),
        };
    }

    static string? Child(XElement? e, string local) =>
        e?.Elements().FirstOrDefault(x => x.Name.LocalName == local)?.Value;

    static int? Int(string? s) => int.TryParse(s?.Trim(), out var v) ? v : null;
}
