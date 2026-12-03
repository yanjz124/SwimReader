namespace SwimServer.Tests;

/// <summary>
/// Scratchpad capture in TaisBridge, which feeds the /scratchpads collector. Messages are shaped
/// like TAIS TATrackAndFlightPlan records; callsigns and values are made up.
/// </summary>
public class TaisScratchpadTests
{
    private static TaisBridge NewBridge() => new(new System.Text.Json.JsonSerializerOptions());

    private static string Fp(string acid, string? sp1, string? sp2) =>
        "<flightPlan>" +
        $"<acid>{acid}</acid><acType>B738</acType>" +
        (sp1 is null ? "" : $"<scratchPad1>{sp1}</scratchPad1>") +
        (sp2 is null ? "" : $"<scratchPad2>{sp2}</scratchPad2>") +
        "</flightPlan>";

    private static string Msg(string trackNum, string? flightPlan) =>
        "<TATrackAndFlightPlan><src>PCT</src><record><track>" +
        $"<trackNum>{trackNum}</trackNum><lat>38.9</lat><lon>-77.0</lon>" +
        "</track>" + (flightPlan ?? "") + "</record></TATrackAndFlightPlan>";

    private static void Send(TaisBridge b, string trackNum, string? flightPlan) =>
        b.ProcessMessage("TAIS/PCT", Msg(trackNum, flightPlan));

    private static TaisTrack Track(TaisBridge b, string trackNum) =>
        b.AllTracks().Single(x => x.track.TrackNum == trackNum).track;

    [Fact]
    public void ChangedScratchpadKeepsEveryValueInHistory()
    {
        var b = NewBridge();
        Send(b, "100", Fp("AAL1", "A1", null));
        Send(b, "100", Fp("AAL1", "B2", null));
        Send(b, "100", Fp("AAL1", "C3", "X"));

        var t = Track(b, "100");
        Assert.Equal("C3", t.Scratchpad1);
        Assert.Equal("X", t.Scratchpad2);
        Assert.Equal(new[] { "A1", "B2", "C3" }, t.ScratchpadHistory().Select(h => h.Sp1));
        Assert.Equal(new string?[] { null, null, "X" }, t.ScratchpadHistory().Select(h => h.Sp2));
    }

    [Fact]
    public void RepeatedSameValueIsNotAChange()
    {
        var b = NewBridge();
        Send(b, "100", Fp("AAL1", "A1", null));
        Send(b, "100", Fp("AAL1", "A1", null));
        Assert.Single(Track(b, "100").ScratchpadHistory());
    }

    [Fact]
    public void EmptyOrAbsentScratchpadInAFlightPlanClearsIt()
    {
        var b = NewBridge();
        Send(b, "100", Fp("AAL1", "A1", "Z9"));
        Send(b, "100", Fp("AAL1", "", null));        // sp1 empty element, sp2 absent

        var t = Track(b, "100");
        Assert.Null(t.Scratchpad1);
        Assert.Null(t.Scratchpad2);
        var last = t.ScratchpadHistory().Last();
        Assert.Null(last.Sp1);
        Assert.Null(last.Sp2);
    }

    [Fact]
    public void RecordWithoutFlightPlanLeavesScratchpadsAlone()
    {
        var b = NewBridge();
        Send(b, "100", Fp("AAL1", "A1", "Z9"));
        Send(b, "100", null);                          // position-only record

        var t = Track(b, "100");
        Assert.Equal("A1", t.Scratchpad1);
        Assert.Equal("Z9", t.Scratchpad2);
        Assert.Single(t.ScratchpadHistory());
    }

    [Fact]
    public void HandoffByteEncodingInScratchPad2KeepsThePreviousValue()
    {
        var b = NewBridge();
        Send(b, "100", Fp("AAL1", "A1", "Z9"));
        Send(b, "100", Fp("AAL1", "A1", "Á"));   // non-ASCII = handoff TCP bytes

        var t = Track(b, "100");
        Assert.Equal("Z9", t.Scratchpad2);
        Assert.Single(t.ScratchpadHistory());
    }

    [Fact]
    public void RecycledTrackNumberStartsAFreshHistory()
    {
        var b = NewBridge();
        Send(b, "100", Fp("AAL1", "A1", null));
        Send(b, "100", Fp("DAL2", "A1", null));        // same slot, different flight

        var t = Track(b, "100");
        Assert.Equal("DAL2", t.Callsign);
        var h = Assert.Single(t.ScratchpadHistory());
        Assert.Equal("A1", h.Sp1);
    }

    [Fact]
    public void RecycledTrackStillCountsTowardRules()
    {
        var b = NewBridge();
        Send(b, "100", Fp("AAL1", "A1", null));
        Send(b, "100", Fp("DAL2", "A1", null));

        var rule = System.Text.Json.JsonSerializer.SerializeToElement(b.GetScratchpadRules().Single());
        Assert.Equal(2, rule.GetProperty("count").GetInt64());
        Assert.Equal(2, rule.GetProperty("flights").GetInt32());
    }

    [Fact]
    public void PurgedTrackWithScratchpadIsRetained()
    {
        var b = NewBridge();
        Send(b, "100", Fp("AAL1", "A1", null));
        Send(b, "200", Fp("UAL3", null, null));        // never had a scratchpad
        foreach (var (_, t) in b.AllTracks()) t.LastSeen = DateTime.UtcNow.AddMinutes(-5);

        b.PurgeStaleTracks();

        Assert.Empty(b.AllTracks());
        var dropped = Assert.Single(b.RecentlyDropped());
        Assert.Equal("AAL1", dropped.track.Callsign);
        Assert.Equal("PCT", dropped.facility);
    }

    [Theory]
    [InlineData(null, "A1", null)]
    [InlineData("", "A1", null)]
    [InlineData("  ", "A1", null)]
    [InlineData("B2", "A1", "B2")]
    [InlineData(" B2 ", "A1", "B2")]
    [InlineData("Á", "A1", "A1")]
    public void MergeScratchpadRule(string? raw, string? previous, string? expected) =>
        Assert.Equal(expected, TaisBridge.MergeScratchpad(raw, previous));
}
