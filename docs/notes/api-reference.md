# API Reference (`/api-docs`)

Generated, not hand-written: **Swashbuckle** builds an OpenAPI 3 document from the routing table
and serves Swagger UI over it (`Services/ApiDocs.cs`, home page card under TOOLS). A new `/api/`
route appears in the docs by itself. Only `/api/*` is documented; pages, static files and the
WebSockets are not.

Two gaps in the stock generator are filled in `AllRoutesFilter`:
- **A handler written as `(HttpContext ctx) => ...` matches the `RequestDelegate` overload, which
  bypasses ApiExplorer**, so about half the API was missing from a plain Swashbuckle setup. The
  filter walks `EndpointDataSource` and adds every `/api` route the explorer did not see, with its
  route parameters read off the pattern. Query parameters such handlers read by hand
  (`ctx.Request.Query[...]`) cannot be discovered and are not listed; typed handler parameters are.
- Everything is one assembly, so the default tag is "SwimServer" for all of it; operations are
  grouped by the first path segment after `/api` instead.

Every operation has a summary in `ApiDocs.Summaries` (the first 35 from the endpoint table above, the rest written from each handler) (keyed by the
OpenAPI path, so a parameter must be named as in the route: `{eventIndex}`, not `{index}`). A route
without one is still listed. The page is dark through `shared/swagger-dark.css` (an inverted
Swagger UI, since it ships light only). It sits after the host gate like every other path, and
operator-only endpoints still answer 403 from "Try it out" without the sign-in.
