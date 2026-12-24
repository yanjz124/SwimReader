using System.Net.WebSockets;

namespace SwimServer;

/// <summary>
/// TFDM endpoints: directory + per-airport departure board pages, the
/// /tfdm/ws/{airport} WebSocket, and /api/tfdm/* REST. Mirrors AsdexRoutes;
/// the literal "ws" route registers before the "{airport}" route.
/// </summary>
static class TfdmRoutes
{
    public static void Register(WebApplication app, ServerContext ctx)
    {
        app.MapGet("/tfdm", async (HttpContext c) =>
        {
            c.Response.ContentType = "text/html";
            await AssetVersion.ServePage(c, ctx.WebRootPath, "tfdm/directory.html");
        });

        app.Map("/tfdm/ws/{airport:regex(^[A-Za-z0-9]+$)}", async (HttpContext c, string airport) =>
        {
            if (!c.WebSockets.IsWebSocketRequest) { c.Response.StatusCode = 400; return; }
            airport = airport.ToUpperInvariant();
            using var ws = await SwimWs.AcceptAsync(c);
            var client = new WsClient(ws);
            var sendTask = Task.Run(async () =>
            {
                try
                {
                    await foreach (var data in client.Queue.Reader.ReadAllAsync())
                    {
                        if (ws.State != WebSocketState.Open) break;
                        await ws.SendAsync(data, WebSocketMessageType.Text, true, CancellationToken.None);
                    }
                }
                catch (WebSocketException) { }
                catch (OperationCanceledException) { }
            });
            var clientId = ctx.Tfdm.AddClient(airport, client);
            try
            {
                var buf = new byte[4096];
                while (ws.State == WebSocketState.Open)
                {
                    var result = await ws.ReceiveAsync(buf, CancellationToken.None);
                    if (result.MessageType == WebSocketMessageType.Close) break;
                }
            }
            catch (WebSocketException) { }
            finally
            {
                ctx.Tfdm.RemoveClient(airport, clientId);
                client.Queue.Writer.TryComplete();
                await sendTask;
            }
        });

        // The departure queue page. Registered before /tfdm/{airport} for readability; the
        // extra segment means the two can't collide anyway.
        app.MapGet("/tfdm/queue", (HttpContext c) => StampedPage(c, ctx, "queue.html"));
        app.MapGet("/tfdm/{airport:regex(^[A-Za-z0-9]+$)}/queue", (HttpContext c) => StampedPage(c, ctx, "queue.html"));

        // Both TFDM pages go through AssetVersion.Stamp, so a returning browser picks up a
        // changed shared/frame.css or aptnav.js instead of keeping its cached copy.
        static async Task StampedPage(HttpContext c, ServerContext sc, string file)
        {
            var dir = Path.Combine(sc.WebRootPath, "tfdm");
            var html = await File.ReadAllTextAsync(Path.Combine(dir, file));
            long ver = 0;
            foreach (var d in new[] { dir, Path.Combine(sc.WebRootPath, "shared") })
                foreach (var f in Directory.EnumerateFiles(d).Where(f => f.EndsWith(".js") || f.EndsWith(".css")))
                    ver = Math.Max(ver, File.GetLastWriteTimeUtc(f).Ticks);
            c.Response.Headers.CacheControl = "no-cache";
            c.Response.ContentType = "text/html";
            await c.Response.WriteAsync(AssetVersion.Stamp(html, ver));
        }

        app.MapGet("/tfdm/{airport:regex(^[A-Za-z0-9]+$)}", (HttpContext c) => StampedPage(c, ctx, "airport.html"));

        // What the TFDM feed actually sends (element paths per message root, raw samples), and
        // for ?cs= every raw time TFDM gave one flight with the TTP terms picked from them.
        // Operator-only: it holds callsigns un-masked. See TfdmTtp for why this exists.
        app.MapGet("/api/tfdm/debug", (HttpContext http, string? cs, string? filter) =>
        {
            if (!LaddService.OperatorView(http)) return LaddService.OperatorOnly();
            return string.IsNullOrWhiteSpace(cs)
                ? Results.Json(ctx.Tfdm.Inventory.Snapshot(filter), ctx.JsonOpts)
                : Results.Json(ctx.Tfdm.RawTimesFor(cs.Trim().ToUpperInvariant()), ctx.JsonOpts);
        });

        app.MapGet("/api/tfdm", () => Results.Json(ctx.Tfdm.GetDirectory(), ctx.JsonOpts));
        app.MapGet("/api/tfdm/{airport}", (string airport) =>
            Results.Json(ctx.Tfdm.GetSnapshot(airport.ToUpperInvariant()), ctx.JsonOpts));

        // Departure queue: per-runway taxi queues, flights at the gate, measured taxi-out.
        // Phases come from TFDM's own timestamps; see DepartureQueue for the rules.
        app.MapGet("/api/tfdm/{airport}/queue", (HttpContext http, string airport, int? back, int? ahead) =>
            Results.Json(QueueSnapshot(ctx, airport, LaddService.Reveal(http),
                Math.Clamp(back ?? 60, 30, 360), Math.Clamp(ahead ?? 120, 30, 360)), ctx.JsonOpts));
    }

