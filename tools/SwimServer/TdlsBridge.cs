using System.Collections.Concurrent;
using System.Globalization;
using System.Net.WebSockets;
using System.Text.Json;
using System.Xml.Linq;
using SwimServer;

/// <summary>
/// Manages TDES (Tower Departure Event Service) data: CPDLC clearances and departure events.
///
/// Receives forwarded TDES messages from AsdexBridge (shared STDDS Solace session),
/// maintains per-airport, per-aircraft message history, and broadcasts new messages
/// to /tdls/ws/{airport} WebSocket clients.
///
/// Three TDES root element types:
///   TDLSCSPMessage            — CPDLC clearance datalink (PDC/DCL)
///   TowerDepartureEventMessage — gate, taxi, takeoff event times
///   DATISData                  — D-ATIS, handed to <see cref="Datis"/> (airport-level)
/// </summary>
class TdlsBridge
{
    private readonly JsonSerializerOptions _jsonOpts;

    // airport → aircraftId → aircraft with message history
    private readonly ConcurrentDictionary<string, ConcurrentDictionary<string, TdlsAircraft>> _state = new();
    // airport → clientId → WebSocket client
    private readonly ConcurrentDictionary<string, ConcurrentDictionary<string, WsClient>> _clients = new();
    // airport → list of new messages since last FlushDirty()
    private readonly ConcurrentDictionary<string, ConcurrentBag<TdlsMessage>> _pending = new();

    /// <summary>If set, every incoming message is appended to a daily JSONL file under this dir.</summary>
    public string? HistoryDir { get; set; }

    /// <summary>Where <c>DATISData</c> goes. Null = ignored, as before.</summary>
    public DatisStore? Datis { get; set; }

    public TdlsBridge(JsonSerializerOptions jsonOpts) => _jsonOpts = jsonOpts;

    // ── Message processing ─────────────────────────────────────────────────────

    /// <summary>Called by AsdexBridge for non-SMES messages.</summary>
    public void ProcessMessage(string topic, string body) => Prepare(topic, body)?.Invoke();

    /// <summary>Parses outside the TDES gate; returns the state update to run under it.</summary>
    public Action? Prepare(string topic, string body)
    {
        if (!topic.StartsWith("TDES/", StringComparison.OrdinalIgnoreCase)) return null;
        var root = AsdexBridge.ParseXml(body, "TDLS")?.Root;
        if (root is null) return null;
        return () => Apply(root, topic);
    }

    private void Apply(XElement root, string topic)
    {
        try
        {
            var rootName = root.Name.LocalName;
            switch (rootName)
            {
                case "TDLSCSPMessage":
                    ProcessCpdlc(root);
                    break;
                case "TowerDepartureEventMessage":
                    ProcessDeparture(root);
                    break;
                case "DATISData":
                    Datis?.Process(root, topic);
                    break;
            }
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine($"[TDLS] {ex.GetType().Name}: {ex.Message}");
        }
    }

    private void ProcessCpdlc(XElement root)
    {
        var airport = El(root, "airportID");
        var aircraftId = El(root, "aircraftID");
        if (airport is null || aircraftId is null) return;

        var enhanced = root.Elements().FirstOrDefault(e => e.Name.LocalName == "enhancedData");

        var msg = new TdlsMessage
        {
            Type = "CPDLC",
            Time = ParseTdlsTime(El(root, "time")) ?? DateTime.UtcNow,
            Airport = airport,
            AircraftId = aircraftId,
            BeaconCode = El(root, "beaconCode"),
            AircraftType = El(root, "aircraftType"),
            ComputerId = El(root, "computerID"),
            DataHeader = El(root, "dataHeader"),
            DataBody = El(root, "dataBody"),
            Destination = El(enhanced, "destinationAirport"),
            EramGufi = El(enhanced, "eramGufi"),
            SfdpsGufi = El(enhanced, "sfdpsGufi"),
        };

        AddMessage(airport, aircraftId, msg);
        Console.WriteLine($"[TDLS] CPDLC {airport} {aircraftId} → {msg.Destination}");
    }

