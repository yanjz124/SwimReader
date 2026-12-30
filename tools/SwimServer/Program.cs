using System.Collections.Concurrent;
using System.IO.Compression;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Threading.Channels;
using System.Xml.Linq;
using Microsoft.AspNetCore.ResponseCompression;
using SolaceSystems.Solclient.Messaging;
using SwimServer;

// Before anything logs: a console write must never wait on journald (see NonBlockingConsole).
NonBlockingConsole.Install();

// ── Configuration ───────────────────────────────────────────────────────────

// Desktop build: everything (wwwroot, swimreader.config.json, data dirs, .env) should
// resolve next to the exe no matter how it was launched — double-click, Start-menu
// shortcut (cwd=System32), or PATH. When wwwroot ships beside the binary (the published
// self-contained build) we pin the working directory to the app base dir. The Pi runs
// framework-dependent with wwwroot only in its cwd and none beside the dll, so this is
// inert there and its existing cwd-based resolution is preserved.
if (Directory.Exists(Path.Combine(AppContext.BaseDirectory, "wwwroot")))
    Directory.SetCurrentDirectory(AppContext.BaseDirectory);

// Load .env file — search upward from working directory to find repo root .env
{
    var dir = new DirectoryInfo(Directory.GetCurrentDirectory());
    while (dir is not null)
    {
        var envPath = Path.Combine(dir.FullName, ".env");
        if (File.Exists(envPath))
        {
            foreach (var line in File.ReadAllLines(envPath))
            {
                var trimmed = line.Trim();
                if (string.IsNullOrEmpty(trimmed) || trimmed.StartsWith('#')) continue;
                var eq = trimmed.IndexOf('=');
                if (eq <= 0) continue;
                var key = trimmed[..eq].Trim();
                var val = trimmed[(eq + 1)..].Trim();
                if (string.IsNullOrEmpty(Environment.GetEnvironmentVariable(key)))
                    Environment.SetEnvironmentVariable(key, val);
            }
            break;
        }
        dir = dir.Parent;
    }
}

// ── Local edition ────────────────────────────────────────────────────────────
// A downloadable Windows build users run on their own machine. Local mode is ON when
// SWIM_LOCAL is set, a config file exists next to the exe, OR no SWIM credentials are
// present in the environment (a fresh download). In local mode we load that config file
// into the environment, expose the /setup credential page, bind to localhost only, run
// WITHOUT the auth gate, disable the idle timeout, and auto-open the browser.
var configPath = Path.Combine(AppContext.BaseDirectory, "swimreader.config.json");
bool haveEnvCreds =
    !string.IsNullOrEmpty(Environment.GetEnvironmentVariable("SFDPS_USER"))
    || !string.IsNullOrEmpty(Environment.GetEnvironmentVariable("SCDSCONNECTION__USERNAME"))
    || !string.IsNullOrEmpty(Environment.GetEnvironmentVariable("TFDM_USER"));
bool localMode = Environment.GetEnvironmentVariable("SWIM_LOCAL") is "1" or "true"
              || File.Exists(configPath) || !haveEnvCreds;
if (localMode && File.Exists(configPath))
{
    try
    {
        var cfg = JsonSerializer.Deserialize<Dictionary<string, string>>(File.ReadAllText(configPath));
        if (cfg is not null)
            foreach (var (k, v) in cfg)
                if (!string.IsNullOrWhiteSpace(v) && string.IsNullOrEmpty(Environment.GetEnvironmentVariable(k)))
                    Environment.SetEnvironmentVariable(k, v);
        Console.WriteLine($"[config] loaded {configPath}");
    }
    catch (Exception ex) { Console.Error.WriteLine("[config] load error: " + ex.Message); }
}
if (localMode) Console.WriteLine("[LOCAL] Running in local edition mode (localhost, no auth gate, /setup enabled)");

var host = Environment.GetEnvironmentVariable("SFDPS_HOST") ?? "tcps://ems2.swim.faa.gov:55443";
var vpn = Environment.GetEnvironmentVariable("SFDPS_VPN") ?? "FDPS";
var user = Environment.GetEnvironmentVariable("SFDPS_USER") ?? "";
var pass = Environment.GetEnvironmentVariable("SFDPS_PASS") ?? "";
var queue = Environment.GetEnvironmentVariable("SFDPS_QUEUE") ?? "";

// STDDS credentials (ASDE-X / SMES / TAIS / TDES)
//
// SWIMSERVER_STDDS_QUEUE (and optionally _USER/_PASS) gives this process its OWN STDDS queue.
// Without it, SwimServer and swimreader-stdds bind the same queue, and a Solace queue hands each
// message to ONE consumer: measured, a TAIS track here updated every 16-18 s (median) against
// 5.1 s in the STARS service, so the TAIS page, the NAS map's terminal targets, STARS replay
// recordings and the scratchpad collector all saw about a quarter of the traffic. Unset = the
// shared queue, exactly as before.
static string? EnvOrNull(string k) => Environment.GetEnvironmentVariable(k) is { Length: > 0 } v ? v : null;
var ownStddsQueue = EnvOrNull("SWIMSERVER_STDDS_QUEUE");
var stddsUser = (ownStddsQueue is null ? null : EnvOrNull("SWIMSERVER_STDDS_USER"))
    ?? Environment.GetEnvironmentVariable("SCDSCONNECTION__USERNAME") ?? "";
var stddsPass = (ownStddsQueue is null ? null : EnvOrNull("SWIMSERVER_STDDS_PASS"))
    ?? Environment.GetEnvironmentVariable("SCDSCONNECTION__PASSWORD") ?? "";
var stddsQueue = ownStddsQueue ?? Environment.GetEnvironmentVariable("SCDSCONNECTION__QUEUENAME") ?? "";
Console.WriteLine(ownStddsQueue is null
    ? "[STDDS] shared queue with swimreader-stdds (set SWIMSERVER_STDDS_QUEUE for a full feed)"
    : "[STDDS] own queue (SWIMSERVER_STDDS_QUEUE)");
// The own queue can live on a different broker than the shared one: SCDS assigns the host per
// subscription (seen: ems2 for the first STDDS subscription, ems4 for the second), and a queue
// exists only on its own broker. So _HOST/_VPN follow the same rule as _USER/_PASS: read only
// when SWIMSERVER_STDDS_QUEUE is set, otherwise the SCDSCONNECTION__ values.
var stddsHost = (ownStddsQueue is null ? null : EnvOrNull("SWIMSERVER_STDDS_HOST"))
    ?? Environment.GetEnvironmentVariable("SCDSCONNECTION__HOST") ?? "tcps://ems2.swim.faa.gov:55443";
var stddsVpn = (ownStddsQueue is null ? null : EnvOrNull("SWIMSERVER_STDDS_VPN"))
    ?? Environment.GetEnvironmentVariable("SCDSCONNECTION__MESSAGEVPN") ?? "STDDS";
if (ownStddsQueue is not null) Console.WriteLine($"[STDDS] own queue host {stddsHost}, VPN {stddsVpn}");

// TFMS credentials (Traffic Flow Management)
var tfmsUser = Environment.GetEnvironmentVariable("TFMS_USER") ?? "";
var tfmsPass = Environment.GetEnvironmentVariable("TFMS_PASS") ?? "";
var tfmsQueue = Environment.GetEnvironmentVariable("TFMS_QUEUE") ?? "";
var tfmsHost = Environment.GetEnvironmentVariable("TFMS_HOST") ?? "tcps://ems2.swim.faa.gov:55443";
var tfmsVpn = Environment.GetEnvironmentVariable("TFMS_VPN") ?? "TFMS";

// TFDM credentials (Terminal Flight Data Manager — surface/departure management)
var tfdmUser = Environment.GetEnvironmentVariable("TFDM_USER") ?? "";
var tfdmPass = Environment.GetEnvironmentVariable("TFDM_PASS") ?? "";
var tfdmQueue = Environment.GetEnvironmentVariable("TFDM_QUEUE") ?? "";
var tfdmHost = Environment.GetEnvironmentVariable("TFDM_HOST") ?? "tcps://ems3.swim.faa.gov:55443";
var tfdmVpn = Environment.GetEnvironmentVariable("TFDM_VPN") ?? "TFDM";

// ITWS credentials (Integrated Terminal Weather System)
var itwsUser = Environment.GetEnvironmentVariable("ITWS_USER") ?? "";
var itwsPass = Environment.GetEnvironmentVariable("ITWS_PASS") ?? "";
var itwsQueue = Environment.GetEnvironmentVariable("ITWS_QUEUE") ?? "";
var itwsHost = Environment.GetEnvironmentVariable("ITWS_HOST") ?? "tcps://ems1.swim.faa.gov:55443";
var itwsVpn = Environment.GetEnvironmentVariable("ITWS_VPN") ?? "ITWS";

// NOTAM credentials (AIM NMS Publication over SCDS, VPN AIM_FNS): the NOTAMs for the EDST NOTAMS view.
var notamUser = Environment.GetEnvironmentVariable("NOTAM_USER") ?? "";
var notamPass = Environment.GetEnvironmentVariable("NOTAM_PASS") ?? "";
var notamQueue = Environment.GetEnvironmentVariable("NOTAM_QUEUE") ?? "";
var notamHost = Environment.GetEnvironmentVariable("NOTAM_HOST") ?? "tcps://ems4.swim.faa.gov:55443";
var notamVpn = Environment.GetEnvironmentVariable("NOTAM_VPN") ?? "AIM_FNS";

// TBFM credentials (Time Based Flow Management — TBFM MIS metering: STA/ETA at meter fix + runway).
// A separate SCDS subscription; host/VPN come from the portal, so there is no guessed default host.
var tbfmUser = Environment.GetEnvironmentVariable("TBFM_USER") ?? "";
var tbfmPass = Environment.GetEnvironmentVariable("TBFM_PASS") ?? "";
var tbfmQueue = Environment.GetEnvironmentVariable("TBFM_QUEUE") ?? "";
var tbfmHost = Environment.GetEnvironmentVariable("TBFM_HOST") ?? "tcps://ems2.swim.faa.gov:55443";
var tbfmVpn = Environment.GetEnvironmentVariable("TBFM_VPN") ?? "TBFM";

// ── Shared state ────────────────────────────────────────────────────────────

var flights = new ConcurrentDictionary<string, FlightState>();
var clients = new ConcurrentDictionary<string, WsClient>();
var stats = new GlobalStats();
NasrData? nasrData = null;
var routeCache = new ConcurrentDictionary<string, List<double[]>>();
long _procCount = 0;
long _noGufiCount = 0;
long lastMessageTicks = DateTime.UtcNow.Ticks;
int sfdpsEverDelivered = 0;   // set once the SFDPS feed delivers its first message (gates the process-level watchdog)
int sfdpsWatchdogTripped = 0; // ensures the process-restart escalation fires at most once per process

// XML element discovery — tracks all unique element paths + attribute names seen in FIXM messages
var xmlElements = new ConcurrentDictionary<string, long>();
var xmlSampleStore = new ConcurrentDictionary<string, string>(); // source -> last raw XML sample
var nameValueKeys = new ConcurrentDictionary<string, long>(); // unique nameValue name= values

// Broadcast batching — all updates batched every 1 second, client owns the 12s scan cycle
var _dirty = new ConcurrentDictionary<string, byte>(); // GUFIs with any changes

// Debug: clearance raw XML log — captures raw XML for any message touching a clearance-bearing flight
var clearanceLog = new ConcurrentQueue<string>(); // timestamped log entries
const int MaxClearanceLogEntries = 2000;

// Debug: altitude raw XML log — captures assigned/interim altitude changes
var altitudeLog = new ConcurrentQueue<string>();
const int MaxAltitudeLogEntries = 5000;

// Investigation logger — captures ALL messages for flights with interim/clearance data.
// Run locally for 10-20 min to debug clearing issues. Output: investigation-YYYYMMDD-HHmmss.jsonl
// Uncomment these + the flush timer + shutdown flush + API endpoint + ProcessFlight logging block to enable.
// var investigationLogPath = Path.Combine(Directory.GetCurrentDirectory(), $"investigation-{DateTime.UtcNow:yyyyMMdd-HHmmss}.jsonl");
// var investigationQueue = new ConcurrentQueue<string>();
// var investigationWatched = new ConcurrentDictionary<string, byte>();
// long investigationEntryCount = 0;
// Console.WriteLine($"[INVESTIGATION] Logging interim/clearance data to: {investigationLogPath}");

// Point-out investigation logger (disabled — investigation complete, no acceptance signal in SFDPS)
// var poLogPath = Path.Combine(Directory.GetCurrentDirectory(), $"pointout-investigation-{DateTime.UtcNow:yyyyMMdd-HHmmss}.jsonl");
// var poLogQueue = new ConcurrentQueue<string>();
// long poLogCount = 0;
// var poWatched = new ConcurrentDictionary<string, byte>();
// Console.WriteLine($"[PO-INVESTIGATION] Logging to: {poLogPath}");
var jsonOpts = new JsonSerializerOptions
{
    PropertyNamingPolicy = JsonNamingPolicy.CamelCase
    // Note: WhenWritingNull removed — null values must be transmitted so clients can
    // detect cleared fields (e.g., interimAltitude null after OH/FH clears it)
};

// Per-category disk budgets — each data type has its OWN cap, enforced independently.
// Rationale: the large binary replay recordings (eram/asdex) are pruned aggressively on a
// small cap, while the small high-value text data (flight-history, tdls-history) is retained
// much longer on generous caps. They never compete in one shared budget, so a flood of replay
// data can't evict old flight history (and vice versa). All caps overridable via env vars.
// Keeping the SwimReader footprint well under the disk size also leaves headroom for the other
// services sharing this host (e.g. vNCRCC), whose data lives outside every watched dir here and
// is therefore never touched by the budget enforcer.
long GbCap(string envVar, long defaultGb)
{
    var gb = long.TryParse(Environment.GetEnvironmentVariable(envVar), out var v) && v > 0 ? v : defaultGb;
    return gb * 1024L * 1024 * 1024;
}
var replayCapGb = GbCap("REPLAY_CAP_GB", 30);          // binary replay (eram + asdex + tais) — pruned aggressively
var historyCapGb = GbCap("HISTORY_CAP_GB", 25);        // flight-history text — keep long (~1.4 yr at 49 MB/day)
var tdlsCapGb = GbCap("TDLS_CAP_GB", 5);               // tdls-history text — tiny, effectively unbounded
PersistenceBudget.DefineBucket("replay", replayCapGb);
PersistenceBudget.DefineBucket("flight-history", historyCapGb);
PersistenceBudget.DefineBucket("tdls-history", tdlsCapGb);
Console.WriteLine($"[BUDGET] Per-category caps (GB): replay={replayCapGb >> 30}, flight-history={historyCapGb >> 30}, tdls-history={tdlsCapGb >> 30}");

var replayDir = Path.Combine(Directory.GetCurrentDirectory(), "replay");
PersistenceBudget.Watch("replay", replayDir, ReplayFiles.Pattern);   // .jsonl.gz (live) + .jsonl.zst (compacted)
// Recorders pass long.MaxValue so their internal cleanup never triggers — central enforcer owns it.
var eramRecorder = new SwimServer.ReplayRecorder(Path.Combine(replayDir, "eram"), long.MaxValue, replayDir);
var replayServer = new SwimServer.ReplayServer(replayDir, jsonOpts);
var sectorTracker = new SwimServer.SectorTracker();
var airspaceBridge = new SwimServer.AirspaceBridge();
var nexradStations = new SwimServer.NexradStations(
    Path.Combine(Directory.GetCurrentDirectory(), "nexrad-cache", "nexrad-stations.txt"));
// Asks NOAA only when the table is a day old or missing, so a failed fetch is tried again in ten
// minutes rather than the next day.
var nexradRefreshTimer = new Timer(_ => { _ = nexradStations.EnsureAsync(); },
    null, TimeSpan.FromMinutes(1), TimeSpan.FromMinutes(10));

// Flight history directory (declared early so route lambdas can capture it)
var historyDir = Path.Combine(Directory.GetCurrentDirectory(), "flight-history");
PersistenceBudget.Watch("flight-history", historyDir, "*.jsonl");

// Aircraft database — a searchable per-airframe rollup (registration / ICAO 24 / SELCAL / type /
// operator) plus a permanent dated flight log per tail, built from the flights SwimReader sees. Load the
// saved snapshot, then start the flight log: its background thread scans the whole flight-history
// archive once (resumable across restarts) without blocking startup. The purge path (below) keeps both
// current thereafter.
var aircraftDb = new AircraftDb(Directory.GetCurrentDirectory(), historyDir);
aircraftDb.Load();
// (started below, once airline research exists — the log's one-off registration repair needs to tell it to
// rebuild, since rows it recovers were unattributable when the index first read them)

// Airline research — per-carrier route network, fleet utilization and operating patterns from the flight log.
// Airport coordinates come from OurAirports (worldwide, cached monthly) with NASR as the US fallback. The index
// subscribes to the flight log before any flights are purged, then loads its window in the background.
var airportDir = new AirportDirectory(Path.Combine(Directory.GetCurrentDirectory(), "airport-data"), code =>
{
    var nasr = nasrData;
    var pt = nasr == null ? null : NasrService.LookupAirport(code, nasr);
    return pt == null ? null : (pt.Lat, pt.Lon);
});
airportDir.StartAsync();
var airlineWindowDays = int.TryParse(Environment.GetEnvironmentVariable("AIRLINE_WINDOW_DAYS"), out var awd) && awd is >= 7 and <= 400 ? awd : 90;
var airlineResearch = new AirlineResearch(aircraftDb.Log, aircraftDb.TailMeta, airportDir.Find,
    Path.Combine(Directory.GetCurrentDirectory(), "wwwroot", "airlines", "carriers.json"), airlineWindowDays);
airlineResearch.Start();
aircraftDb.StartFlightLog(() => airlineResearch.SharedCodes, airlineResearch.Reindex);

// FAA LADD (Limiting Aircraft Data Displayed) compliance — load the block list
// before Solace connects so blocked aircraft are dropped from the first message.
LaddService.Init(Directory.GetCurrentDirectory());

// TDLS history directory
var tdlsHistoryDir = Path.Combine(Directory.GetCurrentDirectory(), "tdls-history");
PersistenceBudget.Watch("tdls-history", tdlsHistoryDir, "*.jsonl");

// All vNAS adaptation data (ASDE-X fix rules / gate codes, ERAM+STARS sector frequencies, and the
// SFDPS NAS-code→TRACON map) lives in one place: fetched on startup, refreshed daily, and cached to
// disk so a vNAS outage falls back to the last known-good data. Declared early so the route lambdas
// below can reference vnas.FixRules etc.
var vnas = new VnasBridge(Path.Combine(Directory.GetCurrentDirectory(), "vnas-cache.json"));
vnas.Start();

// Initialize Solace SDK (once, before any thread or connection is created)
{
    var cfp = new ContextFactoryProperties { SolClientLogLevel = SolLogLevel.Warning };
    cfp.LogToConsoleError();
    ContextFactory.Instance.Init(cfp);
}

// ASDEX bridge — created here so routes below can reference it
var asdex = new AsdexBridge(stddsUser, stddsPass, stddsQueue, stddsHost, stddsVpn, jsonOpts);

// TDLS bridge — receives forwarded TDES messages from ASDEX bridge (shared Solace session)
var tdls = new TdlsBridge(jsonOpts) { HistoryDir = tdlsHistoryDir };
tdls.LoadRecent();   // before STDDS connects: LIVE shows the last 12 h right after a restart
// TAIS bridge — receives forwarded TAIS messages from ASDEX bridge (shared Solace session)
var tais = new TaisBridge(jsonOpts);
// TFMS bridge — own Solace session for Traffic Flow Management data
var tfms = new TfmsBridge(tfmsUser, tfmsPass, tfmsQueue, tfmsHost, tfmsVpn, jsonOpts);
// TFDM bridge — own Solace session (ems3/TFDM VPN) for terminal surface/departure data
var tfdm = new TfdmBridge(tfdmUser, tfdmPass, tfdmQueue, tfdmHost, tfdmVpn, jsonOpts);
// ITWS bridge — own Solace session for terminal weather products
var itws = new ItwsBridge(itwsUser, itwsPass, itwsQueue, itwsHost, itwsVpn, jsonOpts);
itws.SetHistoryDir(Path.Combine(Directory.GetCurrentDirectory(), "itws-history"));
// NOTAM bridge — own Solace session (AIM_FNS); the store is kept on disk because the feed sends
// only new and changed NOTAMs, never the ones already in force.
var notams = new NotamBridge(notamUser, notamPass, notamQueue, notamHost, notamVpn);
notams.SetCacheDir(Path.Combine(Directory.GetCurrentDirectory(), "notam-cache"));
// TBFM bridge — own Solace session for metering schedules (ERAM STA / DELAY RDBs)
var tbfm = new TbfmBridge(tbfmUser, tbfmPass, tbfmQueue, tbfmHost, tbfmVpn);

