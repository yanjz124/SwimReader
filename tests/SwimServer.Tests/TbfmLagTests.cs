using System.Text.Json;

namespace SwimServer.Tests;

/// <summary>
/// The TBFM lag split (TbfmLag.cs): a message's age is cut at the SCDS SenderTimestamp into the
/// FAA-side hop and ours, per center. A swapped sign or a mixed-up pair here still produces
/// plausible seconds, so pin the arithmetic directly.
/// </summary>
public class TbfmLagTests
{
    private const string Ns = "urn:us:gov:dot:faa:atm:tfm:tbfmmeteringpublication:1.1.0";
    private static TbfmBridge NewBridge() => new("u", "p", "q", "h", "v");
    private static JsonElement Json(object o) => JsonSerializer.SerializeToElement(o);

    private static JsonElement Center(JsonElement snap, string ctr) =>
        snap.GetProperty("centers").EnumerateArray().Single(c => c.GetProperty("ctr").GetString() == ctr).GetProperty("lag");

    [Fact]
    public void SplitsAgeAtTheSenderTimestamp()
    {
        var b = NewBridge();
        var t0 = new DateTime(2026, 12, 18, 15, 0, 0, DateTimeKind.Utc);
        var sender = new DateTimeOffset(t0.AddSeconds(2)).ToUnixTimeMilliseconds();
        b.NoteLag("ZLC", t0, sender, t0.AddSeconds(5));
        b.SampleLag(t0.AddSeconds(10));

        var zlc = Center(Json(b.LagSnapshot()), "ZLC");
        Assert.Equal(5.0, zlc.GetProperty("totalSec").GetDouble());
        Assert.Equal(2.0, zlc.GetProperty("upstreamSec").GetDouble());
        Assert.Equal(3.0, zlc.GetProperty("deliverySec").GetDouble());
    }

    [Fact]
    public void FloorAndPeakAreAcrossWindowsAndCentersStaySeparate()
    {
        var b = NewBridge();
        var t0 = new DateTime(2026, 12, 18, 15, 0, 0, DateTimeKind.Utc);
        long S(int s) => new DateTimeOffset(t0.AddSeconds(s)).ToUnixTimeMilliseconds();
        // ZLC: delivery 12 s then 1 s. ZAU: upstream 8 s, delivery ~0.
        b.NoteLag("ZLC", t0, S(0), t0.AddSeconds(12));
        b.NoteLag("ZAU", t0, S(8), t0.AddSeconds(8));
        b.SampleLag(t0.AddSeconds(10));
        b.NoteLag("ZLC", t0, S(0), t0.AddSeconds(1));
        b.SampleLag(t0.AddSeconds(20));

        var snap = Json(b.LagSnapshot());
        var zlc = Center(snap, "ZLC");
        Assert.Equal(1.0, zlc.GetProperty("deliveryFloorSec").GetDouble());
        Assert.Equal(12.0, zlc.GetProperty("deliveryPeakSec").GetDouble());
        var zau = Center(snap, "ZAU");
        Assert.Equal(8.0, zau.GetProperty("upstreamSec").GetDouble());
        Assert.Equal(0.0, zau.GetProperty("deliverySec").GetDouble());
        Assert.Equal(2, snap.GetProperty("history").GetArrayLength());
    }

    [Fact]
    public void NoSenderTimestampStillGivesTotalButNoSplit()
    {
        var b = NewBridge();
        var t0 = new DateTime(2026, 12, 18, 15, 0, 0, DateTimeKind.Utc);
        b.NoteLag("ZOB", t0, 0, t0.AddSeconds(4));
        b.SampleLag(t0.AddSeconds(10));
        var zob = Center(Json(b.LagSnapshot()), "ZOB");
        Assert.Equal(4.0, zob.GetProperty("totalSec").GetDouble());
        Assert.Equal(JsonValueKind.Null, zob.GetProperty("upstreamSec").ValueKind);
    }

    [Fact]
    public void ProcessReadsEnvTimeAndTheCenter()
    {
        var b = NewBridge();
        var env = DateTime.UtcNow.AddSeconds(-3).ToString("yyyy-MM-ddTHH:mm:ss.fffZ");
        b.Process($"<env xmlns=\"{Ns}\" envSrce=\"TMA.ZSE.FAA.GOV\" envTime=\"{env}\">" +
                  $"<tma msgId=\"1\" msgTime=\"{env}\"><air airType=\"AMD\" aid=\"ASA1\" dap=\"SAN\" apt=\"SEA\" tmaId=\"S1\">" +
                  "<flt><aid>ASA1</aid></flt></air></tma></env>");
        b.SampleLag();
        var total = Center(Json(b.LagSnapshot()), "ZSE").GetProperty("totalSec").GetDouble();
        Assert.InRange(total, 2.5, 30.0);
    }

    [Fact]
    public void OldDocumentsAreCountedButLeftOutOfUpstream()
    {
        var b = NewBridge();
        var t0 = new DateTime(2026, 12, 22, 2, 0, 0, DateTimeKind.Utc);
        var sender = new DateTimeOffset(t0.AddSeconds(1)).ToUnixTimeMilliseconds();
        b.NoteLag("ZDC", t0, sender, t0.AddSeconds(3));
        b.NoteLag("ZDC", t0.AddMinutes(-48), sender, t0.AddSeconds(5));
        b.SampleLag(t0.AddSeconds(10));

        var zdc = Center(Json(b.LagSnapshot()), "ZDC");
        Assert.Equal(2, zdc.GetProperty("msgs").GetInt64());
        Assert.Equal(1, zdc.GetProperty("staleMsgs").GetInt64());
        Assert.Equal(1.0, zdc.GetProperty("upstreamSec").GetDouble());
        Assert.Equal(3.0, zdc.GetProperty("deliverySec").GetDouble());
    }

    [Fact]
    public void StallIsReportedForItsWindowOnly()
    {
        var b = NewBridge();
        var t0 = new DateTime(2026, 12, 18, 15, 0, 0, DateTimeKind.Utc);
        b.NoteLag("ZOB", t0, 0, t0.AddSeconds(1));
        b.NoteStall(40);
        b.NoteStall(2500);
        b.NoteStall(10);
        b.SampleLag(t0.AddSeconds(10));
        b.SampleLag(t0.AddSeconds(20));
        var h = Json(b.LagSnapshot()).GetProperty("history");
        Assert.Equal(2500, h[0].GetProperty("stallMaxMs").GetDouble());
        Assert.Equal(0, h[1].GetProperty("stallMaxMs").GetDouble());
    }
}