    private void ProcessDeparture(XElement root)
    {
        var airport = El(root, "departureAirport");
        var aircraftId = El(root, "aircraftID");
        if (airport is null || aircraftId is null) return;

        var enhanced = root.Elements().FirstOrDefault(e => e.Name.LocalName == "enhancedData");

        // Parse takeoff runway: <takeoffRunway><numericRunwayID>09</numericRunwayID><runwaySubID>R</runwaySubID></takeoffRunway>
        var rwyEl = root.Elements().FirstOrDefault(e => e.Name.LocalName == "takeoffRunway");
        string? runway = null;
        if (rwyEl is not null)
        {
            var num = El(rwyEl, "numericRunwayID");
            var sub = El(rwyEl, "runwaySubID");
            runway = num + sub;
        }

        var msg = new TdlsMessage
        {
            Type = "DEPART",
            Time = ParseIsoTime(El(root, "eventTime")) ?? DateTime.UtcNow,
            Airport = airport,
            AircraftId = aircraftId,
            BeaconCode = El(root, "beaconCode"),
            AircraftType = El(root, "aircraftType"),
            ComputerId = El(root, "computerID"),
            Destination = El(enhanced, "destinationAirport"),
            EramGufi = El(enhanced, "eramGufi"),
            SfdpsGufi = El(enhanced, "sfdpsGufi"),
            Gate = El(root, "parkingGate"),
            TakeoffRunway = runway,
            ClearanceTime = ParseIsoTime(El(root, "clearanceDeliveryTime")),
            TaxiTime = ParseIsoTime(El(root, "taxiStartTime")),
            TakeoffTime = ParseIsoTime(El(root, "takeoffTime")),
        };

        AddMessage(airport, aircraftId, msg);
        Console.WriteLine($"[TDLS] DEPART {airport} {aircraftId} Gate:{msg.Gate} Rwy:{runway}");
    }

    private void AddMessage(string airport, string aircraftId, TdlsMessage msg)
    {
        var airportAircraft = _state.GetOrAdd(airport,
            _ => new ConcurrentDictionary<string, TdlsAircraft>());
        var aircraft = airportAircraft.GetOrAdd(aircraftId,
            id => new TdlsAircraft { Airport = airport, AircraftId = id });

        lock (aircraft.Messages)
        {
            // Deduplication: check if an identical message already exists (same time + type + body)
            var isDuplicate = aircraft.Messages.Any(m =>
                m.Time == msg.Time &&
                m.Type == msg.Type &&
                m.DataBody == msg.DataBody &&
                m.Gate == msg.Gate &&
                m.TakeoffRunway == msg.TakeoffRunway);

            if (isDuplicate)
            {
                Console.WriteLine($"[TDLS] Duplicate message skipped: {airport} {aircraftId} {msg.Type}");
                return;
            }

            aircraft.Messages.Add(msg);
        }
        aircraft.LastSeen = DateTime.UtcNow;

        // Merge metadata from latest message
        if (msg.AircraftType is not null) aircraft.AircraftType = msg.AircraftType;
        if (msg.Destination is not null) aircraft.Destination = msg.Destination;
        if (msg.BeaconCode is not null) aircraft.BeaconCode = msg.BeaconCode;

        _pending.GetOrAdd(airport, _ => new ConcurrentBag<TdlsMessage>()).Add(msg);

        // Persist to disk for historical search (PersistenceBudget enforces global cap)
        if (HistoryDir is not null) TdlsHistoryService.Append(msg, HistoryDir);
    }

