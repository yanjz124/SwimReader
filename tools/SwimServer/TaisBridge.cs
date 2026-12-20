using System.Collections.Concurrent;
using System.Globalization;
using System.Net.WebSockets;
using System.Text.Json;
using System.Xml.Linq;
using SwimServer;

/// <summary>
/// Manages TAIS (Terminal Automation Information Service) data: STARS terminal
/// radar tracks with flight plan data from TRACONs.
///
/// Receives forwarded TAIS messages from AsdexBridge (shared STDDS Solace session),
/// maintains per-facility, per-track state, and broadcasts updates to /tais/ws/{facility}
/// WebSocket clients.
///
/// XML root element: TATrackAndFlightPlan
/// Each message contains a &lt;src&gt; facility code and multiple &lt;record&gt; elements,
/// each with &lt;track&gt; (position) + optional &lt;flightPlan&gt; + &lt;enhancedData&gt;.
/// </summary>
class TaisBridge
{
    private readonly JsonSerializerOptions _jsonOpts;

    // facility → trackNum → track state
    private readonly ConcurrentDictionary<string, ConcurrentDictionary<string, TaisTrack>> _state = new();
    // facility → clientId → WebSocket client
    private readonly ConcurrentDictionary<string, ConcurrentDictionary<string, WsClient>> _clients = new();
    // facilities modified since last FlushDirty()
    private readonly ConcurrentDictionary<string, byte> _dirty = new();

    // Rule-discovery accumulator: "facility|sp1|sp2" → aggregated stats over time. Built from
    // scratchpad *changes* so it captures the vocabulary each facility uses. In-memory (resets
    // on restart); it rebuilds as tracks refresh.
    private readonly ConcurrentDictionary<string, SpRuleAcc> _spRules = new();

    public TaisBridge(JsonSerializerOptions jsonOpts) => _jsonOpts = jsonOpts;

    internal ICollection<TaisTrack> TracksByFacilityForTest(string facility) =>
        _state.TryGetValue(facility, out var t) ? t.Values : Array.Empty<TaisTrack>();

    // ── Replay recording — per-facility recorders created on demand (mirrors AsdexBridge) ──
    // Records the masked terminal (STARS/TAIS) picture continuously so incidents can preserve
    // it retroactively. Recording happens regardless of whether any client is connected.
    private readonly ConcurrentDictionary<string, SwimServer.ReplayRecorder> _recorders = new();
    private string? _replayBaseDir;
    private string? _replayCleanupDir;
    private long _replayBudget;

    /// <summary>Enable replay recording. Call before Start().</summary>
    public void SetReplayDir(string baseDir, long budgetBytes = 0, string? cleanupDir = null)
    {
        _replayBaseDir = baseDir;
        _replayCleanupDir = cleanupDir ?? Directory.GetParent(baseDir)?.FullName ?? baseDir;
        _replayBudget = budgetBytes > 0 ? budgetBytes : 5L * 1024 * 1024 * 1024;
    }

    private SwimServer.ReplayRecorder? GetRecorder(string facility)
    {
        if (_replayBaseDir == null) return null;
        return _recorders.GetOrAdd(facility, f =>
            new SwimServer.ReplayRecorder(Path.Combine(_replayBaseDir, f), _replayBudget, _replayCleanupDir));
    }

    /// <summary>Write snapshots for all active facilities (call from a timer, e.g. every 2 min) for seek support.</summary>
    public void WriteReplaySnapshots()
    {
        foreach (var (facility, tracks) in _state)
        {
            if (tracks.IsEmpty) continue;
            var vals = tracks.Values.ToList();
            var arr = vals.Select(t => t.ToJson(false)).ToArray();
            GetRecorder(facility)?.RecordSnapshot(arr, DateTime.UtcNow);
            WriteFacilityLoc(facility, vals);
        }
    }

