using System.Net.WebSockets;
using System.Text;
using System.Text.Json;

namespace SwimServer;

/// <summary>
/// The fused NAS picture. Step one is deliberately headless: these endpoints exist so the
/// question "can this box carry a whole-NAS map" is answered by measurement rather than by
/// argument, before any pixel is drawn.
///
/// <para><b>Only <c>/api/nas/stats</c> is operator-gated</b>, and that is because of what it
/// reports rather than what it is about: CPU and allocation per pass, key-map size, flow-ish
/// internals. That is deployment state, which is the line this repo already draws for the SYSTEM
/// group.</para>
///
/// <para><c>/api/nas/targets</c> and the socket are <b>not</b> gated, because they are air
/// traffic — and the precedent is unambiguous: <c>/ws</c> already serves every SFDPS flight with
/// its full flight plan (a ~2 MB snapshot) to anyone who can reach the site, as do
/// <c>/api/asdex</c> and <c>/api/tais</c>. Gating the fused view would be inconsistent rather
/// than careful. (It was gated on the first pass, before that comparison was made.)
/// <c>/api/enrich/aircraft</c> stays gated for a different reason: it exists to hand one
/// position-and-beacon-code pair to a correlator, which is the pairing LADD exists to prevent.
/// LADD-blocked aircraft are omitted inside <see cref="NasFusion"/> for every consumer.</para>
/// </summary>
static class NasRoutes
{
    public static void Register(WebApplication app, ServerContext ctx)
    {
        // Flow restrictions per airport, for the map's FLOW overlay: what TBFM is metering and
        // what TFDM says is constraining the field, joined to a NASR position so it can be drawn.
        //
        // Not operator-gated, same reasoning as the targets: this is air traffic, and both
        // /api/tbfm/airports and /api/tfdm/{apt} already serve it ungated. It is an aggregation
        // of those, not a new exposure.
        //
        // The two halves answer different questions and are deliberately NOT merged into one
        // "delay" number: TBFM's hold is airborne arrival metering (and is a chain MAXIMUM, never
        // a sum — a center that has absorbed the hold reads ~0 one point downstream), while
        // TFDM's is surface and departure constraint. An airport can have one without the other.
        // Per-callsign delay state for the TSD's color-by-delay: the TBFM metering hold (chain
        // maximum) and any EDCT SFDPS carries. Polled by the TSD page and joined to the stream by
        // callsign, rather than added to the stream's wire rows, because it changes on a
        // different clock and only that mode wants it.
        //
        // EDCT is SFDPS's controlled departure time, which stays on the plan after takeoff: on
        // an airborne target it means "was given a slot", not "is waiting for one". LADD flights
        // are left out of both halves (TBFM's through IsLive), so the callsign keys cannot place
        // a blocked aircraft.
        app.MapGet("/api/nas/delays", () =>
        {
            var holds = ctx.Tbfm.HoldsByCallsign();
            var now = DateTime.UtcNow;
            var rows = new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase);
            var edcts = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (var f in ctx.Flights.Values)
            {
                if (string.IsNullOrEmpty(f.EdctTime) || string.IsNullOrEmpty(f.Callsign)) continue;
                if (f.FlightStatus is "CANCELLED" or "COMPLETED") continue;
                if ((now - f.LastSeen).TotalMinutes > 60) continue;
                if (LaddService.IsBlocked(f.Callsign, f.Registration, f.ModeSCode)) continue;
                edcts[f.Callsign] = f.EdctTime;
            }
            foreach (var cs in holds.Keys.Union(edcts.Keys, StringComparer.OrdinalIgnoreCase))
            {
                holds.TryGetValue(cs, out var h);
                edcts.TryGetValue(cs, out var e);
                rows[cs] = new { h = holds.ContainsKey(cs) ? Math.Round(h, 1) : (double?)null, e };
            }
            return Results.Json(new { ts = now.ToString("o"), metered = holds.Count, edct = edcts.Count, flights = rows },
                                ctx.JsonOpts);
        });

