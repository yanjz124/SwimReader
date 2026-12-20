using System.Globalization;

namespace SwimServer;

/// <summary>
/// The ERAM D-side (EDST) lists built from SFDPS, behind <c>/eram/edst</c>: the Aircraft List
/// (ACL) of one sector and the Departure List (DEP) of one center.
///
/// <para><b>What posts to the ACL.</b> Real ERAM posts a flight to a sector's ACL from its own
/// trajectory model, which SWIM does not publish. What we have instead, in priority order:</para>
/// <list type="bullet">
///   <item><c>owned</c>: SFDPS says this sector (or a sector the position currently works) is
///   the controlling unit.</item>
///   <item><c>handoff</c>: a handoff to this sector has been initiated.</item>
///   <item><c>pointout</c>: a point out naming this sector.</item>
///   <item><c>predicted</c>: TFMS predicts the flight enters this sector within the posting
///   horizon. TFMS sends sector crossings as seconds from ETD, entry only (see
///   <see cref="SectorLoad"/>), so the entry time is also what the BOUNDARY TIME sort uses.</item>
///   <item><c>manual</c>: added by the user from the Add/Find field.</item>
/// </list>
///
/// <para>ERAM's own conflict probe results are not on SWIM. The alert boxes are filled by our
/// approximation (<see cref="ConflictProbe"/>), which the page labels as ours. Everything here
/// is pure so the rules can be pinned by tests.</para>
/// </summary>
internal static class EdstLists
{
    /// <summary>Default ACL posting horizon ahead of a predicted sector entry.</summary>
    public const int DefaultAheadMin = 20;

    /// <summary>The Departure List posts a flight 30 minutes before its proposed time (TI 6110.101 4.1).</summary>
    public const int DepPostMin = 30;

    /// <summary>How long a flight that never departed stays on the DL past its proposed time.
    /// The real interval (DFDI) is site adaptation and unpublished.</summary>
    public const int DepKeepMin = 120;

    /// <summary>A sector id with leading zeros removed, so SFDPS "07", AIXM "7" and TFMS ZDC07 agree.</summary>
    public static string NormSector(string? s)
    {
        var t = (s ?? "").Trim().ToUpperInvariant();
        if (t.Length == 0) return "";
        var i = 0;
        while (i < t.Length - 1 && t[i] == '0' && char.IsAsciiDigit(t[i + 1])) i++;
        return t[i..];
    }

    /// <summary>"ZDC/07" split into its facility and normalized sector.</summary>
    public static (string Fac, string Sec) SplitUnit(string? unit)
    {
        var u = (unit ?? "").Trim().ToUpperInvariant();
        var i = u.IndexOf('/');
        return i < 0 ? (u, "") : (u[..i], NormSector(u[(i + 1)..]));
    }

    /// <summary>Whether <paramref name="unit"/> ("FAC/SEC") is one of our sectors.</summary>
    public static bool IsOurs(string? unit, string fac, IReadOnlySet<string> secs)
    {
        var (f, s) = SplitUnit(unit);
        return f == fac && s.Length > 0 && secs.Contains(s);
    }

    /// <summary>
    /// Why a flight posts to this sector's ACL, or null. <paramref name="predictedIn"/> is the
    /// TFMS entry time into one of our sectors, if any.
    /// </summary>
    public static string? PostReason(string fac, IReadOnlySet<string> secs,
        string? ctlFac, string? ctlSec, string? handoffEvent, string? handoffRecv,
        string? poRecv, string? poOrig, DateTime? predictedIn, DateTime now, int aheadMin)
    {
        if (string.Equals(ctlFac, fac, StringComparison.OrdinalIgnoreCase) && secs.Contains(NormSector(ctlSec)))
            return "owned";
        if (!string.IsNullOrEmpty(handoffRecv) && IsOurs(handoffRecv, fac, secs)
            && !string.Equals(handoffEvent, "RETRACTION", StringComparison.OrdinalIgnoreCase))
            return "handoff";
        if (!string.IsNullOrEmpty(poRecv) && poRecv.Split(',').Any(u => IsOurs(u, fac, secs)))
            return "pointout";
        if (!string.IsNullOrEmpty(poOrig) && IsOurs(poOrig, fac, secs))
            return "pointout";
        if (predictedIn is DateTime t && t <= now.AddMinutes(aheadMin))
            return "predicted";
        return null;
    }

    /// <summary>
    /// The ACL altitude field: block <c>180B220</c>, <c>VFR</c>, VFR-on-top <c>VFR/105</c>,
    /// an interim altitude as <c>110T240</c> (interim, T, assigned), else the assigned altitude
    /// in hundreds of feet. Data block notation, not prose, so 3,000 ft is <c>030</c>.
    /// </summary>
    public static string AltField(double? assigned, bool vfr, double? blockFloor, double? blockCeil, double? interim)
    {
        static string H(double ft) => ((int)Math.Round(ft / 100.0)).ToString("000", CultureInfo.InvariantCulture);
        if (blockFloor is double lo && blockCeil is double hi) return $"{H(lo)}B{H(hi)}";
        string baseAlt = vfr ? (assigned is double v ? $"VFR/{H(v)}" : "VFR")
                       : assigned is double a ? H(a) : "";
        if (interim is double i && !vfr) return baseAlt.Length > 0 ? $"{H(i)}T{baseAlt}" : $"{H(i)}T";
        return baseAlt;
    }