// Per-flight metering outcomes (TBFM + TFMS runway times + SFDPS EDCT), one line per flight per
// day, behind /tbfm/report. TBFM/TFMS keep no history of their own; see FlowOutcomeRecorder.
var flowRecorder = new FlowOutcomeRecorder(Path.Combine(Directory.GetCurrentDirectory(), "flow-outcomes"),
    (aid, apt, dep) =>
    {
        static string Lid(string? a) => a is { Length: 4 } && (a[0] == 'K' || a[0] == 'P') ? a[1..] : (a ?? "");
        var t = tfms.FindByCallsign(aid, apt);
        if (t != null && !string.Equals(Lid(t.ArrArpt), Lid(apt), StringComparison.OrdinalIgnoreCase)) t = null;
        DateTime? edct = null, atd = null;
        var legs = flights.Values.Where(f => string.Equals(f.Callsign, aid, StringComparison.OrdinalIgnoreCase)
                                          && string.Equals(Lid(f.Destination), Lid(apt), StringComparison.OrdinalIgnoreCase));
        if (TrackRoutes.CurrentLegFirst(legs).FirstOrDefault() is { } sf)
        {
            edct = FlowOutcomeRecorder.ParseIso(sf.EdctTime ?? sf.EdctAtDeparture);
            atd = FlowOutcomeRecorder.ParseIso(sf.ActualDepartureTime);
        }
        if (t == null && edct == null && atd == null) return null;
        return new FlowJoin(On: t?.RunwayArrival, Off: t?.RunwayDeparture ?? atd,
                            OrigArr: t?.OriginalArrival, OrigDep: t?.OriginalDeparture,
                            Edct: edct, TfmsStatus: t?.FlightStatus);
    });

// Per-flight EDCT outcomes (every flight SFDPS gives a controlled departure time), behind the
// RT-FSA style compliance report at /tfm/compliance. See CtlOutcomeRecorder.
var ctlRecorder = new CtlOutcomeRecorder(Path.Combine(Directory.GetCurrentDirectory(), "ctl-outcomes"),
    lid =>
    {
        var n = nasrData;
        if (n == null) return (null, true);   // NASR not loaded yet: don't call everything international
        if (n.AirportInfo.TryGetValue(lid, out var a)) return (string.IsNullOrEmpty(a.Artcc) ? null : a.Artcc, true);
        if (n.AirportInfoIcao.TryGetValue(lid, out var b)) return (string.IsNullOrEmpty(b.Artcc) ? null : b.Artcc, true);
        return (null, false);
    });

// Airborne holding, landings and the finals load per arrival field, from SFDPS radar tracks.
// Rules ported from vatflow (Matt); see ArrivalWatch.
var arrivalWatch = new ArrivalWatch();