    /// <summary>
    /// Persist a tiny loc.json (facility track centroid) next to the facility's replay files.
    /// The incident archiver uses it to geographically prune far-away facilities BEFORE
    /// decompressing anything — otherwise every incident would scan all ~140 facilities' files.
    /// </summary>
    private void WriteFacilityLoc(string facility, List<TaisTrack> tracks)
    {
        if (_replayBaseDir == null) return;
        double la = 0, lo = 0; int n = 0;
        foreach (var t in tracks)
        {
            if (t.Latitude == 0 && t.Longitude == 0) continue;
            la += t.Latitude; lo += t.Longitude; n++;
        }
        if (n == 0) return;
        try
        {
            var dir = Path.Combine(_replayBaseDir, facility);
            Directory.CreateDirectory(dir);
            File.WriteAllText(Path.Combine(dir, "loc.json"),
                $"{{\"lat\":{(la / n).ToString(CultureInfo.InvariantCulture)},\"lon\":{(lo / n).ToString(CultureInfo.InvariantCulture)}}}");
        }
        catch { /* best-effort hint */ }
    }

    /// <summary>The open replay recorders, so shutdown can close every feed's at once.</summary>
    public IEnumerable<SwimServer.ReplayRecorder> Recorders => _recorders.Values;

    /// <summary>Dispose all per-facility replay recorders.</summary>
    public void DisposeRecorders()
    {
        SwimServer.ReplayRecorder.DisposeAll(_recorders.Values, TimeSpan.FromSeconds(2));
    }

    // ── Message processing ─────────────────────────────────────────────────────

    /// <summary>Called by AsdexBridge for non-SMES messages.</summary>
    // Debug: when set, log full XML of any record whose flightPlan.acid matches
    // one of these callsigns. File: /tmp/tais-watch.log (or platform tmp).
    // Toggle via PUT /api/debug/tais-watch with body {"callsigns":["SWA4308",...]}.
    public static readonly System.Collections.Concurrent.ConcurrentDictionary<string, byte> WatchCallsigns =
        new(StringComparer.OrdinalIgnoreCase);
    static readonly object _watchLock = new();
    static readonly string _watchLogPath = Path.Combine(Path.GetTempPath(), "tais-watch.log");

    public void ProcessMessage(string topic, string body) => Prepare(topic, body)?.Invoke();

    /// <summary>
    /// The thread-safe half: parse, and return the state update for the caller to run under the
    /// TAIS gate (null when the message is not a TAIS track report). Parsing is most of the cost
    /// and runs in parallel across the STDDS receivers.
    /// </summary>
    public Action? Prepare(string topic, string body)
    {
        if (!topic.StartsWith("TAIS/", StringComparison.OrdinalIgnoreCase)) return null;
        var root = AsdexBridge.ParseXml(body, "TAIS")?.Root;
        if (root is null || root.Name.LocalName != "TATrackAndFlightPlan") return null;
        var facility = ElVal(root, "src");
        if (facility is null) return null;
        return () => Apply(root, facility);
    }

