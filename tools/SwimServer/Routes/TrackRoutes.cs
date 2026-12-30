using System.Net;
using System.Text;

namespace SwimServer;

/// <summary>
/// Aggregates everything the server knows about a single callsign across every data source —
/// SFDPS en-route, TFMS flow, EDCT, TDLS/CPDLC, TAIS/STARS terminal, ASDE-X surface — for the
/// mobile "track my flight" page at /track. One GET returns a combined JSON snapshot; the page
/// polls it. A callsign can appear as several SFDPS GUFIs (one per ARTCC tracking it).
/// </summary>
static class TrackRoutes
{
    public static void Register(WebApplication app, ServerContext ctx)
    {
        app.MapGet("/api/track/{callsign}", (string callsign, HttpContext http) =>
        {
            var typed = (callsign ?? "").Trim().ToUpperInvariant();
            if (typed.Length == 0) return Results.BadRequest(new { error = "empty callsign" });
            var reveal = LaddService.Reveal(http);

            // LADD: a direct lookup of a blocked aircraft is itself identifying — don't confirm it
            // exists or return any of its data (unless the bypass is present). The typed text is
            // checked as BOTH a callsign and a registration, since either can be the blocked id.
            if (LaddService.ShouldMask(typed, typed, reveal))
                return Results.Json(new { callsign = typed, found = false, ladd = true }, ctx.JsonOpts);

            // A tail number resolves to whatever that aircraft is flying as now.
            callsign = Resolve(ctx, typed);
            var resolvedFrom = callsign == typed ? null : typed;
            // Re-check against the resolved callsign — the tail itself may be unblocked while the
            // flight it is operating is not.
            if (resolvedFrom != null && LaddService.ShouldMask(callsign, typed, reveal))
                return Results.Json(new { callsign = typed, found = false, ladd = true }, ctx.JsonOpts);

            // Frequency lookup for any "FAC/SECTOR": exact match, else (STARS TCPs like
            // "3B") retry with the trailing sub-position letter stripped → "FAC/3".
            Func<string, string?> lookupFreq = key =>
            {
                return FreqOf(ctx, key);
            };
            Func<string?, string?, string?> secFreq = (fac, sec) =>
                (!string.IsNullOrEmpty(fac) && !string.IsNullOrEmpty(sec)) ? lookupFreq(fac + "/" + sec) : null;

            // freqs: every sector referenced anywhere (controlling, handoff, point-out,
            // STARS owner) → freq. The page appends it wherever a "FAC/SECTOR" is shown.
            var freqs = new Dictionary<string, string>();
            void AddFreqKey(string? key)
            {
                if (string.IsNullOrEmpty(key) || freqs.ContainsKey(key)) return;
                var v = lookupFreq(key.Trim());
                if (v != null) freqs[key.Trim()] = v;
            }

            // SFDPS — en-route flight(s). Multiple GUFIs possible (one per ARTCC).
            var sfdps = new List<object>();
            string? edct = null;
            var hoEvents = new List<(string time, string source, string center, string summary)>();
            // Ordered by the SAME rule BestFlight uses, so sfdps[0] is the record representing the
            // current leg rather than whatever the ConcurrentDictionary happened to enumerate
            // first. The bot picks via BestFlight while /track's hero reads sfdps[0], so an
            // unordered array let the two describe the same flight differently — measured on
            // NJZ196, whose array led with a DROPPED record at 34,000 ft and a 495-second-old
            // position while the live ACTIVE record sat behind it at 20,500 ft, 6 seconds old.
            // 12 of 237 en-route callsigns carry several GUFIs and 2 of those were mis-ordered.
            foreach (var f in CurrentLegFirst(Matching(ctx, callsign)))
            {
                // Map SFDPS TRACON NAS codes (e.g. ORT) to real ids (C90), scoped by reporting ARTCC.
                var ctrlTracon = ResolveTracon(ctx, f.ReportingFacility, f.ControllingFacility);
                var ctrlFac = ctrlTracon ?? f.ControllingFacility;
                string? hoFreq = null, hoRecvMapped = null;
                if (!string.IsNullOrEmpty(f.HandoffReceiving))
                {
                    var (recvText, recvTracon) = MapFacToken(ctx, f.ReportingFacility, f.HandoffReceiving);
                    hoRecvMapped = recvTracon != null ? recvText : null;
                    var hp = recvText.Split('/'); if (hp.Length == 2) hoFreq = secFreq(hp[0], hp[1]);
                }
                sfdps.Add(SfdpsProjection(f, secFreq(ctrlFac, f.ControllingSector), hoFreq, ctrlTracon, hoRecvMapped));
                if (!string.IsNullOrEmpty(ctrlFac) && !string.IsNullOrEmpty(f.ControllingSector)) AddFreqKey(ctrlFac + "/" + f.ControllingSector);
                foreach (var u in new[] { f.HandoffReceiving, hoRecvMapped, f.HandoffTransferring, f.PointoutOriginatingUnit, f.PointoutReceivingUnit })
                    if (!string.IsNullOrEmpty(u)) foreach (var part in u.Split(',')) AddFreqKey(part);
                if (edct is null && !string.IsNullOrEmpty(f.EdctTime)) edct = f.EdctTime;
                foreach (var e in f.GetAllEvents())
                    if (HandoffSources.Contains(e.Source))
                        hoEvents.Add((e.Time, e.Source, e.Center, e.Summary));
            }
            // STARS terminal ownership (TAIS owner-TCP) → position frequency, best-effort.
            foreach (var (fac, owner) in ctx.Tais.OwnersByCallsign(callsign)) AddFreqKey(fac + "/" + owner);
            // Handoff/point-out history across all GUFIs — deduped, newest first.
            var handoffHistory = hoEvents
                .GroupBy(x => x.time + "|" + x.source + "|" + x.summary).Select(g => g.First())
                .OrderByDescending(x => x.time)
                .Take(30)
                .Select(x => new { time = x.time, source = x.source, center = x.center, summary = x.summary })
                .ToList();
            // Frequencies for every sector named in the history summaries too.
            foreach (var h in handoffHistory)
                foreach (System.Text.RegularExpressions.Match mm in System.Text.RegularExpressions.Regex.Matches(h.summary ?? "", @"[A-Z]{2,4}/[0-9A-Z]{1,3}"))
                    AddFreqKey(mm.Value);

            var tdls = ctx.Tdls.FindByCallsign(callsign);
            var tais = ctx.Tais.FindByCallsign(callsign);
            var asdex = ctx.Asdex.FindByCallsign(callsign);
            var tfms = ctx.Tfms.GetTrackByCallsign(callsign, LaddService.Reveal(http));
            // Match TFDM to the current leg (origin/dest) — a reused flight number can carry TFDM
            // data for a previous leg. Prefer the live SFDPS record that has both airports.
            var legF = ctx.Flights.Values
                .Where(f => string.Equals(f.Callsign, callsign, StringComparison.OrdinalIgnoreCase) && f.FlightStatus != "CANCELLED")
                .OrderByDescending(f => !string.IsNullOrEmpty(f.Origin) && !string.IsNullOrEmpty(f.Destination) ? 1 : 0)
                .FirstOrDefault();
            var tfdm = ctx.Tfdm.FindByCallsign(callsign, legF?.Origin, legF?.Destination);   // TFDM surface timing (joins to the SFDPS plan)
            // TBFM arrival metering: which centers are scheduling it in, and the hold they assign.
            // Joins by callsign like TFDM does — TBFM's gufi is ERAM's short form, which SFDPS does
            // not publish, so there is no id to match on.
            var tbfm = ctx.Tbfm.TrackSummary(callsign);

            var found = sfdps.Count > 0 || tdls.Count > 0 || tais.Count > 0 || asdex.Count > 0
                        || tfms is not null || tfdm.Count > 0 || tbfm is not null;

            return Results.Json(new
            {
                callsign,
                // Set when a tail number was typed, so the page can say which flight it landed on.
                resolvedFrom,
                found,
                ts = DateTime.UtcNow.ToString("o"),
                sfdps,
                freqs,
                tfms,
                edct,
                handoffHistory,
                tdls,
                tais,
                asdex,
                tfdm,
                tbfm,
            }, ctx.JsonOpts);
        });

        // /t (the ultra-light no-JS text page) is DISABLED — it never solved the problem it was
        // built for (airline "free messaging" wifi blocks every web page, however small; the
        // Telegram bot is the answer there), and its link sat next to the back arrow on a phone
        // where it was mostly hit by accident. Old links redirect to the real page instead of 404ing.
        // TextPage() below is still here: re-register these two routes to bring it back.
        app.MapGet("/t", (HttpContext c) =>
        {
            var cs = (c.Request.Query["cs"].FirstOrDefault() ?? "").Trim();
            return Results.Redirect(cs.Length > 0 ? "/track/" + Uri.EscapeDataString(cs) : "/track");
        });
        app.MapGet("/t/{callsign:regex(^[A-Za-z0-9]+$)}",
            (string callsign) => Results.Redirect("/track/" + Uri.EscapeDataString(callsign)));
    }

    // SFDPS message sources that represent a handoff or point-out event (for the history timeline).
    private static readonly HashSet<string> HandoffSources =
        new(StringComparer.OrdinalIgnoreCase) { "OH", "HP", "AH", "HU", "HX", "HF", "HV", "RH", "DH", "PT", "HT" };

    // Lean per-flight projection (no events/history) with the fields the track page needs:
    // full ICAO flight plan, ownership/handoff, position, clearance, times — enough to render
    // the flight-plan card and the mock ERAM/STARS data blocks.
    private static object SfdpsProjection(FlightState f, string? sectorFreq, string? handoffFreq,
        string? controllingTracon = null, string? handoffReceivingMapped = null) => new
        {
            gufi = f.Gufi, callsign = f.Callsign, cid = f.ComputerId, status = f.FlightStatus,
            sectorFreq, handoffFreq,
            // Real TRACON id for an SFDPS NAS code (null when unmapped/an ARTCC sector); raw code stays in controllingFacility.
            controllingTracon, handoffReceivingMapped,
            cids = f.ComputerIds.IsEmpty ? null : new Dictionary<string, string>(f.ComputerIds),
            // flight plan / identity
            origin = f.Origin, dest = f.Destination, divertTo = f.DivertTo, alternate = f.AlternateAerodrome,
            acType = f.AircraftType, wake = f.WakeCategory, equip = f.EquipmentQualifier,
            registration = f.Registration, rules = f.FlightRules, flightType = f.FlightType,
            route = f.Route, originalRoute = f.OriginalRoute, star = f.STAR, remarks = f.Remarks,
            oper = f.Operator, originator = f.Originator,
            // ICAO field 10/18 capabilities
            pbn = f.PBNCode, nav = f.NavigationCode, comm = f.CommunicationCode, surv = f.SurveillanceCode,
            otherNav = f.OtherNavigationCapabilities, otherComm = f.OtherCommunicationCapabilities,
            otherSurv = f.OtherSurveillanceCapabilities, otherDataLink = f.OtherDataLink,
            dataLink = f.DataLinkCode, selcal = f.SELCAL, perf = f.AircraftPerformance,
            eet = f.EstimatedElapsedTimes,
            // altitude
            assignedAlt = f.AssignedAltitude, assignedVfr = f.AssignedVfr,
            blockFloor = f.BlockFloor, blockCeil = f.BlockCeiling,
            interimAlt = f.InterimAltitude, reportedAlt = f.ReportedAltitude,
            reqAlt = f.RequestedAltitude, reqSpeed = f.RequestedSpeed,
            // position / ownership
            lat = f.Latitude, lon = f.Longitude, gs = f.GroundSpeed,
            reportingFacility = f.ReportingFacility, controllingFacility = f.ControllingFacility,
            controllingSector = f.ControllingSector,
            handoffEvent = f.HandoffEvent, handoffReceiving = f.HandoffReceiving, handoffTransferring = f.HandoffTransferring,
            pointoutOrig = f.PointoutOriginatingUnit, pointoutRecv = f.PointoutReceivingUnit,
            squawk = f.Squawk, assignedSquawk = f.AssignedSquawk, coast = f.CoastIndicator,
            // clearance (HSF)
            clrHeading = f.ClearanceHeading, clrSpeed = f.ClearanceSpeed, clrText = f.ClearanceText,
            // times
            depTime = f.ActualDepartureTime, eta = f.ETA, edct = f.EdctTime,
            coordTime = f.CoordinationTime, coordFix = f.CoordinationFix,
            lastMsg = f.LastMsgSource,
            posAgeSec = f.LastPositionTime == default ? (int?)null : (int)(DateTime.UtcNow - f.LastPositionTime).TotalSeconds,
            lastSeen = f.LastSeen.ToString("o"),
        };

