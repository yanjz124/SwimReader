using System.Collections.Concurrent;
using System.Net.WebSockets;
using System.Text.Json;
using System.Xml.Linq;
using SolaceSystems.Solclient.Messaging;
using SwimServer;

/// <summary>
/// TFDM (Terminal Flight Data Manager) ingestion + WebSocket broadcast.
///
/// Connects a Solace session to the TFDM VPN (ems3) and parses three services:
///   - Flight Data  (NasMessage / TfdmFlightType)         → per-flight SURFACE state
///     (off-block/TOBT, clearance, earliest/estimated runway-departure ≈ TSAT, runway
///      assigned/predicted/actual, ramp spot, taxi-out estimate, departure delay, state)
///   - Airport Information (airportInformationData)        → runway departure-queue lengths,
///     predicted gridlock, per-runway demand forecast
///   - Traffic Management Restrictions (trafficManagementRestrictions) → terminal APREQ/CFR TMIs
///
/// State is grouped by the flight's owning TFDM airport (tfdmIdCreatorAirport) and broadcast to
/// /tfdm/ws/{airport} clients, mirroring AsdexBridge. FlightUpdate messages are partial, so every
/// field merges (non-null overwrite) onto the existing record keyed by tfdmId.
/// </summary>
class TfdmBridge
{
    private readonly string _user, _pass, _queue, _host, _vpn;
    private readonly JsonSerializerOptions _jsonOpts;

    // airport → tfdmId → flight
    private readonly ConcurrentDictionary<string, ConcurrentDictionary<string, TfdmFlight>> _state = new();
    // airport → info (queues/demand/gridlock)
    private readonly ConcurrentDictionary<string, TfdmAirportInfo> _airportInfo = new();
    // airport → tmi-id → TMI
    private readonly ConcurrentDictionary<string, ConcurrentDictionary<string, TfdmTmi>> _tmis = new();
    // airport LID → clientId → WebSocket client. TFDM keys by ICAO (KATL) but pages link by LID (ATL).
    private readonly ConcurrentDictionary<string, ConcurrentDictionary<string, WsClient>> _clients = new();
    // airports modified since last FlushDirty()
    private readonly ConcurrentDictionary<string, byte> _dirty = new();

    // airport → smp id → program (TTP SMP service)
    private readonly ConcurrentDictionary<string, TfdmSmpState> _smp = new();
    // airport → queue-length samples, one a minute, newest last (the "actual queue length" line)
    private readonly ConcurrentDictionary<string, List<TfdmQueueSample>> _queueHist = new();
    public const int QueueHistMinutes = 360;
    /// <summary>What the feed actually sends; see <see cref="TfdmInventory"/>.</summary>
    public readonly TfdmInventory Inventory = new();

    private long _msgCount;

    public TfdmBridge(string user, string pass, string queue, string host, string vpn, JsonSerializerOptions jsonOpts)
    {
        _user = user; _pass = pass; _queue = queue; _host = host; _vpn = vpn; _jsonOpts = jsonOpts;
    }

    public void Start()
    {
        var receivers = SolaceTuning.Receivers("TFDM_FLOWS", 1);
        FeedHealth.Register("TFDM", receivers);
        for (int i = 0; i < receivers; i++)
        {
            var idx = i;
            new Thread(() => Run(idx)) { IsBackground = true, Name = $"TfdmReceiver{idx}" }.Start();
        }
        if (receivers > 1) Console.WriteLine($"[TFDM] {receivers} receivers on the queue");
    }

    // ── Solace receive loop ──────────────────────────────────────────────────
    /// <summary>
    /// One receiver: its own context (hence its own dispatch thread), session and flow, bound to
    /// the shared queue. Several of these drain the queue in parallel — see SolaceTuning and the
    /// CLAUDE.md note on the per-session ceiling.
    /// </summary>
    // Receivers run in parallel for the transport only; message processing stays serialized so
    // the per-track/per-flight state updates keep the single-threaded world they were written for.
    private readonly object _processGate = new();

    private void Run(int receiverIndex)
    {
        if (string.IsNullOrEmpty(_user))
        {
            Console.WriteLine("[TFDM] No credentials configured — TFDM disabled");
            return;
        }
        long lastMsgTicks = DateTime.UtcNow.Ticks;
        while (true)
        {
            try
            {
                using var context = ContextFactory.Instance.CreateContext(new ContextProperties(), null);
                var sessionProps = new SessionProperties
                {
                    Host = _host, VPNName = _vpn, UserName = _user, Password = _pass,
                    ReconnectRetries = 100, ReconnectRetriesWaitInMsecs = 5000,
                    SSLValidateCertificate = false,
                    CompressionLevel = 1,  // FAA SCDS requires compressed data; minimum level (decompression cost is level-independent)
                    // Room to absorb a burst while the dispatch thread is briefly suspended.
                    SocketReceiveBufferSizeInBytes = SolaceTuning.ReceiveBufferBytes
                };
                using var session = context.CreateSession(sessionProps, null,
                    (_, e) => Console.WriteLine($"[TFDM] {e.Event} - {e.Info}"));

                if (session.Connect() != ReturnCode.SOLCLIENT_OK)
                {
                    Console.Error.WriteLine("[TFDM] connect failed, retrying in 10s");
                    Thread.Sleep(10000);
                    continue;
                }
                Console.WriteLine("[TFDM] Connected to TFDM");

                var solQueue = ContextFactory.Instance.CreateQueue(_queue);
                using var flow = session.CreateFlow(
                    SolaceTuning.Flow(), solQueue, null,
                    (_, msgArgs) =>
                    {
                        using var m = msgArgs.Message;
                        using var h = FeedHealth.Track("TFDM", m);
                        Interlocked.Exchange(ref lastMsgTicks, DateTime.UtcNow.Ticks);
                        try
                        {
                            lock (_processGate)
                            {
                                h.Locked();
                                string? body = null;
                                if (m.BinaryAttachment is { Length: > 0 } ba)
                                    body = System.Text.Encoding.UTF8.GetString(ba);
                                else if (m.XmlContent is { Length: > 0 } xc)
                                    body = System.Text.Encoding.UTF8.GetString(xc);
                                if (!string.IsNullOrWhiteSpace(body)) Process(body!);
                            }
                        }
                        catch (Exception ex) { Console.Error.WriteLine("[TFDM] parse: " + ex.Message); }
                    },
                    (_, __) => { });
                flow.Start();
                Console.WriteLine($"[TFDM] Listening on queue {_queue}");

                // Silence watchdog, as TFMS and ITWS do. The comment here used to promise one and
                // the loop below was `while (true) Thread.Sleep(60000)` — nothing watched anything,
                // so a flow that stopped delivering without raising an error was never noticed and
                // never reconnected. 180s because TFDM is lower-rate than TFMS and an over-eager
                // reconnect unbinds the queue, which expires messages at the broker for nothing.
                int watchdogCycles = 0;
                while (true)
                {
                    Thread.Sleep(10000);
                    watchdogCycles++;
                    var silence = (DateTime.UtcNow -
                        new DateTime(Interlocked.Read(ref lastMsgTicks), DateTimeKind.Utc)).TotalSeconds;
                    if (silence > 180)
                    {
                        Console.WriteLine($"[TFDM] No messages for {silence:F0}s — reconnecting");
                        break;
                    }
                    if (watchdogCycles % 6 == 0)
                        Console.WriteLine($"[TFDM] {Interlocked.Read(ref _msgCount)} msgs");
                }

                try { session.Disconnect(); }
                catch (Exception ex) { Console.WriteLine($"[TFDM] disconnect: {ex.Message}"); }
                FeedHealth.NoteReconnect("TFDM");
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("[TFDM] session error: " + ex.Message + " — reconnecting in 10s");
                FeedHealth.NoteReconnect("TFDM");
                Thread.Sleep(10000);
            }
        }
    }