    /// <summary>Refill the live state from tdls-history after a restart, so LIVE shows the last
    /// <see cref="LiveWindow"/> instead of starting empty on every deploy. Nothing is re-appended to
    /// history or broadcast. LADD-masked lines are skipped (they'd merge under one "LADD" id).</summary>
    public int LoadRecent()
    {
        if (HistoryDir is null || !Directory.Exists(HistoryDir)) return 0;
        var cutoff = DateTime.UtcNow - LiveWindow;
        int n = 0;
        foreach (var day in new[] { cutoff.Date, DateTime.UtcNow.Date }.Distinct())
        {
            var path = Path.Combine(HistoryDir, day.ToString("yyyy-MM-dd") + ".jsonl");
            if (!File.Exists(path)) continue;
            using var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
            using var sr = new StreamReader(fs);
            string? line;
            while ((line = sr.ReadLine()) != null)
            {
                try
                {
                    using var doc = System.Text.Json.JsonDocument.Parse(line);
                    var r = doc.RootElement;
                    string? S(string k) => r.TryGetProperty(k, out var p) && p.ValueKind == System.Text.Json.JsonValueKind.String ? p.GetString() : null;
                    var time = ParseIsoTime(S("time"));
                    var airport = S("airport"); var id = S("aircraftId");
                    if (time is null || time < cutoff || airport is null || id is null || id == LaddService.Label) continue;
                    var msg = new TdlsMessage
                    {
                        Type = S("type") ?? "", Time = time.Value, Airport = airport, AircraftId = id,
                        BeaconCode = S("beaconCode"), AircraftType = S("acType"), ComputerId = S("cid"),
                        Destination = S("destination"), DataHeader = S("dataHeader"), DataBody = S("dataBody"),
                        Gate = S("gate"), TakeoffRunway = S("runway"), EramGufi = S("eramGufi"),
                        ClearanceTime = ParseIsoTime(S("clearanceTime")), TaxiTime = ParseIsoTime(S("taxiTime")),
                        TakeoffTime = ParseIsoTime(S("takeoffTime")),
                    };
                    var ac = _state.GetOrAdd(airport, _ => new ConcurrentDictionary<string, TdlsAircraft>())
                        .GetOrAdd(id, x => new TdlsAircraft { Airport = airport, AircraftId = x });
                    lock (ac.Messages) ac.Messages.Add(msg);
                    ac.LastSeen = msg.Time;
                    if (msg.AircraftType is not null) ac.AircraftType = msg.AircraftType;
                    if (msg.Destination is not null) ac.Destination = msg.Destination;
                    if (msg.BeaconCode is not null) ac.BeaconCode = msg.BeaconCode;
                    n++;
                }
                catch { /* torn line */ }
            }
        }
        Console.WriteLine($"[TDLS] Restored {n} messages from the last {LiveWindow.TotalHours:0} h of history");
        return n;
    }

    // ── XML helpers ────────────────────────────────────────────────────────────

    private static string? El(XElement? parent, string localName) =>
        parent?.Elements().FirstOrDefault(e => e.Name.LocalName == localName)?.Value;

    /// <summary>Parse TDLSCSP time format: MMddyyyyHHmmss (e.g., "02202026024831")</summary>
    private static DateTime? ParseTdlsTime(string? s) =>
        s is not null && DateTime.TryParseExact(s, "MMddyyyyHHmmss",
            CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out var dt)
            ? dt : null;

    /// <summary>Parse ISO 8601 time (e.g., "2026-02-20T02:48:30.308Z")</summary>
    private static DateTime? ParseIsoTime(string? s) =>
        s is not null && DateTime.TryParse(s, CultureInfo.InvariantCulture,
            DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out var dt)
            ? dt : null;

    // ── Timer callbacks ────────────────────────────────────────────────────────

    /// <summary>Called every 1s. Sends new messages to WebSocket clients.</summary>
    public void FlushDirty()
    {
        if (_pending.IsEmpty || _clients.IsEmpty) return;

        foreach (var airport in _pending.Keys.ToArray())
        {
            if (!_pending.TryRemove(airport, out var bag)) continue;
            if (!_clients.TryGetValue(airport, out var airportClients) || airportClients.IsEmpty) continue;

            var messages = bag.ToArray();
            // Signed-in clients get real identities + CPDLC text; everyone else the masked view.
            byte[]? maskedJson = null, revealJson = null;
            foreach (var (_, client) in airportClients)
            {
                if (client.Ws.State != WebSocketState.Open) continue;
                byte[] json;
                if (client.Reveal)
                    json = revealJson ??= JsonSerializer.SerializeToUtf8Bytes(
                        new WsMsg("new", messages.Select(m => m.ToJson(true)).ToArray()), _jsonOpts);
                else
                    json = maskedJson ??= JsonSerializer.SerializeToUtf8Bytes(
                        new WsMsg("new", messages.Select(m => m.ToJson(false)).ToArray()), _jsonOpts);
                client.Enqueue(json);
            }
        }
    }

