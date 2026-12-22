namespace SwimServer;

/// <summary>
/// TBFM metering endpoints. The ERAM scope polls <c>/api/tbfm/eram</c> for the STA / DELAY RDBs.
/// <c>/api/tbfm/flight/{callsign}</c>, <c>/centers</c> and <c>/adaptation/{center}</c> expose the
/// rest of the feed; <c>/api/tbfm/debug</c> has raw samples and the element names seen.
///
/// The <c>/tbfm</c> pages are the dashboard over the same state: a directory of metered airports
/// and centers, one airport's arrival metering board, and one center's meter-point board with its
/// adaptation geometry. Projections live in TbfmDashboard.cs.
/// </summary>
static class TbfmRoutes
{
    /// <summary>Oldest SFDPS fix the center map will plot a metered flight from.</summary>
    private const int MaxPosAgeSec = 120;

    public static void Register(WebApplication app, ServerContext ctx)
    {
        app.MapGet("/api/tbfm/eram", () => Results.Json(new
        {
            configured = ctx.Tbfm.Configured,
            flights = ctx.Tbfm.EramSnapshot(),
        }, ctx.JsonOpts));

        // Everything every center's TBFM holds for one callsign (flt / mrp / sch blocks, all times).
        app.MapGet("/api/tbfm/flight/{callsign}", (string callsign) =>
            Results.Json(ctx.Tbfm.FlightDetail(callsign), ctx.JsonOpts));

        // One row per TBFM system: heartbeat, schedule count, adaptation size, acceptance rates.
        app.MapGet("/api/tbfm/centers", () => Results.Json(ctx.Tbfm.CentersSnapshot(), ctx.JsonOpts));

        // A center's adaptation: meter points (type, lat/lon, arc radius/angles), airports, gates.
        app.MapGet("/api/tbfm/adaptation/{center}", (string center) =>
            ctx.Tbfm.Adaptation(center) is { } a ? Results.Json(a, ctx.JsonOpts) : Results.NotFound());

        app.MapGet("/api/tbfm/lag", () => Results.Json(ctx.Tbfm.LagSnapshot(), ctx.JsonOpts));
        app.MapGet("/api/tbfm/debug", () => Results.Json(ctx.Tbfm.DebugSnapshot(), ctx.JsonOpts));

        // ── Dashboard ────────────────────────────────────────────────────────
        app.MapGet("/api/tbfm/stats", () => Results.Json(ctx.Tbfm.Stats(), ctx.JsonOpts));
        app.MapGet("/api/tbfm/airports", () => Results.Json(ctx.Tbfm.AirportsSnapshot(), ctx.JsonOpts));
        app.MapGet("/api/tbfm/airport/{apt}", (string apt) =>
            Results.Json(ctx.Tbfm.AirportBoard(apt), ctx.JsonOpts));
        // Airborne holding, landings and the finals load, detected from SFDPS radar tracks
        // (ArrivalWatch; rules ported from vatflow). Not TBFM data: TBFM schedules a hold, this
        // is what the aircraft were seen to fly. LADD flights never enter the watch.
        app.MapGet("/api/arrivals", () => ctx.Arrivals is { } w
            ? Results.Json(new { watchingSince = w.WatchingSince, fields = w.Summary(DateTime.UtcNow) }, ctx.JsonOpts)
            : Results.NotFound());
        // Registered before /api/arrivals/{apt} so "holding" is never read as an airport.
        app.MapGet("/api/arrivals/holding", () => ctx.Arrivals is { } w
            ? Results.Json(w.HoldingNow(DateTime.UtcNow, cs => LaddService.IsBlocked(cs, null)), ctx.JsonOpts)
            : Results.Json(Array.Empty<object>(), ctx.JsonOpts));
        app.MapGet("/api/arrivals/{apt}", (string apt) => ctx.Arrivals is { } w
            ? Results.Json(w.Snapshot(apt, DateTime.UtcNow), ctx.JsonOpts)
            : Results.NotFound());
        app.MapGet("/api/tbfm/center/{center}", (string center) =>
            ctx.Tbfm.CenterBoard(center) is { } b ? Results.Json(b, ctx.JsonOpts) : Results.NotFound());

        // One center's metered flights WITH a position, for the map's traffic layer.
        //
        // TBFM publishes no position at all (see TbfmTarget), so every target here is a TBFM
        // schedule joined to SFDPS by callsign. The join is done HERE rather than inside
        // CenterBoard because TbfmBridge holds no SFDPS state and TbfmDashboard is documented as
        // read-only over the TBFM state — and because positions move on SFDPS's ~12 s cadence
        // while the board's aggregates barely do, so the page refreshes this on its own timer
        // instead of re-rendering tables, rates and adaptation to move a dot.
        //
        // Deliberately NOT a bulk position dump: it emits only the callsigns this center is
        // metering, which is why it needs no operator gate where /api/enrich/aircraft does. Both
        // sides already drop LADD — CenterTraffic through IsLive, and the SFDPS lookup below via
        // LaddService.IsBlocked — so a blocked aircraft cannot be given a position by combining
        // them, which is the thing that endpoint's gate exists to prevent.
        app.MapGet("/api/tbfm/center/{center}/traffic", (string center) =>
            TrafficResponse(ctx, center, ctx.Tbfm.CenterTraffic(center),
                            notFound: ctx.Tbfm.CenterBoard(center) is null));

        // The airport twin. Same join, same gating, same shape — the only difference is which
        // link each target carries, which TbfmDashboard decides, not this route.
        app.MapGet("/api/tbfm/airport/{apt}/traffic", (string apt) =>
            TrafficResponse(ctx, apt, ctx.Tbfm.AirportTraffic(apt), notFound: false,
                            // The field itself, so the map can mark it and fit around it. TBFM
                            // adaptation names airports but publishes no coordinates for them;
                            // NASR is where a position comes from.
                            field: FieldPoint(ctx, apt)));

        // ── Departure release (IDST-style; TbfmDepartures) ───────────────────────
        // TBFM's scheduled departure times for flights leaving one field. The actual departure
        // comes from TFMS (runway departure time) when TBFM has not said DEPARTED with a time.
        app.MapGet("/api/tbfm/airport/{apt}/departures", (HttpContext c, string apt) =>
        {
            var q = c.Request.Query;
            static double D(string? s, double d) => double.TryParse(s, System.Globalization.NumberStyles.Float,
                System.Globalization.CultureInfo.InvariantCulture, out var v) && v >= 0 && v <= 60 ? v : d;
            static int I(string? s, int d, int max) => int.TryParse(s, out var v) && v > 0 && v <= max ? v : d;
            int ahead = I(q["ahead"], 90, 360), back = I(q["back"], 60, 360);
            double early = D(q["early"], TbfmDepartures.DefaultEarlyMin), late = D(q["late"], TbfmDepartures.DefaultLateMin);
            DateTime? Atd(string acid, string field)
            {
                if (ctx.Tfms.FindByCallsign(acid, field) is not { } t || t.DepArpt is null) return null;
                var d = t.DepArpt.ToUpperInvariant();
                if (d.Length == 4 && d[0] == 'K') d = d[1..];
                return d == field ? t.RunwayDeparture : null;
            }
            var now = DateTime.UtcNow;
            var board = TbfmDepartures.Build(ctx.Tbfm.DeparturesFrom(apt, Atd), now, ahead, back, early, late);
            static object F(TbfmDepartures.Flight f) => new
            {
                acid = f.Acid, dest = f.Dest, type = f.Type, etd = f.Etd, sdt = f.Sdt,
                csp = f.Csp, cspSta = f.CspSta, center = f.Center, fps = f.Fps, atd = f.Atd,
            };
            return Results.Json(new
            {
                airport = apt.ToUpperInvariant(), ts = now, ahead, back, early, late,
                unscheduled = board.Unscheduled.Select(F),
                scheduled = board.Scheduled.Select(f => new { flight = F(f), status = "SCHD" }),
                departed = board.Departed.Select(d => new { flight = F(d.F), offMin = d.OffMin, conformance = d.Conformance }),
                conformance = new
                {
                    @in = board.Departed.Count(d => d.Conformance == "in"),
                    early = board.Departed.Count(d => d.Conformance == "early"),
                    late = board.Departed.Count(d => d.Conformance == "late"),
                    none = board.Departed.Count(d => d.Conformance == "none"),
                },
            }, ctx.JsonOpts);
        });

        // ── Metering report (recorded outcomes, see FlowOutcomeRecorder) ─────────
        // Reads finished day files, so the answer for a window barely moves; cached 5 min, which
        // keeps a 30-day request (~90 MB of JSON lines) from being re-parsed on every refresh.
        app.MapGet("/api/tbfm/report", (HttpContext c) =>
        {
            if (ctx.Flow is null) return Results.Json(new { enabled = false }, ctx.JsonOpts);
            int days = Days(c);
            var body = Cached($"dir|{days}", () =>
            {
                var d = ctx.Flow.Days(days);
                return FlowReport.Summary(ctx.Flow.Read(d), days, d.ToArray());
            });
            return Results.Json(body, ctx.JsonOpts);
        });
        app.MapGet("/api/tbfm/report/{apt}", (HttpContext c, string apt) =>
        {
            if (ctx.Flow is null) return Results.Json(new { enabled = false }, ctx.JsonOpts);
            apt = (apt ?? "").Trim().ToUpperInvariant();
            if (apt.Length == 4 && apt[0] == 'K') apt = apt[1..];   // TBFM keys airports by FAA LID
            if (apt.Length is < 2 or > 4 || !apt.All(char.IsLetterOrDigit)) return Results.BadRequest();
            int days = Days(c);
            bool reveal = LaddService.Reveal(c);
            var body = Cached($"apt|{apt}|{days}|{reveal}", () =>
            {
                var d = ctx.Flow.Days(days);
                var tzName = AirportTimeZone.For(ctx.FindAirport?.Invoke(apt));
                TimeZoneInfo? tz = null;
                if (tzName != null) { try { tz = TimeZoneInfo.FindSystemTimeZoneById(tzName); } catch { tzName = null; } }
                return FlowReport.Airport(apt, ctx.Flow.Read(d), d.ToArray(), tz, tzName,
                    cs => LaddService.MaskCallsign(cs, null, reveal) ?? cs);
            });
            return Results.Json(body, ctx.JsonOpts);
        });

        // ── Prediction accuracy (PredictionReport, over the same recorded outcomes) ──
        // The Delegate cast matters: a lambda taking only HttpContext binds as a RequestDelegate, which
        // drops the returned IResult and sends an empty 200.
        app.MapGet("/api/tbfm/accuracy", (Delegate)((HttpContext c) => Accuracy(c, null)));
        app.MapGet("/api/tbfm/accuracy/{apt}", (HttpContext c, string apt) => Accuracy(c, apt));
        async Task<IResult> Accuracy(HttpContext c, string? apt)
        {
            if (ctx.Flow is null) return Results.Json(new { enabled = false }, ctx.JsonOpts);
            if (apt != null)
            {
                apt = apt.Trim().ToUpperInvariant();
                if (apt.Length == 4 && apt[0] == 'K') apt = apt[1..];
                if (apt.Length is < 2 or > 4 || !apt.All(char.IsLetterOrDigit)) return Results.BadRequest();
            }
            int days = Math.Min(Days(c), PredictionReport.MaxDays);
            bool reveal = LaddService.Reveal(c);
            var body = await _accuracy.Get($"{apt}|{days}|{reveal}", () =>
            {
                var d = ctx.Flow.Days(days);
                var tzName = apt == null ? null : AirportTimeZone.For(ctx.FindAirport?.Invoke(apt));
                TimeZoneInfo? tz = null;
                if (tzName != null) { try { tz = TimeZoneInfo.FindSystemTimeZoneById(tzName); } catch { tzName = null; } }
                return PredictionReport.Build(apt, ctx.Flow.Read(d), d.ToArray(), tz, tzName,
                    cs => LaddService.MaskCallsign(cs, null, reveal) ?? cs);
            });
            return Results.Json(body ?? new { building = true }, ctx.JsonOpts);
        }

        // The TGUI's Traffic Count history and Delay Reporting (TI 6480.10G 2.3.15, 2.3.40,
        // 2.3.63): one airport's recorded metered flights for the last `hours` (1-48, default 24)
        // or one UTC `date`, plus the days on file. Cached a minute, since it re-reads day files.
        app.MapGet("/api/tbfm/history/{apt}", (HttpContext c, string apt) =>
        {
            if (ctx.Flow is null) return Results.Json(new { enabled = false }, ctx.JsonOpts);
            apt = (apt ?? "").Trim().ToUpperInvariant();
            if (apt.Length == 4 && apt[0] == 'K') apt = apt[1..];
            if (apt.Length is < 2 or > 4 || !apt.All(char.IsLetterOrDigit)) return Results.BadRequest();
            var now = DateTime.UtcNow;
            DateTime from, to;
            var date = c.Request.Query["date"].ToString();
            if (date.Length > 0)
            {
                if (!DateTime.TryParseExact(date, "yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture,
                        System.Globalization.DateTimeStyles.AdjustToUniversal | System.Globalization.DateTimeStyles.AssumeUniversal, out var d))
                    return Results.BadRequest();
                from = d.Date; to = from.AddDays(1);
            }
            else
            {
                int hours = int.TryParse(c.Request.Query["hours"], out var h) ? Math.Clamp(h, 1, 48) : 24;
                to = now.AddHours(3); from = now.AddHours(-hours);
            }
            bool reveal = LaddService.Reveal(c);
            var key = $"hist|{apt}|{date}|{c.Request.Query["hours"]}|{reveal}";
            if (_histCache.TryGetValue(key, out var hit) && now - hit.At < TimeSpan.FromSeconds(60))
                return Results.Json(hit.Body, ctx.JsonOpts);
            var body = (object)new
            {
                apt, from, to, ts = now,
                days = ctx.Flow.Days(31),
                flights = TguiHistory.Rows(ctx.Flow.Read(TguiHistory.DayFiles(from, to)), ctx.Flow.OpenSnapshot(),
                    apt, from, to, cs => LaddService.MaskCallsign(cs, null, reveal) ?? cs),
            };
            if (_histCache.Count > 100) _histCache.Clear();
            _histCache[key] = (now, body);
            return Results.Json(body, ctx.JsonOpts);
        });

        app.MapGet("/tbfm/report", async (HttpContext c) => await Page(c, ctx, "report.html"));
        app.MapGet("/tbfm/accuracy", async (HttpContext c) => await Page(c, ctx, "accuracy.html"));
        app.MapGet("/tbfm", async (HttpContext c) => await Page(c, ctx, "directory.html"));
        // Literal before parameter, so "center" can't be taken for an airport id.
        app.MapGet("/tbfm/center/{center:regex(^[A-Za-z0-9]+$)}", async (HttpContext c, string center) =>
            await Page(c, ctx, "center.html"));
        // The TSD moved to /tfm/tsd, beside sector load (NasRoutes). Old links still land there.
        // Literal "tsd" before {apt}, so it isn't taken for an airport id.
        app.MapGet("/tbfm/tsd", (HttpContext c) =>
            Results.Redirect("/tfm/tsd" + c.Request.QueryString, permanent: true));
        app.MapGet("/tbfm/{apt:regex(^[A-Za-z0-9]+$)}/tsd", (HttpContext c, string apt) =>
            Results.Redirect("/tfm/tsd/" + Uri.EscapeDataString(apt.ToUpperInvariant()) + c.Request.QueryString, permanent: true));
        // TGUI-style timeline ("the ladder") for one airport, over the same /api/tbfm/airport data.
        app.MapGet("/tbfm/{apt:regex(^[A-Za-z0-9]+$)}/report", async (HttpContext c, string apt) =>
            await Page(c, ctx, "report.html"));
        app.MapGet("/tbfm/{apt:regex(^[A-Za-z0-9]+$)}/accuracy", async (HttpContext c, string apt) =>
            await Page(c, ctx, "accuracy.html"));
        app.MapGet("/tbfm/{apt:regex(^[A-Za-z0-9]+$)}/idst", async (HttpContext c, string apt) =>
            await Page(c, ctx, "idst.html"));
        app.MapGet("/tbfm/{apt:regex(^[A-Za-z0-9]+$)}/tgui", async (HttpContext c, string apt) =>
            await Page(c, ctx, "tgui.html"));
        app.MapGet("/tbfm/{apt:regex(^[A-Za-z0-9]+$)}", async (HttpContext c, string apt) =>
            await Page(c, ctx, "airport.html"));
    }

