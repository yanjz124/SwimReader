using System.Globalization;
using System.Text.Json;

namespace SwimServer;

/// <summary>
/// The ERAM D-side (EDST) Aircraft List and Departure List, built from SFDPS with TFMS
/// predictions, and the page that shows them (<c>/eram/edst</c>). Rules live in
/// <see cref="EdstLists"/>; this file joins the feeds.
/// </summary>
static class EdstRoutes
{
    // Handoff letters (handoff-codes.json), re-read when the file changes.
    private static Dictionary<string, string>? _letters;
    private static DateTime _lettersAt;

    public static void Register(WebApplication app, ServerContext ctx, FaaRouteService prd)
    {
        app.MapGet("/eram/edst", async (HttpContext c) =>
        {
            var dir = Path.Combine(ctx.WebRootPath, "edst");
            var html = await File.ReadAllTextAsync(Path.Combine(dir, "index.html"));
            long ver = 0;
            foreach (var d in new[] { dir, Path.Combine(ctx.WebRootPath, "shared") })
            {
                if (!Directory.Exists(d)) continue;
                foreach (var f in Directory.EnumerateFiles(d).Where(f => f.EndsWith(".js") || f.EndsWith(".css")))
                    ver = Math.Max(ver, File.GetLastWriteTimeUtc(f).Ticks);
            }
            c.Response.Headers.CacheControl = "no-cache";
            c.Response.ContentType = "text/html";
            await c.Response.WriteAsync(AssetVersion.Stamp(html, ver));
        });

        // ACL for one sector (position). fac=ZDC&sec=07, ahead = posting horizon in minutes,
        // add = comma-separated ACIDs / CIDs / beacon codes the user posted by hand.
        app.MapGet("/api/edst/acl", (HttpContext http, string? fac, string? sec, int? ahead, string? add) =>
        {
            var reveal = LaddService.Reveal(http);
            var now = DateTime.UtcNow;
            var f = (fac ?? "").Trim().ToUpperInvariant();
            var s = EdstLists.NormSector(sec);
            if (f.Length != 3 || s.Length == 0)
                return Results.Json(new { error = "fac (3-letter ARTCC) and sec are required" }, ctx.JsonOpts, statusCode: 400);
            var aheadMin = Math.Clamp(ahead ?? EdstLists.DefaultAheadMin, 0, 120);

            // The position may be working several native sectors; AIXM says which.
            var secs = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { s };
            var split = ctx.Airspace.Get(f);
            if (split is not null && split.Positions.Length > 0 && int.TryParse(s, out var me))
            {
                var owners = SectorLoad.SectorOwners(split.Positions.Select(p => (p.PrimarySector, (IEnumerable<string>)p.ControlledSectors)));
                foreach (var (native, owner) in owners)
                    if (owner == me) secs.Add(native.ToString(CultureInfo.InvariantCulture));
            }

            // TFMS predicted entries into our sectors, earliest per callsign.
            var predicted = new Dictionary<string, (DateTime In, string? Dep, string? Arr)>(StringComparer.OrdinalIgnoreCase);
            foreach (var e in ctx.Tfms.SectorEntries(f, now))
            {
                if (!secs.Contains(e.Sector)) continue;
                if (!predicted.TryGetValue(e.Callsign, out var had) || e.In < had.In)
                    predicted[e.Callsign] = (e.In, e.Dep, e.Arr);
            }

            var manual = ParseAdds(add);
            var letters = Letters(ctx, f);
            var byCs = new Dictionary<string, List<(FlightState F, string Reason)>>(StringComparer.OrdinalIgnoreCase);
            foreach (var fl in ctx.Flights.Values)
            {
                if (string.IsNullOrEmpty(fl.Callsign)) continue;
                var st = (fl.FlightStatus ?? "").ToUpperInvariant();
                if (st is "CANCELLED" or "COMPLETED") continue;
                DateTime? pin = null;
                if (predicted.TryGetValue(fl.Callsign, out var p)
                    && (p.Arr is null || fl.Destination is null || SameApt(p.Arr, fl.Destination)))
                    pin = p.In;
                var reason = EdstLists.PostReason(f, secs, fl.ControllingFacility, fl.ControllingSector,
                    fl.HandoffEvent, fl.HandoffReceiving, fl.PointoutReceivingUnit, fl.PointoutOriginatingUnit,
                    pin, now, aheadMin);
                // A predicted entry only counts for a flight that is flying or about to be.
                if (reason == "predicted" && st == "DROPPED" && !DroppedStatus.StillTracked(fl, now)) reason = null;
                if (reason is null && manual.Count > 0 && MatchesAdd(fl, f, manual)) reason = "manual";
                if (reason is null) continue;
                if (!byCs.TryGetValue(fl.Callsign, out var l)) byCs[fl.Callsign] = l = [];
                l.Add((fl, reason));
            }

            // Conflict probe (see ConflictProbe): every positioned IFR track in the NAS, one per callsign.
            var (tracks, trackFlights) = ProbeTracks(ctx, now);
            var aprRows = AprRows(prd);
            var tfm = TfmContext(ctx, prd, now);
            var rows = new List<object>();
            int probed = 0;
            foreach (var (cs, list) in byCs)
            {
                var pick = EdstLists.PickCopy(list, f, x => x.F.ControllingFacility, x => x.F.ReportingFacility, x => x.F.LastSeen);
                // The strongest reason any copy carries wins: ownership over a prediction.
                var reason = list.Select(x => x.Reason).OrderBy(Rank).First();
                var fl = pick.F;
                DateTime? boundary = predicted.TryGetValue(cs, out var pp) ? pp.In : null;
                object probe;
                if (tracks.TryGetValue(cs, out var me2))
                {
                    probed++;
                    var conf = ConflictProbe.Probe(me2, tracks.Values);
                    probe = new
                    {
                        r = conf.Count(c => c.Red), y = conf.Count(c => !c.Red),
                        list = conf.Select(c => ConflictJson(c, trackFlights, reveal, now)),
                    };
                }
                else probe = new { x = NoProbeReason(fl, now) };
                rows.Add(Row(fl, f, secs, reason, boundary, letters, reveal, now, null, probe, Apr(ctx, fl, aprRows, now), tfm));
            }
            return Results.Json(new
            {
                ts = now, fac = f, sec = s, sectors = secs.OrderBy(x => x.Length).ThenBy(x => x).ToArray(),
                aixm = split?.UpdatedAt, ahead = aheadMin, count = rows.Count, flights = rows,
                probe = new
                {
                    tracks = tracks.Count, probed, horizonMin = ConflictProbe.HorizonSec / 60,
                    redNm = ConflictProbe.RedNm, yellowNm = ConflictProbe.YellowNm,
                    vertFpm = ConflictProbe.VertFpm, floorFt = ConflictProbe.FloorFt,
                },
            }, ctx.JsonOpts);
        });

        // Departure List for one center: proposed flights leaving its airports within 30 min of
        // their proposed time. apts= narrows it to a comma-separated list of airports.
        app.MapGet("/api/edst/dep", (HttpContext http, string? fac, string? apts, string? add) =>
        {
            var reveal = LaddService.Reveal(http);
            var now = DateTime.UtcNow;
            var f = (fac ?? "").Trim().ToUpperInvariant();
            if (f.Length != 3)
                return Results.Json(new { error = "fac (3-letter ARTCC) is required" }, ctx.JsonOpts, statusCode: 400);
            var only = (apts ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                .Select(a => Lid(a)).ToHashSet(StringComparer.OrdinalIgnoreCase);
            var nasr = ctx.GetNasr();
            var manual = ParseAdds(add);
            var letters = Letters(ctx, f);
            var seen = new Dictionary<string, (FlightState F, DateTime P)>(StringComparer.OrdinalIgnoreCase);
            foreach (var fl in ctx.Flights.Values)
            {
                if (string.IsNullOrEmpty(fl.Callsign) || string.IsNullOrEmpty(fl.Origin)) continue;
                var info = AirportOpsRoutes.Lookup(nasr, fl.Origin.Trim().ToUpperInvariant());
                var inCenter = info is not null && string.Equals(info.Artcc, f, StringComparison.OrdinalIgnoreCase);
                if (only.Count > 0 && !only.Contains(Lid(fl.Origin))) continue;
                var isManual = manual.Count > 0 && MatchesAdd(fl, f, manual);
                if (!inCenter && !isManual) continue;
                var p = ctx.Tfms.EstimatedDeparture(fl.Callsign, fl.Origin);
                var departed = !string.IsNullOrEmpty(fl.ActualDepartureTime);
                var positioned = fl.LastPositionTime != default && (now - fl.LastPositionTime).TotalMinutes < 10;
                if (!EdstLists.OnDepList(fl.FlightStatus, departed, positioned, p, now)
                    && !(isManual && !departed)) continue;
                var pt = p ?? now;
                if (!seen.TryGetValue(fl.Callsign, out var had) || fl.LastSeen > had.F.LastSeen)
                    seen[fl.Callsign] = (fl, pt);
            }
            var aprRows = AprRows(prd);
            var tfm = TfmContext(ctx, prd, now);
            var rows = seen.Values.Select(x =>
            {
                var r = Row(x.F, f, new HashSet<string>(), "proposed", null, letters, reveal, now, x.P,
                    null, Apr(ctx, x.F, aprRows, now), tfm);
                return new { pTime = x.P, entry = r };
            }).OrderBy(x => x.pTime).ToList();
            return Results.Json(new
            {
                ts = now, fac = f, apts = only.OrderBy(a => a).ToArray(), count = rows.Count,
                postMin = EdstLists.DepPostMin, flights = rows.Select(x => x.entry),
            }, ctx.JsonOpts);
        });

        // Route fixes still ahead of a flight, with estimated times at its ground speed: the
        // Direct-to-Fix list of the Route Menu, the Hold Data Menu's locations and the Stop Probe
        // Menu's fixes (TI 6110.101 3.2.1.3, 3.2.2, 3.2.1.5).
        app.MapGet("/api/edst/fixes", (string? gufi) =>
        {
            var now = DateTime.UtcNow;
            if (string.IsNullOrEmpty(gufi) || !ctx.Flights.TryGetValue(gufi, out var fl))
                return Results.Json(new { error = "unknown gufi" }, ctx.JsonOpts, statusCode: 404);
            var nasr = ctx.GetNasr();
            if (nasr is null || string.IsNullOrWhiteSpace(fl.Route))
                return Results.Json(new { gufi, fixes = Array.Empty<object>() }, ctx.JsonOpts);
            var (pts, bad) = NasrService.ResolveNamed(fl.Route, fl.Origin, fl.Destination, nasr);
            var posOk = fl.LastPositionTime != default && (now - fl.LastPositionTime).TotalSeconds <= ProbeMaxAgeSec;
            var ahead = EdstTrial.Ahead(pts, posOk ? fl.Latitude : null, posOk ? fl.Longitude : null,
                posOk ? fl.GroundSpeed : null, now, fl.Origin, fl.Destination);
            return Results.Json(new
            {
                gufi, positioned = posOk,
                fixes = ahead.Select(a => new
                {
                    id = a.Id, lat = Math.Round(a.Lat, 4), lon = Math.Round(a.Lon, 4), nm = a.DistNm,
                    eta = a.Eta?.ToString("HHmm", CultureInfo.InvariantCulture),
                }),
                unresolved = bad,
            }, ctx.JsonOpts);
        });

        // Trial plan probe (TI 6110.101 3.2.1, Trial Plan mode): change one thing, probe it,
        // amend nothing. alt = FL (hundreds of feet), spd = knots or Mach (M78, .78), fix = a
        // route fix or any NASR point to fly direct to; ias=true reads a knots entry as indicated;
        // path = "lat,lon;lat,lon;..." a route to join and fly (APR and graphic trials). See EdstTrial for what is modeled.
        app.MapGet("/api/edst/trial", (HttpContext http, string? gufi, int? alt, string? spd, string? fix, bool? ias, string? path) =>
        {
            var reveal = LaddService.Reveal(http);
            var now = DateTime.UtcNow;
            if (string.IsNullOrEmpty(gufi) || !ctx.Flights.TryGetValue(gufi, out var fl))
                return Results.Json(new { error = "unknown gufi" }, ctx.JsonOpts, statusCode: 404);
            if (NoProbeReason(fl, now) is { } why)
                return Results.Json(new { ok = false, reason = why }, ctx.JsonOpts);
            var (tracks, trackFlights) = ProbeTracks(ctx, now);
            var t = ProbeTrack(fl, now)!;
            var baseConf = ConflictProbe.Probe(t, tracks.Values);
            string? fixName = null; double[]? fixAt = null;
            if (alt is int a)
            {
                if (a < 10 || a > 600) return Results.Json(new { ok = false, reason = "altitude out of range" }, ctx.JsonOpts);
                t = EdstTrial.WithAltitude(t, a * 100.0);
            }
            if (!string.IsNullOrWhiteSpace(spd))
            {
                var tas = EdstTrial.ParseSpeed(spd, t.AltFt, ias == true);
                if (tas is null) return Results.Json(new { ok = false, reason = "not a speed" }, ctx.JsonOpts);
                t = EdstTrial.WithSpeed(t, tas.Value, fl.RequestedSpeed);
            }
            if (!string.IsNullOrWhiteSpace(fix))
            {
                var nasr = ctx.GetNasr();
                var near = new NavPoint("", t.Lat, t.Lon, "");
                var p = nasr is null ? null : NasrService.LookupPoint(fix.Trim().ToUpperInvariant(), near, nasr);
                if (p is null) return Results.Json(new { ok = false, reason = "unknown fix" }, ctx.JsonOpts);
                t = EdstTrial.DirectTo(t, p.Lat, p.Lon);
                fixName = p.Ident; fixAt = [Math.Round(p.Lat, 4), Math.Round(p.Lon, 4)];
            }
            int? pathPts = null;
            if (!string.IsNullOrWhiteSpace(path))
            {
                var pts = EdstTrial.ParsePath(path);
                if (pts is null) return Results.Json(new { ok = false, reason = "bad path" }, ctx.JsonOpts);
                var via = EdstTrial.ViaPath(t, pts);
                if (via is null) return Results.Json(new { ok = false, reason = "route is behind the aircraft" }, ctx.JsonOpts);
                t = via; pathPts = via.Path!.Count;
            }
            var conf = ConflictProbe.Probe(t, tracks.Values);
            return Results.Json(new
            {
                ok = true, ts = now, path = pathPts,
                trial = new { alt, spd = string.IsNullOrWhiteSpace(spd) ? null : spd.Trim().ToUpperInvariant(), fix = fixName, fixAt },
                gs = (int)Math.Round(Math.Sqrt(t.Vx * t.Vx + t.Vy * t.Vy)),
                vx = Math.Round(t.Vx), vy = Math.Round(t.Vy), cleared = t.ClearedFt,
                r = conf.Count(c => c.Red), y = conf.Count(c => !c.Red),
                list = conf.Select(c => ConflictJson(c, trackFlights, reveal, now)),
                current = new { r = baseConf.Count(c => c.Red), y = baseConf.Count(c => !c.Red) },
            }, ctx.JsonOpts);
        });
    }

    private static int Rank(string r) => r switch
    {
        "owned" => 0,
        "handoff" => 1,
        "pointout" => 2,
        "predicted" => 3,
        _ => 4,
    };

    private static object Row(FlightState fl, string fac, IReadOnlySet<string> secs, string reason,
        DateTime? boundary, Dictionary<string, string> letters, bool reveal, DateTime now, DateTime? pTime = null,
        object? probe = null, object? apr = null, TfmCtx? tfm = null)
    {
        var posOk = fl.Latitude is double && fl.Longitude is double && fl.LastPositionTime != default
            && (now - fl.LastPositionTime).TotalSeconds <= ProbeMaxAgeSec;
        var mask = LaddService.ShouldMask(fl.Callsign, fl.Registration, reveal, fl.ModeSCode);
        var rvsm = EdstLists.IsRvsm(fl.CommunicationCode, fl.NavigationCode);
        string? cid = fl.ComputerIds.TryGetValue(fac, out var c) ? c : null;
        if (cid is null && string.Equals(fl.ReportingFacility, fac, StringComparison.OrdinalIgnoreCase)) cid = fl.ComputerId;
        return new
        {
            gufi = fl.Gufi,
            cid,
            acid = mask ? LaddService.Label : fl.Callsign,
            reason,
            type = EdstLists.TypeField(fl.AircraftType, fl.WakeCategory, fl.EquipmentQualifier),
            alt = EdstLists.AltField(fl.AssignedAltitude, fl.AssignedVfr, fl.BlockFloor, fl.BlockCeiling, fl.InterimAltitude),
            interim = fl.InterimAltitude.HasValue ? true : (bool?)null,
            nonRvsm = EdstLists.NonRvsmFlag(rvsm, fl.AssignedAltitude, fl.AssignedVfr) ? true : (bool?)null,
            nonAdsb = EdstLists.HasAdsb(fl.SurveillanceCode) == false ? true : (bool?)null,
            code = fl.AssignedSquawk ?? fl.Squawk,
            hdg = fl.ClearanceHeading,
            spd = fl.ClearanceSpeed,
            text = fl.ClearanceText,
            route = fl.Route,
            remarks = mask ? null : FdioStrips.CleanRemarks(fl.Remarks),   // SFDPS starts the field with a "|" separator; not part of the text
            orig = fl.Origin,
            dest = fl.Destination,
            rules = fl.FlightRules,
            vfr = string.Equals(fl.FlightRules, "VFR", StringComparison.OrdinalIgnoreCase) ? true : (bool?)null,
            ctl = string.IsNullOrEmpty(fl.ControllingFacility) ? null
                : string.IsNullOrEmpty(fl.ControllingSector) ? fl.ControllingFacility
                : $"{fl.ControllingFacility}/{fl.ControllingSector}",
            ho = string.IsNullOrEmpty(fl.HandoffReceiving) ? null : fl.HandoffReceiving,
            hoEvent = string.IsNullOrEmpty(fl.HandoffReceiving) ? null : fl.HandoffEvent,
            po = EdstLists.PoEntries(fac, fl.PointoutReceivingUnit, fl.PointoutOriginatingUnit, secs,
                k => letters.TryGetValue(k, out var v) ? v : null) is { Count: > 0 } pol ? pol : null,
            boundary,
            pTime,
            gs = fl.GroundSpeed is double g ? (int)Math.Round(g) : (int?)null,
            reqSpd = fl.RequestedSpeed is double rs ? (int)Math.Round(rs) : (int?)null,
            edct = EdstLists.Hhmm(fl.EdctTime),
            tmi = string.IsNullOrEmpty(fl.TmiIds) ? null : fl.TmiIds,
            status = DroppedStatus.Display(fl, now),
            posAge = fl.LastPositionTime == default ? (int?)null : (int)(now - fl.LastPositionTime).TotalSeconds,
            // Position and velocity for the Graphic Plan Display (knots east/north, feet).
            lat = posOk ? Math.Round(fl.Latitude!.Value, 4) : (double?)null,
            lon = posOk ? Math.Round(fl.Longitude!.Value, 4) : (double?)null,
            vx = posOk && fl.TrackVelocityX is double vx ? Math.Round(vx) : (double?)null,
            vy = posOk && fl.TrackVelocityY is double vy ? Math.Round(vy) : (double?)null,
            rAlt = posOk && fl.ReportedAltitude is double ra ? Math.Round(ra) : (double?)null,
            cleared = (fl.InterimAltitude ?? fl.AssignedAltitude) is double cl ? Math.Round(cl) : (double?)null,
            assigned = fl.AssignedAltitude is double asg ? Math.Round(asg) : (double?)null,
            probe,
            apr,
            // Previous Route Menu (TI 6110.101 3.2.1.4): the route before the last amendment.
            // SFDPS gives only the first route we heard, so this is the filed route once ATC has
            // changed it, and null while the two agree.
            prevRoute = !string.IsNullOrWhiteSpace(fl.OriginalRoute) && !string.Equals(Norm(fl.OriginalRoute), Norm(fl.Route), StringComparison.OrdinalIgnoreCase)
                ? fl.OriginalRoute : null,
            coordFix = string.IsNullOrEmpty(fl.CoordinationFix) ? null : fl.CoordinationFix,
            coordTime = EdstLists.Hhmm(fl.CoordinationTime),
            eta = EdstLists.Hhmm(fl.ETA),
            reqAlt = fl.RequestedAltitude is double rq ? (int)Math.Round(rq / 100) : (int?)null,
            // ICAO 2012 items for the Plans Display ICAO button (TI 6110.101 6.1).
            icao = new
            {
                wake = fl.WakeCategory, com = fl.CommunicationCode, dat = fl.DataLinkCode, nav = fl.NavigationCode,
                pbn = fl.PBNCode, sur = fl.SurveillanceCode, sel = fl.SELCAL, per = fl.AircraftPerformance,
                typ = fl.FlightType, alt = fl.AlternateAerodrome, reg = mask ? null : fl.Registration,
                code = mask ? null : fl.ModeSCode,
            },
            // TFM column (3.1.3, "T"): the flight is in the traffic of an ATCSCC reroute in force.
            tfm = tfm?.RerouteFor(fl),
            // Radar-detected hold (ArrivalWatch), offered as Present Position in the Hold Data Menu.
            holding = tfm is not null && tfm.Holding.Contains((fl.Callsign ?? "").ToUpperInvariant() + "|" + Lid(fl.Destination ?? "")) ? true : (bool?)null,
        };
    }

    private static string Norm(string? r) => string.Join(' ', (r ?? "").Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries));