    // ── Parsing ──────────────────────────────────────────────────────────────
    internal void Process(string xml)
    {
        Interlocked.Increment(ref _msgCount);
        XElement root;
        try { root = XElement.Parse(xml); } catch { return; }
        Inventory.Note(root, xml);
        switch (root.Name.LocalName)
        {
            case "NasMessage":
                // An SMP message wrapped in a NasMessage would carry no <flight>.
                if (El(root, "flight") is null && TfdmSmp.LooksLikeSmpMessage(root)) ProcessSmp(root);
                else ProcessFlight(root);
                break;
            case "airportInformationData": ProcessAirportInfo(root); break;
            case "trafficManagementRestrictions": ProcessTmr(root); break;
            default:
                // The SMP service's root (surfaceMeteringProgram in the SMP tech talk) has not been
                // seen on our queue yet; anything that names SMP elements is read as one. Other
                // roots (TTP_FlightDelay heartbeats, operational metrics) only feed the inventory.
                if (TfdmSmp.LooksLikeSmpMessage(root)) ProcessSmp(root);
                break;
        }
    }

    // helpers: first descendant/attribute by local name (null-safe on the parent so
    // chained lookups like El(El(x,"a"),"b") never throw when "a" is absent)
    private static XElement? El(XElement? p, string ln) =>
        p?.Descendants().FirstOrDefault(e => e.Name.LocalName == ln);
    private static XElement? Child(XElement? p, string ln) =>
        p?.Elements().FirstOrDefault(e => e.Name.LocalName == ln);
    private static string? Val(XElement? e) => string.IsNullOrWhiteSpace(e?.Value) ? null : e!.Value.Trim();
    private static string? Attr(XElement? e, string a) => e?.Attributes().FirstOrDefault(x => x.Name.LocalName == a)?.Value;
    // A <foo><estimated|earliest source=..><time>T</time></...></foo> nested time
    private static string? NestedTime(XElement? parent, string kind)
    {
        if (parent == null) return null;
        var k = El(parent, kind);
        return k == null ? null : Val(El(k, "time"));
    }

    private void ProcessFlight(XElement root)
    {
        var flight = El(root, "flight");
        if (flight is null) return;
        var fid = El(flight, "flightIdentification");
        var tfdmId = Val(El(fid ?? flight, "tfdmId"));
        if (string.IsNullOrEmpty(tfdmId)) return;

        var airport = Attr(El(fid ?? flight, "tfdmIdCreatorAirport"), "locationIndicator");
        var callsign = Attr(fid, "aircraftIdentification");
        var dep = flight.Descendants().FirstOrDefault(e => e.Name.LocalName == "departure");
        var arr = flight.Descendants().FirstOrDefault(e => e.Name.LocalName == "arrival");
        var msgType = Attr(El(root, "metadata"), "messageType");

        // Airport can be absent on rare partials — key still needs a home; skip if unknown & new.
        var apts = _state.GetOrAdd(airport ?? "UNKN", _ => new ConcurrentDictionary<string, TfdmFlight>());
        var f = apts.GetOrAdd(tfdmId!, id => new TfdmFlight { Airport = airport ?? "UNKN", TfdmId = id });

        f.LastSeen = DateTime.UtcNow;
        if (msgType is not null) f.MsgType = msgType;
        Merge(ref f.Callsign, callsign);
        Merge(ref f.ComputerId, Val(El(fid ?? flight, "computerId")));
        // The state is the @value attribute; the element's text is its reportedTimestamp, which is
        // what an earlier version read and why the queue thought the state was a time.
        Merge(ref f.FlightState, SwimServer.TfdmTtp.Enum(Attr(El(flight, "tfdmFlightState"), "value")));
        Merge(ref f.AtcState, SwimServer.TfdmTtp.Enum(Attr(El(flight, "tfdmAtcFlightState"), "value")));
        Merge(ref f.FlightClass, Attr(flight, "tfdmFlightClass"));
        Merge(ref f.TmiType, Val(El(El(flight, "nasTmiList"), "tmiType")) ?? Val(El(flight, "tmiType")));

        if (dep is not null)
        {
            Merge(ref f.Origin, Attr(dep, "departurePointText"));
            Merge(ref f.OffBlockTime, Val(El(El(dep, "offBlockTime"), "initial")));
            Merge(ref f.ClearanceDeliveryTime, Val(El(dep, "clearanceDeliveryTime")));
            Merge(ref f.EstDepartureTime, NestedTime(El(dep, "runwayDepartureTime"), "estimated"));
            Merge(ref f.EarliestDepartureTime, NestedTime(El(dep, "runwayDepartureTime"), "earliest"));
            Merge(ref f.DepartureFix, Val(El(El(dep, "departureFix"), "designatedPoint")));
            Merge(ref f.RunwayAssigned, Attr(El(dep, "runwayAssigned"), "runwayDesignator"));
            Merge(ref f.RunwayPredicted, Attr(El(dep, "runwayPredicted"), "runwayDesignator"));
            Merge(ref f.RunwayActual, Attr(El(dep, "runwayActual"), "runwayDesignator"));
            Merge(ref f.PredictedSpot, Attr(El(dep, "predictedDepartureSpot"), "spotRegion"));
            Merge(ref f.ActualSpot, Val(El(dep, "actualDepartureSpot")));
            Merge(ref f.MoveAreaEntryTime, Val(El(dep, "movementAreaActualEntryTime")));
            Merge(ref f.RunwayActualEntry, Val(El(dep, "runwayActualEntryTime")));   // entered the runway → departed
            Merge(ref f.TaxiOutEst, Val(El(El(dep, "departureTaxiTime"), "totalEstimatedTaxiOutTime")));
            Merge(ref f.ElapsedTaxi, Val(El(dep, "elapsedDepartureTaxiTime")));
            Merge(ref f.DepSeq, Val(El(dep, "departureSequenceNumber")));
            Merge(ref f.ApreqReleaseTime, Val(El(dep, "approvalRequestReleaseTime")));
            Merge(ref f.SmpExempt, Val(El(dep, "smpExemptionIndicator")) ?? Attr(El(dep, "smpExemptionIndicator"), "value")
                ?? Val(El(flight, "SurfaceMeteringProgramExemptionStatus")));
            Merge(ref f.SmpExemptReason, SwimServer.TfdmTtp.Enum(Val(El(dep, "smpExemptionReason")) ?? Attr(El(dep, "smpExemptionReason"), "value")));
            // Every other time and duration under <departure>, for the TTP terms (TOBT, TMAT, ...).
            var (times, durs) = SwimServer.TfdmTtp.Collect(dep);
            lock (f.Times) foreach (var (k, v) in times) if (f.Times.Count < 60 || f.Times.ContainsKey(k)) f.Times[k] = v;
            lock (f.Durations) foreach (var (k, v) in durs) if (f.Durations.Count < 40 || f.Durations.ContainsKey(k)) f.Durations[k] = v;
            var delay = El(dep, "departureDelay");
            if (delay is not null)
            {
                Merge(ref f.DelayPredicted, Val(El(delay, "predictedDelay")));
                Merge(ref f.DelayCurrent, Val(El(delay, "currentDelay")));
                Merge(ref f.DelayActual, Val(El(delay, "actualDelay")));
                // Flight Delay (TTP-FDLY): reportable delay ≥15 min + reason + who it's charged to
                Merge(ref f.ReportableDelay, Val(El(delay, "actualReportableDelay")));
                Merge(ref f.ImpactingCondition, Val(El(delay, "impactingCondition")));
                Merge(ref f.DelayChargeTo, Attr(El(delay, "facilityToCharge"), "atcUnitNameOrAlternate"));
            }
        }
        if (arr is not null)
        {
            Merge(ref f.Dest, Attr(arr, "destinationPointText"));
            Merge(ref f.ArrivalEstTime, NestedTime(El(arr, "runwayArrivalTime"), "estimated"));
            Merge(ref f.ArrivalSpot, Val(El(arr, "actualArrivalSpot")) ?? Attr(El(arr, "predictedArrivalSpot"), "spotRegion"));
            Merge(ref f.TaxiInEst, Val(El(El(arr, "arrivalTaxiTime"), "totalEstimatedTaxiInTime")));
        }
        _dirty[f.Airport] = 1;
    }

