using System.Collections.Concurrent;

namespace SwimServer;

/// <summary>
/// Airport research: the airline research index turned around, so the subject is one airport and every carrier's
/// flying in and out of it is one view. Same data (the per-tail flight log, last <see cref="WindowDays"/> days), same
/// rules — a carrier is a callsign prefix, air time is last seen − actual departure, a ground stop of 5 h or more is a
/// long stop — and the same LADD handling: a blocked tail is left out unless the request carries the reveal key.
///
/// Only flights under an airline callsign (three letters and a digit) are counted. Registration callsigns are GA,
/// ferry and test flying, which the carrier pages already treat as non-revenue; here they're only counted.
///
/// Hub size is our own reading, not the FAA's list: the FAA classes a commercial airport by its share of US
/// passenger enplanements (large 1% or more, medium 0.25-1%, small 0.05-0.25%). We apply those thresholds to each US
/// airport's share of observed movements by the catalog's US passenger carriers (mainline, low-cost, regional,
/// charter). Cargo is left out so MEM and SDF aren't large hubs on FedEx and UPS alone, and so is every prefix the
/// catalog doesn't know: fractional and charter jet operators (EJA, LXJ, KOW) file airline-style callsigns too, and
/// counting them made TEB a medium hub. The cost is that foreign airlines don't count toward a share either.
/// Movements track enplanements closely but not exactly, so an airport near a threshold can land one class off, and
/// an airport the feeds barely see (PHNL's inter-island flying, most of Alaska) reads smaller than it is.
/// </summary>
sealed partial class AirlineResearch
{
    private sealed class AptDirAcc
    {
        public string Code = "";
        public long Dep, Arr, PaxMoves, CargoMoves;
        public readonly Dictionary<string, long> Carriers = new(StringComparer.Ordinal);
        public readonly HashSet<string> Dests = new(StringComparer.Ordinal);
    }

    public sealed record AptDirRow(string Code, string? Name, string? City, string? Country, double? Lat, double? Lon,
        string Hub, double? SharePct, long Flights, double PerDay, long Dep, long Arr, int Carriers, string[] TopCarriers,
        int Destinations, double CargoPct);

    private sealed record AptDirModel(long Generated, int Days, double Span, int WindowDays, bool Ready, string State,
        long PaxMovesUs, long NonAirline, List<AptDirRow> Airports);

    private readonly ConcurrentDictionary<string, (DateTime At, AptDirModel M)> _aptDirModels = new(StringComparer.Ordinal);

    /// <summary>FAA hub thresholds, as a fraction of the US total.</summary>
    internal static string HubClass(double share) =>
        share >= 0.01 ? "large" : share >= 0.0025 ? "medium" : share >= 0.0005 ? "small" : "nonhub";

    private bool IsCargoCarrier(string icao) =>
        _carrierByIcao.TryGetValue(icao, out var c) && string.Equals(c.Category, "cargo", StringComparison.OrdinalIgnoreCase);

    /// <summary>A catalog carrier that isn't cargo: what counts toward an airport's hub share.</summary>
    private bool IsPaxCarrier(string icao) =>
        _carrierByIcao.TryGetValue(icao, out var c) && !string.Equals(c.Category, "cargo", StringComparison.OrdinalIgnoreCase);

    private AptDirModel AirportDirectoryModel(int days, bool reveal)
    {
        var key = $"{days}|{reveal}";
        var ttl = FullyReady ? TimeSpan.FromMinutes(5) : TimeSpan.FromSeconds(15);
        if (_aptDirModels.TryGetValue(key, out var hit) && DateTime.UtcNow - hit.At < ttl) return hit.M;
        lock (_buildLocks.GetOrAdd("aptdirmodel|" + key, _ => new object()))
        {
            if (_aptDirModels.TryGetValue(key, out hit) && DateTime.UtcNow - hit.At < ttl) return hit.M;
            var m = BuildAirportDirectory(days, reveal);
            _aptDirModels[key] = (DateTime.UtcNow, m);
            return m;
        }
    }

    public byte[] AirportDirectoryJson(int days, bool reveal) =>
        Cached($"aptdir|{days}|{reveal}", () => AirportDirectoryModel(days, reveal))!;