    /// <summary>Reroutes in force and flights holding now, computed once per list request.</summary>
    internal sealed class TfmCtx
    {
        public required List<FaaReroute> Reroutes { get; init; }
        public required HashSet<string> Holding { get; init; }
        public required Func<string, string?> CenterOf { get; init; }

        public required IReadOnlyCollection<FaaReroute> All { get; init; }

        /// <summary>The ATCSCC reroute SFDPS says this flight is assigned (TMI_IDS), with the
        /// advisory's route for its city pair. A flight merely inside a reroute's traffic is not
        /// marked: ERAM shows a T only for a reroute sent to the flight (101 3.1.3.9).</summary>
        public required Func<FlightState, TfmsProducts.Amendment?> Amendment { get; init; }

        /// <summary>A reroute amendment TFMS sent to ERAM for this very flight comes first, since it
        /// carries the route itself; the advisory is the fallback. Its protected part is known only
        /// from the advisory, and only when the flight is assigned one.</summary>
        public object? RerouteFor(FlightState fl)
        {
            if (Amendment(fl) is { Pending: true, Route: { } sent } a)
            {
                var adv = Advisory(fl);
                return new { name = adv?.name, tmi = a.TmiId, route = sent, req = adv?.req, pend = true, eram = a.EramStatus, at = a.Time };
            }
            return Advisory(fl) is { } x ? new { x.name, x.tmi, x.route, x.req } : null;
        }

