using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Http;

namespace SwimServer;

/// <summary>
/// The host-scoped private gate (SWIM_GATE_HOST / USER / PASS), plus the two things HTTP Basic
/// Auth alone could not give the app and the installed PWA:
/// <list type="bullet">
/// <item>A <b>session cookie</b>, set whenever a request proves the login (by Basic Auth or by the
/// form). An Android WebView never shows a Basic Auth prompt, it just renders the 401, so the app
/// signs in once through <c>/gate/login</c> and the cookie carries it after that.</item>
/// <item>A short list of <b>public paths</b>: the web manifest, the service worker, the app icons
/// and the login page itself. None carries any traffic data, and a browser fetches the manifest
/// and the worker without credentials, so behind the gate they would 401 and the site could
/// never be installed.</item>
/// </list>
/// The cookie value is an HMAC of the user name keyed by the password, so it holds no secret,
/// cannot be forged without the password, and every issued cookie stops working when the
/// password is changed.
/// </summary>
public sealed class AccessGate
{
    public const string CookieName = "swgate";
    public const string LoginPath = "/gate/login";
    /// <summary>Appended to the User-Agent by the Android shell (capacitor.config.json).</summary>
    public const string AppUaMarker = "SwimReaderApp";

    readonly string _host, _user, _pass, _token;

    public AccessGate(string host, string user, string pass)
    {
        _host = host; _user = user; _pass = pass;
        _token = Token(user, pass);
    }

    /// <summary>Null unless all three variables are set: unset means no gate.</summary>
    public static AccessGate? FromEnvironment()
    {
        var h = Environment.GetEnvironmentVariable("SWIM_GATE_HOST");
        var u = Environment.GetEnvironmentVariable("SWIM_GATE_USER");
        var p = Environment.GetEnvironmentVariable("SWIM_GATE_PASS");
        return string.IsNullOrWhiteSpace(h) || string.IsNullOrWhiteSpace(u) || string.IsNullOrWhiteSpace(p)
            ? null : new AccessGate(h, u, p);
    }

    internal static string Token(string user, string pass)
    {
        using var h = new HMACSHA256(Encoding.UTF8.GetBytes(pass));
        var mac = h.ComputeHash(Encoding.UTF8.GetBytes("swgate:" + user.ToLowerInvariant()));
        return Convert.ToBase64String(mac).TrimEnd('=').Replace('+', '-').Replace('/', '_');
    }

    public bool Applies(HttpContext ctx) =>
        string.Equals(ctx.Request.Host.Host, _host, StringComparison.OrdinalIgnoreCase);

    /// <summary>Paths that answer without a login. Exact paths only, plus the icon folder.</summary>
    public static bool IsPublic(string? path)
    {
        if (string.IsNullOrEmpty(path)) return false;
        return path.Equals(LoginPath, StringComparison.OrdinalIgnoreCase)
            || path.Equals("/manifest.webmanifest", StringComparison.OrdinalIgnoreCase)
            || path.Equals("/sw.js", StringComparison.OrdinalIgnoreCase)
            || path.Equals("/offline.html", StringComparison.OrdinalIgnoreCase)
            || path.Equals("/favicon.ico", StringComparison.OrdinalIgnoreCase)
            || (path.StartsWith("/icons/", StringComparison.OrdinalIgnoreCase) && !path.Contains(".."));
    }

    public bool CheckCredentials(string? user, string? pass) =>
        user is not null && pass is not null
        && string.Equals(user, _user, StringComparison.OrdinalIgnoreCase)
        && FixedEquals(pass, _pass);

    public bool CheckBasic(string? header)
    {
        if (header is null || !header.StartsWith("Basic ", StringComparison.OrdinalIgnoreCase)) return false;
        try
        {
            var decoded = Encoding.UTF8.GetString(Convert.FromBase64String(header[6..].Trim()));
            var sep = decoded.IndexOf(':');
            return sep >= 0 && CheckCredentials(decoded[..sep], decoded[(sep + 1)..]);
        }
        catch { return false; }   // malformed header: not authorized
    }

    public bool CheckCookie(string? value) => value is not null && FixedEquals(value, _token);

    static bool FixedEquals(string a, string b) =>
        CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(a), Encoding.UTF8.GetBytes(b));

    public void IssueCookie(HttpContext ctx) =>
        ctx.Response.Cookies.Append(CookieName, _token, new CookieOptions
        {
            HttpOnly = true,
            Secure = ctx.Request.IsHttps || ctx.Request.Headers.ContainsKey("CF-Visitor"),
            SameSite = SameSiteMode.Lax,
            MaxAge = TimeSpan.FromDays(365),
            Path = "/",
        });

    /// <summary>
    /// A request with no login. The app and anything asking for a page get the login form,
    /// because a WebView cannot show a Basic Auth prompt; everything else keeps the 401 and the
    /// prompt a desktop browser expects.
    /// </summary>
    public static bool WantsLoginPage(HttpRequest req) =>
        req.Headers.UserAgent.ToString().Contains(AppUaMarker, StringComparison.Ordinal);

    /// <summary>Only same-site relative paths may be a post-login destination.</summary>
    public static string SafeReturn(string? r) =>
        !string.IsNullOrEmpty(r) && r.StartsWith('/') && !r.StartsWith("//") && !r.StartsWith("/\\")
            ? r : "/";

    public static string LoginHtml(string ret, bool failed) =>
        $$"""
        <!doctype html><html lang="en"><head><meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
        <meta name="theme-color" content="#0b0d10"><title>Sign in</title>
        <link rel="manifest" href="/manifest.webmanifest">
        <style>
          html,body{margin:0;height:100%;background:#0b0d10;color:#cccc44;font:16px system-ui,sans-serif}
          main{max-width:340px;margin:0 auto;padding:18vh 20px 20px}
          h1{font-size:20px;letter-spacing:.08em;margin:0 0 18px}
          label{display:block;font-size:13px;color:#999;margin:14px 0 4px}
          input{width:100%;box-sizing:border-box;padding:12px;font-size:16px;background:#15181d;color:#eee;
                border:1px solid #333;border-radius:6px}
          button{margin-top:22px;width:100%;padding:13px;font-size:16px;background:#cccc44;color:#111;
                 border:0;border-radius:6px;font-weight:600}
          .err{color:#ff6b6b;font-size:14px;margin-top:12px}
        </style></head><body><main>
        <h1>SIGN IN</h1>
        <form method="post" action="{{LoginPath}}">
          <input type="hidden" name="r" value="{{System.Net.WebUtility.HtmlEncode(ret)}}">
          <label for="u">User</label><input id="u" name="u" autocomplete="username" autocapitalize="none" required>
          <label for="p">Password</label><input id="p" name="p" type="password" autocomplete="current-password" required>
          <button type="submit">Sign in</button>
          {{(failed ? "<div class=\"err\">Wrong user or password.</div>" : "")}}
        </form></main></body></html>
        """;
}
