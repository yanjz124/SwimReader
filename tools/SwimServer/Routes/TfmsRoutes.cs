using System.Net.WebSockets;

namespace SwimServer;

/// <summary>
/// TFMS endpoints: WebSocket flight + TMI streams plus /api/tfms/* REST.
/// (Static page handlers /tfm/* live in StaticRoutes.)
/// </summary>
static class TfmsRoutes
{
    private static readonly System.Collections.Concurrent.ConcurrentDictionary<string, (DateTime At, object Body)> _complianceCache = new();

    public static void Register(WebApplication app, ServerContext ctx)
    {
        // TFMS WebSocket — flight stream
        app.Map("/tfms/ws", async (HttpContext c) =>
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

            var clientId = ctx.Tfms.AddFlightClient(client);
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
                ctx.Tfms.RemoveFlightClient(clientId);
                client.Queue.Writer.TryComplete();
                await sendTask;
            }
        });

        // TFMS WebSocket — TMI stream
        app.Map("/tfms/ws/tmi", async (HttpContext c) =>
        {
            if (!c.WebSockets.IsWebSocketRequest) { c.Response.StatusCode = 400; return; }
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

            var clientId = ctx.Tfms.AddTmiClient(client);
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
                ctx.Tfms.RemoveTmiClient(clientId);
                client.Queue.Writer.TryComplete();
                await sendTask;
            }
        });

        // REST API
        app.MapGet("/api/tfms/stats", () => Results.Json(ctx.Tfms.GetStats(), ctx.JsonOpts));
        app.MapGet("/api/tfms/flights", (HttpContext http) => Results.Json(ctx.Tfms.GetFlights(LaddService.Reveal(http)), ctx.JsonOpts));
        // All flights including prefiled / no-position — pure TFMS data, no merge.
        app.MapGet("/api/tfms/all", (HttpContext http) => Results.Json(ctx.Tfms.GetAllFlights(LaddService.Reveal(http)), ctx.JsonOpts));
        // Airport configurations from APTC messages (current AAR/ADR, runway config, weather)
        app.MapGet("/api/tfms/aptc", () => Results.Json(ctx.Tfms.GetAirportConfigs(), ctx.JsonOpts));
        app.MapGet("/api/tfms/flights/{key}", (string key) =>
        {
            var f = ctx.Tfms.GetFlight(key);
            return f is not null ? Results.Json(f, ctx.JsonOpts) : Results.NotFound();
        });
        app.MapGet("/api/tfms/tmis", () => Results.Json(ctx.Tfms.GetTmis(), ctx.JsonOpts));

        // The flow areas WITH their geometry. ?all=1 includes areas outside their own window
        // (routinely published days ahead), ?type=FEA|FCA splits the two meanings apart.
        app.MapGet("/api/tfms/fca", (int? all, string? type) =>
            Results.Json(ctx.Tfms.GetFcas(all != 1, type), ctx.JsonOpts));

        // Published MIT / APREQ / ground-stop restrictions against named NAS elements.
        app.MapGet("/api/tfms/restrictions", (int? all) =>
            Results.Json(ctx.Tfms.GetRestrictions(all != 1), ctx.JsonOpts));
        app.MapGet("/api/tfms/tmis/{fcaId}", (string fcaId) =>
        {
            var t = ctx.Tfms.GetTmi(fcaId);
            return t is not null ? Results.Json(t, ctx.JsonOpts) : Results.NotFound();
        });
        app.MapGet("/api/tfms/sectors", () => Results.Json(ctx.Tfms.GetSectorSummary(), ctx.JsonOpts));
        app.MapGet("/api/tfms/sectors/{sector}", (string sector) =>
            Results.Json(ctx.Tfms.GetSectorFlights(sector), ctx.JsonOpts));

        // TFMS element discovery (investigation)
        app.MapGet("/api/tfms/elements", (string? filter) =>
            Results.Json(ctx.Tfms.GetDiscoveredElements(filter), ctx.JsonOpts));
        app.MapGet("/api/tfms/raw/{msgType}", (string msgType) =>
        {
            var xml = ctx.Tfms.GetRawSample(msgType);
            return xml is not null ? Results.Text(xml, "application/xml") : Results.NotFound();
        });
        app.MapGet("/api/tfms/msgtypes", () => Results.Json(ctx.Tfms.GetMessageTypes(), ctx.JsonOpts));

        // TMI advisories: GDP / GS / AFP / CTOP / reroute / general, as ATCSCC advisory text.
        // Issued text (general advisories, reroutes) is shown verbatim; programs are composed from
        // TFMS program parameters in the ATCSCC format. See TmiAdvisories.
        app.MapGet("/api/tfms/advisories", (string? program, string? apt, int? hours, bool? all) =>
        {
            var now = DateTime.UtcNow;
            var list = ctx.Tfms.Advisories.List(now, string.IsNullOrWhiteSpace(program) ? null : program,
                string.IsNullOrWhiteSpace(apt) ? null : apt, hours ?? 24, all ?? false);
            return Results.Json(new
            {
                ts = now,
                total = ctx.Tfms.Advisories.Count,
                fiMessages = ctx.Tfms.FiCount,
                advisories = list.Select(AdvisoryJson),
                active = ctx.Tfms.Advisories.Active(now).Select(AdvisoryJson),
            }, ctx.JsonOpts);
        });
        app.MapGet("/api/tfms/programs", () =>
            Results.Json(ctx.Tfms.Advisories.Active(DateTime.UtcNow).Select(AdvisoryJson), ctx.JsonOpts));
        // Which Flow Information message kinds this queue delivers, with counts. Samples carry
        // flight lists, so they are operator-only.
        app.MapGet("/api/tfms/fi-inventory", (HttpContext http, bool? samples) =>
            Results.Json(new
            {
                ts = DateTime.UtcNow,
                fiMessages = ctx.Tfms.FiCount,
                kinds = ctx.Tfms.Inventory.Snapshot(samples == true && LaddService.OperatorView(http)),
            }, ctx.JsonOpts));

        // Demand vs capacity for one airport (the FSM-style bar chart at /tfm/demand).
        // Demand is TFMS ETA/ETD in quarter-hour bins split by firmness; capacity comes from
        // whichever source has a real rate, and all three are returned so the page can show
        // where the number came from. See DemandChart for the rules.
        app.MapGet("/api/tfms/demand/{apt}", (HttpContext http, string apt, int? hours, int? back) =>
        {
            const int bin = 15;
            var lid = NasRoutes.Lid(apt);
            var now = DateTime.UtcNow;
            var from = DemandChart.BinStart(now.AddHours(-Math.Clamp(back ?? 2, 0, 6)), bin);
            var to = DemandChart.BinStart(now.AddHours(Math.Clamp(hours ?? 6, 1, 12)), bin).AddMinutes(bin);
            var flights = ctx.Tfms.DemandFlights(lid, from, to, LaddService.Reveal(http));

            var cats = new[] { DemandChart.Done, DemandChart.Active, DemandChart.Proposed, DemandChart.Scheduled };
            var bins = new List<object>();
            for (var t = from; t < to; t = t.AddMinutes(bin))
            {
                var end = t.AddMinutes(bin);
                var inBin = flights.Where(f => f.T >= t && f.T < end).ToList();
                bins.Add(new
                {
                    start = t,
                    arr = cats.ToDictionary(c => c, c => inBin.Count(f => f.Arrival && f.Cat == c)),
                    dep = cats.ToDictionary(c => c, c => inBin.Count(f => !f.Arrival && f.Cat == c)),
                });
            }

            // Capacity, three ways. A TFMS rate of 0 means "not set" (live: ATL arrRate 0 while
            // TFDM said 132), and TBFM's 3600 is its "no restriction" default, so neither is
            // offered as a rate.
            var aptc = ctx.Tfms.AirportConfigFor(lid);
            var tfdm = ctx.Tfdm.InfoFor(lid);
            object? tbfm = null;
            foreach (var o in ctx.Tbfm.AirportsSnapshot())
            {
                var j = System.Text.Json.JsonSerializer.SerializeToElement(o, ctx.JsonOpts);
                if (NasRoutes.Lid(j.GetProperty("apt").GetString() ?? "") != lid) continue;
                int? aar = j.TryGetProperty("aar", out var a) && a.ValueKind == System.Text.Json.JsonValueKind.Number ? a.GetInt32() : null;
                bool restricted = j.TryGetProperty("aarRestricted", out var r) && r.ValueKind == System.Text.Json.JsonValueKind.True;
                tbfm = new { aar = restricted ? aar : null, restricted, metered = j.GetProperty("metered").GetInt32() };
                break;
            }
            static int? Pos(int? v) => v is > 0 ? v : null;
            static int? Num(string? v) => int.TryParse(v, out var n) && n > 0 ? n : null;

            return Results.Json(new
            {
                apt = lid, ts = now, bin, from, to,
                // How long the bridge keeps a flight after its last message: past bins hold only
                // what is still retained, so they undercount, and the page says so.
                pastRetainedMin = 30,
                bins,
                rates = new
                {
                    tfms = aptc is null ? null : new
                    {
                        aar = Pos(aptc.ArrRate), adr = Pos(aptc.DepRate), stratAar = Pos(aptc.StratAar),
                        arrRwy = aptc.ArrRunwayConf, depRwy = aptc.DepRunwayConf, weather = aptc.Weather,
                        updated = aptc.UpdateTime,
                    },
                    tfdm = tfdm is null ? null : new
                    {
                        aar = Num(tfdm.Aar), adr = Num(tfdm.Adr), config = tfdm.Config,
                        closed = tfdm.ClosedRunways, demand = tfdm.Demand,
                    },
                    tbfm,
                },
                statuses = flights.GroupBy(f => f.Status ?? "(none)").ToDictionary(g => g.Key, g => g.Count()),
                flights = flights.OrderBy(f => f.T).Select(f => new
                {
                    cs = f.Callsign, type = f.Type, other = f.Other, t = f.T,
                    cat = f.Cat, dir = f.Arrival ? "a" : "d",
                }),
            }, ctx.JsonOpts);
        });

        // Predicted sector/center load in quarter hours (the Monitor Alert matrix at /tfm/sectors).
        // See SectorLoad for how spans are built and what n/peak mean.
        static (DateTime From, int Bins) LoadWindow(DateTime now, int? hours, int? back)
        {
            const int bin = 15;
            var from = DemandChart.BinStart(now.AddMinutes(-Math.Clamp(back ?? 0, 0, 30)), bin);
            var to = DemandChart.BinStart(now.AddHours(Math.Clamp(hours ?? 4, 1, 8)), bin).AddMinutes(bin);
            return (from, (int)((to - from).TotalMinutes / bin));
        }

        app.MapGet("/api/tfms/sector-load", (HttpContext http, string? level, string? artcc, int? hours, int? back, bool? combine, string? rules, bool? live) =>
        {
            const int bin = 15;
            var now = DateTime.UtcNow;
            var centers = string.Equals(level, "center", StringComparison.OrdinalIgnoreCase);
            var (from, nb) = LoadWindow(now, hours, back);
            var to = from.AddMinutes(nb * bin);
            var spans = ctx.Tfms.SectorLoadSpans(from, to, centers, LaddService.Reveal(http));
            var comb = combine == true && !centers ? CombineSpans(spans, SectorLoad.ParseRules(rules), live != false) : null;
            if (comb is not null) spans = comb.Spans;
            var want = string.IsNullOrWhiteSpace(artcc) ? null : artcc.Trim().ToUpperInvariant();

            var artccs = spans.GroupBy(s => SectorLoad.Artcc(s.S.Name))
                .Select(g => new { id = g.Key, sectors = g.Select(s => s.S.Name).Distinct().Count() })
                .OrderBy(a => a.id == "OTHER").ThenBy(a => a.id).ToList();
            var rows = spans.Where(s => want is null || SectorLoad.Artcc(s.S.Name) == want)
                .GroupBy(s => s.S.Name)
                .Select(g =>
                {
                    var (n, air, ent, peak) = SectorLoad.Bins(
                        g.Select(s => (s.S, s.Key, s.Airborne)).ToList(), from, nb, bin);
                    var members = comb is not null && comb.Members.TryGetValue(g.Key, out var mm) ? mm.ToArray() : null;
                    return new
                    {
                        name = g.Key,
                        artcc = SectorLoad.Artcc(g.Key),
                        n,
                        air,
                        ent,
                        peak,
                        max = n.Max(),
                        members,
                        combined = members is { Length: > 1 },
                    };
                })
                .Where(r => r.max > 0)
                .OrderBy(r => r.artcc).ThenBy(r => r.name).ToList();
            return Results.Json(new
            {
                ts = now, level = centers ? "center" : "sector", artcc = want, bin, from, to, bins = nb,
                // Flights leave the bridge 30 min after their last message, and a flight that has
                // landed or been cancelled is not demand, so the past bins here read low.
                pastRetainedMin = 30,
                combine = comb is not null,
                // When each center's AIXM position data last changed: a combination is only as
                // current as this.
                aixm = comb?.Aixm,
                artccs, rows,
            }, ctx.JsonOpts);
        });

        app.MapGet("/api/tfms/sector-load/{name}", (HttpContext http, string name, string? level, int? hours, int? back, bool? combine, string? rules, bool? live) =>
        {
            const int bin = 15;
            var now = DateTime.UtcNow;
            var centers = string.Equals(level, "center", StringComparison.OrdinalIgnoreCase);
            var (from, nb) = LoadWindow(now, hours, back);
            var to = from.AddMinutes(nb * bin);
            var key = name.Trim().ToUpperInvariant();
            var all = ctx.Tfms.SectorLoadSpans(from, to, centers, LaddService.Reveal(http));
            var comb = combine == true && !centers ? CombineSpans(all, SectorLoad.ParseRules(rules), live != false) : null;
            if (comb is not null) all = comb.Spans;
            var spans = all.Where(s => s.S.Name == key).ToList();
            var (n, air, ent, peak) = SectorLoad.Bins(spans.Select(s => (s.S, s.Key, s.Airborne)).ToList(), from, nb, bin);
            return Results.Json(new
            {
                ts = now, name = key, artcc = SectorLoad.Artcc(key), level = centers ? "center" : "sector",
                bin, from, to, bins = nb, n, air, ent, peak,
                members = comb is not null && comb.Members.TryGetValue(key, out var mem) ? mem.ToArray() : null,
                flights = spans.OrderBy(s => s.S.In).Select(s => new
                {
                    cs = s.Callsign, type = s.Type, dep = s.Dep, arr = s.Arr, alt = s.Alt,
                    @in = s.S.In, @out = s.S.Out, air = s.Airborne, status = s.Status,
                }),
            }, ctx.JsonOpts);
        });

        // Live TRACON load: STARS (TAIS) targets a facility is tracking right now, at or below a
        // ceiling. TFMS predicts terminal sectors (ZDCMT1), but carries no altitude per crossing
        // and names them in a scheme that does not map to TRACON ids, so this is current only.
        // f=PCT:170,N90:150 (ceiling in hundreds of feet). Counts only, so no LADD exposure.
        app.MapGet("/api/tfms/tracon-load", (string? f) =>
        {
            var now = DateTime.UtcNow;
            var want = new List<(string Fac, int Ceil)>();
            foreach (var part in (f ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
            {
                var bits = part.Split(':', 2);
                var fac = bits[0].Trim().ToUpperInvariant();
                if (fac.Length is < 2 or > 5 || want.Any(w => w.Fac == fac)) continue;
                var ceil = bits.Length > 1 && int.TryParse(bits[1], out var c) && c is > 0 and <= 600 ? c : 170;
                want.Add((fac, ceil));
                if (want.Count >= 40) break;
            }
            var byFac = ctx.Tais.AllTracks().GroupBy(t => t.facility, StringComparer.OrdinalIgnoreCase)
                .ToDictionary(g => g.Key, g => g.Select(x => x.track).ToList(), StringComparer.OrdinalIgnoreCase);
            return Results.Json(new
            {
                ts = now,
                staleSec = TraconLoad.FreshSec,
                facilities = ctx.Tais.LiveFacilities().OrderBy(x => x).ToArray(),
                rows = want.Select(w =>
                {
                    var tr = byFac.TryGetValue(w.Fac, out var l) ? l : new List<TaisTrack>();
                    var c = TraconLoad.Count(tr.Select(t => new TraconLoad.Target(t.AltitudeFeet, t.Callsign, t.IsPseudo,
                        t.Latitude != 0 || t.Longitude != 0, t.LastSeen)), w.Ceil * 100, now);
                    return new { fac = w.Fac, ceil = w.Ceil, live = byFac.ContainsKey(w.Fac), n = c.N, tagged = c.Tagged, above = c.Above, noAlt = c.NoAlt };
                }),
            }, ctx.JsonOpts);
        });

        // /tfm/sectors is the TSD's NAS Monitor now (NasRoutes, tsd/).

        // The pages. Stamped like /nas so a returning browser never keeps an old build.
        app.MapGet("/tfm/demand", (HttpContext c) => StampedPage(c, "demand.html"));
        app.MapGet("/tfm/advisories", (HttpContext c) => StampedPage(c, "advisories.html"));
        app.MapGet("/tfm/compliance", (HttpContext c) => StampedPage(c, "compliance.html"));

        // RT-FSA style EDCT compliance over recorded controlled flights (CtlOutcomeRecorder) plus
        // the ones still open. Cached a minute per query: a 30-day window is a few MB of lines.
        app.MapGet("/api/tfm/compliance", (HttpContext c) =>
        {
            if (ctx.Ctl is null) return Results.Json(new { enabled = false }, ctx.JsonOpts);
            var qs = c.Request.Query;
            int days = int.TryParse(qs["days"], out var dd) ? Math.Clamp(dd, 1, 90) : 1;
            int early = int.TryParse(qs["early"], out var e) ? Math.Clamp(e, 0, 120) : ComplianceReport.DefaultEarly;
            int late = int.TryParse(qs["late"], out var l) ? Math.Clamp(l, 0, 120) : ComplianceReport.DefaultLate;
            static string? Id(string? v)
            {
                v = (v ?? "").Trim().ToUpperInvariant();
                return v.Length is > 0 and <= 24 && v.All(ch => char.IsLetterOrDigit(ch) || ch is '_' or '/' or '-') ? v : null;
            }
            var q = new ComplianceReport.Query(early, late, Id(qs["apt"]), Id(qs["dep"]), Id(qs["dctr"]), Id(qs["carrier"]));
            bool reveal = LaddService.Reveal(c);
            var key = $"{days}|{q}|{reveal}";
            var now = DateTime.UtcNow;
            if (!_complianceCache.TryGetValue(key, out var hit) || now - hit.At > TimeSpan.FromSeconds(60))
            {
                var d = ctx.Ctl.Days(days);
                var r = ComplianceReport.Build(ctx.Ctl.Read(d), ctx.Ctl.OpenSnapshot(), q, now,
                    cs => LaddService.MaskCallsign(cs, null, reveal) ?? cs);
                if (_complianceCache.Count > 100) _complianceCache.Clear();
                hit = (now, new
                {
                    enabled = true, ts = now.ToString("o"), days = d, dayCount = days,
                    open = ctx.Ctl.OpenCount, query = new { early, late, apt = q.Apt, dep = q.Dep, dctr = q.Dctr, carrier = q.Carrier },
                    report = r,
                });
                _complianceCache[key] = hit;
            }
            return Results.Json(hit.Body, ctx.JsonOpts);
        });

        // Roll each ERAM sector up into the position working it, per the AIXM position data, and
        // join each flight's spans inside one combined row so it counts once.
        // Hand-typed rules (the NAS Monitor's Combine Sectors dialog) replace AIXM for their center;
        // live=false leaves every other center uncombined.
        SectorCombine CombineSpans(List<TfmsBridge.LoadSpan> spans, Dictionary<string, Dictionary<int, int>> manual, bool live)
        {
            var owners = new Dictionary<string, Dictionary<int, int>?>(StringComparer.Ordinal);
            var aixm = new List<object>();
            var members = new Dictionary<string, SortedSet<string>>(StringComparer.Ordinal);
            var grouped = new Dictionary<(string G, string K), List<TfmsBridge.LoadSpan>>();
            foreach (var sp in spans)
            {
                var a = SectorLoad.Artcc(sp.S.Name);
                if (!owners.TryGetValue(a, out var o) && manual.TryGetValue(a, out var hand) && hand.Count > 0)
                    owners[a] = o = hand;
                else if (!owners.ContainsKey(a))
                {
                    var m = a == "OTHER" || !live ? null : ctx.Airspace.Get(a);
                    o = m is null || m.Positions.Length == 0 ? null
                        : SectorLoad.SectorOwners(m.Positions.Select(p => (p.PrimarySector, (IEnumerable<string>)p.ControlledSectors)));
                    owners[a] = o;
                    if (m is not null && o is not null)
                    {
                        var npos = m.Positions.Select(p => p.PrimarySector).Distinct().Count();
                        aixm.Add(new { artcc = a, updatedAt = m.UpdatedAt, positions = npos });
                    }
                }
                var g = SectorLoad.GroupOf(sp.S.Name, o);
                if (!members.TryGetValue(g, out var set)) members[g] = set = new SortedSet<string>(StringComparer.Ordinal);
                set.Add(sp.S.Name);
                if (!grouped.TryGetValue((g, sp.Key), out var list)) grouped[(g, sp.Key)] = list = [];
                list.Add(sp);
            }
            var outp = new List<TfmsBridge.LoadSpan>(spans.Count);
            foreach (var ((g, _), list) in grouped)
            {
                var first = list[0];
                foreach (var m in SectorLoad.Merge(list.Select(x => x.S), g)) outp.Add(first with { S = m });
            }
            return new SectorCombine(outp, members, aixm);
        }

        async Task StampedPage(HttpContext c, string file)
        {
            var dir = Path.Combine(ctx.WebRootPath, "tfm");
            var html = await File.ReadAllTextAsync(Path.Combine(dir, file));
            long ver = 0;
            foreach (var d in new[] { dir, Path.Combine(ctx.WebRootPath, "shared") })
                foreach (var f in Directory.EnumerateFiles(d).Where(f => f.EndsWith(".js") || f.EndsWith(".css")))
                    ver = Math.Max(ver, File.GetLastWriteTimeUtc(f).Ticks);
            c.Response.Headers.CacheControl = "no-cache";
            c.Response.ContentType = "text/html";
            await c.Response.WriteAsync(AssetVersion.Stamp(html, ver));
        }
    }

    static object AdvisoryJson(TmiAdvisories.Advisory a) => new
    {
        key = a.Key, program = a.Program, kind = a.Kind, action = a.Action, status = a.Status,
        element = a.Element, center = a.Center, number = a.Number, issued = a.Issued,
        validStart = a.ValidStart, validEnd = a.ValidEnd, programEnd = a.ProgramEnd,
        title = a.Title, text = a.Text, asIssued = a.AsIssued, issuedKey = a.IssuedKey,
        lastSeen = a.LastSeen, seen = a.Seen,
    };
}