        app.MapGet("/api/nas/flow", (HttpContext http) =>
        {
            var nasr = ctx.GetNasr();
            var rows = new List<object>();

            // THE TWO SOURCES KEY AIRPORTS DIFFERENTLY: TFDM publishes ICAO (KLAS) and TBFM the
            // FAA LID (LAS). Joining them raw matched almost nothing — LAS appeared twice, once
            // with metering and no field data and once with field data and no metering, which
            // reads as two different airports rather than a failed join. Both sides are
            // normalized to the LID, the same way TbfmDashboard.AirportBoard already does.
            var tfdm = new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase);
            foreach (var (k, v) in ctx.Tfdm.FlowSnapshot()) tfdm[Lid(k)] = v;

            // TBFM first: it names the airports with arrival metering.
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var o in ctx.Tbfm.AirportsSnapshot())
            {
                var j = System.Text.Json.JsonSerializer.SerializeToElement(o, ctx.JsonOpts);
                var apt = Lid(j.GetProperty("apt").GetString() ?? "");
                if (apt.Length == 0 || !seen.Add(apt)) continue;
                rows.Add(FlowRow(ctx, nasr, apt, j, tfdm.GetValueOrDefault(apt)));
            }
            // Then any airport TFDM is restricting that TBFM is not metering at all.
            foreach (var (apt, t) in tfdm)
            {
                if (seen.Contains(apt)) continue;
                rows.Add(FlowRow(ctx, nasr, apt, null, t));
            }

