namespace SwimServer;

/// <summary>
/// The tower information display (IDS / ERIDS / NIDS style) at <c>/ids/{apt}</c>: one screen of
/// ATIS, weather, runways in use, traffic management lists and local notices, laid out after
/// photos of fielded tower and TRACON information displays (see docs/fidelity/ids.md). The page
/// reads existing APIs; this file only serves it and picks default satellite airports.
/// </summary>
static class IdsRoutes
{
    /// <summary>Nautical miles within which a towered field is offered as a satellite.</summary>
    public const double SatelliteNm = 30;

    /// <summary>Shelved 2026-12-21 at the owner's request: the page, its API and its static files
    /// answer 404 and nothing links to it, but the code stays. Set false (and restore the home card
    /// and the workstation menu item, see docs/fidelity/ids.md) to bring it back.</summary>
    public static readonly bool Shelved = true;

    /// <summary>While shelved, answers 404 for <c>/ids</c>, <c>/ids/...</c> and <c>/api/ids/...</c>.
    /// Must run before the static file middleware, which would otherwise serve
    /// <c>wwwroot/ids/index.html</c> at <c>/ids/</c>.</summary>
    public static void Shelve(WebApplication app) => app.Use(async (c, next) =>
    {
        if (IsIdsPath(c.Request.Path.Value)) { c.Response.StatusCode = 404; return; }
        await next();
    });

    internal static bool IsIdsPath(string? path)
    {
        var p = path ?? "";
        foreach (var root in new[] { "/ids", "/api/ids" })
            if (p.StartsWith(root, StringComparison.OrdinalIgnoreCase) && (p.Length == root.Length || p[root.Length] == '/'))
                return true;
        return false;
    }

    public static void Register(WebApplication app, ServerContext ctx)
    {
        async Task SendPage(HttpContext c)
        {
            var dir = Path.Combine(ctx.WebRootPath, "ids");
            var html = await File.ReadAllTextAsync(Path.Combine(dir, "index.html"));
            long ver = 0;
            foreach (var f in Directory.EnumerateFiles(dir)
                         .Concat(Directory.EnumerateFiles(Path.Combine(ctx.WebRootPath, "shared")))
                         .Where(f => f.EndsWith(".js") || f.EndsWith(".css")))
                ver = Math.Max(ver, File.GetLastWriteTimeUtc(f).Ticks);
            c.Response.Headers.CacheControl = "no-cache";
            c.Response.ContentType = "text/html";
            await c.Response.WriteAsync(AssetVersion.Stamp(html, ver));
        }

        app.MapGet("/ids", SendPage);
        app.MapGet("/ids/{apt:length(3,4)}", (HttpContext c, string apt) => SendPage(c));

        // The field's time zone (for sunrise/sunset in local time) and default satellite rows:
        // the nearest towered public-use fields. A real display's satellite list is local
        // adaptation, which no feed carries, so this is ours; the page lets the user replace it.
        app.MapGet("/api/ids/{apt}", (string apt, int? max) =>
        {
            var nasr = ctx.GetNasr();
            var me = AirportOpsRoutes.Lookup(nasr, apt.Trim().ToUpperInvariant());
            if (nasr is null || me is null)
                return Results.Json(new { airport = apt.ToUpperInvariant(), found = false, satellites = Array.Empty<object>() }, ctx.JsonOpts);
            var list = Satellites(me, nasr.AirportInfo.Values, Math.Clamp(max ?? 3, 1, 8));
            return Results.Json(new
            {
                airport = me.Lid,
                icao = me.Icao,
                found = true,
                name = me.Name,
                city = me.City,
                artcc = me.Artcc,
                timeZone = AirportTimeZone.For("US", "US-" + me.State, me.Lat, me.Lon),
                satellites = list.Select(x => new { lid = x.A.Lid, icao = x.A.Icao, name = x.A.Name, nm = Math.Round(x.Nm, 1) }),
            }, ctx.JsonOpts);
        });
    }

    /// <summary>The nearest towered (TWR_TYPE_CODE starting ATCT), public-use, operational fields
    /// within <see cref="SatelliteNm"/>, nearest first, excluding the field itself.</summary>
    internal static List<(AirportInfo A, double Nm)> Satellites(AirportInfo me, IEnumerable<AirportInfo> all, int max) =>
        all.Where(a => !string.Equals(a.Lid, me.Lid, StringComparison.OrdinalIgnoreCase))
            .Where(a => a.TwrType.StartsWith("ATCT", StringComparison.OrdinalIgnoreCase))
            .Where(a => a.FacilityUse is "" or "PU")
            .Where(a => a.Status is "" or "O")
            .Select(a => (A: a, Nm: Nm(me.Lat, me.Lon, a.Lat, a.Lon)))
            .Where(x => x.Nm <= SatelliteNm)
            .OrderBy(x => x.Nm)
            .Take(max)
            .ToList();

    static double Nm(double lat1, double lon1, double lat2, double lon2)
    {
        const double R = 3440.065;
        static double Rad(double d) => d * Math.PI / 180;
        var dLat = Rad(lat2 - lat1);
        var dLon = Rad(lon2 - lon1);
        var h = Math.Sin(dLat / 2) * Math.Sin(dLat / 2) + Math.Cos(Rad(lat1)) * Math.Cos(Rad(lat2)) * Math.Sin(dLon / 2) * Math.Sin(dLon / 2);
        return 2 * R * Math.Asin(Math.Min(1, Math.Sqrt(h)));
    }
}