    private AptDirModel BuildAirportDirectory(int days, bool reveal)
    {
        LoadCatalogIfChanged();
        PruneIfDue();
        long now = _now(), start = now - days * 86400L, nonAirline = 0;
        double span = SpanDays(days, now);
        var acc = new Dictionary<string, AptDirAcc>(StringComparer.Ordinal);
        AptDirAcc Apt(string code)
        {
            var k = AircraftFlightLog.AptKey(code);
            if (!acc.TryGetValue(k, out var a)) acc[k] = a = new AptDirAcc { Code = code };
            else if (code.Length > a.Code.Length) a.Code = code;
            return a;
        }

        foreach (var (key, tail) in _tails)
        {
            var all = MergedOf(tail);
            int i0 = LowerBound(all, start);
            if (i0 >= all.Length) continue;
            bool metaLoaded = false;
            for (int i = i0; i < all.Length; i++)
            {
                var f = all[i];
                if (f.T > now + 300) continue;
                if (!metaLoaded)
                {
                    metaLoaded = true;
                    if (!reveal && MetaFor(key)?.Blocked == true) break;
                }
                var p = Prefix(f.Cs);
                if (p.Length == 0) { nonAirline++; continue; }
                bool cargo = IsCargoCarrier(p), pax = IsPaxCarrier(p);
                if (f.O.Length > 0)
                {
                    var a = Apt(f.O);
                    a.Dep++;
                    if (cargo) a.CargoMoves++;
                    if (pax) a.PaxMoves++;
                    a.Carriers[p] = a.Carriers.GetValueOrDefault(p) + 1;
                    if (f.D.Length > 0) a.Dests.Add(AircraftFlightLog.AptKey(f.D));
                }
                if (f.D.Length > 0)
                {
                    var a = Apt(f.D);
                    a.Arr++;
                    if (cargo) a.CargoMoves++;
                    if (pax) a.PaxMoves++;
                    a.Carriers[p] = a.Carriers.GetValueOrDefault(p) + 1;
                    if (f.O.Length > 0) a.Dests.Add(AircraftFlightLog.AptKey(f.O));
                }
            }
        }

        // The denominator is US airports only: the FAA's shares are of US enplanements.
        var info = acc.ToDictionary(kv => kv.Key, kv => _airport(kv.Value.Code), StringComparer.Ordinal);
        bool Us(string k) => info[k] is { } a && DomesticCountries.Contains(a.Country);
        long paxUs = acc.Where(kv => Us(kv.Key)).Sum(kv => kv.Value.PaxMoves);
        long minMoves = Math.Max(3, (long)Math.Ceiling(span));   // about one movement a day to be listed

        var rows = new List<AptDirRow>();
        foreach (var (k, a) in acc)
        {
            long moves = a.Dep + a.Arr;
            if (moves < minMoves) continue;
            var ai = info[k];
            string hub;
            double? share = null;
            if (ai == null) hub = "unknown";
            else if (!DomesticCountries.Contains(ai.Country)) hub = "intl";
            else
            {
                share = paxUs > 0 ? (double)a.PaxMoves / paxUs : 0;
                hub = HubClass(share.Value);
            }
            rows.Add(new AptDirRow(a.Code, ai?.Name, ai?.City, ai?.Country, ai?.Lat, ai?.Lon, hub,
                share == null ? null : Math.Round(share.Value * 100, 3),
                moves, Math.Round(moves / span, 1), a.Dep, a.Arr, a.Carriers.Count,
                a.Carriers.OrderByDescending(c => c.Value).Take(5).Select(c => c.Key).ToArray(),
                a.Dests.Count, moves > 0 ? Math.Round(100.0 * a.CargoMoves / moves, 1) : 0));
        }
        rows.Sort((x, y) => y.Flights.CompareTo(x.Flights));
        return new AptDirModel(now, days, Math.Round(span, 2), WindowDays, FullyReady, StateText(), paxUs, nonAirline, rows);
    }

