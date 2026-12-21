using System.Text.Json;

namespace SwimServer;

/// <summary>
/// Local edition only: the /setup page and /api/setup, which let a user paste their SWIM SCDS
/// credentials into a browser form. They are saved to swimreader.config.json next to the exe and
/// applied on restart. Until any feed is configured, "/" redirects to /setup.
///
/// Registered at the same point in the pipeline it always was: the redirect is middleware, so it
/// must sit after the access gate and before the static files.
/// </summary>
static class SetupRoutes
{
    public static void Register(WebApplication app, string configPath, int bindPort, bool haveEnvCreds, string webRoot)
    {
        // Keys the setup form manages, mapped to the env vars the rest of Program.cs reads.
        var setupKeys = new[]
        {
            "SFDPS_HOST", "SFDPS_VPN", "SFDPS_USER", "SFDPS_PASS", "SFDPS_QUEUE",
            "SCDSCONNECTION__HOST", "SCDSCONNECTION__MESSAGEVPN", "SCDSCONNECTION__USERNAME", "SCDSCONNECTION__PASSWORD", "SCDSCONNECTION__QUEUENAME",
            "TFMS_HOST", "TFMS_VPN", "TFMS_USER", "TFMS_PASS", "TFMS_QUEUE",
            "TFDM_HOST", "TFDM_VPN", "TFDM_USER", "TFDM_PASS", "TFDM_QUEUE",
            "ITWS_HOST", "ITWS_VPN", "ITWS_USER", "ITWS_PASS", "ITWS_QUEUE",
            "TBFM_HOST", "TBFM_VPN", "TBFM_USER", "TBFM_PASS", "TBFM_QUEUE",
            "SWIM_PORT", "REPLAY_CAP_GB",
        };

        // Current values (passwords masked) so the form can pre-fill without leaking secrets.
        app.MapGet("/api/setup", () =>
        {
            var vals = new Dictionary<string, string>();
            foreach (var k in setupKeys)
            {
                var v = Environment.GetEnvironmentVariable(k) ?? "";
                if (k.EndsWith("PASS") || k.EndsWith("PASSWORD"))
                    v = string.IsNullOrEmpty(v) ? "" : "••••••••"; // dots = a value is set
                vals[k] = v;
            }
            return Results.Json(new { keys = setupKeys, values = vals, configPath, port = bindPort });
        });

        // Save form → merge into config file. Empty fields keep the existing value; the dot
        // placeholder means "unchanged". A restart re-reads the file and reconnects Solace.
        app.MapPost("/api/setup", async (HttpContext ctx) =>
        {
            Dictionary<string, string>? incoming;
            try { incoming = await JsonSerializer.DeserializeAsync<Dictionary<string, string>>(ctx.Request.Body); }
            catch { return Results.BadRequest(new { error = "invalid JSON" }); }
            if (incoming is null) return Results.BadRequest(new { error = "empty body" });

            Dictionary<string, string> cfg;
            try { cfg = File.Exists(configPath) ? (JsonSerializer.Deserialize<Dictionary<string, string>>(File.ReadAllText(configPath)) ?? new()) : new(); }
            catch { cfg = new(); }

            foreach (var k in setupKeys)
            {
                if (!incoming.TryGetValue(k, out var v)) continue;
                if (v is null) continue;
                v = v.Trim();
                // Ignore the masking placeholder so a blank re-save doesn't wipe a stored secret.
                if (v.All(c => c == '•')) continue;
                if (v.Length == 0) { cfg.Remove(k); continue; }
                cfg[k] = v;
            }
            try
            {
                File.WriteAllText(configPath, JsonSerializer.Serialize(cfg, new JsonSerializerOptions { WriteIndented = true }));
            }
            catch (Exception ex) { return Results.Json(new { ok = false, error = ex.Message }, statusCode: 500); }
            return Results.Json(new { ok = true, saved = configPath });
        });

        // Fresh download with no credentials yet ⇒ send the browser to /setup.
        bool configuredNow = haveEnvCreds
            || !string.IsNullOrEmpty(Environment.GetEnvironmentVariable("SFDPS_USER"))
            || !string.IsNullOrEmpty(Environment.GetEnvironmentVariable("TFDM_USER"))
            || !string.IsNullOrEmpty(Environment.GetEnvironmentVariable("SCDSCONNECTION__USERNAME"));
        if (!configuredNow)
        {
            app.Use(async (ctx, next) =>
            {
                var p = ctx.Request.Path.Value ?? "/";
                bool allowed = p.StartsWith("/setup") || p.StartsWith("/api/setup")
                    || p.EndsWith(".css") || p.EndsWith(".js") || p.EndsWith(".ttf") || p.EndsWith(".woff") || p.EndsWith(".woff2");
                if (p == "/" || (!allowed && p == "/home/"))
                {
                    ctx.Response.Redirect("/setup");
                    return;
                }
                await next();
            });
        }
        // Serve the setup page (both /setup and /setup/).
        app.MapGet("/setup", (HttpContext ctx) =>
        {
            var f = Path.Combine(webRoot, "setup", "index.html");
            return File.Exists(f) ? Results.File(f, "text/html") : Results.NotFound();
        });

        Console.WriteLine("[LOCAL] /setup available" + (configuredNow ? "" : " (unconfigured — redirecting to /setup)"));
    }
}
