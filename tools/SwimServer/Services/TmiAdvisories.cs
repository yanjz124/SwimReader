using System.Collections.Concurrent;
using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Xml.Linq;

namespace SwimServer;

/// <summary>
/// Traffic management programs from TFMS Flow Information (GDP, GS, AFP, CTOP, reroutes and
/// general ATCSCC advisories), kept as ATCSCC advisory text.
///
/// Two kinds of source, and the page says which one a text came from:
///  - <b>As issued</b>: <c>generalAdvisory</c> (msgType GADV) and <c>reroute</c> (REROUTE) carry the
///    advisory text the ATCSCC sent, which is shown verbatim.
///  - <b>Composed</b>: <c>gdpAdvisory</c>, <c>gsAdvisory</c>, <c>afpAdvisory</c>, <c>ctopDefinition</c>
///    and their cancel / compression / blanket forms carry the program's parameters, not text.
///    <see cref="AdvisoryFormat"/> lays them out line by line in the format of the TFMS
///    "Advisories and General Messages" specification (CSC/TFMM-10/1077 v1.3). Lines whose data the
///    feed does not carry (COMMENTS, USER UPDATES MUST BE RECEIVED BY, PROBABILITY OF EXTENSION)
///    are left out rather than invented.
///
/// Element names come from the TFMData R13 Flow Information schema as documented at docs.aero
/// (converted examples of live messages). Every lookup is by local name and case-insensitive,
/// because the documented examples disagree on prefixes and casing (adlTime vs adltime).
/// </summary>
sealed class TmiAdvisories
{
    public const int MaxKept = 3000;
    public static readonly TimeSpan Keep = TimeSpan.FromHours(36);

    /// <summary>One advisory: the text plus what is needed to list, filter and group it.</summary>
    public sealed class Advisory
    {
        public string Key { get; set; } = "";
        /// <summary>GDP, GS, AFP, CTOP, REROUTE or GENERAL.</summary>
        public string Program { get; set; } = "";
        /// <summary>The fiMessage child it came from (gdpAdvisory, gsCancel, generalAdvisory ...).</summary>
        public string Kind { get; set; } = "";
        /// <summary>ADVISORY, CANCEL, COMPRESSION, BLANKET; GENERAL/ROUTE for issued text.</summary>
        public string Action { get; set; } = "";
        /// <summary>PROPOSED, ACTUAL, PURGED (programs) or as sent.</summary>
        public string? Status { get; set; }
        /// <summary>Controlled element: an airport, an FCA name, or a CTOP id.</summary>
        public string? Element { get; set; }
        public string? Center { get; set; }
        public int? Number { get; set; }
        public DateTime Issued { get; set; }
        public DateTime? ValidStart { get; set; }
        public DateTime? ValidEnd { get; set; }
        public DateTime? ProgramEnd { get; set; }
        /// <summary>Ground stop period (<c>groundStopPeriod</c>), for a GS advisory. FSM gives every
        /// flight a ground stop holds a CTD of the stop's end plus one minute, which is how the
        /// compliance recorder tells a ground stop's CTD from a GDP's.</summary>
        public DateTime? GsStart { get; set; }
        public DateTime? GsEnd { get; set; }
        public string? Title { get; set; }
        public string Text { get; set; } = "";
        /// <summary>True when Text is what the ATCSCC sent; false when composed from parameters.</summary>
        public bool AsIssued { get; set; }
        /// <summary>For a composed advisory: the key of the issued advisory that says the same thing.</summary>
        public string? IssuedKey { get; set; }
        public DateTime LastSeen { get; set; }
        public int Seen { get; set; } = 1;
    }

    private readonly ConcurrentDictionary<string, Advisory> _byKey = new();
    // CTOP cancels name the program only by its name, so the definition's id, rank and time are
    // remembered by name to fill the cancel in.
    private readonly ConcurrentDictionary<string, XElement> _ctopByName = new(StringComparer.OrdinalIgnoreCase);
    private readonly object _lock = new();
    private volatile bool _dirty;

    public static readonly HashSet<string> Kinds = new(StringComparer.OrdinalIgnoreCase)
    {
        "gdpAdvisory", "gdpCancel", "gdpBlanket", "gdpCompression",
        "gsAdvisory", "gsCancel",
        "afpAdvisory", "afpCancel", "afpCompression",
        "ctopDefinition", "ctopCancel",
        "generalAdvisory", "reroute",
    };

    public int Count => _byKey.Count;

    /// <summary>Read one fiMessage. Returns the advisory it produced, or null when it is not a program message.</summary>
    public Advisory? Ingest(XElement fiMessage, DateTime now)
    {
        var body = fiMessage.Elements().FirstOrDefault(e => Kinds.Contains(e.Name.LocalName));
        if (body is null) return null;
        var kind = Canon(body.Name.LocalName);

        Advisory? a;
        if (kind == "generalAdvisory") a = AdvisoryFormat.General(body);
        else if (kind == "reroute") a = AdvisoryFormat.Reroute(body);
        else if (kind == "ctopCancel")
        {
            var name = AdvisoryFormat.Str(body, "ctopName");
            XElement? def = null;
            if (name is not null) _ctopByName.TryGetValue(name, out def);
            a = AdvisoryFormat.CtopCancel(body, def);
        }
        else
        {
            if (kind == "ctopDefinition")
            {
                var name = AdvisoryFormat.Str(body, "ctopName");
                if (name is not null) _ctopByName[name] = StripFlights(body);
            }
            a = AdvisoryFormat.Program(kind, body);
        }
        if (a is null) return null;
        if (a.Issued == default)
            a.Issued = AdvisoryFormat.Time(fiMessage.Attribute("sourceTimeStamp")?.Value) ?? now;
        a.LastSeen = now;

        lock (_lock)
        {
            // TFMS re-sends a program on refresh (refresh="RFRS"): same kind, element and update
            // time. That is the same advisory, seen again, not a new one.
            if (_byKey.TryGetValue(a.Key, out var had))
            {
                had.LastSeen = now; had.Seen++;
                if (had.Text != a.Text) { had.Text = a.Text; _dirty = true; }
                return had;
            }
            _byKey[a.Key] = a;
            Link(a);
            _dirty = true;
        }
        return a;
    }

