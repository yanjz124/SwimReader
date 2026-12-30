// ─────────────────────────────────────────────────────────────────────────────
// STARS scope — Phase 1: foundation + chrome.
//
// Ported from github.com/yanjz124/scope:
//   • scope/STARS/PrefSet.cs            — every default value, mirrored verbatim
//   • scope/Radar.cs                    — haversine math + scan cadence
//   • scope/RadarWindow.cs              — colors (l. 60-110), AdjustedColor
//                                         (l. 782), DrawRangeRings (l. 5054),
//                                         DrawCompass (l. 4732), pan/zoom
//                                         (l. 1300-1320 mouse handlers).
//
// Anything not from the WPF source is documented in
// docs/stars/KNOWN-DEVIATIONS.md (G1..G6).
// ─────────────────────────────────────────────────────────────────────────────

const cv = document.getElementById("scope");
const ctx = cv.getContext("2d");
// Crisp STARS-style glyph rendering (KNOWN-DEVIATIONS G1 workaround): prefer
// geometric glyph metrics over hinted anti-aliasing so text matches the WPF look.
if ("textRendering" in ctx) ctx.textRendering = "geometricPrecision";

// ── Path params: /stars/{artcc}/{facility} (or /starsv2/… — the test surface with
//     the in-browser profile manager) ──────────────────────────────────────────
const pathMatch = location.pathname.match(/^\/stars(?:v2)?\/([^/]+)\/([^/]+)/);
if (!pathMatch) { location.href = "/stars"; throw new Error("bad path"); }
const ARTCC = pathMatch[1];
const FACILITY = pathMatch[2];
// Published explicitly because profile-editor.js reads `window.FACILITY`, and a
// top-level `const` is not a window property. It has a URL fallback so it worked,
// but leaving the two spellings disagreeing is how the starsState and dcb bugs
// below happened — GlobalScopeContractTests fails on any such pair now.
window.ARTCC = ARTCC;
window.FACILITY = FACILITY;
// Incident replay: /stars/{artcc}/{facility}?incident={id} plays this facility's archived TAIS
// (STARS terminal) slice instead of the live feed. Empty = normal live scope.
const INCIDENT_ID = new URLSearchParams(location.search).get("incident") || "";
// ?replay=1 opens the facility's recorded terminal data instead of the live feed (the STARS menu's
// REPLAY mode links here). Same rule as an incident: in replay mode the live stream is never opened,
// because live traffic under a replay URL looks exactly like a working replay.
const REPLAY_MODE = new URLSearchParams(location.search).has("replay");

// ── Radar time ───────────────────────────────────────────────────────────────────────────
// Every track-ageing rule in this file — LOST_TARGET_MS, the 24 s coast test, the history
// ticker, dead-reckoning, the 120 s purge — asks "how long since this track last reported".
// Live, that is wall-clock. In REPLAY it is not: the replay clock runs at the chosen speed and
// stops dead on a pause. Measuring against Date.now() therefore aged every track out 30 s after
// a pause and blanked the whole scope (the reported "replay only plays 30 seconds" — the bar
// still said Playing, so it read as a broken replay), and at 10x it held dead targets ten times
// too long. scopeNow() is EXACTLY Date.now() when live, so nothing about live changes.
//
// It returns a clock anchored near Date.now() rather than the archived timestamp — which is
// days old — so any site still comparing against Date.now() is wrong by the length of a pause
// rather than by a week.
let _rtSeen = null, _rtClock = 0;
function scopeNow() {
  const r = window.ReplayBar?.clockMs?.();
  if (r == null) { _rtSeen = null; return Date.now(); }       // live, or replay not started
  if (_rtSeen == null) { _rtSeen = r; _rtClock = Date.now(); }
  // Forward only. A backward seek must not run the ageing clock backwards; a forward one is
  // allowed to jump, because a track that has not reported in two recorded hours SHOULD age out,
  // and the snapshot the server sends after a seek re-stamps the ones that are still there.
  const d = r - _rtSeen;
  if (d > 0) _rtClock += d;
  _rtSeen = r;
  return _rtClock;
}
window.scopeNow = scopeNow;
// The web-DGScope + profile experience (engines, video maps, profile manager) is now THE STARS
// scope — promoted from the /starsv2 test surface. Always on for both /stars and /starsv2.
window.STARSV2 = true;

// ── PrefSet — defaults exactly from scope/STARS/PrefSet.cs ──────────────────
// Anything we add beyond the WPF defaults is marked with // (web-only).
const prefSet = {
  ScreenCenterPoint: { Latitude: 0, Longitude: 0 },   // set from vNAS facility location
  DisplayedMaps: [],
  // Quick-look list (RadarWindow.QuickLookList). Defaults to ALL — every associated track shows a
  // full data block — by user choice; `QALL` toggles it off (and back) for the session. A profile
  // that actually lists positions overrides it (profile.js); an empty list doesn't.
  QuickLookedTCPs: ["ALL"],
  ForceOverflightFdb: false,   // MULTI FUNC E, forced FDBs for overflights (TI 6191.409 §4.14.9)
  RangeRingsDisplayed: true,                          // (WPF defaults via ShowRangeRings field)
  RangeRingLocation: { Latitude: 0, Longitude: 0 },
  RangeRingSpacing: 5,                                // PrefSet.cs line 30
  RangeRingsCentered: false,                          // WPF default: rings anchored to RangeRingLocation (a geo
                                                      //  point set to facility center on load) so they pan with
                                                      //  the map. RR CNTR toggles screen-centered.
  DCBLocation: "Top",                                 // PrefSet.cs line 31
  OwnedDataBlockPosition: 2,        // N (LeaderDirection enum) — 0 would render "INV"
  UnownedDataBlockPosition: 2,
  UnassociatedDataBlockPosition: 2,
  DCBVisible: true,
  PTLLength: 1,
  PTLOwn: false,
  PTLAll: false,
  // Ground speed in partial data blocks. CRC: PDBs show line 2 of an FDB "with the
  // exception of ground speed, if the Facility Engineer has configured the STARS
  // system to suppress" it. A facility setting there; a user toggle here (DCB AUX
  // "PDB SPD"). On = speed shown, CRC's default.
  PdbGroundSpeed: true,
  // Hide untagged targets with no beacon code (isNoBeaconTarget): the `*` / diamond
  // returns showing only "000" or "RDR". Off = shown, as the feed sends them. Toggled by
  // DCB AUX "NO BCN"; kept in the URL (nobcn=1) and deliberately not in localStorage, so
  // a plain URL always shows every target.
  HideNoBeaconTargets: false,
  HistoryNum: 10,                 // PrefSet.cs:38 — WPF default 10
  HistoryRate: 4.5,
  LeaderLength: 1,
  Range: 6,                       // PrefSet.cs:41 — WPF default 6 NM

  AltitudeFilterAssociatedMax: 99900,
  AltitudeFilterAssociatedMin: -9900,
  AltitudeFilterUnAssociatedMax: 99900,
  AltitudeFilterUnAssociatedMin: -9900,
  LdbBeaconCodesInhibited: false,
  AdsbIndicatorsInhibited: false,   // MULTI FUNC A D S * [E|I] (TI 6191.409 Rev 30 §4.14.10)
  // PrefSet.cs:47 → BrightnessSettings: 15 separate fields per cs:72-152.
  // Each defaults to 100 (the WPF property getters return 100 when unset).
  // Compass defaults to 100 in WPF; the user's RDU profile turns it to 0 —
  // profile load supplies the override.
  // The renderer reads the SPECIFIC field per element type so the BRITE
  // submenu sliders can move them independently. Legacy collapsed aliases
  // (DataBlock / Position / Weather sole) live alongside as last-write-wins
  // mirrors for renderers that haven't been split yet.
  Brightness: {
    DCB: 100, Background: 100,
    MapA: 100, MapB: 100,
    FullDataBlocks: 100, LimitedDataBlocks: 100, OtherFDBs: 100,
    Lists: 100, Tools: 100, RangeRings: 10, Compass: 100,   // RR 10: user-requested default (a quiet backdrop)
    PositionSymbols: 100, BeaconTargets: 100, PrimaryTargets: 100,
    History: 100, Weather: 100, WeatherContrast: 100,
    // Legacy aliases (KEEP — many call sites still reference these):
    VideoMapA: 100, VideoMapB: 100,
    DataBlock: 100, Position: 100,
  },
  // Per CRC § CHAR SIZE — 5 adjustable categories. Sizes here are in pixels.
  // The DCB CHAR SIZE submenu cycles each value in steps.
  CharSize: {
    DataBlock: 14,
    Lists:     12,
    DCB:       11,
    Tools:     11,
    Position:  15,
  },
};
// Cold-start display characteristics, kept for MULTI FUNC K (TI 6191.409 §4.1.10).
const PREFSET_DEFAULTS = JSON.parse(JSON.stringify(prefSet));

// ── Colors — direct from RadarWindow.cs lines 60-110 ────────────────────────
// MUTABLE so profile.js can overwrite each field from <BackColor>/<ReturnColor>
// /etc. in the DGScope XML. The defaults below are the RadarWindow.cs ctor
// values; a loaded profile replaces only the fields it carries.
const COLORS = window.COLORS = {
  Back:        [0, 0, 0],         // BackColor = Color.Black
  RangeRing:   [140, 140, 140],   // line 63
  VideoMapA:   [140, 140, 140],   // line 66
  VideoMapB:   [140, 140, 140],   // line 69
  Return:      [30, 120, 255],    // line 72
  BeaconTarget:[0, 255, 0],       // line 74
  DataBlock:   [0, 255, 0],       // Color.Lime
  Pointout:    [255, 255, 0],     // line 80
  Claimed:     [0, 255, 255],     // Light blue for middle-clicked aircraft (#00FFFF)
  Owned:       [255, 255, 255],
  LDB:         [0, 255, 0],
  Selected:    [0, 255, 255],
  Emerg:       [255, 0, 0],
  RBL:         [255, 255, 255],
  TPA:         [90, 180, 255],
  ATPACaution: [255, 255, 0],
  ATPAAlert:   [255, 55, 0],
  Compass:     [140, 140, 140],   // RadarWindow.cs line 4736
};

// AdjustedColor — RadarWindow.cs line 776-786 (verbatim).
function adjusted([r, g, b], brightness) {
  if (brightness === 0) return "rgba(0,0,0,0)";
  const k = brightness / 100;
  return `rgb(${(r*k)|0}, ${(g*k)|0}, ${(b*k)|0})`;
}

// ── Geographic / screen math ────────────────────────────────────────────────
// Distance NM between two GeoPoints. From GeoPoint.cs DistanceTo (haversine).
function distanceNM(a, b) {
  const R = 3443.92; // nautical miles
  const φ1 = a.Latitude * Math.PI / 180;
  const φ2 = b.Latitude * Math.PI / 180;
  const dφ = (b.Latitude - a.Latitude) * Math.PI / 180;
  const dλ = (b.Longitude - a.Longitude) * Math.PI / 180;
  const h = Math.sin(dφ/2)**2 + Math.cos(φ1) * Math.cos(φ2) * Math.sin(dλ/2)**2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

// Geometry: at runtime we track the canvas size, the "scale" (NM per pixel on
// the shorter axis), and we project from geo (lon, lat) → screen (px, py)
// using a simple equirectangular projection centered at the ScreenCenterPoint.
// This mirrors RadarWindow.cs's GeoToScreen path. NOT a Mercator: STARS is
// tangent-plane at home lat (correct for the scope-sized FOV).
const view = {
  W: 0, H: 0,
  // scale = NM per (half-shorter-axis pixel). Range is "half-shorter-axis NM",
  // so scale = Range / (shorterDim/2). RadarWindow.cs: scale = Range / halfDim.
  scale: 1,
};

function resize() {
  const dpr = window.devicePixelRatio || 1;
  view.W = window.innerWidth;
  view.H = window.innerHeight;
  cv.width = view.W * dpr;
  cv.height = view.H * dpr;
  cv.style.width = view.W + "px";
  cv.style.height = view.H + "px";
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  recomputeScale();
}
function recomputeScale() {
  const halfShort = Math.min(view.W, view.H) / 2;
  view.scale = prefSet.Range / halfShort; // NM per pixel
}
window.addEventListener("resize", resize);

// Geo → screen px (origin at canvas center).
// RadarWindow.cs applies GL.Rotate(ScreenRotation, 0, 0, 1) to the scope
// matrix before rendering tracks/maps/rings. We fold the equivalent
// rotation into the projection so every consumer (drawTracks, drawRBLs,
// nexrad polygons, video maps) honors it without a separate ctx transform.
function geoToScreen(geo) {
  const ctr = prefSet.ScreenCenterPoint;
  const latFactor = Math.cos(ctr.Latitude * Math.PI / 180);
  // 1 degree latitude = 60 NM. Longitude shrinks by cos(lat).
  const dx_NM = (geo.Longitude - ctr.Longitude) * 60 * latFactor;
  const dy_NM = (geo.Latitude  - ctr.Latitude)  * 60;
  const rot = ((prefSet.ScreenRotation || 0) * Math.PI) / 180;
  const cosR = Math.cos(rot), sinR = Math.sin(rot);
  // Positive rotation = CCW in math; WPF GL.Rotate uses the same convention.
  // North (dy_NM > 0) at ScreenRotation=0 lands at top of screen (y = -dy_NM/scale).
  const rx = dx_NM * cosR - dy_NM * sinR;
  const ry = dx_NM * sinR + dy_NM * cosR;
  return {
    x: view.W / 2 + rx / view.scale,
    y: view.H / 2 - ry / view.scale, // screen Y inverted
  };
}
function screenToGeo(px, py) {
  const ctr = prefSet.ScreenCenterPoint;
  const latFactor = Math.cos(ctr.Latitude * Math.PI / 180);
  // Invert the rotation when going back screen → geo.
  const rx = (px - view.W / 2) * view.scale;
  const ry = -(py - view.H / 2) * view.scale;
  const rot = ((prefSet.ScreenRotation || 0) * Math.PI) / 180;
  const cosR = Math.cos(rot), sinR = Math.sin(rot);
  const dx_NM =  rx * cosR + ry * sinR;
  const dy_NM = -rx * sinR + ry * cosR;
  return {
    Latitude: ctr.Latitude + dy_NM / 60,
    Longitude: ctr.Longitude + dx_NM / (60 * latFactor),
  };
}

// ── Drawing primitives ──────────────────────────────────────────────────────
function clear() {
  ctx.fillStyle = adjusted(COLORS.Back, prefSet.Brightness.Background);
  ctx.fillRect(0, 0, view.W, view.H);
}

// DrawRangeRings — RadarWindow.cs line 5054.
//   rrr = (aspect>1 ? Range*1.414*aspect : Range*1.414/aspect) + distance
//   for i = spacing; i <= rrr; i += spacing: DrawCircle(rrCenter, i NM, color)
function drawRangeRings() {
  if (!prefSet.RangeRingsDisplayed) return;
  if (prefSet.Brightness.RangeRings === 0) return;
  if (prefSet.RangeRingSpacing <= 0) return;

  const ctr = prefSet.ScreenCenterPoint;
  const rrCenter = prefSet.RangeRingsCentered ? ctr : prefSet.RangeRingLocation;
  const distance = distanceNM(ctr, rrCenter);
  const aspect_ratio = view.W / view.H;
  const a = aspect_ratio > 1 ? aspect_ratio : 1 / aspect_ratio;
  const rrrMax = prefSet.Range * 1.414 * a + distance;

  const color = adjusted(COLORS.RangeRing, prefSet.Brightness.RangeRings);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;

  const rrScreen = geoToScreen(rrCenter);
  for (let i = prefSet.RangeRingSpacing; i <= rrrMax; i += prefSet.RangeRingSpacing) {
    const radiusPx = i / view.scale;
    ctx.beginPath();
    ctx.arc(rrScreen.x, rrScreen.y, radiusPx, 0, Math.PI * 2);
    ctx.stroke();
  }
}

// DrawCompass — RadarWindow.cs line 4732.
// Rectangle outline + 5°-spaced tick marks on each edge + 10°-labeled bearings.
function drawCompass() {
  if (prefSet.Brightness.Compass === 0) return;
  const color = adjusted(COLORS.Compass, prefSet.Brightness.Compass);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 1;
  ctx.font = "11px FixedDemiBold, ui-monospace, monospace";

  // pixelScale = scale (WPF: a single px in screen units; in canvas we use 1).
  const linelength = 15;
  // WPF: w = arscale.Column1.Length - pixelScale, h = arscale.Column0.Length - pixelScale
  // i.e. half-width/half-height in canvas space, minus a 1-pixel inset.
  let w = view.W / 2 - 1;
  let h = view.H / 2 - 1;
  // DCB occupies one edge — reserve its actual thickness so the compass sits
  // BELOW it (WPF lines 4744-4768: h -= dcb.Size/2 + translate dcb.Size/2).
  const dcbEl = document.getElementById("dcb");
  const dcbRect = dcbEl ? dcbEl.getBoundingClientRect() : null;
  const sideDcb = prefSet.DCBLocation === "Left" || prefSet.DCBLocation === "Right";
  const dcbSize = (prefSet.DCBVisible && dcbRect)
    ? (sideDcb ? dcbRect.width : dcbRect.height) : 0;
  let dx = 0, dy = 0;
  if (prefSet.DCBVisible && dcbSize > 0) {
    if (prefSet.DCBLocation === "Left" || prefSet.DCBLocation === "Right") {
      w -= dcbSize / 2;
      dx = prefSet.DCBLocation === "Left" ? dcbSize / 2 : -dcbSize / 2;
    } else {
      h -= dcbSize / 2;
      dy = prefSet.DCBLocation === "Top" ? dcbSize / 2 : -dcbSize / 2;
    }
  }

  ctx.save();
  ctx.translate(view.W / 2 + dx, view.H / 2 + dy);
  // canvas Y is inverted relative to WPF GL coords; flip so that "up" = -y
  ctx.scale(1, -1);

  // Rectangle outline — DrawLine x4.
  ctx.beginPath();
  ctx.rect(-w, -h, 2 * w, 2 * h);
  ctx.stroke();

  const aspect_ratio = w / h;
  const atan = Math.atan(aspect_ratio) * 180 / Math.PI;
  const h1 = h - linelength;
  const w1 = w - linelength;
  const hr = h1 / h;
  const wr = w1 / w;

  let i;
  // Top + bottom edges, ticks from 0 to atan°.
  for (i = 0; i < atan; i += 5) {
    const x = Math.tan(i * Math.PI / 180) * h;
    const x1 = x * hr;
    drawLineNoFlip( x,  h,  x1,  h1, color);
    drawLineNoFlip(-x,  h, -x1,  h1, color);
    drawLineNoFlip( x, -h,  x1, -h1, color);
    drawLineNoFlip(-x, -h, -x1, -h1, color);

    if (i % 10 === 0) {
      const line = i / 10;
      // DGScope offsets labels inward by the label height (cs:4809).
      const lh = 14;
      // RadarWindow.cs:4791-4803 — special case for i=0: top-center label
      // reads "360" not "0", AND the south-center tick stays "180" (we
      // already emit that via `${i + 180}`). For i>0 the symmetric labels
      // at 180-i (south) and 360-i (north, west side) also render.
      labelAt(line === 0 ? "360" : `${i}`, x1, h1 - lh);
      labelAt(`${i + 180}`,                -x1, -h1 + lh);
      if (line > 0) {
        labelAt(`${180 - i}`,  x1, -h1 + lh);
        labelAt(`${360 - i}`, -x1,  h1 - lh);
      }
    }
  }
  // Side edges, ticks from atan° to 90°.
  for (; i <= 90; i += 5) {
    const y = Math.tan((90 - i) * Math.PI / 180) * w;
    const y1 = y * wr;
    drawLineNoFlip( w,  y,  w1,  y1, color);
    drawLineNoFlip(-w,  y, -w1,  y1, color);
    drawLineNoFlip( w, -y,  w1, -y1, color);
    drawLineNoFlip(-w, -y, -w1, -y1, color);

    if (i % 10 === 0) {
      // INSIDE the border by the label width (cs:4844-4853), not outside it.
      const lw = ctx.measureText(`${i}`).width + 6;
      labelAt(`${i}`,         w1 - lw,  y1);
      labelAt(`${i + 180}`,  -w1 + lw, -y1);
      labelAt(`${180 - i}`,   w1 - lw, -y1);
      labelAt(`${360 - i}`,  -w1 + lw,  y1);
    }
  }
  ctx.restore();
}

function drawLineNoFlip(x1, y1, x2, y2, color) {
  ctx.strokeStyle = color;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}
function labelAt(text, x, y) {
  // Flip Y back for text rendering so glyphs aren't upside-down.
  ctx.save();
  ctx.scale(1, -1);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, x, -y);
  ctx.restore();
}

// ── Video maps (Phase 2) ────────────────────────────────────────────────────
// Mirrors scope/MapGeoJSON.cs (GeoJSON → Line decoder) + scope/VideoMap.cs
// (Number/Name/Mnemonic/Category/Lines) + RadarWindow.cs:5302 (DrawVideoMapLines).
//
// videoMaps[i] = {
//   id, name, shortName, starsId, starsBrightnessCategory, starsAlwaysVisible,
//   visible (runtime toggle),
//   category: "A" | "B",
//   lines: [{lat1,lon1,lat2,lon2}, ...]   // populated lazily on first display
// }
const videoMaps = [];

// GeoJSON geometry → flat line list (mirrors MapGeoJSON.cs GeometryToLines).
// We mirror the recursion: LineString, MultiLineString, Polygon (ring closure),
// MultiPolygon, GeometryCollection, Feature, FeatureCollection.
function geoJsonToLines(obj, out) {
  if (!obj) return;
  if (Array.isArray(obj)) { for (const o of obj) geoJsonToLines(o, out); return; }
  switch (obj.type) {
    case "FeatureCollection":
      for (const f of (obj.features || [])) geoJsonToLines(f, out);
      return;
    case "Feature":
      geoJsonToLines(obj.geometry, out);
      return;
    case "GeometryCollection":
      for (const g of (obj.geometries || [])) geoJsonToLines(g, out);
      return;
    case "LineString":
      lineStringToLines(obj.coordinates, out);
      return;
    case "MultiLineString":
      for (const ls of (obj.coordinates || [])) lineStringToLines(ls, out);
      return;
    case "Polygon":
      for (const ring of (obj.coordinates || [])) ringToLines(ring, out);
      return;
    case "MultiPolygon":
      for (const poly of (obj.coordinates || []))
        for (const ring of poly) ringToLines(ring, out);
      return;
    case "Point":
    case "MultiPoint":
      return; // no lines from points (matches WPF GeometryToLines no-op)
  }
}
function lineStringToLines(coords, out) {
  if (!Array.isArray(coords) || coords.length < 2) return;
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1], b = coords[i];
    out.push({ lon1: a[0], lat1: a[1], lon2: b[0], lat2: b[1] });
  }
}
function ringToLines(coords, out) {
  // PolygonToLines + LinearRingToLines: connect consecutive vertices AND close ring.
  if (!Array.isArray(coords) || coords.length < 2) return;
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1], b = coords[i];
    out.push({ lon1: a[0], lat1: a[1], lon2: b[0], lat2: b[1] });
  }
  // GeoJSON spec: first == last for valid rings, so the last segment closes it.
}

/**
 * Bind the DCB map buttons to the signed-on position's map group.
 *
 * In real STARS the DCB map layout belongs to the POSITION, not the facility: a TRACON
 * publishes one Mapgroup per group of TCPs and you get the one for the position you
 * signed on to. vNAS says so explicitly — every mapGroup carries a `tcps` array.
 *
 * This used to run once, inline in loadVideoMapsCatalog, reading `?tcp=` straight off the
 * URL. Two consequences, both silent:
 *   - open a facility without ?tcp= and you got mapGroups[0], whichever that happens to
 *     be in vNAS's array. Measured across all 24 ARTCCs: 97 of 213 STARS facilities
 *     publish more than one map group and 92 of those have groups whose DCB slots 1-6
 *     differ, so for most multi-group facilities the inline MAP buttons were simply
 *     somebody else's. PCT has 15 groups, SCT 33, NCT 39.
 *   - signing on afterwards with `.SO 3M` re-derived ownership (Handoff.onPositionChange)
 *     but never revisited the maps, so the buttons stayed on group 0 for the session.
 *
 * Now it is a function keyed on ownTcp(), called at bootstrap AND from setOwnTcp, so the
 * buttons track the position. No match (or no sign-on) still falls back to the first
 * group — something has to be bound — but starsState.activeMapGroupIsDefault records
 * that it is a guess rather than this position's layout.
 */
function selectMapGroup() {
  // Only true when vNAS had no maps for this facility and a DGScope profile supplied the
  // binding instead (or ?dgmaps=1 forced it). In that case the profile IS the binding and
  // there is no vNAS mapGroup to re-derive from, so leave it alone on sign-on.
  if (_profileMapsActive) return starsState.activeMapGroup;
  // The position's group, else the group of the area on screen, else the first one published.
  // Area matters because the picker opens "PCT, Mount Vernon" without signing on: that used to
  // bind Chesapeake's maps (vNAS's first group) to every area's buttons.
  const { group, source } = window.StarsMaps.pickGroup({
    groups: starsState.mapGroups, tcps: starsState.tcps, positions: starsState.areaPositions,
    areaId: starsState.area?.id, tcp: window.ownTcp && window.ownTcp(),
  });
  starsState.activeMapGroupIsDefault = source === "default";
  starsState.activeMapGroup = group;
  activeMapIds = window.StarsMaps.slotIds(group);   // slots 1-6 inline MAP buttons, 7-38 the MAPS submenu
  return group;
}

async function loadVideoMapsCatalog(starsConfig, vnasMaps) {
  // vnasMaps from /api/stars/facility/{...} carries id, name, shortName, starsId, starsBrightnessCategory.
  // starsConfig.videoMapIds is the ordered list this facility uses.
  if (!Array.isArray(vnasMaps)) return;
  for (const m of vnasMaps) {
    // starsAlwaysVisible maps are part of the display whatever is selected (CRC adaptation: the
    // base map of a small facility, Palm Beach's airspace). Most are also tdmOnly, airport
    // diagrams that CRC draws only in Top-Down mode, which this scope does not have.
    if (m.starsAlwaysVisible && m.tdmOnly !== false) continue;
    videoMaps.push({
      id: m.id,
      name: m.name || "",
      shortName: m.shortName || "",
      starsId: m.starsId ?? null,
      category: (m.starsBrightnessCategory === "B") ? "B" : "A",
      visible: false,
      always: !!m.starsAlwaysVisible,
      lines: null,        // lazy
      _loading: false,
    });
  }
  // vNAS starsConfiguration.mapGroups is the canonical DCB-button binding
  // table. Each Mapgroup (CRCARTCC.cs:171-176) has:
  //   mapIds[38] → STARS map numbers for DCB slots 1..38
  //                slots 1..6   = inline MAP buttons on the main DCB page
  //                slots 7..38  = MAPS submenu (32 buttons, CRC docs Fig. 4)
  //   tcps[]    → controller positions (e.g. "1S","1B","3M") this group
  //               applies to. Different positions in the same TRACON can
  //               and do see different DCB map layouts.
  // Selection follows the signed-on position — see selectMapGroup.
  starsState.mapGroups = Array.isArray(starsConfig?.mapGroups) ? starsConfig.mapGroups : [];
  selectMapGroup();
  // ?maps= overrides which maps are visible (persisted selection).
  if (_urlMapIds) {
    for (const m of videoMaps) m.visible = m.starsId != null && _urlMapIds.includes(m.starsId);
    for (const m of videoMaps) if (m.visible && m.lines === null) ensureMapLoaded(m);
  }
  prefSet.DisplayedMaps = videoMaps.filter(m => m.visible && m.starsId != null).map(m => m.starsId);
}

