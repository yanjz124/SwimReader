using SwimReader.Core.Models;

namespace SwimReader.Core.Events;

/// <summary>
/// Track position update from TAIS AIG200 or SMES data.
/// Maps to DGScope TrackUpdate (UpdateType 0).
/// </summary>
public sealed class TrackPositionEvent : ISwimEvent
{
    public required DateTime Timestamp { get; init; }

    /// <summary>
    /// When the sensor actually measured this position (TAIS &lt;mrtTime&gt;), as opposed to
    /// <see cref="Timestamp"/>, which is when we received the message. Null when the feed did
    /// not carry one. With several Solace flows bound to one queue, messages can arrive out of
    /// order, and only this time can tell an older position from a newer one.
    /// </summary>
    public DateTime? FixTime { get; init; }
    public required string Source { get; init; }

    // Track identification
    public string? TrackNumber { get; init; }
    public int? ModeSCode { get; init; }
    public string? Squawk { get; init; }
    public string? Callsign { get; init; }

    // Position
    public required GeoPosition Position { get; init; }
    public int? AltitudeFeet { get; init; }
    public AltitudeType AltitudeType { get; init; } = AltitudeType.Unknown;

    // Kinematics
    public int? GroundSpeedKnots { get; init; }
    public int? GroundTrackDegrees { get; init; }
    public int? VerticalRateFpm { get; init; }

    // Status
    public bool? IsOnGround { get; init; }
    public bool? Ident { get; init; }
    public bool IsFrozen { get; init; }
    public bool IsPseudo { get; init; }

    // TAIS <adsb> flag (1/0). Read here as "ADS-B contributes to this track"; the TAIS spec is
    // not in the repo, so that meaning is unverified. Drives the STARS ADS-B indicators.
    public bool? IsAdsb { get; init; }

    // Source facility
    public string? Facility { get; init; }
}
