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

    public static void Register(WebApplication app, ServerContext ctx)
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

            var rows = new List<object>();
            foreach (var (cs, list) in byCs)
            {
                var pick = EdstLists.PickCopy(list, f, x => x.F.ControllingFacility, x => x.F.ReportingFacility, x => x.F.LastSeen);
                // The strongest reason any copy carries wins: ownership over a prediction.
                var reason = list.Select(x => x.Reason).OrderBy(Rank).First();
                var fl = pick.F;
                DateTime? boundary = predicted.TryGetValue(cs, out var pp) ? pp.In : null;
                rows.Add(Row(fl, f, secs, reason, boundary, letters, reveal, now));
            }
            return Results.Json(new
            {
                ts = now, fac = f, sec = s, sectors = secs.OrderBy(x => x.Length).ThenBy(x => x).ToArray(),
                aixm = split?.UpdatedAt, ahead = aheadMin, count = rows.Count, flights = rows,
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
            var rows = seen.Values.Select(x =>
            {
                var r = Row(x.F, f, new HashSet<string>(), "proposed", null, letters, reveal, now, x.P);
                return new { pTime = x.P, entry = r };
            }).OrderBy(x => x.pTime).ToList();
            return Results.Json(new
            {
                ts = now, fac = f, apts = only.OrderBy(a => a).ToArray(), count = rows.Count,
                postMin = EdstLists.DepPostMin, flights = rows.Select(x => x.entry),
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
        DateTime? boundary, Dictionary<string, string> letters, bool reveal, DateTime now, DateTime? pTime = null)
    {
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
            remarks = mask ? null : fl.Remarks,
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