    /// <summary>How long the LIVE view keeps an aircraft after its last message. Everything older is on
    /// disk (tdls-history) and shown by the pages' HISTORY mode, so live stays small: every airport
    /// snapshot sends all of it. 12 h still covers a long-haul flight on the Track page.</summary>
    public static readonly TimeSpan LiveWindow = TimeSpan.FromHours(12);

    /// <summary>Called every 60s. Drops aircraft idle longer than <see cref="LiveWindow"/>.</summary>
    public void PurgeStale()
    {
        var cutoff = DateTime.UtcNow - LiveWindow;
        foreach (var (airport, tracks) in _state)
        {
            foreach (var (id, ac) in tracks)
            {
                if (ac.LastSeen < cutoff)
                    tracks.TryRemove(id, out _);
            }
            if (tracks.IsEmpty)
                _state.TryRemove(airport, out _);
        }
    }

    // ── WebSocket client management ────────────────────────────────────────────

    /// <summary>Live WebSocket viewers across every airport (the home page's server card sums
    /// these with the other feeds — see SystemStats.Snapshot).</summary>
    public int ClientCount
    {
        get { var n = 0; foreach (var g in _clients.Values) n += g.Count; return n; }
    }

    public string AddClient(string airport, WsClient client)
    {
        var clientId = Guid.NewGuid().ToString("N");
        _clients.GetOrAdd(airport, _ => new ConcurrentDictionary<string, WsClient>())[clientId] = client;

        // Send full snapshot
        var data = GetAirport(airport, client.Reveal);
        var json = JsonSerializer.SerializeToUtf8Bytes(new WsMsg("snapshot", data), _jsonOpts);
        client.Enqueue(json);

        return clientId;
    }

    public void RemoveClient(string airport, string clientId)
    {
        if (!_clients.TryGetValue(airport, out var ac)) return;
        ac.TryRemove(clientId, out _);
        if (ac.IsEmpty) _clients.TryRemove(airport, out _);
    }

    // ── Cross-reference lookup ──────────────────────────────────────────────────

    /// <summary>Lookup TDLS data for an aircraft by airport + callsign (for ASDE-X enrichment).</summary>
    public (string? destination, string? gate, string? runway)? FindAircraft(string airport, string callsign)
    {
        if (!_state.TryGetValue(airport, out var aircraft)) return null;
        // Try exact match first, then case-insensitive
        if (!aircraft.TryGetValue(callsign, out var ac))
        {
            var key = aircraft.Keys.FirstOrDefault(k =>
                string.Equals(k, callsign, StringComparison.OrdinalIgnoreCase));
            if (key is null || !aircraft.TryGetValue(key, out ac)) return null;
        }

        string? gate = null, runway = null;
        lock (ac.Messages)
        {
            // Get latest departure event for gate/runway
            var depart = ac.Messages.LastOrDefault(m => m.Type == "DEPART");
            if (depart is not null)
            {
                gate = depart.Gate;
                runway = depart.TakeoffRunway;
            }
        }
        return (ac.Destination, gate, runway);
    }