// POET FCA/FEA history (FcaHistory): every flow area TFMS publishes, kept after it ends.
// ARTCC high boundaries for POET's filed departure/arrival center and filed centers.
var artccBounds = new ArtccBounds(Path.Combine(Directory.GetCurrentDirectory(), "wwwroot", "ARTCC_BOUND.geojson"));
var fcaHistory = new FcaHistory(Path.Combine(Directory.GetCurrentDirectory(), "fca-history"));
// POET-style post-ops history: every departed TFMS leg with planned vs actual OFF/ON, air time,
// arrival fix change, radar holding, NRP and EDCT, one line per leg in postops/. See PostOpsRecorder.
var postOps = new PostOpsRecorder(Path.Combine(Directory.GetCurrentDirectory(), "postops"),
    (aid, dep, arr) =>
    {
        static string Lid(string? a) => a is { Length: 4 } && (a[0] == 'K' || a[0] == 'P') ? a[1..] : (a ?? "");
        var legs = flights.Values.Where(f => string.Equals(f.Callsign, aid, StringComparison.OrdinalIgnoreCase)
                                          && string.Equals(Lid(f.Destination), Lid(arr), StringComparison.OrdinalIgnoreCase));
        if (TrackRoutes.CurrentLegFirst(legs).FirstOrDefault() is not { } sf) return null;
        bool nrp = sf.Remarks is { Length: > 0 } rmk
                   && System.Text.RegularExpressions.Regex.IsMatch(rmk, @"(^|[^A-Z0-9])NRP([^A-Z0-9]|$)",
                       System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        var (filed, route, filedNm, flownNm, ctrs) = PostOpsRoutes(sf);
        return new PostOpsJoin(FlowOutcomeRecorder.ParseIso(sf.EdctTime ?? sf.EdctAtDeparture), nrp,
            FlowOutcomeRecorder.ParseIso(sf.ActualDepartureTime), filed, route, filedNm, flownNm, ctrs);
    });

// Demand vs. capacity after the fact (/tfm/review): the demand forecast as it stood hours ahead, the
// rate in force and what landed, one line per airport and hour in demand-history/. See DemandHistory.
var demandHistory = new DemandHistory(Path.Combine(Directory.GetCurrentDirectory(), "demand-history"),
    lid => nasrData is { } n && (n.AirportInfo.ContainsKey(lid) || n.AirportInfoIcao.ContainsKey(lid)));

// POET's filed route, Distance metric and filed centers for one SFDPS leg as it closes. The filed
// route is the first one SFDPS sent; flown distance is the tracked path, joined to the airports at
// each end when the track starts or ends near them. A track that began before a restart (no first
// position) has no flown distance.
(string? filed, string? route, int? filedNm, int? flownNm, string? ctrs) PostOpsRoutes(FlightState sf)
{
    var filed = string.IsNullOrWhiteSpace(sf.OriginalRoute) ? sf.Route : sf.OriginalRoute;
    if (string.IsNullOrWhiteSpace(filed)) return (null, null, null, null, null);
    var route = !string.IsNullOrWhiteSpace(sf.Route) && sf.Route != filed ? sf.Route : null;
    var nasr = nasrData;
    if (nasr is null) return (filed, route, null, null, null);
    var pts = NasrService.ResolveRoute(filed, sf.Origin, sf.Destination, nasr)
        .Select(p => (lat: p[0], lon: p[1])).ToList();
    var dep = string.IsNullOrEmpty(sf.Origin) ? null : NasrService.LookupAirport(sf.Origin, nasr);
    var arr = string.IsNullOrEmpty(sf.Destination) ? null : NasrService.LookupAirport(sf.Destination, nasr);
    int? filedNm = pts.Count >= 2 ? (int)Math.Round(ArtccBounds.PathNm(pts)) : null;
    int? flownNm = null;
    if (sf.FirstLat is { } fl && sf.FirstLon is { } fo && sf.FlownNm > 0)
    {
        double nm = sf.FlownNm;
        if (dep != null && NasrService.HaversineNm(dep.Lat, dep.Lon, fl, fo) is var d0 && d0 < 100) nm += d0;
        if (arr != null && sf.Latitude is { } la && sf.Longitude is { } lo
            && NasrService.HaversineNm(arr.Lat, arr.Lon, la, lo) is var d1 && d1 < 60) nm += d1;
        flownNm = (int)Math.Round(nm);
    }
    var list = pts.Count >= 2 ? artccBounds.CentersAlong(pts) : new List<string>();
    return (filed, route, filedNm, flownNm, list.Count > 0 ? string.Join(' ', list) : null);
}

// STARS bridge — vNAS profile cache (no Solace; HTTP fetch from data-api.vnas.vatsim.net)
var starsHttp = new HttpClient { Timeout = TimeSpan.FromSeconds(30) };
starsHttp.DefaultRequestHeaders.UserAgent.ParseAdd("SwimReader-STARS/1.0");
var stars = new StarsBridge(starsHttp, jsonOpts);

// ERAM sector geometry — vNAS Fixed Airspace Volumes. Same shape as StarsBridge (HTTPS poll of a
// public vNAS endpoint, disk-cached, daily refresh), so like stars.Start() it runs regardless of
// FeedGuard: it consumes no Solace queue. The User-Agent is not decoration — data-api answers 403
// without a recognizable one, which would read as "this ARTCC has no airspace".
var airspaceHttp = new HttpClient { Timeout = TimeSpan.FromSeconds(60) };
airspaceHttp.DefaultRequestHeaders.UserAgent.ParseAdd("SwimReader-Airspace/1.0");
var eramAirspace = new VnasAirspace(airspaceHttp,
    Path.Combine(Directory.GetCurrentDirectory(), "vnas-airspace"));

// STDDS message telemetry — in-memory counters only, no disk I/O
// Key: "TOPIC_PREFIX/ROOT_ELEMENT" → count (e.g. "TAIS/TATrackAndFlightPlan" → 12345)
var stddsMessageCounts = new ConcurrentDictionary<string, long>();
// Keep one small XML sample per key (first seen only, capped at 2KB)
var stddsSamples = new ConcurrentDictionary<string, string>();
// APDS runway visual range and ISMC link status. Both arrive on the STDDS queue at a few
// messages a minute; see ApdsRvr / StddsStatus.
var apdsRvr = new ApdsRvr();
var stddsStatus = new StddsStatus();
// D-ATIS from TDES, read by shape since its schema is not known here; see DatisStore.
var datis = new DatisStore();
tdls.Datis = datis;

// Runs on the STDDS receiver threads OUTSIDE the process gates (see AsdexBridge.PrepareOther):
// parsing and the telemetry counters below are thread-safe, and the returned action is the
// state update, which the receiver runs under that sub-service's gate.
asdex.PrepareOther = (topic, body) =>
{
    Action? apply =
        tdls.Prepare(topic, body)
        ?? tais.Prepare(topic, body)
        ?? (topic.StartsWith("APDS/", StringComparison.OrdinalIgnoreCase) ? () => apdsRvr.Process(body)
          : topic.StartsWith("ISMC/", StringComparison.OrdinalIgnoreCase) ? () => stddsStatus.Process(body)
          : null);

    // Lightweight telemetry: extract topic prefix + root element name
    var slash = topic.IndexOf('/');
    var prefix = slash > 0 ? topic[..slash] : topic;
    string rootName = "?";
    try
    {
        // Fast root element extraction — find first '<' after XML declaration
        var lt = body.IndexOf('<');
        while (lt >= 0 && lt < body.Length - 1 && body[lt + 1] == '?')
            lt = body.IndexOf('<', lt + 1);
        if (lt >= 0)
        {
            var end = lt + 1;
            while (end < body.Length && body[end] != ' ' && body[end] != '>' && body[end] != '/' && body[end] != '\n')
                end++;
            rootName = body[(lt + 1)..end];
            // Strip namespace prefix if present (e.g. "ns2:TATrackAndFlightPlan" → "TATrackAndFlightPlan")
            var colon = rootName.IndexOf(':');
            if (colon >= 0) rootName = rootName[(colon + 1)..];
        }
    }
    catch { /* best-effort */ }

    var key = $"{prefix}/{rootName}";
    stddsMessageCounts.AddOrUpdate(key, 1, (_, v) => v + 1);

    // Store first sample (truncated to 2KB)
    if (!stddsSamples.ContainsKey(key))
        stddsSamples.TryAdd(key, body.Length > 2048 ? body[..2048] + "\n... (truncated)" : body);
    return apply;
};

// ── ASP.NET Core setup ──────────────────────────────────────────────────────

var builder = WebApplication.CreateBuilder(args);
// ASP.NET logs four Information lines per HTTP request ("Request starting", "Executing
// endpoint", "Writing value of type", "Request finished"). With the dashboards polling a
// handful of endpoints every few seconds that was most of this service's log volume, which
// on the Pi rotates the 500 MB journal away before anything can be diagnosed. Warnings and
// errors still come through, and "Now listening on" is Hosting.Lifetime, not this category.
builder.Logging.AddFilter("Microsoft.AspNetCore", LogLevel.Warning);
// Port is configurable via SWIM_PORT (set through /setup in local mode); default 5001.
// Local mode binds to localhost only; the public deployment binds all interfaces so the
// Cloudflare tunnel / reverse proxy can reach it.
var bindPort = int.TryParse(Environment.GetEnvironmentVariable("SWIM_PORT"), out var _pp) && _pp is > 0 and < 65536 ? _pp : 5001;
var bindAddr = localMode ? "127.0.0.1" : "0.0.0.0";
builder.WebHost.UseUrls($"http://{bindAddr}:{bindPort}");
asdex.SetWebRoot(builder.Environment.WebRootPath);
asdex.SetReplayDir(Path.Combine(replayDir, "asdex"), long.MaxValue, replayDir);
tais.SetReplayDir(Path.Combine(replayDir, "tais"), long.MaxValue, replayDir);
// The public deployment sits behind a Cloudflare tunnel over a home internet connection; the
// aircraft DB and airline-research JSON payloads run into the low hundreds of KB up to several
// MB. Compressing them at the origin (rather than relying only on whatever Cloudflare's edge
// does on the client-facing leg) shrinks what has to cross that weakest link — the flakier and
// more bandwidth-constrained hop is Pi → Cloudflare, not Cloudflare → browser.
builder.Services.AddResponseCompression(o =>
{
    o.EnableForHttps = true;
    o.Providers.Add<BrotliCompressionProvider>();
    o.Providers.Add<GzipCompressionProvider>();
    o.MimeTypes = ResponseCompressionDefaults.MimeTypes.Concat(new[] { "application/json" });
});
builder.Services.Configure<BrotliCompressionProviderOptions>(o => o.Level = CompressionLevel.Fastest);
builder.Services.Configure<GzipCompressionProviderOptions>(o => o.Level = CompressionLevel.Fastest);
builder.Services.AddApiDocs();
// Open pages hold a WebSocket each, and the host waits for every one of them: 30 s by default, past
// systemd's TimeoutStopSec=10, so any restart with one page open ended in a SIGKILL. The saves run
// before this wait (GracefulShutdown, 5 s), and pages reconnect by themselves, so cut it short.
builder.Services.Configure<HostOptions>(o => o.ShutdownTimeout = TimeSpan.FromSeconds(2));
var app = builder.Build();
app.UseResponseCompression();

// ── Keep the site out of search engines (Services/NoIndex.cs) ────────────────
// First, so the HTTPS redirect and the gate's 401 carry X-Robots-Tag too, and robots.txt
// is readable without signing in.
NoIndex.Use(app);

// ── Force HTTPS for external traffic ─────────────────────────────────────────
// Cloudflare terminates TLS and forwards over the tunnel as plain HTTP, tagging the
// user's original scheme in X-Forwarded-Proto. If someone reached us over http://
// (a typed/bookmarked link → Safari "Not Secure"), 301 them to https:// so secure-
// context features (clipboard, service workers, etc.) work. Requests with no such
// header — direct local access and tunnel health checks on 127.0.0.1 — are untouched,
// and this runs before the auth gate so credentials are never prompted over HTTP.
app.Use(async (ctx, next) =>
{
    // Cloudflare signals the client's original scheme two ways; different zones populate
    // them differently, so honor both. CF-Visitor is JSON like {"scheme":"http"}.
    var xfp = ctx.Request.Headers["X-Forwarded-Proto"].ToString();
    var cfv = ctx.Request.Headers["CF-Visitor"].ToString();
    var cameOverHttp = xfp.Equals("http", StringComparison.OrdinalIgnoreCase)
                       || cfv.Contains("\"scheme\":\"http\"", StringComparison.OrdinalIgnoreCase);
    if (cameOverHttp && ctx.Request.Host.HasValue)
    {
        ctx.Response.Redirect("https://" + ctx.Request.Host.Value + ctx.Request.Path + ctx.Request.QueryString, permanent: true);
        return;
    }
    await next();
});

// ── Private-access gate ──────────────────────────────────────────────────────
// HTTP Basic Auth scoped to ONE public hostname (e.g. a personal swim.<domain>
// deployment). Keeps the tool private (personal use, no public distribution)
// without needing Cloudflare Access. Matched by Host, so it never touches local
// access, the DGScope feed, or any other hostname. No-op unless all three of
// SWIM_GATE_HOST / SWIM_GATE_USER / SWIM_GATE_PASS are set.
// Basic Auth for browsers, a session cookie for everything after (and for the Android app, whose
// WebView cannot show a Basic prompt and signs in at /gate/login instead), and a few public paths
// so the site can be installed. See Services/AccessGate.cs.
var gate = AccessGate.FromEnvironment();
if (gate is not null)
{
    app.Use(async (ctx, next) =>
    {
        if (gate.Applies(ctx) && !AccessGate.IsPublic(ctx.Request.Path.Value))
        {
            if (gate.CheckCookie(ctx.Request.Cookies[AccessGate.CookieName])) { await next(); return; }
            if (gate.CheckBasic(ctx.Request.Headers.Authorization.ToString()))
            {
                gate.IssueCookie(ctx);   // so a later request without the header still passes
                await next();
                return;
            }
            if (AccessGate.WantsLoginPage(ctx.Request) && HttpMethods.IsGet(ctx.Request.Method))
            {
                var ret = ctx.Request.Path + ctx.Request.QueryString;
                ctx.Response.Redirect(AccessGate.LoginPath + "?r=" + Uri.EscapeDataString(ret));
                return;
            }
            ctx.Response.StatusCode = 401;
            ctx.Response.Headers["WWW-Authenticate"] = "Basic realm=\"SwimReader\", charset=\"UTF-8\"";
            return;
        }
        await next();
    });
    app.MapGet(AccessGate.LoginPath, (HttpContext ctx) =>
        Results.Content(AccessGate.LoginHtml(AccessGate.SafeReturn(ctx.Request.Query["r"]), false), "text/html"));
    app.MapPost(AccessGate.LoginPath, async (HttpContext ctx) =>
    {
        var form = await ctx.Request.ReadFormAsync();
        var ret = AccessGate.SafeReturn(form["r"]);
        if (gate.CheckCredentials(form["u"], form["p"]))
        {
            gate.IssueCookie(ctx);
            return Results.Redirect(ret);
        }
        await Task.Delay(1000);   // slows guessing to the same pace a person types
        return Results.Content(AccessGate.LoginHtml(ret, true), "text/html", statusCode: 401);
    }).DisableAntiforgery();
    Console.WriteLine("[GATE] Private gate active (Basic Auth + session cookie)");
}

// ── Local edition: setup page + config save (Routes/SetupRoutes.cs) ───────────
if (localMode)
    SetupRoutes.Register(app, configPath, bindPort, haveEnvCreds, builder.Environment.WebRootPath ?? "wwwroot");

// Reveal-sensitive API responses vary by the LADD reveal cookie: the same URL returns
// masked identities when signed out and real ones when signed in. Without this they carry
// no Cache-Control, so a browser could cache the masked response fetched before sign-in and
// keep serving it afterward (LADD stuck in history/track). Mark them no-store so every
// request re-fetches and reflects the current reveal state.
app.Use(async (ctx, next) =>
{
    var p = ctx.Request.Path.Value ?? "";
    if (p.StartsWith("/api/history", StringComparison.OrdinalIgnoreCase)
        || p.StartsWith("/api/track", StringComparison.OrdinalIgnoreCase)
        || p.StartsWith("/api/flights", StringComparison.OrdinalIgnoreCase)
        || p.StartsWith("/api/edct", StringComparison.OrdinalIgnoreCase)
        || p.StartsWith("/api/dispatch", StringComparison.OrdinalIgnoreCase))
    {
        ctx.Response.OnStarting(() =>
        {
            ctx.Response.Headers["Cache-Control"] = "no-store";
            return Task.CompletedTask;
        });
    }
    await next();
});

// The tower IDS is shelved (code kept, page off); see IdsRoutes.Shelved.
if (IdsRoutes.Shelved) IdsRoutes.Shelve(app);

app.UseDefaultFiles();
var contentTypes = new Microsoft.AspNetCore.StaticFiles.FileExtensionContentTypeProvider();
contentTypes.Mappings[".geojson"] = "application/geo+json";
app.UseStaticFiles(new StaticFileOptions
{
    ContentTypeProvider = contentTypes,
    OnPrepareResponse = ctx =>
    {
        // A URL whose ?v= is this file's own mtime (AssetVersion.StampFiles) names one exact build
        // of the file, so browsers and Cloudflare may keep it; a change gives it a new URL. Anything
        // else, including a hand-kept ?v=4, is revalidated every time so it can never go stale.
        ctx.Context.Response.Headers["Cache-Control"] =
            AssetVersion.IsStamped(ctx.Context.Request.Query["v"].ToString(), ctx.File.LastModified.UtcTicks)
            ? "public, max-age=31536000, immutable"
            : "no-cache";
    }
});
app.UseWebSockets();
MemoryLog.Track(app);   // after UseWebSockets, which is what recognizes one
// API reference at /api-docs (after the access gates above, so it is gated like everything else).
app.UseApiDocs();

// Locate repo root for KML overlay files (declared early so route classes can capture)
var repoRoot = FindRepoRoot(app.Environment.ContentRootPath);
// Bundled/published builds have no .git, so FindRepoRoot falls back to the launch
// CWD (SSG points that at a runtime persistence dir with no KMLs). The KMLs are
// copied next to the exe on publish (see SwimServer.csproj), so if the resolved
// root has none, use the app base dir where they were staged — otherwise the ERAM
// video map silently 404s and never renders.
if (!Directory.EnumerateFiles(repoRoot, "*.kml").Any()
    && Directory.EnumerateFiles(AppContext.BaseDirectory, "*.kml").Any())
{
    repoRoot = AppContext.BaseDirectory;
    Console.WriteLine($"[kml] no .git root; serving KML from app base dir {repoRoot}");
}

// DGScope port (dstars-port) served same-origin at /dscope so its host page can reach /api/stars
// (video maps) and /dstars (target feed) without CORS. Static files straight off the source tree.
var dscopeDir = Path.GetFullPath(Path.Combine(repoRoot, "dstars-port"));
if (Directory.Exists(dscopeDir))
{
    var dscopeProvider = new Microsoft.Extensions.FileProviders.PhysicalFileProvider(dscopeDir);
    var dscopeTypes = new Microsoft.AspNetCore.StaticFiles.FileExtensionContentTypeProvider();
    dscopeTypes.Mappings[".otf"] = "font/otf";
    dscopeTypes.Mappings[".geojson"] = "application/geo+json";
    app.UseDefaultFiles(new DefaultFilesOptions
    {
        FileProvider = dscopeProvider,
        RequestPath = "/dscope",
        DefaultFileNames = new List<string> { "index.html" },
    });
    app.UseStaticFiles(new StaticFileOptions
    {
        FileProvider = dscopeProvider,
        RequestPath = "/dscope",
        ContentTypeProvider = dscopeTypes,
        OnPrepareResponse = ctx => ctx.Context.Response.Headers["Cache-Control"] = "no-store",
    });
    Console.WriteLine($"[dscope] DGScope port served at /dscope/ from {dscopeDir}");
}

// NEXRAD tile proxy HTTP client (declared early so route classes can capture)
var nexradHttp = new HttpClient { Timeout = TimeSpan.FromSeconds(10) };
nexradHttp.DefaultRequestHeaders.UserAgent.ParseAdd("SwimReader/1.0");

// SFDPS callsign / squawk indices — declared early so ServerContext can capture
// (rebuilt every 5s by csIndexTimer below). Closures over the variables read the
// current dictionary reference each call.
var csIndex = new Dictionary<string, List<FlightState>>();
var sqIndex = new Dictionary<string, List<FlightState>>();

// Build the shared ServerContext that gets passed to each route registrar.
// Helper local functions (SendSnapshot, LookupPoint, LookupAirport,
// ResolveRoute) are forward-referenceable here because top-level local functions
// are hoisted across the entire compilation unit.
var serverCtx = new ServerContext
{
    Flights = flights,
    Clients = clients,
    Stats = stats,
    JsonOpts = jsonOpts,
    Dirty = _dirty,
    XmlElements = xmlElements,
    XmlSampleStore = xmlSampleStore,
    NameValueKeys = nameValueKeys,
    ClearanceLog = clearanceLog,
    AltitudeLog = altitudeLog,
    StddsMessageCounts = stddsMessageCounts,
    StddsSamples = stddsSamples,
    Asdex = asdex,
    Tdls = tdls,
    Tais = tais,
    Tfms = tfms,
    Tfdm = tfdm,
    Itws = itws,
    Tbfm = tbfm,
    Flow = tbfm.Configured ? flowRecorder : null,
    Ctl = ctlRecorder,
    Arrivals = arrivalWatch,
    PostOps = postOps,
    DemandHistory = demandHistory,
    FcaHistory = fcaHistory,
    ArtccBounds = artccBounds,
    FindAirport = airportDir.Find,
    Rvr = apdsRvr,
    Datis = datis,
    StddsStatus = stddsStatus,
    Stars = stars,
    EramRecorder = eramRecorder,
    ReplayServer = replayServer,
    SectorTracker = sectorTracker,
    Airspace = airspaceBridge,
    EramAirspace = eramAirspace,
    NexradStations = nexradStations,
    WebRootPath = builder.Environment.WebRootPath,
    HistoryDir = historyDir,
    TdlsHistoryDir = tdlsHistoryDir,
    RepoRoot = repoRoot,
    VnasFixRules = vnas.FixRules,
    SectorFreqs = vnas.SectorFreqs,
    TraconIds = vnas.TraconIds,
    GetNasr = () => nasrData,
    RouteCache = routeCache,
    SendSnapshot = c => SendSnapshot(c),
    LookupPoint = (ident, near, nasr) => NasrService.LookupPoint(ident, near, nasr),
    LookupAirport = (code, nasr) => NasrService.LookupAirport(code, nasr),
    ResolveRoute = (text, origin, dest, nasr) => NasrService.ResolveRoute(text, origin, dest, nasr),
    NexradHttp = nexradHttp,
};

// Fused NAS index. Takes the context, so it is built right after it and assigned back in.
serverCtx.Nas = new NasFusion(serverCtx);
serverCtx.NasStream = new NasStream(serverCtx.Nas);

// Reverse proxy: /dstars/* → SwimReader.Server on port 5000
DgScopeRoutes.Register(app, serverCtx);

// Static page handlers + legacy ".html → clean URL" redirects
StaticRoutes.Register(app, serverCtx);
// ASDE-X: directory + scope page + /asdex/ws/{airport} WebSocket + /api/asdex/* REST
AsdexRoutes.Register(app, serverCtx);

// TDLS: directory + airport detail + /tdls/ws/{airport} WebSocket + /api/tdls/* REST
TdlsRoutes.Register(app, serverCtx);

// TAIS: directory + facility detail + /tais/ws/{facility} WebSocket + /api/tais/* REST
TaisRoutes.Register(app, serverCtx);

// Scratchpad collector: /scratchpads page + /api/scratchpads (TAIS controller data + SFDPS route)
ScratchpadRoutes.Register(app, serverCtx);
HeatmapRoutes.Register(app, serverCtx, replayDir);   // /heatmap: per-facility traffic dot maps from replay recordings

// TFMS: WebSocket flight + TMI streams + /api/tfms/* REST
TfmsRoutes.Register(app, serverCtx);
// TSD route data: ATCSCC reroutes, Playbook, CDRs, preferred routes (public fly.faa.gov data)
var faaRoutes = new FaaRouteService(Path.Combine(Directory.GetCurrentDirectory(), "faa-routes"), () => nasrData);
faaRoutes.Start();
RerouteRoutes.Register(app, serverCtx, faaRoutes);
TfdmRoutes.Register(app, serverCtx);
TbfmRoutes.Register(app, serverCtx);

// ITWS: terminal weather products page + /itws/ws WebSocket + /api/itws/* REST
ItwsRoutes.Register(app, serverCtx);

// STARS: facility picker + scope page + /api/stars/* vNAS profile REST
StarsRoutes.Register(app, serverCtx);

// ERAM: /ws snapshot/batch WebSocket + /api/event-xml + /api/flights + /api/stats
EramRoutes.Register(app, serverCtx);
EdstRoutes.Register(app, serverCtx, faaRoutes);   // /eram/edst: D-side Aircraft List and Departure List
FdioRoutes.Register(app, serverCtx);   // /fdio: FDIO strip printer and terminal
AirspaceRoutes.Register(app, serverCtx);
NotamRoutes.Register(app, serverCtx, notams);   // /api/notams: SWIM NOTAMs for the EDST NOTAMS view
WxRoutes.Register(app, serverCtx);   // /api/wx: SIGMETs, CWAs and winds aloft from AWC for the EDST SIG and WIND views

// /api/track/{callsign} — aggregate one callsign across all sources (mobile track page)
TrackRoutes.Register(app, serverCtx);

// Telegram bot — follow a flight over inflight free-messaging wifi (Track-a-Flight over Telegram).
// Enabled only when TELEGRAM_BOT_TOKEN is set (create the bot via @BotFather).
var telegramToken = Environment.GetEnvironmentVariable("TELEGRAM_BOT_TOKEN");
if (!string.IsNullOrWhiteSpace(telegramToken))
    new TelegramBridge(telegramToken, serverCtx).Start();

// NASR data endpoints under /api/nasr/* and /api/route/{gufi}
NasrRoutes.Register(app, serverCtx);

// Fused NAS picture: /api/nas/stats + /api/nas/targets (operator-gated bulk dumps)
NasRoutes.Register(app, serverCtx);

// Debug / introspection endpoints under /api/debug/*
DebugRoutes.Register(app, serverCtx);

// NEXRAD tile proxy + METAR fetch + KML files
MiscRoutes.Register(app, serverCtx);

// Airport Operations board (/airport) — NASR runways + METAR, see AirportOpsRoutes
AirportOpsRoutes.Register(app, serverCtx);
// Tower information display (/ids/{apt}), see IdsRoutes. Shelved 2026-12-21: not registered.
if (!IdsRoutes.Shelved) IdsRoutes.Register(app, serverCtx);
// Departure Spacing Program tower screen (/dsp/{apt}), a period replica, see DspRoutes
DspRoutes.Register(app, serverCtx);
// APDS runway visual range + ISMC STDDS link status
StddsRoutes.Register(app, serverCtx);

// STARS NEXRAD single-radar product proxy (per-station GIF from NWS).
NexradStarsRoutes.Register(app, serverCtx);

// STARS profile XML loader — serves DGScope-format XML to the web port
// so per-facility colors, brightness, ColorTable, etc. apply.
StarsProfileRoutes.Register(app, serverCtx);

// (ASDE-X / TDLS / TAIS / TFMS REST endpoints are registered above by their feature routes.)

// Flight history search and retrieval
HistoryRoutes.Register(app, serverCtx);

// Flight-sim route finder (dispatch) — real flights by route/airline/type
DispatchRoutes.Register(app, serverCtx);
SimbriefRoutes.Register(app, serverCtx);
StorageRoutes.Register(app);   // per-dataset retention + disk use (home page STORAGE card)   // SimBrief shared-variant list for the Route Finder

// History symbol: matches client getSymbolChar() logic
static char GetHistSym(FlightState f)
{
    if (!string.IsNullOrEmpty(f.Callsign) && f.ReportedAltitude is <= 23000) return '\u2022'; // •
    if (!string.IsNullOrEmpty(f.Callsign)) return '\\';  // Correlated Beacon
    if (!string.IsNullOrEmpty(f.Squawk)) return '/';      // Uncorrelated Beacon
    return '+';                                             // Primary only
}

// Radar fix time from <position positionTime="...">, as UTC.
static bool TryParseFixTime(System.Xml.Linq.XElement pos, out DateTime fixUtc)
{
    fixUtc = default;
    var ptAttr = pos.Attribute("positionTime")?.Value;
    return ptAttr is not null &&
        DateTime.TryParse(ptAttr, System.Globalization.CultureInfo.InvariantCulture,
            System.Globalization.DateTimeStyles.AdjustToUniversal | System.Globalization.DateTimeStyles.AssumeUniversal,
            out fixUtc);
}

static string FindRepoRoot(string start)
{
    var dir = new DirectoryInfo(start);
    while (dir != null && !Directory.Exists(Path.Combine(dir.FullName, ".git")))
        dir = dir.Parent;
    return dir?.FullName ?? start;
}

// ── Solace connection (background) ──────────────────────────────────────────

var solaceReady = new TaskCompletionSource();

// SFDPS egress sat at ~35 msg/s against ~85 msg/s of ingress with the queue pinned at its limit
// and ~150k messages expiring per bucket, while our handler was 95% idle and ack tuning changed
// nothing — the ceiling is per-session, below the application. A Solace queue is
// competing-consumers, so N bound flows drain N x faster with no duplication: each message is
// delivered to exactly one of them.
var sfdpsReceivers = Math.Clamp(
    int.TryParse(Environment.GetEnvironmentVariable("SFDPS_FLOWS"), out var _rx) ? _rx : 3, 1, 8);
// Declared up front so /api/feed can show the flow count beside the lag — "lag never drains
// while busyPct is low" means raise this, so the current value belongs next to the symptom.
FeedHealth.Register("SFDPS", sfdpsReceivers);
// Processing stays single-threaded. The handler is ~1.4 ms, so one thread sustains ~700 msg/s —
// far above what we need — and FlightState keeps the serialization its mutation logic assumes.
var sfdpsProcessGate = new object();

void RunSfdpsReceiver(int receiverIndex)
{
    var tag = sfdpsReceivers == 1 ? "Solace" : $"Solace#{receiverIndex}";
    try
    {
        while (true)
        {
            try
            {
                using var context = ContextFactory.Instance.CreateContext(new ContextProperties(), null);
                var sessionProps = new SessionProperties
                {
                    Host = host, VPNName = vpn, UserName = user, Password = pass,
                    ReconnectRetries = 100,
                    ReconnectRetriesWaitInMsecs = 5000,
                    SSLValidateCertificate = false,
                    // FAA SCDS requires data compression ("the only authorized method for
                    // obtaining SCDS data products"). Use the minimum level — the consumer
                    // only decompresses, and inflate cost is the same at any level, so 1
                    // satisfies the requirement with the least broker/wire overhead.
                    CompressionLevel = 1,
                    // Room to absorb a burst while the dispatch thread is briefly suspended.
                    SocketReceiveBufferSizeInBytes = SolaceTuning.ReceiveBufferBytes
                };

                using var session = context.CreateSession(sessionProps, null,
                    (_, e) => Console.WriteLine($"[Solace] {e.Event} - {e.Info}"));

                var rc = session.Connect();
                if (rc != ReturnCode.SOLCLIENT_OK)
                {
                    Console.Error.WriteLine($"[Solace] Connect returned {rc}, retrying...");
                    solaceReady.TrySetResult();
                    Thread.Sleep(10000);
                    continue;
                }

                Console.WriteLine($"[{tag}] Connected to SFDPS");
                stats.Connected = true;
                Interlocked.Exchange(ref lastMessageTicks, DateTime.UtcNow.Ticks);
                // Own clock, so one dead flow is still detected while its siblings are busy.
                var myLastMsgTicks = DateTime.UtcNow.Ticks;

                var solQueue = ContextFactory.Instance.CreateQueue(queue);
                using var flow = session.CreateFlow(
                    SolaceTuning.Flow(), solQueue, null,
                    (_, msgArgs) =>
                    {
                        using var m = msgArgs.Message;
                        using var h = FeedHealth.Track("SFDPS", m);
                        Interlocked.Exchange(ref myLastMsgTicks, DateTime.UtcNow.Ticks);
                        lock (sfdpsProcessGate) { h.Locked(); ProcessMessage(m); }
                    },
                    (_, flowArgs) => Console.WriteLine($"[Flow] {flowArgs.Event} - {flowArgs.Info}"));

                flow.Start();
                Console.WriteLine($"[{tag}] Listening on queue ({receiverIndex + 1} of {sfdpsReceivers})");
                solaceReady.TrySetResult();

                // Self-monitor: poll for stale connection every 10s, reconnect after 90s silence
                while (true)
                {
                    Thread.Sleep(10000);
                    var silence = (DateTime.UtcNow - new DateTime(Interlocked.Read(ref myLastMsgTicks), DateTimeKind.Utc)).TotalSeconds;
                    if (silence > 90)
                    {
                        Console.WriteLine($"[{tag}] No messages for {silence:F0}s — connection stale, reconnecting");
                        break;
                    }
                }

                stats.Connected = false;
                // Explicit disconnect before using-block disposal
                try { session.Disconnect(); } catch (Exception ex) { Console.WriteLine($"[{tag}] Disconnect: {ex.Message}"); }
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine($"[{tag}] Error: {ex.Message}");
                solaceReady.TrySetResult();
            }

            FeedHealth.NoteReconnect("SFDPS");
            Console.WriteLine($"[{tag}] Reconnecting in 10 seconds...");
            Thread.Sleep(10000);
        }
    }
    // Cleanup() tears down the whole ContextFactory, so only the last receiver out may call it —
    // and since these run for process lifetime, nobody does.
    finally { }
}

// ── Flight state cache (persist across restarts) ─────────────────────────────

var cacheDir = Path.Combine(Directory.GetCurrentDirectory(), "flight-cache");
var cacheJsonOpts = new JsonSerializerOptions
{
    PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
    DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
};

// ── Flight history persistence (save purged flights to daily JSONL files) ─────
// History budget: keep total disk usage under 85%. Calculated dynamically each cleanup cycle.
var historyJsonOpts = new JsonSerializerOptions
{
    PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
    DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
};

// A cache too old to resume from still holds flights that were never archived (the purge timer
// archives a flight when it expires, and these expired while we were down), so they go straight
// to the history files instead of being dropped.
FlightCacheService.Load(flights, cacheDir, cacheJsonOpts,
    archiveStale: f => FlightHistoryService.Save(f, historyDir, historyJsonOpts));
sectorTracker.Load(cacheDir);
airspaceBridge.SetCacheDir(cacheDir);
airspaceBridge.Load(cacheDir);
airspaceBridge.Saa.Load(cacheDir, DateTime.UtcNow);
tbfm.SetCacheDir(cacheDir);
tbfm.LoadAdaptation(cacheDir);   // TBFM publishes adaptation rarely; keep what we've seen
flowRecorder.LoadPending(cacheDir);   // metered flights still in the air when we stopped
tfms.Advisories.Load(cacheDir, DateTime.UtcNow);   // TMI advisories: a program is advised once and lasts hours
ctlRecorder.LoadPending(cacheDir);    // controlled flights not yet departed when we stopped
postOps.LoadPending(cacheDir);        // legs still open when we stopped
tfms.Products.Load(cacheDir, DateTime.UtcNow);   // deicing and reroute amendments are sent once each
tfms.LoadParked(cacheDir);            // planned flights TFMS may not mention again before they go
demandHistory.LoadPending(cacheDir);  // forecasts for hours that have not happened yet

// Initialize flight pinning (server-side persistence of user-protected flights)
FlightPinService.Initialize(historyDir, historyJsonOpts);

// (Per-service cleanup removed — PersistenceBudget enforces a single shared cap.)

// Shutdown work is registered once, in priority order, further down — see GracefulShutdown.
// Every second spent stopping is a second nothing is bound to the SCDS queues, and they hold
// well under a second of traffic.
var lifetime = app.Services.GetRequiredService<IHostApplicationLifetime>();

// Only the host that owns the SWIM queues may consume them — a second consumer
// silently splits the feed rather than duplicating it (see FeedGuard).
FeedGuard.Evaluate();
FeedHealth.Start();
// Warm the TDLS callsign index now rather than on the first search. Building it on demand meant the
// first all-days query after every restart fell back to a full scan (~5 s) while it loaded, and
// raced the index rebuild's own disk writes. It builds on a background thread either way.
TdlsCallsignIndex.EnsureBuilt(tdlsHistoryDir);
TdlsGateIndex.Start(tdlsHistoryDir, historyDir);
if (FeedGuard.LiveFeed)
{
    // Background so a Solace receiver hung inside the SDK can't keep the process
    // alive and block the watchdog's graceful restart (observed: feed dead for hours).
    for (int i = 0; i < sfdpsReceivers; i++)
    {
        var idx = i;
        new Thread(() => RunSfdpsReceiver(idx))
        { IsBackground = true, Name = $"SolaceReceiver{idx}" }.Start();
    }
    Console.WriteLine($"[Solace] {sfdpsReceivers} receiver(s) on the SFDPS queue");
    asdex.Start();
    tfms.Start();
    tfdm.Start();
    itws.Start();
    tbfm.Start();
    notams.Start();
}
else
{
    // Nothing will signal this, and startup waits on it further down.
    solaceReady.TrySetResult();
}
// vNAS/STARS adaptation is an HTTPS poll, not a SWIM queue — always safe to run.
stars.Start();

// Per-facility radar reference points, for weighting how accurate a reported position is when
// several facilities publish the same airplane (NasFusion.PosSigmaNm).
//
// The feed-id resolution is the same rule StarsRoutes applies and exists for the same reason:
// vNAS calls Palm Beach TRACON PBI while TAIS publishes it as DJT, and the fused index only ever
// sees the feed id. Keying on vNAS's id alone silently drops the range term for that facility -
// which is precisely the mismatch that once made PBI read as a dead facility on the picker.
var radarRefTimer = new Timer(async _ =>
{
    try
    {
        await stars.RefreshRadarRefsAsync((facilityId, internalAirports) =>
        {
            var known = new HashSet<string>(tais.LiveFacilities(), StringComparer.OrdinalIgnoreCase);
            if (known.Count == 0 || known.Contains(facilityId)) return facilityId;
            var hits = internalAirports
                .Where(a => !string.Equals(a, facilityId, StringComparison.OrdinalIgnoreCase)
                         && known.Contains(a))
                .ToArray();
            return hits.Length == 1 ? hits[0] : facilityId;
        });
    }
    catch (Exception ex) { Console.Error.WriteLine($"[STARS] radar refs: {ex.Message}"); }
}, null, TimeSpan.FromMinutes(2), TimeSpan.FromHours(24));
_ = eramAirspace.RunAsync();

// ── ASDE-X enrichment: merge SFDPS + TDLS flight data into surface tracks ───
// (csIndex/sqIndex declared above so ServerContext can capture; rebuilt below)
var csIndexTimer = new Timer(_ =>
{
    try
    {
        var csIdx = new Dictionary<string, List<FlightState>>();
        var sqIdx = new Dictionary<string, List<FlightState>>();
        foreach (var f in flights.Values)
        {
            if (f.FlightStatus == "CANCELLED") continue;
            if (f.Callsign is not null)
            {
                if (!csIdx.TryGetValue(f.Callsign, out var csList))
                    csIdx[f.Callsign] = csList = new List<FlightState>();
                csList.Add(f);
            }
            // Squawk index: assigned squawk is more stable (controller-assigned),
            // fallback to received squawk. Skip 1200 (VFR) and 0000.
            var sq = f.AssignedSquawk ?? f.Squawk;
            if (sq is not null && sq != "1200" && sq != "0000")
            {
                if (!sqIdx.TryGetValue(sq, out var sqList))
                    sqIdx[sq] = sqList = new List<FlightState>();
                sqList.Add(f);
            }
        }
        csIndex = csIdx;
        sqIndex = sqIdx;
    }
    catch { /* best-effort */ }
}, null, TimeSpan.Zero, TimeSpan.FromSeconds(5));

// Match route against a pattern→code map; returns first matching code or null
string? MatchFixRules(IEnumerable<KeyValuePair<string, string>> fixRules, string[] routeTokens, HashSet<string> routeSet)
{
    foreach (var (pattern, code) in fixRules)
    {
        var patTokens = pattern.Split(new[] { ' ', '.' }, StringSplitOptions.RemoveEmptyEntries);
        var allMatch = true;
        foreach (var pt in patTokens)
        {
            var ptClean = pt.TrimEnd('#');
            if (ptClean != pt)
            {
                if (!routeSet.Contains(ptClean) && !routeTokens.Any(rt => rt.StartsWith(ptClean))) { allMatch = false; break; }
            }
            else
            {
                if (!routeSet.Contains(pt)) { allMatch = false; break; }
            }
        }
        if (allMatch) return code;
    }
    return null;
}

// Resolve departure gate code: vNAS fixRules → destination fallback
string? ResolveGateCode(string airport, string? route, string? destination)
{
    if (route is null) return null;

    var routeUpper = route.ToUpperInvariant();
    var routeTokens = routeUpper.Split(new[] { ' ', '.' }, StringSplitOptions.RemoveEmptyEntries);
    var routeSet = new HashSet<string>(routeTokens);
    foreach (var rt in routeTokens)
    {
        var stripped = rt.TrimEnd('0', '1', '2', '3', '4', '5', '6', '7', '8', '9');
        if (stripped.Length > 0 && stripped.Length != rt.Length) routeSet.Add(stripped);
    }

    // vNAS fix rules (auto-fetched from data-api.vnas.vatsim.net) — the sole source of gate codes.
    if (vnas.FixRules.TryGetValue(airport, out var vnasRules) && vnasRules.Count > 0)
    {
        var result = MatchFixRules(vnasRules, routeTokens, routeSet);
        if (result is not null) return result;
    }

    // Fallback: destination FAA LID (strip leading K/P for US airports)
    if (destination is null) return null;
    var dest = destination;
    if (dest.Length == 4 && (dest[0] == 'K' || dest[0] == 'P')) dest = dest[1..];
    return dest;
}

asdex.OnEnrich = (track) =>
{
    // Clear enrichment fields (re-derived each cycle)
    track.FpOrigin = null; track.FpDestination = null; track.FpStar = null; track.FpRoute = null;
    track.TdlsGate = null; track.TdlsRunway = null; track.GateCode = null;

    // Path 1: SFDPS via sfdpsGufi (direct O(1) lookup)
    FlightState? fp = null;
    if (track.SfdpsGufi is not null)
        flights.TryGetValue(track.SfdpsGufi, out fp);

    // Path 2: SFDPS via callsign (index lookup)
    // Airlines reuse callsigns for turnover legs (e.g., DAL123 ORD→IAD then IAD→DFW).
    // Disambiguate with multiple signals; prefer the leg that actually matches this airport.
    if (fp is null && track.Callsign is not null && csIndex.TryGetValue(track.Callsign, out var candidates))
    {
        bool sqMatch(FlightState f) => track.Squawk is not null
            && !string.IsNullOrEmpty(f.Squawk) && f.Squawk == track.Squawk;
        bool originMatch(FlightState f) =>
            string.Equals(f.Origin, track.Airport, StringComparison.OrdinalIgnoreCase);
        bool destMatch(FlightState f) =>
            string.Equals(f.Destination, track.Airport, StringComparison.OrdinalIgnoreCase);
        bool airportMatch(FlightState f) => originMatch(f) || destMatch(f);
        bool adDestMatch(FlightState f) => track.AdDestination is not null
            && string.Equals(f.Destination, track.AdDestination, StringComparison.OrdinalIgnoreCase);
        bool adDepMatch(FlightState f) => track.AdDeparture is not null
            && string.Equals(f.Origin, track.AdDeparture, StringComparison.OrdinalIgnoreCase);
        bool hasPosition(FlightState f) => f.Latitude != 0 && f.Longitude != 0;

        // Priority 1: squawk + airport match (origin or destination) — strongest signal
        fp = candidates.Where(f => sqMatch(f) && airportMatch(f))
                       .OrderByDescending(f => f.LastSeen).FirstOrDefault();
        // Priority 2: origin matches AND ADS-B destination matches FP destination (departure leg)
        fp ??= candidates.FirstOrDefault(f => originMatch(f) && adDestMatch(f));
        // Priority 3: destination matches AND ADS-B origin matches FP origin (arrival leg)
        fp ??= candidates.FirstOrDefault(f => destMatch(f) && adDepMatch(f));
        // Priority 4: airport matches AND flight has a live radar position (active leg)
        fp ??= candidates.Where(f => airportMatch(f) && hasPosition(f))
                         .OrderByDescending(f => f.LastSeen).FirstOrDefault();
        // Priority 5: airport matches at all (origin first, then destination)
        fp ??= candidates.Where(originMatch).OrderByDescending(f => f.LastSeen).FirstOrDefault();
        fp ??= candidates.Where(destMatch).OrderByDescending(f => f.LastSeen).FirstOrDefault();
        // Priority 6: squawk match + has live position (callsign+squawk reuse but currently flying)
        fp ??= candidates.Where(f => sqMatch(f) && hasPosition(f))
                         .OrderByDescending(f => f.LastSeen).FirstOrDefault();
        // No further fallback. A callsign-only match without airport/squawk/position context
        // is more likely wrong than right (callsign reuse for back-to-back legs). Leave fp null
        // and let TFMS/AD data fill destination — better to show no destination than the wrong one.
    }

    // Path 2a: SFDPS via squawk (beacon code index)
    // Catches tracks where callsign lookup failed or matched the wrong turnaround leg,
    // and unknown targets that only have a transponder code (no callsign from SMES).
    // Pre-departure aircraft on the ground squawk their assigned code before getting a callsign tag.
    // Squawk codes are NOT globally unique — multiple ARTCCs can assign the same code.
    // Filter by origin/destination match or geographic proximity (<200nm) to avoid cross-country false matches.
    if (fp is null && track.Squawk is not null && track.Squawk != "1200"
        && sqIndex.TryGetValue(track.Squawk, out var sqCandidates))
    {
        bool isNearby(FlightState f) =>
            f.Latitude is double flat && f.Longitude is double flon && flat != 0 &&
            NasrService.HaversineNm(track.Latitude, track.Longitude, flat, flon) < 200;
        bool matchesAirport(FlightState f) =>
            string.Equals(f.Origin, track.Airport, StringComparison.OrdinalIgnoreCase) ||
            string.Equals(f.Destination, track.Airport, StringComparison.OrdinalIgnoreCase);
        bool matchesAdDest(FlightState f) => track.AdDestination is not null
            && string.Equals(f.Destination, track.AdDestination, StringComparison.OrdinalIgnoreCase);
        bool matchesAdDep(FlightState f) => track.AdDeparture is not null
            && string.Equals(f.Origin, track.AdDeparture, StringComparison.OrdinalIgnoreCase);

        // Best: this airport AND ADS-B endpoints match (very strong signal)
        fp = sqCandidates.FirstOrDefault(f => matchesAirport(f) && (matchesAdDest(f) || matchesAdDep(f)));
        // Next: this airport matches origin or destination — pick most recent
        fp ??= sqCandidates.Where(matchesAirport).OrderByDescending(f => f.LastSeen).FirstOrDefault();
        // Fallback: nearby flight (within 200nm — same region, not across the US)
        fp ??= sqCandidates.Where(isNearby).OrderByDescending(f => f.LastSeen).FirstOrDefault();
    }

    // Apply SFDPS flight plan data
    if (fp is not null)
    {
        track.FpDestination = fp.Destination;
        track.FpOrigin = fp.Origin;
        track.FpStar = fp.STAR;
        track.FpRoute = fp.Route;
        // SFDPS aircraft type fills gaps where SMES didn't provide one
        if (track.AircraftType is null && fp.AircraftType is not null)
            track.AircraftType = fp.AircraftType;
        // If SFDPS matched via squawk, propagate callsign to ASDE-X track
        if (track.Callsign is null && fp.Callsign is not null)
            track.Callsign = fp.Callsign;
    }

    // Path 2b: TFMS via callsign (fills gaps SFDPS doesn't have — route, STAR, ETA)
    // Prefer the leg whose origin or destination matches this airport, to avoid
    // matching the wrong reused-callsign leg (e.g., RPA3477 EWR→PIT vs SFO leg).
    // Only consult TFMS while the track is still missing data TFMS can supply.
    // OnEnrich runs for every track on every 1s flush; the FindByCallsign
    // airport-preference scan is O(n) over all TFMS flights, so re-running it for
    // already-enriched tracks dominated CPU (one full core). Once these fields are
    // filled the lookups are no-ops anyway — skipping them is behavior-preserving.
    if (track.Callsign is not null &&
        (track.FpRoute is null || track.FpDestination is null ||
         track.FpOrigin is null || track.FpStar is null || track.AircraftType is null))
    {
        var tfmsFlight = tfms.FindByCallsign(track.Callsign, track.Airport);
        if (tfmsFlight is not null)
        {
            if (track.FpDestination is null && tfmsFlight.ArrArpt is not null)
                track.FpDestination = tfmsFlight.ArrArpt;
            if (track.FpOrigin is null && tfmsFlight.DepArpt is not null)
                track.FpOrigin = tfmsFlight.DepArpt;
            if (track.FpStar is null && tfmsFlight.Star is not null)
                track.FpStar = tfmsFlight.Star;
            if (track.FpRoute is null && tfmsFlight.RouteOfFlight is not null)
                track.FpRoute = tfmsFlight.RouteOfFlight;
            // TFMS aircraft type fills gaps where SMES didn't provide one
            if (track.AircraftType is null && tfmsFlight.AircraftType is not null)
                track.AircraftType = tfmsFlight.AircraftType;
        }
    }

    // Path 3: TDLS via airport + callsign
    if (track.Callsign is not null)
    {
        var tdlsData = tdls.FindAircraft(track.Airport, track.Callsign);
        if (tdlsData.HasValue)
        {
            track.TdlsGate = tdlsData.Value.gate;
            track.TdlsRunway = tdlsData.Value.runway;
            if (track.FpDestination is null)
                track.FpDestination = tdlsData.Value.destination;
        }
    }

    // Resolve gate code: fix map match → best available destination as FAA LID
    // Uses track.FpRoute (populated from SFDPS or TFMS) so rules match regardless of data source
    track.GateCode = ResolveGateCode(track.Airport, track.FpRoute, track.FpDestination ?? track.AdDestination);
};

// Save flight cache periodically (every 5 minutes)
// Every 15 min (was 5): the cache is a ~78 MB write burst each time — less often = less SD-card
// I/O pressure. Shutdown still saves the cache, so the worst-case loss window is just longer.
// Every 5 minutes, not 15: the shutdown save is usually abandoned at the budget (serializing
// ~12k flights takes longer than the queue can afford to go unbound), so the periodic save is
// what the cache actually is. Five minutes of lost flight state is refilled by the live feed.
var cacheTimer = new Timer(_ => FlightCacheService.Save(flights, cacheDir, cacheJsonOpts), null, TimeSpan.FromMinutes(5), TimeSpan.FromMinutes(5));

// Purge stale flights every 60 seconds
var purgeTimer = new Timer(_ =>
{
    var cutoff = DateTime.UtcNow.AddMinutes(-60);
    var poCutoff = DateTime.UtcNow.AddMinutes(-3);
    foreach (var (gufi, f) in flights)
    {
        if (f.LastSeen < cutoff && !FlightRetention.KeepProposed(f, DateTime.UtcNow))
        {
            flights.TryRemove(gufi, out FlightState? _);
            eramRecorder.RecordRemove(new { gufi }, DateTime.UtcNow);
            Broadcast(new WsMsg("remove", new { gufi }));
            // Persist to daily history file before discarding. Grab the live TDLS gate now —
            // the route finder searches this history days later, long after TDLS forgets it.
            var histTd = tdls.FindAircraft(f.Origin ?? "", f.Callsign ?? "");
            var histGt = tfms.GateTimesFor(f.Callsign ?? "", f.Origin);
            Task.Run(() => FlightHistoryService.Save(f, historyDir, historyJsonOpts, histTd?.gate, histTd?.runway, histGt));
            aircraftDb.Observe(f);
        }
        // Expire point-out data after 3 minutes (SFDPS doesn't send clear signals)
        // Also clear legacy data with no timestamp (e.g. from cache before this fix)
        else if ((f.PointoutOriginatingUnit is not null || f.PointoutReceivingUnit is not null)
                 && (!f.PointoutTimestamp.HasValue || f.PointoutTimestamp.Value < poCutoff))
        {
            f.PointoutOriginatingUnit = null;
            f.PointoutReceivingUnit = null;
            f.PointoutTimestamp = null;
        }
    }

    // Early-retire stale duplicate GUFIs left behind by inter-ARTCC handoffs.
    // When an aircraft crosses an ARTCC boundary it briefly exists as two GUFIs (one per
    // center). After the handoff the old center stops sending its GUFI, which then sits frozen
    // for the full 60 min above. If a same-callsign sibling with the SAME origin AND destination
    // is still actively updating, drop the stale one now instead of waiting.
    //
    // Safety (must satisfy ALL): (a) a fresh canonical sibling exists with a position fix < 60s
    // old; (b) the stale GUFI has had NO position fix for > 3 min; (c) identical origin AND
    // destination; (d) no active handoff on the stale GUFI. Pseudo-tracks (TFC/BLOCK/JUMP/etc.)
    // carry no origin/destination so they are never matched. Only the older duplicate is removed
    // and the live one is always kept — this can neither create a duplicate nor drop a track that
    // is still updating. Genuinely distinct flights that share a callsign are safe too: removal
    // requires one to be 3-min stale while the other is live, which never holds for two aircraft
    // that are both actually airborne and reporting.
    var nowUtc = DateTime.UtcNow;
    // 300s stale matches the client's hide window and keeps early-retire well clear of normal
    // radar gaps. (Even if a gapped real track were retired, its same-callsign sibling keeps the
    // target on screen, so no aircraft vanishes — but 300s makes that case vanishingly rare.)
    const double freshSec = 60, staleSec = 300;
    var byCallsign = new Dictionary<string, List<KeyValuePair<string, FlightState>>>(StringComparer.OrdinalIgnoreCase);
    foreach (var kv in flights)
    {
        var f = kv.Value;
        if (f.FlightStatus != "ACTIVE") continue;
        if (string.IsNullOrEmpty(f.Callsign)) continue;
        if (!f.Latitude.HasValue) continue;
        if (string.IsNullOrEmpty(f.Origin) || string.IsNullOrEmpty(f.Destination)) continue;
        if (f.LastPositionTime == default) continue;
        if (!byCallsign.TryGetValue(f.Callsign, out var lst)) byCallsign[f.Callsign] = lst = new();
        lst.Add(kv);
    }
    int retired = 0;
    foreach (var (_, group) in byCallsign)
    {
        if (group.Count < 2) continue;
        // Canonical = the GUFI with the freshest position fix.
        var fresh = group[0];
        foreach (var g in group)
            if (g.Value.LastPositionTime > fresh.Value.LastPositionTime) fresh = g;
        if ((nowUtc - fresh.Value.LastPositionTime).TotalSeconds > freshSec) continue; // no live canonical → leave to 60-min purge
        foreach (var (gufi, f) in group)
        {
            if (gufi == fresh.Key) continue;
            if ((nowUtc - f.LastPositionTime).TotalSeconds <= staleSec) continue;       // still recent → keep
            if (!string.IsNullOrEmpty(f.HandoffEvent)) continue;                        // mid-handoff → keep
            if (!string.Equals(f.Origin, fresh.Value.Origin, StringComparison.OrdinalIgnoreCase)) continue;
            if (!string.Equals(f.Destination, fresh.Value.Destination, StringComparison.OrdinalIgnoreCase)) continue;
            // Preserve per-facility CIDs: fold the stale GUFI's computer IDs into the survivor
            // (without overwriting), so viewing from the transferring ARTCC still shows its CID
            // after the duplicate is gone.
            foreach (var cidKv in f.ComputerIds)
                fresh.Value.ComputerIds.TryAdd(cidKv.Key, cidKv.Value);
            if (flights.TryRemove(gufi, out var removed))
            {
                eramRecorder.RecordRemove(new { gufi }, nowUtc);
                Broadcast(new WsMsg("remove", new { gufi }));
                var rmTd = tdls.FindAircraft(removed.Origin ?? "", removed.Callsign ?? "");
                var rmGt = tfms.GateTimesFor(removed.Callsign ?? "", removed.Origin);
                Task.Run(() => FlightHistoryService.Save(removed, historyDir, historyJsonOpts, rmTd?.gate, rmTd?.runway, rmGt));
                aircraftDb.Observe(removed);
                retired++;
            }
        }
    }
    if (retired > 0)
        Console.WriteLine($"[Purge] Early-retired {retired} stale duplicate GUFIs (inter-ARTCC handoff leftovers)");
}, null, TimeSpan.FromSeconds(60), TimeSpan.FromSeconds(60));

// Broadcast stats every 5 seconds (clients need it); log to the journal only every ~30s to
// cut continuous journald disk writes on the SD card.
var statsLogTick = 0;
var memoryTimer = new Timer(_ => MemoryLog.Tick(), null, MemoryLog.SampleEvery, MemoryLog.SampleEvery);

var statsTimer = new Timer(_ =>
{
    var fc = flights.Count;
    if (++statsLogTick % 6 == 0)
        Console.WriteLine($"[Stats] flights={fc} proc={_procCount} nogufi={_noGufiCount}");
    Broadcast(new WsMsg("stats", stats.Snapshot(fc)));
}, null, TimeSpan.FromSeconds(5), TimeSpan.FromSeconds(5));

// Health check — log stale connection warnings, and escalate to a process restart if the
// in-thread Solace watchdog (90s graceful reconnect) fails to recover the SFDPS feed.
// Observed failure (2026-06): the receiver thread hung inside the Solace SDK during reconnect,
// so the in-thread watchdog could not heal itself and the feed sat dead for ~37h. A clean host
// stop lets systemd (Restart=always) relaunch the process for a fresh connection.
const double SfdpsRestartSilenceSec = 240;  // ~20 missed 12s update cycles; well past the 90s in-thread reconnect
var healthTimer = new Timer(_ =>
{
    // Nothing to be silent about if SFDPS was never started — no credentials, or FeedGuard
    // blocked the queue because this host doesn't own the feed. Both are the documented local
    // setup ("pages, APIs, the flight cache and replay all still work, which is what local UI
    // work needs"), and the 240s escalation below was killing exactly those instances every four
    // minutes. A no-op in production, where SFDPS_USER is set and LiveFeed is true.
    if (string.IsNullOrEmpty(user) || !FeedGuard.LiveFeed) return;

    var silence = (DateTime.UtcNow - new DateTime(Interlocked.Read(ref lastMessageTicks), DateTimeKind.Utc)).TotalSeconds;
    if (silence > 60)
        Console.WriteLine($"[HEALTH] Warning: no messages for {silence:F0}s");

    // Originally only escalated after the feed delivered ≥1 message to avoid
    // restart loops on bad credentials. Observed failure (2026-06-29): on a
    // host start the Solace SDK's Connect() call returned cleanly but no
    // messages ever arrived — the receive callback wired correctly, the feed
    // just stayed silent. ~17h of "no messages" warnings, no restart.
    // Now: escalate after long silence even with no prior delivery, capped
    // at one trip per process so systemd's Restart=always brings it back
    // clean. Restart loops on bad creds are bounded by systemd's
    // RestartSec/StartLimitInterval.
    const double SfdpsRestartSilenceSecNeverConnected = 600; // 10 min — much longer than any real reconnect
    bool everDelivered = Interlocked.CompareExchange(ref sfdpsEverDelivered, 1, 1) == 1;
    bool shouldEscalate = silence > SfdpsRestartSilenceSec
        || (silence > SfdpsRestartSilenceSecNeverConnected && !everDelivered);
    if (shouldEscalate
        && Interlocked.Exchange(ref sfdpsWatchdogTripped, 1) == 0)
    {
        Console.Error.WriteLine($"[HEALTH] SFDPS feed dead for {silence:F0}s — in-thread reconnect failed; restarting process for systemd restart.");
        try { lifetime.StopApplication(); } catch { }
        // Backstop: graceful stop can hang if the Solace receiver is stuck inside
        // the SDK. Force-exit shortly after so systemd (Restart=always) always
        // relaunches with a fresh connection — this is what failed before, leaving
        // the feed dead for ~1h49m even though the watchdog had tripped.
        new Thread(() =>
        {
            Thread.Sleep(20000);
            Console.Error.WriteLine("[HEALTH] Graceful stop did not complete in 20s — hard exit.");
            Environment.Exit(1);
        })
        { IsBackground = true }.Start();
    }
}, null, TimeSpan.FromSeconds(60), TimeSpan.FromSeconds(60));

// ── NASR data (background download + parse) ─────────────────────────────────
async Task LoadNasr()
{
    var newData = await NasrService.LoadAsync(nasrData);
    if (newData is not null)
    {
        nasrData = newData;
        routeCache.Clear();
    }
}

Task.Run(async () =>
{
    try { await LoadNasr(); }
    catch (Exception ex) { Console.WriteLine($"[NASR] Error: {ex.Message}"); }
});

// Check for new NASR cycle every 24 hours
var nasrTimer = new Timer(async _ =>
{
    try { await LoadNasr(); }
    catch (Exception ex) { Console.WriteLine($"[NASR] Update check error: {ex.Message}"); }
}, null, TimeSpan.FromHours(24), TimeSpan.FromHours(24));

// Aircraft database — persist accumulated observations every 2 minutes (rewrite only if changed).
var aircraftSaveTimer = new Timer(_ => aircraftDb.Save(), null, TimeSpan.FromMinutes(2), TimeSpan.FromMinutes(2));

// Batch broadcast timers — flush dirty flights to all connected clients
var batchTimer = new Timer(_ => FlushDirtyBatch(_dirty), null, TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(1));
// One flight per airplane across the centers' copies, and its lifecycle; see FlightGroups.
var flightGroupTimer = new Timer(_ =>
{
    try
    {
        var nasrNow = nasrData;
        FlightGroups.Apply(flights.Values, DateTime.UtcNow, nasrNow is null ? null
            : id => AirportOpsRoutes.Lookup(nasrNow, id) is { } a ? (a.Lat, a.Lon, a.ElevFt) : null);
    }
    catch (Exception ex) { Console.Error.WriteLine($"[GROUPS] {ex.GetType().Name}: {ex.Message}"); }
}, null, TimeSpan.FromSeconds(5), TimeSpan.FromSeconds(5));

// Holding and landing detection over every positioned flight with a destination; see ArrivalWatch.
var arrivalWatchTimer = new Timer(_ =>
{
    try
    {
        var nasrNow = nasrData;
        if (nasrNow is null) return;
        var now = DateTime.UtcNow;
        var samples = new List<ArrivalWatch.Sample>();
        foreach (var f in flights.Values)
        {
            if (f.Latitude is not { } lat || f.Longitude is not { } lon || string.IsNullOrEmpty(f.Callsign)
                || string.IsNullOrEmpty(f.Destination) || f.LastPositionTime == default) continue;
            if (now - f.LastPositionTime > TimeSpan.FromMinutes(20)) continue;
            if (LaddService.IsBlocked(f.Callsign, f.Registration, f.ModeSCode)) continue;
            var fix = f.PositionFixTime != default ? f.PositionFixTime : f.LastPositionTime;
            samples.Add(new ArrivalWatch.Sample(f.Callsign, f.Destination, lat, lon, f.ReportedAltitude,
                f.GroundSpeed, f.TrackVelocityX, f.TrackVelocityY, fix,
                string.Equals(f.FlightStatus, "COMPLETED", StringComparison.OrdinalIgnoreCase),
                f.Origin, f.AircraftType, f.STAR));
        }
        arrivalWatch.Update(samples, id => AirportOpsRoutes.Lookup(nasrNow, id) is { } a
            ? new ArrivalWatch.Field(a.Lat, a.Lon, a.ElevFt ?? 0) : null, now);
    }
    catch (Exception ex) { Console.Error.WriteLine($"[ARRWATCH] {ex.GetType().Name}: {ex.Message}"); }
}, null, TimeSpan.FromSeconds(20), TimeSpan.FromSeconds(10));

// Per-sector tracker: snapshot every minute so closed sectors still show on
// the /sectors timeline. Transition counts accrue lazily via ProcessFlight.
// Persist after each snapshot so the rolling 24h history survives a restart
// (sfdps-eram auto-deploys would otherwise wipe the ring buffer each push).
var sectorTrackerTimer = new Timer(_ =>
{
    try
    {
        sectorTracker.Snapshot(flights);
        sectorTracker.Save(cacheDir);
        airspaceBridge.Save(cacheDir);
    }
    catch (Exception ex) { Console.Error.WriteLine($"[SectorTracker] {ex.GetType().Name}: {ex.Message}"); }
}, null, TimeSpan.FromSeconds(15), TimeSpan.FromMinutes(1));

// ASDEX: flush dirty airports every 1s, purge stale tracks every 10s
var asdexBatchTimer = new Timer(_ => asdex.FlushDirty(), null, TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(1));
var asdexPurgeTimer = new Timer(_ => asdex.PurgeStaleTracks(), null, TimeSpan.FromSeconds(10), TimeSpan.FromSeconds(10));
var stddsAuxPurgeTimer = new Timer(_ => { apdsRvr.Purge(); stddsStatus.Purge(); datis.Purge(); }, null, TimeSpan.FromMinutes(5), TimeSpan.FromMinutes(5));

// TDLS: flush new messages every 1s, purge stale aircraft every 60s
var tdlsFlushTimer = new Timer(_ => tdls.FlushDirty(), null, TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(1));
var tdlsPurgeTimer = new Timer(_ => tdls.PurgeStale(), null, TimeSpan.FromSeconds(60), TimeSpan.FromSeconds(60));
var taisFlushTimer = new Timer(_ => tais.FlushDirty(), null, TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(1));
var taisPurgeTimer = new Timer(_ => tais.PurgeStaleTracks(), null, TimeSpan.FromSeconds(10), TimeSpan.FromSeconds(10));
var tfmsFlushTimer = new Timer(_ => tfms.FlushDirty(), null, TimeSpan.FromSeconds(2), TimeSpan.FromSeconds(2));
var tfmsPurgeTimer = new Timer(_ =>
{
    // Before the purge: an area is copied to the POET FCA/FEA history before TFMS's copy is dropped.
    try
    {
        var now = DateTime.UtcNow;
        fcaHistory.Record(tfms.AllFcas().Select(f => new FcaHistory.Rec(f.FcaId, f.Name, f.Type, f.Reason, f.Status, f.Facility,
            f.Start, f.End, f.FloorFt, f.CeilingFt, f.Shape, f.Points, tfms.FcaFlightCount(f.FcaId), f.LastSeen)), now);
    }
    catch (Exception ex) { Console.Error.WriteLine("[FCA] history: " + ex.Message); }
    tfms.PurgeStale(); tfms.PurgeFlow();
    tfms.Advisories.Purge(DateTime.UtcNow); tfms.Advisories.SaveIfDirty(cacheDir);
    airspaceBridge.Saa.Purge(DateTime.UtcNow); airspaceBridge.Saa.SaveIfDirty(cacheDir);
    tfms.Products.Purge(DateTime.UtcNow); tfms.Products.SaveIfDirty(cacheDir);
}, null, TimeSpan.FromSeconds(60), TimeSpan.FromSeconds(60));
var tfdmFlushTimer = new Timer(_ => tfdm.FlushDirty(), null, TimeSpan.FromSeconds(2), TimeSpan.FromSeconds(2));
var tfdmPurgeTimer = new Timer(_ => tfdm.PurgeStale(), null, TimeSpan.FromSeconds(60), TimeSpan.FromSeconds(60));
// One queue-length sample a minute per TFDM airport (the departure queue chart's actual line).
var tfdmQueueSampleTimer = new Timer(_ => { try { tfdm.SampleQueues(); } catch (Exception ex) { Console.Error.WriteLine("[TFDM] queue sample: " + ex.Message); } }, null, TimeSpan.FromSeconds(30), TimeSpan.FromSeconds(60));
// Fused NAS index. 2 s cadence, but the pass itself no-ops unless something asked for a
// snapshot in the last minute - CPU is the scarce resource on the Pi, and an index nobody is
// looking at should not be built. NAS_FUSION_MS tunes it; 0 disables the timer entirely (a
// request then still gets a synchronous pass).
var nasFusionMs = int.TryParse(Environment.GetEnvironmentVariable("NAS_FUSION_MS"), out var nfm) ? nfm : 2000;
// Timer callbacks overlap when one runs longer than the period, which is what a stalled Pi does.
// Overlapping passes queue up behind each other, and overlapping broadcasts write one client's
// NasView from two threads, which corrupts it for good. So a tick that finds one running is skipped.
int nasTickBusy = 0;
var nasFusionTimer = nasFusionMs > 0
    ? new Timer(_ =>
        {
            if (Interlocked.CompareExchange(ref nasTickBusy, 1, 0) != 0) return;
            try
            {
                // The pass first, then the broadcast, on one timer and in this order: the stream
                // diffs against the snapshot the pass just built, so splitting them across two
                // timers would hand every client a picture one tick stale half the time.
                try { serverCtx.Nas.Tick(); } catch (Exception ex) { Console.WriteLine($"[NAS] pass failed: {ex.Message}"); }
                try { serverCtx.NasStream.Tick(); } catch (Exception ex) { Console.WriteLine($"[NAS] broadcast failed: {ex.Message}"); }
            }
            finally { Volatile.Write(ref nasTickBusy, 0); }
        },
        null, TimeSpan.FromSeconds(5), TimeSpan.FromMilliseconds(nasFusionMs))
    : null;

var tbfmPurgeTimer = new Timer(_ => { tbfm.PurgeStale(); tbfm.SaveAdaptationIfDirty(); }, null, TimeSpan.FromSeconds(60), TimeSpan.FromSeconds(60));
// Metering outcomes: sample every live metered flight once a minute, close the ones TBFM let go of
// 15 min ago. Sampling runs GroupFlights once (what one /tbfm board request costs) and writes only
// on close, so ~3,000 small appends a day. Pending accumulators saved every 10 min and on shutdown.
int flowTicks = 0;
void SaveFlowPending()
{
    if (tbfm.Configured) flowRecorder.SavePending(cacheDir);
}
var flowTimer = new Timer(_ =>
{
    if (!tbfm.Configured) return;
    try
    {
        var now = DateTime.UtcNow;
        var etas = PredictionReport.TfmsEtas(tfms.AllFlightRecords(), now);
        flowRecorder.Tick(tbfm.OutcomeSamples(now), now, (aid, apt) =>
            etas.TryGetValue(PredictionReport.EtaKey(aid, apt), out var e) ? e : null);
        if (++flowTicks % 10 == 0) SaveFlowPending();
        if (flowTicks % 1440 == 1) flowRecorder.Prune(now);
    }
    catch (Exception ex) { Console.WriteLine($"[FLOW] tick failed: {ex.Message}"); }
}, null, TimeSpan.FromSeconds(90), TimeSpan.FromSeconds(60));
// Post-ops legs: one pass over TFMS a minute, keeping departed or active flights. Writes only
// when a leg settles; pending saved every 10 min and on shutdown.
int postOpsTicks = 0;
var postOpsTimer = new Timer(_ =>
{
    try
    {
        var now = DateTime.UtcNow;
        var holding = arrivalWatch.HoldingKeys(now);
        // Same rule as ArrivalWatch's keys and PostOpsReport.Lid: only a leading K is dropped.
        static string Lid(string? a) => PostOpsReport.Lid(a);
        var samples = new List<PostOpsSample>();
        foreach (var t in tfms.AllFlightRecords())
        {
            if (string.IsNullOrEmpty(t.Callsign) || string.IsNullOrEmpty(t.DepArpt) || string.IsNullOrEmpty(t.ArrArpt)) continue;
            bool active = string.Equals(t.FlightStatus, "ACTIVE", StringComparison.OrdinalIgnoreCase);
            if (t.RunwayDeparture == null && t.RunwayArrival == null && !active) continue;
            var arr = Lid(t.ArrArpt);
            samples.Add(new PostOpsSample(t.Callsign, Lid(t.DepArpt), arr, t.AircraftType,
                t.RunwayDeparture, t.RunwayArrival, t.OriginalDeparture, t.OriginalArrival, t.Etd, t.Eta,
                t.ArrivalFix, t.FlightStatus, holding.Contains(t.Callsign.ToUpperInvariant() + "|" + arr)));
        }
        postOps.Tick(samples, now);
        if (++postOpsTicks % 10 == 0) postOps.SavePending(cacheDir);
        if (postOpsTicks % 1440 == 1) postOps.Prune(now);
    }
    catch (Exception ex) { Console.WriteLine($"[POSTOPS] tick failed: {ex.Message}"); }
}, null, TimeSpan.FromSeconds(110), TimeSpan.FromSeconds(60));
// Demand history: one pass over TFMS a minute for landings and takeoffs, one demand count every
// quarter hour, one append an hour. Pending saved every 10 min and on shutdown.
int demandTicks = 0;
var demandTimer = new Timer(_ =>
{
    try
    {
        var now = DateTime.UtcNow;
        demandHistory.Tick(now, Interlocked.Read(ref tfms.FltdCount), tfms.Movements(),
            (from, to) => tfms.AirportLoadItems(from, to, null), () => AirportRates.Now(tfms, tfdm, tbfm));
        if (++demandTicks % 10 == 0) demandHistory.SavePending(cacheDir);
        if (demandTicks % 30 == 0) tfms.SaveParked(cacheDir);   // a few MB
        if (demandTicks % 1440 == 1) demandHistory.Prune(now);
    }
    catch (Exception ex) { Console.WriteLine($"[DEMAND] tick failed: {ex.Message}"); }
}, null, TimeSpan.FromSeconds(120), TimeSpan.FromSeconds(60));
// EDCT outcomes: one pass over SFDPS a minute, keeping only flights with an EDCT (a few hundred
// on a program day). Writes only when a flight settles. Pending saved every 10 min and on shutdown.
int ctlTicks = 0;
var ctlTimer = new Timer(_ =>
{
    try
    {
        var now = DateTime.UtcNow;
        var samples = CtlOutcomeRecorder.FromFlights(flights.Values,
            (cs, dep) => tfms.FindByCallsign(cs, dep) is { } t
                         && string.Equals(CtlOutcomeRecorder.Lid(t.DepArpt), dep, StringComparison.OrdinalIgnoreCase)
                         ? t.RunwayDeparture : null,
            tfms.FcaFor, tfms.Advisories.GroundStopFor, tfms.Advisories.GdpInForce, now);
        ctlRecorder.Tick(samples, now);
        if (++ctlTicks % 10 == 0) ctlRecorder.SavePending(cacheDir);
        if (ctlTicks % 1440 == 1) ctlRecorder.Prune(now);
    }
    catch (Exception ex) { Console.WriteLine($"[CTL] tick failed: {ex.Message}"); }
}, null, TimeSpan.FromSeconds(100), TimeSpan.FromSeconds(60));
// ITWS: persist 24h time-series history to disk every 5 min (and on shutdown)
var itwsHistoryTimer = new Timer(_ => itws.SaveHistory(), null, TimeSpan.FromMinutes(5), TimeSpan.FromMinutes(5));
// Centralized disk-budget enforcement across all persisted data (replay + flight-history + tdls-history).
var budgetTimer = new Timer(_ => PersistenceBudget.Enforce(), null, TimeSpan.FromMinutes(2), TimeSpan.FromHours(1));
// Hourly pin grace-period cleanup (24h floor, 4-day soft retention).
var pinCleanupTimer = new Timer(_ => FlightPinService.CleanupExpired(), null, TimeSpan.FromMinutes(5), TimeSpan.FromHours(1));

// Replay: periodic ERAM snapshots for seek support (every 5 minutes)
var eramSnapshotTimer = new Timer(_ =>
{
    try
    {
        var now = DateTime.UtcNow;
        var summaries = flights.Values
            .Where(f => f.Latitude.HasValue && f.FlightStatus != "CANCELLED")
            .Select(f => f.ToSummary())
            .ToArray();
        if (summaries.Length > 0)
            eramRecorder.RecordSnapshot(summaries, now);
    }
    catch (Exception ex) { Console.WriteLine($"[REPLAY] ERAM snapshot error: {ex.Message}"); }
}, null, TimeSpan.FromMinutes(1), TimeSpan.FromMinutes(5));

// Replay: periodic ASDE-X snapshots for seek support (every 2 minutes)
var asdexSnapshotTimer = new Timer(_ =>
{
    try { asdex.WriteReplaySnapshots(); }
    catch (Exception ex) { Console.WriteLine($"[REPLAY] ASDE-X snapshot error: {ex.Message}"); }
}, null, TimeSpan.FromMinutes(1), TimeSpan.FromMinutes(2));

// Replay: periodic TAIS (STARS terminal) snapshots for seek support (every 2 minutes)
var taisSnapshotTimer = new Timer(_ =>
{
    try { tais.WriteReplaySnapshots(); }
    catch (Exception ex) { Console.WriteLine($"[REPLAY] TAIS snapshot error: {ex.Message}"); }
}, null, TimeSpan.FromMinutes(1), TimeSpan.FromMinutes(2));

// Investigation: flush queued log entries to disk (uncomment with investigation logger vars)
// var investigationFlushTimer = new Timer(_ =>
// {
//     if (investigationQueue.IsEmpty) return;
//     var batch = new List<string>();
//     while (investigationQueue.TryDequeue(out var entry)) batch.Add(entry);
//     if (batch.Count > 0)
//     {
//         try
//         {
//             File.AppendAllLines(investigationLogPath, batch);
//             var total = Interlocked.Add(ref investigationEntryCount, batch.Count);
//             if (total % 1000 < batch.Count)
//                 Console.WriteLine($"[INVESTIGATION] {total} entries logged, {investigationWatched.Count} watched flights");
//         }
//         catch (Exception ex) { Console.WriteLine($"[INVESTIGATION] Write error: {ex.Message}"); }
//     }
// }, null, TimeSpan.FromSeconds(2), TimeSpan.FromSeconds(2));

// var poFlushTimer = new Timer(_ =>
// {
//     var batch = new List<string>();
//     while (poLogQueue.TryDequeue(out var entry)) batch.Add(entry);
//     if (batch.Count > 0) { try { File.AppendAllLines(poLogPath, batch); } catch { } }
// }, null, TimeSpan.FromSeconds(2), TimeSpan.FromSeconds(2));

// Prevent GC from collecting timers in Release mode — JIT considers local vars dead after last use,
// so timers silently stop firing. Registering a shutdown callback keeps them reachable.
// Every timer above must be listed: six were not, and arrival holding, the TFDM purge and the TBFM
// purge never ran on the Pi. LiveFeedFindingsTests fails if one is left out.
var allTimers = new[] { radarRefTimer, cacheTimer, purgeTimer, statsTimer, memoryTimer, healthTimer, nasrTimer, batchTimer, flightGroupTimer, asdexBatchTimer, asdexPurgeTimer, stddsAuxPurgeTimer, tdlsFlushTimer, tdlsPurgeTimer, taisFlushTimer, taisPurgeTimer, tfmsFlushTimer, tfmsPurgeTimer, itwsHistoryTimer, flowTimer, ctlTimer, postOpsTimer, budgetTimer, csIndexTimer, eramSnapshotTimer, asdexSnapshotTimer, taisSnapshotTimer, sectorTrackerTimer, nexradRefreshTimer, aircraftSaveTimer, arrivalWatchTimer, tfdmFlushTimer, tfdmPurgeTimer, tfdmQueueSampleTimer, tbfmPurgeTimer, pinCleanupTimer, demandTimer /*, poFlushTimer, investigationFlushTimer */ };
// Re-encode finished replay hours gzip → zstd (~10x smaller) so the replay budget reaches much further back.
ReplayCompactor.Start(replayDir, app.Lifetime.ApplicationStopping);
// Bundled STARS feed (stars/SwimReader.Server.exe in the desktop package). No-op elsewhere.
StarsProcess.Start(app.Lifetime);
// Ordered, budgeted shutdown. Cheapest-and-irreplaceable first, the flight cache last: it is by
// far the most expensive (BackfillFromEvents re-parses stored XML for every flight) and the least
// valuable, since the live feed refills it within seconds of restart. The per-step timings go to
// the log so the next slow shutdown names its own culprit instead of needing a bisect.
var stopping = System.Diagnostics.Stopwatch.StartNew();
// Says how long the host itself took, so a stop that still ends in a SIGKILL can be placed: before
// this line it was a save or an open page, after it the process was only trying to exit.
app.Lifetime.ApplicationStopped.Register(() =>
    Console.WriteLine($"[Shutdown] host stopped {stopping.ElapsedMilliseconds}ms after the stop began"));
app.Lifetime.ApplicationStopping.Register(() => GracefulShutdown.Run(
    // 5s, plus up to 2s for open pages (HostOptions.ShutdownTimeout), against systemd's
    // TimeoutStopSec=10. Irreplaceable state first; replay tails and the flight cache last,
    // since both survive being cut short.
    TimeSpan.FromSeconds(5),
    TimeSpan.FromMilliseconds(400),
    ("stop timers", () => { foreach (var t in allTimers) t.Dispose(); nasFusionTimer?.Dispose(); }
),
    ("itws history", () => itws.SaveHistory()),                                   //   65ms
    ("sector/airspace", () => { sectorTracker.Save(cacheDir); airspaceBridge.Save(cacheDir); }
), // 57ms
   // Cheap (a few hundred KB, no-ops when clean) and irreplaceable on a short timescale: TBFM
   // publishes adaptation rarely, so what the 60s timer hasn't written yet may not come round
   // again for hours, and pointType reads null for that center until it does.
    ("tbfm adaptation", () => tbfm.SaveAdaptationIfDirty()),
    ("flow outcomes", () => SaveFlowPending()),   // a few hundred KB
    ("tmi advisories", () => tfms.Advisories.SaveIfDirty(cacheDir)),   // small; no-op when clean
    ("saa status", () => airspaceBridge.Saa.SaveIfDirty(cacheDir)),   // small; no-op when clean
    ("tfms products", () => tfms.Products.SaveIfDirty(cacheDir)),   // small; no-op when clean
    ("ctl outcomes", () => ctlRecorder.SavePending(cacheDir)),   // tens of KB
    ("post-ops legs", () => postOps.SavePending(cacheDir)),   // a few MB at most
    ("demand history", () => demandHistory.SavePending(cacheDir)),   // about 1 MB
    ("tfms planned flights", () => tfms.SaveParked(cacheDir)),   // a few MB
    ("replay recorders", () => { SwimServer.ReplayRecorder.DisposeAll(asdex.Recorders.Concat(tais.Recorders).Append(eramRecorder), TimeSpan.FromSeconds(2)); }
), // all ~180 close in parallel and drain their queues (was 1.9s, one by one)
    ("flight cache", () => FlightCacheService.Save(flights, cacheDir, cacheJsonOpts, backfill: false)),
    // Last on purpose: measured at 5.0s, by far the most expensive step, and it already runs on
    // a 2-minute timer and no-ops when clean. Skipping it costs at most two minutes of last-seen
    // timestamps for tails the live feed will show again; paying for it costs ~1000 queued
    // messages that expire at the broker and never come back.
    ("aircraft db", () => aircraftDb.Save())));
// Registered after the saves so that it runs before them: these callbacks run last-in, first-out.
app.Lifetime.ApplicationStopping.Register(stopping.Restart);

// Replay endpoints (WebSocket + REST)
replayServer.MapEndpoints(app);

// ── Incident/accident archive — permanently pin a callsign+area+window's replay + flight plan ──
// Lives in incidents/ (OUTSIDE the budget-managed replay dir), so archived incidents are never pruned.
var incidentsDir = Path.Combine(Directory.GetCurrentDirectory(), "incidents");
var incidentArchive = new SwimServer.IncidentArchive(
    incidentsDir, replayDir,
    captureFlightPlan: req =>
    {
        var cs = (req.Callsign ?? "").Trim();
        var live = flights.Values
            .Where(f => string.Equals(f.Callsign, cs, StringComparison.OrdinalIgnoreCase))
            .Select(f => f.ToDetail(reveal: true)).ToList();
        var history = new List<System.Text.Json.JsonElement>();
        for (var day = req.StartUtc.Date; day <= req.EndUtc.Date; day = day.AddDays(1))
        {
            var hf = Path.Combine(historyDir, day.ToString("yyyy-MM-dd") + ".jsonl");
            if (!File.Exists(hf)) continue;
            foreach (var line in File.ReadLines(hf))
            {
                if (line.IndexOf(cs, StringComparison.OrdinalIgnoreCase) < 0) continue;
                try { history.Add(System.Text.Json.JsonSerializer.Deserialize<System.Text.Json.JsonElement>(line)); } catch { }
            }
        }
        return new { callsign = cs, capturedUtc = DateTime.UtcNow, live, history };
    },
    airportLoc: icao =>
    {
        var nasr = nasrData;
        if (nasr == null) return null;
        var pt = NasrService.LookupAirport(icao, nasr);
        if (pt == null && icao.Length == 4 && (icao[0] == 'K' || icao[0] == 'P'))
            pt = NasrService.LookupAirport(icao[1..], nasr);
        return pt == null ? null : (pt.Lat, pt.Lon);
    });
IncidentRoutes.Register(app, incidentArchive);
replayServer.MapIncidentEndpoints(app, incidentsDir);
AircraftRoutes.Register(app, aircraftDb);
AirlineRoutes.Register(app, airlineResearch, airportDir, serverCtx.GetNasr);
WsShareRoutes.Register(app, new WsShareStore(Path.Combine(Directory.GetCurrentDirectory(), "ws-shares")));

await solaceReady.Task;

// Guard against duplicate route registration. Two Register() calls landing on
// the same (method, pattern) cause an AmbiguousMatchException on every match
// — silent at startup, noisy per-request. Walk the endpoint table once and
// abort loudly if any (method, pattern) collides.
{
    var seen = new Dictionary<string, string>();
    foreach (var ep in app.Services
                 .GetRequiredService<Microsoft.AspNetCore.Routing.EndpointDataSource>()
                 .Endpoints.OfType<Microsoft.AspNetCore.Routing.RouteEndpoint>())
    {
        var methods = ep.Metadata.GetMetadata<Microsoft.AspNetCore.Routing.IHttpMethodMetadata>()?.HttpMethods
                      ?? new[] { "*" };
        foreach (var m in methods)
        {
            var key = $"{m} {ep.RoutePattern.RawText}";
            if (seen.TryGetValue(key, out var prev))
                throw new InvalidOperationException(
                    $"Duplicate route registration: {key} (already registered as '{prev}'). " +
                    "Two Routes/*.cs files mapped the same pattern — rename one or delete the older.");
            seen[key] = ep.DisplayName ?? key;
        }
    }
}

var localUrl = $"http://localhost:{bindPort}";
Console.WriteLine($"[Web] Starting on {localUrl}");
if (localMode && Environment.GetEnvironmentVariable("SWIM_NO_OPEN") is not ("1" or "true"))
{
    // Auto-open the browser once the server is listening (local desktop edition).
    app.Lifetime.ApplicationStarted.Register(() =>
    {
        try
        {
            bool cfgd = !string.IsNullOrEmpty(Environment.GetEnvironmentVariable("SFDPS_USER"))
                     || !string.IsNullOrEmpty(Environment.GetEnvironmentVariable("TFDM_USER"))
                     || !string.IsNullOrEmpty(Environment.GetEnvironmentVariable("SCDSCONNECTION__USERNAME"));
            var open = cfgd ? localUrl : localUrl + "/setup";
            System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo
            {
                FileName = open,
                UseShellExecute = true
            });
        }
        catch { /* headless / no browser — ignore */ }
    });
}
app.Run();

