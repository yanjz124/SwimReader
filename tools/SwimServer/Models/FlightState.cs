using System.Collections.Concurrent;

namespace SwimServer;

class FlightState
{
    public string Gufi { get; set; } = "";
    public string? FdpsGufi { get; set; }
    public string? Callsign { get; set; }
    public string? ComputerId { get; set; }
    public ConcurrentDictionary<string, string> ComputerIds { get; } = new();
    public string? Operator { get; set; }
    public string? Originator { get; set; }
    public string? FlightStatus { get; set; }
    // See DroppedStatus: when we first got SFDPS's DROPPED for this flight (null otherwise).
    public DateTime? DroppedAt { get; set; }
    // See FlightGroups: the flight this record is a center copy of, whether it represents it,
    // the flight's lifecycle, and its copies ("FAC:gufi") when there is more than one.
    public string? FlightKey { get; set; }
    public bool FlightPrimary { get; set; } = true;
    public string? Lifecycle { get; set; }
    public string[]? FlightCopies { get; set; }
    public string? Origin { get; set; }
    public string? Destination { get; set; }
    public string? AlternateAerodrome { get; set; }
    public string? AircraftType { get; set; }
    public string? Registration { get; set; }
    public string? WakeCategory { get; set; }
    public string? ModeSCode { get; set; }
    /// <summary>A reported Mode S code that differs from <see cref="ModeSCode"/>, and how many
    /// consecutive messages have carried it. See <see cref="ModeSAddress"/>.</summary>
    [System.Text.Json.Serialization.JsonIgnore] public string? ModeSCandidate { get; set; }
    [System.Text.Json.Serialization.JsonIgnore] public int ModeSCandidateCount { get; set; }
    public string? EquipmentQualifier { get; set; }
    public string? AircraftPerformance { get; set; } // ICAO performance category (A-E)
    public string? Squawk { get; set; }            // Current/received beacon code
    public string? AssignedSquawk { get; set; }     // Controller-assigned beacon code (from BA/RE messages)
    public string? FlightRules { get; set; }
    public string? FlightType { get; set; }     // SCHEDULED, NON_SCHEDULED, GENERAL, MILITARY, OTHER
    public string? Route { get; set; }
    public string? OriginalRoute { get; set; }  // First route received (before ATC amendments)
    /// <summary>The <c>arrivalPoint</c> SFDPS last sent. <see cref="Destination"/> is what every
    /// service shows and differs from this only while the route ends at another airport; see
    /// <see cref="RouteDiversion"/>.</summary>
    public string? SfdpsDestination { get; set; }
    /// <summary>The destination this flight had before it changed after departure.</summary>
    public string? DivertedFrom { get; set; }

    /// <summary>Sets <see cref="Destination"/> from the feed's arrival point and the route. Call
    /// when a message carried either. Owner's rule (2027-01-01): a flight whose route ends at
    /// another airport is going there, so that airport is the destination for every service.</summary>
    public void UpdateDestination(string? arrivalPoint = null)
    {
        if (!string.IsNullOrEmpty(arrivalPoint)) SfdpsDestination = arrivalPoint;
        var raw = SfdpsDestination ?? Destination;      // a record restored from before this field
        if (string.IsNullOrEmpty(raw)) return;
        var now = RouteDiversion.DivertTo(Route, OriginalRoute, raw) ?? raw;
        if (now == Destination) return;
        bool departed = !string.IsNullOrEmpty(ActualDepartureTime) || Latitude is not null;
        DivertedFrom = RouteDiversion.DivertedFrom(DivertedFrom, Destination, now, departed);
        Destination = now;
    }
    public string? STAR { get; set; }
    public string? Remarks { get; set; }

    // Altitude
    public double? AssignedAltitude { get; set; }
    public bool AssignedVfr { get; set; }          // true for <vfr/> or <vfrPlus>
    public double? BlockFloor { get; set; }        // block altitude lower bound (feet)
    public double? BlockCeiling { get; set; }      // block altitude upper bound (feet)
    public double? InterimAltitude { get; set; }
    public double? ReportedAltitude { get; set; }
    // First assigned altitude observed (initial flight-plan filing). Never
    // overwritten after first set, so we keep the original even after ATC
    // amends the cleared altitude later. Mirrors how OriginalRoute works.
    public double? OriginalAssignedAltitude { get; set; }
    public bool OriginalAssignedVfr { get; set; }
    // Filed cruise altitude from the pilot's flight plan
    // (field-15 N{TAS}A{alt/100} → SFDPS <requestedAltitude><simple>).
    // Distinct from AssignedAltitude (what ATC has cleared) — used by the
    // flight table to fill a value for PROPOSED plans not yet assigned.
    public double? RequestedAltitude { get; set; }

