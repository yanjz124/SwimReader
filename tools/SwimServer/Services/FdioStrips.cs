using System.Collections.Concurrent;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace SwimServer;

/// <summary>
/// Flight progress strips as an FDIO printer would print them (<c>/fdio</c>). Block contents
/// follow FAA JO 7110.65 2-3-2 (en route, FAA Form 7230-19) and 2-3-4 (terminal departures and
/// arrivals, Forms 7230-7.x); the printing conventions follow the ERAM strip in TI 6110.100
/// Fig 1-20.
///
/// <para><b>When a strip prints is site adaptation</b> (ERAM's DSPI, ISPI and ESPI intervals)
/// and is not published, so the lead times here are defaults the page lets the user change.
/// Real ERAM also posts a strip at every adapted fix in a sector; SWIM carries no fix posting
/// adaptation, so an en route strip is posted at the first TFMS route fix the flight is
/// predicted to cross inside the sector.</para>
/// </summary>
internal static class FdioStrips
{
    /// <summary>Default minutes before the proposed departure time a departure strip prints.</summary>
    public const int DepLeadMin = 30;
    /// <summary>Default minutes before the coordination fix time an arrival strip prints.</summary>
    public const int ArrLeadMin = 30;
    /// <summary>Default minutes before the posted fix time an en route strip prints.</summary>
    public const int EnrLeadMin = 30;
    public const int MaxLeadMin = 120;
    /// <summary>How long after its event time a strip is still returned (late departures, slow arrivals).</summary>
    public const int KeepMin = 60;
    /// <summary>How far past "due" upcoming strips are returned, so SR can print them early.</summary>
    public const int UpcomingMin = 180;

    /// <summary>One printed strip. Field names say which block they fill; see the page for the layout.</summary>
    public sealed record Strip
    {
        public string Key { get; init; } = "";
        /// <summary>dep / arr / ovf (terminal, ovf = overflight), enr / edep (en route, edep = a departure from this center).</summary>
        public string Kind { get; init; } = "";
        public string Acid { get; init; } = "";
        public int Rev { get; init; }
        /// <summary>The amendment signature <see cref="Rev"/> is counted from. Not sent; the revision
        /// is counted once per strip actually returned (<see cref="Counted"/>), not per flight copy.</summary>
        [System.Text.Json.Serialization.JsonIgnore] public string Sig { get; init; } = "";
        public string? Cid { get; init; }
        public string Type { get; init; } = "";
        public int? Tas { get; init; }
        public int? Gs { get; init; }
        public string? Beacon { get; init; }
        public string ReqAlt { get; init; } = "";
        public string Alt { get; init; } = "";
        public string Route { get; init; } = "";
        public string? Remarks { get; init; }
        public string? Orig { get; init; }
        public string? Dest { get; init; }
        /// <summary>The airports as filed (ICAO, <c>KBOS</c>), which vStrips-style strips print.</summary>
        public string? OrigIcao { get; init; }
        public string? DestIcao { get; init; }
        public string? PTime { get; init; }
        public string? PrevFix { get; init; }
        public string? PrevTime { get; init; }
        public string? Fix { get; init; }
        /// <summary>En route block 30: the next center the flight enters after this one (7110.65 Fig 2-3-2 shows ZNY there).</summary>
        public string? NextCtr { get; init; }
        /// <summary>Overflight: the route fixes through the terminal area (TBL 2-3-5 block 9).</summary>
        public string? Through { get; init; }
        public string? FixTime { get; init; }
        public string? NextFix { get; init; }
        public string? NextTime { get; init; }
        public string? Arrow { get; init; }
        public string? Sector { get; init; }
        public string? Edct { get; init; }
        public bool Vfr { get; init; }
        public DateTime PrintAt { get; init; }
        public DateTime? EventAt { get; init; }
        public bool Due { get; init; }
    }

    public sealed record Fix(string Name, DateTime? At);

    private static readonly Regex EteSuffix = new(@"/\d{4}$", RegexOptions.Compiled);

