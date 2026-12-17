using Xunit;

namespace SwimServer.Tests;

public class DroppedStatusTests
{
    static readonly DateTime T0 = new(2026, 12, 17, 18, 0, 0, DateTimeKind.Utc);

    [Fact]
    public void One_centers_dropped_does_not_override_another_centers_active()
    {
        var f = new FlightState();
        DroppedStatus.OnStatus(f, "ACTIVE", "ZOB", T0);
        DroppedStatus.OnStatus(f, "DROPPED", "ZID", T0.AddSeconds(5));
        Assert.Equal("ACTIVE", f.FlightStatus);
        Assert.True(f.StatusInferred);
        DroppedStatus.OnStatus(f, "ACTIVE", "ZOB", T0.AddSeconds(12));
        Assert.False(f.StatusInferred);
    }

    [Fact]
    public void Dropped_applies_when_no_other_center_is_active()
    {
        var f = new FlightState();
        DroppedStatus.OnStatus(f, "ACTIVE", "ZOB", T0);
        DroppedStatus.OnStatus(f, "DROPPED", "ZOB", T0.AddSeconds(5));   // the same center
        Assert.Equal("DROPPED", f.FlightStatus);
        DroppedStatus.OnStatus(f, "ACTIVE", "ZNY", T0.AddSeconds(6));
        DroppedStatus.OnStatus(f, "DROPPED", "ZID", T0.AddSeconds(6 + 61)); // ZNY's ACTIVE too old
        Assert.Equal("DROPPED", f.FlightStatus);
        Assert.False(f.StatusInferred);
    }

    [Fact]
    public void Terminal_statuses_are_taken_as_sent()
    {
        var f = new FlightState();
        DroppedStatus.OnStatus(f, "ACTIVE", "ZOB", T0);
        DroppedStatus.OnStatus(f, "COMPLETED", "ZNY", T0.AddSeconds(5));
        Assert.Equal("COMPLETED", f.FlightStatus);
        Assert.False(f.StatusInferred);
    }

    [Fact]
    public void A_message_with_no_center_is_its_own_source()
    {
        var f = new FlightState();
        DroppedStatus.OnStatus(f, "ACTIVE", "", T0);
        DroppedStatus.OnStatus(f, "DROPPED", null, T0.AddSeconds(1));
        Assert.Equal("DROPPED", f.FlightStatus);
    }
}
