// Airborne holding, landings and the final-approach load for arrival fields, from the SFDPS
// radar track of every flight with a destination.
//
// The detection rules are ported from vatflow's shared/arrival-track.js
// (github.com/djbrombizzle/vatflow, by Matt, used with his permission). vatflow runs them on
// one field's VATSIM snapshots in the browser; here one server-side pass covers every field,
// because a hold is only seen if someone was watching while it happened.
//
// Holding: the aircraft has turned through HoldTurnDeg or more, all one way, within the last
// HoldWindow while HoldMinNm to HoldRangeNm from its destination. That is a racetrack or a 360
// for spacing (both are airborne delay); a downwind, base and final add up to 180-270 degrees
// and are inside HoldMinNm anyway. A hold ends once the aircraft has flown HoldExit without
// turning through more than 90 degrees.
//
// Landing: SFDPS's ground speed goes stale at touchdown (see CLAUDE.md, "What a flight is
// DOING"), so vatflow's "seen slow on the ground" test cannot be used. A landing is a flight
// last seen within LandNearNm of its destination and under LandAglFt above the field whose
// radar then stops, or which SFDPS marks COMPLETED. It is timed at the last fix.

using System.Collections.Concurrent;

sealed class ArrivalWatch
{
    public const double HoldRangeNm = 200;
    public const double HoldMinNm = 25;          // closer in, turns are the downwind, base and final
    public const double HoldTurnDeg = 330;
    public static readonly TimeSpan HoldWindow = TimeSpan.FromMinutes(9);
    public static readonly TimeSpan HoldExit = TimeSpan.FromMinutes(4);
    public const double LandNearNm = 10;
    public const double LandAglFt = 2500;
    public const double FinalNm = 40;            // the "finals load" box
    /// <summary>A track not updated for this long has stopped (landed, or left radar).</summary>
    public static readonly TimeSpan Stopped = TimeSpan.FromMinutes(2);
    static readonly TimeSpan Forget = TimeSpan.FromMinutes(15);
    static readonly TimeSpan Keep = TimeSpan.FromHours(24);
    static readonly TimeSpan Reland = TimeSpan.FromMinutes(30);

    /// <summary>One radar position of one flight, as the caller read it from SFDPS.</summary>
    public readonly record struct Sample(string Callsign, string Dest, double Lat, double Lon,
        double? AltFt, double? Gs, double? Vx, double? Vy, DateTime Fix, bool Completed,
        string? Origin = null, string? Type = null, string? Star = null);

    public readonly record struct Field(double Lat, double Lon, double ElevFt);

    sealed class Ac
    {
        public string Cs = "", Apt = "";
        public string? Dep, Type, Star;
        public DateTime Fix;
        public double Lat, Lon, Dist, Agl;
        public double? Alt, Gs, Hdg;
        public readonly List<(DateTime t, double hdg)> Hist = new();
        public DateTime? HoldSince;
        public double HoldBrg, HoldNm;
        public bool Landed;
    }

    public sealed record Hold(string Cs, string Apt, DateTime Start, DateTime End, double Nm, string Dir,
        string? Dep, string? Type, string? Star);
    public sealed record Landing(string Cs, string Apt, DateTime T, string? Dep, string? Type, string? Star, string How);

    readonly ConcurrentDictionary<string, Ac> _ac = new(StringComparer.OrdinalIgnoreCase);
    readonly List<Hold> _holds = new();
    readonly List<Landing> _landings = new();
    readonly object _lock = new();
    DateTime _since = DateTime.MinValue;

    /// <summary>When the watch began (process start, or the first pass). Earlier time is not covered.</summary>
    public DateTime? WatchingSince => _since == DateTime.MinValue ? null : _since;

    static string Lid(string? a) => a is { Length: 4 } && a[0] == 'K' ? a[1..] : (a ?? "").ToUpperInvariant();

