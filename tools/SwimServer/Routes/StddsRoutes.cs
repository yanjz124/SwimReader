namespace SwimServer;

/// <summary>
/// STDDS side products that are not their own feed page: APDS runway visual range and the
/// ISMC link status. Both describe the FAA's system and the weather, not this deployment, so
/// they are public like the rest of the traffic API.
/// </summary>
static class StddsRoutes
{
    public static void Register(WebApplication app, ServerContext ctx)
    {
        // Every link the FAA has reported, the ones not Normal/Online first, and a compact
        // service → site → ok|down|stale map for directory badges.
        app.MapGet("/api/stdds/status", () => Results.Json(ctx.StddsStatus.ToJson(), ctx.JsonOpts));

        // Every airport with RVR readings, plus the raw values seen (for checking units).
        app.MapGet("/api/rvr", () => Results.Json(ctx.Rvr.Summary(), ctx.JsonOpts));

        app.MapGet("/api/rvr/{airport}", (string airport) =>
        {
            var now = DateTime.UtcNow;
            var rwys = ctx.Rvr.ForAirport(airport, now);
            return Results.Json(new
            {
                airport = airport.ToUpperInvariant(),
                link = ctx.StddsStatus.SiteState("APDS", airport, now),
                runways = rwys.Select(r => ApdsRvr.ToJson(r, now)),
            }, ctx.JsonOpts);
        });
    }
}