    private static void Merge(ref string? field, string? incoming)
    {
        if (!string.IsNullOrWhiteSpace(incoming)) field = incoming;
    }

    private void ProcessAirportInfo(XElement root)
    {
        var apt = Val(El(root, "aerodrome"));
        if (string.IsNullOrEmpty(apt)) return;
        var info = _airportInfo.GetOrAdd(apt!, a => new TfdmAirportInfo { Airport = a });
        info.LastSeen = DateTime.UtcNow;

        // Actual queue lengths. Only those under actualQueueLengths: predictedQueueLengthList holds
        // the same element names per future interval, and reading the whole message mixed them.
        var act = El(root, "actualQueueLengths");
        if (act is not null)
        {
            var (aq, rq) = QueueLengths(act);
            if (rq.Count > 0) info.RunwayQueues = rq;
            if (aq is not null) info.AirportQueue = aq;
            info.QueueTime = Val(El(act, "queueLengthTime")) ?? info.QueueTime;
        }
        var pred = PredictedList(El(root, "predictedQueueLengthList"));
        if (pred.Count > 0) info.PredictedQueues = pred;
        info.Gridlock = Val(El(El(root, "airportPredictedGridlock"), "gridlockState")) ?? info.Gridlock;
        info.GridlockThreshold = Val(El(El(root, "airportPredictedGridlock"), "aircraftCountThreshold")) ?? info.GridlockThreshold;
        info.AmaGridlock = Val(El(El(root, "amaPredictedGridlock"), "gridlockState")) ?? info.AmaGridlock;
        info.AmaGridlockThreshold = Val(El(El(root, "amaPredictedGridlock"), "aircraftCountThreshold")) ?? info.AmaGridlockThreshold;
        info.DepartureDelay = Val(El(root, "airportDepartureDelay")) ?? info.DepartureDelay;
        foreach (var n in root.Descendants().Where(e => e.Name.LocalName.EndsWith("Notification", StringComparison.Ordinal) && e.Value.Trim().Length > 0))
        {
            var text = Val(El(n, "text")) ?? Val(El(n, "notificationText"))
                ?? (n.HasElements
                    ? n.Descendants().Where(x => !x.HasElements).Select(x => x.Value.Trim()).OrderByDescending(x => x.Length).FirstOrDefault()
                    : Val(n));
            if (!string.IsNullOrWhiteSpace(text)) info.Notifications[n.Name.LocalName] = (DateTime.UtcNow, text.Trim());
        }

        // Airport configuration and rates (a separate airportInformationData variant)
        var cfg = El(root, "currentAirportConfiguration");
        if (cfg is not null)
        {
            var c = ReadConfig(cfg);
            info.Current = c;
            info.Config = c.Name ?? info.Config;
            info.Aar = c.Aar ?? info.Aar;
            info.Adr = c.Adr ?? info.Adr;
        }
        var sch = El(root, "scheduledAirportConfigurations");
        if (sch is not null)
            info.Scheduled = sch.Descendants().Where(e => e.Name.LocalName == "scheduledAirportConfiguration")
                .Select(ReadConfig).OrderBy(c => c.Start, StringComparer.Ordinal).ToList();
        var cl = El(root, "closures");
        if (cl is not null)
        {
            info.Closures = cl.Descendants().Where(e => e.Name.LocalName == "closureData").Select(c => new TfdmClosure(
                Val(Child(c, "closureId")), Val(Child(c, "closureName")), SwimServer.TfdmTtp.Enum(Val(Child(c, "closureState"))),
                Val(Child(c, "closureStartTime")), Val(Child(c, "closureEndTime")),
                c.Descendants().Where(e => e.Name.LocalName is "region" or "segment")
                    .Select(e => Attr(e, "name") ?? Val(e)).Where(v => !string.IsNullOrEmpty(v)).Select(v => v!).Distinct().Take(20).ToList(),
                c.Descendants().Where(e => e.Name.LocalName.EndsWith("Regions", StringComparison.Ordinal))
                    .Select(e => e.Name.LocalName[..^7]).Distinct().ToList())).ToList();
            info.ClosedRunways = info.Closures
                .Where(c => c.Kinds.Contains("runway") && c.State is not ("INACTIVE" or "CANCELLED" or "CANCELED"))
                .SelectMany(c => c.Regions).Distinct().ToList();
        }

        var demand = DemandList(root);
        if (demand.Count > 0) info.Demand = demand;
        if (root.Descendants().FirstOrDefault(e => e.Name.LocalName == "delays") is { } dl)
        {
            var rd = dl.Descendants().Where(e => e.Name.LocalName == "runwayDepartureDelay")
                .Select(e => (Rwy: Child(e, "runwayDesignator") is { } r ? Attr(r, "runwayDesignator") ?? Val(r) : null,
                              N: Val(Child(e, "runwayDepartureDelayCount"))))
                .Where(x => !string.IsNullOrEmpty(x.Rwy) && x.N is not null)
                .GroupBy(x => x.Rwy!).ToDictionary(g => g.Key, g => g.First().N!);
            if (rd.Count > 0) info.RunwayDelays = rd;
        }
        _dirty[apt!] = 1;
    }

