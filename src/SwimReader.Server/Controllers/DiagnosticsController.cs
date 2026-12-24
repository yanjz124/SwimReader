using Microsoft.AspNetCore.Mvc;
using SwimReader.Server.Adapters;
using SwimReader.Server.Streaming;

namespace SwimReader.Server.Controllers;

/// <summary>
/// Diagnostics and health check endpoints.
/// </summary>
[ApiController]
public sealed class DiagnosticsController : ControllerBase
{
    private readonly TrackStateManager _trackState;
    private readonly ClientConnectionManager _clients;
    private readonly SwimReader.Server.Profile.ProfileStore _profiles;
    private readonly SwimReader.Scds.ScdsHostedService _scds;
    private readonly SwimReader.Server.AdsbFi.CallsignEnrichmentService? _enrich;
    private readonly DgScopeAdapter? _adapter;

    public DiagnosticsController(TrackStateManager trackState, ClientConnectionManager clients,
        SwimReader.Server.Profile.ProfileStore profiles, SwimReader.Scds.ScdsHostedService scds,
        // Nullable: enrichment is only registered when AdsbFi:CallsignEnrichmentEnabled is set,
        // and /diag must still answer when it isn't.
        SwimReader.Server.AdsbFi.CallsignEnrichmentService? enrich = null,
        DgScopeAdapter? adapter = null)
    {
        _adapter = adapter;
        _trackState = trackState;
        _clients = clients;
        _profiles = profiles;
        _scds = scds;
        _enrich = enrich;
    }

    /// <summary>Report the loaded STARS profile for a facility — for verifying profile XML loading.</summary>
    [HttpGet("api/stars/profile/{facility}")]
    public IActionResult Profile(string facility, [FromQuery] bool reload = false)
    {
        if (reload) _profiles.Invalidate();
        var p = _profiles.Get(facility);
        if (p is null)
            return Ok(new { facility, loaded = false, root = _profiles.Root });
        return Ok(new
        {
            facility,
            loaded = true,
            root = _profiles.Root,
            ca = new
            {
                p.ConflictAlertActive,
                p.ConflictAlertHorizontalSeparation,
                p.ConflictAlertVerticalSeparation,
                p.ConflictAlertLookAheadSeconds,
                suppressionVolumes = p.ConflictAlertSuppressionVolumes.Count,
                sample = p.ConflictAlertSuppressionVolumes.Take(3).Select(v => v.Name)
            },
            msaw = new
            {
                p.MSAWActive,
                volumes = p.MSAWVolumes.Count,
                suppressionVolumes = p.MSAWSuppressionVolumes.Count,
                sample = p.MSAWVolumes.Take(3).Select(v => new { v.Name, v.Floor, v.Ceiling, pts = v.Points.Count })
            },
            atpa = new
            {
                p.ATPAActive,
                volumes = p.ATPAVolumes.Count,
                sample = p.ATPAVolumes.Take(3).Select(v => new { v.Name, v.TrueHeading, v.Length, v.Destination })
            }
        });
    }

    [HttpGet("health")]
    public IActionResult Health()
    {
        return Ok(new { Status = "healthy", Timestamp = DateTime.UtcNow });
    }

    /// <summary>
    /// Per-sub-service STDDS throughput, broker discards and our own drop count.
    ///
    /// Proxied by SwimServer at /api/feed/stdds so the dashboard can show both consumers of the
    /// STDDS queue. That pairing is the point: the queue is competing-consumers, so this
    /// service's rate plus SwimServer's STDDS rate is the real queue rate, and either one alone
    /// looks like a healthy feed at half volume.
    /// </summary>
    [HttpGet("feed")]
    public IActionResult Feed() => Ok(SwimReader.Scds.StddsFeedHealth.Snapshot(
        _scds.InboundDropped, _scds.Connected, _scds.QueueName, _scds.Flows));

    [HttpGet("diag")]
    public IActionResult Diagnostics()
    {
        return Ok(new
        {
            ActiveTracks = _trackState.ActiveTrackCount,
            ConnectedClients = _clients.ClientCount,
            Uptime = Environment.TickCount64 / 1000,
            Timestamp = DateTime.UtcNow,
            // ADS-B callsign enrichment, per matching tier. Without this, "the beacon reader
            // isn't working" can only be investigated by raising the log level on a box whose
            // journal is capped — and silence from the service looks the same as no matches.
            Enrichment = _enrich is null ? null : _enrich.Stats(),
            // Out-of-order TAIS positions dropped by sensor time (see DgScopeAdapter._lastFixTime).
            Ordering = _adapter?.OrderingStats(),
        });
    }

    private static readonly object StoresGate = new();
    private static object? _storesAnswer;
    private static DateTime _storesAt;

    /// <summary>Memory use, and which store holds it (estimated by sampling, kept for a minute).
    /// This service had no memory figures at all while it grew to over 2 GB on the Pi.</summary>
    [HttpGet("memory")]
    public IActionResult Memory()
    {
        lock (StoresGate)
        {
            if (_storesAnswer is null || DateTime.UtcNow - _storesAt > TimeSpan.FromMinutes(1))
            {
                var stores = SwimReader.Core.Diagnostics.StoreSizes.Measure(
                    _adapter, _trackState, _clients, _scds, _enrich, _profiles);
                var gc = GC.GetGCMemoryInfo();
                _storesAnswer = new
                {
                    At = DateTime.UtcNow,
                    WorkingSetMB = Environment.WorkingSet / 1048576,
                    GcHeapMB = GC.GetTotalMemory(false) / 1048576,
                    HeapCommittedMB = gc.TotalCommittedBytes / 1048576,
                    FragmentedMB = gc.FragmentedBytes / 1048576,
                    PauseTimePct = gc.PauseTimePercentage,
                    Gen0 = GC.CollectionCount(0),
                    Gen2 = GC.CollectionCount(2),
                    TotalAllocatedGB = GC.GetTotalAllocatedBytes(false) / 1073741824.0,
                    AccountedMB = stores.Sum(s => s.Bytes) / 1048576,
                    Stores = stores.Take(60).Select(s => new { s.Store, s.Count, MB = Math.Round(s.Bytes / 1048576.0, 1) }),
                };
                _storesAt = DateTime.UtcNow;
            }
            return Ok(_storesAnswer);
        }
    }
}