    private static int Days(HttpContext c) =>
        int.TryParse(c.Request.Query["days"], out var d) ? Math.Clamp(d, 1, 90) : 7;

    private static readonly System.Collections.Concurrent.ConcurrentDictionary<string, (DateTime At, object Body)> _reportCache = new();

    private static readonly System.Collections.Concurrent.ConcurrentDictionary<string, (DateTime At, object Body)> _histCache = new();

    private static readonly SlowReports _accuracy = new(fresh: TimeSpan.FromMinutes(15), patience: TimeSpan.FromSeconds(20));

    private static object Cached(string key, Func<object> build)
    {
        var now = DateTime.UtcNow;
        if (_reportCache.TryGetValue(key, out var hit) && now - hit.At < TimeSpan.FromMinutes(5)) return hit.Body;
        var body = build();
        if (_reportCache.Count > 200) _reportCache.Clear();
        _reportCache[key] = (now, body);
        return body;
    }

    /// <summary>
    /// TBFM schedules joined to SFDPS positions, for a map's traffic layer.
    ///
    /// <para>TBFM publishes no position at all (see TbfmTarget), so every target here is a TBFM
    /// schedule joined to SFDPS by callsign. The join happens in the route rather than inside the
    /// dashboard because TbfmBridge holds no SFDPS state and TbfmDashboard is documented as
    /// read-only over the TBFM state.</para>
    ///
    /// <para>Deliberately NOT a bulk position dump: it emits only the callsigns being metered,
    /// which is why it needs no operator gate where <c>/api/enrich/aircraft</c> does. Both sides
    /// already drop LADD — the TBFM side through <c>IsLive</c>, the SFDPS side through
    /// <c>LaddService.IsBlocked</c> below — so the two cannot be combined to locate a blocked
    /// aircraft, which is the thing that endpoint's gate exists to prevent.</para>
    ///
    /// <para>One implementation for the center map and the airport map on purpose. They differ
    /// only in which link each target carries, and that is decided upstream in TbfmDashboard;
    /// two copies of the join is how the SimBrief URL builders drifted.</para>
    /// </summary>
    /// <summary>The field's position from NASR, or null if NASR hasn't loaded or doesn't know it
    /// (TBFM meters some foreign airports — EDDM, EGLL — which NASR has no record of).</summary>
    private static object? FieldPoint(ServerContext ctx, string apt)
    {
        var nasr = ctx.GetNasr();
        if (nasr is null) return null;
        var p = ctx.LookupAirport(apt, nasr);
        return p is null ? null : new { ident = p.Ident, lat = p.Lat, lon = p.Lon };
    }