    static object QueueSnapshot(ServerContext ctx, string airport, bool reveal, int backMin, int aheadMin)
    {
        var now = DateTime.UtcNow;
        var (key, raw) = ctx.Tfdm.FlightsFor(airport);
        var entries = DepartureQueue.Build(raw, now, backMin, aheadMin);
        var info = ctx.Tfdm.InfoFor(airport);
        var closed = new HashSet<string>(info?.ClosedRunways ?? new List<string>(), StringComparer.OrdinalIgnoreCase);

        // TFMS is the only source with the aircraft type; TFDM carries none.
        string? TypeOf(string? cs)
        {
            if (string.IsNullOrEmpty(cs)) return null;
            var f = ctx.Tfms.FindByCallsign(cs);
            if (f == null) return null;
            return f.DepArpt == null || NasRoutes.Lid(f.DepArpt) == NasRoutes.Lid(airport) ? f.AircraftType : null;
        }

        // For the taxi sequencer (wwwroot/tfdm/taxi-seq.js): the bearing from the field to each
        // flight's departure fix sets which departures diverge, and the runway ends set which
        // runways depend on each other. TFDM names the fix; TFMS's SID transition is the fallback.
        var nasr = ctx.GetNasr();
        var field = nasr == null ? null : ctx.LookupAirport(airport.ToUpperInvariant(), nasr);
        var brgCache = new Dictionary<string, double?>(StringComparer.OrdinalIgnoreCase);
        double? BearingTo(string? fix)
        {
            if (string.IsNullOrEmpty(fix) || field == null || nasr == null) return null;
            if (brgCache.TryGetValue(fix, out var b)) return b;
            var pt = ctx.LookupPoint(fix, field, nasr);
            // A fix name can repeat across the country; one farther than 300 nm is not this field's.
            b = pt == null || NasrService.HaversineNm(field.Lat, field.Lon, pt.Lat, pt.Lon) > 300
                ? null : Math.Round(DepartureQueue.Bearing(field.Lat, field.Lon, pt.Lat, pt.Lon), 1);
            return brgCache[fix] = b;
        }

        var smpState = ctx.Tfdm.SmpStateFor(airport);
        var win = SmpCompliance.Window(smpState?.Parameters);

        object Row(DepartureQueue.Entry e, bool inTrail = false)
        {
            var tf = string.IsNullOrEmpty(e.Callsign) ? null : ctx.Tfms.FindByCallsign(e.Callsign);
            if (tf != null && tf.DepArpt != null && NasRoutes.Lid(tf.DepArpt) != NasRoutes.Lid(airport)) tf = null;
            var seqFix = e.Fix ?? tf?.DpTransitionFix;
            double? taxiMin = e.Phase == DepartureQueue.Departed ? DepartureQueue.MeasuredTaxi(e)
                : e.MoveArea is { } m ? (now - m).TotalMinutes : null;
            return new
            {
                cs = LaddService.MaskCallsign(e.Callsign, null, reveal), type = TypeOf(e.Callsign),
                dest = e.Dest, rwy = e.Runway, fix = e.Fix, spot = e.Spot, seq = e.Seq,
                moveArea = e.MoveArea, rwyEntry = e.RunwayEntry, est = e.EstDep, offBlock = e.OffBlock,
                clearance = e.Clearance, delay = e.DelayMin, tfdmTaxiOut = e.TfdmTaxiOutMin,
                tfdmElapsed = e.TfdmElapsedMin, taxiMin, apreq = e.Apreq, tmi = e.Tmi, inTrail,
                eobt = e.Eobt, tobt = e.Tobt, tmat = e.Tmat, tmatDelta = DepartureQueue.TmatDelta(e),
                queueWait = e.QueueWaitMin, meteringHold = e.MeteringHoldMin,
                state = e.State, atcState = e.AtcState, exempt = e.Exempt, exemptReason = e.ExemptReason,
                queueEntry = e.QueueEntry, aobt = e.Aobt, rampTransit = e.RampMin, spotToQueue = e.SpotToQueueMin,
                mt = SmpCompliance.Mt(e, win.Lower, win.Upper, now), mrt = SmpCompliance.Mrt(e, win.Lower, win.Upper, now),
                sid = tf?.DpName, seqFix, brg = BearingTo(seqFix),
            };
        }