// ── Message processing ──────────────────────────────────────────────────────

void ProcessMessage(IMessage message)
{
    string? body = null;
    if (message.BinaryAttachment is { Length: > 0 })
        body = Encoding.UTF8.GetString(message.BinaryAttachment);
    else if (message.XmlContent is { Length: > 0 })
        body = Encoding.UTF8.GetString(message.XmlContent);

    if (body is null) return;
    stats.IncrementTotal();
    Interlocked.Exchange(ref lastMessageTicks, DateTime.UtcNow.Ticks);
    Interlocked.Exchange(ref sfdpsEverDelivered, 1);

    // AIRSPACE AIXM sector-assignment snapshots (facility from Solace headers, not XML).
    if (airspaceBridge.LooksLikeAixm(body))
    {
        airspaceBridge.TryProcess(message, body);
        if (!body.Contains("<flight", StringComparison.OrdinalIgnoreCase))
            return;
    }

    try
    {
        var doc = XDocument.Parse(body);
        if (doc.Root is null) return;

        foreach (var msgEl in doc.Root.Elements())
        {
            var flightEl = msgEl.Elements().FirstOrDefault(e => e.Name.LocalName == "flight");
            if (flightEl is null) continue;
            ProcessFlight(flightEl, body);
        }
    }
    catch (Exception ex) { Console.Error.WriteLine($"[Parse] {ex.GetType().Name}: {ex.Message}"); }
}