    // ── One airport ─────────────────────────────────────────────────────────────────
    /// <summary>Per (carrier, fleet type): movements, hour-of-day banks, turns and overnights at this airport.</summary>
    private sealed class Combo
    {
        public long Dep, Arr, AirMin, Timed, Turns, TurnSum, Nights;
        public readonly long[] DepH = new long[24], ArrH = new long[24];
    }
    private sealed class AptRoute
    {
        public string Code = "";
        public long Recent, Earlier;
        public readonly HashSet<string> Tails = new(StringComparer.Ordinal);
        public readonly Dictionary<(int C, int T), long[]> By = new();   // → [out, in, airMin, timed]
    }

    public byte[]? AirportJson(string code, int days, bool reveal)
    {
        code = (code ?? "").Trim().ToUpperInvariant();
        if (code.Length is < 3 or > 4 || !code.All(char.IsLetterOrDigit)) return null;
        return Cached($"airport|{AircraftFlightLog.AptKey(code)}|{days}|{reveal}", () => BuildAirport(code, days, reveal));
    }

    private object? BuildAirport(string code, int days, bool reveal)
    {
        LoadCatalogIfChanged();
        PruneIfDue();
        long now = _now(), start = now - days * 86400L, recentCut = now - 7 * 86400L;
        double span = SpanDays(days, now);
        var key = AircraftFlightLog.AptKey(code);
        var self = _airport(code);
        var tz = AirportTimeZone.For(self);
        TimeZoneInfo? tzi = null;
        if (tz != null) { try { tzi = TimeZoneInfo.FindSystemTimeZoneById(tz); } catch { tz = null; } }
        int LocalHour(long t)
        {
            var u = DateTimeOffset.FromUnixTimeSeconds(t).UtcDateTime;
            return tzi == null ? u.Hour : TimeZoneInfo.ConvertTimeFromUtc(u, tzi).Hour;
        }

        var carriers = new List<string>();
        var carrierIx = new Dictionary<string, int>(StringComparer.Ordinal);
        var types = new List<string>();
        var typeIx = new Dictionary<string, int>(StringComparer.Ordinal);
        int Ix(List<string> list, Dictionary<string, int> ix, string s)
        {
            if (!ix.TryGetValue(s, out var i)) { i = list.Count; list.Add(s); ix[s] = i; }
            return i;
        }
        var combos = new Dictionary<(int C, int T), Combo>();
        Combo ComboOf(int c, int t)
        {
            if (!combos.TryGetValue((c, t), out var x)) combos[(c, t)] = x = new Combo();
            return x;
        }
        var routes = new Dictionary<string, AptRoute>(StringComparer.Ordinal);
        var carrierTails = new Dictionary<int, HashSet<string>>();
        var typeTails = new Dictionary<int, HashSet<string>>();
        var daily = new SortedDictionary<string, long[]>(StringComparer.Ordinal);   // day → [dep, arr]
        var allTails = new HashSet<string>(StringComparer.Ordinal);
        string selfCode = code;
        long nonAirline = 0;

