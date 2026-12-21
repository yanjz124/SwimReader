using System.Collections.Concurrent;

namespace SwimServer;

/// <summary>
/// Public aviation weather for the EDST SIG view and Wind Grid Display (see <see cref="WxAloft"/>):
///   - GET /api/wx/sigmets  current SIGMETs and CWAs, with their outlines (cached 2 min)
///   - GET /api/wx/winds?fcst=06|12|24  FD winds and temperatures aloft placed at NASR station
///     positions (cached 30 min; the product is issued four times a day)
///   - GET /api/wx/tcf  the TFM Convective Forecast polygons for the TSD (cached 5 min)
/// A failed fetch serves the last good copy, marked stale.
/// </summary>
static class WxRoutes
{
    sealed record Cached<T>(T Value, DateTime At, DateTime NextTry, bool Stale);
    sealed record SigResult(List<WxAloft.SigItem> Items, bool SigmetOk, bool CwaOk);

    static readonly ConcurrentDictionary<string, object> Cache = new();
    static readonly SemaphoreSlim Gate = new(1, 1);

    public static void Register(WebApplication app, ServerContext ctx)
    {
        RegisterTcf(app, ctx);

        app.MapGet("/api/wx/sigmets", async () =>
        {
            var c = await Get("sig", TimeSpan.FromMinutes(2), async () =>
            {
                var now = DateTime.UtcNow;
                var sig = await Fetch(ctx, "https://aviationweather.gov/api/data/airsigmet?format=json");
                var cwa = await Fetch(ctx, "https://aviationweather.gov/api/data/cwa?format=json");
                if (sig is null && cwa is null) return null;
                var items = new List<WxAloft.SigItem>();
                if (sig is not null) items.AddRange(WxAloft.ParseAirSigmet(sig, now));
                if (cwa is not null) items.AddRange(WxAloft.ParseCwa(cwa, now));
                return new SigResult(items, sig is not null, cwa is not null);
            });
            if (c is null) return Results.Json(new { ok = false, items = Array.Empty<object>() }, ctx.JsonOpts, statusCode: 502);
            var v = (SigResult)c.Value;
            return Results.Json(new
            {
                ok = true, stale = c.Stale, fetchedAt = c.At, sigmetOk = v.SigmetOk, cwaOk = v.CwaOk,
                items = v.Items.Select(i => new
                {
                    id = i.Id, kind = i.Kind, header = i.Header, receipt = i.Receipt, from = i.From, to = i.To,
                    text = i.Text, cwsu = i.Cwsu,
                    coords = i.Coords.Select(p => new[] { Math.Round(p[0], 3), Math.Round(p[1], 3) }),
                }),
            }, ctx.JsonOpts);
        });

        app.MapGet("/api/wx/winds", async (string? fcst) =>
        {
            var f = fcst is "12" or "24" ? fcst : "06";
            var c = await Get("wind" + f, TimeSpan.FromMinutes(30), async () =>
            {
                var now = DateTime.UtcNow;
                var lo = await Fetch(ctx, $"https://aviationweather.gov/api/data/windtemp?region=all&level=low&fcst={f}");
                if (lo is null) return null;
                var hi = await Fetch(ctx, $"https://aviationweather.gov/api/data/windtemp?region=all&level=high&fcst={f}");
                var low = WxAloft.ParseFd(lo, now);
                if (low.Stations.Count == 0) return null;
                if (hi is not null)
                {
                    // The high product adds the levels above 39,000 ft; the low one wins where both have a level.
                    var high = WxAloft.ParseFd(hi, now);
                    var byId = low.Stations.ToDictionary(s => s.Id);
                    foreach (var hs in high.Stations)
                    {
                        if (!byId.TryGetValue(hs.Id, out var ls)) continue;
                        foreach (var l in hs.Levels)
                            if (!ls.Levels.Any(x => x.Ft == l.Ft)) ls.Levels.Add(l);
                        ls.Levels.Sort((a, b) => a.Ft.CompareTo(b.Ft));
                    }
                    low = low with { LevelsFt = low.LevelsFt.Union(high.LevelsFt).OrderBy(x => x).ToList() };
                }
                return low;
            });
            if (c is null) return Results.Json(new { ok = false, stations = Array.Empty<object>() }, ctx.JsonOpts, statusCode: 502);
            var p = (WxAloft.WindProduct)c.Value;
            var nasr = ctx.GetNasr();
            var placed = new List<object>();
            var unplaced = new List<string>();
            foreach (var s in p.Stations)
            {
                var pt = nasr is null ? null : NasrService.LookupPoint(s.Id, null, nasr);
                if (pt is null) { unplaced.Add(s.Id); continue; }
                placed.Add(new
                {
                    id = s.Id, lat = Math.Round(pt.Lat, 3), lon = Math.Round(pt.Lon, 3),
                    w = s.Levels.Select(l => new object?[] { l.Ft, l.Dir, l.Spd, l.Temp, l.LightVariable ? 1 : 0 }),
                });
            }
            return Results.Json(new
            {
                ok = true, stale = c.Stale, fetchedAt = c.At, fcst = f,
                based = p.Based, valid = p.Valid, useFrom = p.UseFrom, useTo = p.UseTo,
                levels = p.LevelsFt, stations = placed, unplaced,
            }, ctx.JsonOpts);
        });
    }

