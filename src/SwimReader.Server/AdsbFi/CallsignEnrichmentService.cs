using System.Collections.Concurrent;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using SwimReader.Core.Bus;
using SwimReader.Core.Events;
using SwimReader.Core.Models;
using SwimReader.Server.Adapters;

namespace SwimReader.Server.AdsbFi;

public sealed class CallsignEnrichmentService : BackgroundService
{
    private readonly IEventBus _eventBus;
    private readonly MultiAdsbClient _multiClient;
    private readonly AdsbFiCache _cache;
    private readonly TrackStateManager _trackState;
    private readonly SwimCorrelationSource _swim;
    private readonly AdsbFiOptions _options;
    private readonly ILogger<CallsignEnrichmentService> _logger;

    // Targets not to try again yet, mapped to the time they may be tried again. A published
    // match holds for EnrichedHold; a match skipped because its callsign was already in use is
    // retried after DuplicateRetry. That second case used to hold for the full five minutes too,
    // so one bad pairing (an untagged return that happened to sit next to an aircraft the
    // facility already had tagged) left the target unnamed for five minutes after the two had
    // separated.
    private readonly ConcurrentDictionary<string, DateTime> _enrichedTargets = new();
    private static readonly TimeSpan EnrichedHold = TimeSpan.FromMinutes(5);
    private static readonly TimeSpan DuplicateRetry = TimeSpan.FromSeconds(30);

    private bool Suppressed(string key)
        => _enrichedTargets.TryGetValue(key, out var until) && until > DateTime.UtcNow;
    // Track callsigns we've already published per facility to prevent duplicates
    private readonly ConcurrentDictionary<string, DateTime> _publishedCallsigns = new();

    // Pending enrichment work: enrichKey -> latest track data
    // Written by the fast event consumer, read by the enrichment worker
    private readonly ConcurrentDictionary<string, TrackPositionEvent> _pendingWork = new();

    // Combined regional aircraft data, indexed for fast lookup
    private volatile AircraftIndex? _regionIndex;
    /// <summary>Last ADS-B region sweep, kept so the index can be rebuilt on the fast cadence
    /// when only the SWIM half has changed.</summary>
    private volatile IReadOnlyList<AdsbFiAircraft> _adsbSet = Array.Empty<AdsbFiAircraft>();

    // ── Per-tier counters ───────────────────────────────────────────────────
    //
    // "Is the beacon reader working?" was not answerable without turning on Debug logging on a
    // box whose journal is capped (see CLAUDE.md on logging volume), and silence from this
    // service is indistinguishable from "nothing matched". The DGScope receiver this is ported
    // from writes a log file for exactly that reason. Counting per tier also says WHY: a
    // position-only tier that sees candidates but rejects them all is a very different problem
    // from one that never gets a candidate.
    private long _srcAdsb, _srcSfdps, _srcTais;
    private long _seen, _queued, _matchHex, _matchSquawk, _matchPosition,
                 _posNoCoverage, _posNoCandidate, _posAmbiguous, _posUnplaceable,
                 _skippedNonDiscrete, _published, _skippedDuplicate;
    private DateTime _lastMatch;