    // Position
    public double? Latitude { get; set; }
    public double? Longitude { get; set; }
    public double? GroundSpeed { get; set; }
    public double? RequestedSpeed { get; set; }
    public double? TrackVelocityX { get; set; }
    public double? TrackVelocityY { get; set; }

    // Ground distance flown while SFDPS tracked it (sum of position-to-position legs) and the first
    // tracked position. POET's Distance metric compares this with the filed route's length; read
    // when the post-ops leg closes. Not sent to clients.
    [System.Text.Json.Serialization.JsonIgnore] public double FlownNm { get; set; }
    [System.Text.Json.Serialization.JsonIgnore] public double? FirstLat { get; set; }
    [System.Text.Json.Serialization.JsonIgnore] public double? FirstLon { get; set; }

    /// <summary>Adds the leg from the held position to a new one. A jump past 60 NM between two
    /// updates is a bad fix or a re-acquired track, not flying, and is left out.</summary>
    public void AccumulateFlown(double lat, double lon)
    {
        if (Latitude is { } a && Longitude is { } b)
        {
            var nm = NasrService.HaversineNm(a, b, lat, lon);
            if (nm < 60) FlownNm += nm;
        }
        else if (FirstLat == null) { FirstLat = lat; FirstLon = lon; }
    }

    // ERAM position enrichment (from position sub-elements)
    public bool CoastIndicator { get; set; }           // from @coastIndicator on <position>
    public double? TargetLatitude { get; set; }        // ERAM-predicted next position
    public double? TargetLongitude { get; set; }
    public double? TargetAltitude { get; set; }        // ERAM-predicted altitude (feet)

    // Times
    public string? ActualDepartureTime { get; set; }
    public string? ETA { get; set; }
    public string? CoordinationTime { get; set; }
    public string? CoordinationFix { get; set; }
    /// <summary>EDCT (Expected Departure Clearance Time) — assigned by GDP/CTOP/Ground Stop. ISO 8601 string.</summary>
    public string? EdctTime { get; set; }
    /// <summary>The EDCT the flight held when it departed. SFDPS's departure message carries the
    /// actual time and no controlled time, so <see cref="EdctTime"/> goes null at takeoff; without
    /// this, nothing after departure can say what the flight was controlled to.</summary>
    public string? EdctAtDeparture { get; set; }

    /// <summary>Applies one <c>departure/runwayTime</c>: its actual and controlled times, either of
    /// which may be absent. No controlled time means no EDCT now: either the flight has departed
    /// (the message has an actual time, and the EDCT is kept as <see cref="EdctAtDeparture"/>) or
    /// it was released from its program.</summary>
    public void SetRunwayTimes(string? actual, string? controlled)
    {
        if (!string.IsNullOrEmpty(actual)) ActualDepartureTime = actual;
        if (!string.IsNullOrEmpty(controlled)) { EdctTime = controlled; return; }
        if (!string.IsNullOrEmpty(actual) && !string.IsNullOrEmpty(EdctTime)) EdctAtDeparture = EdctTime;
        EdctTime = null;
    }

    // Ownership / handoff
    public string? ReportingFacility { get; set; }
    public string? ControllingFacility { get; set; }
    public string? ControllingSector { get; set; }
    /// <summary>UTC of the last controllingUnit change — i.e. when the current sector took the
    /// handoff. Lets a client that connects (or opens a sector) mid-flight know how long the track
    /// has already been under that sector's control instead of starting the clock at page load.
    /// Persisted in the flight cache so it survives restarts.</summary>
    public DateTime? ControlSince { get; set; }
    public string? HandoffEvent { get; set; }
    public string? HandoffReceiving { get; set; }
    public string? HandoffTransferring { get; set; }
    public string? HandoffAccepting { get; set; }
    public bool HandoffForced { get; set; } // true when handoff accepted via /OK (AH message)

    // Point-out
    public string? PointoutOriginatingUnit { get; set; }
    public string? PointoutReceivingUnit { get; set; }
    public DateTime? PointoutTimestamp { get; set; }

    // Clearance data (from NasClearedFlightInformationType — heading, speed, text)
    public string? ClearanceHeading { get; set; }
    public string? ClearanceSpeed { get; set; }
    public string? ClearanceText { get; set; }
    public string? FourthAdaptedField { get; set; }

    // Traffic Management Initiatives
    public string? TmiIds { get; set; }