    /// <summary>The TDLS departure event for this callsign at this airport closest to <paramref name="near"/>
    /// (within <paramref name="window"/>). Unlike FindAircraft this won't hand back a different day's gate
    /// for a callsign that flies every day. Airport may be ICAO or FAA (KATL / ATL).</summary>
    public (string? gate, string? runway, DateTime time)? FindDepartureNear(string airport, string callsign,
        DateTime near, TimeSpan window)
    {
        if (string.IsNullOrEmpty(airport) || string.IsNullOrEmpty(callsign)) return null;
        var apt = airport.ToUpperInvariant();
        ConcurrentDictionary<string, TdlsAircraft>? aircraft = null;
        foreach (var k in new[] { apt, "K" + apt, apt.Length == 4 ? apt[1..] : apt })
            if (_state.TryGetValue(k, out aircraft)) break;
        if (aircraft is null) return null;
        if (!aircraft.TryGetValue(callsign, out var ac))
        {
            var key = aircraft.Keys.FirstOrDefault(k => string.Equals(k, callsign, StringComparison.OrdinalIgnoreCase));
            if (key is null || !aircraft.TryGetValue(key, out ac)) return null;
        }
        TdlsMessage? best = null; double bestGap = double.MaxValue;
        lock (ac.Messages)
        {
            foreach (var m in ac.Messages)
            {
                if (m.Type != "DEPART" || string.IsNullOrEmpty(m.Gate)) continue;
                var t = m.TakeoffTime ?? m.TaxiTime ?? m.Time;
                var gap = Math.Abs((t - near).TotalMinutes);
                if (gap <= window.TotalMinutes && gap < bestGap) { best = m; bestGap = gap; }
            }
        }
        return best is null ? null : (best.Gate, best.TakeoffRunway, best.TakeoffTime ?? best.TaxiTime ?? best.Time);
    }

    /// <summary>This callsign's TDLS messages at this airport (ICAO or FAA id), copied, for the
    /// FDIO strip's PDC beacon code (<see cref="FdioStrips.PdcBeacon"/>).</summary>
    public List<FdioStrips.TdlsMsg> MessagesFor(string? airport, string? callsign)
    {
        var outp = new List<FdioStrips.TdlsMsg>();
        if (string.IsNullOrEmpty(airport) || string.IsNullOrEmpty(callsign)) return outp;
        var apt = airport.Trim().ToUpperInvariant();
        ConcurrentDictionary<string, TdlsAircraft>? aircraft = null;
        foreach (var k in new[] { apt, "K" + apt, apt.Length == 4 ? apt[1..] : apt })
            if (_state.TryGetValue(k, out aircraft)) break;
        if (aircraft is null || !aircraft.TryGetValue(callsign, out var ac)) return outp;
        lock (ac.Messages)
            foreach (var m in ac.Messages)
                outp.Add(new FdioStrips.TdlsMsg(m.Type, m.Time, m.BeaconCode, m.DataBody, m.Destination, m.TakeoffTime));
        return outp;
    }

    // ── REST helpers ───────────────────────────────────────────────────────────

    /// <summary>Airport directory: [{airport, aircraftCount, messageCount}]</summary>
    public object GetDirectory() =>
        _state
            .Where(kv => !kv.Value.IsEmpty)
            .Select(kv =>
            {
                var aircraft = kv.Value.Values.ToArray();
                return new
                {
                    airport = kv.Key,
                    aircraftCount = aircraft.Length,
                    messageCount = aircraft.Sum(a => { lock (a.Messages) { return a.Messages.Count; } })
                };
            })
            .OrderByDescending(x => x.messageCount)
            .ToArray();

    /// <summary>Full airport data with all aircraft and their messages.</summary>
    public object GetAirport(string airport, bool reveal = false)
    {
        if (!_state.TryGetValue(airport, out var aircraft))
            return new { airport, aircraft = Array.Empty<object>() };

        var list = aircraft.Values
            .OrderByDescending(a => a.LastSeen)
            .Select(a => a.ToJson(reveal))
            .ToArray();

        return new { airport, aircraft = list };
    }

    /// <summary>Single aircraft message history.</summary>
    public object GetAircraftMessages(string airport, string aircraftId, bool reveal = false)
    {
        if (!_state.TryGetValue(airport, out var aircraft) ||
            !aircraft.TryGetValue(aircraftId, out var ac))
            return new { airport, aircraftId, messages = Array.Empty<object>() };

        return new { airport, aircraftId, messages = ac.MessagesToJson(reveal) };
    }