    /// <summary>Enrichment counters for GET /diag — see the fields above for why they exist.</summary>
    public object Stats() => new
    {
        regionAircraft = _regionIndex?.ByHex.Count ?? 0,
        regionCells = _regionIndex?.ByCell.Count ?? 0,
        pending = _pendingWork.Count,
        tracksSeen = Interlocked.Read(ref _seen),
        tracksQueued = Interlocked.Read(ref _queued),
        // Which tier produced the match. positionOnly is the one that serves uncorrelated
        // targets, since TAIS publishes no Mode S code for them.
        matchedByHex = Interlocked.Read(ref _matchHex),
        matchedBySquawk = Interlocked.Read(ref _matchSquawk),
        matchedByPosition = Interlocked.Read(ref _matchPosition),
        // Why the position tier declined: nothing in the 1.5 NM / 500 ft gate, versus two or
        // more in it (rejected on purpose — with no tiebreaker, picking the closer one is a
        // coin flip that produces a confidently wrong callsign).
        // No ADS-B target within ~90 NM at all: the region set doesn't cover this facility.
        // Loosening the gate cannot help these; only more coverage can.
        positionNoCoverage = Interlocked.Read(ref _posNoCoverage),
        positionNoCandidate = Interlocked.Read(ref _posNoCandidate),
        positionAmbiguous = Interlocked.Read(ref _posAmbiguous),
        // Candidates near a position-only track that were left out because their position could
        // not be placed at the track's time (age unknown, older than 75 s, or no velocity and
        // more than 10 s off). See EnrichmentGate: comparing those raw is what made the tier
        // both miss real matches and hand out wrong callsigns.
        positionCandidatesUnplaceable = Interlocked.Read(ref _posUnplaceable),
        // Tracks whose only identifier was a non-discrete code (1200, 7700, any xx00), so the
        // squawk tier correctly refused them and they fell through to position-only.
        nonDiscreteSquawk = Interlocked.Read(ref _skippedNonDiscrete),
        published = Interlocked.Read(ref _published),
        skippedDuplicate = Interlocked.Read(ref _skippedDuplicate),
        lastMatch = _lastMatch == default ? null : _lastMatch.ToString("o"),
        // WHICH source produced the name, independent of which tier did. Without this split a
        // rising match count cannot distinguish "ADS-B coverage improved" from "we started
        // reading our own feed", and the two have completely different follow-ups.
        matchedFromAdsb = Interlocked.Read(ref _srcAdsb),
        matchedFromSfdps = Interlocked.Read(ref _srcSfdps),
        matchedFromTais = Interlocked.Read(ref _srcTais),
        swim = _swim.Stats(),
        // Per ADS-B API: answers, failures, and whether it is out of rotation (403 = needs an API
        // key, 429 = quota spent). Two of three sources were dead for an unknown time before
        // this existed, because their failures were logged at Debug.
        adsbSources = _multiClient.Stats(),
    };

    public CallsignEnrichmentService(
        IEventBus eventBus,
        MultiAdsbClient multiClient,
        AdsbFiCache cache,
        SwimCorrelationSource swim,
        TrackStateManager trackState,
        IOptions<AdsbFiOptions> options,
        ILogger<CallsignEnrichmentService> logger)
    {
        _eventBus = eventBus;
        _multiClient = multiClient;
        _cache = cache;
        _swim = swim;
        _trackState = trackState;
        _options = options.Value;
        _logger = logger;
    }

    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        _logger.LogInformation("Callsign enrichment service started (3-source hybrid)");

        _ = CleanupLoopAsync(ct);
        _ = EnrichmentWorkerAsync(ct);
        _ = SwimRefreshLoopAsync(ct);