    // Datalink / CPDLC
    public string? CommunicationCode { get; set; }
    public string? DataLinkCode { get; set; }
    public string? OtherDataLink { get; set; }
    public string? OtherCommunicationCapabilities { get; set; }
    public string? SELCAL { get; set; }
    public string? NavigationCode { get; set; }
    public string? PBNCode { get; set; }
    public string? SurveillanceCode { get; set; }
    public string? OtherNavigationCapabilities { get; set; }
    public string? OtherSurveillanceCapabilities { get; set; }
    public string? EstimatedElapsedTimes { get; set; }

    // Meta
    public DateTime LastSeen { get; set; }
    public DateTime LastPositionTime { get; set; }
    /// <summary>
    /// The radar fix time from <c>&lt;position positionTime="..."&gt;</c> — when the aircraft was
    /// actually seen, as opposed to <see cref="LastPositionTime"/>, which is when WE received it.
    /// The two diverge by however far behind the feed is, which is exactly what receipt-based
    /// ages cannot show.
    /// </summary>
    public DateTime PositionFixTime { get; set; }
    public string? LastMsgSource { get; set; }

    // Position history (server-side, survives client refresh)
    private readonly List<PositionRecord> _posHistory = new();
    private const int MaxPosHistory = 20;

    /// <summary>
    /// Minimum spacing between history points. ERAM draws one history symbol per radar scan
    /// (~12 s). Tracks covered by more than one sensor get updates every few seconds, which
    /// recorded every one would halve the trail's length for the same history count and bunch
    /// the dots. 9 s keeps one point per scan with room for ordinary 12 s jitter.
    /// </summary>
    public static readonly TimeSpan MinHistorySpacing = TimeSpan.FromSeconds(9);

    public void AddPosition(double lat, double lon, char sym)
    {
        lock (_posHistory)
        {
            if (_posHistory.Count > 0 &&
                DateTime.UtcNow.Ticks - _posHistory[^1].Ticks < MinHistorySpacing.Ticks)
                return;
            _posHistory.Add(new PositionRecord(lat, lon, DateTime.UtcNow.Ticks, sym));
            if (_posHistory.Count > MaxPosHistory) _posHistory.RemoveAt(0);
        }
    }

    public List<PositionRecord> GetPositionHistory()
    {
        lock (_posHistory) { return new(_posHistory); }
    }

    private readonly List<FlightEvent> _events = new();
    private readonly List<FlightEvent> _allEvents = new();
    private const int MaxEvents = 50;
    private const int MaxAllEvents = 100;
    private const int MaxXmlEvents = 20;     // Only keep RawXml on the most recent N events (RawXml dominates per-flight RAM; trimmed for the 3.7 GB Pi)

    public void AddEvent(FlightEvent e)
    {
        lock (_events)
        {
            _events.Add(e);
            if (_events.Count > MaxEvents) _events.RemoveAt(0);
        }
        lock (_allEvents)
        {
            _allEvents.Add(e);
            if (_allEvents.Count > MaxAllEvents) _allEvents.RemoveAt(0);
            // Strip RawXml from older events beyond the most recent MaxXmlEvents with XML
            int kept = 0;
            for (int i = _allEvents.Count - 1; i >= 0; i--)
            {
                if (_allEvents[i].HasXml)
                {
                    if (++kept > MaxXmlEvents) _allEvents[i].RawXml = null;
                }
            }
        }
    }

    public List<FlightEvent> GetEvents()
    {
        lock (_events) { return new(_events); }
    }

    public List<FlightEvent> GetAllEvents()
    {
        lock (_allEvents) { return new(_allEvents); }
    }

    public FlightEvent? GetEvent(int index)
    {
        lock (_allEvents)
        {
            return index >= 0 && index < _allEvents.Count ? _allEvents[index] : null;
        }
    }

    /// <summary>Stored messages and the bytes they take (compressed).</summary>
    internal (int Count, long Bytes) XmlHeld()
    {
        lock (_allEvents) return (_allEvents.Count(e => e.HasXml), _allEvents.Sum(e => (long)e.XmlBytes));
    }

    public int AllEventCount { get { lock (_allEvents) { return _allEvents.Count; } } }

    public void RestorePosition(PositionRecord rec)
    {
        lock (_posHistory) { _posHistory.Add(rec); }
    }

    /// Backfill FlightType from stored FH events — tries RawXml first, then summary text
    public void BackfillFromEvents()
    {
        if (FlightType is not null) return;
        lock (_allEvents)
        {
            foreach (var e in _allEvents)
            {
                if (e.Source != "FH") continue;
                // Try RawXml first (available before cache save, gone after restore)
                if (e.HasXml)
                {
                    try
                    {
                        var doc = System.Xml.Linq.XDocument.Parse(e.RawXml!);
                        var flight = doc.Descendants().FirstOrDefault(x => x.Name.LocalName == "flight");
                        var ft = flight?.Attribute("flightType")?.Value;
                        if (!string.IsNullOrEmpty(ft)) { FlightType = ft; return; }
                    }
                    catch { }
                }
                // Fallback: parse from summary text "[SCHEDULED]", "[NON_SCHEDULED]", etc.
                var match = System.Text.RegularExpressions.Regex.Match(e.Summary, @"\[([A-Z_]+)\]");
                if (match.Success) { FlightType = match.Groups[1].Value; return; }
            }
        }
    }