    // Frequency for a "FAC/SECTOR" — ERAM sector (e.g. ZDC/32) or STARS TCP code
    // (subset+sectorId, e.g. PCT/1J), both keyed exactly as vNAS/TAIS report them.
    private static string? FreqOf(ServerContext ctx, string? key)
    {
        if (string.IsNullOrEmpty(key)) return null;
        key = key.Trim();
        if (ctx.SectorFreqs.TryGetValue(key, out var v)) return v;
        // Numeric sectors may differ only by a leading zero (SFDPS "ZOB/01" vs vNAS "ZOB/1").
        var i = key.IndexOf('/');
        if (i > 0 && i < key.Length - 1)
        {
            var fac = key[..i]; var sec = key[(i + 1)..];
            if (sec.Length > 0 && sec.All(char.IsDigit))
            {
                var stripped = sec.TrimStart('0'); if (stripped.Length == 0) stripped = "0";
                foreach (var alt in new[] { stripped, stripped.PadLeft(2, '0') })
                    if (alt != sec && ctx.SectorFreqs.TryGetValue(fac + "/" + alt, out var v2)) return v2;
            }
        }
        return null;
    }

    // Map an SFDPS controlling/handoff facility NAS code (e.g. "ORT") to the real TRACON id ("C90"),
    // scoped by the reporting ARTCC — the code is only unique within that ARTCC's ERAM adaptation.
    // Returns null when unmapped (an ARTCC sector, or a facility the reporting ARTCC didn't adapt).
    private static string? ResolveTracon(ServerContext ctx, string? reportingFacility, string? code) =>
        !string.IsNullOrEmpty(reportingFacility) && !string.IsNullOrEmpty(code)
        && ctx.TraconIds.TryGetValue(reportingFacility + "/" + code, out var id) ? id : null;

    // Rewrite the facility half of a "FAC/SEC" token (e.g. "ORT/1J" → "C90/1J") when it maps to a
    // TRACON; leaves ARTCC sectors and unmapped codes untouched. Returns (display, mapped-or-null).
    private static (string text, string? tracon) MapFacToken(ServerContext ctx, string? reportingFacility, string facSlashSec)
    {
        var i = facSlashSec.IndexOf('/');
        var fac = i > 0 ? facSlashSec[..i] : facSlashSec;
        var tracon = ResolveTracon(ctx, reportingFacility, fac);
        return tracon == null ? (facSlashSec, null) : (tracon + (i > 0 ? facSlashSec[i..] : ""), tracon);
    }

    // Annotate each "FAC/SECTOR" token in free text with its frequency, if known.
    private static string AnnotateFreqs(ServerContext ctx, string? text) =>
        string.IsNullOrEmpty(text) ? "" : System.Text.RegularExpressions.Regex.Replace(
            text, @"[A-Z]{2,4}/[0-9A-Z]{1,3}",
            m => { var f = FreqOf(ctx, m.Value); return f != null ? m.Value + " [" + f + "]" : m.Value; });

    // ── Text-only version (/t) ────────────────────────────────────────────────
    /// <summary>
    /// What a tail number is flying as right now, or null.
    ///
    /// People look a flight up by the aircraft as often as by the trip — "where is N827JB" — and the
    /// search box only understood callsigns. Registration is published by SFDPS and nothing else, so
    /// that's what gets searched; the result is the callsign everything else is then keyed on.
    ///
    /// Only consulted when the input matched no callsign, so a registration that happens to look
    /// like a callsign can never shadow a real flight.
    /// </summary>
    internal static string? CallsignForRegistration(ServerContext ctx, string reg)
    {
        if (reg.Length < 3) return null;
        FlightState? best = null;
        var bestScore = long.MinValue;
        foreach (var f in ctx.Flights.Values)
        {
            if (!string.Equals(f.Registration, reg, StringComparison.OrdinalIgnoreCase)) continue;
            if (f.FlightStatus == "CANCELLED" || string.IsNullOrEmpty(f.Callsign)) continue;
            // A tail flies several legs a day and old records linger for an hour, so prefer the one
            // that is actually moving, then the most recently heard from.
            var score = (f.Latitude != null ? 1L << 62 : 0)
                      + (f.FlightStatus == "ACTIVE" ? 1L << 61 : 0)
                      + Math.Max(f.LastPositionTime.Ticks, f.LastSeen.Ticks);
            if (score > bestScore) { bestScore = score; best = f; }
        }
        return best?.Callsign;
    }

    /// <summary>The typed text resolved to a callsign: itself, or the tail's current flight.</summary>
    internal static string Resolve(ServerContext ctx, string typed) =>
        Matching(ctx, typed).Count > 0 ? typed : (CallsignForRegistration(ctx, typed) ?? typed);

    private static List<FlightState> Matching(ServerContext ctx, string cs) =>
        ctx.Flights.Values.Where(f => string.Equals(f.Callsign, cs, StringComparison.OrdinalIgnoreCase) && f.FlightStatus != "CANCELLED").ToList();

    // The current leg's origin/dest from the live SFDPS plan, so TFDM (and anything else that a
    // reused flight number can mismatch) is matched to the leg being tracked, not a previous one.
    private static (string? origin, string? dest) LegOf(List<FlightState> flights)
    {
        var f = flights.FirstOrDefault(x => !string.IsNullOrEmpty(x.Origin) && !string.IsNullOrEmpty(x.Destination))
                ?? flights.FirstOrDefault(x => !string.IsNullOrEmpty(x.Origin) || !string.IsNullOrEmpty(x.Destination));
        return (f?.Origin, f?.Destination);
    }

    // Pick the flight record that represents the *current* leg. A callsign is reused across the
    // day (e.g. ORD-BNA earlier, then ORD-XNA), and a just-landed prior leg lingers in memory with
    // a stale position; ordering by "has position" would surface that dead leg and show its
    // destination (KBNA) for the flight actually sitting at the gate (KXNA). So prefer a live
    // (non-DROPPED) record, then the freshest-updated one — the active leg always updates most
    // recently, whether it's airborne or a proposed plan being amended pre-departure.
    /// <summary>
    /// A callsign's SFDPS records, current leg first. One physical aircraft appears once per ARTCC
    /// tracking it, and a just-landed earlier leg lingers in memory with a stale position, so
    /// "first" has to mean something.
    ///
    /// <para>Shared with the <c>/api/track</c> projection so the array it serializes is in this
    /// order too. It was two separate rules — <see cref="BestFlight"/> here and "whatever the
    /// ConcurrentDictionary enumerated first" there — which let the bot and the page describe the
    /// same flight differently; see the comment at the projection's loop for the measurement.</para>
    /// </summary>
    internal static IOrderedEnumerable<FlightState> CurrentLegFirst(IEnumerable<FlightState> flights) => flights
        // A record with a position outranks one without, BEFORE anything else is considered.
        // The next leg's flight plan is not "ended" and its LastSeen is often FRESHER than the
        // airborne leg's last radar fix, because plan amendments arrive constantly while a
        // position arrives every twelve seconds - so on freshness alone a PROPOSED next leg sorts
        // ahead of the airplane that is actually flying. Measured on the fused NAS index: 20 of
        // 20 remaining mis-named entities were this, each an airborne aircraft wearing the
        // callsign of the flight it was about to operate (SWA1306 flying, labeled SWA1410;
        // ACA739 labeled ACA740). Identity and position should come from the same record.
        .OrderBy(f => f.Latitude is null || f.Longitude is null ? 1 : 0)
        .ThenBy(f => LegEnded(f) ? 1 : 0)
        .ThenByDescending(f => f.LastSeen);

    /// <summary>
    /// Has this leg finished? DROPPED was the only case checked, which is the mid-handoff one:
    /// the losing center drops the track before the receiver reports. But SFDPS also publishes
    /// COMPLETED with an actual arrival time, and a COMPLETED leg that happens to be FRESHER than
    /// the live one's last radar fix would otherwise sort first — a landed flight presented as
    /// the current one.
    /// </summary>
    private static bool LegEnded(FlightState f) =>
        f.FlightStatus is "DROPPED" or "COMPLETED" or "CANCELLED";

    private static FlightState? BestFlight(List<FlightState> flights) => CurrentLegFirst(flights).FirstOrDefault();

    private static string Trunc(string s, int max) => s.Length <= max ? s : s[..(max - 1)] + "…";

    // One STARS track per facility (freshest), so a flight straddling two TRACONs shows both — but a
    // facility that re-sends the same track many times doesn't spam. Capped at 3 facilities.
    private static IEnumerable<TaisTrack> StarsTracks(List<TaisTrack> tracks) => tracks
        .GroupBy(t => t.Facility)
        .Select(g => g.OrderByDescending(t => t.LastSeen).First())
        .OrderByDescending(t => t.LastSeen)
        .Take(3);