        private (string? name, string? tmi, string? route, string? req)? Advisory(FlightState fl)
        {
            foreach (var id in FaaRouteParsers.AssignedReroutes(fl.TmiIds))
            {
                var r = Reroutes.FirstOrDefault(x => string.Equals(x.TmiId, id, StringComparison.OrdinalIgnoreCase))
                    ?? All.Where(x => string.Equals(x.TmiId, id, StringComparison.OrdinalIgnoreCase)).OrderByDescending(x => x.Seq).FirstOrDefault();
                if (r is null) return (null, id, null, null);
                var rt = FaaRouteParsers.RouteFor(r, fl.Origin, fl.Destination, CenterOf);
                return (r.Name, r.TmiId, rt?.route, rt?.required);
            }
            return null;
        }
    }

    private static TfmCtx TfmContext(ServerContext ctx, FaaRouteService prd, DateTime now)
    {
        var nasr = ctx.GetNasr();
        return new TfmCtx
        {
            Reroutes = prd.Reroutes.Where(r => (r.Start is null || r.Start <= now) && (r.End is null || r.End >= now)).ToList(),
            All = prd.Reroutes,
            Amendment = fl => ctx.Tfms.Products.AmendmentFor(fl.Gufi, fl.Callsign, fl.Origin, now),
            Holding = ctx.Arrivals?.HoldingKeys(now) ?? new HashSet<string>(StringComparer.OrdinalIgnoreCase),
            CenterOf = apt =>
            {
                if (nasr is null) return null;
                if (nasr.AirportInfoIcao.TryGetValue(apt, out var i)) return i.Artcc;
                if (nasr.AirportInfo.TryGetValue(apt.Length == 4 && apt[0] == 'K' ? apt[1..] : apt, out i)) return i.Artcc;
                return null;
            },
        };
    }

