/// <summary>
/// Flights entering a TFMS FEA/FCA: the demand an AFP is modeled on (FSM v8.4 C.4). See
/// <see cref="AfpModel"/> for how the entry time is found.
/// </summary>
partial class TfmsBridge
{
    public sealed record FcaEntry(DemandFlight Flight, DateTime Entry, bool FromTfms, string? OnFca);

    /// <summary>The area by id, or null.</summary>
    public TfmsFca? FcaById(string id) => _fcas.TryGetValue(id, out var f) ? f : null;

    /// <summary>
    /// Every flight whose entry into the area falls in [from, to): TFMS's entry time from the
    /// area's flight list when it has one, else the first crossing of its route traversal.
    /// Landed flights are left out.
    /// </summary>
    public List<FcaEntry> FcaEntries(TfmsFca fca, DateTime from, DateTime to, bool reveal)
    {
        var outp = new List<FcaEntry>();
        _tmis.TryGetValue(fca.FcaId, out var list);
        var isLine = string.Equals(fca.Shape, "line", StringComparison.OrdinalIgnoreCase);
        foreach (var f in _flights.Values)
        {
            if (f.RunwayArrival.HasValue) continue;
            if (string.Equals(f.FlightStatus?.Trim(), "COMPLETED", StringComparison.OrdinalIgnoreCase)) continue;
            DateTime? entry = null;
            var fromTfms = false;
            if (list is not null && f.Callsign is { } cs && list.Flights.TryGetValue(cs, out var lf) && lf.EntryTime is { } et)
            {
                entry = et; fromTfms = true;
            }
            else if (fca.Points is { Count: >= 2 } pts && f.Waypoints is { Count: >= 2 } wps
                     && (f.TraversalBase ?? f.Etd) is { } b)
            {
                entry = AfpModel.EntryTime(wps.Select(w => new AfpModel.RoutePoint(w.Lat, w.Lon, w.ElapsedTime)).ToList(),
                                           b, pts, isLine);
            }
            if (entry is not { } e || e < from || e >= to) continue;
            var d = ToDemand(f, true, e, "fca", reveal);
            outp.Add(new FcaEntry(d, e, fromTfms, f.Callsign is { } c ? FcaFor(c) : null));
        }
        return outp;
    }
}
