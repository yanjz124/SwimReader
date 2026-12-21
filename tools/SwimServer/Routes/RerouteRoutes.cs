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

        // RMT warns instead of searching when "and" is typed in a one-value field (User's Guide, Fig 40).
        app.MapGet("/api/tfm/cdr", (HttpContext c) =>
        {
            Func<string, string?> q = k => c.Request.Query[k].ToString();
            return RmtQuery.Validate(q) is string err ? Results.BadRequest(new { error = err })
                : Results.Json(svc.SearchCdrs(q, Limit(c, 2000)), ctx.JsonOpts);
        });

        app.MapGet("/api/tfm/prefroutes", (HttpContext c) =>
        {
            Func<string, string?> q = k => c.Request.Query[k].ToString();
            return RmtQuery.Validate(q) is string err ? Results.BadRequest(new { error = err })
                : Results.Json(svc.SearchPrefRoutes(q, Limit(c, 2000)), ctx.JsonOpts);
        });

        // RMT NFDC Tool reference tables (LocID, Fixes, Airways, Navaids, Airports, DPs, STARs) from
        // the NASR files of the current cycle. `missing` names any NASR column the files lacked.
        app.MapGet("/api/tfm/nfdc", (HttpContext c) =>
        {
            var name = c.Request.Query["table"].ToString().ToLowerInvariant();
            if (!NfdcTables.Columns.ContainsKey(name)) return Results.BadRequest(new { error = "unknown table" });
            Func<string, string?> q = k => c.Request.Query[k].ToString();
            if (RmtQuery.Validate(q) is string err) return Results.BadRequest(new { error = err });
            var nasr = ctx.GetNasr();
            if (nasr is null || string.IsNullOrEmpty(nasr.EffectiveDate))
                return Results.Json(new { table = name, error = "NASR not loaded" }, ctx.JsonOpts, statusCode: 503);
            var dir = Path.Combine(Directory.GetCurrentDirectory(), "nasr-data", nasr.EffectiveDate);
            var t = NfdcTables.Get(name, dir, nasr);
            if (t is null) return Results.Json(new { table = name, error = "NASR files not found" }, ctx.JsonOpts, statusCode: 503);
            var (rows, matched) = NfdcTables.Search(t, q, Limit(c, 2000));
            return Results.Json(new
            {
                table = name,
                cycle = t.Cycle,
                missing = t.Missing,
                total = t.Rows.Count,
                matched,
                columns = t.Cols,
                rows = rows.Select(r => t.Cols.Select((col, i) => (col, i)).ToDictionary(x => x.col, x => r[x.i])),
            }, ctx.JsonOpts);
        });

        app.MapGet("/api/tfm/route-resolve", (HttpContext c) =>
        {
            string route = c.Request.Query["route"].ToString();
            if (string.IsNullOrWhiteSpace(route)) return Results.BadRequest(new { error = "route required" });
            if (route.Length > 2000) return Results.BadRequest(new { error = "route too long" });
            return Results.Json(svc.ResolveDetailed(route, c.Request.Query["orig"], c.Request.Query["dest"]), ctx.JsonOpts);
        });

        // Preferred route (PRD) check: each upcoming departure's filed route against the National
        // Preferred Routes for its city pair, with the eligibility test (altitude, class,
        // equipment, hours). Rules ported from vatflow (see PrdCheck).
        app.MapGet("/api/tfm/prd/{apt}", (HttpContext c, string apt) =>
        {
            var now = DateTime.UtcNow;
            var reveal = LaddService.Reveal(c);
            var a = PrdCheck.ShortApt(apt);
            if (a.Length is < 3 or > 4) return Results.BadRequest(new { error = "airport id required" });
            int ahead = int.TryParse(c.Request.Query["ahead"], out var ah) ? Math.Clamp(ah, 15, 360) : 120;
            var rows = svc.PrefRows.Where(r => PrdCheck.ShortApt(r.Orig) == a).ToList();
            var seen = new Dictionary<string, (FlightState F, DateTime? P)>(StringComparer.OrdinalIgnoreCase);
            foreach (var fl in ctx.Flights.Values)
            {
                if (string.IsNullOrEmpty(fl.Callsign) || PrdCheck.ShortApt(fl.Origin) != a) continue;
                if (string.IsNullOrWhiteSpace(fl.Route) || string.IsNullOrEmpty(fl.Destination)) continue;
                if (!string.IsNullOrEmpty(fl.ActualDepartureTime)) continue;
                if (fl.LastPositionTime != default && (now - fl.LastPositionTime).TotalMinutes < 10) continue;
                if (fl.FlightStatus is "CANCELLED" or "COMPLETED") continue;
                var p = ctx.Tfms.EstimatedDeparture(fl.Callsign, fl.Origin!);
                if (p is DateTime pt && ((pt - now).TotalMinutes < -30 || (pt - now).TotalMinutes > ahead)) continue;
                if (!seen.TryGetValue(fl.Callsign, out var had) || fl.LastSeen > had.F.LastSeen) seen[fl.Callsign] = (fl, p);
            }
            var counts = new Dictionary<string, int> { ["ok"] = 0, ["check"] = 0, ["flag"] = 0, ["na"] = 0, ["none"] = 0 };
            var flights = new List<(DateTime Sort, object Row)>();
            foreach (var (fl, p) in seen.Values)
            {
                var t = ctx.Tfms.FindByCallsign(fl.Callsign!, fl.Origin!);
                var f = PrdFlight(fl, t);
                var r = PrdCheck.Check(fl.Origin, fl.Destination, fl.Route, f, rows, p ?? now);
                counts[r.Status]++;
                var mask = LaddService.ShouldMask(fl.Callsign, fl.Registration, reveal, fl.ModeSCode);
                flights.Add((p ?? DateTime.MaxValue, new
                {
                    acid = mask ? LaddService.Label : fl.Callsign,
                    type = fl.AircraftType,
                    dest = fl.Destination,
                    pTime = p,
                    route = fl.Route,
                    filed = r.Filed.Select(x => x.Raw),
                    // Indexes into filed of the tokens not on the best preferred route.
                    off = r.Best is { } b && r.Status != "ok" ? b.Cmp.FiledOff : null,
                    cls = f.Cls, equip = f.EquipSuffix, alt = f.Alt > 0 ? f.Alt : (int?)null, tas = f.Tas > 0 ? f.Tas : (int?)null,
                    status = r.Status,
                    prefs = r.Prefs.Count,
                    eligible = r.Prefs.Count(x => x.Eligible),
                    best = r.Best is null ? null : PrefJson(r.Best),
                    // With no eligible route, the nearest one and why it does not apply.
                    nearest = r.Status == "na" && r.Prefs.Count > 0 ? PrefJson(r.Prefs[0]) : null,
                }));
            }
            return Results.Json(new
            {
                ts = now, apt = a, ahead, prefRows = rows.Count,
                prefsUpdated = svc.PrefsUpdated == default ? (DateTime?)null : svc.PrefsUpdated,
                counts, flights = flights.OrderBy(x => x.Sort).Select(x => x.Row),
            }, ctx.JsonOpts);
        });

        // One route checked by hand: ?dep=&arr=&route=&alt=(hundreds)&cls=jet|turboprop|piston&equip=&tas=
        app.MapGet("/api/tfm/prd", (HttpContext c) =>
        {
            var q = c.Request.Query;
            string dep = q["dep"].ToString(), arr = q["arr"].ToString();
            if (string.IsNullOrWhiteSpace(dep) || string.IsNullOrWhiteSpace(arr))
                return Results.BadRequest(new { error = "dep and arr required" });
            var route = q["route"].ToString();
            if (route.Length > 2000) return Results.BadRequest(new { error = "route too long" });
            int alt = int.TryParse(q["alt"], out var al) ? (al >= 1000 ? al / 100 : al) : 0;
            int tas = int.TryParse(q["tas"], out var ts) ? ts : 0;
            var cls = q["cls"].ToString().ToLowerInvariant() is "jet" or "turboprop" or "piston" ? q["cls"].ToString().ToLowerInvariant() : null;
            var f = new PrdCheck.Flight(cls, string.IsNullOrWhiteSpace(q["equip"]) ? null : q["equip"].ToString().Trim().ToUpperInvariant(), tas, alt);
            var r = PrdCheck.Check(dep, arr, route, f, svc.PrefRows, DateTime.UtcNow);
            return Results.Json(new
            {
                dep = PrdCheck.ShortApt(dep), arr = PrdCheck.ShortApt(arr), status = r.Status,
                filed = r.Filed.Select(x => x.Raw),
                best = r.Best is null ? null : PrefJson(r.Best),
                prefs = r.Prefs.Take(30).Select(PrefJson),
            }, ctx.JsonOpts);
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

    internal static PrdCheck.Flight PrdFlight(FlightState fl, TfmsFlight? t)
    {
        var cls = PrdCheck.EngineClass(t?.AircraftEngineClass);
        var equip = PrdCheck.Suffix(fl.EquipmentQualifier, t?.EquipmentQualifier, fl.PBNCode);
        int tas = fl.RequestedSpeed is double rs ? (int)Math.Round(rs) : t?.FiledTrueAirSpeed ?? t?.Speed ?? 0;
        double? altFt = fl.RequestedAltitude ?? t?.RequestedAltitude;
        int alt = altFt is double ft ? (int)Math.Round(ft / 100) : 0;
        return new PrdCheck.Flight(cls, equip, tas, alt);
    }

    static object PrefJson(PrdCheck.Pref p) => new
    {
        route = p.Row.Route, type = p.Row.Type, altitude = p.Row.Altitude, aircraft = p.Row.Aircraft,
        hours = p.Row.Hours, area = p.Row.Area, direction = p.Row.Direction, seq = p.Row.Seq,
        dCenter = p.Row.DCenter, aCenter = p.Row.ACenter,
        eligible = p.Eligible, problems = p.Problems,
        level = p.Cmp.Level, score = Math.Round(p.Cmp.Score, 2), missing = p.Cmp.Missing,
    };

    static int Limit(HttpContext c, int max) =>
        int.TryParse(c.Request.Query["limit"], out var n) ? Math.Clamp(n, 1, max) : 50;
}