    public static double Nm(double lat1, double lon1, double lat2, double lon2)
    {
        static double R(double x) => x * Math.PI / 180;
        var h = Math.Pow(Math.Sin(R(lat2 - lat1) / 2), 2)
              + Math.Cos(R(lat1)) * Math.Cos(R(lat2)) * Math.Pow(Math.Sin(R(lon2 - lon1) / 2), 2);
        return 2 * 3440.065 * Math.Asin(Math.Min(1, Math.Sqrt(h)));
    }

    public static double Bearing(double lat1, double lon1, double lat2, double lon2)
    {
        static double R(double x) => x * Math.PI / 180;
        var y = Math.Sin(R(lon2 - lon1)) * Math.Cos(R(lat2));
        var x = Math.Cos(R(lat1)) * Math.Sin(R(lat2)) - Math.Sin(R(lat1)) * Math.Cos(R(lat2)) * Math.Cos(R(lon2 - lon1));
        return (Math.Atan2(y, x) * 180 / Math.PI + 360) % 360;
    }

    /// <summary>Signed turn from one heading to another, -180..180.</summary>
    public static double Turn(double from, double to) => ((to - from + 540) % 360) - 180;

    static readonly string[] Compass = { "N", "NE", "E", "SE", "S", "SW", "W", "NW" };
    public static string Dir(double brg) => Compass[(int)Math.Round(brg / 45) % 8];

    static double TurnSince(List<(DateTime t, double hdg)> hist, DateTime since)
    {
        double sum = 0;
        for (int i = 1; i < hist.Count; i++)
            if (hist[i].t >= since) sum += Turn(hist[i - 1].hdg, hist[i].hdg);
        return sum;
    }

    /// <summary>
    /// One pass over every positioned flight. Samples are read from SFDPS each time; a fix
    /// already seen is ignored, so calling this more often than the radar updates is harmless.
    /// </summary>
    public void Update(IEnumerable<Sample> samples, Func<string, Field?> field, DateTime now)
    {
        lock (_lock)
        {
            if (_since == DateTime.MinValue) _since = now;
            foreach (var s in samples)
            {
                var apt = Lid(s.Dest);
                if (apt.Length == 0) continue;
                var key = s.Callsign.ToUpperInvariant() + "|" + apt;
                var a = _ac.GetOrAdd(key, _ => new Ac { Cs = s.Callsign.ToUpperInvariant(), Apt = apt });
                a.Dep = Lid(s.Origin); a.Type = s.Type ?? a.Type; a.Star = s.Star ?? a.Star;
                if (s.Completed && !a.Landed && a.Fix != default && a.Dist <= LandNearNm * 3)
                {
                    Land(a, a.Fix, "COMPLETED");
                    continue;
                }
                if (s.Fix <= a.Fix) continue;            // nothing new from radar
                if (field(apt) is not { } f) continue;
                if (a.Landed && s.Fix - a.Fix > Reland) a.Landed = false;   // the next leg to the same field
                double? hdg = s.Vx is { } vx && s.Vy is { } vy && (vx != 0 || vy != 0)
                    ? (Math.Atan2(vx, vy) * 180 / Math.PI + 360) % 360
                    : a.Fix != default && Nm(a.Lat, a.Lon, s.Lat, s.Lon) > 0.2 ? Bearing(a.Lat, a.Lon, s.Lat, s.Lon) : null;
                if (a.Fix != default && s.Fix - a.Fix > Stopped) { a.Hist.Clear(); }   // a gap is not a turn
                a.Fix = s.Fix; a.Lat = s.Lat; a.Lon = s.Lon; a.Alt = s.AltFt; a.Gs = s.Gs; a.Hdg = hdg ?? a.Hdg;
                a.Dist = Nm(s.Lat, s.Lon, f.Lat, f.Lon);
                a.Agl = (s.AltFt ?? 99999) - f.ElevFt;
                if (a.Landed) continue;
                if (hdg is null) continue;              // no velocity on this one: neither a turn nor a straight leg
                if (a.Dist > HoldRangeNm || (a.Dist < HoldMinNm && a.HoldSince == null))
                {
                    a.Hist.Clear();
                    if (a.HoldSince != null) CloseHold(a, s.Fix);
                    continue;
                }
                a.Hist.Add((s.Fix, hdg.Value));
                a.Hist.RemoveAll(h => s.Fix - h.t > HoldWindow);
                var swept = Math.Abs(TurnSince(a.Hist, s.Fix - HoldWindow));
                if (a.HoldSince == null && swept >= HoldTurnDeg)
                {
                    a.HoldSince = a.Hist[0].t;
                    a.HoldBrg = Bearing(f.Lat, f.Lon, s.Lat, s.Lon);
                    a.HoldNm = Math.Round(a.Dist);
                }
                else if (a.HoldSince is { } hs && s.Fix - hs >= HoldExit
                         && Math.Abs(TurnSince(a.Hist, s.Fix - HoldExit)) < 90)
                {
                    CloseHold(a, s.Fix - HoldExit);
                    a.Hist.Clear();
                }
            }
            // Tracks that stopped: a landing if they stopped low and close to the field.
            foreach (var (key, a) in _ac)
            {
                if (a.Fix == default) { _ac.TryRemove(key, out _); continue; }
                var quiet = now - a.Fix;
                if (quiet <= Stopped) continue;
                if (!a.Landed && a.Dist <= LandNearNm && a.Agl <= LandAglFt) Land(a, a.Fix, "RADAR");
                if (a.HoldSince != null) CloseHold(a, a.Fix);
                if (quiet > Forget) _ac.TryRemove(key, out _);
            }
            _holds.RemoveAll(h => now - h.End > Keep);
            _landings.RemoveAll(l => now - l.T > Keep);
        }
    }