    private static IResult TrafficResponse(ServerContext ctx, string id,
                                           List<TbfmBridge.TbfmTarget> targets, bool notFound,
                                           object? field = null)
    {
        if (targets.Count == 0 && notFound) return Results.NotFound();
        var now = DateTime.UtcNow;

        // One pass over SFDPS, keeping the current leg per callsign. CurrentLegFirst is the shared
        // rule (TrackRoutes) — a just-landed earlier leg lingers in memory with a stale position,
        // and picking it would park the target at the wrong airport.
        var want = targets.Select(t => t.Aid).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var byCs = new Dictionary<string, List<FlightState>>(StringComparer.OrdinalIgnoreCase);
        foreach (var f in ctx.Flights.Values)
        {
            if (string.IsNullOrEmpty(f.Callsign) || !want.Contains(f.Callsign)) continue;
            if (LaddService.IsBlocked(f.Callsign, f.Registration)) continue;
            if (!byCs.TryGetValue(f.Callsign, out var l)) byCs[f.Callsign] = l = new();
            l.Add(f);
        }

        var pos = new Dictionary<string, FlightState>(StringComparer.OrdinalIgnoreCase);
        int stale = 0;
        foreach (var (cs, l) in byCs)
        {
            var best = TrackRoutes.CurrentLegFirst(l)
                                  .FirstOrDefault(f => f.Latitude.HasValue && f.Longitude.HasValue);
            if (best == null) continue;
            // A position too old to plot is worse than no position: SFDPS keeps a flight for 60
            // minutes after its last update, and the first live run drew SKW3759 from a
            // 55-minute-old fix, several hundred miles from where that aircraft actually was, on a
            // map whose whole subject is proximity to a meter fix. The median age here is 6 s and
            // p90 is 9 s, so 120 s is many missed scans and still well short of a ghost. Counted
            // separately from the oceanic case: the two look identical on the map and have
            // nothing to do with each other.
            if ((now - best.LastSeen).TotalSeconds > MaxPosAgeSec) { stale++; continue; }
            pos[cs] = best;
        }

