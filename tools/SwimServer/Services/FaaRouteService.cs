using System.Collections.Concurrent;
using System.Globalization;

namespace SwimServer;

/// <summary>
/// Reroutes, the National Playbook, CDRs and preferred routes, fetched from fly.faa.gov for the TSD.
///
/// <para><b>Reroutes</b> come from the ATCSCC advisory database: today's and yesterday's route
/// advisories are listed every 5 minutes and each new one is fetched once. A later advisory for the
/// same reroute (same TMI ID, else same name) replaces the earlier one, a REROUTE CANCELLATION ends
/// it, and so does the end of its validity window.</para>
///
/// <para><b>The CDR and preferred-route files</b> are a few MB each and change every 28 days; they are
/// fetched once a day and kept on disk so a restart does not fetch them again. <b>Plays</b> are
/// fetched on demand and kept for a day; the menu once a day.</para>
///
/// <para>Polite to the FAA on purpose: one request at a time, a pause between advisory pages, and
/// nothing fetched that is already held.</para>
/// </summary>
sealed class FaaRouteService
{
    const string Base = "https://www.fly.faa.gov";
    readonly HttpClient _http;
    readonly string _dir;
    readonly Func<NasrData?> _nasr;
    readonly SemaphoreSlim _gate = new(1, 1);

    readonly ConcurrentDictionary<string, FaaReroute> _reroutes = new();          // by Key
    readonly ConcurrentDictionary<string, byte> _seenAdvisories = new();          // "MMddyyyy/n"
    readonly ConcurrentDictionary<string, long> _cancelledAt = new();             // reroute name or "MMddyyyy/n" -> seq of the cancellation
    DateTime _advisoriesAt, _cdrAt, _prefAt, _menuAt;
    string? _advisoryError;

    List<CdrRow> _cdrs = new();
    List<PrefRouteRow> _prefs = new();
    List<PlaybookPlay> _plays = new();
    readonly ConcurrentDictionary<string, (DateTime at, PlaybookDetail play)> _playCache = new();
    readonly ConcurrentDictionary<string, object> _resolveCache = new();
    string _resolveNasr = "";

    public FaaRouteService(string dir, Func<NasrData?> nasr)
    {
        _dir = dir;
        _nasr = nasr;
        Directory.CreateDirectory(dir);
        _http = new HttpClient { Timeout = TimeSpan.FromSeconds(60) };
        _http.DefaultRequestHeaders.UserAgent.ParseAdd("SwimReader/1.0");
    }

    public void Start(CancellationToken ct = default)
    {
        LoadFiles();
        _ = Task.Run(async () =>
        {
            while (!ct.IsCancellationRequested)
            {
                try { await RefreshAdvisoriesAsync(ct); }
                catch (Exception ex) { _advisoryError = ex.Message; Console.WriteLine($"[FAA-RTE] advisories: {ex.Message}"); }
                try { await RefreshFilesAsync(ct); }
                catch (Exception ex) { Console.WriteLine($"[FAA-RTE] files: {ex.Message}"); }
                try { await Task.Delay(TimeSpan.FromMinutes(5), ct); } catch (OperationCanceledException) { break; }
            }
        }, ct);
    }

    async Task<string> GetAsync(string path, CancellationToken ct)
    {
        await _gate.WaitAsync(ct);
        try
        {
            using var r = await _http.GetAsync(Base + path, ct);
            r.EnsureSuccessStatusCode();
            return await r.Content.ReadAsStringAsync(ct);
        }
        finally { _gate.Release(); }
    }

    // ── Advisories ─────────────────────────────────────────────────────────

