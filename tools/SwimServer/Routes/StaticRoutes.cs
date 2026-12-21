namespace SwimServer;

/// <summary>
/// Static page handlers and legacy ".html → clean URL" redirects.
///
/// The feature pages that share routes with WebSocket endpoints (asdex, tdls, tais)
/// stay in their feature-specific Routes file because route registration order
/// matters (literal "/foo/ws/{x}" must register before parameter "/foo/{x}" so
/// ASP.NET Core gives the literal segment priority).
/// </summary>
static class StaticRoutes
{
    public static void Register(WebApplication app, ServerContext ctx)
    {
        // Legacy .html redirects — old bookmarks/links still work
        app.MapGet("/eram.html", (HttpContext c) => Results.Redirect($"/eram{c.Request.QueryString}", permanent: true));
        app.MapGet("/asdex.html", (HttpContext c) => Results.Redirect($"/asdex{c.Request.QueryString}", permanent: true));
        app.MapGet("/asdex-airport.html", (HttpContext c) => Results.Redirect($"/asdex{c.Request.QueryString}", permanent: true));
        app.MapGet("/tdls.html", (HttpContext c) => Results.Redirect($"/tdls{c.Request.QueryString}", permanent: true));
        app.MapGet("/tdls-airport.html", (HttpContext c) => Results.Redirect($"/tdls{c.Request.QueryString}", permanent: true));
        app.MapGet("/tais.html", (HttpContext c) => Results.Redirect($"/tais{c.Request.QueryString}", permanent: true));
        app.MapGet("/tais-facility.html", (HttpContext c) => Results.Redirect($"/tais{c.Request.QueryString}", permanent: true));
        app.MapGet("/dstars.html", (HttpContext c) => Results.Redirect($"/dstars{c.Request.QueryString}", permanent: true));
        app.MapGet("/tfm.html", (HttpContext c) => Results.Redirect($"/tfm{c.Request.QueryString}", permanent: true));
        app.MapGet("/tfm-flow.html", (HttpContext c) => Results.Redirect($"/tfm/flow{c.Request.QueryString}", permanent: true));
        app.MapGet("/tfm-route.html", (HttpContext c) => Results.Redirect($"/tfm/route{c.Request.QueryString}", permanent: true));
        app.MapGet("/tfm-sectors.html", (HttpContext c) => Results.Redirect($"/tfm/sectors{c.Request.QueryString}", permanent: true));
        app.MapGet("/flight-table.html", (HttpContext c) => Results.Redirect($"/flight-table{c.Request.QueryString}", permanent: true));
        app.MapGet("/home.html", (HttpContext c) => Results.Redirect($"/{c.Request.QueryString}", permanent: true));
        app.MapGet("/index.html", (HttpContext c) => Results.Redirect($"/flight-table{c.Request.QueryString}", permanent: true));

        // Home page: the GNOME desktop (desktop/), every tool as an application on it. Phones and
        // narrow windows are sent to /cards (desktop/phone.js), the card page that was the home
        // page before. Both are stamped (AssetVersion), so a returning browser picks up a change
        // without a hard refresh.
        async Task StampedPage(HttpContext c, string folder)
        {
            var dir = Path.Combine(ctx.WebRootPath, folder);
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
        }
        app.MapGet("/", (HttpContext c) => StampedPage(c, "desktop"));
        app.MapGet("/cards", (HttpContext c) => StampedPage(c, "home"));
        // The desktop's preview URL (2026-12-21, PR 223) before it became the home page.
        app.MapGet("/preview/webtop", () => Results.Redirect("/"));

        // When each page was last changed, for the home cards: ?keys=eram,tfm/advisories
        app.MapGet("/api/pages/updated", (HttpContext c) =>
        {
            var keys = c.Request.Query["keys"].ToString()
                .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
            return Results.Json(PageUpdates.Get(ctx.RepoRoot, ctx.WebRootPath, keys), ctx.JsonOpts);
        });

        // ERAM clean URLs: /eram is the facility+sector picker landing page;
        // /eram/scope is the actual radar scope. Landing writes the picked
        // facility + sectors to localStorage "eram-settings" before
        // navigating, so the scope picks them up via its existing load path.
        app.MapGet("/eram", async (HttpContext c) =>
        {
            c.Response.ContentType = "text/html";
            await AssetVersion.ServePage(c, ctx.WebRootPath, "eram/index.html");
        });
        app.MapGet("/eram/scope", async (HttpContext c) =>
        {
            c.Response.ContentType = "text/html";
            await AssetVersion.ServePage(c, ctx.WebRootPath, "eram/scope.html");
        });

        // Flight table & TFM clean URLs (non-parameterized — safe to register here)
        app.MapGet("/flight-table", async (HttpContext c) =>
        {
            c.Response.ContentType = "text/html";
            await AssetVersion.ServePage(c, ctx.WebRootPath, "flight-table/index.html");
        });

        // Flight-sim route finder (dispatch)
        app.MapGet("/dispatch", async (HttpContext c) =>
        {
            c.Response.ContentType = "text/html";
            await AssetVersion.ServePage(c, ctx.WebRootPath, "dispatch/index.html");
        });

        // Server Monitor: the operator's task manager on the desktop (System > Administration).
        // The page itself is public; the four endpoints it reads are operator-only.
        app.MapGet("/sysmon", async (HttpContext c) =>
        {
            c.Response.ContentType = "text/html";
            await AssetVersion.ServePage(c, ctx.WebRootPath, "sysmon/index.html");
        });

        // Incident/accident archive — permanent replay + flight-plan capture
        app.MapGet("/incidents", async (HttpContext c) =>
        {
            c.Response.ContentType = "text/html";
            await AssetVersion.ServePage(c, ctx.WebRootPath, "incidents/index.html");
        });

        // Aircraft database — search airframes by registration / ICAO 24 / SELCAL / operator / type
        app.MapGet("/aircraft", async (HttpContext c) =>
        {
            c.Response.ContentType = "text/html";
            await AssetVersion.ServePage(c, ctx.WebRootPath, "aircraft/index.html");
        });
        app.MapGet("/aircraft/{id:regex(^[A-Za-z0-9-]+$)}", async (HttpContext c) =>
        {
            c.Response.ContentType = "text/html";
            await AssetVersion.ServePage(c, ctx.WebRootPath, "aircraft/index.html");
        });

        // Airline research — carrier directory, and one carrier's network / fleet / intel page
        app.MapGet("/airlines", async (HttpContext c) =>
        {
            c.Response.ContentType = "text/html";
            await AssetVersion.ServePage(c, ctx.WebRootPath, "airlines/index.html");
        });
        app.MapGet("/airlines/{icao:regex(^[A-Za-z0-9]{{2,4}}$)}", async (HttpContext c) =>
        {
            c.Response.ContentType = "text/html";
            await AssetVersion.ServePage(c, ctx.WebRootPath, "airlines/carrier.html");
        });

        // Airport research — airport directory, and one airport's every-carrier view
        app.MapGet("/airports", async (HttpContext c) =>
        {
            c.Response.ContentType = "text/html";
            await AssetVersion.ServePage(c, ctx.WebRootPath, "airports/index.html");
        });
        app.MapGet("/airports/{code:length(3,4)}", async (HttpContext c) =>
        {
            c.Response.ContentType = "text/html";
            await AssetVersion.ServePage(c, ctx.WebRootPath, "airports/airport.html");
        });

        // Track a single flight (mobile) — /track and /track/{callsign}
        app.MapGet("/track", async (HttpContext c) =>
        {
            c.Response.ContentType = "text/html";
            await AssetVersion.ServePage(c, ctx.WebRootPath, "track/index.html");
        });
        // Constrain to alphanumeric so static assets like /track/track.js (has a dot) are NOT
        // swallowed by this deep-link route and are served as files instead.
        app.MapGet("/track/{callsign:regex(^[A-Za-z0-9]+$)}", async (HttpContext c) =>
        {
            c.Response.ContentType = "text/html";
            await AssetVersion.ServePage(c, ctx.WebRootPath, "track/index.html");
        });

        // SFDPS sector activity page
        app.MapGet("/sectors", async (HttpContext c) =>
        {
            c.Response.ContentType = "text/html";
            await AssetVersion.ServePage(c, ctx.WebRootPath, "sectors/index.html");
        });

        app.MapGet("/tfm", async (HttpContext c) =>
        {
            c.Response.ContentType = "text/html";
            await AssetVersion.ServePage(c, ctx.WebRootPath, "tfm/index.html");
        });

        app.MapGet("/tfm/route", async (HttpContext c) =>
        {
            c.Response.ContentType = "text/html";
            await AssetVersion.ServePage(c, ctx.WebRootPath, "tfm/route.html");
        });

        // /tfm/sectors is served stamped from TfmsRoutes.

        // FIDO page intentionally unwired — keep files in wwwroot/tfm/fido.* for future work
        // app.MapGet("/tfm/fido", async (HttpContext c) =>
        // {
        //     c.Response.ContentType = "text/html";
        //     await AssetVersion.ServePage(c, ctx.WebRootPath, "tfm/fido.html");
        // });

        app.MapGet("/tfm/aptc", async (HttpContext c) =>
        {
            c.Response.ContentType = "text/html";
            await AssetVersion.ServePage(c, ctx.WebRootPath, "tfm/aptc.html");
        });

        // EDCT (Expected Departure Clearance Times) page
        app.MapGet("/edct", async (HttpContext c) =>
        {
            c.Response.ContentType = "text/html";
            await AssetVersion.ServePage(c, ctx.WebRootPath, "edct/index.html");
        });

        app.MapGet("/tfm/flow", async (HttpContext c) =>
        {
            c.Response.ContentType = "text/html";
            await AssetVersion.ServePage(c, ctx.WebRootPath, "tfm/flow.html");
        });
    }
}