    /// <summary>A track older than this is not probed (brown X): it has missed several radar updates.</summary>
    internal const int ProbeMaxAgeSec = 60;

    /// <summary>The probe track for a flight, or null if it cannot be probed.</summary>
    internal static ConflictProbe.Track? ProbeTrack(FlightState fl, DateTime now)
    {
        if (NoProbeReason(fl, now) is not null) return null;
        var rvsm = EdstLists.IsRvsm(fl.CommunicationCode, fl.NavigationCode);
        return new ConflictProbe.Track(fl.Callsign!, fl.Latitude!.Value, fl.Longitude!.Value, fl.ReportedAltitude!.Value,
            fl.InterimAltitude ?? fl.AssignedAltitude, fl.TrackVelocityX!.Value, fl.TrackVelocityY!.Value, rvsm == false);
    }

    /// <summary>Why a flight is not probed, or null when it is. Shown as the brown X tooltip.</summary>
    internal static string? NoProbeReason(FlightState fl, DateTime now)
    {
        if (string.IsNullOrEmpty(fl.Callsign)) return "no callsign";
        if (fl.AssignedVfr || string.Equals(fl.FlightRules, "VFR", StringComparison.OrdinalIgnoreCase)) return "VFR";
        if (fl.Latitude is null || fl.Longitude is null || fl.LastPositionTime == default) return "no radar position";
        if ((now - fl.LastPositionTime).TotalSeconds > ProbeMaxAgeSec) return "radar position over a minute old";
        if (fl.ReportedAltitude is null) return "no Mode C";
        if (fl.TrackVelocityX is null || fl.TrackVelocityY is null) return "no track velocity";
        return null;
    }

