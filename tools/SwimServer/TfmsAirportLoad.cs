using SwimServer;

/// <summary>
/// Airport Monitor Alert counts, as the TSD's NAS Monitor and map alerts use them (TSD-C Reference
/// Manual 9.6, "Show Alerts" and "NAS Monitor Bar Chart"): for each airport, the number of
/// arrivals and departures projected in each 15-minute interval, kept apart because "excessive
/// arrivals or departures trigger alerts independently". Unlike a sector (a peak at any instant),
/// an airport counts every flight whose time falls in the interval. Each count is split into
/// active flights (red in the manual's bar chart) and proposed ones (yellow): the interval is red
/// when the active count alone exceeds MAP On, yellow when the total does.
///
/// <para>Times and firmness come from <see cref="DemandChart.Classify"/>, the same rules as the
/// demand bar graph: an arrival is active once airborne, a departure once it has gone (binned at
/// its actual time).</para>
/// </summary>
internal static class AirportLoad
{
    /// <summary>One flight's contribution: airport (LID), arrival or departure, time, active.</summary>
    public readonly record struct Item(string Apt, bool Arrival, DateTime T, bool Active);

    public sealed class Counts
    {
        public required int[] Arr { get; init; }
        public required int[] ArrAct { get; init; }
        public required int[] Dep { get; init; }
        public required int[] DepAct { get; init; }
    }

    /// <summary>Bins items into <paramref name="nb"/> intervals of <paramref name="bin"/> minutes
    /// from <paramref name="from"/>, per airport. Items outside the window are ignored.</summary>
    public static Dictionary<string, Counts> Bins(IEnumerable<Item> items, DateTime from, int nb, int bin)
    {
        var outp = new Dictionary<string, Counts>(StringComparer.OrdinalIgnoreCase);
        var span = TimeSpan.FromMinutes(bin);
        foreach (var it in items)
        {
            if (it.T < from) continue;
            var i = (int)((it.T - from).Ticks / span.Ticks);
            if (i >= nb) continue;
            if (!outp.TryGetValue(it.Apt, out var c))
                outp[it.Apt] = c = new Counts { Arr = new int[nb], ArrAct = new int[nb], Dep = new int[nb], DepAct = new int[nb] };
            if (it.Arrival) { c.Arr[i]++; if (it.Active) c.ArrAct[i]++; }
            else { c.Dep[i]++; if (it.Active) c.DepAct[i]++; }
        }
        return outp;
    }

    /// <summary>Active = done or airborne in <see cref="DemandChart"/> terms.</summary>
    public static bool IsActive(string cat) => cat is DemandChart.Done or DemandChart.Active;

    /// <summary>A published hourly rate as a per-interval count, rounded up (33 for 132/hr at 15
    /// min). Null when there is no rate.</summary>
    public static int? PerInterval(int? hourly, int bin) =>
        hourly is > 0 ? (int)Math.Ceiling(hourly.Value * bin / 60.0) : null;
}

partial class TfmsBridge
{
    /// <summary>
    /// Every TFMS flight's arrival and departure demand items in [from, to), in one pass. With
    /// <paramref name="only"/> set, only those airports (LIDs).
    /// </summary>
    public List<AirportLoad.Item> AirportLoadItems(DateTime from, DateTime to, ISet<string>? only)
    {
        var outp = new List<AirportLoad.Item>();
        foreach (var f in _flights.Values)
        {
            foreach (var isArr in new[] { true, false })
            {
                var raw = isArr ? f.ArrArpt : f.DepArpt;
                if (string.IsNullOrWhiteSpace(raw)) continue;
                var lid = NasRoutes.Lid(raw);
                if (only is not null && !only.Contains(lid)) continue;
                var c = DemandChart.Classify(f.FlightStatus, f.Eta, f.Etd, f.RunwayDeparture, f.RunwayArrival,
                    !string.IsNullOrEmpty(f.RouteOfFlight), f.Latitude != 0 || f.Longitude != 0, isArr);
                if (c is null || c.Value.T < from || c.Value.T >= to) continue;
                outp.Add(new AirportLoad.Item(lid, isArr, c.Value.T, AirportLoad.IsActive(c.Value.Cat)));
            }
        }
        foreach (var p in _parked.Values)
        {
            if (_flights.ContainsKey(p.Ref)) continue;
            foreach (var isArr in new[] { true, false })
            {
                if ((isArr ? p.Eta : p.Etd) is not { } t || t < from || t >= to) continue;
                var lid = NasRoutes.Lid(isArr ? p.Arr : p.Dep);
                if (only is null || only.Contains(lid)) outp.Add(new AirportLoad.Item(lid, isArr, t, false));
            }
        }
        return outp;
    }
}
