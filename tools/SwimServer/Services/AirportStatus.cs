namespace SwimServer;

/// <summary>
/// The fly.faa.gov National Airport Status colors for one airport, as the TSD's Airport Status
/// window and map overlay show them.
///
/// The color rules and legend are ported from vatflow's <c>airportStatus</c> /
/// <c>STATUS_LEGEND</c> (shared/command-center.js, github.com/djbrombizzle/vatflow, by Matt,
/// used with the author's permission). vatflow feeds them from VATSIM traffic; here the inputs
/// come from the live SWIM feeds:
///
/// <list type="bullet">
/// <item><b>Airborne delay</b>: TBFM's arrival metering, the average hold over flights held a
/// minute or more (the chain maximum per flight, as everywhere else in TBFM). fly.faa.gov
/// reports an average, not the worst flight, so the worst is returned beside it, not used.</item>
/// <item><b>Delayed at departure point</b> (orange): flights bound here holding an EDCT and not
/// yet airborne. That is a GDP or an AFP; both delay traffic at its departure point, which is
/// exactly what the color says, so they are not told apart.</item>
/// <item><b>Ground stop</b> (orange): an active TFMS restriction whose type or category reads as
/// a ground stop and that names this airport. The exact TFMS wording has not been confirmed on
/// the live feed, so this matches loosely.</item>
/// <item><b>Closed</b> (blue): nothing in our feeds closes a whole airport, so this is never set
/// by the endpoint. The rule stays so the legend and the classifier match fly.faa.gov.</item>
/// <item><b>Taxi delay</b>: not used yet. TFDM's measured taxi-out is a ramp-to-runway time, not
/// a delay against an unimpeded time, so it cannot be compared with the 15/45 min bands.</item>
/// </list>
/// </summary>
internal static class AirportStatus
{
    public sealed record Legend(string Color, string Text);

    public static readonly Legend[] Legends =
    [
        new("green", "General arrival/departure delays are 15 minutes or less."),
        new("yellow", "Departures are experiencing taxi delays of 16 to 45 minutes and/or arrivals are experiencing airborne holding delays of 16 to 45 minutes."),
        new("red", "Departures are experiencing taxi delays greater than 45 minutes and/or arrivals are experiencing airborne holding delays greater than 45 minutes."),
        new("orange", "Traffic destined to this airport is being delayed at its departure point. Check your departure airport to see if your flight may be affected."),
        new("blue", "Closed airport."),
    ];

    /// <summary>Flights bound here with an EDCT that it takes to call the field orange. One or
    /// two can be an individual APREQ-style release rather than a program.</summary>
    public const int EdctMin = 3;

    public sealed record Input(bool Closed = false, bool GroundStop = false, int Edcts = 0, double DelayMin = 0);

    /// <summary>Color and reason, in vatflow's order: closed, then over 45 min of delay, then a
    /// ground stop or delays at the departure point, then 16-45 min, else normal.</summary>
    public static (string Color, string Reason) Classify(Input i)
    {
        var d = (int)Math.Round(i.DelayMin);
        if (i.Closed) return ("blue", "CLOSED");
        if (d > 45) return ("red", $"DELAYS {d} MIN");
        if (i.GroundStop) return ("orange", "GROUND STOP");
        if (i.Edcts >= EdctMin) return ("orange", "EDCTS (GDP/AFP)");
        if (d > 15) return ("yellow", $"DELAYS {d} MIN");
        return ("green", "NORMAL");
    }

    /// <summary>Does a TFMS restriction read as a ground stop? Matched loosely (see the class
    /// summary): "GS" as a whole word, or "GROUND STOP" / "GROUNDSTOP" anywhere.</summary>
    public static bool IsGroundStop(string? type, string? category)
    {
        foreach (var s in new[] { type, category })
        {
            if (string.IsNullOrWhiteSpace(s)) continue;
            var u = s.ToUpperInvariant().Replace('_', ' ');
            if (u.Contains("GROUND STOP") || u.Contains("GROUNDSTOP")) return true;
            if (u.Split(' ', '-', '/').Contains("GS")) return true;
        }
        return false;
    }

    /// <summary>FAA LID for an airport code: a leading K is dropped from a four-letter US code
    /// only, so PANC and PHNL stay as they are.</summary>
    public static string Lid(string? code)
    {
        var c = (code ?? "").Trim().ToUpperInvariant();
        return c.Length == 4 && c[0] == 'K' ? c[1..] : c;
    }

    /// <summary>The airports a restriction names, from its airports list and its element.</summary>
    public static IEnumerable<string> RestrictionAirports(string? airports, string? element)
    {
        foreach (var s in new[] { airports, element })
            if (!string.IsNullOrWhiteSpace(s))
                foreach (var t in s.Split([' ', ',', '/', ';'], StringSplitOptions.RemoveEmptyEntries))
                    if (t.Length is 3 or 4 && t.All(char.IsLetterOrDigit)) yield return Lid(t);
    }
}
