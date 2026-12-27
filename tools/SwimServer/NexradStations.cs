using System.Globalization;
using System.Text.Json;

namespace SwimServer;

/// <summary>
/// In-memory cache of the NEXRAD WSR-88D station table. Source:
///   https://www.ncei.noaa.gov/access/homr/file/nexrad-stations.txt
/// The file is fetched on first use and again once the table is a day old. The last good copy is
/// kept on disk, so a restart while NOAA is not answering still has a table. The columns are
/// fixed-width. When that server does not answer, the National Weather Service's own list
/// (api.weather.gov/radar/stations, GeoJSON, no state field) is used instead. The single-image NWS product endpoint we proxy uses
/// the 4-letter ICAO ID lower-cased:
///   https://tgftp.nws.noaa.gov/SL.us008001/DF.of/DC.radar/DS.{prod}/SI.{kxxx}/sn.last
///
/// "Nearest" lookup is a straight great-circle pick of the closest active
/// site to a given lat/lon — the STARS scope uses it to pre-select the
/// local radar for whichever TRACON the user has open.
/// </summary>
public sealed class NexradStations
{
    public sealed record Station(string Icao, string Name, string State, double Lat, double Lon, int ElevFt, string Type);

    const string SourceUrl = "https://www.ncei.noaa.gov/access/homr/file/nexrad-stations.txt";
    const string BackupUrl = "https://api.weather.gov/radar/stations";
    static readonly TimeSpan MaxAge = TimeSpan.FromHours(24);
    /// <summary>Wait between tries, so an outage does not cost every request a full timeout.</summary>
    static readonly TimeSpan RetryAfter = TimeSpan.FromMinutes(1);
    static readonly HttpClient Http = MakeClient();

    readonly string _path;
    readonly Func<Task<string>>[] _sources;
    readonly Func<DateTime> _now;
    readonly object _gate = new();
    volatile Station[] _stations = Array.Empty<Station>();
    DateTime _loadedAt = DateTime.MinValue;
    DateTime _lastTry = DateTime.MinValue;
    Task _refresh = Task.CompletedTask;

    public NexradStations(string path, Func<Task<string>>[]? sources = null, Func<DateTime>? now = null)
    {
        _path = path;
        _sources = sources ?? [() => Http.GetStringAsync(SourceUrl), () => Http.GetStringAsync(BackupUrl)];
        _now = now ?? (() => DateTime.UtcNow);
        LoadSaved();
    }

    static HttpClient MakeClient()
    {
        var c = new HttpClient { Timeout = TimeSpan.FromSeconds(10) };
        c.DefaultRequestHeaders.UserAgent.ParseAdd("SwimServer");   // api.weather.gov refuses requests without one
        return c;
    }

    public IReadOnlyList<Station> All => _stations;
    /// <summary>When NOAA last supplied the table in use, also when it came from the saved copy.</summary>
    public DateTime LoadedAt => _loadedAt;

    /// <summary>
    /// Call before reading the table. Asks NOAA again when the table is old, and waits for the
    /// answer only when there is no table at all.
    /// </summary>
    public Task EnsureAsync()
    {
        lock (_gate)
        {
            var now = _now();
            if (_refresh.IsCompleted && now - _loadedAt > MaxAge && now - _lastTry > RetryAfter)
            {
                _lastTry = now;
                _refresh = RefreshAsync();
            }
            return _stations.Length == 0 ? _refresh : Task.CompletedTask;
        }
    }

    async Task RefreshAsync()
    {
        for (var i = 0; i < _sources.Length; i++)
        {
            var source = i == 0 ? "NOAA" : "the weather.gov backup";
            try
            {
                var text = await _sources[i]();
                var parsed = Parse(text);
                if (parsed.Length == 0) throw new InvalidDataException("no stations in the answer");
                _stations = parsed;
                _loadedAt = _now();
                Console.WriteLine($"[NEXRAD] Loaded {parsed.Length} stations from {source}");
                Save(text);
                return;
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine($"[NEXRAD] station load from {source} failed: {ex.GetType().Name}: {ex.Message}"
                    + (_stations.Length > 0 ? $" (still using the table from {_loadedAt:yyyy-MM-dd HH:mm}Z)" : ""));
            }
        }
    }