        foreach (var (tkey, tail) in _tails)
        {
            var all = MergedOf(tail);
            int i0 = LowerBound(all, start);
            bool touches = false;
            for (int i = i0; i < all.Length && !touches; i++)
                touches = AircraftFlightLog.AptKey(all[i].O) == key || AircraftFlightLog.AptKey(all[i].D) == key;
            if (!touches) continue;
            var meta = MetaFor(tkey);
            if (!reveal && meta?.Blocked == true) continue;
            int ti = Ix(types, typeIx, meta?.Type is { Length: > 0 } ty ? ty : "?");

            AircraftFlightLog.Entry prev = default;
            bool hasPrev = false;
            for (int i = i0; i < all.Length; i++)
            {
                var f = all[i];
                if (f.T > now + 300) continue;
                // A turn or a night here: this tail arrived, then its next leg left from here.
                if (hasPrev && AircraftFlightLog.AptKey(prev.D) == key && AircraftFlightLog.AptKey(f.O) == key
                    && prev.Last > 0 && StartOf(f) > prev.Last && Prefix(prev.Cs) is { Length: 3 } pc)
                {
                    long gap = StartOf(f) - prev.Last;
                    var cb = ComboOf(Ix(carriers, carrierIx, pc), ti);
                    if (gap < LongStop) { cb.Turns++; cb.TurnSum += gap; } else cb.Nights++;
                }
                prev = f;
                hasPrev = true;

                bool outb = AircraftFlightLog.AptKey(f.O) == key, inb = AircraftFlightLog.AptKey(f.D) == key;
                if (!outb && !inb) continue;
                var p = Prefix(f.Cs);
                if (p.Length == 0) { nonAirline++; continue; }
                if (outb && f.O.Length > selfCode.Length) selfCode = f.O;
                if (inb && f.D.Length > selfCode.Length) selfCode = f.D;
                int ci = Ix(carriers, carrierIx, p);
                var c = ComboOf(ci, ti);
                long am = AirMinutes(f);
                if (am > 0) { c.AirMin += am; c.Timed++; }
                var day = Day(f.T);
                if (!daily.TryGetValue(day, out var dd)) daily[day] = dd = new long[2];
                if (outb)
                {
                    c.Dep++;
                    dd[0]++;
                    c.DepH[LocalHour(f.Dep > 0 ? f.Dep : f.T)]++;
                }
                if (inb)
                {
                    c.Arr++;
                    if (!outb) dd[1]++;
                    if (f.Last > 0) c.ArrH[LocalHour(f.Last)]++;
                }
                (carrierTails.TryGetValue(ci, out var cs) ? cs : carrierTails[ci] = new(StringComparer.Ordinal)).Add(tkey);
                (typeTails.TryGetValue(ti, out var ts) ? ts : typeTails[ti] = new(StringComparer.Ordinal)).Add(tkey);
                allTails.Add(tkey);

                var other = outb ? f.D : f.O;
                if (outb && inb) other = f.O;                  // a local flight: same field both ends
                if (other.Length == 0) continue;
                var ok = AircraftFlightLog.AptKey(other);
                if (!routes.TryGetValue(ok, out var r)) routes[ok] = r = new AptRoute { Code = other };
                else if (other.Length > r.Code.Length) r.Code = other;
                if (!r.By.TryGetValue((ci, ti), out var v)) r.By[(ci, ti)] = v = new long[4];
                if (outb) v[0]++;
                if (inb) v[1]++;
                if (am > 0) { v[2] += am; v[3]++; }
                r.Tails.Add(tkey);
                if (f.T >= recentCut) r.Recent++; else r.Earlier++;
            }
        }
        if (combos.Count == 0 && self == null) return null;

        var dir = AirportDirectoryModel(days, reveal);
        var dirRow = dir.Airports.FirstOrDefault(a => AircraftFlightLog.AptKey(a.Code) == key);
        self ??= _airport(selfCode);

        var routeRows = routes.Values.OrderByDescending(r => r.By.Values.Sum(v => v[0] + v[1])).Select(r =>
        {
            var a = _airport(r.Code);
            long total = r.By.Values.Sum(v => v[0] + v[1]);
            return new
            {
                code = r.Code, name = a?.Name, city = a?.City, country = a?.Country, lat = a?.Lat, lon = a?.Lon,
                nm = a != null && self != null ? Math.Round(Nm(self.Lat, self.Lon, a.Lat, a.Lon)) : (double?)null,
                total, perWeek = Math.Round(total * 7 / span, 1), tails = r.Tails.Count, recent = r.Recent, earlier = r.Earlier,
                // [carrier index, type index, departures to it, arrivals from it, air minutes, timed legs]
                by = r.By.Select(kv => new[] { kv.Key.C, kv.Key.T, kv.Value[0], kv.Value[1], kv.Value[2], kv.Value[3] }).ToList(),
            };
        }).ToList();

