using Microsoft.AspNetCore.Routing.Patterns;
using Microsoft.OpenApi.Models;
using Swashbuckle.AspNetCore.SwaggerGen;

/// <summary>
/// The API reference at /api-docs: Swashbuckle generates an OpenAPI 3 document from the routing
/// table and serves Swagger UI over it. Nothing here is hand-maintained per endpoint except the
/// one-line summaries, so a new /api route appears in the docs by itself.
///
/// Two things the stock generator does not do, and why:
/// - Minimal-API handlers written as <c>(HttpContext ctx) =&gt; ...</c> match the RequestDelegate
///   overload, which bypasses ApiExplorer, so roughly half the API would be missing.
///   <see cref="AllRoutesFilter"/> adds every /api route the explorer did not see, with its route
///   parameters read off the pattern. Query parameters those handlers read by hand cannot be
///   discovered and are not listed.
/// - Every endpoint is in one assembly, so the default tag is "SwimServer" for all of them.
///   They are grouped by the first path segment after /api instead (track, tbfm, nas ...).
/// </summary>
static class ApiDocs
{
    public static void AddApiDocs(this IServiceCollection services)
    {
        services.AddEndpointsApiExplorer();
        services.AddSwaggerGen(c =>
        {
            c.SwaggerDoc("v1", new OpenApiInfo
            {
                Title = "SwimReader API",
                Version = "v1",
                Description = "HTTP endpoints behind the SwimReader pages. Responses are JSON unless noted. "
                    + "WebSocket streams (/ws, /asdex/ws/{airport}, /nas/ws and others) are not described here. "
                    + "Endpoints marked operator only answer 403 without the sign-in.",
            });
            // Only the JSON API: pages, static assets and redirects are not an API.
            c.DocInclusionPredicate((_, api) => IsApi("/" + (api.RelativePath ?? "")));
            c.TagActionsBy(api => new[] { TagOf("/" + (api.RelativePath ?? "")) });
            c.OrderActionsBy(api => api.RelativePath);
            // Types with the same short name in different namespaces would otherwise collide.
            c.CustomSchemaIds(t => (t.FullName ?? t.Name).Replace('+', '.'));
            c.DocumentFilter<AllRoutesFilter>();
        });
    }

    public static void UseApiDocs(this WebApplication app)
    {
        app.UseSwagger(o => o.RouteTemplate = "api-docs/{documentName}/openapi.json");
        app.UseSwaggerUI(o =>
        {
            o.RoutePrefix = "api-docs";
            o.SwaggerEndpoint("/api-docs/v1/openapi.json", "SwimReader API v1");
            o.DocumentTitle = "SwimReader API";
            o.DocExpansion(Swashbuckle.AspNetCore.SwaggerUI.DocExpansion.None);
            o.EnableFilter();
            o.EnableTryItOutByDefault();
            o.DisplayRequestDuration();
            // The GNOME desktop look (shared/gtk.js): Swagger UI's own light page under the light
            // theme, inverted under the dark theme and on phones, which keep the old dark style.
            o.InjectJavascript("/shared/gtk.js");
            o.InjectStylesheet("/shared/gtk-theme.css");
            o.InjectStylesheet("/shared/swagger.gtk.css");
            o.InjectStylesheet("/shared/swagger-dark.css");
        });
    }

    internal static bool IsApi(string path) => path.StartsWith("/api/", StringComparison.OrdinalIgnoreCase);

    internal static string TagOf(string path)
    {
        var seg = path.Split('/', StringSplitOptions.RemoveEmptyEntries);
        return seg.Length > 1 && !seg[1].StartsWith('{') ? seg[1].ToLowerInvariant() : "misc";
    }

    /// <summary>OpenAPI path for a route pattern: constraints and catch-all markers dropped.</summary>
    internal static string OpenApiPath(RoutePattern p)
    {
        var parts = new List<string>();
        foreach (var seg in p.PathSegments)
        {
            var sb = new System.Text.StringBuilder();
            foreach (var part in seg.Parts)
                sb.Append(part switch
                {
                    RoutePatternLiteralPart l => l.Content,
                    RoutePatternParameterPart pp => "{" + pp.Name + "}",
                    RoutePatternSeparatorPart s => s.Content,
                    _ => "",
                });
            parts.Add(sb.ToString());
        }
        return "/" + string.Join('/', parts);
    }

