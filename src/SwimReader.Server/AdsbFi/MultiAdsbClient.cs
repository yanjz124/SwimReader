using System.Text.Json;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace SwimReader.Server.AdsbFi;

/// <summary>
/// Round-robin ADS-B client that queries adsb.fi, adsb.lol, and airplanes.live.
/// All three APIs share the same v2 response format.
/// Each API is rate-limited to 1 req/sec independently, giving ~3 req/sec aggregate.
/// On failure, the next API in rotation is tried.
/// </summary>
public sealed class MultiAdsbClient
{
    private readonly IHttpClientFactory _httpClientFactory;
    private readonly ILogger<MultiAdsbClient> _logger;
    private readonly AdsbSource[] _sources;
    private int _nextSource;

    public MultiAdsbClient(
        IHttpClientFactory httpClientFactory,
        ILogger<MultiAdsbClient> logger)
    {
        _httpClientFactory = httpClientFactory;
        _logger = logger;

        _sources =
        [
            new AdsbSource("AdsbFi",         "https://opendata.adsb.fi/api/"),
            new AdsbSource("AdsbLol",         "https://api.adsb.lol/"),
            new AdsbSource("AirplanesLive",   "https://api.airplanes.live/"),
        ];
    }

    /// <summary>
    /// Query by ICAO hex address (Mode S code). Tries current source, falls back to others.
    /// </summary>
    public Task<AdsbFiAircraft?> GetByHexAsync(string hex, CancellationToken ct)
        => QuerySingleAsync($"v2/hex/{hex}", ct);

    /// <summary>
    /// Query by callsign. Tries current source, falls back to others.
    /// </summary>
    public Task<AdsbFiAircraft?> GetByCallsignAsync(string callsign, CancellationToken ct)
        => QuerySingleAsync($"v2/callsign/{callsign}", ct);

    /// <summary>
    /// Query by squawk code. Returns all matching aircraft.
    /// </summary>
    public Task<IReadOnlyList<AdsbFiAircraft>> GetBySquawkAsync(string squawk, CancellationToken ct)
        => QueryListAsync($"v2/sqk/{squawk}", ct);

    /// <summary>
    /// Query by geographic location (lat/lon/radius). Uses adsb.fi v3 endpoint (others don't support geo).
    /// Falls back through sources that support it.
    /// </summary>
    public async Task<IReadOnlyList<AdsbFiAircraft>> GetByLocationAsync(
        double lat, double lon, int radiusNm, CancellationToken ct)
    {
        // Each source speaks its own geo dialect.
        var paths = new[]
        {
            ("AdsbFi", $"v3/lat/{lat:F6}/lon/{lon:F6}/dist/{radiusNm}"),
            ("AirplanesLive", $"v2/point/{lat:F6}/{lon:F6}/{radiusNm}"),
            ("AdsbLol", $"v2/lat/{lat:F6}/lon/{lon:F6}/dist/{radiusNm}"),
        };

        // ROTATE which source goes first. Every rate limiter here is per-source, so trying
        // adsb.fi first every time funnelled all 20 region queries through one 1.1 s gate and
        // serialized a refresh that the other two APIs could have been sharing. Rotating
        // spreads them three ways while keeping the others as fallbacks, so a refresh costs
        // about a third of the wall time and no source sees more than its share.
        var start = (Interlocked.Increment(ref _nextSource) - 1) % paths.Length;
        if (start < 0) start += paths.Length;
        paths = Enumerable.Range(0, paths.Length).Select(i => paths[(start + i) % paths.Length]).ToArray();

        // Sources currently refusing us go to the back rather than taking a turn at the front.
        var now = DateTime.UtcNow;
        paths = paths.OrderBy(p => _sources.First(s => s.Name == p.Item1).DisabledUntil > now ? 1 : 0).ToArray();

        foreach (var (sourceName, path) in paths)
        {
            var source = _sources.First(s => s.Name == sourceName);
            var result = await FetchListAsync(source, path, ct);
            if (result is not null)
                return result;
        }

        return [];
    }

