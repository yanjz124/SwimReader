using System.IO.Compression;
using System.Text;
using SwimServer;

namespace SwimServer.Tests;

/// <summary>
/// The heatmap reduces replay recordings to sampled points per track and colors each track by what
/// it was doing. Every rule here renders as a plausible picture when wrong (a wrong airport match
/// just paints arrivals gray), so a browser cannot check it.
/// </summary>
public class HeatmapTests : IDisposable
{
    private readonly string _dir = Path.Combine(Path.GetTempPath(), "heatmap-test-" + Guid.NewGuid().ToString("N"));
    public HeatmapTests() => Directory.CreateDirectory(_dir);
    public void Dispose() { try { Directory.Delete(_dir, true); } catch { } }

    private string WriteHour(params string[] lines)
    {
        var path = Path.Combine(_dir, "2026-12-03T14.jsonl.gz");
        using var fs = File.Create(path);
        using var gz = new GZipStream(fs, CompressionLevel.Fastest);
        var bytes = Encoding.UTF8.GetBytes(string.Join("\n", lines) + "\n");
        gz.Write(bytes);
        return path;
    }

    [Fact]
    public void StarsTrackIsSampledAndKeepsItsFlightPlan()
    {
        var f = WriteHour(
            """{"t":0,"k":"S","d":[{"trackNum":"12","lat":38.9,"lon":-77.0,"altFt":3000,"origin":"KIAD","dest":"KDCA","acType":"B738"}]}""",
            """{"t":2000,"k":"B","d":[{"trackNum":"12","lat":38.91,"lon":-77.0,"altFt":2900}]}""",   // inside the 5 s step: dropped
            """{"t":6000,"k":"B","d":[{"trackNum":"12","lat":38.92,"lon":-77.0,"altFt":2800}]}""",
            """{"t":7000,"k":"R","d":{"trackNum":"12"}}""",
            """{"t":8000,"k":"B","d":[{"trackNum":"12","lat":38.92""");   // truncated live line: ignored
        var tracks = HeatmapRoutes.Reduce(new[] { f }, "stars", 5);
        var t = Assert.Single(tracks);
        Assert.Equal(6, t.P.Count);                 // two points kept
        Assert.Equal(3892000, t.P[3]);
        Assert.Equal(28, t.P[5]);                    // hundreds of feet
        Assert.Equal("KDCA", t.D);
        Assert.Equal(1, HeatmapRoutes.Category(t, "DCA"));   // KDCA and DCA are the same airport
        Assert.Equal(2, HeatmapRoutes.Category(t, "IAD"));
        Assert.Equal(0, HeatmapRoutes.Category(t, null));
    }

    [Fact]
    public void RepeatedPositionIsOneDot()
    {
        var f = WriteHour(
            """{"t":0,"k":"S","d":[{"trackId":"7","lat":38.85,"lon":-77.04,"tgtType":"vehicle"}]}""",
            """{"t":60000,"k":"S","d":[{"trackId":"7","lat":38.85,"lon":-77.04,"tgtType":"vehicle"}]}""");
        var t = Assert.Single(HeatmapRoutes.Reduce(new[] { f }, "asdex", 3));
        Assert.Equal(3, t.P.Count);
        Assert.Equal(4, HeatmapRoutes.Category(t, "DCA"));   // vehicle wins
    }

    [Fact]
    public void EramSplitsByArtccAndFlagsHelicopters()
    {
        var f = WriteHour(
            """{"t":0,"k":"S","d":[{"gufi":"a","latitude":38.9,"longitude":-77.0,"reportedAltitude":1500,"reportingFacility":"ZDC","aircraftType":"EC35"},{"gufi":"b","latitude":40.6,"longitude":-73.8,"reportingFacility":"ZNY","origin":"KJFK"}]}""");
        var by = HeatmapRoutes.ReduceEram(new[] { f }, 12);
        Assert.Equal(3, HeatmapRoutes.Category(Assert.Single(by["ZDC"]), "DCA"));
        Assert.Equal(2, HeatmapRoutes.Category(Assert.Single(by["ZNY"]), "JFK"));
    }

    [Fact]
    public void LidStripsOnlyALeadingK() =>
        Assert.Equal(new[] { "DCA", "PANC", "DCA" }, new[] { "KDCA", "PANC", "dca" }.Select(HeatmapRoutes.Lid).ToArray());

    [Fact]
    public void FlattenThinsEvenlyAboveTheCap()
    {
        var t = new HeatmapRoutes.Trk();
        for (int i = 0; i < 10; i++) { t.P.Add(i); t.P.Add(i); t.P.Add(-1); }
        var (pts, counts) = HeatmapRoutes.Flatten(new List<HeatmapRoutes.Trk> { t }, null, 5);
        Assert.Equal(5 * 4, pts.Length);   // every second point
        Assert.Equal(1, counts[0]);
    }
}