// Warm the lazy line cache for ALL of the facility's maps in the background,
// so toggling a MAP button later renders instantly. Runs at low concurrency
// after the scope is interactive; DCB-assigned maps (MAP1-6) go first. A few
// seconds of fetching up front is fine — the user opted into that tradeoff.
async function warmAllMaps() {
  const assigned = new Set(activeMapIds.filter(x => x != null));
  const queue = [...videoMaps].sort((a, b) =>
    (assigned.has(b.starsId) ? 1 : 0) - (assigned.has(a.starsId) ? 1 : 0));
  const CONCURRENCY = 6;
  let i = 0;
  async function worker() {
    while (i < queue.length) {
      const m = queue[i++];
      if (m.lines === null && !m._loading) await ensureMapLoaded(m);
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
}

// STARS v2 — replace the vNAS catalog with the DGScope profile's video maps (if any). They render
// through the same videoMaps[]/drawVideoMapLines path; <DCBButton> feeds the DCB MAP buttons and
// <DisplayedMaps> sets initial visibility. Each map's geojson is served from the profile's uploads.
async function loadProfileMaps() {
  if (!window.STARSV2) return;
  // SSA altimeter stations come from the DGScope profile's <AltimeterStations> on v2 (independent
  // of video maps) — DGScope drives the SSA METAR rows from the profile, not vNAS.
  try {
    const pr = await fetch(`/dstars/profile/${encodeURIComponent(FACILITY)}`, { credentials: "omit" });
    if (pr.ok) {
      const pd = await pr.json();
      starsState.profileAltimeters = Array.isArray(pd.AltimeterStations) ? pd.AltimeterStations : [];
      if (window.pollMetars && starsState.profileAltimeters.length) window.pollMetars();
      // Feed the profile's ATPA volumes to the client so F7 2 ATPA (enable/inhibit + per-volume) and
      // the SSA INTRAIL line work. The cones themselves come from the server (UT=6); this is the
      // command/status state DGScope keeps client-side.
      if (Array.isArray(pd.ATPAVolumes)) {
        starsState.ATPA = {
          Active: pd.ATPAActive !== false,
          Volumes: pd.ATPAVolumes.map(v => ({
            VolumeId: v.VolumeId, Active: v.Active !== false,
            TwoPointFiveEnabled: !!v.TwoPointFiveEnabled, TwoPointFiveActive: !!v.TwoPointFiveActive,
          })),
        };
      }
    }
  } catch (e) { /* leave SSA on vNAS stations */ }
  // ── Video maps: vNAS FIRST ────────────────────────────────────────────────
  // vNAS adaptation is the authoritative source for maps and for the DCB binding, and
  // it covers 213 STARS facilities with per-position mapGroups. A DGScope ScopeServer
  // profile is a legacy/reference artifact that exists for a handful of facilities
  // (PCT is the one we have), so it fills a GAP rather than overriding adaptation.
  //
  // This used to be unconditional — "profile maps supersede vNAS maps on v2" — which
  // meant the one facility that happens to have a profile silently ignored its own 237
  // published vNAS maps and its 15 position map groups. `?dgmaps=1` forces the profile
  // path for comparing the two.
  const forceDg = new URLSearchParams(location.search).get("dgmaps") === "1";
  if (videoMaps.length > 0 && !forceDg) return;
  let maps;
  try {
    const r = await fetch(`/dstars/profile/${encodeURIComponent(FACILITY)}/maps`, { credentials: "omit" });
    if (!r.ok) return;
    maps = await r.json();
  } catch (e) { return; }
  if (!Array.isArray(maps) || !maps.length) return;
  // Only reached when vNAS gave us nothing (or ?dgmaps=1): the profile IS the binding
  // now, so sign-on must not re-derive it from a vNAS group that doesn't exist.
  _profileMapsActive = true;
  videoMaps.length = 0;
  activeMapIds = Array(38).fill(null);
  for (const m of maps) {
    if (m.available === false) continue;   // geojson not uploaded for this map
    videoMaps.push({
      id: "p" + m.number, name: m.fullName || "", shortName: m.shortName || "",
      starsId: m.number, category: (m.category === "B") ? "B" : "A",
      visible: !!m.visible, lines: null, _loading: false,
      _url: `/dstars/profile/${encodeURIComponent(FACILITY)}/map/${m.number}`,
    });
    for (const tok of String(m.dcbButton || "").split(/[,;]/)) {
      const slot = parseInt(tok, 10);
      if (slot >= 1 && slot <= 38) activeMapIds[slot - 1] = m.number;
    }
  }
  prefSet.DisplayedMaps = videoMaps.filter(m => m.visible).map(m => m.starsId);
  for (const m of videoMaps) if (m.visible) ensureMapLoaded(m);
  warmAllMaps();
  console.log(`[STARSv2] loaded ${videoMaps.length} profile video maps (${prefSet.DisplayedMaps.length} visible)`);
}

async function ensureMapLoaded(map) {
  if (map.lines !== null || map._loading) return;
  map._loading = true;
  try {
    // Profile maps (STARS v2) carry their own geojson URL; vNAS maps use the catalog endpoint.
    const r = await fetch(map._url || `/api/stars/videoMap/${encodeURIComponent(ARTCC)}/${encodeURIComponent(map.id)}`);
    if (!r.ok) { map.lines = []; return; }
    const gj = await r.json();
    const out = [];
    geoJsonToLines(gj, out);
    map.lines = out;
  } catch (e) {
    console.warn(`[STARS] map ${map.id} load failed:`, e);
    map.lines = [];
  } finally {
    map._loading = false;
  }
}

function drawVideoMapLines() {
  // RadarWindow.cs:5302. Two passes: Category A then Category B, each with its
  // own brightness multiplier (Brightness.VideoMapA / VideoMapB). Lines color
  // = RGB(140,140,140) for both categories at 100%.
  const prevBlend = ctx.globalCompositeOperation;
  ctx.globalCompositeOperation = "lighter";   // G11 — additive ≈ max for gray

  for (const cat of ["A", "B"]) {
    const brightness = (cat === "A")
      ? prefSet.Brightness.VideoMapA
      : prefSet.Brightness.VideoMapB;
    if (brightness === 0) continue;
    const baseColor = (cat === "A") ? COLORS.VideoMapA : COLORS.VideoMapB;
    const color = adjusted(baseColor, brightness);
    ctx.strokeStyle = color;
    // WPF line width = GL default 1.0 px; on canvas2D a 1px stroke gets
    // antialiased to near-invisible thinness. 1.25 matches the WPF visual
    // weight after subpixel rendering.
    ctx.lineWidth = 1.25;

    let count = 0;
    ctx.beginPath();
    for (const m of videoMaps) {
      if (m.category !== cat) continue;
      if (!window.StarsMaps.isShown(m)) continue;
      if (m.lines === null) { ensureMapLoaded(m); continue; }
      for (const ln of m.lines) {
        const p1 = geoToScreen({ Latitude: ln.lat1, Longitude: ln.lon1 });
        const p2 = geoToScreen({ Latitude: ln.lat2, Longitude: ln.lon2 });
        // Cull lines wholly off-screen
        if ((p1.x < 0 && p2.x < 0) || (p1.x > view.W && p2.x > view.W) ||
            (p1.y < 0 && p2.y < 0) || (p1.y > view.H && p2.y > view.H)) continue;
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        if (++count > 8000) { ctx.stroke(); ctx.beginPath(); count = 0; }
      }
    }
    ctx.stroke();
  }
  ctx.globalCompositeOperation = prevBlend;
}

// Phase 2 temp map panel removed in Phase 4 — real DCB MAPS submenu serves the
// same toggles. (G9 retirement.)

// DCB state — DGScope TCP.DCBMapList[38] (RadarWindow.cs:812-814, 3909, 3959):
//   activeMapIds[0..5]  = inline MAP buttons on the main DCB page
//   activeMapIds[6..37] = MAPS submenu (32 buttons)
// Sourced from the vNAS Mapgroup matching the active TCP (per area /
// position selection). A DGScope profile XML can still overwrite this when
// loaded.
let activeMapIds = Array(38).fill(null);
// True once a DGScope v2 profile has replaced the vNAS catalog + DCB binding for this
// facility. Checked by selectMapGroup so a later sign-on doesn't undo it.
let _profileMapsActive = false;
function dcbMapAt(i) {
  // i ∈ [0..5] for inline MAP buttons.
  const starsId = activeMapIds[i];
  if (starsId == null) return null;
  return videoMaps.find(m => m.starsId === starsId) || null;
}
function dcbSubmenuMapAt(i) {
  // i ∈ [0..31] for MAPS submenu (offsets into activeMapIds[6..37]).
  const starsId = activeMapIds[i + 6];
  if (starsId == null) return null;
  return videoMaps.find(m => m.starsId === starsId) || null;
}
// NOTE: there is deliberately no `mapButtonAssignments` variable any more. It was a
// back-compat alias bound once at module load, and both selectMapGroup() and
// loadProfileMaps() REASSIGN activeMapIds rather than mutating it — so the alias went
// stale immediately and anything reading or writing it was talking to a dead array.
// window.mapButtonAssignments is a live getter at the bottom of this file instead.

// Apply a DGScope profile XML: prefSet overrides + DCBMapList + DisplayedMaps.
// Backend serializes with camelCase per ServerContext JsonSerializer settings.
async function applyProfile(profileName) {
  try {
    // vNAS-format JSON profile (?profile=NAME). DGScope XML profile lives at
    // /api/stars/profile/{x}/{y} and is loaded by profile.js StarsProfile.load.
    const p = await fetch(`/api/stars/profile-json/${encodeURIComponent(ARTCC)}/${encodeURIComponent(profileName)}`)
      .then(r => r.json());
    if (!p) return;
    // Map camelCase API field → PascalCase prefSet field.
    const fieldMap = {
      range: "Range", rangeRingSpacing: "RangeRingSpacing",
      dcbLocation: "DCBLocation", dcbVisible: "DCBVisible",
      historyNum: "HistoryNum", historyRate: "HistoryRate",
      leaderLength: "LeaderLength", ptlLength: "PTLLength",
      altitudeFilterAssociatedMin: "AltitudeFilterAssociatedMin",
      altitudeFilterAssociatedMax: "AltitudeFilterAssociatedMax",
      altitudeFilterUnAssociatedMin: "AltitudeFilterUnAssociatedMin",
      altitudeFilterUnAssociatedMax: "AltitudeFilterUnAssociatedMax",
    };
    if (p.prefSet) {
      for (const [src, dst] of Object.entries(fieldMap)) {
        if (p.prefSet[src] != null) prefSet[dst] = p.prefSet[src];
      }
      // Brightness keys. WPF PrefSet.cs:55-63 has 14 separate categories.
      // Several map to a single slot in our scheme (DataBlock collapses
      // FullDataBlocks/LimitedDataBlocks/OtherFDBs; Position collapses
      // PositionSymbols/BeaconTargets/PrimaryTargets). Each direction is
      // explicit so order is irrelevant and there is no collision.
      // CRITICAL: Tools is a SEPARATE WPF category - it must not overwrite
      // Lists. Profile PCT_Mount Vernon had Lists=75 and Tools=45; the
      // old `Tools: "Lists"` mapping was silently dimming the SSA/MCA.
      const b = p.prefSet.brightness || {};
      if (b.DCB             != null) prefSet.Brightness.DCB        = b.DCB;
      if (b.Background      != null) prefSet.Brightness.Background = b.Background;
      if (b.MapA            != null) prefSet.Brightness.VideoMapA  = b.MapA;
      if (b.MapB            != null) prefSet.Brightness.VideoMapB  = b.MapB;
      if (b.Lists           != null) prefSet.Brightness.Lists      = b.Lists;
      if (b.Tools           != null) prefSet.Brightness.Tools      = b.Tools;
      if (b.History         != null) prefSet.Brightness.History    = b.History;
      if (b.RangeRings      != null) prefSet.Brightness.RangeRings = b.RangeRings;
      if (b.Compass         != null) prefSet.Brightness.Compass    = b.Compass;
      if (b.Weather         != null) prefSet.Brightness.Weather         = b.Weather;
      if (b.WeatherContrast != null) prefSet.Brightness.WeatherContrast = b.WeatherContrast;
      // Per PrefSet.cs:92,107,112 these are 3 distinct fields — load each
      // into its own slot. The BRITE FDB/LDB/OTH buttons drive them
      // independently. Collapsed Brightness.DataBlock alias is mirrored
      // last-write-wins for renderers that haven't been split yet.
      if (b.FullDataBlocks    != null) prefSet.Brightness.FullDataBlocks    = b.FullDataBlocks;
      if (b.LimitedDataBlocks != null) prefSet.Brightness.LimitedDataBlocks = b.LimitedDataBlocks;
      if (b.OtherFDBs         != null) prefSet.Brightness.OtherFDBs         = b.OtherFDBs;
      prefSet.Brightness.DataBlock = prefSet.Brightness.FullDataBlocks;
      // Per PrefSet.cs:102-110 these are 3 distinct fields.
      if (b.PositionSymbols != null) prefSet.Brightness.PositionSymbols = b.PositionSymbols;
      if (b.BeaconTargets   != null) prefSet.Brightness.BeaconTargets   = b.BeaconTargets;
      if (b.PrimaryTargets  != null) prefSet.Brightness.PrimaryTargets  = b.PrimaryTargets;
      prefSet.Brightness.Position = prefSet.Brightness.PositionSymbols;
    }
    if (p.screenCenterPoint) {
      prefSet.ScreenCenterPoint = {
        Latitude: p.screenCenterPoint.latitude,
        Longitude: p.screenCenterPoint.longitude,
      };
      prefSet.RangeRingLocation = { ...prefSet.ScreenCenterPoint };
    }
    // Write the DCB binding where the buttons actually read it. This used to assign to
    // `mapButtonAssignments`, a back-compat alias that captured the array by reference at
    // module load — while dcbMapAt()/dcbSubmenuMapAt() read `activeMapIds`, which
    // selectMapGroup and loadProfileMaps both REASSIGN. So the alias pointed at a
    // long-dead array and a `?profile=` profile's map buttons were silently ignored.
    if (Array.isArray(p.tcp?.dcbMapList)) {
      activeMapIds = Array(38).fill(null);
      for (let i = 0; i < Math.min(38, p.tcp.dcbMapList.length); i++)
        activeMapIds[i] = p.tcp.dcbMapList[i] != null ? p.tcp.dcbMapList[i] : null;
      _profileMapsActive = true;   // an explicit per-position binding; don't re-derive it
    }
    if (Array.isArray(p.displayedMaps)) {
      const set = new Set(p.displayedMaps);
      for (const m of videoMaps) m.visible = set.has(m.starsId);
    }
    recomputeScale();
    if (dcb) dcb.render();
    console.log(`[STARS] profile ${profileName} applied: range=${prefSet.Range} maps=${activeMapIds.filter(x => x != null).length}`);
  } catch (e) { console.error("[STARS] profile load failed:", e); }
}

// ── DSTARS track stream (Phase 3a) ──────────────────────────────────────────
// Source: DGScope.Receivers.ScopeServer/JsonUpdate.cs + ScopeServerClient.cs
// + Track.cs + FlightPlan.cs (the DGScope client this scope mirrors).
//
// SwimReader.Server emits newline-delimited JSON at /dstars/{facility}/updates
// matching DstarsTrackUpdate / DstarsFlightPlanUpdate / DstarsDeletionUpdate
// (see src/SwimReader.Server/Adapters/Dstars*.cs).
//
// We use HTTP streaming via fetch+ReadableStream (the WebSocket alternative
// requires proxy work and HTTP-stream is well-supported in browsers).
//
// Phase 3a renders position SYMBOLS ONLY (no data blocks, leaders, history,
// PTLs). Phase 3b adds the rest.

const tracks = new Map();        // Guid → Track {Location, Squawk, Callsign, ...}
const claimedTracks = new Set(); // Guids of tracks middle-clicked by user (light blue)
const flightPlans = new Map();   // Guid → FlightPlan {AssociatedTrackGuid, Owner, ...}
const trackToFp = new Map();     // trackGuid → flightPlan (cached lookup)
const dstarsState = { connected: false, msgCount: 0, lastError: null };

// The id the TRACK feed publishes under, which is not always the facility's own. vNAS still calls
// Palm Beach PBI (that's where the video maps live) while STDDS/TAIS publishes it as the renamed
// DJT — so the scope reads adaptation under one id and subscribes under the other. The server
// works it out from vNAS's own `internalAirports` and hands it back as `feedFacilityId`;
// `?dstars=` still wins for manual override.
let feedFacilityId = null;   // set from /api/stars/facility during bootstrap
function dstarsFacility() {
  const qs = new URLSearchParams(location.search);
  return qs.get("dstars") || feedFacilityId || FACILITY;
}

// Command channel — POST a partial FlightPlanUpdate to the authoritative Dstars server
// (SwimReader.Server), exactly like DGScope's ScopeServerClient.Send(). The server records it as a
// controller override and rebroadcasts the merged FP to every client of the facility, so STARS
// commands (scratchpad, type, ownership, handoff) actually persist over the read-only feed and are
// shared. `fields` uses the DGScope FlightPlanUpdate names; "" clears, null/absent = unchanged.
// UpdateType 2 (in fields.UpdateType) drops all overrides for the track.
function sendFpUpdate(guid, fields) {
  if (!guid) return;
  const body = JSON.stringify(Object.assign({ Guid: guid, UpdateType: 1 }, fields));
  fetch(`/dstars/${encodeURIComponent(dstarsFacility())}/update`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    credentials: "omit",
  }).catch(() => { /* best-effort; local mutation already reflects intent */ });
}
window.sendFpUpdate = sendFpUpdate;

// The feed has no keepalive and fetch has no timeout, so a connection that dies silently — tab
// backgrounded/frozen, laptop sleep, Wi-Fi change, a proxy dropping a slow reader — leaves
// reader.read() (or a fresh fetch) pending FOREVER. The retry loop below then never gets another
// turn and only a page refresh recovers. Every attempt therefore carries an AbortController, and:
//   • a watchdog aborts it when no bytes have arrived for DSTARS_STALL_MS,
//   • returning to the tab / the network coming back / a bfcache restore abort it immediately
//     when the stream has gone quiet, so you reconnect the moment you look at the scope.
// An abort surfaces as an exception, which drops into the normal reconnect path.
const DSTARS_STALL_MS = 45000;   // generous: a very quiet facility can idle for a while
let _dstarsAbort = null;         // AbortController of the in-flight attempt (null while backing off)
let _dstarsKicked = false;       // reconnect right away instead of the normal 3 s backoff
function dstarsKick(reason) {
  if (!_dstarsAbort) return;
  dstarsState.lastError = reason;
  _dstarsKicked = true;
  try { _dstarsAbort.abort(); } catch { /* already settled */ }
}
function dstarsQuietFor() { return Date.now() - (dstarsState.lastDataAt || 0); }

async function startDstars() {
  const fac = dstarsFacility();
  const url = `/dstars/${encodeURIComponent(fac)}/updates`;
  setInterval(() => {
    if (_dstarsAbort && dstarsQuietFor() > DSTARS_STALL_MS) dstarsKick("stalled - reconnecting");
  }, 5000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && dstarsQuietFor() > 5000) dstarsKick("resumed - reconnecting");
  });
  window.addEventListener("online", () => dstarsKick("network back - reconnecting"));
  window.addEventListener("pageshow", (e) => { if (e.persisted) dstarsKick("restored - reconnecting"); });

  while (true) {
    const ac = new AbortController();
    _dstarsAbort = ac;
    _dstarsKicked = false;
    dstarsState.lastDataAt = Date.now();   // the watchdog also covers a fetch that never answers
    try {
      dstarsState.lastError = null;
      const r = await fetch(url, { credentials: "omit", signal: ac.signal });
      if (!r.ok) throw new Error("HTTP " + r.status);
      dstarsState.connected = true;
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        dstarsState.lastDataAt = Date.now();
        buf += dec.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          try { handleUpdate(JSON.parse(line)); }
          catch (e) { /* skip malformed */ }
        }
      }
    } catch (e) {
      if (!_dstarsKicked) dstarsState.lastError = String(e).slice(0, 100);
    }
    _dstarsAbort = null;
    dstarsState.connected = false;
    // Reconnect: immediately after a deliberate kick, otherwise with the normal backoff.
    await new Promise(res => setTimeout(res, _dstarsKicked ? 250 : 3000));
  }
}

// ── Incident replay (archived TAIS/STARS terminal) ──────────────────────────
// Instead of the live DSTARS stream, drive the same track/flightPlan model from a
// recorded TAIS slice via the shared ReplayBar. Each recorded TAIS summary
// (TaisTrack.ToJson) is translated into the DGScope-shaped track + flight-plan
// updates the renderer already understands, keyed by facility:trackNum.
let _replayCentered = false;
let _replayActive = false;   // true while an incident replay is playing (drives the topbar + SSA clock)
function replayGuid(fac, trackNum) { return `${fac || FACILITY}:${trackNum}`; }
/// TAIS reports the ICAO 24-bit address as hex ("a40cdf"); DGScope stores it as an int and treats
/// 0 as "no Mode S". Returns undefined when absent/unparseable so the field is simply not set.
function modeSInt(hex) {
  const n = parseInt(hex || "", 16);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}
function clearReplayTracks() {
  tracks.clear(); flightPlans.clear(); trackToFp.clear();
  if (typeof claimedTracks?.clear === "function") claimedTracks.clear();
}
function applyTaisRecord(r) {
  if (!r || r.trackNum == null) return;
  const guid = replayGuid(r.facility, r.trackNum);
  handleTrackUpdate({
    Guid: guid,
    Location: (r.lat != null && r.lon != null) ? { Latitude: r.lat, Longitude: r.lon } : undefined,
    // DGScope shape: { Value: feet, AltitudeType: 0 Pressure | 1 True | 2 Unknown }. A bare number
    // leaves t.Altitude?.Value undefined, so buildDataBlock fell through to "RDR" and EVERY aircraft
    // lost its Mode C readout. TAIS reportedAltitude is a Mode C (pressure) altitude in feet.
    Altitude: r.altFt != null ? { Value: r.altFt, AltitudeType: 0 } : undefined,
    GroundSpeed: r.gs,
    GroundTrack: r.trk,
    VerticalRate: r.vs,
    // Squawk is what the transponder is actually REPLYING (DGScope Aircraft.Squawk drives the LDB
    // beacon line and the PrimaryOnly test). Falling back to the flight plan's assigned code would
    // invent a readout for an aircraft that isn't squawking it — the assigned code travels on the
    // flight plan below as AssignedSquawk instead.
    Squawk: r.reportedSqk || undefined,
    Callsign: r.callsign || undefined,
    // DGScope ModeSCode is an int (Aircraft.cs:12) tested as `== 0`; TAIS gives a hex string.
    ModeSCode: modeSInt(r.modeS),
  });
  // Only tracks that actually carry flight-plan data are ASSOCIATED. TAIS supplies a callsign only
  // once a track is matched to a flight plan (~6% of recorded records); attaching an empty plan to
  // every track made unassociated targets render as associated ones with a blank data block.
  if (!(r.callsign || r.acType || r.owner || r.sp1 || r.sp2 || r.entryFix)) return;
  handleFlightPlanUpdate({
    Guid: guid,
    Callsign: r.callsign, AircraftType: r.acType, WakeCategory: r.wake, FlightRules: r.rules,
    Origin: r.origin, Destination: r.dest, EntryFix: r.entryFix, ExitFix: r.exitFix,
    RequestedAltitude: r.reqAlt, Scratchpad1: r.sp1, Scratchpad2: r.sp2, Runway: r.runway,
    Owner: r.owner, PendingHandoff: r.handoff, AssignedSquawk: r.assignedSqk,
    EquipmentSuffix: r.equip, HandoffOcr: r.handoffOcr, AssociatedTrackGuid: guid,
  });
}
// Center on the traffic the first time data arrives, but only if facility config
// didn't already provide a real center (wrong/absent ARTCC → bootstrap left it at 0,0).
function replayAutoCenter(list) {
  if (_replayCentered || (starsState && starsState.facilityLocation)) return;
  const pts = (list || []).filter(r => r && r.lat != null && r.lon != null);
  if (!pts.length) return;
  let la = 0, lo = 0; for (const p of pts) { la += p.lat; lo += p.lon; }
  la /= pts.length; lo /= pts.length;
  prefSet.ScreenCenterPoint = { Latitude: la, Longitude: lo };
  prefSet.RangeRingLocation = { Latitude: la, Longitude: lo };
  if (starsState) starsState.facilityLocation = { Latitude: la, Longitude: lo };
  if (typeof recomputeScale === "function") recomputeScale();
  _replayCentered = true;
}
function startTaisReplay() {
  // Recordings are filed under the id the feed publishes, not the vNAS facility id — there are
  // no `replay/tais/PBI` hours, only `DJT` ones, for the same reason the live stream differs.
  const fac = dstarsFacility().toUpperCase();
  // Two sources, same recordings and same bar: an archived incident's own slice, or the rolling
  // per-facility recording the server keeps for every facility with a TAIS feed.
  const inc = INCIDENT_ID ? encodeURIComponent(INCIDENT_ID) : "";
  document.title = `STARS ${FACILITY} — ${inc ? "incident replay" : "replay"}`;
  if (!window.ReplayBar) { console.error("[STARS] ReplayBar not loaded"); return; }
  ReplayBar.init({
    wsPath: inc ? `/replay/incident/${inc}/tais/ws/${encodeURIComponent(fac)}`
                : `/replay/tais/ws/${encodeURIComponent(fac)}`,
    rangeUrl: inc ? `/api/incident/${inc}/range` : "/api/replay/range",
    rangeKey: "tais",
    rangeSubKey: fac,
    // Seed the SSA clock from the start time rather than waiting for the first record: until
    // one arrives the status area was showing LIVE time on a replay page.
    onStart:    (iso)  => { _replayActive = true; clearReplayTracks();
                            if (window.SSA && iso) window.SSA.replayTime = iso; },
    onTime:     (iso)  => { if (window.SSA) window.SSA.replayTime = iso; },   // SSA clock → replay time
    // Reconcile, like ERAM's applyReplaySnapshot. The recorder writes a full snapshot every 2 min
    // and the replay re-sends it mid-playback (and again on every viewport re-snapshot); clearing
    // here wiped every history trail, leader override and owned/quick-look state each time, and
    // every target came back "fresh". Only tracks the snapshot no longer lists are dropped.
    // onStart / onStop still clear, so a seek or a new session starts clean.
    onSnapshot: (list) => {
      const keep = new Set();
      for (const r of (list || [])) if (r && r.trackNum != null) keep.add(replayGuid(r.facility, r.trackNum));
      for (const g of [...tracks.keys()]) if (!keep.has(g)) handleDeletion({ Guid: g });
      (list || []).forEach(applyTaisRecord); replayAutoCenter(list);
    },
    onBatch:    (list) => { (list || []).forEach(applyTaisRecord); replayAutoCenter(list); },
    onRemove:   (d)    => { if (d && d.trackNum != null) handleDeletion({ Guid: replayGuid(d.facility, d.trackNum) }); },
    onStop:     ()     => { _replayActive = false; if (window.SSA) window.SSA.replayTime = null; clearReplayTracks(); },
  });
  ReplayBar.open();
}

function handleUpdate(u) {
  dstarsState.msgCount++;
  switch (u.UpdateType) {
    case 0: handleTrackUpdate(u); return;
    case 1: handleFlightPlanUpdate(u); return;
    case 2: handleDeletion(u); return;
    // 3 = weather, handled in Phase 10
    case 4: handleCA(u); return;   // server-side Conflict Alert (DGScope's engine)
    case 5: handleMSAW(u); return; // server-side MSAW / low-altitude (DGScope's engine)
    case 6: handleATPA(u); return; // server-side ATPA in-trail mileage (DGScope's engine)
  }
}

// Server-side ATPA (Automated Terminal Proximity Alert). SwimReader.Server runs DGScope's ATPA
// engine over the facility's profile volumes and sends per-track in-trail data as UpdateType 6:
// M=mileage to leader, R=required, S=status (1 Monitor/2 Caution/3 Alert), B=bearing to leader.
// ATPAMileageNow already renders on FDB line 3; status drives its color, B the (future) cone.
function handleATPA(u) {
  if (!window.STARSV2) return;   // ATPA is a v2-only display for now (keeps /stars as-is)
  const byGuid = new Map();
  for (const t of (u.Tracks || [])) byGuid.set(String(t.Guid), t);
  for (const [guid, t] of tracks) {
    const a = byGuid.get(String(guid));
    if (a) {
      t.ATPAMileageNow = a.M;
      t._atpaRequired = a.R;
      t._atpaStatus = a.S;       // 1 Monitor, 2 Caution, 3 Alert
      t._atpaBearing = a.B;
    } else if (t.ATPAMileageNow != null) {
      t.ATPAMileageNow = null; t._atpaRequired = null; t._atpaStatus = null; t._atpaBearing = null;
    }
  }
}

