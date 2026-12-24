using System.Globalization;
using System.Net.WebSockets;
using System.Text.Json;

namespace SwimServer;

/// <summary>
/// TFMS endpoints: WebSocket flight + TMI streams plus /api/tfms/* REST.
/// (Static page handlers /tfm/* live in StaticRoutes.)
/// </summary>
static class TfmsRoutes
{
    /// <summary>
    /// Every SFDPS flight carrying an EDCT (the controlled runway departure time), by callsign.
    /// TFMS's own flight messages carry no control times on our feed, so SFDPS is where an EDCT
    /// is visible; a few hundred flights at most even in a busy GDP day.
    /// </summary>
    static Dictionary<string, List<FlightState>> EdctIndex(ServerContext ctx)
    {
        var idx = new Dictionary<string, List<FlightState>>(StringComparer.OrdinalIgnoreCase);
        foreach (var f in ctx.Flights.Values)
        {
            if (string.IsNullOrEmpty(f.EdctTime) || string.IsNullOrEmpty(f.Callsign)) continue;
            if (!idx.TryGetValue(f.Callsign, out var l)) idx[f.Callsign] = l = new List<FlightState>();
            l.Add(f);
        }
        return idx;
    }

    /// <summary>The Include Only Options as sent back to the page (null when all).</summary>
    static object? IncludeJson(ProgramFilter? f) => f is null ? null : new { afix = f.Afix, actype = f.AcType, carrier = f.Carrier };

    /// <summary>Arrival fixes of the arrivals due in [from, to), busiest first: the GDT Setup's
    /// Arrival Fix list.</summary>
    static object AfixesIn(IEnumerable<TfmsBridge.DemandFlight> arrivals, DateTime from, DateTime to) =>
        arrivals.Where(f => f.Afix is not null && f.Eta >= from && f.Eta < to)
            .GroupBy(f => f.Afix!.ToUpperInvariant()).Select(g => new { id = g.Key, n = g.Count() })
            .OrderByDescending(g => g.n).ThenBy(g => g.id, StringComparer.Ordinal).ToList();

    /// <summary>The EDCT for one TFMS flight (same callsign, origin and destination) and the
    /// control type to show for it: SFDPS's TMI id if it named one, else "EDCT".</summary>
    static (DateTime? Edct, string? Ctl) EdctFor(Dictionary<string, List<FlightState>> idx, TfmsBridge.DemandFlight f)
    {
        if (f.RawCallsign is null || !idx.TryGetValue(f.RawCallsign, out var legs)) return (null, null);
        foreach (var s in legs)
        {
            if (NasRoutes.Lid(s.Origin ?? "") != NasRoutes.Lid(f.DepArpt ?? "")) continue;
            if (NasRoutes.Lid(s.Destination ?? "") != NasRoutes.Lid(f.ArrArpt ?? "")) continue;
            var t = FlowOutcomeRecorder.ParseIso(s.EdctTime);
            if (t is null) continue;
            var ctl = string.IsNullOrWhiteSpace(s.TmiIds) ? "EDCT"
                : s.TmiIds.Split(new[] { ' ', ',' }, StringSplitOptions.RemoveEmptyEntries)[0];
            return (t, ctl);
        }
        return (null, null);
    }
    private static readonly System.Collections.Concurrent.ConcurrentDictionary<string, (DateTime At, object Body)> _complianceCache = new();
    /// <summary>POET searches and charts re-read the post-ops day files, which can outrun Cloudflare's 100 s.</summary>
    private static readonly SlowReports _postOps = new(fresh: TimeSpan.FromMinutes(5), patience: TimeSpan.FromSeconds(20),
        staleLimit: TimeSpan.FromMinutes(10));
    private static readonly System.Collections.Concurrent.ConcurrentDictionary<string, (DateTime At, object Body)> _reviewCache = new();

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

        // RAPT departure route timelines (TSD RAPT window): blockage per route for the next 30 minutes.
        app.MapGet("/api/tfms/rapt", () => Results.Json(new
        {
            ts = DateTime.UtcNow, routes = ctx.Tfms.Products.Rapt(DateTime.UtcNow),
        }, ctx.JsonOpts));

        // Airports that reported deicing in the last 24 hours. `status` is TFMS's own number.
        app.MapGet("/api/tfms/deicing", () => Results.Json(new
        {
            ts = DateTime.UtcNow, airports = ctx.Tfms.Products.AllDeicing(DateTime.UtcNow),
        }, ctx.JsonOpts));

        // Reroute amendments TFMS sent to ERAM and what became of each. LADD flights are left out
        // without the operator sign-in, since a route beside a masked callsign still identifies it.
        app.MapGet("/api/tfms/reroute-amendments", (HttpContext http) =>
        {
            var reveal = LaddService.Reveal(http);
            return Results.Json(new
            {
                ts = DateTime.UtcNow,
                amendments = ctx.Tfms.Products.Amendments(DateTime.UtcNow).Where(a => reveal || !LaddService.IsBlocked(a.Acid, null)),
            }, ctx.JsonOpts);
        });

