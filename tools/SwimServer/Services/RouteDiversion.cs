using System.Text.RegularExpressions;

/// <summary>
/// A diversion that ERAM holds only in the route. When a controller amends the route to end at
/// another airport without changing the flight plan's destination, ERAM keeps the filed
/// destination and prints it after the new airport, e.g.
/// <c>KDFW./.FRD..WYNDE.WYNDE3.KORD.EDDF</c> with <c>arrivalPoint="EDDF"</c> (issue #351: an
/// emergency diversion to KORD that the site kept showing as bound for EDDF). That airport becomes
/// the destination every service shows (owner's rule, 2027-01-01); the feed's own value is kept in
/// <c>SfdpsDestination</c> and the earlier destination in <c>DivertedFrom</c>.
///
/// <para>This is an inference, so it needs evidence that the airport is where the flight is going
/// and not a waypoint (general aviation plans are often filed airport to airport,
/// <c>KSQL..KHAF..KMRY</c>). Either of two is enough: an arrival procedure leads into the airport
/// (<c>WYNDE3.KORD</c>), or the first route this record received did not go there, so it was
/// amended in. A direct-to diversion first seen on a downstream center's copy has neither and is
/// not flagged.</para>
///
/// <para>Only four-letter identifiers count as airports: three-character ones cannot be told
/// from navaids without NASR, and this runs on every route message.</para>
/// </summary>
static partial class RouteDiversion
{
    // ...[.PROC].AAAA.DEST or ...AAAA..DEST, with the elapsed-time suffix ERAM puts on the
    // destination (KEWR/0600).
    [GeneratedRegex(@"(?:^|\.)(?:(?<proc>[A-Z]{3,5}\d[A-Z]?)\.)?(?<apt>[A-Z]{4})\.{1,2}(?<dest>[A-Z0-9]{3,4})(?:/\d{4})?$")]
    private static partial Regex Tail();

    /// <summary>The airport the route ends at ahead of the filed destination, or null.</summary>
    public static string? DivertTo(string? route, string? originalRoute, string? destination)
    {
        if (string.IsNullOrEmpty(route) || string.IsNullOrEmpty(destination)) return null;
        var r = route.Trim().ToUpperInvariant();
        var m = Tail().Match(r);
        if (!m.Success) return null;
        var apt = m.Groups["apt"].Value;
        var dest = destination.Trim().ToUpperInvariant();
        if (m.Groups["dest"].Value != dest || apt == dest) return null;
        // The airport has to come after the origin: "KDFW.EDDF" is just origin and destination.
        if (m.Groups["apt"].Index == 0) return null;

        if (m.Groups["proc"].Success) return apt;

        // No arrival procedure: accept only when this record saw the route before the amendment.
        if (string.IsNullOrEmpty(originalRoute)) return null;
        var o = originalRoute.Trim().ToUpperInvariant();
        if (o == r) return null;
        // Skip the origin (an air return ends at the airport the route starts with).
        var at = o.IndexOf("." + apt, StringComparison.Ordinal);
        while (at >= 0)
        {
            var end = at + 1 + apt.Length;
            if (end == o.Length || o[end] == '.' || o[end] == '/') return null;   // was already on the route
            at = o.IndexOf("." + apt, end, StringComparison.Ordinal);
        }
        return apt;
    }

    /// <summary>
    /// What "diverted from" reads after the destination changes from <paramref name="was"/> to
    /// <paramref name="now"/>. A change before departure is a refiled plan, not a diversion. The
    /// first destination is kept through a second change, and going back to it clears the mark.
    /// </summary>
    public static string? DivertedFrom(string? current, string? was, string now, bool departed)
    {
        if (string.Equals(now, current, StringComparison.OrdinalIgnoreCase)) return null;
        if (!string.IsNullOrEmpty(current)) return current;
        return departed && !string.IsNullOrEmpty(was) ? was : null;
    }
}
