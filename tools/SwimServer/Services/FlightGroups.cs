using System.Globalization;

namespace SwimServer;

/// <summary>
/// One flight, however many SFDPS records it has, and what is happening to it.
///
/// <para><b>A GUFI is not a flight.</b> Each center's ERAM publishes its own copy of a flight plan
/// under its own GUFI, so one airplane routinely has two or three records with the same callsign,
/// squawk and departure time and positions under a mile apart (measured 2026-12-17: JSX5120,
/// WUP691, N1963M, N39EQ, two ACTIVE copies each, from different reporting centers). Copies can
/// even disagree on the destination (ERY69 KMIA vs KMFD), so the destination is not part of the
/// key. Keying on the GUFI therefore cannot de-duplicate anything.</para>
///
/// <para><b>Two records are one flight</b> when they share a callsign and either (a) the same
/// origin (leading K ignored) with actual departure times within 3 minutes, or (b) both have a
/// position under 60 s old within 5 nm of each other. Over a 9,313-record snapshot, rule (a)
/// joined 34 pairs and none were more than 20 nm apart. A different departure time or origin with
/// no shared position is a different leg (the next leg is usually filed while the current one is
/// airborne: 250 of 440 multi-record callsigns were exactly that), and stays separate.</para>
///
/// <para><b>Lifecycle</b> is decided for the flight, not per copy, from what SFDPS says and what
/// the radar is doing:</para>
/// <list type="bullet">
/// <item>LANDED: any copy COMPLETED.</item>
/// <item>AIRBORNE: any copy has a position under 60 s old. This includes a copy SFDPS marks
/// DROPPED: after a handoff SFDPS can mark the flight DROPPED while the next center keeps
/// tracking it (see DroppedStatus).</item>
/// <item>CANCELLED: every copy CANCELLED.</item>
/// <item>PROPOSED: no copy ever had a position, and none says ACTIVE.</item>
/// <item>ARRIVED: positions stopped with the last one within 20 nm of the destination and under
/// 3,000 ft above its field elevation. SFDPS often never sends COMPLETED: of 458 DROPPED flights
/// whose radar had stopped (2026-12-17), 237 were last seen within 20 nm of the destination below
/// 6,000 ft.</item>
/// <item>LEFT: positions stopped and the destination is outside the FAA's NASR (foreign), so the
/// flight left FAA airspace (109 of those 458).</item>
/// <item>ENDED: had positions, none fresh, and SFDPS says DROPPED: updates stopped en route
/// (oceanic, went VFR, or lost).</item>
/// <item>NO_RADAR: SFDPS still says ACTIVE but no copy has a fresh position (radar lost the
/// target, or an ACTIVE plan that has not been tracked yet).</item>
/// </list>
/// </summary>
static class FlightGroups
{
    public const int FreshSec = 60;
    public const double NearNm = 5.0;
    public const double DepartureSlackSec = 180;

    public const double ArrivedNm = 20;
    public const double ArrivedAglFt = 3000;

    public sealed record Result(string Key, bool Primary, string Lifecycle, string[] Copies);

    /// <summary>Where an airport is and its field elevation; null when NASR does not know it.</summary>
    public delegate (double Lat, double Lon, double? ElevFt)? AirportLookup(string id);

    public static Dictionary<FlightState, Result> Build(IEnumerable<FlightState> flights, DateTime nowUtc,
        AirportLookup? airport = null)
    {
        var result = new Dictionary<FlightState, Result>(ReferenceEqualityComparer.Instance);
        var byCallsign = new Dictionary<string, List<FlightState>>(StringComparer.OrdinalIgnoreCase);
        foreach (var f in flights)
        {
            if (string.IsNullOrEmpty(f.Callsign))
            {
                result[f] = Single(f, nowUtc, airport);
                continue;
            }
            if (!byCallsign.TryGetValue(f.Callsign, out var l)) byCallsign[f.Callsign] = l = new();
            l.Add(f);
        }
        foreach (var list in byCallsign.Values)
        {
            if (list.Count == 1) { result[list[0]] = Single(list[0], nowUtc, airport); continue; }
            var parent = Enumerable.Range(0, list.Count).ToArray();
            int Find(int i) { while (parent[i] != i) i = parent[i] = parent[parent[i]]; return i; }
            for (int i = 0; i < list.Count; i++)
                for (int j = i + 1; j < list.Count; j++)
                    if (SameFlight(list[i], list[j], nowUtc)) parent[Find(i)] = Find(j);
            foreach (var g in Enumerable.Range(0, list.Count).GroupBy(Find))
            {
                var members = g.Select(i => list[i]).ToList();
                var primary = members.OrderBy(m => m, Preference(nowUtc)).First();
                var key = members.Select(m => m.Gufi).Min(StringComparer.Ordinal)!;
                var life = Lifecycle(members, nowUtc, airport);
                var copies = members.Select(m => $"{m.ReportingFacility ?? "?"}:{m.Gufi}").ToArray();
                foreach (var m in members)
                    result[m] = new Result(key, ReferenceEquals(m, primary), life, copies);
            }
        }
        return result;
    }

    /// <summary>Runs <see cref="Build"/> and stores the answer on each record.</summary>
    public static void Apply(IEnumerable<FlightState> flights, DateTime nowUtc, AirportLookup? airport = null)
    {
        foreach (var (f, r) in Build(flights, nowUtc, airport))
        {
            f.FlightKey = r.Key;
            f.FlightPrimary = r.Primary;
            f.Lifecycle = r.Lifecycle;
            f.FlightCopies = r.Copies.Length > 1 ? r.Copies : null;
        }
    }