    /// <summary>TFDM's demand forecast: arrivals and departures per interval for the airport and for
    /// each runway (<c>runwayDemands/runwayDemand</c>). At most 16 intervals.</summary>
    internal static List<TfdmDemand> DemandList(XElement root)
    {
        var list = new List<TfdmDemand>();
        foreach (var d in root.Descendants().Where(e => e.Name.LocalName == "demandInformation").Take(16))
        {
            var ad = El(d, "airportDemandInformation");
            var rwys = d.Descendants().Where(e => e.Name.LocalName == "runwayDemand")
                .Select(r => new TfdmRunwayDemand(
                    (Child(r, "runwayIdentifier") is { } id ? Attr(id, "runwayDesignator") ?? Val(id) : null) ?? "",
                    Int(Val(Child(r, "runwayArrivalDemandCount"))), Int(Val(Child(r, "runwayDepartureDemandCount")))))
                .Where(r => r.Rwy.Length > 0).OrderBy(r => r.Rwy, StringComparer.Ordinal).ToList();
            list.Add(new TfdmDemand(Val(Child(d, "startTime")), Val(Child(d, "endTime")),
                Int(Val(El(ad, "arrivalDemandCount"))), Int(Val(El(ad, "departureDemandCount"))), rwys));
        }
        return list.OrderBy(d => d.Start, StringComparer.Ordinal).ToList();

        // Counts can arrive as decimals.
        static int? Int(string? s) => double.TryParse(s, System.Globalization.CultureInfo.InvariantCulture, out var v) ? (int)Math.Round(v) : null;
    }

    /// <summary>An airport queue count and per-runway counts directly inside one queue-length
    /// block (the runway entries are <c>departureRunwayQueueLength</c> elements, each with a
    /// <c>runwayDesignator</c> and a nested count of the same name).</summary>
    /// <summary>A predicted queue list (airport predictedQueueLengthList, or an SMP's
    /// metered/proposed list): one entry per interval with a startTime, holding the maximum
    /// predicted length for the airport and per runway.</summary>
    internal static List<TfdmPredictedQueue> PredictedList(XElement? list)
    {
        var pred = new List<TfdmPredictedQueue>();
        if (list is null) return pred;
        foreach (var p in list.Elements().Where(e => Child(e, "startTime") is not null))
        {
            var (aq, rq) = QueueLengths(p);
            var st = SwimServer.DepartureQueue.Time(Val(Child(p, "startTime")));
            if (st is null) continue;
            pred.Add(new TfdmPredictedQueue(st.Value, SwimServer.DepartureQueue.Time(Val(Child(p, "endTime"))), aq, rq));
        }
        return pred.OrderBy(p => p.Start).ToList();
    }

    internal static (int? Airport, Dictionary<string, int> Runways) QueueLengths(XElement block)
    {
        int? aq = int.TryParse(Val(Child(block, "departureAirportQueueLength")), out var n0) ? n0 : null;
        var rq = new Dictionary<string, int>(StringComparer.Ordinal);
        foreach (var e in block.Descendants().Where(e => e.Name.LocalName == "departureRunwayQueueLength" && e.HasElements))
        {
            var rwy = Val(Child(e, "runwayDesignator")) ?? Attr(e, "runwayDesignator");
            var len = Val(Child(e, "departureRunwayQueueLength"));
            if (rwy is not null && int.TryParse(len, out var n)) rq[rwy] = n;
        }
        if (aq is null && Child(block, "departureAirportQueueLength") is { HasElements: true } w
            && int.TryParse(Val(Child(w, "departureAirportQueueLength")), out var n1)) aq = n1;
        return (aq, rq);
    }

    private static TfdmConfig ReadConfig(XElement cfg)
    {
        static List<(string Rwy, string Rate)> Rates(XElement? list) =>
            list?.Elements().Where(e => e.Name.LocalName == "runwayRate")
                .Select(r => (Rwy: Attr(Child(r, "runway"), "runwayDesignator") ?? Val(Child(r, "runway")) ?? "",
                              Rate: Val(El(Child(r, "rate"), "aircraftPerHour")) ?? Val(Child(r, "rate")) ?? ""))
                .Where(x => x.Rwy.Length > 0).ToList() ?? new();
        var id = El(cfg, "configId");
        return new TfdmConfig(
            Val(Child(cfg, "configName")), Val(El(id, "identification")), SwimServer.TfdmTtp.Enum(Val(Child(cfg, "configAction"))),
            Val(Child(cfg, "startTime")), Val(Child(cfg, "endTime")),
            Val(El(Child(cfg, "airportArrivalRate"), "aircraftPerHour")),
            Val(El(Child(cfg, "airportDepartureRate"), "aircraftPerHour")),
            Rates(Child(cfg, "runwayArrivalRates")), Rates(Child(cfg, "runwayDepartureRates")),
            Val(Child(cfg, "producer")),
            // Op Cond (VMC/IMC...) is a column of the real table; the element name is not
            // confirmed on the feed, so any child named like operatingCondition is taken.
            Val(cfg.Elements().FirstOrDefault(e => e.Name.LocalName.Contains("operatingCondition", StringComparison.OrdinalIgnoreCase))));
    }

    private void ProcessTmr(XElement root)
    {
        var apt = Val(El(root, "aerodrome"));
        if (string.IsNullOrEmpty(apt)) return;
        var list = _tmis.GetOrAdd(apt!, _ => new ConcurrentDictionary<string, TfdmTmi>());
        foreach (var t in root.Descendants().Where(e => e.Name.LocalName == "tmi"))
        {
            var id = Val(El(El(t, "tfdmTmiId"), "identification"));
            if (id is null) continue;
            var action = Val(El(t, "tmrAction"));
            var status = Val(El(t, "tmiStatus"));
            if (action == "DELETE" || status == "TERMINATED" || status == "EXPIRED")
            {
                list.TryRemove(id, out _);
                continue;
            }
            list[id] = new TfdmTmi
            {
                Id = id,
                Name = Val(El(t, "tmiName")),
                Type = Val(El(t, "tmiType")),
                Status = status,
                ControlledElement = Val(El(t, "controlledElement")),
                Restriction = Val(El(t, "restriction")),
                ProvidingFacility = Val(El(t, "providingFacility")),
                Reason = Val(El(t, "reason")),
                MinutesInTrail = Val(El(t, "minutesInTrailSpacing")),
                MilesInTrail = Val(El(t, "milesInTrailSpacing")),
                StartTime = Val(El(t, "startTime")),
                EndTime = Val(El(t, "endTime")),
                Ufn = Val(El(t, "untilFurtherNotice")) == "true",
                NasElement = Val(El(t, "nasElement")),
                EngineType = Val(El(t, "engineType")),
                ApreqMode = Val(El(t, "apReqMode")),
                AsOne = Val(El(t, "asOne")) == "true",
                ExpectedUpdate = Val(El(t, "expectedUpdate")) == "true",
                Passback = Val(El(t, "passback")),
                RequestingFacility = Val(El(t, "requestingFacility")),
                TbfmApreqProgramId = Val(El(t, "tbfmApreqProgramId")),
                Producer = Val(El(t, "lastProducer")) ?? Val(El(t, "originalProducer")),
                LastSeen = DateTime.UtcNow
            };
        }
        _dirty[apt!] = 1;
    }

