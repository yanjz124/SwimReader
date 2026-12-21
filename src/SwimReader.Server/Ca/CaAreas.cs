namespace SwimReader.Server.Ca;

/// <summary>
/// Conflict alert area types, TI 6191.409 §2.16.3 (Fig. 2-36 text): "Separation Standards differ
/// according to the plane's current airspace, that is whether the plane is in a Type 1 area
/// (runway), Type 2 area (approach), Type 3 near area (neither runway or approach but typically
/// near them), or Type 4 far area". §8.4 places the zones on the runway capture box: type 2 from
/// the Initiate monitor point to the Cutoff monitor point, type 1 from the Cutoff point to the end
/// of the runway.
/// </summary>
public enum CaAreaType { Runway = 1, Approach = 2, Near = 3, Far = 4 }

/// <summary>Where a track is for conflict alert. Airport (FAA LID) and Runway are set for types 1 and 2.</summary>
public readonly record struct CaArea(CaAreaType Type, string? Airport = null, string? Runway = null, double AlongNm = 0)
{
    /// <summary>"BOS 04R 2" — the tag the scope uses to apply CA suppression zone state (§8.4).</summary>
    public string? Tag => Type <= CaAreaType.Approach ? $"{Airport} {Runway} {(int)Type}" : null;
}

/// <summary>
/// Classifies positions into the four area types from runway geometry. The manual names the types
/// and the zones but every distance here is site adaptation, which is not published, so the numbers
/// are ours (docs/stars/KNOWN-DEVIATIONS.md G30):
///   type 1  cutoff point (1 NM out) to 2 NM down the runway, 0.5 NM either side, below field + 1,000 ft
///   type 2  cutoff to initiate (20 NM out), 1 NM either side to 10 NM, widening to 1.5 NM at the
///           initiate point, below the 3° glideslope + 1,500 ft. Parallel finals join 12-20 NM out;
///           with the zone ending at 10 NM, aircraft side by side on those finals took the 3 NM
///           standard and alerted.
///   type 3  within 15 NM of a runway threshold and below field + 6,000 ft
///   type 4  everything else
/// Lateral standards follow FAA JO 7110.65 5-5-4: 2.5 NM on final within 10 NM of the runway
/// (type 2 inside 10 NM; 3 NM beyond it), 3 NM terminal (types 3 and 4: 5-5-4's 5 NM applies beyond 40 NM of the antenna, and the
/// antennas are not known here), and 1 NM on the runway (type 1, ours: 7110.65 has no radar standard
/// there). Vertical stays 1,000 ft everywhere.
/// </summary>
public sealed class CaAreaMap
{
    public const double CutoffNm = 1.0, InitiateNm = 20.0, RunwayNm = 2.0;
    public const double Type1HalfWidthNm = 0.5, Type2HalfWidthNm = 1.0, Type2OuterHalfWidthNm = 1.5;
    // Type 2 keeps its 1 NM half-width out to here, then widens toward the initiate point, where
    // aircraft are still turning onto the final. Also where 7110.65 5-5-4 stops allowing 2.5 NM.
    public const double Type2WidenFromNm = 10.0;
    // How far from a threshold a position can be and still fall in one of its areas.
    private const double ReachNm = NearNm > InitiateNm ? NearNm : InitiateNm;
    public const double NearNm = 15.0;
    public const int Type1CeilingAgl = 1000, Type2AboveGlideslope = 1500, NearCeilingAgl = 6000;
    private static readonly double GlideslopeFtPerNm = Math.Tan(3.0 * Math.PI / 180.0) * 6076.12;

    public static double LateralNm(CaAreaType t) => t switch
    {
        CaAreaType.Runway => 1.0,
        CaAreaType.Approach => 2.5,
        _ => 3.0,
    };

    /// <summary>The lateral standard for a track in this area: 7110.65 5-5-4 allows 2.5 NM on final
    /// only within 10 NM of the runway, so the outer part of a type 2 zone keeps 3 NM.</summary>
    public static double LateralNm(CaArea a) =>
        a.Type == CaAreaType.Approach && a.AlongNm > Type2WidenFromNm ? 3.0 : LateralNm(a.Type);

