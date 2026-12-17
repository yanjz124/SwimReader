using Xunit;

namespace SwimServer.Tests;

public class FlightGroupsTests
{
    static readonly DateTime Now = new(2026, 12, 17, 18, 0, 0, DateTimeKind.Utc);

    static FlightState F(string gufi, string cs, string fac, string? origin = "KTEB", string? dep = "2026-12-17T17:42:00Z",
        double? lat = null, double? lon = null, int posAgeSec = 5, string status = "ACTIVE", string? ctl = null) => new()
        {
            Gufi = gufi, Callsign = cs, ReportingFacility = fac, ControllingFacility = ctl, Origin = origin,
            ActualDepartureTime = dep, FlightStatus = status, Latitude = lat, Longitude = lon,
            LastPositionTime = lat is null ? default : Now.AddSeconds(-posAgeSec),
        };

    [Fact]
    public void Two_center_copies_of_one_flight_are_one_flight_with_one_primary()
    {
        var ny = F("b", "JSX5120", "ZNY", lat: 40.5, lon: -74.2, ctl: "ZNY");
        var dc = F("a", "JSX5120", "ZDC", lat: 40.505, lon: -74.2, ctl: "ZNY");
        var r = FlightGroups.Build(new[] { ny, dc }, Now);
        Assert.Equal(r[ny].Key, r[dc].Key);
        Assert.True(r[ny].Primary);            // the copy of the center controlling it
        Assert.False(r[dc].Primary);
        Assert.Equal(2, r[ny].Copies.Length);
        Assert.Equal("AIRBORNE", r[ny].Lifecycle);
    }

    [Fact]
    public void Same_origin_and_departure_join_even_without_positions_and_K_is_ignored()
    {
        var a = F("a", "N158BM", "ZNY", origin: "D74", dep: "2026-12-17T18:02:00Z");
        var b = F("b", "N158BM", "ZDC", origin: "KD74", dep: "2026-12-17T18:03:30Z");
        var r = FlightGroups.Build(new[] { a, b }, Now);
        Assert.Equal(r[a].Key, r[b].Key);
    }

    [Fact]
    public void The_next_leg_is_a_different_flight()
    {
        var now = F("a", "RPA4733", "ZNY", origin: "KLGA", lat: 40, lon: -74);
        var next = F("b", "RPA4733", "ZDC", origin: "KDCA", dep: null, status: "PROPOSED");
        var r = FlightGroups.Build(new[] { now, next }, Now);
        Assert.NotEqual(r[now].Key, r[next].Key);
        Assert.Equal("AIRBORNE", r[now].Lifecycle);
        Assert.Equal("PROPOSED", r[next].Lifecycle);
    }

    [Fact]
    public void Same_callsign_far_apart_with_different_departures_stays_separate()
    {
        var a = F("a", "N90K", "ZOA", dep: "2026-12-17T16:00:00Z", lat: 38, lon: -122);
        var b = F("b", "N90K", "ZSE", dep: "2026-12-17T17:30:00Z", lat: 46, lon: -120);
        var r = FlightGroups.Build(new[] { a, b }, Now);
        Assert.NotEqual(r[a].Key, r[b].Key);
    }

    [Theory]
    [InlineData("COMPLETED", 300, "LANDED")]
    [InlineData("DROPPED", 5, "AIRBORNE")]      // SFDPS says DROPPED, radar still tracking it
    [InlineData("DROPPED", 300, "ENDED")]
    [InlineData("ACTIVE", 300, "NO_RADAR")]
    [InlineData("CANCELLED", 300, "CANCELLED")]
    public void Lifecycle_reads_status_and_radar_together(string status, int posAge, string expected)
    {
        var f = F("a", "DAL459", "ZMP", status: status, lat: 46.8, lon: -101.3, posAgeSec: posAge);
        Assert.Equal(expected, FlightGroups.Lifecycle(new[] { f }, Now));
    }

    [Fact]
    public void A_filed_plan_with_no_position_is_proposed()
    {
        var f = F("a", "SWA1", "ZHU", dep: null, status: "PROPOSED");
        Assert.Equal("PROPOSED", FlightGroups.Lifecycle(new[] { f }, Now));
    }

    [Fact]
    public void Lifecycle_is_the_flights_not_the_copys()
    {
        // The losing center's copy has gone quiet as DROPPED; the gaining center tracks it.
        var old = F("a", "AAL580", "ZID", status: "DROPPED", lat: 36, lon: -86, posAgeSec: 400);
        var cur = F("b", "AAL580", "ZTL", lat: 36.01, lon: -86, posAgeSec: 3, ctl: "ZTL");
        var r = FlightGroups.Build(new[] { old, cur }, Now);
        Assert.Equal("AIRBORNE", r[old].Lifecycle);
        Assert.True(r[cur].Primary);
    }
}

public class FlightGroupsEndingTests
{
    static readonly DateTime Now = new(2026, 12, 17, 18, 0, 0, DateTimeKind.Utc);

    static (double, double, double?)? Apt(string id) => id switch
    {
        "KCOS" => (38.8058, -104.7008, 6187),
        "KMSP" => (44.8848, -93.2223, 841),
        _ => null,
    };

    static FlightState Stopped(string dest, double lat, double lon, double alt, string status = "DROPPED") => new()
    {
        Gufi = "a", Callsign = "SWA2045", Destination = dest, FlightStatus = status,
        Latitude = lat, Longitude = lon, ReportedAltitude = alt, LastPositionTime = Now.AddMinutes(-5),
    };

    [Fact]
    public void Last_seen_low_over_the_destination_field_is_arrived_even_at_a_high_field()
    {
        // 6,100 ft MSL three miles from Colorado Springs (field 6,187 ft) is on the ground there.
        Assert.Equal("ARRIVED", FlightGroups.Lifecycle(new[] { Stopped("KCOS", 38.85, -104.70, 6100) }, Now, Apt));
        Assert.Equal("ARRIVED", FlightGroups.Lifecycle(new[] { Stopped("KMSP", 44.9, -93.25, 1100, "ACTIVE") }, Now, Apt));
    }

    [Fact]
    public void High_or_far_from_the_destination_is_not_arrived()
    {
        Assert.Equal("ENDED", FlightGroups.Lifecycle(new[] { Stopped("KCOS", 38.85, -104.70, 12000) }, Now, Apt));
        Assert.Equal("NO_RADAR", FlightGroups.Lifecycle(new[] { Stopped("KMSP", 40.0, -93.25, 1100, "ACTIVE") }, Now, Apt));
    }

    [Fact]
    public void A_foreign_destination_is_left()
    {
        Assert.Equal("LEFT", FlightGroups.Lifecycle(new[] { Stopped("MMUN", 24, -86, 30000) }, Now, Apt));
    }

    [Fact]
    public void Without_nasr_the_old_states_stand()
    {
        Assert.Equal("ENDED", FlightGroups.Lifecycle(new[] { Stopped("MMUN", 24, -86, 30000) }, Now));
    }
}
