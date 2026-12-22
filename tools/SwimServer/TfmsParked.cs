using System.Collections.Concurrent;
using System.Text.Json;
using System.Text.Json.Serialization;
using SwimServer;

/// <summary>What a planned flight needs to count as demand, kept after the bridge lets go of the
/// full record. Field meanings are <see cref="TfmsFlight"/>'s.</summary>
internal sealed class ParkedFlight
{
    public string Ref { get; set; } = "";
    public string Cs { get; set; } = "";
    public string Dep { get; set; } = "";
    public string Arr { get; set; } = "";
    public DateTime Etd { get; set; }
    public DateTime? Eta { get; set; }
    public DateTime? OrigDep { get; set; }
    public DateTime? OrigArr { get; set; }
    public string? Airline { get; set; }
    public string? Type { get; set; }
    public string? Engine { get; set; }
    public string? Cat { get; set; }
    public string? UserCat { get; set; }
    public string? Route { get; set; }
    public string? Afix { get; set; }
    public string? Dfix { get; set; }
    /// <summary>First and last center of the predicted route.</summary>
    public string? Ctr1 { get; set; }
    public string? Ctr2 { get; set; }
    public DateTime Seen { get; set; }

    /// <summary>The record to keep, or null when the flight is not waiting to depart: only PLANNED
    /// flights with a departure still to come, and only under TFMS's own reference (a record keyed
    /// by callsign could hand its times to the next leg).</summary>
    public static ParkedFlight? From(TfmsFlight f, DateTime now)
    {
        var planned = f.FlightStatus is null
            ? f.WasPlanned && f.Latitude == 0 && f.Longitude == 0
            : string.Equals(f.FlightStatus, "PLANNED", StringComparison.OrdinalIgnoreCase);
        if (!planned
            || f.RunwayDeparture.HasValue || f.RunwayArrival.HasValue || f.Etd is not { } etd || Expired(etd, now)
            || string.IsNullOrEmpty(f.FlightRef) || string.IsNullOrEmpty(f.Callsign)
            || string.IsNullOrWhiteSpace(f.DepArpt) || string.IsNullOrWhiteSpace(f.ArrArpt)) return null;
        static string? S(string? v) => string.IsNullOrWhiteSpace(v) ? null : string.Intern(v);
        return new ParkedFlight
        {
            Ref = f.FlightRef, Cs = f.Callsign, Dep = S(f.DepArpt)!, Arr = S(f.ArrArpt)!,
            Etd = etd, Eta = f.Eta, OrigDep = f.OriginalDeparture, OrigArr = f.OriginalArrival,
            Airline = S(f.Airline), Type = S(f.AircraftType), Engine = S(f.AircraftEngineClass),
            Cat = S(f.AircraftCategory), UserCat = S(f.UserCategory),
            Route = string.IsNullOrEmpty(f.RouteOfFlight) ? null : f.RouteOfFlight,
            Afix = S(f.ArrivalFix) ?? S(f.StarTransitionFix), Dfix = S(f.DepartureFix) ?? S(f.DpTransitionFix),
            Ctr1 = f.Centers is { Count: > 0 } c ? S(c[0].Name) : null,
            Ctr2 = f.Centers is { Count: > 0 } c2 ? S(c2[^1].Name) : null,
            Seen = f.LastSeen,
        };
    }

    /// <summary>TFMS announces a departure, or a timeout when there was none, so a parked flight half
    /// an hour past its ETD is one whose ending we missed.</summary>
    public static bool Expired(DateTime etd, DateTime now) => etd < now.AddMinutes(-30);

    public TfmsFlight ToFlight()
    {
        var f = new TfmsFlight
        {
            FlightRef = Ref, Callsign = Cs, DepArpt = Dep, ArrArpt = Arr, Etd = Etd, Eta = Eta,
            OriginalDeparture = OrigDep, OriginalArrival = OrigArr, Airline = Airline ?? "", AircraftType = Type,
            AircraftEngineClass = Engine, AircraftCategory = Cat, UserCategory = UserCat, RouteOfFlight = Route,
            ArrivalFix = Afix, DepartureFix = Dfix, FlightStatus = "PLANNED", LastSeen = Seen,
        };
        if (Ctr1 is not null) f.ParkedCenters = (Ctr1, Ctr2);
        return f;
    }
}