        var rows = new List<object>(targets.Count);
        int located = 0;
        foreach (var t in targets)
        {
            pos.TryGetValue(t.Aid, out var f);
            if (f != null) located++;
            rows.Add(new
            {
                aid = t.Aid, apt = t.Apt, dep = t.Dep, type = t.Type, status = t.Status,
                ctr = t.Ctr, point = t.Point, pointType = t.PointType,
                sta = t.Sta, eta = t.Eta, delayMin = t.DelayMin,
                pointLat = t.PointLat, pointLon = t.PointLon,
                holdCtr = t.HoldCtr, holdPoint = t.HoldPoint, holdMin = t.HoldMin,
                rwy = t.Rwy, staRwy = t.StaRwy,
                centers = t.Centers, frozen = t.Frozen, suspended = t.Suspended, seq = t.Seq,
                // SFDPS half. Null throughout for an oceanic inbound TBFM is already metering.
                lat = f?.Latitude, lon = f?.Longitude,
                alt = f?.ReportedAltitude, gs = f?.GroundSpeed,
                vx = f?.TrackVelocityX, vy = f?.TrackVelocityY,
                ctrl = f?.ControllingFacility, sector = f?.ControllingSector,
                posAgeSec = f is null ? (int?)null : (int)(now - f.LastSeen).TotalSeconds,
            });
        }
        return Results.Json(new
        {
            id = id.ToUpperInvariant(), ts = now,
            scheduled = targets.Count, located,
            // The page says both of these out loud: an oceanic inbound has no position at all,
            // which is not the same thing as one whose position went stale.
            unlocated = targets.Count - located - stale,
            stale,
            field,
            flights = rows,
        }, ctx.JsonOpts);
    }

    /// <summary>
    /// Serves a TBFM page with its local script/style tags stamped by <see cref="AssetVersion"/>,
    /// so the <c>?v=</c> is the newest mtime of this folder's and <c>/shared</c>'s assets. These
    /// pages used to go out through SendFileAsync with hand-kept numbers, which is how a returning
    /// browser keeps running last week's JS after a fix ships.
    /// </summary>
    private static async Task Page(HttpContext c, ServerContext ctx, string file)
    {
        var dir = Path.Combine(ctx.WebRootPath, "tbfm");
        var html = await File.ReadAllTextAsync(Path.Combine(dir, file));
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
}
