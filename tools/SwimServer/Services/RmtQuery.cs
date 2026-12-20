using System.Text.RegularExpressions;

namespace SwimServer;

/// <summary>
/// The query rules of the Route Management Tool's CDR and NFDC tools (RMT 1.50 User's Guide,
/// "Enter Search Parameters" and "Wildcard Characters"): a blank field matches everything, <c>*</c>
/// stands for any run of characters and <c>?</c> for one, case is ignored. An airport may be typed
/// with or without its leading K. "Origin/Dep Center" matches the origin airport or its departure
/// center, as the guide describes the field. The guide's AND / OR / NOT operators and aliases are
/// not implemented (docs/fidelity/rmt.md).
/// </summary>
static class RmtQuery
{
    static Regex? Pattern(string? want, bool anchored)
    {
        if (string.IsNullOrWhiteSpace(want)) return null;
        var body = Regex.Escape(want.Trim()).Replace(@"\*", ".*").Replace(@"\?", ".");
        return new Regex(anchored ? "^(?:" + body + ")$" : body, RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    }

    static IEnumerable<string> Variants(string s)
    {
        yield return s;
        if (s.Length == 4 && (s[0] == 'K' || s[0] == 'k') && s.Skip(1).All(char.IsLetterOrDigit)) yield return s[1..];
    }

    /// <summary>The whole field matches (with the airport K rule).</summary>
    public static bool Field(string? field, string? want)
    {
        if (string.IsNullOrWhiteSpace(want)) return true;
        if (string.IsNullOrEmpty(field)) return false;
        foreach (var w in Variants(want.Trim()))
        {
            var re = Pattern(w, true)!;
            if (Variants(field.Trim()).Any(f => re.IsMatch(f))) return true;
        }
        return false;
    }

    static readonly char[] Seps = { ' ', '.', '\t' };
    static string[] Tokens(string? s) => (s ?? "").Split(Seps, StringSplitOptions.RemoveEmptyEntries);

    /// <summary>Some element of a route string matches (a fix, navaid, airway or airport).</summary>
    public static bool Token(string? field, string? want)
    {
        if (string.IsNullOrWhiteSpace(want)) return true;
        return Tokens(want).All(w => Tokens(field).Any(t => Field(t, w)));
    }

    /// <summary>Free text that contains the words typed (Area, Direction, Remarks...).</summary>
    public static bool Contains(string? field, string? want)
    {
        if (string.IsNullOrWhiteSpace(want)) return true;
        return Pattern(want, false)!.IsMatch(field ?? "");
    }

    /// <summary>Every center typed is among the field's centers.</summary>
    public static bool AllTokens(string? field, string? want) => Token(field, want);

    public static bool Cdr(CdrRow r, Func<string, string?> q) =>
        Field(r.Code, q("code"))
        && (Field(r.Orig, q("orig")) || Field(r.DCenter, q("orig")))
        && (Field(r.Dest, q("dest")) || Field(r.ACenter, q("dest")))
        && AllTokens(r.Centers, q("tcntr"))
        && Field(r.DepFix, q("depfix"))
        && Token(r.Route, q("route"))
        && Field(r.Coord, q("coord"))
        && Field(r.NavEqp, q("nav"))
        && Contains(r.Play, q("play"))
        // The TSD's old search box: route code or any text of the route.
        && (string.IsNullOrWhiteSpace(q("q")) || r.Code.Contains(q("q")!, StringComparison.OrdinalIgnoreCase)
            || r.Route.Contains(q("q")!, StringComparison.OrdinalIgnoreCase));

    public static bool Pref(PrefRouteRow r, Func<string, string?> q) =>
        (Field(r.Orig, q("orig")) || Field(r.DCenter, q("orig")))
        && (Field(r.Dest, q("dest")) || Field(r.ACenter, q("dest")))
        && Field(r.Type, q("type"))
        && Contains(r.Area, q("area"))
        && Token(r.Route, q("route"))
        && Contains(r.Altitude, q("altitude"))
        && Contains(r.Aircraft, q("aircraft"))
        && Contains(r.Direction, q("direction"));
}
