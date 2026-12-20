using System.Globalization;
using System.Text.RegularExpressions;

namespace SwimServer;

/// <summary>
/// Surface metering compliance, the two measures of the Surface Working Group guide's notional
/// after-action scorecard (Terms and Definitions, and tables I and II "by Carrier Group"):
///
/// <list type="bullet">
/// <item><b>Metering Time (MT)</b>: compliant when the flight began its final taxi from the
/// metering control point within the TMAT window. The control point is where the flight enters
/// the movement area, so this is movement-area entry inside [TMAT - lower, TMAT + upper].</item>
/// <item><b>Metering Ready Time (MRT)</b>: non-compliant when the flight left the gate after the
/// Compliance End Time (TMAT + upper) or entered the movement area before the Compliance Start
/// Time (TMAT - lower); otherwise compliant. A flight ready at the spot on time but held there by
/// ATC is MRT compliant and may be MT non-compliant, which is why the guide keeps both.</item>
/// <item><b>Not Metered</b>: no TMAT (the guide: "without Compliance field populated"). An SMP
/// exempt flight is counted here too, since it is not subject to metering.</item>
/// </list>
///
/// <para>The window is TFDM's <c>tmatComplianceLowerWindow</c> / <c>tmatComplianceUpperWindow</c>
/// (or <c>tmatComplianceWindow</c>) SMP parameters when published; without them it is the SWG
/// example of 5 minutes either side. A flight not yet decided (metered, still at the gate inside
/// its window) is <c>null</c> and not counted.</para>
///
/// <para><b>Carrier groups are ours.</b> The SWG report groups by carrier with a site's own
/// table; this one maps the mainline callsign prefixes and their branded regionals that fly only
/// for one carrier, US cargo operators, and N-number callsigns as General Aviation. SkyWest and
/// Republic fly for several carriers and the callsign does not say which, so they go to Other with
/// every unlisted airline (foreign carriers included: a prefix alone does not say US or not).</para>
/// </summary>
internal static class SmpCompliance
{
    public const double DefaultWindowMin = 5;
    public const string Compliant = "C", Noncompliant = "NC", NotMetered = "NM";

    public static readonly string[] Groups =
    {
        "Alaska", "American", "Cargo", "Delta", "Frontier", "General Aviation", "JetBlue",
        "Southwest", "Spirit", "United", "Other",
    };

    static readonly Dictionary<string, string> Carrier = new(StringComparer.OrdinalIgnoreCase)
    {
        ["AAL"] = "American", ["ENY"] = "American", ["PDT"] = "American", ["JIA"] = "American",
        ["DAL"] = "Delta", ["EDV"] = "Delta",
        ["UAL"] = "United",
        ["SWA"] = "Southwest",
        ["JBU"] = "JetBlue",
        ["NKS"] = "Spirit",
        ["FFT"] = "Frontier",
        ["ASA"] = "Alaska", ["QXE"] = "Alaska",
        ["FDX"] = "Cargo", ["UPS"] = "Cargo", ["GTI"] = "Cargo", ["ABX"] = "Cargo", ["ATN"] = "Cargo",
        ["CKS"] = "Cargo", ["PAC"] = "Cargo", ["AJT"] = "Cargo", ["KYE"] = "Cargo", ["MTN"] = "Cargo",
        ["CLU"] = "Cargo", ["SRR"] = "Cargo",
    };

    static readonly Regex AirlineCs = new(@"^[A-Z]{3}\d", RegexOptions.Compiled);
    static readonly Regex NNumber = new(@"^N\d", RegexOptions.Compiled);

    public static string GroupOf(string? callsign)
    {
        var cs = (callsign ?? "").Trim().ToUpperInvariant();
        if (NNumber.IsMatch(cs)) return "General Aviation";
        if (AirlineCs.IsMatch(cs)) return Carrier.TryGetValue(cs[..3], out var g) ? g : "Other";
        return cs.Length == 0 ? "Other" : "General Aviation";
    }

