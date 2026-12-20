using SwimReader.Core.Events;
using SwimReader.Core.Models;
using SwimReader.Server.AdsbFi;

namespace SwimReader.Core.Tests;

/// <summary>
/// Pins the time alignment behind the ADS-B enrichment gate.
///
/// Every candidate (an ADS-B sweep held for a whole refresh interval, SFDPS behind its radar fix,
/// a neighbouring facility's track kept two minutes) is seconds to a minute old when it is
/// matched, and the position-only gate is 1.5 NM. Comparing raw positions both missed real
/// matches and named a non-ADS-B target after whichever aircraft had been at that spot a minute
/// earlier. Nothing errors either way, so only a test can see it.
/// </summary>
public class EnrichmentGateTests
{
    private static readonly DateTime T0 = new(2026, 12, 18, 20, 0, 0, DateTimeKind.Utc);

    private static TrackPositionEvent Track(double lat, double lon, int? alt, DateTime at) => new()
    {
        Timestamp = at,
        Source = "TAIS",
        Position = new GeoPosition(lat, lon),
        TrackNumber = "1234",
        Squawk = "1200",
        AltitudeFeet = alt,
        Facility = "TST",
    };

    private static AdsbFiAircraft Ac(string cs, double lat, double lon, int alt, DateTime? at,
        double? gs = null, double? trk = null, int? rate = null)
    {
        return new AdsbFiAircraft
        {
            Hex = cs,
            Flight = cs,
            Lat = lat,
            Lon = lon,
            AltitudeOverrideFeet = alt,
            PositionTime = at,
            GroundSpeed = gs,
            Track = trk,
            BaroRate = rate,
        };
    }

    [Fact]
    public void A_moving_candidate_is_matched_where_it_is_now_not_where_it_was()
    {
        // 150 kt due north, position 40 s old: it is 1.67 NM north of where the sweep put it,
        // which is exactly where the TRACON track is. Raw distance is outside 1.5 NM.
        var ac = Ac("N1", 38.0, -77.0, 3000, T0.AddSeconds(-40), gs: 150, trk: 0);
        var track = Track(38.0 + 1.667 / 60, -77.0, 3000, T0);

        var hits = EnrichmentGate.Within([ac], track, 1.5, 500, out _);

        Assert.Single(hits);
    }

    [Fact]
    public void A_stale_position_does_not_name_whatever_is_there_now()
    {
        // The ADS-B aircraft was at this spot 40 s ago and has since flown 1.7 NM away at 150 kt.
        // The TRACON target sitting on its old position is a different airplane.
        var ac = Ac("N1", 38.0, -77.0, 3000, T0.AddSeconds(-40), gs: 150, trk: 90);
        var track = Track(38.0, -77.0, 3000, T0);

        Assert.Empty(EnrichmentGate.Within([ac], track, 1.5, 500, out _));
    }

    [Fact]
    public void A_candidate_too_old_to_project_is_not_a_candidate()
    {
        var ac = Ac("N1", 38.0, -77.0, 3000, T0.AddSeconds(-(EnrichmentGate.MaxAgeSec + 5)), gs: 0, trk: 0);
        var track = Track(38.0, -77.0, 3000, T0);

        Assert.Empty(EnrichmentGate.Within([ac], track, 1.5, 500, out var unplaceable));
        Assert.Equal(1, unplaceable);
    }

    [Fact]
    public void A_candidate_of_unknown_age_is_not_a_candidate()
    {
        var ac = Ac("N1", 38.0, -77.0, 3000, at: null, gs: 0, trk: 0);
        Assert.Empty(EnrichmentGate.Within([ac], Track(38.0, -77.0, 3000, T0), 1.5, 500, out _));
    }

    [Fact]
    public void Without_velocity_only_a_recent_position_is_usable()
    {
        var track = Track(38.0, -77.0, 3000, T0);
        var recent = Ac("N1", 38.0, -77.0, 3000, T0.AddSeconds(-5));
        var old = Ac("N2", 38.0, -77.0, 3000, T0.AddSeconds(-30));

        var hits = EnrichmentGate.Within([recent, old], track, 1.5, 500, out _);

        Assert.Equal(new[] { "N1" }, hits.Select(h => h.Flight));
    }