    private void Apply(XElement root, string facility)
    {
        try
        {
            // Debug-watch: log full record XML for matched callsigns.
            if (!WatchCallsigns.IsEmpty)
            {
                foreach (var record in Els(root, "record"))
                {
                    var fp = El(record, "flightPlan");
                    var acid = fp is null ? null : ElVal(fp, "acid");
                    if (acid is not null && WatchCallsigns.ContainsKey(acid))
                    {
                        lock (_watchLock)
                        {
                            try
                            {
                                File.AppendAllText(_watchLogPath,
                                    $"\n=== {DateTime.UtcNow:HH:mm:ss.fff} {facility} {acid} ===\n" + record.ToString() + "\n");
                            }
                            catch { /* best effort */ }
                        }
                    }
                }
            }

            var facilityTracks = _state.GetOrAdd(facility,
                _ => new ConcurrentDictionary<string, TaisTrack>());

            foreach (var record in Els(root, "record"))
            {
                var trackEl = El(record, "track");
                if (trackEl is null) continue;

                var trackNum = ElVal(trackEl, "trackNum");
                if (trackNum is null) continue;

                // Parse position
                if (!double.TryParse(ElVal(trackEl, "lat"),
                    NumberStyles.Float, CultureInfo.InvariantCulture, out var lat)) continue;
                if (!double.TryParse(ElVal(trackEl, "lon"),
                    NumberStyles.Float, CultureInfo.InvariantCulture, out var lon)) continue;

                var track = facilityTracks.GetOrAdd(trackNum,
                    id => new TaisTrack { Facility = facility, TrackNum = id });

                // Always update position
                track.Latitude = lat;
                track.Longitude = lon;
                track.LastSeen = DateTime.UtcNow;

                // Track fields
                track.ReportedSquawk = ElVal(trackEl, "reportedBeaconCode") ?? track.ReportedSquawk;
                track.AltitudeFeet = ParseInt(ElVal(trackEl, "reportedAltitude")) ?? track.AltitudeFeet;
                track.VerticalRateFpm = ParseInt(ElVal(trackEl, "vVert")) ?? track.VerticalRateFpm;
                track.IsFrozen = ElVal(trackEl, "frozen") == "1";
                track.IsPseudo = ElVal(trackEl, "pseudo") == "1";

                // Mode S hex code
                var acAddr = ElVal(trackEl, "acAddress");
                if (acAddr is not null && acAddr != "000000") track.ModeSCode = acAddr;

                // Compute ground speed/track from vx/vy
                if (int.TryParse(ElVal(trackEl, "vx"), out var vx) &&
                    int.TryParse(ElVal(trackEl, "vy"), out var vy))
                {
                    var speedRaw = Math.Sqrt(vx * vx + vy * vy);
                    track.GroundSpeedKnots = (int)Math.Round(speedRaw);
                    if (speedRaw > 0)
                    {
                        var heading = Math.Atan2(vx, vy) * 180.0 / Math.PI;
                        if (heading < 0) heading += 360;
                        track.GroundTrackDegrees = (int)Math.Round(heading);
                    }
                }

                var prevSp1 = track.Scratchpad1; var prevSp2 = track.Scratchpad2;

                // Flight plan fields (only present in some records)
                var fp = El(record, "flightPlan");
                if (fp is not null)
                {
                    // A track number is a slot STARS recycles. A different ACID on the same
                    // slot is a different flight, so the previous flight's scratchpad history
                    // must not be carried over onto it.
                    var acid = NullIfEmpty(ElVal(fp, "acid"));
                    if (acid is not null && track.Callsign is not null
                        && !string.Equals(acid, track.Callsign, StringComparison.OrdinalIgnoreCase))
                    {
                        track.ResetScratchpadHistory();
                        prevSp1 = prevSp2 = null;
                    }
                    track.Callsign = acid ?? track.Callsign;
                    track.AircraftType = ElVal(fp, "acType") ?? track.AircraftType;
                    track.FlightRules = ElVal(fp, "flightRules") ?? track.FlightRules;
                    track.EntryFix = ElVal(fp, "entryFix") ?? track.EntryFix;
                    track.ExitFix = ElVal(fp, "exitFix") ?? track.ExitFix;
                    track.AssignedSquawk = ElVal(fp, "assignedBeaconCode") ?? track.AssignedSquawk;
                    track.RequestedAltitude = ParseInt(ElVal(fp, "requestedAltitude")) ?? track.RequestedAltitude;
                    track.Runway = CleanRunway(AsciiOnly(ElVal(fp, "runway"))) ?? track.Runway;
                    // Scratchpads REPLACE rather than merge non-null: a <flightPlan> carries the
                    // whole plan, so an empty or absent scratchpad means the controller cleared
                    // it (the STARS service's DgScopeAdapter has always applied it this way).
                    // The old `?? previous` merge meant a cleared scratchpad was never cleared.
                    track.Scratchpad1 = MergeScratchpad(ElVal(fp, "scratchPad1"), track.Scratchpad1);
                    track.Scratchpad2 = MergeScratchpad(ElVal(fp, "scratchPad2"), track.Scratchpad2);
                    track.Owner = NullIfUnassigned(ElVal(fp, "cps")) ?? track.Owner;
                    track.WakeCategory = NullIfEmpty(ElVal(fp, "category")) ?? track.WakeCategory;
                    track.EquipmentSuffix = NullIfUnavailable(ElVal(fp, "eqptSuffix")) ?? track.EquipmentSuffix;
                    // TAIS publishes the handoff state in <ocr>. The receiver TCP
                    // appears to be ENCODED as raw single bytes (0x80-0xFF) in
                    // <scratchPad2> and <runway> on inter-facility handoffs —
                    // observed in real A90 capture (UAL1392/JBU312): 1-2 high-
                    // byte chars appear in those fields exactly when ocr =
                    // "normal handoff", with 1 byte for 1-char sectors and 2
                    // bytes for 2-char sectors. We capture them as hex so the
                    // client can decode.
                    track.HandoffOcr = NullIfEmpty(ElVal(fp, "ocr"));
                    track.PendingHandoff = NullIfEmpty(ElVal(fp, "pendingHandoff")) ?? track.PendingHandoff;
                    var sp2 = ElVal(fp, "scratchPad2");
                    var rwy = ElVal(fp, "runway");
                    track.ScratchPad2Hex = HexIfNonAscii(sp2);
                    track.RunwayHex = HexIfNonAscii(rwy);
                }

                // Enhanced data (origin/destination airports)
                var enhanced = El(record, "enhancedData");
                if (enhanced is not null)
                {
                    track.Origin = ElVal(enhanced, "departureAirport") ?? track.Origin;
                    track.Destination = ElVal(enhanced, "destinationAirport") ?? track.Destination;
                }

                // Every change (including a clear) goes into the track's own history, so a
                // value that was replaced before anyone polled the page is still visible.
                // Rule discovery records the combination whenever it changes to something
                // non-empty (keyed on facility + the scratchpad entries).
                if (track.Scratchpad1 != prevSp1 || track.Scratchpad2 != prevSp2)
                {
                    track.NoteScratchpadChange(DateTime.UtcNow);
                    if (!string.IsNullOrEmpty(track.Scratchpad1) || !string.IsNullOrEmpty(track.Scratchpad2))
                        RecordScratchpad(facility, track);
                }
            }

            _dirty.TryAdd(facility, 0);
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine($"[TAIS] {ex.GetType().Name}: {ex.Message}");
        }
    }