    /// <summary>
    /// A NAS route as a strip prints it: the dotted ERAM form split into space separated
    /// elements (FAA JO 7110.65 Fig 2-3-2 and TI 6110.100 Fig 1-20 both print spaces), the
    /// <c>./.</c> marker kept, and the destination's elapsed-time suffix (<c>KBOS/2221</c>)
    /// dropped. The origin is dropped when the strip prints it in a block of its own.
    /// </summary>
    public static string PrintRoute(string? nasRoute, string? origin, bool keepOrigin)
    {
        var s = (nasRoute ?? "").Trim().ToUpperInvariant();
        if (s.Length == 0) return "";
        s = s.Replace("./.", ".\u0001.");
        var toks = new List<string>();
        foreach (var raw in s.Split(new[] { '.', ' ' }, StringSplitOptions.RemoveEmptyEntries))
        {
            var t = raw == "\u0001" ? "./." : raw;
            if (toks.Count > 0 && toks[^1] == t) continue;
            toks.Add(t);
        }
        if (toks.Count > 0) toks[^1] = EteSuffix.Replace(toks[^1], "");
        if (!keepOrigin && toks.Count > 1 && origin is { Length: > 0 } && SameAirport(toks[0], origin))
            toks.RemoveAt(0);
        return string.Join(' ', toks.Where(t => t.Length > 0));
    }

    /// <summary>
    /// Terminal strip type block: the consolidated wake turbulence (CWT) category, the type and
    /// the equipment suffix, <c>F/A320/L</c>, <c>H/E55P/L</c>, as real FDIO terminal strips print
    /// it (owner's photo, ledger S13/D22). The category is FAA JO 7360.1 Appendix A's, via
    /// <see cref="SwimReader.Server.AdsbFi.RecatLookup"/>; a type it does not list prints with no
    /// category rather than a guessed one.
    /// </summary>
    public static string TermType(string? type, string? equip)
    {
        var t = (type ?? "").Trim().ToUpperInvariant();
        if (t.Length == 0) return "";
        var cat = SwimReader.Server.AdsbFi.RecatLookup.GetCategory(t);
        var e = (equip ?? "").Trim().ToUpperInvariant();
        return (cat is null ? "" : cat + "/") + t + (e.Length > 0 ? "/" + e : "");
    }

    /// <summary>Altitude in hundreds of feet, three digits (<c>330</c>, <c>050</c>), as strips print it.</summary>
    public static string Hundreds(double? ft) =>
        ft is double f && f > 0 ? ((int)Math.Round(f / 100.0)).ToString("000", CultureInfo.InvariantCulture) : "";

    public static string? Hhmm(DateTime? t) => t?.ToString("HHmm", CultureInfo.InvariantCulture);

    /// <summary>When a strip for an event at <paramref name="at"/> prints, given a lead in minutes.</summary>
    public static DateTime PrintAt(DateTime at, int leadMin) => at.AddMinutes(-Math.Clamp(leadMin, 0, MaxLeadMin));

    /// <summary>Whether a strip belongs in the response: printed already (or about to be) and its event not long past.</summary>
    public static bool InWindow(DateTime printAt, DateTime eventAt, DateTime now, int keepMin = KeepMin) =>
        printAt <= now.AddMinutes(UpcomingMin) && eventAt >= now.AddMinutes(-keepMin);

    /// <summary>
    /// How long past its proposed time a departure still on the ground keeps its strip listed:
    /// as long as SwimServer keeps the proposed plan (<see cref="FlightRetention.ProposedKeepHours"/>),
    /// so a delayed flight's strip still gets its beacon code written in.
    /// </summary>
    public const int DepKeepMin = FlightRetention.ProposedKeepHours * 60;

    /// <summary>TFMS route fixes with absolute times (seconds from the traversal's ETD).</summary>
    public static List<Fix> RouteFixes(IEnumerable<TfmsRouteFix>? fixes, DateTime? @base)
    {
        var outp = new List<Fix>();
        if (fixes is null) return outp;
        foreach (var f in fixes.OrderBy(f => f.SequenceNumber))
        {
            var name = (f.Name ?? "").Trim().ToUpperInvariant();
            if (name.Length == 0) continue;
            if (outp.Count > 0 && outp[^1].Name == name) continue;
            DateTime? at = f.ElapsedTime is int s && @base is DateTime b ? b.AddSeconds(s) : null;
            outp.Add(new Fix(name, at));
        }
        return outp;
    }

    /// <summary>
    /// The fix an en route strip is posted at for a sector span: the first timed route fix
    /// inside the span, else the last one before the flight enters (the sector's entry is
    /// between fixes). Previous and next are the timed fixes either side.
    /// </summary>
    public static (Fix? Prev, Fix? Posted, Fix? Next) PostedFix(IReadOnlyList<Fix> fixes, DateTime @in, DateTime @out)
    {
        var timed = fixes.Where(f => f.At is not null).ToList();
        if (timed.Count == 0) return (null, null, null);
        var i = timed.FindIndex(f => f.At >= @in && f.At <= @out);
        if (i < 0) i = timed.FindLastIndex(f => f.At < @in);
        if (i < 0) return (null, null, null);
        return (i > 0 ? timed[i - 1] : null, timed[i], i + 1 < timed.Count ? timed[i + 1] : null);
    }