    // A composed advisory and the general advisory the ATCSCC issued for the same action say the
    // same thing; the issued one has the real advisory number. They are tied together so the page
    // can show the issued text and fold the composed one under it.
    private void Link(Advisory a)
    {
        if (a.AsIssued && a.Program == "GENERAL")
        {
            foreach (var c in _byKey.Values)
                if (!c.AsIssued && c.IssuedKey is null && Matches(c, a)) { c.IssuedKey = a.Key; c.Number ??= a.Number; }
        }
        else if (!a.AsIssued)
        {
            var hit = _byKey.Values.Where(g => g.AsIssued && g.Program == "GENERAL" && Matches(a, g))
                .OrderBy(g => Math.Abs((g.Issued - a.Issued).TotalSeconds)).FirstOrDefault();
            if (hit is not null) { a.IssuedKey = hit.Key; a.Number ??= hit.Number; }
        }
    }

    /// <summary>Does general advisory <paramref name="g"/> announce composed advisory <paramref name="c"/>?
    /// Same element in the title, the same action words, and sent within 10 minutes.</summary>
    public static bool Matches(Advisory c, Advisory g)
    {
        if (c.Element is null || g.Title is null) return false;
        if (Math.Abs((g.Issued - c.Issued).TotalMinutes) > 10) return false;
        var title = " " + Regex.Replace(g.Title.ToUpperInvariant(), "[^A-Z0-9]+", " ") + " ";
        var el = c.Element.ToUpperInvariant();
        if (!title.Contains(" " + el + " ") && !(el.Length == 4 && el[0] == 'K' && title.Contains(" " + el[1..] + " ")))
            return false;
        var head = AdvisoryFormat.HeaderType(c).ToUpperInvariant();
        return title.Contains(" " + Regex.Replace(head, "[^A-Z0-9]+", " ").Trim() + " ");
    }

    /// <summary>Newest first, optionally filtered.</summary>
    public List<Advisory> List(DateTime now, string? program = null, string? element = null, int hours = 24, bool composedDuplicates = false)
    {
        var since = now.AddHours(-Math.Clamp(hours, 1, 36));
        var el = element?.Trim().ToUpperInvariant();
        string? lid = el is { Length: 4 } && el[0] == 'K' ? el[1..] : el;
        return _byKey.Values
            .Where(a => a.Issued >= since)
            .Where(a => program is null || string.Equals(a.Program, program, StringComparison.OrdinalIgnoreCase))
            .Where(a => composedDuplicates || a.AsIssued || a.IssuedKey is null)
            .Where(a => el is null || Mentions(a, el, lid!))
            .OrderByDescending(a => a.Issued).ThenByDescending(a => a.Number ?? 0)
            .ToList();
    }

    private static bool Mentions(Advisory a, string el, string lid)
    {
        if (a.Element is not null)
        {
            var e = a.Element.ToUpperInvariant();
            if (e == el || e == lid || (e.Length == 4 && e[0] == 'K' && e[1..] == lid)) return true;
        }
        if (!a.AsIssued) return false;
        var text = " " + Regex.Replace(((a.Title ?? "") + " " + a.Text).ToUpperInvariant(), "[^A-Z0-9]+", " ") + " ";
        return text.Contains(" " + el + " ") || text.Contains(" " + lid + " ");
    }

    /// <summary>Programs in force: the latest advisory per program and element, unless it was
    /// cancelled or purged or its program has expired.</summary>
    public List<Advisory> Active(DateTime now)
    {
        var latest = _byKey.Values.Where(a => !a.AsIssued && a.Element is not null)
            .GroupBy(a => (a.Program, El: a.Element!.ToUpperInvariant()))
            .Select(g => g.OrderByDescending(a => a.Issued).First());
        return latest.Where(a => a.Action != "CANCEL" && a.Status != "PURGED"
                                 && (a.ProgramEnd ?? a.ValidEnd ?? DateTime.MaxValue) > now)
            .OrderBy(a => a.Program).ThenBy(a => a.Element).ToList();
    }

    private static bool SameAirport(string? element, string lid)
    {
        if (element is null) return false;
        var e = element.Trim().ToUpperInvariant();
        return e == lid || (e.Length == 4 && e[0] == 'K' && e[1..] == lid);
    }

    /// <summary>
    /// The ground stop at <paramref name="aptLid"/> that assigned <paramref name="ctd"/>, if one did.
    /// FSM's ground stop gives every flight it holds a CTD of the stop's end time plus one minute
    /// (RT-FSA User's Guide 9.0, Appendix A), so a CTD within a minute of that, from an actual (not
    /// proposed) ground stop for this destination, is that stop's CTD. An extension is a new
    /// advisory with a later end, and matches the same way.
    /// </summary>
    public (DateTime Start, DateTime End)? GroundStopFor(string aptLid, DateTime ctd)
    {
        aptLid = aptLid.Trim().ToUpperInvariant();
        foreach (var a in _byKey.Values)
        {
            if (a.Program != "GS" || a.AsIssued || a.Action == "CANCEL" || a.Status == "PROPOSED") continue;
            if (a.GsEnd is not { } end || !SameAirport(a.Element, aptLid)) continue;
            if (Math.Abs((ctd - end.AddMinutes(1)).TotalMinutes) > 1) continue;
            var start = a.GsStart ?? a.ValidStart ?? a.Issued;
            return (start, end);
        }
        return null;
    }

