using System.Collections.Concurrent;
using System.IO.Compression;
using System.Text.Json;

namespace SwimServer;

/// <summary>
/// Traffic heatmap per facility: every recorded position over a time window, drawn as dots and
/// colored by what the aircraft was doing (inbound / outbound / helicopter / other) or by altitude.
///
/// The positions come from the replay recordings we already keep, so nothing new is recorded:
///   STARS   replay/tais/{facility}/{hour}   one TRACON per directory
///   ASDE-X  replay/asdex/{airport}/{hour}   one airport per directory
///   ERAM    replay/eram/{hour}              the whole NAS in one file; filtered to an ARTCC by
///                                           the reporting (else controlling) facility
///
/// Reading a recording is the expensive part: a busy TRACON hour is ~200 MB of JSON and an ERAM
/// hour carries every flight in the country. So each CLOSED hour is reduced once to per-track
/// points sampled every few seconds and cached to heatmap-cache/, and a request only stitches
/// cached hours together. Building runs one hour at a time behind a gate, capped per request,
/// and the response says how many hours are still pending so the page can ask again. The hour in
/// progress is never cached, since it is still being written.
/// </summary>
static class HeatmapRoutes
{
    // Seconds between kept points for one track. Roughly each source's own update cadence, so a
    // straight leg is a dotted line rather than a smear, and a circling helicopter still shows
    // its circles.
    private static readonly Dictionary<string, int> StepSec = new()
    {
        ["stars"] = 5, ["asdex"] = 3, ["eram"] = 12,
    };
    private static readonly Dictionary<string, int> MaxHours = new()
    {
        ["stars"] = 48, ["asdex"] = 24, ["eram"] = 12,
    };
    private const int MaxBuildsPerRequest = 6;     // uncached hours built per request
    private const int MaxPoints = 750_000;         // per response; thinned evenly above this
    // Bump when Trk gains a field: an older cache file would deserialize with it null and quietly
    // hide that traffic from every filter on it. Old versions age out with PruneCache.
    private const string CacheVersion = "v5";

    private static readonly string[] Artccs =
    {
        "ZAB","ZAN","ZAU","ZBW","ZDC","ZDV","ZFW","ZHN","ZHU","ZID","ZJX","ZKC",
        "ZLA","ZLC","ZMA","ZME","ZMP","ZNY","ZOA","ZOB","ZSE","ZSU","ZTL","ZUA",
    };

    // ICAO type designators for common helicopters. Neither TAIS, ASDE-X nor SFDPS says "this is
    // a rotorcraft", so this is a list, and an unlisted type simply falls into "other".
    internal static readonly HashSet<string> HeliTypes = new(StringComparer.OrdinalIgnoreCase)
    {
        "R22","R44","R66","B06","B06T","B407","B412","B427","B429","B430","B47G","B505","B212",
        "B222","B230","BK17","AS32","AS50","AS55","AS65","AS3B","A109","A119","A139","A149",
        "A169","A189","EC20","EC25","EC30","EC35","EC45","EC55","EC75","H160","H175","S76",
        "S92","S61","S64","S70","H60","UH1","UH1Y","H1","H47","H53","H64","H72","MD52","MD60",
        "H500","EN28","EN48","EXPL","AW09","GAZL","LYNX","PUMA","SUCO",
    };

