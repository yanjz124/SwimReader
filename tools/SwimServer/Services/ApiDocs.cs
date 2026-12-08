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
            // The rest of the site is dark; Swagger UI ships light only.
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

    // One line per endpoint, from the endpoint table in CLAUDE.md. A route missing here is still
    // documented, only without a summary.
    internal static readonly Dictionary<string, string> Summaries = new(StringComparer.OrdinalIgnoreCase)
    {
        ["/api/flights/{gufi}"] = "Full flight detail + all events (with index and hasXml per event)",
        ["/api/event-xml/{eventIndex}/{gufi}"] = "Raw FIXM XML for a specific event (lazy-loaded by FDIO)",
        ["/api/stats"] = "Server stats (total messages, rate, flight count)",
        ["/api/feed"] = "Per-feed throughput, parse-thread load, and broker discard counts (see Feed Health) Operator only (sign-in required).",
        ["/api/feed/stdds"] = "The other consumer's share of the STDDS queue (proxied from :5000) Operator only (sign-in required).",
        ["/api/storage"] = "Per-dataset disk use, retention span and bucket caps Operator only (sign-in required).",
        ["/api/system"] = "Process metrics for the home server card — CPU/mem/GC/threads/uptime/disk, plus wsClients and wsByFeed (see below) Operator only (sign-in required).",
        ["/api/airport/{id}"] = "Airport ops: NASR airport + runways (with TRUE/magnetic alignment and per-end wind components), current METAR, derived weather, 6 h history",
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
        ["/api/tfms/fca"] = "FEA/FCA outlines with floor/ceiling, schedule and flight count — ?all=1, ?type=FEA|FCA",
        ["/api/tfms/restrictions"] = "Published MIT / APREQ / ground-stop restrictions against named NAS elements",
        ["/api/nas/targets"] = "The fused targets themselves — ?cls=, ?bbox=s,w,n,e, ?limit=, ?delta=1, ?held=1, ?dedupe=1, ?dupes=1 Operator only (sign-in required).",
        ["/api/track/{callsign}"] = "Combined single-callsign snapshot across all sources — {callsign, found, sfdps, freqs, tfms, edct, handoffHistory, tdls, tais, asdex}",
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
