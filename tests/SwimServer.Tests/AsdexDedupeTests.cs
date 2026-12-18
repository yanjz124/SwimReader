using System.Collections.Concurrent;
using SwimServer;
using Xunit;

namespace SwimServer.Tests;

/// <summary>
/// The ASDE-X callsign dedupe hid every unknown target but one: ASDE-X labels them UNKN, so
/// they all shared a "callsign", and the newest of them was the only one sent each second.
/// </summary>
public class AsdexDedupeTests
{
    private static AsdexTrack T(string id, string? cs, string? tgt = "aircraft", int ageSec = 0) => new()
    {
        Airport = "KDFW", TrackId = id, Callsign = cs, TargetType = tgt,
        LastSeen = DateTime.UtcNow.AddSeconds(-ageSec),
    };

    [Fact]
    public void EveryUnknownTargetIsKept()
    {
        var p = new ConcurrentDictionary<string, string>();
        var got = AsdexBridge.Dedupe(new[] { T("1", "UNKN", "unknown"), T("2", "UNKN", "unknown"), T("3", "UNKN", "aircraft"), T("4", null) }, p);
        Assert.Equal(4, got.Count);
    }

    [Fact]
    public void VehiclesSharingALabelAreNotMerged()
    {
        var got = AsdexBridge.Dedupe(new[] { T("1", "OPS9", "vehicle"), T("2", "OPS9", "vehicle") }, new());
        Assert.Equal(2, got.Count);
    }

    [Fact]
    public void OneFlightOnTwoTracksIsShownOnce()
    {
        var got = AsdexBridge.Dedupe(new[] { T("1", "AAL1", ageSec: 3), T("2", "AAL1") }, new());
        Assert.Equal("2", Assert.Single(got).TrackId);
    }

    /// <summary>Two tracks of one flight reporting a moment apart must not trade places every
    /// batch: the scope keys on track id, so each swap draws as a target vanishing.</summary>
    [Fact]
    public void TheShownTrackHoldsWhileTheOtherIsOnlySlightlyFresher()
    {
        var p = new ConcurrentDictionary<string, string>();
        Assert.Equal("1", Assert.Single(AsdexBridge.Dedupe(new[] { T("1", "AAL1"), T("2", "AAL1", ageSec: 2) }, p)).TrackId);
        Assert.Equal("1", Assert.Single(AsdexBridge.Dedupe(new[] { T("1", "AAL1", ageSec: 1), T("2", "AAL1") }, p)).TrackId);
        // ...and keeps it after it stops reporting, drawn where the other track says it is.
        var t2 = T("2", "AAL1"); t2.Latitude = 41.5;
        var shown = Assert.Single(AsdexBridge.Dedupe(new[] { T("1", "AAL1", ageSec: 30), t2 }, p));
        Assert.Equal("1", shown.TrackId);
        Assert.Equal(41.5, shown.Latitude);
        Assert.True((DateTime.UtcNow - shown.LastSeen).TotalSeconds < 2);
        // Once the shown track is purged, the flight keeps that id at the live track's position.
        Assert.Equal("1", Assert.Single(AsdexBridge.Dedupe(new[] { t2 }, p)).TrackId);
    }

    [Theory]
    [InlineData("UNKN", null)]
    [InlineData("unkn", null)]
    [InlineData(" ", null)]
    [InlineData(null, null)]
    [InlineData("AAL1", "AAL1")]
    public void UnknIsNotACallsign(string? raw, string? want) => Assert.Equal(want, AsdexBridge.RealCallsign(raw));

    private static string At(string track, string cs, double lat, double lon) =>
        $"<asdexMsg><airport>KDFW</airport><positionReport full=\"true\"><track>{track}</track>" +
        $"<flightId><aircraftId>{cs}</aircraftId></flightId><flightInfo><tgtType>unknown</tgtType></flightInfo>" +
        $"<position><latitude>{lat}</latitude><longitude>{lon}</longitude><altitude>575</altitude></position></positionReport></asdexMsg>";

    /// <summary>Through the real ingest path: a second target labelled UNKN used to be read as
    /// an ADS-B copy of the first and delete it.</summary>
    [Fact]
    public void ASecondUnknTargetDoesNotDeleteTheFirst()
    {
        var b = new AsdexBridge("", "", "", "", "", new System.Text.Json.JsonSerializerOptions());
        b.ProcessSmesXml(At("100", "UNKN", 32.89, -97.04));
        b.ProcessSmesXml(At("200", "UNKN", 32.91, -97.05));
        var snap = System.Text.Json.JsonSerializer.SerializeToElement(b.GetSnapshot("KDFW"));
        Assert.Equal(2, snap.GetProperty("tracks").GetArrayLength());
    }

