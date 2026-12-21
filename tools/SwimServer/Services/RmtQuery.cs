using System.Text.RegularExpressions;

namespace SwimServer;

/// <summary>
/// The query rules of the Route Management Tool's CDR and NFDC tools (RMT 1.50 User's Guide,
/// "Enter Search Parameters" and "Wildcard Characters"): a blank field matches everything, <c>*</c>
/// stands for any run of characters and <c>?</c> for one, case is ignored. An airport may be typed
/// with or without its leading K. "Origin/Dep Center" matches the origin airport or its departure
/// center, as the guide describes the field. Fields take the guide's logical operators ("And",
/// "Or" and "Not" Logical Operators): <c>|</c> or, <c>&amp;</c> and, <c>!</c> not, applied left to
/// right, with words separated only by spaces read as "and", and the system aliases of its
/// Appendix (DCMETRO, NYMETRO, WAS, CHI).
/// </summary>
static class RmtQuery
{
    /// <summary>The RMT 1.50 system aliases (User's Guide Appendix, "RMT Aliases"). The guide's text
    /// lists NYMetro as LGA, JFK and EWR; its Appendix table, the file itself, adds PHL.</summary>
    public static readonly IReadOnlyDictionary<string, string> Aliases = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
    {
        ["DCMETRO"] = "IAD | DCA | BWI",
        ["NYMETRO"] = "LGA | JFK | EWR | PHL",
        ["WAS"] = "IAD | DCA | BWI",
        ["CHI"] = "ORD | MDW",
    };

    /// <summary>Fields that hold one value per route, where "and" can never match (the guide's
    /// Figure 40 warning).</summary>
    static readonly HashSet<string> SingleValue = new(StringComparer.OrdinalIgnoreCase)
        { "code", "orig", "dest", "depfix", "coord", "nav", "type" };

    /// <summary>The guide's warning for "&amp;" in a field that takes one value, else null.</summary>
    public static string? Validate(Func<string, string?> q)
    {
        foreach (var f in SingleValue)
            if ((q(f) ?? "").Contains('&'))
                return $"Invalid entry in the {f} field: a route has only one value there, so \"and\" (&) cannot match. Use \"or\" (|) instead.";
        return null;
    }

    /// <summary>Evaluates a query field with the logical operators, testing each term with
    /// <paramref name="atom"/>. A term that names an alias is replaced by the alias's value.</summary>
    public static bool Eval(string? want, Func<string, bool> atom, int depth = 0)
    {
        if (string.IsNullOrWhiteSpace(want)) return true;
        bool? result = null;
        foreach (var (op, text) in Terms(want))
        {
            bool m = depth < 4 && Aliases.TryGetValue(text, out var alias) ? Eval(alias, atom, depth + 1) : atom(text);
            result = result is not bool r ? (op == '!' ? !m : m)
                : op switch { '|' => r || m, '!' => r && !m, _ => r && m };
        }
        return result ?? true;
    }

    /// <summary>Splits a field into (operator, term) pairs. The first term's operator is '&amp;'
    /// unless it starts with '!'; words separated only by spaces are joined by '&amp;'.</summary>
    internal static List<(char Op, string Text)> Terms(string want)
    {
        var list = new List<(char, string)>();
        char op = '&';
        var cur = new System.Text.StringBuilder();
        void Flush(char next)
        {
            var words = cur.ToString().Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
            for (int i = 0; i < words.Length; i++) list.Add((i == 0 ? op : '&', words[i]));
            cur.Clear();
            // An operator with nothing before it keeps the stronger meaning ('!' after '|' stays '!').
            op = words.Length == 0 && op == '!' ? op : next;
        }
        foreach (char c in want)
        {
            if (c is '|' or '&' or '!') Flush(c);
            else cur.Append(c);
        }
        Flush('&');
        return list;
    }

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
    public static bool Field(string? field, string? want) => Eval(want, w => FieldAtom(field, w));

    static bool FieldAtom(string? field, string want)
    {
        if (string.IsNullOrEmpty(field)) return false;
        foreach (var w in Variants(want.Trim()))
        {
            var re = Pattern(w, true)!;
            if (Variants(field.Trim()).Any(f => re.IsMatch(f))) return true;
        }
        return false;
    }

    /// <summary>Origin/Dep Center and Dest/Arr Center: each term may name the airport or the center.</summary>
    public static bool Either(string? airport, string? center, string? want) =>
        Eval(want, w => FieldAtom(airport, w) || FieldAtom(center, w));

    static readonly char[] Seps = { ' ', '.', '\t' };
    static string[] Tokens(string? s) => (s ?? "").Split(Seps, StringSplitOptions.RemoveEmptyEntries);

    /// <summary>Some element of a route string matches (a fix, navaid, airway or airport).</summary>
    public static bool Token(string? field, string? want)
    {
        var toks = Tokens(field);
        return Eval(want, w => toks.Any(t => FieldAtom(t, w)));
    }

    /// <summary>Free text that contains the words typed (Area, Direction, Remarks...).</summary>
    public static bool Contains(string? field, string? want) => Eval(want, w => Pattern(w, false)!.IsMatch(field ?? ""));

    /// <summary>Every center typed is among the field's centers.</summary>
    public static bool AllTokens(string? field, string? want) => Token(field, want);

    public static bool Cdr(CdrRow r, Func<string, string?> q) =>
        Field(r.Code, q("code"))
        && Either(r.Orig, r.DCenter, q("orig"))
        && Either(r.Dest, r.ACenter, q("dest"))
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
        Either(r.Orig, r.DCenter, q("orig"))
        && Either(r.Dest, r.ACenter, q("dest"))
        && Field(r.Type, q("type"))
        && Contains(r.Area, q("area"))
        && Token(r.Route, q("route"))
        && Contains(r.Altitude, q("altitude"))
        && Contains(r.Aircraft, q("aircraft"))
        && Contains(r.Direction, q("direction"));
}