    public FlightSnapshot ToSnapshot() => new()
    {
        Gufi = Gufi, FdpsGufi = FdpsGufi, Callsign = Callsign,
        ComputerId = ComputerId,
        ComputerIds = ComputerIds.IsEmpty ? null : new Dictionary<string, string>(ComputerIds),
        Operator = Operator, Originator = Originator, FlightStatus = FlightStatus,
        Origin = Origin, Destination = Destination, SfdpsDestination = SfdpsDestination, DivertedFrom = DivertedFrom,
        AlternateAerodrome = AlternateAerodrome, AircraftType = AircraftType,
        Registration = Registration, WakeCategory = WakeCategory,
        ModeSCode = ModeSCode, EquipmentQualifier = EquipmentQualifier, AircraftPerformance = AircraftPerformance,
        Squawk = Squawk, AssignedSquawk = AssignedSquawk, FlightRules = FlightRules, FlightType = FlightType,
        Route = Route, OriginalRoute = OriginalRoute, STAR = STAR, Remarks = Remarks,
        AssignedAltitude = AssignedAltitude, AssignedVfr = AssignedVfr,
        BlockFloor = BlockFloor, BlockCeiling = BlockCeiling,
        OriginalAssignedAltitude = OriginalAssignedAltitude, OriginalAssignedVfr = OriginalAssignedVfr,
        RequestedAltitude = RequestedAltitude,
        InterimAltitude = InterimAltitude, ReportedAltitude = ReportedAltitude,
        Latitude = Latitude, Longitude = Longitude,
        GroundSpeed = GroundSpeed, RequestedSpeed = RequestedSpeed,
        TrackVelocityX = TrackVelocityX, TrackVelocityY = TrackVelocityY,
        ActualDepartureTime = ActualDepartureTime, ETA = ETA, EdctTime = EdctTime, EdctAtDeparture = EdctAtDeparture,
        CoordinationTime = CoordinationTime, CoordinationFix = CoordinationFix,
        ReportingFacility = ReportingFacility,
        ControllingFacility = ControllingFacility, ControllingSector = ControllingSector,
        ControlSince = ControlSince,
        HandoffEvent = HandoffEvent, HandoffReceiving = HandoffReceiving,
        HandoffTransferring = HandoffTransferring, HandoffAccepting = HandoffAccepting,
        HandoffForced = HandoffForced,
        PointoutOriginatingUnit = PointoutOriginatingUnit, PointoutReceivingUnit = PointoutReceivingUnit,
        ClearanceHeading = ClearanceHeading, ClearanceSpeed = ClearanceSpeed,
        ClearanceText = ClearanceText, FourthAdaptedField = FourthAdaptedField,
        TmiIds = TmiIds,
        CommunicationCode = CommunicationCode, DataLinkCode = DataLinkCode,
        OtherDataLink = OtherDataLink, OtherCommunicationCapabilities = OtherCommunicationCapabilities,
        SELCAL = SELCAL,
        NavigationCode = NavigationCode, PBNCode = PBNCode, SurveillanceCode = SurveillanceCode,
        OtherNavigationCapabilities = OtherNavigationCapabilities,
        OtherSurveillanceCapabilities = OtherSurveillanceCapabilities,
        EstimatedElapsedTimes = EstimatedElapsedTimes,
        LastSeen = LastSeen, LastMsgSource = LastMsgSource,
        PosHistory = GetPositionHistory(),
        Events = GetEvents()
    };

