using System.Collections.Concurrent;

namespace SwimServer;

/// <summary>
/// Public aviation weather for the EDST SIG view and Wind Grid Display (see <see cref="WxAloft"/>):
///   - GET /api/wx/sigmets  current SIGMETs and CWAs, with their outlines (cached 2 min)
///   - GET /api/wx/winds?fcst=0-24  GFS winds and temperatures aloft on a 2-degree grid, that many
///     hours ahead (refreshed every 6 h in pieces, see StartWindLoop; the model runs four times a day)
///   - GET /api/wx/tcf  the TFM Convective Forecast polygons for the TSD (cached 5 min)
/// A failed fetch serves the last good copy, marked stale.
/// </summary>
static class WxRoutes
{
    sealed record Cached<T>(T Value, DateTime At, DateTime NextTry, bool Stale);
    sealed record SigResult(List<WxAloft.SigItem> Items, bool SigmetOk, bool CwaOk);

    static readonly ConcurrentDictionary<string, object> Cache = new();
    static readonly SemaphoreSlim Gate = new(1, 1);
    // Each fetch sets its own limit. The shared NEXRAD client gives up at 10 s, which the winds
    // grid (about 1 MB, 6 to 15 s) passes.
    static readonly HttpClient Http = NewClient();

    static HttpClient NewClient()
    {
        var h = new HttpClient { Timeout = Timeout.InfiniteTimeSpan };
        h.DefaultRequestHeaders.UserAgent.ParseAdd("SwimReader/1.0");
        return h;
    }

    public static void Register(WebApplication app, ServerContext ctx)
    {
        RegisterTcf(app, ctx);

        app.MapGet("/api/wx/sigmets", async () =>
        {
            var c = await Get("sig", TimeSpan.FromMinutes(2), async () =>
            {
                var now = DateTime.UtcNow;
                var sig = await Fetch("https://aviationweather.gov/api/data/airsigmet?format=json");
                var cwa = await Fetch("https://aviationweather.gov/api/data/cwa?format=json");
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

        app.MapGet("/api/wx/winds", (int? fcst) =>
        {
            var f = Math.Clamp(fcst ?? 0, 0, 24);
            StartWindLoop();
            var now = DateTime.UtcNow;
            var want = now.AddHours(f);
            var parts = WindParts.Select((g, k) => (g, k, at: WindPartAt[k])).Where(x => x.g is not null).ToList();
            var stations = new List<object>();
            DateTime? valid = null, oldest = null;
            foreach (var (g, k, at) in parts)
            {
                var i = WxAloft.HourIndex(g!, want);
                if (i < 0) continue;
                valid ??= g!.Hours[i];
                if (oldest is null || at < oldest) oldest = at;
                foreach (var p in g!.Points)
                {
                    if (p.ByHour[i].Count == 0) continue;
                    stations.Add(new
                    {
                        id = $"G{k:00}{p.Id[1..]}", lat = Math.Round(p.Lat, 3), lon = Math.Round(p.Lon, 3),
                        w = p.ByHour[i].Select(l => new object?[] { l.Ft, l.Dir, l.Spd, l.Temp, l.LightVariable ? 1 : 0 }),
                    });
                }
            }
            if (valid is null) return Results.Json(new { ok = false, loading = WindParts.Any(g => g is null), stations = Array.Empty<object>() }, ctx.JsonOpts, statusCode: 502);
            return Results.Json(new
            {
                ok = true, stale = now - oldest > TimeSpan.FromHours(8), partial = parts.Count < WindParts.Length,
                fetchedAt = oldest, fcst = f, source = "NOAA GFS via Open-Meteo.com (CC BY 4.0)",
                valid, useTo = valid.Value.AddMinutes(90),
                levels = WxAloft.WindLevels.Select(l => l.Ft),
                stations,
            }, ctx.JsonOpts);
        });
    }

    // The wind grid is fetched in pieces of 60 points, one every 30 s, and refreshed every 6 hours
    // (the GFS runs four times a day). Open-Meteo's free tier counts each point as a call, and a
    // request with 33 variables as 3.3 calls, against 600 a minute and 10,000 a day: the whole
    // 420-point grid at once (about 1,400) would be refused, and 4 refreshes a day use about 5,500.
    // The loop starts with the first request and sleeps after 12 hours with nobody asking.
    const int WindChunk = 60;
    static readonly List<(double Lat, double Lon)> WindPts = WxAloft.WindGridPoints();
    static readonly WxAloft.WindGrid?[] WindParts = new WxAloft.WindGrid?[(WindPts.Count + WindChunk - 1) / WindChunk];
    static readonly DateTime[] WindPartAt = new DateTime[WindParts.Length];
    static int windLoop;
    static DateTime windAsked;

    static void StartWindLoop()
    {
        windAsked = DateTime.UtcNow;
        if (Interlocked.Exchange(ref windLoop, 1) == 1) return;
        _ = Task.Run(async () =>
        {
            try
            {
                while (DateTime.UtcNow - windAsked < TimeSpan.FromHours(12))
                {
                    var cycle = DateTime.UtcNow;
                    var failed = false;
                    for (var k = 0; k < WindParts.Length; k++)
                    {
                        // A piece still fresh from a cycle cut short is kept.
                        if (WindParts[k] is not null && cycle - WindPartAt[k] < TimeSpan.FromHours(5)) continue;
                        var text = await Fetch(WxAloft.WindUrl(cycle, WindPts.Skip(k * WindChunk).Take(WindChunk)), 40);
                        var g = text is null ? null : WxAloft.ParseWinds(text);
                        if (g is not null) { WindParts[k] = g; WindPartAt[k] = DateTime.UtcNow; }
                        else failed = true;
                        await Task.Delay(TimeSpan.FromSeconds(30));
                    }
                    var wait = failed ? TimeSpan.FromMinutes(5) : TimeSpan.FromHours(6) - (DateTime.UtcNow - cycle);
                    if (wait > TimeSpan.Zero) await Task.Delay(wait);
                }
            }
            catch (Exception) { /* next request restarts it */ }
            finally { Volatile.Write(ref windLoop, 0); }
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
                var text = await Fetch("https://aviationweather.gov/api/data/tcf?format=geojson");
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

    static async Task<string?> Fetch(string url, int timeoutSec = 15)
    {
        try
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(timeoutSec));
            using var resp = await Http.GetAsync(url, cts.Token);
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