            return Results.Json(new { ts = DateTime.UtcNow.ToString("o"), airports = rows }, ctx.JsonOpts);
        });

        // fly.faa.gov-style airport status for the TSD (AirportStatus has the rules and where
        // each input comes from). Every airport with any input is listed, green ones included,
        // so the window can say how many were looked at.
        app.MapGet("/api/tfm/airport-status", () =>
        {
            var now = DateTime.UtcNow;
            var nasr = ctx.GetNasr();
            var tbfm = new Dictionary<string, (double Avg, double Max, int Delayed, int Metered)>(StringComparer.OrdinalIgnoreCase);
            foreach (var o in ctx.Tbfm.AirportsSnapshot())
            {
                var j = System.Text.Json.JsonSerializer.SerializeToElement(o, ctx.JsonOpts);
                var apt = AirportStatus.Lid(j.GetProperty("apt").GetString());
                if (apt.Length == 0) continue;
                var delayed = j.GetProperty("delayed").GetInt32();
                var sum = j.GetProperty("delayMin").GetDouble();
                tbfm[apt] = (delayed > 0 ? sum / delayed : 0, j.GetProperty("maxDelayMin").GetDouble(),
                             delayed, j.GetProperty("metered").GetInt32());
            }

            // Flights bound here holding an EDCT and still on the ground.
            var edcts = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
            foreach (var f in ctx.Flights.Values)
            {
                if (string.IsNullOrEmpty(f.EdctTime) || string.IsNullOrEmpty(f.Destination)) continue;
                if (f.FlightStatus is "CANCELLED" or "COMPLETED") continue;
                if ((now - f.LastSeen).TotalMinutes > 60) continue;
                if (!string.IsNullOrEmpty(f.ActualDepartureTime)) continue;
                if (f.Latitude is not null && f.GroundSpeed is > 40) continue;
                var apt = AirportStatus.Lid(f.Destination);
                edcts[apt] = edcts.GetValueOrDefault(apt) + 1;
            }

            var gs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var r in ctx.Tfms.ActiveRestrictions())
                if (AirportStatus.IsGroundStop(r.Type, r.Category))
                    foreach (var a in AirportStatus.RestrictionAirports(r.Airports, r.Element)) gs.Add(a);

            var rows = new List<object>();
            foreach (var apt in tbfm.Keys.Union(edcts.Keys).Union(gs).Distinct(StringComparer.OrdinalIgnoreCase))
            {
                tbfm.TryGetValue(apt, out var t);
                var (color, reason) = AirportStatus.Classify(new AirportStatus.Input(
                    GroundStop: gs.Contains(apt), Edcts: edcts.GetValueOrDefault(apt), DelayMin: t.Avg));
                double? lat = null, lon = null;
                if (nasr is not null)
                {
                    var p = ctx.LookupAirport(apt, nasr) ?? ctx.LookupAirport("K" + apt, nasr);
                    if (p is not null) { lat = p.Lat; lon = p.Lon; }
                }
                rows.Add(new
                {
                    apt, lat, lon, color, reason,
                    avgHoldMin = Math.Round(t.Avg, 1), maxHoldMin = t.Max, held = t.Delayed, metered = t.Metered,
                    edcts = edcts.GetValueOrDefault(apt), groundStop = gs.Contains(apt),
                });
            }
            return Results.Json(new
            {
                ts = now.ToString("o"),
                legend = AirportStatus.Legends.Select(l => new { color = l.Color, text = l.Text }),
                airports = rows,
            }, ctx.JsonOpts);
        });

        // The map itself. Served through AssetVersion.Stamp rather than SendFileAsync, so the
        // ?v= on nas.js/nas.css is always the newest asset mtime and a returning browser cannot
        // be left on a cached build. The pages that hand-maintain a ?v=N are the ones that got
        // this wrong for two months; a new page has no reason to repeat it.
        // Stamped over the page's own folder and shared/, since pages pull scripts from both.
        async Task NasPage(HttpContext c) => await StampDir(c, "nas");

        // The TSD (/tfm/tsd) and its NAS Monitor (/tfm/sectors) are their own page in tsd/: the
        // TFMS workstation's menus and dialogs over a conic scope, not the NAS map's panel.
        async Task StampDir(HttpContext c, string folder)
        {
            var dir = Path.Combine(ctx.WebRootPath, folder);
            var html = await File.ReadAllTextAsync(Path.Combine(dir, "index.html"));
            long ver = 0;
            foreach (var d in new[] { dir, Path.Combine(ctx.WebRootPath, "shared") })
            {
                if (!Directory.Exists(d)) continue;
                foreach (var f in Directory.EnumerateFiles(d)
                             .Where(f => f.EndsWith(".js") || f.EndsWith(".css")))
                    ver = Math.Max(ver, File.GetLastWriteTimeUtc(f).Ticks);
            }
            c.Response.Headers.CacheControl = "no-cache";
            c.Response.ContentType = "text/html";
            await c.Response.WriteAsync(AssetVersion.Stamp(html, ver));
        }
        app.MapGet("/nas", (HttpContext c) => NasPage(c));
        app.MapGet("/tfm/tsd", (HttpContext c) => StampDir(c, "tsd"));
        app.MapGet("/tfm/tsd/{apt:regex(^[A-Za-z0-9]+$)}", (HttpContext c) => StampDir(c, "tsd"));
        app.MapGet("/tfm/sectors", (HttpContext c) => StampDir(c, "tsd"));
        // The Route Management Tool (rmt/): CDR, NFDC and Playbook query tools. Its map window is
        // the TSD scope with no flights (tsd.js RMT_MAP), as RMT's map is a separate window.
        app.MapGet("/tfm/rmt", (HttpContext c) => StampDir(c, "rmt"));
        app.MapGet("/tfm/rmt/map", (HttpContext c) => StampDir(c, "tsd"));
        // The TMU workstation: a desktop whose windows are the TFM tools (TSD, FSM, TGUI, TFDM...),
        // started from the thin client webtop or the Applications menu. See tfmws/ws.js.
        app.MapGet("/tfm/ws", (HttpContext c) => StampDir(c, "tfmws"));

        // Viewport-bounded delta stream. Registered before any /nas/{...} parameter route would
        // be, so the literal segment wins (the same ordering trap as /asdex/ws/{airport}).
        app.Map("/nas/ws", async (HttpContext c) =>
        {
            if (!c.WebSockets.IsWebSocketRequest) { c.Response.StatusCode = 400; return; }
            using var ws = await SwimWs.AcceptAsync(c);
            var client = new WsClient(ws) { Reveal = LaddService.Reveal(c) };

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

            var clientId = ctx.NasStream.AddClient(client);
            try
            {
                // The client drives its own viewport, so unlike every other socket here this one
                // actually reads. Messages are small ({cmd:"view", bbox, cap, cls, q}); anything
                // bigger than the buffer is a client bug and is dropped rather than reassembled.
                var buf = new byte[8192];
                while (ws.State == WebSocketState.Open)
                {
                    var result = await ws.ReceiveAsync(buf, CancellationToken.None);
                    if (result.MessageType == WebSocketMessageType.Close) break;
                    if (result.MessageType != WebSocketMessageType.Text || !result.EndOfMessage) continue;
                    // A malformed command is ignored, never fatal: a socket that dies on bad
                    // input looks exactly like a server that stopped responding.
                    ctx.NasStream.SetView(clientId, Encoding.UTF8.GetString(buf, 0, result.Count));
                }
            }
            catch (WebSocketException) { }
            finally
            {
                ctx.NasStream.RemoveClient(clientId);
                client.Queue.Writer.TryComplete();
                await sendTask;
            }
        });

        // What the pass did: entity count, per-class split, per-tier match counts and cost.
        //
        // ?payload=1 also serializes the whole snapshot in the streaming (positional-array) form
        // and reports its byte length. That is measured on request rather than every pass because
        // serializing ~12k targets twice a second to produce a number nobody reads would be the
        // sort of self-inflicted cost this index is trying to avoid.
        // Every recent identity split and the reason for it. Operator-only like /api/nas/stats:
        // it is the index's internals, and a split is otherwise visible only as a target that
        // changed id.
        app.MapGet("/api/nas/splits", (HttpContext http, string? q) =>
        {
            if (!LaddService.OperatorView(http)) return LaddService.OperatorOnly();
            var notes = ctx.Nas.RecentSplits();
            var list = string.IsNullOrWhiteSpace(q) ? notes
                : notes.Where(n => n.Record.Contains(q, StringComparison.OrdinalIgnoreCase)).ToList();
            return Results.Json(new { count = list.Count, splits = list });
        });

        app.MapGet("/api/nas/stats", (HttpContext http, int? payload) =>
        {
            if (!LaddService.OperatorView(http)) return LaddService.OperatorOnly();
            var snap = ctx.Nas.Snapshot();
            var raw = snap.Stats.SfdpsRecords + snap.Stats.TaisRecords + snap.Stats.AsdexRecords;
            object? wire = null;
            if (payload == 1)
            {
                var deltas = new List<object[]>(snap.Entities.Count);
                foreach (var e in snap.Entities.Values)
                    if (e.Positioned) deltas.Add(e.ToDelta());
                var json = JsonSerializer.Serialize(deltas);
                wire = new
                {
                    bytes = json.Length,
                    perTarget = deltas.Count == 0 ? 0 : Math.Round((double)json.Length / deltas.Count, 1),
                    kb = Math.Round(json.Length / 1024.0, 1),
                    // Every socket in this repo negotiates permessage-deflate, measured at 7.2x
                    // on the /ws snapshot. Reported as an estimate, not a measurement.
                    estDeflatedKb = Math.Round(json.Length / 1024.0 / 7.2, 1),
                };
            }
            return Results.Json(new
            {
                built = snap.Built == DateTime.MinValue ? null : snap.Built.ToString("o"),
                ageMs = snap.Built == DateTime.MinValue ? (double?)null
                      : Math.Round((DateTime.UtcNow - snap.Built).TotalMilliseconds, 0),
                stats = snap.Stats.ToJson(raw),
                wire,
            }, ctx.JsonOpts);
        });

        // The fused targets themselves, for eyeballing the index before there is a map.
        //   ?cls=enroute,terminal,...   restrict to these classes
        //   ?bbox=s,w,n,e               restrict to a viewport (what the stream will do per client)
        //   ?limit=                     cap (default 2000, so a hand curl doesn't pull 12k rows)
        //   ?delta=1                    emit the positional-array wire form instead of objects
        //   ?held=1                     also include entities with NO position (flight plans)
        //   ?dedupe=1                   collapse cross-facility duplicate groups to their leader
        //   ?dupes=1                    ONLY the duplicate groups, which is how to audit them
        app.MapGet("/api/nas/targets", (HttpContext http, string? cls, string? bbox, int? limit,
                                        int? delta, int? held, int? dedupe, int? dupes) =>
        {
            var snap = ctx.Nas.Snapshot();

            HashSet<string>? want = null;
            if (!string.IsNullOrWhiteSpace(cls))
                want = new HashSet<string>(cls!.Split(',', StringSplitOptions.RemoveEmptyEntries
                                                         | StringSplitOptions.TrimEntries),
                                           StringComparer.OrdinalIgnoreCase);

            double s = -90, w = -180, n = 90, e = 180;
            if (!string.IsNullOrWhiteSpace(bbox))
            {
                var p = bbox!.Split(',');
                if (p.Length == 4 && double.TryParse(p[0], out s) && double.TryParse(p[1], out w)
                                  && double.TryParse(p[2], out n) && double.TryParse(p[3], out e)) { }
                else { s = -90; w = -180; n = 90; e = 180; }
            }

            var cap = Math.Clamp(limit ?? 2000, 1, 50000);
            var rows = new List<object>(Math.Min(cap, 4096));
            int matched = 0;
            foreach (var ent in snap.Entities.Values)
            {
                // An unpositioned entity is a flight plan, not a target: it has no lat/lon, so
                // emitting it puts it at (0, 0). ?held=1 includes them for inspection.
                if (!ent.Positioned && held != 1) continue;
                // Deduping here is the same rule the stream applies, read from the same
                // grouping - not a second implementation of it.
                if (dedupe == 1 && ent.DupFollower) continue;
                // ...and the inverse, which is what you actually want when auditing a merge:
                // every member of every group, so a bad one can be read rather than inferred
                // from a count that went up.
                if (dupes == 1 && ent.DupOf == 0) continue;
                if (want is not null && !want.Contains(ent.Cls.ToString())) continue;
                var at = ent.Drawn(dedupe == 1);
                if (ent.Positioned && (at.Lat < s || at.Lat > n || at.Lon < w || at.Lon > e)) continue;
                matched++;
                if (rows.Count >= cap) continue;
                rows.Add(delta == 1 ? ent.ToDelta(dedupe == 1) : ent.ToJson());
            }
            return Results.Json(new
            {
                built = snap.Built == DateTime.MinValue ? null : snap.Built.ToString("o"),
                matched,
                returned = rows.Count,
                truncated = matched > rows.Count,
                targets = rows,
            }, ctx.JsonOpts);
        });
    }

    /// <summary>
    /// Normalize an airport identifier to the FAA LID the NAS map keys on: KLAS -> LAS.
    /// Only a 4-character identifier beginning with K is stripped, which is the same rule
    /// TbfmDashboard uses — PANC and PHNL must keep their prefix.
    /// </summary>
    internal static string Lid(string apt)
    {
        apt = apt.Trim().ToUpperInvariant();
        return apt.Length == 4 && apt[0] == 'K' ? apt[1..] : apt;
    }

    /// <summary>
    /// One airport's flow row. The position comes from NASR, and an airport we cannot place is
    /// still returned WITHOUT coordinates rather than dropped — the map skips it, but a caller
    /// counting restrictions should not silently lose one because the identifier is unknown.
    /// </summary>
    private static object FlowRow(ServerContext ctx, NasrData? nasr, string apt,
                                  System.Text.Json.JsonElement? tbfm, object? tfdm)
    {
        double? lat = null, lon = null;
        if (nasr is not null)
        {
            // TBFM uses the bare FAA LID (ORD); NASR answers to either, so try both.
            var p = ctx.LookupAirport(apt, nasr) ?? ctx.LookupAirport("K" + apt, nasr);
            if (p is not null) { lat = p.Lat; lon = p.Lon; }
        }

        int? metered = null, delayed = null;
        double? maxDelay = null, aar = null;
        bool aarRestricted = false;
        string? tracon = null;
        if (tbfm is { } j)
        {
            if (j.TryGetProperty("metered", out var m)) metered = m.GetInt32();
            if (j.TryGetProperty("delayed", out var d)) delayed = d.GetInt32();
            if (j.TryGetProperty("maxDelayMin", out var x) && x.ValueKind != System.Text.Json.JsonValueKind.Null)
                maxDelay = x.GetDouble();
            if (j.TryGetProperty("aar", out var a) && a.ValueKind != System.Text.Json.JsonValueKind.Null)
                aar = a.GetDouble();
            if (j.TryGetProperty("aarRestricted", out var ar)) aarRestricted = ar.GetBoolean();
            if (j.TryGetProperty("tracon", out var tr) && tr.ValueKind == System.Text.Json.JsonValueKind.String)
                tracon = tr.GetString();
        }

        return new
        {
            apt, lat, lon,
            metered, delayed,
            maxDelayMin = maxDelay,
            // 3,600/hour is TBFM's "no restriction" default, not a rate: 53 of 57 published AARs
            // sat at exactly that, including fields that could not take one an hour. `restricted`
            // is the flag worth reading.
            aar, aarRestricted, tracon,
            tfdm,
        };
    }
}