    /// <summary>Was an actual GDP in force for <paramref name="aptLid"/> at <paramref name="at"/>:
    /// the latest GDP message for it issued by then is not a cancel, and its program has not
    /// expired.</summary>
    public bool GdpInForce(string aptLid, DateTime at)
    {
        aptLid = aptLid.Trim().ToUpperInvariant();
        var last = _byKey.Values
            .Where(a => a.Program == "GDP" && !a.AsIssued && a.Status != "PROPOSED" && a.Issued <= at && SameAirport(a.Element, aptLid))
            .OrderByDescending(a => a.Issued).FirstOrDefault();
        return last is not null && last.Action != "CANCEL" && last.Status != "PURGED"
               && (last.ProgramEnd ?? last.ValidEnd ?? DateTime.MaxValue) >= at;
    }

    public void Purge(DateTime now)
    {
        lock (_lock)
        {
            var cut = now - Keep;
            foreach (var (k, a) in _byKey)
                if (a.LastSeen < cut) { _byKey.TryRemove(k, out _); _dirty = true; }
            if (_byKey.Count > MaxKept)
                foreach (var a in _byKey.Values.OrderBy(a => a.LastSeen).Take(_byKey.Count - MaxKept).ToList())
                { _byKey.TryRemove(a.Key, out _); _dirty = true; }
            foreach (var (n, def) in _ctopByName)
                if ((AdvisoryFormat.Time(AdvisoryFormat.Str(def, "lastUpdate")) ?? now) < cut) _ctopByName.TryRemove(n, out _);
        }
    }

    // A CTOP definition can carry its whole flight list; only the parameters are needed later.
    private static XElement StripFlights(XElement def)
    {
        var copy = new XElement(def);
        foreach (var fl in copy.Descendants().Where(e => e.Name.LocalName.Equals("flightList", StringComparison.OrdinalIgnoreCase)).ToList())
            fl.Remove();
        return copy;
    }

    private static string Canon(string local) => Kinds.First(k => k.Equals(local, StringComparison.OrdinalIgnoreCase));

    // ── persistence: TFMS keeps no history, so a restart would lose the day's advisories ──

    private const string File_ = "tmi-advisories.json";
    private static readonly JsonSerializerOptions Opts = new() { WriteIndented = false };

    public void SaveIfDirty(string dir)
    {
        if (!_dirty) return;
        _dirty = false;
        try
        {
            Directory.CreateDirectory(dir);
            var path = Path.Combine(dir, File_);
            var tmp = path + ".tmp";
            File.WriteAllText(tmp, JsonSerializer.Serialize(_byKey.Values.ToList(), Opts));
            File.Move(tmp, path, overwrite: true);
        }
        catch (Exception ex)
        {
            _dirty = true;
            Console.Error.WriteLine($"[TFMS] advisory save failed: {ex.GetType().Name}: {ex.Message}");
        }
    }

    public void Load(string dir, DateTime now)
    {
        try
        {
            var path = Path.Combine(dir, File_);
            if (!File.Exists(path)) return;
            var list = JsonSerializer.Deserialize<List<Advisory>>(File.ReadAllText(path), Opts);
            if (list is null) return;
            foreach (var a in list.Where(a => a.LastSeen >= now - Keep)) _byKey[a.Key] = a;
            Console.WriteLine($"[TFMS] loaded {_byKey.Count} advisories");
        }
        catch (Exception ex) { Console.Error.WriteLine($"[TFMS] advisory load failed: {ex.Message}"); }
    }
}

/// <summary>
/// Lays out TFMS program parameters as ATCSCC advisory text. Pure: XML in, text out, so the
/// formats are pinned by tests (TmiAdvisoryTests) without a feed.
/// </summary>
static class AdvisoryFormat
{
    public const int LineMax = 68;   // IATA Type B, which these advisories are sent as

    // ── XML helpers: by local name, case-insensitive ──

    public static XElement? El(XElement? parent, string name) =>
        parent?.Elements().FirstOrDefault(e => e.Name.LocalName.Equals(name, StringComparison.OrdinalIgnoreCase));

    public static IEnumerable<XElement> Els(XElement? parent, string name) =>
        parent?.Elements().Where(e => e.Name.LocalName.Equals(name, StringComparison.OrdinalIgnoreCase)) ?? Enumerable.Empty<XElement>();

    public static string? Str(XElement? parent, string name)
    {
        var v = El(parent, name)?.Value.Trim();
        return string.IsNullOrEmpty(v) ? null : v;
    }

    public static DateTime? Time(string? s) =>
        s is not null && DateTime.TryParse(s, CultureInfo.InvariantCulture,
            DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var t) ? t : null;

    public static (DateTime? S, DateTime? E) Period(XElement? parent, string name)
    {
        var p = El(parent, name);
        return (Time(Str(p, "startTime")), Time(Str(p, "endTime")));
    }

    /// <summary>Values of a list element: either repeated children (facilityId, center, programRate)
    /// or one child holding a space-separated list.</summary>
    public static List<string> List(XElement? parent, string container, params string[] items)
    {
        var c = El(parent, container);
        if (c is null) return new();
        var vals = c.Elements()
            .Where(e => items.Length == 0 || items.Any(i => e.Name.LocalName.Equals(i, StringComparison.OrdinalIgnoreCase)))
            .Where(e => !e.HasElements)
            .SelectMany(e => e.Value.Split(new[] { ' ', ',' }, StringSplitOptions.RemoveEmptyEntries))
            .Select(v => v.Trim().ToUpperInvariant()).ToList();
        if (vals.Count == 0 && !c.HasElements && c.Value.Trim().Length > 0)
            vals = c.Value.Split(new[] { ' ', ',' }, StringSplitOptions.RemoveEmptyEntries).Select(v => v.ToUpperInvariant()).ToList();
        return vals;
    }

    // ── time formats used in advisories ──

