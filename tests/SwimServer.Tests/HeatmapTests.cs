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
    public void RecycledTrackNumberStartsANewTrack()
    {
        // TAIS reissues a track number once its target is gone. Joined, the two aircraft draw a
        // straight line from where one left to where the next appeared.
        var f = WriteHour(
            """{"t":0,"k":"B","d":[{"trackNum":"40","lat":38.90,"lon":-77.00,"callsign":"AAL1"}]}""",
            """{"t":6000,"k":"B","d":[{"trackNum":"40","lat":38.91,"lon":-77.00,"callsign":"AAL1"}]}""",
            """{"t":12000,"k":"B","d":[{"trackNum":"40","lat":39.50,"lon":-76.00,"callsign":"UAL2"}]}""",   // new callsign
            """{"t":18000,"k":"B","d":[{"trackNum":"40","lat":39.51,"lon":-76.00}]}""",                     // untagged update: same track
            """{"t":300000,"k":"B","d":[{"trackNum":"40","lat":38.00,"lon":-78.00}]}""");                   // after a long silence
        var tracks = HeatmapRoutes.Reduce(new[] { f }, "stars", 5);
        Assert.Equal(3, tracks.Count);
        Assert.Equal(new[] { 6, 6, 3 }, tracks.Select(t => t.P.Count));
        Assert.Equal(new[] { "AAL1", "UAL2", null }, tracks.Select(t => t.C));
    }

    [Fact]
    public void AllAirportsMeansTheFieldsInsideTheFacility()
    {
        // A TRACON's overflights name fields far away; ALL must not count them as local.
        static AirportInfo A(string id, double lat, double lon, string artcc) =>
            new(id, "K" + id, id, "", "", lat, lon, null, null, artcc, "");
        var nasr = new NasrData();
        foreach (var a in new[] { A("DFW", 32.90, -97.04, "ZFW"), A("DAL", 32.85, -96.85, "ZFW"), A("ORD", 41.98, -87.90, "ZAU") })
            nasr.AirportInfo[a.Lid] = a;
        var tracks = new List<HeatmapRoutes.Trk>();
        for (int i = 0; i < 20; i++)
        {
            var t = new HeatmapRoutes.Trk { O = i % 2 == 0 ? "KDAL" : "KORD", D = "KDFW" };
            for (int k = 0; k < 10; k++) { t.P.Add((int)((32.6 + 0.04 * k) * 1e5)); t.P.Add((int)((-97.3 + 0.06 * k) * 1e5)); t.P.Add(50); }
            tracks.Add(t);
        }
        Assert.Equal(new[] { "DFW", "DAL" }, HeatmapRoutes.LocalAirports("stars", "D10", tracks, nasr));
        Assert.Equal(new[] { "ORD" }, HeatmapRoutes.LocalAirports("eram", "ZAU", tracks, nasr));
        Assert.Equal(new[] { "DFW" }, HeatmapRoutes.LocalAirports("asdex", "KDFW", tracks, nasr));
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
        var (pts, table, _) = HeatmapRoutes.Flatten(new List<HeatmapRoutes.Trk> { t }, 5);
        Assert.Equal(5 * HeatmapRoutes.Stride, pts.Length);   // every second point
        Assert.Single(table);
        Assert.Equal(0, pts[3]);           // the track index, not a precomputed color
        Assert.Equal(-1, pts[4]);          // no owner recorded
        Assert.Equal(-1, pts[5]);          // no speed recorded
    }

    [Fact]
    public void GroundSpeedIsKeptPerPointForEachSource()
    {
        var stars = WriteHour("""{"t":0,"k":"S","d":[{"trackNum":"1","lat":38.9,"lon":-77.0,"altFt":3000,"gs":210.4}]}""");
        var (sp, _, _) = HeatmapRoutes.Flatten(HeatmapRoutes.Reduce(new[] { stars }, "stars", 5), 100);
        Assert.Equal(210, sp[5]);
        var asdex = WriteHour("""{"t":0,"k":"S","d":[{"trackId":"7","lat":38.9,"lon":-77.0,"altFt":10,"spdKts":18}]}""");
        var (ap, _, _) = HeatmapRoutes.Flatten(HeatmapRoutes.Reduce(new[] { asdex }, "asdex", 3), 100);
        Assert.Equal(18, ap[5]);
        var eram = WriteHour("""{"t":0,"k":"S","d":[{"gufi":"a","latitude":38.9,"longitude":-77.0,"reportingFacility":"ZDC","reportedAltitude":35000,"groundSpeed":455}]}""");
        var (ep, _, _) = HeatmapRoutes.Flatten(HeatmapRoutes.ReduceEram(new[] { eram }, 12)["ZDC"], 100);
        Assert.Equal(455, ep[5]);
    }

    [Fact]
    public void TrackTableKeepsIdentityForFiltering()
    {
        var f = WriteHour(
            """{"t":0,"k":"S","d":[{"trackNum":"1","lat":38.9,"lon":-77.0,"callsign":"aal123","acType":"b738","origin":"KCLT","dest":"KDCA","wake":"D","rules":"ifr"},{"trackNum":"2","lat":38.8,"lon":-77.1,"callsign":"LADD","acType":"C172"},{"trackNum":"3","lat":38.7,"lon":-77.2,"acType":"EC35"}]}""");
        var tracks = HeatmapRoutes.Reduce(new[] { f }, "stars", 5).OrderBy(t => t.P[0]).ToList();
        var (_, table, _) = HeatmapRoutes.Flatten(tracks, 100);
        var heli = Assert.IsType<object?[]>(table[0]);
        Assert.Equal(2, heli[6]);                                    // helicopter flag
        var ladd = Assert.IsType<object?[]>(table[1]);
        Assert.Null(ladd[0]);                                        // the LADD label is not a callsign
        var aal = Assert.IsType<object?[]>(table[2]);
        Assert.Equal(new object?[] { "AAL123", "B738", "CLT", "DCA", "D", "IFR", 0 }, aal);
    }

    [Fact]
    public void OwnershipIsPerPointAndChangesAtTheHandoff()
    {
        var f = WriteHour(
            """{"t":0,"k":"S","d":[{"trackNum":"5","lat":38.9,"lon":-77.0,"owner":"1k"}]}""",
            """{"t":6000,"k":"B","d":[{"trackNum":"5","lat":38.95,"lon":-77.0,"owner":"1K"}]}""",
            """{"t":12000,"k":"B","d":[{"trackNum":"5","lat":39.0,"lon":-77.0,"owner":"2A"}]}""",
            """{"t":18000,"k":"B","d":[{"trackNum":"5","lat":39.05,"lon":-77.0}]}""");
        var tracks = HeatmapRoutes.Reduce(new[] { f }, "stars", 5);
        var (pts, _, owners) = HeatmapRoutes.Flatten(tracks, 100);
        Assert.Equal(new[] { "1K", "2A" }, owners);
        Assert.Equal(new[] { 0, 0, 1, -1 }, Enumerable.Range(0, 4).Select(i => pts[i * HeatmapRoutes.Stride + 4]));
    }

    [Fact]
    public void EramOwnerIsFacilityAndSector()
    {
        var f = WriteHour(
            """{"t":0,"k":"S","d":[{"gufi":"a","latitude":38.9,"longitude":-77.0,"reportingFacility":"ZDC","controllingFacility":"ZDC","controllingSector":"32"}]}""");
        var by = HeatmapRoutes.ReduceEram(new[] { f }, 12);
        var (pts, _, owners) = HeatmapRoutes.Flatten(by["ZDC"], 100);
        Assert.Equal("ZDC/32", Assert.Single(owners));
        Assert.Equal(0, pts[4]);
    }

    [Theory]
    [InlineData(4, 4, 11, true)]
    [InlineData(10, 4, 11, true)]
    [InlineData(11, 4, 11, false)]
    [InlineData(3, 4, 11, false)]
    [InlineData(23, 22, 3, true)]
    [InlineData(2, 22, 3, true)]
    [InlineData(12, 22, 3, false)]
    public void PreloadWindowIsHalfOpenAndWraps(int hour, int from, int to, bool expected)
        => Assert.Equal(expected, HeatmapRoutes.InWindow(hour, from, to));

    [Fact]
    public void PreloadWindowSpecFallsBackToUsNight()
    {
        Assert.Equal((4, 11), HeatmapRoutes.PreloadWindow(null));
        Assert.Equal((4, 11), HeatmapRoutes.PreloadWindow("junk"));
        Assert.Equal((22, 3), HeatmapRoutes.PreloadWindow("22-3"));
    }

    [Theory]
    [InlineData(100, 750, 1)]
    [InlineData(750, 750, 1)]
    [InlineData(751, 750, 2)]
    [InlineData(2250, 750, 3)]
    [InlineData(2251, 750, 4)]
    public void ThinFactorKeepsTheResponseUnderTheCap(long total, int max, int expected)
    {
        Assert.Equal(expected, HeatmapRoutes.ThinFactor(total, max));
        Assert.True(total / HeatmapRoutes.ThinFactor(total, max) <= max);
    }
}
