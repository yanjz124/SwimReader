using System.IO.Compression;
using System.Text;
using SwimServer;

namespace SwimServer.Tests;

/// <summary>
/// The POET Map's flown tracks (FlownTracks), read back from the ERAM replay recording. A wrong
/// rule here still draws a line, just the wrong one: a leg joined out of order zigzags, another
/// leg of the same callsign is drawn on top, a handoff splits the flight. None of that shows as
/// an error, so it is pinned here.
/// </summary>
public class FlownTracksTests : IDisposable
{
    private readonly string _dir = Path.Combine(Path.GetTempPath(), "flown-test-" + Guid.NewGuid().ToString("N"));
    public FlownTracksTests() => Directory.CreateDirectory(_dir);
    public void Dispose() { try { Directory.Delete(_dir, true); } catch { } }

    private string WriteHour(params string[] lines)
    {
        var path = Path.Combine(_dir, "2026-12-03T14.jsonl.gz");
        using var fs = File.Create(path);
        using var gz = new GZipStream(fs, CompressionLevel.Fastest);
        gz.Write(Encoding.UTF8.GetBytes(string.Join("\n", lines) + "\n"));
        return path;
    }

    [Fact]
    public void AFlightStaysWholeAcrossAHandoffAndIsSampledOnceAMinute()
    {
        // ZDC hands DAL45 to ZTL at t=120 s. The heatmap splits it by center; POET keeps it whole.
        var f = WriteHour(
            """{"t":0,"k":"S","d":[{"gufi":"G1","callsign":"DAL45","origin":"KJFK","destination":"KATL","latitude":38.0,"longitude":-77.0,"reportedAltitude":35000,"reportingFacility":"ZDC"}]}""",
            """{"t":30000,"k":"B","d":[{"gufi":"G1","latitude":37.9,"longitude":-77.1,"reportingFacility":"ZDC"}]}""",   // inside the minute: dropped
            """{"t":60000,"k":"B","d":[{"gufi":"G1","latitude":37.8,"longitude":-77.2,"reportingFacility":"ZDC"}]}""",
            """{"t":120000,"k":"B","d":[{"gufi":"G1","latitude":37.6,"longitude":-77.4,"reportingFacility":"ZTL"}]}""",
            """{"t":125000,"k":"B","d":[{"gufi":"G2","callsign":"N123","latitude":30.0,"longitude":-90.0,"reportingFacility":"ZHU"}]}""");
        var whole = new Dictionary<string, HeatmapRoutes.Trk>();
        var byArtcc = HeatmapRoutes.ReduceEram(new[] { f }, 12, whole);
        Assert.True(byArtcc.ContainsKey("ZDC") && byArtcc.ContainsKey("ZTL"));   // the heatmap still splits it

        var idx = FlownTracks.FromFlights(whole.Values);
        var seg = Assert.Single(idx["dal45"]);   // callsign lookup ignores case
        Assert.Equal(9, seg.P.Count);            // t=0, 60, 120 s
        Assert.Equal(350, seg.P[2]);
        Assert.Equal(0, seg.F);
        Assert.Equal(120000, seg.L);
        Assert.Equal("KATL", seg.D);
        Assert.True(idx.ContainsKey("N123"));
        // v2: point times and owners ride along (airspace searches, animation).
        Assert.Equal(new[] { 0, 60, 120 }, seg.T);
        Assert.Equal(120000, seg.TimeAt(2));
        Assert.Null(seg.OwnerAt(0));   // this sample carries no controllingFacility
    }

    [Fact]
    public void StitchJoinsPiecesInTimeOrderAndSkipsOtherLegs()
    {
        var t0 = new DateTime(2026, 12, 3, 14, 0, 0, DateTimeKind.Utc);
        long Ms(DateTime t) => new DateTimeOffset(t).ToUnixTimeMilliseconds();
        var later = new FlownTracks.Seg { O = "KJFK", D = "KATL", F = Ms(t0.AddMinutes(70)), L = Ms(t0.AddMinutes(90)), P = new() { 3, 3, 0, 4, 4, 0 } };
        var first = new FlownTracks.Seg { O = "KJFK", D = "KATL", F = Ms(t0.AddMinutes(10)), L = Ms(t0.AddMinutes(59)), P = new() { 1, 1, 0, 2, 2, 0, 3, 3, 0 } };
        var otherLeg = new FlownTracks.Seg { O = "KATL", D = "KJFK", F = Ms(t0.AddMinutes(20)), L = Ms(t0.AddMinutes(50)), P = new() { 9, 9, 0 } };
        var otherDay = new FlownTracks.Seg { O = "KJFK", D = "KATL", F = Ms(t0.AddDays(-1)), L = Ms(t0.AddDays(-1).AddHours(2)), P = new() { 8, 8, 0 } };
        var w = FlownTracks.Window(t0.AddMinutes(10), t0.AddMinutes(90))!.Value;
        var times = new List<long>();
        var p = FlownTracks.Stitch(new[] { later, otherLeg, first, otherDay }, "JFK", "ATL", w.from, w.to, times);
        // In time order, the shared point at the join kept once, the reverse leg and yesterday left out.
        Assert.Equal(new[] { 1, 1, 0, 2, 2, 0, 3, 3, 0, 4, 4, 0 }, p);
        // One time per point kept (v1 pieces spread their points evenly from F to L).
        Assert.Equal(4, times.Count);
        Assert.Equal(Ms(t0.AddMinutes(10)) / 1000, times[0]);
        Assert.Equal(Ms(t0.AddMinutes(90)) / 1000, times[3]);
    }

    [Fact]
    public void WindowPadsTwentyMinutesAndCopesWithAMissingTime()
    {
        var off = new DateTime(2026, 12, 3, 14, 0, 0, DateTimeKind.Utc);
        var w = FlownTracks.Window(off, off.AddHours(2))!.Value;
        Assert.Equal(off.AddMinutes(-20), w.from);
        Assert.Equal(off.AddHours(2).AddMinutes(20), w.to);
        Assert.Equal(off.AddHours(18).AddMinutes(20), FlownTracks.Window(off, null)!.Value.to);
        Assert.Null(FlownTracks.Window(null, null));
    }

    [Fact]
    public void IndexFilesRoundTripAndArePrunedWithTheRecording()
    {
        FlownTracks.SetDirectory(_dir);
        var h1 = new DateTime(2026, 12, 3, 13, 0, 0, DateTimeKind.Utc);
        var h2 = h1.AddHours(1);
        var idx = new Dictionary<string, List<FlownTracks.Seg>> { ["JBU1"] = new() { new FlownTracks.Seg { O = "KBOS", F = 5, L = 9, P = new() { 1, 2, 3 } } } };
        FlownTracks.Write(h1, idx);
        FlownTracks.Write(h2, idx);
        Assert.True(FlownTracks.Has(h1));
        var back = FlownTracks.Read(h2)!;
        Assert.Equal(new[] { 1, 2, 3 }, back["jbu1"][0].P);
        Assert.Equal("KBOS", back["JBU1"][0].O);
        Assert.Equal(new[] { h1, h2 }, FlownTracks.Hours().OrderBy(h => h));

        FlownTracks.PruneTo(null);   // no recording at all: nothing is deleted
        Assert.True(FlownTracks.Has(h1));
        FlownTracks.PruneTo(h2);     // the recording now starts at h2
        Assert.False(FlownTracks.Has(h1));
        Assert.True(FlownTracks.Has(h2));
    }
}