    /// <summary>
    /// Coordination fix and previous fix for a terminal arrival strip. TFMS's arrival fix when it
    /// has one (with its time, or the time TFMS predicts at that fix), else the destination at
    /// ETA, which FAA JO 7110.65 TBL 2-3-3 block 8 allows ("coordination fix or destination
    /// airport"). The previous fix is the route fix before it.
    /// </summary>
    public static (Fix? Prev, Fix Coord) ArrivalCoord(IReadOnlyList<Fix> fixes, string? arrFix, DateTime? arrFixTime,
        string dest, DateTime? eta)
    {
        var name = (arrFix ?? "").Trim().ToUpperInvariant();
        if (name.Length > 0)
        {
            var i = -1;
            for (var k = fixes.Count - 1; k >= 0; k--) if (fixes[k].Name == name) { i = k; break; }
            var at = arrFixTime ?? (i >= 0 ? fixes[i].At : null);
            return (i > 0 ? fixes[i - 1] : null, new Fix(name, at));
        }
        var d = Lid(dest);
        Fix? prev = null;
        for (var k = fixes.Count - 1; k >= 0; k--)
            if (!SameAirport(fixes[k].Name, dest)) { prev = fixes[k]; break; }
        return (prev, new Fix(d, eta));
    }

    /// <summary>
    /// The part of a route that passes through a terminal area, for an overflight strip (FAA JO
    /// 7110.65 TBL 2-3-5): the coordination fix is the first timed route fix inside the area
    /// (block 6, its time is block 8), the previous fix is the one before it, and the route
    /// through the area is every fix from the coordination fix to the first one after it leaves.
    /// Null when no timed fix is inside.
    /// </summary>
    public static (Fix? Prev, Fix Coord, List<string> Through)? Overflight(IReadOnlyList<Fix> fixes, Func<string, bool> inside)
    {
        var i = -1;
        for (var k = 0; k < fixes.Count; k++)
            if (fixes[k].At is not null && inside(fixes[k].Name)) { i = k; break; }
        if (i < 0) return null;
        var through = new List<string> { fixes[i].Name };
        for (var k = i + 1; k < fixes.Count; k++)
        {
            through.Add(fixes[k].Name);
            if (!inside(fixes[k].Name)) break;
        }
        return (i > 0 ? fixes[i - 1] : null, fixes[i], through);
    }

    /// <summary>
    /// The center a flight enters after <paramref name="fac"/>, from TFMS's center crossings in
    /// order (K-prefixed ids are trimmed). Null when this center is the last, or is not on the list.
    /// </summary>
    public static string? NextCenter(IEnumerable<(string Name, int? Elapsed)>? centers, string fac)
    {
        if (centers is null) return null;
        static string Norm(string c) { c = (c ?? "").Trim().ToUpperInvariant(); return c.Length == 4 && c[0] == 'K' ? c[1..] : c; }
        var list = centers.Select((c, i) => (N: Norm(c.Name), E: c.Elapsed ?? int.MaxValue, I: i))
            .Where(c => c.N.Length > 0).OrderBy(c => c.E).ThenBy(c => c.I).Select(c => c.N).ToList();
        var i = list.FindIndex(c => c == fac.ToUpperInvariant());
        if (i < 0) return null;
        for (var k = i + 1; k < list.Count; k++) if (list[k] != list[i]) return list[k];
        return null;
    }

    // ── Revision numbers ────────────────────────────────────────────────────────────────────
    // A strip reprints with the next revision number (block 2) when its flight plan is amended.
    // Kept per flight over the fields an amendment changes; estimated times are left out, since
    // they drift on every TFMS update and are not amendments.

    private static readonly ConcurrentDictionary<string, (string Sig, int Rev, DateTime Seen)> _revs = new();
    private static DateTime _lastPurge = DateTime.MinValue;

    /// <summary>
    /// The strip with its revision counted. Call once per strip returned, after copies of one
    /// flight are reduced to one: counting every copy made two SFDPS copies with different plans
    /// (seen live: IBE03LR at ORD, one copy with no type) bump the revision by two on every poll.
    /// </summary>
    public static Strip Counted(Strip s, DateTime now) => s with { Rev = Revision(s.Key, s.Sig, now) };

