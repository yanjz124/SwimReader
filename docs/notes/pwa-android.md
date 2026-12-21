# Installable app: PWA + Android shell (`mobile/`)

The site installs as a **PWA** (`wwwroot/manifest.webmanifest`, `wwwroot/sw.js`,
`wwwroot/icons/`, registered by `shared/pwa.js`, which `frame.js` loads and the unframed pages
include directly), and `mobile/` wraps it in a **Capacitor** Android shell. Both are clients of
the server: the SWIM queues can have only one consumer, so a phone can never hold the feed.
See `mobile/README.md` for building, signing and installing. **Private installs only.**

**The service worker caches nothing but its offline page.** Every page here is live and the
server cache-busts its assets, so a cached copy is only ever a wrong copy. It answers page
navigations alone (network, then `offline.html` on failure); `/api`, sockets, tiles and assets
go straight to the network. Do not turn it into an asset cache.

**The gate (`Services/AccessGate.cs`) grew two things, both needed for this:**
- **A session cookie** (`swgate`): an HMAC of the user keyed by the password, issued on any
  request that proves the login (Basic Auth or the form). It holds no secret, cannot be forged
  without the password, and changing `SWIM_GATE_PASS` revokes every one. An Android WebView
  shows no Basic Auth prompt, it just renders the 401, so the shell appends `SwimReaderApp` to
  its user agent and the server sends that user agent to **`/gate/login`** instead. Browsers
  still get the 401 and the prompt they expect.
- **Public paths**, exact matches only: the manifest, `sw.js`, `offline.html`, `/icons/`,
  `/favicon.ico` and the login page. A browser fetches the manifest and the worker without
  credentials, so behind the gate they would 401 and the site could never be installed. None
  carries traffic data. `AccessGateTests` pins the list, the cookie, and the login form's
  return path (same-site relative only, so the form cannot be an open redirect).

## The app's phone UI: a tab bar, and a home page that starts with a search

`shared/appnav.js` (loaded by `pwa.js`, so every page that registers the worker gets it) adds a
bottom tab bar, **Home / Track / Map / Airport**, but only when running as the app (the
`SwimReaderApp` user agent, or an installed PWA in standalone mode) and only at phone width. A
browser never sees it. The scopes are skipped (`/eram/scope`, `/stars/{artcc}/{fac}`, `/starsv2`,
`/asdex/{apt}`, `/heatmap`, `/dscope`): they own the whole screen and their own bottom edge.

While it shows, `html.app-nav` defines `--appnav-h` (56px plus the home-indicator inset), the body
is padded by it, and the frame's floating HOME button is hidden since the bar replaces it. A page
that pins anything to the bottom of the viewport must offset it by `var(--appnav-h, 0px)` or the
bar covers it; `/nas` does this for the map and its bottom controls (`--sa-b`).

The home page at phone width opens with a **Track a flight** search (submits to `/track/{CS}`;
`/track?q=` also works) and lays the cards out as a single-column list with the live count on the
right. Desktop is unchanged.