    public static string Date(DateTime t) => t.ToString("MM/dd/yyyy", CultureInfo.InvariantCulture);
    public static string DayTime(DateTime t) => t.ToString("dd'/'HHmm'Z'", CultureInfo.InvariantCulture);
    public static string Ddhhmm(DateTime t) => t.ToString("ddHHmm", CultureInfo.InvariantCulture);
    public static string Hhmm(DateTime t) => t.ToString("HHmm'Z'", CultureInfo.InvariantCulture);
    public static string Range(DateTime? s, DateTime? e) =>
        s is null || e is null ? "" : $"{DayTime(s.Value)} - {DayTime(e.Value)}";

    /// <summary>Wraps a line at <see cref="LineMax"/> on spaces, continuation lines indented by
    /// <paramref name="indent"/> spaces.</summary>
    public static IEnumerable<string> Wrap(string line, int indent = 0)
    {
        if (line.Length <= LineMax) { yield return line; yield break; }
        var pad = new string(' ', Math.Min(indent, 30));
        var cur = new StringBuilder();
        foreach (var w in line.Split(' '))
        {
            if (cur.Length > 0 && cur.Length + 1 + w.Length > LineMax)
            {
                yield return cur.ToString();
                cur.Clear().Append(pad);
            }
            if (cur.Length > 0 && cur.ToString() != pad) cur.Append(' ');
            cur.Append(w);
        }
        if (cur.Length > 0 && cur.ToString() != pad) yield return cur.ToString();
    }

    private sealed class Lines
    {
        public readonly List<string> L = new();
        public void Add(string label, string? value)
        {
            if (string.IsNullOrWhiteSpace(value)) return;
            L.AddRange(Wrap($"{label}: {value}"));
        }
        public void Raw(string line) => L.AddRange(Wrap(line));
        // The header is never wrapped: the reference's own example of a proposed GDP header is
        // 69 characters, one over the body line limit.
        public void Header(string line) => L.Add(line);
        public override string ToString() => string.Join("\n", L);
    }

    // ── composed program advisories ──

    /// <summary>"GROUND DELAY PROGRAM", "GROUND STOP", "AIRSPACE FLOW PROGRAM", "COMPRESSION",
    /// "DELAY ADJUSTMENT", "CTOP", with CNX for a cancel: the words after CDM [PROPOSED] in the header.</summary>
    public static string HeaderType(TmiAdvisories.Advisory a) => (a.Program, a.Action) switch
    {
        ("GDP", "CANCEL") => "GROUND DELAY PROGRAM CNX",
        ("AFP", "CANCEL") => "AIRSPACE FLOW PROGRAM CNX",
        ("GS", "CANCEL") => "GS CNX",
        ("CTOP", "CANCEL") => "CTOP CNX",
        (_, "COMPRESSION") => "COMPRESSION",
        (_, "BLANKET") => "DELAY ADJUSTMENT",
        ("GDP", _) => "GROUND DELAY PROGRAM",
        ("AFP", _) => "AIRSPACE FLOW PROGRAM",
        ("GS", _) => "GROUND STOP",
        ("CTOP", _) => "CTOP",
        _ => a.Program,
    };

    public static TmiAdvisories.Advisory? Program(string kind, XElement b)
    {
        var program = kind.StartsWith("gdp") ? "GDP" : kind.StartsWith("gs") ? "GS" : kind.StartsWith("afp") ? "AFP" : "CTOP";
        var action = kind.EndsWith("Cancel") ? "CANCEL" : kind.EndsWith("Compression") ? "COMPRESSION"
                   : kind.EndsWith("Blanket") ? "BLANKET" : "ADVISORY";
        if (program == "CTOP") return CtopDefinition(b);

        var status = Str(b, "tmiStatus")?.ToUpperInvariant();
        var proposed = status == "PROPOSED";
        var updated = Time(Str(b, "updateTime")) ?? default;
        var airport = Str(b, "airportId")?.ToUpperInvariant();
        var center = Str(b, "center")?.ToUpperInvariant();
        var fca = (action == "CANCEL" ? Str(b, "afpCtlElement") : null) ?? Str(b, "afpName");
        var elementType = Str(b, "elementType")?.ToUpperInvariant() ?? (program == "AFP" ? "FCA" : "APT");
        var element = program == "AFP" || elementType == "FCA" ? fca?.Trim().ToUpperInvariant() ?? airport : airport ?? fca?.Trim().ToUpperInvariant();
        if (element is null) return null;

        var a = new TmiAdvisories.Advisory
        {
            Program = program, Kind = kind, Action = action, Status = status,
            Element = element, Center = center, Issued = updated,
            ProgramEnd = Time(Str(b, "pgmExpTime")),
        };
        (a.ValidStart, a.ValidEnd) = Period(b, "advisoryValidPeriod");
        if (program == "GS" && action != "CANCEL")
        {
            var gp = Period(b, "groundStopPeriod");
            a.GsStart = gp.S ?? a.ValidStart;
            a.GsEnd = gp.E ?? a.ValidEnd;
        }
        a.Key = $"{kind}|{element}|{status}|{Str(b, "updateTime") ?? Str(b, "adlTime")}";

        var ln = new Lines();
        var where = element == airport && center is not null ? $"{element}/{center}" : element;
        var issued = updated == default ? (a.ValidStart ?? DateTime.UtcNow) : updated;
        ln.Header($"ATCSCC ADVZY ### {where} {Date(issued)} CDM {(proposed ? "PROPOSED " : "")}{HeaderType(a)}");
        ln.Add("CTL ELEMENT", element);
        ln.Add("ELEMENT TYPE", elementType);
        var alt = El(b, "altitudesIncluded");
        if (alt is not null) ln.Add("ALTITUDES INCLUDED", $"{Str(alt, "lowerAltitude") ?? "SFC"} TO {Str(alt, "upperAltitude") ?? "UNL"}");
        var adl = Time(Str(b, "adlTime"));
        if (adl is not null) ln.Add("ADL TIME", Hhmm(adl.Value));
        string Ant(string s) => proposed ? "ANTICIPATED " + s : s;

        switch (action)
        {
            case "CANCEL":
            {
                var (s, e) = (a.ValidStart, a.ValidEnd);
                var label = program switch { "GS" => "GS", "AFP" => "AFP", _ => "GDP" };
                ln.Add(Ant(label + " CNX PERIOD"), Range(s, e));
                if (program == "GDP" && !proposed) ln.Raw($"DISREGARD EDCTS FOR DEST {element}");
                break;
            }
            case "COMPRESSION":
            {
                ln.Add(Ant("COMPRESSION PERIOD"), Range(Period(b, "compressionPeriod").S, Period(b, "compressionPeriod").E));
                var cp = Period(b, "cumulativeProgramPeriod");
                ln.Add(Ant("CUMULATIVE PROGRAM PERIOD"), Range(cp.S, cp.E));
                Delays(ln, b, proposed);
                ln.Add("IMPACTING CONDITION", Str(b, "impactingCondition"));
                break;
            }
            case "BLANKET":
            {
                var p = Period(b, "delayAdjustmentPeriod");
                if (p.S is null) p = Period(b, "groundStopPeriod");
                ln.Add(Ant("DELAY ADJUSTMENT PERIOD"), Range(p.S, p.E));
                var cp = Period(b, "cumulativeProgramPeriod");
                ln.Add(Ant("CUMULATIVE PROGRAM PERIOD"), Range(cp.S, cp.E));
                Scope(ln, b, program);
                Delays(ln, b, proposed);
                ln.Add("IMPACTING CONDITION", Str(b, "impactingCondition"));
                break;
            }
            default:
                if (program == "GS") GsBody(ln, b, proposed, Ant);
                else GdpAfpBody(ln, b, program, element, proposed, Ant);
                ln.Add("IMPACTING CONDITION", Str(b, "impactingCondition"));
                break;
        }

        var vs = a.ValidStart ?? (updated == default ? null : updated);
        if (vs is not null && a.ValidEnd is not null) ln.Raw($"{Ddhhmm(vs.Value)}-{Ddhhmm(a.ValidEnd.Value)}");
        a.Text = ln.ToString();
        a.Title = ln.L[0];
        return a;
    }

