using Xunit;

namespace SwimServer.Tests;

public class DroppedStatusTests
{
    static readonly DateTime T0 = new(2026, 12, 17, 18, 0, 0, DateTimeKind.Utc);

    [Fact]
    public void Dropped_is_kept_while_no_newer_fixes_arrive()
    {
        var f = new FlightState { FlightStatus = "ACTIVE" };
        DroppedStatus.OnStatus(f, "DROPPED", T0);
        Assert.Equal("DROPPED", f.FlightStatus);
        Assert.False(DroppedStatus.OnPosition(f, T0.AddSeconds(-3)));   // older fix, late delivery
        Assert.False(DroppedStatus.OnPosition(f, T0));
        Assert.Equal("DROPPED", f.FlightStatus);
    }

    [Fact]
    public void Two_fixes_after_the_drop_restore_active_and_mark_it_inferred()
    {
        var f = new FlightState { FlightStatus = "ACTIVE" };
        DroppedStatus.OnStatus(f, "DROPPED", T0);
        Assert.False(DroppedStatus.OnPosition(f, T0.AddSeconds(12)));
        Assert.Equal("DROPPED", f.FlightStatus);
        Assert.True(DroppedStatus.OnPosition(f, T0.AddSeconds(24)));
        Assert.Equal("ACTIVE", f.FlightStatus);
        Assert.True(f.StatusInferred);
    }

    [Fact]
    public void A_repeated_dropped_does_not_restart_the_clock_and_sfdps_status_clears_the_inference()
    {
        var f = new FlightState();
        DroppedStatus.OnStatus(f, "DROPPED", T0);
        DroppedStatus.OnStatus(f, "DROPPED", T0.AddSeconds(30));
        Assert.Equal(T0, f.DroppedAt);
        DroppedStatus.OnPosition(f, T0.AddSeconds(10));
        DroppedStatus.OnPosition(f, T0.AddSeconds(20));
        Assert.True(f.StatusInferred);
        DroppedStatus.OnStatus(f, "COMPLETED", T0.AddSeconds(60));
        Assert.False(f.StatusInferred);
        Assert.Null(f.DroppedAt);
        Assert.False(DroppedStatus.OnPosition(f, T0.AddSeconds(70)));
        Assert.Equal("COMPLETED", f.FlightStatus);
    }

    [Fact]
    public void A_position_with_no_fix_time_is_not_evidence()
    {
        var f = new FlightState();
        DroppedStatus.OnStatus(f, "DROPPED", T0);
        Assert.False(DroppedStatus.OnPosition(f, null));
        Assert.False(DroppedStatus.OnPosition(f, null));
        Assert.Equal("DROPPED", f.FlightStatus);
    }
}