    /// <summary>
    /// Type field: <c>H/B763/L</c>. The prefix is the wake class a flight plan carries in its
    /// type (H heavy, J super, per FAA JO 7110.65 field 3), the suffix the equipment qualifier.
    /// </summary>
    public static string TypeField(string? type, string? wake, string? equip)
    {
        var t = (type ?? "").Trim().ToUpperInvariant();
        if (t.Length == 0) return "";
        var w = (wake ?? "").Trim().ToUpperInvariant();
        var pre = w == "H" ? "H/" : w == "J" ? "J/" : "";
        var e = (equip ?? "").Trim().ToUpperInvariant();
        return pre + t + (e.Length > 0 ? "/" + e : "");
    }

    /// <summary>
    /// Surveillance code (ICAO item 10b) says ADS-B out: B1/B2 (1090ES), U1/U2 (UAT), V1/V2
    /// (VDL4). Null when the plan carries no surveillance code, so nothing is flagged on a guess.
    /// </summary>
    public static bool? HasAdsb(string? surveillanceCode)
    {
        var s = (surveillanceCode ?? "").Replace(" ", "").ToUpperInvariant();
        if (s.Length == 0) return null;
        foreach (var k in new[] { "B1", "B2", "U1", "U2", "V1", "V2" })
            if (s.Contains(k, StringComparison.Ordinal)) return true;
        return false;
    }

    /// <summary>
    /// RVSM approval is W in ICAO item 10a, which SFDPS splits across communicationCode and
    /// navigationCode. Null when neither is present. Communication codes never contain W.
    /// </summary>
    public static bool? IsRvsm(string? comm, string? nav)
    {
        var s = ((comm ?? "") + (nav ?? "")).Replace(" ", "").ToUpperInvariant();
        if (s.Length == 0) return null;
        return s.Contains('W');
    }

    /// <summary>
    /// The coral non-RVSM box goes on the altitude only for a flight assigned inside RVSM
    /// airspace (FL290-FL410) whose plan positively lacks W.
    /// </summary>
    public static bool NonRvsmFlag(bool? rvsm, double? assigned, bool vfr) =>
        rvsm == false && !vfr && assigned is double a && a >= 29000 && a <= 41000;

    /// <summary>
    /// Point out entries as the PO column shows them: a sector in our facility as its number
    /// (<c>08</c>), another facility's as its handoff letter and sector (<c>M21</c>), the letter
    /// falling back to the facility id when there is none.
    /// </summary>
    public static List<string> PoEntries(string fac, string? poRecv, string? poOrig, IReadOnlySet<string> secs,
        Func<string, string?> letterOf)
    {
        var outp = new List<string>();
        void Add(string unit)
        {
            var (f, s) = SplitUnit(unit);
            if (f.Length == 0 || s.Length == 0) return;
            if (f == fac && secs.Contains(s)) return;           // ourselves
            var label = f == fac ? s.PadLeft(2, '0') : (letterOf(f) ?? f) + s.PadLeft(2, '0');
            if (!outp.Contains(label)) outp.Add(label);
        }
        // At the originator the column lists where it was pointed out; at a receiver, who did it.
        var weOriginated = !string.IsNullOrEmpty(poOrig) && IsOurs(poOrig, fac, secs);
        if (weOriginated) foreach (var u in (poRecv ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries)) Add(u);
        else if (!string.IsNullOrEmpty(poOrig)) Add(poOrig);
        return outp;
    }

    /// <summary>HHMM of an ISO time, or null.</summary>
    public static string? Hhmm(string? iso) =>
        ParseUtc(iso) is DateTime t ? t.ToString("HHmm", CultureInfo.InvariantCulture) : null;

    public static DateTime? ParseUtc(string? iso) =>
        !string.IsNullOrEmpty(iso) && DateTime.TryParse(iso, CultureInfo.InvariantCulture,
            DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var t) ? t : null;

    /// <summary>
    /// Whether a flight belongs on a center's Departure List: still proposed (never departed,
    /// no radar position), departing an airport in that center, with a proposed time inside
    /// the posting window.
    /// </summary>
    public static bool OnDepList(string? status, bool departed, bool positioned, DateTime? pTime, DateTime now)
    {
        var s = (status ?? "").Trim().ToUpperInvariant();
        if (departed || positioned) return false;
        if (s is "CANCELLED" or "COMPLETED" or "DROPPED") return false;
        if (pTime is not DateTime p) return false;
        return p <= now.AddMinutes(DepPostMin) && p >= now.AddMinutes(-DepKeepMin);
    }

    /// <summary>
    /// The SFDPS record to show for one callsign when several centers each publish a copy:
    /// the copy this facility controls, then the one it reports, then the freshest.
    /// </summary>
    public static T PickCopy<T>(IEnumerable<T> copies, string fac,
        Func<T, string?> ctlFac, Func<T, string?> repFac, Func<T, DateTime> lastSeen)
    {
        return copies
            .OrderByDescending(c => string.Equals(ctlFac(c), fac, StringComparison.OrdinalIgnoreCase))
            .ThenByDescending(c => string.Equals(repFac(c), fac, StringComparison.OrdinalIgnoreCase))
            .ThenByDescending(lastSeen)
            .First();
    }
}