    /// <summary>All TDLS aircraft matching a callsign across every airport (for the track page).</summary>
    public List<object> FindByCallsign(string callsign)
    {
        var result = new List<object>();
        foreach (var (airport, aircraftDict) in _state)
            foreach (var ac in aircraftDict.Values)
                if (string.Equals(ac.AircraftId, callsign, StringComparison.OrdinalIgnoreCase))
                    result.Add(new { airport, aircraft = ac.ToJson() });
        return result;
    }

    /// <summary>Typed TDLS aircraft for a callsign — used by the server-rendered text page.</summary>
    public List<TdlsAircraft> AircraftByCallsign(string callsign)
    {
        var result = new List<TdlsAircraft>();
        foreach (var aircraftDict in _state.Values)
            foreach (var ac in aircraftDict.Values)
                if (string.Equals(ac.AircraftId, callsign, StringComparison.OrdinalIgnoreCase))
                    result.Add(ac);
        return result;
    }
}

// ── Data models ──────────────────────────────────────────────────────────────

class TdlsMessage
{
    public string Type { get; set; } = "";          // "CPDLC" or "DEPART"
    public DateTime Time { get; set; }
    public string Airport { get; set; } = "";
    public string AircraftId { get; set; } = "";
    public string? BeaconCode { get; set; }
    public string? AircraftType { get; set; }
    public string? ComputerId { get; set; }
    public string? Destination { get; set; }
    // CPDLC fields
    public string? DataHeader { get; set; }
    public string? DataBody { get; set; }
    // Departure fields
    public string? Gate { get; set; }
    public string? TakeoffRunway { get; set; }
    public DateTime? ClearanceTime { get; set; }
    public DateTime? TaxiTime { get; set; }
    public DateTime? TakeoffTime { get; set; }
    // Cross-reference
    public string? EramGufi { get; set; }
    public string? SfdpsGufi { get; set; }

    public object ToJson(bool reveal = false)
    {
        // LADD: mask the id, and blank the CPDLC header/body (they embed the call sign).
        // reveal=true (operator signed in) shows everything.
        bool ladd = !reveal && LaddService.IsBlocked(AircraftId, null);
        return new
        {
            type = Type,
            time = Time.ToString("o"),
            airport = Airport,
            aircraftId = ladd ? LaddService.Label : AircraftId,
            beaconCode = BeaconCode,
            acType = AircraftType,
            cid = ladd ? null : ComputerId,
            destination = Destination,
            dataHeader = ladd ? null : DataHeader,
            dataBody = ladd ? null : DataBody,
            gate = Gate,
            runway = TakeoffRunway,
            clearanceTime = ClearanceTime?.ToString("o"),
            taxiTime = TaxiTime?.ToString("o"),
            takeoffTime = TakeoffTime?.ToString("o"),
            eramGufi = EramGufi,
        };
    }
}

class TdlsAircraft
{
    public string Airport { get; set; } = "";
    public string AircraftId { get; set; } = "";
    public string? AircraftType { get; set; }
    public string? Destination { get; set; }
    public string? BeaconCode { get; set; }
    public List<TdlsMessage> Messages { get; } = new();
    public DateTime LastSeen { get; set; } = DateTime.UtcNow;

    public object ToJson(bool reveal = false)
    {
        lock (Messages)
        {
            return new
            {
                aircraftId = LaddService.MaskCallsign(AircraftId, null, reveal),
                acType = AircraftType,
                destination = Destination,
                beaconCode = BeaconCode,
                messageCount = Messages.Count,
                lastSeen = LastSeen.ToString("o"),
                messages = Messages.Select(m => m.ToJson(reveal)).ToArray()
            };
        }
    }

    public object[] MessagesToJson(bool reveal = false)
    {
        lock (Messages)
        {
            return Messages.Select(m => m.ToJson(reveal)).ToArray();
        }
    }

    /// <summary>Thread-safe snapshot of the typed message list (for server-rendered pages).</summary>
    public List<TdlsMessage> MessagesTyped()
    {
        lock (Messages) { return Messages.ToList(); }
    }
}
