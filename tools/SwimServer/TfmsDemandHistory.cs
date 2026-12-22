using SwimServer;

partial class TfmsBridge
{
    /// <summary>Every landing and takeoff TFMS currently knows of, for <see cref="DemandHistory"/>,
    /// by the demand chart's own rule for "done" (<see cref="DemandChart.Classify"/>).</summary>
    public IEnumerable<Movement> Movements()
    {
        foreach (var f in _flights.Values)
        {
            if (string.IsNullOrEmpty(f.Callsign) || string.IsNullOrWhiteSpace(f.DepArpt) || string.IsNullOrWhiteSpace(f.ArrArpt)) continue;
            foreach (var isArr in new[] { true, false })
            {
                var c = DemandChart.Classify(f.FlightStatus, f.Eta, f.Etd, f.RunwayDeparture, f.RunwayArrival,
                    !string.IsNullOrEmpty(f.RouteOfFlight), f.Latitude != 0 || f.Longitude != 0, isArr);
                if (c is not { Cat: DemandChart.Done } d) continue;
                yield return new Movement(f.Callsign.ToUpperInvariant(), NasRoutes.Lid(f.DepArpt), NasRoutes.Lid(f.ArrArpt),
                    isArr, d.T, isArr ? !f.RunwayArrival.HasValue : !f.RunwayDeparture.HasValue);
            }
        }
    }
}

/// <summary>The rate in force at every airport that has one, first real number per side in the
/// demand page's order: TFMS, then TFDM, then TBFM's when it is a restriction.</summary>
static class AirportRates
{
    public static Dictionary<string, AirportRate> Now(TfmsBridge tfms, TfdmBridge tfdm, TbfmBridge tbfm)
    {
        var outp = new Dictionary<string, AirportRate>(StringComparer.OrdinalIgnoreCase);
        var metering = tbfm.RestrictedAars();
        foreach (var lid in tfms.RatedAirports().Concat(tfdm.RatedAirports()).Concat(metering.Keys).Distinct(StringComparer.OrdinalIgnoreCase).ToList())
        {
            var c = tfms.AirportConfigFor(lid);
            var d = tfdm.InfoFor(lid);
            if (Pick(c?.ArrRate, c?.DepRate, Num(d?.Aar), Num(d?.Adr), metering.TryGetValue(lid, out var m) ? m : null) is { } r)
                outp[lid] = r;
        }
        return outp;
    }

    public static AirportRate? Pick(int? tfmsAar, int? tfmsAdr, int? tfdmAar, int? tfdmAdr, int? tbfmAar)
    {
        static int? Pos(int? v) => v is > 0 ? v : null;
        int? aar = Pos(tfmsAar) ?? Pos(tfdmAar) ?? Pos(tbfmAar), adr = Pos(tfmsAdr) ?? Pos(tfdmAdr);
        if (aar is null && adr is null) return null;
        var src = Pos(tfmsAar) != null ? "tfms" : Pos(tfdmAar) != null ? "tfdm" : Pos(tbfmAar) != null ? "tbfm"
                : Pos(tfmsAdr) != null ? "tfms" : "tfdm";
        return new AirportRate(aar, adr, src);
    }

    static int? Num(string? v) => int.TryParse(v, out var n) ? n : null;
}