// Server-side MSAW (low-altitude alert). SwimReader.Server runs DGScope's MSAW engine over the
// facility's profile volumes and sends the set of tracks in alert as UpdateType 5; we drive t._msaw
// from it (line-0 "LA"). Only sent for facilities whose profile defines MSAW volumes.
function handleMSAW(u) {
  if (!window.STARSV2) return;   // MSAW is a v2-only display for now (keeps /stars as-is)
  const set = new Set((u.Guids || []).map(String));
  for (const [guid, t] of tracks) {
    const on = set.has(String(guid));
    if (t._msaw && !on) t._laAcked = false;   // alert cleared → reset the ack
    t._msaw = on;
  }
}

// Server-side Conflict Alert (STCA). SwimReader.Server runs DGScope's actual
// ConflictAlertSystem over the live feed and sends the current set of conflicting track
// guids as UpdateType 4. We drive t._stca from it — the authoritative DGScope computation
// replacing the local scanSTCA reimplementation. Real DGScope clients ignore UT=4.
function handleCA(u) {
  _lastServerCA = Date.now();
  // [guidA, guidB, "CA"|"MCI"] — MCI when one of the pair is an unowned (unassociated) target.
  // Feeds the LA/CA/MCI list in ssa.js (DGScope RenderLACAMCIList).
  // Zones / ZoneList: CA suppression zones (TI 6191.409 §8.4), applied in cainhib.js.
  window.StarsCaInhibit?.setZones(u.Zones || {}, u.ZoneList);
  if (Array.isArray(u.Pairs)) { applyCaPairs(u.Pairs); return; }
  // An older server sends only the guid set: no pairs, so no pair-wise inhibit is possible.
  window.caPairsRaw = window.caPairs = [];
  const set = new Set((u.Guids || []).map(String));
  for (const [guid, t] of tracks) setStca(t, set.has(String(guid)));
}
function setStca(t, on) {
  if (t._stca && !on) t._caAcked = false;   // conflict cleared → reset the ack
  t._stca = on;
}

// The CA inhibit commands (cainhib.js, TI 6191.409 §7.9-7.17) decide which of the engine's pairs
// are shown. window.caPairsRaw keeps them all, because <CA> P and <CA> <slew> act on a current
// conflict whether or not it is displayed; window.caPairs is what the data blocks and the
// LA/CA/MCI list show.
function caCtx() {
  const fpOf = g => trackToFp.get(g) ?? trackToFp.get(String(g));
  const me = (ownTcp() || "").trim().toUpperCase();
  return {
    owned: g => { const fp = fpOf(g); return !!me && !!fp && (fp.Owner || "").trim().toUpperCase() === me; },
    squawk: g => { const t = tracks.get(g) ?? tracks.get(String(g)); return t?.Squawk ? String(t.Squawk).padStart(4, "0") : null; },
    alive: g => tracks.has(g) || tracks.has(String(g)),
    handoff: g => !!fpOf(g)?.PendingHandoff,
  };
}
function applyCaPairs(raw) {
  if (raw) window.caPairsRaw = raw;
  const CI = window.StarsCaInhibit;
  const ctx = caCtx();
  if (CI) CI.sweep(ctx);
  const kept = CI ? CI.filter(window.caPairsRaw || [], ctx) : (window.caPairsRaw || []);
  window.caPairs = kept;
  const on = new Set();
  for (const [a, b] of kept) { on.add(String(a)); on.add(String(b)); }
  for (const [guid, t] of tracks) setStca(t, on.has(String(guid)));
}
window.starsApplyCaPairs = () => applyCaPairs();

// Track: per scope/DGScope.Receivers.ScopeServer/Track.cs — partial-update
// semantics. Any field present overwrites; absent fields preserved.
function handleTrackUpdate(u) {
  let t = tracks.get(u.Guid);
  const fresh = !t;
  if (!t) { t = { Guid: u.Guid, lastUpdate: 0 }; tracks.set(u.Guid, t); }
  t.lastUpdate = scopeNow();
  if (u.Location) {
    // Track position-fix time (lastPosUpdate) and last *movement* time
    // (lastMoveT) separately from message time. Our feed re-sends the same
    // frozen position for landed/parked tracks, so message-time alone never
    // ages them out. DGScope hides on LastMessageTime (RadarWindow.cs:6162),
    // but it also keeps ExtrapolatePosition ghosting the target forward
    // (Aircraft.cs:882) — for our feed, movement is the faithful liveness
    // signal: no positional change in LostTargetSeconds → coast → drop.
    const prev = t.Location;
    const moved = !prev || prev.Latitude !== u.Location.Latitude
                        || prev.Longitude !== u.Location.Longitude;
    t.Location = u.Location;
    // Store measured position separately so history trail uses real radar data
    t._lastMeasuredLocation = { Latitude: u.Location.Latitude, Longitude: u.Location.Longitude };
    t.lastPosUpdate = t.lastUpdate;
    if (fresh || moved) t.lastMoveT = t.lastUpdate;
    // C# SetLocation behavior: reset extrapolation state to new location and time
    t._extrapolatedpos = { Latitude: u.Location.Latitude, Longitude: u.Location.Longitude };
    t._lastLocationExtrapolateTime = t.lastUpdate;
    // Add history point immediately on position update to capture turns without delay.
    // Skip on first sight (fresh) — initial position is typically old snapshot data.
    if (!fresh && (!Array.isArray(u.History) || !u.History.length)) {
      if (!t._history) t._history = [];
      t._history.unshift({ Latitude: u.Location.Latitude, Longitude: u.Location.Longitude });
      while (t._history.length > prefSet.HistoryNum) t._history.pop();
      t._lastHistoryT = scopeNow() / 1000;  // reset history timer so next timer-based point is HistoryRate away
    }
  }
  if (u.Altitude)      t.Altitude = u.Altitude;
  if (u.GroundSpeed != null)  t.GroundSpeed = u.GroundSpeed;
  if (u.GroundTrack != null) {
    // Calculate rate of turn from track change (C# SetTrack logic - exact replica)
    if (t.GroundTrack != null) {
      let diff = u.GroundTrack - t.GroundTrack;
      if (Math.abs(diff) > 180) {
        if (diff > 0)
          diff = 360 - diff;  // Turn left (shorter path)
        else
          diff = diff + 360;  // Turn right (shorter path)
      }
      const timeSinceLast = (t.lastUpdate - (t._lastTrackUpdateTime ?? t.lastUpdate)) / 1000;
      if (timeSinceLast > 0) {
        t._rateOfTurn = diff / timeSinceLast;
      }
    }
    t.GroundTrack = u.GroundTrack;
    t._lastTrackUpdateTime = t.lastUpdate;
  }
  // Timed fixes let the sweep fill the history dots it missed while the tab was hidden.
  if (u.Location && window.StarsHistory) {
    window.StarsHistory.recordFix(t._fixes || (t._fixes = []), { t: t.lastUpdate,
      lat: u.Location.Latitude, lon: u.Location.Longitude, gs: t.GroundSpeed ?? null, trk: t.GroundTrack ?? null });
  }
  if (u.VerticalRate != null) t.VerticalRate = u.VerticalRate;
  if (u.Squawk != null)       t.Squawk = u.Squawk;
  if (u.Callsign != null)     t.Callsign = u.Callsign;
  if (u.ModeSCode != null)    t.ModeSCode = u.ModeSCode;
  if (u.IsOnGround != null)   t.IsOnGround = u.IsOnGround;
  if (u.Ident != null)        t.Ident = u.Ident;
  if (u.Adsb != null)         noteAdsb(t, u.Adsb);
  // Snapshot-seeded history (server-side cache) — only present on connect.
  // Newest-first {Latitude,Longitude} list; seed so the trail shows instantly
  // instead of taking HistoryRate×N seconds to build. radarSweep continues it.
  // Disabled: snapshot history caused timing issues on page load (5sec delay, wrong spacing).
  // History now builds naturally via position updates + background ticker for consistency.
  // if (Array.isArray(u.History) && u.History.length) {
  //   t._history = u.History.map(p => ({ Latitude: p.Latitude, Longitude: p.Longitude }));
  //   t._lastHistoryT = Date.now();
  // }
}

function handleFlightPlanUpdate(u) {
  let fp = flightPlans.get(u.Guid);
  if (!fp) { fp = { Guid: u.Guid }; flightPlans.set(u.Guid, fp); }
  // Stamp every update for mergedFp's per-field freshness comparison.
  fp._updatedAt = Date.now();
  // Capture previous Owner so we can detect a cps transition matching the
  // DGScope Aircraft.Transferred event (Aircraft.cs:46-55, RadarWindow.cs
  // Aircraft_Transferred) — fires when ownership moves AWAY from us, i.e.
  // a receiver just accepted our outbound handoff. CRC STARS spec: data
  // block blinks white for 5 seconds, then stays white until clicked.
  const prevOwner = fp.Owner;
  for (const k of ["Callsign","AircraftType","WakeCategory","FlightRules",
       "Origin","Destination","EntryFix","ExitFix","Route","RequestedAltitude",
       "Scratchpad1","Scratchpad2","Runway","Owner","PendingHandoff",
       "AssignedSquawk","EquipmentSuffix","LDRDirection","AssociatedTrackGuid",
       "HandoffOcr","IsHandoffInProgress"]) {
    if (u[k] !== undefined) fp[k] = u[k];
  }
  // cps transition detection: stamp _justTransferredAt ONLY when the
  // ownership moved AWAY from us. Mirrors DGScope's PositionInd setter
  // firing Transferred with PositionFrom=prevOwner, and the handler at
  // RadarWindow.cs Aircraft_Transferred which checks PositionFrom == me.
  // Inbound acceptance (we became owner) is OUR action — no flash needed.
  // Inbound PENDING flash is covered separately by isInboundHandoff →
  // dbFlashing while PendingHandoff == me.
  if (u.Owner !== undefined && prevOwner && fp.Owner && prevOwner !== fp.Owner) {
    const me = (window.ownTcp && window.ownTcp() || "").trim().toUpperCase();
    if (me) {
      const prev = String(prevOwner).trim().toUpperCase();
      const next = String(fp.Owner).trim().toUpperCase();
      if (prev === me && next !== me) {
        fp._justTransferredAt = Date.now();
      }
    }
  }
  if (fp.AssociatedTrackGuid) trackToFp.set(fp.AssociatedTrackGuid, fp);
}

function handleDeletion(u) {
  // Could be a track guid or fp guid — try both.
  if (tracks.delete(u.Guid)) trackToFp.delete(u.Guid);
  flightPlans.delete(u.Guid);
}

// A coasted-out track stays on the scope while it carries an unacknowledged special purpose code.
const HOLD_SPC_SQUAWKS = new Set(["7500", "7600", "7700", "7400", "7777"]);
function heldBySpecialCondition(t) {
  if (t._spcAcked) return false;
  return HOLD_SPC_SQUAWKS.has(String(t.Squawk || "")) || (Array.isArray(t._spc) && t._spc.length > 0);
}
/* exported isCoasting -- stars/ssa.js reads it as window.isCoasting */
function isCoasting(t) {
  // Based on the last *position fix*, not the last message — the feed can keep
  // sending messages (or a frozen position) without the target actually moving.
  return (scopeNow() - (t.lastMoveT ?? t.lastPosUpdate ?? t.lastUpdate)) > 24000; // 2 × 12s scan
}


