using System.Diagnostics;
using System.Text.RegularExpressions;

namespace SwimServer;

/// <summary>
/// When each page was last changed, for the "updated" line on the home page's cards.
///
/// A page is named by a key relative to wwwroot: a directory ("eram") or a file stem inside one
/// ("tfm/advisories" covers tfm/advisories.html/.js/.css). The answer is the commit time of the
/// newest commit touching any matching file, from ONE git log over wwwroot cached for 10 minutes,
/// because the Pi's checkout gives every file the same mtime on a fresh clone. Without git (or
/// for a key git never touched) it falls back to the newest file mtime.
/// </summary>
static class PageUpdates
{
    private static readonly object _lock = new();
    private static List<(DateTimeOffset when, string[] files)> _log = new();
    private static DateTime _readAt = DateTime.MinValue;

    private static readonly Regex KeyShape =
        new("^[a-z0-9][a-z0-9_-]*(/[a-z0-9][a-z0-9_-]*)?$", RegexOptions.Compiled);

    public static bool ValidKey(string key) => key.Length <= 40 && KeyShape.IsMatch(key);

    /// <summary>Does a path relative to wwwroot belong to this page key?</summary>
    public static bool Matches(string rel, string key) =>
        rel == key
        || rel.StartsWith(key + "/", StringComparison.Ordinal)
        || (rel.StartsWith(key + ".", StringComparison.Ordinal) && rel.IndexOf('/', key.Length) < 0);

    public static Dictionary<string, string?> Get(string repoRoot, string webRoot, IEnumerable<string> keys)
    {
        var want = keys.Where(ValidKey).Distinct().Take(60).ToList();
        var log = ReadLog(repoRoot, webRoot);
        var result = new Dictionary<string, string?>();
        foreach (var key in want)
        {
            DateTimeOffset? when = null;
            foreach (var (t, files) in log)   // newest first
                if (files.Any(f => Matches(f, key))) { when = t; break; }
            when ??= NewestMtime(webRoot, key);
            result[key] = when?.ToString("o");
        }
        return result;
    }

    private static DateTimeOffset? NewestMtime(string webRoot, string key)
    {
        try
        {
            var full = Path.Combine(webRoot, key.Replace('/', Path.DirectorySeparatorChar));
            IEnumerable<string> files;
            if (Directory.Exists(full))
                files = Directory.EnumerateFiles(full, "*", SearchOption.AllDirectories);
            else
            {
                var dir = Path.GetDirectoryName(full)!;
                if (!Directory.Exists(dir)) return null;
                files = Directory.EnumerateFiles(dir, Path.GetFileName(full) + ".*");
            }
            DateTime newest = DateTime.MinValue;
            foreach (var f in files) newest = new[] { newest, File.GetLastWriteTimeUtc(f) }.Max();
            return newest == DateTime.MinValue ? null : new DateTimeOffset(newest, TimeSpan.Zero);
        }
        catch { return null; }
    }

    private static List<(DateTimeOffset, string[])> ReadLog(string repoRoot, string webRoot)
    {
        lock (_lock)
        {
            if ((DateTime.UtcNow - _readAt).TotalMinutes < 10) return _log;
            _readAt = DateTime.UtcNow;   // also on failure, so a missing git is not retried per request
            try
            {
                var relWeb = Path.GetRelativePath(repoRoot, webRoot).Replace('\\', '/');
                if (relWeb.StartsWith("..")) return _log;
                var text = RunGit(repoRoot, $"log --format=@%cI --name-only -n 4000 -- {relWeb}");
                _log = Parse(text, relWeb + "/");
            }
            catch { /* keep last good log */ }
            return _log;
        }
    }

    /// <summary>Parse `git log --format=@%cI --name-only` into (time, paths relative to wwwroot).</summary>
    internal static List<(DateTimeOffset, string[])> Parse(string text, string prefix)
    {
        var list = new List<(DateTimeOffset, string[])>();
        DateTimeOffset? cur = null;
        var files = new List<string>();
        void Flush()
        {
            if (cur != null && files.Count > 0) list.Add((cur.Value, files.ToArray()));
            files.Clear();
        }
        foreach (var raw in text.Split('\n'))
        {
            var line = raw.Trim();
            if (line.Length == 0) continue;
            if (line[0] == '@')
            {
                Flush();
                cur = DateTimeOffset.TryParse(line[1..], out var t) ? t : null;
            }
            else if (line.StartsWith(prefix, StringComparison.Ordinal))
                files.Add(line[prefix.Length..]);
        }
        Flush();
        return list;
    }

    private static string RunGit(string dir, string args)
    {
        var psi = new ProcessStartInfo("git", args)
        {
            WorkingDirectory = dir,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true,
        };
        using var p = Process.Start(psi)!;
        var output = p.StandardOutput.ReadToEnd();
        p.WaitForExit(10000);
        return output;
    }
}