    private static AsdexBridge Bridge() => new("", "", "", "", "", new System.Text.Json.JsonSerializerOptions());

    private static string AtRaw(string track, double lat, double lon, string? cs = null, string? sq = null, string tgt = "aircraft") =>
        $"<asdexMsg><airport>KORD</airport><positionReport full=\"true\"><track>{track}</track>" +
        $"<flightId>{(cs is null ? "" : $"<aircraftId>{cs}</aircraftId>")}{(sq is null ? "" : $"<mode3ACode>{sq}</mode3ACode>")}</flightId>" +
        $"<flightInfo><tgtType>{tgt}</tgtType></flightInfo>" +
        $"<position><latitude>{lat}</latitude><longitude>{lon}</longitude></position></positionReport></asdexMsg>";

    private static string Ad(string track, double lat, double lon, string? cs = null, string? sq = null) =>
        $"<asdexMsg><airport>KORD</airport><adsbReport full=\"{(cs is null ? "false" : "true")}\"><report><basicReport><track>{track}</track>" +
        $"<position><lat>{lat}</lat><lon>{lon}</lon></position></basicReport>" +
        $"{(sq is null ? "" : $"<mode3ACode><code>{sq}</code></mode3ACode>")}</report>" +
        $"{(cs is null ? "" : $"<enhancedData><callsign>{cs}</callsign><aircraftType>B738</aircraftType></enhancedData>")}</adsbReport></asdexMsg>";

    private static List<(string id, string? cs)> Tracks(AsdexBridge b)
    {
        var snap = System.Text.Json.JsonSerializer.SerializeToElement(b.GetSnapshot("KORD"));
        return snap.GetProperty("tracks").EnumerateArray()
            .Select(t => (t.GetProperty("trackId").GetString()!, t.GetProperty("callsign").GetString()))
            .OrderBy(x => x.Item1).ToList();
    }

    /// <summary>AT and AD number tracks separately. An AD report merging into its AT track used
    /// to remove "its standalone copy" by bare number, deleting the unrelated AT track 500.</summary>
    [Fact]
    public void AnAdTrackNumberDoesNotDeleteTheAtTrackWithTheSameNumber()
    {
        var b = Bridge();
        b.ProcessSmesXml(AtRaw("500", 41.97, -87.90));                    // a parked, untagged target
        b.ProcessSmesXml(AtRaw("700", 41.98, -87.91, cs: "UAL1"));
        b.ProcessSmesXml(Ad("500", 41.98, -87.91, cs: "UAL1"));            // UAL1's ADS-B track is AD 500
        Assert.Equal(new[] { "500", "700" }, Tracks(b).Select(t => t.id));
    }

    /// <summary>A tug at a parked aircraft's nose: two untagged AT tracks a few meters apart.
    /// Each must keep its own reports; the nearby merge sent both into one id.</summary>
    [Fact]
    public void TwoAtTracksSideBySideKeepTheirOwnReports()
    {
        var b = Bridge();
        b.ProcessSmesXml(AtRaw("10", 41.97000, -87.90000));
        b.ProcessSmesXml(AtRaw("11", 41.97005, -87.90005, tgt: "vehicle"));
        b.ProcessSmesXml(AtRaw("10", 41.97001, -87.90001));
        Assert.Equal(new[] { "10", "11" }, Tracks(b).Select(t => t.id));
    }

    /// <summary>Partial AD reports carry no callsign. Once AD 900 is linked to AT 42 they keep
    /// landing there, instead of re-creating a bare standalone target after each full report.</summary>
    [Fact]
    public void PartialAdReportsStayOnTheLinkedAtTrack()
    {
        var b = Bridge();
        b.ProcessSmesXml(AtRaw("42", 41.97, -87.90, cs: "UAL2620"));
        b.ProcessSmesXml(Ad("900", 41.97, -87.90, cs: "UAL2620"));
        b.ProcessSmesXml(Ad("900", 41.97001, -87.90001));
        b.ProcessSmesXml(Ad("900", 41.97002, -87.90002));
        Assert.Equal(new[] { ("42", (string?)"UAL2620") }, Tracks(b));
    }