    async Task RefreshAdvisoriesAsync(CancellationToken ct)
    {
        var today = DateTime.UtcNow.Date;
        var refs = new List<FaaAdvisoryRef>();
        foreach (var day in new[] { today.AddDays(-1), today })
        {
            var q = "/adv/adv_list?whichAdvisories=ATCSCC&advisoryCategory=NotAll&date=" + day.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)
                    + "&route=true&_route=on&_airflow=on&_ctop=on&_gStop=on&_gDelay=on&_other=on";
            refs.AddRange(FaaRouteParsers.ParseList(await GetAsync(q, ct)));
        }
        // Oldest first, so a later advisory always lands on top of the one it replaces.
        foreach (var a in refs.OrderBy(r => r.DateKey[4..] + r.DateKey[..4]).ThenBy(r => r.Number))
        {
            var key = a.DateKey + "/" + a.Number;
            if (_seenAdvisories.ContainsKey(key)) continue;
            var t = a.Title.ToUpperInvariant();
            if (!(t.Contains("ROUTE") || t.Contains("CANCEL"))) { _seenAdvisories[key] = 0; continue; }
            var page = FaaRouteParsers.ParseAdvisoryPage(await GetAsync($"/adv/adv_otherdis?adv_date={a.DateKey}&advn={a.Number}", ct));
            _seenAdvisories[key] = 0;
            if (page is not { } p) continue;
            Apply(a.DateKey, a.Number, p.header, p.text);
            await Task.Delay(300, ct);
        }
        _advisoriesAt = DateTime.UtcNow;
        _advisoryError = null;
        Purge();
    }

    /// <summary>One advisory into the reroute table. Public for the tests.</summary>
    public void Apply(string dateKey, int number, string header, string text)
    {
        var rr = FaaRouteParsers.ParseReroute(dateKey, number, header, text);
        if (rr is not null)
        {
            if (_cancelledAt.TryGetValue(rr.Name ?? "", out var cs) && cs > rr.Seq) return;
            if (_cancelledAt.ContainsKey(dateKey + "/" + number)) return;
            _reroutes.AddOrUpdate(rr.Key, rr, (_, old) => old.Seq > rr.Seq ? old : rr);
            return;
        }
        var c = FaaRouteParsers.ParseCancellation(header, text);
        if (c is null) return;
        var seq = long.Parse(dateKey[4..8] + dateKey[0..4], CultureInfo.InvariantCulture) * 1000 + number;
        if (c.Name is { } n) _cancelledAt[n] = seq;
        if (c.CancelsAdvisory is { } adv) _cancelledAt[dateKey + "/" + adv] = seq;
        foreach (var kv in _reroutes)
        {
            var r = kv.Value;
            if (r.Seq > seq) continue;
            if ((c.Name is not null && string.Equals(r.Name, c.Name, StringComparison.OrdinalIgnoreCase))
                || (c.CancelsAdvisory is { } x && r.DateKey == dateKey && r.Number == x))
                _reroutes.TryRemove(kv.Key, out _);
        }
    }

    void Purge()
    {
        var cut = DateTime.UtcNow.AddHours(-2);
        foreach (var kv in _reroutes)
            if (kv.Value.End is { } e && e < cut) _reroutes.TryRemove(kv.Key, out _);
        // The lists only ever cover two days, so anything older can never be listed again.
        var keep = new HashSet<string> { DateTime.UtcNow.ToString("MMddyyyy"), DateTime.UtcNow.AddDays(-1).ToString("MMddyyyy") };
        foreach (var k in _seenAdvisories.Keys)
            if (!keep.Contains(k[..8])) _seenAdvisories.TryRemove(k, out _);
    }

    // ── Files ──────────────────────────────────────────────────────────────

    void LoadFiles()
    {
        try
        {
            var cdr = Path.Combine(_dir, "codedswap_db.csv");
            if (File.Exists(cdr)) { _cdrs = FaaRouteParsers.ParseCdrs(File.ReadAllText(cdr)); _cdrAt = File.GetLastWriteTimeUtc(cdr); }
            var pref = Path.Combine(_dir, "prefroutes_db.csv");
            if (File.Exists(pref)) { _prefs = FaaRouteParsers.ParsePrefRoutes(File.ReadAllText(pref)); _prefAt = File.GetLastWriteTimeUtc(pref); }
            var menu = Path.Combine(_dir, "playbook-menu.html");
            if (File.Exists(menu)) { _plays = FaaRouteParsers.ParsePlaybookMenu(File.ReadAllText(menu)); _menuAt = File.GetLastWriteTimeUtc(menu); }
        }
        catch (Exception ex) { Console.WriteLine($"[FAA-RTE] cache load: {ex.Message}"); }
    }

    async Task RefreshFilesAsync(CancellationToken ct)
    {
        var stale = DateTime.UtcNow.AddHours(-24);
        if (_cdrAt < stale)
        {
            var text = await GetAsync("/rmt/data_file/codedswap_db.csv", ct);
            var rows = FaaRouteParsers.ParseCdrs(text);
            // An error page answers 200 here, so keep what we have unless the new file parses.
            if (rows.Count > 1000) { _cdrs = rows; await WriteAtomic("codedswap_db.csv", text); }
            _cdrAt = DateTime.UtcNow;
        }
        if (_prefAt < stale)
        {
            var text = await GetAsync("/rmt/data_file/prefroutes_db.csv", ct);
            var rows = FaaRouteParsers.ParsePrefRoutes(text);
            if (rows.Count > 1000) { _prefs = rows; await WriteAtomic("prefroutes_db.csv", text); }
            _prefAt = DateTime.UtcNow;
        }
        if (_menuAt < stale)
        {
            var html = await GetAsync("/playbook/playbookMenu?active=1", ct);
            var plays = FaaRouteParsers.ParsePlaybookMenu(html);
            if (plays.Count > 10) { _plays = plays; await WriteAtomic("playbook-menu.html", html); _playCache.Clear(); }
            _menuAt = DateTime.UtcNow;
        }
    }

    async Task WriteAtomic(string name, string text)
    {
        var path = Path.Combine(_dir, name);
        await File.WriteAllTextAsync(path + ".tmp", text);
        File.Move(path + ".tmp", path, true);
    }

    // ── Queries ────────────────────────────────────────────────────────────

    public IReadOnlyCollection<FaaReroute> Reroutes => _reroutes.Values.ToList();

    /// <summary>Reroutes in force now (and, with all, those still ahead or just ended), with every
    /// route resolved to points and the live flights in each one's traffic.</summary>
    public object GetReroutes(bool all, IEnumerable<FlightState> flights)
    {
        var now = DateTime.UtcNow;
        var nasr = _nasr();
        string? CenterOf(string apt)
        {
            if (nasr is null) return null;
            if (nasr.AirportInfoIcao.TryGetValue(apt, out var i)) return i.Artcc;
            if (nasr.AirportInfo.TryGetValue(apt.Length == 4 && apt[0] == 'K' ? apt[1..] : apt, out i)) return i.Artcc;
            return null;
        }
        var list = _reroutes.Values
            .Where(r => all || ((r.Start is null || r.Start <= now) && (r.End is null || r.End >= now)))
            .OrderBy(r => r.Name)
            .ToList();
        var live = flights.Where(f => f.Latitude != 0 && f.LastPositionTime > now.AddMinutes(-5)
                                      && f.FlightStatus is not ("COMPLETED" or "CANCELLED") && !string.IsNullOrEmpty(f.Callsign)
                                      && !LaddService.IsBlocked(f.Callsign, f.Registration, f.ModeSCode))
            .Select(f => (cs: f.Callsign!, o: f.Origin, d: f.Destination))
            .DistinctBy(f => f.cs)
            .ToList();
        return new
        {
            ts = now.ToString("o"),
            source = Base + "/adv/advADB",
            updated = _advisoriesAt == default ? null : _advisoriesAt.ToString("o"),
            error = _advisoryError,
            reroutes = list.Select(r => new
            {
                id = r.Key,
                name = r.Name,
                adv = r.Number.ToString("000"),
                advDate = r.DateKey,
                action = r.Action,
                header = r.Header,
                area = r.ConstrainedArea,
                reason = r.Reason,
                include = r.IncludeTraffic,
                facilities = r.Facilities,
                flightStatus = r.FlightStatus,
                remarks = r.Remarks,
                restrictions = r.Restrictions,
                tmiId = r.TmiId,
                validKind = r.ValidKind,
                start = r.Start?.ToString("o"),
                end = r.End?.ToString("o"),
                active = (r.Start is null || r.Start <= now) && (r.End is null || r.End >= now),
                origins = r.Origins,
                dests = r.Dests,
                routes = r.Routes.Select(l => RouteJson(l)).ToList(),
                flights = live.Where(f => FaaRouteParsers.InTraffic(r, f.o, f.d, CenterOf)).Select(f => f.cs).OrderBy(c => c).ToList(),
            }).ToList(),
        };
    }

    object RouteJson(FaaRouteLine l)
    {
        var (o, d) = Ends(l);
        return new
        {
            orig = l.Orig, dest = l.Dest, kind = l.Kind, text = l.Text, required = l.Required,
            filters = l.Filters, remarks = l.Remarks,
            pts = Resolve(l.Text, o, d),
        };
    }

    /// <summary>The airport to draw a line from or to: the first airport in the cell, when the cell
    /// names airports rather than a center ("KBWI KDCA KIAD" draws from KBWI; "ZNY(-JFK)" from the
    /// route's own first fix).</summary>
    static (string? o, string? d) Ends(FaaRouteLine l)
    {
        static string? First(string? cell)
        {
            if (string.IsNullOrEmpty(cell)) return null;
            var t = cell.Split(' ', StringSplitOptions.RemoveEmptyEntries)[0];
            if (t.Contains('(') || t.StartsWith('-')) return null;
            if (t.Length == 3 && t[0] == 'Z') return null;            // a center
            return t.Length is 3 or 4 && t.All(char.IsLetterOrDigit) ? t : null;
        }
        return (First(l.Orig), First(l.Dest));
    }

    /// <summary>A route as [lat, lon, ident] points; cached per route text, and rebuilt when NASR
    /// moves to a new cycle.</summary>
    public object Resolve(string route, string? orig, string? dest)
    {
        var nasr = _nasr();
        if (nasr is null) return Array.Empty<object>();
        if (_resolveNasr != nasr.EffectiveDate) { _resolveCache.Clear(); _resolveNasr = nasr.EffectiveDate; }
        var key = (orig ?? "") + "|" + route + "|" + (dest ?? "");
        return _resolveCache.GetOrAdd(key, _ =>
        {
            var (pts, _) = NasrService.ResolveNamed(route, orig, dest, nasr);
            return pts.Select(p => new object[] { Math.Round(p.Lat, 5), Math.Round(p.Lon, 5), p.Ident }).ToList();
        });
    }

    public object ResolveDetailed(string route, string? orig, string? dest)
    {
        var nasr = _nasr();
        if (nasr is null) return new { pts = Array.Empty<object>(), unresolved = Array.Empty<string>(), nasr = false };
        var (pts, bad) = NasrService.ResolveNamed(route, orig, dest, nasr);
        return new { pts = pts.Select(p => new object[] { Math.Round(p.Lat, 5), Math.Round(p.Lon, 5), p.Ident }), unresolved = bad, nasr = true };
    }

    public object GetPlaybookMenu() => new
    {
        source = Base + "/playbook/",
        updated = _menuAt == default ? null : _menuAt.ToString("o"),
        plays = _plays.Select(p => new { key = p.Key, name = p.Name, cat = p.Category }),
    };

    public async Task<object?> GetPlayAsync(string key, CancellationToken ct)
    {
        if (!key.All(char.IsDigit) || key.Length > 20) return null;
        if (!_playCache.TryGetValue(key, out var c) || c.at < DateTime.UtcNow.AddHours(-24))
        {
            var html = await GetAsync("/playbook/playbook?playkey=" + key, ct);
            var p = FaaRouteParsers.ParsePlay(key, html);
            if (p.Routes.Count == 0 && string.IsNullOrEmpty(p.Name)) return null;
            c = (DateTime.UtcNow, p);
            _playCache[key] = c;
        }
        var play = c.play;
        return new
        {
            key = play.Key, name = play.Name, impacted = play.Impacted, facilities = play.Facilities,
            source = Base + "/playbook/playbook?playkey=" + key,
            routes = play.Routes.Select(l => RouteJson(l)).ToList(),
        };
    }

    static bool Like(string field, string? want)
    {
        if (string.IsNullOrWhiteSpace(want)) return true;
        want = want.Trim().ToUpperInvariant();
        var f = field.ToUpperInvariant();
        if (f == want) return true;
        // KATL and ATL are the same airport, in either direction.
        if (want.Length == 4 && want[0] == 'K' && f == want[1..]) return true;
        if (f.Length == 4 && f[0] == 'K' && f[1..] == want) return true;
        return false;
    }

    public object SearchCdrs(string? orig, string? dest, string? q, int limit)
    {
        var rows = _cdrs.Where(r => Like(r.Orig, orig) && Like(r.Dest, dest)
                && (string.IsNullOrWhiteSpace(q) || r.Code.Contains(q, StringComparison.OrdinalIgnoreCase)
                    || r.Route.Contains(q, StringComparison.OrdinalIgnoreCase)))
            .Take(Math.Clamp(limit, 1, 500)).ToList();
        return new
        {
            source = Base + "/rmt/data_file/codedswap_db.csv",
            updated = _cdrAt == default ? null : _cdrAt.ToString("o"),
            total = _cdrs.Count,
            rows = rows.Select(r => new
            {
                code = r.Code, orig = r.Orig, dest = r.Dest, depFix = r.DepFix, route = r.Route,
                dcntr = r.DCenter, acntr = r.ACenter, centers = r.Centers, coord = r.Coord, play = r.Play, navEqp = r.NavEqp
            }),
        };
    }

    /// <summary>The National Preferred Routes as loaded (empty until the first fetch or cache load).</summary>
    public IReadOnlyList<PrefRouteRow> PrefRows => _prefs;
    public DateTime PrefsUpdated => _prefAt;

    public object SearchPrefRoutes(string? orig, string? dest, int limit)
    {
        var rows = _prefs.Where(r => Like(r.Orig, orig) && Like(r.Dest, dest)).Take(Math.Clamp(limit, 1, 500)).ToList();
        return new
        {
            source = Base + "/rmt/data_file/prefroutes_db.csv",
            updated = _prefAt == default ? null : _prefAt.ToString("o"),
            total = _prefs.Count,
            rows = rows.Select(r => new
            {
                orig = r.Orig, route = r.Route, dest = r.Dest, hours = r.Hours, type = r.Type, area = r.Area,
                altitude = r.Altitude, aircraft = r.Aircraft, direction = r.Direction, seq = r.Seq, dcntr = r.DCenter, acntr = r.ACenter
            }),
        };
    }
}