    // ── Helpers ─────────────────────────────────────────────────────────────────

    private static int? ParseInt(string? v) => int.TryParse(v, out var i) ? i : null;

    /// <summary>
    /// New scratchpad value from a &lt;flightPlan&gt;: empty or absent clears it, printable text
    /// replaces it. Non-ASCII content is the handoff-TCP byte encoding TAIS puts in
    /// &lt;scratchPad2&gt; on inter-facility handoffs (see HexIfNonAscii) — not a scratchpad, and
    /// not a clear either — so the previous value stands.
    /// </summary>
    internal static string? MergeScratchpad(string? raw, string? previous)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;
        return AsciiOnly(raw) is null ? previous : raw.Trim();
    }
    private static string? NullIfEmpty(string? v) => string.IsNullOrWhiteSpace(v) ? null : v;
    private static string? NullIfUnavailable(string? v) => v is null or "unavailable" ? null : v;
    private static string? NullIfUnassigned(string? v) => v is null or "unassigned" ? null : v;
    /// <summary>
    /// Returns the value only if it is entirely printable ASCII; otherwise null.
    /// TAIS encodes handoff-TCP bytes into &lt;runway&gt;/&lt;scratchPad2&gt; on
    /// inter-facility handoffs, which decode to non-ASCII garbage (shows as "�").
    /// Those aren't real runway/scratchpad text, so drop them here — the raw bytes
    /// are still preserved via HexIfNonAscii for anyone who wants to decode the TCP.
    /// </summary>
    private static string? AsciiOnly(string? v)
    {
        if (string.IsNullOrEmpty(v)) return v;
        foreach (var ch in v) if (ch < 0x20 || ch > 0x7E) return null;
        return v;
    }
    /// <summary>Runway text, or null for the TAIS "no runway assigned" sentinel (all-N, e.g. "NNNN").</summary>
    private static string? CleanRunway(string? v)
    {
        v = NullIfEmpty(v);
        return v is null || v.All(c => c is 'N' or 'n') ? null : v;
    }
    /// <summary>
    /// Returns a hex string of the bytes in <paramref name="v"/> ONLY if it
    /// contains non-ASCII chars (i.e. raw 0x80-0xFF bytes from ISO-8859-1
    /// decode of FAA TAIS XML). Returns null for empty / pure-ASCII so the
    /// JSON stays clean for the 99% of records that don't carry binary data.
    /// </summary>
    private static string? HexIfNonAscii(string? v)
    {
        if (string.IsNullOrEmpty(v)) return null;
        bool hasHigh = false;
        foreach (var ch in v) { if (ch > 0x7F) { hasHigh = true; break; } }
        if (!hasHigh) return null;
        var sb = new System.Text.StringBuilder(v.Length * 2);
        foreach (var ch in v) sb.AppendFormat("{0:X2}", (int)ch & 0xFF);
        return sb.ToString();
    }

    /// <summary>Namespace-agnostic element lookup by local name.</summary>
    private static XElement? El(XElement parent, string localName) =>
        parent.Elements().FirstOrDefault(e => e.Name.LocalName == localName);

    /// <summary>Namespace-agnostic element value lookup.</summary>
    private static string? ElVal(XElement parent, string localName) =>
        El(parent, localName)?.Value;

    /// <summary>Namespace-agnostic enumeration of child elements by local name.</summary>
    private static IEnumerable<XElement> Els(XElement parent, string localName) =>
        parent.Elements().Where(e => e.Name.LocalName == localName);

    // ── Timer callbacks ────────────────────────────────────────────────────────

    /// <summary>Called every 1s. Records the masked view for replay (regardless of viewers) and
    /// sends all tracks for dirty facilities to connected clients (batch pattern).</summary>
    public void FlushDirty()
    {
        if (_dirty.IsEmpty) return;

        foreach (var facility in _dirty.Keys.ToArray())
        {
            _dirty.TryRemove(facility, out _);
            if (!_state.TryGetValue(facility, out var tracks)) continue;

            var trackList = tracks.Values.ToList();

            // Record the masked view for replay, even with no viewers (so incidents can
            // preserve the terminal picture retroactively). Reused as the masked WS payload.
            object[]? maskedArr = null;
            var rec = GetRecorder(facility);
            if (rec != null && trackList.Count > 0)
            {
                maskedArr = trackList.Select(t => t.ToJson(false)).ToArray();
                rec.RecordBatch(maskedArr, DateTime.UtcNow);
            }

            // Only broadcast if there are connected clients.
            if (!_clients.TryGetValue(facility, out var facClients) || facClients.IsEmpty) continue;
            // Signed-in clients get real identities; everyone else the masked view.
            byte[]? maskedJson = null, revealJson = null;
            foreach (var (_, client) in facClients)
            {
                if (client.Ws.State != WebSocketState.Open) continue;
                byte[] json;
                if (client.Reveal)
                    json = revealJson ??= JsonSerializer.SerializeToUtf8Bytes(
                        new WsMsg("batch", trackList.Select(t => t.ToJson(true)).ToArray()), _jsonOpts);
                else
                    json = maskedJson ??= JsonSerializer.SerializeToUtf8Bytes(
                        new WsMsg("batch", maskedArr ?? trackList.Select(t => t.ToJson(false)).ToArray()), _jsonOpts);
                client.Enqueue(json);
            }
        }
    }

    // Tracks purged in the last DroppedRetention that carried a scratchpad at some point, so the
    // scratchpad collector keeps a flight's scratchpads after it lands or leaves the TRACON
    // (the live table otherwise loses them 60 s after the last radar return). Bounded.
    private readonly ConcurrentQueue<(DateTime dropped, TaisTrack track)> _dropped = new();
    internal static readonly TimeSpan DroppedRetention = TimeSpan.FromMinutes(30);
    private const int DroppedMax = 5000;

    /// <summary>Recently purged tracks that had a scratchpad, newest last.</summary>
    public List<(string facility, TaisTrack track, DateTime dropped)> RecentlyDropped()
    {
        var cutoff = DateTime.UtcNow - DroppedRetention;
        var result = new List<(string, TaisTrack, DateTime)>();
        foreach (var (dropped, t) in _dropped)
            if (dropped >= cutoff) result.Add((t.Facility, t, dropped));
        return result;
    }

    /// <summary>Called every 10s. Removes tracks not seen in 60s.</summary>
    public void PurgeStaleTracks()
    {
        var now = DateTime.UtcNow;
        while (_dropped.TryPeek(out var head)
               && (head.dropped < now - DroppedRetention || _dropped.Count > DroppedMax))
            _dropped.TryDequeue(out _);

        var cutoff = now.AddSeconds(-60);
        foreach (var (facility, tracks) in _state)
        {
            var stale = tracks.Where(kv => kv.Value.LastSeen < cutoff)
                              .Select(kv => kv.Key).ToList();
            foreach (var trackNum in stale)
            {
                if (tracks.TryRemove(trackNum, out var gone) && gone.HadScratchpad)
                    _dropped.Enqueue((now, gone));
                GetRecorder(facility)?.RecordRemove(new { facility, trackNum }, DateTime.UtcNow);
                if (_clients.TryGetValue(facility, out var fc))
                {
                    var json = JsonSerializer.SerializeToUtf8Bytes(
                        new WsMsg("remove", new { facility, trackNum }), _jsonOpts);
                    foreach (var (_, cl) in fc) cl.Enqueue(json);
                }
            }
            if (tracks.IsEmpty) _state.TryRemove(facility, out _);
        }
    }

    // ── WebSocket client management ────────────────────────────────────────────

    /// <summary>Live WebSocket viewers across every facility (the home page's server card sums
    /// these with the other feeds — see SystemStats.Snapshot).</summary>
    public int ClientCount
    {
        get { var n = 0; foreach (var g in _clients.Values) n += g.Count; return n; }
    }

    public string AddClient(string facility, WsClient client)
    {
        var clientId = Guid.NewGuid().ToString("N");
        _clients.GetOrAdd(facility, _ => new ConcurrentDictionary<string, WsClient>())[clientId] = client;

        var snapshot = GetSnapshot(facility, client.Reveal);
        var json = JsonSerializer.SerializeToUtf8Bytes(new WsMsg("snapshot", snapshot), _jsonOpts);
        client.Enqueue(json);

        return clientId;
    }

    public void RemoveClient(string facility, string clientId)
    {
        if (!_clients.TryGetValue(facility, out var fc)) return;
        fc.TryRemove(clientId, out _);
        if (fc.IsEmpty) _clients.TryRemove(facility, out _);
    }

    // ── REST helpers ───────────────────────────────────────────────────────────

    /// <summary>Facility directory: [{facility, trackCount}]</summary>
    /// <summary>Facility ids the live TAIS feed is currently publishing tracks for.</summary>
    public IReadOnlyCollection<string> LiveFacilities() => _state.Keys.ToArray();

    public object GetDirectory() =>
        _state
            .Where(kv => !kv.Value.IsEmpty)
            .Select(kv => new { facility = kv.Key, trackCount = kv.Value.Count })
            .OrderBy(x => x.facility)
            .ToArray();

    /// <summary>Active controller positions (TCPs) currently owning tracks, by
    /// facility: [{facility, tcpCount, trackCount, tcps:[{tcp, count}]}]. "Active"
    /// = a position (CPS controller ID) that owns ≥1 track right now. Sorted by
    /// busiest facility, then each facility's TCPs by busiest.</summary>
    public object GetActiveTcps()
    {
        var facs = new List<(int tcpCount, int trackCount, object payload)>();
        foreach (var kv in _state)
        {
            var tcps = kv.Value.Values
                .Where(t => !string.IsNullOrWhiteSpace(t.Owner))
                .GroupBy(t => t.Owner!.Trim())
                .Select(g => new { tcp = g.Key, count = g.Count() })
                .OrderByDescending(x => x.count).ThenBy(x => x.tcp)
                .ToList();
            if (tcps.Count == 0) continue;
            var trackCount = tcps.Sum(x => x.count);
            facs.Add((tcps.Count, trackCount,
                new { facility = kv.Key, tcpCount = tcps.Count, trackCount, tcps }));
        }
        return facs.OrderByDescending(f => f.tcpCount).ThenByDescending(f => f.trackCount)
                   .Select(f => f.payload).ToList();
    }

    /// <summary>Full snapshot for one facility.</summary>
    public object GetSnapshot(string facility, bool reveal = false)
    {
        if (!_state.TryGetValue(facility, out var tracks))
            return new { facility, tracks = Array.Empty<object>() };

        return new
        {
            facility,
            tracks = tracks.Values
                .OrderBy(t => t.Callsign ?? t.TrackNum)
                .Select(t => t.ToJson(reveal))
                .ToArray()
        };
    }

    /// <summary>All TAIS (STARS) tracks matching a callsign across every facility.</summary>
    public List<object> FindByCallsign(string callsign)
    {
        var result = new List<object>();
        foreach (var tracks in _state.Values)
            foreach (var t in tracks.Values)
                if (string.Equals(t.Callsign, callsign, StringComparison.OrdinalIgnoreCase))
                    result.Add(t.ToJson());   // ToJson already includes the facility
        return result;
    }

    /// <summary>Every live TAIS track (facility + typed track) — for the scratchpad collector.</summary>
    public List<(string facility, TaisTrack track)> AllTracks()
    {
        var result = new List<(string, TaisTrack)>();
        foreach (var (facility, tracks) in _state)
            foreach (var t in tracks.Values)
                result.Add((facility, t));
        return result;
    }

    // Accumulate one scratchpad observation, keyed on facility + the scratchpad entries.
    private void RecordScratchpad(string facility, TaisTrack t)
    {
        var sp1 = t.Scratchpad1 ?? "";
        var sp2 = t.Scratchpad2 ?? "";
        var key = facility + "" + sp1 + "" + sp2;
        _spRules.GetOrAdd(key, _ => new SpRuleAcc(facility, sp1, sp2)).Record(t);
    }

    /// <summary>Aggregated scratchpad usage per facility (rule discovery). No identities — counts only.</summary>
    public List<object> GetScratchpadRules()
    {
        var list = new List<object>(_spRules.Count);
        foreach (var a in _spRules.Values) list.Add(a.ToJson());
        return list;
    }

    /// <summary>Typed TAIS tracks for a callsign — used by the server-rendered text page.</summary>
    public List<TaisTrack> TracksByCallsign(string callsign)
    {
        var result = new List<TaisTrack>();
        foreach (var tracks in _state.Values)
            foreach (var t in tracks.Values)
                if (string.Equals(t.Callsign, callsign, StringComparison.OrdinalIgnoreCase))
                    result.Add(t);
        return result;
    }

    /// <summary>(facility, owner-TCP) pairs for a callsign — used to resolve STARS position frequencies.</summary>
    public List<(string facility, string owner)> OwnersByCallsign(string callsign)
    {
        var result = new List<(string, string)>();
        foreach (var tracks in _state.Values)
            foreach (var t in tracks.Values)
                if (string.Equals(t.Callsign, callsign, StringComparison.OrdinalIgnoreCase)
                    && !string.IsNullOrEmpty(t.Facility) && !string.IsNullOrEmpty(t.Owner))
                    result.Add((t.Facility, t.Owner!));
        return result;
    }
}