    // A STARS/TAIS TCP of "C" means the en-route Center — as an owner it means the Center owns the
    // track (the TRACON is only displaying it); as a pendingHandoff target it means the track is being
    // handed to the Center. TAIS never carries *which* ARTCC/sector, so "C" must be resolved via SFDPS.
    private static bool IsCenterTcp(string? tcp) => string.Equals(tcp?.Trim(), "C", StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// Is this STARS track's "owner" actually the position the flight is being handed TO, rather
    /// than the one working it?
    ///
    /// <para>TAIS takes the owner from &lt;cps&gt;, and STARS puts the <i>receiving</i> position
    /// there while an ownership change is still outstanding — so on a center-to-approach handoff the
    /// TRACON reads as the owner before the pilot has been shipped. SFDPS settles it: ProcessFlight()
    /// clears every handoff field the moment the controlling unit becomes the receiver, so a
    /// populated <c>HandoffReceiving</c> is positive evidence the transfer has NOT completed.</para>
    ///
    /// <para>Measured across every TAIS facility: of the <c>ocr="pending"</c> tracks SFDPS also had a
    /// handoff for, <b>15 of 15</b> had <c>handoffReceiving</c> equal to this owner while the
    /// controlling unit was still the center; none were outbound. Reported as the bot printing
    /// "Next: RDU/1N" and "Now: RDU/1N" for the same aircraft, with nothing to say it hadn't
    /// changed hands yet.</para>
    ///
    /// <para>Keyed on SFDPS's handoff rather than on <c>ocr</c> on purpose. <c>ocr</c> records the
    /// <i>kind</i> of the last ownership change, not whether one is outstanding — "normal handoff"
    /// measured 10 of 14 already owned (controlling sector == owner), so it cannot carry this.</para>
    /// </summary>
    private static bool IsPendingReceiver(TaisTrack t, string? pendingTo, string? pendingToRaw)
    {
        if (pendingTo == null && pendingToRaw == null) return false;
        var label = t.Facility + "/" + t.Owner;
        return string.Equals(label, pendingTo, StringComparison.OrdinalIgnoreCase)
            || string.Equals(label, pendingToRaw, StringComparison.OrdinalIgnoreCase);
    }

    /// How far along an outstanding transfer is, in the terms ERAM's own field E uses: a proposed
    /// handoff flashes H, an accepted one shows a steady O, /OK forces it. The "Next" line only ever
    /// appears while a handoff is open, but open covers proposed and accepted — which is the
    /// difference between "still on this frequency" and "switching now".
    private static string HandoffStage(FlightState f) =>
        f.HandoffForced ? "forced /OK"
        : (f.HandoffEvent ?? "").ToUpperInvariant() switch
        {
            "ACCEPTANCE" => "accepted",
            "RETRACTION" => "retracted",
            _ => "pending",
        };

    private static bool IsArtcc(string? fac) =>
        !string.IsNullOrEmpty(fac) && fac!.Length == 3 && char.ToUpperInvariant(fac[0]) == 'Z';

    // Name the en-route Center from SFDPS when a terminal (STARS) handoff only says "C" — TAIS can't.
    // Prefers an explicit SFDPS en-route handoff receiver that's an ARTCC; else the current SFDPS
    // controlling sector when it's a Center. Returns ("ZAU/47", freq) or null if SFDPS can't say.
    private static (string label, string? freq)? SfdpsCenter(ServerContext ctx, List<FlightState> flights)
    {
        foreach (var f in flights)
        {
            if (string.IsNullOrEmpty(f.HandoffReceiving)) continue;
            var (recv, _) = MapFacToken(ctx, f.ReportingFacility, f.HandoffReceiving!);
            if (IsArtcc(recv.Split('/')[0])) return (recv, FreqOf(ctx, recv));
        }
        var best = BestFlight(flights);
        if (best != null && IsArtcc(best.ControllingFacility) && !string.IsNullOrEmpty(best.ControllingSector))
        {
            var lbl = best.ControllingFacility + "/" + best.ControllingSector;
            return (lbl, FreqOf(ctx, lbl));
        }
        return null;
    }

    internal static string FmtAlt(double feet)
    {
        int hundreds = (int)Math.Round(feet / 100.0);
        return feet >= 18000 ? "FL" + hundreds.ToString("000") : (hundreds * 100).ToString("#,0") + " ft";
    }

    /// Concise plain-text status for the Telegram bot — the same cross-source aggregation the
    /// /track page renders, flattened to lines that fit one chat message.
    /// Kept short so it fits one chat message and works over inflight free-messaging wifi.
    internal static string TelegramSummary(ServerContext ctx, string cs, string? prevRoute = null)
    {
        var typedCs = (cs ?? "").Trim().ToUpperInvariant();
        // LADD: never surface a blocked aircraft over the bot (no per-message bypass). Checked as
        // both a callsign and a registration, since either can be the blocked identifier.
        if (LaddService.IsBlocked(typedCs, typedCs)) return $"{typedCs}: no data available.";
        if (typedCs.Length == 0) return "Send a callsign or tail, e.g. AAL123 or N827JB";
        // A tail number resolves to whatever it is flying as now.
        cs = Resolve(ctx, typedCs);
        if (cs != typedCs && LaddService.IsBlocked(cs, typedCs)) return $"{typedCs}: no data available.";
        var flights = Matching(ctx, cs);
        var tdlsAc = ctx.Tdls.AircraftByCallsign(cs);
        var taisTracks = ctx.Tais.TracksByCallsign(cs);
        var asdexTracks = ctx.Asdex.TracksByCallsign(cs);
        var tfms = ctx.Tfms.FindByCallsign(cs);
        var (legO, legD) = LegOf(flights);
        var tfdm0 = ctx.Tfdm.FlightsByCallsign(cs, legO, legD).FirstOrDefault();
        var tbfm = ctx.Tbfm.TrackSummary(cs);
        if (flights.Count == 0 && tdlsAc.Count == 0 && taisTracks.Count == 0 && asdexTracks.Count == 0
            && tfms == null && tfdm0 == null && tbfm == null)
            return $"Nothing is tracking {cs} right now.";

        var best = BestFlight(flights);
        var tais0 = taisTracks.FirstOrDefault();
        var asd0 = asdexTracks.FirstOrDefault();

        var sb = new StringBuilder(256);
        sb.Append("✈ ").Append(cs);
        if (cs != typedCs) sb.Append("   (").Append(typedCs).Append(')');
        sb.Append('\n');
        var org = best?.Origin ?? tais0?.Origin ?? asd0?.FpOrigin ?? tfms?.DepArpt;
        var dst = best?.Destination ?? tais0?.Destination ?? asd0?.FpDestination ?? tfms?.ArrArpt;
        var type = best?.AircraftType ?? tais0?.AircraftType ?? asd0?.AircraftType ?? tfms?.AircraftType;
        sb.Append(string.IsNullOrEmpty(org) ? "????" : org).Append(" ▸ ").Append(string.IsNullOrEmpty(dst) ? "????" : dst);
        if (!string.IsNullOrEmpty(type)) sb.Append(" · ").Append(type + (string.IsNullOrEmpty(best?.EquipmentQualifier) ? "" : "/" + best!.EquipmentQualifier)); // FAA equipment suffix (e.g. /L), not wake
        var reg = best?.Registration;
        if (!string.IsNullOrEmpty(reg)) sb.Append(" · ").Append(reg);
        sb.Append('\n');
        // ERAM's route ends at another airport than its destination; see RouteDiversion.
        if (!string.IsNullOrEmpty(best?.DivertTo)) sb.Append("⚠ Route now ends at ").Append(best!.DivertTo).Append(" (possible diversion)\n");

        sb.Append("Phase: ").Append(PhaseOf(best, asd0, tais0).label).Append('\n');

        // Next frequency (en-route SFDPS handoff, else STARS/TAIS pending handoff).
        // A RETRACTION is the controller taking the handoff back, so there is no next frequency to
        // name — printing one read "Next: ZFW/22 · retracted", which is worse than saying nothing.
        var hoF = flights.FirstOrDefault(f => !string.IsNullOrEmpty(f.HandoffEvent)
            && !string.IsNullOrEmpty(f.HandoffReceiving)
            && !f.HandoffEvent!.Equals("RETRACTION", StringComparison.OrdinalIgnoreCase));
        // The position SFDPS says a transfer is outstanding TO, as a real facility id ("RDU/1N"),
        // plus the raw token so a STARS owner can be compared against either spelling.
        string? pendingTo = null, pendingToRaw = null;
        if (hoF != null)
        {
            var (recv, tracon) = MapFacToken(ctx, hoF.ReportingFacility, hoF.HandoffReceiving!);
            pendingTo = recv; pendingToRaw = hoF.HandoffReceiving;
            var rf = FreqOf(ctx, recv);
            sb.Append("Next: ").Append(recv);
            // Only name the raw NAS code when it actually differs — "RDU/1N (RDU/1N)" is noise.
            if (tracon != null && !string.Equals(hoF.HandoffReceiving, recv, StringComparison.OrdinalIgnoreCase))
                sb.Append(" (").Append(hoF.HandoffReceiving).Append(')');
            sb.Append(rf != null ? " · " + rf : "").Append(" · ").Append(HandoffStage(hoF)).Append('\n');
        }
        else if (tais0 != null && !string.IsNullOrEmpty(tais0.PendingHandoff))
        {
            if (IsCenterTcp(tais0.PendingHandoff))
            {
                // Handoff to the Center — TAIS only says "C", never which ARTCC/sector. Name it from
                // SFDPS (the en-route feed); fall back to a generic "Center" if SFDPS can't say yet.
                var c = SfdpsCenter(ctx, flights);
                sb.Append("Next: ").Append(c?.label ?? "Center").Append(" (Center)")
                  .Append(c?.freq != null ? " · " + c.Value.freq : "").Append('\n');
            }
            else
            {
                var recv = tais0.Facility + "/" + tais0.PendingHandoff; var rf = FreqOf(ctx, recv);
                sb.Append("Next: ").Append(recv).Append(rf != null ? " · " + rf : "").Append('\n');
            }
        }

        // Current controller. Prefer a TRACON that *currently owns* the track in STARS/TAIS — that's
        // the position actually working the aircraft and the frequency the pilot is on — over the
        // SFDPS en-route/ERAM controlling sector. An owned terminal track updates every few seconds
        // (purged at 60s), so require a recent LastSeen to be sure it's live terminal control and not
        // a track lingering after the aircraft climbed back out to the center.
        var ownedTais = taisTracks
            .Where(t => !string.IsNullOrEmpty(t.Owner) && !string.IsNullOrEmpty(t.Facility)
                        && !IsCenterTcp(t.Owner)   // owner "C" = Center owns it, not the TRACON
                        && (DateTime.UtcNow - t.LastSeen).TotalSeconds < 45
                        && !IsPendingReceiver(t, pendingTo, pendingToRaw))
            .OrderByDescending(t => t.LastSeen)
            .FirstOrDefault();
        if (ownedTais != null)
        {
            // Facility is already the real STARS id (e.g. "C90", "PCT") — no NAS-code mapping needed.
            var now = ownedTais.Facility + "/" + ownedTais.Owner;
            var nf = FreqOf(ctx, now);
            sb.Append("Now: ").Append(now).Append(" (TRACON)").Append(nf != null ? " · " + nf : "").Append('\n');
        }
        else if (best != null && !string.IsNullOrEmpty(best.ControllingFacility))
        {
            // SFDPS reports a TRACON's NAS code (e.g. "ORT") — map it to the real id ("C90") scoped by
            // reportingFacility, keeping the raw code shown.
            var tracon = ResolveTracon(ctx, best.ReportingFacility, best.ControllingFacility);
            var fac = tracon ?? best.ControllingFacility!;
            var now = fac + (string.IsNullOrEmpty(best.ControllingSector) ? "" : "/" + best.ControllingSector);
            var nf = FreqOf(ctx, now);
            var cid = (best.ControllingFacility != null && best.ComputerIds.TryGetValue(best.ControllingFacility, out var cc)) ? cc : best.ComputerId;
            sb.Append("Now: ").Append(now).Append(tracon != null ? " (" + best.ControllingFacility + ")" : "").Append(nf != null ? " · " + nf : "").Append(!string.IsNullOrEmpty(cid) ? " · CID " + cid : "").Append('\n');
        }

        // Altitude (assigned/reported + climb/descent trend) and Line-4 HSF (heading/speed/free text)
        if (best != null)
        {
            var at = AltText(best);
            if (!string.IsNullOrEmpty(at)) sb.Append("Alt: ").Append(at).Append('\n');
            var l4 = HsfText(best);
            if (!string.IsNullOrEmpty(l4)) sb.Append("Line 4: ").Append(l4).Append('\n');
            if (!string.IsNullOrEmpty(best.PointoutOriginatingUnit) || !string.IsNullOrEmpty(best.PointoutReceivingUnit))
                sb.Append("Point-out: ").Append(best.PointoutOriginatingUnit ?? "?").Append(" ▸ ").Append(best.PointoutReceivingUnit ?? "?").Append('\n');
        }

        // Route (SFDPS, else ASDE-X flight plan, else TFMS). TFMS carries the filed NAS route hours
        // before an inbound international leg reaches US airspace and appears in SFDPS, so without that
        // fallback the bot showed no route at all for exactly the flights worth following early.
        // If it changed since we last pushed, show the previous route underneath.
        var route = best?.Route ?? asd0?.FpRoute ?? tfms?.RouteOfFlight;
        if (!string.IsNullOrEmpty(route))
        {
            sb.Append("Route: ").Append(Trunc(route, 200)).Append('\n');
            if (!string.IsNullOrEmpty(prevRoute) && prevRoute != route)
                sb.Append("  (was: ").Append(Trunc(prevRoute, 200)).Append(")\n");
        }

        // Ground speed / squawk / coast
        var parts = new List<string>();
        var gs = best?.GroundSpeed ?? (tais0?.GroundSpeedKnots is int gk ? (double?)gk : null);
        if (gs is > 0) parts.Add((int)gs + " kt");
        var sq = best?.Squawk ?? asd0?.Squawk;
        if (!string.IsNullOrEmpty(sq)) parts.Add("sq " + sq);
        if (!string.IsNullOrEmpty(best?.AssignedSquawk) && best!.AssignedSquawk != best.Squawk) parts.Add("asgn " + best.AssignedSquawk);
        if (best?.CoastIndicator == true) parts.Add("COAST");
        if (parts.Count > 0) sb.Append(string.Join(" · ", parts)).Append('\n');

        // Position + age
        if (best?.Latitude is double la && best?.Longitude is double lo)
        {
            var age = best.LastPositionTime == default ? "" : " · " + (int)(DateTime.UtcNow - best.LastPositionTime).TotalSeconds + "s ago";
            sb.Append($"Pos: {la:0.000}, {lo:0.000}{age}").Append('\n');
        }
        if (!string.IsNullOrEmpty(best?.ETA)) sb.Append("ETA: ").Append(Hm(best!.ETA)).Append('\n');

        // Terminal (STARS/TAIS) — one line per facility (a flight can be in two TRACONs during a
        // handoff, e.g. SBN then C90, and each carries its own owner/handoff). Owner is the STARS
        // TCP/position ID (e.g. "1Z"), not a facility; handoff state comes from <ocr>. Entry/exit
        // fixes are labeled so they're never mistaken for the destination airport.
        foreach (var t in StarsTracks(taisTracks))
        {
            var tf = FreqOf(ctx, t.Facility + "/" + (t.Owner ?? ""));
            // <cps> is the RECEIVING position while an ownership change is outstanding, so label it
            // as the inbound handoff rather than as the owner — see IsPendingReceiver.
            var inbound = IsPendingReceiver(t, pendingTo, pendingToRaw);
            sb.Append("STARS ").Append(t.Facility);
            if (IsCenterTcp(t.Owner)) sb.Append(" · owned by Center");
            else if (!string.IsNullOrEmpty(t.Owner))
                sb.Append(inbound ? " · handoff to " : " · owner ").Append(t.Owner).Append(tf != null ? " " + tf : "");
            // "pending" after "handoff to 1N" says nothing extra.
            if (!string.IsNullOrEmpty(t.HandoffOcr) && t.HandoffOcr != "no change"
                && !(inbound && t.HandoffOcr == "pending")) sb.Append(" · ").Append(t.HandoffOcr);
            var tm = new List<string>();
            if (!string.IsNullOrEmpty(t.EntryFix) || !string.IsNullOrEmpty(t.ExitFix)) tm.Add("gates " + (t.EntryFix ?? "—") + "▸" + (t.ExitFix ?? "—"));
            var spd = string.Join(" ", new[] { t.Scratchpad1, t.Scratchpad2 }.Where(x => !string.IsNullOrEmpty(x)));
            if (!string.IsNullOrEmpty(spd)) tm.Add("SP " + spd);
            if (!string.IsNullOrEmpty(t.Runway)) tm.Add("RWY " + t.Runway);
            if (tm.Count > 0) sb.Append(" · ").Append(string.Join(" · ", tm));
            sb.Append('\n');
        }

        // TDLS: most recent clearance/departure line
        var tdls0 = tdlsAc.FirstOrDefault();
        if (tdls0 != null)
        {
            var m = tdls0.MessagesTyped().OrderByDescending(x => x.Time).FirstOrDefault();
            if (m != null)
            {
                if (m.Type == "DEPART")
                {
                    var dp = new List<string>();
                    if (!string.IsNullOrEmpty(m.Gate)) dp.Add("Gate " + m.Gate);
                    if (!string.IsNullOrEmpty(m.TakeoffRunway)) dp.Add("RWY " + m.TakeoffRunway);
                    sb.Append("TDLS DEP: ").Append(dp.Count > 0 ? string.Join(" · ", dp) : m.Time.ToString("HHmm") + "Z").Append('\n');
                }
                else sb.Append("TDLS CPDLC @ ").Append(m.Time.ToString("HHmm")).Append("Z\n");
            }
        }

        // Surface (ASDE-X): where it is on the field, plus gate/runway when TDLS supplied them.
        // This used to carry ONLY the TDLS gate and runway, which an arrival never has — so a
        // flight taxiing in at ATL listed ASDE-X as a source and then showed nothing from it.
        // The airport and ground speed always exist on a surface track, so the line always says
        // something.
        if (asd0 != null)
        {
            var surf = new List<string>();
            if (!string.IsNullOrEmpty(asd0.Airport)) surf.Add(asd0.Airport);
            if (!string.IsNullOrEmpty(asd0.TdlsGate)) surf.Add("gate " + asd0.TdlsGate);
            if (!string.IsNullOrEmpty(asd0.TdlsRunway)) surf.Add("rwy " + asd0.TdlsRunway);
            if (asd0.SpeedKts is { } sk) surf.Add(sk <= 1 ? "stopped" : sk + " kt");
            if (surf.Count > 0) sb.Append("Surface: ").Append(string.Join(" · ", surf)).Append('\n');
        }

        // TFDM surface / departure timing (compact)
        if (tfdm0 != null)
        {
            var p = new List<string>();
            if (!string.IsNullOrEmpty(tfdm0.OffBlockTime)) p.Add("OBT " + Hm(tfdm0.OffBlockTime));
            if (!string.IsNullOrEmpty(tfdm0.EstDepartureTime)) p.Add("TSAT " + Hm(tfdm0.EstDepartureTime));
            var rwy = tfdm0.RunwayActual ?? tfdm0.RunwayAssigned ?? tfdm0.RunwayPredicted;
            if (!string.IsNullOrEmpty(rwy)) p.Add("rwy " + rwy);
            var spot = tfdm0.ActualSpot ?? tfdm0.PredictedSpot;
            if (!string.IsNullOrEmpty(spot)) p.Add("spot " + spot);
            if (!string.IsNullOrEmpty(tfdm0.DepSeq)) p.Add("seq " + tfdm0.DepSeq);
            var tx = DurMin(tfdm0.TaxiOutEst); if (tx != null) p.Add("taxi " + tx);
            var dl = DurMin(tfdm0.DelayActual ?? tfdm0.DelayCurrent ?? tfdm0.DelayPredicted);
            if (dl != null && dl != "0m") p.Add("delay " + dl);
            if (!string.IsNullOrEmpty(tfdm0.ApreqReleaseTime)) p.Add("APREQ " + Hm(tfdm0.ApreqReleaseTime));
            if (p.Count > 0) sb.Append("TFDM: ").Append(string.Join(" · ", p)).Append('\n');
        }

        // TFMS — the traffic-flow view of the same flight. Worth its own lines because it is often the
        // ONLY source for an international arrival before it enters US airspace: status, TFMS's own
        // ETD/ETA (and how late that is), where it crosses into the NAS, and the centers still ahead.
        if (tfms != null)
        {
            var tp = new List<string>();
            if (!string.IsNullOrEmpty(tfms.FlightStatus)) tp.Add(tfms.FlightStatus!);
            if (tfms.Etd != null) tp.Add("ETD " + HmDt(tfms.Etd));
            // Skip a TFMS ETA that merely echoes the SFDPS one already printed above.
            var sfdpsEta = ParseUtc(best?.ETA);
            if (tfms.Eta != null && (sfdpsEta == null || Math.Abs((tfms.Eta.Value - sfdpsEta.Value).TotalMinutes) > 2))
            {
                var late = tfms.OriginalArrival != null
                    ? (int)Math.Round((tfms.Eta.Value - tfms.OriginalArrival.Value).TotalMinutes) : 0;
                tp.Add("ETA " + HmDt(tfms.Eta) + (late != 0 ? " (" + (late > 0 ? "+" : "") + late + "m)" : ""));
            }
            if (tfms.RequestedAltitude is int ra) tp.Add("FL" + (ra / 100).ToString("000"));
            if (DemandChart.DiversionText(tfms.DiversionIndicator) is { } dvt) tp.Add(dvt);
            if (tp.Count > 0) sb.Append("TFMS: ").Append(string.Join(" · ", tp)).Append('\n');

            // Where it crosses into US airspace — what an oceanic arrival is really being asked about.
            // On a domestic leg the same field is only an inter-facility coordination fix, so say that.
            var entry = FixAt(tfms.CoordinationFix, tfms.CoordinationTime) ?? FixAt(tfms.BoundaryFix, tfms.BoundaryCrossingTime);
            if (entry != null)
            {
                var foreignDep = !string.IsNullOrEmpty(tfms.DepArpt) && tfms.DepArpt![0] != 'K' && tfms.DepArpt[0] != 'P';
                sb.Append(foreignDep ? "NAS entry: " : "Coord fix: ").Append(entry).Append('\n');
            }

            // Centers still ahead. TFMS gives crossings as seconds from ETD — resolve to the clock.
            if (tfms.Centers != null && tfms.Etd != null)
            {
                var ahead = TfmsFlight.FirstEntries(tfms.Centers)
                    .Where(c => c.ElapsedEntryTime != null)
                    .Select(c => (c.Name, At: tfms.Etd.Value.AddSeconds(c.ElapsedEntryTime!.Value)))
                    .Where(c => c.At > DateTime.UtcNow).Take(4)
                    .Select(c => c.Name + " " + HmDt(c.At)).ToList();
                if (ahead.Count > 0) sb.Append("Ahead: ").Append(string.Join(" ▸ ", ahead)).Append('\n');
            }
        }

        // TBFM — arrival metering, and the only source that answers "am I going to be held on the
        // way in". Two lines at most: the hold and where it is taken, then the centers still to
        // meter it. The delay is the chain MAXIMUM, never a sum — see TbfmDashboard.
        if (tbfm != null)
        {
            var bp = new List<string>();
            // The hold and the next point are different places — see TbfmTrack. Naming the hold's
            // own point is the difference between "held 1.3m at BRUSR" and claiming it is held at
            // a fix whose delay is zero.
            // ...but when they ARE the same link, say it once: "hold 3.1m at BFFMP (ZAU) · next
            // BFFMP (ZAU)" is the same fix twice. Which happens often, since the nearest point
            // ahead is frequently where the hold sits.
            var sameLink = tbfm.HoldPoint != null && tbfm.HoldPoint == tbfm.Point
                           && tbfm.HoldCtr == tbfm.Ctr;
            var at = (string? pt, string? ctr) =>
                pt == null ? "" : " at " + pt + (ctr != null ? " (" + ctr + ")" : "");
            var holdShown = false;
            if (tbfm.DelayMin is { } d && Math.Abs(d) >= 0.1)
            {
                bp.Add((d > 0 ? "hold " : "early ") + Math.Abs(d).ToString("0.#") + "m"
                       + at(tbfm.HoldPoint, tbfm.HoldCtr)
                       + (sameLink && tbfm.StaPoint is { } hsp ? " STA " + HmDt(hsp) : ""));
                holdShown = true;
            }
            // Suppress "next" only when the hold line ACTUALLY printed and already named this
            // point. Keying the suppression on sameLink alone silently deleted the entire TBFM
            // line for any flight running on schedule — the hold line is gated on a delay of at
            // least 0.1 min, so a flight with none printed neither, while "Metering:" and the
            // TBFM source chip still appeared and made it look like the data was there.
            if (!string.IsNullOrEmpty(tbfm.Point) && !(sameLink && holdShown))
                bp.Add("next " + tbfm.Point + (tbfm.Ctr != null ? " (" + tbfm.Ctr + ")" : "")
                       + (tbfm.StaPoint is { } sp ? " STA " + HmDt(sp) : ""));
            if (tbfm.StaRwy is { } sr)
                bp.Add("rwy " + (tbfm.Rwy != null ? tbfm.Rwy + " " : "") + HmDt(sr)
                       + (tbfm.RwyDelayMin is { } rd && rd >= 1 ? " (+" + rd.ToString("0.#") + "m)" : ""));
            if (tbfm.Frozen) bp.Add("frozen");
            if (tbfm.Suspended) bp.Add("suspended");
            if (bp.Count > 0) sb.Append("TBFM: ").Append(string.Join(" · ", bp)).Append('\n');
            // What it is metered UNDER, which is a different question from how much hold it has:
            // the gate and the stream class it is being sequenced within, the TRACON taking it,
            // the runway config in force, and the metering type. Only emitted when TBFM actually
            // named something, since an upstream link carries almost none of it -- "EDC" is
            // Extended Metering, not a TRACON, and RealTracon already drops it.
            var under = new List<string>();
            if (!string.IsNullOrEmpty(tbfm.Gate)) under.Add("gate " + tbfm.Gate);
            if (!string.IsNullOrEmpty(tbfm.StreamClass)) under.Add(tbfm.StreamClass!);
            if (!string.IsNullOrEmpty(tbfm.Tracon)) under.Add(tbfm.Tracon!);
            if (!string.IsNullOrEmpty(tbfm.Cfg)) under.Add("cfg " + tbfm.Cfg);
            if (!string.IsNullOrEmpty(tbfm.MeterFix) && tbfm.MeterFix != tbfm.Point)
                under.Add("mtr fix " + tbfm.MeterFix);
            if (!string.IsNullOrEmpty(tbfm.Cat) && tbfm.Cat != "ARRIVAL")
                under.Add(tbfm.Cat!.Replace('_', ' ').ToLowerInvariant());
            if (under.Count > 0)
                sb.Append("Metered under: ").Append(string.Join(" · ", under)).Append('\n');
            if (tbfm.Remaining.Count > 1)
                sb.Append("Metering: ").Append(string.Join(" ▸ ", tbfm.Remaining)).Append('\n');
        }

        var edct = flights.Select(f => f.EdctTime).FirstOrDefault(e => !string.IsNullOrEmpty(e));
        if (!string.IsNullOrEmpty(edct)) sb.Append("EDCT: ").Append(Hm(edct)).Append('\n');

        // Sources present
        var srcs = new List<string>();
        if (flights.Count > 0) srcs.Add("SFDPS");
        if (tfms != null) srcs.Add("TFMS");
        if (tdlsAc.Count > 0) srcs.Add("TDLS");
        if (taisTracks.Count > 0) srcs.Add("STARS");
        if (asdexTracks.Count > 0) srcs.Add("ASDE-X");
        if (tfdm0 != null) srcs.Add("TFDM");
        if (tbfm != null) srcs.Add("TBFM");
        if (srcs.Count > 0) sb.Append("in: ").Append(string.Join(" · ", srcs));

        return sb.ToString().TrimEnd();
    }

    /// The route the summary would currently display for a callsign — so the push loop can remember
    /// it and show "previous vs new" when it changes. Same source order as the summary's Route line.
    internal static string? TelegramRoute(ServerContext ctx, string cs)
    {
        cs = (cs ?? "").Trim().ToUpperInvariant();
        cs = Resolve(ctx, cs);   // a subscription may be a tail number
        return BestFlight(Matching(ctx, cs))?.Route ?? ctx.Asdex.TracksByCallsign(cs).FirstOrDefault()?.FpRoute
               ?? ctx.Tfms.FindByCallsign(cs)?.RouteOfFlight;
    }

    /// A signature of only the *meaningful* state — for the Telegram push loop to decide whether
    /// anything worth notifying changed. We push only on genuine flight-plan / control events
    /// (handoffs, point-outs, Line-4 HSF, EDCT, squawk assignment, status, STARS, TDLS), NOT on
    /// position, ground speed, or altitude drift. Altitude is deliberately excluded entirely
    /// (assigned, interim, and reported all move without being "news" for a follower).
    ///
    /// The flight is selected *stably* (by controlling-facility presence then GUFI, never by
    /// freshest position): when several centers track the same callsign, a position-freshness pick
    /// would flip between GUFIs every scan and churn the sector/handoff fields — which read to the
    /// user as spurious "position/altitude" notifications. Stable selection kills that.
    /// Seconds since the freshest position we hold for a callsign across SFDPS / STARS-TAIS / ASDE-X,
    /// or null when we have no position at all (a proposed, not-yet-airborne flight). The Telegram push
    /// loop uses this to fall quiet once a landed flight stops updating, instead of re-pushing a frozen
    /// record for the rest of its 60-minute retention. TAIS/ASDE-X tracks purge within ~45-60s, so a
    /// present terminal track always reads as fresh (a taxiing arrival is not "gone quiet").
    internal static int? TelegramPositionAgeSec(ServerContext ctx, string cs)
    {
        cs = (cs ?? "").Trim().ToUpperInvariant();
        cs = Resolve(ctx, cs);   // a subscription may be a tail number
        int? best = null;
        void Consider(DateTime t)
        {
            if (t == default) return;
            var a = (int)(DateTime.UtcNow - t).TotalSeconds;
            if (best == null || a < best) best = a;
        }
        var f = BestFlight(Matching(ctx, cs));
        if (f?.Latitude != null) Consider(f.LastPositionTime);
        foreach (var t in ctx.Tais.TracksByCallsign(cs)) Consider(t.LastSeen);
        foreach (var t in ctx.Asdex.TracksByCallsign(cs)) Consider(t.LastSeen);
        return best;
    }

    internal static string TelegramChangeKey(ServerContext ctx, string cs)
    {
        cs = (cs ?? "").Trim().ToUpperInvariant();
        cs = Resolve(ctx, cs);   // a subscription may be a tail number
        var flights = Matching(ctx, cs);
        var taisTracks = ctx.Tais.TracksByCallsign(cs);
        var asdexTracks = ctx.Asdex.TracksByCallsign(cs);
        var tdlsAc = ctx.Tdls.AircraftByCallsign(cs);
        var (legO, legD) = LegOf(flights);
        var tfdm0 = ctx.Tfdm.FlightsByCallsign(cs, legO, legD).FirstOrDefault();
        var tfms = ctx.Tfms.FindByCallsign(cs);
        var tbfm = ctx.Tbfm.TrackSummary(cs);
        var best = flights
            .OrderByDescending(f => string.IsNullOrEmpty(f.ControllingFacility) ? 0 : 1)
            .ThenBy(f => f.Gufi, StringComparer.Ordinal).FirstOrDefault();
        var tais0 = taisTracks.FirstOrDefault();
        var asd0 = asdexTracks.FirstOrDefault();

        var sb = new StringBuilder(128);
        sb.Append(PhaseOf(best, asd0, tais0).label).Append('|');
        if (best != null)
        {
            sb.Append(best.ControllingFacility).Append('/').Append(best.ControllingSector).Append('|');
            sb.Append(best.HandoffEvent).Append('>').Append(best.HandoffReceiving).Append('|');
            // Altitude (assigned/interim/reported) intentionally omitted — not a push-worthy change.
            sb.Append(best.Squawk).Append('/').Append(best.AssignedSquawk).Append('|');
            sb.Append(best.FlightStatus).Append('|');
            sb.Append(best.PointoutOriginatingUnit).Append('>').Append(best.PointoutReceivingUnit).Append('|');
            sb.Append(best.ClearanceHeading).Append(';').Append(best.ClearanceSpeed).Append(';').Append(best.ClearanceText).Append('|');
        }
        // Route amendment is push-worthy — use the same value the summary displays (TFMS included,
        // so an inbound international leg still notifies before SFDPS has it at all).
        sb.Append(BestFlight(flights)?.Route ?? asd0?.FpRoute ?? tfms?.RouteOfFlight).Append('|');
        // Every STARS facility's owner/handoff (a flight straddling two TRACONs — SBN then C90 — must
        // push when the second facility takes ownership, which a single-track key missed).
        foreach (var t in taisTracks.OrderBy(x => x.Facility, StringComparer.Ordinal))
            sb.Append(t.Facility).Append(':').Append(t.Owner).Append('/').Append(t.HandoffOcr).Append('/').Append(t.PendingHandoff)
              .Append('/').Append(t.Scratchpad1).Append(t.Scratchpad2).Append('/').Append(t.Runway).Append('|');
        sb.Append(flights.Select(f => f.EdctTime).FirstOrDefault(e => !string.IsNullOrEmpty(e))).Append('|');
        var tm = tdlsAc.FirstOrDefault()?.MessagesTyped().OrderByDescending(m => m.Time).FirstOrDefault();
        if (tm != null) sb.Append(tm.Time.Ticks);
        // TFDM: only the DISCRETE surface events (runway assigned, dep sequence, APREQ release,
        // scheduled pushback) — NOT the volatile TSAT/taxi/delay, which drift every update.
        if (tfdm0 != null)
            sb.Append('|').Append(tfdm0.RunwayAssigned ?? tfdm0.RunwayActual).Append(';')
              .Append(tfdm0.DepSeq).Append(';').Append(tfdm0.ApreqReleaseTime).Append(';').Append(tfdm0.OffBlockTime);
        // TFMS: only its DISCRETE state — flight status (PLANNED→ACTIVE→COMPLETED) and a diversion.
        // ETD/ETA/position are re-estimated constantly and would push on every drift.
        if (tfms != null) sb.Append('|').Append(tfms.FlightStatus).Append(';').Append(tfms.DiversionIndicator);
        // TBFM: the DISCRETE metering state only — which point is being scheduled to, whether the
        // schedule is frozen or suspended, the assigned runway, and the hold rounded to a whole
        // minute. The STAs and ETAs themselves are re-estimated on every update and would push on
        // every drift, the same trap TFMS and TFDM avoid above. Rounding the delay is what makes
        // it discrete: a hold going 4.6 -> 5.1 min is worth a message, 4.61 -> 4.62 is not.
        if (tbfm != null)
            sb.Append('|').Append(tbfm.Point).Append(';').Append(tbfm.Rwy).Append(';')
              .Append(tbfm.DelayMin is { } d ? Math.Round(d).ToString("0") : "")
              .Append(tbfm.Frozen ? "F" : "").Append(tbfm.Suspended ? "S" : "");
        sb.Append('|').Append(flights.Count > 0 ? 'S' : '-').Append(taisTracks.Count > 0 ? 'T' : '-')
          .Append(asdexTracks.Count > 0 ? 'A' : '-').Append(tdlsAc.Count > 0 ? 'D' : '-').Append(tfdm0 != null ? 'F' : '-')
          .Append(tfms != null ? 'M' : '-').Append(tbfm != null ? 'B' : '-');
        return sb.ToString();
    }

    /// <summary>Latest existing TDLS message time for a callsign (baseline so a new follow
    /// doesn't replay old clearances). DateTime.MinValue if the flight has no TDLS messages.</summary>
    internal static DateTime TelegramTdlsLatestTime(ServerContext ctx, string cs) =>
        ctx.Tdls.AircraftByCallsign(cs).SelectMany(a => a.MessagesTyped()).Select(m => m.Time)
            .DefaultIfEmpty(DateTime.MinValue).Max();

    /// <summary>New TDLS messages (CPDLC clearances / departure events) for a callsign strictly
    /// after <paramref name="since"/>, oldest-first, each formatted (Telegram HTML) for a push.</summary>
    internal static List<(DateTime time, string text)> TelegramTdlsSince(ServerContext ctx, string cs, DateTime since)
    {
        var outp = new List<(DateTime, string)>();
        foreach (var ac in ctx.Tdls.AircraftByCallsign(cs))
        {
            foreach (var m in ac.MessagesTyped().Where(m => m.Time > since))
            {
                string text;
                if (m.Type == "DEPART")
                {
                    var parts = new List<string>();
                    if (!string.IsNullOrEmpty(m.Gate)) parts.Add("Gate " + m.Gate);
                    if (m.ClearanceTime != null) parts.Add("CLR " + HmDt(m.ClearanceTime));
                    if (m.TaxiTime != null) parts.Add("TAXI " + HmDt(m.TaxiTime));
                    if (m.TakeoffTime != null) parts.Add("T/O " + HmDt(m.TakeoffTime));
                    if (!string.IsNullOrEmpty(m.TakeoffRunway)) parts.Add("RWY " + m.TakeoffRunway);
                    text = $"📋 <b>{He(cs)} · TDLS departure</b> ({He(ac.Airport)}) {m.Time:HHmm}Z"
                         + (parts.Count > 0 ? "\n" + He(string.Join(" · ", parts)) : "");
                }
                else
                {
                    // CPDLC clearance/departure text — strip the leading 3-digit sequence number.
                    var body = System.Text.RegularExpressions.Regex.Replace(m.DataBody ?? "", @"^\d{3}\s*", "").Trim();
                    text = $"📡 <b>{He(cs)} · CPDLC</b> ({He(ac.Airport)}) {m.Time:HHmm}Z\n<pre>{He(body)}</pre>";
                }
                outp.Add((m.Time, text));
            }
        }
        return outp.OrderBy(x => x.Item1).ToList();
    }

    private static string He(string? s) => WebUtility.HtmlEncode(s ?? "");
    private static void AddU(List<string> l, string? x) { if (!string.IsNullOrEmpty(x) && !l.Contains(x)) l.Add(x); }
    private static string Hm(string? iso)
    {
        if (string.IsNullOrEmpty(iso)) return "";
        return DateTime.TryParse(iso, null, System.Globalization.DateTimeStyles.AdjustToUniversal, out var d) ? d.ToString("HHmm") + "Z" : iso;
    }
    /// <summary>An ISO timestamp as UTC, or null when absent/unparseable (same parse as Hm).</summary>
    private static DateTime? ParseUtc(string? iso) =>
        !string.IsNullOrEmpty(iso)
        && DateTime.TryParse(iso, null, System.Globalization.DateTimeStyles.AdjustToUniversal, out var d)
            ? d : null;

    // ISO-8601 duration (e.g. PT24M, PT1H5M, PT0S) → "24m" / "65m" / "0m". Null-safe.
    private static string? DurMin(string? d)
    {
        if (string.IsNullOrEmpty(d)) return null;
        var m = System.Text.RegularExpressions.Regex.Match(d, @"P(?:T)?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?");
        if (!m.Success) return d;
        int min = (m.Groups[1].Success ? int.Parse(m.Groups[1].Value) : 0) * 60
                + (m.Groups[2].Success ? int.Parse(m.Groups[2].Value) : 0);
        return min + "m";
    }
    /// <summary>
    /// An altitude the way a controller or pilot says it: a flight level at or above the US
    /// transition altitude of 18,000 ft, plain feet below it.
    ///
    /// <para>This used to be an unconditional <c>"FL" + round(ft/100)</c>, so every arrival on
    /// approach read in a unit that does not apply to it — a flight at 9,000 descending through
    /// 16,600 printed "assigned FL90 · at FL166", and one on short final at 1,000 ft printed
    /// "at FL10". <see cref="FmtAlt"/> had the correct rule all along and was dead code; this
    /// delegates to it so there is one implementation rather than two that disagree.</para>
    /// </summary>
    private static string? Fl(double? a) => a == null ? null : FmtAlt(a.Value);
    private static string AltText(FlightState f)
    {
        if (f.AssignedVfr) return "VFR" + (f.ReportedAltitude != null ? " / at " + Fl(f.ReportedAltitude) : "");
        if (f.BlockFloor != null && f.BlockCeiling != null) return $"block {Fl(f.BlockFloor)}-{Fl(f.BlockCeiling)}";
        var p = new List<string>();
        if (f.AssignedAltitude != null) p.Add("assigned " + Fl(f.AssignedAltitude));
        if (f.InterimAltitude != null) p.Add("interim " + Fl(f.InterimAltitude));
        if (f.ReportedAltitude != null) p.Add("at " + Fl(f.ReportedAltitude));
        return p.Count > 0 ? string.Join(" · ", p) : "—";
    }
    private static string HoStatus(string e)
    {
        e = e.ToUpperInvariant();
        if (e.Contains("ACCEPT")) return "ACCEPTED (transferring)";
        if (e.Contains("INITIAT") || e.Contains("PROPOS")) return "PENDING (proposed)";
        if (e.Contains("EXECUT")) return "EXECUTING";
        if (e.Contains("RETRACT")) return "RETRACTED";
        if (e.Contains("FAIL")) return "FAILED";
        return e;
    }
    // Flight phase — mirrors phaseOf() in track.js so the text page labels flights the same way.
    internal static (string label, string cls) PhaseOf(FlightState? f, AsdexTrack? asd, TaisTrack? tais)
    {
        if (f != null)
        {
            // How fresh a position has to be to count as a live radar picture — the same 1 minute
            // the ERAM scope keeps a DROPPED flight on display for.
            var posAge = f.LastPositionTime == default
                ? int.MaxValue : (int)(DateTime.UtcNow - f.LastPositionTime).TotalSeconds;
            var livePos = f.Latitude != null && posAge <= 60;
            if (f.FlightStatus == "CANCELLED") return ("CANCELLED", "r");
            // SFDPS publishes COMPLETED with an actual arrival time (HV), so it is on the ground.
            // Without this the status was ignored entirely and a flight that had landed and was
            // still rolling read AIRBORNE off its last radar speed.
            if (f.FlightStatus == "COMPLETED") return ("LANDED", "");
            // A surface movement radar outranks BOTH of the SFDPS signals below for an aircraft
            // that has landed. SFDPS's speed is its last radar fix, taken on final or during the
            // rollout, and both the speed and the track then stop updating; ASDE-X reports every
            // second. So this sits above the DROPPED test as well as the AIRBORNE one — a dropped
            // en-route track says nothing about an aircraft a surface radar is actively watching.
            //
            // Measured over 290 ASDE-X callsigns: 61 read low-and-fast off SFDPS. 43 were already
            // COMPLETED (caught above), 7 were genuine rollouts, and for 11 ASDE-X had the
            // aircraft under 40 kt — several at 1-7 kt, i.e. parked — while SFDPS still claimed
            // 81-147 kt. Placing this below DROPPED, as it first was, then left three of those
            // reading DROPPED while stopped or taxiing on the field.
            //
            // Gated on ASDE-X itself reporting slow AND a known low Mode C, so the case the old
            // ordering guarded against (a midflight aircraft appearing briefly in surface data)
            // cannot match, and neither can those 7 rollouts, which ASDE-X also reports fast.
            if (asd != null && (asd.SpeedKts ?? 0) < 40 && f.ReportedAltitude is { } ra && ra < 1500)
                return ("ON SURFACE", "g");
            // DROPPED is a handoff artifact at least as often as a real loss of track: the losing
            // center drops it before the receiving center reports. With a live position it says
            // nothing about the flight, and reads alarmingly to someone merely following one — a
            // flight at FL320 and 477 kt with a 1-second-old position was labeled DROPPED.
            if (f.FlightStatus == "DROPPED" && !livePos) return ("DROPPED", "r");
            // Deliberately NOT gated on livePos: a coasting flight is still airborne, and making
            // the label depend on freshness would flip it across a single missed radar scan.
            if (f.Latitude != null && (f.GroundSpeed ?? 0) > 40) return ("AIRBORNE", "g");
            if (f.FlightStatus == "PROPOSED" || f.Latitude == null) return ("PRE-DEPARTURE", "");
        }
        if (asd != null && (asd.SpeedKts ?? 0) < 40) return ("ON SURFACE", "g");
        if (tais != null) return ("TERMINAL", "g");
        return ("TRACKED", "");
    }

    // Line-4 HSF (heading / speed / free text) — mirrors hsf() in track.js.
    private static string? HsfText(FlightState f)
    {
        var p = new List<string>();
        if (!string.IsNullOrEmpty(f.ClearanceHeading)) p.Add("H" + f.ClearanceHeading);
        if (!string.IsNullOrEmpty(f.ClearanceSpeed)) p.Add("S" + f.ClearanceSpeed);
        if (!string.IsNullOrEmpty(f.ClearanceText)) p.Add(f.ClearanceText);
        return p.Count > 0 ? string.Join(" ", p) : null;
    }

    private static void Row(StringBuilder sb, string k, string? v) { if (!string.IsNullOrEmpty(v)) sb.Append(He(k)).Append(": ").Append(He(v)).Append("<br>"); }

    private static string HmDt(DateTime? dt) => dt == null ? "" : dt.Value.ToString("HHmm") + "Z";

    /// "SID.TRANS" / "TRANS.STAR" — joins a procedure and its transition fix, skipping blanks.
    private static string? Dot(string? a, string? b)
    {
        var parts = new[] { a, b }.Where(x => !string.IsNullOrEmpty(x)).ToArray();
        return parts.Length == 0 ? null : string.Join(".", parts);
    }

    /// "BRDJE 1245Z" — a TFMS fix with its crossing time when one is known.
    private static string? FixAt(string? fix, DateTime? at) =>
        string.IsNullOrEmpty(fix) ? null : fix + (at != null ? " " + HmDt(at) : "");

    private static IResult TextPage(ServerContext ctx, string? cs)
    {
        cs = (cs ?? "").Trim().ToUpperInvariant();
        string? Freq(string? key) => FreqOf(ctx, key);
        var sb = new StringBuilder(2048);
        sb.Append("<!doctype html><html><head><meta charset=utf-8><meta name=viewport content=\"width=device-width,initial-scale=1\">");
        if (cs.Length > 0) sb.Append("<meta http-equiv=refresh content=30>");
        sb.Append("<title>").Append(cs.Length > 0 ? He(cs) : "Track").Append("</title>");
        sb.Append("<style>body{background:#000;color:#cc4;font:14px/1.55 monospace;margin:8px;max-width:680px}h2{font-size:12px;color:#888;border-bottom:1px solid #333;margin:15px 0 5px;letter-spacing:1px}b{color:#fff}.w{color:#f80}.g{color:#4c4}.r{color:#f44}.d{color:#888}a{color:#4af}input{background:#111;color:#cc4;border:1px solid #444;padding:8px;text-transform:uppercase;width:9em}button{background:#123;color:#bcf;border:1px solid #356;padding:8px 12px}.rt{color:#dda;word-break:break-all}.ban{background:#2a1e0a;border:1px solid #5a4010;color:#f80;padding:6px 9px;border-radius:6px;margin:9px 0;font-weight:bold}.frq{margin:5px 0}.frq b{font-size:16px}.blk{margin-top:9px}.ph{display:inline-block;padding:2px 9px;border:1px solid #333;border-radius:5px;margin-top:7px;font-weight:bold}</style>");
        sb.Append("</head><body>");
        sb.Append("<form action=/t><input name=cs value=\"").Append(He(cs)).Append("\" placeholder=CALLSIGN> <button>TRACK</button>");
        if (cs.Length > 0) sb.Append(" &nbsp;<a href=/track/").Append(He(cs)).Append(">full page</a>");
        sb.Append("</form>");

        if (cs.Length == 0) { sb.Append("<p class=d>Enter a callsign to follow a flight.<br>This is the light text-only version (no JS, auto-refresh 30s) for slow wifi.</p></body></html>"); return Results.Content(sb.ToString(), "text/html; charset=utf-8"); }

        // LADD: don't surface a blocked aircraft on the public text page.
        if (LaddService.IsBlocked(cs, null)) { sb.Append("<p class=d>No data available.</p></body></html>"); return Results.Content(sb.ToString(), "text/html; charset=utf-8"); }

        var flights = Matching(ctx, cs);
        var tdlsAc = ctx.Tdls.AircraftByCallsign(cs);
        var taisTracks = ctx.Tais.TracksByCallsign(cs);
        var asdexTracks = ctx.Asdex.TracksByCallsign(cs);
        var tfms = ctx.Tfms.FindByCallsign(cs);
        var (legO, legD) = LegOf(flights);
        var tfdmFlights = ctx.Tfdm.FlightsByCallsign(cs, legO, legD);
        var ho = new List<FlightEvent>();
        string? edct = null;
        foreach (var f in flights) { foreach (var e in f.GetAllEvents()) if (HandoffSources.Contains(e.Source)) ho.Add(e); if (edct == null && !string.IsNullOrEmpty(f.EdctTime)) edct = f.EdctTime; }

        if (flights.Count == 0 && tdlsAc.Count == 0 && taisTracks.Count == 0 && asdexTracks.Count == 0 && tfms == null && tfdmFlights.Count == 0)
        { sb.Append("<p class=w>Nothing is tracking ").Append(He(cs)).Append(" right now.</p></body></html>"); return Results.Content(sb.ToString(), "text/html; charset=utf-8"); }

        var best = flights.OrderBy(f => f.Latitude.HasValue ? 0 : 1)
            .ThenBy(f => f.LastPositionTime == default ? 9999 : (DateTime.UtcNow - f.LastPositionTime).TotalSeconds).FirstOrDefault();
        var tais0 = taisTracks.FirstOrDefault();
        var asd0 = asdexTracks.FirstOrDefault();

        // ── Hero: callsign, route, type, phase, prominent frequencies ──
        sb.Append("<div style=font-size:22px;color:#fff;margin:8px 0 2px>").Append(He(cs)).Append("</div>");
        var org = best?.Origin ?? tais0?.Origin ?? asd0?.FpOrigin ?? tfms?.DepArpt;
        var dst = best?.Destination ?? tais0?.Destination ?? asd0?.FpDestination ?? tfms?.ArrArpt;
        var type = best?.AircraftType ?? tais0?.AircraftType ?? asd0?.AircraftType ?? tfms?.AircraftType;
        var wake = best?.WakeCategory;
        sb.Append("<div>").Append(He(string.IsNullOrEmpty(org) ? "????" : org)).Append(" &#9656; ").Append(He(string.IsNullOrEmpty(dst) ? "????" : dst));
        var sub = new List<string>();
        if (!string.IsNullOrEmpty(type)) sub.Add(type + (string.IsNullOrEmpty(wake) ? "" : "/" + wake));
        if (!string.IsNullOrEmpty(best?.Registration)) sub.Add(best!.Registration!);
        if (sub.Count > 0) sb.Append(" · ").Append(He(string.Join(" · ", sub)));
        sb.Append("</div>");

        var ph = PhaseOf(best, asd0, tais0);
        sb.Append("<div class=\"ph ").Append(ph.cls).Append("\">").Append(He(ph.label)).Append("</div>");

        // Prominent "next frequency" handoff banner (en-route SFDPS, else STARS/TAIS).
        var hoF = flights.FirstOrDefault(f => !string.IsNullOrEmpty(f.HandoffEvent) && !string.IsNullOrEmpty(f.HandoffReceiving));
        if (hoF != null)
        {
            var he = hoF.HandoffEvent!.ToUpperInvariant();
            var label = (he.Contains("INITIAT") || he.Contains("PROPOS")) ? "HANDOFF PENDING"
                      : he.Contains("ACCEPT") ? "HANDOFF ACCEPTED"
                      : he.Contains("EXECUT") ? "HANDING OFF" : "HANDOFF";
            var (recv, recvTracon) = MapFacToken(ctx, hoF.ReportingFacility, hoF.HandoffReceiving!);
            var rf = Freq(recv);
            var recvDisp = recvTracon != null ? recv + " (" + hoF.HandoffReceiving + ")" : recv;
            sb.Append("<div class=ban>").Append(He(label)).Append(" NEXT &#9656; <b>").Append(He(recvDisp)).Append("</b>");
            if (rf != null) sb.Append(" &#183; <b>").Append(He(rf)).Append("</b>");
            sb.Append("</div>");
        }
        else if (tais0 != null && !string.IsNullOrEmpty(tais0.PendingHandoff))
        {
            var recv = tais0.Facility + "/" + tais0.PendingHandoff;
            var rf = Freq(recv);
            sb.Append("<div class=ban>STARS HANDOFF NEXT &#9656; <b>").Append(He(recv)).Append("</b>");
            if (rf != null) sb.Append(" &#183; <b>").Append(He(rf)).Append("</b>");
            sb.Append("</div>");
        }

        // Current controller frequency (center + terminal), up front. Map a TRACON NAS code to its
        // real id (raw code kept in parens).
        if (best?.ControllingFacility != null)
        {
            var tracon = ResolveTracon(ctx, best.ReportingFacility, best.ControllingFacility);
            var fac = tracon ?? best.ControllingFacility;
            var cf = Freq(fac + "/" + (best.ControllingSector ?? ""));
            var disp = fac + (best.ControllingSector != null ? "/" + best.ControllingSector : "") + (tracon != null ? " (" + best.ControllingFacility + ")" : "");
            if (cf != null) sb.Append("<div class=frq>&#9673; <b>").Append(He(cf)).Append("</b> <span class=d>")
                .Append(He(disp)).Append(" · center</span></div>");
        }
        if (tais0?.Owner != null)
        {
            var tf = Freq(tais0.Facility + "/" + tais0.Owner);
            if (tf != null) sb.Append("<div class=frq><span class=g>&#9673; <b>").Append(He(tf)).Append("</b></span> <span class=d>")
                .Append(He(tais0.Facility + "/" + tais0.Owner)).Append(" · terminal</span></div>");
        }

        // Source presence line.
        var srcs = new List<string>();
        if (flights.Count > 0) srcs.Add("SFDPS");
        if (tfms != null) srcs.Add("TFMS");
        if (tdlsAc.Count > 0) srcs.Add("TDLS");
        if (taisTracks.Count > 0) srcs.Add("STARS");
        if (asdexTracks.Count > 0) srcs.Add("ASDE-X");
        if (tfdmFlights.Count > 0) srcs.Add("TFDM");
        if (!string.IsNullOrEmpty(edct)) srcs.Add("EDCT");
        if (srcs.Count > 0) sb.Append("<div class=d style=margin-top:7px>in: <span class=g>").Append(He(string.Join(" · ", srcs))).Append("</span></div>");

        // ── POSITION / OWNERSHIP ──
        if (flights.Count > 0)
        {
            sb.Append("<h2>POSITION / OWNERSHIP</h2>");
            var artccs = new List<string>();
            foreach (var f in flights) { AddU(artccs, ResolveTracon(ctx, f.ReportingFacility, f.ControllingFacility) ?? f.ControllingFacility); AddU(artccs, f.ReportingFacility); foreach (var k in f.ComputerIds.Keys) AddU(artccs, k); }
            sb.Append("Tracked by: <b>").Append(He(string.Join(" ", artccs))).Append("</b>");
            bool first = true;
            foreach (var f in flights)
            {
                var fTracon = ResolveTracon(ctx, f.ReportingFacility, f.ControllingFacility);
                var fFac = fTracon ?? f.ControllingFacility;
                sb.Append("<div class=blk><b>").Append(He(fFac ?? f.ReportingFacility ?? "?"));
                if (f.ControllingSector != null) sb.Append("/").Append(He(f.ControllingSector));
                sb.Append("</b>");
                if (fTracon != null) sb.Append(" <span class=d>(").Append(He(f.ControllingFacility!)).Append(")</span>");
                if (!first) sb.Append(" <span class=d>(also tracking)</span>");
                first = false;
                var cid = (f.ControllingFacility != null && f.ComputerIds.TryGetValue(f.ControllingFacility, out var cc)) ? cc : f.ComputerId;
                if (!string.IsNullOrEmpty(cid)) sb.Append(" CID ").Append(He(cid));
                var freq = Freq((fFac ?? "") + "/" + (f.ControllingSector ?? ""));
                if (freq != null) sb.Append(" &#183; <b>").Append(He(freq)).Append("</b>");
                sb.Append("<br>");
                if (!string.IsNullOrEmpty(f.HandoffEvent) && !string.IsNullOrEmpty(f.HandoffReceiving))
                {
                    var (hrecv, hrecvTracon) = MapFacToken(ctx, f.ReportingFacility, f.HandoffReceiving!);
                    var hrFreq = Freq(hrecv);
                    var hrecvDisp = hrecvTracon != null ? hrecv + " (" + f.HandoffReceiving + ")" : hrecv;
                    sb.Append("<span class=w>Handoff ").Append(He(HoStatus(f.HandoffEvent))).Append(": ").Append(He(f.HandoffTransferring ?? "?")).Append(" &#9656; ").Append(He(hrecvDisp));
                    if (hrFreq != null) sb.Append(" (").Append(He(hrFreq)).Append(")");
                    sb.Append("</span><br>");
                }
                else if (!string.IsNullOrEmpty(f.HandoffEvent))
                {
                    sb.Append("<span class=w>Handoff ").Append(He(HoStatus(f.HandoffEvent))).Append(": ").Append(He(f.HandoffTransferring ?? "?")).Append(" &#9656; ?</span><br>");
                }
                if (!string.IsNullOrEmpty(f.PointoutOriginatingUnit) || !string.IsNullOrEmpty(f.PointoutReceivingUnit))
                    sb.Append("Point-out: ").Append(He(AnnotateFreqs(ctx, (f.PointoutOriginatingUnit ?? "?") + " ▸ " + (f.PointoutReceivingUnit ?? "?")))).Append("<br>");
                sb.Append(He(AltText(f)));
                if (f.GroundSpeed != null) sb.Append(" · ").Append((int)Math.Round(f.GroundSpeed.Value)).Append(" kt");
                if (!string.IsNullOrEmpty(f.Squawk)) sb.Append(" · sqk ").Append(He(f.Squawk));
                if (!string.IsNullOrEmpty(f.AssignedSquawk) && f.AssignedSquawk != f.Squawk) sb.Append(" <span class=d>(asgn ").Append(He(f.AssignedSquawk)).Append(")</span>");
                sb.Append("<br>");
                var l4 = HsfText(f);
                if (l4 != null) sb.Append("<span class=w>Line 4: ").Append(He(l4)).Append("</span><br>");
                if (f.Latitude != null)
                {
                    sb.Append("Pos ").Append(f.Latitude.Value.ToString("F3")).Append(", ").Append(f.Longitude!.Value.ToString("F3"));
                    if (f.LastPositionTime != default) sb.Append(" <span class=d>(").Append((int)(DateTime.UtcNow - f.LastPositionTime).TotalSeconds).Append("s old)</span>");
                    sb.Append("<br>");
                }
                if (f.CoastIndicator) sb.Append("<span class=w>COAST</span><br>");
                if (!string.IsNullOrEmpty(f.FlightStatus) && f.FlightStatus != "ACTIVE") sb.Append("Status: ").Append(He(f.FlightStatus)).Append("<br>");
                if (!f.ComputerIds.IsEmpty) sb.Append("<span class=d>CIDs ").Append(He(string.Join("  ", f.ComputerIds.Select(kv => kv.Key + ":" + kv.Value)))).Append("</span><br>");
                sb.Append("</div>");
            }
        }

        // ── TERMINAL (STARS / TAIS) ──
        if (taisTracks.Count > 0)
        {
            sb.Append("<h2>TERMINAL (STARS)</h2>");
            foreach (var t in taisTracks)
            {
                sb.Append("<div class=blk><b>").Append(He(t.Facility));
                if (!string.IsNullOrEmpty(t.Owner)) sb.Append("/").Append(He(t.Owner));
                sb.Append("</b>");
                var tf = Freq(t.Facility + "/" + (t.Owner ?? ""));
                if (tf != null) sb.Append(" &#183; <b>").Append(He(tf)).Append("</b>");
                if (!string.IsNullOrEmpty(t.TrackNum)) sb.Append(" <span class=d>#").Append(He(t.TrackNum)).Append("</span>");
                sb.Append("<br>");
                if (!string.IsNullOrEmpty(t.EntryFix) || !string.IsNullOrEmpty(t.ExitFix))
                    sb.Append(He(string.IsNullOrEmpty(t.EntryFix) ? "—" : t.EntryFix)).Append(" &#9656; ").Append(He(string.IsNullOrEmpty(t.ExitFix) ? "—" : t.ExitFix)).Append("<br>");
                var sp = string.Join(" ", new[] { t.Scratchpad1, t.Scratchpad2 }.Where(x => !string.IsNullOrEmpty(x)));
                var meta = new List<string>();
                if (!string.IsNullOrEmpty(sp)) meta.Add("SP " + sp);
                if (!string.IsNullOrEmpty(t.Runway)) meta.Add("RWY " + t.Runway);
                if (meta.Count > 0) sb.Append(He(string.Join(" · ", meta))).Append("<br>");
                if (!string.IsNullOrEmpty(t.PendingHandoff))
                {
                    var hf = Freq(t.Facility + "/" + t.PendingHandoff);
                    sb.Append("<span class=w>H/O &#9656; ").Append(He(t.PendingHandoff)).Append(hf != null ? " (" + He(hf) + ")" : "").Append("</span><br>");
                }
                var tl = new List<string>();
                if (t.AltitudeFeet != null) tl.Add("FL" + Math.Round(t.AltitudeFeet.Value / 100.0));
                if (t.GroundSpeedKnots != null) tl.Add(t.GroundSpeedKnots + " kt");
                if (!string.IsNullOrEmpty(t.AssignedSquawk)) tl.Add("sqk " + t.AssignedSquawk);
                if (tl.Count > 0) sb.Append(He(string.Join(" · ", tl))).Append("<br>");
                sb.Append("</div>");
            }
        }

        // ── HANDOFF / POINT-OUT HISTORY ──
        if (ho.Count > 0)
        {
            sb.Append("<h2>HANDOFF / POINT-OUT HISTORY</h2>");
            foreach (var e in ho.GroupBy(x => x.Time + x.Summary).Select(g => g.First()).OrderByDescending(x => x.Time).Take(12))
                sb.Append(He(Hm(e.Time))).Append(" <span class=g>").Append(He(e.Source)).Append("</span> ").Append(He(AnnotateFreqs(ctx, e.Summary))).Append("<br>");
        }

        if (!string.IsNullOrEmpty(edct)) sb.Append("<h2>EDCT</h2>Controlled departure <b>").Append(He(Hm(edct))).Append("</b>");

        // ── FLIGHT PLAN ──
        if (best != null)
        {
            sb.Append("<h2>FLIGHT PLAN</h2>");
            Row(sb, "Origin", best.Origin); Row(sb, "Destination", best.Destination);
            if (!string.IsNullOrEmpty(best.DivertTo)) Row(sb, "Route ends at", best.DivertTo + " (possible diversion)");
            Row(sb, "Alternate", best.AlternateAerodrome);
            Row(sb, "Rules", best.FlightRules); Row(sb, "Type", best.FlightType); Row(sb, "STAR", best.STAR);
            Row(sb, "Altitude", AltText(best));
            if (best.RequestedAltitude != null) Row(sb, "Req. Alt", Fl(best.RequestedAltitude));
            if (best.RequestedSpeed != null) Row(sb, "Req. Speed", (int)Math.Round(best.RequestedSpeed.Value) + " kt");
            Row(sb, "EET", best.EstimatedElapsedTimes); Row(sb, "Operator", best.Operator); Row(sb, "Originator", best.Originator);
            var rmk = best.Remarks?.Replace('|', ' ').Trim();
            Row(sb, "Remarks", string.IsNullOrEmpty(rmk) ? null : rmk);
            var route = best.OriginalRoute ?? best.Route;
            if (!string.IsNullOrEmpty(route)) sb.Append("Route:<br><span class=rt>").Append(He(route)).Append("</span><br>");
            sb.Append("<div class=d style=margin-top:6px>EQUIPMENT / CAPABILITIES</div>");
            Row(sb, "Equipment", best.EquipmentQualifier); Row(sb, "PBN", best.PBNCode);
            Row(sb, "Navigation", string.Join("  ", new[] { best.NavigationCode, best.OtherNavigationCapabilities }.Where(x => !string.IsNullOrEmpty(x))));
            Row(sb, "Comm", string.Join("  ", new[] { best.CommunicationCode, best.OtherCommunicationCapabilities }.Where(x => !string.IsNullOrEmpty(x))));
            Row(sb, "Data Link", string.Join("  ", new[] { best.DataLinkCode, best.OtherDataLink }.Where(x => !string.IsNullOrEmpty(x))));
            Row(sb, "Surveillance", string.Join("  ", new[] { best.SurveillanceCode, best.OtherSurveillanceCapabilities }.Where(x => !string.IsNullOrEmpty(x))));
            Row(sb, "SELCAL", best.SELCAL); Row(sb, "Performance", best.AircraftPerformance);
        }

        // ── TDLS (clearance / departure) ──
        if (tdlsAc.Count > 0)
        {
            sb.Append("<h2>TDLS</h2>");
            foreach (var ac in tdlsAc)
            {
                sb.Append("<div class=d style=margin-top:6px>").Append(He(ac.Airport)).Append(" · ").Append(He(ac.AircraftType ?? ""));
                if (!string.IsNullOrEmpty(ac.Destination)) sb.Append(" &#8594; ").Append(He(ac.Destination));
                sb.Append("</div>");
                foreach (var m in ac.MessagesTyped().OrderByDescending(m => m.Time).Take(8))
                {
                    if (m.Type == "DEPART")
                    {
                        var parts = new List<string>();
                        if (!string.IsNullOrEmpty(m.Gate)) parts.Add("Gate " + m.Gate);
                        if (m.ClearanceTime != null) parts.Add("CLR " + HmDt(m.ClearanceTime));
                        if (m.TaxiTime != null) parts.Add("TAXI " + HmDt(m.TaxiTime));
                        if (m.TakeoffTime != null) parts.Add("T/O " + HmDt(m.TakeoffTime));
                        if (!string.IsNullOrEmpty(m.TakeoffRunway)) parts.Add("RWY " + m.TakeoffRunway);
                        sb.Append("<span class=w>DEP</span> ").Append(He(m.Time.ToString("HHmm"))).Append("Z ").Append(He(string.Join(" · ", parts))).Append("<br>");
                    }
                    else
                    {
                        var body = System.Text.RegularExpressions.Regex.Replace(m.DataBody ?? "", @"^\d{3}\s*", "");
                        sb.Append("<span class=g>CPDLC</span> ").Append(He(m.Time.ToString("HHmm"))).Append("Z<br><span class=rt>").Append(He(body)).Append("</span><br>");
                    }
                }
            }
        }

        // ── SURFACE (ASDE-X) ──
        if (asdexTracks.Count > 0)
        {
            sb.Append("<h2>SURFACE (ASDE-X)</h2>");
            foreach (var t in asdexTracks)
            {
                sb.Append("<div class=d style=margin-top:6px>").Append(He(t.Airport)).Append(" · SURFACE</div>");
                var p = new List<string>();
                if (!string.IsNullOrEmpty(t.TargetType)) p.Add(t.TargetType);
                var gate = t.TdlsGate ?? t.GateCode; if (!string.IsNullOrEmpty(gate)) p.Add("gate " + gate);
                if (!string.IsNullOrEmpty(t.TdlsRunway)) p.Add("rwy " + t.TdlsRunway);
                if (t.SpeedKts != null) p.Add(t.SpeedKts + " kt");
                if (t.HeadingDegrees != null) p.Add(Math.Round(t.HeadingDegrees.Value) + "°");
                if (t.AltitudeFeet != null) p.Add(Math.Round(t.AltitudeFeet.Value) + " ft");
                if (!string.IsNullOrEmpty(t.Squawk)) p.Add("sqk " + t.Squawk);
                sb.Append(He(string.Join(" · ", p))).Append("<br>");
                sb.Append("Pos ").Append(t.Latitude.ToString("F4")).Append(", ").Append(t.Longitude.ToString("F4"))
                  .Append(" <span class=d>(").Append((int)(DateTime.UtcNow - t.LastSeen).TotalSeconds).Append("s old)</span><br>");
            }
        }

        // ── SURFACE / DEPARTURE (TFDM) ──
        if (tfdmFlights.Count > 0)
        {
            static string? Dm(string? d)  // ISO8601 duration → "N min"
            {
                if (string.IsNullOrEmpty(d)) return null;
                var m = System.Text.RegularExpressions.Regex.Match(d, @"P(?:T)?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?");
                if (!m.Success) return d;
                int min = (m.Groups[1].Success ? int.Parse(m.Groups[1].Value) : 0) * 60
                        + (m.Groups[2].Success ? int.Parse(m.Groups[2].Value) : 0);
                return min + " min";
            }
            sb.Append("<h2>SURFACE / DEPARTURE (TFDM)</h2>");
            foreach (var f in tfdmFlights)
            {
                sb.Append("<div class=d style=margin-top:6px>").Append(He(f.Airport)).Append(" · SURFACE</div>");
                Row(sb, "Off-block (TOBT)", Hm(f.OffBlockTime));
                Row(sb, "TSAT (est dep)", Hm(f.EstDepartureTime));
                Row(sb, "Runway", f.RunwayActual ?? f.RunwayAssigned ?? f.RunwayPredicted);
                Row(sb, "Ramp spot", f.ActualSpot ?? f.PredictedSpot);
                Row(sb, "Taxi-out est", Dm(f.TaxiOutEst));
                Row(sb, "Dep sequence", f.DepSeq);
                Row(sb, "Delay", Dm(f.DelayActual ?? f.DelayCurrent ?? f.DelayPredicted));
                Row(sb, "APREQ release", Hm(f.ApreqReleaseTime));
                Row(sb, "Dest", f.Dest);
            }
        }

        // ── TRAFFIC FLOW (TFMS) ──
        // TFMS carries the filed NAS route and the predicted center/fix transit, often hours before
        // the flight reaches US airspace and appears in SFDPS — for an inbound international leg
        // this is frequently the only source with a route, so the route is worth the bytes here.
        if (tfms != null)
        {
            var etd = tfms.Etd;
            // TFMS gives crossings as seconds elapsed from ETD → resolve to wall clock (cf. GetSectorFlights).
            // Long lists are windowed around the next crossing still ahead, so a flight already halfway
            // along its route shows the part it is actually flying instead of the first N fixes.
            string? Cross(IEnumerable<(string Name, int? El)> src, int cap)
            {
                var all = src.Select(x => (x.Name,
                        At: etd != null && x.El != null ? etd.Value.AddSeconds(x.El.Value) : (DateTime?)null))
                    .ToList();
                if (all.Count == 0) return null;
                var next = all.FindIndex(x => x.At != null && x.At > DateTime.UtcNow);
                int start = all.Count <= cap ? 0
                    : Math.Max(0, Math.Min(all.Count - cap, next < 0 ? 0 : next - 2));
                var parts = new List<string>();
                if (start > 0) parts.Add("+" + start);
                parts.AddRange(all.Skip(start).Take(cap)
                    .Select(x => x.Name + (x.At != null ? " " + HmDt(x.At) : "")));
                var tail = all.Count - start - Math.Min(cap, all.Count - start);
                if (tail > 0) parts.Add("+" + tail);
                return string.Join(" > ", parts);
            }

            sb.Append("<h2>TRAFFIC FLOW (TFMS)</h2>");
            Row(sb, "Departure", tfms.DepArpt); Row(sb, "Arrival", tfms.ArrArpt); Row(sb, "Status", tfms.FlightStatus);
            Row(sb, "Type", tfms.AircraftType ?? tfms.AircraftModel);
            Row(sb, "Route", tfms.RouteOfFlight);
            Row(sb, "Dep proc", Dot(tfms.DpName, tfms.DpTransitionFix));
            Row(sb, "Arr proc", Dot(tfms.StarTransitionFix, tfms.Star));
            Row(sb, "Airways", tfms.Airways != null ? string.Join(" ", tfms.Airways) : null);
            Row(sb, "Dep fix", FixAt(tfms.DepartureFix, tfms.DepartureFixTime));
            Row(sb, "Arr fix", FixAt(tfms.ArrivalFix, tfms.ArrivalFixTime));
            Row(sb, "Coord fix", FixAt(tfms.CoordinationFix, tfms.CoordinationTime));
            Row(sb, "Boundary", FixAt(tfms.BoundaryFix, tfms.BoundaryCrossingTime));
            if (tfms.Fixes != null)
                Row(sb, "Fixes", Cross(tfms.Fixes.OrderBy(f => f.SequenceNumber).Select(f => (f.Name, f.ElapsedTime)), 14));
            if (tfms.Centers != null)
                Row(sb, "Centers", Cross(TfmsFlight.FirstEntries(tfms.Centers).Select(c => (c.Name, c.ElapsedEntryTime)), 12));
            Row(sb, "ETD", HmDt(tfms.Etd)); Row(sb, "ETA", HmDt(tfms.Eta));
            if (tfms.Eta != null && tfms.OriginalArrival != null)
            {
                var d = (int)Math.Round((tfms.Eta.Value - tfms.OriginalArrival.Value).TotalMinutes);
                if (d != 0) Row(sb, "vs orig. ETA", (d > 0 ? "+" : "") + d + " min");
            }
            if (tfms.RequestedAltitude != null) Row(sb, "Req. alt", "FL" + (tfms.RequestedAltitude.Value / 100).ToString("000"));
            if (tfms.Altitude != null) Row(sb, "Altitude", tfms.Altitude + " ft");
            if (tfms.Speed != null) Row(sb, "Speed", tfms.Speed + " kt");
            if (DemandChart.DiversionText(tfms.DiversionIndicator) is { } dvt) Row(sb, "Diversion", dvt);
        }

        sb.Append("<p class=d style=margin-top:16px>text mode · auto-refresh 30s · ").Append(DateTime.UtcNow.ToString("HHmm")).Append("Z</p></body></html>");
        return Results.Content(sb.ToString(), "text/html; charset=utf-8");
    }
}