        // Fast event consumer: reads events quickly and queues enrichment work
        await foreach (var evt in _eventBus.SubscribeAsync("CallsignEnrichment", ct))
        {
            // A correlated flight plan is where a tagged target's identity actually lives: TAIS
            // leaves TrackPositionEvent.Callsign null for all but a handful of tracks, so reading
            // identity off the position event alone gave this source one usable entry in the
            // whole NAS. Both halves are needed, joined on (facility, track number).
            if (evt is FlightPlanDataEvent fp)
            {
                _swim.NoteFlightPlan(fp);
                continue;
            }
            if (evt is not TrackPositionEvent track)
                continue;

            Interlocked.Increment(ref _seen);

            // Every track's position is recorded, correlated or not — whether it can serve as
            // evidence depends on a flight plan that may not have arrived yet. The same aircraft
            // is often untagged at the neighboring facility, and this loop already sees every
            // one of them, so remembering costs an index entry and names 24.6% of untagged
            // targets that ADS-B could not.
            _swim.NotePosition(track);

            // Skip tracks that already have a callsign or are frozen/pseudo
            if (!string.IsNullOrEmpty(track.Callsign))
                continue;
            if (track.IsFrozen || track.IsPseudo)
                continue;
            if (!BeaconCodes.IsDiscrete(track.Squawk) && !track.ModeSCode.HasValue)
                Interlocked.Increment(ref _skippedNonDiscrete);

            // Key by the strongest identifier the track has. A non-discrete code (1200, 7700,
            // any xx00 — see BeaconCodes) is NOT an identifier: it is shared, so keying on it
            // would also make every 1200 in the facility collide on one enrichment slot. Those
            // fall through to a track-number key and are matched on position alone, on a much
            // tighter gate.
            var enrichKey = track.ModeSCode.HasValue
                ? $"MS:{track.ModeSCode.Value:X6}"
                : BeaconCodes.IsDiscrete(track.Squawk)
                    ? $"SQ:{track.Facility}:{track.Squawk}"
                    : $"PX:{track.Facility}:{track.TrackNumber}";

            // Skip already-enriched targets
            if (Suppressed(enrichKey))
                continue;

            // Queue for enrichment (update with latest position data)
            if (!_pendingWork.ContainsKey(enrichKey)) Interlocked.Increment(ref _queued);
            _pendingWork[enrichKey] = track;
        }
    }

    /// <summary>
    /// Enrichment worker: regional geo query approach.
    /// 1. Fetch regional geo circles covering CONUS (rotates across 3 APIs)
    /// 2. Build combined indexed lookup (by hex + by squawk + by callsign)
    /// 3. Match ALL pending tracks: hex first, then callsign, then squawk
    /// 4. For remaining Mode S keys not in regions, individual hex lookups
    /// </summary>
    private async Task EnrichmentWorkerAsync(CancellationToken ct)
    {
        await Task.Delay(TimeSpan.FromSeconds(5), ct);

        // Two cadences, because the two halves cost wildly different things.
        //
        // RefreshRegionsAsync is 20 rate-limited HTTP calls and belongs on the slow timer.
        // ProcessAllPendingAsync is pure in-memory matching against the index we already hold —
        // it costs nothing, so running it only once per refresh made every new track wait up to
        // a full minute for a callsign for no reason. An uncorrelated VFR target can be on and
        // off a TRACON's scope inside that window. The DGScope receiver this is ported from
        // polls every 5 s.
        //
        // Matching between refreshes uses an index up to 60 s old, which is fine: the gate is
        // 1.5 NM and ADS-B positions are interpolated against the TRACON track's CURRENT
        // position (the pending entry is overwritten by every TAIS update), so the error that
        // matters is the index's age, not the track's.
        var refreshInterval = _options.EnrichmentRegionRefresh;
        var matchInterval = TimeSpan.FromSeconds(Math.Max(5, refreshInterval.TotalSeconds / 6));
        //
        // The region refresh runs on its OWN loop. It used to be awaited inside this one, so no
        // matching happened while it ran — and with two of the three ADS-B sources refusing us,
        // a refresh took 44-164 s on the Pi (median ~105), during which `pending` grew from
        // 4,781 to 9,373 in five minutes. Now a slow refresh only delays the index, never the
        // matching against the index already held.
        _ = RegionRefreshLoopAsync(refreshInterval, ct);

        using var timer = new PeriodicTimer(matchInterval);
        var lastHexPass = DateTime.MinValue;

        while (true)
        {
            try
            {
                var hexPass = DateTime.UtcNow - lastHexPass >= refreshInterval;
                if (hexPass) lastHexPass = DateTime.UtcNow;
                await ProcessAllPendingAsync(allowHexLookups: hexPass, ct);
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested)
            {
                return;
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Error in enrichment worker cycle");
            }

            await timer.WaitForNextTickAsync(ct);
        }
    }

    private async Task RegionRefreshLoopAsync(TimeSpan interval, CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            var started = DateTime.UtcNow;
            try { await RefreshRegionsAsync(ct); }
            catch (OperationCanceledException) when (ct.IsCancellationRequested) { return; }
            catch (Exception ex) { _logger.LogWarning(ex, "ADS-B region refresh failed"); }
            var wait = interval - (DateTime.UtcNow - started);
            if (wait < TimeSpan.FromSeconds(5)) wait = TimeSpan.FromSeconds(5);
            try { await Task.Delay(wait, ct); }
            catch (OperationCanceledException) { return; }
        }
    }

    /// <summary>
    /// Keep the SWIM half of the index fresh, on its OWN loop.
    ///
    /// <para>It used to ride inside the matching cycle, which turned out to mean once every two
    /// minutes. That cycle is self-limiting: a pass is "slow" if 60 s have elapsed since the last
    /// region refresh, and a slow pass spends ~20 rate-limited region fetches plus up to 50
    /// individual hex lookups at ~1.1 s each. Once one pass exceeds 60 s, EVERY pass qualifies as
    /// slow, so it never comes back down — measured at 128 s between SFDPS fetches, against a
    /// source whose positions are filtered to 60 s old precisely so a 5 NM gate can trust them.
    /// Handing fresh positions to a gate two minutes later defeats the filter.</para>
    ///
    /// <para>Its own loop also costs nothing to run often: one HTTP call to a process on
    /// localhost, and an index rebuild over ~18k entries. The expensive, rate-limited half stays
    /// where it is.</para>
    /// </summary>
    private async Task SwimRefreshLoopAsync(CancellationToken ct)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(10));
        while (!ct.IsCancellationRequested)
        {
            try
            {
                await _swim.RefreshSfdpsAsync(ct);
                RebuildIndex();
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested) { return; }
            catch (Exception ex) { _logger.LogWarning(ex, "SWIM correlation refresh failed"); }
            try { await timer.WaitForNextTickAsync(ct); }
            catch (OperationCanceledException) { return; }
        }
    }

    /// <summary>
    /// Fetch aircraft from each configured region and build a combined index.
    /// Round-robins across all 3 ADS-B APIs via MultiAdsbClient.
    /// </summary>
    private async Task RefreshRegionsAsync(CancellationToken ct)
    {
        var regions = _options.EnrichmentRegions;
        if (regions.Count == 0) return;

        var sw = System.Diagnostics.Stopwatch.StartNew();
        var allAircraft = new Dictionary<string, AdsbFiAircraft>(StringComparer.OrdinalIgnoreCase);

        // Three at a time: the rate limiters are per-source and GetByLocationAsync now rotates
        // which source each region prefers, so three requests can genuinely be in flight. More
        // concurrency than sources would just queue on the same semaphores.
        using (var gate = new SemaphoreSlim(3))
        {
            var fetches = regions.Select(async region =>
            {
                await gate.WaitAsync(ct);
                try
                {
                    return await _multiClient.GetByLocationAsync(
                        region.Latitude, region.Longitude, region.RadiusNm, ct);
                }
                finally { gate.Release(); }
            }).ToList();

            foreach (var aircraft in await Task.WhenAll(fetches))
                foreach (var ac in aircraft)
                    if (!string.IsNullOrEmpty(ac.Hex))
                        allAircraft[ac.Hex] = ac; // Dedup by hex across overlapping regions
        }

        _adsbSet = allAircraft.Values.ToList();
        RebuildIndex();

        // Cross-populate hex cache for individual lookups
        foreach (var (hex, ac) in allAircraft)
            _cache.SetHex(hex, ac);

        _logger.LogInformation(
            "Enrichment regions refreshed: {RegionCount} regions, {AcCount} ADS-B aircraft in {Seconds:F1} s",
            regions.Count, allAircraft.Count, sw.Elapsed.TotalSeconds);
    }

    /// <summary>
    /// Build the lookup index from every source: the ADS-B region sweep, plus SFDPS and other
    /// facilities' already-correlated tracks.
    ///
    /// <para>They are merged into ONE index rather than consulted as a second matching path, so
    /// that every tier, every gate, the decline-on-ambiguity rule and the non-discrete beacon
    /// rule apply to the new candidates unchanged. A parallel matcher would be a second set of
    /// thresholds to keep in step with the first, and the ambiguity rule in particular only works
    /// if all candidates are in the same bucket — two sources each finding one "unique" match is
    /// exactly the coin flip that rule exists to refuse.</para>
    /// </summary>
    private void RebuildIndex()
    {
        var adsb = _adsbSet;
        var swim = _swim.Candidates();

        var byHex = new Dictionary<string, AdsbFiAircraft>(StringComparer.OrdinalIgnoreCase);
        var bySquawk = new Dictionary<string, List<AdsbFiAircraft>>(StringComparer.Ordinal);
        var byCallsign = new Dictionary<string, AdsbFiAircraft>(StringComparer.OrdinalIgnoreCase);
        var byCell = new Dictionary<(int, int), List<AdsbFiAircraft>>();

        // SWIM goes in AFTER ADS-B so that it wins a Mode S collision. Both are the same
        // aircraft; the difference is the name. ADS-B carries the pilot-entered flight id, which
        // is blank or malformed often enough to matter, while SFDPS carries the callsign ATC is
        // actually working — and this readout exists to answer "who is that" on a radar scope.
        foreach (var ac in adsb.Concat(swim))
        {
            if (!string.IsNullOrEmpty(ac.Hex)) byHex[ac.Hex] = ac;

            if (ac.Lat.HasValue && ac.Lon.HasValue)
            {
                var cell = Cell(ac.Lat.Value, ac.Lon.Value);
                if (!byCell.TryGetValue(cell, out var bucket)) byCell[cell] = bucket = [];
                bucket.Add(ac);
            }

            if (!string.IsNullOrEmpty(ac.Squawk))
            {
                if (!bySquawk.TryGetValue(ac.Squawk, out var list)) bySquawk[ac.Squawk] = list = [];
                list.Add(ac);
            }

            var cs = ac.TrimmedCallsign;
            if (!string.IsNullOrEmpty(cs)) byCallsign[cs] = ac;
        }

        _regionIndex = new AircraftIndex(byHex, bySquawk, byCallsign, byCell);
    }

    /// <summary>
    /// Match all pending tracks against the combined regional index.
    /// Priority: hex (Mode S 24-bit) → callsign → squawk.
    /// </summary>
    /// <param name="allowHexLookups">
    /// Whether this pass may spend rate-limited HTTP on per-hex lookups. True only on the slow
    /// (region-refresh) cadence; the fast matching pass is index-only and must stay free.
    /// </param>
    private async Task ProcessAllPendingAsync(bool allowHexLookups, CancellationToken ct)
    {
        var index = _regionIndex;
        if (index is null) return;

        var keys = _pendingWork.Keys.ToList();
        if (keys.Count == 0) return;

        var matchCount = 0;
        var totalCount = 0;
        var msRemaining = new List<(string Key, TrackPositionEvent Track)>();

        foreach (var key in keys)
        {
            if (!_pendingWork.TryRemove(key, out var track))
                continue;
            if (Suppressed(key))
                continue;

            totalCount++;
            AdsbFiAircraft? aircraft = null;

            if (key.StartsWith("MS:", StringComparison.Ordinal))
            {
                // Priority 1: Hex (Mode S 24-bit ICAO address) — most reliable
                var hex = ModeSCodeHelper.ToHexString(track.ModeSCode!.Value);
                if (index.ByHex.TryGetValue(hex, out aircraft))
                {
                    matchCount++;
                    Interlocked.Increment(ref _matchHex);
                    CountSource(aircraft);
                    await PublishEnrichmentAsync(key, track, aircraft, ct);
                }
                else
                {
                    // Not in any region - queue for individual API lookup
                    msRemaining.Add((key, track));
                }
            }
            else if (BeaconCodes.IsDiscrete(track.Squawk))
            {
                // Priority 2: a DISCRETE beacon code, plus a relaxed position/altitude gate.
                // The code already identifies one aircraft, so the gate only has to rule out a
                // coincidence — hence the wider thresholds.
                if (index.BySquawk.TryGetValue(track.Squawk!, out var candidates))
                    aircraft = ClosestWithin(candidates, track,
                        _options.PositionProximityNm, _options.AltitudeProximityFeet);

                if (aircraft is not null)
                {
                    matchCount++;
                    Interlocked.Increment(ref _matchSquawk);
                    CountSource(aircraft);
                    await PublishEnrichmentAsync(key, track, aircraft, ct);
                }
            }
            else
            {
                // Priority 3: position and altitude ALONE, on a tight gate.
                //
                // This is the tier SWIM actually needs. TAIS publishes no Mode S code for most
                // tracks, and a non-discrete code is worthless for correlation, so without this
                // those tracks were never enriched at all. The thresholds are deliberately much
                // tighter than the squawk tier's (1.5 NM / 500 ft vs 5 NM / 1000 ft): nothing
                // corroborates the match except the geometry, so the geometry has to be
                // unambiguous. A match is also rejected outright if a SECOND candidate is inside
                // the same gate — with no tiebreaker available, "closest wins" is a guess, and a
                // wrong callsign is worse than none.
                // Split "nothing nearby at all" from "nearby but outside the gate", because the
                // two have opposite fixes and a single no-candidate count cannot tell them apart.
                // The 3x3 cell neighborhood is ~90 NM, so an empty one means the ADS-B region
                // set simply does not cover this facility — widening coverage is the answer, and
                // loosening the gate would do nothing. A non-empty one that still fails the
                // 1.5 NM / 500 ft gate is a real near-miss and is about the gate.
                var neighborhood = Nearby(index.ByCell,
                    track.Position.Latitude, track.Position.Longitude).ToList();
                var near = EnrichmentGate.Within(neighborhood, track,
                    PositionOnlyMatchNm, PositionOnlyAltitudeFeet, out var unplaceable);
                if (unplaceable > 0) Interlocked.Add(ref _posUnplaceable, unplaceable);
                aircraft = near.Count == 1 ? near[0] : null;

                if (aircraft is not null)
                {
                    matchCount++;
                    Interlocked.Increment(ref _matchPosition);
                    CountSource(aircraft);
                    await PublishEnrichmentAsync(key, track, aircraft, ct);
                }
                else if (neighborhood.Count == 0) Interlocked.Increment(ref _posNoCoverage);
                else if (near.Count == 0) Interlocked.Increment(ref _posNoCandidate);
                else Interlocked.Increment(ref _posAmbiguous);
            }
        }

        // Individual hex lookups for Mode S keys the regional index didn't hold. These are
        // rate-limited HTTP (up to 50 x 1.1 s), so they run ONLY on the slow cadence — the fast
        // matching pass must not multiply them by six. Anything left over goes back on the queue
        // rather than being dropped: ProcessAllPendingAsync removed these keys from _pendingWork
        // on the way in, so skipping them silently would lose the track entirely.
        if (!allowHexLookups)
        {
            foreach (var (key, track) in msRemaining)
                _pendingWork.TryAdd(key, track);
            return;
        }

        // 15, not 50: these share adsb.fi's 1.1 s gate with the region sweep, and 50 of them held
        // the matching pass for close to a minute.
        foreach (var (key, track) in msRemaining.Take(15))
        {
            if (Suppressed(key))
                continue;

            var hex = ModeSCodeHelper.ToHexString(track.ModeSCode!.Value);
            AdsbFiAircraft? aircraft = null;

            if (_cache.TryGetHex(hex, out var cached))
            {
                aircraft = cached;
            }
            else if (!_cache.WasRecentlyQueried(hex))
            {
                // Individual hex lookup — rotates across all 3 APIs
                aircraft = await _multiClient.GetByHexAsync(hex, ct);
                _cache.SetHex(hex, aircraft);
            }

            if (aircraft is not null)
            {
                matchCount++;
                await PublishEnrichmentAsync(key, track, aircraft, ct);
            }
        }

        if (totalCount > 0)
        {
            _logger.LogDebug("Enrichment cycle: {Matches}/{Total} matched, {MsRemaining} MS fallback lookups",
                matchCount, totalCount, msRemaining.Count);
        }
    }

    // Position-only gate. Tighter than the squawk tier on purpose — see the Priority 3 comment.
    /// <summary>Attribute a match to the source that supplied the candidate, not the tier that
    /// matched it — the two answer different questions (see Stats).</summary>
    private void CountSource(AdsbFiAircraft ac)
    {
        switch (ac.SyntheticSource)
        {
            case "sfdps": Interlocked.Increment(ref _srcSfdps); break;
            case "tais": Interlocked.Increment(ref _srcTais); break;
            default: Interlocked.Increment(ref _srcAdsb); break;
        }
    }

    private const double PositionOnlyMatchNm = 1.5;
    private const int PositionOnlyAltitudeFeet = 500;

    /// <summary>Nearest candidate inside the gate at the track's time, or null. For tiers where
    /// an identifier (hex or discrete beacon code) has already narrowed the field.</summary>
    private static AdsbFiAircraft? ClosestWithin(
        IEnumerable<AdsbFiAircraft> candidates, TrackPositionEvent track, double nm, int feet)
        => EnrichmentGate.Within(candidates, track, nm, feet, out _).FirstOrDefault();

    private async Task PublishEnrichmentAsync(
        string enrichKey, TrackPositionEvent track, AdsbFiAircraft aircraft, CancellationToken ct)
    {
        if (aircraft.TrimmedCallsign is null or "")
            return;

        // If squawk-matched aircraft has a Mode S code already tracked by TAIS,
        // redirect the enrichment to the Mode S track instead of creating a
        // duplicate flight plan on the uncorrelated track (TAIS desync fix)
        int? effectiveModeSCode = track.ModeSCode;
        var isModeSTarget = track.ModeSCode.HasValue && track.ModeSCode.Value > 0;

        if (!isModeSTarget && aircraft.Hex is not null)
        {
            var matchedModeSCode = ModeSCodeHelper.ParseHex(aircraft.Hex);
            if (matchedModeSCode.HasValue && _trackState.HasTrack(matchedModeSCode.Value))
            {
                effectiveModeSCode = matchedModeSCode;
                isModeSTarget = true;
                _logger.LogDebug("Redirecting enrichment for {Key} to Mode S track {Hex}",
                    enrichKey, aircraft.Hex);
            }
        }

        // Skip if this callsign is already in use (avoids duplicates from
        // TAIS lag/desync creating multiple tracks for the same aircraft)
        var csKey = $"{track.Facility}:{aircraft.TrimmedCallsign}";
        if (_trackState.HasCallsign(aircraft.TrimmedCallsign, track.Facility) ||
            _publishedCallsigns.ContainsKey(csKey))
        {
            _enrichedTargets[enrichKey] = DateTime.UtcNow + DuplicateRetry;
            Interlocked.Increment(ref _skippedDuplicate);
            _logger.LogDebug("Skipping enrichment for {Key}: callsign {Callsign} already in use",
                enrichKey, aircraft.TrimmedCallsign);
            return;
        }

        // Two different cases, and they must not be conflated:
        //
        //   LADD (a Mode S target TAIS gives no callsign for) — it HAS a flight
        //   plan, so the callsign is flight-plan data and goes on line 1 as usual.
        //
        //   Uncorrelated target (no Mode S) — it has NO flight plan. The callsign is
        //   a property of the radar target, revealed by holding F1, so it travels as
        //   AdsbCallsign for the adapter to put on the track update. It is also
        //   mirrored into Scratchpad1, which is what you see if you click the target
        //   up to an FDB.
        //
        // Callsign and AssignedSquawk stay NULL in that second case. Both used to be
        // set, and each had its own visible consequence:
        //
        //   Callsign = track.Squawk made the beacon code the scope's dedup key.
        //   dedupByCallsign only applies its "many aircraft share 1200" co-location
        //   escape to keys it built itself (prefix "SQ:"), so a literal "1200"
        //   arriving as a callsign read as a unique aircraft id and every VFR 1200
        //   target in the facility collapsed onto one. Leaving it null lets the
        //   client derive "SQ:1200" and correctly refuse to merge them. Nothing is
        //   lost on the display: line 1 falls through to the track's own squawk.
        //
        //   AssignedSquawk = the callsign put a callsign in a beacon-code field, so
        //   FDB line 3's assigned-vs-received mismatch test rendered "1200 N98RR".
        //   An uncorrelated target has no assigned code; null is the truth.
        var fpEvent = new FlightPlanDataEvent
        {
            Timestamp = DateTime.UtcNow,
            Source = "ADSB_ENRICH",
            Callsign = isModeSTarget ? aircraft.TrimmedCallsign : null,
            AdsbCallsign = isModeSTarget ? null : aircraft.TrimmedCallsign,
            ModeSCode = effectiveModeSCode,
            TrackNumber = isModeSTarget ? null : track.TrackNumber,
            AircraftType = aircraft.AircraftType,
            WakeCategory = RecatLookup.GetCategory(aircraft.AircraftType),
            AssignedSquawk = isModeSTarget ? track.Squawk : null,
            Scratchpad1 = isModeSTarget ? null : aircraft.TrimmedCallsign,
            Facility = track.Facility
        };

        await _eventBus.PublishAsync(fpEvent, ct);
        Interlocked.Increment(ref _published);
        _lastMatch = DateTime.UtcNow;

        // If TAIS has no altitude but ADS-B does, supplement the track.
        //
        // The position stays the RADAR's. This used to send the candidate's own lat/lon, which is
        // from a sweep up to a minute old: the target jumped back along its path to where the
        // ADS-B aircraft had been, and the next real TAIS update jumped it forward again. The
        // altitude is the candidate's, moved to the track's time along its vertical rate.
        var supplementAlt = EnrichmentGate.Project(aircraft, EnrichmentGate.TrackTime(track),
            out _, out _, out var projectedAlt) ? projectedAlt : null;
        if ((!track.AltitudeFeet.HasValue || track.AltitudeFeet.Value == 0) &&
            supplementAlt is > 0)
        {
            var trackUpdate = new TrackPositionEvent
            {
                Timestamp = track.Timestamp,
                FixTime = track.FixTime,
                Source = "ADSB_ENRICH",
                Position = track.Position,
                ModeSCode = track.ModeSCode,
                TrackNumber = track.TrackNumber,
                AltitudeFeet = supplementAlt,
                AltitudeType = AltitudeType.Pressure,
                GroundSpeedKnots = aircraft.GroundSpeed.HasValue
                    ? (int)Math.Round(aircraft.GroundSpeed.Value) : track.GroundSpeedKnots,
                GroundTrackDegrees = aircraft.Track.HasValue
                    ? (int)Math.Round(aircraft.Track.Value) : track.GroundTrackDegrees,
                VerticalRateFpm = aircraft.BaroRate ?? track.VerticalRateFpm,
                Squawk = track.Squawk,
                Facility = track.Facility
            };

            await _eventBus.PublishAsync(trackUpdate, ct);
        }

        _enrichedTargets[enrichKey] = DateTime.UtcNow + EnrichedHold;
        _publishedCallsigns[csKey] = DateTime.UtcNow;

        _logger.LogDebug("Enriched {Key} with callsign {Callsign} (LADD={IsLadd})",
            enrichKey, aircraft.TrimmedCallsign, isModeSTarget);
    }

    private async Task CleanupLoopAsync(CancellationToken ct)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(30));
        while (await timer.WaitForNextTickAsync(ct))
        {
            var now = DateTime.UtcNow;
            var cutoff = now.AddMinutes(-5);
            foreach (var kvp in _enrichedTargets)
            {
                if (kvp.Value < now)
                    _enrichedTargets.TryRemove(kvp.Key, out _);
            }
            foreach (var kvp in _publishedCallsigns)
            {
                if (kvp.Value < cutoff)
                    _publishedCallsigns.TryRemove(kvp.Key, out _);
            }
            _cache.PurgeExpired();
        }
    }

    /// <summary>
    /// Combined index of aircraft from all regional queries.
    /// </summary>
    private sealed record AircraftIndex(
        Dictionary<string, AdsbFiAircraft> ByHex,
        Dictionary<string, List<AdsbFiAircraft>> BySquawk,
        Dictionary<string, AdsbFiAircraft> ByCallsign,
        Dictionary<(int, int), List<AdsbFiAircraft>> ByCell);

    // ── Spatial bucketing for the position-only tier ────────────────────────────────────
    //
    // That tier has no identifier to narrow the field, so without an index it would test every
    // ADS-B target in the regional set against every unmatched track — several thousand times a
    // few hundred, every cycle, on a box where CPU is the scarce resource (see CLAUDE.md on the
    // Pi's co-tenants). Bucketing by half a degree reduces it to the 3x3 neighborhood.
    //
    // CELL_DEG must stay comfortably larger than the gate: 0.5 deg is ~30 NM of latitude against
    // a 1.5 NM gate, so a target within range of a track is always in that track's cell or one
    // adjacent to it, and the 3x3 search cannot miss a candidate near a cell boundary.
    private const double CellDeg = 0.5;

    private static (int, int) Cell(double lat, double lon) =>
        ((int)Math.Floor(lat / CellDeg), (int)Math.Floor(lon / CellDeg));

    /// <summary>Every target in the 3x3 cell neighborhood of a position.</summary>
    private static IEnumerable<AdsbFiAircraft> Nearby(
        Dictionary<(int, int), List<AdsbFiAircraft>> byCell, double lat, double lon)
    {
        var (cy, cx) = Cell(lat, lon);
        for (var dy = -1; dy <= 1; dy++)
            for (var dx = -1; dx <= 1; dx++)
                if (byCell.TryGetValue((cy + dy, cx + dx), out var bucket))
                    foreach (var ac in bucket)
                        yield return ac;
    }
}