    public static FlightState FromSnapshot(FlightSnapshot s)
    {
        var f = new FlightState
        {
            Gufi = s.Gufi, FdpsGufi = s.FdpsGufi, Callsign = s.Callsign,
            ComputerId = s.ComputerId,
            Operator = s.Operator, Originator = s.Originator, FlightStatus = s.FlightStatus,
            Origin = s.Origin, Destination = s.Destination, SfdpsDestination = s.SfdpsDestination, DivertedFrom = s.DivertedFrom,
            AlternateAerodrome = s.AlternateAerodrome, AircraftType = s.AircraftType,
            Registration = s.Registration, WakeCategory = s.WakeCategory,
            ModeSCode = s.ModeSCode, EquipmentQualifier = s.EquipmentQualifier, AircraftPerformance = s.AircraftPerformance,
            Squawk = s.Squawk, AssignedSquawk = s.AssignedSquawk, FlightRules = s.FlightRules, FlightType = s.FlightType,
            Route = s.Route, OriginalRoute = s.OriginalRoute, STAR = s.STAR, Remarks = s.Remarks,
            AssignedAltitude = s.AssignedAltitude, AssignedVfr = s.AssignedVfr,
            BlockFloor = s.BlockFloor, BlockCeiling = s.BlockCeiling,
            OriginalAssignedAltitude = s.OriginalAssignedAltitude, OriginalAssignedVfr = s.OriginalAssignedVfr,
            RequestedAltitude = s.RequestedAltitude,
            InterimAltitude = s.InterimAltitude, ReportedAltitude = s.ReportedAltitude,
            Latitude = s.Latitude, Longitude = s.Longitude,
            GroundSpeed = s.GroundSpeed, RequestedSpeed = s.RequestedSpeed,
            TrackVelocityX = s.TrackVelocityX, TrackVelocityY = s.TrackVelocityY,
            ActualDepartureTime = s.ActualDepartureTime, ETA = s.ETA, EdctTime = s.EdctTime, EdctAtDeparture = s.EdctAtDeparture,
            CoordinationTime = s.CoordinationTime, CoordinationFix = s.CoordinationFix,
            ReportingFacility = s.ReportingFacility,
            ControllingFacility = s.ControllingFacility, ControllingSector = s.ControllingSector,
            ControlSince = s.ControlSince,
            HandoffEvent = s.HandoffEvent, HandoffReceiving = s.HandoffReceiving,
            HandoffTransferring = s.HandoffTransferring, HandoffAccepting = s.HandoffAccepting,
            HandoffForced = s.HandoffForced,
            PointoutOriginatingUnit = s.PointoutOriginatingUnit, PointoutReceivingUnit = s.PointoutReceivingUnit,
            ClearanceHeading = s.ClearanceHeading, ClearanceSpeed = s.ClearanceSpeed,
            ClearanceText = s.ClearanceText, FourthAdaptedField = s.FourthAdaptedField,
            TmiIds = s.TmiIds,
            CommunicationCode = s.CommunicationCode, DataLinkCode = s.DataLinkCode,
            OtherDataLink = s.OtherDataLink, OtherCommunicationCapabilities = s.OtherCommunicationCapabilities,
            SELCAL = s.SELCAL,
            NavigationCode = s.NavigationCode, PBNCode = s.PBNCode, SurveillanceCode = s.SurveillanceCode,
            OtherNavigationCapabilities = s.OtherNavigationCapabilities,
            OtherSurveillanceCapabilities = s.OtherSurveillanceCapabilities,
            EstimatedElapsedTimes = s.EstimatedElapsedTimes,
            LastSeen = s.LastSeen, LastMsgSource = s.LastMsgSource,
            LastPositionTime = s.Latitude.HasValue ? s.LastSeen : default
        };
        if (s.ComputerIds is not null)
            foreach (var kv in s.ComputerIds) f.ComputerIds[kv.Key] = kv.Value;
        if (s.PosHistory is not null)
            foreach (var p in s.PosHistory) f.RestorePosition(p);
        if (s.Events is not null)
            foreach (var e in s.Events) f.AddEvent(e);
        return f;
    }

