using Xunit;

namespace SwimServer.Tests;

public class FlightRetentionTests
{
    private static readonly DateTime Now = new(2026, 12, 20, 23, 40, 0, DateTimeKind.Utc);

    private static FlightState Proposed(string pTime, DateTime lastSeen) => new()
    {
        Gufi = "g", Callsign = "JIA5530", Origin = "KPHL", Destination = "KILM", FlightStatus = "PROPOSED",
        CoordinationFix = "KPHL", CoordinationTime = pTime, LastSeen = lastSeen,
    };

    [Fact]
    public void A_delayed_proposed_plan_is_kept_until_three_hours_past_its_time()
    {
        Assert.True(FlightRetention.KeepProposed(Proposed("2026-12-20T21:50:00Z", Now.AddMinutes(-170)), Now));
        Assert.False(FlightRetention.KeepProposed(Proposed("2026-12-20T20:30:00Z", Now.AddMinutes(-200)), Now));
    }

    [Fact]
    public void Departed_positioned_or_long_silent_plans_are_not_kept()
    {
        var f = Proposed("2026-12-20T23:00:00Z", Now.AddMinutes(-90));
        Assert.True(FlightRetention.KeepProposed(f, Now));
        f.ActualDepartureTime = "2026-12-20T23:05:00Z";
        Assert.False(FlightRetention.KeepProposed(f, Now));

        var g = Proposed("2026-12-21T06:00:00Z", Now.AddHours(-9));
        Assert.False(FlightRetention.KeepProposed(g, Now));

        var h = Proposed("2026-12-20T23:00:00Z", Now.AddMinutes(-90));
        h.FlightStatus = "ACTIVE";
        Assert.False(FlightRetention.KeepProposed(h, Now));
    }

    [Fact]
    public void A_departure_strip_stays_listed_while_its_plan_is_kept()
    {
        var p = new DateTime(2026, 12, 20, 21, 50, 0, DateTimeKind.Utc);
        Assert.False(FdioStrips.InWindow(p.AddMinutes(-30), p, Now));
        Assert.True(FdioStrips.InWindow(p.AddMinutes(-30), p, Now, FdioStrips.DepKeepMin));
    }
}
