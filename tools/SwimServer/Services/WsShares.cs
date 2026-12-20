using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace SwimServer;

/// <summary>
/// Shared TMU workstation setups (/tfm/ws). A setup is the browser's own saved state for the
/// workstation and its tools: the window layout (tfmws.v1) plus each tool's settings (TSD view and
/// filters, NAS Monitor alert levels, TGUI and PGUI window positions, IDST, EDST, FDIO...), all
/// localStorage strings. The workstation sends them here and gets a short hex code; anyone who
/// opens /tfm/ws?share=CODE gets the same keys written into their own browser.
///
/// No real TMU has this: it is ours, for passing a view between people.
///
/// The code is the start of the SHA-256 of the stored setup, so the same setup shared twice gives
/// the same code. 8 hex characters, lengthened only when a different setup already holds them.
/// Only keys under <see cref="Prefixes"/> are kept, so a share cannot carry anything else the
/// browser holds for this site (sign-in, LADD reveal, other pages).
/// </summary>
sealed class WsShareStore
{
    /// <summary>localStorage keys the workstation and its tools write. Anything else is dropped.</summary>
    public static readonly string[] Prefixes =
    {
        "tfmws.", "tsd2.", "tsd2apt.", "tsdmon.", "tfm.tracons.", "tfm.sectorAlert.",
        "tgui.", "pgui.", "idst.", "tbfm-", "tbfm.", "tfdm.watch.", "edst.", "fdio.", "drt.",
    };

    public const int MaxBytes = 512 * 1024;
    public const int MaxKeys = 400;
    static readonly Regex IdRx = new("^[0-9a-f]{8,16}$", RegexOptions.Compiled);

    readonly string _dir;
    readonly int _maxFiles;
    readonly object _gate = new();

    public WsShareStore(string dir, int maxFiles = 5000)
    {
        _dir = dir;
        _maxFiles = maxFiles;
        Directory.CreateDirectory(dir);
    }

    public static bool Allowed(string key) =>
        key.Length <= 200 && Prefixes.Any(p => key.StartsWith(p, StringComparison.Ordinal));

    /// <summary>
    /// Stores <c>{"keys": {name: value, ...}}</c> and returns its code, or an error. Values must be
    /// strings (localStorage holds nothing else). Keys outside the prefixes are dropped; a setup
    /// with no workstation layout is refused, since opening it would show an empty desk.
    /// </summary>
    public (string? Id, string? Error) Save(string body)
    {
        if (body.Length > MaxBytes) return (null, "setup too large");
        var keys = new SortedDictionary<string, string>(StringComparer.Ordinal);
        try
        {
            using var doc = JsonDocument.Parse(body);
            if (doc.RootElement.ValueKind != JsonValueKind.Object
                || !doc.RootElement.TryGetProperty("keys", out var k) || k.ValueKind != JsonValueKind.Object)
                return (null, "expected {\"keys\": {...}}");
            foreach (var p in k.EnumerateObject())
            {
                if (p.Value.ValueKind != JsonValueKind.String) return (null, "values must be strings");
                if (Allowed(p.Name)) keys[p.Name] = p.Value.GetString()!;
            }
        }
        catch (JsonException) { return (null, "malformed JSON"); }
        if (!keys.ContainsKey("tfmws.v1")) return (null, "no workstation layout (tfmws.v1)");
        if (keys.Count > MaxKeys) return (null, "too many keys");

        var json = JsonSerializer.Serialize(new { v = 1, keys });
        var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(json))).ToLowerInvariant();
        lock (_gate)
        {
            for (int len = 8; len <= 16; len += 2)
            {
                var id = hash[..len];
                var path = PathFor(id);
                if (File.Exists(path))
                {
                    if (File.ReadAllText(path) != json) continue;   // a different setup holds this code
                    File.SetLastWriteTimeUtc(path, DateTime.UtcNow);
                    return (id, null);
                }
                var tmp = path + ".tmp";
                File.WriteAllText(tmp, json);
                File.Move(tmp, path, true);
                Prune();
                return (id, null);
            }
        }
        return (null, "no free code");
    }

    /// <summary>The stored setup for a code, or null. Opening a share keeps it from being pruned.</summary>
    public string? Load(string id)
    {
        id = (id ?? "").Trim().ToLowerInvariant();
        if (!IdRx.IsMatch(id)) return null;
        var path = PathFor(id);
        lock (_gate)
        {
            if (!File.Exists(path)) return null;
            try { File.SetLastWriteTimeUtc(path, DateTime.UtcNow); } catch (IOException) { /* still readable */ }
            return File.ReadAllText(path);
        }
    }

    string PathFor(string id) => Path.Combine(_dir, id + ".json");

    /// <summary>Over the cap, the setups opened or saved least recently go first.</summary>
    void Prune()
    {
        var files = new DirectoryInfo(_dir).GetFiles("*.json");
        if (files.Length <= _maxFiles) return;
        foreach (var f in files.OrderBy(f => f.LastWriteTimeUtc).Take(files.Length - _maxFiles))
            try { f.Delete(); } catch (IOException) { /* next time */ }
    }
}