    // LADD: mask identity for public output. _ladd == blocked && !reveal.
    public object ToSummary(bool includeHistory = false, bool reveal = false, int historyMax = int.MaxValue)
    {
        bool _ladd = LaddService.ShouldMask(Callsign, Registration, reveal, ModeSCode);
        return new
        {
            Gufi,
            Callsign = _ladd ? LaddService.Label : Callsign,
            ComputerId,
            ComputerIds = ComputerIds.IsEmpty ? null : new Dictionary<string, string>(ComputerIds),
            Operator = _ladd ? null : Operator,
            Originator, FlightStatus = DroppedStatus.Display(this, DateTime.UtcNow),
            StatusInferred = DroppedStatus.StillTracked(this, DateTime.UtcNow) ? true : (bool?)null,
            FlightKey, Lifecycle,
            FlightPrimary = FlightPrimary ? (bool?)null : false,      // only send when false
            FlightCopies,
            Origin, Destination, DivertedFrom, AircraftType, WakeCategory,
            AssignedAltitude, AssignedVfr, BlockFloor, BlockCeiling,
            InterimAltitude, ReportedAltitude,
            Latitude, Longitude, GroundSpeed, Squawk, AssignedSquawk,
            TrackVelocityX, TrackVelocityY,
            CoastIndicator = CoastIndicator ? true : (bool?)null,       // only send when true
            TargetLatitude, TargetLongitude, TargetAltitude,
            ControllingFacility, ControllingSector,
            // Seconds the current sector has held the track. Sent as an age (not a
            // timestamp) so it stays correct across clock skew, like PosAge.
            ControlAgeSec = ControlSince.HasValue ? (int)(DateTime.UtcNow - ControlSince.Value).TotalSeconds : (int?)null,
            ReportingFacility,
            HandoffEvent, HandoffReceiving, HandoffTransferring, HandoffAccepting, HandoffForced,
            PointoutOriginatingUnit, PointoutReceivingUnit,
            ClearanceHeading, ClearanceSpeed, ClearanceText,
            DataLinkCode, OtherDataLink,
            OriginalAssignedAltitude, OriginalAssignedVfr,
            RequestedAltitude,
            Route, OriginalRoute, FlightRules, FlightType, STAR, Remarks,
            Registration = _ladd ? null : Registration,
            EquipmentQualifier, AircraftPerformance, RequestedSpeed,
            OtherNavigationCapabilities, OtherSurveillanceCapabilities, EstimatedElapsedTimes,
            CoordinationFix, CoordinationTime,
            ETA, ActualDepartureTime, EdctTime,
            LastMsgSource,
            LastSeen = LastSeen.ToString("HH:mm:ss"),
            PosAge = LastPositionTime == default ? (int?)null : (int)(DateTime.UtcNow - LastPositionTime).TotalSeconds,
            // Age of the radar fix itself. PosAge minus FixAge is the feed's lag; display logic still
            // runs off PosAge so that coast/extrapolation behavior is unchanged by this field.
            FixAge = PositionFixTime == default ? (int?)null : (int)(DateTime.UtcNow - PositionFixTime).TotalSeconds,
            // RVSM approval and ADS-B out from the plan, for the ERAM scope's Non-RVSM and Non-ADS-B
            // indicators (TI 6110.100 4.12, 4.2.5). Null when the plan does not say.
            Rvsm = EdstLists.IsRvsm(CommunicationCode, NavigationCode),
            Adsb = EdstLists.HasAdsb(SurveillanceCode),
            History = includeHistory ? HistoryWithAge(historyMax) : null
        };
    }

    /// <summary>
    /// Lean per-batch projection for replay RECORDING (1 Hz). Carries only the volatile fields
    /// (position/altitude/velocity/handoff/clearance/ownership/status) plus the small data-block
    /// essentials, and drops the heavy, near-static fields — route, originalRoute, computerIds,
    /// nav/surveillance capabilities, estimatedElapsedTimes, equipment, registration, times, etc.
    /// Those are delivered by the full <see cref="ToSummary"/> snapshot every 5 minutes (and the
    /// incident slicer always includes the preceding snapshot), and the replay client merges
    /// batches onto that snapshot, so a batch never needs to repeat them every second. Combined
    /// with the recorder's WhenWritingNull, this shrinks the ERAM replay files ~3x — the difference
    /// between an incident slice that decompresses on the Pi and one that hangs. Masked like
    /// ToSummary so replay can never leak a LADD identity.
    /// </summary>
    public object ToReplaySummary()
    {
        bool _ladd = LaddService.ShouldMask(Callsign, Registration, false, ModeSCode);
        return new
        {
            Gufi,
            Callsign = _ladd ? LaddService.Label : Callsign,
            Destination,
            // Origin and type feed the /heatmap inbound/outbound/helicopter coloring. Masked with
            // the callsign: a LADD aircraft's type and origin narrow down who it is.
            Origin = _ladd ? null : Origin,
            AircraftType = _ladd ? null : AircraftType,
            FlightRules = _ladd ? null : FlightRules,
            AssignedAltitude, AssignedVfr, BlockFloor, BlockCeiling,
            InterimAltitude, ReportedAltitude,
            Latitude, Longitude, GroundSpeed, Squawk, AssignedSquawk,
            TrackVelocityX, TrackVelocityY,
            CoastIndicator = CoastIndicator ? true : (bool?)null,
            TargetLatitude, TargetLongitude, TargetAltitude,
            ControllingFacility, ControllingSector,
            ControlAgeSec = ControlSince.HasValue ? (int)(DateTime.UtcNow - ControlSince.Value).TotalSeconds : (int?)null,
            ReportingFacility,
            HandoffEvent, HandoffReceiving, HandoffTransferring, HandoffAccepting, HandoffForced,
            PointoutOriginatingUnit, PointoutReceivingUnit,
            ClearanceHeading, ClearanceSpeed, ClearanceText,
            FlightStatus = DroppedStatus.Display(this, DateTime.UtcNow),
            SfdpsStatus = FlightStatus,
            StatusInferred = DroppedStatus.StillTracked(this, DateTime.UtcNow) ? true : (bool?)null,
            FlightKey, Lifecycle,
            FlightPrimary = FlightPrimary ? (bool?)null : false,      // only send when false
            FlightCopies,
            LastSeen = LastSeen.ToString("HH:mm:ss"),
            PosAge = LastPositionTime == default ? (int?)null : (int)(DateTime.UtcNow - LastPositionTime).TotalSeconds,
            // Age of the radar fix itself. PosAge minus FixAge is the feed's lag; display logic still
            // runs off PosAge so that coast/extrapolation behavior is unchanged by this field.
            FixAge = PositionFixTime == default ? (int?)null : (int)(DateTime.UtcNow - PositionFixTime).TotalSeconds,
        };
    }