    private static void GdpAfpBody(Lines ln, XElement b, string program, string element, bool proposed, Func<string, string> ant)
    {
        ln.Add("DELAY ASSIGNMENT MODE", Str(b, "delayAssignmentMode"));
        if (program == "AFP" && Str(b, "overrideAfp")?.ToUpperInvariant() == "YES") ln.Add("OVERRIDE AFP", "YES");
        var est = Period(b, program == "AFP" ? "entryEstimatedFor" : "arrivalsEstimatedFor");
        ln.Add(program == "AFP" ? "ENTRY ESTIMATED FOR" : "ARRIVALS ESTIMATED FOR", Range(est.S, est.E));
        var cp = Period(b, "cumulativeProgramPeriod");
        if (cp.E is null) { var cpe = El(b, "cumulativeProgramPeriod"); cp.E = Time(Str(cpe, "fendTime")); }
        ln.Add(ant("CUMULATIVE PROGRAM PERIOD"), Range(cp.S, cp.E));
        ln.Add(ant("PROGRAM RATE"), Rates(List(b, "programRateList")));
        var mode = Str(b, "delayAssignmentMode")?.ToUpperInvariant();
        var popup = List(b, "popupFactorList");
        if (mode == "GAAP" && popup.Any(p => p != "0")) ln.Add(ant("POP-UP FACTOR"), Rates(popup));

        if (program == "AFP") ln.Add("FLT INCL", $"ALL FLIGHTS IN {element} DYNAMIC FLIGHT LIST");
        else foreach (var inc in Inclusions(b, "CONTIGUOUS US ")) ln.Raw("FLT INCL: " + inc);

        Scope(ln, b, program);
        if (program == "AFP")
        {
            var exArr = List(b, "exemptArrivalFacilitiesList");
            ln.Add("EXEMPT ARR FACILITIES", string.Join(" ", exArr));
        }
        else
        {
            ln.Add("EXEMPT AFP", string.Join(" ", List(b, "exemptAfpList")));
        }
        var included = List(b, "departureFacilitiesIncludedList");
        var cndn = included.Where(IsCanadianAirport).ToList();
        ln.Add("CANADIAN DEP ARPTS INCLUDED", cndn.Count > 0 ? string.Join(" ", cndn) : "NONE");
        if (program == "GDP" && mode != "GAAP") ln.Add("DELAY ASSIGNMENT TABLE APPLIES TO", Str(b, "delayAssignmentTableAppliesTo"));
        if (mode == "GAAP") ln.Add("DELAY LIMIT", Str(b, "delayLimit"));
        else if (program == "AFP") ln.Add("DELAY LIMIT", Str(b, "delayLimit"));
        if (mode != "GAAP")
        {
            ln.Add(ant("MAXIMUM DELAY"), Minutes(Str(b, "maxDelay")));
            ln.Add(ant("AVERAGE DELAY"), Minutes(Str(b, "avgDelay")));
        }
    }

    private static void GsBody(Lines ln, XElement b, bool proposed, Func<string, string> ant)
    {
        var gp = Period(b, "groundStopPeriod");
        ln.Add(ant("GROUND STOP PERIOD"), Range(gp.S, gp.E));
        var cp = Period(b, "cumulativeProgramPeriod");
        ln.Add(ant("CUMULATIVE PROGRAM PERIOD"), Range(cp.S, cp.E));
        foreach (var inc in Inclusions(b, "")) if (inc != "ALL DEP") ln.Raw("FLT INCL: " + inc);
        var included = List(b, "departureFacilitiesIncludedList");
        var kw = Str(El(b, "departureScope"), "keyword");
        ln.Add("DEP FACILITIES INCLUDED", included.Count == 0 ? "ALL" : (kw is null ? "" : $"({kw.ToUpperInvariant()}) ") + string.Join(" ", included));
        ln.Add("EXEMPT DEP FACILITIES", string.Join(" ", List(b, "exemptDepartureFacilitiesList")));
        Delays(ln, b, proposed);
    }