// ── Data model ──────────────────────────────────────────────────────────────

class TaisTrack
{
    public string Facility { get; set; } = "";
    public string TrackNum { get; set; } = "";

    // Identity (from flightPlan element)
    public string? Callsign { get; set; }
    public string? AircraftType { get; set; }
    public string? EquipmentSuffix { get; set; }
    public string? WakeCategory { get; set; }
    public string? FlightRules { get; set; }
    public string? Origin { get; set; }
    public string? Destination { get; set; }
    public string? EntryFix { get; set; }
    public string? ExitFix { get; set; }
    public string? AssignedSquawk { get; set; }
    public string? ReportedSquawk { get; set; }
    public int? RequestedAltitude { get; set; }
    public string? Runway { get; set; }
    public string? Scratchpad1 { get; set; }
    public string? Scratchpad2 { get; set; }
    public string? Owner { get; set; }           // CPS controller ID
    public string? PendingHandoff { get; set; }
    public string? HandoffOcr { get; set; }      // raw <ocr> value
    // Hex byte values for scratchPad2 / runway IF they contain non-ASCII bytes
    // (FAA TAIS appears to encode the receiving sector here as raw 0x80-0xFF
    // single bytes on inter-facility handoffs). Null when the field is empty
    // or pure ASCII.
    public string? ScratchPad2Hex { get; set; }
    public string? RunwayHex { get; set; }

