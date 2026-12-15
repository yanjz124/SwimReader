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

        app.MapGet("/api/tbfm/debug", () => Results.Json(ctx.Tbfm.DebugSnapshot(), ctx.JsonOpts));

        // ── Dashboard ────────────────────────────────────────────────────────
        app.MapGet("/api/tbfm/stats", () => Results.Json(ctx.Tbfm.Stats(), ctx.JsonOpts));
        app.MapGet("/api/tbfm/airports", () => Results.Json(ctx.Tbfm.AirportsSnapshot(), ctx.JsonOpts));
        app.MapGet("/api/tbfm/airport/{apt}", (string apt) =>
            Results.Json(ctx.Tbfm.AirportBoard(apt), ctx.JsonOpts));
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

        app.MapGet("/tbfm", async (HttpContext c) => await Page(c, ctx, "directory.html"));
        // Literal before parameter, so "center" can't be taken for an airport id.
        app.MapGet("/tbfm/center/{center:regex(^[A-Za-z0-9]+$)}", async (HttpContext c, string center) =>
            await Page(c, ctx, "center.html"));
        // The TSD: the NAS map in its fixed delay-colored mode (nas.js reads the path), nationally
        // or for one airport's arrivals. Literal "tsd" before {apt}, so it isn't an airport id.
        app.MapGet("/tbfm/tsd", (HttpContext c) => NasPage(c, ctx));
        app.MapGet("/tbfm/{apt:regex(^[A-Za-z0-9]+$)}/tsd", (HttpContext c) => NasPage(c, ctx));
        // TGUI-style timeline ("the ladder") for one airport, over the same /api/tbfm/airport data.
        app.MapGet("/tbfm/{apt:regex(^[A-Za-z0-9]+$)}/tgui", async (HttpContext c, string apt) =>
            await Page(c, ctx, "tgui.html"));
        app.MapGet("/tbfm/{apt:regex(^[A-Za-z0-9]+$)}", async (HttpContext c, string apt) =>
            await Page(c, ctx, "airport.html"));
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
                centers = t.Centers, frozen = t.Frozen, suspended = t.Suspended,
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
    /// <summary>
    /// The NAS map's page, served at a TBFM path for the TSD. Versioned over nas/ and shared/,
    /// since the page pulls its airport strip from shared/.
    /// </summary>
    private static async Task NasPage(HttpContext c, ServerContext ctx)
    {
        var dir = Path.Combine(ctx.WebRootPath, "nas");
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