    /// <summary>DEP SCOPE, ADDITIONAL DEP FACILITIES INCLUDED and EXEMPT DEP FACILITIES.</summary>
    private static void Scope(Lines ln, XElement b, string program)
    {
        var scope = El(b, "departureScope");
        var scopeCenters = List(b, "departureScope", "center");
        string? scopeText = null;
        var miles = Str(scope, "mileage") ?? Str(scope, "distance");
        if (miles is not null) scopeText = miles;
        else if (scope is not null)
        {
            var kw = Str(scope, "keyword");
            if (scopeCenters.Count > 0) scopeText = (kw is null ? "" : $"({kw.ToUpperInvariant()}) ") + string.Join(" ", scopeCenters);
            else if (!scope.HasElements && scope.Value.Trim().Length > 0) scopeText = scope.Value.Trim().ToUpperInvariant();
        }
        ln.Add("DEP SCOPE", scopeText);
        var included = List(b, "departureFacilitiesIncludedList");
        var extra = included.Where(f => !scopeCenters.Contains(f) && !IsCanadianAirport(f)).ToList();
        if (scopeCenters.Count > 0 || miles is not null) ln.Add("ADDITIONAL DEP FACILITIES INCLUDED", string.Join(" ", extra));
        ln.Add("EXEMPT DEP FACILITIES", string.Join(" ", List(b, "exemptDepartureFacilitiesList")));
    }

    /// <summary>FLT INCL lines: propulsion, carriers, arrival fixes.</summary>
    private static List<string> Inclusions(XElement b, string prefix)
    {
        var outp = new List<string>();
        var types = Str(b, "aircraftTypesIncluded")?.ToUpperInvariant();
        var inc = El(b, "flightInclusionsList") ?? El(b, "flightinclusionsList");
        var carriers = new List<string>(); var fixes = new List<string>(); string? prop = null;
        foreach (var fi in inc?.Descendants() ?? Enumerable.Empty<XElement>())
        {
            if (fi.HasElements) continue;
            var n = fi.Name.LocalName.ToLowerInvariant(); var v = fi.Value.Trim().ToUpperInvariant();
            if (v.Length == 0) continue;
            if (n == "carrier") carriers.Add(v);
            else if (n == "arrivalfix") fixes.Add(v);
            else if (n == "propulsion") prop = v.StartsWith("JET") ? "JET" : "PROP";
        }
        if (types is not null && types.StartsWith("JET DEP")) prop = "JET";
        if (types is not null && types.StartsWith("PROP DEP")) prop = "PROP";
        if (carriers.Count == 0 && fixes.Count == 0 && prop is null)
        {
            outp.Add($"ALL {prefix}DEP".Replace("  ", " "));
            return outp;
        }
        var parts = new List<string>();
        if (carriers.Count > 0) parts.Add($"{prefix}DEP CARRIER {string.Join(" ", carriers)} ONLY");
        if (prop is not null) parts.Add($"{prefix}{prop} DEP ONLY");
        if (fixes.Count > 0) parts.Add($"{prefix}DEP OVER ARR FIX {string.Join(" ", fixes)} ONLY");
        for (var i = 0; i < parts.Count; i++) outp.Add(parts[i] + (i < parts.Count - 1 ? " AND" : ""));
        return outp;
    }

    private static void Delays(Lines ln, XElement b, bool proposed)
    {
        string? D(string name)
        {
            var d = El(b, name);
            if (d is null) return null;
            return $"{Minutes(Str(d, "totalDelay")) ?? "0"} / {Minutes(Str(d, "maxDelay")) ?? "0"} / {Minutes(Str(d, "avgDelay")) ?? "0"}";
        }
        ln.Add(proposed ? "CURRENT TOTAL, MAXIMUM, AVERAGE DELAYS" : "PREVIOUS TOTAL, MAXIMUM, AVERAGE DELAYS", D("currentDelays"));
        ln.Add(proposed ? "ANTICIPATED TOTAL, MAXIMUM, AVERAGE DELAYS" : "NEW TOTAL, MAXIMUM, AVERAGE DELAYS", D("anticipatedDelays"));
    }

    /// <summary>Hourly rates joined with "/", or one value when every hour is the same.</summary>
    public static string? Rates(List<string> r)
    {
        if (r.Count == 0) return null;
        return r.Distinct().Count() == 1 ? r[0] : string.Join("/", r);
    }

    private static string? Minutes(string? v) =>
        v is null ? null : double.TryParse(v, NumberStyles.Float, CultureInfo.InvariantCulture, out var d)
            ? Math.Round(d, MidpointRounding.AwayFromZero).ToString(CultureInfo.InvariantCulture) : v;

    // CYYZ, CYVR: a four-letter id starting with C. Canadian centers are CZxx and stay facilities.
    private static bool IsCanadianAirport(string f) => f.Length == 4 && f[0] == 'C' && f[1] != 'Z';

    // ── CTOP ──