    // One line per endpoint (the first block from the endpoint table in CLAUDE.md, the rest written
    // from each handler). A route missing here is still documented, only without a summary; add one
    // when adding a route. Keys are OpenAPI paths, so parameters are named as in the route.
    internal static readonly Dictionary<string, string> Summaries = new(StringComparer.OrdinalIgnoreCase)
    {
        ["/api/flights/{gufi}"] = "Full flight detail + all events (with index and hasXml per event)",
        ["/api/event-xml/{eventIndex}/{gufi}"] = "Raw FIXM XML for a specific event (lazy-loaded by FDIO)",
        ["/api/stats"] = "Server stats (total messages, rate, flight count)",
        ["/api/feed"] = "Per-feed throughput, parse-thread load, and broker discard counts (see Feed Health) Operator only (sign-in required).",
        ["/api/feed/stdds"] = "The other consumer's share of the STDDS queue (proxied from :5000) Operator only (sign-in required).",
        ["/api/storage"] = "Per-dataset disk use, retention span and bucket caps Operator only (sign-in required).",
        ["/api/system"] = "Process metrics for the home server card — CPU/mem/GC/threads/uptime/disk, plus wsClients and wsByFeed (see below) Operator only (sign-in required).",
        ["/api/airport/{id}"] = "Airport ops: NASR airport + runways (with TRUE/magnetic alignment and per-end wind components), current METAR, derived weather, 6 h history, and APDS runway visual range per runway end",
        ["/api/rvr"] = "APDS runway visual range: every airport with readings, each runway's touchdown/midpoint/rollout RVR in feet with trend and light settings, plus the raw values seen.",
        ["/api/rvr/{airport}"] = "APDS runway visual range for one airport (ICAO or FAA LID), with the FAA's RVR link state for it.",
        ["/api/datis"] = "D-ATIS from STDDS TDES: every airport and broadcast type (ARR/DEP/COMBINED) with its current letter and age.",
        ["/api/datis/{airport}"] = "D-ATIS for one airport (ICAO or FAA LID): the current broadcast text per type and the earlier letters; ?raw=1 adds the raw XML of the latest message.",
        ["/api/stdds/status"] = "ISMC STDDS link status: per service (TAIS/SMES/APDS/TDES) the FAA's own status, every site link with its A/B connections, the links not Normal/Online, and a service -> site -> ok|down|stale map.",
        ["/api/kml"] = "List available KML boundary files",
        ["/api/kml/{name}"] = "Serve a specific KML file from repo root",
        ["/api/route/{gufi}"] = "Resolved route waypoints (lat/lon) from NASR data",
        ["/api/nasr/status"] = "NASR data load status, counts, effective date",
        ["/api/debug/elements"] = "XML element discovery — all unique FIXM element paths (filter with ?filter=)",
        ["/api/debug/raw/{source}"] = "Raw XML sample for a message source type (e.g., TH, FH, OH)",
        ["/api/debug/xml-search"] = "Search raw XML samples for a keyword",
        ["/api/debug/namevalue-keys"] = "All unique nameValue keys seen in supplementalData",
        ["/api/debug/cpdlc"] = "CPDLC-capable flights (datalink code contains \"J\")",
        ["/api/debug/clearance"] = "Flights with clearance data (heading/speed/text)",
        ["/api/debug/flight-groups"] = "SFDPS records grouped into flights across centers' copies, with lifecycle counts (PROPOSED, AIRBORNE, LANDED, ARRIVED, LEFT, CANCELLED, ENDED, NO_RADAR)",
        ["/api/debug/dropped"] = "SFDPS DROPPED records by cause: handoff orphan, still tracked (shown ACTIVE), fresh, stale",
        ["/api/asdex"] = "Airport directory — [{airport, count, lat, lon}] sorted by track count",
        ["/api/asdex/{airport}"] = "Full snapshot for one airport — {airport, tracks:[...]}",
        ["/api/tdls"] = "TDLS directory — [{airport, aircraftCount, messageCount}] sorted by message count",
        ["/api/tdls/{airport}"] = "Full TDLS snapshot — {airport, aircraft:[...with messages]}",
        ["/api/tdls/{airport}/{aircraftId}"] = "Single aircraft message history",
        ["/api/tais"] = "TAIS directory — [{facility, trackCount}] sorted alphabetically",
        ["/api/tais/{facility}"] = "Full TAIS snapshot — {facility, tracks:[...]}",
        ["/api/history"] = "Search flight history JSONL by callsign/CID/origin/dest/registration/aircraftType (indexed) or any other field (full-day scan); max 100 results",
        ["/api/history/dates"] = "List available history dates with file sizes",
        ["/api/tbfm/center/{center}/traffic"] = "A center's metered flights joined to SFDPS positions, for its map",
        ["/api/tbfm/airport/{apt}/traffic"] = "Same for an airport's inbounds, plus the field's NASR position",
        ["/api/nas/stats"] = "Fused NAS index: entity count, per-class split, per-tier match counts, CPU/allocation per pass (?payload=1 adds the wire size) Operator only (sign-in required).",
        ["/api/nas/flow"] = "Per-airport flow restrictions: TBFM arrival metering + TFDM field constraint, joined to a NASR position",
        ["/api/tfm/airport-status"] = "fly.faa.gov-style airport status colors (TBFM holding, EDCTs to the field, ground stops) for the TSD",
        ["/api/nas/delays"] = "Per-callsign delay state for the TSD's color-by-delay: TBFM metering hold (chain maximum) and any SFDPS EDCT",
        ["/api/tfms/fca"] = "FEA/FCA outlines with floor/ceiling, schedule and flight count — ?all=1, ?type=FEA|FCA",
        ["/api/tfms/restrictions"] = "Published MIT / APREQ / ground-stop restrictions against named NAS elements",
        ["/api/tfm/reroutes"] = "ATCSCC reroute advisories from fly.faa.gov with resolved route lines and the flights included (?all=1 adds expired/cancelled)",
        ["/api/tfm/playbook"] = "National Playbook plays by category (fly.faa.gov)",
        ["/api/tfm/playbook/{key}"] = "One Playbook play: its route table, each route resolved to points",
        ["/api/tfm/cdr"] = "Coded departure routes (fly.faa.gov) by ?orig=&dest=&q=",
        ["/api/tfm/prefroutes"] = "FAA preferred routes (fly.faa.gov) by ?orig=&dest=",
        ["/api/tfm/route-resolve"] = "Resolve a route string (?route=&orig=&dest=) to named points through NASR",
        ["/api/tfm/restrictions-geo"] = "Active TFMS restrictions placed at their NAS element(s)",
        ["/api/tfdm/{airport}/queue"] = "Departure queue at one TFDM airport: per-runway taxi queues in departure order, flights at the gate, recent departures with measured ramp-to-runway taxi time, and 15-minute taxi-out bins, the queue-length history, TFDM's predicted runway schedule (ETOT per 15 min), surface metering programs and TMAT compliance. Phases come from TFDM timestamps — ?back= (departed window, min), ?ahead= (gate window, min)",
        ["/api/tfms/demand/{apt}"] = "Airport demand vs capacity in 15-minute bins: TFMS ETA/ETD split by firmness (done, active, proposed, scheduled) plus AAR/ADR from TFMS, TFDM and TBFM — ?hours=, ?back=",
        ["/api/nas/targets"] = "The fused targets themselves — ?cls=, ?bbox=s,w,n,e, ?limit=, ?delta=1, ?held=1, ?dedupe=1, ?dupes=1 Operator only (sign-in required).",
        ["/api/track/{callsign}"] = "Combined single-callsign snapshot across all sources — {callsign, found, sfdps, freqs, tfms, edct, handoffHistory, tdls, tais, asdex}",
        ["/api/aircraft/all"] = "Returns the entire aircraft database as one compact cached JSON payload for client-side sorting and filtering; identities LADD-masked unless the reveal key is present.",
        ["/api/aircraft/list"] = "Returns a filtered, sorted, paged slice of the aircraft database with a total count. Query: q, field, wake, sort, dir, offset, limit (max 500), type, operator (exact).",
        ["/api/aircraft/search"] = "Searches seen airframes by tail, ICAO 24-bit hex, SELCAL, callsign, operator or type; LADD-masked unless revealed. Query: q, limit (default 50, max 200).",
        ["/api/aircraft/stats"] = "Returns the aircraft database record count and flight-log backfill and registration-repair progress.",
        ["/api/aircraft/{id}"] = "Returns the detailed aircraft database record for one airframe id (LADD-masked unless revealed), or 404 if unknown.",
        ["/api/aircraft/{id}/flights"] = "Returns the permanent dated flight log for one tail (departure, first/last seen, callsign, origin, destination), oldest first; 404 if unknown or LADD-blocked.",
        ["/api/airlines"] = "Returns the airline carrier directory built from recent flight history; LADD-blocked tails omitted unless revealed. Query: days.",
        ["/api/airlines/status"] = "Returns the airline research index state: ready flag, window in days, flight, tail and carrier counts, catalog date, split Mode S keys and unplaced flights.",
        ["/api/airlines/tails/{key}"] = "Returns flights for one airline tail over the recent window, or 404; LADD-blocked tails omitted unless revealed. Query: days.",
        ["/api/airlines/{icao}"] = "Returns one carrier's network, fleet and per-fleet utilization intel by ICAO code, or 404. Query: days.",
        ["/api/airports/audit"] = "Checks every airport id in destination-codes.json and handoff-codes.json against NASR and reports stale ids with the NASR airport now at their coordinates.",
        ["/api/airports/research"] = "Airport research directory: every airport with airline traffic in the window, with movements, carriers, destinations and a hub class read from its share of US passenger-airline movements. Query: days.",
        ["/api/airports/research/{code}"] = "One airport's every-carrier view: routes, carrier and fleet-type movements, local hour-of-day banks, turns and overnights, per-day counts. Query: days.",
        ["/api/airports/find"] = "Returns name, city, country and coordinates for a comma-separated list of airport codes (ICAO, FAA or IATA, up to 500). Query: codes.",
        ["/api/airspace/sua"] = "Special use airspace for the TSD Map Overlays: US Alert, MOA, Prohibited, Restricted and Warning areas from the FAA ADDS Special_Use_Airspace layer, each with name, type, lower and upper altitude, times of use and outer ring. Refreshed daily and kept on disk; 502 if never fetched.",
        ["/api/airspace"] = "Lists facilities with AIXM airspace position data: update time, source, position count and age in minutes.",
        ["/api/airspace/artcc-boundaries"] = "Returns vNAS ArtccBoundaries GeoJSON (one polygon per ARTCC) verbatim as application/geo+json, or 404 if not fetched yet.",
        ["/api/airspace/favs"] = "Returns the status of the cached vNAS ERAM Fixed Airspace Volume (FAV) data per ARTCC.",
        ["/api/airspace/favs/{artcc}"] = "Returns GeoJSON of one ARTCC's vNAS sector volumes, optionally limited to slabs overlapping an altitude band; 404 if none held. Query: lowFt, highFt, sector, sentinel.",
        ["/api/airspace/{facility}/changes"] = "Returns one facility's logged sector combines and splits, newest first, kept 48 hours. Query: hours (default 24, max 48).",
        ["/api/airspace/{facility}"] = "Returns one facility's AIXM airspace position map (positions and sector-to-group), or an empty map if none is held.",
        ["/api/asdex/{airport}/holdbar-geo"] = "Serves the stored vNAS runway safety-logic hold bar GeoJSON file for an airport (K prefix added if missing), or 404.",
        ["/api/asdex/{airport}/holdbar-map"] = "Returns the empirically learned hold bar bit-to-hold-bar mapping for an airport, or an empty object if none.",
        ["/api/asdex/{airport}/vnasrules"] = "Returns the airport's vNAS ASDE-X fix rules as an ordered array of pattern/code pairs (empty if none).",
        ["/api/debug/aixm"] = "Returns AIXM airspace bridge diagnostics: message and parse counts, facilities held, last facility and Solace headers, and whether a raw sample is captured.",
        ["/api/debug/aixm/sample"] = "Returns a captured raw AIXM message as XML, or 404 if none has been captured yet.",
        ["/api/debug/altitude-log"] = "Returns the most recent altitude debug log entries as plain text. Query: last (default 200).",
        ["/api/debug/clearance-log"] = "Returns the most recent clearance-related raw SFDPS XML log entries as plain text. Query: last (default 100).",
        ["/api/debug/dupe-cids/{facility}"] = "Lists computer IDs (CIDs) held by more than one flight for a facility, with each flight's GUFI, callsign, origin, destination and status.",
        ["/api/debug/memory-log"] = "Returns this run's memory samples: one a minute for up to a day, and each new high with the routes being served at the time.",
        ["/api/debug/stores"] = "Returns estimated memory use per in-memory store (entry count and MB, largest first), sampled and kept for one minute.",
        ["/api/debug/memory"] = "Returns process memory and GC metrics (working set, heap, fragmentation, collections, total allocated, uptime) plus SFDPS flight and event counts.",
        ["/api/debug/posage"] = "Returns a histogram of position age buckets across all SFDPS flights that have a position.",
        ["/api/debug/search/{callsign}"] = "Returns up to 20 SFDPS flights whose callsign or computer ID contains the given text, with CIDs, airports and squawk.",
        ["/api/debug/stdds"] = "Returns counts of every STDDS topic/root-element combination received, most frequent first.",
        ["/api/debug/stdds/{key}"] = "Returns the first sample STDDS XML message seen for a URL-encoded topic/root-element key, or 404.",
        ["/api/debug/tais-watch"] = "Returns the current TAIS raw-XML capture callsign watch list, the log file path and its size.",
        ["/api/debug/tais-watch/log"] = "Returns the captured TAIS watch log as plain text, optionally clearing it afterward. Query: clear.",
        ["/api/debug/telegram/{callsign}"] = "Returns, as plain text, exactly what the Telegram bot would send for a callsign plus its change key, with the bot's LADD masking.",
        ["/api/dispatch/search"] = "Searches recent flight history for filed flights by route, airline or type, deduped by callsign, with gate and CDM times. Query: orig, dest, airline, type, days (1-7), limit.",
        ["/api/edst/acl"] = "ERAM D-side Aircraft List for one sector (?fac=ZDC&sec=07): flights the sector controls, has a handoff or point out for, or that TFMS predicts entering within ?ahead= minutes (default 20). Each row carries the EDST fields (CID, type, altitude, beacon code, heading/speed, route, point outs) and why it posted. ?add= posts ACIDs, CIDs or beacon codes by hand. The position's combined sectors come from the AIXM position data.",
        ["/api/edst/dep"] = "ERAM Departure List for one center (?fac=ZDC): proposed flights leaving its airports, posted 30 minutes before their TFMS proposed departure time, with EDCT. ?apts= narrows it to a list of airports; ?add= posts flights by hand.",
        ["/api/edst/fixes"] = "Route fixes still ahead of one SFDPS flight (?gufi=), resolved through NASR, with distance and estimated time at its ground speed. Feeds the EDST Route Menu's direct-to list, the Hold Data Menu and the Stop Probe Menu.",
        ["/api/wx/sigmets"] = "Current SIGMETs (convective and not) and Center Weather Advisories from the Aviation Weather Center, with their outlines, for the EDST SIG view. Cached 2 minutes; a failed fetch serves the last copy marked stale.",
        ["/api/wx/tcf"] = "The TFM Convective Forecast (TCF) from the Aviation Weather Center for the TSD weather overlay: issue time, the three valid times, and each forecast polygon with its coverage, confidence, echo tops and label point. Empty out of the convective season. Cached 5 minutes; a failed fetch serves the last copy marked stale.",
        ["/api/wx/winds"] = "Winds and temperatures aloft from the NOAA GFS model through Open-Meteo (CC BY 4.0), on a grid over the lower 48 with 11 pressure levels per point, for the EDST Wind Grid Display. ?fcst= is hours ahead (0-24, default 0). Cached 3 hours. The NWS text winds aloft product this used was retired in November 2026.",
        ["/api/edst/trial"] = "EDST trial plan probe for one flight (?gufi=): changes the cleared altitude (?alt= in hundreds of feet), the speed (?spd= knots or Mach) or flies direct to a fix (?fix=), probes the straight-line result against every positioned IFR track, and amends nothing. Returns red and yellow counts and the conflicts, plus the current plan's counts.",
        ["/api/edct"] = "Returns all SFDPS flights with an EDCT slot time, soonest first, with minutes until EDCT, departure status, route and ownership; callsigns LADD-masked unless revealed.",
        ["/api/enrich/aircraft"] = "Returns every positioned SFDPS flight's callsign, Mode S hex, squawk, position, altitude and age for callsign enrichment; LADD aircraft omitted. Operator only (sign-in required).",
        ["/api/fdio/enroute"] = "FDIO en route flight progress strips for one sector (?fac=ZDC&sec=07): flights TFMS predicts entering it, posted at the first route fix inside the sector, and departures from the center's airports. Each strip carries its print time; ?lead= is the minutes before the posted fix it prints (default 30).",
        ["/api/fdio/flight"] = "One flight's FDIO strip on demand, as a strip request (SR) prints it. ?flid= is an ACID, CID or beacon code; ?apts= gives a terminal strip, ?fac=&sec= an en route one.",
        ["/api/fdio/terminal"] = "FDIO terminal flight progress strips (?apts=DCA,IAD): departure strips printed ?dep= minutes before the proposed departure time and arrival strips printed ?arr= minutes before the coordination fix (defaults 30), in FAA JO 7110.65 2-3-4 block order.",
        ["/api/handoff-codes"] = "Returns the shared handoff display-code map from handoff-codes.json (or an empty default) as JSON.",
        ["/api/heatmap/facilities"] = "Lists facilities with replay recordings for a heatmap source, with first/last hour and hour count; 400 for an unknown source. Query: source (stars, asdex, eram).",
        ["/api/heatmap/videomaps"] = "Returns the vNAS video-map catalog for the facility's ARTCC (or a chosen one) to draw under the heatmap. Query: source, facility, artcc.",
        ["/api/heatmap/{source}/{facility}"] = "Returns heatmap points, track table and owners reduced from replay recordings over a window, building uncached hours a few per request. Query: end, hours, apt.",
        ["/api/history/pin"] = "POST: pins a flight by GUFI, persisting its record (from the body, live state or recent history files) so it survives restarts and cleanup.",
        ["/api/history/pinned"] = "Returns the full stored records of all pinned flights from pinned.jsonl.",
        ["/api/history/pins"] = "Returns all pinned-flight entries keyed by GUFI (pinned flag, pin/unpin times, callsign, origin, destination), including unpinned ones still in their grace period.",
        ["/api/history/unpin"] = "POST: unpins a flight given a JSON body {gufi}; the record is kept for a grace period. Returns 400 without gufi, 404 if not pinned.",
        ["/api/incident/{id}/range"] = "Returns the replay time ranges for an archived incident (ERAM, per-airport ASDE-X, per-facility TAIS), clamped to the incident's own window. 400 on an unsafe id.",
        ["/api/incidents"] = "GET lists archived incidents. POST starts a background archive job (callsign, area, window) and returns 202 with {jobId, status, stage}; an identical running request returns the same job.",
        ["/api/incidents/jobs/{jobId}"] = "Returns the status of a background incident-archive job: status, stage, elapsed seconds, resulting metadata and any error. 404 if unknown.",
        ["/api/incidents/{id}"] = "GET returns one archived incident's metadata (404 if missing). DELETE removes the archive and requires the operator reveal key (403 otherwise).",
        ["/api/incidents/{id}/flightplan"] = "Returns the archived flight-plan JSON file stored with an incident, or 404.",
        ["/api/itws/airport/{airport}"] = "Returns the latest ITWS products for one airport, each with full payload including the raw XML.",
        ["/api/itws/airports"] = "Returns every ITWS site seen with its message count, coordinates when known, and the product types currently held, sorted by message count.",
        ["/api/itws/history/{airport}"] = "Returns the server-captured ITWS time series for one airport: wind samples plus storm counts and max precipitation level for TRACON and 5 nm areas.",
        ["/api/itws/latest"] = "Returns a summary of every latest ITWS message held (key, product, site, sub-id, topic, times, XML size), without the XML.",
        ["/api/itws/product/{productType}"] = "Returns the latest messages for one ITWS product type across all sites, each with full payload including raw XML.",
        ["/api/itws/products"] = "Returns each ITWS product type seen with its message count and the sites currently holding a latest message, sorted by count.",
        ["/api/itws/raw-by-key"] = "Returns raw ITWS XML (application/xml) for an exact productType|site[|subId] key, or 404. Query: key.",
        ["/api/itws/raw/{productType}/{site}"] = "Returns raw ITWS XML (application/xml) for one product and site, falling back to the most recent sub-id variant, or 404.",
        ["/api/itws/sample/{productType}"] = "Returns a sample raw XML message (application/xml) for an ITWS product type as a discovery aid, or 404.",
        ["/api/itws/stats"] = "Returns ITWS feed stats: connection state, message count, product and site counts, latest count, last message time, and the Solace host, VPN and queue.",
        ["/api/itws/topics"] = "Returns up to 500 ITWS Solace topics seen with their message counts, most frequent first, as a discovery aid.",
        ["/api/login"] = "Operator sign-in via HTTP Basic Auth: valid credentials set the laddKey and sv cookies and redirect to the local path in query r; otherwise returns 401 with an HTML redirect.",
        ["/api/logout"] = "POST: deletes the operator sign-in cookies (laddKey, sv) and returns {ok: true}.",
        ["/api/metar/{station}"] = "Returns the live raw METAR text (plain text) for one station from aviationweather.gov; a 3-letter id gets a K prefix. 404 if empty, 502 on fetch failure.",
        ["/api/taf/{station}"] = "Returns the live raw TAF text (plain text) for one station from aviationweather.gov; a 3-letter id gets a K prefix. 404 if empty, 502 on fetch failure.",
        ["/api/metars"] = "Returns raw METAR text, one per line, for up to 120 stations from aviationweather.gov, cached 2 minutes per station set. Query: ids (comma-separated).",
        ["/api/nasr/airports"] = "Returns the NASR airport overlay list (FAA LID, ICAO, lat/lon, airspace class). 503 if NASR data is not loaded.",
        ["/api/nasr/airways"] = "Returns NASR airways resolved to lat/lon polylines. Query: type (HI/HIGH for J/Q/T, LO/LOW for V, or an id prefix). 503 if NASR is not loaded.",
        ["/api/nasr/runways/{id}"] = "One airport's runways from NASR for the TSD Runway Layout (FAA LID or ICAO): name, site type, city, state, reference point, and each runway with length, width, surface code and the lat/lon of both thresholds. 404 if unknown, 503 if NASR is not loaded.",
        ["/api/nasr/overlay/{kind}"] = "TSD Map Overlays points from NASR as [id, lat, lon, class] rows. kind=navaids: class H, L, T or O (High, Low, Terminal, Other, from the NAVAID service volume). kind=fixes: some of D, A, E (on a SID/DP, a STAR, an en route chart). 503 if NASR is not loaded.",
        ["/api/nasr/centerlines"] = "Returns NASR ILS/LOC/LDA approach centerline data. 503 if NASR data is not loaded.",
        ["/api/stars/emergency"] = "STARS emergency airport / heliport readout (TI 6191.409 §7.1-7.2): NASR fields meeting cat=0-4 (&lit=1), closest first, each with its two readout lines; cat=any&maxNm=1 finds the field near a slewed point.",
        ["/api/stars/hospitals"] = "STARS Hospital list (TI 6191.409 §7.5-7.6): NASR hospital heliports near lat/lon, closest first.",
        ["/api/nasr/find/{ident}"] = "Looks up a fix, navaid or airport in NASR and returns {ident, lat, lon}; 404 if not found, 503 if NASR is not loaded.",
        ["/api/nasr/navaids"] = "Returns one lat/lon per NASR navaid identifier, excluding NDBs and fan markers. 503 if NASR data is not loaded.",
        ["/api/nasr/procedures"] = "Returns NASR SID/STAR procedures for an airport as lat/lon fix sequences. Query: airport, type. 503 if NASR is not loaded.",
        ["/api/nasr/procgeo"] = "Returns full procedure geometry (all body legs and transitions as lat/lon) matched by airport code or procedure base name. Query: q, type (STAR or DP).",
        ["/api/nexrad/tile"] = "Proxies an Iowa State Mesonet NEXRAD composite tile and returns it as PNG from the same origin; 502 on failure. Query: z, x, y.",
        ["/api/replay/range"] = "Returns the recorded replay time ranges for ERAM, each ASDE-X airport and each TAIS (STARS) facility.",
        ["/api/scratchpad-rules"] = "Returns accumulated per-facility scratchpad usage statistics (sp1/sp2 values, counts, flights, top runway/destination/origin) for reverse-engineering scratchpad codes.",
        ["/api/scratchpads"] = "Returns every live and recently dropped TAIS track with scratchpads, scratchpad history, owner, fixes, direction and filed SFDPS route. Callsigns LADD-masked unless signed in.",
        ["/api/sectors"] = "Returns per-facility, per-sector track and handoff in/out counts with a 60-bucket max-pooled history sparkline. Query: rangeMin (window in minutes, 5 to 24 h).",
        ["/api/sectors/freqs"] = "Returns all facility/sector to controller frequency mappings.",
        ["/api/sectors/{fac}/{sec}/history"] = "Returns one sector's full 24-hour per-minute track-count history (1-minute samples).",
        ["/api/sectors/{fac}/{sec}/transitions"] = "Returns the top 12 handoff source and destination sectors for one sector, counted since server start.",
        ["/api/setup"] = "Local mode only. GET returns setup keys and current values with passwords masked; POST merges submitted SWIM credentials into the local config file (applied on restart).",
        ["/api/simbrief/airframes/{type}"] = "Returns SimBrief airframe variants for an ICAO type (merging type families such as E175), or an empty list for an unknown type. 502 if the SimBrief list is unavailable.",
        ["/api/simbrief/types"] = "Returns every ICAO type SimBrief has an airframe for, as {type, name}. 502 if the SimBrief list is unavailable.",
        ["/api/stars/artcc/{artccId}"] = "Returns an ARTCC's STARS facilities from vNAS adaptation, each with the feed facility id used by the TAIS track feed. 404 if the ARTCC cannot be fetched.",
        ["/api/stars/artccs"] = "Returns the list of ARTCC ids known from vNAS.",
        ["/api/stars/facility/{artccId}/{facilityId}"] = "Returns one facility's vNAS data: name, type, location, positions, STARS configuration, hasStars, feedFacilityId and its video-map metadata. 404 if not found.",
        ["/api/stars/nexrad/nearest"] = "Returns the NEXRAD station nearest a point (ICAO, name, state, lat/lon, elevation, type), or 404. Query: lat, lon.",
        ["/api/stars/nexrad/radials/{station}/{product}"] = "Decodes a NIDS volume (p94r0 or p38cr) into radials JSON with nonzero bins only; live from tgftp, or the archived Unidata volume at or before time. Query: time.",
        ["/api/stars/nexrad/stations"] = "Lists all NEXRAD radar stations with ICAO id, name, state, lat/lon, elevation and type, plus count and load time.",
        ["/api/stars/profile-json/{artccId}/{profileName}"] = "Returns one vNAS-style STARS profile for an ARTCC as JSON, or 404 if it is not found.",
        ["/api/stars/profile/{artcc}/{name}"] = "Serves one DGScope profile file as raw XML (application/xml) from the server's stars-profiles directory, with an ETag; 400 on unsafe names, 404 if missing.",
        ["/api/stars/profiles"] = "Lists the DGScope profile XML files the server can find under its stars-profiles root (ARTCC, name, size).",
        ["/api/stars/profiles/{artccId}"] = "Lists the DGScope profiles available for one ARTCC.",
        ["/api/stars/resolve/{facilityId}"] = "Returns which ARTCC a STARS facility belongs to ({facilityId, artccId}), or 404 if none is found.",
        ["/api/stars/upload-export"] = "POST: accepts a multipart CRC export ZIP (fields artccId, file), extracts it under crc-export/{artccId}/ overwriting files, and returns the video map ids now present.",
        ["/api/stars/videoMap/{artccId}/{mapId}"] = "Returns one video map's GeoJSON geometry, fetched from vNAS on demand and cached locally; 404 if unavailable.",
        ["/api/stars/videoMaps-sync"] = "Reports the status of the last video-map cache check against the vNAS catalog and what it updated.",
        ["/api/stars/videoMaps/{artccId}"] = "Lists the video map ids available for an ARTCC (vNAS catalog, or the local cache if the catalog is unreadable), with published and cached counts.",
        ["/api/tais/tcps"] = "Lists active STARS controller positions (TCPs) owning tracks, per facility, with track counts, sorted by busiest facility.",
        ["/api/tbfm/adaptation/{center}"] = "Returns one center's TBFM adaptation: meter points with arc geometry, airports, gates, stream classes and TRACONs; 404 if the center is unknown.",
        ["/api/tbfm/airport/{apt}"] = "Returns one airport's TBFM arrival metering board: metered flights grouped by callsign with their per-center chain, STAs, ETAs and delay.",
        ["/api/tbfm/airports"] = "Lists airports TBFM is metering arrivals into, with flight counts, delayed count and total/max delay, centers, TRACON, AAR and next STA.",
        ["/api/tbfm/center/{center}"] = "Returns one center's TBFM meter-point board built from its own live schedules; 404 if the center is unknown.",
        ["/api/tbfm/centers"] = "One row per TBFM center system: heartbeat and message age, schedule count, delay totals, TRACONs, adaptation size and acceptance rates.",
        ["/api/tbfm/lag"] = "Splits TBFM message age per center into upstream (the center's TBFM to the SCDS publisher) and delivery (SCDS publish to our receipt), with 10-minute floors and peaks.",
        ["/api/tbfm/debug"] = "Returns TBFM feed diagnostics: message and record counts, unknown message kinds with samples, element name counts and recent raw samples.",
        ["/api/arrivals"] = "Arrival fields with aircraft seen holding now (a 330-degree turn within 9 minutes, 25-200 nm out), from SFDPS radar tracks. Rules ported from vatflow.",
        ["/api/arrivals/{apt}"] = "One arrival field: who is holding now, holds in the last 24 h, landings per hour and per 15 minutes since the watch began, and inbound count within 40 nm by 10 nm band.",
        ["/api/tfm/prd/{apt}"] = "Preferred route check for one airport's upcoming departures (proposed, TFMS ETD within ?ahead= minutes, default 120): each filed route against the National Preferred Routes for its city pair, with eligibility (altitude, class, equipment, hours). Status ok/check/flag/na/none. Rules ported from vatflow.",
        ["/api/tfm/prd"] = "Checks one route by hand against the National Preferred Routes: ?dep=&arr=&route=&alt=(hundreds)&cls=jet|turboprop|piston&equip=(FAA suffix)&tas=. Returns the status, the best route and every candidate with its problems.",
        ["/api/tfm/compliance"] = "RT-FSA 9.0 style EDCT compliance over recorded controlled flights: GDP/AFP flights measured as departure minus the CTD held at departure inside ?early=/?late= minutes (default 5/5), ground-stopped flights compliant when they depart at or after the stop's CTD; international, data-anomaly and no-departure flights left out. By departure center, origin, carrier, element, control type and departure hour, plus the non-compliant list (with the last non-compliance reason) and flights still on the ground past their window. ?days= (1-90, default 1), ?apt=, ?dep=, ?dctr=, ?carrier=.",
        ["/api/tfm/compliance/reason"] = "Non-compliance reasons for one flight (RT-FSA Compliance Remarks). GET ?key= lists every entry; POST {key, reason, comments, facility, initials} adds one (reason is Aircraft Operator, Equipment, TMI, Weather or Other; all fields required; operator only).",
        ["/api/tfm/demand-review"] = "Demand vs. capacity after the fact, per airport over the last ?days= (1-30, default 7): recorded hourly demand forecast ?lead= hours ahead (1, 2, 4 or 6; default 2) against what landed (?side=dep: departed) and the rate in force.",
        ["/api/tfm/demand-review/{apt}"] = "One airport's recorded hours by local day: forecast at ?lead= hours ahead, rate in force and actual, with totals per day and per lead. ?days= (1-30), ?side=arr|dep.",
        ["/api/tbfm/report"] = "Recorded TBFM metering outcomes per airport over ?days= (1-90, default 7): flights, metered, hold hours, mean/p90/max hold, share frozen.",
        ["/api/tbfm/report/{apt}"] = "One airport's recorded metering report over ?days=: hold by local hour and day, distribution, where the hold sat, structure, STA accuracy vs TFMS landing, EDCT compliance, longest holds.",
        ["/api/tbfm/accuracy"] = "How close TBFM's runway STA/ETA and TFMS's ETA came to the TFMS landing time, all metered airports over ?days= (1-30, default 7): first and frozen schedule, by minutes to go, by how far out the first schedule was made, airborne vs still on the ground, error distribution, by hour, day and structure, plus a row per airport. Errors are actual minus predicted. Returns {building: true} when the report is still being read; ask again.",
        ["/api/tbfm/accuracy/{apt}"] = "The same prediction accuracy report for one airport, hours and days in its local time, with its 25 largest misses.",
        ["/api/tbfm/history/{apt}"] = "One airport's recorded metered flights for the TGUI's Traffic Count history and Delay Reporting: last ?hours= (1-48, default 24) or one UTC ?date=YYYY-MM-DD; each with first/peak/last hold and its last meter fix and runway STA. Also lists the days on file.",
        ["/api/tbfm/eram"] = "Returns compact live TBFM metering records (point, runway, STAs/ETAs, arcs, meter points, flags) used by the ERAM scope's STA/DELAY RDBs.",
        ["/api/tbfm/flight/{callsign}"] = "Returns every center's full TBFM record for one callsign, including raw flt/mrp/sch blocks and all times; empty for LADD-blocked callsigns.",
        ["/api/tbfm/stats"] = "Returns TBFM totals: centers, live centers, schedule records, distinct flights, airports, delayed flights and total delay, message count.",
        ["/api/tdls/history"] = "Searches recorded TDLS (CPDLC/departure) history across all days newest first, or one date, with LADD masking. Query: q, date, type, airport, limit.",
        ["/api/tdls/history/airports"] = "Lists airports in TDLS history with aircraft and message counts, for the whole archive from the callsign index, or one date. Query: date.",
        ["/api/tdls/history/callsign"] = "Returns where a callsign appears in TDLS history (date, airport, count) from the callsign index without reading files; empty for LADD-masked callsigns. Query: q.",
        ["/api/tdls/history/dates"] = "Lists the dates available in TDLS history.",
        ["/api/tdls/history/index"] = "Returns the TDLS callsign index state plus indexed callsign and day counts, starting the index build if needed.",
        ["/api/tfdm/debug"] = "Operator only. What the TFDM feed actually sends: element paths per message root with counts and raw samples (?filter= narrows paths). With ?cs= returns every raw time and duration TFDM sent for that callsign and the TTP terms (TOBT, TMAT, ETOT, ...) picked from them.",
        ["/api/tfdm"] = "Lists airports with TFDM flight data and the flight count at each, sorted by count.",
        ["/api/tfdm/{airport}"] = "Returns one airport's TFDM snapshot: surface/departure flights, airport info, and deduplicated terminal restrictions (TMIs).",
        ["/api/tfms/all"] = "Returns all TFMS flights, including prefiled ones with no position, with rich flight-plan fields, ordered by departure time; LADD-masked unless revealed.",
        ["/api/tfms/aptc"] = "Returns the latest TFMS APTC airport configuration for each reporting airport (rates, runway config, weather).",
        ["/api/tfms/elements"] = "Lists discovered TFMS XML element paths for investigation. Query: filter.",
        ["/api/tfms/flights"] = "Returns TFMS flights that have a position, ordered by callsign; LADD-masked unless revealed.",
        ["/api/tfms/flights/{key}"] = "Returns one TFMS flight's detail by flight key or callsign, or 404.",
        ["/api/tfms/advisories"] = "TMI advisories (GDP, ground stop, AFP, CTOP, reroute, general) as ATCSCC advisory text, newest first, plus the programs in force — ?program=, ?apt=, ?hours= (max 36), ?all=true also lists composed advisories already covered by issued text",
        ["/api/tfms/programs"] = "Traffic management programs in force: the latest GDP, GS, AFP or CTOP advisory per element that has not been cancelled, purged or expired.",
        ["/api/tfms/fi-inventory"] = "Counts of every TFMS Flow Information message kind this queue has delivered since start (msgType/first element), with first and last seen — ?samples=true adds one sample each, operator only.",
        ["/api/tfms/msgtypes"] = "Lists the TFMS message types for which a raw XML sample has been captured.",
        ["/api/tfms/raw/{msgType}"] = "Returns a captured raw XML sample (application/xml) for a TFMS message type, or 404.",
        ["/api/tfms/sectors"] = "Lists sectors seen in TFMS predicted traversal data with the number of flights per sector.",
        ["/api/tfms/sector-load"] = "Predicted sector (or ?level=center) load in 15-minute bins from TFMS traversal data: flights in each sector during each bin, airborne share, entries and per-minute peak. ?artcc= narrows to one center; ?hours= (1-8, default 4) and ?back= (0-30 min) set the window. ?combine=true rolls each ERAM sector into the position working it, from the AIXM position data.",
        ["/api/tfms/tracon-load"] = "Live STARS target counts per TRACON at or below a ceiling: ?f=PCT:170,N90:150 (ceiling in hundreds of feet). Current only, not a prediction; also lists the facilities with STARS data.",
        ["/api/tfms/sector-load/{name}"] = "One sector's (or ?level=center center's) predicted load in 15-minute bins, plus every flight predicted in it during the window with entry and exit times.",
        ["/api/tfms/sectors/{sector}"] = "Returns flights TFMS predicts will transit one sector, with entry times, ordered by entry time.",
        ["/api/tfms/stats"] = "Returns TFMS bridge stats: connection state, message counts, flight count, TMI count and client count.",
        ["/api/tfms/tmis"] = "Lists TFMS traffic management initiatives (flow area flight lists), ordered by flight count.",
        ["/api/tfms/tmis/{fcaId}"] = "Returns one TFMS TMI's detail by FCA id, or 404.",
        ["/api/pages/updated"] = "When each named page (?keys=eram,tfm/advisories, relative to wwwroot) was last changed, from git history.",
        ["/api/version"] = "Returns the deployed build's git commit hash and commit time.",
    };