    private void ProcessSmp(XElement root)
    {
        var now = DateTime.UtcNow;
        var m = TfdmSmp.Parse(root, now);
        var apt = m.Airport ?? Attr(El(root, "tfdmIdCreatorAirport"), "locationIndicator");
        if (string.IsNullOrEmpty(apt)) return;
        var st = _smp.GetOrAdd(apt!, a => new TfdmSmpState { Airport = a });
        lock (st)
        {
            st.LastSeen = now;
            foreach (var p in m.Programs)
            {
                // A message carrying a program without its flight list keeps the list already held.
                if (p.Flights.Count == 0 && st.Programs.TryGetValue(p.Key, out var prev)) { p.Flights = prev.Flights; p.FlightListTime = prev.FlightListTime; }
                st.Programs[p.Key] = p;
            }
            foreach (var id in m.Deleted)
                foreach (var k in st.Programs.Keys.Where(k => k == id || k.StartsWith(id + "/", StringComparison.Ordinal)).ToList())
                    st.Programs.Remove(k);
            foreach (var (id, _, flights) in m.FlightUpdates)
                if (st.Programs.TryGetValue(id, out var p)) p.Flights = flights;
            if (m.Config is not null) st.Config = m.Config;
            if (m.Scheduled.Count > 0) st.Scheduled = m.Scheduled;
            if (m.Parameters is { Count: > 0 }) st.Parameters = m.Parameters;
            if (m.FixPercent.Count > 0) st.FixPercent = m.FixPercent;
            if (m.UdbPercent.Count > 0) st.UdbPercent = m.UdbPercent;
            foreach (var (kind, text) in m.Notifications)
            {
                st.Notifications.Add((now, kind, text));
                if (st.Notifications.Count > 30) st.Notifications.RemoveAt(0);
            }
        }
        // TMATs from the program's flight list onto the flights, for those TFDM has not sent one on.
        if (_state.TryGetValue(apt!, out var fs))
        {
            var tmats = m.Programs.SelectMany(p => p.Flights).Concat(m.FlightUpdates.SelectMany(u => u.Flights))
                .Where(x => x.Callsign != null && x.Tmat != null)
                .GroupBy(x => x.Callsign!, StringComparer.OrdinalIgnoreCase).ToDictionary(g => g.Key, g => g.Last().Tmat, StringComparer.OrdinalIgnoreCase);
            if (tmats.Count > 0)
                foreach (var f in fs.Values)
                    if (f.Callsign != null && tmats.TryGetValue(f.Callsign, out var t)) f.SmpTmat = t;
        }
        _dirty[apt!] = 1;
    }

    /// <summary>Programs at an airport (LID or ICAO), newest first. Ended programs stay for two
    /// hours so the board can say one just ended.</summary>
    public List<TfdmSmp> SmpsFor(string apt) =>
        SmpStateFor(apt) is { } st ? st.Snapshot().Programs : new List<TfdmSmp>();

    /// <summary>The airport's whole SMP picture: programs, metering configuration, parameters,
    /// notifications. Null when TFDM has sent no SMP message for it since start.</summary>
    public TfdmSmpState? SmpStateFor(string apt)
    {
        var lid = SwimServer.NasRoutes.Lid(apt);
        foreach (var (k, v) in _smp)
            if (SwimServer.NasRoutes.Lid(k) == lid) return v;
        return null;
    }

    /// <summary>One sample a minute per airport: TFDM's own airport and runway queue counts and
    /// the taxiing count derived from timestamps (<see cref="SwimServer.DepartureQueue"/>). This
    /// is the "actual queue length" line of the User Guide's Figure 5; TFDM publishes no history.</summary>
    public void SampleQueues()
    {
        var now = DateTime.UtcNow;
        var keys = new HashSet<string>(_state.Keys);
        foreach (var k in _airportInfo.Keys) keys.Add(k);
        foreach (var apt in keys)
        {
            if (apt == "UNKN") continue;
            _airportInfo.TryGetValue(apt, out var info);
            int taxi = 0;
            var byRwy = new Dictionary<string, int>(StringComparer.Ordinal);
            if (_state.TryGetValue(apt, out var fs))
                foreach (var e in SwimServer.DepartureQueue.Build(fs.Values, now, 1, 0))
                    if (e.Phase == SwimServer.DepartureQueue.Taxi)
                    {
                        taxi++;
                        var r = e.Runway ?? "";
                        byRwy[r] = byRwy.TryGetValue(r, out var c) ? c + 1 : 1;
                    }
            if (taxi == 0 && info?.AirportQueue == null && fs == null) continue;
            var s = new TfdmQueueSample(now, info is not null && (now - info.LastSeen).TotalMinutes < 10 ? info.AirportQueue : null,
                info?.RunwayQueues is { } rq ? new Dictionary<string, int>(rq) : null, taxi, byRwy);
            var h = _queueHist.GetOrAdd(apt, _ => new List<TfdmQueueSample>());
            lock (h)
            {
                h.Add(s);
                var cut = now.AddMinutes(-QueueHistMinutes);
                var drop = 0;
                while (drop < h.Count && h[drop].T < cut) drop++;
                if (drop > 0) h.RemoveRange(0, drop);
            }
        }
    }

    public List<TfdmQueueSample> QueueHistoryFor(string apt)
    {
        var lid = SwimServer.NasRoutes.Lid(apt);
        foreach (var (k, v) in _queueHist)
            if (SwimServer.NasRoutes.Lid(k) == lid) lock (v) return v.ToList();
        return new List<TfdmQueueSample>();
    }

    /// <summary>Every raw time and duration TFDM sent for one callsign, for checking the
    /// <see cref="SwimServer.TfdmTtp"/> rules against the live feed.</summary>
    public List<object> RawTimesFor(string callsign) =>
        FlightsByCallsign(callsign).Select(f =>
        {
            lock (f.Times) lock (f.Durations)
                return (object)new
                {
                    f.TfdmId, f.Airport, f.Origin, f.Dest,
                    times = new SortedDictionary<string, string>(f.Times, StringComparer.Ordinal),
                    durations = new SortedDictionary<string, string>(f.Durations, StringComparer.Ordinal),
                    picked = f.ToJson(),
                };
        }).ToList();

    // ── Timers ───────────────────────────────────────────────────────────────
    public void FlushDirty()
    {
        if (_dirty.IsEmpty) return;
        foreach (var airport in _dirty.Keys.ToArray())
        {
            _dirty.TryRemove(airport, out _);
            if (!_clients.TryGetValue(SwimServer.NasRoutes.Lid(airport), out var ac) || ac.IsEmpty) continue;
            var json = JsonSerializer.SerializeToUtf8Bytes(new WsMsg("snapshot", SnapshotObj(airport)), _jsonOpts);
            foreach (var (_, c) in ac)
                if (c.Ws.State == WebSocketState.Open) c.Enqueue(json);
        }
    }