    [Fact]
    public void Altitude_is_projected_along_the_vertical_rate()
    {
        // Climbing 1,200 fpm, 30 s old: 600 ft higher now, outside a 500 ft gate on the raw value.
        var ac = Ac("N1", 38.0, -77.0, 3000, T0.AddSeconds(-30), gs: 0, trk: 0, rate: 1200);
        var track = Track(38.0, -77.0, 3600, T0);

        Assert.Single(EnrichmentGate.Within([ac], track, 1.5, 500, out _));
    }

    [Fact]
    public void The_track_fix_time_is_preferred_over_its_receipt_time()
    {
        var ac = Ac("N1", 38.0, -77.0, 3000, T0, gs: 150, trk: 0);
        var track = new TrackPositionEvent
        {
            Timestamp = T0.AddSeconds(40),  // received late
            FixTime = T0,                   // but true at T0, where the candidate was
            Source = "TAIS",
            Position = new GeoPosition(38.0, -77.0),
            AltitudeFeet = 3000,
            Facility = "TST",
        };

        Assert.Single(EnrichmentGate.Within([ac], track, 1.5, 500, out _));
    }

    [Fact]
    public void Same_facility_tracks_are_still_excluded()
    {
        var ac = Ac("N1", 38.0, -77.0, 3000, T0);
        ac.SyntheticFacility = "TST";
        Assert.Empty(EnrichmentGate.Within([ac], Track(38.0, -77.0, 3000, T0), 1.5, 500, out _));
    }

    [Fact]
    public void Response_clock_minus_seen_pos_is_the_position_time()
    {
        var received = T0.AddSeconds(2);
        var ac = new AdsbFiAircraft { Hex = "A1", Lat = 38, Lon = -77, SeenPos = 7.5 };
        var nowMs = (T0 - DateTime.UnixEpoch).TotalMilliseconds;

        MultiAdsbClient.StampPositionTimes([ac], nowMs, received);

        Assert.Equal(T0.AddSeconds(-7.5), ac.PositionTime);
    }

    [Fact]
    public void An_implausible_response_clock_falls_back_to_receipt_time()
    {
        var ac = new AdsbFiAircraft { Hex = "A1", Lat = 38, Lon = -77, SeenPos = 3 };

        MultiAdsbClient.StampPositionTimes([ac], now: 12345, receivedUtc: T0);

        Assert.Equal(T0.AddSeconds(-3), ac.PositionTime);
    }

    [Fact]
    public void A_spent_daily_quota_backs_off_until_its_reset()
    {
        // adsb.lol's real answer on the Pi: 500 requests per day, reset in 10,817 s.
        var r = new HttpResponseMessage(System.Net.HttpStatusCode.TooManyRequests);
        r.Headers.TryAddWithoutValidation("x-ratelimit-limit", "500;w=86400");
        r.Headers.TryAddWithoutValidation("x-ratelimit-reset", "10817");

        Assert.Equal(TimeSpan.FromSeconds(10817), MultiAdsbClient.RateLimitBackoff(r));
    }

    [Fact]
    public void Retry_after_wins_and_a_bare_429_waits_five_minutes()
    {
        var r = new HttpResponseMessage(System.Net.HttpStatusCode.TooManyRequests);
        r.Headers.RetryAfter = new System.Net.Http.Headers.RetryConditionHeaderValue(TimeSpan.FromSeconds(42));
        Assert.Equal(TimeSpan.FromSeconds(42), MultiAdsbClient.RateLimitBackoff(r));

        var bare = new HttpResponseMessage(System.Net.HttpStatusCode.TooManyRequests);
        Assert.Equal(TimeSpan.FromMinutes(5), MultiAdsbClient.RateLimitBackoff(bare));
    }
}
