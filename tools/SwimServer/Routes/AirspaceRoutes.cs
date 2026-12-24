namespace SwimServer;

static class AirspaceRoutes
{
    public static void Register(WebApplication app, ServerContext ctx)
    {
        app.MapGet("/api/airspace", () =>
        {
            var all = ctx.Airspace.GetAll();
            return Results.Json(new
            {
                facilities = all.Select(m => new
                {
                    facility = m.Facility,
                    updatedAt = m.UpdatedAt,
                    source = m.Source,
                    positionCount = m.Positions.Length,
                    ageMinutes = Math.Round((DateTime.UtcNow - m.UpdatedAt).TotalMinutes, 1),
                }),
            }, ctx.JsonOpts);
        });

        // Special use airspace for the TSD Map Overlays (see TsdOverlays). From the FAA's ADDS
        // Special_Use_Airspace layer, kept on disk for a day; a failed refresh keeps the old copy.
        // Registered before "/api/airspace/{facility}" so "sua" is not taken for a facility.
        app.MapGet("/api/airspace/sua", async () =>
        {
            var list = await Sua(ctx);
            if (list is null) return Results.Json(new { ok = false, areas = Array.Empty<object>() }, ctx.JsonOpts, statusCode: 502);
            return Results.Json(new
            {
                ok = true, fetchedAt = _suaAt,
                areas = list.Select(a => new { name = a.Name, type = a.Type, lo = a.Lower, hi = a.Upper, times = a.Times, ring = a.Ring }),
            }, ctx.JsonOpts);
        });

        // Live special activity airspace status (SFDPS AIXM). `areas` names the matching areas of
        // /api/airspace/sua, so a page can put the status on a shape; empty when no name matches.
        app.MapGet("/api/airspace/sua-status", async () =>
        {
            var byKey = (await Sua(ctx) ?? new()).Select(a => a.Name).Distinct().ToLookup(SaaStatus.Key);
            var now = DateTime.UtcNow;
            return Results.Json(new
            {
                ts = now, messages = ctx.Airspace.Saa.Messages,
                saas = ctx.Airspace.Saa.All(now).Select(e =>
                {
                    // The altitudes of the period under way or next, when the schedule has its own.
                    var ahead = e.Ahead(now);
                    var next = ahead.FirstOrDefault();
                    return new
                    {
                        name = e.Name, facility = e.Facility, status = e.Status, state = e.State,
                        lo = next?.LowFt ?? e.LowFt, hi = next?.HighFt ?? e.HighFt, since = e.Since, seen = e.Seen,
                        schedule = ahead.Select(s => new { type = s.Type, from = s.From, to = s.To, lo = s.LowFt, hi = s.HighFt }),
                        areas = byKey[SaaStatus.Key(e.Name)],
                    };
                }),
            }, ctx.JsonOpts);
        });

        // ERAM Fixed Airspace Volumes from vNAS. Registered BEFORE "/api/airspace/{facility}" so
        // the literal "favs" can't be taken for a facility id (same rule as /asdex/ws/{airport}).
        app.MapGet("/api/airspace/favs", () => Results.Json(ctx.EramAirspace.Status(), ctx.JsonOpts));

        // Whole-center lateral boundaries, one Polygon per ARTCC (properties.id), ~32 KB. Served
        // verbatim from vNAS's own ArtccBoundaries.geojson. There is deliberately no altitude
        // filter: unlike a FAV, an ARTCC boundary has no high/low variants to choose between.
        // Registered before "/api/airspace/{facility}" for the same reason "favs" is.
        app.MapGet("/api/airspace/artcc-boundaries", () =>
            ctx.EramAirspace.ArtccBoundaries() is { } geo
                ? Results.Content(geo, "application/geo+json")
                : Results.NotFound(new { error = "ARTCC boundaries not fetched yet" }));

        // GeoJSON for one ARTCC. ?lowFt=&highFt= keeps only the modules overlapping that band —
        // which is the whole point of FAVs over the KML: a sector's shape changes with altitude.
        app.MapGet("/api/airspace/favs/{artcc}", (string artcc, int? lowFt, int? highFt,
                                                  string? sector, bool? sentinel) =>
            ctx.EramAirspace.GeoJson(artcc.Trim().ToUpperInvariant(), lowFt, highFt, sector,
                                     sentinel ?? false) is { } g
                ? Results.Json(g, ctx.JsonOpts)
                : Results.NotFound(new { error = $"no FAV data held for {artcc.ToUpperInvariant()}" }));

        app.MapGet("/api/airspace/{facility}", (string facility) =>
        {
            var map = ctx.Airspace.Get(facility);
            if (map is null)
                return Results.Json(new { facility = facility.ToUpperInvariant(), positions = Array.Empty<object>(), sectorToGroup = new Dictionary<string, string>() }, ctx.JsonOpts);
            return Results.Json(map, ctx.JsonOpts);
        });

        // Combines and splits, newest first. Kept 48 hours. Moves are complete per change, so a client
        // rebuilds the split at an earlier time by undoing the later ones from the current map.
        app.MapGet("/api/airspace/{facility}/changes", (string facility, double? hours) =>
        {
            var h = hours is > 0 and <= 48 ? hours.Value : 24;
            return Results.Json(new
            {
                facility = facility.Trim().ToUpperInvariant(),
                hours = h,
                changes = ctx.Airspace.History.Get(facility, TimeSpan.FromHours(h), DateTime.UtcNow),
            }, ctx.JsonOpts);
        });

        app.MapGet("/api/debug/aixm", () => Results.Json(ctx.Airspace.DebugInfo(), ctx.JsonOpts));

        app.MapGet("/api/debug/aixm/sample", (string? kind) =>
        {
            var xml = kind == "saa" ? ctx.Airspace.Saa.SampleXml : ctx.Airspace.GetSampleXml();
            if (xml is null) return Results.NotFound(new { error = "no AIXM sample captured yet" });
            return Results.Content(xml, "application/xml");
        });
    }

