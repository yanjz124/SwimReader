namespace SwimServer;

/// <summary>
/// The FDIO strip printer and terminal (<c>/fdio</c>): flight progress strips built from SFDPS
/// flight plans with TFMS times, for a terminal position (departure and arrival strips for a
/// list of airports) or an en route sector. Rules live in <see cref="FdioStrips"/>.
/// </summary>
static class FdioRoutes
{
    public static void Register(WebApplication app, ServerContext ctx)
    {
        app.MapGet("/fdio", async (HttpContext c) =>
        {
            var dir = Path.Combine(ctx.WebRootPath, "fdio");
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

        // Terminal strips: departures from and arrivals to a list of airports.
        app.MapGet("/api/fdio/terminal", (HttpContext http, string? apts, int? dep, int? arr, int? ovf, int? ovfNm, int? ovfTop) =>
        {
            var reveal = LaddService.Reveal(http);
            var now = DateTime.UtcNow;
            var want = Apts(apts);
            if (want.Count == 0)
                return Results.Json(new { error = "apts (comma-separated airports) is required" }, ctx.JsonOpts, statusCode: 400);
            var depLead = Math.Clamp(dep ?? FdioStrips.DepLeadMin, 0, FdioStrips.MaxLeadMin);
            var arrLead = Math.Clamp(arr ?? FdioStrips.ArrLeadMin, 0, FdioStrips.MaxLeadMin);
            var nasr = ctx.GetNasr();
            var strips = new Dictionary<string, (FdioStrips.Strip S, DateTime Seen, bool Primary)>();
            var cancelled = new HashSet<string>();
            // Departure strip keys of flights that have taken off, with the wheels-up time when
            // SFDPS has one (null: airborne on radar, no actual departure time yet).
            var departed = new Dictionary<string, DateTime?>();
            // Overflights (TBL 2-3-5) are asked for with ovf=1; the terminal area is a circle of
            // ovfNm around each airport up to ovfTop hundreds of feet (ledger D14).
            var area = ovf == 1 ? OverflightArea.For(nasr, want, ovfNm, ovfTop) : null;

            foreach (var fl in ctx.Flights.Values)
            {
                if (string.IsNullOrEmpty(fl.Callsign)) continue;
                if (Cancelled(fl))
                {
                    if (want.Contains(FdioStrips.Lid(fl.Origin))) cancelled.Add(FdioStrips.KeyOf("dep", fl.Callsign, fl.Origin, fl.Destination));
                    if (want.Contains(FdioStrips.Lid(fl.Destination))) cancelled.Add(FdioStrips.KeyOf("arr", fl.Callsign, fl.Origin, fl.Destination));
                }
                else if (want.Contains(FdioStrips.Lid(fl.Origin)) && Departed(fl, now))
                {
                    var off = FlowOutcomeRecorder.ParseIso(fl.ActualDepartureTime);
                    if (off is null || (now - off.Value).TotalHours < 3)
                    {
                        var k = FdioStrips.KeyOf("dep", fl.Callsign, fl.Origin, fl.Destination);
                        if (!departed.TryGetValue(k, out var prevOff) || prevOff is null || (off is not null && off < prevOff)) departed[k] = off;
                    }
                }
                if (Closed(fl)) continue;
                FdioStrips.Strip? s = null;
                if (want.Contains(FdioStrips.Lid(fl.Origin)))
                    s = DepStrip(ctx, nasr, fl, reveal, now, depLead);
                if (s is null && want.Contains(FdioStrips.Lid(fl.Destination)))
                    s = ArrStrip(ctx, nasr, fl, reveal, now, arrLead);
                if (s is null && area is not null && !want.Contains(FdioStrips.Lid(fl.Origin)) && !want.Contains(FdioStrips.Lid(fl.Destination)))
                    s = OvfStrip(ctx, nasr, fl, area, reveal, now, arrLead);
                if (s is null) continue;
                // One strip per flight: the copy FlightGroups picked to represent it, else the
                // freshest. Freshness alone let two live copies take turns.
                if (!strips.TryGetValue(s.Key, out var had)
                    || (fl.FlightPrimary && !had.Primary)
                    || (fl.FlightPrimary == had.Primary && fl.LastSeen > had.Seen))
                    strips[s.Key] = (s, fl.LastSeen, fl.FlightPrimary);
            }
            return Results.Json(new
            {
                ts = now, mode = "terminal", apts = want.OrderBy(a => a).ToArray(), dep = depLead, arr = arrLead,
                ovf = area is null ? null : new { nm = area.RadiusNm, top = area.TopHundreds },
                strips = strips.Values.Select(x => FdioStrips.Counted(x.S, now)).OrderBy(x => x.PrintAt),
                // Strip keys of flights SFDPS has cancelled (a refiled copy still listed is not).
                cancelled = cancelled.Where(k => !strips.ContainsKey(k)).ToArray(),
                departed = departed.Where(d => !strips.ContainsKey(d.Key))
                    .Select(d => new { key = d.Key, off = d.Value }).ToArray(),
            }, ctx.JsonOpts);
        });

        // En route strips for one sector: flights TFMS predicts entering it, posted at the first
        // route fix inside the sector, plus departures from the center's airports.
        app.MapGet("/api/fdio/enroute", (HttpContext http, string? fac, string? sec, int? lead) =>
        {
            var reveal = LaddService.Reveal(http);
            var now = DateTime.UtcNow;
            var f = (fac ?? "").Trim().ToUpperInvariant();
            var s = EdstLists.NormSector(sec);
            if (f.Length != 3 || s.Length == 0)
                return Results.Json(new { error = "fac (3-letter ARTCC) and sec are required" }, ctx.JsonOpts, statusCode: 400);
            var leadMin = Math.Clamp(lead ?? FdioStrips.EnrLeadMin, 0, FdioStrips.MaxLeadMin);
            var byCs = ByCallsign(ctx);
            var nasr = ctx.GetNasr();
            var outp = new Dictionary<string, FdioStrips.Strip>();

            var entries = new Dictionary<string, TfmsBridge.SectorEntry>(StringComparer.OrdinalIgnoreCase);
            foreach (var e in ctx.Tfms.SectorEntries(f, now))
            {
                if (e.Sector != s) continue;
                if (!entries.TryGetValue(e.Callsign, out var had) || e.In < had.In) entries[e.Callsign] = e;
            }
            foreach (var (cs, e) in entries)
            {
                if (!byCs.TryGetValue(cs, out var copies)) continue;
                var match = copies.Where(c => (e.Arr is null || c.Destination is null || FdioStrips.SameAirport(e.Arr, c.Destination))
                    && !Closed(c)).ToList();
                if (match.Count == 0) continue;
                var fl = EdstLists.PickCopy(match, f, x => x.ControllingFacility, x => x.ReportingFacility, x => x.LastSeen);
                var strip = EnrStrip(ctx, nasr, fl, f, s, e.In, e.Out, reveal, now, leadMin);
                if (strip is not null) outp[strip.Key] = strip;
            }
            // Cancelled flights, keyed as this sector's strips would be. The client only acts on
            // keys it printed, so listing every cancelled flight costs a few hundred short ids.
            var cancelled = new HashSet<string>();
            foreach (var fl in ctx.Flights.Values)
                if (!string.IsNullOrEmpty(fl.Callsign) && Cancelled(fl))
                    foreach (var k in new[] { "enr", "edep" })
                        cancelled.Add(FdioStrips.KeyOf(k, fl.Callsign, fl.Origin, fl.Destination));
            return Results.Json(new
            {
                ts = now, mode = "enroute", fac = f, sec = s, lead = leadMin,
                strips = outp.Values.Select(x => FdioStrips.Counted(x, now)).OrderBy(x => x.PrintAt),
                cancelled = cancelled.Where(k => !outp.ContainsKey(k)).ToArray(),
            }, ctx.JsonOpts);
        });

        // One flight's strip on demand (SR): flid = ACID, CID or beacon code.
        app.MapGet("/api/fdio/flight", (HttpContext http, string? flid, string? apts, string? fac, string? sec) =>
        {
            var reveal = LaddService.Reveal(http);
            var now = DateTime.UtcNow;
            var id = (flid ?? "").Trim().ToUpperInvariant();
            if (id.Length == 0)
                return Results.Json(new { error = "flid is required" }, ctx.JsonOpts, statusCode: 400);
            var f = (fac ?? "").Trim().ToUpperInvariant();
            var want = Apts(apts);
            var nasr = ctx.GetNasr();
            var cands = ctx.Flights.Values.Where(x => Matches(x, id, f, want, nasr) && !Closed(x)).ToList();
            // A blocked aircraft is not found by its real identity unless revealed.
            cands = cands.Where(x => reveal || !LaddService.ShouldMask(x.Callsign, x.Registration, false, x.ModeSCode)
                || !string.Equals(x.Callsign, id, StringComparison.OrdinalIgnoreCase)).ToList();
            if (cands.Count == 0) return Results.Json(new { found = false }, ctx.JsonOpts);
            var fl = f.Length == 3
                ? EdstLists.PickCopy(cands, f, x => x.ControllingFacility, x => x.ReportingFacility, x => x.LastSeen)
                : cands.OrderByDescending(x => x.LastSeen).First();

            FdioStrips.Strip? strip = null;
            if (want.Count > 0)
            {
                var departed = Departed(fl, now);
                if (!departed && want.Contains(FdioStrips.Lid(fl.Origin)))
                    strip = DepStrip(ctx, nasr, fl, reveal, now, 0, force: true);
                strip ??= ArrStrip(ctx, nasr, fl, reveal, now, 0, force: true);
                strip ??= DepStrip(ctx, nasr, fl, reveal, now, 0, force: true);
            }
            else if (f.Length == 3)
            {
                var s = EdstLists.NormSector(sec);
                var e = ctx.Tfms.SectorEntries(f, now)
                    .Where(x => string.Equals(x.Callsign, fl.Callsign, StringComparison.OrdinalIgnoreCase) && (s.Length == 0 || x.Sector == s))
                    .OrderBy(x => x.In).FirstOrDefault();
                strip = EnrStrip(ctx, nasr, fl, f, s, e?.In ?? now, e?.Out ?? now.AddMinutes(30), reveal, now, 0, force: true);
            }
            if (strip is null) return Results.Json(new { found = false }, ctx.JsonOpts);
            return Results.Json(new { found = true, strip = FdioStrips.Counted(strip, now) with { Due = true, PrintAt = now } }, ctx.JsonOpts);
        });
    }

    private static HashSet<string> Apts(string? apts) =>
        (apts ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Select(FdioStrips.Lid).Where(a => a.Length > 0).ToHashSet(StringComparer.OrdinalIgnoreCase);

    private static bool Closed(FlightState fl)
    {
        var st = (fl.FlightStatus ?? "").ToUpperInvariant();
        return st is "CANCELLED" or "COMPLETED";
    }

    private static bool Cancelled(FlightState fl) =>
        string.Equals(fl.FlightStatus, "CANCELLED", StringComparison.OrdinalIgnoreCase);

    private static bool Departed(FlightState fl, DateTime now) =>
        !string.IsNullOrEmpty(fl.ActualDepartureTime)
        || (fl.LastPositionTime != default && (now - fl.LastPositionTime).TotalMinutes < 10);

    private static Dictionary<string, List<FlightState>> ByCallsign(ServerContext ctx)
    {
        var d = new Dictionary<string, List<FlightState>>(StringComparer.OrdinalIgnoreCase);
        foreach (var fl in ctx.Flights.Values)
        {
            if (string.IsNullOrEmpty(fl.Callsign)) continue;
            if (!d.TryGetValue(fl.Callsign, out var l)) d[fl.Callsign] = l = [];
            l.Add(fl);
        }
        return d;
    }

    // ACID, a CID at the given center (or any center), or the assigned beacon code.
    private static bool Matches(FlightState fl, string id, string fac, HashSet<string> apts, NasrData? nasr)
    {
        if (string.Equals(fl.Callsign, id, StringComparison.OrdinalIgnoreCase)) return true;
        if (id.Length == 4 && id.All(char.IsDigit) && (fl.AssignedSquawk == id || fl.Squawk == id)) return true;
        if (id.Length == 3 && id.All(char.IsLetterOrDigit))
        {
            var center = fac;
            if (center.Length != 3 && apts.Count > 0 && nasr is not null)
                center = apts.Select(a => AirportOpsRoutes.Lookup(nasr, a)?.Artcc).FirstOrDefault(x => !string.IsNullOrEmpty(x)) ?? "";
            if (center.Length == 3) return fl.ComputerIds.TryGetValue(center, out var c) && c == id;
            return fl.ComputerIds.Values.Contains(id) || fl.ComputerId == id;
        }
        return false;
    }

    private static string? Cid(FlightState fl, string? center)
    {
        if (!string.IsNullOrEmpty(center) && fl.ComputerIds.TryGetValue(center, out var c)) return c;
        if (!string.IsNullOrEmpty(center) && string.Equals(fl.ReportingFacility, center, StringComparison.OrdinalIgnoreCase)) return fl.ComputerId;
        return string.IsNullOrEmpty(center) ? fl.ComputerId : null;
    }

    private static string? ArtccOf(NasrData? nasr, string? apt)
    {
        if (nasr is null || string.IsNullOrEmpty(apt)) return null;
        var a = AirportOpsRoutes.Lookup(nasr, apt.Trim().ToUpperInvariant());
        return string.IsNullOrEmpty(a?.Artcc) ? null : a!.Artcc;
    }

    // Fields every strip carries, from SFDPS with TFMS filling what SFDPS lacks.
    private static FdioStrips.Strip Base(ServerContext ctx, FlightState fl, TfmsFlight? tf, string kind, string? center, bool reveal,
        bool keepOrigin)
    {
        var mask = LaddService.ShouldMask(fl.Callsign, fl.Registration, reveal, fl.ModeSCode);
        var tas = fl.RequestedSpeed is double rs ? (int)Math.Round(rs) : tf?.FiledTrueAirSpeed;
        // SFDPS publishes a departure's code only once it is airborne; before that the PDC has it,
        // and at an ASDE-X airport the taxiing aircraft's transponder does. TFMS was measured to
        // carry no beacon code on our subscription (2026-12-20), so it is not asked. Both fallbacks
        // must match this leg (origin, destination, proposed time), never an inbound under the callsign.
        var now = DateTime.UtcNow;
        var beacon = fl.AssignedSquawk
            ?? FdioStrips.PdcBeacon(ctx.Tdls.MessagesFor(fl.Origin, fl.Callsign), fl.Callsign!, fl.Destination, now,
                ProposedTime(ctx, fl))
            ?? (kind is "dep" or "edep" && !string.IsNullOrEmpty(fl.Origin)
                ? FdioStrips.SurfaceBeacon(ctx.Asdex.RawTracks(fl.Origin, fl.Callsign!)
                    .Select(t => new FdioStrips.SurfaceTrack(t.Squawk, t.LastSeen, t.SfdpsGufi, t.FpOrigin ?? t.AdDeparture, t.FpDestination ?? t.AdDestination)),
                    now, fl.Origin, fl.Destination, fl.FdpsGufi, fl.Gufi)
                : null);
        var req = FdioStrips.Hundreds(fl.RequestedAltitude ?? tf?.RequestedAltitude);
        var vfr = fl.AssignedVfr || string.Equals(fl.FlightRules, "VFR", StringComparison.OrdinalIgnoreCase);
        var alt = EdstLists.AltField(fl.AssignedAltitude, fl.AssignedVfr, fl.BlockFloor, fl.BlockCeiling, fl.InterimAltitude);
        // Terminal strips lead with the CWT category (F/A320/L); en route strips keep the
        // heavy/super prefix of 7110.65 TBL 2-3-1 block 4.
        var type = kind is "dep" or "arr" or "ovf"
            ? FdioStrips.TermType(fl.AircraftType, fl.EquipmentQualifier)
            : EdstLists.TypeField(fl.AircraftType, fl.WakeCategory, fl.EquipmentQualifier);
        var route = FdioStrips.PrintRoute(fl.Route ?? tf?.RouteOfFlight, fl.Origin, keepOrigin);
        var remarks = mask ? null : FdioStrips.CleanRemarks(fl.Remarks);
        var key = FdioStrips.KeyOf(kind, fl.Callsign, fl.Origin, fl.Destination);
        // A terminal strip is not reprinted for a new altitude: JO 7110.65 2-3-1a has the controller
        // write it by hand next to the printed one (ledger D20). En route strips still count it.
        var sigAlt = kind is "dep" or "arr" or "ovf" ? "" : alt;
        // An arrival strip prints no route, so a route change (downstream centers amend and trim
        // routes constantly: 1 in 10 ORD arrivals in five minutes) is not a reprint either.
        var sigRoute = kind is "arr" or "ovf" ? "" : route;
        var sig = FdioStrips.Signature(type, beacon, tas, req, sigAlt, sigRoute, remarks);
        return new FdioStrips.Strip
        {
            Key = key,
            Kind = kind,
            Acid = mask ? LaddService.Label : fl.Callsign!,
            Sig = sig,
            Cid = Cid(fl, center),
            Type = type,
            Tas = tas,
            Gs = fl.GroundSpeed is double g && g > 0 ? (int)Math.Round(g) : null,
            Beacon = beacon,
            ReqAlt = req,
            Alt = alt,
            Route = route,
            Remarks = remarks,
            Orig = FdioStrips.Lid(fl.Origin),
            Dest = FdioStrips.Lid(fl.Destination),
            OrigIcao = fl.Origin?.Trim().ToUpperInvariant(),
            DestIcao = fl.Destination?.Trim().ToUpperInvariant(),
            Edct = EdstLists.Hhmm(fl.EdctTime),
            Vfr = vfr,
        };
    }

    private static DateTime? ProposedTime(ServerContext ctx, FlightState fl)
    {
        var p = ctx.Tfms.EstimatedDeparture(fl.Callsign!, fl.Origin ?? "");
        if (p is null && FdioStrips.SameAirport(fl.CoordinationFix, fl.Origin)) p = EdstLists.ParseUtc(fl.CoordinationTime);
        return p;
    }

    private static FdioStrips.Strip? DepStrip(ServerContext ctx, NasrData? nasr, FlightState fl, bool reveal, DateTime now,
        int lead, bool force = false)
    {
        if (string.IsNullOrEmpty(fl.Origin)) return null;
        if (!force && Departed(fl, now)) return null;
        var p = ProposedTime(ctx, fl);
        if (p is not DateTime pt)
        {
            if (!force) return null;
            pt = now;
        }
        var printAt = FdioStrips.PrintAt(pt, lead);
        if (!force && !FdioStrips.InWindow(printAt, pt, now, FdioStrips.DepKeepMin)) return null;
        var tf = ctx.Tfms.FindByCallsign(fl.Callsign!, fl.Origin);
        var b = Base(ctx, fl, tf, "dep", ArtccOf(nasr, fl.Origin), reveal, keepOrigin: false);
        return b with { PTime = "P" + FdioStrips.Hhmm(pt), PrintAt = printAt, EventAt = pt, Due = printAt <= now };
    }

    private static FdioStrips.Strip? ArrStrip(ServerContext ctx, NasrData? nasr, FlightState fl, bool reveal, DateTime now,
        int lead, bool force = false)
    {
        if (string.IsNullOrEmpty(fl.Destination)) return null;
        var tf = ctx.Tfms.FindByCallsign(fl.Callsign!, fl.Destination);
        if (tf is not null && !FdioStrips.SameAirport(tf.ArrArpt ?? fl.Destination, fl.Destination)) tf = null;
        if (!force && tf?.RunwayArrival is not null) return null;
        var fixes = FdioStrips.RouteFixes(tf?.Fixes, tf?.TraversalBase ?? tf?.Etd);
        var (prev, coord) = FdioStrips.ArrivalCoord(fixes, tf?.ArrivalFix, tf?.ArrivalFixTime, fl.Destination, tf?.Eta);
        if (coord.At is not DateTime at)
        {
            if (!force) return null;
            at = now;
        }
        var printAt = FdioStrips.PrintAt(at, lead);
        if (!force && !FdioStrips.InWindow(printAt, at, now)) return null;
        var b = Base(ctx, fl, tf, "arr", ArtccOf(nasr, fl.Destination), reveal, keepOrigin: true);
        return b with
        {
            PrevFix = prev?.Name,
            PrevTime = FdioStrips.Hhmm(prev?.At),
            Fix = coord.Name,
            FixTime = FdioStrips.Hhmm(coord.At),
            PrintAt = printAt,
            EventAt = at,
            Due = printAt <= now,
        };
    }

    /// <summary>
    /// A terminal area for overflight strips. The real one is the facility's airspace, which is
    /// adaptation we do not have, so it is a circle around each of the position's airports with a
    /// ceiling, both set in POSITION (ledger D14). Fix positions come from NASR, nearest match.
    /// </summary>
    internal sealed class OverflightArea
    {
        public const int DefaultNm = 30, DefaultTop = 170;
        public int RadiusNm { get; private init; }
        public int TopHundreds { get; private init; }
        private List<AirportInfo> _apts = [];
        private NasrData _nasr = null!;
        private readonly Dictionary<string, bool> _cache = new(StringComparer.OrdinalIgnoreCase);

        public static OverflightArea? For(NasrData? nasr, IEnumerable<string> apts, int? nm, int? top)
        {
            if (nasr is null) return null;
            var a = apts.Select(x => AirportOpsRoutes.Lookup(nasr, x)).Where(x => x is not null).Select(x => x!).ToList();
            if (a.Count == 0) return null;
            return new OverflightArea
            {
                _apts = a,
                _nasr = nasr,
                RadiusNm = Math.Clamp(nm ?? DefaultNm, 5, 100),
                TopHundreds = Math.Clamp(top ?? DefaultTop, 10, 600),
            };
        }

        public string FirstApt => _apts[0].Lid;

        public bool Inside(double lat, double lon) =>
            _apts.Any(a => NasrService.HaversineNm(a.Lat, a.Lon, lat, lon) <= RadiusNm);

        public bool InsideFix(string name)
        {
            if (_cache.TryGetValue(name, out var v)) return v;
            var a = _apts[0];
            var p = NasrService.LookupPoint(name, new NavPoint(a.Lid, a.Lat, a.Lon), _nasr);
            return _cache[name] = p is not null && Inside(p.Lat, p.Lon);
        }

        public bool AirportInside(string? apt)
        {
            if (string.IsNullOrEmpty(apt)) return false;
            var i = AirportOpsRoutes.Lookup(_nasr, apt.Trim().ToUpperInvariant());
            return i is not null && Inside(i.Lat, i.Lon);
        }
    }

    private static FdioStrips.Strip? OvfStrip(ServerContext ctx, NasrData? nasr, FlightState fl, OverflightArea area,
        bool reveal, DateTime now, int lead)
    {
        if (string.IsNullOrEmpty(fl.Origin) || string.IsNullOrEmpty(fl.Destination)) return null;
        var altFt = fl.AssignedAltitude ?? fl.RequestedAltitude;
        if (altFt is not double af || af > area.TopHundreds * 100) return null;
        // A flight to or from another airport inside the area lands or departs there: not an overflight.
        if (area.AirportInside(fl.Origin) || area.AirportInside(fl.Destination)) return null;
        var tf = ctx.Tfms.FindByCallsign(fl.Callsign!, fl.Destination);
        if (tf is null) return null;
        var fixes = FdioStrips.RouteFixes(tf.Fixes, tf.TraversalBase ?? tf.Etd);
        if (fixes.Count == 0) return null;
        var o = FdioStrips.Overflight(fixes, area.InsideFix);
        if (o is null) return null;
        var (prev, coord, through) = o.Value;
        if (coord.At is not DateTime at) return null;
        var printAt = FdioStrips.PrintAt(at, lead);
        if (!FdioStrips.InWindow(printAt, at, now)) return null;
        var b = Base(ctx, fl, tf, "ovf", ArtccOf(nasr, area.FirstApt), reveal, keepOrigin: true);
        return b with
        {
            PrevFix = prev?.Name,
            PrevTime = FdioStrips.Hhmm(prev?.At),
            Fix = coord.Name,
            FixTime = FdioStrips.Hhmm(at),
            Through = string.Join(' ', through),
            PrintAt = printAt,
            EventAt = at,
            Due = printAt <= now,
        };
    }

    private static FdioStrips.Strip? EnrStrip(ServerContext ctx, NasrData? nasr, FlightState fl, string fac, string sec,
        DateTime @in, DateTime @out, bool reveal, DateTime now, int lead, bool force = false)
    {
        var tf = (string.IsNullOrEmpty(fl.Destination) ? null : ctx.Tfms.FindByCallsign(fl.Callsign!, fl.Destination))
            ?? ctx.Tfms.FindByCallsign(fl.Callsign!);
        var origArtcc = ArtccOf(nasr, fl.Origin);
        var destArtcc = ArtccOf(nasr, fl.Destination);
        var departing = !Departed(fl, now) && string.Equals(origArtcc, fac, StringComparison.OrdinalIgnoreCase);
        var arrow = departing ? "↑" : string.Equals(destArtcc, fac, StringComparison.OrdinalIgnoreCase) ? "↓" : null;
        var b = Base(ctx, fl, tf, departing ? "edep" : "enr", fac, reveal, keepOrigin: true) with
        {
            Sector = sec,
            Arrow = arrow,
            NextCtr = FdioStrips.NextCenter(tf?.Centers?.Select(c => (c.Name, c.ElapsedEntryTime)), fac),
        };

        if (departing)
        {
            var p = ProposedTime(ctx, fl);
            if (p is not DateTime pt)
            {
                if (!force) return null;
                pt = now;
            }
            var pa = FdioStrips.PrintAt(pt, lead);
            if (!force && !FdioStrips.InWindow(pa, pt, now)) return null;
            var first = FdioStrips.RouteFixes(tf?.Fixes, tf?.TraversalBase ?? tf?.Etd)
                .FirstOrDefault(x => !FdioStrips.SameAirport(x.Name, fl.Origin));
            return b with
            {
                Fix = FdioStrips.Lid(fl.Origin),
                PTime = "P" + FdioStrips.Hhmm(pt),
                FixTime = FdioStrips.Hhmm(pt),
                NextFix = first?.Name,
                NextTime = FdioStrips.Hhmm(first?.At),
                PrintAt = pa,
                EventAt = pt,
                Due = pa <= now,
            };
        }

        var fixes = FdioStrips.RouteFixes(tf?.Fixes, tf?.TraversalBase ?? tf?.Etd);
        var (prev, posted, next) = FdioStrips.PostedFix(fixes, @in, @out);
        var at = posted?.At ?? @in;
        var printAt = FdioStrips.PrintAt(at, lead);
        if (!force && !FdioStrips.InWindow(printAt, at, now)) return null;
        return b with
        {
            PrevFix = prev?.Name,
            PrevTime = FdioStrips.Hhmm(prev?.At),
            Fix = posted?.Name,
            FixTime = FdioStrips.Hhmm(at),
            NextFix = next?.Name,
            NextTime = FdioStrips.Hhmm(next?.At),
            PrintAt = printAt,
            EventAt = at,
            Due = printAt <= now,
        };
    }
}