    void Land(Ac a, DateTime t, string how)
    {
        a.Landed = true;
        if (a.HoldSince != null) CloseHold(a, t);
        a.Hist.Clear();
        if (_landings.Any(l => l.Cs == a.Cs && l.Apt == a.Apt && (t - l.T).Duration() < Reland)) return;
        _landings.Add(new Landing(a.Cs, a.Apt, t, a.Dep, a.Type, a.Star, how));
    }

    void CloseHold(Ac a, DateTime end)
    {
        var start = a.HoldSince!.Value;
        a.HoldSince = null;
        if (end <= start) return;
        _holds.Add(new Hold(a.Cs, a.Apt, start, end, a.HoldNm, Dir(a.HoldBrg), a.Dep, a.Type, a.Star));
    }

    /// <summary>One field's picture: who is holding, recent holds, landings per hour, and the finals load.</summary>
    public object Snapshot(string aptIn, DateTime now, Func<string, bool>? hide = null)
    {
        var apt = Lid(aptIn);
        hide ??= _ => false;
        lock (_lock)
        {
            var mine = _ac.Values.Where(a => a.Apt == apt && !a.Landed && now - a.Fix <= Stopped && !hide(a.Cs)).ToList();
            var holding = mine.Where(a => a.HoldSince != null).OrderBy(a => a.HoldSince)
                .Select(a => new
                {
                    cs = a.Cs, since = a.HoldSince, min = Math.Round((now - a.HoldSince!.Value).TotalMinutes, 1),
                    nm = a.HoldNm, dir = Dir(a.HoldBrg), dist = Math.Round(a.Dist), alt = a.Alt, dep = a.Dep,
                    type = a.Type, star = a.Star,
                }).ToList();
            var holds = _holds.Where(h => h.Apt == apt && !hide(h.Cs)).OrderByDescending(h => h.End).Take(50)
                .Select(h => new
                {
                    cs = h.Cs, start = h.Start, end = h.End, min = Math.Round((h.End - h.Start).TotalMinutes, 1),
                    nm = h.Nm, dir = h.Dir, dep = h.Dep, type = h.Type, star = h.Star,
                }).ToList();
            var lands = _landings.Where(l => l.Apt == apt).ToList();
            // Before the first pass nothing is covered: no landings then means not watched.
            var since = WatchingSince ?? now;
            var covered = Math.Min(60, Math.Max(0, (now - since).TotalMinutes));
            // A track restored from the flight cache lands at its last fix, before the watch began;
            // counting it against the minutes watched read 52 landings in 15 minutes at ATL.
            var from60 = now.AddMinutes(-60) > since ? now.AddMinutes(-60) : since;
            var last60 = lands.Count(l => l.T >= from60 && l.T <= now);
            var slot0 = new DateTime(now.Ticks - now.Ticks % TimeSpan.FromMinutes(15).Ticks, DateTimeKind.Utc);
            var slots = Enumerable.Range(0, 8).Select(k =>
            {
                var start = slot0.AddMinutes(-15 * (7 - k));
                var end = start.AddMinutes(15);
                var cov = Math.Max(0, ((end < now ? end : now) - (start > since ? start : since)).TotalMinutes);
                return new { start, n = lands.Count(l => l.T >= start && l.T < end), covered = Math.Round(Math.Min(15, cov)) };
            }).ToList();
            var bands = new[] { 10, 20, 30, 40 }.Select(b => new
            {
                nm = b,
                n = mine.Count(a => a.Dist <= b && a.Dist > b - 10),
            }).ToList();
            var recent = lands.Where(l => !hide(l.Cs)).OrderByDescending(l => l.T).Take(30)
                .Select(l => new { cs = l.Cs, t = l.T, dep = l.Dep, type = l.Type, star = l.Star, how = l.How }).ToList();
            return new
            {
                apt, ts = now, watchingSince = WatchingSince,
                holding,
                holds,
                landings = new
                {
                    last60, covered = Math.Round(covered),
                    perHr = covered >= 20 ? (int?)Math.Round(last60 * 60 / covered) : null,
                    slots, recent,
                },
                finals = new { withinNm = FinalNm, total = bands.Sum(b => b.n), bands },
            };
        }
    }