        bool compare = days >= 14 && span >= 14;
        return new
        {
            code = selfCode, key, generated = now, days, span = Math.Round(span, 2), windowDays = WindowDays, ready = FullyReady,
            name = self?.Name, city = self?.City, country = self?.Country, lat = self?.Lat, lon = self?.Lon,
            tz, hub = dirRow?.Hub, sharePct = dirRow?.SharePct, paxMovesUs = dir.PaxMovesUs,
            nonAirline,
            tails = allTails.Count,
            carriers = carriers.Select((c, i) =>
            {
                _carrierByIcao.TryGetValue(c, out var cat);
                return new { icao = c, name = cat?.Name, category = cat?.Category ?? "other", tails = carrierTails.GetValueOrDefault(i)?.Count ?? 0 };
            }).ToList(),
            types = types.Select((t, i) => new { type = t, tails = typeTails.GetValueOrDefault(i)?.Count ?? 0 }).ToList(),
            combos = combos.Select(kv => new
            {
                c = kv.Key.C, t = kv.Key.T, dep = kv.Value.Dep, arr = kv.Value.Arr,
                airMin = kv.Value.AirMin, timed = kv.Value.Timed,
                turns = kv.Value.Turns, turnSum = kv.Value.TurnSum, nights = kv.Value.Nights,
                depH = kv.Value.DepH, arrH = kv.Value.ArrH,
            }).ToList(),
            routes = routeRows,
            daily = daily.Select(d => new { d = d.Key, dep = d.Value[0], arr = d.Value[1] }).ToList(),
            newRoutes = compare
                ? routes.Values.Where(r => r.Recent > 0 && r.Earlier == 0).OrderByDescending(r => r.Recent).Take(30)
                    .Select(r => new { code = r.Code, recent = r.Recent }).ToList()
                : null,
            droppedRoutes = compare
                ? routes.Values.Where(r => r.Earlier > 0 && r.Recent == 0).OrderByDescending(r => r.Earlier).Take(30)
                    .Select(r => new { code = r.Code, earlier = r.Earlier }).ToList()
                : null,
        };
    }
}

/// <summary>
/// IANA time zone for a US airport, from its state (OurAirports iso_region) with longitude splits for the states
/// that straddle a zone line. Approximate along those lines, which is the price of not carrying county boundaries;
/// the busy airports are all well clear of them. Null for anything outside the US and its territories, which the
/// page then shows in UTC.
/// </summary>
static class AirportTimeZone
{
    private const string E = "America/New_York", C = "America/Chicago", M = "America/Denver", P = "America/Los_Angeles";

    public static string? For(AirportDirectory.Airport? a) => a == null ? null : For(a.Country, a.Region, a.Lat, a.Lon);

    public static string? For(string country, string region, double lat, double lon)
    {
        switch (country)
        {
            case "PR": return "America/Puerto_Rico";
            case "VI": return "America/St_Thomas";
            case "GU": case "MP": return "Pacific/Guam";
            case "AS": return "Pacific/Pago_Pago";
            case "US": break;
            default: return null;
        }
        var st = region.StartsWith("US-", StringComparison.Ordinal) ? region[3..] : "";
        return st switch
        {
            "CT" or "DE" or "DC" or "GA" or "ME" or "MD" or "MA" or "NH" or "NJ" or "NY" or "NC" or "OH" or "PA"
                or "RI" or "SC" or "VT" or "VA" or "WV" => E,
            "AL" or "AR" or "IL" or "IA" or "LA" or "MN" or "MS" or "MO" or "OK" or "WI" => C,
            "CO" or "MT" or "NM" or "UT" or "WY" => M,
            "CA" or "NV" or "WA" => P,
            "AZ" => "America/Phoenix",
            "HI" => "Pacific/Honolulu",
            "AK" => lon < -169.5 ? "America/Adak" : "America/Anchorage",
            "FL" => lon < -85.0 ? C : E,                                  // the panhandle west of the Apalachicola
            "TN" => lon < -85.2 ? C : E,                                  // Nashville and Memphis Central; Knoxville, Chattanooga Eastern
            "KY" => lon < -86.0 ? C : E,                                  // Louisville and Lexington Eastern
            "IN" => lon < -86.9 && (lat > 41.0 || lat < 38.6) ? C : "America/Indiana/Indianapolis",
            "MI" => lon < -87.6 && lat > 45.0 ? C : "America/Detroit",
            "TX" => lon < -104.5 ? M : C,                                 // El Paso
            "KS" => lon < -101.4 ? M : C,
            "NE" => lon < -101.4 ? M : C,
            "SD" => lon < -100.6 ? M : C,
            "ND" => lon < -101.5 && lat < 47.4 ? M : C,
            "ID" => lat > 45.6 ? P : "America/Boise",
            "OR" => lon > -117.6 && lat < 44.6 ? "America/Boise" : P,     // Malheur County
            _ => null,
        };
    }
}