    void Save(string text)
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(_path)!);
            var tmp = _path + ".tmp";
            File.WriteAllText(tmp, text);
            File.SetLastWriteTimeUtc(tmp, _loadedAt);
            File.Move(tmp, _path, overwrite: true);
        }
        catch (Exception ex) { Console.Error.WriteLine($"[NEXRAD] station save failed: {ex.Message}"); }
    }

    void LoadSaved()
    {
        try
        {
            if (!File.Exists(_path)) return;
            var parsed = Parse(File.ReadAllText(_path));
            if (parsed.Length == 0) return;
            _stations = parsed;
            _loadedAt = File.GetLastWriteTimeUtc(_path);
            Console.WriteLine($"[NEXRAD] Loaded {parsed.Length} stations from the copy saved {_loadedAt:yyyy-MM-dd HH:mm}Z");
        }
        catch (Exception ex) { Console.Error.WriteLine($"[NEXRAD] saved station copy not read: {ex.Message}"); }
    }

    static Station[] Parse(string text) =>
        text.AsSpan().TrimStart().StartsWith("{") ? ParseGeoJson(text) : ParseFixedWidth(text);

    static Station[] ParseGeoJson(string text)
    {
        using var doc = JsonDocument.Parse(text);
        var rows = new List<Station>();
        if (!doc.RootElement.TryGetProperty("features", out var features)) return [];
        foreach (var f in features.EnumerateArray())
        {
            var p = f.GetProperty("properties");
            var type = p.GetProperty("stationType").GetString() switch
            {
                "WSR-88D" => "NEXRAD",
                "TDWR" => "TDWR",
                _ => null,   // wind profilers
            };
            var icao = p.GetProperty("id").GetString();
            if (type is null || icao?.Length != 4) continue;
            var at = f.GetProperty("geometry").GetProperty("coordinates");   // longitude first
            var meters = p.TryGetProperty("elevation", out var e) && e.TryGetProperty("value", out var v)
                         && v.ValueKind == JsonValueKind.Number ? v.GetDouble() : 0;
            rows.Add(new Station(icao.ToUpperInvariant(), p.GetProperty("name").GetString() ?? "", "",
                at[1].GetDouble(), at[0].GetDouble(), (int)Math.Round(meters / 0.3048), type));
        }
        return rows.ToArray();
    }

    static Station[] ParseFixedWidth(string text)
    {
        var rows = new List<Station>();
        foreach (var rawLine in text.Split('\n'))
        {
            var line = rawLine.TrimEnd('\r');
            // Header / divider / empty rows
            if (line.Length < 100) continue;
            if (line.StartsWith("NCDCID", StringComparison.OrdinalIgnoreCase)) continue;
            if (line.StartsWith("--")) continue;
            // Fixed-width columns from inspection of the divider row in the
            // live NOAA file (each column is [start, end), 0-based):
            //   NCDCID   [  0..  8)
            //   ICAO     [  9.. 13)
            //   WBAN     [ 14.. 19)
            //   NAME     [ 20.. 50)
            //   COUNTRY  [ 51.. 71)
            //   ST       [ 72.. 74)
            //   COUNTY   [ 75..105)
            //   LAT      [106..115)
            //   LON      [116..126)
            //   ELEV     [127..133)
            //   UTC      [134..139)
            //   STNTYPE  [140..190)
            // Previous offsets were off by ~5 which read garbage state/lat/lon
            // and made the "nearest" lookup return random TDWR sites.
            string col(int start, int len) => line.Length >= start + len ? line.Substring(start, len).Trim() : "";
            var icao = col(9, 4);
            var name = col(20, 30);
            var state = col(72, 2);
            var lat = col(106, 9);
            var lon = col(116, 10);
            var elev = col(127, 6);
            var type = col(140, 50);
            if (icao.Length != 4) continue;
            if (!double.TryParse(lat, NumberStyles.Float, CultureInfo.InvariantCulture, out var latD)) continue;
            if (!double.TryParse(lon, NumberStyles.Float, CultureInfo.InvariantCulture, out var lonD)) continue;
            int.TryParse(elev, NumberStyles.Integer, CultureInfo.InvariantCulture, out var elevI);
            // Drop the few non-NEXRAD entries (the file also contains TDWR + others).
            if (!type.Contains("NEXRAD", StringComparison.OrdinalIgnoreCase)
                && !type.Contains("TDWR", StringComparison.OrdinalIgnoreCase))
                continue;
            rows.Add(new Station(icao.ToUpperInvariant(), name, state, latD, lonD, elevI, type));
        }
        return rows.ToArray();
    }

    /// <summary>
    /// Nearest station to the given point. Prefers WSR-88D NEXRAD over TDWR
    /// by default since STARS scope range (usually 50-100nm) exceeds TDWR
    /// coverage (~50nm) and the WSR-88D 248nm sweep matches the imagery
    /// the rest of the page is built around. Pass <paramref name="preferNexrad"/>=false
    /// to allow TDWR if it's truly the closer site (used by a "near terminal"
    /// product mode someday). Returns null only if the table is empty.
    /// </summary>
    public Station? Nearest(double lat, double lon, bool preferNexrad = true)
    {
        if (_stations.Length == 0) return null;
        Station? best = null;
        double bestD = double.MaxValue;
        foreach (var s in _stations)
        {
            // Skip TDWRs in the default mode.
            if (preferNexrad && s.Type.Contains("TDWR", StringComparison.OrdinalIgnoreCase)) continue;
            // Squared planar distance is fine for "nearest of ~150 sites in CONUS".
            var dx = s.Lon - lon;
            var dy = s.Lat - lat;
            var d = dx * dx + dy * dy;
            if (d < bestD) { bestD = d; best = s; }
        }
        // If preferNexrad excluded everything (unlikely with NOAA's table), fall back.
        if (best is null && preferNexrad) return Nearest(lat, lon, preferNexrad: false);
        return best;
    }
}