        var taxi = entries.Where(e => e.Phase == DepartureQueue.Taxi).ToList();
        var gate = entries.Where(e => e.Phase == DepartureQueue.Gate).ToList();
        var departed = entries.Where(e => e.Phase == DepartureQueue.Departed)
            .OrderByDescending(e => e.RunwayEntry).ToList();

        var rwyNames = new SortedSet<string>(StringComparer.Ordinal);
        foreach (var e in entries) if (!string.IsNullOrEmpty(e.Runway)) rwyNames.Add(e.Runway);
        if (info?.RunwayQueues != null) foreach (var k in info.RunwayQueues.Keys) rwyNames.Add(k);

        var lastHour = now.AddHours(-1);
        var runways = rwyNames.Select(r =>
        {
            var q = DepartureQueue.Order(taxi.Where(e => e.Runway == r));
            var rows = q.Select((e, i) => Row(e, i > 0 && e.Fix != null && e.Fix == q[i - 1].Fix)).ToList();
            var meas = departed.Where(e => e.Runway == r && e.RunwayEntry >= lastHour)
                .Select(DepartureQueue.MeasuredTaxi).OfType<double>().ToList();
            var queued = q.Concat(gate.Where(e => e.Runway == r));
            return new
            {
                rwy = r, closed = closed.Contains(r),
                tfdmQueue = info?.RunwayQueues != null && info.RunwayQueues.TryGetValue(r, out var n) ? n : (int?)null,
                taxi = rows,
                gate = gate.Count(e => e.Runway == r),
                departedLastHour = departed.Count(e => e.Runway == r && e.RunwayEntry >= lastHour),
                taxiAvg = meas.Count > 0 ? meas.Average() : (double?)null,
                taxiMedian = DepartureQueue.Median(meas),
                fixes = queued.Where(e => e.Fix != null).GroupBy(e => e.Fix!)
                    .OrderByDescending(g => g.Count()).ToDictionary(g => g.Key, g => g.Count()),
            };
        }).ToList();

        // Taxi-out trend: departures per 15 minutes and their measured ramp-to-runway time.
        var allMeas = departed.Select(DepartureQueue.MeasuredTaxi).OfType<double>().ToList();
        var bins = new List<object>();
        var start = DemandChart.BinStart(now.AddMinutes(-backMin), 15);
        for (var t = start; t <= now; t = t.AddMinutes(15))
        {
            var t0 = t; var t1 = t.AddMinutes(15);
            var inBin = departed.Where(e => e.RunwayEntry >= t0 && e.RunwayEntry < t1).ToList();
            var m = inBin.Select(DepartureQueue.MeasuredTaxi).OfType<double>().ToList();
            bins.Add(new { t = t0, n = inBin.Count, avg = m.Count > 0 ? m.Average() : (double?)null });
        }

        // Queue length over time (one sample a minute, held server-side) and TFDM's predicted
        // runway schedule: the two halves of the User Guide's "predicted vs actual queue" view.
        var histCut = now.AddMinutes(-Math.Max(backMin, 120));
        var history = ctx.Tfdm.QueueHistoryFor(airport).Where(h => h.T >= histCut)
            .Select(h => new { t = h.T, tfdm = h.AirportQueue, taxi = h.Taxiing, rwy = h.TaxiByRunway, tfdmRwy = h.RunwayQueues });
        var schedule = DepartureQueue.Schedule(entries, now, aheadMin)
            .Select(b => new { t = b.T, n = b.ByRunway.Values.Sum(), rwy = b.ByRunway });
        // Flights still at the stand count once they are metered and decided (late past the window);
        // an unmetered one has not "appeared" in the scorecard's sense yet.
        var scored = entries.Where(e => e.Phase != DepartureQueue.Gate || e.Tmat != null).ToList();
        var smps = ctx.Tfdm.SmpsFor(airport).Select(p => p.ToJson());
        var metered = entries.Where(e => e.Tmat != null).ToList();
        var deltas = metered.Select(DepartureQueue.TmatDelta).OfType<double>().ToList();