    // Every scratchpad value this flight has carried on this track, oldest first, so a value
    // replaced between two polls of the collector is not lost. Bounded: the first entry is
    // kept (the original assignment) and the oldest of the rest are dropped.
    private readonly List<ScratchpadChange> _spHistory = new();
    internal const int SpHistoryMax = 20;

    public bool HadScratchpad
    {
        get { lock (_spHistory) return _spHistory.Exists(h => h.Sp1 is not null || h.Sp2 is not null); }
    }

    public void NoteScratchpadChange(DateTime at)
    {
        lock (_spHistory)
        {
            // A first observation of "no scratchpad" is not a change worth recording.
            if (_spHistory.Count == 0 && Scratchpad1 is null && Scratchpad2 is null) return;
            _spHistory.Add(new ScratchpadChange(at, Scratchpad1, Scratchpad2));
            if (_spHistory.Count > SpHistoryMax) _spHistory.RemoveAt(1);
        }
    }

    public void ResetScratchpadHistory()
    {
        lock (_spHistory) _spHistory.Clear();
    }

    public List<ScratchpadChange> ScratchpadHistory()
    {
        lock (_spHistory) return new List<ScratchpadChange>(_spHistory);
    }

    // Track (from track element)
    public double Latitude { get; set; }
    public double Longitude { get; set; }
    public int? AltitudeFeet { get; set; }
    public int? GroundSpeedKnots { get; set; }
    public int? GroundTrackDegrees { get; set; }
    public int? VerticalRateFpm { get; set; }
    public string? ModeSCode { get; set; }       // hex
    public bool IsFrozen { get; set; }
    public bool IsPseudo { get; set; }
    public DateTime LastSeen { get; set; } = DateTime.UtcNow;

