namespace SwimServer;

/// <summary>
/// TSD route data: ATCSCC reroute advisories, the National Playbook, coded departure routes,
/// preferred routes (all public fly.faa.gov data, see <see cref="FaaRouteService"/>), plus
/// TFMS restrictions placed on the map.
/// </summary>
static class RerouteRoutes
{
    public static void Register(WebApplication app, ServerContext ctx, FaaRouteService svc)
    {
        app.MapGet("/api/tfm/reroutes", (HttpContext c) =>
        {
            bool all = c.Request.Query["all"] == "1";
            return Results.Json(svc.GetReroutes(all, ctx.Flights.Values), ctx.JsonOpts);
        });

        app.MapGet("/api/tfm/playbook", () => Results.Json(svc.GetPlaybookMenu(), ctx.JsonOpts));

        app.MapGet("/api/tfm/playbook/{key}", async (string key, CancellationToken ct) =>
        {
            var play = await svc.GetPlayAsync(key, ct);
            return play == null ? Results.NotFound() : Results.Json(play, ctx.JsonOpts);
        });

        app.MapGet("/api/tfm/cdr", (HttpContext c) =>
            Results.Json(svc.SearchCdrs(c.Request.Query["orig"], c.Request.Query["dest"],
                c.Request.Query["q"], Limit(c, 200)), ctx.JsonOpts));

        app.MapGet("/api/tfm/prefroutes", (HttpContext c) =>
            Results.Json(svc.SearchPrefRoutes(c.Request.Query["orig"], c.Request.Query["dest"],
                Limit(c, 200)), ctx.JsonOpts));

        app.MapGet("/api/tfm/route-resolve", (HttpContext c) =>
        {
            string route = c.Request.Query["route"].ToString();
            if (string.IsNullOrWhiteSpace(route)) return Results.BadRequest(new { error = "route required" });
            if (route.Length > 2000) return Results.BadRequest(new { error = "route too long" });
            return Results.Json(svc.ResolveDetailed(route, c.Request.Query["orig"], c.Request.Query["dest"]), ctx.JsonOpts);
        });

        // TFMS restrictions with a position: the element is one or more NAS points joined by '/'
        // ("ARD", "ACORI/ZPLEN"). Elements that are not points (airports, "A/F", centers) are
        // placed by the first part NASR can find; ones it cannot place are counted, not drawn.
        app.MapGet("/api/tfm/restrictions-geo", () =>
        {
            var nasr = ctx.GetNasr();
            var now = DateTime.UtcNow;
            var placed = new List<object>();
            int unplaced = 0;
            foreach (var r in ctx.Tfms.ActiveRestrictions())
            {
                var pts = new List<object>();
                if (nasr != null && !string.IsNullOrWhiteSpace(r.Element))
                {
                    foreach (var part in r.Element.Split('/', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
                    {
                        if (part.Length < 2 || part.Length > 5) continue;
                        var p = NasrService.LookupPoint(part, null, nasr);
                        if (p != null) pts.Add(new object[] { Math.Round(p.Lat, 5), Math.Round(p.Lon, 5), part });
                    }
                }
                if (pts.Count == 0) { unplaced++; continue; }
                placed.Add(new
                {
                    id = r.Id, facility = r.Facility, element = r.Element, airports = r.Airports,
                    type = r.Type, category = r.Category, value = r.Value, reason = r.Reason,
                    providing = r.Providing, requesting = r.Requesting,
                    start = r.Start, stop = r.Stop, pts,
                });
            }
            return Results.Json(new { ts = now, restrictions = placed, unplaced }, ctx.JsonOpts);
        });
    }

    static int Limit(HttpContext c, int max) =>
        int.TryParse(c.Request.Query["limit"], out var n) ? Math.Clamp(n, 1, max) : 50;
}