    public void PurgeStale()
    {
        var cutoff = DateTime.UtcNow.AddMinutes(-30);   // surface records: 30 min without an update
        foreach (var (apt, flights) in _state)
            foreach (var (id, f) in flights)
                if (f.LastSeen < cutoff) flights.TryRemove(id, out _);
        var smpCut = DateTime.UtcNow.AddHours(-2);
        foreach (var (_, st) in _smp)
            lock (st)
                foreach (var (id, p) in st.Programs.ToList())
                    if (p.LastSeen < smpCut && (p.Ended || p.EndTime is null || SwimServer.DepartureQueue.Time(p.EndTime) < DateTime.UtcNow))
                        st.Programs.Remove(id);
        var tmiCut = DateTime.UtcNow.AddHours(-6);
        foreach (var (_, list) in _tmis)
            foreach (var (id, t) in list)
                if (!t.Ufn && t.LastSeen < tmiCut) list.TryRemove(id, out _);
    }

    // ── Clients ──────────────────────────────────────────────────────────────
    /// <summary>Live WebSocket viewers across every airport (the home page's server card sums
    /// these with the other feeds — see SystemStats.Snapshot).</summary>
    public int ClientCount
    {
        get { var n = 0; foreach (var g in _clients.Values) n += g.Count; return n; }
    }

    public string AddClient(string airport, WsClient client)
    {
        var id = Guid.NewGuid().ToString("N");
        _clients.GetOrAdd(SwimServer.NasRoutes.Lid(airport), _ => new ConcurrentDictionary<string, WsClient>())[id] = client;
        client.Enqueue(JsonSerializer.SerializeToUtf8Bytes(new WsMsg("snapshot", SnapshotObj(airport)), _jsonOpts));
        return id;
    }
    public void RemoveClient(string airport, string clientId)
    {
        airport = SwimServer.NasRoutes.Lid(airport);
        if (_clients.TryGetValue(airport, out var ac)) { ac.TryRemove(clientId, out _); if (ac.IsEmpty) _clients.TryRemove(airport, out _); }
    }

    // ── REST ─────────────────────────────────────────────────────────────────
    public object GetDirectory() =>
        _state.Where(kv => !kv.Value.IsEmpty)
            .Select(kv => new { airport = kv.Key, count = kv.Value.Count })
            .OrderByDescending(x => x.count).ToArray();

    public object GetSnapshot(string airport) => SnapshotObj(airport);

    /// <summary>TFDM's own id for an airport given as either LID or ICAO; unchanged when it has none.</summary>
    private string KeyFor(string apt)
    {
        var lid = SwimServer.NasRoutes.Lid(apt);
        return _state.Keys.Concat(_airportInfo.Keys).Concat(_tmis.Keys)
            .FirstOrDefault(k => SwimServer.NasRoutes.Lid(k) == lid) ?? apt;
    }

    /// <summary>Terminal TMRs in force at an airport, one per distinct restriction.</summary>
    public object[] TmisFor(string airport)
    {
        airport = KeyFor(airport);
        return _tmis.TryGetValue(airport, out var tl)
            ? tl.Values
                .GroupBy(t => (t.Name, t.Type, t.ControlledElement, t.Restriction, t.MinutesInTrail, t.MilesInTrail))
                .Select(g => g.OrderByDescending(t => t.LastSeen).ThenByDescending(t => t.StartTime, StringComparer.Ordinal).First())
                .OrderBy(t => t.Name).Select(t => t.ToJson()).ToArray()
            : Array.Empty<object>();
    }

    private object SnapshotObj(string airport)
    {
        airport = KeyFor(airport);
        var flights = _state.TryGetValue(airport, out var fs)
            ? fs.Values.OrderBy(f => f.EstDepartureTime ?? f.OffBlockTime ?? "~").Select(f => f.ToJson()).ToArray()
            : Array.Empty<object>();
        _airportInfo.TryGetValue(airport, out var info);
        // TFDM publishes the same restriction under several tfdmTmiIds, and a reissue often arrives
        // under a new id without the old one being deleted (UFN entries are never aged out), so
        // collapse identical restrictions to the most recently seen record.
        var tmis = TmisFor(airport);
        var smps = SmpsFor(airport).Select(p => p.ToJson()).ToArray();
        var smp = SmpStateFor(airport)?.ToJson();
        return new { airport, flights, info = info?.ToJson(), tmis, smps, smp };
    }

    /// <summary>
    /// Every airport TFDM is currently saying something restrictive about, flattened for the NAS
    /// map's flow overlay. Returns airport -> (config, aar, adr, closures, tmis, queue, gridlock).
    ///
    /// <para>TMIs are collapsed the same way <c>SnapshotObj</c> collapses them, and for the same
    /// reason: TFDM publishes one restriction under several <c>tfdmTmiId</c>s and a reissue
    /// usually arrives under a new id without the old one being deleted, so the raw count
    /// overstates how much is in force. "UFN" entries are never aged out at all.</para>
    /// </summary>
    /// <summary>One airport's TFDM field information (AAR/ADR, config, TFDM's own 15-minute
    /// demand forecast), looked up by LID or ICAO: TFDM keys by ICAO (KATL).</summary>
    /// <summary>LIDs of the airports TFDM publishes a numeric AAR or ADR for.</summary>
    public IEnumerable<string> RatedAirports() =>
        _airportInfo.Where(kv => (int.TryParse(kv.Value.Aar, out var a) && a > 0) || (int.TryParse(kv.Value.Adr, out var d) && d > 0))
            .Select(kv => SwimServer.NasRoutes.Lid(kv.Key));

    public TfdmAirportInfo? InfoFor(string apt)
    {
        var lid = SwimServer.NasRoutes.Lid(apt);
        foreach (var (k, v) in _airportInfo)
            if (SwimServer.NasRoutes.Lid(k) == lid) return v;
        return null;
    }

    /// <summary>One airport's flight records, looked up by LID or ICAO, plus the ICAO key TFDM
    /// uses for it. Empty when TFDM has nothing for the field.</summary>
    public (string? Key, List<TfdmFlight> Flights) FlightsFor(string apt)
    {
        var lid = SwimServer.NasRoutes.Lid(apt);
        foreach (var (k, v) in _state)
            if (SwimServer.NasRoutes.Lid(k) == lid) return (k, v.Values.ToList());
        return (null, new List<TfdmFlight>());
    }

    public Dictionary<string, object> FlowSnapshot()
    {
        var outp = new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase);
        var keys = new HashSet<string>(_airportInfo.Keys, StringComparer.OrdinalIgnoreCase);
        foreach (var k in _tmis.Keys) keys.Add(k);

