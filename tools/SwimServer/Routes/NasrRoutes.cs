namespace SwimServer;

/// <summary>
/// NASR data endpoints under /api/nasr/* and the route resolver at /api/route/{gufi}.
///
/// All endpoints return 503 when NASR data hasn't finished loading yet (it loads
/// asynchronously on startup) — caller is expected to retry. The /api/nasr/status
/// endpoint reports load progress.
/// </summary>
static class NasrRoutes
{
    public static void Register(WebApplication app, ServerContext ctx)
    {
        // REST API for resolved route waypoints
        app.MapGet("/api/route/{*gufi}", (string gufi) =>
        {
            var nasr = ctx.GetNasr();
            if (nasr is null)
                return Results.Json(new { waypoints = Array.Empty<double[]>(), debug = "NASR not loaded" }, ctx.JsonOpts);
            if (!ctx.Flights.TryGetValue(gufi, out var f))
                return Results.Json(new { waypoints = Array.Empty<double[]>(), debug = "Flight not found" }, ctx.JsonOpts);
            if (string.IsNullOrEmpty(f.Route))
                return Results.Json(new { waypoints = Array.Empty<double[]>(), debug = "No route string" }, ctx.JsonOpts);

            var key = $"{f.Origin}:{f.Destination}:{f.Route}";
            var wps = ctx.RouteCache.GetOrAdd(key, _ => ctx.ResolveRoute(f.Route, f.Origin, f.Destination, nasr));
            return Results.Json(new { waypoints = wps, route = f.Route, origin = f.Origin, destination = f.Destination }, ctx.JsonOpts);
        });

        // REST API for NASR data status
        app.MapGet("/api/nasr/status", () =>
        {
            var nasr = ctx.GetNasr();
            return Results.Json(new
            {
                loaded = nasr is not null,
                effectiveDate = nasr?.EffectiveDate,
                navaids = nasr?.Navaids.Count ?? 0,
                fixes = nasr?.Fixes.Count ?? 0,
                airports = nasr?.Airports.Count ?? 0,
                airways = nasr?.Airways.Count ?? 0,
                procedures = nasr?.Procedures.Count ?? 0,
                cachedRoutes = ctx.RouteCache.Count
            }, ctx.JsonOpts);
        });

        // NASR point lookup (fix/navaid/airport)
        app.MapGet("/api/nasr/find/{ident}", (string ident) =>
        {
            var nasr = ctx.GetNasr();
            if (nasr is null) return Results.Json(new { error = "NASR data not loaded" }, statusCode: 503);
            ident = ident.ToUpperInvariant();
            var pt = ctx.LookupPoint(ident, null, nasr);
            if (pt is null)
            {
                // Also try with K prefix for airports
                pt = ctx.LookupAirport(ident, nasr);
            }
            if (pt is null) return Results.Json(new { error = "NOT FOUND" }, statusCode: 404);
            return Results.Json(new { ident = pt.Ident, lat = pt.Lat, lon = pt.Lon }, ctx.JsonOpts);
        });

        // NASR airways — resolved to lat/lon polylines
        // STARS emergency airport / heliport readout, TI 6191.409 §7.1-7.2 (EmergencyAirports).
        //   cat=0-4 [&lit=1]: fields meeting the criteria, closest first (§7.2; up to n, within 250 nm)
        //   cat=any&maxNm=1:  the field nearest a slewed point, if within 1 nm (§7.1)
        // Each result carries the two readout lines measured from lat/lon (from=lat,lon overrides
        // the point the bearing and range are measured from, for §7.1's first slew).
        app.MapGet("/api/stars/emergency", (double lat, double lon, string? cat, int? lit,
            double? maxNm, int? n, double? fromLat, double? fromLon) =>
        {
            var fields = EmergencyFields(ctx);
            if (fields is null) return Results.Json(new { error = "NASR data not loaded" }, statusCode: 503);
            bool any = string.Equals(cat, "any", StringComparison.OrdinalIgnoreCase);
            int c = 4;
            if (!any && (!int.TryParse(cat, out c) || c < 0 || c > 4))
                return Results.Json(new { error = "ILL CATEGORY" }, statusCode: 400);
            IEnumerable<(EmergencyAirports.Field f, double nm)> hits = any
                ? EmergencyAirports.Within(fields, lat, lon, maxNm ?? 1)
                : EmergencyAirports.Closest(fields, lat, lon, c, lit == 1, maxNm ?? 250);
            double fl = fromLat ?? lat, fo = fromLon ?? lon;
            var results = hits.Take(Math.Clamp(n ?? 20, 1, 100)).Select(x => new
            {
                id = x.f.Id, lat = x.f.Lat, lon = x.f.Lon, nm = Math.Round(x.nm, 2),
                lines = EmergencyAirports.Readout(x.f, fl, fo, c == 0 || x.f.Category == 0),
            });
            return Results.Json(new { results }, ctx.JsonOpts);
        });

        // STARS Hospital list, TI 6191.409 §7.5-7.6: hospital heliports near the facility, closest first.
        app.MapGet("/api/stars/hospitals", (double lat, double lon, double? maxNm, int? n) =>
        {
            var fields = EmergencyFields(ctx);
            if (fields is null) return Results.Json(new { error = "NASR data not loaded" }, statusCode: 503);
            var list = EmergencyAirports.Hospitals(fields, lat, lon, Math.Clamp(maxNm ?? 40, 1, 150), Math.Clamp(n ?? 20, 1, 100));
            return Results.Json(new { hospitals = list }, ctx.JsonOpts);
        });

        // STARS significant point readout, TI 6191.409 §6.18 (SignificantPoints; NASR stands in for
        // the adapted points). Either the point nearest lat/lon plus up to five within 1 nm of it
        // (second slew), or the named point (?id=). Readout measured from fromLat/fromLon.
        app.MapGet("/api/stars/sigpoint", (double? lat, double? lon, string? id, double fromLat, double fromLon) =>
        {
            var nasr = ctx.GetNasr();
            var pts = SigPoints(ctx);
            if (nasr is null || pts is null) return Results.Json(new { error = "NASR data not loaded" }, statusCode: 503);
            List<SignificantPoints.Point> hits;
            if (!string.IsNullOrWhiteSpace(id))
            {
                var want = id.Trim().ToUpperInvariant();
                var named = pts.Where(p => p.Id == want)
                    .OrderBy(p => SignificantPoints.Nm(fromLat, fromLon, p.Lat, p.Lon)).FirstOrDefault();
                hits = named is null ? new() : new() { named };
            }
            else if (lat is { } la && lon is { } lo) hits = SignificantPoints.NearestWithNeighbors(pts, la, lo);
            else return Results.Json(new { error = "FORMAT" }, statusCode: 400);
            if (hits.Count == 0) return Results.Json(new { error = "FORMAT" }, statusCode: 404);
            var mv = SignificantPoints.MagVarNear(nasr.AirportInfo.Values, fromLat, fromLon);
            var results = hits.Select(p => new
            {
                id = p.Id, lat = p.Lat, lon = p.Lon,
                lines = SignificantPoints.Readout(p, fromLat, fromLon, mv),
            });
            return Results.Json(new { results }, ctx.JsonOpts);
        });

        app.MapGet("/api/nasr/airways", (string? type) =>
        {
            var nasr = ctx.GetNasr();
            if (nasr is null) return Results.Json(new { error = "NASR data not loaded" }, statusCode: 503);
            var airways = nasr.Airways.Values.AsEnumerable();
            if (!string.IsNullOrEmpty(type))
            {
                var t = type.ToUpperInvariant();
                if (t == "HI" || t == "HIGH")
                    airways = airways.Where(a => a.Id.StartsWith("J", StringComparison.OrdinalIgnoreCase) ||
                                                 a.Id.StartsWith("Q", StringComparison.OrdinalIgnoreCase) ||
                                                 a.Id.StartsWith("T", StringComparison.OrdinalIgnoreCase));
                else if (t == "LO" || t == "LOW")
                    airways = airways.Where(a => a.Id.StartsWith("V", StringComparison.OrdinalIgnoreCase));
                else
                    airways = airways.Where(a => a.Id.StartsWith(t, StringComparison.OrdinalIgnoreCase));
            }
            var result = airways.Select(a =>
            {
                var pts = a.Fixes.Select(f => ctx.LookupPoint(f, null, nasr))
                    .Where(p => p is not null)
                    .Select(p => new[] { p!.Lat, p!.Lon })
                    .ToList();
                return new { id = a.Id, points = pts };
            }).Where(a => a.points.Count >= 2).ToList();
            return Results.Json(result, ctx.JsonOpts);
        });

        // NASR SID/STAR procedures for an airport
        app.MapGet("/api/nasr/procedures", (string airport, string? type) =>
        {
            var nasr = ctx.GetNasr();
            if (nasr is null) return Results.Json(new { error = "NASR data not loaded" }, statusCode: 503);
            airport = airport.ToUpperInvariant();
            // Strip K prefix for ICAO codes
            var faaId = airport.Length == 4 && airport.StartsWith("K") ? airport[1..] : airport;
            var procs = nasr.Procedures.Values.SelectMany(list => list)
                .Where(p =>
                {
                    var pApt = p.Airport.Length == 4 && p.Airport.StartsWith("K") ? p.Airport[1..] : p.Airport;
                    return pApt.Equals(faaId, StringComparison.OrdinalIgnoreCase);
                });
            if (!string.IsNullOrEmpty(type))
                procs = procs.Where(p => p.Type.Equals(type, StringComparison.OrdinalIgnoreCase));
            var result = procs.Select(p =>
            {
                var pts = p.Fixes.Select(f => ctx.LookupPoint(f, null, nasr))
                    .Where(pt => pt is not null)
                    .Select(pt => new[] { pt!.Lat, pt!.Lon })
                    .ToList();
                return new { id = p.Id, airport = p.Airport, type = p.Type, points = pts };
            }).Where(p => p.points.Count >= 2).ToList();
            return Results.Json(result, ctx.JsonOpts);
        });

        // Full procedure geometry for map overlay (all body legs + transitions)
        // Searches by airport code OR procedure base name; type filter: STAR or DP
        app.MapGet("/api/nasr/procgeo", (string q, string? type) =>
        {
            var nasr = ctx.GetNasr();
            if (nasr is null) return Results.Json(new { error = "NASR data not loaded" }, statusCode: 503);
            q = q.Trim().ToUpperInvariant();
            var faaId = q.Length == 4 && q.StartsWith("K") ? q[1..] : q;

            var matches = new List<ProcedureFullDef>();

            // Try airport match first
            foreach (var list in nasr.ProceduresFull.Values)
                foreach (var p in list)
                {
                    var pApt = p.Airport.Length == 4 && p.Airport.StartsWith("K") ? p.Airport[1..] : p.Airport;
                    if (pApt.Equals(faaId, StringComparison.OrdinalIgnoreCase))
                        matches.Add(p);
                }

            // If no airport match, search by procedure name
            if (matches.Count == 0)
            {
                foreach (var kv in nasr.ProceduresFull)
                {
                    if (kv.Key.Equals(q, StringComparison.OrdinalIgnoreCase))
                    {
                        matches.AddRange(kv.Value);
                        continue;
                    }
                    // Base name match: strip trailing digits, compare
                    var baseName = System.Text.RegularExpressions.Regex.Replace(kv.Key, @"\d+$", "");
                    if (baseName.Length > 0 && baseName.Equals(q, StringComparison.OrdinalIgnoreCase))
                        matches.AddRange(kv.Value);
                }
            }

            if (!string.IsNullOrEmpty(type))
                matches = matches.Where(p => p.Type.Equals(type, StringComparison.OrdinalIgnoreCase)).ToList();

            // Deduplicate by (Id, Airport) — same procedure registered under multiple keys
            matches = matches.GroupBy(p => (p.Id, p.Airport)).Select(g => g.First()).ToList();

            var result = matches.Select(p =>
            {
                var resolvedLegs = p.Legs.Select(leg =>
                {
                    NavPoint? lastPt = null;
                    var pts = new List<double[]>();
                    foreach (var fix in leg)
                    {
                        var pt = ctx.LookupPoint(fix, lastPt, nasr);
                        if (pt is not null) { pts.Add(new[] { pt.Lat, pt.Lon }); lastPt = pt; }
                    }
                    return pts;
                }).Where(pts => pts.Count >= 2).ToList();
                return new { id = p.Id, airport = p.Airport, type = p.Type, legs = resolvedLegs };
            }).Where(p => p.legs.Count > 0).ToList();

            return Results.Json(result, ctx.JsonOpts);
        });

        // NASR VOR/VORTAC navaids (for plotting circles) — excludes NDBs and fan markers
        app.MapGet("/api/nasr/navaids", () =>
        {
            var nasr = ctx.GetNasr();
            if (nasr is null) return Results.Json(new { error = "NASR data not loaded" }, statusCode: 503);
            // Return first non-NDB point for each navaid identifier (dedup same-name navaids)
            var result = nasr.Navaids
                .Where(kv => kv.Value.Any(n => !n.Type.Contains("NDB", StringComparison.OrdinalIgnoreCase)
                                            && !n.Type.Equals("FAN MARKER", StringComparison.OrdinalIgnoreCase)))
                .Select(kv =>
                {
                    var nav = kv.Value.First(n => !n.Type.Contains("NDB", StringComparison.OrdinalIgnoreCase)
                                               && !n.Type.Equals("FAN MARKER", StringComparison.OrdinalIgnoreCase));
                    return new { id = kv.Key, lat = nav.Lat, lon = nav.Lon };
                }).ToList();
            return Results.Json(result, ctx.JsonOpts);
        });

        app.MapGet("/api/nasr/airports", () =>
        {
            var nasr = ctx.GetNasr();
            if (nasr is null) return Results.Json(new { error = "NASR data not loaded" }, statusCode: 503);
            return Results.Json(nasr.AirportOverlay, ctx.JsonOpts);
        });

        // One airport's runways for the TSD's Runway Layout (TSD-C RM 9.6 p. 5-38): name, site type,
        // city, reference point, and each runway with its surface and both thresholds.
        app.MapGet("/api/nasr/runways/{id}", (string id) =>
        {
            var nasr = ctx.GetNasr();
            if (nasr is null) return Results.Json(new { error = "NASR data not loaded" }, statusCode: 503);
            var info = AirportOpsRoutes.Lookup(nasr, (id ?? "").Trim().ToUpperInvariant());
            if (info is null) return Results.Json(new { error = "NOT FOUND" }, statusCode: 404);
            var rwys = nasr.Runways.TryGetValue(info.Lid, out var r) ? r : new List<RunwayDef>();
            return Results.Json(new
            {
                lid = info.Lid, icao = info.Icao, name = info.Name, city = info.City, state = info.State,
                siteType = info.SiteType, lat = info.Lat, lon = info.Lon,
                runways = rwys.Select(w => new
                {
                    id = w.Id, lenFt = w.LenFt, widthFt = w.WidthFt, surface = w.Surface,
                    ends = w.Ends.Where(e => e.Lat is not null && e.Lon is not null)
                        .Select(e => new { id = e.Id, lat = e.Lat, lon = e.Lon, trueAlign = e.TrueAlign }),
                }),
            }, ctx.JsonOpts);
        });

        // TSD Map Overlays: NAVAIDs by class (H/L/T/O) and fixes by chart (D/A/E), as compact rows
        // [id, lat, lon, class] since the fix list runs to tens of thousands.
        app.MapGet("/api/nasr/overlay/{kind}", (string kind) =>
        {
            var nasr = ctx.GetNasr();
            if (nasr is null) return Results.Json(new { error = "NASR data not loaded" }, statusCode: 503);
            var list = kind switch { "navaids" => nasr.NavaidClasses, "fixes" => nasr.FixClasses, _ => null };
            if (list is null) return Results.NotFound();
            return Results.Json(list.Select(p => new object[] { p.Id, Math.Round(p.Lat, 4), Math.Round(p.Lon, 4), p.Cls }), ctx.JsonOpts);
        });

        app.MapGet("/api/nasr/centerlines", () =>
        {
            var nasr = ctx.GetNasr();
            if (nasr is null) return Results.Json(new { error = "NASR data not loaded" }, statusCode: 503);
            return Results.Json(nasr.Centerlines, ctx.JsonOpts);
        });
    }

    static List<SignificantPoints.Point>? _sigPoints;
    static string? _sigCycle;

    /// <summary>The significant point table, built once per NASR cycle.</summary>
    static List<SignificantPoints.Point>? SigPoints(ServerContext ctx)
    {
        var nasr = ctx.GetNasr();
        if (nasr is null) return null;
        if (_sigPoints is { } s && _sigCycle == nasr.EffectiveDate) return s;
        var built = SignificantPoints.Build(nasr);
        _sigCycle = nasr.EffectiveDate;
        return _sigPoints = built;
    }

    static List<EmergencyAirports.Field>? _emergency;
    static string? _emergencyCycle;

    /// <summary>The emergency field table, built once per NASR cycle.</summary>
    static List<EmergencyAirports.Field>? EmergencyFields(ServerContext ctx)
    {
        var nasr = ctx.GetNasr();
        if (nasr is null) return null;
        if (_emergency is { } e && _emergencyCycle == nasr.EffectiveDate) return e;
        var built = EmergencyAirports.Build(nasr.AirportInfo.Values, nasr.Runways, nasr.Unicom);
        _emergencyCycle = nasr.EffectiveDate;
        return _emergency = built;
    }
}