    /// <summary>
    /// Position trail, newest last. <paramref name="max"/> keeps only the newest N points.
    ///
    /// The WS snapshot passes <see cref="WsHistoryPoints"/> because the ERAM scope cannot draw
    /// more: it truncates to MAX_HISTORY (slider max 10) the moment a batch arrives, and its
    /// render cutoff is MAX_HISTORY x 12 s besides. We stored and shipped 20, so roughly half of
    /// the largest field in the payload was parsed and thrown away.
    ///
    /// Everything else stays unbounded on purpose: ToDetail is one flight on demand, and the
    /// flight-history archive (HistoryRoutes) keeps the full trail it always has.
    /// </summary>
    public const int WsHistoryPoints = 10;

    private object[] HistoryWithAge(int max = int.MaxValue)
    {
        var nowTicks = DateTime.UtcNow.Ticks;
        var hist = GetPositionHistory();
        if (hist.Count > max) hist = hist.GetRange(hist.Count - max, max);
        return hist.Select(h => new
        {
            h.Lat, h.Lon, Sym = h.Sym.ToString(),
            Age = (int)((nowTicks - h.Ticks) / TimeSpan.TicksPerSecond)
        }).ToArray();
    }

    public object ToDetail(bool reveal = false)
    {
        bool _ladd = LaddService.ShouldMask(Callsign, Registration, reveal, ModeSCode);
        List<object> allEvents;
        lock (_allEvents)
        {
            allEvents = _allEvents.Select((e, i) => (object)new
            {
                index = i, e.Time, e.Source, e.Center, e.Summary,
                hasXml = e.HasXml
            }).ToList();
        }
        return new
        {
            Gufi, FdpsGufi,
            Callsign = _ladd ? LaddService.Label : Callsign,
            ComputerId,
            ComputerIds = ComputerIds.IsEmpty ? null : new Dictionary<string, string>(ComputerIds),
            Operator = _ladd ? null : Operator,
            Originator, FlightStatus,
            Origin, Destination, DivertedFrom,
            // Set only while our destination is the route's and not the feed's.
            SfdpsDestination = SfdpsDestination == Destination ? null : SfdpsDestination,
            AlternateAerodrome, AircraftType,
            Registration = _ladd ? null : Registration,
            WakeCategory,
            ModeSCode = _ladd ? null : ModeSCode,
            EquipmentQualifier, AircraftPerformance, Squawk, AssignedSquawk, FlightRules, FlightType,
            Route, OriginalRoute, STAR, Remarks,
            AssignedAltitude, AssignedVfr, BlockFloor, BlockCeiling,
            OriginalAssignedAltitude, OriginalAssignedVfr,
            RequestedAltitude,
            InterimAltitude, ReportedAltitude,
            Latitude, Longitude, GroundSpeed, RequestedSpeed,
            ActualDepartureTime, ETA, EdctTime, CoordinationTime, CoordinationFix,
            ReportingFacility, ControllingFacility, ControllingSector,
            HandoffEvent, HandoffReceiving, HandoffTransferring, HandoffAccepting, HandoffForced,
            PointoutOriginatingUnit, PointoutReceivingUnit,
            ClearanceHeading, ClearanceSpeed, ClearanceText, FourthAdaptedField, TmiIds,
            CommunicationCode, DataLinkCode, OtherDataLink, OtherCommunicationCapabilities, SELCAL,
            NavigationCode, PBNCode, SurveillanceCode,
            OtherNavigationCapabilities, OtherSurveillanceCapabilities, EstimatedElapsedTimes,
            LastMsgSource, LastSeen = LastSeen.ToString("o"),
            Events = allEvents,
            History = HistoryWithAge()
        };
    }
}