    // One track per callsign, the freshest position. Several centers publish copies of one flight.
    private static (Dictionary<string, ConflictProbe.Track>, Dictionary<string, FlightState>) ProbeTracks(ServerContext ctx, DateTime now)
    {
        var best = new Dictionary<string, FlightState>(StringComparer.OrdinalIgnoreCase);
        foreach (var fl in ctx.Flights.Values)
        {
            if (NoProbeReason(fl, now) is not null) continue;
            if (!best.TryGetValue(fl.Callsign!, out var had) || fl.LastPositionTime > had.LastPositionTime)
                best[fl.Callsign!] = fl;
        }
        var tracks = new Dictionary<string, ConflictProbe.Track>(StringComparer.OrdinalIgnoreCase);
        foreach (var (cs, fl) in best)
            if (ProbeTrack(fl, now) is { } t) tracks[cs] = t;
        return (tracks, best);
    }

    private static object ConflictJson(ConflictProbe.Conflict c, Dictionary<string, FlightState> flights, bool reveal, DateTime now)
    {
        flights.TryGetValue(c.Other, out var o);
        var mask = o is not null && LaddService.ShouldMask(o.Callsign, o.Registration, reveal, o.ModeSCode);
        return new
        {
            acid = mask ? LaddService.Label : c.Other,
            kind = c.Red ? "R" : "Y",
            start = now.AddSeconds(c.StartSec), end = now.AddSeconds(c.EndSec),
            startSec = c.StartSec, minNm = c.MinNm, minAt = now.AddSeconds(c.MinAtSec), vertFt = c.VertFt,
            at = new[] { c.Lat, c.Lon }, otherAt = new[] { c.OtherLat, c.OtherLon },
            // The other aircraft now, so the GPD can draw it.
            other = o is null ? null : new
            {
                lat = Math.Round(o.Latitude ?? 0, 4), lon = Math.Round(o.Longitude ?? 0, 4),
                vx = Math.Round(o.TrackVelocityX ?? 0), vy = Math.Round(o.TrackVelocityY ?? 0),
                rAlt = Math.Round(o.ReportedAltitude ?? 0),
                cleared = (o.InterimAltitude ?? o.AssignedAltitude) is double cl ? Math.Round(cl) : (double?)null,
                dest = o.Destination,
            },
        };
    }

