using System.Collections.Concurrent;
using System.Net.WebSockets;
using System.Text.Json;

namespace SwimServer;

/// <summary>
/// ASDE-X endpoints: page handlers, /asdex/ws/{airport} WebSocket, and /api/asdex/* REST.
/// Route registration order is important — the literal "ws" must register BEFORE the
/// "{airport}" parameter route so ASP.NET Core gives WebSocket priority.
/// </summary>
static class AsdexRoutes
{
    public static void Register(WebApplication app, ServerContext ctx)
    {
        // Directory page
        app.MapGet("/asdex", async (HttpContext c) =>
        {
            c.Response.ContentType = "text/html";
            await c.Response.SendFileAsync(Path.Combine(ctx.WebRootPath, "asdex", "directory.html"));
        });

        // Register /asdex/ws/{airport} BEFORE /asdex/{airport} so the literal "ws" segment wins
        app.Map("/asdex/ws/{airport:regex(^[A-Za-z0-9]+$)}", async (HttpContext c, string airport) =>
        {
            if (!c.WebSockets.IsWebSocketRequest) { c.Response.StatusCode = 400; return; }
            airport = airport.ToUpperInvariant();
            using var ws = await SwimWs.AcceptAsync(c);
            var client = new WsClient(ws) { Reveal = LaddService.Reveal(c) };

            var sendTask = Task.Run(async () =>
            {
                try
                {
                    await foreach (var data in client.Queue.Reader.ReadAllAsync())
                    {
                        if (ws.State != WebSocketState.Open) break;
                        await ws.SendAsync(data, WebSocketMessageType.Text, true, CancellationToken.None);
                    }
                }
                catch (WebSocketException) { }
                catch (OperationCanceledException) { }
            });

            var clientId = ctx.Asdex.AddClient(airport, client);
            try
            {
                var buf = new byte[4096];
                while (ws.State == WebSocketState.Open)
                {
                    var result = await ws.ReceiveAsync(buf, CancellationToken.None);
                    if (result.MessageType == WebSocketMessageType.Close) break;
                }
            }
            catch (WebSocketException) { }
            finally
            {
                ctx.Asdex.RemoveClient(airport, clientId);
                client.Queue.Writer.TryComplete();
                await sendTask;
            }
        });

        // Airport scope page. Stamped with the newest asset mtime (AssetVersion), not hand-kept
        // ?v= numbers, so a returning browser picks up a changed scope.js / targets.js.
        app.MapGet("/asdex/{airport:regex(^[A-Za-z0-9]+$)}", async (HttpContext c, string airport) =>
        {
            var dir = Path.Combine(ctx.WebRootPath, "asdex");
            var html = await File.ReadAllTextAsync(Path.Combine(dir, "scope.html"));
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

        // ASDEX directory — list of airports with track counts and centroids
        app.MapGet("/api/asdex", () => Results.Json(ctx.Asdex.GetDirectory(), ctx.JsonOpts));

        // ASDEX airport snapshot — all current tracks for one airport
        app.MapGet("/api/asdex/{airport}", (string airport, HttpContext http) =>
            Results.Json(ctx.Asdex.GetSnapshot(airport.ToUpperInvariant(), LaddService.Reveal(http)), ctx.JsonOpts));

        // Departure gate/scratchpad codes are derived solely from vNAS adaptation (asdexConfiguration
        // .fixRules) — see the read-only /vnasrules endpoint below. There is intentionally no manual
        // per-airport override: everything comes from vNAS so it stays consistent and unattended.

        // vNAS fix rules (auto-fetched, read-only) — returned as ordered array to preserve rule priority
        app.MapGet("/api/asdex/{airport}/vnasrules", (string airport) =>
        {
            airport = airport.ToUpperInvariant();
            if (ctx.VnasFixRules.TryGetValue(airport, out var rules))
                return Results.Json(rules.Select(kv => new { pattern = kv.Key, code = kv.Value }), ctx.JsonOpts);
            return Results.Json(Array.Empty<object>(), ctx.JsonOpts);
        });

        // Holdbar GeoJSON (vNAS runway safety logic geometry)
        app.MapGet("/api/asdex/{airport}/holdbar-geo", (string airport) =>
        {
            var icao = airport.ToUpperInvariant();
            if (!icao.StartsWith("K") && !icao.StartsWith("P")) icao = "K" + icao;
            var path = Path.Combine(ctx.WebRootPath, "asdex", "holdbar-geo", icao + ".geojson");
            if (!File.Exists(path)) return Results.NotFound();
            return Results.File(path, "application/json");
        });

        // Holdbar bit mapping (learned from empirical correlation)
        app.MapGet("/api/asdex/{airport}/holdbar-map", (string airport) =>
        {
            var icao = airport.ToUpperInvariant();
            if (!icao.StartsWith("K") && !icao.StartsWith("P")) icao = "K" + icao;
            var mapping = ctx.Asdex.GetHoldbarMapping(icao);
            if (mapping is null || mapping.Count == 0) return Results.Json(new { }, ctx.JsonOpts);
            return Results.Json(mapping.ToDictionary(kv => kv.Key.ToString(), kv => kv.Value), ctx.JsonOpts);
        });

        // Reset holdbar mapping for an airport (wipe learned data, start fresh)
        app.MapDelete("/api/asdex/{airport}/holdbar-map", (string airport) =>
        {
            var icao = airport.ToUpperInvariant();
            if (!icao.StartsWith("K") && !icao.StartsWith("P")) icao = "K" + icao;
            ctx.Asdex.ResetHoldbarMapping(icao);
            return Results.Ok(new { reset = icao });
        });
    }
}
