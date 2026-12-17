using Xunit;

namespace SwimServer.Tests;

public class DroppedStatusTests
{
    static readonly DateTime T0 = new(2026, 12, 17, 18, 0, 0, DateTimeKind.Utc);

    static FlightState Dropped()
    {
        var f = new FlightState { LastPositionTime = T0 };
        DroppedStatus.OnStatus(f, "DROPPED", T0);
        return f;
    }

    [Fact]
    public void Raw_status_is_kept_as_sent()
    {
        var f = Dropped();
        f.LastPositionTime = T0.AddSeconds(60);
        Assert.Equal("DROPPED", f.FlightStatus);
        Assert.Equal("ACTIVE", DroppedStatus.Display(f, T0.AddSeconds(65)));
    }

    [Fact]
    public void Repeated_dropped_messages_do_not_restart_the_clock()
    {
        var f = Dropped();
        DroppedStatus.OnStatus(f, "DROPPED", T0.AddSeconds(12));
        DroppedStatus.OnStatus(f, "DROPPED", T0.AddSeconds(24));
        f.LastPositionTime = T0.AddSeconds(36);
        Assert.True(DroppedStatus.StillTracked(f, T0.AddSeconds(37)));
    }

    [Fact]
    public void A_drop_with_no_positions_after_it_stays_dropped()
    {
        var f = Dropped();
        f.LastPositionTime = T0.AddSeconds(12);              // one more report, then silence
        Assert.Equal("DROPPED", DroppedStatus.Display(f, T0.AddSeconds(13)));
        f.LastPositionTime = T0.AddSeconds(60);              // tracked, then the radar stops
        Assert.Equal("ACTIVE", DroppedStatus.Display(f, T0.AddSeconds(61)));
        Assert.Equal("DROPPED", DroppedStatus.Display(f, T0.AddSeconds(120)));
    }

    [Fact]
    public void Any_other_status_clears_the_drop()
    {
        var f = Dropped();
        DroppedStatus.OnStatus(f, "COMPLETED", T0.AddSeconds(40));
        f.LastPositionTime = T0.AddSeconds(80);
        Assert.Null(f.DroppedAt);
        Assert.Equal("COMPLETED", DroppedStatus.Display(f, T0.AddSeconds(81)));
        DroppedStatus.OnStatus(f, "DROPPED", T0.AddSeconds(90));
        Assert.Equal(T0.AddSeconds(90), f.DroppedAt);
    }
}
