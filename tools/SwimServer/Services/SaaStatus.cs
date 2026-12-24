using System.Collections.Concurrent;
using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Xml.Linq;

namespace SwimServer;

/// <summary>
/// Live status of special activity airspace (SAA), from the AIXM snapshots ERAM sends on the SFDPS
/// queue beside the sector assignments: a name, a status (seen live: ACTIVE) and an altitude range.
/// The messages carry no shape and no center; the center comes from the message headers and the
/// shape from the FAA's special use airspace layer, matched by name (<see cref="Key"/>).
///
/// <para>They come in bursts hours apart, not as a heartbeat, so a status stands until ERAM sends
/// another one, for at most <see cref="Keep"/>. An SAA with no message has an unknown status, which
/// is not the same as OFF.</para>
/// </summary>
sealed class SaaStatus
{
    public sealed record Entry(string Name, string? Facility, string? Status, string? LowFt, string? HighFt,
        string? ManualType, DateTime? From, DateTime? To, DateTime Since, DateTime Seen)
    {
        /// <summary>TI 6110.101's word for it: ON (active or hot), OFF (inactive or cold), or null when
        /// the feed's status is neither (it is then shown as sent).</summary>
        public string? State => Status?.ToUpperInvariant() switch
        {
            "ACTIVE" or "IN_USE" => "ON",
            "INACTIVE" => "OFF",
            _ => null,
        };
    }

    public static readonly TimeSpan Keep = TimeSpan.FromHours(24);
    private const string FileName = "saa-status.json";

    private readonly ConcurrentDictionary<string, Entry> _e = new(StringComparer.OrdinalIgnoreCase);
    private volatile bool _dirty;
    private string? _sample;
    public string? SampleXml => _sample;
    public long Messages;

    /// <summary>Takes the SAAs out of one AIXM message. False when it holds none.</summary>
    public bool Ingest(string xml, string? facility, DateTime now)
    {
        var list = Parse(xml, facility, now);
        if (list.Count == 0) return false;
        Interlocked.Increment(ref Messages);
        _sample = xml.Length > 100_000 ? xml[..100_000] : xml;
        foreach (var n in list)
            _e.AddOrUpdate(n.Facility + "|" + n.Name, n, (_, old) => old.Status == n.Status ? n with { Since = old.Since } : n);
        _dirty = true;
        return true;
    }

    internal static List<Entry> Parse(string xml, string? facility, DateTime now)
    {
        var list = new List<Entry>();
        XDocument doc;
        try { doc = XDocument.Parse(xml); }
        catch (System.Xml.XmlException) { return list; }
        foreach (var s in doc.Descendants().Where(e => e.Name.LocalName == "AirspaceTimeSlice"))
        {
            // A sector is a time slice too; only an SAA has an activation.
            if (Leaf(s, "designator") is not { } name
                || s.Descendants().FirstOrDefault(e => e.Name.LocalName == "AirspaceActivation") is not { } act) continue;
            var span = s.Descendants().FirstOrDefault(e => e.Name.LocalName == "TimePeriod");
            list.Add(new Entry(name.ToUpperInvariant(), facility, Leaf(act, "status"),
                Leaf(s, "lowerLimit") ?? Leaf(s, "saaManualLowAltitude"), Leaf(s, "upperLimit") ?? Leaf(s, "saaManualHighAltitude"),
                Leaf(s, "saaManualActiveType"), Time(span, "beginPosition"), Time(span, "endPosition"), now, now));
        }
        return list;
    }

    private static string? Leaf(XElement p, string name) =>
        p.Descendants().FirstOrDefault(e => e.Name.LocalName == name && !e.HasElements)?.Value.Trim() is { Length: > 0 } v ? v : null;
    private static DateTime? Time(XElement? p, string name) => p is not null && DateTime.TryParse(Leaf(p, name), CultureInfo.InvariantCulture,
        DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var t) ? t : null;

    public List<Entry> All(DateTime now) => _e.Values.Where(e => now - e.Seen < Keep && !(e.To < now))
        .OrderBy(e => e.Facility, StringComparer.Ordinal).ThenBy(e => e.Name, StringComparer.Ordinal).ToList();

    /// <summary>
    /// One spelling for an SAA's name in ERAM ("COUGAR L", "R2508") and in the FAA's layer
    /// ("COUGAR LOW MOA, KS", "R-2508"): the state and the word MOA dropped, L and H spelled out,
    /// punctuation removed.
    /// </summary>
    internal static string Key(string name)
    {
        var s = name.ToUpperInvariant();
        var comma = s.IndexOf(',');
        if (comma > 0) s = s[..comma];
        var words = Regex.Split(s, @"[^A-Z0-9]+").Where(w => w.Length > 0 && w is not ("MOA" or "AREA"))
            .Select(w => w switch { "L" or "LO" => "LOW", "H" or "HI" => "HIGH", _ => w });
        return string.Concat(words);
    }

    public void SaveIfDirty(string dir)
    {
        if (!_dirty) return;
        _dirty = false;
        try
        {
            Directory.CreateDirectory(dir);
            var path = Path.Combine(dir, FileName);
            File.WriteAllText(path + ".tmp", JsonSerializer.Serialize(_e.Values.ToList()));
            File.Move(path + ".tmp", path, overwrite: true);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            _dirty = true;
            Console.Error.WriteLine($"[AIRSPACE] SAA status save failed: {ex.Message}");
        }
    }

    public void Load(string dir, DateTime now)
    {
        try
        {
            var path = Path.Combine(dir, FileName);
            if (!File.Exists(path)) return;
            foreach (var e in JsonSerializer.Deserialize<List<Entry>>(File.ReadAllText(path)) ?? new())
                if (now - e.Seen < Keep) _e.TryAdd(e.Facility + "|" + e.Name, e);
        }
        catch (Exception ex) when (ex is IOException or JsonException) { Console.Error.WriteLine($"[AIRSPACE] SAA status load failed: {ex.Message}"); }
    }

    public void Purge(DateTime now)
    {
        foreach (var (k, e) in _e) if (now - e.Seen > Keep) _e.TryRemove(k, out _);
    }
}