    const string SuaUrl = "https://services6.arcgis.com/ssFJjBXIUyZDrSYZ/arcgis/rest/services/Special_Use_Airspace/FeatureServer/0/query"
        + "?where=1%3D1&outFields=NAME,TYPE_CODE,LOWER_VAL,LOWER_UOM,LOWER_CODE,UPPER_VAL,UPPER_UOM,UPPER_CODE,TIMESOFUSE,COUNTRY"
        + "&geometryPrecision=4&maxAllowableOffset=0.002&outSR=4326&f=geojson";
    static readonly SemaphoreSlim SuaGate = new(1, 1);
    static List<TsdOverlays.SuaArea>? _sua;
    static DateTime _suaAt, _suaNextTry;

    static async Task<List<TsdOverlays.SuaArea>?> Sua(ServerContext ctx)
    {
        if (_sua is not null && DateTime.UtcNow < _suaNextTry) return _sua;
        await SuaGate.WaitAsync();
        try
        {
            if (_sua is not null && DateTime.UtcNow < _suaNextTry) return _sua;
            var dir = Path.Combine(Directory.GetCurrentDirectory(), "airspace-cache");
            var file = Path.Combine(dir, "sua.geojson");
            if (_sua is null && File.Exists(file) && DateTime.UtcNow - File.GetLastWriteTimeUtc(file) < TimeSpan.FromDays(1))
            {
                try
                {
                    _sua = TsdOverlays.ParseSua(await File.ReadAllTextAsync(file));
                    _suaAt = File.GetLastWriteTimeUtc(file);
                    _suaNextTry = _suaAt + TimeSpan.FromDays(1);
                    return _sua;
                }
                catch (Exception) { /* a damaged cache is refetched below */ }
            }
            try
            {
                using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(60));
                var text = await ctx.NexradHttp.GetStringAsync(SuaUrl, cts.Token);
                var parsed = TsdOverlays.ParseSua(text);
                if (parsed.Count > 0)
                {
                    Directory.CreateDirectory(dir);
                    await File.WriteAllTextAsync(file, text);
                    _sua = parsed;
                    _suaAt = DateTime.UtcNow;
                    _suaNextTry = _suaAt + TimeSpan.FromDays(1);
                    return _sua;
                }
            }
            catch (Exception ex) { Console.WriteLine($"[SUA] fetch failed: {ex.Message}"); }
            // Keep whatever we had (or a stale disk copy) and try again in ten minutes.
            if (_sua is null && File.Exists(file))
            {
                try { _sua = TsdOverlays.ParseSua(await File.ReadAllTextAsync(file)); _suaAt = File.GetLastWriteTimeUtc(file); }
                catch (Exception) { _sua = null; }
            }
            _suaNextTry = DateTime.UtcNow + TimeSpan.FromMinutes(10);
            return _sua;
        }
        finally { SuaGate.Release(); }
    }
}
