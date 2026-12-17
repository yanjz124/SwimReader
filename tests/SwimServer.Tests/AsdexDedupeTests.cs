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
        // ...but a track that has stopped reporting gives way.
        Assert.Equal("2", Assert.Single(AsdexBridge.Dedupe(new[] { T("1", "AAL1", ageSec: 30), T("2", "AAL1") }, p)).TrackId);
    }
}
