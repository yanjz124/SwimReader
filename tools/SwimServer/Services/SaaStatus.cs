using System.Collections.Concurrent;
using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Xml.Linq;

namespace SwimServer;

/// <summary>
/// Live status of special activity airspace (SAA), from the AIXM snapshots ERAM sends on the SFDPS
/// queue beside the sector assignments: a name, a status (seen live: ACTIVE, AVBL_FOR_ACTIVATION),
/// altitudes, and for some of them a schedule.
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
        string? ManualType, List<Slot>? Schedule, DateTime Since, DateTime Seen)
    {
        /// <summary>The scheduled periods that have not ended, first to start first.</summary>
        public List<Slot> Ahead(DateTime now) => (Schedule ?? new()).Where(s => s.To > now).OrderBy(s => s.From).ToList();

        /// <summary>TI 6110.101's word for it: ON (active or hot), OFF (inactive or cold), or null when
        /// the feed's status is neither (it is then shown as sent).</summary>
        public string? State => Status?.ToUpperInvariant() switch
        {
            "ACTIVE" or "IN_USE" => "ON",
            // Free to be activated, so not active now.
            "INACTIVE" or "AVBL_FOR_ACTIVATION" => "OFF",
            _ => null,
        };
    }

    /// <summary>One scheduled period. <c>Type</c> is the feed's S or D: static (from adaptation) or
    /// dynamic (an update), as the TSD marks them.</summary>
    public sealed record Slot(string? Type, DateTime From, DateTime To, string? LowFt, string? HighFt);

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
            // Volumes and schedule entries come in equal numbers and the same order (R2503B: seven of
            // each, the first to 5000 ft and the rest to 15000). With unequal numbers nothing pairs them.
            var vols = s.Descendants().Where(e => e.Name.LocalName == "AirspaceVolume").ToList();
            var ext = s.Descendants().Where(e => e.Name.LocalName == "SAAScheduleExtension").ToList();
            var slots = new List<Slot>();
            for (var i = 0; i < ext.Count; i++)
            {
                if (DayTime(Leaf(ext[i], "activationDateTime"), now) is not { } from
                    || DayTime(Leaf(ext[i], "deactivationDateTime"), from) is not { } to) continue;
                if (to < from) continue;
                var vol = vols.Count == ext.Count ? vols[i] : null;
                slots.Add(new Slot(Leaf(ext[i], "type")?.ToUpperInvariant(), from, to,
                    vol is null ? null : Leaf(vol, "lowerLimit"), vol is null ? null : Leaf(vol, "upperLimit")));
            }
            list.Add(new Entry(name.ToUpperInvariant(), facility, Leaf(act, "status"),
                Leaf(s, "saaManualLowAltitude") ?? Leaf(s, "lowerLimit"), Leaf(s, "saaManualHighAltitude") ?? Leaf(s, "upperLimit"),
                Leaf(s, "saaManualActiveType"), slots, now, now));
        }
        return list;
    }

    private static string? Leaf(XElement p, string name) =>
        p.Descendants().FirstOrDefault(e => e.Name.LocalName == name && !e.HasElements)?.Value.Trim() is { Length: > 0 } v ? v : null;
    /// <summary>"241945" (day, hour, minute, UTC): the date with that day nearest to a known time.</summary>
    internal static DateTime? DayTime(string? s, DateTime near)
    {
        if (s is not { Length: 6 } || !int.TryParse(s, NumberStyles.None, CultureInfo.InvariantCulture, out var n)) return null;
        int day = n / 10000, h = n / 100 % 100, m = n % 100;
        if (h > 24 || m > 59) return null;
        DateTime? best = null;
        var month = new DateTime(near.Year, near.Month, 1, 0, 0, 0, DateTimeKind.Utc);
        for (var k = -1; k <= 1; k++)
        {
            var first = month.AddMonths(k);
            if (day < 1 || day > DateTime.DaysInMonth(first.Year, first.Month)) continue;
            var t = first.AddDays(day - 1).AddHours(h).AddMinutes(m);
            if (best is null || (t - near).Duration() < (best.Value - near).Duration()) best = t;
        }
        return best;
    }

    public List<Entry> All(DateTime now) => _e.Values.Where(e => now - e.Seen < Keep)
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