        return new
        {
            airport = NasRoutes.Lid(airport), key, ts = now, backMin, aheadMin,
            field = field == null ? null : new { lat = field.Lat, lon = field.Lon },
            rwyEnds = nasr != null && nasr.Runways.TryGetValue(NasRoutes.Lid(airport), out var rdefs)
                ? rdefs.SelectMany(r => r.Ends).Where(x => x.Lat != null && x.TrueAlign != null)
                    .Select(x => new { id = x.Id, lat = x.Lat, lon = x.Lon, hdg = x.TrueAlign })
                : null,
            smps, smp = smpState?.ToJson(), tmis = ctx.Tfdm.TmisFor(airport), history, schedule,
            // TFDM's own predicted queue per interval (airport and per runway), for the graph.
            predicted = info?.PredictedQueues?.Where(p => p.Start >= now.AddMinutes(-15) && p.Start <= now.AddMinutes(aheadMin))
                .Select(p => new { t = p.Start, end = p.End, n = p.Airport, rwy = p.Runways }),
            metering = new
            {
                flights = metered.Count,
                entered = deltas.Count,
                // Within 5 minutes either side; the real window is a local parameter not in the feed.
                within5 = deltas.Count(d => Math.Abs(d) <= 5),
                avgHold = metered.Select(e => e.MeteringHoldMin).OfType<double>().DefaultIfEmpty().Average(),
                maxHold = metered.Select(e => e.MeteringHoldMin).OfType<double>().DefaultIfEmpty().Max(),
            },
            // SWG scorecard tables I and II over every flight this server holds (see SmpCompliance).
            compliance = new
            {
                lower = win.Lower, upper = win.Upper, published = win.Published,
                mt = SmpCompliance.ToJson(SmpCompliance.Table(scored, e => SmpCompliance.Mt(e, win.Lower, win.Upper, now))),
                mrt = SmpCompliance.ToJson(SmpCompliance.Table(scored, e => SmpCompliance.Mrt(e, win.Lower, win.Upper, now))),
            },
            staleMin = DepartureQueue.TaxiStaleMin,
            info = info == null ? null : new
            {
                config = info.Config, aar = info.Aar, adr = info.Adr, departureDelay = DepartureQueue.Minutes(info.DepartureDelay),
                closed = info.ClosedRunways, airportQueue = info.AirportQueue, gridlock = info.Gridlock,
                gridlockThreshold = info.GridlockThreshold, amaGridlock = info.AmaGridlock,
                amaGridlockThreshold = info.AmaGridlockThreshold, queueTime = info.QueueTime,
                current = info.Current?.ToJson(), scheduled = info.Scheduled?.Select(c => c.ToJson()),
                closures = info.Closures?.Select(c => new { id = c.Id, name = c.Name, state = c.State, start = c.Start, regions = c.Regions, kinds = c.Kinds }),
                notifications = info.Notifications.Where(n => now - n.Value.At < TimeSpan.FromMinutes(30))
                    .Select(n => new { kind = n.Key, text = n.Value.Text, at = n.Value.At }),
                ageSec = (int)(now - info.LastSeen).TotalSeconds,
            },
            counts = new { taxi = taxi.Count, gate = gate.Count, departed = departed.Count, records = raw.Count },
            runways,
            unassigned = DepartureQueue.Order(taxi.Where(e => string.IsNullOrEmpty(e.Runway))).Select(e => Row(e)),
            // By departure estimate, not TOBT: TFDM keeps the original off-block time on flights that
            // have slid, so TOBT order puts hours-old times at the top of the list.
            gate = gate.OrderBy(e => e.EstDep ?? e.OffBlock ?? DateTime.MaxValue).Select(e => Row(e)),
            departed = departed.Select(e => Row(e)),
            taxiOut = new
            {
                count = allMeas.Count,
                avg = allMeas.Count > 0 ? allMeas.Average() : (double?)null,
                median = DepartureQueue.Median(allMeas),
                tfdmEstAvg = departed.Select(e => e.TfdmTaxiOutMin).OfType<double>().Select(x => (double?)x).Average(),
                bins,
            },
        };
    }
}