    public static int Revision(string key, string sig, DateTime now)
    {
        var r = _revs.AddOrUpdate(key, _ => (sig, 1, now),
            (_, old) => old.Sig == sig ? (old.Sig, old.Rev, now)
                : BeaconFilledIn(old.Sig, sig) ? (sig, old.Rev, now)
                : (sig, Math.Min(old.Rev + 1, 99), now));
        if (now - _lastPurge > TimeSpan.FromMinutes(10))
        {
            _lastPurge = now;
            foreach (var (k, v) in _revs)
                if (now - v.Seen > TimeSpan.FromHours(12)) _revs.TryRemove(k, out _);
        }
        return r.Rev;
    }

    /// <summary>
    /// True when the only change is a beacon code arriving on a strip that had none. That is not
    /// an amendment: the real FDIO prints with the code already assigned, and ours is blank only
    /// because SFDPS publishes the code late. The page writes it into the printed strip instead.
    /// </summary>
    public static bool BeaconFilledIn(string oldSig, string newSig)
    {
        var a = oldSig.Split('|');
        var b = newSig.Split('|');
        if (a.Length != b.Length || a.Length < 2 || a[1].Length != 0 || b[1].Length == 0) return false;
        for (var i = 0; i < a.Length; i++)
            if (i != 1 && a[i] != b[i]) return false;
        return true;
    }

    /// <summary>The fields whose change makes a new revision.</summary>
    /// <summary>Remarks as printed: SFDPS separates remark items with "|" (seen as "|ADSB"); the strip
    /// prints them as words, so each "|" becomes a space and runs of spaces collapse.</summary>
    public static string? CleanRemarks(string? r)
    {
        if (string.IsNullOrWhiteSpace(r)) return r;
        var t = string.Join(' ', r.Replace('|', ' ').Split(' ', StringSplitOptions.RemoveEmptyEntries));
        return t.Length == 0 ? null : t;
    }

    public static string Signature(string type, string? beacon, int? tas, string reqAlt, string alt, string route, string? remarks) =>
        string.Join('|', type, beacon ?? "", tas?.ToString(CultureInfo.InvariantCulture) ?? "", reqAlt, alt, route, remarks ?? "");

    /// <summary>A short stable id for a strip that does not carry the callsign (LADD).</summary>
    public static string KeyOf(params string?[] parts)
    {
        var bytes = SHA256.HashData(Encoding.UTF8.GetBytes(string.Join('|', parts.Select(p => (p ?? "").ToUpperInvariant()))));
        return Convert.ToHexString(bytes, 0, 8).ToLowerInvariant();
    }

    /// <summary>One TDLS message as <see cref="PdcBeacon"/> reads it.</summary>
    public sealed record TdlsMsg(string Type, DateTime Time, string? Beacon, string? Body, string? Dest, DateTime? Takeoff);

    /// <summary>How far back a PDC may be to give a departure strip its code.</summary>
    public const int PdcMaxAgeMin = 6 * 60;

    /// <summary>How far a PDC may be from the flight's proposed time and still be this leg's.
    /// ERAM clears ~30 min before P-time; a flight delayed at the gate is kept to P+3h
    /// (<see cref="FlightRetention.ProposedKeepHours"/>), so a re-clearance can come that late.</summary>
    public const int PdcBeforePMin = 3 * 60, PdcAfterPMin = 3 * 60;

    private static readonly Regex PdcHead = new(@"^\s*\d{3}\s+(\S+)\s+([0-7]{4})\b", RegexOptions.Compiled);
    private static readonly Regex PdcDest = new(@"^\s*\d{3}\s+\S+\s+[0-7]{4}\s+([A-Z0-9]{3,4})\b", RegexOptions.Compiled);