class FlightEvent
{
    public string Time { get; set; } = "";
    public string Source { get; set; } = "";
    public string Center { get; set; } = "";
    public string Summary { get; set; } = "";

    // Held compressed. This is the largest thing kept per flight (up to MaxXmlEvents messages each)
    // and it is only read when someone opens one event, so it is unpacked on demand.
    private byte[]? _xml;

    [System.Text.Json.Serialization.JsonIgnore]
    public bool HasXml => _xml is not null;

    /// <summary>Bytes actually held for the message, for <c>/api/debug/memory</c>.</summary>
    internal int XmlBytes => _xml?.Length ?? 0;

    [System.Text.Json.Serialization.JsonIgnore]
    public string? RawXml
    {
        get => _xml is { } packed ? TextPacker.Unpack(packed) : null;
        set => _xml = value is null ? null : TextPacker.Pack(value);
    }
}

class FlightSnapshot
{
    public string Gufi { get; set; } = "";
    public string? FdpsGufi { get; set; }
    public string? Callsign { get; set; }
    public string? ComputerId { get; set; }
    public Dictionary<string, string>? ComputerIds { get; set; }
    public string? Operator { get; set; }
    public string? Originator { get; set; }
    public string? FlightStatus { get; set; }
    public string? Origin { get; set; }
    public string? Destination { get; set; }
    public string? SfdpsDestination { get; set; }
    public string? DivertedFrom { get; set; }
    public string? AlternateAerodrome { get; set; }
    public string? AircraftType { get; set; }
    public string? Registration { get; set; }
    public string? WakeCategory { get; set; }
    public string? ModeSCode { get; set; }
    public string? EquipmentQualifier { get; set; }
    public string? AircraftPerformance { get; set; }
    public string? Squawk { get; set; }
    public string? AssignedSquawk { get; set; }
    public string? FlightRules { get; set; }
    public string? FlightType { get; set; }
    public string? Route { get; set; }
    public string? OriginalRoute { get; set; }
    public string? STAR { get; set; }
    public string? Remarks { get; set; }
    public double? AssignedAltitude { get; set; }
    public bool AssignedVfr { get; set; }
    public double? BlockFloor { get; set; }
    public double? BlockCeiling { get; set; }
    public double? OriginalAssignedAltitude { get; set; }
    public bool OriginalAssignedVfr { get; set; }
    public double? RequestedAltitude { get; set; }
    public double? InterimAltitude { get; set; }
    public double? ReportedAltitude { get; set; }
    public double? Latitude { get; set; }
    public double? Longitude { get; set; }
    public double? GroundSpeed { get; set; }
    public double? RequestedSpeed { get; set; }
    public double? TrackVelocityX { get; set; }
    public double? TrackVelocityY { get; set; }
    public string? ActualDepartureTime { get; set; }
    public string? ETA { get; set; }
    public string? EdctTime { get; set; }
    public string? EdctAtDeparture { get; set; }
    public string? CoordinationTime { get; set; }
    public string? CoordinationFix { get; set; }
    public string? ReportingFacility { get; set; }
    public string? ControllingFacility { get; set; }
    public string? ControllingSector { get; set; }
    public DateTime? ControlSince { get; set; }
    public string? HandoffEvent { get; set; }
    public string? HandoffReceiving { get; set; }
    public string? HandoffTransferring { get; set; }
    public string? HandoffAccepting { get; set; }
    public bool HandoffForced { get; set; }
    public string? PointoutOriginatingUnit { get; set; }
    public string? PointoutReceivingUnit { get; set; }
    public string? ClearanceHeading { get; set; }
    public string? ClearanceSpeed { get; set; }
    public string? ClearanceText { get; set; }
    public string? FourthAdaptedField { get; set; }
    public string? TmiIds { get; set; }
    public string? CommunicationCode { get; set; }
    public string? DataLinkCode { get; set; }
    public string? OtherDataLink { get; set; }
    public string? OtherCommunicationCapabilities { get; set; }
    public string? SELCAL { get; set; }
    public string? NavigationCode { get; set; }
    public string? PBNCode { get; set; }
    public string? SurveillanceCode { get; set; }
    public string? OtherNavigationCapabilities { get; set; }
    public string? OtherSurveillanceCapabilities { get; set; }
    public string? EstimatedElapsedTimes { get; set; }
    public DateTime LastSeen { get; set; }
    public string? LastMsgSource { get; set; }
    public List<PositionRecord>? PosHistory { get; set; }
    public List<FlightEvent>? Events { get; set; }
}

class FlightCache
{
    public DateTime SavedAt { get; set; }
    public List<FlightSnapshot> Flights { get; set; } = new();
}