void ProcessFlight(XElement flight, string rawXml)
{
    var gufi = flight.Elements().FirstOrDefault(e => e.Name.LocalName == "gufi")?.Value;
    if (string.IsNullOrEmpty(gufi))
    {
        Interlocked.Increment(ref _noGufiCount);
        return;
    }

    Interlocked.Increment(ref _procCount);

    var source = flight.Attribute("source")?.Value ?? "";
    // DO NOT "fix" this spelling. FIXM is an international standard and the attribute on the
    // wire is literally centre="ZID" (verified in live SFDPS). It is their contract, not our
    // prose. An American-spelling sweep renamed it once (6fa43a6) and rewrote this very comment
    // to match, erasing its own warning; the attribute then never matched, ComputerIds stayed
    // empty for every flight, and ALL CIDs vanished from the scope whenever a facility was
    // selected. Nothing threw — the lookup just silently returned "".
    var center = flight.Attribute("centre")?.Value ?? "";
    var timestamp = flight.Attribute("timestamp")?.Value;
    var flightType = flight.Attribute("flightType")?.Value;
    // End-to-end lag: how far behind the publisher we are. SFDPS puts its own stamp on every
    // flight element, so this costs one parse of a string we already read.
    if (timestamp is not null &&
        DateTime.TryParse(timestamp, System.Globalization.CultureInfo.InvariantCulture,
            System.Globalization.DateTimeStyles.AdjustToUniversal | System.Globalization.DateTimeStyles.AssumeUniversal,
            out var publishedUtc))
        FeedHealth.NoteLag("SFDPS", publishedUtc);

    // XML element discovery: walk the flight element tree (first 10K messages only to minimize overhead)
    if (Interlocked.Read(ref _procCount) < 10_000)
    {
        EventSummaryBuilder.WalkElements(flight, "flight", source, xmlElements);
        xmlSampleStore[source] = rawXml;
    }

    var state = flights.GetOrAdd(gufi, _ => new FlightState { Gufi = gufi });
    state.LastSeen = DateTime.UtcNow;
    state.LastMsgSource = source;
    if (!string.IsNullOrEmpty(flightType)) state.FlightType = flightType;

    // Investigation: capture before-state (uncomment with investigation logger)
    // var prevClrH = state.ClearanceHeading;
    // var prevClrS = state.ClearanceSpeed;
    // var prevClrT = state.ClearanceText;
    // var prevRA = state.ReportedAltitude;

    // flightIdentification
    var fid = flight.Elements().FirstOrDefault(e => e.Name.LocalName == "flightIdentification");
    if (fid is not null)
    {
        var cs = fid.Attribute("aircraftIdentification")?.Value;
        if (!string.IsNullOrEmpty(cs)) state.Callsign = cs;
        var cid = fid.Attribute("computerId")?.Value;
        if (!string.IsNullOrEmpty(cid))
        {
            state.ComputerId = cid;
            // Store CID per reporting facility — each ARTCC assigns its own CID
            if (!string.IsNullOrEmpty(center)) state.ComputerIds[center] = cid;
        }
    }

    // flightStatus
    var fstat = flight.Elements().FirstOrDefault(e => e.Name.LocalName == "flightStatus");
    if (fstat is not null)
    {
        var s = fstat.Attribute("fdpsFlightStatus")?.Value;
        if (!string.IsNullOrEmpty(s)) DroppedStatus.OnStatus(state, s, DateTime.UtcNow);
    }

    // operator — <operator><operatingOrganization><organization name="FLEXJET"/>
    // SFDPS sends full company names from some ARTCCs (e.g. "JAZZ AVIATION LP", "ALASKA AIRLINES")
    // and ICAO codes from others (e.g. "JZA", "ASA"). Later FH messages can overwrite full names
    // with short codes, so keep the longer (more descriptive) value once we have it.
    var opEl = flight.Elements().FirstOrDefault(e => e.Name.LocalName == "operator");
    if (opEl is not null)
    {
        var org = opEl.Descendants().FirstOrDefault(e => e.Name.LocalName == "organization" && e.Attribute("name") is not null);
        if (org is not null)
        {
            var newOp = org.Attribute("name")!.Value;
            if (string.IsNullOrEmpty(state.Operator) || newOp.Length > state.Operator.Length)
                state.Operator = newOp;
        }
    }

    // originator (AFTN address, e.g. EKODFFLX)
    var originator = flight.Elements().FirstOrDefault(e => e.Name.LocalName == "originator");
    if (originator is not null)
    {
        var aftn = originator.Elements().FirstOrDefault(e => e.Name.LocalName == "aftnAddress")?.Value;
        if (!string.IsNullOrEmpty(aftn)) state.Originator = aftn;
    }

    // departure / arrival
    var dep = flight.Elements().FirstOrDefault(e => e.Name.LocalName == "departure");
    if (dep is not null)
    {
        var pt = dep.Attribute("departurePoint")?.Value;
        if (!string.IsNullOrEmpty(pt)) state.Origin = pt;
        var rwyPos = dep.Elements().FirstOrDefault(e => e.Name.LocalName == "runwayPositionAndTime");
        var rwyTime = rwyPos?.Elements().FirstOrDefault(e => e.Name.LocalName == "runwayTime");
        if (rwyTime is not null)
        {
            var actTime = rwyTime.Elements().FirstOrDefault(e => e.Name.LocalName == "actual")?.Attribute("time")?.Value;
            // EDCT (Expected Departure Clearance Time) — assigned by GDP/CTOP/Ground Stop
            var ctlTime = rwyTime.Elements().FirstOrDefault(e => e.Name.LocalName == "controlled")?.Attribute("time")?.Value;
            state.SetRunwayTimes(actTime, ctlTime);
        }
        else
        {
            // FH/AH messages without runwayPositionAndTime → keep prior values (don't clear)
        }
    }
    var arr = flight.Elements().FirstOrDefault(e => e.Name.LocalName == "arrival");
    if (arr is not null)
    {
        var pt = arr.Attribute("arrivalPoint")?.Value;
        if (!string.IsNullOrEmpty(pt) && pt != state.Destination)
        {
            state.Destination = pt;
            state.DivertTo = RouteDiversion.DivertTo(state.Route, state.OriginalRoute, pt);
        }
        var eta = arr.Descendants().FirstOrDefault(e => e.Name.LocalName == "estimated")?.Attribute("time")?.Value;
        if (!string.IsNullOrEmpty(eta)) state.ETA = eta;
        // Alternate airport(s)
        var altns = arr.Elements().Where(e => e.Name.LocalName == "arrivalAerodromeAlternate");
        var altnCodes = new List<string>();
        foreach (var altn in altns)
        {
            var code = altn.Attribute("code")?.Value;
            if (!string.IsNullOrEmpty(code)) altnCodes.Add(code);
        }
        if (altnCodes.Count > 0) state.AlternateAerodrome = string.Join(" ", altnCodes);
    }

    // assignedAltitude — has mutually exclusive sub-types: simple, vfr, vfrPlus, block
    // HZ (heartbeat) carries reported/Mode-C altitude in this field, NOT the controller-assigned altitude.
    // Skip HZ to prevent oscillation between Mode-C and actual assigned values.
    var aa = source != "HZ" ? flight.Elements().FirstOrDefault(e => e.Name.LocalName == "assignedAltitude") : null;
    var prevAA = state.AssignedAltitude;
    var prevVfr = state.AssignedVfr;
    var prevBlkF = state.BlockFloor;
    var prevBlkC = state.BlockCeiling;
    if (aa is not null)
    {
        var simple = aa.Descendants().FirstOrDefault(e => e.Name.LocalName == "simple")?.Value;
        if (double.TryParse(simple, out var alt))
        {
            state.AssignedAltitude = alt;
            state.AssignedVfr = false;
            state.BlockFloor = null;
            state.BlockCeiling = null;
        }
        else if (aa.Elements().Any(e => e.Name.LocalName == "vfr"))
        {
            state.AssignedAltitude = null;
            state.AssignedVfr = true;
            state.BlockFloor = null;
            state.BlockCeiling = null;
        }
        else
        {
            var vfrPlus = aa.Descendants().FirstOrDefault(e => e.Name.LocalName == "vfrPlus")?.Value;
            if (double.TryParse(vfrPlus, out var vfpAlt))
            {
                state.AssignedAltitude = vfpAlt;
                state.AssignedVfr = true;
                state.BlockFloor = null;
                state.BlockCeiling = null;
            }
            else
            {
                var block = aa.Elements().FirstOrDefault(e => e.Name.LocalName == "block");
                if (block is not null)
                {
                    var above = block.Descendants().FirstOrDefault(e => e.Name.LocalName == "above")?.Value;
                    var below = block.Descendants().FirstOrDefault(e => e.Name.LocalName == "below")?.Value;
                    // FIXM: above = "maintain above" (floor), below = "maintain below" (ceiling)
                    if (double.TryParse(above, out var floor) && double.TryParse(below, out var ceil))
                    {
                        state.AssignedAltitude = floor;
                        state.AssignedVfr = false;
                        state.BlockFloor = floor;
                        state.BlockCeiling = ceil;
                    }
                }
            }
        }

        // First-ever assignment: snapshot as OriginalAssignedAltitude so the
        // initial flight-plan altitude is retained even after ATC amends it
        // later. Mirrors OriginalRoute. Once set (either numeric or VFR), it
        // is never overwritten.
        if (state.OriginalAssignedAltitude is null && !state.OriginalAssignedVfr &&
            (state.AssignedAltitude.HasValue || state.AssignedVfr))
        {
            state.OriginalAssignedAltitude = state.AssignedAltitude;
            state.OriginalAssignedVfr = state.AssignedVfr;
        }

        // Log altitude changes
        if (state.AssignedAltitude != prevAA || state.AssignedVfr != prevVfr || state.BlockFloor != prevBlkF || state.BlockCeiling != prevBlkC)
        {
            var beforeStr = prevVfr ? (prevAA.HasValue ? $"VFR/{prevAA}" : "VFR") : prevBlkF.HasValue ? $"{prevBlkF}B{prevBlkC}" : $"{prevAA?.ToString() ?? "null"}";
            var afterStr = state.AssignedVfr ? (state.AssignedAltitude.HasValue ? $"VFR/{state.AssignedAltitude}" : "VFR") : state.BlockFloor.HasValue ? $"{state.BlockFloor}B{state.BlockCeiling}" : $"{state.AssignedAltitude?.ToString() ?? "null"}";
            var logEntry = $"[{DateTime.UtcNow:HH:mm:ss}] {source} {state.Callsign ?? "?"}/{state.Gufi?[..8] ?? "?"} ctrl={state.ControllingFacility}/{state.ControllingSector} ASSIGNED: {beforeStr} → {afterStr} RAW_XML: {aa.ToString().Replace("\n", " ")}";
            altitudeLog.Enqueue(logEntry);
            while (altitudeLog.Count > MaxAltitudeLogEntries) altitudeLog.TryDequeue(out _);
        }
    }

    // interimAltitude — xsi:nil="true" means clear
    var ia = flight.Elements().FirstOrDefault(e => e.Name.LocalName == "interimAltitude");
    var prevIA = state.InterimAltitude;
    XNamespace xsiNs = "http://www.w3.org/2001/XMLSchema-instance";
    if (ia is not null)
    {
        var isNil = string.Equals(ia.Attribute(xsiNs + "nil")?.Value, "true", StringComparison.OrdinalIgnoreCase)
                 || string.Equals(ia.Attribute("nil")?.Value, "true", StringComparison.OrdinalIgnoreCase);
        if (isNil)
            state.InterimAltitude = null;
        else if (double.TryParse(ia.Value, out var ival))
            state.InterimAltitude = ival;

        // Log interim changes
        if (state.InterimAltitude != prevIA)
        {
            var logEntry = $"[{DateTime.UtcNow:HH:mm:ss}] {source} {state.Callsign ?? "?"}/{state.Gufi?[..8] ?? "?"} ctrl={state.ControllingFacility}/{state.ControllingSector} INTERIM: {prevIA?.ToString() ?? "null"} → {state.InterimAltitude?.ToString() ?? "CLEARED(nil)"} RAW_XML: {ia.ToString().Replace("\n", " ")}";
            altitudeLog.Enqueue(logEntry);
            while (altitudeLog.Count > MaxAltitudeLogEntries) altitudeLog.TryDequeue(out _);
            Trace.Write("INTERIM", $"{source} {state.Callsign}/{state.Gufi?[..8]} {prevIA?.ToString() ?? "null"} → {state.InterimAltitude?.ToString() ?? "CLEARED"}");
        }
    }
    // Clear interim when absent in full-state-snapshot sources:
    // - LH: dedicated interim message — absence means explicitly cleared
    // - FH: canonical flight plan snapshot — absence means interim not active
    // - AH: assumed/forced handoff — full state transfer (carries assignedAltitude, route, aircraft
    //   description at 100%, enRoute at 95%), NEVER carries interimAltitude (0/197 observed)
    // - HU: handoff update — structurally identical to FH/AH, also never carries interimAltitude
    // Other sources (TH/OH/HX/HP) are event-specific and don't carry interim, so absence is incidental.
    else if (source is "LH" or "FH" or "AH" or "HU")
    {
        state.InterimAltitude = null;
        if (prevIA.HasValue)
        {
            var logEntry = $"[{DateTime.UtcNow:HH:mm:ss}] {source} {state.Callsign ?? "?"}/{state.Gufi?[..8] ?? "?"} ctrl={state.ControllingFacility}/{state.ControllingSector} INTERIM: {prevIA} → CLEARED(absent in {source})";
            altitudeLog.Enqueue(logEntry);
            while (altitudeLog.Count > MaxAltitudeLogEntries) altitudeLog.TryDequeue(out _);
            Trace.Write("INTERIM", $"{source} {state.Callsign}/{state.Gufi?[..8]} {prevIA} → CLEARED(absent)");
        }
    }

    // controllingUnit — also record the sector→sector transition for the
    // /sectors page's Markov-style "where do my flights come from / go to"
    // panel. Only count actual changes; new-flight first-set isn't a
    // transition.
    var cu = flight.Elements().FirstOrDefault(e => e.Name.LocalName == "controllingUnit");
    if (cu is not null)
    {
        var newFac = cu.Attribute("unitIdentifier")?.Value ?? "";
        var newSec = cu.Attribute("sectorIdentifier")?.Value ?? "";
        var prevFac = state.ControllingFacility ?? "";
        var prevSec = state.ControllingSector ?? "";
        if (newFac != prevFac || newSec != prevSec)
        {
            if (!string.IsNullOrEmpty(prevFac))
                sectorTracker.RecordTransition(prevFac, prevSec, newFac, newSec);
            // Stamp when this sector took control, so a client opening the sector
            // later knows how long the track has already been on its frequency.
            state.ControlSince = DateTime.UtcNow;
        }
        state.ControllingFacility = newFac;
        state.ControllingSector = newSec;
    }

    // flightPlan
    var fp = flight.Elements().FirstOrDefault(e => e.Name.LocalName == "flightPlan");
    if (fp is not null)
    {
        var remarks = fp.Attribute("flightPlanRemarks")?.Value;
        if (!string.IsNullOrEmpty(remarks)) state.Remarks = remarks;
    }

    // coordination
    var coord = flight.Elements().FirstOrDefault(e => e.Name.LocalName == "coordination");
    if (coord is not null)
    {
        state.CoordinationTime = coord.Attribute("coordinationTime")?.Value;
        var fix = coord.Elements().FirstOrDefault(e => e.Name.LocalName == "coordinationFix");
        if (fix is not null) state.CoordinationFix = fix.Attribute("fix")?.Value;
    }

    // requestedAirspeed
    var ras = flight.Descendants().FirstOrDefault(e => e.Name.LocalName == "nasAirspeed");
    if (ras is not null && double.TryParse(ras.Value, out var spd)) state.RequestedSpeed = spd;

    // requestedAltitude — the FILED cruise altitude from the pilot's flight plan
    // (field-15 N{TAS}A{alt/100}). Same sub-types as assignedAltitude (simple,
    // vfr, vfrPlus, block) but typically simple. We only need the numeric for
    // the flight table to display a filed value when ATC hasn't yet assigned
    // an altitude (PROPOSED plans).
    var reqAlt = flight.Elements().FirstOrDefault(e => e.Name.LocalName == "requestedAltitude");
    if (reqAlt is not null)
    {
        var simple = reqAlt.Descendants().FirstOrDefault(e => e.Name.LocalName == "simple")?.Value;
        if (double.TryParse(simple, out var ra)) state.RequestedAltitude = ra;
        else
        {
            var vfrPlus = reqAlt.Descendants().FirstOrDefault(e => e.Name.LocalName == "vfrPlus")?.Value;
            if (double.TryParse(vfrPlus, out var raVfr)) state.RequestedAltitude = raVfr;
        }
    }

    // enRoute
    var enRoute = flight.Elements().FirstOrDefault(e => e.Name.LocalName == "enRoute");
    if (enRoute is not null)
    {
        // Position (TH, HZ)
        var pos = enRoute.Elements().FirstOrDefault(e => e.Name.LocalName == "position");
        // Multi-sensor coverage: ERAM can publish the same track from two sensors a second or two
        // apart, and the later message sometimes carries an OLDER fix. Applying it jumps the target
        // backwards along its own path (and leaves a history dot ahead of it). The radar fix time
        // orders them; a position whose fix predates the one we already hold is dropped whole —
        // velocity/target position with it, since they describe that same older instant.
        if (pos is not null && state.PositionFixTime != default &&
            TryParseFixTime(pos, out var incomingFix) && incomingFix < state.PositionFixTime)
            pos = null;
        if (pos is not null)
        {
            var locPos = pos.Descendants().FirstOrDefault(e => e.Name.LocalName == "pos");
            if (locPos is not null)
            {
                var parts = locPos.Value.Trim().Split(' ', StringSplitOptions.RemoveEmptyEntries);
                if (parts.Length == 2 && double.TryParse(parts[0], out var lat) && double.TryParse(parts[1], out var lon))
                {
                    // Record old position in history before updating (if moved). AddPosition thins this
                    // to one point per radar scan, so multi-sensor tracks keep a full-length trail.
                    if (state.Latitude.HasValue && state.Longitude.HasValue)
                    {
                        var dlat = Math.Abs(state.Latitude.Value - lat);
                        var dlon = Math.Abs(state.Longitude.Value - lon);
                        if (dlat > 0.0001 || dlon > 0.0001)
                            state.AddPosition(state.Latitude.Value, state.Longitude.Value, GetHistSym(state));
                    }
                    state.AccumulateFlown(lat, lon);
                    state.Latitude = lat;
                    state.Longitude = lon;
                    state.LastPositionTime = DateTime.UtcNow;
                    // When the radar actually saw it, as opposed to when we got told. Kept
                    // separately so display logic (coast, extrapolation) is unaffected.
                    if (TryParseFixTime(pos, out var fixUtc))
                        state.PositionFixTime = fixUtc;
                }
            }
            var altEl = pos.Elements().FirstOrDefault(e => e.Name.LocalName == "altitude");
            if (altEl is not null && double.TryParse(altEl.Value, out var rptAlt))
                state.ReportedAltitude = rptAlt;

            var spdEl = pos.Descendants().FirstOrDefault(e => e.Name.LocalName == "surveillance");
            if (spdEl is not null && double.TryParse(spdEl.Value, out var gs))
                state.GroundSpeed = gs;

            // Track velocity (x=east, y=north in knots)
            var tv = pos.Elements().FirstOrDefault(e => e.Name.LocalName == "trackVelocity");
            if (tv is not null)
            {
                var xEl = tv.Elements().FirstOrDefault(e => e.Name.LocalName == "x");
                var yEl = tv.Elements().FirstOrDefault(e => e.Name.LocalName == "y");
                if (xEl is not null && double.TryParse(xEl.Value, out var vx)) state.TrackVelocityX = vx;
                if (yEl is not null && double.TryParse(yEl.Value, out var vy)) state.TrackVelocityY = vy;
            }

            // Coast indicator — authoritative from ERAM (attribute only present when coasting)
            state.CoastIndicator = string.Equals(pos.Attribute("coastIndicator")?.Value, "true", StringComparison.OrdinalIgnoreCase);

            // Target position — ERAM-predicted next position for track smoothing
            var tgtPos = pos.Elements().FirstOrDefault(e => e.Name.LocalName == "targetPosition");
            if (tgtPos is not null)
            {
                var tgtPosEl = tgtPos.Elements().FirstOrDefault(e => e.Name.LocalName == "pos")
                            ?? tgtPos.Descendants().FirstOrDefault(e => e.Name.LocalName == "pos");
                if (tgtPosEl is not null)
                {
                    var tp = tgtPosEl.Value.Trim().Split(' ', StringSplitOptions.RemoveEmptyEntries);
                    if (tp.Length == 2 && double.TryParse(tp[0], out var tlat) && double.TryParse(tp[1], out var tlon))
                    {
                        state.TargetLatitude = tlat;
                        state.TargetLongitude = tlon;
                    }
                }
            }

            // Target altitude — ERAM-predicted altitude (skip if @invalid="true")
            var tgtAlt = pos.Elements().FirstOrDefault(e => e.Name.LocalName == "targetAltitude");
            if (tgtAlt is not null && !string.Equals(tgtAlt.Attribute("invalid")?.Value, "true", StringComparison.OrdinalIgnoreCase))
            {
                if (double.TryParse(tgtAlt.Value, out var ta)) state.TargetAltitude = ta;
            }
        }

        // Beacon code — BA/RE messages carry <beaconCodeAssignment> (assigned code);
        // other messages carry <currentBeaconCode> directly (received/current code)
        var bca = enRoute.Elements().FirstOrDefault(e => e.Name.LocalName == "beaconCodeAssignment");
        if (bca is not null)
        {
            var bcAssigned = bca.Elements().FirstOrDefault(e => e.Name.LocalName == "currentBeaconCode");
            if (bcAssigned is not null)
            {
                state.AssignedSquawk = bcAssigned.Value;
                state.Squawk = bcAssigned.Value; // Assignment also sets current
            }
        }
        else
        {
            var bc = enRoute.Descendants().FirstOrDefault(e => e.Name.LocalName == "currentBeaconCode");
            if (bc is not null) state.Squawk = bc.Value;
        }

        // Point-out (PT, HT) — may have multiple receiving units
        var po = enRoute.Elements().FirstOrDefault(e => e.Name.LocalName == "pointout");
        if (po is not null)
        {
            var origUnit = po.Elements().FirstOrDefault(e => e.Name.LocalName == "originatingUnit");
            var recvUnits = po.Elements().Where(e => e.Name.LocalName == "receivingUnit").Select(EventSummaryBuilder.FormatUnit).ToArray();
            if (origUnit is not null) state.PointoutOriginatingUnit = EventSummaryBuilder.FormatUnit(origUnit);
            if (recvUnits.Length > 0) state.PointoutReceivingUnit = string.Join(",", recvUnits);
            state.PointoutTimestamp = DateTime.UtcNow;
        }

        // Cleared flight information (HF — heading, speed, text assigned by controller)
        var clr = enRoute.Elements().FirstOrDefault(e => e.Name.LocalName == "cleared");
        var hadClearance = !string.IsNullOrEmpty(state.ClearanceHeading) || !string.IsNullOrEmpty(state.ClearanceSpeed) || !string.IsNullOrEmpty(state.ClearanceText);
        if (clr is not null)
        {
            // <cleared> element is authoritative — present attributes are set, absent attributes are cleared.
            // e.g. <cleared clearanceSpeed="270"/> means heading & text have been removed by controller.
            var clrHdg = clr.Attribute("clearanceHeading")?.Value;
            var clrSpd = clr.Attribute("clearanceSpeed")?.Value;
            var clrTxt = clr.Attribute("clearanceText")?.Value;

            // Log raw XML for debugging (before applying changes)
            var logEntry = $"[{DateTime.UtcNow:HH:mm:ss}] {source} {state.Callsign ?? "?"}/{state.Gufi?[..8] ?? "?"} ctrl={state.ControllingFacility}/{state.ControllingSector} " +
                $"BEFORE: H={state.ClearanceHeading ?? "-"} S={state.ClearanceSpeed ?? "-"} T={state.ClearanceText ?? "-"} " +
                $"RAW_ATTRS: H=\"{clrHdg ?? "(null)"}\" S=\"{clrSpd ?? "(null)"}\" T=\"{clrTxt ?? "(null)"}\" " +
                $"RAW_XML: {clr.ToString()}";
            clearanceLog.Enqueue(logEntry);
            while (clearanceLog.Count > MaxClearanceLogEntries) clearanceLog.TryDequeue(out _);

            // Apply: set present values, clear absent ones.
            var prevH = state.ClearanceHeading; var prevS = state.ClearanceSpeed; var prevT = state.ClearanceText;
            state.ClearanceHeading = string.IsNullOrEmpty(clrHdg) ? null : clrHdg;
            state.ClearanceSpeed = string.IsNullOrEmpty(clrSpd) ? null : clrSpd;
            state.ClearanceText = string.IsNullOrEmpty(clrTxt) ? null : clrTxt;
            if (state.ClearanceHeading != prevH || state.ClearanceSpeed != prevS || state.ClearanceText != prevT)
                Trace.Write("CLR", $"{source} {state.Callsign}/{state.Gufi?[..8]} H:{prevH ?? "-"}→{state.ClearanceHeading ?? "-"} S:{prevS ?? "-"}→{state.ClearanceSpeed ?? "-"} T:{prevT ?? "-"}→{state.ClearanceText ?? "-"}");
        }
        else if (hadClearance)
        {
            // FH is the canonical state snapshot — if it omits <cleared>, clearance has been wiped (QS *).
            // Other sources (TH/OH/AH/HF) simply don't carry clearance data, so absence is not meaningful.
            if (source is "FH")
            {
                var prevH = state.ClearanceHeading; var prevS = state.ClearanceSpeed; var prevT = state.ClearanceText;
                state.ClearanceHeading = null;
                state.ClearanceSpeed = null;
                state.ClearanceText = null;
                var logEntry = $"[{DateTime.UtcNow:HH:mm:ss}] {source} {state.Callsign ?? "?"}/{state.Gufi?[..8] ?? "?"} " +
                    $"CLEARED_WIPED(H={prevH ?? "-"} S={prevS ?? "-"} T={prevT ?? "-"}) " +
                    $"FH had enRoute but no <cleared> element";
                clearanceLog.Enqueue(logEntry);
                while (clearanceLog.Count > MaxClearanceLogEntries) clearanceLog.TryDequeue(out _);
                Trace.Write("CLR", $"{source} {state.Callsign}/{state.Gufi?[..8]} WIPED H:{prevH ?? "-"} S:{prevS ?? "-"} T:{prevT ?? "-"}");
            }
            else
            {
                var logEntry = $"[{DateTime.UtcNow:HH:mm:ss}] {source} {state.Callsign ?? "?"}/{state.Gufi?[..8] ?? "?"} " +
                    $"HAS_CLR(H={state.ClearanceHeading ?? "-"} S={state.ClearanceSpeed ?? "-"} T={state.ClearanceText ?? "-"}) " +
                    $"NO_CLEARED_ELEM enRoute_children=[{string.Join(",", enRoute.Elements().Select(e => e.Name.LocalName))}]";
                clearanceLog.Enqueue(logEntry);
                while (clearanceLog.Count > MaxClearanceLogEntries) clearanceLog.TryDequeue(out _);
            }
        }

        // Handoff (OH)
        var ho = enRoute.Descendants().FirstOrDefault(e => e.Name.LocalName == "handoff");
        if (ho is not null)
        {
            var evt = ho.Attribute("event")?.Value ?? "";
            var recv = ho.Elements().FirstOrDefault(e => e.Name.LocalName == "receivingUnit");
            var xfer = ho.Elements().FirstOrDefault(e => e.Name.LocalName == "transferringUnit");
            var acpt = ho.Elements().FirstOrDefault(e => e.Name.LocalName == "acceptingUnit");

            // Only update handoff event if we got an explicit event type
            // (SFDPS sometimes sends OH with no event attribute — don't clear state)
            if (!string.IsNullOrEmpty(evt))
            {
                state.HandoffEvent = evt;
                // AH (assumed/assigned handoff) with acceptance = /OK forced track
                var evtUpper = evt.ToUpperInvariant();
                state.HandoffForced = source == "AH" &&
                    (evtUpper.StartsWith("ACCEPT") || evtUpper == "EXECUTION");
            }
            if (recv is not null) state.HandoffReceiving = EventSummaryBuilder.FormatUnit(recv);
            if (xfer is not null) state.HandoffTransferring = EventSummaryBuilder.FormatUnit(xfer);
            if (acpt is not null) state.HandoffAccepting = EventSummaryBuilder.FormatUnit(acpt);
        }
    }
    else if (source == "HF" && (!string.IsNullOrEmpty(state.ClearanceHeading) || !string.IsNullOrEmpty(state.ClearanceSpeed) || !string.IsNullOrEmpty(state.ClearanceText)))
    {
        // HF without <enRoute> = clearance wipe signal.
        // Data-driven: HF-no-enRoute targets flights with active clearance at 89% rate (2x baseline),
        // and 92% of affected flights receive NO other clearing message. The absence of <enRoute>
        // in the authoritative clearance source (HF) means "no en route clearance data exists."
        var prevH = state.ClearanceHeading; var prevS = state.ClearanceSpeed; var prevT = state.ClearanceText;
        state.ClearanceHeading = null;
        state.ClearanceSpeed = null;
        state.ClearanceText = null;
        if (prevH is not null || prevS is not null || prevT is not null)
        {
            var logEntry = $"[{DateTime.UtcNow:HH:mm:ss}] {source} {state.Callsign ?? "?"}/{state.Gufi?[..8] ?? "?"} " +
                $"CLEARED_WIPED(H={prevH ?? "-"} S={prevS ?? "-"} T={prevT ?? "-"}) " +
                $"HF had no <enRoute> element (clearance removal signal)";
            clearanceLog.Enqueue(logEntry);
            while (clearanceLog.Count > MaxClearanceLogEntries) clearanceLog.TryDequeue(out _);
            Trace.Write("CLR", $"{source} {state.Callsign}/{state.Gufi?[..8]} WIPED(no-enRoute) H:{prevH ?? "-"} S:{prevS ?? "-"} T:{prevT ?? "-"}");
        }
    }

    // aircraftDescription (FH, AH, HU)
    var acft = flight.Elements().FirstOrDefault(e => e.Name.LocalName == "aircraftDescription");
    if (acft is not null)
    {
        var acType = acft.Descendants().FirstOrDefault(e => e.Name.LocalName == "icaoModelIdentifier")?.Value;
        if (!string.IsNullOrEmpty(acType)) state.AircraftType = acType;
        var reg = acft.Attribute("registration")?.Value;
        if (!string.IsNullOrEmpty(reg)) state.Registration = reg;
        var wake = acft.Attribute("wakeTurbulence")?.Value;
        if (!string.IsNullOrEmpty(wake)) state.WakeCategory = wake;
        var modeS = acft.Attribute("aircraftAddress")?.Value;
        if (!string.IsNullOrEmpty(modeS)) ModeSAddress.Report(state, modeS);
        var equip = acft.Attribute("equipmentQualifier")?.Value;
        if (!string.IsNullOrEmpty(equip)) state.EquipmentQualifier = equip;
        var perf = acft.Attribute("aircraftPerformance")?.Value;
        if (!string.IsNullOrEmpty(perf)) state.AircraftPerformance = perf;

        // Communication / datalink
        var comm = acft.Descendants().FirstOrDefault(e => e.Name.LocalName == "communication");
        if (comm is not null)
        {
            var commCode = comm.Elements().FirstOrDefault(e => e.Name.LocalName == "communicationCode")?.Value;
            if (!string.IsNullOrEmpty(commCode)) state.CommunicationCode = commCode;
            var dlCode = comm.Elements().FirstOrDefault(e => e.Name.LocalName == "dataLinkCode")?.Value;
            if (!string.IsNullOrEmpty(dlCode)) state.DataLinkCode = dlCode;
            var otherDl = comm.Attribute("otherDataLinkCapabilities")?.Value;
            if (!string.IsNullOrEmpty(otherDl)) state.OtherDataLink = otherDl;
            var otherComm = comm.Attribute("otherCommunicationCapabilities")?.Value;
            if (!string.IsNullOrEmpty(otherComm)) state.OtherCommunicationCapabilities = otherComm;
            var selcal = comm.Attribute("selectiveCallingCode")?.Value;
            if (!string.IsNullOrEmpty(selcal)) state.SELCAL = selcal;
        }

        // Navigation
        var nav = acft.Descendants().FirstOrDefault(e => e.Name.LocalName == "navigation");
        if (nav is not null)
        {
            var navCode = nav.Elements().FirstOrDefault(e => e.Name.LocalName == "navigationCode")?.Value;
            if (!string.IsNullOrEmpty(navCode)) state.NavigationCode = navCode;
            var pbn = nav.Elements().FirstOrDefault(e => e.Name.LocalName == "performanceBasedCode")?.Value;
            if (!string.IsNullOrEmpty(pbn)) state.PBNCode = pbn;
            var otherNav = nav.Attribute("otherNavigationCapabilities")?.Value;
            if (!string.IsNullOrEmpty(otherNav)) state.OtherNavigationCapabilities = otherNav;
        }

        // Surveillance
        var surv = acft.Descendants().FirstOrDefault(e => e.Name.LocalName == "surveillance");
        if (surv is not null)
        {
            var survCode = surv.Elements().FirstOrDefault(e => e.Name.LocalName == "surveillanceCode")?.Value;
            if (!string.IsNullOrEmpty(survCode)) state.SurveillanceCode = survCode;
            var otherSurv = surv.Attribute("otherSurveillanceCapabilities")?.Value;
            if (!string.IsNullOrEmpty(otherSurv)) state.OtherSurveillanceCapabilities = otherSurv;
        }
    }

    // Route (FH, AH, HU, HX). FH/AH/HU carry the canonical `nasRouteText`
    // attribute. HX (handoff route transfer) does NOT include the attribute
    // — it instead carries an `<expandedRoute>` of ordered `<routePoint>`s,
    // each with a `<point fix="...">` child. For flights we miss the FH on
    // (e.g. joined mid-flight), HX is the only route-bearing source, so we
    // synthesize a route string by concatenating fix names.
    var agreed = flight.Elements().FirstOrDefault(e => e.Name.LocalName == "agreed");
    if (agreed is not null)
    {
        var route = agreed.Elements().FirstOrDefault(e => e.Name.LocalName == "route");
        if (route is not null)
        {
            var nasRouteText = route.Attribute("nasRouteText")?.Value;
            var routeText = nasRouteText;
            // Fall back to expandedRoute when nasRouteText is absent (HX route transfers carry only
            // the fix-by-fix expandedRoute, no compact text).
            if (string.IsNullOrEmpty(routeText))
            {
                var expanded = route.Elements().FirstOrDefault(e => e.Name.LocalName == "expandedRoute");
                if (expanded is not null)
                {
                    var fixes = expanded.Elements()
                        .Where(e => e.Name.LocalName == "routePoint")
                        .Select(rp => rp.Elements().FirstOrDefault(e => e.Name.LocalName == "point")?.Attribute("fix")?.Value)
                        .Where(s => !string.IsNullOrEmpty(s))
                        .ToList();
                    if (fixes.Count > 0)
                        routeText = string.Join("..", fixes);
                }
            }
            if (!string.IsNullOrEmpty(routeText))
            {
                // Prefer the compact nasRouteText — it keeps SID/STAR and airway names (e.g.
                // "SPI TRIDE3 .. JFUND2 KORD"). The expandedRoute fallback is an all-fixes list, so it
                // may only *seed* a route we don't have yet; it must never overwrite a compact route we
                // already stored, or an HX arriving after the FH degrades the display to a wall of fixes.
                var compact = !string.IsNullOrEmpty(nasRouteText);
                if (compact || string.IsNullOrEmpty(state.Route))
                {
                    if (string.IsNullOrEmpty(state.OriginalRoute)) state.OriginalRoute = routeText;
                    state.Route = routeText;
                    // The destination was read above, so a message that changes both is seen whole.
                    state.DivertTo = RouteDiversion.DivertTo(state.Route, state.OriginalRoute, state.Destination);
                }
            }
            var rules = route.Attribute("initialFlightRules")?.Value;
            if (!string.IsNullOrEmpty(rules)) state.FlightRules = rules;

            var star = route.Descendants().FirstOrDefault(e => e.Name.LocalName == "nasadaptedArrivalRoute");
            if (star is not null) state.STAR = star.Attribute("nasRouteIdentifier")?.Value;

            // estimatedElapsedTime — FIR boundary crossing times (for ICAO EET/)
            var eets = route.Elements().Where(e => e.Name.LocalName == "estimatedElapsedTime");
            var eetParts = new List<string>();
            foreach (var eet in eets)
            {
                var elapsed = eet.Attribute("elapsedTime")?.Value; // ISO 8601 duration e.g. P0Y0M0DT1H9M0S
                var region = eet.Descendants().FirstOrDefault(e => e.Name.LocalName == "region")?.Value;
                var fix = eet.Descendants().FirstOrDefault(e => e.Name.LocalName == "point")?.Attribute("fix")?.Value;
                if (!string.IsNullOrEmpty(elapsed))
                {
                    // Parse ISO 8601 duration to HHMM
                    try
                    {
                        var ts = System.Xml.XmlConvert.ToTimeSpan(elapsed);
                        var hhmm = $"{(int)ts.TotalHours:D2}{ts.Minutes:D2}";
                        // Format: REGION/FIX HHMM or REGION HHMM or FIX HHMM
                        var label = !string.IsNullOrEmpty(region) && !string.IsNullOrEmpty(fix)
                            ? $"{region}/{fix}" : (region ?? fix ?? "");
                        if (!string.IsNullOrEmpty(label))
                            eetParts.Add($"{label}{hhmm}");
                    }
                    catch { }
                }
            }
            if (eetParts.Count > 0) state.EstimatedElapsedTimes = string.Join(" ", eetParts);
        }
    }

    // supplementalData nameValues
    var suppData = flight.Descendants().Where(e => e.Name.LocalName == "nameValue");
    foreach (var nv in suppData)
    {
        var name = nv.Attribute("name")?.Value;
        var val = nv.Attribute("value")?.Value;
        if (!string.IsNullOrEmpty(name)) nameValueKeys.AddOrUpdate(name, 1, (_, v) => v + 1);
        if (name == "FDPS_GUFI" && !string.IsNullOrEmpty(val)) state.FdpsGufi = val;
        if (name == "4TH_ADAPTED_FIELD" && !string.IsNullOrEmpty(val)) state.FourthAdaptedField = val;
        if (name == "TMI_IDS" && !string.IsNullOrEmpty(val)) state.TmiIds = val;
        // The Mode S 24-bit address, and the ONLY place SFDPS actually publishes it. The
        // aircraftDescription/@aircraftAddress read above is the documented home for it and is
        // empty on this feed — measured 0 of 8,863 live flights with a ModeSCode while
        // ADSB_02M_52B was the single most common nameValue key in the whole feed at 399,198
        // occurrences. Value is the hex prefixed with a hyphen ("-AD9003").
        //
        // Worth having for its own sake (LADD masking already keys off ModeSCode), but the
        // reason it went in is correlation: an exact Mode S match needs no distance gate and
        // cannot be ambiguous, and 21.7% of untagged TRACON targets carry a Mode S code with a
        // NON-discrete squawk, so nothing else can name them.
        if (name == "ADSB_02M_52B" && !string.IsNullOrEmpty(val))
        {
            var hex = val.TrimStart('-').Trim();
            if (hex.Length is >= 5 and <= 6
                && hex.All(c => char.IsAsciiHexDigit(c)))
                ModeSAddress.Report(state, hex.PadLeft(6, '0'));
        }
    }

    // Add event to log (store raw XML for non-TH/HZ to save memory; TH=65% of traffic)
    state.AddEvent(new FlightEvent
    {
        Time = timestamp ?? DateTime.UtcNow.ToString("o"),
        Source = source,
        Center = center,
        Summary = EventSummaryBuilder.BuildEventSummary(source, flight),
        RawXml = source is not "TH" and not "HZ" ? rawXml : null
    });

    // Detect handoff completion: controlling unit now matches receiving unit.
    // Don't require a specific HandoffEvent — handles cases where we missed the
    // INITIATION/ACCEPTANCE (e.g. server restart mid-handoff). Any time CU matches
    // recv and handoff fields are populated, the handoff has completed.
    if (!string.IsNullOrEmpty(state.HandoffReceiving))
    {
        var recvParts = state.HandoffReceiving.Split('/');
        var recvFac = recvParts[0];
        var recvSec = recvParts.Length > 1 ? recvParts[1] : "";
        if (state.ControllingFacility == recvFac && state.ControllingSector == recvSec)
        {
            state.HandoffEvent = "";
            state.HandoffReceiving = "";
            state.HandoffTransferring = "";
            state.HandoffAccepting = "";
            state.HandoffForced = false;
        }
    }

    // Track which facility reports on this flight (for "tracked by")
    if (!string.IsNullOrEmpty(center)) state.ReportingFacility = center;

    // Investigation: log all messages for flights with interim or clearance data
    // Uncomment this block + investigation logger vars + before-state vars (prevClrH etc.) to enable.
    // {
    //     bool hasInteresting = state.InterimAltitude.HasValue
    //         || !string.IsNullOrEmpty(state.ClearanceHeading)
    //         || !string.IsNullOrEmpty(state.ClearanceSpeed)
    //         || !string.IsNullOrEmpty(state.ClearanceText);
    //     bool wasInteresting = prevIA.HasValue
    //         || !string.IsNullOrEmpty(prevClrH)
    //         || !string.IsNullOrEmpty(prevClrS)
    //         || !string.IsNullOrEmpty(prevClrT);
    //     if (hasInteresting || wasInteresting || investigationWatched.ContainsKey(gufi))
    //     {
    //         investigationWatched.TryAdd(gufi, 0);
    //         bool isTH = source is "TH" or "HZ";
    //         bool thHasIa = isTH && rawXml != null && rawXml.Contains("interimAltitude");
    //         bool thHasClr = isTH && rawXml != null && rawXml.Contains("\"cleared\"");
    //         string logLine;
    //         if (!isTH || thHasIa || thHasClr)
    //         {
    //             logLine = JsonSerializer.Serialize(new
    //             {
    //                 ts = DateTime.UtcNow.ToString("o"), src = source, gufi, cs = state.Callsign,
    //                 ctrl = $"{state.ControllingFacility}/{state.ControllingSector}",
    //                 ho = state.HandoffEvent, hoRecv = state.HandoffReceiving,
    //                 b = new { ia = prevIA, aa = prevAA, ra = prevRA, ch = prevClrH, csp = prevClrS, ct = prevClrT },
    //                 a = new { ia = state.InterimAltitude, aa = state.AssignedAltitude, ra = state.ReportedAltitude,
    //                           ch = state.ClearanceHeading, csp = state.ClearanceSpeed, ct = state.ClearanceText },
    //                 thHasIa, thHasClr, xml = rawXml
    //             }, jsonOpts);
    //         }
    //         else
    //         {
    //             logLine = JsonSerializer.Serialize(new
    //             {
    //                 ts = DateTime.UtcNow.ToString("o"), src = source, gufi, cs = state.Callsign,
    //                 ra = state.ReportedAltitude, aa = state.AssignedAltitude, ia = state.InterimAltitude,
    //                 ch = state.ClearanceHeading, csp = state.ClearanceSpeed, ct = state.ClearanceText
    //             }, jsonOpts);
    //         }
    //         investigationQueue.Enqueue(logLine);
    //     }
    // }

    // Point-out investigation (disabled — complete, no acceptance signal in SFDPS)
    // var isPtHt = source is "PT" or "HT";
    // if (isPtHt) poWatched.TryAdd(gufi, 0);
    // if (isPtHt || poWatched.ContainsKey(gufi))
    // {
    //     ... investigation logging ...
    // }

    // Mark flight dirty for batched broadcast (all updates batched every 1s)
    _dirty.TryAdd(gufi, 0);
}