    private async Task<AdsbFiAircraft?> QuerySingleAsync(string path, CancellationToken ct)
    {
        // Try up to all 3 sources
        for (var attempt = 0; attempt < _sources.Length; attempt++)
        {
            var source = NextSource();
            var result = await FetchAsync(source, path, ct);
            if (result is not null)
                return result.Aircraft?.FirstOrDefault();
        }
        return null;
    }

    private async Task<IReadOnlyList<AdsbFiAircraft>> QueryListAsync(string path, CancellationToken ct)
    {
        for (var attempt = 0; attempt < _sources.Length; attempt++)
        {
            var source = NextSource();
            var result = await FetchListAsync(source, path, ct);
            if (result is not null)
                return result;
        }
        return [];
    }

    private async Task<IReadOnlyList<AdsbFiAircraft>?> FetchListAsync(
        AdsbSource source, string path, CancellationToken ct)
    {
        var result = await FetchAsync(source, path, ct);
        return result?.Aircraft;
    }

    private async Task<AdsbFiResponse?> FetchAsync(AdsbSource source, string path, CancellationToken ct)
    {
        // A source that has refused us (no API key, daily quota spent) is skipped without
        // touching its rate limiter. Trying it anyway cost a 1.1 s slot per attempt for a
        // request certain to fail, ahead of the fallback that then did the real work.
        if (source.DisabledUntil > DateTime.UtcNow)
        {
            Interlocked.Increment(ref source.Skipped);
            return null;
        }

        await source.RateLimiter.WaitAsync(ct);
        try
        {
            var elapsed = DateTime.UtcNow - source.LastRequest;
            if (elapsed < TimeSpan.FromMilliseconds(1100))
                await Task.Delay(TimeSpan.FromMilliseconds(1100) - elapsed, ct);

            var client = _httpClientFactory.CreateClient(source.Name);
            var response = await client.GetAsync(path, ct);
            source.LastRequest = DateTime.UtcNow;

            if (!response.IsSuccessStatusCode)
            {
                NoteFailure(source, response, path);
                return null;
            }

            var stream = await response.Content.ReadAsStreamAsync(ct);
            var parsed = await JsonSerializer.DeserializeAsync<AdsbFiResponse>(stream, cancellationToken: ct);
            if (parsed?.Aircraft is { } list)
                StampPositionTimes(list, parsed.Now, DateTime.UtcNow);
            Interlocked.Increment(ref source.Ok);
            return parsed;
        }
        catch (TaskCanceledException) when (ct.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            var n = Interlocked.Increment(ref source.Failed);
            source.LastError = ex.GetType().Name + ": " + ex.Message;
            source.LastErrorAt = DateTime.UtcNow;
            if (n == 1 || n % 100 == 0)
                _logger.LogWarning("ADS-B source {Source} request failed ({Count} so far): {Error}",
                    source.Name, n, source.LastError);
            return null;
        }
        finally
        {
            source.RateLimiter.Release();
        }
    }

    /// <summary>
    /// Give every aircraft the time its position was true: the response's own clock
    /// (<c>now</c>) minus <c>seen_pos</c>. Matching moves each candidate forward from that time
    /// to the TRACON track's, which is what lets a 1.5 NM gate work against a sweep that is held
    /// for a whole refresh interval.
    ///
    /// <para><c>now</c> is milliseconds since the epoch in the readsb v2 format all three APIs
    /// serve; seconds are accepted too. If it is missing or more than five minutes from our own
    /// clock it is not trusted and our receipt time stands in for it, which only ever makes a
    /// position look a little fresher than it is.</para>
    /// </summary>
    internal static void StampPositionTimes(IEnumerable<AdsbFiAircraft> aircraft, double? now, DateTime receivedUtc)
    {
        var serverNow = receivedUtc;
        if (now is > 0)
        {
            var ms = now.Value > 1e11 ? now.Value : now.Value * 1000;
            var t = DateTime.UnixEpoch.AddMilliseconds(ms);
            if (Math.Abs((t - receivedUtc).TotalMinutes) <= 5) serverNow = t;
        }
        foreach (var ac in aircraft)
        {
            if (!ac.Lat.HasValue || !ac.Lon.HasValue) continue;
            var age = ac.SeenPos ?? ac.Seen ?? 0;
            if (age < 0) age = 0;
            ac.PositionTime = serverNow.AddSeconds(-age);
        }
    }

