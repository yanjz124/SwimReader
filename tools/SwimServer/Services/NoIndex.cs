using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;

namespace SwimServer;

/// <summary>
/// Keeps the site out of search engines. The public deployment is personal use, not public
/// redistribution (see the LADD/TOS note), so nothing it serves should be indexed.
///
/// Two layers, because each alone leaves a gap:
///  - <c>X-Robots-Tag: noindex, nofollow</c> on every response, including the gate's 401 and the
///    HTTPS redirect. This is what actually removes a URL from Google's index; it covers JSON,
///    images and every page without touching any HTML file.
///  - <c>/robots.txt</c> disallowing everything, served before the gate so a crawler can read it.
///    On its own a Disallow only stops crawling: a blocked URL that is linked from elsewhere can
///    still be listed (with no snippet), and a crawler that obeys it never sees the header above.
///    Google says to rely on noindex for removal; robots.txt here mainly saves the Pi the traffic.
/// </summary>
public static class NoIndex
{
    public const string HeaderName = "X-Robots-Tag";
    public const string HeaderValue = "noindex, nofollow, noarchive";
    public const string RobotsPath = "/robots.txt";
    public const string RobotsTxt = "User-agent: *\nDisallow: /\n";

    public static bool IsRobots(string? path) =>
        string.Equals(path, RobotsPath, StringComparison.OrdinalIgnoreCase);

    public static void Use(WebApplication app) => app.Use(Handle);

    /// <summary>Set before anything else runs, so every later branch (redirect, 401, file, API)
    /// goes out with it; a handler that clears headers on an error is the only way to lose it.</summary>
    public static async Task Handle(HttpContext ctx, Func<Task> next)
    {
        ctx.Response.Headers[HeaderName] = HeaderValue;
        var get = HttpMethods.IsGet(ctx.Request.Method);
        if (IsRobots(ctx.Request.Path.Value) && (get || HttpMethods.IsHead(ctx.Request.Method)))
        {
            ctx.Response.ContentType = "text/plain; charset=utf-8";
            ctx.Response.Headers["Cache-Control"] = "public, max-age=3600";
            if (get) await ctx.Response.WriteAsync(RobotsTxt);
            return;
        }
        await next();
    }
}