    private static readonly SemaphoreSlim BuildGate = new(1, 1);
    private static readonly JsonSerializerOptions CacheJson = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase };
    private static string _replayDir = "", _cacheDir = "";

    /// <summary>One track's points within one hour. P is flat [lat*1e5, lon*1e5, altHundreds|-1, ...].
    /// The identity fields are kept raw rather than reduced to a color, so the page can filter and
    /// recolor by traffic type, operator, rules or airport without another trip to the recordings.</summary>
    internal sealed class Trk
    {
        public string? C { get; set; }   // callsign (null when LADD-masked or untagged)
        public string? O { get; set; }   // origin
        public string? D { get; set; }   // destination
        public string? T { get; set; }   // aircraft type
        public string? W { get; set; }   // wake category, as the source spells it
        public string? R { get; set; }   // flight rules (IFR / VFR), where the source has them
        public bool V { get; set; }      // ground vehicle (ASDE-X)
        public List<int> P { get; set; } = new();
        // Owner per point, as an index into Ow (-1 none). Ownership changes along a track at every
        // handoff, so it cannot be a per-track field. STARS: the owning TCP; ERAM: "FAC/SECTOR".
        public List<string> Ow { get; set; } = new();
        public List<int> OI { get; set; } = new();
        // Ground speed per point, knots (-1 unknown). Kept beside P rather than in it so P keeps
        // its three-wide shape; feeds the page's energy color (altitude plus speed).
        public List<int> S { get; set; } = new();
        public long LastMs;              // not serialized: sampling state while building
        public long FirstMs;             // not serialized: first kept point (POET flown-track order)
        public long LastSeenMs;          // not serialized: last record of any kind, kept or not
        public List<int>? Ts;            // not serialized: seconds from FirstMs per kept point (POET flown tracks only)
    }

    public static void Register(WebApplication app, ServerContext ctx, string replayDir)
    {
        _replayDir = replayDir;
        _cacheDir = Path.Combine(Directory.GetCurrentDirectory(), "heatmap-cache");
        PruneCache(TimeSpan.FromDays(45));
        StartPreload();

        app.MapGet("/heatmap", async (HttpContext c) =>
        {
            var dir = Path.Combine(ctx.WebRootPath, "heatmap");
            var html = await File.ReadAllTextAsync(Path.Combine(dir, "index.html"));
            long ver = 0;
            foreach (var f in Directory.EnumerateFiles(dir).Where(f => f.EndsWith(".js") || f.EndsWith(".css")))
                ver = Math.Max(ver, File.GetLastWriteTimeUtc(f).Ticks);
            c.Response.Headers.CacheControl = "no-cache";
            c.Response.ContentType = "text/html";
            await c.Response.WriteAsync(AssetVersion.Stamp(html, ver));
        });

        // Facilities with recordings, and the span of hours each one has.
        app.MapGet("/api/heatmap/facilities", (string source) =>
        {
            source = (source ?? "").ToLowerInvariant();
            var list = new List<object>();
            if (source == "eram")
            {
                var hours = HoursIn(Path.Combine(_replayDir, "eram"));
                if (hours.Count > 0)
                    foreach (var a in Artccs)
                        list.Add(new { id = a, first = hours.Keys.Min(), last = hours.Keys.Max(), hours = hours.Count });
            }
            else if (source is "stars" or "asdex")
            {
                var root = Path.Combine(_replayDir, source == "stars" ? "tais" : "asdex");
                if (Directory.Exists(root))
                    foreach (var d in Directory.GetDirectories(root).OrderBy(d => d))
                    {
                        var hours = HoursIn(d);
                        if (hours.Count == 0) continue;
                        list.Add(new { id = Path.GetFileName(d), first = hours.Keys.Min(), last = hours.Keys.Max(), hours = hours.Count });
                    }
            }
            else return Results.BadRequest(new { error = "source must be stars, asdex or eram" });
            return Results.Ok(list);
        });

        // Video maps to draw under the dots, from the vNAS catalog (the same maps the STARS scope
        // uses, served by /api/stars/videoMap/{artcc}/{id}). STARS lists its TRACON's own maps
        // first; ERAM and ASDE-X get the whole ARTCC catalog to search.
        app.MapGet("/api/heatmap/videomaps", async (string source, string facility, string? artcc) =>
        {
            source = (source ?? "").ToLowerInvariant();
            facility = (facility ?? "").Trim().ToUpperInvariant();
            if (facility.Length is < 2 or > 5 || !facility.All(char.IsLetterOrDigit))
                return Results.BadRequest(new { error = "bad facility" });
            // The browser may look at another center's maps than the facility's own.
            string? center = string.IsNullOrWhiteSpace(artcc) ? null : artcc.Trim().ToUpperInvariant();
            if (center != null && !Artccs.Contains(center)) return Results.BadRequest(new { error = "unknown ARTCC" });
            string? home = null;
            if (source == "eram") home = facility;
            else
            {
                if (source == "stars") home = await ctx.Stars.ResolveArtccForFacilityAsync(facility);
                // An airport, or a TRACON vNAS only knows by another id (DJT is PBI there): NASR
                // knows which center the field sits in.
                if (home == null && ctx.GetNasr() is { } nasr)
                {
                    if (nasr.AirportInfo.TryGetValue(Lid(facility) ?? facility, out var ai) ||
                        nasr.AirportInfoIcao.TryGetValue(facility, out ai))
                        home = string.IsNullOrWhiteSpace(ai.Artcc) ? null : ai.Artcc.ToUpperInvariant();
                }
            }
            center ??= home;
            if (center == null)
                return Results.Ok(new { artcc = (string?)null, home, artccs = Artccs, maps = Array.Empty<object>(), note = "no ARTCC found for this facility" });
            // "Own" maps: STARS by its facility id; ASDE-X by its airport, which a TRACON lists
            // among its internal airports (DCA marks PCT's maps).
            string? ownKey = source switch { "stars" => facility, "asdex" => Lid(facility), _ => null };
            var cat = await ctx.Stars.VideoMapCatalogAsync(center, ownKey);
            return Results.Ok(new
            {
                artcc = center, home, artccs = Artccs,
                maps = (object?)cat?.maps ?? Array.Empty<object>(),
                airport = source == "asdex" ? Lid(facility) : cat?.airport,
            });
        });

        // The points. end = last hour included (ISO, default newest); hours = how many back from it;
        // apt = the airport inbound/outbound is judged against (ASDE-X defaults to its own airport).
        app.MapGet("/api/heatmap/{source}/{facility}", async (string source, string facility,
            DateTime? end, int? hours, string? apt) =>
        {
            source = source.ToLowerInvariant();
            if (!StepSec.ContainsKey(source)) return Results.BadRequest(new { error = "source must be stars, asdex or eram" });
            facility = facility.ToUpperInvariant();
            if (facility.Length is < 2 or > 5 || !facility.All(char.IsLetterOrDigit))
                return Results.BadRequest(new { error = "bad facility" });

            var dir = source switch
            {
                "stars" => Path.Combine(_replayDir, "tais", facility),
                "asdex" => Path.Combine(_replayDir, "asdex", facility),
                _ => Path.Combine(_replayDir, "eram"),
            };
            var available = HoursIn(dir);
            if (available.Count == 0) return Results.Ok(new { points = Array.Empty<int>(), hours = 0, pendingHours = 0, note = "no recordings" });

            var n = Math.Clamp(hours ?? 3, 1, MaxHours[source]);
            var last = end.HasValue ? Floor(end.Value.ToUniversalTime()) : available.Keys.Max();
            var wanted = available.Keys.Where(h => h <= last && h > last.AddHours(-n)).OrderBy(h => h).ToList();

            var tracks = new List<Trk>();
            int pending = 0, built = 0;
            var currentHour = Floor(DateTime.UtcNow);
            foreach (var h in wanted)
            {
                var cached = ReadCache(source, facility, h);
                if (cached != null) { tracks.AddRange(cached); continue; }
                bool live = h >= currentHour;   // still being written: build, never cache
                if (!live && built >= MaxBuildsPerRequest) { pending++; continue; }
                var fresh = await BuildHour(source, facility, h, available[h], cache: !live);
                tracks.AddRange(fresh);
                if (!live) built++;
            }

            var airport = Lid(string.IsNullOrWhiteSpace(apt) ? (source == "asdex" ? facility : null) : apt);
            var (points, table, owners) = Flatten(tracks, MaxPoints);
            var topAirports = tracks
                .SelectMany(t => new[] { Lid(t.O), Lid(t.D) })
                .Where(a => a != null).GroupBy(a => a!).OrderByDescending(g => g.Count())
                .Take(12).Select(g => g.Key).ToList();
            var localAirports = LocalAirports(source, facility, tracks, ctx.GetNasr());

            return Results.Ok(new
            {
                source, facility, airport,
                // What AIRPORT = ALL stands for: the fields this facility actually works.
                localAirports,
                from = wanted.Count > 0 ? wanted[0] : (DateTime?)null,
                to = wanted.Count > 0 ? wanted[^1].AddHours(1) : (DateTime?)null,
                hours = wanted.Count, pendingHours = pending,
                tracks = tracks.Count, topAirports,
                // Nominal seconds between two kept points of one track, after thinning. The page
                // joins consecutive points into trails and uses this to tell a gap from a leg.
                stepSec = StepSec[source] * ThinFactor(tracks.Sum(t => (long)t.P.Count / 3), MaxPoints),
                // Per track: [callsign, type, origin, dest, wake, rules, flags (1 vehicle, 2 helicopter)].
                trackTable = table,
                // Owning position per point: STARS TCP, ERAM "FAC/SECTOR".
                owners,
                // Flat [lat*1e5, lon*1e5, altHundreds (-1 unknown), trackIndex, ownerIndex (-1 none),
                // groundSpeedKt (-1 unknown)] per point.
                points,
            });
        });
    }

    // ── Overnight pre-build ─────────────────────────────────────────────────────────────────

    /// <summary>Builds the cache for every facility's closed hours ahead of time, so a page asks
    /// for hours that are already reduced instead of waiting on SD-card reads. Runs only inside a
    /// quiet window (UTC hours, default 04-11, i.e. US night) and only while the load average is
    /// under one per core: the box is CPU-bound and its watchdog reboots on load, so this backs
    /// off rather than competing with the SWIM feeds. Newest hours first, because those are what
    /// people open. Every build goes through the same gate and priority as an on-request build.
    /// HEATMAP_PRELOAD=0 disables; HEATMAP_PRELOAD_DAYS (default 7) sets how far back;
    /// HEATMAP_PRELOAD_HOURS ("4-11") sets the window.</summary>
    private static void StartPreload()
    {
        if (Environment.GetEnvironmentVariable("HEATMAP_PRELOAD") == "0") return;
        var days = int.TryParse(Environment.GetEnvironmentVariable("HEATMAP_PRELOAD_DAYS"), out var d) ? Math.Clamp(d, 1, 45) : 7;
        var (from, to) = PreloadWindow(Environment.GetEnvironmentVariable("HEATMAP_PRELOAD_HOURS"));
        _ = Task.Run(async () =>
        {
            await Task.Delay(TimeSpan.FromMinutes(10));   // let a restart settle first
            while (true)
            {
                try
                {
                    if (!InWindow(DateTime.UtcNow.Hour, from, to)) { await Task.Delay(TimeSpan.FromMinutes(10)); continue; }
                    int built = await PreloadPass(days, from, to);
                    if (built > 0) Console.WriteLine($"[HEATMAP] preload pass built {built} hour(s)");
                    await Task.Delay(TimeSpan.FromMinutes(built > 0 ? 1 : 30));
                }
                catch (Exception ex)
                {
                    Console.WriteLine($"[HEATMAP] preload error: {ex.Message}");
                    await Task.Delay(TimeSpan.FromMinutes(15));
                }
            }
        });
    }

    private static async Task<int> PreloadPass(int days, int from, int to)
    {
        var now = DateTime.UtcNow;
        var currentHour = Floor(now);
        var oldest = currentHour.AddDays(-days);

        // (source, facility, hours) for everything recorded.
        var jobs = new List<(string src, string fac, Dictionary<DateTime, List<string>> hours)>();
        var eram = HoursIn(Path.Combine(_replayDir, "eram"));
        if (eram.Count > 0) jobs.Add(("eram", Artccs[0], eram));
        foreach (var (src, sub) in new[] { ("stars", "tais"), ("asdex", "asdex") })
        {
            var root = Path.Combine(_replayDir, sub);
            if (!Directory.Exists(root)) continue;
            foreach (var dir in Directory.GetDirectories(root).OrderBy(x => x))
                jobs.Add((src, Path.GetFileName(dir).ToUpperInvariant(), HoursIn(dir)));
        }

        int built = 0;
        for (var h = currentHour.AddHours(-1); h >= oldest; h = h.AddHours(-1))
            foreach (var (src, fac, hours) in jobs)
            {
                if (!hours.TryGetValue(h, out var files)) continue;
                if (File.Exists(CachePath(src, fac, h)) && (src != "eram" || FlownTracks.Has(h))) continue;   // ERAM: one ARTCC stands for the pass
                if (!InWindow(DateTime.UtcNow.Hour, from, to)) return built;
                while (Load1() > Environment.ProcessorCount)
                {
                    await Task.Delay(TimeSpan.FromMinutes(2));
                    if (!InWindow(DateTime.UtcNow.Hour, from, to)) return built;
                }
                var sw = System.Diagnostics.Stopwatch.StartNew();
                await BuildHour(src, fac, h, files, cache: true);
                built++;
                // Rest at least as long as the build took: half the box at most, never all of it.
                await Task.Delay(TimeSpan.FromMilliseconds(Math.Max(2000, sw.ElapsedMilliseconds)));
            }
        return built;
    }

    internal static (int from, int to) PreloadWindow(string? spec)
    {
        var parts = (spec ?? "").Split('-');
        if (parts.Length == 2 && int.TryParse(parts[0], out var a) && int.TryParse(parts[1], out var b)
            && a is >= 0 and <= 23 && b is >= 0 and <= 24)
            return (a, b);
        return (4, 11);
    }

    /// <summary>True when hour is in [from, to), wrapping past midnight when from &gt; to.</summary>
    internal static bool InWindow(int hour, int from, int to) =>
        from == to ? true : from < to ? hour >= from && hour < to : hour >= from || hour < to;

    /// <summary>True when the one-minute load average is past one per core, or a build is already
    /// running: an on-request build then waits for a later request.</summary>
    internal static bool Busy() => BuildGate.CurrentCount == 0 || Load1() > Environment.ProcessorCount;

    private static double Load1()
    {
        try { return double.Parse(File.ReadAllText("/proc/loadavg").Split(' ')[0], System.Globalization.CultureInfo.InvariantCulture); }
        catch { return 0; }   // not Linux: no load signal, the window alone governs
    }

    // ── Building one hour ───────────────────────────────────────────────────────────────────

    private static async Task<List<Trk>> BuildHour(string source, string facility, DateTime hour, List<string> files, bool cache)
    {
        await BuildGate.WaitAsync();
        try
        {
            // Another request may have built it while we waited. An ERAM hour also needs its POET
            // flown-track index; a cache from before that index existed is built again.
            if (cache && (source != "eram" || FlownTracks.Has(hour)) && ReadCache(source, facility, hour) is { } done) return done;

            return await Task.Factory.StartNew(() =>
            {
                Thread.CurrentThread.Priority = ThreadPriority.BelowNormal;
                if (source == "eram")
                {
                    // One pass over the NAS file yields every ARTCC at once; cache them all, or
                    // looking at a second center would read the same few hundred MB again.
                    // The same pass also keeps each flight whole across centers, once a minute,
                    // for the POET Map's flown tracks (FlownTracks).
                    var byGufi = cache ? new Dictionary<string, Trk>() : null;
                    var byArtcc = ReduceEram(files, StepSec["eram"], byGufi);
                    if (cache)
                    {
                        foreach (var a in Artccs)
                            WriteCache("eram", a, hour, byArtcc.TryGetValue(a, out var l) ? l : new List<Trk>());
                        FlownTracks.Write(hour, FlownTracks.FromFlights(byGufi!.Values));
                    }
                    return byArtcc.TryGetValue(facility, out var mine) ? mine : new List<Trk>();
                }
                var list = Reduce(files, source, StepSec[source]);
                if (cache) WriteCache(source, facility, hour, list);
                return list;
            }, CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default);
        }
        finally { BuildGate.Release(); }
    }

    /// <summary>The ERAM recordings, hour → files.</summary>
    internal static Dictionary<DateTime, List<string>> EramHours() => HoursIn(Path.Combine(_replayDir, "eram"));

    /// <summary>Builds a closed ERAM hour's POET flown-track index (and its heatmap caches) when
    /// the recording is there and the index is not. Same gate and priority as any other build.</summary>
    internal static async Task EnsureFlownHour(DateTime hour, List<string> files)
    {
        if (FlownTracks.Has(hour) || hour >= Floor(DateTime.UtcNow)) return;
        await BuildHour("eram", Artccs[0], hour, files, cache: true);
    }

    /// <summary>STARS (TAIS) and ASDE-X: one facility per file.</summary>
    internal static List<Trk> Reduce(IEnumerable<string> files, string source, int stepSec)
    {
        var byKey = new Dictionary<string, Trk>();
        var done = new List<Trk>();
        ForEachItem(files, (t, item) =>
        {
            if (!Num(item, "lat", out var lat) || !Num(item, "lon", out var lon)) return;
            var key = source == "stars" ? Str(item, "trackNum") : Str(item, "trackId");
            if (key == null) return;
            var cs = Str(item, "callsign");
            if (byKey.TryGetValue(key, out var trk) && StartsNewTrack(trk, t, cs))
            {
                done.Add(trk);
                trk = null;
            }
            if (trk == null) byKey[key] = trk = new Trk();
            Fill(trk, cs, Str(item, "origin"), Str(item, "dest"), Str(item, "acType"),
                 Str(item, "wake"), Str(item, "rules"));
            if (source == "asdex" && Str(item, "tgtType") == "vehicle") trk.V = true;
            Add(trk, t, lat, lon, Num(item, "altFt", out var alt) ? alt : (double?)null, stepSec,
                source == "stars" ? Str(item, "owner") : null,
                Num(item, source == "stars" ? "gs" : "spdKts", out var gs) ? gs : (double?)null);
        });
        return done.Concat(byKey.Values).Where(v => v.P.Count > 0).ToList();
    }

    /// <summary>A facility recycles a track number, or an ASDE-X track id, once its target is
    /// gone, so one key can carry several aircraft in an hour. Joining them draws a line from where
    /// one left to where the next appeared. A different callsign, or a silence long enough that the
    /// slot was certainly reissued, starts a new track.</summary>
    internal static bool StartsNewTrack(Trk trk, long ms, string? callsign)
    {
        if (trk.P.Count == 0) return false;
        if (ms - trk.LastSeenMs > RecycleGapMs) return true;
        if (callsign == null || trk.C == null || callsign.Equals(LaddService.Label, StringComparison.OrdinalIgnoreCase)) return false;
        return !callsign.Equals(trk.C, StringComparison.OrdinalIgnoreCase);
    }
    internal const long RecycleGapMs = 120_000;

    /// <summary>ERAM: one NAS-wide file, split by ARTCC.</summary>
    internal static Dictionary<string, List<Trk>> ReduceEram(IEnumerable<string> files, int stepSec,
        Dictionary<string, Trk>? byGufi = null)
    {
        var byKey = new Dictionary<string, (string fac, Trk trk)>();
        ForEachItem(files, (t, item) =>
        {
            if (!Num(item, "latitude", out var lat) || !Num(item, "longitude", out var lon)) return;
            var gufi = Str(item, "gufi");
            var fac = Str(item, "reportingFacility") ?? Str(item, "controllingFacility");
            if (gufi == null || fac == null) return;
            var cf = Str(item, "controllingFacility");
            var cs = Str(item, "controllingSector");
            string? owner = cf == null ? null : cs == null ? cf.ToUpperInvariant() : $"{cf.ToUpperInvariant()}/{cs}";
            // A flight crossing centers is a separate track in each, so it lands in both maps.
            if (byGufi != null)
            {
                // The whole flight keeps its owner and the time of each point too: POET's
                // airspace-based searches and volume charts (PoetAirspace) and the Map's animation.
                if (!byGufi.TryGetValue(gufi, out var whole)) byGufi[gufi] = whole = new Trk { Ts = new() };
                Fill(whole, Str(item, "callsign"), Str(item, "origin"), Str(item, "destination"), null, null, null);
                Add(whole, t, lat, lon, Num(item, "reportedAltitude", out var wa) ? wa : (double?)null, FlownTracks.StepSec, owner);
            }
            var key = fac + "|" + gufi;
            if (!byKey.TryGetValue(key, out var e)) byKey[key] = e = (fac.ToUpperInvariant(), new Trk());
            Fill(e.trk, Str(item, "callsign"), Str(item, "origin"), Str(item, "destination"),
                 Str(item, "aircraftType"), null, Str(item, "flightRules"));
            Add(e.trk, t, lat, lon, Num(item, "reportedAltitude", out var alt) ? alt : (double?)null, stepSec, owner,
                Num(item, "groundSpeed", out var gs) ? gs : (double?)null);
        });
        return byKey.Values.Where(v => v.trk.P.Count > 0)
            .GroupBy(v => v.fac).ToDictionary(g => g.Key, g => g.Select(v => v.trk).ToList());
    }

    private static void Fill(Trk t, string? cs, string? o, string? d, string? ty, string? wake, string? rules)
    {
        // A LADD-masked callsign is the label, not an identity; the track stays, unnamed.
        if (cs != null && !cs.Equals(LaddService.Label, StringComparison.OrdinalIgnoreCase)) t.C ??= cs.ToUpperInvariant();
        t.O ??= o; t.D ??= d; t.T ??= ty?.ToUpperInvariant(); t.W ??= wake;
        if (rules != null) t.R ??= rules.ToUpperInvariant();
    }

    private static void Add(Trk t, long ms, double lat, double lon, double? alt, int stepSec, string? owner = null, double? gs = null)
    {
        if (ms > t.LastSeenMs) t.LastSeenMs = ms;
        if (t.P.Count > 0 && ms - t.LastMs < stepSec * 1000L) return;
        if (t.P.Count == 0) t.FirstMs = ms;
        int la = (int)Math.Round(lat * 1e5), lo = (int)Math.Round(lon * 1e5);
        // The same position again is a parked target or a stale snapshot entry re-sent every
        // two minutes; one dot says it, and repeats only inflate the count.
        if (t.P.Count >= 3 && t.P[^3] == la && t.P[^2] == lo) return;
        t.LastMs = ms;
        t.P.Add(la);
        t.P.Add(lo);
        t.P.Add(alt.HasValue ? (int)Math.Round(alt.Value / 100.0) : -1);
        t.Ts?.Add((int)((ms - t.FirstMs) / 1000));
        int oi = -1;
        if (!string.IsNullOrWhiteSpace(owner))
        {
            owner = owner.Trim().ToUpperInvariant();
            oi = t.Ow.IndexOf(owner);   // a track sees a handful of owners, so a list is fine
            if (oi < 0) { t.Ow.Add(owner); oi = t.Ow.Count - 1; }
        }
        t.OI.Add(oi);
        t.S.Add(gs is >= 0 and < 2000 ? (int)Math.Round(gs.Value) : -1);
    }

    // ── Output ─────────────────────────────────────────────────────────────────────────────

    internal static int Category(Trk t, string? airport)
    {
        if (t.V) return 4;
        if (t.T != null && HeliTypes.Contains(t.T)) return 3;
        if (airport != null)
        {
            if (Lid(t.D) == airport) return 1;
            if (Lid(t.O) == airport) return 2;
        }
        return 0;
    }

    /// <summary>Points as flat [lat*1e5, lon*1e5, altHundreds|-1, trackIndex, ownerIndex|-1, gsKt|-1],
    /// thinned evenly above <paramref name="maxPoints"/>, plus the per-track identity table and the
    /// owner table the indexes point into. Classification happens in the page, so changing the
    /// airport, a filter or the color mode needs no reload.</summary>
    internal static (int[] points, object[] table, List<string> owners) Flatten(List<Trk> tracks, int maxPoints)
    {
        var owners = new List<string>();
        var ownerIdx = new Dictionary<string, int>();
        long total = tracks.Sum(t => (long)t.P.Count / 3);
        int keepEvery = ThinFactor(total, maxPoints);
        var outp = new List<int>((int)Math.Min(total, maxPoints) * Stride + 16);
        var table = new object[tracks.Count];
        for (int ti = 0; ti < tracks.Count; ti++)
        {
            var t = tracks[ti];
            // [callsign, type, origin, dest, wake, rules, flags]; flags: 1 vehicle, 2 helicopter
            int flags = (t.V ? 1 : 0) | (t.T != null && HeliTypes.Contains(t.T) ? 2 : 0);
            table[ti] = new object?[] { t.C, t.T, Lid(t.O), Lid(t.D), t.W, t.R, flags };
            var map = new int[t.Ow.Count];
            for (int o = 0; o < t.Ow.Count; o++)
            {
                if (!ownerIdx.TryGetValue(t.Ow[o], out var g)) { g = owners.Count; owners.Add(t.Ow[o]); ownerIdx[t.Ow[o]] = g; }
                map[o] = g;
            }
            for (int i = 0, k = 0; i + 2 < t.P.Count; i += 3, k++)
            {
                if (k % keepEvery != 0) continue;
                int local = k < t.OI.Count ? t.OI[k] : -1;   // older shape without owners: none
                outp.Add(t.P[i]); outp.Add(t.P[i + 1]); outp.Add(t.P[i + 2]); outp.Add(ti);
                outp.Add(local >= 0 && local < map.Length ? map[local] : -1);
                outp.Add(k < t.S.Count ? t.S[k] : -1);
            }
        }
        return (outp.ToArray(), table, owners);
    }

    /// <summary>Ints per point in the response's flat points array.</summary>
    internal const int Stride = 6;

    /// <summary>Keep one point in this many so a response stays under <paramref name="maxPoints"/>.</summary>
    internal static int ThinFactor(long total, int maxPoints) =>
        total > maxPoints ? (int)Math.Ceiling(total / (double)maxPoints) : 1;

    /// <summary>FAA LID form, so KDCA and DCA compare equal. Only a leading K is dropped:
    /// PANC and PHNL are not ANC and HNL in every feed, and stripping any first letter breaks them.</summary>
    /// <summary>The airports a facility works, for AIRPORT = ALL. An origin or destination in the
    /// data is not enough: a TRACON sees overflights bound for fields a thousand miles away, and
    /// counting those would paint every overflight inbound. ASDE-X is its own field; ERAM is every
    /// field NASR puts in that center; STARS is every field inside the box its own traffic covers
    /// (2nd to 98th percentile, so a few long-range returns do not stretch it).</summary>
    internal static List<string> LocalAirports(string source, string facility, List<Trk> tracks, NasrData? nasr)
    {
        if (source == "asdex") return new List<string> { Lid(facility)! };
        var seen = tracks.SelectMany(t => new[] { Lid(t.O), Lid(t.D) }).Where(a => a != null)
            .GroupBy(a => a!).ToDictionary(g => g.Key, g => g.Count());
        if (nasr == null || seen.Count == 0) return new List<string>();
        AirportInfo? Info(string id) =>
            nasr.AirportInfo.TryGetValue(id, out var a) ? a : nasr.AirportInfoIcao.TryGetValue(id, out a) ? a : null;
        Func<AirportInfo, bool> inside;
        if (source == "eram") inside = a => string.Equals(a.Artcc, facility, StringComparison.OrdinalIgnoreCase);
        else
        {
            var lats = new List<double>(); var lons = new List<double>();
            foreach (var t in tracks)
                for (int i = 0; i + 2 < t.P.Count; i += 3 * 8) { lats.Add(t.P[i] / 1e5); lons.Add(t.P[i + 1] / 1e5); }
            if (lats.Count == 0) return new List<string>();
            lats.Sort(); lons.Sort();
            double Q(List<double> v, double f) => v[Math.Min(v.Count - 1, (int)(v.Count * f))];
            double s = Q(lats, 0.02), n = Q(lats, 0.98), w = Q(lons, 0.02), e = Q(lons, 0.98);
            inside = a => a.Lat >= s && a.Lat <= n && a.Lon >= w && a.Lon <= e;
        }
        return seen.Where(kv => Info(kv.Key) is { } a && inside(a))
            .OrderByDescending(kv => kv.Value).Select(kv => kv.Key).ToList();
    }

    internal static string? Lid(string? id)
    {
        if (string.IsNullOrWhiteSpace(id)) return null;
        id = id.Trim().ToUpperInvariant();
        return id.Length == 4 && id[0] == 'K' ? id[1..] : id;
    }

    // ── Files ──────────────────────────────────────────────────────────────────────────────

    /// <summary>Hour → files for that hour (a restart mid-hour starts a "-1" file beside the first).</summary>
    internal static Dictionary<DateTime, List<string>> HoursIn(string dir)
    {
        var map = new Dictionary<DateTime, List<string>>();
        if (!Directory.Exists(dir)) return map;
        foreach (var f in ReplayFiles.List(dir))
        {
            if (ReplayFiles.Hour(f) is not DateTime h) continue;
            if (!map.TryGetValue(h, out var l)) map[h] = l = new List<string>();
            l.Add(f);
        }
        return map;
    }

    private static IEnumerable<string> Lines(IEnumerable<string> files)
    {
        foreach (var f in ReplayFiles.Chronological(files))
        {
            Stream s;
            try { s = ReplayFiles.OpenRead(f); } catch { continue; }
            using var r = new StreamReader(s);
            while (true)
            {
                string? line;
                try { line = r.ReadLine(); } catch { break; }   // live gzip ends mid-block
                if (line == null) break;
                yield return line;
            }
        }
    }

    /// <summary>Every item of every snapshot/batch record, visited while its document is still
    /// open. Cloning each item out instead costs a document per item, thousands per ERAM snapshot.</summary>
    private static void ForEachItem(IEnumerable<string> files, Action<long, JsonElement> onItem)
    {
        foreach (var line in Lines(files))
        {
            if (line.Length < 20) continue;
            JsonDocument doc;
            try { doc = JsonDocument.Parse(line); }
            catch { continue; }   // a truncated final line in the hour still being written
            using (doc)
            {
                var root = doc.RootElement;
                if (root.ValueKind != JsonValueKind.Object) continue;
                var k = root.TryGetProperty("k", out var ke) && ke.ValueKind == JsonValueKind.String ? ke.GetString() : null;
                if (k is not ("S" or "B")) continue;   // removes and hold bars carry no position
                if (!root.TryGetProperty("t", out var te) || !te.TryGetInt64(out var t)) continue;
                if (!root.TryGetProperty("d", out var d) || d.ValueKind != JsonValueKind.Array) continue;
                foreach (var item in d.EnumerateArray())
                    if (item.ValueKind == JsonValueKind.Object) onItem(t, item);
            }
        }
    }

    private static bool Num(JsonElement e, string name, out double v)
    {
        v = 0;
        return e.TryGetProperty(name, out var p) && p.ValueKind == JsonValueKind.Number && p.TryGetDouble(out v);
    }

    private static string? Str(JsonElement e, string name)
    {
        if (!e.TryGetProperty(name, out var p)) return null;
        return p.ValueKind switch
        {
            JsonValueKind.String => string.IsNullOrWhiteSpace(p.GetString()) ? null : p.GetString(),
            JsonValueKind.Number => p.GetRawText(),
            _ => null,
        };
    }

    private static DateTime Floor(DateTime t) => new(t.Year, t.Month, t.Day, t.Hour, 0, 0, DateTimeKind.Utc);

    private static string CachePath(string source, string facility, DateTime hour) =>
        Path.Combine(_cacheDir, CacheVersion, source, facility, hour.ToString("yyyy-MM-dd'T'HH") + ".json.gz");

    private static List<Trk>? ReadCache(string source, string facility, DateTime hour)
    {
        var p = CachePath(source, facility, hour);
        if (!File.Exists(p)) return null;
        try
        {
            using var fs = File.OpenRead(p);
            using var gz = new GZipStream(fs, CompressionMode.Decompress);
            return JsonSerializer.Deserialize<List<Trk>>(gz, CacheJson);
        }
        catch { return null; }   // a half-written cache file is rebuilt
    }

    private static void WriteCache(string source, string facility, DateTime hour, List<Trk> tracks)
    {
        try
        {
            var p = CachePath(source, facility, hour);
            Directory.CreateDirectory(Path.GetDirectoryName(p)!);
            var tmp = p + ".tmp";
            using (var fs = File.Create(tmp))
            using (var gz = new GZipStream(fs, CompressionLevel.Fastest))
                JsonSerializer.Serialize(gz, tracks, CacheJson);
            File.Move(tmp, p, overwrite: true);   // tmp+rename: never a half file under the real name
        }
        catch (Exception ex) { Console.WriteLine($"[HEATMAP] cache write failed: {ex.Message}"); }
    }

    private static void PruneCache(TimeSpan maxAge)
    {
        try
        {
            if (!Directory.Exists(_cacheDir)) return;
            var cutoff = DateTime.UtcNow - maxAge;
            foreach (var f in Directory.EnumerateFiles(_cacheDir, "*.json.gz", SearchOption.AllDirectories))
                if (File.GetLastWriteTimeUtc(f) < cutoff) File.Delete(f);
        }
        catch { }
    }
}