    // Preferred routes grouped by city pair, rebuilt when the file is refreshed.
    private static Dictionary<(string, string), List<PrefRouteRow>>? _aprRows;
    private static DateTime _aprAt;
    private static readonly object _aprLock = new();

    private static Dictionary<(string, string), List<PrefRouteRow>> AprRows(FaaRouteService svc)
    {
        lock (_aprLock)
        {
            if (_aprRows is null || _aprAt != svc.PrefsUpdated || (_aprRows.Count == 0 && svc.PrefRows.Count > 0))
            {
                _aprRows = svc.PrefRows.GroupBy(r => (PrdCheck.ShortApt(r.Orig), PrdCheck.ShortApt(r.Dest)))
                    .ToDictionary(g => g.Key, g => g.ToList());
                _aprAt = svc.PrefsUpdated;
            }
            return _aprRows;
        }
    }

    /// <summary>
    /// ATC Preferred Route notification (TI 6110.101 3.1.3.x, the blue departure fix): the flight's
    /// city pair has an eligible National Preferred Route its filed route does not follow. Real
    /// APRs are facility adaptation; the public National Preferred Routes stand in for them.
    /// Null when the pair has no preferred route at all.
    /// </summary>
    private static object? Apr(ServerContext ctx, FlightState fl, Dictionary<(string, string), List<PrefRouteRow>> rows, DateTime now)
    {
        if (string.IsNullOrEmpty(fl.Origin) || string.IsNullOrEmpty(fl.Destination) || string.IsNullOrWhiteSpace(fl.Route)) return null;
        if (!rows.TryGetValue((PrdCheck.ShortApt(fl.Origin), PrdCheck.ShortApt(fl.Destination)), out var pair)) return null;
        var t = string.IsNullOrEmpty(fl.Callsign) ? null : ctx.Tfms.FindByCallsign(fl.Callsign, fl.Origin);
        var r = PrdCheck.Check(fl.Origin, fl.Destination, fl.Route, RerouteRoutes.PrdFlight(fl, t), pair, now);
        return new
        {
            status = r.Status,
            eligible = r.Prefs.Count(p => p.Eligible),
            all = r.Prefs.Count,
            // Blue departure fix: eligible for an APR it is not already on.
            notify = r.Status is "check" or "flag",
        };
    }