void SendSnapshot(WsClient client)
{
    // Send every flight the flight table or scope might want to show. ERAM
    // null-checks f.latitude before rendering (see eram.js), so position-less
    // flights coming through are silently skipped on the scope side. The
    // flight TABLE needs them so newly-filed flight plans (FH-only, no TH yet)
    // appear immediately rather than only when the airplane gets airborne and
    // a track message lands. SFDPS data is ~14% flight-plan-only at any time;
    // dropping the Latitude filter raises snapshot size from ~few MB to
    // ~6 MB extra, which is well within budget.
    var now = DateTime.UtcNow;
    // Observed fdpsFlightStatus values in SFDPS (from raw XML survey 2026-06-18):
    //   ACTIVE     - normal in-flight or filed-and-airborne
    //   PROPOSED   - filed flight plan, aircraft not yet departed (ET messages)
    //   COMPLETED  - flight terminated normally / handoff complete (HV messages)
    //   DROPPED    - track dropped by radar (RH messages)
    //   CANCELLED  - flight plan cancelled
    var summaries = flights.Values
        .Where(f =>
        {
            if (f.FlightStatus == "CANCELLED") return false;
            // Long-dropped flights are noise — drop them.
            if (f.FlightStatus == "DROPPED")
            {
                var posAge = f.LastPositionTime == default ? int.MaxValue : (int)(now - f.LastPositionTime).TotalSeconds;
                if (posAge > 60) return false;
            }
            // COMPLETED flights are useful briefly so the user sees them land,
            // then they age out via the same 60s window as DROPPED.
            if (f.FlightStatus == "COMPLETED")
            {
                var posAge = f.LastPositionTime == default ? int.MaxValue : (int)(now - f.LastPositionTime).TotalSeconds;
                if (posAge > 60) return false;
            }
            // ACTIVE with stale position past 5 min is dropped unless there's
            // an active handoff event keeping the strip relevant.
            if (f.FlightStatus == "ACTIVE" && f.Latitude.HasValue)
            {
                var posAge = f.LastPositionTime == default ? int.MaxValue : (int)(now - f.LastPositionTime).TotalSeconds;
                if (posAge > 300 && f.HandoffEvent == null) return false;
            }
            // Any non-position flight needs identifying flight-plan content
            // (callsign or destination) - prevents empty stub records from
            // being shipped. PROPOSED flights are the common case here:
            // filed but not yet departed.
            if (!f.Latitude.HasValue)
            {
                if (string.IsNullOrEmpty(f.Callsign) && string.IsNullOrEmpty(f.Destination)) return false;
            }
            // Allow ACTIVE / PROPOSED / COMPLETED / DROPPED / null. Anything
            // else is an unknown state we'd rather drop than silently include.
            if (f.FlightStatus is not null
                and not "ACTIVE" and not "DROPPED"
                and not "PROPOSED" and not "COMPLETED")
                return false;
            return true;
        })
        .Select(f => f.ToSummary(includeHistory: true, reveal: client.Reveal,
            historyMax: FlightState.WsHistoryPoints))
        .ToArray();
    Console.WriteLine($"[WS] Snapshot: {summaries.Length} flights (of {flights.Count} total)");
    var json = JsonSerializer.SerializeToUtf8Bytes(new WsMsg("snapshot", summaries), jsonOpts);
    client.Enqueue(json);
}