        foreach (var apt in keys)
        {
            _airportInfo.TryGetValue(apt, out var info);
            var tmis = _tmis.TryGetValue(apt, out var tl)
                ? tl.Values
                    .GroupBy(t => (t.Name, t.Type, t.ControlledElement, t.Restriction, t.MinutesInTrail, t.MilesInTrail))
                    .Select(g => g.OrderByDescending(t => t.LastSeen).First())
                    .ToList()
                : new List<TfdmTmi>();

            outp[apt] = new
            {
                config = info?.Config,
                aar = info?.Aar,
                adr = info?.Adr,
                closed = info?.ClosedRunways,
                gridlock = info?.Gridlock,
                departureDelay = info?.DepartureDelay,
                queue = info?.AirportQueue,
                tmiCount = tmis.Count,
                tmis = tmis.OrderBy(t => t.Name).Take(6).Select(t => new
                {
                    name = t.Name, type = t.Type, element = t.ControlledElement,
                    restriction = t.Restriction, mit = t.MilesInTrail, minit = t.MinutesInTrail,
                    reason = t.Reason, ufn = t.Ufn,
                }).ToArray(),
                ageSec = info is null ? (int?)null : (int)(DateTime.UtcNow - info.LastSeen).TotalSeconds,
            };
        }
        return outp;
    }

    /// <summary>TFDM surface record(s) for a callsign across all airports (for Track-a-Flight).</summary>
    public List<object> FindByCallsign(string callsign) =>
        FlightsByCallsign(callsign).Select(f => f.ToJson()).ToList();

    public List<object> FindByCallsign(string callsign, string? origin, string? dest) =>
        FlightsByCallsign(callsign, origin, dest).Select(f => f.ToJson()).ToList();

    /// <summary>Typed variant for the server-rendered /t text page.</summary>
    public List<TfdmFlight> FlightsByCallsign(string callsign)
    {
        var res = new List<TfdmFlight>();
        foreach (var (_, fs) in _state)
            foreach (var f in fs.Values)
                if (string.Equals(f.Callsign, callsign, StringComparison.OrdinalIgnoreCase))
                    res.Add(f);
        return res;
    }

    /// <summary>
    /// TFDM flights for a callsign, matched to the current leg (origin/dest). A reused flight
    /// number can carry TFDM records for a previous leg (e.g. the outbound while you're tracking
    /// the return), so prefer records whose origin/dest match the live SFDPS plan. Falls back to
    /// either-side match, then callsign-only, when there's no leg info or no clean match.
    /// </summary>
    public List<TfdmFlight> FlightsByCallsign(string callsign, string? origin, string? dest)
    {
        var all = FlightsByCallsign(callsign);
        if (all.Count <= 1 || (string.IsNullOrEmpty(origin) && string.IsNullOrEmpty(dest))) return all;
        var both = all.Where(f => AirportEq(f.Origin, origin) && AirportEq(f.Dest, dest)).ToList();
        if (both.Count > 0) return both;
        var either = all.Where(f => AirportEq(f.Origin, origin) || AirportEq(f.Dest, dest)).ToList();
        return either.Count > 0 ? either : all;
    }

    // Airport codes match across an ICAO K/P prefix (KDFW == DFW, PHNL == HNL). Empty != empty.
    private static bool AirportEq(string? a, string? b)
    {
        if (string.IsNullOrEmpty(a) || string.IsNullOrEmpty(b)) return false;
        if (a.Equals(b, StringComparison.OrdinalIgnoreCase)) return true;
        static string Bare(string s) => s.Length == 4 && (s[0] is 'K' or 'P' or 'k' or 'p') ? s[1..] : s;
        return Bare(a).Equals(Bare(b), StringComparison.OrdinalIgnoreCase);
    }
}

// ── Models ───────────────────────────────────────────────────────────────────
class TfdmFlight
{
    public string Airport = "", TfdmId = "";
    public string? Callsign, ComputerId, Origin, Dest, FlightState, AtcState, MsgType;
    // SMP: exemption (departure/smpExemptionIndicator, smpExemptionReason) and the TMAT a program's
    // flight list assigned, used when the flight's own message has none.
    public string? SmpExempt, SmpExemptReason, SmpTmat;
    public string? OffBlockTime, ClearanceDeliveryTime, EstDepartureTime, EarliestDepartureTime, ArrivalEstTime;
    public string? RunwayAssigned, RunwayPredicted, RunwayActual, DepartureFix, PredictedSpot, ActualSpot, MoveAreaEntryTime;
    public string? TaxiOutEst, ElapsedTaxi, DelayPredicted, DelayCurrent, DelayActual, DepSeq, ApreqReleaseTime;
    // Flight Delay service (TTP-FDLY) fields + class + arrival-side + departed marker + per-flight TMI
    public string? FlightClass, ReportableDelay, ImpactingCondition, DelayChargeTo;
    public string? RunwayActualEntry, ArrivalSpot, TaxiInEst, TmiType;
    public DateTime LastSeen;
    // Every timestamp / duration under <departure>, keyed by path (see SwimServer.TfdmTtp).
    public readonly Dictionary<string, string> Times = new(StringComparer.Ordinal);
    public readonly Dictionary<string, string> Durations = new(StringComparer.Ordinal);

    T WithTimes<T>(Func<Dictionary<string, string>, T> f) { lock (Times) return f(Times); }
    T WithDurs<T>(Func<Dictionary<string, string>, T> f) { lock (Durations) return f(Durations); }
    public string? Eobt => WithTimes(SwimServer.TfdmTtp.Eobt);
    public string? Tobt => WithTimes(SwimServer.TfdmTtp.Tobt);
    public string? Aobt => WithTimes(SwimServer.TfdmTtp.Aobt);
    public string? Tmat => WithTimes(SwimServer.TfdmTtp.Tmat) ?? SmpTmat;
    public string? QueueEntry => WithTimes(SwimServer.TfdmTtp.QueueEntry);
    public string? RampTransit => WithDurs(SwimServer.TfdmTtp.RampTransit);
    public string? SpotToQueue => WithDurs(SwimServer.TfdmTtp.SpotToQueue);
    public bool IsExempt => SmpExempt is { } x && (x.Equals("true", StringComparison.OrdinalIgnoreCase) || x.Equals("EXEMPT", StringComparison.OrdinalIgnoreCase) || x == "1");
    public string? Ttot => WithTimes(SwimServer.TfdmTtp.Ttot);
    public string? Atot => WithTimes(SwimServer.TfdmTtp.Atot);
    public string? QueueWait => WithDurs(SwimServer.TfdmTtp.QueueWait);
    public string? MeteringHold => WithDurs(SwimServer.TfdmTtp.MeteringHold);

    public object ToJson() => new
    {
        tfdmId = TfdmId, airport = Airport, callsign = Callsign, cid = ComputerId,
        origin = Origin, dest = Dest, state = FlightState, atcState = AtcState, flightClass = FlightClass,
        smpExempt = IsExempt, smpExemptReason = SmpExemptReason, queueEntry = QueueEntry,
        rampTransit = RampTransit, spotToQueue = SpotToQueue,
        offBlock = OffBlockTime, clearance = ClearanceDeliveryTime,
        estDeparture = EstDepartureTime, earliestDeparture = EarliestDepartureTime, arrivalEst = ArrivalEstTime,
        rwyAssigned = RunwayAssigned, rwyPredicted = RunwayPredicted, rwyActual = RunwayActual,
        depFix = DepartureFix, spot = ActualSpot ?? PredictedSpot, moveAreaEntry = MoveAreaEntryTime,
        runwayEntry = RunwayActualEntry, arrivalSpot = ArrivalSpot, taxiInEst = TaxiInEst,
        taxiOutEst = TaxiOutEst, elapsedTaxi = ElapsedTaxi,
        depSeq = DepSeq, apreqRelease = ApreqReleaseTime, tmi = TmiType,
        delay = DelayActual ?? DelayCurrent ?? DelayPredicted,
        reportableDelay = ReportableDelay, delayReason = ImpactingCondition, delayChargeTo = DelayChargeTo,
        eobt = Eobt, tobt = Tobt, aobt = Aobt, tmat = Tmat, ttot = Ttot, atot = Atot,
        queueWait = QueueWait, meteringHold = MeteringHold,
        ageSec = (int)(DateTime.UtcNow - LastSeen).TotalSeconds
    };
}