    public static TmiAdvisories.Advisory? CtopDefinition(XElement b)
    {
        var id = Str(b, "ctopTmiId")?.ToUpperInvariant();
        var name = Str(b, "ctopName")?.ToUpperInvariant();
        if (id is null && name is null) return null;
        var status = Str(b, "tmiStatus")?.ToUpperInvariant();
        var updated = Time(Str(b, "lastUpdate")) ?? default;
        var (start, end, fcas) = CtopTimes(b);
        var proposed = status is "PROPOSED" or "MODEL" or "STAGED";
        var cancelled = status is "CANCELLED";
        var a = new TmiAdvisories.Advisory
        {
            Program = "CTOP", Kind = "ctopDefinition", Action = cancelled ? "CANCEL" : "ADVISORY",
            Status = proposed ? "PROPOSED" : status == "ACTIVE" ? "ACTUAL" : status,
            Element = id ?? name, Issued = updated, ValidStart = start, ValidEnd = end, ProgramEnd = end,
            Key = $"ctopDefinition|{id ?? name}|{status}|{Str(b, "lastUpdate")}",
        };
        var ln = new Lines();
        ln.Header($"ATCSCC ADVZY ### {id ?? name} {Date(updated == default ? DateTime.UtcNow : updated)} {(proposed ? "PROPOSED" : "ACTUAL")} CTOP{(cancelled ? " CNX" : "")}");
        ln.Add("CTL PROGRAM", id is not null && name is not null ? $"{id}:{name}" : id ?? name);
        ln.Add("CTOP RANK", Str(b, "ctopRank"));
        ln.Add(proposed ? "ANTICIPATED PROGRAM TIME" : "PROGRAM TIME", Range(start, end));
        if (!cancelled)
        {
            for (var i = 0; i < fcas.Count; i++)
                ln.Raw((i == 0 ? "FCAS INCLUDED: " : "               ") + fcas[i]);
            var (arr, dep) = CtopExempt(b);
            if (arr.Count > 0) ln.Raw("FLT EXEMPT: ARRIVAL: " + string.Join(" ", arr));
            if (dep.Count > 0) ln.Raw((arr.Count > 0 ? "            " : "FLT EXEMPT: ") + "DEPARTURES: " + string.Join(" ", dep));
            var active = Str(El(b, "newExemptCriteria"), "active") ?? Str(El(b, "exemptCriteria"), "active");
            if (active is not null) ln.Add("INCL (FLT STATUS)", active.Equals("TRUE", StringComparison.OrdinalIgnoreCase) ? "NON_AIRBORNE" : "ALL_FLIGHTS");
        }
        if (updated != default && end is not null) ln.Raw($"{Ddhhmm(updated)}-{Ddhhmm(end.Value)}");
        a.Text = ln.ToString();
        a.Title = ln.L[0];
        return a;
    }

    public static TmiAdvisories.Advisory? CtopCancel(XElement b, XElement? def)
    {
        var name = Str(b, "ctopName")?.ToUpperInvariant();
        if (name is null) return null;
        var id = Str(def, "ctopTmiId")?.ToUpperInvariant();
        var updated = Time(Str(b, "lastUpdate")) ?? Time(Str(b, "updateTime")) ?? default;
        var (start, end, _) = def is null ? (null, null, new List<string>()) : CtopTimes(def);
        var a = new TmiAdvisories.Advisory
        {
            Program = "CTOP", Kind = "ctopCancel", Action = "CANCEL", Status = "ACTUAL",
            Element = id ?? name, Issued = updated, ValidStart = start, ValidEnd = end,
            Key = $"ctopCancel|{name}|{Str(b, "lastUpdate") ?? Str(b, "updateTime") ?? id}",
        };
        var ln = new Lines();
        ln.Header($"ATCSCC ADVZY ### {id ?? name} {Date(updated == default ? DateTime.UtcNow : updated)} ACTUAL CTOP CNX");
        ln.Add("CTL PROGRAM", id is not null ? $"{id}:{name}" : name);
        ln.Add("CTOP RANK", Str(def, "ctopRank"));
        ln.Add("PROGRAM TIME", Range(start, end));
        if (updated != default && end is not null) ln.Raw($"{Ddhhmm(updated)}-{Ddhhmm(end.Value)}");
        a.Text = ln.ToString();
        a.Title = ln.L[0];
        return a;
    }

    /// <summary>Program time = earliest controlled bin start to latest controlled bin end across
    /// the CTOP's FCAs (the spec's definition), plus each FCA's own controlled span.</summary>
    private static (DateTime? S, DateTime? E, List<string> Fcas) CtopTimes(XElement b)
    {
        DateTime? s = null, e = null;
        var fcas = new List<string>();
        var list = El(b, "fcaList");
        foreach (var fca in list?.Elements() ?? Enumerable.Empty<XElement>())
        {
            var fname = Str(fca, "fcaName")?.ToUpperInvariant() ?? Str(fca, "fcaId");
            var size = int.TryParse(Str(fca, "fcaBinSize"), out var bs) && bs > 0 ? bs : 15;
            DateTime? fs = null, fe = null;
            foreach (var bin in El(fca, "fcaBinList")?.Elements() ?? Enumerable.Empty<XElement>())
            {
                var t = Time(Str(bin, "fcaBinTime"));
                if (t is null) continue;
                var ctl = Str(bin, "fcaBinControlled");
                if (ctl is not null && !ctl.Equals("TRUE", StringComparison.OrdinalIgnoreCase)) continue;
                var end = t.Value.AddMinutes(size).AddMinutes(-1);
                if (fs is null || t < fs) fs = t;
                if (fe is null || end > fe) fe = end;
            }
            if (fs is null || fe is null) { if (fname is not null) fcas.Add(fname); continue; }
            fcas.Add($"{fname}: {Range(fs, fe)}");
            if (s is null || fs < s) s = fs;
            if (e is null || fe > e) e = fe;
        }
        return (s, e, fcas);
    }

    private static (List<string> Arr, List<string> Dep) CtopExempt(XElement b)
    {
        var n = El(b, "newExemptCriteria");
        var arr = new List<string>(); var dep = new List<string>();
        if (n is not null)
        {
            foreach (var x in El(n, "arrivesAny")?.Elements() ?? Enumerable.Empty<XElement>()) arr.AddRange(Split(x.Value));
            foreach (var x in El(n, "departsAny")?.Elements() ?? Enumerable.Empty<XElement>()) dep.AddRange(Split(x.Value));
        }
        var o = El(b, "exemptCriteria");
        if (arr.Count == 0) arr.AddRange(Split(Str(o, "arrivesAny")));
        if (dep.Count == 0) dep.AddRange(Split(Str(o, "departsAny")));
        return (arr.Distinct().ToList(), dep.Distinct().ToList());
        static IEnumerable<string> Split(string? s) =>
            (s ?? "").Split(new[] { ' ', ',' }, StringSplitOptions.RemoveEmptyEntries).Select(v => v.ToUpperInvariant());
    }