    /// <summary>
    /// Every flight in a hold now, for the ERAM scope's H position symbol and HOLD LIST
    /// (TI 6110.100 4.5, 12). Keyed by callsign and destination LID, as the scope matches.
    /// </summary>
    public IReadOnlyList<object> HoldingNow(DateTime now, Func<string, bool>? hide = null)
    {
        hide ??= _ => false;
        lock (_lock)
        {
            return _ac.Values.Where(a => a.HoldSince != null && !a.Landed && now - a.Fix <= Stopped && !hide(a.Cs))
                .OrderBy(a => a.HoldSince)
                .Select(a => (object)new
                {
                    cs = a.Cs, apt = a.Apt, since = a.HoldSince,
                    min = Math.Round((now - a.HoldSince!.Value).TotalMinutes, 1),
                    nm = a.HoldNm, dir = Dir(a.HoldBrg), alt = a.Alt, type = a.Type, dep = a.Dep,
                })
                .ToList();
        }
    }

    /// <summary>"CALLSIGN|DEST" (LID) for every flight in a hold now, for the post-ops recorder.</summary>
    public HashSet<string> HoldingKeys(DateTime now)
    {
        lock (_lock)
            return _ac.Values.Where(a => a.HoldSince != null && !a.Landed && now - a.Fix <= Stopped)
                .Select(a => a.Cs.ToUpperInvariant() + "|" + a.Apt).ToHashSet(StringComparer.OrdinalIgnoreCase);
    }

    /// <summary>Fields with anyone holding now, busiest first, for a directory or the home page.</summary>
    public object Summary(DateTime now, Func<string, bool>? hide = null)
    {
        hide ??= _ => false;
        lock (_lock)
        {
            return _ac.Values.Where(a => a.HoldSince != null && !a.Landed && now - a.Fix <= Stopped && !hide(a.Cs))
                .GroupBy(a => a.Apt)
                .Select(g => new { apt = g.Key, holding = g.Count(), longestMin = Math.Round(g.Max(a => (now - a.HoldSince!.Value).TotalMinutes), 1) })
                .OrderByDescending(x => x.holding).ToList();
        }
    }
}
