using System.Globalization;
using System.Text.RegularExpressions;

namespace SwimServer;

/// <summary>
/// The Diversion Recovery list: flights filed back to their original destination after a
/// diversion, as the ATCSCC's Diversion Recovery Tool / Web Page lists them (ACID, Diverted To,
/// Type, ORIG, ETD, CTD, DEST, ETE, DCENTER, ACENTER, Priority, Comments).
///
/// <para><b>Which flights.</b> FSM v8.4 C.3.2 calls a flight a Diversion Recovery when its ADL
/// DVREC field is A or G, its DVT flag is Y, and it is not cancelled. DVT is "flight plan has been
/// processed with the keyword DVRSN in field 11" (ADL spec, field 88), and operators are told to
/// put DVRSN in the remarks when filing back (dispatcher TMI guidance). DVREC is a destination
/// change on the original flight; TFMS's diversion indicator looks like it (see
/// <see cref="DemandChart.Dvrec"/>) but that is not confirmed, so the test here is DVRSN in the
/// SFDPS remarks and not cancelled: a superset of what FSM would prioritize.</para>
///
/// <para><b>ORIG</b> is the original flight's origin: another SFDPS record with the same callsign
/// whose destination is the airport the recovery departs from (where it diverted to). The ADL
/// notes the original flight is gone from the ADL once a recovery is created, and SFDPS keeps a
/// record an hour, so this is often blank.</para>
/// </summary>
internal static class Diversions
{
    static readonly Regex Dvrsn = new(@"(^|[^A-Z0-9])DVRSN([^A-Z0-9]|$)",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant | RegexOptions.Compiled);

    /// <summary>Whether the remarks carry the DVRSN keyword as a word of its own.</summary>
    public static bool IsRecovery(string? remarks) => remarks is { Length: > 0 } r && Dvrsn.IsMatch(r);

    /// <summary>One SFDPS record, reduced to what the list needs.</summary>
    public sealed record Rec(string Acid, string? Orig, string? Dest, string? Type, string? Status,
        string? Remarks, DateTime? Atd, DateTime? Etd, DateTime? Ctd, DateTime? Eta, bool Positioned,
        DateTime LastSeen);

    public sealed record Row(string Acid, string? DivertedTo, string? Type, string? Orig, DateTime? Etd,
        DateTime? Ctd, string? Dest, int? EteMin, string? DCenter, string? ACenter, string State, DateTime? Atd);

    static bool Is(string? s, string v) => string.Equals(s, v, StringComparison.OrdinalIgnoreCase);

    /// <summary>"FILED" before departure, "AIRBORNE" after, null once landed or cancelled.</summary>
    public static string? State(Rec r)
    {
        if (Is(r.Status, "CANCELLED") || Is(r.Status, "COMPLETED")) return null;
        return r.Atd != null || r.Positioned ? "AIRBORNE" : "FILED";
    }

    /// <summary>Build the list from every SFDPS record. <paramref name="center"/> names the ARTCC an
    /// airport is in (NASR), or null.</summary>
    public static List<Row> Build(IEnumerable<Rec> all, Func<string, string?> center)
    {
        var recs = all.Where(r => r.Acid.Length > 0).ToList();
        var best = new Dictionary<(string, string, string), Rec>();
        foreach (var r in recs)
        {
            if (!IsRecovery(r.Remarks) || State(r) is null) continue;
            var k = (r.Acid.ToUpperInvariant(), Lid(r.Orig), Lid(r.Dest));
            if (!best.TryGetValue(k, out var had) || r.LastSeen > had.LastSeen) best[k] = r;
        }
        var rows = new List<Row>();
        foreach (var r in best.Values)
        {
            var from = Lid(r.Orig);
            // The original leg: same callsign, ending where this one starts, not itself a recovery.
            var orig = recs.Where(o => Is(o.Acid, r.Acid) && from.Length > 0 && Lid(o.Dest) == from
                                       && Lid(o.Orig) != from && !IsRecovery(o.Remarks))
                           .OrderByDescending(o => o.LastSeen).Select(o => o.Orig).FirstOrDefault();
            var dep = r.Atd ?? r.Ctd ?? r.Etd;
            int? ete = dep is { } d && r.Eta is { } a && a > d && (a - d).TotalHours < 20
                ? (int)Math.Round((a - d).TotalMinutes) : null;
            rows.Add(new Row(r.Acid, r.Orig, r.Type, orig, r.Etd, r.Ctd, r.Dest, ete,
                r.Orig is { } o1 ? center(o1) : null, r.Dest is { } d1 ? center(d1) : null, State(r)!, r.Atd));
        }
        return rows.OrderBy(x => x.State == "AIRBORNE" ? 1 : 0)
            .ThenBy(x => x.Ctd ?? x.Etd ?? x.Atd ?? DateTime.MaxValue)
            .ThenBy(x => x.Acid, StringComparer.Ordinal).ToList();
    }

    /// <summary>Airport id without a leading K (FAA LID form); empty when null.</summary>
    public static string Lid(string? a)
    {
        if (string.IsNullOrWhiteSpace(a)) return "";
        a = a.Trim().ToUpperInvariant();
        return a.Length == 4 && a[0] == 'K' ? a[1..] : a;
    }

    public static DateTime? Iso(string? s) =>
        DateTime.TryParse(s, CultureInfo.InvariantCulture,
            DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var t)
            ? DateTime.SpecifyKind(t, DateTimeKind.Utc) : null;
}