// How far below "middle" a capital must be drawn for its ink to sit centered, per font.
const _inkDrop = new Map();
function letterInkDrop(font) {
  let d = _inkDrop.get(font);
  if (d == null) {
    const m = ctx.measureText("G");
    d = (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2 || 0;
    if (!document.fonts || document.fonts.check(font)) _inkDrop.set(font, d);   // not the fallback's metrics
  }
  return d;
}

// Fused target symbol opacity (TI 6191.409 p. 2-53, "adapted opacity"). Ours; see drawPosition.
const FUSED_SYMBOL_OPACITY = 1;

// ── HistoryColors — RadarWindow.cs:235 default array ───────────────────────
// PrefSet HistoryColors palette indexed by slot age. RadarWindow.cs:5547-5566
// (when HistoryFade=false, default cs:296): newest goes to slot 0, every other
// slot shifts down one, color cycles through the palette by index (cs:5564);
// any slot index >= palette length uses the last color (cs:5562). Values
// transcribed verbatim from cs:235, except slot 0: DGScope had 30,120,254, the fused-track
// symbol color; TI 6191.409 Table B-1 "History 1" is 30,80,200.
const HISTORY_COLORS = [
  [30, 80, 200], [70, 70, 170], [50, 50, 130], [40, 40, 110], [30, 30, 90],
];
// radarSweep and the history catch-up color each slot from COLORS.HistoryColors, which was never
// set, so every dot fell back to COLORS.Return (the fused-track blue) and this palette went unused.
COLORS.HistoryColors = HISTORY_COLORS;

function tickHistory(t, posNow) {
  // History recording — RadarWindow.cs:5540-5566: every HistoryRate seconds,
  // shift History[N-1..1] down, new TargetReturn at slot 0. We don't have
  // multi-radar SweptTimes so we gate on wall-clock instead. Capped at
  // HistoryNum (PrefSet.cs:38 default 10) so a slot >= cap is dropped — same
  // net effect as History.Length in DGScope (a fixed-size array).
  // NOTE: posNow here is extrapolated. For smooth turns that don't jerk,
  // we use _measuredHistory (actual radar points) when available. Extrapolation
  // fills the gaps but doesn't dominate the trail.
  if (!posNow) return;
  if (!t._history) t._history = [];
  if (!t._lastHistoryT) t._lastHistoryT = 0;
  const nowS = scopeNow() / 1000;
  if (nowS - t._lastHistoryT < prefSet.HistoryRate) return;
  t._lastHistoryT = nowS;

  // Use actual measured position if we have it; otherwise use extrapolated
  const historyPos = t._lastMeasuredLocation || posNow;
  t._history.unshift({ Latitude: historyPos.Latitude, Longitude: historyPos.Longitude });
  while (t._history.length > prefSet.HistoryNum) t._history.pop();
}

function drawHistory(t) {
  // Exact replica of C# history rendering (RadarWindow.cs:6171-6175)
  // Draw History array with proper colors from TargetReturn objects
  // Colors change by position in array, dot disappears when removed from position 9
  if (!t.History) return;

  for (let i = 0; i < t.History.length; i++) {
    const historyReturn = t.History[i];
    if (!historyReturn || !historyReturn.GeoLocation) continue;

    const p = geoToScreen(historyReturn.GeoLocation);
    if (p.x < -4 || p.x > view.W + 4 || p.y < -4 || p.y > view.H + 4) continue;

    // Each slot is drawn in its own Table B-1 color (History 1-5, 5 also for 6-10) at the HST
    // brightness, nothing else. An extra per-slot fade (80% newest to 35% oldest) used to sit on
    // top, darkening a palette that already steps down, so trails went nearly black.
    const brightness = prefSet.Brightness.History;

    // Use ForeColor from TargetReturn object
    const c = historyReturn.ForeColor || COLORS.Return;
    ctx.fillStyle = adjusted(c, brightness);
    ctx.beginPath();
    ctx.arc(p.x, p.y, 3, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawPTL(t, posNow) {
  // PTL — Aircraft.PTL.End1/End2 set in RadarWindow.cs:5591-5593, rendered
  // in cs:6323-6326.
  //   End1     = current Swept location
  //   End2     = End1 projected (Speed/60 * PTLLength) NM along SweptTrack
  //   ptldist  = (SweptSpeed / 60) * PrefSet.PTLLength    (NM)
  //   gate     = PTLLength > 0 && (ShowPTL || (Owned && PTLOwn) || (FDB && PTLAll))
  //   color    = AdjustedColor(RBLColor, Brightness.Tools)
  if (!posNow) return;
  if (!(prefSet.PTLLength > 0)) return;
  if (t.GroundSpeed == null || t.GroundSpeed < 1) return;        // no PTL on stationary
  if (t.GroundTrack == null) return;
  const fp = trackToFp.get(t.Guid);
  // Sticky Owned per cs:5454 — same flag the color tier uses; consistent
  // with how DGScope reads Aircraft.Owned at cs:6323 for the PTL gate.
  const Owned = !!t._owned;
  const FDB   = (typeof dataBlockMode === "function") && dataBlockMode(t, fp) === "FDB";
  const ShowPTL = !!t._showPtl;
  if (!(ShowPTL || (Owned && prefSet.PTLOwn) || (FDB && prefSet.PTLAll))) return;
  const distNM = (t.GroundSpeed * prefSet.PTLLength) / 60;
  const θ = t.GroundTrack * Math.PI / 180;
  const dLat = (distNM * Math.cos(θ)) / 60;
  const latFactor = Math.cos(posNow.Latitude * Math.PI / 180);
  const dLon = (distNM * Math.sin(θ)) / (60 * latFactor);
  const p1 = geoToScreen(posNow);
  const p2 = geoToScreen({ Latitude: posNow.Latitude + dLat,
                           Longitude: posNow.Longitude + dLon });
  ctx.strokeStyle = adjusted(COLORS.RBL, prefSet.Brightness.Tools);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y);
  ctx.stroke();
}
// Phase 8: signed-on TCP. Set via URL ?tcp=ABC, dot command `.SO ABC`, or
// SITE submenu (Phase 4). Reads from URL on bootstrap.
let _signedOnTcp = (new URLSearchParams(location.search)).get("tcp") || null;
function ownTcp() { return _signedOnTcp; }
function setOwnTcp(v) {
  _signedOnTcp = v ? v.toUpperCase() : null;
  // RadarWindow.cs:1080-1093 — PositionChange runs whenever
  // ThisPositionIndicator changes: re-derive Owned, clear all FDB toggles,
  // remove self from QuickLookList. The Handoff module owns this logic.
  if (window.Handoff) window.Handoff.onPositionChange();
  // The DCB map layout belongs to the position too (see selectMapGroup), so re-bind the
  // buttons and prefetch whatever this group assigns. Without this the maps stayed on
  // whichever group was picked at bootstrap for the rest of the session.
  if (typeof selectMapGroup === "function" && (starsState.mapGroups || []).length) {
    selectMapGroup();
    if (typeof warmAllMaps === "function") warmAllMaps();
    if (typeof dcb !== "undefined" && dcb) dcb.render();
  }
  window.pushUrlState?.();
}
window.setOwnTcp = setOwnTcp;
window.ownTcp = ownTcp;

// ── Data block content (Aircraft.RedrawDataBlock, lines 302-560) ────────────
// Single-mode FDB rendering. The WPF 3-line timeshare (DataBlock/2/3
// rotation) is deferred — see PHASE-NOTES Phase 3b. We render the most-
// information-dense variant (fdb2line2 equivalent).
//
// Format:
//   FDB (3 lines): callsign / altitude+handoff+speed+vfr+cat / scratchpad
//   PDB (2 lines): callsign / altitude+speed
//   LDB (2 lines): squawk    / altitude+speed                          (no callsign)
// ── ClockPhase (scope/STARS/ClockPhase.cs) — drives FDB 3-variant timeshare.
// Default sequence ONE_TWO_ONE_THREE: phase 0 (2.0s) -> 1 (1.5s) -> 0 (2.0s)
// -> 2 (1.5s). Phase 0 (altitude+speed) shows ~57% of the time; variants 2
// and 3 each show ~21%. Matches WPF default.
const ClockPhase = {
  phase: 0, _step: 0,
  intervals: [2.0, 1.5, 2.0, 1.5],
  _phases:   [0,   1,   0,   2],
  _timer: null,
  start() {
    if (this._timer) return;
    const advance = () => {
      this._step = (this._step + 1) % 4;
      this.phase = this._phases[this._step];
      this._timer = setTimeout(advance, this.intervals[this._step] * 1000);
    };
    this._timer = setTimeout(advance, this.intervals[0] * 1000);
  },
};
ClockPhase.start();

// buildLineZero — field 0 of the data block (TI 6191.409 Rev 30 Fig. 2-20/2-23, "Special Conditions
// and Safety Alerts (in Red) and Cautions (in Yellow)"), drawn on its own line above the ACID:
//   - LA (MSAW) and CA, red
//   - primary SPCs from the squawk, red: HJ 7500, RF 7600, EM 7700, LL 7400
//   - secondary SPCs, yellow: MI 7777 and any other adapted secondary code, which here means the
//     controller-assigned ones on t._spc (OD/ME/MF/LN)
// "If multiple indicators apply, they are separated by a virgule ( / )." Each flashes until it is
// acknowledged and is steady afterwards (TI 6191.409 §2.12, "Data block colors"). CRC documents
// neither the separator nor the colors, so the manual is what fills them in.
// Returns [{ text, color: "red"|"yellow", acked }], in display order.
const BEACON_SPC = { "7500": "HJ", "7600": "RF", "7700": "EM", "7777": "MI", "7400": "LL" };
const PRIMARY_SPC = new Set(["HJ", "RF", "EM", "LL"]);
function spcColor(code) { return PRIMARY_SPC.has(code) ? "red" : "yellow"; }
function buildLineZero(t) {
  const items = [];
  // LA — Low Altitude (MSAW); listed first in the manual's field 0 table.
  if (t._msaw && !t._msawInhibited && window.starsState?.MSAWActive !== false)
    items.push({ text: "LA", color: "red", acked: !!t._laAcked });
  // CA — Conflict Alert / MCI. Acknowledged by slewing the track (t._caAcked).
  if (t._stca) items.push({ text: "CA", color: "red", acked: !!t._caAcked });
  // SPCs from the current squawk. Slewing the track acknowledges them.
  const beacon = BEACON_SPC[t.Squawk];
  if (beacon) items.push({ text: beacon, color: spcColor(beacon), acked: !!t._spcAcked });
  // Controller-assigned SPCs, same slew-to-ack flag.
  if (Array.isArray(t._spc)) {
    for (const s of t._spc) if (s !== beacon) items.push({ text: s, color: spcColor(s), acked: !!t._spcAcked });
  }
  return items;
}

// buildDataBlock — 1:1 port of Aircraft.RedrawDataBlock (Aircraft.cs:318-630).
// Returns the array of text lines for the active ClockPhase variant. Right-
// alignment for W/NW/SW leader directions is handled by the caller via
// ctx.textAlign (the only canvas-specific deviation — DGScope pads strings
// with PadLeft(9) instead).
// ── ADS-B indicators — TI 6191.409 Rev 30 Fig. 2-20/2-22, §4.14.10, §5.7.7-5.7.8 ──────────────
// "●" before the ACID (FDB) or altitude (PDB): aircraft not ADS-B equipped. "○": ADS-B data loss.
// "ADB" in field 3: ADS-B data loss, cleared by a slew or after an adaptable time (default 10 s),
// shown again on a new loss. "DA" in field 6: two tracks claiming one ADS-B target address.
// The input is the TAIS <adsb> flag, read as "ADS-B contributes to this track". That meaning is
// not verified against the TAIS spec, so nothing is drawn until this facility has sent at least
// one track with the flag set (a feed that never sets it would otherwise mark every aircraft ●).
// A track that has had ADS-B and lost it is a loss (○ / ADB); one that never had it is ● .
const ADB_SHOW_MS = 10000;
let _adsbFlagSeen = false;
function noteAdsb(t, on) {
  if (on) {
    _adsbFlagSeen = true;
    t._adsbEver = true;
    t._adsbLost = false;
    t._adbUntil = 0;
  } else if (t.Adsb === true || (t._adsbEver && !t._adsbLost)) {
    t._adsbLost = true;
    t._adbUntil = scopeNow() + ADB_SHOW_MS;
  }
  t.Adsb = on;
}
function adsbIndicatorsOn() {
  return _adsbFlagSeen && !prefSet.AdsbIndicatorsInhibited;
}
// "filled" | "hollow" | null
function adsbGlyph(t) {
  if (!adsbIndicatorsOn() || t.Adsb !== false) return null;
  return t._adsbLost ? "hollow" : "filled";
}
function adbShown(t) {
  return adsbIndicatorsOn() && !!t._adsbLost && scopeNow() < (t._adbUntil || 0);
}
window.starsAdsb = { glyph: adsbGlyph, adb: adbShown };
// Duplicate ADS-B address: two live tracks with one Mode S code more than 3 NM apart. One
// facility can briefly carry two track numbers for one aircraft at one spot, which is not this
// condition, hence the distance. Removed per track by a slew of the owned track (§5.7.8).
let _daFrame = -1, _daSet = new Set();
function daShown(t) {
  if (!t.ModeSCode) return false;
  const frame = Math.floor(scopeNow() / 1000);
  if (frame !== _daFrame) {
    _daFrame = frame;
    _daSet = new Set();
    const byCode = new Map();
    const now = scopeNow();
    for (const o of tracks.values()) {
      if (!o.ModeSCode || !o.Location) continue;
      if (now - (o.lastPosUpdate ?? o.lastUpdate ?? 0) > 24000) continue;
      const list = byCode.get(o.ModeSCode) || [];
      list.push(o); byCode.set(o.ModeSCode, list);
    }
    for (const list of byCode.values()) {
      if (list.length < 2) continue;
      for (const a of list) for (const b of list) {
        if (a === b) continue;
        const dLat = (a.Location.Latitude - b.Location.Latitude) * 60;
        const dLon = (a.Location.Longitude - b.Location.Longitude) * 60 * Math.cos(a.Location.Latitude * Math.PI / 180);
        if (Math.hypot(dLat, dLon) > 3) { _daSet.add(a.Guid); break; }
      }
    }
  }
  const on = _daSet.has(t.Guid);
  if (!on) t._daRemoved = false;      // a new duplicate condition shows again
  return on && !t._daRemoved;
}
window.starsDaShown = daShown;

function buildDataBlock(t, fp) {
  // ── Field formatters — Aircraft.cs:344-360 ──────────────────────────────
  // Altitude is rounded to flight-level hundreds; "RDR" when AltitudeType
  // is Unknown (enum value 2) or null.
  let dbAlt = t.Altitude?.Value;
  const modeCAlt = (dbAlt != null && t.Altitude.AltitudeType !== 2)
    ? (() => { if (dbAlt % 100 > 50) dbAlt = ((dbAlt / 100) | 0) * 100 + 100;
               return String((dbAlt / 100) | 0).padStart(3, "0"); })()
    : "RDR";
  // FDB field 3 / PDB field 1 (TI 6191.409 Rev 30 Fig. 2-20, 2-22): "CST = Coasting track" takes the
  // altitude's place. The LDB's altitude field lists no CST, so it keeps modeCAlt. Keyed on the
  // last position report rather than isCoasting()'s last *movement*, so a target parked on the
  // ground (frozen position, still reporting) doesn't read CST.
  const coasting = (scopeNow() - (t.lastPosUpdate ?? t.lastUpdate ?? scopeNow())) > 24000;
  // A pilot-reported altitude (implied "ddd" + slew, TI 6191.409 §5.6.3) shows in place of a
  // missing Mode C, with "*" in the handoff column (Fig. 2-20/2-22 field 2: "An asterisk (*) is
  // shown indicating Pilot reported altitude").
  // MULTI FUNC M + slew (§5.6.14) toggles the Mode C altitude off: the FDB shows *** unless a
  // pilot-reported altitude has been entered.
  const modeCOff = !!t._modeCOff;
  const pilotAlt = ((modeCAlt === "RDR" || modeCOff) && t._pilotAlt != null)
    ? String((t._pilotAlt / 100) | 0).padStart(3, "0") : null;
  const altstring = coasting ? "CST" : (adbShown(t) ? "ADB" : (pilotAlt ?? (modeCOff ? "***" : modeCAlt)));
  // "If a track is in a low altitude or conflict situation, the Mode-C altitude is displayed
  // instead of any controller-entered or flight plan data" (§2.12, Alternating fields): the
  // altitude stops time-sharing with the scratchpads while LA or CA is up.
  const altPinned = !!t._stca ||
    (!!t._msaw && !t._msawInhibited && window.starsState?.MSAWActive !== false);
  const dbSpeed = t.GroundSpeed ?? 0;

  // ── vfrchar / catchar — Aircraft.cs:360-386 ─────────────────────────────
  let vfrchar = " ";
  let catchar = " ";
  if (fp?.FlightRules && fp.FlightRules[0] !== "I") vfrchar = fp.FlightRules[0];
  // Aircraft.cs:378-381 — Ident overrides vfrchar to "I", catchar to "D".
  if (t.Ident) { vfrchar = "I"; catchar = "D"; }
  // Aircraft.cs:489-491 `catchar = Category`. Our feeds publish the TAIS <category> element as
  // WakeCategory (TaisBridge.cs:220 -> wake -> FP.WakeCategory), and no source ever sets a
  // `Category` key, so this read was permanently undefined and the character never rendered.
  else if (fp?.Category || fp?.WakeCategory) catchar = fp.Category || fp.WakeCategory;

  // ── handoffchar — Aircraft.cs:362-364 ───────────────────────────────────
  // Last char of PendingHandoff (or " " when none).
  let handoffchar = " ";
  if (fp?.PendingHandoff) handoffchar = fp.PendingHandoff.slice(-1);
  else if (pilotAlt != null && !coasting) handoffchar = "*";

  // ── FDB line 2 time-share (TI 6191.409 Rev 30 §2.12 "Alternating fields", Fig. 2-20) ──
  // Field 3 cycles Mode C altitude with scratchpad 1 and scratchpad 2; field 5 cycles ground speed
  // (with flight rules and category) with aircraft type and requested altitude. "A field's
  // displayed data may cycle among two or three items", so a field with nothing to alternate
  // stays put: no scratchpad, the altitude is steady. DGScope filled the empty slot with the
  // destination airport, which is in no field of Fig. 2-20 (field 3's exit fix/gate is an
  // adapted fix, not the airport), so it is gone. While scratchpad 2 shows, "+" is in field 4
  // ("+ = Second scratchpad displayed in field 3"); a pending handoff keeps field 4.
  // LA/CA pin the altitude (altPinned).
  const sp1 = (!altPinned && fp?.Scratchpad1) ? fp.Scratchpad1.padEnd(3) : null;
  const sp2 = (!altPinned && fp?.Scratchpad2) ? fp.Scratchpad2.padEnd(3) : null;
  const yscratch = sp1 ?? altstring;
  const yscratch2 = sp2 ?? sp1 ?? altstring;
  const f4sp2 = (sp2 && handoffchar === " ") ? "+" : handoffchar;

  // ── type / reqalt (field 5) ─────────────────────────────────────────────
  const speedField = `${String((dbSpeed / 10) | 0).padStart(2, "0")}${vfrchar}${catchar}`;
  const type = (fp?.AircraftType && fp.AircraftType.trim() !== "") ? fp.AircraftType.padEnd(4) : speedField;
  // Requested altitude takes the type field's place while shown. F R A [E|I] Enter sets it for every
  // FDB at this position, F R A [E|I] + slew for one track (TI 6191.409 §6.13.23-24); a per-track
  // choice wins over the position-wide one.
  const showReqAlt = t._showReqAlt ?? (window.prefSet?.ShowRequestedAltitude !== false);
  // "++ddd" + slew sets it at this scope (§5.6.3; "++000" removes it), over the flight plan's.
  const reqAltFt = t._reqAltOverride ?? fp?.RequestedAltitude;
  const reqalt = (reqAltFt > 0 && showReqAlt)
    ? "R" + String((reqAltFt / 100) | 0).padStart(3, "0")
    : type;

  // ── FDB line-2 variants — character columns ─────────────────────────────
  //   0-2  field 3 (altitude / scratchpad 1 / scratchpad 2)
  //   3    field 4: handoff recipient, "*" pilot-reported altitude, "+" scratchpad 2
  //   4-   field 5: speed 4-5, flight rules 6 (V/E), category 7; or type; or R###
  // A real STARS handoff ("027Q08VI", N157MR) has the handoff letter right after the
  // altitude and the speed right after it, as do the older CRC figures ("090 29 H",
  // "140*16"). Field 4 is one column because CRC adapts one-character TCPs.
  const speed10 = String((dbSpeed / 10) | 0).padStart(2, "0");
  const fdb1line2 = `${altstring}${handoffchar}${speed10}${vfrchar}${catchar}`;
  const fdb2line2 = `${yscratch}${handoffchar}${type}`;
  const fdb3line2 = `${yscratch2}${sp2 ? f4sp2 : handoffchar}${reqalt}`;

  // ── Mode (FDB / LDB) — Aircraft.cs:464 ─────────────────────────────────
  // DGScope: `if (FDB || ShowCallsignWithNoSquawk)` else LDB. We compute
  // FDB via dataBlockMode (handles Owned / QuickLook / per-aircraft toggle).
  const isFdb = dataBlockMode(t, fp) === "FDB" || t.ShowCallsignWithNoSquawk;
  const lines = [];

  if (isFdb) {
    // ── FDB line 1 — Aircraft.cs:466-505 ─────────────────────────────────
    //   FlightPlanCallsign && !ShowCallsignWithNoSquawk → callsign
    //   else Squawk → squawk
    //   else ""
    let line1 = "";
    if (fp?.Callsign && !t.ShowCallsignWithNoSquawk) line1 = fp.Callsign;
    else if (t.Squawk) line1 = t.Squawk;
    // Field 2, right after the ACID: alert inhibit indicators (Rev 30 Fig. 2-20): "*" MSAW
    // inhibited, "Δ" CA or MCI inhibited (cainhib.js), "+" both.
    const caInh = !!window.StarsCaInhibit?.delta(t.Guid);
    if (line1 && (t._msawInhibited || caInh)) line1 += t._msawInhibited ? (caInh ? "+" : "*") : "Δ";
    lines.push(line1);
    // ●/○ before the ACID (Rev 30 Fig. 2-20 field 1). Drawn in the cell left of the block so the
    // ACID stays in column 0 over the altitude, as in the figure's format line.
    const g = line1 ? adsbGlyph(t) : null;
    if (g) lines.adsbGlyph = { line: 0, filled: g === "filled" };

    // ── FDB line 2 — Aircraft.cs:511-515 (when FDB), else cs:541-554 ─────
    if (dataBlockMode(t, fp) === "FDB") {
      const variants = [fdb1line2, fdb2line2, fdb3line2];
      lines.push(variants[ClockPhase.phase] ?? fdb1line2);

      // ── FDB line 3 — Aircraft.cs:516-537 ─────────────────────────────
      const assigned = fp?.AssignedSquawk ? String(fp.AssignedSquawk).padStart(4, "0") : "";
      // Line 3 is two fields side by side (Rev 30 Fig. 2-20, "66666 7777"), each time-sharing
      // when more than one of its conditions applies. Field 6: reported beacon code in a
      // mismatch, ATPA in-trail distance, DA (ADS-B duplicate target address). Field 7: the
      // assigned beacon code in a mismatch (blinking), assigned altitude "A###" (entered as
      // "+ddd" + slew, §5.6.3).
      const mismatch = !!(assigned && t.Squawk !== assigned);
      const f6 = [], f7 = [];
      if (mismatch) f6.push(t.Squawk ?? "");
      if (t.ATPAMileageNow != null) f6.push(Number(t.ATPAMileageNow).toFixed(2));
      if (daShown(t)) f6.push("DA");
      if (mismatch) f7.push(Math.floor(Date.now() / 500) % 2 === 0 ? assigned : "    ");
      if (t._assignedAlt != null) f7.push("A" + String((t._assignedAlt / 100) | 0).padStart(3, "0"));
      const f6s = f6.length ? f6[ClockPhase.phase % f6.length] : "";
      const f7s = f7.length ? f7[ClockPhase.phase % f7.length] : "";
      lines.push(f7s ? `${f6s.padEnd(5)} ${f7s}` : (f6s || " "));
    } else {
      // ShowCallsignWithNoSquawk but not FDB — Aircraft.cs:541-554.
      // Line 2 is the altstring + handoff + vfr + cat triplet (no time-share).
      lines.push(`${altstring}${handoffchar}${vfrchar}${catchar}`);
      // ── Line 3 — Aircraft.cs:556-579 ──────────────────────────────────
      // ShowCallsignWithNoSquawk && Callsign && !Associated → callsign
      // else (length<3) → " " padding
      if (t.ShowCallsignWithNoSquawk && t.Callsign && !fp?.Owner) lines.push(t.Callsign);
      else                                                          lines.push(" ");
    }
  } else {
    // ── LDB — Aircraft.cs:581-630 ───────────────────────────────────────
    const isPdb = !t.ShowCallsignWithNoSquawk && !!fp?.Callsign && !!(fp.Owner || t.PositionInd);
    // LDB line 2 (TI 6191.409 Rev 30 Fig. 2-23): field 3 Mode-C altitude, field 4 two blanks, field 5
    // ground speed — "2234 / 120 15". The flight-rules and category characters DGScope put
    // here belong to a flight plan, which an unassociated track does not have.
    const ldbLine2 = `${modeCAlt}  ${speed10}`;
    if (prefSet.LdbBeaconCodesInhibited && !t.ShowCallsignWithNoSquawk && !isPdb) {
      // BCB inhibited (cs:584-589): altitude line + 2 padding lines.
      lines.push(ldbLine2);
      lines.push("     ");
      lines.push("     ");
    } else if (t.ShowCallsignWithNoSquawk) {
      // F1 beacon readout (cs:591-609): squawk + altitude + callsign.
      lines.push(t.Squawk ?? "");
      lines.push(`${altstring}${handoffchar}${vfrchar}${catchar}`);
      lines.push(t.Callsign ?? "");
    } else if (isPdb) {
      // Partial data block (CRC "Partial Data Blocks (PDB)", Fig. 29 and Table 9):
      // an associated track owned by another position shows ONE line — line 2 of
      // an FDB, altitude and ground speed ("072 28"), the altitude time-sharing
      // with the scratchpads. DGScope has no PDB tier and drew these as an LDB
      // (beacon code over altitude), which is what an UNassociated track looks like.
      // TI 6191.409 Rev 30 Fig. 2-22: field 1 is "Mode-C altitude or Pilot reported altitude or
      // Scratchpad #1" (scratchpad 2 is an FDB-only field), field 2 the receiving handoff TCP,
      // field 3 ground speed followed by "V" for VFR and the aircraft category ("085 H"), and
      // field 4 "ID" when Ident is received.
      const pads = [altstring];
      if (fp.Scratchpad1 && !altPinned) pads.push(fp.Scratchpad1.padEnd(3));
      const left = pads[ClockPhase.phase % pads.length] ?? altstring;
      const pdbRules = (fp.FlightRules && fp.FlightRules[0] === "V") ? "V" : "";
      const pdbCat = fp.Category || fp.WakeCategory || "";
      const f3 = prefSet.PdbGroundSpeed !== false
        ? `${speed10}${pdbRules || " "}${pdbCat}`
        : `${pdbRules}${pdbCat}`;
      lines.push((t.Ident ? `${left}${handoffchar}${f3.padEnd(4)}ID` : `${left}${handoffchar}${f3}`).trimEnd());
      // ●/○ before the altitude (Rev 30 Fig. 2-22).
      const g = adsbGlyph(t);
      if (g) lines.adsbGlyph = { line: 0, filled: g === "filled" };
    } else {
      // Normal LDB (cs:611-628): squawk + altitude + blank. With no beacon code
      // (often ADS-B-only surface targets) the code line is dropped so the altitude
      // sits at the leader end, as in CRC's altitude-only LDB ("030", Table 9) —
      // an empty first line left the leader pointing at nothing.
      // "ID" follows the beacon code when SPI is received (Rev 30 Fig. 2-23, field 1; the manual has it
      // flash, drawn steady here like the FDB's ID).
      if (t.Squawk) lines.push(t.Ident ? `${t.Squawk} ID` : t.Squawk);
      lines.push(ldbLine2);
      lines.push("     ");
    }
  }
  return lines;
}

// dataBlockMode — 1:1 port of Aircraft.FDB getter (Aircraft.cs:119-136).
// Returns "FDB" or "LDB". DGScope has no PDB tier — non-owned associated
// tracks render as LDB (squawk + altitude). The previous PDB invention was
// removed; if you want callsigns on associated tracks, click them to toggle
// FDB (ProcessCommand fall-through at cs:1438-1450 — `plane.FDB = !plane.FDB`).
//   Aircraft.cs:119-136 FDB getter:
//     if (Owned && !QuickLook) _fdb = true   (owned tracks auto-promote)
//     else if (QuickLook)      return true   (QL list always FDB)
//     else if (ForceQuickLook) return true   (**<pos> always FDB)
//     return _fdb                            (manual toggle persisted)
//   Aircraft.cs:156-166 fdb() helper used by color tier:
//     if (Emergency || QuickLook) return true
//     return _fdb
//   RadarWindow.cs:1085 Owned bool: PositionInd==me OR PendingHandoff==me
//     (so inbound handoff promotes to Owned → FDB).
//
// CRC STARS docs distinguish:
//   LDB: unassociated tracks → beacon code + altitude
//   PDB: associated but owned by ANOTHER position → callsign on line 1,
//        altitude+speed on line 2
//   FDB: associated + owned-or-receiving → full 3-line block
// DGScope conflates LDB+PDB into a single beacon-code-on-line-1 render
// (Aircraft.cs:595-613); we split them so tracked tracks show the
// callsign instead of the raw squawk, per user-visible STARS behavior.
// InFilter — RadarWindow.cs:6395-6400: the associated / unassociated altitude bracket. Shared by
// the draw loop (which uses it to gate the data block) and the global quick-look gate.
function inAltFilter(t, fp) {
  const altFt = t.Altitude?.Value;
  if (altFt == null) return true;
  return fp
    ? (altFt >= prefSet.AltitudeFilterAssociatedMin && altFt <= prefSet.AltitudeFilterAssociatedMax)
    : (altFt >= prefSet.AltitudeFilterUnAssociatedMin && altFt <= prefSet.AltitudeFilterUnAssociatedMax);
}

function dataBlockMode(t, fp) {
  // Explicit per-track toggle (Aircraft._fdb when user clicks). This is the
  // "store" the FDB getter writes to; takes priority over the auto-derive.
  // Order follows the Aircraft.FDB getter (Aircraft.cs:119-136): Owned, then QuickLook, then
  // ForceQuickLook, and only THEN the stored per-track toggle. Checking the toggle first (as this
  // used to) let a track you'd once clicked down to an LDB stay an LDB after you quick-looked its
  // position — or after you took ownership of it.
  // ForceQuickLook auto-FDB regardless of association (set by **<pos>).
  if (t._forceQuickLook) return "FDB";
  // MULTI FUNC E (TI 6191.409 §4.14.9): every overflight (en route status: a plan with both an
  // entry and an exit fix) shows a Full data block. Cold start default is off.
  if (prefSet.ForceOverflightFdb && fp && String(fp.EntryFix || "").trim() && String(fp.ExitFix || "").trim()) return "FDB";
  // Owned (sticky bool) auto-promotes to FDB per Aircraft.cs:119-136 FDB
  // getter — Owned && !QuickLook → _fdb = true. The sticky bool is set in
  // drawTracks pre-pass (cs:6172-6173) when PositionInd or PendingHandoff
  // matches me, and cleared only by sign-on (cs:1648-1651) or click-to-
  // release (cs:2775-2778). This is what keeps a track FDB after an
  // outbound handoff completes — Owned remains true from the prior frame.
  if (t._owned) return "FDB";
  // QuickLook — derived once per frame in the drawTracks pre-pass (cs:5719-5742 + cs:6085), which
  // matches the position from the flight plan OR the TAIS track side, excludes unassociated "*"
  // tracks, and applies the global-Q filter gate. Recomputing it here from fp.Owner alone missed
  // tracks whose position arrives only on the track side.
  if (t._quickLook) return "FDB";
  // QuickLookList promotion — RadarWindow.cs:5685-5711. An aircraft is
  // QuickLook=true if any of:
  //   • QuickLookedTCPs contains its controlling position (or ALL/ALL+)
  //   • QuickLookedTCPs contains "<pos>+" (QuickLookPlus form)
  //   • global RadarWindow.QuickLook is true AND track is in altitude filter
  // Associated-only check is done via fp.Owner presence; ALL/ALL+ only apply
  // when the track is associated (cs:5689-5690).
  // Emergency / SPC promote (Aircraft.cs:158 fdb() — port keeps this, see audit note F2).
  if (t.Emergency || ["7500", "7600", "7700"].includes(t.Squawk)) return "FDB";
  // Stored per-track toggle (Aircraft._fdb, click-to-toggle) — the getter's last resort.
  if (t._forcedMode) return t._forcedMode;
  // Everything else → LDB. DGScope's FDB getter (Aircraft.cs:119-136) only
  // returns true for Owned / QuickLook / ForceQuickLook / stored _fdb. The
  // per-aircraft _fdb is toggled by clicking a non-owned track (cs:1438-1450
  // ProcessCommand fall-through); we model that with t._forcedMode above.
  return "LDB";
}

// Leader direction (keypad enum) → unit-ish screen vector; see dbLayout.
function leaderDirToVector(dir) {
  switch (dir) {
    case 1: return { x: -1, y: -1 }; // NW
    case 2: return { x:  0, y: -1 }; // N
    case 3: return { x:  1, y: -1 }; // NE
    case 4: return { x: -1, y:  0 }; // W
    case 6: return { x:  1, y:  0 }; // E
    case 7: return { x: -1, y:  1 }; // SW
    case 8: return { x:  0, y:  1 }; // S
    case 9: return { x:  1, y:  1 }; // SE
    default: return { x:  0, y: -1 }; // N fallback
  }
}
function effectiveLeaderDir(t, fp) {
  // RadarWindow.cs:5919-5951 OffsetDatablockLocation(thisAircraft) priority:
  //   1. Aircraft.LDRDirection (per-track override) — cs:5923-5927
  //   2. PositionInd==me && OwnerLeaderDirection != null — cs:5932-5936
  //      (OwnerLeaderDirection is declared at Aircraft.cs:132 but never set
  //       in the source tree — effectively dead, so we skip.)
  //   3. PositionInd==me → PrefSet.OwnedDataBlockPosition — cs:5937-5941
  //   4. OtherOwnersLeaderDirections[PositionInd] hit — cs:5942-5946
  //      (per-TCP map; A4 in AUDIT_FINDINGS, deferred.)
  //   5. Associated → PrefSet.UnownedDataBlockPosition — cs:5947-5950
  //   6. default → PrefSet.UnassociatedDataBlockPosition — cs:5921
  // LDRDirection split in our port: fp.LDRDirection (server-published from
  // the FP feed) AND t._leaderOverride (set by single-digit + click in
  // preview.js, mirrors cs:1524-1612 which sets aircraft.LDRDirection).
  // Both map to the same DGScope field; we keep them separate so the user
  // click doesn't mutate the FP object.
  if (t._leaderOverride) return ldrEnum(t._leaderOverride);
  if (fp?.LDRDirection)  return ldrEnum(fp.LDRDirection);
  const me = ownTcp();
  if (me && fp?.Owner === me) return ldrEnum(prefSet.OwnedDataBlockPosition);
  if (fp?.Owner)              return ldrEnum(prefSet.UnownedDataBlockPosition);
  return ldrEnum(prefSet.UnassociatedDataBlockPosition);
}
const LDR_NAME_TO_ENUM = { NW: 1, N: 2, NE: 3, W: 4, E: 6, SW: 7, S: 8, SE: 9 };
function ldrEnum(v) {
  // PrefSet stores LeaderDirection as ints 1-9 (per STARS/LeaderDirection.cs).
  // Also accept compass-name strings (e.g. "NW") so MCA leader-reposition
  // commands work regardless of which representation set the value.
  if (typeof v === "number" && v >= 1) return v;
  if (typeof v === "string" && LDR_NAME_TO_ENUM[v] != null) return LDR_NAME_TO_ENUM[v];
  return 2; // 0/undefined/unknown → N
}

// ── Data block geometry — measured off the CRC STARS docs ────────────────────
// Every figure in CRC's "Data Blocks" section (Figs. 29-34, Table 9) was measured
// in units of one character advance P (the font is monospaced):
//   • line pitch                         1.31 P   (DGScope's fontSize+2 ran ~2 P)
//   • the leader ENDS at the vertical middle of line 1 — never at a block corner
//   • text starts 0.3 P (ink) to the right of the leader, block left-justified
//   • the leader starts at the edge of the position symbol, pointing the leader
//     direction; at the default length it is ~2.5 P long (Fig. 30), and ~0.9 P at
//     the shortest (Fig. 33), i.e. (0.5 + LeaderLength) × 1.7 P
//   • for N and S the leader is vertical with the block to its RIGHT (Figs. 29-34
//     are all drawn that way) — not centered over the target as DGScope does
// Blocks on the left (NW/W/SW) mirror it: same leader, block ending 0.3 P left of
// the leader end, still left-justified so the columns of every line line up.
// The old code also assumed an advance of 0.55 em; FixedDemiBold's is 0.75 em, so
// every block was ~27% wider than the box it was positioned and collision-tested with.
const DB_LINE_PITCH = 1.31;   // × advance
const DB_TEXT_GAP   = 0.25;   // × advance, leader to the text cell (0.3 P to the ink)
const DB_LEADER_K   = 1.7;    // × advance per (0.5 + LeaderLength)
function dbMetrics() {
  const fontSize = prefSet.CharSize.DataBlock;
  ctx.font = `${fontSize}px FixedDemiBold, ui-monospace, "Cascadia Mono", monospace`;
  const adv = ctx.measureText("0").width || fontSize * 0.75;
  // actualBoundingBoxAscent is measured from the CURRENT textBaseline. The canvas is
  // usually left on "top" (or "middle"), which made the cap height ~0 and put the
  // leader at the bottom of line 1 instead of its middle — so measure on "alphabetic".
  const prevBaseline = ctx.textBaseline;
  ctx.textBaseline = "alphabetic";
  const cap = ctx.measureText("D").actualBoundingBoxAscent || fontSize * 0.76;
  ctx.textBaseline = prevBaseline;
  return { fontSize, adv, cap, lineH: Math.round(adv * DB_LINE_PITCH) };
}
// Layout for one block: leader start/end, the x where text starts (left edge), the
// baseline of line 1, and the block rect {x,y,w,h} (lines 1..n) for auto-offset.
function dbLayout(screen, lines, dir, m) {
  const v = leaderDirToVector(dir);
  const len = Math.hypot(v.x, v.y) || 1;
  const ux = v.x / len, uy = v.y / len;
  const r = prefSet.CharSize.Position * 0.5;               // position-symbol radius
  const leaderLen = (0.5 + prefSet.LeaderLength) * DB_LEADER_K * m.adv;
  const sx = screen.x + ux * r, sy = screen.y + uy * r;
  const ex = sx + ux * leaderLen, ey = sy + uy * leaderLen;
  const cols = Math.max(1, ...lines.map(l => l.trimEnd().length));
  const w = cols * m.adv;
  const gap = DB_TEXT_GAP * m.adv;
  const left = v.x < 0;                                    // NW / W / SW
  const textX = left ? ex - gap - w : ex + gap;
  const baseline1 = ey + m.cap / 2;                        // leader → middle of line 1
  const top = baseline1 - m.cap - (m.lineH - m.cap) / 2;
  return {
    leaderStartX: sx, leaderStartY: sy, leaderEndX: ex, leaderEndY: ey,
    textX, baseline1, rect: { x: textX, y: top, w, h: lines.length * m.lineH },
  };
}

// Auto-offset (F7 O E). DGScope (RadarWindow.cs:6311-6385) re-picked every block's direction
// each frame by a conflict count, so blocks jumped around; the real STARS rule is not published.
// Since 2026-12-21 (owner's ask) it runs the shared engine used by ERAM and ASDE-X
// (shared/auto-offset.js): a block keeps its preferred leader direction until it conflicts,
// then takes the first free direction and holds it AUTO_OFF_HOLD_MS; it avoids every target
// symbol and history dot when any direction can; the margin grows as the range shrinks and
// shrinks as the blocks fill the screen. Blocks with an explicit leader direction never move
// and the others work around them. Off: assignments clear and blocks return to their base.
const AUTO_OFF_HOLD_MS = 10000;
const autoOffState = { pos: new Map(), movedAt: new Map() };
function autoOffsetPass(suppressed) {
  if (!window.starsState?.AutoOffset) {
    for (const t of tracks.values()) t._autoLeaderDir = null;
    autoOffState.pos.clear(); autoOffState.movedAt.clear();
    return;
  }
  const A = SwimAutoOffset;
  const m = dbMetrics();
  const sr = prefSet.CharSize.Position * 0.5;
  const now = performance.now();
  const movable = [], fixed = [];
  for (const t of tracks.values()) {
    if (!t.Location || suppressed.has(t.Guid)) continue;
    const pos = displayPos(t); if (!pos) continue;
    const screen = geoToScreen(pos);
    // Every target symbol and history dot is an obstacle, whatever its block.
    fixed.push({ x: screen.x - sr, y: screen.y - sr, w: sr * 2, h: sr * 2, wt: A.W_TARGET });
    for (const hr of t.History || []) {
      if (!hr || !hr.GeoLocation) continue;
      const p = geoToScreen(hr.GeoLocation);
      fixed.push({ x: p.x - 3, y: p.y - 3, w: 6, h: 6, wt: A.W_HIST });
    }
    if (t.IsOnGround) continue;
    const fp = trackToFp.get(t.Guid);
    if (dataBlockMode(t, fp) !== "FDB") { t._autoLeaderDir = null; continue; }
    const lines = buildDataBlock(t, fp);
    if (!lines.length) continue;
    const base = effectiveLeaderDir(t, fp);
    if (t._leaderOverride || fp?.LDRDirection) {
      t._autoLeaderDir = null;
      autoOffState.pos.delete(String(t.Guid));
      fixed.push(dbLayout(screen, lines, base, m).rect);
      continue;
    }
    movable.push({ id: String(t.Guid), t, screen, lines, base });
  }
  let blocksArea = 0;
  const rects = new Map();
  const rectFor = (e, dir) => {
    const k = e.id + ':' + dir;
    let r = rects.get(k);
    if (!r) rects.set(k, (r = dbLayout(e.screen, e.lines, dir, m).rect));
    return r;
  };
  for (const e of movable) { const r = rectFor(e, e.base); blocksArea += r.w * r.h; }
  // Range 64 NM is the wide end of the margin; each halving of the range adds 1 px.
  const room = A.roomForZoom(Math.log2(512 / Math.max(1, prefSet.Range)), 3);
  const order = [2, 6, 8, 4, 3, 9, 1, 7];   // N,E,S,W,NE,SE,NW,SW (DGScope's order after the base)
  A.place({
    entries: movable, obstacles: fixed, rectFor,
    order: (e) => [e.base, ...order.filter((d) => d !== e.base)],
    initial: (e) => e.base,
    state: autoOffState, now, holdMs: AUTO_OFF_HOLD_MS,
    pad: A.pad(room, blocksArea, view.W * view.H),
  });
  const seen = new Set(movable.map((e) => e.id));
  for (const id of [...autoOffState.pos.keys()]) if (!seen.has(id)) { autoOffState.pos.delete(id); autoOffState.movedAt.delete(id); }
  for (const e of movable) {
    const d = autoOffState.pos.get(e.id);
    e.t._autoLeaderDir = d != null && d !== e.base ? d : null;
  }
}

function drawDataBlockAndLeader(t, fp, posNow) {
  // Auto-offset (F7 O) picks a low-conflict leader direction per frame; else the base direction.
  const dir = (t._autoLeaderDir != null) ? t._autoLeaderDir : effectiveLeaderDir(t, fp);
  const lines = buildDataBlock(t, fp);
  if (lines.length === 0) return;

  const m = dbMetrics();
  const screen = geoToScreen(posNow);
  const L = dbLayout(screen, lines, dir, m);
  const charHeight = m.lineH;
  const { leaderStartX, leaderStartY, leaderEndX, leaderEndY } = L;

  // Data-block color priority — from RadarWindow.cs:5436-5468, with the first branch
  // deliberately dropped (see the SPC note below; CRC gives no block color for one):
  //   5436  if (Emergency)                  → DataBlockEmergencyColor (red)  [NOT ported]
  //   5442  else if (Marked)                → SelectedColor          (cyan)
  //   5448  else if (ForceQuickLook)        → PointoutColor          (yellow)
  //   5454  else if (Owned || QuickLookPlus)→ OwnedColor             (white)
  //   5459  else if (FDB)                   → DataBlockColor         (green)
  //   5464  else                            → LDBColor               (green; tunable)
  //
  // Owned (Aircraft.Owned, RadarWindow.cs:1085) = PositionInd==me OR
  // PendingHandoff==me — so an inbound handoff is already covered by the
  // Owned branch. The visual difference for inbound is the DataBlock.Flashing
  // bit set at RadarWindow.cs:1086-1087.
  //
  // Pointout (Aircraft.cs:20) is a SEPARATE flag in DGScope, only read at
  // RadarWindow.cs:2692/2724 (clear-on-click) — it does NOT drive color.
  // The previous port used an invented `_pointoutTarget` here; replaced
  // with `_forceQuickLook` to match the source priority.
  // Source-of-truth predicates from handoff.js. DGScope flash sites:
  //   - RadarWindow.cs:1086 inbound (PendingHandoff == me)
  //   - Aircraft_Transferred → 5s outbound-complete blink (CRC STARS spec)
  // We do NOT flash for in-progress outbound (PositionInd==me, ocr=pending)
  // — DGScope doesn't, and faking it as a "your handoff is in progress"
  // indicator was an invention that confused real STARS users.
  const inboundHandoff   = window.Handoff && window.Handoff.isInboundHandoff(t, fp);
  const justTransferred  = window.Handoff && window.Handoff.justTransferred(t, fp);
  const dbFlashing       = inboundHandoff || justTransferred;
  // STICKY Owned per RadarWindow.cs:5454 — uses Aircraft.Owned bool (stored,
  // not live-computed). Set per-frame to TRUE in drawTracks pre-pass when
  // PositionInd==me OR PendingHandoff==me (cs:6172-6173 + 6178-6185);
  // cleared only by F12 sign-on (cs:1648-1651) or click-to-release
  // (cs:2775-2778 / processImplied step 5). This is what keeps an outbound
  // data block WHITE after TAIS flips cps to the receiver and through the
  // 5s post-accept blink, until the user clicks to acknowledge.
  const ownedSticky = !!t._owned;
  let baseColor = COLORS.DataBlock;
  // Conflict Alert is NOT a whole-block color change — CA annotation only
  // (CRC STARS § STCA; handled below).
  //
  // NEITHER IS AN SPC. DGScope reddens the whole block for an emergency
  // (RadarWindow.cs:5436 `if (Emergency) → DataBlockEmergencyColor`) and this port
  // copied it. CRC does not: an SPC is "the associated two-character identifier
  // will be displayed in the first line of the data block", plus an SSA entry and a
  // tone — and CRC's only red data-block item is CA, "blinking red in the top line".
  // The two-char id is drawn on line 0 below, red for a primary SPC and yellow for a
  // secondary one (TI 6191.409 §2.12); the rest of the block keeps its ownership color.
  //
  // This is not pedantry about a shade. White-vs-green is *whose aircraft it is*, and
  // reddening the block threw that away precisely when it matters most — an emergency
  // on your frequency looked identical to one three sectors away. CRC's reference
  // section already warns that DGScope's uncolored-by-spec choices are "where it is
  // tempting to fix us into matching DGScope and thereby move away from the standard";
  // appearance follows the docs, algorithms follow the source. Don't re-add this.
  if (t._marked) {
    baseColor = COLORS.Selected;            // cyan
  } else if (t._forceQuickLook) {
    baseColor = COLORS.Pointout;            // yellow (cs:5448-5452)
  } else if (claimedTracks.has(t.Guid)) {
    baseColor = COLORS.Claimed;             // light blue (middle-clicked)
  } else if (ownedSticky || t._quickLookPlus) {
    baseColor = COLORS.Owned;               // white (cs:5454-5458)
  }
  // Flash visual handled via dbBright above — TransparentLabel dims to
  // half-intensity on the OFF phase rather than hiding (cs:74-87). The
  // 750ms cadence comes from FlashTimer (TransparentLabel.cs:38).
  // All lines left-justified at the block's left edge, so columns line up whichever
  // side of the target the block is on (see dbLayout).
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  const textX = L.textX;
  // Brightness category per RadarWindow.cs:6391-6399 — Owned → FullDataBlocks,
  // other FDB → OtherFDBs, LDB → LimitedDataBlocks. The collapsed
  // Brightness.DataBlock alias is only kept for renderers that haven't been
  // split yet.
  const dbMode = dataBlockMode(t, fp);
  // ATPA (TI 6191.409 Table B-1, pp. B-2 and B-3): a full data block in caution is yellow, in alert
  // orange, owned or not. The two colors were defined and never used; the block stayed green/white.
  if (dbMode === "FDB" && t._atpaStatus === 3) baseColor = COLORS.ATPAAlert;
  else if (dbMode === "FDB" && t._atpaStatus === 2) baseColor = COLORS.ATPACaution;
  const dbBrightBase = ownedSticky
    ? prefSet.Brightness.FullDataBlocks
    : (dbMode === "FDB" ? prefSet.Brightness.OtherFDBs
                        : prefSet.Brightness.LimitedDataBlocks);
  // TransparentLabel.DrawColor (cs:74-87) — during the OFF half of the
  // FlashTimer cycle, color is rendered at half intensity (gray). NOT a
  // hide. Apply by halving the brightness multiplier; adjusted() does the
  // RGB scaling.
  const flashDim = dbFlashing && window.Handoff && window.Handoff.flashPhaseDim();
  const dbBright = flashDim ? dbBrightBase * 0.5 : dbBrightBase;
  const normColor = adjusted(baseColor, dbBright);
  // Line 0 — flags strip ABOVE the callsign for CA / LA (MSAW) and Special
  // Purpose Codes per CRC STARS § STCA + § Special Purpose Codes:
  //   Beacon SPCs  (auto from t.Squawk): HJ 7500 / RF 7600 / EM 7700 /
  //                                       MI 7777 / LL 7400
  //   Manual SPCs  (controller-assigned via t._spc): OD / ME / MF / LN
  //   CA (t._stca)  — Conflict Alert, blinks until t._caAcked
  //   LA (t._msaw)  — Low Altitude (MSAW), blinks until t._laAcked
  // CRC says CA/SPC text appears on the "top line of the data block"; we
  // render it on its own line so the callsign + altitude lines never shift
  // horizontally when an annotation appears/blinks (the previous inline-
  // prefix approach jiggled the callsign as CA blinked).
  const line0 = buildLineZero(t);
  if (line0.length) {
    const y = L.baseline1 - charHeight;
    // Unacknowledged items flash; acknowledged ones are steady. Items are drawn one at a
    // time so a red alert and a yellow caution can share the line.
    const blinkOn = (Date.now() % 1000) < 500;
    const cw = ctx.measureText("0").width;
    let col = 0;
    for (let i = 0; i < line0.length; i++) {
      const it = line0[i];
      if (i > 0) {
        ctx.fillStyle = adjusted(line0[i - 1].color === "yellow" ? COLORS.Pointout : COLORS.Emerg, dbBright);
        ctx.fillText("/", textX + col * cw, y);
        col += 1;
      }
      if (it.acked || blinkOn) {
        ctx.fillStyle = adjusted(it.color === "yellow" ? COLORS.Pointout : COLORS.Emerg, dbBright);
        ctx.fillText(it.text, textX + col * cw, y);
      }
      col += it.text.length;
    }
  }
  for (let i = 0; i < lines.length; i++) {
    const y = L.baseline1 + i * charHeight;
    ctx.fillStyle = normColor;
    ctx.fillText(lines[i], textX, y);
  }
  if (lines.adsbGlyph) {
    // A drawn circle rather than a ●/○ character: the data block font has no such glyph and a
    // fallback font would not keep the monospace columns.
    const gy = L.baseline1 + lines.adsbGlyph.line * charHeight - m.cap / 2;
    const gx = textX - m.adv * 0.6;
    const r = Math.max(1.5, m.cap * 0.32);
    ctx.beginPath();
    ctx.arc(gx, gy, r, 0, Math.PI * 2);
    if (lines.adsbGlyph.filled) { ctx.fillStyle = normColor; ctx.fill(); }
    else { ctx.strokeStyle = normColor; ctx.lineWidth = 1; ctx.stroke(); }
    ctx.fillStyle = normColor;
  }
  drawSecondaryDataBlock(t, fp, lines, L, m, dir, normColor, line0.length > 0);

  // Leader line — from the position-symbol edge to the middle of line 1 (dbLayout).
  // LeaderLength 0 still draws a short leader, as in CRC Fig. 33.
  ctx.strokeStyle = ctx.fillStyle;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(leaderStartX, leaderStartY);
  ctx.lineTo(leaderEndX, leaderEndY);
  ctx.stroke();
  ctx.textBaseline = "top";   // leave the state as this function always did
}

// ── Secondary data block — TI 6191.409 Rev 30 §2.12 (Fig. 2-21), §6.13.29-30 ──────────────
// FLT DATA + slew with the right button toggles one track's SDB; a right-button slew with nothing
// pending removes it. Only one SDB at a time. It sits on the side of the FDB away from the leader,
// lines 2-3 beside FDB lines 2-3, and a box encloses FDB and SDB; with no data it is not drawn.
// Its fields are TSAS tools that real STARS gets from TBFM. Here they come from TBFM MIS
// (/api/tbfm/eram), the record with a runway schedule for this callsign and destination:
//   field 2  "E" + time left to the runway ETA     field 3  "S" + time left to the runway STA
//   (minutes, with m:ss under ten minutes). Field 4 (speed advisory fix) and field 5 (IAS) are
//   blank: TBFM MIS carries no speed advisories and no IAS.
const TBFM_POLL_MS_STARS = 15000;
let _tbfmByCs = new Map();
async function pollTbfmForSdb() {
  if (!window.starsState?.sdbGuid || REPLAY_MODE || INCIDENT_ID) {
    if (_tbfmByCs.size) _tbfmByCs = new Map();
    return;
  }
  try {
    const r = await fetch("/api/tbfm/eram");
    if (!r.ok) return;
    const j = await r.json();
    const by = new Map();
    for (const f of (j.flights || [])) {
      if (!f.aid || !(f.staRwy || f.etaRwy)) continue;
      const list = by.get(f.aid) || [];
      list.push(f); by.set(f.aid, list);
    }
    _tbfmByCs = by;
  } catch { /* keep the last answer */ }
}
setInterval(pollTbfmForSdb, TBFM_POLL_MS_STARS);
window.starsPollTbfmForSdb = pollTbfmForSdb;

function sdbTimeLeft(prefix, iso) {
  if (!iso) return "";
  const sec = Math.round((Date.parse(iso) - scopeNow()) / 1000);
  if (!(sec >= 0)) return "";
  if (sec < 600) return `${prefix}${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
  return `${prefix}${Math.floor(sec / 60)}`;
}
// [line2, line3] of the SDB, or null when it has no data.
function secondaryDataBlockLines(t, fp) {
  const cs = fp?.Callsign;
  if (!cs) return null;
  const list = _tbfmByCs.get(cs);
  if (!list) return null;
  const dest = String(fp.Destination || "").toUpperCase().replace(/^K(?=[A-Z0-9]{3}$)/, "");
  let best = null;
  for (const f of list) {
    if (dest && f.apt && f.apt !== dest) continue;
    if (!best || (f.ageSec ?? 1e9) < (best.ageSec ?? 1e9)) best = f;
  }
  if (!best) return null;
  const e = sdbTimeLeft("E", best.etaRwy), st = sdbTimeLeft("S", best.staRwy);
  if (!e && !st) return null;
  return [`${e.padEnd(5)} ${st}`.trimEnd(), ""];
}
window.starsSdbLines = secondaryDataBlockLines;

function drawSecondaryDataBlock(t, fp, lines, L, m, dir, color, hasLine0) {
  if (window.starsState?.sdbGuid !== t.Guid || dataBlockMode(t, fp) !== "FDB") return;
  const sdb = secondaryDataBlockLines(t, fp);
  if (!sdb) return;
  const fdbLeftOfTarget = leaderDirToVector(dir).x < 0;
  const gap = 2 * m.adv;
  const sdbW = Math.max(...sdb.map(l => l.length)) * m.adv;
  const sx = fdbLeftOfTarget ? L.rect.x - gap - sdbW : L.rect.x + L.rect.w + gap;
  ctx.fillStyle = color;
  for (let i = 0; i < sdb.length; i++) {
    if (sdb[i]) ctx.fillText(sdb[i], sx, L.baseline1 + (i + 1) * m.lineH);
  }
  // Bounding box around FDB (with line 0 when shown) and SDB.
  const pad = m.adv * 0.4;
  const top = L.rect.y - (hasLine0 ? m.lineH : 0) - pad;
  const x0 = Math.min(L.rect.x, sx) - pad;
  const x1 = Math.max(L.rect.x + L.rect.w, sx + sdbW) + pad;
  const y1 = L.rect.y + Math.max(L.rect.h, 3 * m.lineH) + pad;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.strokeRect(Math.round(x0) + 0.5, Math.round(top) + 0.5, Math.round(x1 - x0), Math.round(y1 - top));
}

// ── Position symbol render ──────────────────────────────────────────────────
// WPF (RadarWindow.cs:6018+ DrawTarget for RadarType.FUSED + Aircraft.cs:265
// TargetReturn + Aircraft.cs:286-291 PositionIndicator + Aircraft.cs:617-623
// PositionIndicator.Text):
//   1. Filled circle for beacon target (Return color, Brightness.PrimaryTargets)
//   2. PositionIndicator TransparentLabel with text:
//        - PositionInd.Substring(-1)  (last char of controller sector / Owner)
//        - else selectedSquawkChar    (SelectedBeaconCodes prefix match)
//        - else "◇" if PrimaryOnly
//        - else "*"
// An untagged target with no beacon code: no flight plan, no callsign, and no
// transponder code (blank or 0000). Hidden while prefSet.HideNoBeaconTargets is on.
// This includes primary-only returns (the diamonds, and the "RDR 07" blocks on ones with
// a bare flight plan record). DGScope and CRC always draw those, and so does this scope
// until NO BCN is pressed. Holding F1 un-hides a target only when there is a callsign to
// reveal (t.Callsign, the ADS-B enrichment).
function isNoBeaconTarget(t, fp) {
  if (fp?.Callsign) return false;
  if (t.ShowCallsignWithNoSquawk && t.Callsign) return false;
  const sq = (t.Squawk || "").trim();
  return !sq || sq === "0000";
}

function positionSymbolText(t, fp) {
  // Aircraft.cs:632-639 verbatim:
  //   if (!IsNullOrEmpty(PositionInd))  → PositionInd.Last().ToString()
  //   else if (isSquawkSelected())      → selectedSquawkChar
  //   else if (PrimaryOnly)             → "◇"
  //   else                              → "*"
  // Our data split: PositionInd source = fp.Owner (FP-published cps) ||
  // t.PositionInd (TAIS track-side).
  const PositionInd = fp?.Owner || t.PositionInd;
  if (PositionInd && PositionInd.length > 0) return PositionInd.slice(-1);
  // Unassociated tracks — TI 6191.409 Table 2-11, "Position Symbols for Unassociated Targets":
  //                       not code-selected   code-selected
  //   valid Mode C              *                   □
  //   no valid Mode C           +                   Δ
  //   squawking 1200            V  (supersedes the categories above)
  //   primary only              ◇  (hollow diamond)
  // DGScope used □ for any selected code and * for everything else, and let a selected code
  // beat 1200; the manual separates Mode C from non-Mode C and puts V first.
  const altUnknown = (t.Altitude == null) || (t.Altitude.AltitudeType === 2);
  // PrimaryOnly — Aircraft.cs:145-151.
  if (isPrimaryOnly(t)) return "◇";
  if (t.Squawk === "1200") return "V";
  // isSquawkSelected — Aircraft.cs:649-659; selected codes come from F B <squawk>.
  let selected = false;
  const sel = window.SSA?.selectedBeaconCodes;
  if (sel && t.Squawk) selected = sel.some(c => t.Squawk.startsWith(c));
  if (altUnknown) return selected ? "Δ" : "+";
  if (selected) {
    const code = prefSet.SelectedBeaconCodeChar;
    return Number.isFinite(code) ? String.fromCharCode(code) : "□";
  }
  return "*";
}

// PrimaryOnly — Aircraft.cs:246-252: no beacon code, no Mode S, no valid altitude.
// (The server sends a TAIS primary's reportedAltitude 0 as no altitude.)
function isPrimaryOnly(t) {
  const noBeacon   = !t.Squawk || t.Squawk === "0000";
  const noModeS    = !t.ModeSCode;
  const altUnknown = (t.Altitude == null) || (t.Altitude.AltitudeType === 2);
  return noBeacon && noModeS && altUnknown;
}

function drawPosition(t, posNow) {
  const fp = trackToFp.get(t.Guid);
  const p = geoToScreen(posNow);
  const px = p.x | 0, py = p.y | 0;

  // DGScope (RadarWindow.cs:6134-6175) also drew a 3 px TargetReturn dot here, under the fused
  // circle. The opaque circle used to hide it; with the circle's opacity it showed as a brighter
  // center, and Fused mode shows only the one filled circle (TI 6191.409 Table 2-10), so it's gone.

  // ── PositionIndicator label — DGScope draws for ALL tracks via TWO loops:
  //   cs:6277-6285 (!FDB && acSet.Contains)  → drawn BEFORE data blocks
  //   cs:6337-6342 ( FDB && acSet.Contains)  → drawn AFTER data blocks
  // On flat canvas the layer order doesn't matter; combine into one path.
  // Color tier (cs:5610-5615): Marked → SelectedColor, Owned → OwnedColor,
  // else → DataBlockColor. Brightness (cs:6387-6399): PositionSymbols
  // when Owned+IsPositionIndicator (only happens when Owned ⇒ FDB), else
  // OtherFDBs for FDB tracks and LimitedDataBlocks for LDB tracks.
  // Sticky Owned per cs:5612 — same flag the data-block color tier uses,
  // mirroring DGScope's Aircraft.Owned property read at PositionIndicator
  // color computation.
  // The circle is the fused-track symbol: TI 6191.409 Table B-1 "Search Target Extent /
  // Fused-Track Symbol", 30,120,255 (COLORS.Return). It used to borrow history slot 0, which
  // held that same blue until slot 0 was corrected to History 1 (30,80,200). History brightness.
  const circleColor = COLORS.Return;
  ctx.fillStyle = adjusted(circleColor, prefSet.Brightness.History);

  // Draw position indicator circle (filled circle around the letter)
  // Radius scaled to fit the character size with padding.
  // TI 6191.409 p. 2-53: the fused symbol is "a filled circle (with adapted opacity)". The
  // adapted value isn't published; FUSED_SYMBOL_OPACITY is ours, the owner chose
  // solid (2026-12-21), as it was before #271.
  const circleRadius = (prefSet.CharSize.Position * 0.5) | 0;
  const alpha0 = ctx.globalAlpha;
  ctx.globalAlpha = alpha0 * FUSED_SYMBOL_OPACITY;
  ctx.beginPath();
  ctx.arc(px, py, circleRadius, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = alpha0;

  // Position letter on top of the circle, with a thin black outline. Table 2-10 draws the letter
  // plain; the outline is ours (owner, 2026-12-21) because green on the blue circle is hard to
  // read without it. It was 1.5 px until #271 removed it; now 0.75 px. On "middle" this font's
  // capitals ride high (about 1 px at the default size), so the letter is moved down to put its
  // ink on the circle center.
  ctx.font = `${prefSet.CharSize.Position * 0.75}px FixedDemiBold, ui-monospace, monospace`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";

  // Letter color per TI 6191.409 Table B-1 (p. B-2) and the tier in the comment above: highlight
  // cyan, handoff attention blinking white, owned white, otherwise the unowned data block green
  // (CRC: after a handoff the symbol "converts to green"). It used to be light gray for every track.
  const inbound = window.Handoff && (window.Handoff.isInboundHandoff(t, fp) || window.Handoff.justTransferred(t, fp));
  let letterColor = COLORS.DataBlock, letterBright;
  if (t._marked) letterColor = COLORS.Selected;
  else if (t._owned || inbound) letterColor = COLORS.Owned;
  if (t._owned || inbound) letterBright = prefSet.Brightness.PositionSymbols;
  else letterBright = dataBlockMode(t, fp) === "FDB" ? prefSet.Brightness.OtherFDBs : prefSet.Brightness.LimitedDataBlocks;
  if (inbound && window.Handoff.flashPhaseDim()) letterBright *= 0.5;   // blink, as the data block does
  const sym = positionSymbolText(t, fp);
  // 0.5 px above that center: the owner's preference (2026-12-22).
  const ly = py + letterInkDrop(ctx.font) - 0.5;
  ctx.strokeStyle = "#000";
  ctx.lineWidth = 0.75;
  ctx.lineJoin = "round";
  ctx.strokeText(sym, px, ly);
  ctx.fillStyle = adjusted(letterColor, letterBright);
  ctx.fillText(sym, px, ly);
}

// ── Phase 9: J-Ring + MinSep + STCA ─────────────────────────────────────────
// Sources: scope/TPARing.cs (J-ring), scope/MinSep.cs, scope/ATPA.cs.
// Most of the WPF logic is around configurable volumes and tables; Phase 9
// implements the operational subset (J-rings, MinSep tool, STCA pair scan).
// CRDA + ATPA volume editor deferred to Phase 11 per G19.

const STCA = { lateralNM: 3.0, verticalFt: 1000 };  // STARS standard defaults
let minSepPair = null;                              // {p1, p2, dist, t}

function drawJRings() {
  for (const t of tracks.values()) {
    if (!t._jRing) continue;
    if (!t.Location) continue;
    const pos = displayPos(t);
    if (!pos) continue;
    const center = geoToScreen(pos);
    // NM → px: 1 NM = (1/60) deg lat = (1/60)/view.scale px
    const px = (t._jRing / view.scale);
    // J-Ring is a TPA tool — Tools brightness (RadarWindow.cs:5319, 4934-39).
    ctx.strokeStyle = adjusted(COLORS.TPA, prefSet.Brightness.Tools);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(center.x, center.y, px, 0, Math.PI * 2);
    ctx.stroke();
    // Radius label — DGScope DrawJRing (RadarWindow.cs:5169-5233): the bare
    // mileage (NO 'J'; decimal if <10, else integer), drawn ONLY when ShowSize
    // (the *D+ / TPASize toggle) is on, positioned at the ring edge toward the
    // track's leader direction. Default TPASize is off → ring only, no text.
    if (window.starsState?.TPASize) {
      const txt = t._jRing < 10 ? String(t._jRing) : String(Math.trunc(t._jRing));
      const v = leaderDirToVector(effectiveLeaderDir(t, trackToFp.get(t.Guid)));
      const len = Math.hypot(v.x, v.y) || 1;
      ctx.fillStyle = ctx.strokeStyle;
      ctx.font = "10px FixedDemiBold, ui-monospace, monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(txt, center.x + (v.x / len) * (px - 8), center.y + (v.y / len) * (px - 8));
    }
  }
}

// ── Cones — P-cones (*P tool) + ATPA required-separation cones ───────────────
// Ported from RadarWindow.cs DrawPCone: a wedge from the aircraft along a track/bearing,
// length = miles, widening to a fixed end width, with a center gap for the mileage label.
function drawCone(t, bearingDeg, milesNM, color, showSize) {
  const pos = displayPos(t);
  if (!pos || !milesNM) return;
  const c = geoToScreen(pos);
  // Screen-space direction for the compass bearing (honors ScreenRotation): project 1 NM out.
  const θ = bearingDeg * Math.PI / 180;
  const latF = Math.cos(pos.Latitude * Math.PI / 180) || 1;
  const ahead = geoToScreen({ Latitude: pos.Latitude + Math.cos(θ) / 60,
                              Longitude: pos.Longitude + Math.sin(θ) / (60 * latF) });
  let dx = ahead.x - c.x, dy = ahead.y - c.y; const dl = Math.hypot(dx, dy) || 1; dx /= dl; dy /= dl;
  const nx = -dy, ny = dx;                       // perpendicular (screen)
  const len = milesNM / view.scale;              // NM → px (matches J-ring scale)
  if (len < 6) return;
  const endHalf = 5;                             // half of DGScope's TPAConeWidth (~10px) at the far end
  const gap = showSize ? 14 : 0;                 // center gap for the label
  const y1 = Math.max(1, len / 2 - gap / 2), y2 = y1 + gap;
  const h1 = endHalf * (y1 / len), h2 = endHalf * (y2 / len);
  const P = (a, cross) => ({ x: c.x + dx * a + nx * cross, y: c.y + dy * a + ny * cross });
  const seg = (a1, c1, a2, c2) => { const s = P(a1, c1), e = P(a2, c2); ctx.moveTo(s.x, s.y); ctx.lineTo(e.x, e.y); };
  ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.beginPath();
  seg(0, 0, y1, h1); seg(0, 0, y1, -h1);         // apex → near-gap, both sides
  seg(y2, h2, len, endHalf); seg(y2, -h2, len, -endHalf); // far-gap → end, both sides
  seg(len, endHalf, len, -endHalf);              // end cap
  ctx.stroke();
  if (showSize) {
    const m = P(len / 2, 0);
    ctx.fillStyle = color;
    ctx.font = "10px FixedDemiBold, ui-monospace, monospace";
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(milesNM < 10 ? String(milesNM) : String(Math.trunc(milesNM)), m.x, m.y);
  }
}
function drawCones() {
  const tpaCol = adjusted(COLORS.TPA, prefSet.Brightness.Tools);
  const showMonitor = !!window.starsState?.DrawATPAMonitorCones;   // *B toggle
  for (const t of tracks.values()) {
    if (!t.Location) continue;
    // P-cone tool (*P<miles> + slew) — points along the aircraft's own track.
    if (t.TPA && t.TPA.type === "PCone" && t.GroundTrack != null) {
      drawCone(t, t.GroundTrack, t.TPA.miles, tpaCol, t.TPA.showSize !== false);
      continue;   // DGScope DrawTPA: manual TPA takes the track's cone slot
    }
    // ATPA required-separation cone toward the leader (DGScope DrawTPA). Caution/alert always;
    // Monitor only when *B (DrawATPAMonitorCones) is on. No ownership gate — we can't own live
    // FAA tracks, so ATPA is shown for all in-trail traffic (matches the server computing it for all).
    if (window.STARSV2 && t._atpaRequired && t._atpaBearing != null) {
      const st = t._atpaStatus;
      if (st === 3)      drawCone(t, t._atpaBearing, t._atpaRequired, "rgba(255,55,0,.95)", true);    // Alert, Table B-1 orange
      else if (st === 2) drawCone(t, t._atpaBearing, t._atpaRequired, "rgba(255,255,0,.95)", true);   // Caution, Table B-1 yellow
      else if (st === 1 && showMonitor) drawCone(t, t._atpaBearing, t._atpaRequired, tpaCol, true);   // Monitor
    }
  }
}

// ── Range/Bearing Lines (*T) — RadarWindow.cs DrawLine(rbl) ──────────────────
function _rblGeo(s) {
  if (!s) return null;
  if (s.Latitude != null) return { Latitude: s.Latitude, Longitude: s.Longitude };
  if (s.lat != null) return { Latitude: s.lat, Longitude: s.lon };
  return null;
}
function _rblPlaneGeo(p) {
  const loc = displayPos(p);
  return loc ? { Latitude: loc.Latitude, Longitude: loc.Longitude } : null;
}
function rblBearing(a, b) {
  const φ1 = a.Latitude * Math.PI / 180, φ2 = b.Latitude * Math.PI / 180;
  const dλ = (b.Longitude - a.Longitude) * Math.PI / 180;
  const y = Math.sin(dλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(dλ);
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}
// .find highlight: a blinking box over the fix with its name under it, for 30 s or until Esc.
// Same shape and timing as the ERAM scope's .find. CRC says only "highlights"; the exact STARS
// appearance isn't documented, so this uses the tools color and size like the other overlays.
function drawFindMarker() {
  const m = window.starsState?.findMarker;
  if (!m) return;
  if (Date.now() > m.until) { window.starsState.findMarker = null; return; }
  const p = geoToScreen({ Latitude: m.lat, Longitude: m.lon });
  if (!p) return;
  const sz = Math.max(8, Math.round(prefSet.CharSize.Tools * 0.8));
  const bright = Math.floor(Date.now() / 500) % 2 === 0;
  ctx.save();
  ctx.strokeStyle = ctx.fillStyle = adjusted(COLORS.RBL, prefSet.Brightness.Tools);
  ctx.globalAlpha = bright ? 1 : 0.4;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(p.x - sz / 2, p.y - sz / 2, sz, sz);
  ctx.globalAlpha = 0.9;
  ctx.font = `${prefSet.CharSize.Tools}px FixedDemiBold, ui-monospace, monospace`;
  ctx.textAlign = "center";
  ctx.fillText(m.id, p.x, p.y + sz / 2 + prefSet.CharSize.Tools + 2);
  ctx.restore();
}

// Emergency airport (§7.1-7.2) and hospital (§7.5) markers from emergency.js: a blinking square,
// solid for an airport, in the blinking data block color; a hospital's open square carries its
// name in the list font at FDB brightness. They last the adapted time (ours 30 s / 60 s) or to CLR.
function drawEmergencyMarkers() {
  const ms = window.StarsEmergency?.liveMarkers();
  if (!ms || !ms.length) return;
  const on = Math.floor(Date.now() / 500) % 2 === 0;
  if (!on) return;
  const sz = Math.max(8, Math.round((prefSet.CharSize.DataBlock ?? 14) * 0.7));
  ctx.save();
  ctx.strokeStyle = ctx.fillStyle = adjusted(COLORS.DataBlock, prefSet.Brightness.FullDataBlocks ?? 100);
  ctx.lineWidth = 1.5;
  for (const m of ms) {
    const p = geoToScreen({ Latitude: m.lat, Longitude: m.lon });
    if (!p) continue;
    if (m.solid) ctx.fillRect(p.x - sz / 2, p.y - sz / 2, sz, sz);
    else {
      ctx.strokeRect(p.x - sz / 2, p.y - sz / 2, sz, sz);
      ctx.font = `${prefSet.CharSize.Lists ?? 12}px FixedDemiBold, ui-monospace, monospace`;
      ctx.textAlign = "left";
      ctx.fillText(m.label, p.x + sz, p.y + 4);
    }
  }
  ctx.restore();
}

function drawRBLs() {
  const lines = window.starsState?.rangeBearingLines;
  if (!lines || !lines.length) return;
  ctx.strokeStyle = adjusted(COLORS.RBL, prefSet.Brightness.Tools);
  ctx.fillStyle = ctx.strokeStyle;
  ctx.lineWidth = 1;
  ctx.font = `${prefSet.CharSize.Tools}px FixedDemiBold, ui-monospace, monospace`;
  ctx.textAlign = "left";
  for (const l of lines) {
    const a = l.startPlane ? _rblPlaneGeo(l.startPlane) : _rblGeo(l.startGeo);
    const isTemp = (l === window.starsState.tempLine && !l.endPlane);
    const b = l.endPlane ? _rblPlaneGeo(l.endPlane) : (isTemp ? window.mouseGeo() : _rblGeo(l.end));
    if (!a || !b) continue;
    const pa = geoToScreen(a), pb = geoToScreen(b);
    ctx.beginPath(); ctx.moveTo(pa.x, pa.y); ctx.lineTo(pb.x, pb.y); ctx.stroke();
    const distNM = distanceNM(a, b);
    const brg = rblBearing(a, b);
    ctx.fillText(`${distNM.toFixed(1)}/${String(Math.round(brg) % 360).padStart(3, "0")}`,
      (pa.x + pb.x) / 2 + 5, (pa.y + pb.y) / 2 - 3);
  }
}

// STCA pair scan — N² over owned tracks. Cheap for typical TRACON load.
const stcaPairs = new Set();   // "guid1|guid2"
function scanSTCA() {
  stcaPairs.clear();
  const raw = [];
  const owned = [];
  for (const t of tracks.values()) {
    if (!t.Location || t.IsOnGround) continue;
    const fp = trackToFp.get(t.Guid);
    if (fp?.Owner !== ownTcp()) continue;
    owned.push(t);
  }
  for (let i = 0; i < owned.length; i++) {
    for (let j = i + 1; j < owned.length; j++) {
      const a = owned[i], b = owned[j];
      const dnm = distanceNMGeo(a.Location, b.Location);
      const altA = a.Altitude?.Value || 0;
      const altB = b.Altitude?.Value || 0;
      // CRC STARS: 3 NM horizontal AND 1000 ft vertical AND NON-INCREASING
      // separation. A passing/diverging pair must NOT alert.
      if (dnm < STCA.lateralNM && Math.abs(altA - altB) < STCA.verticalFt && stcaClosing(a, b)) {
        stcaPairs.add(a.Guid + "|" + b.Guid);
        raw.push([a.Guid, b.Guid, "CA"]);
      }
    }
  }
  applyCaPairs(raw);
}

// Non-increasing horizontal separation test: closing or constant ⇒ r·vrel ≤ 0,
// where r = posB − posA (NM, E/N) and vrel = velB − velA (kt). Diverging pairs
// (r·v > 0) are excluded. Missing velocity ⇒ treat as closing (conservative).
function stcaClosing(a, b) {
  if (a.GroundSpeed == null || a.GroundTrack == null ||
      b.GroundSpeed == null || b.GroundTrack == null) return true;
  const latF = Math.cos(((a.Location.Latitude + b.Location.Latitude) / 2) * Math.PI / 180);
  const rE = (b.Location.Longitude - a.Location.Longitude) * 60 * latF;
  const rN = (b.Location.Latitude  - a.Location.Latitude)  * 60;
  const rad = Math.PI / 180;
  const vE = b.GroundSpeed * Math.sin(b.GroundTrack * rad) - a.GroundSpeed * Math.sin(a.GroundTrack * rad);
  const vN = b.GroundSpeed * Math.cos(b.GroundTrack * rad) - a.GroundSpeed * Math.cos(a.GroundTrack * rad);
  return (rE * vE + rN * vN) <= 0;
}

// Acknowledge a CA by clicking either track (CRC STARS): silences (we have no
// tone) and turns the CA text solid. Acks both tracks in every pair it's in.
window.starsAckCA = (track) => {
  if (!track || !track._stca) return false;
  // window.caPairs holds the shown pairs from the server engine and from scanSTCA alike. Reading
  // only scanSTCA's stcaPairs meant a click on a server CA acknowledged nothing.
  const me = String(track.Guid);
  track._caAcked = true;
  for (const [g1, g2] of (window.caPairs || [])) {
    if (String(g1) !== me && String(g2) !== me) continue;
    const t1 = tracks.get(g1) ?? tracks.get(String(g1)), t2 = tracks.get(g2) ?? tracks.get(String(g2));
    if (t1) t1._caAcked = true;
    if (t2) t2._caAcked = true;
  }
  return true;
};
// CA is now computed server-side by DGScope's ConflictAlertSystem (see handleCA / UT=4).
// The local scan is kept only as a fallback if no server CA arrives within a few seconds.
let _lastServerCA = 0;
setInterval(() => { if (Date.now() - _lastServerCA > 4000) scanSTCA(); }, 1000);

// Exact replica of C# Aircraft.ExtrapolatePosition() behavior
// RadarWindow.cs:5950 — `aircraft.LastMessageTime > CurrentTime.AddSeconds(-LostTargetSeconds)`.
// Keyed on the last MESSAGE, not the last position CHANGE. Gating on movement (as this used to)
// made a track that keeps reporting but holds its lat/lon — slow/hovering traffic, a quantised
// or briefly frozen position — vanish after 30s and pop back the instant it moved again.
const LOST_TARGET_MS = 30000;   // LostTargetSeconds = 30

function radarSweep() {
  const now = scopeNow();

  for (const t of tracks.values()) {
    if (!t.Location) continue;
    if (now - (t.lastUpdate ?? t.lastPosUpdate ?? 0) > LOST_TARGET_MS) continue;

    // Exact replica of C# ScanTarget / ExtrapolatePosition flow
    const extrapolatedpos = extrapolatePosition(t, now);
    if (!extrapolatedpos) continue;

    t._sweptPos = extrapolatedpos;
    t._sweptTime = now;

    // Initialize LastHistoryTimes if not present (C# line 163-166 in Radar.cs)
    if (!t._lastHistoryTime) {
      t._lastHistoryTime = now;
    }

    // History update logic (exact replica of RadarWindow.cs:5277-5322)
    // Check: (radar.SweptTimes[aircraft] - aircraft.LastHistoryTimes[radar]).TotalSeconds >= HistoryRate
    if (now - t._lastHistoryTime >= prefSet.HistoryRate * 1000) {
      // Initialize History array if needed (fixed size = HistoryNum)
      if (!t.History) {
        t.History = new Array(prefSet.HistoryNum).fill(null);
        // Seed with server-provided history if available (from connection handshake)
        if (t._history && t._history.length > 0) {
          for (let j = 0; j < Math.min(t._history.length, prefSet.HistoryNum); j++) {
            t.History[j] = {
              GeoLocation: t._history[j],
              ForeColor: HISTORY_COLORS[j] || COLORS.Return,
              Fading: false,
              FadeTime: FadeTime,
              Intensity: 1,
              _createdAt: now
            };
          }
        }
      }

      // A hidden tab throttles this timer, so sweeps can be missed (stars/history.js): add the
      // dots they would have dropped, from the fixes that arrived meanwhile, before this one's.
      if (window.StarsHistory && t._fixes?.length) {
        for (const T of window.StarsHistory.missedSweeps(t._lastHistoryTime, now, prefSet.HistoryRate * 1000, prefSet.HistoryNum)) {
          const geo = window.StarsHistory.posAt(t._fixes, T);
          if (!geo) continue;
          shiftHistory(t);
          t.History[0] = { GeoLocation: geo, ForeColor: COLORS.HistoryColors?.[0] || COLORS.Return,
            Fading: HistoryFade, FadeTime: FadeTime, Intensity: 1, _createdAt: T };
        }
      }

      shiftHistory(t);

      // Move current TargetReturn to History[0] (C# line 5310)
      // Set Fading based on HistoryFade (controls whether history dots fade)
      if (!t.TargetReturn) {
        t.TargetReturn = {
          GeoLocation: extrapolatedpos,
          ForeColor: COLORS.Return,
          Fading: PrimaryFade,
          FadeTime: FadeTime,
          Intensity: 1,
          _createdAt: now
        };
      }
      // Ensure TargetReturn has the current swept position before moving to history
      t.TargetReturn.GeoLocation = extrapolatedpos;
      t.TargetReturn.ForeColor = COLORS.HistoryColors?.[0] || COLORS.Return;
      t.TargetReturn.Fading = HistoryFade;  // Apply HistoryFade setting when moving to history
      t.TargetReturn.FadeTime = FadeTime;
      t.TargetReturn._createdAt = now;  // Start fade timer NOW when becoming a history dot
      t.History[0] = t.TargetReturn;

      // Create new TargetReturn for current position (C# lines 5309-5318)
      // Set Fading based on PrimaryFade (controls whether primary target fades)
      const newreturn = {
        GeoLocation: extrapolatedpos,
        ParentAircraft: t,
        Fading: PrimaryFade,
        FadeTime: FadeTime,
        Intensity: 1,
        ForeColor: COLORS.Return,
        _createdAt: now  // Primary target's creation time (for primary fading if enabled)
      };
      t.TargetReturn = newreturn;

      // Update LastHistoryTimes (C# line 5322)
      t._lastHistoryTime = now;
    }
  }
}

// Shift history array down one slot (C# lines 5291-5302).
function shiftHistory(t) {
  const lastHistory = prefSet.HistoryNum - 1;
  if (t.History[lastHistory] != null) {
    t.History[lastHistory] = null; // Dispose equivalent
  }
  for (let i = lastHistory; i > 0; i--) {
    t.History[i] = t.History[i - 1];
    if (t.History[i] == null) continue;
    // Update color based on new position in array
    if (i >= COLORS.HistoryColors?.length || !COLORS.HistoryColors) {
      t.History[i].ForeColor = COLORS.HistoryColors?.[COLORS.HistoryColors.length - 1] || COLORS.Return;
    } else {
      t.History[i].ForeColor = COLORS.HistoryColors[i];
    }
  }
}

// History colors from RadarWindow.cs defaults (for display)
const HistoryFade = true;   // Enable fading for history dots (C# HistoryFade)
const PrimaryFade = false;  // Fading for primary target (new TargetReturn)
const FadeTime = 5;          // prefSet.FadeTime equivalent
setInterval(radarSweep, 1000);  // UpdateRate = 1 second

// Exact replica of C# Aircraft.ExtrapolateTrack(DateTime time)
function extrapolateTrack(t, time) {
  const rateOfTurn = t._rateOfTurn ?? 0;
  if (Math.abs(rateOfTurn) > 5) return t.GroundTrack; // sanity check
  return (t.GroundTrack + ((rateOfTurn / 2) * (time - (t._lastTrackUpdateTime ?? time)) / 1000) + 360) % 360;
}

// Exact replica of C# Aircraft.ExtrapolatePosition(DateTime time)
function extrapolatePosition(t, time) {
  if (!t._extrapolatedpos) return t.Location || null;
  if (t.GroundSpeed == null || t.GroundTrack == null) return t._extrapolatedpos;

  const ageHours = (time - t._lastLocationExtrapolateTime) / 3600000;
  const miles = t.GroundSpeed * ageHours;
  const track = extrapolateTrack(t, time);

  // Use FromPoint to project along bearing (equivalent to C#)
  const θ = track * Math.PI / 180;
  const dLat = (miles * Math.cos(θ)) / 60;
  const latFactor = Math.cos(t._extrapolatedpos.Latitude * Math.PI / 180);
  const dLon = (miles * Math.sin(θ)) / (60 * latFactor);

  // C# mutates extrapolatedpos in place
  const location = {
    Latitude: t._extrapolatedpos.Latitude + dLat,
    Longitude: t._extrapolatedpos.Longitude + dLon,
  };
  t._extrapolatedpos = location;
  t._lastLocationExtrapolateTime = time;

  return location;
}

// Display swept position (from last sweep)
function displayPos(t) {
  return t._sweptPos || t.Location || null;
}

// Memory backstop: fully drop tracks not updated for a long time (the upstream
// deletes after ~5 min). Visual hiding happens in drawTracks at LOST_TARGET_MS.
setInterval(() => {
  const now = scopeNow();
  for (const [guid, t] of tracks) {
    if (now - t.lastUpdate > 120000) { tracks.delete(guid); trackToFp.delete(guid); }
  }
}, 10000);

function distanceNMGeo(a, b) {
  const R = 3443.92;
  const φ1 = a.Latitude * Math.PI / 180;
  const φ2 = b.Latitude * Math.PI / 180;
  const dφ = (b.Latitude - a.Latitude) * Math.PI / 180;
  const dλ = (b.Longitude - a.Longitude) * Math.PI / 180;
  const h = Math.sin(dφ/2)**2 + Math.cos(φ1)*Math.cos(φ2)*Math.sin(dλ/2)**2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

function drawMinSep() {
  // MinSep / RBL — Tools brightness (RadarWindow.cs:4998-4999).
  const stroke = adjusted(COLORS.RBL, prefSet.Brightness.Tools);
  const drawPair = (a, b) => {
    const p1 = displayPos(a), p2 = displayPos(b);
    if (!p1 || !p2) return;
    const s1 = geoToScreen(p1), s2 = geoToScreen(p2);
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(s1.x, s1.y); ctx.lineTo(s2.x, s2.y);
    ctx.stroke();
    ctx.setLineDash([]);
    const mx = (s1.x + s2.x) / 2, my = (s1.y + s2.y) / 2;
    const dist = distanceNMGeo(p1, p2);
    ctx.fillStyle = stroke;
    ctx.font = "11px FixedDemiBold, ui-monospace, monospace";
    ctx.textAlign = "center";
    ctx.fillText(`${dist.toFixed(2)} NM`, mx, my - 6);
  };
  // Per-pair entries from the End-key tool (preview.js:110-130, mirrors
  // RadarWindow.cs:2579-2605 minSeps list). Draw each pair.
  const ms = window.starsState && window.starsState.minSeps;
  if (Array.isArray(ms)) {
    for (const pair of ms) {
      if (pair.plane1 && pair.plane2) drawPair(pair.plane1, pair.plane2);
    }
  }
  // Legacy single-pair from MCA `LL` shortcut (window.starsMinSep).
  if (minSepPair) drawPair(minSepPair.p1, minSepPair.p2);
}

window.starsJRing = (flid, radius) => {
  const plane = (() => {
    if (!flid) return null;
    for (const t of tracks.values()) {
      const fp = trackToFp.get(t.Guid);
      const cs = fp?.Callsign || t.Callsign;
      if (cs && cs.toUpperCase() === flid.toUpperCase()) return t;
      if (t.Squawk === flid) return t;
    }
    return null;
  })();
  if (!plane) return false;
  plane._jRing = plane._jRing === radius ? 0 : radius;
  return true;
};

window.starsMinSep = (flid1, flid2) => {
  const find = (id) => {
    for (const t of tracks.values()) {
      const fp = trackToFp.get(t.Guid);
      if ((fp?.Callsign || t.Callsign)?.toUpperCase() === id.toUpperCase()) return t;
      if (t.Squawk === id) return t;
    }
  };
  const p1 = find(flid1), p2 = find(flid2);
  if (!p1 || !p2 || !p1.Location || !p2.Location) {
    minSepPair = null;
    return null;
  }
  const dist = distanceNMGeo(p1.Location, p2.Location);
  minSepPair = { p1, p2, dist, t: Date.now() };
  return dist;
};
window.starsMinSepClear = () => { minSepPair = null; };

// ── PORT-ONLY: dedupByCallsign + mergedFp ────────────────────────────────
// DGScope: one Aircraft per physical plane. The server-side dStars adapter
// in this project (DgScopeAdapter.cs) is wire-faithful to the dstars
// protocol but its UPSTREAM (TAIS) can emit MULTIPLE GUIDs for the same
// aircraft (different track-numbers per radar source, plus optional ADS-B
// Mode-S injection). DGScope would never see that — its single dstars
// stream merges upstream.
//
// dedupByCallsign picks one primary GUID per (callsign or discrete squawk)
// key and routes the rest to mergedFp so renderers see the most complete
// view of an aircraft. STATE fields (Owner / PendingHandoff / etc.) use
// freshness-wins to prevent oscillation; ENRICH fields use primary-if-
// has-value with sibling fallback. Without these helpers, the same plane
// would render as two ghost tracks with split data.
let _siblingsByPrimary = new Map();   // primary guid -> [sibling guids]
let _dedupPrimary = new Map();        // dedup key -> primary guid chosen LAST frame (real hysteresis)
const DEDUP_HOLD_MS = 8000;           // last frame's primary keeps the slot while it reported this recently
// Two tracks farther apart than this are never the same plane, however their keys match.
const DEDUP_MAX_NM = 1.5;

function dedupByCallsign(now) {
  const byKey = new Map();         // dedup key → { primaryGuid, fresh, siblings: [] }
  const suppressed = new Set();
  for (const t of tracks.values()) {
    if (!t.Location) continue;
    if (now - (t.lastUpdate ?? t.lastPosUpdate ?? 0) > LOST_TARGET_MS) continue;
    // Dedup by callsign; for callsign-less tracks fall back to the discrete
    // beacon code (unique to one aircraft). VFR 1200 (and 0000) are shared by
    // many aircraft, so never dedup those.
    let key = (trackToFp.get(t.Guid)?.Callsign || t.Callsign || "").toUpperCase();
    if (!key) {
      const sq = t.Squawk;
      if (sq && sq !== "1200" && sq !== "0000") key = "SQ:" + sq;
    }
    if (!key) continue;
    const fresh = t.lastPosUpdate ?? t.lastUpdate ?? 0;
    const cur = byKey.get(key);
    if (!cur) { byKey.set(key, { primaryGuid: t.Guid, fresh, siblings: [] }); continue; }
    // Tight-race stability: keep the INCUMBENT primary unless the challenger
    // is more than 3s newer. The "loser" GUID is added to siblings[] so its
    // fp/track data can fill in any fields missing on the primary (see
    // mergedFp). This replaces the previous suppress-and-discard behavior
    // that lost real data (Owner, PendingHandoff, scratchpads) whenever
    // TAIS briefly published the same callsign on a transient new trackNum.
    // Same key, but is it the same AIRCRAFT? A callsign is unique; a beacon code is not —
    // non-discrete codes (1206, 0221, …) are routinely shared by several aircraft at once. Merging
    // those suppressed a real target on the other side of the scope, and because the primary flips
    // whenever one side gets >3s fresher, the two would blink in and out. Only ever merge tracks
    // that are physically co-located, i.e. genuinely one plane seen by two sensors/track numbers.
    const incumbent = tracks.get(cur.primaryGuid);
    if (key.startsWith("SQ:") && incumbent?.Location && t.Location
        && distanceNM(incumbent.Location, t.Location) > DEDUP_MAX_NM) {
      continue;   // different aircraft sharing a code — both stay on the scope
    }
    // Hysteresis across FRAMES. byKey is rebuilt every frame, so "incumbent" used to mean only
    // "enumerated first": two track numbers for one callsign reporting a few seconds apart traded
    // the primary on every scan, and the target, its data block and history jumped between them.
    // Last frame's primary now holds the slot while it is still reporting.
    const prevGuid = _dedupPrimary.get(key);
    let takeOver;
    if (t.Guid === prevGuid) takeOver = now - fresh <= DEDUP_HOLD_MS || fresh - cur.fresh > 3000;
    else if (cur.primaryGuid === prevGuid && now - cur.fresh <= DEDUP_HOLD_MS) takeOver = false;
    else takeOver = fresh - cur.fresh > 3000;
    if (takeOver) {
      // Demote the old primary, keep its history as a sibling.
      suppressed.add(cur.primaryGuid);
      cur.siblings.push(cur.primaryGuid);
      cur.primaryGuid = t.Guid;
      cur.fresh = fresh;
    } else {
      suppressed.add(t.Guid);
      cur.siblings.push(t.Guid);
    }
  }
  // ── Departure fold-in ───────────────────────────────────────────────────────────────────
  // A departure often shows up first as a beacon-only track, then TAIS publishes the TAGGED
  // track under a NEW track number. Those key differently ("SQ:1234" vs the callsign), so
  // nothing linked them and the airport grew two tags for the ~30s it took the untagged one to
  // time out. Fold an untagged track into a co-located tagged one carrying the same code — the
  // tagged track stays primary, since it holds the fuller picture.
  const taggedPrimaries = [];
  for (const v of byKey.values()) {
    const p = tracks.get(v.primaryGuid);
    if (!p || !p.Location) continue;
    const pfp = trackToFp.get(v.primaryGuid);
    if (!((pfp?.Callsign || p.Callsign || "").trim())) continue;
    taggedPrimaries.push({ entry: v, track: p, fp: pfp });
  }
  if (taggedPrimaries.length) {
    for (const t of tracks.values()) {
      if (suppressed.has(t.Guid) || !t.Location || !t.Squawk) continue;
      if (now - (t.lastUpdate ?? t.lastPosUpdate ?? 0) > LOST_TARGET_MS) continue;
      if ((trackToFp.get(t.Guid)?.Callsign || t.Callsign || "").trim()) continue;   // already tagged
      for (const g of taggedPrimaries) {
        if (g.track.Guid === t.Guid) continue;
        const sameCode = t.Squawk === g.track.Squawk
          || (g.fp?.AssignedSquawk && t.Squawk === g.fp.AssignedSquawk);
        if (!sameCode) continue;
        if (distanceNM(g.track.Location, t.Location) > DEDUP_MAX_NM) continue;
        suppressed.add(t.Guid);
        g.entry.siblings.push(t.Guid);
        break;
      }
    }
  }

  _dedupPrimary = new Map();
  for (const [k, v] of byKey) _dedupPrimary.set(k, v.primaryGuid);
  // Build the primary->siblings map for mergedFp() lookups.
  _siblingsByPrimary = new Map();
  for (const v of byKey.values()) {
    if (v.siblings.length) _siblingsByPrimary.set(v.primaryGuid, v.siblings);
  }
  return suppressed;
}

// mergedFp(primaryGuid) — split-rule merge.
//
// STATE fields (Owner / PendingHandoff / IsHandoffInProgress / HandoffOcr):
//   Pure freshness: whichever fp has the newest _updatedAt wins, INCLUDING
//   when its value is the empty string "". Treating "" as "missing" let a
//   stale sibling re-introduce a cleared handoff — the bug behind both
//   "handoffs not clearing" and the split-second C flash.
//
// ENRICHMENT fields (callsign, type, scratchpad, route, etc.):
//   Primary if it has a value; sibling fallback if primary is null/empty.
//   Static data, no oscillation risk; the "fall back to anything that has
//   it" rule is what makes thin TAIS FPs still render with full info.
function mergedFp(primaryGuid) {
  const primary = trackToFp.get(primaryGuid);
  const siblings = _siblingsByPrimary.get(primaryGuid);
  if (!siblings || !siblings.length) return primary;
  const out = primary ? { ...primary } : {};
  const STATE = ["Owner","PendingHandoff","IsHandoffInProgress","HandoffOcr"];
  const ENRICH = [
    "Callsign","AircraftType","WakeCategory","FlightRules",
    "Origin","Destination","EntryFix","ExitFix","Route","RequestedAltitude",
    "Scratchpad1","Scratchpad2","Runway",
    "AssignedSquawk","EquipmentSuffix","LDRDirection",
  ];
  const primaryAt = primary?._updatedAt || 0;
  // Pick the single FRESHEST source per STATE field. Sibling wins only when
  // its update is strictly newer than the primary's; primary's "" wins over
  // a sibling's "C" if primary updated more recently.
  let stateWinner = primary;
  let stateWinAt = primaryAt;
  for (const sg of siblings) {
    const sib = trackToFp.get(sg);
    if (!sib) continue;
    const sibAt = sib._updatedAt || 0;
    if (sibAt > stateWinAt) { stateWinner = sib; stateWinAt = sibAt; }
  }
  if (stateWinner && stateWinner !== primary) {
    for (const k of STATE) out[k] = stateWinner[k];
  }
  // ENRICHMENT — primary already in out; fall back to siblings when missing.
  for (const sg of siblings) {
    const sib = trackToFp.get(sg);
    if (!sib) continue;
    for (const k of ENRICH) {
      if ((out[k] == null || out[k] === "") && sib[k] != null && sib[k] !== "") {
        out[k] = sib[k];
      }
    }
  }
  return out;
}

// ── Main per-track draw ─────────────────────────────────────────────────────
function drawTracks() {
  // Main per-frame aircraft draw — equivalent to DGScope's RadarWindow
  // DrawTargets + ProcessDataBlocks (cs:6184-6342). DGScope iterates
  // Aircraft, drops those past LostTargetSeconds (cs:5588 / 6187), and
  // calls RedrawTarget + GenerateDataBlock per cs:5590-5597.
  const now = scopeNow();
  const suppressed = dedupByCallsign(now);
  // ── Pre-pass: per-aircraft state sync (mirrors DGScope cs:5719-5742 +
  //    6239-6241). Both loops are inside DrawTargets; we split for clarity.
  const showAllCallsigns = !!window.showAllCallsigns;
  const QuickLookList = (window.prefSet && window.prefSet.QuickLookedTCPs) || [];
  const meTcp = ((window.ownTcp && window.ownTcp()) || "").trim().toUpperCase();
  for (const t of tracks.values()) {
    // cs:6239-6241 — sync ShowCallsignWithNoSquawk from global F1-hold flag.
    t.ShowCallsignWithNoSquawk = showAllCallsigns;
    // cs:5719-5742 — per-aircraft QuickLook / QuickLookPlus derivation
    // from PositionInd against QuickLookList ("ALL" / "ALL+" handled too).
    const fp = window.trackToFp ? window.trackToFp.get(t.Guid) : null;
    const PositionInd = (fp && fp.Owner) || t.PositionInd || "";
    // cs:6172-6173 — `if (x.PositionInd == ThisPositionIndicator) x.Owned = true`
    // Sticky Owned bool: SET when PositionInd == me, never auto-cleared (only
    // via F12 sign-on or click-to-release at cs:2775-2778 / processImplied
    // step 5). This is what keeps an outbound-handoff data block WHITE after
    // TAIS flips cps to the receiver — Owned remains true from the prior
    // frame's set, until the user clicks to acknowledge.
    if (meTcp) {
      const pi = PositionInd ? String(PositionInd).trim().toUpperCase() : "";
      const ph = fp?.PendingHandoff ? String(fp.PendingHandoff).trim().toUpperCase() : "";
      if (pi === meTcp || ph === meTcp) t._owned = true;
    }
    const associated  = !!(PositionInd && PositionInd !== "*");
    const qlall       = associated && QuickLookList.includes("ALL");
    const qlallplus   = associated && QuickLookList.includes("ALL+");
    if (QuickLookList.includes(PositionInd) || qlall) {
      t._quickLookPlus = false;
      t._quickLook     = true;
    } else if (QuickLookList.includes(PositionInd + "+") || qlallplus) {
      t._quickLook     = true;
      t._quickLookPlus = true;
    } else if (window.prefSet?.QuickLookAll && inAltFilter(t, fp)
               && now - (t.lastUpdate ?? t.lastPosUpdate ?? 0) <= LOST_TARGET_MS) {
      // Global quick-look (Ctrl+Q) — RadarWindow.cs:6085-6086 applies it only to tracks inside the
      // altitude filter that are still reporting.
      t._quickLookPlus = false;
      t._quickLook     = true;
    } else {
      t._quickLookPlus = false;
      t._quickLook     = false;
    }
  }
  // Auto-offset (F7 O): assign low-conflict leader directions before drawing the blocks.
  autoOffsetPass(suppressed);

  // ── Draw pass — cs:6184-6342 ────────────────────────────────────────────
  // Drawn in LAYERS across all tracks, not track by track: history trails, then
  // PTLs, then target symbols, then data blocks on top. Per-track order let the
  // next track's history trail (or target symbol) paint over an earlier track's
  // data block; blocks go last so their text is never covered.
  const layered = [];
  for (const t of tracks.values()) {
    if (!t.Location) continue;                       // no position fix yet
    if (suppressed.has(t.Guid)) continue;            // sibling of another GUID (port-only)
    if (t.IsOnGround) continue;                      // Radar.cs Scan skips ground
    // cs:5588 — LastMessageTime > CurrentTime - LostTargetSeconds gate (coast phase 2: the track
    // leaves the display and, if owned, goes to the Coast/Suspend list in ssa.js). TI 6191.409
    // Table 2-23: a track in a Special Condition keeps its last position symbol and data block
    // until it reports again or the condition is acknowledged (slewed). DGScope drops it.
    if (now - (t.lastUpdate ?? t.lastPosUpdate ?? 0) > LOST_TARGET_MS && !heldBySpecialCondition(t)) continue;
    // mergedFp — see PORT-ONLY block above. DGScope reads fp fields off the
    // single Aircraft instance; we merge across sibling GUIDs.
    const fp = mergedFp(t.Guid);
    if (prefSet.HideNoBeaconTargets && isNoBeaconTarget(t, fp)) continue;
    // PrefSet AltitudeFilterAssociated{Min,Max} / UnAssociated{Min,Max}
    // gate — RadarWindow.cs InFilter (called from cs:5595). DGScope's
    // InFilter also checks SelectedBeaconCodes / overrides; we apply the
    // pure altitude bracket here, the rest falls out of dataBlockMode.
    // InFilter — RadarWindow.cs:6395-6400. The bracket gates ONLY the data block (cs:5957) and
    // history returns (cs:6424); the target return and position symbol always draw. Dropping the
    // whole track here meant an altitude filter ERASED traffic instead of reducing it to an
    // untagged return — and took your own owned/quick-looked aircraft with it, which the override
    // list at cs:5958 exists precisely to prevent.
    const inFilter = inAltFilter(t, fp);
    // cs:5958 — these keep the block regardless of the bracket.
    const _me = (window.ownTcp && window.ownTcp() || "").trim().toUpperCase();
    const isFdb = dataBlockMode(t, fp) === "FDB";
    const showBlock = (inFilter || isFdb || t._owned || t._quickLook || t.ShowCallsignWithNoSquawk
      || (!!_me && (fp?.PendingHandoff || "").trim().toUpperCase() === _me))
      // cs:6657 — a block is drawn only if FDB || Associated || !PrimaryOnly. A primary
      // return has no code, no Mode C and no callsign, so F1 has nothing to show for it.
      && (isFdb || (!!fp && Object.keys(fp).length > 0) || !isPrimaryOnly(t));
    // displayPos = SweptLocation equivalent — extrapolated to "now" so the
    // target paints between feed updates. Off-screen cull (cs has no
    // equivalent — canvas is the screen, DGScope's OpenGL viewport culls).
    const posNow = displayPos(t);
    if (!posNow) continue;
    const sp = geoToScreen(posNow);
    if (sp.x < -50 || sp.x > view.W + 50 || sp.y < -50 || sp.y > view.H + 50) continue;
    // Record history every frame (not just every 1s background ticker) so turns
    // are captured at high fidelity using actual measured positions
    tickHistory(t, posNow);
    layered.push({ t, fp, posNow, showBlock, showHistory: inFilter || isFdb });  // cs:6424 — history follows the filter too
  }
  for (const d of layered) if (d.showHistory) drawHistory(d.t);
  for (const d of layered) drawPTL(d.t, d.posNow);
  for (const d of layered) drawPosition(d.t, d.posNow);
  for (const d of layered) if (d.showBlock) drawDataBlockAndLeader(d.t, d.fp, d.posNow);
  ctx.textBaseline = "top";   // the state later passes saw when a data block drew last
}

// ── Main render loop ────────────────────────────────────────────────────────
function frame() {
  clear();
  // NEXRAD sits below the video map so map lines / range rings / tracks all
  // remain legible over weather. nexrad.js is a no-op until the user
  // enables it via the MCA `WX A` / DCB BRITE WX path.
  if (window.Nexrad?.draw) window.Nexrad.draw(ctx);
  drawVideoMapLines();
  drawRangeRings();
  drawCompass();
  drawJRings();
  drawCones();
  drawRBLs();
  drawFindMarker();
  drawEmergencyMarkers();
  // Restriction areas (Shift+F12 AR, TI 6191.409 §6.6): map-like graphics under the tracks.
  if (window.StarsRestrict) { try { window.StarsRestrict.draw(ctx); } catch (e) {} }
  drawTracks();
  drawMinSep();
  // v2 profile-manager overlay (existing + in-progress CA/MSAW/ATPA volumes). No-op on /stars.
  if (window.__editorDraw) { try { window.__editorDraw(ctx); } catch (e) {} }
  updateTopbar();
  requestAnimationFrame(frame);
}

// Phase 7 retired the temp topbar; only the connection-state corner indicator remains.
function updateTopbar() {
  const el = document.getElementById("dstars-state");
  if (el)
    el.textContent = `DSTARS ${dstarsFacility()} · ${tracks.size}T/${flightPlans.size}FP · ` +
      (_replayActive ? "REPLAY" : (dstarsState.connected ? "LIVE" : (dstarsState.lastError || "off")));
}

// Background history ticker — runs even when tab is inactive so history trail
// doesn't have gaps when the page is in the background. Complements the render-
// loop ticker (drawTracks → tickHistory) to fill gaps during tab inactivity.
setInterval(() => {
  for (const t of tracks.values()) {
    const posNow = displayPos(t);
    if (posNow) tickHistory(t, posNow);
  }
}, 1000);  // Tick every second, independent of render loop

// ── Input: pan / zoom / right-click set RR center ───────────────────────────
// Mouse handlers mirror RadarWindow.cs ~lines 1300-1320 + 4636-4650 for zoom.
// Pan via middle-button drag OR right-button drag (button 2). Drag distance
// must exceed a small threshold before we treat the right-click as a pan
// vs a context-menu / STARS-command attempt.
let panning = false;
let lastPan = null;
const PAN_THRESHOLD = 3;
let downAt = null;
cv.addEventListener("mousedown", (e) => {
  if (e.button === 1) {
    // Middle-click: toggle claimed status (light blue tag)
    const hit = pickAircraft(e.clientX, e.clientY);
    if (hit) {
      if (claimedTracks.has(hit.Guid)) {
        claimedTracks.delete(hit.Guid);
      } else {
        claimedTracks.add(hit.Guid);
      }
      e.preventDefault();
      return;
    }
  }
  if (e.button === 1 || e.button === 2) {
    panning = true;
    lastPan = { x: e.clientX, y: e.clientY };
    downAt  = { x: e.clientX, y: e.clientY };
    e.preventDefault();
  }
});
cv.addEventListener("mousemove", (e) => {
  if (!panning) return;
  const dx_px = e.clientX - lastPan.x;
  const dy_px = e.clientY - lastPan.y;
  lastPan = { x: e.clientX, y: e.clientY };
  const ctr = prefSet.ScreenCenterPoint;
  const latFactor = Math.cos(ctr.Latitude * Math.PI / 180);
  ctr.Latitude  += ( dy_px * view.scale) / 60;
  ctr.Longitude -= ( dx_px * view.scale) / (60 * latFactor);
});
// A right-button click that did not drag is a right-button slew: FLT DATA + slew toggles a
// track's Secondary data block, and with nothing pending it removes one (TI 6191.409 Rev 30
// §6.13.29-30). Runs before the window handler below clears downAt.
cv.addEventListener("mouseup", (e) => {
  if (e.button !== 2 || !downAt) return;
  if (Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > PAN_THRESHOLD) return;
  const hit = pickAircraft(e.clientX, e.clientY);
  if (hit) window.previewRightClick?.(hit);
});
window.addEventListener("mouseup", () => {
  if (panning) _afterPrefChange();   // persist the new screen center once the drag ends
  panning = false; downAt = null;
});

// Mouse-position helpers used by MCA commands (F D *, F P, F S, *T).
// Updated on every mousemove over the canvas.
let _lastMouseScreen = null;
let _lastMouseGeo = null;
cv.addEventListener("mousemove", (e) => {
  _lastMouseScreen = { x: e.clientX, y: e.clientY };
  _lastMouseGeo = screenToGeo(e.clientX, e.clientY);
});
window.mouseScreen = () => _lastMouseScreen;
window.mouseGeo    = () => _lastMouseGeo;

// State container for MCA commands. Mirrors WPF RadarWindow scope-state
// fields: ATPA, TPASize, DrawATPAMonitorCones, AutoOffset, rangeBearingLines,
// minSeps, tempLine, tempMinSep, Nexrad.LevelsEnabled.
window.starsState ||= {
  ATPA: { Active: false, Volumes: [] },
  TPASize: false,
  DrawATPAMonitorCones: false,
  MSAWActive: true,       // F7 VMI/VME toggles this; gates the LA display client-side
  AutoOffset: false,
  rangeBearingLines: [],
  minSeps: [],
  tempLine: null,
  tempMinSep: null,
  Nexrad: { LevelsEnabled: [false, false, false, false, false, false] },
};
window.starsWaypoints ||= [];
window.starsAirports  ||= [];

// recenterScope(lat, lon) - move scope to lat/lon (or RECENTER home if none).
// RadarWindow.cs:2558-2577 sets HomeLocation, RangeRingLocation, ScreenRotation
// when an airport ID is supplied. With no args (Ctrl+F1), simply re-center to
// the current ScreenCenterPoint - the "ScopeCentered" mode the WPF toggles.
window.recenterScope = (lat, lon) => {
  if (lat != null && lon != null) {
    prefSet.ScreenCenterPoint = { Latitude: lat, Longitude: lon };
    prefSet.RangeRingLocation = { Latitude: lat, Longitude: lon };
  }
  prefSet.ScopeCentered = true;
};

cv.addEventListener("wheel", (e) => {
  e.preventDefault();
  // RadarWindow.cs cycles Range via DCB buttons; mouse-wheel here is a web-only
  // convenience (G7). Doubles/halves rounded to nearest integer NM.
  const step = e.deltaY < 0 ? 0.85 : 1.18;
  prefSet.Range = Math.max(1, Math.min(512, Math.round(prefSet.Range * step)));   // RANGE tops out at 512 (Rev 30)
  recomputeScale();
  _afterPrefChange();
}, { passive: false });

// Two fingers on the scope: the touch equivalent of the wheel and the right-button pan (G7).
// Spreading them lowers the range and moving them moves the scope, as on the ERAM scope: the
// place first between the fingers stays between them. Everything is measured from where the
// gesture began, so rounding to whole NM never accumulates. One finger is left for slewing.
// The SSA and preview area are see-through text over the scope, so a finger on them counts;
// the DCB and panels keep their own touches.
let pinch = null;   // { dist, range, geo } when two fingers went down
const fingerDist = (t) => Math.max(1, Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY));
const fingerMid = (t) => [(t[0].clientX + t[1].clientX) / 2, (t[0].clientY + t[1].clientY) / 2];
// Move the scope so that geo is drawn at (px, py). Latitude first: the longitude scale depends on it.
function putGeoAt(geo, px, py) {
  const ctr = prefSet.ScreenCenterPoint;
  ctr.Latitude  += geo.Latitude  - screenToGeo(px, py).Latitude;
  ctr.Longitude += geo.Longitude - screenToGeo(px, py).Longitude;
}
function endPinch() {
  if (pinch) _afterPrefChange();   // persist once per pinch, not per move
  pinch = null;
}
document.addEventListener("touchstart", (e) => {
  endPinch();   // a third finger ends it
  if (e.touches.length !== 2) return;
  if (![...e.touches].every((t) => t.target === cv || t.target.closest?.("#ssa, #mca"))) return;
  e.preventDefault();
  pinch = { dist: fingerDist(e.touches), range: prefSet.Range, geo: screenToGeo(...fingerMid(e.touches)) };
}, { passive: false });
document.addEventListener("touchmove", (e) => {
  if (!pinch) return;
  e.preventDefault();
  prefSet.Range = clamp(Math.round(pinch.range * pinch.dist / fingerDist(e.touches)), 1, 512);
  recomputeScale();
  putGeoAt(pinch.geo, ...fingerMid(e.touches));
}, { passive: false });
document.addEventListener("touchend", endPinch);
document.addEventListener("touchcancel", endPinch);

cv.addEventListener("contextmenu", (e) => {
  e.preventDefault();  // G6 suppress browser menu only - no STARS action
});

// ── Bootstrap: load facility, set HomeLocation, kick off render ─────────────
async function bootstrap() {
  document.title = `STARS ${ARTCC}/${FACILITY}`;
  resize();
  try {
    const fac = await fetch(`/api/stars/facility/${encodeURIComponent(ARTCC)}/${encodeURIComponent(FACILITY)}`).then(r => r.json());
    // A STARS facility has one or more AREAS; each area carries its own
    // visibilityCenter (display center), surveillanceRange, maps and altimeter.
    // Center on the selected area's visibilityCenter — NOT the ARTCC center.
    // Before anything subscribes: the feed may publish this facility under a different id.
    if (fac && fac.feedFacilityId) feedFacilityId = fac.feedFacilityId;
    const sc = fac && fac.starsConfiguration;
    const areas = (sc && Array.isArray(sc.areas)) ? sc.areas : [];
    starsState.tcps = sc?.tcps || [];
    starsState.areaPositions = fac?.areaPositions || [];
    // ?area= picks the area; signing on with ?tcp= alone lands on the area that position works.
    const areaSel = new URLSearchParams(location.search).get("area")
      || window.StarsMaps.areaIdForTcp(starsState.tcps, starsState.areaPositions, ownTcp());
    let area = areas[0] || null;
    if (areaSel && areas.length) {
      const m = areas.find(a => a.id === areaSel ||
        (a.name || "").toUpperCase() === areaSel.toUpperCase());
      if (m) { area = m; starsState.areaChosen = true; }
    }
    starsState.area = area;

    // Center priority: area.visibilityCenter → facility location → ARTCC center.
    let loc = null;
    if (area && area.visibilityCenter) loc = area.visibilityCenter;
    else if (fac && fac.location) loc = fac.location;
    else if (fac && Array.isArray(fac.visibilityCenters) && fac.visibilityCenters[0])
      loc = fac.visibilityCenters[0];

    if (loc) {
      prefSet.ScreenCenterPoint = { Latitude: loc.lat, Longitude: loc.lon };
      prefSet.RangeRingLocation = { Latitude: loc.lat, Longitude: loc.lon };
      starsState.facilityLocation = { Latitude: loc.lat, Longitude: loc.lon };
    } else {
      console.warn("[STARS] No area/location available; centering on 0,0.");
    }
    // Default range from the area's surveillance range (e.g. RDU = 80).
    if (area && area.surveillanceRange) prefSet.Range = area.surveillanceRange;
    else if (area && area.defaultRange) prefSet.Range = area.defaultRange;
    if (fac && fac.name) document.title = `STARS ${ARTCC}/${FACILITY} — ${fac.name}`;
    recomputeScale();

    // Phase 2: load video map catalog
    if (fac) {
      await loadVideoMapsCatalog(fac.starsConfiguration, fac.videoMaps);
      warmAllMaps();   // background prefetch so MAP toggles render instantly
    }
    // STARS v2: if a DGScope profile with video maps is loaded for this facility, use ITS maps
    // (the profile is the source of truth) — rendered through the same videoMaps[] pipeline.
    await loadProfileMaps();
    // SITE submenu ASR sites — ALWAYS EMPTY, AND THAT IS INTENDED. STARS areas carry no
    // `asrSites` key; vNAS keeps the ASR list on the ARTCC root under
    // `facility/eramConfiguration/asrSites` (ZMA: VRB, FLL, MYN, QYY, RSW, ZQA), which is ERAM
    // adaptation rather than a TRACON's sensor list. This scope always runs fused/multi-sensor,
    // so the menu correctly offers only MULTI (disabled) + FUSED, and FUSED is active by default.
    // Filling this from the ARTCC's ERAM list would offer single-site selections for radars that
    // may be nowhere near the TRACON, backing a mode nothing here implements. Don't.
    starsState.asrSites = fac?.starsConfiguration?.areas?.flatMap(a => a.asrSites || []) || [];

    // Optional vNAS profile from URL ?profile=NAME (web-only artifact).
    const profileName = (new URLSearchParams(location.search)).get("profile");
    if (profileName) await applyProfile(profileName);

    // DGScope XML profile — the same file the WPF Profile Manager writes.
    // Auto-load `<ARTCC>/<FACILITY>_TRACON.xml` from the server's
    // stars-profiles/ root, then any `?dgprofile=NAME` override. This applies
    // top-level COLORS, ScreenRotation, NEXRAD ColorTable, and
    // CurrentPrefSet/Brightness so the scope matches the user's WPF setup.
    if (window.StarsProfile) {
      const dgOverride = (new URLSearchParams(location.search)).get("dgprofile");
      const name = dgOverride || `${FACILITY}_TRACON`;
      await window.StarsProfile.load(ARTCC, name);
    }
  } catch (e) {
    console.error("[STARS] Failed to load facility:", e);
  }

  // Restore the user's DCB-driven preference overrides AFTER profile load
  // (so the user's customizations win over a fresh profile reload) but
  // BEFORE applyUrlState (URL params still get the final word for things
  // like deep-link ?r=20).
  loadPrefsFromLocalStorage();
  restoreFacilityState();   // maps / center / range-ring location you left this facility with
  applyUrlState();
  recomputeScale();  // Recalculate canvas scale after Range is loaded/applied
  loadDCBVisibilityFromSession();  // Load DCB visibility for this session (defaults to true)

  // Phase 4: mount the Display Control Bar.
  mountDcb();
  // Phase 5: mount MCA / preview area.
  if (window.mountPreview) window.mountPreview();
  // Phase 7: mount SSA / status area.
  if (window.mountSsa) window.mountSsa();
  // Phase 3a: data connection. Live DSTARS stream, or recorded TAIS replay (an incident's slice, or
  // this facility's rolling recording via ?replay=1).
  if (INCIDENT_ID || REPLAY_MODE) startTaisReplay();
  else startDstars();

  // NEXRAD overlay (off by default — user enables via MCA `WX A` / DCB).
  // Run after the screen-center is known so the nearest-station lookup
  // resolves to the right radar.
  if (window.Nexrad?.init) window.Nexrad.init();

  // G1 workaround: wait for the STARS font (FixedDemiBold) before the first
  // paint so a cold load never renders the scope in fallback monospace.
  try {
    if (document.fonts) {
      await Promise.all([
        document.fonts.load(`${prefSet.CharSize.DataBlock}px FixedDemiBold`),
        document.fonts.load(`${prefSet.CharSize.Position}px FixedDemiBold`),
        document.fonts.load(`${prefSet.CharSize.Lists}px FixedDemiBold`),
      ]);
      await document.fonts.ready;
    }
  } catch { /* fall through — render anyway */ }

  requestAnimationFrame(frame);
}

// Phase 4: DCB state container exposed to dcb.js.
//
// THIS IS THE SAME OBJECT AS window.starsState, deliberately. It did not used to be, and
// that cost us the WX buttons.
//
// There were two objects both named `starsState`: the MCA container assigned to
// `window.starsState` a few hundred lines up, and this DCB container declared as a
// module-scope `const`. A `const` in a classic script is not a property of `window`, so
// which one you got depended entirely on how you spelled the read — unqualified
// `starsState.foo` resolved to this one (the const shadows the global), while
// `window.starsState?.foo` resolved to the other. Both spellings are used throughout this
// file and across dcb.js / nexrad.js / preview.js.
//
// So `wxLevels` lived here, the WX buttons wrote here, and nexrad.js read
// `window.starsState?.wxLevels` — which was `undefined` forever. Its draw() then took the
// documented fallback, `prefSet.Nexrad.enabled ? prefSet.Nexrad.levels : 0`, and
// `levels` defaulted to 0x3F. Net effect: every intensity level painted as soon as NEXRAD
// came on, and pressing a WX button changed the button's highlight and nothing else. Both
// halves of the bug report, from one missing `window.`.
//
// Object.assign returns its target, so this const and the global are one object from here
// on and the two spellings can no longer disagree — about wxLevels or about TPASize,
// MSAWActive, AutoOffset, rangeBearingLines, minSeps or tempLine, every one of which is
// read through `window.` somewhere and written unqualified somewhere else.
const starsState = Object.assign(window.starsState, {
  prefSet,
  videoMaps,
  asrSites: [],
  wxLevels: [false, false, false, false, false, false],
  dcbMapAt,
  dcbSubmenuMapAt,
  mapGroups: [],
  tcps: [],                         // vNAS TCPs, and every position that works one of our areas
  areaPositions: [],
  areaChosen: false,                // the area came from ?area= or ?tcp=, not the first one listed
  activeMapGroupIsDefault: false,   // true = no group matches the signed-on position or the area
  activeMapGroup: null,
});

// `let dcb` is NOT a window property (same trap as starsState above), and
// preview.js / profile.js reach it as `window.dcb` — guarded, so for every build
// since those guards were written `window.dcb` was undefined and they silently
// did nothing: the preview area's open-maps and open-brite actions never opened
// those DCB popouts, and the DCB never re-rendered after a pref change. Assigning
// through window here makes the two spellings one object.
let dcb;
function mountDcb() {
  const root = document.getElementById("dcb");
  if (!root) return;
  dcb = window.dcb = new DCB(root, starsState);
  // Debug: ?menu=MAPS|BRITE|AUX|SITE pre-opens submenu so headless tests can
  // screenshot each one without scripted clicks.
  const qMenu = new URLSearchParams(location.search).get("menu");
  if (qMenu && qMenu.toUpperCase() === "AUX") dcb.active = "AUX";
  else if (qMenu && ["MAPS","BRITE","SITE","CHARSIZE"].includes(qMenu.toUpperCase()))
    dcb.popout = dcb.popoutAnchorId = qMenu.toUpperCase();
  dcb.on("numAdjust", (id, dir) => handleNumAdjust(id, dir));
  dcb.on("rangeAdjust", (id, dir) => handleNumAdjust(id, dir));
  dcb.on("briteAdjust", (which, d) => handleBriteAdjust(which, d));
  // CLEAR during an adjustment put the old value back (dcb.js escape): redo what an adjust does.
  dcb.on("adjustRestored", (kind) => { if (kind === "range") recomputeScale(); _afterPrefChange(); });
  dcb.on("cszAdjust", (which, d) => handleCszAdjust(which, d));
  dcb.on("mapToggle", (idx) => handleMapToggle(idx));
  dcb.on("placeMode", (btnId) => {
    // Enter place mode - map click will handle the actual placement
    // Button stays selected until exitPlaceMode() is called
  });
  // WX1-WX6: per RadarWindow.cs:3886-3896, each click toggles that
  // intensity layer (Nexrad.LevelsEnabled[i] flip). Buttons live on the
  // main DCB itself (cs:3568-3573), not in a submenu. We mirror that —
  // wxLevels[] drives the button's active state; Nexrad.draw() reads it
  // via prefSet.Nexrad.levels.
  dcb.on("wxToggle", (n) => handleWxToggle(n));
  dcb.on("click", ({ id }) => handleDcbClick(id));
  dcb.render();
  // Re-render DCB with debouncing (ERAM pattern: natural interval + force-immediate on state changes).
  // Instead of rendering every 1000ms regardless, check elapsed time and only render if needed.
  let dcbLastRenderTime = Date.now();
  const DCB_RENDER_INTERVAL = 1000;
  setInterval(() => {
    const now = Date.now();
    if (now - dcbLastRenderTime >= DCB_RENDER_INTERVAL) {
      dcb.render();
      dcbLastRenderTime = now;
    }
  }, 100);  // Check frequently, but only render if interval elapsed
  // Export function so DCB click handlers can force immediate render
  window.forceDcbRender = () => { dcbLastRenderTime = 0; };
}

// DcbWxButtonClick (RadarWindow.cs:3886-3896) — toggles Nexrad.LevelsEnabled[i].
// Click any WX# button to flip that layer; turning on a layer when the
// overlay is off also turns the master enable on (so users don't have to
// chase a separate switch). Also kicks off the radar-image fetch on the
// first toggle — init() may have been delayed waiting for ScreenCenterPoint.
function handleWxToggle(n) {
  const idx = n - 1;
  if (idx < 0 || idx > 5) return;
  starsState.wxLevels[idx] = !starsState.wxLevels[idx];
  // Nexrad.enable(true) ensures prefSet.Nexrad exists (it loads BEFORE
  // scope.js, so its module-time init may have skipped that block) AND
  // kicks off station pick + image fetch on first call.
  if (starsState.wxLevels.some(Boolean) && window.Nexrad) {
    window.Nexrad.enable(true);                  // master on + lazy init
  }
  if (prefSet.Nexrad) {
    if (starsState.wxLevels[idx]) prefSet.Nexrad.levels |= (1 << idx);
    else                          prefSet.Nexrad.levels &= ~(1 << idx);
  }
  if (dcb) dcb.render();
  _afterPrefChange();
}

// Keyboard WX command (preview.js cmdWeather, TI 6191.409 §4.6): set every level at once, through
// handleWxToggle so the DCB buttons, prefSet.Nexrad and the overlay's lazy start stay in one place.
window.setWxLevels = (levels) => {
  for (let i = 0; i < 6; i++) if (!!levels[i] !== !!starsState.wxLevels[i]) handleWxToggle(i + 1);
};
window.afterPrefChange = () => _afterPrefChange();   // preview.js .center / .rings persist through this
// MULTI FUNC K (TI 6191.409 §4.1.10): redraw this display with its default display characteristics.
// The defaults are this scope's cold-start values; the screen center, range ring location and maps
// stay as the facility's vNAS adaptation set them at load.
window.starsResetDefaults = () => {
  const keep = new Set(["ScreenCenterPoint", "RangeRingLocation", "DisplayedMaps"]);
  for (const k of Object.keys(PREFSET_DEFAULTS)) {
    if (keep.has(k)) continue;
    prefSet[k] = JSON.parse(JSON.stringify(PREFSET_DEFAULTS[k]));
  }
  recomputeScale();
  if (dcb) dcb.render();
  _afterPrefChange();
};
function _afterPrefChange() {
  if (window.pushUrlState) window.pushUrlState();
  savePrefsToLocalStorage();
}

// ── PORT-ONLY: DCB pref persistence ───────────────────────────────────────
// DGScope has no equivalent: WPF Settings.SaveCurrent() writes the prefSet
// to a .stars settings file on disk on Exit (cs Run/window.Closed handler).
// In a browser tab there's no on-disk write path AND no reliable Exit
// callback (closing a tab can run a quick beforeunload but not always
// reliable), so we save eagerly to localStorage from _afterPrefChange.
// loadPrefsFromLocalStorage runs in bootstrap AFTER profile.js so the
// user's customizations beat a re-applied profile; URL params still apply
// last for deep-link semantics. Excludes transient SSA / per-track state
// (which DGScope also doesn't persist beyond the session).
const STARS_PREFS_KEY = "stars.prefs.v1";
// ── Per-facility view state (maps, screen center, range-ring location) ─────
// Like the ERAM scope, the STARS view you left is restored when you come back: which video
// maps were on, where the scope was centered, and where the range rings sit. These are
// facility-specific (map ids and coordinates mean nothing at another TRACON), so they are
// keyed by ARTCC/FACILITY rather than stored in the global stars.prefs snapshot.
// URL params still win (?maps= is applied at map load and is never overridden here), and an
// incident replay never reads or writes this — reviewing an archive must not move your live view.
const STARS_FACILITY_KEY = "stars.facility.v1";
// An area picked by ?area= or ?tcp= has its own entry: each area has its own center and maps, and
// one entry per facility reopened Mount Vernon on Chesapeake's.
function facilityStateKey() {
  return `${ARTCC}/${FACILITY}`.toUpperCase() + (starsState.areaChosen ? `/${starsState.area.id}` : "");
}
function validGeo(g) {
  return g && Number.isFinite(g.Latitude) && Number.isFinite(g.Longitude)
    && !(g.Latitude === 0 && g.Longitude === 0);
}
function saveFacilityState() {
  if (INCIDENT_ID) return;
  try {
    const all = JSON.parse(localStorage.getItem(STARS_FACILITY_KEY) || "{}");
    all[facilityStateKey()] = {
      maps: videoMaps.filter(m => m.visible && m.starsId != null).map(m => m.starsId),
      center: validGeo(prefSet.ScreenCenterPoint) ? { ...prefSet.ScreenCenterPoint } : undefined,
      rrLoc: validGeo(prefSet.RangeRingLocation) ? { ...prefSet.RangeRingLocation } : undefined,
      rrCentered: prefSet.RangeRingsCentered,
    };
    localStorage.setItem(STARS_FACILITY_KEY, JSON.stringify(all));
  } catch (e) { /* quota or storage disabled — skip */ }
}
function restoreFacilityState() {
  if (INCIDENT_ID) return;
  try {
    const e = (JSON.parse(localStorage.getItem(STARS_FACILITY_KEY) || "{}"))[facilityStateKey()];
    if (!e) return;
    if (Array.isArray(e.maps) && _urlMapIds == null && videoMaps.length) {
      for (const m of videoMaps) m.visible = m.starsId != null && e.maps.includes(m.starsId);
      for (const m of videoMaps) if (m.visible && m.lines === null) ensureMapLoaded(m);
      prefSet.DisplayedMaps = videoMaps.filter(m => m.visible && m.starsId != null).map(m => m.starsId);
    }
    if (validGeo(e.center)) prefSet.ScreenCenterPoint = { ...e.center };
    if (validGeo(e.rrLoc))  prefSet.RangeRingLocation = { ...e.rrLoc };
    if (typeof e.rrCentered === "boolean") prefSet.RangeRingsCentered = e.rrCentered;
  } catch (err) { /* corrupt entry — ignore */ }
}

function savePrefsToLocalStorage() {
  saveFacilityState();
  try {
    const snap = {
      Range: prefSet.Range,
      RangeRingSpacing: prefSet.RangeRingSpacing,
      LeaderLength: prefSet.LeaderLength,
      HistoryNum: prefSet.HistoryNum,
      HistoryRate: prefSet.HistoryRate,
      PTLLength: prefSet.PTLLength,
      PTLOwn: prefSet.PTLOwn,
      PTLAll: prefSet.PTLAll,
      PdbGroundSpeed: prefSet.PdbGroundSpeed,
      DCBLocation: prefSet.DCBLocation,
      OwnedDataBlockPosition: prefSet.OwnedDataBlockPosition,
      UnownedDataBlockPosition: prefSet.UnownedDataBlockPosition,
      UnassociatedDataBlockPosition: prefSet.UnassociatedDataBlockPosition,
      AltitudeFilterAssociatedMin: prefSet.AltitudeFilterAssociatedMin,
      AltitudeFilterAssociatedMax: prefSet.AltitudeFilterAssociatedMax,
      AltitudeFilterUnAssociatedMin: prefSet.AltitudeFilterUnAssociatedMin,
      AltitudeFilterUnAssociatedMax: prefSet.AltitudeFilterUnAssociatedMax,
      LdbBeaconCodesInhibited: prefSet.LdbBeaconCodesInhibited,
      AdsbIndicatorsInhibited: prefSet.AdsbIndicatorsInhibited,
      Brightness: { ...prefSet.Brightness },
      CharSize: { ...prefSet.CharSize },
      // NOT persisted: ScreenCenterPoint, RangeRingLocation — these are
      // FACILITY-specific (each TRACON/RAPCON has its own visibilityCenter
      // from the vNAS API per area). Saving them globally meant opening
      // ILM after RDU centered the scope on RDU.
      InvertKeyboard: prefSet.InvertKeyboard,
      Nexrad: prefSet.Nexrad ? { ...prefSet.Nexrad } : undefined,
      wxLevels: starsState && starsState.wxLevels ? [...starsState.wxLevels] : undefined,
    };
    localStorage.setItem(STARS_PREFS_KEY, JSON.stringify(snap));
  } catch (e) { /* quota or disabled — silently skip */ }
}
function loadPrefsFromLocalStorage() {
  try {
    const raw = localStorage.getItem(STARS_PREFS_KEY);
    if (!raw) return;
    const snap = JSON.parse(raw);
    // Ignore facility-specific fields that an older save (pre-stale-data
    // cleanup) might still have — these come from the per-area
    // visibilityCenter at facility load and should never be cross-facility
    // sticky.
    // Also ignore DCBVisible — it's session-only, not persisted across page reloads.
    const ignore = new Set(["ScreenCenterPoint", "RangeRingLocation", "wxLevels", "DCBVisible"]);
    // Shallow-merge scalars; deep-merge sub-objects so a new default field
    // added later isn't wiped by the saved snapshot.
    for (const k of Object.keys(snap)) {
      if (ignore.has(k)) continue;
      if (snap[k] == null) continue;
      if (typeof snap[k] === "object" && !Array.isArray(snap[k])) {
        prefSet[k] = { ...prefSet[k], ...snap[k] };
      } else {
        prefSet[k] = snap[k];
      }
    }
    // Restore wxLevels (stored separately in starsState, not prefSet)
    if (snap.wxLevels && Array.isArray(snap.wxLevels)) {
      starsState.wxLevels = snap.wxLevels;
    }
  } catch (e) { /* corrupt JSON — silently skip */ }
}

// DCBVisible session storage — preserved only for the current session/tab, resets on page reload
function saveDCBVisibilityToSession() {
  try {
    sessionStorage.setItem("stars.dcb-visible", String(prefSet.DCBVisible));
  } catch (e) { /* quota or disabled — silently skip */ }
}
function loadDCBVisibilityFromSession() {
  try {
    const raw = sessionStorage.getItem("stars.dcb-visible");
    if (raw === "false") prefSet.DCBVisible = false;
    // Otherwise stay at default (true), or true if raw is null/true
  } catch (e) { /* quota or disabled — silently skip */ }
}

function handleNumAdjust(id, dir) {
  switch (id) {
    case "RANGE":
      // RadarWindow.cs:4224-4246 dcbRangeButton — ±1 step, clamp 6..512.
      prefSet.Range = clamp(prefSet.Range + dir, 6, 512);
      recomputeScale();
      break;
    case "RR_NUM":
      // RadarWindow.cs:4670-4694 — cycle 2 → 5 → 10 → 20 (and reverse).
      switch (prefSet.RangeRingSpacing) {
        case 2:  if (dir > 0) prefSet.RangeRingSpacing = 5;  break;
        case 5:  prefSet.RangeRingSpacing = dir > 0 ? 10 : 2; break;
        case 10: prefSet.RangeRingSpacing = dir > 0 ? 20 : 5; break;
        case 20: if (dir < 0) prefSet.RangeRingSpacing = 10;  break;
        default: prefSet.RangeRingSpacing = 2;
      }
      break;
    case "LDR_LEN":
      // RadarWindow.cs:4178-4199 dcbLdrLenButton — ±1 step, clamp 0..8.
      prefSet.LeaderLength = clamp(prefSet.LeaderLength + dir, 0, 7);   // eight lengths, 0-7 (409 §4.14.3)
      break;
    case "LDR_DIR": {
      // RadarWindow.cs:3694-3722 (DcbLdrDirButton_Down) + 3725-3753 (_Up).
      // Down cycles counterclockwise: N→NW→W→SW→S→SE→E→NE→N (cs:3699-3721).
      // Our prefSet stores LeaderDirection as the keypad enum 1-9; the cycle
      // order here is N,NW,W,SW,S,SE,E,NE matching cs:3694-3722 explicitly.
      const ccw = [2, 1, 4, 7, 8, 9, 6, 3];   // N → NW → W → SW → S → SE → E → NE
      const cur = ccw.indexOf(prefSet.OwnedDataBlockPosition);
      const next = (cur < 0)
        ? ccw[0]
        : ccw[(cur + (dir > 0 ? ccw.length - 1 : 1)) % ccw.length];
      prefSet.OwnedDataBlockPosition = next;
      break;
    }
    case "HIST_NUM":
      // RadarWindow.cs:4133-4153 dcbHistoryNumButton — ±1 step, clamp 0..10.
      prefSet.HistoryNum = clamp(prefSet.HistoryNum + dir, 0, 10);
      break;
    case "HIST_RATE":
      // RadarWindow.cs:4155-4177 dcbHistoryRateButton — ±0.5 step, clamp 0..4.5.
      prefSet.HistoryRate = clamp(prefSet.HistoryRate + dir * 0.5, 0, 4.5);
      break;
    case "PTL_LEN":
      // RadarWindow.cs:4201-4223 dcbPtlLengthButton — ±0.5 step, clamp 0..5.
      prefSet.PTLLength = clamp(prefSet.PTLLength + dir * 0.5, 0, 5);
      break;
    case "PTL_OWN":
      // RadarWindow.cs:3848-3853 — toggling PTL OWN clears PTL ALL (mutually
      // exclusive — only one mode can be on at a time).
      prefSet.PTLOwn = !prefSet.PTLOwn;
      if (prefSet.PTLOwn) prefSet.PTLAll = false;
      break;
    case "PTL_ALL":
      // RadarWindow.cs:3854-3857 — toggling PTL ALL clears PTL OWN.
      prefSet.PTLAll = !prefSet.PTLAll;
      if (prefSet.PTLAll) prefSet.PTLOwn = false;
      break;
    case "PDB_SPD":
      prefSet.PdbGroundSpeed = !prefSet.PdbGroundSpeed;
      break;
    case "NO_BCN":
      prefSet.HideNoBeaconTargets = !prefSet.HideNoBeaconTargets;
      break;
    case "RR_CNTR":
      prefSet.RangeRingsCentered = !prefSet.RangeRingsCentered;
      if (prefSet.RangeRingsCentered) prefSet.RangeRingLocation = { ...prefSet.ScreenCenterPoint };
      break;
  }
  dcb.render();
  _afterPrefChange();
}

function handleCszAdjust(which, d) {
  const c = prefSet.CharSize;
  if (c[which] != null) c[which] = clamp(c[which] + d, 6, 32);
  if (dcb) dcb.render();
  _afterPrefChange();
}

function handleBriteAdjust(which, d) {
  const b = prefSet.Brightness;
  // Per-button [field, min] tuples — RadarWindow.cs:4247-4659 (each
  // `else if (button == briteXXXbutton)` block has its own min; all share
  // step=5, max=100). DCB / LST default min 25 (cs:4256, 4376); MPA / MPB
  // / WX / WXC use min 5 (cs:4304, 4328, 4616, 4640); the rest 0.
  const map = {
    DCB: ["DCB",               25],
    BKC: ["Background",         0],
    MPA: ["MapA",               5],
    MPB: ["MapB",               5],
    FDB: ["FullDataBlocks",     0],
    LST: ["Lists",             25],
    POS: ["PositionSymbols",    0],
    LDB: ["LimitedDataBlocks",  0],
    OTH: ["OtherFDBs",          0],
    TLS: ["Tools",              0],
    RR:  ["RangeRings",         0],
    CMP: ["Compass",            0],
    BCN: ["BeaconTargets",      0],
    PRI: ["PrimaryTargets",     0],
    HST: ["History",            0],
    WX:  ["Weather",            5],
    WXC: ["WeatherContrast",    5],
  };
  const entry = map[which]; if (!entry) return;
  const [k, min] = entry;
  const cur = b[k] ?? 100;
  b[k] = clamp(cur + d, min, 100);
  // Legacy aliases — see prefSet.Brightness declaration. Renderers that
  // haven't been split yet read the alias; mirror last-write-wins.
  if (k === "FullDataBlocks")  b.DataBlock = b[k];
  if (k === "PositionSymbols") b.Position  = b[k];
  if (k === "MapA")            b.VideoMapA = b[k];
  if (k === "MapB")            b.VideoMapB = b[k];
  dcb.render();
  _afterPrefChange();
}

function handleMapToggle(starsId) {
  // DCB MAP buttons (inline + MAPS submenu) emit the STARS map number.
  // Mirrors DGScope DcbMapButtonClick (RadarWindow.cs:3903-3915): look up
  // the bound map and flip its Visible flag.
  const m = videoMaps.find(x => x.starsId === starsId);
  if (!m) return;
  m.visible = !m.visible;
  if (m.visible && m.lines === null) ensureMapLoaded(m);
  if (window.pushUrlState) window.pushUrlState();
  _afterPrefChange();
}

// ── Ctrl+Shift+F2 video map selector ─────────────────────────────────────────────
// DGScope VideoMapSelector.cs: a checked list of EVERY loaded map, sorted by number, each check
// flipping VideoMap.Visible. DGScope has it on Ctrl+F2, which here is CRC's MAPS key. The DCB only reaches maps bound
// to a button slot, so this is the way to show the rest. Web port: a floating panel with a filter
// box (facilities carry 100+ maps) and CLEAR ALL.
let _mapSel = null;
function mapSelLabel(m) {
  return (m.starsId != null ? m.starsId + ": " : "") + (m.name || m.shortName || m.id);
}
function renderMapSelector() {
  if (!_mapSel) return;
  const q = _mapSel.querySelector("input").value.trim().toUpperCase();
  const list = [...videoMaps]
    .sort((a, b) => (a.starsId ?? 1e9) - (b.starsId ?? 1e9) || String(a.name).localeCompare(String(b.name)))
    .filter(m => !q || mapSelLabel(m).toUpperCase().includes(q) || String(m.shortName).toUpperCase().includes(q));
  const box = _mapSel.querySelector(".msel-list");
  box.innerHTML = "";
  for (const m of list) {
    const row = document.createElement("label");
    row.className = "msel-row" + (m.visible ? " on" : "");
    const cb = document.createElement("input");
    cb.type = "checkbox"; cb.checked = !!m.visible;
    cb.addEventListener("change", () => {
      m.visible = cb.checked;
      if (m.visible && m.lines === null) ensureMapLoaded(m);
      row.classList.toggle("on", m.visible);
      prefSet.DisplayedMaps = videoMaps.filter(x => x.visible && x.starsId != null).map(x => x.starsId);
      updateMapSelCount();
      dcb.render();
      _afterPrefChange();
    });
    const txt = document.createElement("span");
    txt.textContent = mapSelLabel(m);
    if (m.shortName && m.shortName !== m.name) txt.title = m.shortName;
    row.append(cb, txt);
    box.append(row);
  }
  if (!list.length) box.innerHTML = `<div class="msel-empty">${videoMaps.length ? "NO MATCH" : "NO MAPS LOADED"}</div>`;
  updateMapSelCount();
}
function updateMapSelCount() {
  const el = _mapSel && _mapSel.querySelector(".msel-count");
  if (el) el.textContent = `${videoMaps.filter(m => m.visible).length}/${videoMaps.length} ON`;
}
function closeMapSelector() {
  if (_mapSel) { _mapSel.remove(); _mapSel = null; }
}
function toggleMapSelector() {
  if (_mapSel) { closeMapSelector(); return; }
  _mapSel = document.createElement("div");
  _mapSel.id = "map-selector";
  _mapSel.innerHTML = `<div class="msel-head"><span>VIDEO MAPS</span><span class="msel-count"></span>
      <button type="button" class="msel-x" title="Close (Ctrl+Shift+F2 / Esc)">X</button></div>
    <div class="msel-tools"><input type="text" placeholder="FILTER" spellcheck="false" autocomplete="off">
      <button type="button" class="msel-clear">CLEAR ALL</button></div>
    <div class="msel-list"></div>`;
  document.body.append(_mapSel);
  const input = _mapSel.querySelector("input");
  input.addEventListener("input", renderMapSelector);
  // Keys typed here must not reach the preview area; Ctrl+Shift+F2 / Esc still close.
  _mapSel.addEventListener("keydown", (e) => {
    if (e.key === "Escape" || (e.key === "F2" && e.ctrlKey)) { e.preventDefault(); closeMapSelector(); }
    e.stopPropagation();
  });
  _mapSel.querySelector(".msel-x").addEventListener("click", closeMapSelector);
  _mapSel.querySelector(".msel-clear").addEventListener("click", () => {
    handleDcbClick("MAPS_CLEAR"); dcb.render(); renderMapSelector();
  });
  // Drag by the title bar.
  const head = _mapSel.querySelector(".msel-head");
  head.addEventListener("pointerdown", (e) => {
    if (e.target.closest("button")) return;
    const r = _mapSel.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
    const move = (ev) => {
      _mapSel.style.left = Math.max(0, Math.min(innerWidth - 60, ev.clientX - dx)) + "px";
      _mapSel.style.top  = Math.max(0, Math.min(innerHeight - 30, ev.clientY - dy)) + "px";
      _mapSel.style.right = "auto";
    };
    const up = () => { removeEventListener("pointermove", move); removeEventListener("pointerup", up); };
    addEventListener("pointermove", move); addEventListener("pointerup", up);
  });
  renderMapSelector();
  input.focus();
}
window.toggleMapSelector = toggleMapSelector;

function handleDcbClick(id) {
  switch (id) {
    case "MAPS_CLEAR":
      videoMaps.forEach(m => m.visible = false);
      if (window.pushUrlState) window.pushUrlState();
      _afterPrefChange();
      break;
    case "MAPS_GEO":     window.StarsMaps.toggleList("GEO"); break;
    case "MAPS_CURRENT": window.StarsMaps.toggleList("CURRENT"); break;
    case "DCB_TOP":    prefSet.DCBLocation = "Top"; break;
    case "DCB_LEFT":   prefSet.DCBLocation = "Left"; break;
    case "DCB_RIGHT":  prefSet.DCBLocation = "Right"; break;
    case "DCB_BOTTOM": prefSet.DCBLocation = "Bottom"; break;
    case "PLACE_CNTR":
      // RadarWindow.cs PLACE CNTR: next map click sets ScreenCenterPoint. The
      // armed state is dcb.placeMode itself (read in the canvas click handler),
      // so un-clicking the button or pressing Esc really disarms it.
      break;
    case "OFF_CNTR":
      // Toggle off-center: restore screen center to facility location.
      // `{ ...x }` is an object literal and therefore ALWAYS truthy, so the `||` fallback
      // this used to carry could never run: with no facilityLocation it spread undefined
      // into {} and set the screen center to an object with no lat/lon, centering the
      // scope on NaN instead of leaving it where it was.
      if (starsState.facilityLocation)
        prefSet.ScreenCenterPoint = { ...starsState.facilityLocation };
      _afterPrefChange();
      break;
    case "PLACE_RR":
      break;
  }
  if (dcb) dcb.render();
}

// PLACE CNTR / PLACE RR: next click on map sets the corresponding location.
// Aircraft hit detection: find the closest track within 12 px and pass to MCA.
// Middle-click (button 1) toggles claimed status (light blue tag).
// The armed place action is read from the DCB's own placeMode rather than kept in
// a second variable here: the copy was set on every PLACE click, including the
// click that cancels, so a button showing "off" still moved the scope on the
// next click — and nothing but that click could ever disarm it.
cv.addEventListener("click", (e) => {
  const pendingMapAction = dcb?.placeMode || null;
  if (pendingMapAction) {
    const g = screenToGeo(e.clientX, e.clientY);
    if (pendingMapAction === "PLACE_CNTR") prefSet.ScreenCenterPoint = g;
    else if (pendingMapAction === "PLACE_RR") {
      prefSet.RangeRingLocation = g;
      prefSet.RangeRingsCentered = false;
    }
    dcb.exitPlaceMode();
    _afterPrefChange();   // PLACE CNTR / PLACE RR moved the view — remember it
    return;
  }
  // Aircraft hit-test
  const hit = pickAircraft(e.clientX, e.clientY);
  if (e.button === 1) {
    // Middle-click: toggle claimed status
    if (hit) {
      if (claimedTracks.has(hit.Guid)) {
        claimedTracks.delete(hit.Guid);
      } else {
        claimedTracks.add(hit.Guid);
      }
    }
  } else if (hit && window.previewSetClickedPlane) {
    window.previewSetClickedPlane(hit);
  } else if (!hit && window.previewMapClick) {
    // Slew of an empty location: *T from a point, second end of an open *T,
    // F P / F S placement. A no-op when the preview area is empty.
    window.previewMapClick(screenToGeo(e.clientX, e.clientY));
  }
});
function pickAircraft(px, py) {
  let best = null, bestD = Infinity;
  for (const t of tracks.values()) {
    if (!t.Location) continue;
    // A hidden no-beacon target must not take a click meant for a visible one.
    if (prefSet.HideNoBeaconTargets && isNoBeaconTarget(t, mergedFp(t.Guid))) continue;
    const p = geoToScreen(displayPos(t));
    const d = Math.hypot(p.x - px, p.y - py);
    if (d < bestD && d < 12) { best = t; bestD = d; }
  }
  return best;
}

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

// Expose DCB / state for in-page debugging and headless test scripts.
window.handleNumAdjust  = handleNumAdjust;
window.handleBriteAdjust = handleBriteAdjust;
window.handleMapToggle  = handleMapToggle;
window.handleDcbClick   = handleDcbClick;
window.prefSet          = prefSet;
window.tracks           = tracks;
window.claimedTracks    = claimedTracks;
window.flightPlans      = flightPlans;
window.trackToFp        = trackToFp;
window.videoMaps        = videoMaps;
// ssa.js reads the SSA altimeter stations (area ssaAirports / profile AltimeterStations) from here.
// NOT window.starsState — that is a separate object (ATPA, min seps, …) created above.
window.starsScopeState  = starsState;
// Live, because activeMapIds is reassigned (not mutated) whenever the binding changes.
Object.defineProperty(window, "mapButtonAssignments", { get: () => activeMapIds });
window.ClockPhase       = ClockPhase;
// Exposed for the NEXRAD overlay (nexrad.js) which needs to project image
// corners from radar-centered lat/lon into the current scope view.
window.geoToScreen      = geoToScreen;
// Exposed so mca.js's KeyCode.WX path can route through the same DCB
// toggle the WX1-6 buttons use (RadarWindow.cs:3886).
window.handleWxToggle   = handleWxToggle;

// ── PORT-ONLY: URL state persistence ────────────────────────────────────
// DGScope has no equivalent (WPF takes its config from the .stars file +
// command-line args). In a browser we want deep links to work
// (bookmark / share a particular scope) AND want a reload to preserve
// the most-recently-set range / brightness etc. Format keeps params
// short:
//   ?p=PROFILE   profile name (already supported on load)
//   ?r=50        range
//   ?rr=5        range ring spacing
//   ?ll=2        leader length
//   ?ptl=1.0     ptl length
//   ?tcp=ABC     signed-on TCP
//   ?dstars=PCT  override dstars facility (already supported)
//   ?menu=MAIN   debug submenu (already supported)
//   ?b=DCB50,RR20,MPA75   brightness overrides (cat:val list, no spaces)
let _urlMapIds = null;   // map starsIds requested via ?maps=, applied once maps load
function applyUrlState() {
  const q = new URLSearchParams(location.search);
  const n = (k) => { const v = q.get(k); return v != null ? +v : null; };
  if (n("r")  != null) prefSet.Range = n("r");
  if (n("rr") != null) prefSet.RangeRingSpacing = n("rr");
  if (n("ll") != null) prefSet.LeaderLength = Math.max(0, Math.min(7, n("ll")));
  if (n("ptl") != null) prefSet.PTLLength = n("ptl");
  prefSet.HideNoBeaconTargets = q.get("nobcn") === "1";
  const maps = q.get("maps");
  if (maps != null) _urlMapIds = maps === "" ? [] : maps.split(",").map(Number).filter(Number.isFinite);
  const b = q.get("b");
  if (b) {
    for (const part of b.split(",")) {
      const m = part.match(/^([A-Za-z]+)(\d+)$/);
      if (!m) continue;
      const cat = catKeyForUrl(m[1].toUpperCase());
      if (cat) prefSet.Brightness[cat] = clamp(+m[2], 0, 100);
    }
  }
}
function catKeyForUrl(short) {
  // Compact key → full Brightness category name
  return ({
    DCB: "DCB", BKC: "Background", BG: "Background",
    MPA: "VideoMapA", MPB: "VideoMapB",
    FDB: "DataBlock", LDB: "DataBlock", DB: "DataBlock",
    LST: "Lists", TLS: "Lists",
    POS: "Position", BCN: "Position", PRI: "Position",
    HST: "History", HIST: "History",
    RR: "RangeRings", CMP: "Compass", CM: "Compass",
    WX: "Weather", WXC: "Weather",
  })[short] || null;
}
function _internalPushUrlState() {
  const q = new URLSearchParams(location.search);
  const setOrDel = (k, val, defaultV) => {
    if (val == null || val === defaultV) q.delete(k);
    else q.set(k, String(val));
  };
  setOrDel("r",  prefSet.Range, 50);
  setOrDel("rr", prefSet.RangeRingSpacing, 5);
  setOrDel("ll", prefSet.LeaderLength, 1);
  setOrDel("ptl", prefSet.PTLLength, 1);
  setOrDel("nobcn", prefSet.HideNoBeaconTargets ? 1 : null, null);
  // Brightness overrides: list only categories that differ from internal default
  const defaults = { DCB:50, Background:100, RangeRings:10, Compass:30,
    VideoMapA:75, VideoMapB:25, DataBlock:100, Lists:75, Position:100,
    History:60, Weather:70 };
  const shortFor = { Background:"BKC", VideoMapA:"MPA", VideoMapB:"MPB",
    RangeRings:"RR", Compass:"CMP", DataBlock:"FDB", Lists:"LST",
    Position:"POS", History:"HST", Weather:"WX", DCB:"DCB" };
  const parts = [];
  for (const [k, v] of Object.entries(prefSet.Brightness)) {
    if (v !== defaults[k] && shortFor[k]) parts.push(`${shortFor[k]}${v}`);
  }
  if (parts.length) q.set("b", parts.join(",")); else q.delete("b");
  // Visible video maps (persisted selection).
  const visMaps = videoMaps.filter(m => m.visible && m.starsId != null).map(m => m.starsId);
  if (visMaps.length) q.set("maps", visMaps.join(",")); else q.delete("maps");
  // Signed-on TCP (so a reload stays signed on at the same position).
  setOrDel("tcp", _signedOnTcp, null);
  const search = q.toString();
  // Keep the fragment: the ReplayBar parks the replay position and speed in it, so dropping
  // it here meant any DCB press during a replay silently turned the URL back into a live one.
  const newUrl = location.pathname + (search ? "?" + search : "") + location.hash;
  history.replaceState(null, "", newUrl);
}
// Apply on load (after profile so URL params override profile)
applyUrlState();
// Push state when prefs change. Triggered from DCB handlers.
window.pushUrlState = _internalPushUrlState;
window.saveDCBVisibilityToSession = saveDCBVisibilityToSession;

bootstrap();