    /// <summary>An ADS-B track seen before its AT track is folded in once the AT track appears.</summary>
    [Fact]
    public void AStandaloneAdTrackIsFoldedIntoItsAtTrack()
    {
        var b = Bridge();
        b.ProcessSmesXml(Ad("900", 41.97, -87.90, cs: "UAL3"));
        Assert.Equal(new[] { ("AD:900", (string?)"UAL3") }, Tracks(b));
        b.ProcessSmesXml(AtRaw("42", 41.97001, -87.90001, cs: "UAL3"));
        b.ProcessSmesXml(Ad("900", 41.97002, -87.90002));
        // One target, still under the id it was first shown with.
        Assert.Equal(new[] { ("AD:900", (string?)"UAL3") }, Tracks(b));
    }

    /// <summary>Five AT tracks of one aircraft reporting in turn (RPA4409 at KDCA): the shown id
    /// never changes, whichever of them reported last.</summary>
    [Fact]
    public void SplitTracksReportingInTurnKeepOneShownId()
    {
        var p = new ConcurrentDictionary<string, string>();
        var ids = new List<string>();
        for (int round = 0; round < 10; round++)
        {
            var g = Enumerable.Range(0, 5).Select(i => T((3600 + i).ToString(), "RPA4409", "unknown_aircraft",
                ageSec: (i - round % 5 + 5) % 5 * 3)).ToArray();
            ids.Add(Assert.Single(AsdexBridge.Dedupe(g, p)).TrackId);
        }
        Assert.Single(ids.Distinct());
    }

    /// <summary>A second track of a flight that appears later (fresher, since it just reported)
    /// must not take the face from the track already on the scope.</summary>
    [Fact]
    public void ANewDuplicateDoesNotTakeTheFaceFromTheShownTrack()
    {
        var p = new ConcurrentDictionary<string, string>();
        Assert.Equal("1847", Assert.Single(AsdexBridge.Dedupe(new[] { T("1847", "UAL1307", ageSec: 3) }, p)).TrackId);
        Assert.Equal("1847", Assert.Single(AsdexBridge.Dedupe(new[] { T("1847", "UAL1307", ageSec: 4), T("2901", "UAL1307") }, p)).TrackId);
    }

    /// <summary>A callsign that has left the airport is forgotten, so the memory stays bounded.</summary>
    [Fact]
    public void AGoneCallsignIsForgotten()
    {
        var p = new ConcurrentDictionary<string, string>();
        AsdexBridge.Dedupe(new[] { T("1", "AAL1"), T("2", "AAL2") }, p);
        AsdexBridge.Dedupe(new[] { T("2", "AAL2") }, p);
        Assert.Equal(new[] { "KDFW|AAL2" }, p.Keys.ToArray());
    }

    /// <summary>ASDE-X starts a new track number for an aircraft it already tracks. When the old
    /// one is purged, the flight keeps the id it was shown under, at the new track's position;
    /// switching ids drew as the target vanishing and a new one appearing.</summary>
    [Fact]
    public void TheShownIdOutlivesItsTrack()
    {
        var p = new ConcurrentDictionary<string, string>();
        AsdexBridge.Dedupe(new[] { T("883", "EDV5017") }, p);
        AsdexBridge.Dedupe(new[] { T("883", "EDV5017", ageSec: 20), T("1228", "EDV5017") }, p);
        var b = T("1228", "EDV5017"); b.Latitude = 42.2;
        var shown = Assert.Single(AsdexBridge.Dedupe(new[] { b }, p));
        Assert.Equal("883", shown.TrackId);
        Assert.Equal(42.2, shown.Latitude);
        Assert.Equal("883", Assert.Single(AsdexBridge.Dedupe(new[] { b }, p)).TrackId);
    }

    /// <summary>...unless ASDE-X has reused that number for another target.</summary>
    [Fact]
    public void AReusedTrackNumberEndsTheAlias()
    {
        var p = new ConcurrentDictionary<string, string>();
        AsdexBridge.Dedupe(new[] { T("883", "EDV5017") }, p);
        var got = AsdexBridge.Dedupe(new[] { T("1228", "EDV5017"), T("883", null, "vehicle") }, p);
        Assert.Equal(new[] { "1228", "883" }, got.Select(t => t.TrackId).OrderBy(x => x).ToArray());
    }
}