    public object ToJson(bool reveal = false) => new
    {
        facility = Facility,
        trackNum = TrackNum,
        callsign = LaddService.MaskCallsign(Callsign, null, reveal),
        acType = AircraftType,
        equip = EquipmentSuffix,
        wake = WakeCategory,
        rules = FlightRules,
        origin = Origin,
        dest = Destination,
        entryFix = EntryFix,
        exitFix = ExitFix,
        assignedSqk = AssignedSquawk,
        reportedSqk = ReportedSquawk,
        reqAlt = RequestedAltitude,
        runway = Runway,
        sp1 = Scratchpad1,
        sp2 = Scratchpad2,
        owner = Owner,
        handoff = PendingHandoff,
        handoffOcr = HandoffOcr,
        scratchPad2Hex = ScratchPad2Hex,
        runwayHex = RunwayHex,
        lat = Latitude,
        lon = Longitude,
        altFt = AltitudeFeet,
        gs = GroundSpeedKnots,
        trk = GroundTrackDegrees,
        vs = VerticalRateFpm,
        modeS = ModeSCode,
        frozen = IsFrozen,
        pseudo = IsPseudo,
        ageSec = (int)(DateTime.UtcNow - LastSeen).TotalSeconds
    };
}

/// <summary>One scratchpad state of a track: both pads as they stood from <c>At</c>.</summary>
record ScratchpadChange(DateTime At, string? Sp1, string? Sp2);