        // Flights with a reroute amendment TFMS has sent ERAM and ERAM has not settled, by our GUFI:
        // the ERAM scope's TFM REROUTE indicator.
        app.MapGet("/api/tfms/eram-reroutes", (HttpContext http) =>
        {
            var reveal = LaddService.Reveal(http);
            var now = DateTime.UtcNow;
            var acids = ctx.Tfms.Products.Amendments(now).Where(a => a.Pending && (reveal || !LaddService.IsBlocked(a.Acid, null)))
                .Select(a => a.Acid).ToHashSet(StringComparer.OrdinalIgnoreCase);
            var gufis = acids.Count == 0 ? new List<string>() : ctx.Flights.Values
                .Where(f => f.Callsign is { } cs && acids.Contains(cs)
                    && ctx.Tfms.Products.AmendmentFor(f.Gufi, cs, f.Origin, now) is { Pending: true })
                .Select(f => f.Gufi).ToList();
            return Results.Json(new { ts = now, gufis }, ctx.JsonOpts);
        });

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
            var to = DemandChart.BinStart(now.AddHours(Math.Clamp(hours ?? 6, 1, 24)), bin).AddMinutes(bin);
            var flights = ctx.Tfms.DemandFlights(lid, from, to, LaddService.Reveal(http));
            var edcts = EdctIndex(ctx);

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
                flights = flights.OrderBy(f => f.T).Select(f =>
                {
                    var (edct, ctl) = EdctFor(edcts, f);
                    // FSM's ETD/ETA prefixes; *Fed false means worked out here, not sent by TFMS.
                    var ep = DemandChart.EtdPrefix(f.EtdType, f.RwyDep, f.Airborne || f.RwyArr.HasValue, f.HasRoute);
                    var ap = DemandChart.EtaPrefix(f.EtaType, f.Status, f.RwyArr, f.Airborne || f.RwyDep.HasValue, edct.HasValue);
                    return new
                    {
                        cs = f.Callsign, type = f.Type, other = f.Other, t = f.T,
                        cat = f.Cat, dir = f.Arrival ? "a" : "d",
                        // FSM breakdowns: status, user and aircraft category, carrier, arrival
                        // and departure fix, the center at the far end, control type.
                        st = DemandChart.FsmStatus(f.Status, f.Airborne, f.RwyArr, f.Diverted, edct, f.Etd, now),
                        car = f.Carrier, uc = f.UserCat, ac = f.AcCat,
                        afix = f.Afix, dfix = f.Dfix,
                        ctr = f.Arrival ? f.DepCenter : f.ArrCenter,
                        etd = f.Etd, eta = f.Eta, edct, ctl,
                        etdPre = ep.Pre, etdFed = ep.Fed, etaPre = ap.Pre, etaFed = ap.Fed,
                    };
                }),
            }, ctx.JsonOpts);
        });

        // A what-if Ground Delay Program over the same live demand (GdpModel: RBS++ simplified).
        // start/end are HHMM (UTC) or ISO; rates "30,30,36" per hour; centers "ZNY,ZDC" or dist (nm)
        // set the departure scope; plus is the exempt-by-departure-time buffer; ceiling caps delay;
        // popup "2,2,1" is the pop-up factor per hour, subtracted from the rate (FSM Step 6a).
        // afix / actype (JET, PROP) / carrier are the Include Only Options. A flight that already
        // holds an EDCT is modeled as previously controlled, so a run over a live GDP is a revision.
        app.MapGet("/api/tfms/gdp/{apt}", (HttpContext http, string apt, string? start, string? end,
                                            string? rates, int? after, int? plus, int? ceiling,
                                            string? centers, double? dist, string? popup,
                                            string? afix, string? actype, string? carrier) =>
        {
            var include = ProgramFilter.From(afix, actype, carrier);
            var lid = NasRoutes.Lid(apt);
            var now = DateTime.UtcNow;
            var t0 = GdpModel.ParseTime(start, now) ?? DemandChart.BinStart(now, 60).AddHours(1);
            var t1 = GdpModel.ParseTime(end, now) ?? t0.AddHours(4);
            while (t1 <= t0) t1 = t1.AddDays(1);
            if ((t1 - t0).TotalHours > 24) return Results.BadRequest(new { error = "program longer than 24 h" });
            var aptc = ctx.Tfms.AirportConfigFor(lid);
            var tfdm = ctx.Tfdm.InfoFor(lid);
            int? aar = aptc?.ArrRate is > 0 ? aptc!.ArrRate
                     : int.TryParse(tfdm?.Aar, out var ta) && ta > 0 ? (int?)ta : null;
            var rateList = GdpModel.ParseRates(rates);
            if (rates is not null && rateList is null) return Results.BadRequest(new { error = "rates must be 0-300 per hour, e.g. 30,30,36" });
            rateList ??= new List<int> { aar ?? 30 };
            var afterRate = after is > 0 ? after.Value : aar ?? rateList[^1];
            var popupList = string.IsNullOrWhiteSpace(popup) ? null : GdpModel.ParseRates(popup);
            if (!string.IsNullOrWhiteSpace(popup) && popupList is null) return Results.BadRequest(new { error = "popup must be 0-300 per hour, e.g. 2,2,1" });

            HashSet<string>? scope = null;
            if (!string.IsNullOrWhiteSpace(centers) && !centers.Trim().Equals("ALL", StringComparison.OrdinalIgnoreCase))
                scope = centers.Split(new[] { ',', ' ', '/' }, StringSplitOptions.RemoveEmptyEntries)
                               .Select(c => c.Trim().ToUpperInvariant()).ToHashSet();

            // Demand from the program start to well past its end, so the spill has company.
            var horizonEnd = t1.AddHours(6);
            var reveal = LaddService.Reveal(http);
            var arrivals = ctx.Tfms.DemandFlights(lid, t0.AddHours(-2), horizonEnd, reveal)
                .Where(f => f.Arrival && f.Eta is not null && f.Cat != DemandChart.Done).ToList();

            // Distance scope: great circle from the origin to this airport, both from NASR.
            var nasr = ctx.GetNasr();
            NavPoint? Apt(string? id) => nasr is null || string.IsNullOrEmpty(id) ? null
                : ctx.LookupAirport(id, nasr) ?? ctx.LookupAirport(NasRoutes.Lid(id), nasr) ?? ctx.LookupAirport("K" + NasRoutes.Lid(id), nasr);
            var here = dist is not null ? Apt(lid) : null;
            var distCache = new Dictionary<string, double?>();
            double? DistFrom(string? orig)
            {
                if (here is null || string.IsNullOrEmpty(orig)) return null;
                if (distCache.TryGetValue(orig, out var d)) return d;
                var o = Apt(orig);
                return distCache[orig] = o is null ? null : NasrService.HaversineNm(o.Lat, o.Lon, here.Lat, here.Lon);
            }

            var edcts = EdctIndex(ctx);
            var keyed = arrivals.Select((f, i) => (key: i.ToString(), f)).ToList();
            var model = GdpModel.Run(keyed.Select(k => new GdpModel.Flight(
                    k.key, k.f.Eta!.Value, k.f.Etd, k.f.OrigArr, k.f.Airborne, k.f.DepCenter,
                    dist is not null ? DistFrom(k.f.DepArpt) : null)
            {
                Ctd = EdctFor(edcts, k.f).Edct, BaseEtd = k.f.OrigDep,
                Afix = k.f.Afix, Carrier = k.f.Carrier, AcCat = k.f.AcCat,
                OtherElement = k.f.RawCallsign is { } rc && ctx.Tfms.FcaFor(rc) is not null,
            }),
                new GdpModel.Params(t0, t1, rateList, afterRate, now, Math.Clamp(plus ?? 45, 0, 240),
                    ceiling is > 0 ? ceiling : null, scope, dist is > 0 ? dist : null, popupList, include));
            var byKey = keyed.ToDictionary(k => k.key, k => k.f);

            // The departure centers in the program, busiest first, to help pick a scope.
            var depCenters = arrivals.Where(f => f.Eta >= t0 && f.Eta < t1 && f.DepCenter is not null)
                .GroupBy(f => f.DepCenter!).Select(g => new { id = g.Key, n = g.Count() })
                .OrderByDescending(g => g.n).ThenBy(g => g.id).ToList();

            // The airport's own center: where its arrivals' routes end. Named in the advisory header.
            var home = arrivals.Where(f => f.ArrCenter is not null).GroupBy(f => f.ArrCenter!)
                .OrderByDescending(g => g.Count()).Select(g => g.Key).FirstOrDefault();

            return Results.Json(new
            {
                apt = lid, center = home, ts = now, start = t0, end = t1, rates = rateList, popup = popupList, after = afterRate, aar,
                plus = Math.Clamp(plus ?? 45, 0, 240), ceiling, centers = scope?.OrderBy(c => c).ToArray(), dist,
                distUnplaced = dist is not null && here is null,
                include = IncludeJson(include),
                summary = new
                {
                    included = model.Included, controlled = model.Controlled, delayed = model.Delayed,
                    totalDelayMin = model.TotalDelayMin, maxDelayMin = model.MaxDelayMin,
                    avgDelayMin = model.AvgDelayMin, exempt = model.Exempt, pastEnd = model.PastEnd,
                    lastCta = model.LastCta, prevControlled = model.PrevControlled, excluded = model.Excluded,
                },
                depCenters,
                afixes = AfixesIn(arrivals, t0, t1),
                flights = model.Flights.Select(a =>
                {
                    var f = byKey[a.Key];
                    var (edctNow, _) = EdctFor(edcts, f);
                    return new
                    {
                        cs = f.Callsign, type = f.Type, orig = f.DepArpt, ctr = f.DepCenter, car = f.Carrier,
                        uc = f.UserCat, ac = f.AcCat, afix = f.Afix,
                        st = DemandChart.FsmStatus(f.Status, f.Airborne, f.RwyArr, f.Diverted, edctNow, f.Etd, now),
                        inc = a.Included, ex = a.Exempt, eta = a.Eta, etd = a.Etd, origArr = f.OrigArr,
                        cta = a.Cta, edct = a.Edct, delay = a.DelayMin, capped = a.Capped, edctNow,
                        prevEdct = a.PrevEdct,
                    };
                }).OrderBy(f => f.cta),
            }, ctx.JsonOpts);
        });

        // A what-if Ground Stop over the same live arrivals (GsModel: FSM C.5.7). start/end HHMM or
        // ISO, or stmts="1400-1500,1400-1530" (HHMM, up to four, for a late start or variable
        // release); facilities "ZNY ZDC BOS" (departure centers or airports; empty = all); plus is
        // the exempt-by-departure-time buffer in minutes.
        app.MapGet("/api/tfms/gs/{apt}", (HttpContext http, string apt, string? start, string? end,
                                           string? stmts, string? facilities, int? plus,
                                           string? afix, string? actype, string? carrier) =>
        {
            var include = ProgramFilter.From(afix, actype, carrier);
            var lid = NasRoutes.Lid(apt);
            var now = DateTime.UtcNow;
            var list = GsModel.ParseStatements(stmts, now);
            if (stmts is not null && list is null) return Results.BadRequest(new { error = "stmts must be up to four HHMM-HHMM ranges" });
            if (list is null)
            {
                var t0 = GdpModel.ParseTime(start, now) ?? DemandChart.BinStart(now, 15).AddMinutes(15);
                var t1 = GdpModel.ParseTime(end, now) ?? t0.AddHours(1);
                while (t1 <= t0) t1 = t1.AddDays(1);
                list = new List<GsModel.Statement> { new(t0, t1) };
            }
            if (list.Any(x => (x.End - x.Start).TotalHours > 12)) return Results.BadRequest(new { error = "ground stop longer than 12 h" });
            var gsStart = list.Min(x => x.Start); var gsEnd = list.Max(x => x.End);
            HashSet<string>? scope = null;
            if (!string.IsNullOrWhiteSpace(facilities) && !facilities.Trim().Equals("ALL", StringComparison.OrdinalIgnoreCase))
                scope = facilities.Split(new[] { ',', ' ', '/' }, StringSplitOptions.RemoveEmptyEntries)
                                  .Select(c => NasRoutes.Lid(c.Trim().ToUpperInvariant())).ToHashSet(StringComparer.OrdinalIgnoreCase);
            var aptc = ctx.Tfms.AirportConfigFor(lid);
            var tfdm = ctx.Tfdm.InfoFor(lid);
            int? aar = aptc?.ArrRate is > 0 ? aptc!.ArrRate
                     : int.TryParse(tfdm?.Aar, out var ta) && ta > 0 ? (int?)ta : null;

            var reveal = LaddService.Reveal(http);
            var arrivals = ctx.Tfms.DemandFlights(lid, gsStart.AddHours(-2), gsEnd.AddHours(14), reveal)
                .Where(f => f.Arrival && f.Eta is not null && f.Cat != DemandChart.Done).ToList();
            var edcts = EdctIndex(ctx);
            var keyed = arrivals.Select((f, i) => (key: i.ToString(), f, edct: EdctFor(edcts, f).Edct)).ToList();
            var pl = Math.Clamp(plus ?? 0, 0, 240);
            var model = GsModel.Run(keyed.Select(k => new GsModel.Flight(k.key, k.f.Eta!.Value, k.f.Etd, k.edct,
                    k.f.OrigArr, k.f.Airborne, k.f.DepCenter, k.f.DepArpt)
            { Afix = k.f.Afix, Carrier = k.f.Carrier, AcCat = k.f.AcCat }),
                new GsModel.Params(list, now, pl, scope, include));
            var byKey = keyed.ToDictionary(k => k.key);
            var depCenters = arrivals.Where(f => f.Etd >= gsStart && f.Etd <= gsEnd && f.DepCenter is not null)
                .GroupBy(f => f.DepCenter!).Select(g => new { id = g.Key, n = g.Count() })
                .OrderByDescending(g => g.n).ThenBy(g => g.id).ToList();
            var home = arrivals.Where(f => f.ArrCenter is not null).GroupBy(f => f.ArrCenter!)
                .OrderByDescending(g => g.Count()).Select(g => g.Key).FirstOrDefault();
            var lastCta = model.Flights.Where(a => a.Exempt is null).Select(a => (DateTime?)a.Cta).Max();
            return Results.Json(new
            {
                type = "GS", apt = lid, center = home, ts = now, start = gsStart, end = gsEnd,
                statements = list.Select(x => new { start = x.Start, end = x.End }),
                aar, after = aar, rates = Array.Empty<int>(), plus = pl, centers = scope?.OrderBy(c => c).ToArray(),
                include = IncludeJson(include), afixes = AfixesIn(arrivals, gsStart, gsEnd.AddHours(6)),
                summary = new
                {
                    included = model.Included, controlled = model.Affected,
                    delayed = model.Flights.Count(a => a.Exempt is null && a.DelayMin > 0),
                    totalDelayMin = model.TotalDelayMin, maxDelayMin = model.MaxDelayMin,
                    minDelayMin = model.MinDelayMin, avgDelayMin = model.AvgDelayMin,
                    exempt = model.Exempt, pastEnd = 0, lastCta,
                },
                depCenters,
                flights = model.Flights.Select(a =>
                {
                    var k = byKey[a.Key]; var f = k.f;
                    return new
                    {
                        cs = f.Callsign, type = f.Type, orig = f.DepArpt, ctr = f.DepCenter, car = f.Carrier,
                        uc = f.UserCat, ac = f.AcCat, afix = f.Afix,
                        st = DemandChart.FsmStatus(f.Status, f.Airborne, f.RwyArr, f.Diverted, k.edct, f.Etd, now),
                        inc = a.Included, ex = a.Exempt, eta = a.Eta, etd = a.Etd, origArr = f.OrigArr,
                        cta = a.Cta, edct = a.NewEtd, delay = a.DelayMin, capped = false, edctNow = k.edct,
                    };
                }).OrderBy(f => f.cta),
            }, ctx.JsonOpts);
        });
        // A what-if Airspace Flow Program over a TFMS FEA/FCA (AfpModel: FSM v8.4 C.4, which is
        // the GDP algorithm on entry times). start/end HHMM or ISO (default: the area's own window
        // if still ahead and no longer than a day, else the next hour for four hours); rates per hour of entries (default:
        // the demand's own hourly average, so a run with no rate shows the demand undelayed);
        // centers = non-exempt departure centers; exarr = exempt arrival airports; plus, ceiling,
        // popup, actype, carrier as for the GDP.
        app.MapGet("/api/tfms/afp/{fcaId}", (HttpContext http, string fcaId, string? start, string? end,
                                             string? rates, int? after, int? plus, int? ceiling,
                                             string? centers, string? exarr, string? popup,
                                             string? actype, string? carrier) =>
        {
            var fca = ctx.Tfms.FcaById(fcaId);
            if (fca is null) return Results.NotFound(new { error = "no such FEA/FCA" });
            if (fca.Points is not { Count: >= 2 }) return Results.BadRequest(new { error = "this area has no shape yet" });
            var now = DateTime.UtcNow;
            var defStart = fca.Start is { } fs && fs > now ? DemandChart.BinStart(fs, 15)
                         : DemandChart.BinStart(now, 60).AddHours(1);
            var t0 = GdpModel.ParseTime(start, now) ?? defStart;
            var t1 = GdpModel.ParseTime(end, now)
                     ?? AfpModel.DefaultEnd(start is null ? fca.End : null, t0);
            while (t1 <= t0) t1 = t1.AddDays(1);
            if ((t1 - t0).TotalHours > 24) return Results.BadRequest(new { error = "program longer than 24 h" });
            var rateList = GdpModel.ParseRates(rates);
            if (rates is not null && rateList is null) return Results.BadRequest(new { error = "rates must be 0-300 per hour, e.g. 60,60,50" });
            var popupList = string.IsNullOrWhiteSpace(popup) ? null : GdpModel.ParseRates(popup);
            if (!string.IsNullOrWhiteSpace(popup) && popupList is null) return Results.BadRequest(new { error = "popup must be 0-300 per hour, e.g. 2,2,1" });
            HashSet<string>? Set(string? v, bool lid) =>
                string.IsNullOrWhiteSpace(v) || v.Trim().Equals("ALL", StringComparison.OrdinalIgnoreCase) ? null
                : v.Split(new[] { ',', ' ', '/' }, StringSplitOptions.RemoveEmptyEntries)
                   .Select(c => lid ? NasRoutes.Lid(c.Trim().ToUpperInvariant()) : c.Trim().ToUpperInvariant())
                   .ToHashSet(StringComparer.OrdinalIgnoreCase);
            var scope = Set(centers, false);
            var exArr = Set(exarr, true);
            // C.4 inputs d-e: type and carrier only; an AFP has no arrival fix.
            var include = ProgramFilter.From(null, actype, carrier);

            var reveal = LaddService.Reveal(http);
            var entries = ctx.Tfms.FcaEntries(fca, t0.AddHours(-2), t1.AddHours(6), reveal);
            var inWindow = entries.Count(x => x.Entry >= t0 && x.Entry < t1);
            var hours = Math.Max(1, (t1 - t0).TotalHours);
            var demandRate = Math.Max(1, (int)Math.Ceiling(inWindow / hours));
            rateList ??= new List<int> { demandRate };
            var afterRate = after is > 0 ? after.Value : rateList[^1];
            var pl = Math.Clamp(plus ?? 45, 0, 240);
            var edcts = EdctIndex(ctx);

            var keyed = entries.Select((x, i) => (key: i.ToString(), x, edct: EdctFor(edcts, x.Flight).Edct)).ToList();
            var model = GdpModel.Run(keyed.Select(k =>
            {
                var f = k.x.Flight;
                var ctl = AfpModel.ControlOf(k.edct is not null, k.x.OnFca, fca.FcaId);
                // Entry offset from departure: the element's ETE (C.4 Step 3).
                DateTime? schedEntry = f.Etd is { } etd && k.x.Entry > etd ? (f.OrigDep ?? etd) + (k.x.Entry - etd) : null;
                return new GdpModel.Flight(k.key, k.x.Entry, f.Etd, schedEntry, f.Airborne, f.DepCenter, null)
                {
                    Ctd = k.edct, BaseEtd = f.OrigDep, Carrier = f.Carrier, AcCat = f.AcCat,
                    ForcedExempt = AfpModel.AfpExempt(ctl, f.ArrArpt, exArr),
                };
            }),
                new GdpModel.Params(t0, t1, rateList, afterRate, now, pl, ceiling is > 0 ? ceiling : null,
                    scope, null, popupList, include));
            var byKey = keyed.ToDictionary(k => k.key);

            var depCenters = entries.Where(x => x.Entry >= t0 && x.Entry < t1 && x.Flight.DepCenter is not null)
                .GroupBy(x => x.Flight.DepCenter!).Select(g => new { id = g.Key, n = g.Count() })
                .OrderByDescending(g => g.n).ThenBy(g => g.id).ToList();
            var arrApts = entries.Where(x => x.Entry >= t0 && x.Entry < t1 && x.Flight.ArrArpt is not null)
                .GroupBy(x => NasRoutes.Lid(x.Flight.ArrArpt!)).Select(g => new { id = g.Key, n = g.Count() })
                .OrderByDescending(g => g.n).ThenBy(g => g.id).Take(15).ToList();

            return Results.Json(new
            {
                type = "AFP", apt = fca.FcaId, element = fca.FcaId, name = fca.Name, elementType = fca.Type,
                floorFt = fca.FloorFt, ceilingFt = fca.CeilingFt, fcaStart = fca.Start, fcaEnd = fca.End,
                ts = now, start = t0, end = t1, rates = rateList, popup = popupList, after = afterRate,
                aar = (int?)null, demandRate, plus = pl, ceiling, centers = scope?.OrderBy(c => c).ToArray(),
                exarr = exArr?.OrderBy(c => c).ToArray(), include = IncludeJson(include),
                entriesFromTfms = entries.Count(x => x.FromTfms), entriesFromRoute = entries.Count(x => !x.FromTfms),
                summary = new
                {
                    included = model.Included, controlled = model.Controlled, delayed = model.Delayed,
                    totalDelayMin = model.TotalDelayMin, maxDelayMin = model.MaxDelayMin,
                    avgDelayMin = model.AvgDelayMin, exempt = model.Exempt, pastEnd = model.PastEnd,
                    lastCta = model.LastCta, prevControlled = model.PrevControlled, excluded = model.Excluded,
                },
                depCenters,
                arrApts,
                flights = model.Flights.Select(a =>
                {
                    var k = byKey[a.Key]; var f = k.x.Flight;
                    return new
                    {
                        cs = f.Callsign, type = f.Type, orig = f.DepArpt, dest = f.ArrArpt, ctr = f.DepCenter, car = f.Carrier,
                        uc = f.UserCat, ac = f.AcCat, afix = f.Afix,
                        st = DemandChart.FsmStatus(f.Status, f.Airborne, f.RwyArr, f.Diverted, k.edct, f.Etd, now),
                        inc = a.Included, ex = a.Exempt, eta = a.Eta, etd = a.Etd, arr = f.Eta,
                        cta = a.Cta, edct = a.Edct, delay = a.DelayMin, capped = a.Capped, edctNow = k.edct,
                        prevEdct = a.PrevEdct, src = k.x.FromTfms ? "tfms" : "route",
                    };
                }).OrderBy(f => f.cta),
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
                    var (n, air, ent, peak, peakAir) = SectorLoad.Bins(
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
                        peakAir,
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
            var (n, air, ent, peak, peakAir) = SectorLoad.Bins(spans.Select(s => (s.S, s.Key, s.Airborne)).ToList(), from, nb, bin);
            return Results.Json(new
            {
                ts = now, name = key, artcc = SectorLoad.Artcc(key), level = centers ? "center" : "sector",
                bin, from, to, bins = nb, n, air, ent, peak, peakAir,
                members = comb is not null && comb.Members.TryGetValue(key, out var mem) ? mem.ToArray() : null,
                flights = spans.OrderBy(s => s.S.In).Select(s => new
                {
                    cs = s.Callsign, type = s.Type, dep = s.Dep, arr = s.Arr, alt = s.Alt,
                    @in = s.S.In, @out = s.S.Out, air = s.Airborne, status = s.Status,
                }),
            }, ctx.JsonOpts);
        });

        // Airport Monitor Alert counts: arrivals and departures per quarter hour, each split into
        // active and total (AirportLoad). apts="ATL,ORD" (any form, at most 60), "*" for every airport
        // with a published rate. Each
        // airport also carries its published AAR/ADR as a per-interval count, which the monitor
        // offers as the MAP when the user has set none.
        app.MapGet("/api/tfms/airport-load", (string? apts, int? hours, int? back) =>
        {
            const int bin = 15;
            var now = DateTime.UtcNow;
            // "*" adds every airport with a published rate (TFMS or TFDM): the only airports
            // that have a MAP without the user typing one, so the only ones the map can alert.
            var toks = (apts ?? "").Split(new[] { ',', ' ', ';' }, StringSplitOptions.RemoveEmptyEntries).ToList();
            var named = toks.Where(t => t != "*").Select(a => NasRoutes.Lid(a.Trim().ToUpperInvariant()))
                .Where(a => a.Length is >= 3 and <= 4);
            var rated = toks.Contains("*") ? ctx.Tfms.RatedAirports().Concat(ctx.Tfdm.RatedAirports()) : Enumerable.Empty<string>();
            var want = named.Take(60).Concat(rated.Take(200)).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
            var (from, nb) = LoadWindow(now, hours, back);
            var to = from.AddMinutes(nb * bin);
            var set = new HashSet<string>(want, StringComparer.OrdinalIgnoreCase);
            var counts = AirportLoad.Bins(ctx.Tfms.AirportLoadItems(from, to, set), from, nb, bin);
            static int? Num(string? v) => int.TryParse(v, out var n) && n > 0 ? n : null;
            var nasr = ctx.GetNasr();
            var rows = want.Select(a =>
            {
                counts.TryGetValue(a, out var c);
                var aptc = ctx.Tfms.AirportConfigFor(a);
                var tfdm = ctx.Tfdm.InfoFor(a);
                int? aar = aptc?.ArrRate is > 0 ? aptc.ArrRate : Num(tfdm?.Aar);
                int? adr = aptc?.DepRate is > 0 ? aptc.DepRate : Num(tfdm?.Adr);
                var zero = new int[nb];
                double? lat = null, lon = null;
                if (nasr is not null)
                {
                    var p = ctx.LookupAirport(a, nasr) ?? ctx.LookupAirport("K" + a, nasr);
                    if (p is not null) { lat = p.Lat; lon = p.Lon; }
                }
                return new
                {
                    apt = a, lat, lon,
                    arr = c?.Arr ?? zero, arrAct = c?.ArrAct ?? zero,
                    dep = c?.Dep ?? zero, depAct = c?.DepAct ?? zero,
                    aar, adr,
                    aarMap = AirportLoad.PerInterval(aar, bin), adrMap = AirportLoad.PerInterval(adr, bin),
                    rateSrc = aptc?.ArrRate is > 0 || aptc?.DepRate is > 0 ? "TFMS" : tfdm is not null && (aar ?? adr) is not null ? "TFDM" : null,
                };
            }).ToList();
            return Results.Json(new { ts = now, bin, from, to, bins = nb, pastRetainedMin = 30, rows }, ctx.JsonOpts);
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
        app.MapGet("/tfm/review", (HttpContext c) => StampedPage(c, "review.html"));
        app.MapGet("/tfm/review/{apt:regex(^[A-Za-z0-9]+$)}", (HttpContext c, string apt) => StampedPage(c, "review.html"));
        app.MapGet("/tfm/advisories", (HttpContext c) => StampedPage(c, "advisories.html"));
        app.MapGet("/tfm/compliance", (HttpContext c) => StampedPage(c, "compliance.html"));
        app.MapGet("/tfm/prd", (HttpContext c) => StampedPage(c, "prd.html"));
        app.MapGet("/tfm/diversions", (HttpContext c) => StampedPage(c, "diversions.html"));
        app.MapGet("/tfm/poet", (HttpContext c) => StampedPage(c, "poet.html"));

        // Every type attribute value seen on TFMS etd/eta elements, to settle its vocabulary before
        // more of it is mapped to FSM's prefixes (DemandChart.EtdPrefix).
        app.MapGet("/api/tfms/time-types", () => Results.Json(
            TfmsBridge.TimeTypeValues.OrderByDescending(kv => kv.Value).ToDictionary(kv => kv.Key, kv => kv.Value), ctx.JsonOpts));

        // Demand vs. capacity after the fact (DemandHistory): recorded hours, forecast at ?lead=
        // hours ahead against the rate in force and what landed (?side=dep: departed). An hour is
        // written once and never changes, so answers are cached 5 min.
        app.MapGet("/api/tfm/demand-review", (HttpContext c) => Review(c, null));
        app.MapGet("/api/tfm/demand-review/{apt}", (HttpContext c, string apt) =>
        {
            var lid = NasRoutes.Lid(apt.Trim().ToUpperInvariant());
            return lid.Length is < 2 or > 4 || !lid.All(char.IsAsciiLetterOrDigit) ? Results.BadRequest() : Review(c, lid);
        });
        IResult Review(HttpContext c, string? lid)
        {
            if (ctx.DemandHistory is not { } hist) return Results.Json(new { enabled = false }, ctx.JsonOpts);
            var qs = c.Request.Query;
            int days = int.TryParse(qs["days"], out var d) ? Math.Clamp(d, 1, 30) : 7;
            int lead = DemandHistory.Leads[DemandReview.LeadIndex(int.TryParse(qs["lead"], out var l) ? l : 2)];
            bool arr = qs["side"] != "dep";
            var key = $"{lid}|{days}|{lead}|{arr}";
            var now = DateTime.UtcNow;
            if (_reviewCache.TryGetValue(key, out var hit) && now - hit.At < TimeSpan.FromMinutes(5)) return Results.Json(hit.Body, ctx.JsonOpts);
            object body;
            if (lid is null) body = DemandReview.Summary(hist.Read(now.AddDays(-days)), lead, arr, days);
            else
            {
                var tzName = AirportTimeZone.For(ctx.FindAirport?.Invoke(lid));
                TimeZoneInfo? tz = null;
                if (tzName != null) { try { tz = TimeZoneInfo.FindSystemTimeZoneById(tzName); } catch { tzName = null; } }
                // Whole local days: today so far and the days-1 before it.
                var local = tz is null ? now : TimeZoneInfo.ConvertTimeFromUtc(now, tz);
                var from = now - local.TimeOfDay - TimeSpan.FromDays(days - 1);
                body = DemandReview.Airport(lid, hist.Read(from, lid), lead, arr, days, tz, tzName);
            }
            if (_reviewCache.Count > 200) _reviewCache.Clear();
            _reviewCache[key] = (now, body);
            return Results.Json(body, ctx.JsonOpts);
        }

        // POET-style post-ops history (PostOpsRecorder): grouped planned-vs-actual summaries plus
        // the matching legs. Cached 5 min per query; LADD callsigns are dropped unless revealed.
        // A slow read answers {building:true} and the page asks again. info=1: only the days on file.
        app.MapGet("/api/tfm/postops", async (HttpContext c) =>
        {
            if (ctx.PostOps is null) return Results.Json(new { enabled = false }, ctx.JsonOpts);
            var qs = c.Request.Query;
            object? Available() => ctx.PostOps.Days(PostOpsRecorder.KeepDays) is { Count: > 0 } all
                ? new { first = all[^1], last = all[0] } : null;
            if (qs["info"] == "1") return Results.Json(new { enabled = true, available = Available() }, ctx.JsonOpts);
            int days = int.TryParse(qs["days"], out var dd) ? Math.Clamp(dd, 1, PostOpsRecorder.KeepDays) : 1;
            string by = PostOpsReport.ParseBy(qs["by"]);
            // Each field may list several values (POET: any of them), comma-separated.
            static string? Id(string? v)
            {
                var parts = (v ?? "").ToUpperInvariant().Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
                return parts.Length is > 0 and <= 20 && parts.All(p => p.Length <= 10 && p.All(char.IsLetterOrDigit))
                    ? string.Join(',', parts) : null;
            }
            // Filed route segments keep their dots ("TXO.UKW3"); several are comma-separated.
            static string? Rte(string? v)
            {
                var parts = (v ?? "").ToUpperInvariant().Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
                return parts.Length is > 0 and <= 20 && parts.All(p => p.Length <= 40 && p.All(ch => char.IsLetterOrDigit(ch) || ch is '.' or ' ' or '/'))
                    ? string.Join(',', parts) : null;
            }
            var q = new PostOpsReport.Query(Id(qs["dep"]), Id(qs["arr"]), Id(qs["carrier"]), Id(qs["type"]), Id(qs["aid"]),
                Rte(qs["route"]), Id(qs["dctr"]), Id(qs["actr"]), Id(qs["ctrs"]));
            // group= narrows the legs to one group of the grouping (drilling into it); limit= caps them.
            string? group = qs["group"].ToString() is { Length: > 0 and <= 600 } g0 ? g0 : null;
            int limit = int.TryParse(qs["limit"], out var lim) ? Math.Clamp(lim, 1, 2000) : 500;
            static string? Day(string? v) =>
                DateTime.TryParseExact(v, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var t)
                    ? t.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture) : null;
            string? from = Day(qs["from"]), to = Day(qs["to"]);
            bool reveal = LaddService.Reveal(c);
            // POET's Additional Selection Criteria (xc) and Data Quality rules (dq), JSON lists of
            // {j,e,o,v,v2}; the time-of-day windows on actual OFF/ON (offt/ont, hhmm-hhmm); and the
            // time bin for "hour" groupings (POET Properties, default 60).
            var xc = PostOpsReport.ParseRules(qs["xc"]);
            var dq = PostOpsReport.ParseRules(qs["dq"]);
            var offt = PostOpsReport.ParseWindow(qs["offt"]);
            var ont = PostOpsReport.ParseWindow(qs["ont"]);
            int bin = int.TryParse(qs["bin"], out var bn) ? Math.Clamp(bn, 5, 1440) : 60;
            string Rules(List<PostOpsReport.Rule> r) => string.Join(";", r.Select(x => $"{x.J}/{x.E}/{x.O}/{x.V}/{x.V2}"));
            // as= : an airspace-based search (PoetAirspace), run over the flown tracks.
            string? asJson = qs["as"].ToString() is { Length: > 0 } aj ? aj : null;
            var spec = PoetAirspace.Parse(asJson);
            if (asJson != null && spec == null) return Results.BadRequest(new { error = $"bad airspace search (at most {PoetAirspace.MaxHours} hours)" });
            // FCA/FEA searches run as an area search over the area's outline and altitude band,
            // as it was defined at the timestamp (FcaHistory).
            if (spec is { Alg: "fca" or "fcalist" })
            {
                var rec = ctx.FcaHistory?.AsOf(spec.Fca!, spec.At ?? spec.From);
                if (rec == null) return Results.BadRequest(new { error = $"No FCA/FEA {spec.Fca} is on file for that time." });
                bool line = string.Equals(rec.Shape, "line", StringComparison.OrdinalIgnoreCase);
                if (rec.Points is not { } pts || pts.Count < (line ? 2 : 3)) return Results.BadRequest(new { error = $"{rec.Name ?? rec.Id} has no outline on file." });
                spec = spec with { Alg = "area", Poly = pts, Line = line, AltMin = rec.FloorFt, AltMax = rec.CeilingFt };
            }
            if (spec != null) { from = spec.From.AddDays(-1).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture); to = spec.To.AddDays(1).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture); }
            var key = $"{days}|{from}|{to}|{by}|{q}|{group}|{limit}|{reveal}|{Rules(xc)}|{Rules(dq)}|{offt}|{ont}|{bin}|{asJson}";
            var now = DateTime.UtcNow;
            var answer = await _postOps.Get(key, () =>
            {
                object? air = null;
                bool partial = false;
                Func<PostOpsFlight, bool> inAir = _ => true;
                if (spec != null)
                {
                    // Blocking is fine here: SlowReports runs this on a thread of its own.
                    var load = PoetTrackHours(spec.From, spec.To, spec.Alg is "sector" or "center").GetAwaiter().GetResult();
                    partial = load.Pending > 0;
                    var fixes = new Dictionary<string, (double, double)>();
                    if (spec.Alg == "fix" && ctx.GetNasr() is { } nasr)
                        foreach (var f in spec.Items)
                            if (ctx.LookupPoint(f, null, nasr) is { } pt) fixes[f] = (pt.Lat, pt.Lon);
                    var hits = PoetAirspace.Find(spec, load.Hours, fixes);
                    var byAid = hits.ToLookup(h => h.Aid);
                    inAir = f => byAid[f.Aid.ToUpperInvariant()].Any(h =>
                        (HeatmapRoutes.Lid(h.O) is not { } o || o == HeatmapRoutes.Lid(f.Dep))
                        && (HeatmapRoutes.Lid(h.D) is not { } de || de == HeatmapRoutes.Lid(f.Arr))
                        && FlownTracks.Window(f.Off, f.On) is { } w && h.At >= w.from && h.At <= w.to);
                    air = new
                    {
                        alg = spec.Alg, hits = hits.Count, pendingHours = load.Pending, unrecordedHours = load.Unrecorded,
                        unknownFixes = spec.Alg == "fix" ? spec.Items.Where(f => !fixes.ContainsKey(f)).ToList() : null,
                    };
                }
                // from=/to= (yyyy-MM-dd, UTC day of arrival) pick a date range; else the newest `days`.
                var d = from != null || to != null
                    ? ctx.PostOps.Days(PostOpsRecorder.KeepDays)
                        .Where(x => (from == null || string.CompareOrdinal(x, from) >= 0) && (to == null || string.CompareOrdinal(x, to) <= 0))
                        .ToList()
                    : ctx.PostOps.Days(days);
                var legs = ctx.PostOps.Read(d, line => PostOpsReport.MayMatch(line, q))
                    .Where(f => PostOpsReport.Matches(f, q) && (reveal || !LaddService.IsBlocked(f.Aid, null)))
                    .Where(f => PostOpsReport.InWindow(f.Off, offt) && PostOpsReport.InWindow(f.On, ont) && PostOpsReport.Select(f, xc))
                    .Where(f => group == null || PostOpsReport.KeyOf(f, by, bin) == group)
                    .Where(inAir)
                    .ToList();
                // Flights that fail data quality stay in the results, deleted (guide p 46): they
                // are listed grayed and left out of every statistic.
                var bad = new HashSet<PostOpsFlight>(legs.Where(f => !PostOpsReport.Quality(f, dq)));
                var kept = legs.Where(f => !bad.Contains(f)).ToList();
                var delBy = bad.GroupBy(f => PostOpsReport.KeyOf(f, by, bin)).ToDictionary(g => g.Key, g => g.Count());
                var groups = PostOpsReport.Summarize(kept, by, bin)
                    .Select(g => g with { Deleted = delBy.GetValueOrDefault(g.Key) }).ToList();
                foreach (var (k, n) in delBy)
                    if (!groups.Any(g => g.Key == k))
                        groups.Add(new PostOpsReport.Group(k, 0, null, null, null, 0, 0, 0, 0, 0, Deleted: n));
                var overall = PostOpsReport.Summarize(kept, "all").FirstOrDefault()
                              ?? new PostOpsReport.Group("Flights", 0, null, null, null, 0, 0, 0, 0, 0);
                overall = overall with { Deleted = bad.Count };
                var list = legs.OrderByDescending(f => f.On ?? f.Off ?? f.Last).Take(limit).Select(f =>
                {
                    var m = PostOpsReport.Of(f);
                    var air = PostOpsReport.AirTimes(f, m);
                    return new
                    {
                        key = PostOpsReport.KeyOf(f, by, bin),
                        aid = f.Aid, dep = f.Dep, arr = f.Arr, type = f.Type, off = f.Off, on = f.On,
                        planOff = f.PlanOff, planOn = f.PlanOn, offMin = m.OffMin, onMin = m.OnMin, airMin = m.AirMin,
                        planAir = air.Plan, actAir = air.Act,
                        fixFirst = f.FixFirst, fixLast = f.FixLast, fixChanged = m.FixChanged,
                        hold = f.Hold, nrp = f.Nrp, edct = f.Edct, edctOk = m.EdctOk,
                        filed = f.Filed, route = f.Route, ctrs = f.Ctrs,
                        filedNm = m.DistNm != null ? f.FiledNm : null, flownNm = m.DistNm != null ? f.FlownNm : null, dist = m.DistNm,
                        dq = bad.Contains(f) ? true : (bool?)null,
                    };
                }).ToList();
                return (partial, Body: (object)new
                {
                    enabled = true, ts = now.ToString("o"), days = d, dayCount = days, by,
                    open = ctx.PostOps.OpenCount, total = legs.Count, group, airspace = air,
                    available = Available(),
                    overall, groups, flights = list,
                });
            });
            if (answer is not (bool part, { } body)) return Results.Json(new { building = true }, ctx.JsonOpts);
            if (part) _postOps.Forget(key);   // some track hours were still pending: work it out again next time
            return Results.Json(body, ctx.JsonOpts);
        });

        // POET Advanced Charts (guide pp 30-39). c=sector|center: Sector or Center Volume from the
        // flown tracks' owners; c=act|filed: Airport Arrivals & Departures by actual or planned
        // OFF/ON; c=hold|fixchg: the top 10 arrival airports by circular holding or arrival fix
        // changes. Scheduled (OAG) arrivals and departures are not recorded.
        app.MapGet("/api/tfm/postops/advchart", async (HttpContext c) =>
        {
            if (ctx.PostOps is null) return Results.Json(new { enabled = false }, ctx.JsonOpts);
            var qs = c.Request.Query;
            string chart = qs["c"].ToString().ToLowerInvariant();
            if (chart is not ("sector" or "center" or "act" or "filed" or "hold" or "fixchg")) return Results.BadRequest(new { error = "unknown chart" });
            static DateTime? T(string? v) => DateTime.TryParse(v, CultureInfo.InvariantCulture,
                DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var t) ? DateTime.SpecifyKind(t, DateTimeKind.Utc) : null;
            if (T(qs["from"]) is not { } from || T(qs["to"]) is not { } to || to <= from) return Results.BadRequest(new { error = "from and to are required" });
            int bin = int.TryParse(qs["bin"], out var bn) ? Math.Clamp(bn, 1, 1440) : 15;
            var items = qs["items"].ToString().ToUpperInvariant()
                .Split(new[] { ',', ' ', ';' }, StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                .Where(x => x.Length <= 10 && x.All(char.IsLetterOrDigit)).Distinct().Take(10).ToList();
            var labels = new List<string>();
            for (var t = from; t < to; t = t.AddMinutes(bin)) labels.Add(t.ToString("o"));
            if (chart is "sector" or "center")
            {
                if (to - from > TimeSpan.FromHours(PoetAirspace.MaxHours)) return Results.BadRequest(new { error = $"at most {PoetAirspace.MaxHours} hours" });
                if (items.Count == 0) return Results.BadRequest(new { error = chart == "sector" ? "enter a sector" : "enter a center" });
                var load = await PoetTrackHours(from, to, true);
                var vol = PoetAirspace.Volume(chart == "sector", items, from, to, bin, load.Hours);
                return Results.Json(new
                {
                    chart, bin, labels, pendingHours = load.Pending, unrecordedHours = load.Unrecorded,
                    series = vol.Select(kv => new { name = kv.Key, values = kv.Value }),
                }, ctx.JsonOpts);
            }
            bool reveal = LaddService.Reveal(c);
            var days = ctx.PostOps.Days(PostOpsRecorder.KeepDays).Where(x =>
                string.CompareOrdinal(x, from.AddDays(-1).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)) >= 0
                && string.CompareOrdinal(x, to.AddDays(1).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)) <= 0).ToList();
            string? apt = chart is "act" or "filed" ? items.FirstOrDefault() : null;
            if (apt == null && chart is ("act" or "filed")) return Results.BadRequest(new { error = "enter an airport" });
            apt = HeatmapRoutes.Lid(apt);
            var body = await _postOps.Get($"adv|{chart}|{from:o}|{to:o}|{bin}|{apt}|{reveal}", () =>
            {
                var legs = ctx.PostOps.Read(days).Where(f => reveal || !LaddService.IsBlocked(f.Aid, null)).ToList();
                bool In(DateTime? t) => t is { } x && x >= from && x < to;
                if (chart is "act" or "filed")
                {
                    bool act = chart == "act";
                    int n = labels.Count;
                    var arr = new int[n]; var dep = new int[n];
                    foreach (var f in legs)
                    {
                        var on = act ? f.On : f.PlanOn; var off = act ? f.Off : f.PlanOff;
                        if (HeatmapRoutes.Lid(f.Arr) == apt && In(on)) arr[Math.Min(n - 1, (int)((on!.Value - from).TotalMinutes / bin))]++;
                        if (HeatmapRoutes.Lid(f.Dep) == apt && In(off)) dep[Math.Min(n - 1, (int)((off!.Value - from).TotalMinutes / bin))]++;
                    }
                    return (object)new
                    {
                        chart, bin, labels, airport = apt,
                        series = new object[] { new { name = "Arrival Load", values = arr }, new { name = "Departure Load", values = dep } },
                    };
                }
                var top = legs.Where(f => In(f.On))
                    .Where(f => chart == "hold" ? f.Hold : PostOpsReport.Of(f).FixChanged)
                    .GroupBy(f => HeatmapRoutes.Lid(f.Arr) ?? f.Arr)
                    .Select(g => new { airport = g.Key, flights = g.Count() })
                    .OrderByDescending(x => x.flights).ThenBy(x => x.airport).Take(10).ToList();
                return new { chart, top };
            });
            return Results.Json(body ?? new { building = true }, ctx.JsonOpts);
        });

        // POET FCA/FEA Data Viewer (guide pp 15-19, Figures 14-15): the flow areas on file
        // (FcaHistory) in force at some time in from..to, by name (* wildcards, blank = all).
        app.MapGet("/api/tfm/postops/fca", (HttpContext c) =>
        {
            if (ctx.FcaHistory is null) return Results.Json(new { enabled = false }, ctx.JsonOpts);
            var qs = c.Request.Query;
            static DateTime? T(string? v) => DateTime.TryParse(v, CultureInfo.InvariantCulture,
                DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var t) ? DateTime.SpecifyKind(t, DateTimeKind.Utc) : null;
            if (T(qs["from"]) is not { } from || T(qs["to"]) is not { } to || to < from || to - from > TimeSpan.FromDays(31))
                return Results.BadRequest(new { error = "from and to are required, at most 31 days apart" });
            var name = qs["name"].ToString();
            if (name.Length > 64) return Results.BadRequest(new { error = "name too long" });
            var rows = ctx.FcaHistory.Find(name, from, to).Take(500).ToList();
            return Results.Json(new { enabled = true, first = ctx.FcaHistory.FirstDay(), rows }, ctx.JsonOpts);
        });

        // POET Map flown tracks (FlownTracks): the recorded ERAM positions of each listed leg, read
        // from the per-hour index the heatmap's ERAM reduction writes. One closed hour that
        // is recorded but not yet indexed is built per request (none while the box is busy); the rest come back as
        // pendingHours so the page asks again. LADD callsigns get no track unless revealed.
        app.MapPost("/api/tfm/postops/tracks", async (HttpContext c) =>
        {
            List<TrackAsk>? asks;
            try { asks = (await JsonSerializer.DeserializeAsync<TrackReq>(c.Request.Body, TrackReqJson))?.Flights; }
            catch { return Results.BadRequest(new { error = "bad request" }); }
            if (asks == null || asks.Count == 0 || asks.Count > 300) return Results.BadRequest(new { error = "1 to 300 flights" });
            bool reveal = LaddService.Reveal(c);

            var recorded = HeatmapRoutes.EramHours();
            var indexed = FlownTracks.Hours();
            DateTime? oldestRec = recorded.Count > 0 ? recorded.Keys.Min() : null;
            FlownTracks.PruneTo(oldestRec);
            var current = FlownTracks.Floor(DateTime.UtcNow);
            var have = new HashSet<DateTime>(indexed.Where(h => oldestRec == null || h >= oldestRec));
            var span = have.Concat(recorded.Keys.Where(h => h < current)).ToList();
            DateTime? first = span.Count > 0 ? span.Min() : null, last = span.Count > 0 ? span.Max().AddHours(1) : null;

            var windows = asks.Select(a => FlownTracks.Window(a.Off, a.On)).ToList();
            var need = new SortedSet<DateTime>();
            for (int i = 0; i < asks.Count; i++)
                if (windows[i] is { } w)
                    for (var h = FlownTracks.Floor(w.from); h <= w.to; h = h.AddHours(1)) need.Add(h);

            // One hour per request, and none while the box is busy: reducing an ERAM hour is a few
            // hundred MB of JSON, and the page asks again on its own. The overnight preload does the
            // bulk of it.
            int built = 0, pending = 0;
            bool busy = HeatmapRoutes.Busy();
            foreach (var h in need.Reverse())
            {
                if (have.Contains(h) || h >= current || !recorded.TryGetValue(h, out var files)) continue;
                if (built >= 1 || busy) { pending++; continue; }
                await HeatmapRoutes.EnsureFlownHour(h, files);
                built++;
                if (FlownTracks.Has(h)) have.Add(h);
            }

            var hours = new Dictionary<DateTime, Dictionary<string, List<FlownTracks.Seg>>?>();
            var tracks = new List<object>();
            for (int i = 0; i < asks.Count; i++)
            {
                var a = asks[i];
                string state;
                List<int>? pts = null;
                var ts = new List<long>();
                if (windows[i] is not { } w || string.IsNullOrWhiteSpace(a.Aid)) state = "notime";
                else if (!reveal && LaddService.IsBlocked(a.Aid, null)) state = "ladd";
                else if (first == null || w.to < first) state = "before";
                else
                {
                    var pieces = new List<FlownTracks.Seg>();
                    bool waiting = false;
                    for (var h = FlownTracks.Floor(w.from); h <= w.to; h = h.AddHours(1))
                    {
                        if (!have.Contains(h)) { if (recorded.ContainsKey(h) || h >= current) waiting = true; continue; }
                        if (!hours.TryGetValue(h, out var idx)) hours[h] = idx = FlownTracks.Read(h);
                        if (idx != null && idx.TryGetValue(a.Aid.Trim(), out var segs)) pieces.AddRange(segs);
                    }
                    pts = FlownTracks.Stitch(pieces, a.Dep, a.Arr, w.from, w.to, ts);
                    state = pts.Count >= 6 ? (waiting ? "partial" : "ok") : waiting ? "pending" : "none";
                    if (pts.Count < 6) pts = null;
                }
                // t0 and t: when each point was seen (epoch seconds, then seconds after t0), for animation.
                long t0 = pts != null && ts.Count > 0 ? ts[0] : 0;
                tracks.Add(new { i, state, p = pts, t0 = pts != null ? t0 : (long?)null, t = pts != null ? ts.Select(x => (int)(x - t0)).ToList() : null });
            }
            return Results.Json(new
            {
                history = first == null ? null : new { first, last },
                stepSec = FlownTracks.StepSec, pendingHours = pending, tracks,
            }, ctx.JsonOpts);
        });

        // POET Routing Information and filed routes on the Map (guide pp 85-86, 120-121, Figures 91,
        // 128-129). Each leg's filed route and latest amendment (sent with the search results, or
        // looked up in flight history for legs recorded before routes were kept), resolved through
        // NASR to points, fix list, airway list and the centers it passes through. msgs=true adds
        // the SFDPS messages flight history kept for the first leg (Message History tab).
        app.MapPost("/api/tfm/postops/routes", async (HttpContext c) =>
        {
            TrackReq? req;
            try { req = await JsonSerializer.DeserializeAsync<TrackReq>(c.Request.Body, TrackReqJson); }
            catch { return Results.BadRequest(new { error = "bad request" }); }
            var asks = req?.Flights;
            if (asks == null || asks.Count == 0 || asks.Count > 300) return Results.BadRequest(new { error = "1 to 300 flights" });
            bool reveal = LaddService.Reveal(c);
            var nasr = ctx.GetNasr();
            object? One(string? text, string? dep, string? arr)
            {
                if (string.IsNullOrWhiteSpace(text)) return null;
                if (nasr == null) return new { text };
                var (pts, bad) = NasrService.ResolveNamed(text, dep, arr, nasr);
                if (!string.IsNullOrEmpty(arr) && NasrService.LookupAirport(arr, nasr) is { } ap
                    && (pts.Count == 0 || pts[^1].Ident != arr)) pts.Add(ap with { Ident = arr });
                var ll = pts.Select(p => (lat: p.Lat, lon: p.Lon)).ToList();
                var p5 = new List<int>(pts.Count * 2);
                foreach (var p in pts) { p5.Add((int)Math.Round(p.Lat * 1e5)); p5.Add((int)Math.Round(p.Lon * 1e5)); }
                var toks = PostOpsReport.RouteTokens(text);
                return new
                {
                    text,
                    fixes = pts.Select(p => p.Ident).Where(i => i != dep && i != arr).ToList(),
                    airways = toks.Where(t => System.Text.RegularExpressions.Regex.IsMatch(t, @"^[JVQTLMNPABGRHW]\d+$")).Distinct().ToList(),
                    centers = ctx.ArtccBounds?.CentersAlong(ll),
                    nm = ll.Count >= 2 ? (int?)Math.Round(ArtccBounds.PathNm(ll)) : null,
                    unresolved = bad, p = p5,
                };
            }
            var outp = new List<object>();
            object? msgs = null;
            for (int i = 0; i < asks.Count; i++)
            {
                var a = asks[i];
                if (!reveal && LaddService.IsBlocked(a.Aid, null)) { outp.Add(new { i, state = "ladd" }); continue; }
                string? filed = a.Filed, route = a.Route, hist = null;
                JsonElement? rec = null;
                if (string.IsNullOrWhiteSpace(filed) || (req!.Msgs && i == 0))
                    rec = HistoryRecord(ctx, a);
                if (string.IsNullOrWhiteSpace(filed) && rec is { } r)
                {
                    var orig = HStr(r, "originalRoute"); var cur = HStr(r, "route");
                    filed = orig ?? cur;
                    route = cur != null && cur != filed ? cur : null;
                    hist = HStr(r, "lastSeen");
                }
                if (req!.Msgs && i == 0 && rec is { } r2 && r2.TryGetProperty("events", out var ev) && ev.ValueKind == JsonValueKind.Array)
                    msgs = new
                    {
                        cid = HStr(r2, "computerId"), dep = HStr(r2, "origin"), arr = HStr(r2, "destination"),
                        events = ev.EnumerateArray().Select(e => new { time = HStr(e, "time"), source = HStr(e, "source"), center = HStr(e, "center"), summary = HStr(e, "summary") }).ToList(),
                    };
                outp.Add(new
                {
                    i, state = filed == null ? "none" : "ok", fromHistory = hist != null,
                    filed = One(filed, a.Dep, a.Arr), amended = One(route, a.Dep, a.Arr),
                });
            }
            return Results.Json(new { nasr = nasr != null, routes = outp, msgs }, ctx.JsonOpts);
        });

        // Diversion recovery list (Diversions): SFDPS flights filed with DVRSN in the remarks, plus
        // TFMS's diversion indicator wherever it is not NO_DIVERSION. LADD flights are left out.
        app.MapGet("/api/tfm/diversions", (HttpContext c) =>
        {
            bool reveal = LaddService.Reveal(c);
            var nasr = ctx.GetNasr();
            var now = DateTime.UtcNow;
            var recs = new List<Diversions.Rec>();
            foreach (var fl in ctx.Flights.Values)
            {
                if (string.IsNullOrEmpty(fl.Callsign)) continue;
                if (!reveal && LaddService.IsBlocked(fl.Callsign, fl.Registration, fl.ModeSCode)) continue;
                var etd = fl.Origin is { Length: > 0 } o ? ctx.Tfms.EstimatedDeparture(fl.Callsign, o) : null;
                recs.Add(new Diversions.Rec(fl.Callsign, fl.Origin, fl.Destination, fl.AircraftType, fl.FlightStatus,
                    fl.Remarks, Diversions.Iso(fl.ActualDepartureTime), etd, Diversions.Iso(fl.EdctTime),
                    Diversions.Iso(fl.ETA),
                    fl.LastPositionTime != default && (now - fl.LastPositionTime).TotalMinutes < 10, fl.LastSeen));
            }
            var rows = Diversions.Build(recs, apt => AirportOpsRoutes.Lookup(nasr, apt.Trim().ToUpperInvariant())?.Artcc);
            // TFMS's own flag, with the raw values seen, since its vocabulary has not been checked live.
            var values = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
            var diverting = new List<object>();
            foreach (var t in ctx.Tfms.AllFlightRecords())
            {
                var v = t.DiversionIndicator;
                if (string.IsNullOrWhiteSpace(v)) continue;
                values[v] = values.TryGetValue(v, out var n) ? n + 1 : 1;
                if (!DemandChart.IsDiverted(v)) continue;
                if (string.IsNullOrEmpty(t.Callsign)) continue;
                if (!reveal && LaddService.IsBlocked(t.Callsign, null)) continue;
                diverting.Add(new { acid = t.Callsign, dep = t.DepArpt, arr = t.ArrArpt, indicator = v, dvrec = DemandChart.Dvrec(v), etd = t.Etd, eta = t.Eta });
            }
            return Results.Json(new
            {
                ts = now, recovery = rows.Select(r => new
                {
                    acid = r.Acid, divertedTo = r.DivertedTo, type = r.Type, orig = r.Orig, etd = r.Etd, ctd = r.Ctd,
                    dest = r.Dest, ete = r.EteMin, dcenter = r.DCenter, acenter = r.ACenter, state = r.State, atd = r.Atd,
                }),
                diverting, indicatorValues = values,
            }, ctx.JsonOpts);
        });

        // Non-compliance reasons (RT-FSA's Compliance Remarks), kept beside the day files.
        ComplianceReasons? reasons = null;
        try { if (ctx.Ctl is not null) reasons = new ComplianceReasons(ctx.Ctl.Dir); }
        catch (Exception ex) { Console.WriteLine($"[CTL] reasons store unavailable: {ex.Message}"); }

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
                    cs => LaddService.MaskCallsign(cs, null, reveal) ?? cs,
                    k => reasons?.For(k) ?? Array.Empty<ComplianceReasons.Entry>());
                if (_complianceCache.Count > 100) _complianceCache.Clear();
                hit = (now, new
                {
                    enabled = true, ts = now.ToString("o"), days = d, dayCount = days,
                    open = ctx.Ctl.OpenCount, query = new { early, late, apt = q.Apt, dep = q.Dep, dctr = q.Dctr, carrier = q.Carrier },
                    report = r, reasons = ComplianceReasons.Allowed,
                    canRemark = reasons != null,
                });
                _complianceCache[key] = hit;
            }
            return Results.Json(hit.Body, ctx.JsonOpts);
        });

        // Every reason entered for one flight, oldest first (RT-FSA shows the history under the form).
        app.MapGet("/api/tfm/compliance/reason", (HttpContext c) =>
        {
            if (reasons is null) return Results.Json(new { enabled = false }, ctx.JsonOpts);
            var key = (c.Request.Query["key"].ToString() ?? "").Trim();
            return Results.Json(new { enabled = true, key, entries = reasons.For(key) }, ctx.JsonOpts);
        });

        // Enter a non-compliance reason. Reason, comments, facility id and initials are all
        // required, as in RT-FSA; nothing is edited, a new entry is added. Operator only: it writes
        // to disk.
        app.MapPost("/api/tfm/compliance/reason", async (HttpContext c) =>
        {
            if (!LaddService.OperatorView(c)) return LaddService.OperatorOnly();
            if (reasons is null) return Results.Json(new { error = "compliance recorder is off" }, ctx.JsonOpts, statusCode: 503);
            ReasonPost? body = null;
            try { body = await System.Text.Json.JsonSerializer.DeserializeAsync<ReasonPost>(c.Request.Body, ctx.JsonOpts); }
            catch { }
            if (body is null) return Results.Json(new { error = "bad request" }, ctx.JsonOpts, statusCode: 400);
            var (err, entry) = ComplianceReasons.Validate(body.Key, body.Reason, body.Comments, body.Facility, body.Initials, DateTime.UtcNow);
            if (err != null) return Results.Json(new { error = err }, ctx.JsonOpts, statusCode: 400);
            reasons.Save(entry!);
            _complianceCache.Clear();
            return Results.Json(new { ok = true, entry }, ctx.JsonOpts);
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

    sealed class TrackAsk
    {
        public string Aid { get; set; } = "";
        public string? Dep { get; set; }
        public string? Arr { get; set; }
        public DateTime? Off { get; set; }
        public DateTime? On { get; set; }
        public string? Filed { get; set; }
        public string? Route { get; set; }
    }
    sealed class TrackReq
    {
        public List<TrackAsk>? Flights { get; set; }
        public bool Msgs { get; set; }
    }

    /// <summary>A post-ops leg's flight-history record (flight-history/, saved when SFDPS purges
    /// the flight): the day it landed and the next one, same callsign and airports, nearest after ON.</summary>
    static JsonElement? HistoryRecord(ServerContext ctx, TrackAsk a)
    {
        var t = a.On ?? a.Off;
        if (t is not { } at || string.IsNullOrWhiteSpace(a.Aid)) return null;
        var aid = a.Aid.Trim().ToUpperInvariant();
        JsonElement? best = null;
        double bestGap = double.MaxValue;
        foreach (var day in new[] { at.Date, at.Date.AddDays(1) })
        {
            var date = day.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
            if (!File.Exists(Path.Combine(ctx.HistoryDir, date + ".jsonl"))) continue;
            var cand = FlightHistoryIndex.GetOrBuild(ctx.HistoryDir, date)
                .Where(e => string.Equals(e.Callsign, aid, StringComparison.OrdinalIgnoreCase)
                            && (a.Dep == null || HeatmapRoutes.Lid(e.Origin) == HeatmapRoutes.Lid(a.Dep))
                            && (a.Arr == null || HeatmapRoutes.Lid(e.Destination) == HeatmapRoutes.Lid(a.Arr)))
                .Take(20).ToList();
            foreach (var el in FlightHistoryIndex.ReadMatching(ctx.HistoryDir, date, cand, 20))
            {
                if (!el.TryGetProperty("lastSeen", out var ls) || !DateTime.TryParse(ls.GetString(), CultureInfo.InvariantCulture,
                        DateTimeStyles.AdjustToUniversal, out var seen)) continue;
                var gap = (seen - at).TotalHours;
                if (gap < -2 || gap > 30) continue;
                if (Math.Abs(gap) < bestGap) { bestGap = Math.Abs(gap); best = el.Clone(); }
            }
        }
        return best;
    }

    static string? HStr(JsonElement el, string name) =>
        el.TryGetProperty(name, out var p) && p.ValueKind == JsonValueKind.String && p.GetString() is { Length: > 0 } s ? s : null;

    /// <summary>The flown-track hours from..to for an airspace search or volume chart. A closed hour
    /// that is recorded but not indexed (or, when owners are needed, indexed before owners were
    /// kept) is built one per request while the box is not busy, like the Map's tracks; the rest
    /// are counted as pending so the page can say to run it again.</summary>
    private static async Task<(List<Dictionary<string, List<FlownTracks.Seg>>> Hours, int Pending, int Unrecorded)>
        PoetTrackHours(DateTime from, DateTime to, bool needOwners)
    {
        var recorded = HeatmapRoutes.EramHours();
        var any = new HashSet<DateTime>(FlownTracks.Hours());
        var current = FlownTracks.Floor(DateTime.UtcNow);
        var list = new List<Dictionary<string, List<FlownTracks.Seg>>>();
        int pending = 0, unrecorded = 0, built = 0;
        foreach (var h in PoetAirspace.HoursOf(from, to))
        {
            bool usable = FlownTracks.Has(h) || (!needOwners && any.Contains(h));
            if (!usable)
            {
                if (h >= current || !recorded.TryGetValue(h, out var files))
                {
                    if (any.Contains(h)) { if (FlownTracks.Read(h) is { } old) list.Add(old); }   // no owners, nothing to rebuild from
                    else unrecorded++;
                    continue;
                }
                if (built >= 1 || HeatmapRoutes.Busy()) { pending++; continue; }
                await HeatmapRoutes.EnsureFlownHour(h, files);
                built++;
            }
            if (FlownTracks.Read(h) is { } idx) list.Add(idx);
        }
        return (list, pending, unrecorded);
    }
    private static readonly System.Text.Json.JsonSerializerOptions TrackReqJson = new() { PropertyNameCaseInsensitive = true };
}

/// <summary>Body of <c>POST /api/tfm/compliance/reason</c>.</summary>
sealed record ReasonPost(string? Key, string? Reason, string? Comments, string? Facility, string? Initials);