void Broadcast(WsMsg msg)
{
    var json = JsonSerializer.SerializeToUtf8Bytes(msg, jsonOpts);
    foreach (var (_, client) in clients)
    {
        if (client.Ws.State != WebSocketState.Open) continue;
        client.Enqueue(json);
    }
}

// LADD-aware flight broadcast: public clients get masked identities, "reveal"
// (backdoor) clients get real ones. The real payload is built lazily, only when a
// reveal client is actually connected.
void BroadcastFlights(string type, IReadOnlyList<FlightState> fs)
{
    byte[]? masked = null, revealed = null;
    foreach (var (_, client) in clients)
    {
        if (client.Ws.State != WebSocketState.Open) continue;
        if (client.Reveal)
        {
            revealed ??= JsonSerializer.SerializeToUtf8Bytes(
                new WsMsg(type, fs.Select(f => f.ToSummary(reveal: true)).ToArray()), jsonOpts);
            client.Enqueue(revealed);
        }
        else
        {
            masked ??= JsonSerializer.SerializeToUtf8Bytes(
                new WsMsg(type, fs.Select(f => f.ToSummary()).ToArray()), jsonOpts);
            client.Enqueue(masked);
        }
    }
}

void FlushDirtyBatch(ConcurrentDictionary<string, byte> dirtySet)
{
    if (dirtySet.IsEmpty) return;
    // Drain the dirty set atomically
    var gufis = dirtySet.Keys.ToArray();
    foreach (var g in gufis) dirtySet.TryRemove(g, out _);

    var dirtyFlights = new List<FlightState>(gufis.Length);
    foreach (var gufi in gufis)
    {
        // Include position-less flights too: the flight table renders them
        // (their row is just blank for lat/lon/altitude/speed columns), and
        // ERAM null-checks f.latitude before rendering so it ignores them
        // safely. Dropping these here was the root cause of "some flight
        // plans never show up" in the flight table.
        if (flights.TryGetValue(gufi, out var f))
            dirtyFlights.Add(f);
    }
    if (dirtyFlights.Count == 0) return;

    // Record for replay (always, regardless of connected clients). Masked, so a
    // replay can never leak a LADD identity that live viewers couldn't see.
    eramRecorder.RecordBatch(dirtyFlights.Select(f => f.ToReplaySummary()).ToArray(), DateTime.UtcNow);

    if (!clients.IsEmpty)
        BroadcastFlights("batch", dirtyFlights);
}

