namespace SwimServer;

/// <summary>
/// Debug / introspection endpoints under /api/debug/*.
/// All read-only diagnostics — no behavior change vs Program.cs originals.
/// </summary>
static class DebugRoutes
{
    public static void Register(WebApplication app, ServerContext ctx)
    {
        // Exactly what the Telegram bot would send for a callsign, as plain text — so bot output can
        // be checked without a bot token or a chat. Honors the same LADD masking the bot does.
        app.MapGet("/api/debug/telegram/{callsign:regex(^[A-Za-z0-9]+$)}", (string callsign) =>
            Results.Text(string.Join(Environment.NewLine + Environment.NewLine,
                    TrackRoutes.TelegramSummary(ctx, callsign),
                    "--- change key ---",
                    TrackRoutes.TelegramChangeKey(ctx, callsign)),
                "text/plain; charset=utf-8"));

        // Debug: find duplicate CIDs for a facility
        app.MapGet("/api/debug/dupe-cids/{facility}", (string facility) =>
        {
            facility = facility.ToUpperInvariant();
            var cidMap = new Dictionary<string, List<object>>();
            foreach (var (gufi, f) in ctx.Flights)
            {
                if (f.ComputerIds.TryGetValue(facility, out var cid) && !string.IsNullOrEmpty(cid))
                {
                    if (!cidMap.ContainsKey(cid)) cidMap[cid] = new List<object>();
                    cidMap[cid].Add(new { gufi, f.Callsign, f.Origin, f.Destination, f.FlightStatus, cid });
                }
            }
            var dupes = cidMap.Where(kv => kv.Value.Count > 1)
                .ToDictionary(kv => kv.Key, kv => kv.Value);
            return Results.Json(new { facility, totalFlights = ctx.Flights.Count, cidsChecked = cidMap.Count, duplicates = dupes }, ctx.JsonOpts);
        });

        // Debug: search flights by callsign
        app.MapGet("/api/debug/search/{callsign}", (string callsign) =>
        {
            var needle = callsign.ToUpperInvariant();
            var matches = ctx.Flights.Where(kv =>
                (kv.Value.Callsign?.ToUpperInvariant().Contains(needle) ?? false) ||
                (kv.Value.ComputerId?.Contains(needle) ?? false))
                .Select(kv => new
                {
                    kv.Value.Gufi, kv.Value.Callsign, kv.Value.ComputerId,
                    ComputerIds = new Dictionary<string, string>(kv.Value.ComputerIds),
                    kv.Value.Origin, kv.Value.Destination, kv.Value.Squawk
                }).Take(20).ToList();
            return Results.Json(matches, ctx.JsonOpts);
        });

        // Debug: XML element discovery — shows all unique element paths seen in FIXM messages
        app.MapGet("/api/debug/elements", (string? filter) =>
        {
            var elements = ctx.XmlElements.ToArray()
                .Where(kv => string.IsNullOrEmpty(filter) ||
                    kv.Key.Contains(filter, StringComparison.OrdinalIgnoreCase))
                .OrderBy(kv => kv.Key)
                .Select(kv => new { path = kv.Key, count = kv.Value })
                .ToList();
            return Results.Json(new { totalPaths = ctx.XmlElements.Count, showing = elements.Count, elements }, ctx.JsonOpts);
        });

        // Debug: raw XML sample for a given message source type
        app.MapGet("/api/debug/raw/{source}", (string source) =>
        {
            source = source.ToUpperInvariant();
            if (ctx.XmlSampleStore.TryGetValue(source, out var xml))
                return Results.Content(xml, "application/xml");
            return Results.NotFound($"No sample for source '{source}'");
        });

        // Debug: search raw XML samples for a keyword (e.g., "cpdlc", "dataLink", "authority")
        app.MapGet("/api/debug/xml-search", (string q) =>
        {
            var results = ctx.XmlSampleStore
                .Where(kv => kv.Value.Contains(q, StringComparison.OrdinalIgnoreCase))
                .Select(kv =>
                {
                    // Find context around the match
                    var idx = kv.Value.IndexOf(q, StringComparison.OrdinalIgnoreCase);
                    var start = Math.Max(0, idx - 200);
                    var end = Math.Min(kv.Value.Length, idx + q.Length + 200);
                    return new { source = kv.Key, context = kv.Value[start..end] };
                }).ToList();
            return Results.Json(new { query = q, sourcesSearched = ctx.XmlSampleStore.Count, matches = results }, ctx.JsonOpts);
        });

        // Debug: all unique nameValue keys seen in supplementalData
        // Retained-memory breakdown. GC counters say how much is held, never by whom; a gcdump on
        // a multi-GB heap on this box risks swapping it to death, so count the SFDPS structures
        // (the only ones that scale with traffic rather than with the airport/airframe catalogs)
        // and compare against the heap. Cheap enough to hit while the server is live.
        app.MapGet("/api/debug/memory", () =>
        {
            var flights = ctx.Flights;
            long events = 0, withPos = 0, xmlCount = 0, xmlBytes = 0;
            foreach (var f in flights.Values)
            {
                events += f.AllEventCount;
                var xml = f.XmlHeld();
                xmlCount += xml.Count; xmlBytes += xml.Bytes;
                if (f.Latitude is not null) withPos++;
            }
            var gc = GC.GetGCMemoryInfo();
            return Results.Json(new
            {
                workingSetMB = Environment.WorkingSet / 1048576,
                gcHeapMB = GC.GetTotalMemory(false) / 1048576,
                heapCommittedMB = gc.TotalCommittedBytes / 1048576,
                // Heap we hold but cannot allocate into — what RetainVM trades away.
                fragmentedMB = gc.FragmentedBytes / 1048576,
                pauseTimePct = Math.Round(gc.PauseTimePercentage, 2),
                gen2Collections = GC.CollectionCount(2),
                gen0Collections = GC.CollectionCount(0),
                gen1Collections = GC.CollectionCount(1),
                // Total bytes this process has ever allocated, and the rate that works out to
                // over its life. The DENOMINATOR: without it, "feature X allocates 19 GB/hour"
                // cannot be judged - it is either a fifth of what the process already does or a
                // doubling of it, and those have opposite answers. A lifetime average is the
                // wrong shape for a spot reading (see "the home page rate was a lifetime
                // average"), so take two samples and difference them for a live rate.
                totalAllocatedGB = Math.Round(GC.GetTotalAllocatedBytes(false) / 1073741824.0, 2),
                uptimeSec = (int)(DateTime.UtcNow - System.Diagnostics.Process.GetCurrentProcess().StartTime.ToUniversalTime()).TotalSeconds,
                sfdpsFlights = flights.Count,
                sfdpsWithPosition = withPos,
                sfdpsEvents = events,
                sfdpsAvgEventsPerFlight = flights.Count > 0 ? events / flights.Count : 0,
                sfdpsStoredXml = xmlCount,
                sfdpsStoredXmlMB = xmlBytes / 1048576,
            }, ctx.JsonOpts);
        });

        app.MapGet("/api/debug/memory-log", () =>
        {
            var (highs, minutes) = MemoryLog.Snapshot();
            return Results.Json(new { highs, minutes }, ctx.JsonOpts);
        });

        // Which store holds the heap, estimated by sampling (see StoreSizes). Kept for a minute: the
        // walk costs CPU the Pi does not have to spare, and the answer does not change that fast.
        var storesGate = new object();
        object? storesAnswer = null;
        var storesAt = DateTime.MinValue;
        app.MapGet("/api/debug/stores", () =>
        {
            lock (storesGate)
            {
                if (storesAnswer is null || DateTime.UtcNow - storesAt > TimeSpan.FromMinutes(1))
                {
                    var sw = System.Diagnostics.Stopwatch.StartNew();
                    var stores = SwimReader.Core.Diagnostics.StoreSizes.Measure(ctx);
                    storesAnswer = new
                    {
                        at = DateTime.UtcNow,
                        tookMs = sw.ElapsedMilliseconds,
                        gcHeapMB = GC.GetTotalMemory(false) / 1048576,
                        accountedMB = stores.Sum(s => s.Bytes) / 1048576,
                        stores = stores.Take(60).Select(s => new { s.Store, s.Count, mb = Math.Round(s.Bytes / 1048576.0, 1) }),
                    };
                    storesAt = DateTime.UtcNow;
                }
                return Results.Json(storesAnswer, ctx.JsonOpts);
            }
        });

        app.MapGet("/api/debug/namevalue-keys", () =>
        {
            var keys = ctx.NameValueKeys.ToArray()
                .OrderByDescending(kv => kv.Value)
                .Select(kv => new { key = kv.Key, count = kv.Value })
                .ToList();
            return Results.Json(new { totalKeys = keys.Count, keys }, ctx.JsonOpts);
        });

        // Debug: position-age bucket histogram across all tracked flights
        app.MapGet("/api/debug/posage", () =>
        {
            var withPos = ctx.Flights.Values.Where(f => f.Latitude.HasValue).ToList();
            var nullPosTime = withPos.Count(f => f.LastPositionTime == default);
            var buckets = withPos.Where(f => f.LastPositionTime != default)
                .GroupBy(f =>
                {
                    var age = (int)(DateTime.UtcNow - f.LastPositionTime).TotalSeconds;
                    return age switch { < 15 => "0-14s", < 30 => "15-29s", < 60 => "30-59s", < 300 => "1-5m", _ => ">5m" };
                })
                .ToDictionary(g => g.Key, g => g.Count());
            return Results.Json(new { total = withPos.Count, nullLastPositionTime = nullPosTime, buckets });
        });

        // Debug: CPDLC capability summary across all tracked flights
        app.MapGet("/api/debug/cpdlc", () =>
        {
            var cpdlcFlights = ctx.Flights.Values
                .Where(f => !string.IsNullOrEmpty(f.DataLinkCode) && f.DataLinkCode.Contains("J"))
                .Select(f => new
                {
                    f.Gufi, f.Callsign, f.AircraftType,
                    f.DataLinkCode, f.OtherDataLink, f.CommunicationCode,
                    f.Origin, f.Destination,
                    f.ControllingFacility, f.ControllingSector,
                    f.FlightStatus
                })
                .Take(100).ToList();
            var total = ctx.Flights.Count;
            var jCount = ctx.Flights.Values.Count(f => !string.IsNullOrEmpty(f.DataLinkCode) && f.DataLinkCode.Contains("J"));
            var cpdlcXCount = ctx.Flights.Values.Count(f =>
                !string.IsNullOrEmpty(f.OtherDataLink) &&
                f.OtherDataLink.Contains("CPDLC", StringComparison.OrdinalIgnoreCase));
            return Results.Json(new
            {
                totalFlights = total,
                dataLinkJ = jCount,
                otherDataLinkCPDLC = cpdlcXCount,
                sampleFlights = cpdlcFlights
            }, ctx.JsonOpts);
        });

        // DROPPED records, sorted by why they read that way. See DroppedStatus.
        //   orphan  - another GUFI with this callsign is ACTIVE with a fresh position: the
        //             DROPPED one is a center's record from before a handoff
        //   fresh   - position under 60 s old, no ACTIVE sibling, positions not resumed
        //   stale   - no position for 60 s: what DROPPED describes (left FAA airspace, VFR, ...)
        //   tracked - DROPPED but radar positions still arriving 30 s+ after the drop; shown ACTIVE*
        app.MapGet("/api/debug/dropped", (string? kind, HttpContext http) =>
        {
            var reveal = LaddService.Reveal(http);
            var now = DateTime.UtcNow;
            int Age(FlightState f) => f.LastPositionTime == default ? int.MaxValue : (int)(now - f.LastPositionTime).TotalSeconds;
            var liveActive = ctx.Flights.Values
                .Where(f => f.FlightStatus == "ACTIVE" && !string.IsNullOrEmpty(f.Callsign) && Age(f) <= 60)
                .Select(f => f.Callsign!).ToHashSet(StringComparer.OrdinalIgnoreCase);
            var dropped = ctx.Flights.Values.Where(f => f.FlightStatus == "DROPPED"
                && !LaddService.ShouldMask(f.Callsign, f.Registration, reveal, f.ModeSCode)).ToList();
            string Kind(FlightState f) =>
                f.Callsign is not null && liveActive.Contains(f.Callsign) ? "orphan"
                : DroppedStatus.StillTracked(f, now) ? "tracked"
                : Age(f) <= 60 ? "fresh" : "stale";
            var rows = dropped.Select(f => new
            {
                f.Gufi, f.Callsign, f.ReportingFacility, f.ControllingFacility,
                altFt = f.ReportedAltitude, gs = f.GroundSpeed, posAgeSec = Age(f) == int.MaxValue ? (int?)null : Age(f),
                droppedAgeSec = f.DroppedAt is { } da ? (int)(now - da).TotalSeconds : (int?)null,
                lat = f.Latitude, lon = f.Longitude, f.Origin, f.Destination, f.FlightRules, f.Lifecycle,
                kind = Kind(f),
            }).OrderBy(r => r.kind).ThenBy(r => r.posAgeSec).ToList();
            return Results.Json(new
            {
                dropped = rows.Count,
                byKind = rows.GroupBy(r => r.kind).ToDictionary(g => g.Key, g => g.Count()),
                flights = rows.Where(r => kind is null || r.kind == kind).Take(500),
            }, ctx.JsonOpts);
        });

        // One flight per airplane across centers' copies, and its lifecycle (see FlightGroups).
        // Counts per lifecycle, and the flights that have more than one SFDPS record.
        app.MapGet("/api/debug/flight-groups", (string? lifecycle, HttpContext http) =>
        {
            var reveal = LaddService.Reveal(http);
            var all = ctx.Flights.Values.ToList();
            var primaries = all.Where(f => f.FlightPrimary).ToList();
            var multi = all.Where(f => f.FlightPrimary && f.FlightCopies is { Length: > 1 }
                    && !LaddService.ShouldMask(f.Callsign, f.Registration, reveal, f.ModeSCode)
                    && (lifecycle is null || f.Lifecycle == lifecycle))
                .Select(f => new { f.Callsign, f.Origin, f.Destination, f.Lifecycle, f.FlightStatus, copies = f.FlightCopies })
                .OrderBy(f => f.Callsign).Take(300).ToList();
            return Results.Json(new
            {
                records = all.Count,
                flights = primaries.Count,
                multiCopyFlights = all.Count(f => f.FlightPrimary && f.FlightCopies is { Length: > 1 }),
                byLifecycle = primaries.GroupBy(f => f.Lifecycle ?? "(not yet grouped)")
                    .ToDictionary(g => g.Key, g => g.Count()),
                multi,
            }, ctx.JsonOpts);
        });

        // Debug: flights with clearance data (heading/speed/text)
        app.MapGet("/api/debug/clearance", () =>
        {
            var clrFlights = ctx.Flights.Values
                .Where(f => !string.IsNullOrEmpty(f.ClearanceHeading) || !string.IsNullOrEmpty(f.ClearanceSpeed) || !string.IsNullOrEmpty(f.ClearanceText))
                .Select(f => new { f.Gufi, f.Callsign, f.ControllingFacility, f.ControllingSector, f.ClearanceHeading, f.ClearanceSpeed, f.ClearanceText, f.Origin, f.Destination })
                .OrderBy(f => f.ControllingFacility)
                .ToList();
            return Results.Json(new { total = ctx.Flights.Count, withClearance = clrFlights.Count, flights = clrFlights }, ctx.JsonOpts);
        });

        // Debug: clearance raw XML log — shows raw SFDPS XML for clearance-related events
        app.MapGet("/api/debug/clearance-log", (int? last) =>
        {
            var entries = ctx.ClearanceLog.ToArray();
            var n = last ?? 100;
            var recent = entries.Length > n ? entries[^n..] : entries;
            return Results.Text(string.Join("\n", recent), "text/plain");
        });

        app.MapGet("/api/debug/altitude-log", (int? last) =>
        {
            var entries = ctx.AltitudeLog.ToArray();
            var n = last ?? 200;
            var recent = entries.Length > n ? entries[^n..] : entries;
            return Results.Text(string.Join("\n", recent), "text/plain");
        });

        // Debug: STDDS message telemetry — all topic/root-element combinations received from STDDS
        app.MapGet("/api/debug/stdds", () =>
        {
            var entries = ctx.StddsMessageCounts
                .Select(kv => new { key = kv.Key, count = kv.Value })
                .OrderByDescending(x => x.count)
                .ToList();
            return Results.Json(new { totalKeys = entries.Count, messages = entries }, ctx.JsonOpts);
        });

        // Debug: STDDS sample XML — first message seen for each topic/root-element key
        app.MapGet("/api/debug/stdds/{key}", (string key) =>
        {
            // key is URL-encoded, e.g. "TAIS/TAStatus" or "APDS/someRoot"
            key = Uri.UnescapeDataString(key);
            if (ctx.StddsSamples.TryGetValue(key, out var sample))
                return Results.Text(sample, "application/xml");
            return Results.NotFound();
        });

        // Debug: enable raw-XML capture for matching callsigns. Body is a
        // CSV or comma-separated list. Empty body clears the watch list.
        // GET returns the current watch list + log file path + log size.
        app.MapGet("/api/debug/tais-watch", () =>
        {
            var path = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "tais-watch.log");
            long size = System.IO.File.Exists(path) ? new System.IO.FileInfo(path).Length : 0;
            return Results.Json(new
            {
                callsigns = TaisBridge.WatchCallsigns.Keys.ToList(),
                logPath = path,
                logBytes = size,
            }, ctx.JsonOpts);
        });
        app.MapPut("/api/debug/tais-watch", async (HttpRequest req) =>
        {
            using var sr = new System.IO.StreamReader(req.Body);
            var body = (await sr.ReadToEndAsync()).Trim();
            TaisBridge.WatchCallsigns.Clear();
            foreach (var cs in body.Split(new[] { ',', '\n', ' ' }, StringSplitOptions.RemoveEmptyEntries))
                TaisBridge.WatchCallsigns.TryAdd(cs.Trim().ToUpperInvariant(), 0);
            return Results.Json(new { watching = TaisBridge.WatchCallsigns.Keys.ToList() }, ctx.JsonOpts);
        });
        // Read (and optionally clear) the captured log.
        app.MapGet("/api/debug/tais-watch/log", (bool? clear) =>
        {
            var path = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "tais-watch.log");
            if (!System.IO.File.Exists(path)) return Results.Text("", "text/plain");
            var content = System.IO.File.ReadAllText(path);
            if (clear == true) System.IO.File.WriteAllText(path, "");
            return Results.Text(content, "text/plain");
        });
    }
}