/// <summary>
/// Aggregated scratchpad usage for one (facility, sp1, sp2) combination — the rule-discovery
/// unit. Counts observations and distinct flights, and tracks the most common associated
/// runway / destination / origin so a code's meaning can be inferred. No identities are kept.
/// </summary>
class SpRuleAcc
{
    public string Facility { get; }
    public string Sp1 { get; }
    public string Sp2 { get; }
    private readonly object _lock = new();
    private long _count;
    private readonly HashSet<string> _flights = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, int> _runways = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, int> _dests = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, int> _origins = new(StringComparer.OrdinalIgnoreCase);
    private DateTime _first = DateTime.UtcNow, _last = DateTime.UtcNow;

    public SpRuleAcc(string facility, string sp1, string sp2)
    {
        Facility = facility; Sp1 = sp1; Sp2 = sp2;
    }

    public void Record(TaisTrack t)
    {
        lock (_lock)
        {
            _count++;
            _last = DateTime.UtcNow;
            if (!string.IsNullOrEmpty(t.Callsign) && _flights.Count < 100000) _flights.Add(t.Callsign!);
            Bump(_runways, t.Runway);
            Bump(_dests, t.Destination);
            Bump(_origins, t.Origin);
        }
    }

    private static void Bump(Dictionary<string, int> d, string? k)
    {
        if (string.IsNullOrWhiteSpace(k) || d.Count > 500) return;
        d[k!] = d.TryGetValue(k!, out var v) ? v + 1 : 1;
    }

    private static string? Top(Dictionary<string, int> d)
    {
        string? best = null; int bv = -1;
        foreach (var (k, v) in d) if (v > bv) { bv = v; best = k; }
        return best;
    }

    public object ToJson()
    {
        lock (_lock)
        {
            return new
            {
                facility = Facility,
                sp1 = Sp1.Length == 0 ? null : Sp1,
                sp2 = Sp2.Length == 0 ? null : Sp2,
                count = _count,
                flights = _flights.Count,
                topRunway = Top(_runways),
                topDest = Top(_dests),
                topOrigin = Top(_origins),
                first = _first.ToString("o"),
                last = _last.ToString("o"),
            };
        }
    }
}