/// <summary>
/// Planned flights TFMS has not mentioned for 30 minutes.
///
/// <para>TFMS sends a planned flight when something about it changes, not on a clock, so silence
/// means "no change". The bridge used to drop it anyway: measured live, the ages of PLANNED records
/// ran level right up to the 30-minute cutoff, and an hour ahead the demand count held 27 of the 63
/// departures Atlanta went on to make. The full record is still dropped (it is large); this keeps
/// the few fields the demand counts use until the flight departs, is cancelled or times out.</para>
/// </summary>
partial class TfmsBridge
{
    private readonly ConcurrentDictionary<string, ParkedFlight> _parked = new();
    private const string ParkedFile = "tfms-planned.json";
    private static readonly JsonSerializerOptions ParkedJson = new() { DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull };

    public int ParkedCount => _parked.Count;

    private void Park(TfmsFlight f, DateTime now)
    {
        if (ParkedFlight.From(f, now) is { } p) _parked[p.Ref] = p;
    }

    /// <summary>The record for a flight TFMS is mentioning again, holding what was known of it.
    /// (Messages carry only some fields, so it would otherwise come back without its times.)</summary>
    private TfmsFlight NewOrUnparked(string key, string? flightRef)
    {
        if (!_parked.TryRemove(key, out var p)) return new TfmsFlight { FlightRef = flightRef ?? "" };
        var f = p.ToFlight();
        // The message may be its first radar track, which names no status: saying PLANNED for it
        // would hold an airborne flight on the ground.
        f.FlightStatus = null;
        f.WasPlanned = true;
        return f;
    }

    /// <summary>Drops parked flights that are past due or replaced by another record of the same
    /// callsign and city pair within three hours (TFMS reissues a flight under a new reference).</summary>
    internal void SweepParked(DateTime now)
    {
        var newest = new Dictionary<(string, string, string), ParkedFlight>();
        foreach (var (key, p) in _parked)
        {
            if (ParkedFlight.Expired(p.Etd, now) || _flights.ContainsKey(key)) { _parked.TryRemove(key, out _); continue; }
            if (_callsignIndex.TryGetValue(p.Cs, out var lk) && _flights.TryGetValue(lk, out var live)
                && live.DepArpt == p.Dep && live.ArrArpt == p.Arr
                && live.Etd is { } e && Math.Abs((e - p.Etd).TotalHours) < 3) { _parked.TryRemove(key, out _); continue; }
            var id = (p.Cs, p.Dep, p.Arr);
            if (newest.TryGetValue(id, out var o) && Math.Abs((o.Etd - p.Etd).TotalHours) < 3)
            {
                _parked.TryRemove(o.Seen >= p.Seen ? p.Ref : o.Ref, out _);
                if (o.Seen >= p.Seen) continue;
            }
            newest[id] = p;
        }
    }

    /// <summary>Parked flights and the live planned ones: a restart loses both, and TFMS may not
    /// mention some of them again before they depart.</summary>
    public void SaveParked(string cacheDir)
    {
        var now = DateTime.UtcNow;
        var list = _parked.Values.Concat(_flights.Values.Select(f => ParkedFlight.From(f, now)).OfType<ParkedFlight>())
            .DistinctBy(p => p.Ref).ToList();
        if (list.Count == 0) return;   // nothing received yet: keep the last good file
        var path = Path.Combine(cacheDir, ParkedFile);
        using (var fs = File.Create(path + ".tmp")) JsonSerializer.Serialize(fs, list, ParkedJson);
        File.Move(path + ".tmp", path, overwrite: true);
    }

    public void LoadParked(string cacheDir)
    {
        var path = Path.Combine(cacheDir, ParkedFile);
        if (!File.Exists(path)) return;
        try
        {
            using var fs = File.OpenRead(path);
            foreach (var p in JsonSerializer.Deserialize<List<ParkedFlight>>(fs, ParkedJson) ?? new())
                if (p.Ref.Length > 0 && !ParkedFlight.Expired(p.Etd, DateTime.UtcNow)) _parked[p.Ref] = p;
            Console.WriteLine($"[TFMS] restored {_parked.Count} planned flights");
        }
        catch (Exception ex) { Console.WriteLine($"[TFMS] planned flights load failed: {ex.Message}"); }
    }
}