    /// <summary>
    /// The beacon code a departure was given in its TDLS clearance (PDC/DCL), for a flight SFDPS
    /// has no code for yet. Measured 2026-12-20 over 11,367 departures: ERAM assigns the code
    /// about 30 min before the proposed time (the PDC carries it, same code 98.5% of the time)
    /// but SFDPS publishes it only once the flight departs.
    /// The clearance must be this leg's (owner, 2026-12-21: never an inbound or another leg under
    /// the same callsign): the messages are this callsign's at the flight's own departure airport;
    /// the clearance's destination (its element, else the fourth token of the body) must be known
    /// and equal the flight's; it must be issued within <see cref="PdcBeforePMin"/> before to
    /// <see cref="PdcAfterPMin"/> after the flight's proposed time (same day and leg), or within
    /// <see cref="PdcMaxAgeMin"/> of now when no proposed time is known; and no later takeoff may
    /// have used it up. The code is the message's beaconCode, else the third token of the body.
    /// </summary>
    public static string? PdcBeacon(IEnumerable<TdlsMsg> msgs, string callsign, string? dest, DateTime now,
        DateTime? pTime = null)
    {
        if (string.IsNullOrEmpty(dest)) return null;
        var list = msgs.ToList();
        var takeoffs = list.Where(m => m.Type == "DEPART")
            .Select(m => m.Takeoff).OfType<DateTime>().ToList();
        foreach (var m in list.Where(m => m.Type == "CPDLC").OrderByDescending(m => m.Time))
        {
            if (m.Time > now.AddMinutes(10)) continue;
            if (pTime is DateTime p)
            {
                if (m.Time < p.AddMinutes(-PdcBeforePMin) || m.Time > p.AddMinutes(PdcAfterPMin)) continue;
            }
            else if (m.Time < now.AddMinutes(-PdcMaxAgeMin)) continue;
            var mDest = !string.IsNullOrWhiteSpace(m.Dest) ? m.Dest
                : m.Body is null ? null : PdcDest.Match(m.Body) is { Success: true } d ? d.Groups[1].Value : null;
            if (string.IsNullOrEmpty(mDest) || !SameAirport(mDest, dest)) continue;
            if (takeoffs.Any(t => t > m.Time && t <= now)) continue;
            var code = m.Beacon?.Trim();
            if (code is null || !Regex.IsMatch(code, "^[0-7]{4}$"))
            {
                var h = m.Body is null ? null : PdcHead.Match(m.Body);
                code = h is { Success: true } && string.Equals(h.Groups[1].Value, callsign, StringComparison.OrdinalIgnoreCase)
                    ? h.Groups[2].Value : null;
            }
            if (code is not null) return code;
        }
        return null;
    }

    /// <summary>How old an ASDE-X report may be to give a strip its code.</summary>
    public const int SurfaceMaxAgeSec = 60;

    /// <summary>One ASDE-X track as <see cref="SurfaceBeacon"/> reads it: the code, when it was
    /// seen, and what ADS-B says the track is (SFDPS GUFI, departure and destination airports).</summary>
    public sealed record SurfaceTrack(string? Squawk, DateTime Seen, string? SfdpsGufi = null,
        string? Dep = null, string? Dest = null);

    /// <summary>
    /// The code a departure's transponder is reporting on the airport surface (ASDE-X), for a
    /// flight with no code from SFDPS or a PDC. Measured 2026-12-20 at ATL, ORD, DFW, CLT and DEN:
    /// every tagged departure still taxiing reported a squawk while SFDPS had none, and it matched
    /// the PDC 27 of 29 times. Non-discrete codes (1200, the block codes ending 00, emergency
    /// codes) are not taken: those are not an assignment.
    /// The track must be this leg (owner, 2026-12-21): its SFDPS GUFI is one of the flight's, or
    /// its ADS-B departure and destination airports are the flight's. A track that says neither
    /// is not used, so an arrival taxiing in under the same callsign can never give its code.
    /// </summary>
    public static string? SurfaceBeacon(IEnumerable<SurfaceTrack> tracks, DateTime now, string? origin, string? dest,
        params string?[] gufis)
    {
        foreach (var t in tracks.OrderByDescending(t => t.Seen))
        {
            if ((now - t.Seen).TotalSeconds > SurfaceMaxAgeSec) continue;
            var byGufi = !string.IsNullOrEmpty(t.SfdpsGufi)
                && gufis.Any(g => string.Equals(g, t.SfdpsGufi, StringComparison.OrdinalIgnoreCase));
            var byLeg = !string.IsNullOrEmpty(t.Dep) && !string.IsNullOrEmpty(t.Dest)
                && SameAirport(t.Dep, origin) && SameAirport(t.Dest, dest);
            if (!byGufi && !byLeg) continue;
            var code = t.Squawk?.Trim();
            if (code is null || !Regex.IsMatch(code, "^[0-7]{4}$")) continue;
            if (code.EndsWith("00") || code is "1200" or "7500" or "7600" or "7700" or "7777" or "1255" or "1277") continue;
            return code;
        }
        return null;
    }

    public static string Lid(string? a)
    {
        var u = (a ?? "").Trim().ToUpperInvariant();
        return u.Length == 4 && u[0] == 'K' ? u[1..] : u;
    }

    public static bool SameAirport(string? a, string? b) =>
        !string.IsNullOrEmpty(a) && !string.IsNullOrEmpty(b) && Lid(a) == Lid(b);
}
