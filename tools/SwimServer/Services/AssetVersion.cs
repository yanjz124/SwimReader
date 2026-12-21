using System.Text.RegularExpressions;

namespace SwimServer;

/// <summary>
/// Rewrites the <c>?v=</c> cache-buster on a page's own script/style tags so a deployed asset
/// change actually reaches a returning browser.
///
/// <para><b>Why this is its own class with a test.</b> The STARS pages computed a version from the
/// newest asset mtime and stamped it in with this pattern:</para>
/// <code>(src|href)="([\w.-]+\.(?:js|css))"</code>
/// <para>which requires the closing quote <i>immediately</i> after <c>.js</c>/<c>.css</c>. Every
/// tag in <c>scope.html</c> already carried a hand-maintained version — <c>scope.js?v=68</c> — so
/// the pattern matched nothing and the rewrite was a no-op. The page kept serving the literal
/// <c>?v=68</c>, and because that URL never changed, **every edit to scope.js was invisible to any
/// browser that had already loaded it.** Fixes shipped, verified, and then "didn't work" for the
/// one person whose cache was warm.</para>
///
/// <para>It also missed <c>/shared/replay-bar.css</c> and friends outright: <c>[\w.-]</c> has no
/// <c>/</c>, so rooted paths were never stamped at all.</para>
///
/// <para><b>The trap worth naming:</b> a fresh headless browser has an empty cache, so it fetches
/// whatever the HTML says and shows the new behavior. Browser-based verification therefore
/// *cannot* detect this class of bug — it looks like a pass every time. Check the emitted tag, not
/// just the rendered result.</para>
/// </summary>
internal static class AssetVersion
{
    // Local assets only, with or without an existing query string:
    //   src="scope.js"            href="scope.css?v=4"       src="/shared/disclaimer.js?v=2"
    // The class excludes ':' so an absolute https:// URL can never match, and the optional
    // (\?[^"]*)? is what lets an already-stamped tag be re-stamped instead of skipped.
    private static readonly Regex Tag = new(
        "(src|href)=\"(/?(?:[\\w.-]+/)*[\\w.-]+\\.(?:js|css))(\\?[^\"]*)?\"",
        RegexOptions.Compiled | RegexOptions.IgnoreCase);

    /// <summary>
    /// Replace every local .js/.css version in <paramref name="html"/> with <paramref name="ver"/>,
    /// discarding whatever query the tag carried. The served version is therefore always the
    /// newest asset mtime, and the numbers written in the HTML are inert — which is the point:
    /// nobody has to remember to bump them, and forgetting can no longer serve stale code.
    /// </summary>
    public static string Stamp(string html, long ver) =>
        Tag.Replace(html, m => $"{m.Groups[1].Value}=\"{m.Groups[2].Value}?v={ver}\"");

    /// <summary>
    /// The version a page's tags get: the newest .js/.css mtime (as ticks) in the page's own
    /// folder, <c>shared/</c>, and every folder a rooted tag on the page points into
    /// (<c>/tbfm/map.js</c> from a TFM page). The fallback for a tag <see cref="StampFiles"/>
    /// cannot resolve to a file.
    /// </summary>
    public static long VersionFor(string html, string webRoot, string pageDir)
    {
        var dirs = new HashSet<string>(StringComparer.Ordinal) { pageDir, Path.Combine(webRoot, "shared") };
        foreach (Match m in Tag.Matches(html))
        {
            var path = m.Groups[2].Value;
            if (!path.StartsWith('/')) continue;
            var dir = Path.GetDirectoryName(Path.Combine(webRoot, path.TrimStart('/')));
            if (dir != null) dirs.Add(dir);
        }
        long ver = 0;
        foreach (var d in dirs)
        {
            if (!Directory.Exists(d)) continue;
            foreach (var f in Directory.EnumerateFiles(d))
                if (f.EndsWith(".js", StringComparison.Ordinal) || f.EndsWith(".css", StringComparison.Ordinal))
                    ver = Math.Max(ver, File.GetLastWriteTimeUtc(f).Ticks);
        }
        return ver;
    }

    /// <summary>
    /// Stamp each tag with <b>its own file's</b> mtime (ticks), resolving rooted paths against
    /// <paramref name="webRoot"/> and relative ones against <paramref name="pageDir"/>. A tag whose
    /// file cannot be found (a page with a &lt;base href&gt;, a generated asset) gets the folder
    /// version from <see cref="VersionFor"/>. Per-file stamps are what make a year-long cache
    /// safe: the URL changes exactly when that file does.
    /// </summary>
    public static string StampFiles(string html, string webRoot, string pageDir)
    {
        long? fallback = null;
        return Tag.Replace(html, m =>
        {
            var path = m.Groups[2].Value;
            var full = path.StartsWith('/')
                ? Path.Combine(webRoot, path.TrimStart('/'))
                : Path.Combine(pageDir, path);
            long ver = File.Exists(full)
                ? File.GetLastWriteTimeUtc(full).Ticks
                : fallback ??= VersionFor(html, webRoot, pageDir);
            return $"{m.Groups[1].Value}=\"{path}?v={ver}\"";
        });
    }

    /// <summary>
    /// Serve a wwwroot page (<paramref name="relPath"/> like <c>"tdls/airport.html"</c>) with its
    /// tags stamped per file. The page itself is never cached (<c>no-cache</c>), so the stamps it
    /// carries are always current.
    /// </summary>
    public static async Task ServePage(HttpContext c, string webRoot, string relPath)
    {
        var full = Path.Combine(webRoot, relPath);
        var html = await File.ReadAllTextAsync(full);
        c.Response.Headers.CacheControl = "no-cache";
        c.Response.ContentType = "text/html; charset=utf-8";
        await c.Response.WriteAsync(StampFiles(html, webRoot, Path.GetDirectoryName(full)!));
    }

    /// <summary>
    /// True when a static-file request's <c>?v=</c> is that file's own mtime in ticks, i.e. the
    /// URL names one exact build of the file and may be cached for a year. Anything else (a
    /// hand-kept <c>?v=4</c>, or a folder-wide version that some other file set) stays
    /// <c>no-cache</c>: the file could change while that URL stays the same.
    /// </summary>
    public static bool IsStamped(string? v, long fileTicks) =>
        long.TryParse(v, System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out var t)
        && t == fileTicks;
}