    // TFM Convective Forecast for the TSD (see Tcf). Issued every two hours in season; an empty
    // collection off season is a good answer, not a failure.
    static void RegisterTcf(WebApplication app, ServerContext ctx)
    {
        app.MapGet("/api/wx/tcf", async () =>
        {
            var c = await Get("tcf", TimeSpan.FromMinutes(5), async () =>
            {
                var text = await Fetch(ctx, "https://aviationweather.gov/api/data/tcf?format=geojson");
                return text is null ? null : Tcf.Parse(text);
            });
            if (c is null) return Results.Json(new { ok = false, areas = Array.Empty<object>() }, ctx.JsonOpts, statusCode: 502);
            var p = (Tcf.Product)c.Value;
            return Results.Json(new
            {
                ok = true, stale = c.Stale, fetchedAt = c.At, issue = p.Issue, valid = p.Valid,
                areas = p.Areas.Select(a => new
                {
                    valid = a.Valid, coverage = a.Coverage, confidence = a.Confidence, tops = a.Tops,
                    label = a.Label, ring = a.Ring,
                }),
            }, ctx.JsonOpts);
        });
    }

    static async Task<string?> Fetch(ServerContext ctx, string url)
    {
        try
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(15));
            using var resp = await ctx.NexradHttp.GetAsync(url, cts.Token);
            if (!resp.IsSuccessStatusCode) return null;
            var text = await resp.Content.ReadAsStringAsync(cts.Token);
            return string.IsNullOrWhiteSpace(text) ? null : text;
        }
        catch (Exception) { return null; }
    }

    static async Task<Cached<object>?> Get(string key, TimeSpan ttl, Func<Task<object?>> load)
    {
        if (Cache.TryGetValue(key, out var o) && o is Cached<object> hit && DateTime.UtcNow < hit.NextTry) return hit;
        await Gate.WaitAsync();
        try
        {
            if (Cache.TryGetValue(key, out o) && o is Cached<object> again && DateTime.UtcNow < again.NextTry) return again;
            var v = await load();
            if (v is not null)
            {
                var fresh = new Cached<object>(v, DateTime.UtcNow, DateTime.UtcNow + ttl, false);
                Cache[key] = fresh;
                return fresh;
            }
            if (Cache.TryGetValue(key, out o) && o is Cached<object> old)
            {
                // Retry in a minute rather than on every request.
                var kept = old with { Stale = true, NextTry = DateTime.UtcNow + TimeSpan.FromMinutes(1) };
                Cache[key] = kept;
                return kept;
            }
            return null;
        }
        finally { Gate.Release(); }
    }
}