    sealed class AllRoutesFilter : IDocumentFilter
    {
        private readonly EndpointDataSource _endpoints;
        public AllRoutesFilter(EndpointDataSource endpoints) => _endpoints = endpoints;

        public void Apply(OpenApiDocument doc, DocumentFilterContext context)
        {
            foreach (var ep in _endpoints.Endpoints.OfType<RouteEndpoint>())
            {
                var raw = "/" + (ep.RoutePattern.RawText ?? "").TrimStart('/');
                if (!IsApi(raw)) continue;
                var path = OpenApiPath(ep.RoutePattern);
                var methods = ep.Metadata.GetMetadata<HttpMethodMetadata>()?.HttpMethods
                              ?? (IReadOnlyList<string>)new[] { "GET" };
                if (!doc.Paths.TryGetValue(path, out var item)) { item = new OpenApiPathItem(); doc.Paths[path] = item; }
                foreach (var m in methods)
                {
                    if (!Enum.TryParse<OperationType>(m, true, out var op) || item.Operations.ContainsKey(op)) continue;
                    var operation = new OpenApiOperation
                    {
                        Tags = new List<OpenApiTag> { new() { Name = TagOf(path) } },
                        Responses = new OpenApiResponses { ["200"] = new OpenApiResponse { Description = "OK" } },
                    };
                    foreach (var p in ep.RoutePattern.Parameters)
                        operation.Parameters.Add(new OpenApiParameter
                        {
                            Name = p.Name,
                            In = ParameterLocation.Path,
                            Required = true,
                            Schema = new OpenApiSchema { Type = "string" },
                        });
                    item.Operations[op] = operation;
                }
            }
            // Summaries apply to discovered and added operations alike.
            foreach (var (path, item) in doc.Paths)
                foreach (var op in item.Operations.Values)
                    if (string.IsNullOrEmpty(op.Summary) && Summaries.TryGetValue(path, out var s)) op.Summary = s;
            // Sort paths so the UI groups read in a stable order.
            var sorted = doc.Paths.OrderBy(kv => kv.Key, StringComparer.Ordinal).ToList();
            doc.Paths.Clear();
            foreach (var (k, v) in sorted) doc.Paths[k] = v;
        }
    }
}
