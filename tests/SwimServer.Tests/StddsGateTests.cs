using System.Xml.Linq;
using Xunit;

namespace SwimServer.Tests;

/// <summary>
/// The STDDS receivers parse outside any lock and apply each sub-service's update under that
/// sub-service's own gate. These pin the routing, the split of each bridge into a parse half and
/// an apply half, and the busy accounting for a feed with several gates.
/// </summary>
public class StddsGateTests
{
    [Theory]
    [InlineData("SMES/all/false/AT/KDFW/D10", AsdexBridge.GateSmes)]
    [InlineData("TAIS/PCT", AsdexBridge.GateTais)]
    [InlineData("tais/n90", AsdexBridge.GateTais)]
    [InlineData("TDES/TDLS/KORD", AsdexBridge.GateTdes)]
    [InlineData("APDS/RVR/KFLL", AsdexBridge.GateAux)]
    [InlineData("ISMC/status", AsdexBridge.GateAux)]
    [InlineData("", AsdexBridge.GateAux)]
    public void Topics_route_to_their_own_gate(string topic, int gate) =>
        Assert.Equal(gate, AsdexBridge.GateFor(topic));

    [Fact]
    public void Prepare_does_not_touch_state_until_the_action_runs()
    {
        var tais = new TaisBridge(new System.Text.Json.JsonSerializerOptions());
        var body = """
            <TATrackAndFlightPlan><src>PCT</src><record><track><trackNum>101</trackNum>
            <lat>38.9</lat><lon>-77.0</lon></track></record></TATrackAndFlightPlan>
            """;
        var apply = tais.Prepare("TAIS/PCT", body);
        Assert.NotNull(apply);
        Assert.Empty(tais.TracksByFacilityForTest("PCT"));
        apply!();
        Assert.Single(tais.TracksByFacilityForTest("PCT"));
    }

    [Fact]
    public void Prepare_ignores_other_topics_and_bad_xml()
    {
        var tais = new TaisBridge(new System.Text.Json.JsonSerializerOptions());
        Assert.Null(tais.Prepare("TDES/x", "<TATrackAndFlightPlan/>"));
        Assert.Null(tais.Prepare("TAIS/PCT", "<not-closed"));
        Assert.Null(tais.Prepare("TAIS/PCT", "<TAStatus/>"));
    }

    [Fact]
    public void Busy_for_a_multi_gate_feed_is_the_busiest_gate_not_the_sum()
    {
        var c = new FeedHealth.Counters { Flows = 3, GateNames = new[] { "A", "B", "C", "D" } };
        var start = DateTime.UtcNow;
        c.WindowStart = start;
        // 10 s window; each of four gates held 2 s: a sum would read 80% and "saturated".
        var twoSec = System.Diagnostics.Stopwatch.Frequency * 2;
        for (int g = 0; g < 4; g++) { c.GateBusy[g] = twoSec; c.BusyTicks += twoSec; }
        c.GateBusy[1] += twoSec; c.BusyTicks += twoSec;  // gate B: 4 s
        c.Gated = true;
        FeedHealth.SampleOne(c, start.AddSeconds(10));
        Assert.Equal(40.0, c.BusyPct, 1);
        Assert.Equal(20.0, c.GateBusyPct[0], 1);
        Assert.Equal(40.0, c.GateBusyPct[1], 1);
    }

    [Fact]
    public void Time_before_Waiting_is_prep_not_wait()
    {
        var c = new FeedHealth.Counters { Flows = 1 };
        using (var s = new FeedHealth.Scope(c))
        {
            Thread.Sleep(30);
            s.Waiting();
            s.Locked(2);
        }
        Assert.True(c.PrepTicks > 0);
        Assert.True(c.WaitTicks < c.PrepTicks);
        Assert.Equal(c.BusyTicks, c.GateBusy[2]);
    }
}