record TfdmQueueSample(DateTime T, int? AirportQueue, Dictionary<string, int>? RunwayQueues,
    int Taxiing, Dictionary<string, int> TaxiByRunway);

/// <summary>TFDM's own predicted queue for one interval (airportInformationData/
/// predictedQueueLengthList): the "Predicted Queue Length" line of the departure queue graph.</summary>
record TfdmPredictedQueue(DateTime Start, DateTime? End, int? Airport, Dictionary<string, int> Runways);

/// <summary>An airport configuration as TFDM publishes it: name, id, action, start, airport rates
/// and the per-runway arrival and departure rates (the RAR/RDR columns of the Airport
/// Configuration table).</summary>
record TfdmConfig(string? Name, string? Id, string? Action, string? Start, string? End, string? Aar, string? Adr,
    List<(string Rwy, string Rate)> RunwayArr, List<(string Rwy, string Rate)> RunwayDep, string? Producer, string? OpCond = null)
{
    public object ToJson() => new
    {
        name = Name, id = Id, action = Action, start = Start, end = End, aar = Aar, adr = Adr, producer = Producer, opCond = OpCond,
        runways = RunwayArr.Select(r => r.Rwy).Concat(RunwayDep.Select(r => r.Rwy)).Distinct().OrderBy(r => r, StringComparer.Ordinal)
            .Select(r => new
            {
                rwy = r,
                rar = RunwayArr.FirstOrDefault(x => x.Rwy == r).Rate,
                rdr = RunwayDep.FirstOrDefault(x => x.Rwy == r).Rate,
            }),
    };
}

/// <summary>A surface closure (closures/closureData): taxiway, runway or ramp regions.</summary>
record TfdmClosure(string? Id, string? Name, string? State, string? Start, string? End, List<string> Regions, List<string> Kinds);

/// <summary>One interval of TFDM's demand forecast, serialized as is (start, end, arr, dep, runways).</summary>
record TfdmDemand(string? Start, string? End, int? Arr, int? Dep, List<TfdmRunwayDemand> Runways);
record TfdmRunwayDemand(string Rwy, int? Arr, int? Dep);

class TfdmAirportInfo
{
    public string Airport = "";
    public Dictionary<string, int>? RunwayQueues;
    public int? AirportQueue;
    public string? QueueTime;
    public List<TfdmPredictedQueue>? PredictedQueues;
    public string? Gridlock, AmaGridlock, GridlockThreshold, AmaGridlockThreshold, DepartureDelay, Config, Aar, Adr;
    public TfdmConfig? Current;
    public List<TfdmConfig>? Scheduled;
    public List<TfdmClosure>? Closures;
    public List<string>? ClosedRunways;
    public List<TfdmDemand>? Demand;
    public Dictionary<string, string>? RunwayDelays;
    public readonly ConcurrentDictionary<string, (DateTime At, string Text)> Notifications = new();
    public DateTime LastSeen;
    public object ToJson() => new
    {
        airport = Airport, airportQueue = AirportQueue, runwayQueues = RunwayQueues, queueTime = QueueTime,
        predictedQueues = PredictedQueues?.Select(p => new { start = p.Start, end = p.End, airport = p.Airport, runways = p.Runways }),
        gridlock = Gridlock, gridlockThreshold = GridlockThreshold,
        amaGridlock = AmaGridlock, amaGridlockThreshold = AmaGridlockThreshold, departureDelay = DepartureDelay,
        config = Config, aar = Aar, adr = Adr, closedRunways = ClosedRunways, demand = Demand, runwayDelays = RunwayDelays,
        current = Current?.ToJson(), scheduled = Scheduled?.Select(c => c.ToJson()),
        closures = Closures?.Select(c => new { id = c.Id, name = c.Name, state = c.State, start = c.Start, end = c.End, regions = c.Regions, kinds = c.Kinds }),
        notifications = Notifications.Where(n => DateTime.UtcNow - n.Value.At < TimeSpan.FromMinutes(30))
            .Select(n => new { kind = n.Key, text = n.Value.Text, at = n.Value.At }),
        ageSec = (int)(DateTime.UtcNow - LastSeen).TotalSeconds
    };
}

/// <summary>Everything the SMP service has said about one airport.</summary>
class TfdmSmpState
{
    public string Airport = "";
    public readonly Dictionary<string, TfdmSmp> Programs = new(StringComparer.Ordinal);
    public TfdmSmpConfig? Config;
    public List<TfdmSmpConfig> Scheduled = new();
    public Dictionary<string, string>? Parameters;
    public Dictionary<string, string> FixPercent = new(StringComparer.Ordinal);
    public Dictionary<string, string> UdbPercent = new(StringComparer.Ordinal);
    public readonly List<(DateTime At, string Kind, string? Text)> Notifications = new();
    public DateTime LastSeen;

    public (List<TfdmSmp> Programs, TfdmSmpConfig? Config) Snapshot()
    {
        lock (this) return (Programs.Values.OrderByDescending(p => p.LastSeen).ToList(), Config);
    }

    public object ToJson()
    {
        lock (this)
            return new
            {
                airport = Airport,
                programs = Programs.Values.OrderBy(p => p.StartTime, StringComparer.Ordinal).Select(p => p.ToJson()).ToList(),
                config = Config?.ToJson(), scheduled = Scheduled.Select(c => c.ToJson()).ToList(),
                parameters = Parameters, fixPercent = FixPercent, udbPercent = UdbPercent,
                notifications = Notifications.AsEnumerable().Reverse().Select(n => new { at = n.At, kind = n.Kind, text = n.Text }).ToList(),
                ageSec = (int)(DateTime.UtcNow - LastSeen).TotalSeconds,
            };
    }
}

class TfdmTmi
{
    public string Id = "";
    public string? Name, Type, Status, ControlledElement, Restriction, ProvidingFacility, Reason, MinutesInTrail, MilesInTrail, StartTime;
    public string? EndTime, NasElement, EngineType, ApreqMode, Passback, RequestingFacility, TbfmApreqProgramId, Producer;
    public bool Ufn, AsOne, ExpectedUpdate;
    public DateTime LastSeen;
    public object ToJson() => new
    {
        id = Id, name = Name, type = Type, status = Status, controlledElement = ControlledElement,
        restriction = Restriction, providingFacility = ProvidingFacility, reason = Reason,
        minutesInTrail = MinutesInTrail, milesInTrail = MilesInTrail, startTime = StartTime, ufn = Ufn,
        endTime = EndTime, nasElement = NasElement, engineType = EngineType, apreqMode = ApreqMode, asOne = AsOne,
        expectedUpdate = ExpectedUpdate, passback = Passback, requestingFacility = RequestingFacility,
        tbfmApreqProgramId = TbfmApreqProgramId, producer = Producer
    };
}