    /// <summary>Type 2 half-width at a distance out along the final.</summary>
    public static double Type2HalfWidth(double alongNm) => alongNm <= Type2WidenFromNm
        ? Type2HalfWidthNm
        : Type2HalfWidthNm + (Type2OuterHalfWidthNm - Type2HalfWidthNm)
            * Math.Min(1.0, (alongNm - Type2WidenFromNm) / (InitiateNm - Type2WidenFromNm));

    private readonly List<RunwayEnd> _ends;

    public CaAreaMap(IEnumerable<RunwayEnd> ends) => _ends = ends.Where(IsZoneAirport).ToList();

    public static readonly CaAreaMap Empty = new(Array.Empty<RunwayEnd>());

    /// <summary>Only public-use style identifiers (KBOS, PANC) get zones; the runway DB also carries
    /// thousands of private strips (00CA) that no TRACON would adapt.</summary>
    public static bool IsZoneAirport(RunwayEnd e) =>
        e.Apt.Length == 4 && (e.Apt[0] == 'K' || e.Apt[0] == 'P') && e.Apt.All(char.IsLetter);

    /// <summary>FAA LID: only a leading K is dropped (PANC stays PANC, as in NasRoutes.Lid).</summary>
    public static string Lid(string apt) => apt.Length == 4 && apt[0] == 'K' ? apt[1..] : apt;

    /// <summary>Airport (LID) → its type 2 zone names (runway ids) and threshold position, for the
    /// CA Suppression zone list (§4.9.14).</summary>
    public Dictionary<string, (double Lat, double Lon, string[] Rwys)> ZoneList()
    {
        var d = new Dictionary<string, (double, double, string[])>(StringComparer.OrdinalIgnoreCase);
        foreach (var g in _ends.GroupBy(e => Lid(e.Apt), StringComparer.OrdinalIgnoreCase))
            d[g.Key] = (Math.Round(g.Average(e => e.Lat), 4), Math.Round(g.Average(e => e.Lon), 4),
                g.Select(e => e.Ident).Distinct().OrderBy(s => s, StringComparer.Ordinal).ToArray());
        return d;
    }

    public CaArea Classify(GeoPoint p, int altFt)
    {
        CaArea? approach = null;
        bool near = false;
        // A cheap box test (ReachNm of latitude) skips the great-circle math for the hundreds of
        // runway ends a facility's box holds.
        double dLonMax = (ReachNm / 60.0) / Math.Max(0.2, Math.Cos(p.Latitude * Math.PI / 180));
        foreach (var e in _ends)
        {
            if (Math.Abs(e.Lat - p.Latitude) > ReachNm / 60.0 || Math.Abs(e.Lon - p.Longitude) > dLonMax) continue;
            var thr = new GeoPoint(e.Lat, e.Lon);
            double dist = thr.DistanceTo(p);
            if (dist > ReachNm) continue;
            if (dist <= NearNm && altFt <= e.Elev + NearCeilingAgl) near = true;
            // Along-track is measured out along the final approach course (the reciprocal of the
            // landing heading), so the runway itself is negative.
            double centerline = (e.Hdg + 180) % 360;
            double off = ((thr.BearingTo(p) - centerline + 540) % 360) - 180;
            double rad = off * Math.PI / 180.0;
            double along = dist * Math.Cos(rad);
            double cross = Math.Abs(dist * Math.Sin(rad));
            if (along >= -RunwayNm && along <= CutoffNm && cross <= Type1HalfWidthNm
                && altFt <= e.Elev + Type1CeilingAgl)
                return new CaArea(CaAreaType.Runway, Lid(e.Apt), e.Ident);
            if (approach is null && along > CutoffNm && along <= InitiateNm && cross <= Type2HalfWidth(along)
                && altFt <= e.Elev + along * GlideslopeFtPerNm + Type2AboveGlideslope)
                approach = new CaArea(CaAreaType.Approach, Lid(e.Apt), e.Ident, along);
        }
        if (approach is not null) return approach.Value;
        return new CaArea(near ? CaAreaType.Near : CaAreaType.Far);
    }
}