    /// <summary>The TMAT window in minutes (lower = before TMAT, upper = after), and whether it
    /// came from TFDM's published parameters.</summary>
    public static (double Lower, double Upper, bool Published) Window(IReadOnlyDictionary<string, string>? p)
    {
        double? Get(params string[] keys)
        {
            if (p == null) return null;
            foreach (var k in keys)
                if (p.TryGetValue(k, out var v) && ParseMinutes(v) is { } m && m >= 0) return m;
            return null;
        }
        var up = Get("tmatComplianceUpperWindow", "tmatComplianceWindow");
        var lo = Get("tmatComplianceLowerWindow");
        if (up == null && lo == null) return (DefaultWindowMin, DefaultWindowMin, false);
        return (lo ?? up!.Value, up ?? lo!.Value, true);
    }

    /// <summary>A parameter value in minutes: an ISO-8601 duration (PT5M) or a bare number,
    /// read as minutes.</summary>
    public static double? ParseMinutes(string? v)
    {
        if (string.IsNullOrWhiteSpace(v)) return null;
        if (DepartureQueue.Minutes(v) is { } d) return d;
        return double.TryParse(v.Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out var n) ? n : null;
    }

    static bool Metered(DepartureQueue.Entry e) => e.Tmat != null && !e.Exempt;

    /// <summary>MT compliance: C, NC, NM, or null when not yet decided.</summary>
    public static string? Mt(DepartureQueue.Entry e, double lower, double upper, DateTime now)
    {
        if (!Metered(e)) return NotMetered;
        var t = e.Tmat!.Value;
        if (e.MoveArea is { } m) return m >= t.AddMinutes(-lower) && m <= t.AddMinutes(upper) ? Compliant : Noncompliant;
        if (e.RunwayEntry != null) return null;   // departed with no movement-area time: not measurable
        // Still short of the movement area once the window has closed: it cannot comply any more.
        return now > t.AddMinutes(upper) ? Noncompliant : null;
    }

    /// <summary>MRT compliance: C, NC, NM, or null when not yet decided. Gate departure is the
    /// actual off-block time (AOBT); a flight that crossed into the movement area inside the
    /// window necessarily left its gate in time.</summary>
    public static string? Mrt(DepartureQueue.Entry e, double lower, double upper, DateTime now)
    {
        if (!Metered(e)) return NotMetered;
        var t = e.Tmat!.Value;
        var end = t.AddMinutes(upper);
        if (e.Aobt is { } ob && ob > end) return Noncompliant;
        if (e.MoveArea is { } m) return m < t.AddMinutes(-lower) ? Noncompliant : Compliant;
        if (e.Aobt != null || (e.State is { } st && DepartureQueue.MovingStates.Contains(st))) return null;
        // Still at the stand after the Compliance End Time.
        return now > end ? Noncompliant : null;
    }

    public sealed record Row(string Group, int C, int Nc, int Nm)
    {
        public int Total => C + Nc + Nm;
        public int TotalCnc => C + Nc;
    }

    /// <summary>One table: a row per carrier group in the report's order (groups with no
    /// flights left out), plus the Grand Total.</summary>
    public static (List<Row> Rows, Row Total) Table(IEnumerable<DepartureQueue.Entry> entries,
        Func<DepartureQueue.Entry, string?> measure)
    {
        var acc = new Dictionary<string, int[]>(StringComparer.Ordinal);
        foreach (var e in entries)
        {
            var r = measure(e);
            if (r == null) continue;
            var g = GroupOf(e.Callsign);
            if (!acc.TryGetValue(g, out var a)) acc[g] = a = new int[3];
            a[r == Compliant ? 0 : r == Noncompliant ? 1 : 2]++;
        }
        var rows = Groups.Where(acc.ContainsKey).Select(g => new Row(g, acc[g][0], acc[g][1], acc[g][2])).ToList();
        return (rows, new Row("Grand Total", rows.Sum(x => x.C), rows.Sum(x => x.Nc), rows.Sum(x => x.Nm)));
    }

    public static object ToJson((List<Row> Rows, Row Total) t) => new
    {
        rows = t.Rows.Select(Json),
        total = Json(t.Total),
    };

    static object Json(Row r) => new { group = r.Group, c = r.C, nc = r.Nc, nm = r.Nm, total = r.Total, totalCnc = r.TotalCnc };
}