    /// <summary>
    /// Record a non-2xx answer, and take the source out of rotation when it has told us to go
    /// away. Measured on the Pi (2026-12-18): airplanes.live answers every request with
    /// 403 "Missing or invalid API key", and adsb.lol enforces 500 requests per DAY
    /// (<c>x-ratelimit-limit: 500;w=86400</c>), which this service spends in minutes. Both were
    /// logged at Debug, so the journal showed nothing while two of the three sources were dead and
    /// every region fetch funnelled through adsb.fi's one 1.1 s gate, stretching the 60 s refresh
    /// to 44-164 s.
    /// </summary>
    private void NoteFailure(AdsbSource source, HttpResponseMessage response, string path)
    {
        var n = Interlocked.Increment(ref source.Failed);
        var code = (int)response.StatusCode;
        source.LastError = $"HTTP {code}";
        source.LastErrorAt = DateTime.UtcNow;

        TimeSpan? backoff = code switch
        {
            401 or 403 => AuthBackoff,
            429 => RateLimitBackoff(response),
            _ => null,
        };
        if (backoff is { } b)
        {
            var wasDisabled = source.DisabledUntil > DateTime.UtcNow;
            source.DisabledUntil = DateTime.UtcNow + b;
            if (!wasDisabled)
                _logger.LogWarning(
                    "ADS-B source {Source} returned {Status}; out of rotation for {Minutes:F0} min",
                    source.Name, code, b.TotalMinutes);
        }
        else if (n == 1 || n % 100 == 0)
        {
            _logger.LogWarning("ADS-B source {Source} returned {Status} for {Path} ({Count} failures so far)",
                source.Name, code, path, n);
        }
    }

    private static readonly TimeSpan AuthBackoff = TimeSpan.FromHours(1);

    /// <summary>How long a 429 asks us to wait: Retry-After, else the quota reset in
    /// <c>x-ratelimit-reset</c> (seconds), else five minutes. Capped at a day.</summary>
    internal static TimeSpan RateLimitBackoff(HttpResponseMessage response)
    {
        if (response.Headers.RetryAfter?.Delta is { } d && d > TimeSpan.Zero)
            return Cap(d);
        if (response.Headers.RetryAfter?.Date is { } date && date > DateTimeOffset.UtcNow)
            return Cap(date - DateTimeOffset.UtcNow);
        if (response.Headers.TryGetValues("x-ratelimit-reset", out var vals) &&
            double.TryParse(vals.FirstOrDefault(), System.Globalization.NumberStyles.Float,
                System.Globalization.CultureInfo.InvariantCulture, out var secs) && secs > 0)
            return Cap(TimeSpan.FromSeconds(secs));
        return TimeSpan.FromMinutes(5);

        static TimeSpan Cap(TimeSpan t) => t > TimeSpan.FromDays(1) ? TimeSpan.FromDays(1) : t;
    }

    /// <summary>Per-source health for GET /diag.</summary>
    public object Stats() => _sources.Select(s => new
    {
        source = s.Name,
        ok = Interlocked.Read(ref s.Ok),
        failed = Interlocked.Read(ref s.Failed),
        skippedWhileDisabled = Interlocked.Read(ref s.Skipped),
        disabledUntil = s.DisabledUntil > DateTime.UtcNow ? s.DisabledUntil.ToString("o") : null,
        lastError = s.LastError,
        lastErrorAt = s.LastErrorAt == default ? null : s.LastErrorAt.ToString("o"),
    }).ToList();

    private AdsbSource NextSource()
    {
        var idx = Interlocked.Increment(ref _nextSource);
        return _sources[((idx - 1) % _sources.Length + _sources.Length) % _sources.Length];
    }

    private sealed class AdsbSource(string name, string baseUrl)
    {
        public string Name { get; } = name;
        public string BaseUrl { get; } = baseUrl;
        public SemaphoreSlim RateLimiter { get; } = new(1, 1);
        public DateTime LastRequest { get; set; } = DateTime.MinValue;
        public DateTime DisabledUntil;
        public long Ok, Failed, Skipped;
        public string? LastError;
        public DateTime LastErrorAt;
    }
}
