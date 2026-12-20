using SwimServer;

partial class TfmsBridge
{
    /// <summary>One flight's predicted time in one of a center's sectors, for the EDST ACL.</summary>
    public sealed record SectorEntry(string Callsign, string? Dep, string? Arr, string Sector, DateTime In, DateTime Out);

    /// <summary>
    /// Predicted spans in <paramref name="artcc"/>'s numbered sectors that have not ended by
    /// <paramref name="now"/>, from TFMS traversal data. Sectors are returned by number as text
    /// with no leading zeros ("7" for ZDC07), the way <see cref="EdstLists.NormSector"/> keys
    /// them. Callsigns are raw: the caller masks LADD when it joins them to SFDPS.
    /// </summary>
    public List<SectorEntry> SectorEntries(string artcc, DateTime now)
    {
        var want = (artcc ?? "").Trim().ToUpperInvariant();
        var outp = new List<SectorEntry>();
        if (want.Length != 3) return outp;
        foreach (var f in _flights.Values)
        {
            if (string.IsNullOrEmpty(f.Callsign) || f.Sectors is null) continue;
            if (!SectorLoad.IsDemand(f.FlightStatus, f.RunwayArrival)) continue;
            foreach (var s in SectorLoad.Spans(f.Sectors, f.TraversalBase ?? f.Etd, f.Eta))
            {
                if (s.Out < now) continue;
                if (SectorLoad.Artcc(s.Name) != want) continue;
                if (SectorLoad.SectorNumber(s.Name) is not int n) continue;
                outp.Add(new SectorEntry(f.Callsign, f.DepArpt, f.ArrArpt,
                    n.ToString(System.Globalization.CultureInfo.InvariantCulture), s.In, s.Out));
            }
        }
        return outp;
    }

    /// <summary>Every TFMS flight record held now (live objects; read, don't mutate).</summary>
    public IEnumerable<TfmsFlight> AllFlightRecords() => _flights.Values;

    /// <summary>TFMS's estimated departure for a callsign leaving <paramref name="origin"/>, or null.</summary>
    public DateTime? EstimatedDeparture(string callsign, string origin)
    {
        var f = FindByCallsign(callsign, origin);
        if (f is null) return null;
        if (!string.IsNullOrEmpty(f.DepArpt) && !string.IsNullOrEmpty(origin)
            && TrimK(f.DepArpt) != TrimK(origin)) return null;
        return f.Etd ?? f.Igtd ?? f.AirlineOffTime;
    }

    private static string TrimK(string a)
    {
        var u = a.Trim().ToUpperInvariant();
        return u.Length == 4 && u[0] == 'K' ? u[1..] : u;
    }
}