    // ── advisories issued as text ──

    private static readonly Regex AdvNum = new(@"ADVZY\s+(\d{1,4})", RegexOptions.IgnoreCase);

    public static TmiAdvisories.Advisory? General(XElement b)
    {
        var text = (El(b, "advisoryText")?.Value ?? "").Replace("\r\n", "\n").TrimEnd();
        var title = Str(b, "advisoryTitle");
        if (text.Length == 0 && title is null) return null;
        var number = int.TryParse(Str(b, "advisoryNumber"), out var n) ? n
                   : title is not null && AdvNum.Match(title) is { Success: true } m ? int.Parse(m.Groups[1].Value) : (int?)null;
        var sent = Time(Str(b, "dateSent")) ?? default;
        var (s, e) = Period(b, "effectivePeriod");
        // The title goes on top only when the text does not already open with an advisory header
        // or carry the title in its first line (the usual case: the text is the whole advisory).
        var first = text.TrimStart().Split('\n')[0];
        var full = title is not null && text.Length > 0
                   && !first.StartsWith("ATCSCC", StringComparison.OrdinalIgnoreCase)
                   && !first.Contains(title.Trim(), StringComparison.OrdinalIgnoreCase)
            ? title.Trim() + "\n" + text : text.Length > 0 ? text : title!.Trim();
        return new TmiAdvisories.Advisory
        {
            Program = "GENERAL", Kind = "generalAdvisory", Action = Str(b, "advisoryType")?.ToUpperInvariant() ?? "GENERAL",
            Status = null, Number = number, Issued = sent, ValidStart = s, ValidEnd = e,
            Element = null, Title = title ?? full.Split('\n')[0], Text = full, AsIssued = true,
            Center = Str(b, "origin"),
            Key = $"generalAdvisory|{Str(b, "origin")}|{number}|{Str(b, "dateSent")}",
        };
    }

    public static TmiAdvisories.Advisory? Reroute(XElement b)
    {
        var adv = El(b, "rerouteAdvisoryList");
        var gen = El(b, "rerouteGeneralData");
        var text = (El(adv, "advisoryText")?.Value ?? "").Replace("\r\n", "\n").TrimEnd();
        var tmiId = Str(adv, "tmiId") ?? Str(gen, "tmiId");
        if (text.Length == 0)
        {
            if (gen is null) return null;
            // A reroute update with no advisory text: say what it is rather than drop it.
            text = $"REROUTE {Str(gen, "rerouteName")} {Str(gen, "rerouteStatus")} {tmiId}".Trim();
        }
        var number = int.TryParse(Str(adv, "advisoryNumber"), out var n) ? n
                   : AdvNum.Match(text) is { Success: true } m ? int.Parse(m.Groups[1].Value) : (int?)null;
        var (s, e) = Period(adv, "advisoryValidPeriod");
        var updated = Time(Str(gen, "lastUpdateDateTime")) ?? default;
        return new TmiAdvisories.Advisory
        {
            Program = "REROUTE", Kind = "reroute", Action = Str(adv, "advisoryAction")?.ToUpperInvariant() ?? "ROUTE",
            Status = Str(gen, "rerouteStatus")?.ToUpperInvariant(), Number = number, Issued = updated,
            ValidStart = s ?? Time(Str(gen, "rerouteStartTime")), ValidEnd = e ?? Time(Str(gen, "rerouteEndTime")),
            ProgramEnd = Time(Str(gen, "rerouteEndTime")),
            Element = tmiId?.ToUpperInvariant(), Center = Str(adv, "constrainedArea"),
            Title = text.Split('\n')[0].Trim(), Text = text, AsIssued = true,
            Key = $"reroute|{tmiId}|{number}|{Str(gen, "lastUpdateDateTime") ?? Str(adv, "advisoryDate")}",
        };
    }
}

/// <summary>
/// What the Flow Information feed actually delivers: a count per msgType and first child element,
/// with when each was last seen and one sample. The raw-sample capture in TfmsBridge stops after
/// the first 500 messages after a restart, which is why "does our queue get GDPs" could not be
/// answered from it: those 500 are all flight lists.
/// </summary>
sealed class FiInventory
{
    public sealed class Entry
    {
        public long Count;
        public DateTime First, Last;
        public string? Sample;
    }
    private readonly ConcurrentDictionary<string, Entry> _e = new();
    private const int SampleMax = 20_000;

    public void Note(XElement fiMessage, DateTime now)
    {
        var mt = fiMessage.Attribute("msgType")?.Value ?? "?";
        var child = fiMessage.Elements().FirstOrDefault()?.Name.LocalName ?? "(none)";
        var key = mt + "/" + child;
        var e = _e.GetOrAdd(key, _ => new Entry { First = now });
        Interlocked.Increment(ref e.Count);
        e.Last = now;
        // Keep the newest sample of the rare kinds; the flight lists arrive by the thousand and one is plenty.
        if (e.Sample is null || child != "tmiFlightDataList")
        {
            var s = fiMessage.ToString();
            e.Sample = s.Length > SampleMax ? s[..SampleMax] + "\n<!-- truncated -->" : s;
        }
    }

    public object Snapshot(bool withSamples) => _e.OrderBy(kv => kv.Key).Select(kv => new
    {
        type = kv.Key, count = kv.Value.Count, first = kv.Value.First, last = kv.Value.Last,
        sample = withSamples ? kv.Value.Sample : null,
    }).ToArray();
}