    static Result Single(FlightState f, DateTime now, AirportLookup? airport) =>
        new(f.Gufi, true, Lifecycle(new[] { f }, now, airport), new[] { $"{f.ReportingFacility ?? "?"}:{f.Gufi}" });

    internal static bool Fresh(FlightState f, DateTime now) =>
        f.Latitude.HasValue && f.LastPositionTime != default && (now - f.LastPositionTime).TotalSeconds <= FreshSec;

    internal static bool SameFlight(FlightState a, FlightState b, DateTime now)
    {
        if (Fresh(a, now) && Fresh(b, now) && DistanceNm(a, b) <= NearNm) return true;
        var oa = NormAirport(a.Origin);
        if (oa is null || oa != NormAirport(b.Origin)) return false;
        return Departure(a) is { } da && Departure(b) is { } db
            && Math.Abs((da - db).TotalSeconds) <= DepartureSlackSec;
    }

    internal static string Lifecycle(IReadOnlyCollection<FlightState> m, DateTime now, AirportLookup? airport = null)
    {
        if (m.Any(f => f.FlightStatus == "COMPLETED")) return "LANDED";
        if (m.Any(f => Fresh(f, now))) return "AIRBORNE";
        if (m.All(f => f.FlightStatus == "CANCELLED")) return "CANCELLED";
        var everPositioned = m.Any(f => f.LastPositionTime != default && f.Latitude.HasValue);
        if (!everPositioned && !m.Any(f => f.FlightStatus is "ACTIVE" or "DROPPED")) return "PROPOSED";
        if (everPositioned && airport is not null && WhereItEnded(m, airport) is { } where) return where;
        if (m.Any(f => f.FlightStatus == "ACTIVE")) return "NO_RADAR";
        if (m.Any(f => f.FlightStatus == "DROPPED")) return "ENDED";
        return everPositioned ? "NO_RADAR" : "PROPOSED";
    }

    /// <summary>
    /// For a flight whose radar has stopped: ARRIVED if the last position was close to the
    /// destination and low over its field, LEFT if the destination is not in NASR (foreign), else
    /// null. Uses the copy with the latest position, and the destination that copy carries.
    /// </summary>
    internal static string? WhereItEnded(IReadOnlyCollection<FlightState> m, AirportLookup airport)
    {
        var last = m.Where(f => f.Latitude.HasValue && f.LastPositionTime != default)
            .OrderByDescending(f => f.LastPositionTime).First();
        var destId = last.Destination ?? m.Select(f => f.Destination).FirstOrDefault(d => d is not null);
        if (string.IsNullOrWhiteSpace(destId)) return null;
        var dest = airport(destId.Trim().ToUpperInvariant());
        if (dest is null)
            return destId.Length == 4 && char.IsLetter(destId[0]) ? "LEFT" : null;
        var (lat, lon, elev) = dest.Value;
        var dLat = last.Latitude!.Value - lat;
        var dLon = (last.Longitude!.Value - lon) * Math.Cos(lat * Math.PI / 180);
        var nm = Math.Sqrt(dLat * dLat + dLon * dLon) * 60;
        var agl = (last.ReportedAltitude ?? double.MaxValue) - (elev ?? 0);
        return nm <= ArrivedNm && agl <= ArrivedAglFt ? "ARRIVED" : null;
    }

    /// <summary>Which copy represents the flight: one being tracked now, by the center whose
    /// copy it is, then the freshest, then ACTIVE over anything else.</summary>
    static IComparer<FlightState> Preference(DateTime now) => Comparer<FlightState>.Create((a, b) =>
    {
        int c = Fresh(b, now).CompareTo(Fresh(a, now));
        if (c != 0) return c;
        c = SelfControlled(b).CompareTo(SelfControlled(a));
        if (c != 0) return c;
        c = b.LastPositionTime.CompareTo(a.LastPositionTime);
        if (c != 0) return c;
        c = (b.FlightStatus == "ACTIVE").CompareTo(a.FlightStatus == "ACTIVE");
        if (c != 0) return c;
        c = b.LastSeen.CompareTo(a.LastSeen);
        return c != 0 ? c : string.CompareOrdinal(a.Gufi, b.Gufi);
    });

    static bool SelfControlled(FlightState f) =>
        f.ReportingFacility is not null && f.ReportingFacility == f.ControllingFacility;

    internal static string? NormAirport(string? a)
    {
        if (string.IsNullOrWhiteSpace(a)) return null;
        a = a.Trim().ToUpperInvariant();
        return a.Length == 4 && a[0] == 'K' ? a[1..] : a;
    }

    static DateTime? Departure(FlightState f) =>
        DateTime.TryParse(f.ActualDepartureTime, CultureInfo.InvariantCulture,
            DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var t) ? t : null;

    static double DistanceNm(FlightState a, FlightState b)
    {
        var dLat = a.Latitude!.Value - b.Latitude!.Value;
        var dLon = (a.Longitude!.Value - b.Longitude!.Value) * Math.Cos(a.Latitude.Value * Math.PI / 180);
        return Math.Sqrt(dLat * dLat + dLon * dLon) * 60;
    }
}