    private static HashSet<string> ParseAdds(string? add) =>
        (add ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Select(a => a.ToUpperInvariant()).Where(a => a.Length is > 0 and <= 10).Take(50)
            .ToHashSet(StringComparer.OrdinalIgnoreCase);

    // An Add/Find entry is an ACID, a CID in this facility, or a beacon code (TI 6110.101 3.1.3).
    private static bool MatchesAdd(FlightState fl, string fac, HashSet<string> adds)
    {
        if (fl.Callsign is { } cs && adds.Contains(cs)) return true;
        if (fl.ComputerIds.TryGetValue(fac, out var cid) && adds.Contains(cid)) return true;
        if (fl.AssignedSquawk is { } a && adds.Contains(a)) return true;
        return false;
    }

    private static bool SameApt(string a, string b) =>
        string.Equals(Lid(a), Lid(b), StringComparison.OrdinalIgnoreCase);

    private static string Lid(string a)
    {
        var u = a.Trim().ToUpperInvariant();
        return u.Length == 4 && u[0] == 'K' ? u[1..] : u;
    }

    private static Dictionary<string, string> Letters(ServerContext ctx, string fac)
    {
        var path = Path.Combine(ctx.WebRootPath, "handoff-codes.json");
        try
        {
            var mt = File.GetLastWriteTimeUtc(path);
            if (_letters is null || mt != _lettersAt)
            {
                var map = new Dictionary<string, Dictionary<string, string>>(StringComparer.OrdinalIgnoreCase);
                using var doc = JsonDocument.Parse(File.ReadAllText(path));
                foreach (var sect in doc.RootElement.EnumerateObject())
                {
                    if (sect.Value.ValueKind != JsonValueKind.Object) continue;
                    var d = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                    foreach (var kv in sect.Value.EnumerateObject())
                        if (kv.Value.ValueKind == JsonValueKind.String) d[kv.Name] = kv.Value.GetString()!;
                    map[sect.Name] = d;
                }
                _all = map;
                _letters = map.TryGetValue("default", out var def) ? def : new();
                _lettersAt = mt;
            }
        }
        catch (Exception) { _letters ??= new(); }
        var merged = new Dictionary<string, string>(_letters!, StringComparer.OrdinalIgnoreCase);
        if (_all is not null && _all.TryGetValue(fac, out var over))
            foreach (var (k, v) in over) merged[k] = v;
        return merged;
    }
    private static Dictionary<string, Dictionary<string, string>>? _all;
}
