using System.Net.WebSockets;

namespace SwimServer;

/// <summary>
/// TFMS endpoints: WebSocket flight + TMI streams plus /api/tfms/* REST.
/// (Static page handlers /tfm/* live in StaticRoutes.)
/// </summary>
static class TfmsRoutes
{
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

        app.MapGet("/api/tfms/sector-load", (HttpContext http, string? level, string? artcc, int? hours, int? back) =>
        {
            const int bin = 15;
            var now = DateTime.UtcNow;
            var centers = string.Equals(level, "center", StringComparison.OrdinalIgnoreCase);
            var (from, nb) = LoadWindow(now, hours, back);
            var to = from.AddMinutes(nb * bin);
            var spans = ctx.Tfms.SectorLoadSpans(from, to, centers, LaddService.Reveal(http));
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
                    return new { name = g.Key, artcc = SectorLoad.Artcc(g.Key), n, air, ent, peak, max = n.Max() };
                })
                .Where(r => r.max > 0)
                .OrderBy(r => r.artcc).ThenBy(r => r.name).ToList();
            return Results.Json(new
            {
                ts = now, level = centers ? "center" : "sector", artcc = want, bin, from, to, bins = nb,
                // Flights leave the bridge 30 min after their last message, and a flight that has
                // landed or been cancelled is not demand, so the past bins here read low.
                pastRetainedMin = 30,
                artccs, rows,
            }, ctx.JsonOpts);
        });

        app.MapGet("/api/tfms/sector-load/{name}", (HttpContext http, string name, string? level, int? hours, int? back) =>
        {
            const int bin = 15;
            var now = DateTime.UtcNow;
            var centers = string.Equals(level, "center", StringComparison.OrdinalIgnoreCase);
            var (from, nb) = LoadWindow(now, hours, back);
            var to = from.AddMinutes(nb * bin);
            var key = name.Trim().ToUpperInvariant();
            var spans = ctx.Tfms.SectorLoadSpans(from, to, centers, LaddService.Reveal(http))
                .Where(s => s.S.Name == key).ToList();
            var (n, air, ent, peak) = SectorLoad.Bins(spans.Select(s => (s.S, s.Key, s.Airborne)).ToList(), from, nb, bin);
            return Results.Json(new
            {
                ts = now, name = key, artcc = SectorLoad.Artcc(key), level = centers ? "center" : "sector",
                bin, from, to, bins = nb, n, air, ent, peak,
                flights = spans.OrderBy(s => s.S.In).Select(s => new
                {
                    cs = s.Callsign, type = s.Type, dep = s.Dep, arr = s.Arr, alt = s.Alt,
                    @in = s.S.In, @out = s.S.Out, air = s.Airborne, status = s.Status,
                }),
            }, ctx.JsonOpts);
        });

        app.MapGet("/tfm/sectors", (HttpContext c) => StampedPage(c, "sectors.html"));

        // The pages. Stamped like /nas so a returning browser never keeps an old build.
        app.MapGet("/tfm/demand", (HttpContext c) => StampedPage(c, "demand.html"));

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
}
