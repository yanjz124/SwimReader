const $ = (id) => document.getElementById(id);

const state = {
  airports: [],
  selected: null,
  latestByKey: new Map(),
  byAirport: new Map(),
  serverHistory: null,   // last fetched /api/itws/history/{airport}
};

// ───────── Parse helpers ─────────────────────────────
function parseXml(xml) { return new DOMParser().parseFromString(xml, "text/xml"); }
function txt(node, tag) {
  if (!node) return null;
  const el = node.getElementsByTagName(tag)[0];
  return el ? el.textContent.trim() : null;
}
function num(node, tag) {
  const v = txt(node, tag);
  return v === null || v === "" ? null : Number(v);
}
function allOf(node, tag) { return node ? [...node.getElementsByTagName(tag)] : []; }
function epochToDate(sec) {
  if (sec === null || sec === undefined) return null;
  const s = Number(sec);
  if (s <= 0 || !isFinite(s)) return null;
  return new Date(s * 1000);
}
function fmtTime(d) { return d ? d.toISOString().slice(11, 19) + "Z" : "—"; }
function ago(d) {
  if (!d) return "";
  const s = Math.max(0, (Date.now() - d.getTime()) / 1000);
  if (s < 60) return `${s.toFixed(0)}s ago`;
  if (s < 3600) return `${(s / 60).toFixed(0)}m ago`;
  return `${(s / 3600).toFixed(1)}h ago`;
}
function compass(deg) {
  if (deg === null || deg === undefined || deg === 999 || !isFinite(deg)) return null;
  const dirs = ["N","NNE","NE","ENE","E","ESE","SE","SSE","S","SSW","SW","WSW","W","WNW","NW","NNW"];
  return dirs[Math.round((deg % 360) / 22.5) % 16];
}
function fmtDir(d) {
  if (d === null || d === undefined || d === 999) return "VRB";
  return String(d).padStart(3, "0") + "°";
}
function isValidWind(dir, speed) {
  // ITWS uses 999/99 as invalid sentinels for LLWAS sensors
  return dir !== null && dir !== 999 && speed !== null && speed !== 99;
}

// ───────── Product parsers ──────────────────────────
function parseAlerts(xml) {
  const doc = parseXml(xml);
  const ca = doc.getElementsByTagName("configured_alert")[0];
  if (!ca) return null;
  return {
    windDir: num(ca, "ca_aw_wind_dir"),
    windSpeed: num(ca, "ca_aw_wind_speed"),
    gust: num(ca, "ca_aw_gust_speed"),
    windTime: epochToDate(num(ca, "ca_aw_seconds")),
    windExpires: epochToDate(num(ca, "ca_wind_expiration_seconds")),
    radarImpaired: num(ca, "ca_radar_impaired") === 1,
    llwasImpaired: num(ca, "ca_llwas_impaired") === 1,
    runwayConfig: txt(ca, "ca_rwy_name"),
    numRunways: num(ca, "ca_num_rwys"),
    rwyValidTime: epochToDate(num(ca, "ca_rwy_valid_seconds")),
    alerts: allOf(ca, "ca_rwy_alert").map(a => {
      const lwd = num(a, "ca_ra_llwas_wind_dir");
      const lws = num(a, "ca_ra_llwas_wind_speed");
      return {
        region: txt(a, "ca_ra_region_id"),
        type:   (txt(a, "ca_ra_type") || "").trim(),
        value:  num(a, "ca_ra_value"),
        first:  txt(a, "ca_ra_first_loc"),
        last:   txt(a, "ca_ra_last_loc"),
        llwasDir: lwd,
        llwasSpeed: lws,
        llwasValid: isValidWind(lwd, lws),
        ribbons: allOf(a, "ca_ribbon_line").map(rb => ({
          site:  txt(rb, "ca_rib_sd_id"),
          rbdtId:txt(rb, "ca_rib_rbdt_id"),
          lines: txt(rb, "ca_rib_rbdt_lines"),
        })),
      };
    }),
  };
}

function parseGraphics(xml) {
  const doc = parseXml(xml);
  const g = doc.getElementsByTagName("twp_graphics_product")[0];
  if (!g) return null;
  return {
    airport: txt(g, "twp_airport"),
    time: txt(g, "twp_time"),
    range: num(g, "twp_map_range"),
    legend: txt(g, "twp_legend"),
    text: (txt(g, "twp_graphics") || "").trim(),
    legacy: (txt(g, "twp_legacy_map") || "").trim(),
  };
}
function parseTwxText(xml) {
  const doc = parseXml(xml);
  const t = doc.getElementsByTagName("twx_text_prod")[0];
  if (!t) return null;
  return {
    msgType: num(t, "twx_msg_type"),
    size: num(t, "twx_size"),
    text: (txt(t, "twx_text") || "").trim(),
  };
}
function parseApStatus(xml) {
  const doc = parseXml(xml);
  const aps = doc.getElementsByTagName("ap_status")[0];
  if (!aps) return null;
  return {
    numRadars: num(aps, "aps_num_rdrs"),
    radars: allOf(aps, "aps_radar").map(r => ({
      source: txt(r, "apsr_source"),
      time: epochToDate(num(r, "apsr_seconds")),
      edit: num(r, "apsr_edit") === 1,
      thresholds: allOf(r, "apsr_data").map(d => ({
        thresh: num(d, "apsd_thresh"),
        area: num(d, "apsd_area"),
        results: num(d, "apsd_results"),
      })),
    })),
  };
}
function parseItwsStatus(xml) {
  const doc = parseXml(xml);
  const s = doc.getElementsByTagName("itws_status")[0];
  if (!s) return null;
  return { mode: num(s, "stat_itws_mode"), purged: num(s, "stat_num_products_purged") };
}
function parseForecast(xml) {
  const doc = parseXml(xml);
  const f = doc.getElementsByTagName("forecast_accuracy")[0];
  if (!f) return null;
  return {
    sa30: num(f, "fca_sa30"), sa60: num(f, "fca_sa60"),
    sr30: num(f, "fca_sr30"), sr60: num(f, "fca_sr60"),
    wa30: num(f, "fca_wa30"), wa60: num(f, "fca_wa60"),
    wr30: num(f, "fca_wr30"), wr60: num(f, "fca_wr60"),
  };
}
function parsePrecip(xml) {
  const doc = parseXml(xml);
  const p = doc.getElementsByTagName("precip")[0];
  if (!p) return null;
  // ITWS precip XML declares TWO sets of dimensions:
  //   prcp_nrows × prcp_ncols           = bounding box of valid data (display crop)
  //   prcp_grid_max_x × prcp_grid_max_y = actual square RLE grid (always N×N)
  // The compressed grid is encoded for the FULL grid_max_x/y square.
  const maxX = num(p, "prcp_grid_max_x") || 0;
  const maxY = num(p, "prcp_grid_max_y") || 0;
  const nrows = num(p, "prcp_nrows") || maxY;
  const ncols = num(p, "prcp_ncols") || maxX;
  const cols = maxX || ncols;
  const rows = maxY || nrows;
  const noCov = num(p, "prcp_no_coverage");
  const apd = num(p, "prcp_ap_detected");
  const att = num(p, "prcp_attenuated");
  const bad = num(p, "prcp_bad_value");
  const enc = txt(p, "prcp_grid_compressed");
  const maxLvl = num(p, "prcp_grid_max_precip_level");
  if (!enc || !rows || !cols) return null;
  const grid = new Uint8Array(rows * cols);
  let i = 0;
  for (const pair of enc.split(/\s+/)) {
    const [v, c] = pair.split(",").map(Number);
    if (!isFinite(v) || !isFinite(c)) continue;
    for (let k = 0; k < c && i < grid.length; k++) grid[i++] = v;
  }
  // Geo anchors: TRP is the airport reference point; xOffset/yOffset locate
  // the grid origin (cell 0,0) in meters from TRP in the GRID's local frame
  // (rotated by `rotation` degrees clockwise from true north). dx/dy = 1km
  // cell size. precision attributes are in the XML but the parsed values
  // are already raw integer×precision.
  const trpLat = num(p, "prcp_TRP_latitude") * 1e-6;
  const trpLon = num(p, "prcp_TRP_longitude") * 1e-6;
  const xOff   = num(p, "prcp_xoffset");
  const yOff   = num(p, "prcp_yoffset");
  const dx     = num(p, "prcp_dx") || 1000;
  const dy     = num(p, "prcp_dy") || 1000;
  const rot    = (num(p, "prcp_rotation") || 0) * 1e-3;  // milli-degrees -> degrees
  const geo = (isFinite(trpLat) && isFinite(trpLon))
    ? { trpLat, trpLon, xOffsetM: xOff, yOffsetM: yOff,
        dxM: dx, dyM: dy, rotationDeg: rot }
    : null;
  return { rows, cols, grid, noCov, apd, att, bad, maxLevel: maxLvl,
           displayRows: nrows, displayCols: ncols, geo };
}

// Storm Motion / Storm Extrapolated Position (SM SEP) — per-storm cell with
// position, motion vector, and forecast contour polylines.
function parseSmSep(xml) {
  const doc = parseXml(xml);
  const sep = doc.getElementsByTagName("sm_sep")[0];
  if (!sep) return null;
  const trpLat = parseFloat(txt(sep, "sm_latitude"));
  const trpLon = parseFloat(txt(sep, "sm_longitude"));
  const rot    = parseFloat(txt(sep, "sm_rotation")) || 0;
  const numStorms = parseInt(txt(sep, "sm_num_storms")) || 0;
  const storms = [];
  for (const s of sep.getElementsByTagName("sm_storm")) {
    const x = parseFloat(txt(s, "sm_storm_x"));
    const y = parseFloat(txt(s, "sm_storm_y"));
    const id = txt(s, "sm_storm_id");
    const maxNws = parseInt(txt(s, "sm_storm_max_nws")) || 0;
    let vx = 0, vy = 0;
    const vec = s.getElementsByTagName("sm_vector")[0];
    if (vec) {
      vx = parseFloat(txt(vec, "sm_vec_velocity_x")) || 0;
      vy = parseFloat(txt(vec, "sm_vec_velocity_y")) || 0;
    }
    const contours = [];
    for (const c of s.getElementsByTagName("sm_contour")) {
      const extrapMin = parseInt(txt(c, "sm_con_extrap_time")) || 0;
      const segs = [];
      for (const seg of c.getElementsByTagName("sm_segment")) {
        const points = [];
        for (const pt of seg.getElementsByTagName("sm_segment_points")) {
          const px = parseFloat(txt(pt, "sm_seg_point_x"));
          const py = parseFloat(txt(pt, "sm_seg_point_y"));
          if (isFinite(px) && isFinite(py)) points.push([px, py]);
        }
        if (points.length) segs.push(points);
      }
      contours.push({ extrapMin, segs });
    }
    storms.push({ id, x, y, maxNws, vx, vy, contours });
  }
  if (!isFinite(trpLat) || !isFinite(trpLon)) return null;
  return { trpLat, trpLon, rotationDeg: rot, numStorms, storms };
}

// Convert a point in the grid's local frame (meters from TRP, in the
// rotated frame) to lat/lon. The grid's local +x axis is rotated
// `rotationDeg` clockwise from true east, +y from true north.
//   Standard convention: positive rotation = clockwise on the screen.
function gridPointToLatLon(trpLat, trpLon, xMeters, yMeters, rotationDeg) {
  const theta = -rotationDeg * Math.PI / 180;  // negate: lat/lon is left-handed
  const ct = Math.cos(theta), st = Math.sin(theta);
  // Rotate the grid offset into true-north frame
  const trueX = xMeters * ct - yMeters * st;
  const trueY = xMeters * st + yMeters * ct;
  // Approximate meters -> degrees (good to ~0.1% within a TRACON)
  const dLat = trueY / 111320;
  const dLon = trueX / (111320 * Math.cos(trpLat * Math.PI / 180));
  return [trpLat + dLat, trpLon + dLon];
}

// ───────── Server history fetch ─────────────────────
// History is captured server-side (last 24h) and shared across clients.
// We refetch on airport load + after each WS update for the current airport.
async function fetchHistory(airport) {
  try {
    state.serverHistory = await fetch(`/api/itws/history/${encodeURIComponent(airport)}`).then(r => r.json());
  } catch (e) { state.serverHistory = null; }
}

// ───────── Rendering ─────────────────────────────────
// What this site actually publishes, said once at the top, so empty cards below read as
// "not subscribed / nothing happening" rather than "the page is broken".
//
// Our SCDS queue is subscribed asymmetrically: the bulk products (precip, SM SEP, forecast,
// graphics, AP/ITWS status) arrive for ~33 sites, but every *alerting* product — Configured
// Alerts above all, which alone feeds Surface Wind, Per-Runway Winds, Alerts and Ribbon —
// arrives for PHL only. At RDU that is four empty cards at the top of an otherwise full
// dashboard, which is exactly what gets reported as "no data".
const DASH_PRODUCTS = [
  ["Configured Alerts Product", "surface wind, per-runway winds, alerts, ribbon"],
  ["Hazard Text TRACON Product", "hazard text"],
  ["Microburst ATIS Product", "microburst"],
  ["Wind Shear ATIS Product", "wind shear"],
  ["Gust Front TRACON Map Product", "gust front"],
  ["Wind Profile Product", "wind profile"],
  ["Terminal Weather Graphics Product", "terminal weather text"],
  ["AP Status", "radar feeds"],
  ["ITWS Status Information", "system status"],
  ["Forecast Accuracy Product", "forecast"],
  ["Precipitation TRACON Product", "weather map, precip grid"],
  ["SM SEP TRACON Product", "storm cells"],
];
function renderSiteBanner(airport, byType, sm, precip, metar) {
  const has = (p) => byType.has(p);
  const missing = DASH_PRODUCTS.filter(([p]) => !has(p));
  const got = DASH_PRODUCTS.length - missing.length;
  const total = (state.airports.find(a => a.airport === airport) || {}).products?.length ?? byType.size;

  // Separate "we aren't sent it" from "we are sent it and the sky is quiet" — they look
  // identical on screen and have completely different answers.
  const quiet = [];
  if (sm && (sm.numStorms ?? 0) === 0) quiet.push("no storm cells");
  if (precip && (precip.maxLevel ?? 0) === 0) quiet.push("no precipitation in the TRACON");

  const missHtml = missing.length
    ? `<div style="margin-top:6px">Not in this queue's subscription:
         ${missing.map(([p, cards]) => `<b>${p.replace(/ Product$/, "")}</b> <span style="color:var(--dim)">(${cards})</span>`).join(" &middot; ")}
         <div style="color:var(--dim);margin-top:4px;font-size:11px">Those cards stay empty until the product is added to the ITWS queue in the FAA SCDS portal — PHL is currently the only site subscribed to the alerting products.${
           !byType.has("Configured Alerts Product")
             ? (parseMetarWind(metar)
                 ? " Surface wind below is the airport's <b>METAR</b> instead — a real observation, but hourly rather than every 30s."
                 : " No METAR for this site either, so there is no surface wind to show at all.")
             : ""}</div>
       </div>`
    : `<div style="margin-top:6px;color:var(--good)">Every dashboard product is subscribed for this site.</div>`;

  return `<div class="card span12">
    <h3>${airport} &middot; ${got}/${DASH_PRODUCTS.length} dashboard products
      <span class="ago">${total} products seen</span></h3>
    ${quiet.length ? `<div style="color:var(--good)">Live and quiet: ${quiet.join(" &middot; ")}.</div>` : ""}
    ${missHtml}
  </div>`;
}

function cardEmpty(title, msg, span) {
  return `<div class="card span${span || 4}"><h3>${title}</h3>
    <div style="color: var(--dim); padding: 6px 0;">${msg}</div></div>`;
}

function renderCompassTicks() {
  const ticks = [];
  const labels = [];
  for (let d = 0; d < 360; d += 10) {
    const cardinal = d % 90 === 0;
    ticks.push(`<div class="tick${cardinal ? " cardinal" : ""}" style="transform: rotate(${d}deg)"></div>`);
  }
  const labelData = [{d:0,l:"N",x:50,y:18},{d:90,l:"E",x:82,y:50},{d:180,l:"S",x:50,y:82},{d:270,l:"W",x:18,y:50}];
  for (const L of labelData) {
    labels.push(`<div class="lbl" style="left:${L.x}%; top:${L.y}%">${L.l}</div>`);
  }
  return ticks.join("") + labels.join("");
}

// ── Surface wind when ITWS doesn't carry it ──────────────────────────────────
// 89 of the 90 sites get no Configured Alerts product on this queue, so the ITWS wind card
// is a dead "not subscribed" message almost everywhere — and ITWS publishes no wind in any
// *other* product we receive (checked every product at RDU and ATL: not one wind field).
// METAR is the honest fallback: a real observation for the same airport, already proxied and
// cached server-side. It is labeled as METAR and only used when Configured Alerts is absent;
// ITWS centerfield wind updates every ~30s, a METAR is hourly plus SPECIs.
// This page has no shared escaper; the METAR text is server-proxied, but it still goes
// through here rather than straight into innerHTML.
function escText(v) {
  return String(v == null ? "" : v)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function fetchMetar(airport) {
  // TRACON site ids (C90, N90, PCT, D01 …) aren't airports and just 404 — that's the
  // fallback declining itself, which is why this returns null rather than throwing.
  try {
    const r = await fetch(`/api/metar/${encodeURIComponent(airport)}`);
    if (!r.ok) return null;
    const t = (await r.text()).trim();
    return t || null;
  } catch { return null; }
}

// `09007KT`, `12015G25KT`, `VRB03KT`, `00000KT` — and the `160151Z` observation stamp.
function parseMetarWind(metar) {
  if (!metar) return null;
  const w = metar.match(/\b(\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?KT\b/);
  if (!w) return null;
  const z = metar.match(/\b(\d{2})(\d{2})(\d{2})Z\b/);
  let when = null;
  if (z) {
    // Day-of-month + HHMM zulu. Roll back a month when the day is ahead of today (month turn).
    const now = new Date();
    when = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(),
      +z[1], +z[2], +z[3]));
    if (when.getTime() - now.getTime() > 12 * 3600e3) when.setUTCMonth(when.getUTCMonth() - 1);
  }
  return {
    vrb: w[1] === "VRB",
    dir: w[1] === "VRB" ? null : +w[1],
    speed: +w[2],
    gust: w[3] ? +w[3] : 0,
    time: when,
    station: (metar.match(/\b([A-Z]{4})\b/) || [])[1] || "",
    raw: metar,
  };
}

function renderMetarWindCard(airport, metar) {
  const m = parseMetarWind(metar);
  if (!m) return cardEmpty("Surface Wind",
    "No Configured Alerts product for this site, and no METAR available either (TRACON site ids aren't airports).", 5);
  const calm = m.speed === 0;
  return `
    <div class="card span5">
      <h3>SURFACE WIND <span class="ago">METAR ${escText(m.station)}${m.time ? " &middot; " + ago(m.time) : ""}</span></h3>
      <div class="wind">
        <div class="compass">
          ${renderCompassTicks()}
          <div class="needle" style="transform: translate(-50%, -100%) rotate(${m.vrb ? 0 : m.dir}deg)"></div>
          <div class="ctr"></div>
        </div>
        <div class="vals">
          <div class="row1"><span class="big">${m.speed}</span><span class="unit">kt</span></div>
          ${calm ? `<div class="vrb">Calm</div>`
            : m.vrb ? `<div class="vrb">Variable direction</div>`
            : `<div class="dir">${fmtDir(m.dir)}<span class="compass-l">${compass(m.dir) || ""}</span></div>`}
          <div class="gust">${m.gust > 0 ? `Gusting ${m.gust} kt` : ""}</div>
        </div>
      </div>
      <div class="wind-meta">
        <span style="color:var(--dim)">METAR, not ITWS &mdash; hourly, not 30s</span>
        <span class="fresh">${m.time ? fmtTime(m.time) : ""}</span>
      </div>
      <div style="color:var(--dim);font-size:11px;margin-top:4px;font-family:ui-monospace,monospace;word-break:break-all">${escText(m.raw)}</div>
    </div>`;
}

function renderWindCard(alerts) {
  if (!alerts) return cardEmpty("Surface Wind", "No Configured Alerts product (this airport may not be in the alert subscription)", 5);

  const wd = alerts.windDir;
  const ws = alerts.windSpeed;
  const wg = alerts.gust;
  const ageStr = alerts.windTime ? ago(alerts.windTime) : "";
  const vrb = wd === null || wd === 999;
  const dirText = vrb ? "VRB" : fmtDir(wd);
  const compassText = compass(wd) || "";

  // Wind arrow rotates to point FROM the wind direction (meteorological convention)
  // FROM 270° means wind blowing from West toward East, so arrow points toward 270°
  const arrowRot = vrb ? 0 : wd;

  // Staleness: ITWS surface winds carry an expiration (typically +60s after generation)
  let staleClass = "fresh";
  let staleText = "valid";
  if (alerts.windExpires) {
    const remaining = (alerts.windExpires.getTime() - Date.now()) / 1000;
    if (remaining < 0) { staleClass = "stale"; staleText = `expired ${Math.abs(remaining).toFixed(0)}s ago`; }
    else { staleText = `valid for ${remaining.toFixed(0)}s more`; }
  }

  return `
    <div class="card span5">
      <h3>SURFACE WIND <span class="ago">${ageStr}</span></h3>
      <div class="wind">
        <div class="compass">
          ${renderCompassTicks()}
          <div class="needle" style="transform: translate(-50%, -100%) rotate(${arrowRot}deg)"></div>
          <div class="ctr"></div>
        </div>
        <div class="vals">
          <div class="row1">
            <span class="big">${ws ?? "—"}</span>
            <span class="unit">kt</span>
          </div>
          ${vrb
            ? `<div class="vrb">Variable / no valid direction</div>`
            : `<div class="dir">${dirText}<span class="compass-l">${compassText}</span></div>`}
          <div class="gust">${wg && wg > 0 ? `Gusting ${wg} kt` : ""}</div>
        </div>
      </div>
      <div class="wind-meta">
        <span>${alerts.windTime ? "sampled " + fmtTime(alerts.windTime) : ""}</span>
        <span class="${staleClass}">${staleText}</span>
      </div>
    </div>`;
}

// Time-axis helper: maps an epoch-second timestamp into 0..W
// Always anchor the right edge of the chart to NOW so older samples drift left,
// giving a moving-window feel even when sample frequency is uneven.
function timeXScale(W, samples, getT, windowSec = 86400) {
  const nowSec = Math.floor(Date.now() / 1000);
  const startSec = nowSec - windowSec;
  return (s) => {
    const t = getT(s);
    return ((t - startSec) / windowSec) * W;
  };
}

function hourMarkers(W, H, windowSec = 86400) {
  const nowSec = Math.floor(Date.now() / 1000);
  const startSec = nowSec - windowSec;
  // Vertical gridlines + labels every 4h
  const m = [];
  for (let h = 0; h <= 24; h += 4) {
    const tx = ((((nowSec - h * 3600) - startSec) / windowSec) * W);
    if (tx < 0 || tx > W) continue;
    m.push(`<line x1="${tx}" y1="0" x2="${tx}" y2="${H}" stroke="#181818" stroke-width="1"/>`);
    if (h !== 0) m.push(`<text x="${tx + 3}" y="${H + 16}" font-size="11" fill="#666">-${h}h</text>`);
  }
  return m.join("");
}

function renderWindHistoryCard() {
  const h = state.serverHistory?.wind || [];
  if (h.length < 2) return cardEmpty("Wind Trend (24h)", "Collecting samples — needs ≥2 readings", 7);

  const W = 700, H = 160;
  const ARR_H = 32;
  const speeds = h.map(p => p.speed ?? 0);
  const gusts  = h.map(p => p.gust ?? 0);
  const maxV = Math.max(10, ...speeds, ...gusts);
  const yScale = (v) => H - (v / maxV) * (H - 12) - 6;
  const xScale = timeXScale(W, h, p => p.t);

  const speedPath = h.map((p, i) => `${i === 0 ? "M" : "L"} ${xScale(p).toFixed(1)} ${yScale(p.speed ?? 0).toFixed(1)}`).join(" ");
  const gustPath  = h.map((p, i) => `${i === 0 ? "M" : "L"} ${xScale(p).toFixed(1)} ${yScale(p.gust ?? 0).toFixed(1)}`).join(" ");

  // Direction arrows: thin to avoid crowding — only every Nth sample
  const arrowStride = 30;
  const arrows = h.map((p, i) => {
    if (i % arrowStride !== 0) return "";
    if (p.dir === null || p.dir === 999) return "";
    const x = xScale(p).toFixed(1);
    return `<g transform="translate(${x},${H + ARR_H / 2}) rotate(${p.dir})">
      <line x1="0" y1="-4" x2="0" y2="4" stroke="#6cf" stroke-width="1"/>
      <polygon points="-2,4 0,8 2,4" fill="#6cf"/>
    </g>`;
  }).join("");

  const spanMin = Math.round((h[h.length - 1].t - h[0].t) / 60);
  const spanLabel = spanMin >= 90 ? `${(spanMin / 60).toFixed(1)}h` : `${spanMin}m`;
  return `
    <div class="card span7">
      <h3>WIND TREND (24h) <span class="ago">${h.length} samples · span ${spanLabel}</span></h3>
      <svg id="spark" viewBox="0 0 ${W} ${H + ARR_H}" style="width:100%; height:160px; display:block;">
        ${hourMarkers(W, H)}
        <line x1="0" y1="${H - 6}" x2="${W}" y2="${H - 6}" stroke="#222" stroke-width="1"/>
        <path d="${gustPath}" stroke="var(--warn)" stroke-width="1.5" fill="none" opacity="0.7"/>
        <path d="${speedPath}" stroke="var(--accent)" stroke-width="2" fill="none"/>
        <text x="4" y="14" fill="#888" font-size="12">${maxV} kt</text>
        <text x="4" y="${H + 4}" fill="#888" font-size="12">0</text>
        ${arrows}
      </svg>
      <div class="spark-legend">
        <span><span class="sw" style="background: var(--accent)"></span>speed</span>
        <span><span class="sw" style="background: var(--warn)"></span>gust</span>
        <span style="color: var(--cyan)">↓ arrows = wind FROM direction</span>
        <span style="margin-left:auto; color: var(--dim)">x-axis: 24h, now on right</span>
      </div>
    </div>`;
}

function renderStormTrendCard() {
  const h = state.serverHistory?.storms?.tracon || [];
  if (h.length < 2) return ""; // omit when no data
  const W = 500, H = 60;
  const maxV = Math.max(2, ...h.map(p => p.count ?? 0));
  const yScale = (v) => H - (v / maxV) * (H - 8) - 4;
  const xScale = timeXScale(W, h, p => p.t);
  const path = h.map((p, i) => `${i === 0 ? "M" : "L"} ${xScale(p).toFixed(1)} ${yScale(p.count ?? 0).toFixed(1)}`).join(" ");
  return `<div class="card span6">
    <h3>STORM CELLS (24h)</h3>
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="width:100%; height:60px; display:block;">
      ${hourMarkers(W, H)}
      <path d="${path}" stroke="var(--warn)" stroke-width="1.5" fill="none"/>
      <text x="4" y="12" fill="#888" font-size="10">${maxV}</text>
    </svg>
    <div class="spark-legend"><span style="color: var(--dim)">TRACON cell count over time</span></div>
  </div>`;
}

function renderPrecipTrendCard() {
  const h = state.serverHistory?.precip?.tracon || [];
  if (h.length < 2) return "";
  const W = 500, H = 60;
  const yScale = (v) => H - ((v ?? 0) / 6) * (H - 8) - 4;
  const xScale = timeXScale(W, h, p => p.t);
  const path = h.map((p, i) => `${i === 0 ? "M" : "L"} ${xScale(p).toFixed(1)} ${yScale(p.maxLevel ?? 0).toFixed(1)}`).join(" ");
  return `<div class="card span6">
    <h3>PRECIP MAX LEVEL (24h)</h3>
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="width:100%; height:60px; display:block;">
      ${hourMarkers(W, H)}
      <path d="${path}" stroke="var(--nws3)" stroke-width="1.5" fill="none"/>
      <text x="4" y="12" fill="#888" font-size="10">6</text>
      <text x="4" y="${H - 6}" fill="#888" font-size="10">0</text>
    </svg>
    <div class="spark-legend"><span style="color: var(--dim)">Highest NWS precip level seen in TRACON each sample</span></div>
  </div>`;
}

function renderRunwayWindsCard(alerts) {
  if (!alerts || !alerts.alerts || alerts.alerts.length === 0)
    return cardEmpty("Per-Runway Winds (LLWAS)", "No Configured Alerts product", 6);

  const validCount = alerts.alerts.filter(a => a.llwasValid).length;
  const note = alerts.llwasImpaired
    ? `<span class="ago" style="color: var(--emerg)">LLWAS IMPAIRED — sensor data may be unavailable</span>`
    : `<span class="ago">${validCount}/${alerts.alerts.length} sensors reporting</span>`;

  const rows = alerts.alerts.map(a => {
    if (a.llwasValid) {
      const rot = a.llwasDir;
      const c = compass(a.llwasDir);
      return `<tr>
        <td class="rwy">${a.region}</td>
        <td>
          <svg class="mini-arrow" viewBox="0 0 24 24" style="transform: rotate(${rot}deg); display: inline-block; width: 14px; height: 14px; vertical-align: middle; margin-right: 6px;">
            <line x1="12" y1="12" x2="12" y2="2" stroke="var(--accent)" stroke-width="2.5"/>
          </svg>
          ${fmtDir(a.llwasDir)} ${c ? `<span style="color:var(--cyan)">${c}</span>` : ""}
        </td>
        <td>${a.llwasSpeed} kt</td>
        <td style="color:${a.type ? "var(--emerg)" : "var(--good)"}">${a.type || "clear"}</td>
      </tr>`;
    } else {
      return `<tr>
        <td class="rwy">${a.region}</td>
        <td class="invalid" colspan="2">— no valid LLWAS data —</td>
        <td style="color:${a.type ? "var(--emerg)" : "var(--dim)"}">${a.type || "—"}</td>
      </tr>`;
    }
  }).join("");

  return `
    <div class="card span6">
      <h3>PER-RUNWAY WINDS (LLWAS) ${note}</h3>
      <table class="rwy-winds">
        <thead><tr><th>REGION</th><th>WIND FROM</th><th>SPEED</th><th>ALERT</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <div style="margin-top:8px; color: var(--dim); font-size: 11px;">
        Region codes: <b style="color:var(--text)">XXRA/RD</b> = runway 27 right arr/dep ·
        <b style="color:var(--text)">XX A/D</b> = arr/dep on single runway
      </div>
    </div>`;
}

function renderStatusCard(alerts, ap, itws) {
  const rows = [];
  if (alerts) {
    rows.push(`<li><span>Radar feed</span><span class="${alerts.radarImpaired ? "bad" : "ok"}">${alerts.radarImpaired ? "IMPAIRED" : "OK"}</span></li>`);
    rows.push(`<li><span>LLWAS feed</span><span class="${alerts.llwasImpaired ? "bad" : "ok"}">${alerts.llwasImpaired ? "IMPAIRED" : "OK"}</span></li>`);
    if (alerts.runwayConfig)
      rows.push(`<li><span>Runway config</span><span>${alerts.runwayConfig}</span></li>`);
    if (alerts.numRunways)
      rows.push(`<li><span>Runway regions</span><span>${alerts.numRunways}</span></li>`);
  }
  if (itws) {
    rows.push(`<li><span>ITWS mode</span><span class="${itws.mode === 0 ? "ok" : "warn"}">${itws.mode === 0 ? "NORMAL" : "MODE " + itws.mode}</span></li>`);
    if (itws.purged > 0) rows.push(`<li><span>Purged products</span><span class="warn">${itws.purged}</span></li>`);
  }
  if (rows.length === 0) return cardEmpty("System Status", "No status data available", 3);
  return `<div class="card span3"><h3>SYSTEM STATUS</h3>
    <ul class="status-list">${rows.join("")}</ul></div>`;
}

function renderRadarsCard(ap) {
  if (!ap || !ap.radars || ap.radars.length === 0) return "";
  const rows = ap.radars.map(r => `
    <tr>
      <td style="color: var(--accent)">${r.source}</td>
      <td>${fmtTime(r.time)}</td>
      <td class="${r.edit ? "warn" : "ok"}" style="color: ${r.edit ? "var(--warn)" : "var(--good)"}">${r.edit ? "EDIT" : "OK"}</td>
      <td style="color: var(--dim); font-size: 11px;">${r.thresholds.map(t => `L${t.thresh}:${t.results}`).join(" ")}</td>
    </tr>`).join("");
  return `
    <div class="card span4">
      <h3>RADAR FEEDS (${ap.numRadars || ap.radars.length})</h3>
      <table class="radars">
        <thead><tr><th>SOURCE</th><th>LAST</th><th>STATE</th><th>AP DETECTED</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <div style="margin-top:6px; color: var(--dim); font-size: 11px;">
        AP = anomalous propagation (false radar returns). Lx:N = cells flagged at threshold x.
      </div>
    </div>`;
}

function renderAlertsCard(alerts) {
  if (!alerts) return cardEmpty("Runway Alerts", "No Configured Alerts product", 4);
  const active = alerts.alerts.filter(a => a.type);
  let body;
  if (active.length === 0) {
    body = `<div style="color: var(--good); padding: 6px 0;">No active wind shear / microburst alerts.
      <div style="color: var(--dim); margin-top:4px; font-size: 11px;">${alerts.alerts.length} runway regions monitored.</div></div>`;
  } else {
    body = `<table class="alerts">
      <thead><tr><th>RWY</th><th>TYPE</th><th>VALUE</th><th>FIRST</th><th>LAST</th></tr></thead>
      <tbody>${active.map(a => `<tr class="alert">
        <td class="t">${a.region}</td><td class="t">${a.type}</td>
        <td>${a.value !== null ? a.value + " kt" : ""}</td>
        <td>${a.first || ""}</td><td>${a.last || ""}</td>
      </tr>`).join("")}</tbody></table>`;
  }
  return `<div class="card span4"><h3>ALERTS</h3>${body}</div>`;
}

function renderRibbonCard(alerts) {
  if (!alerts) return "";
  // Aggregate unique ribbons across all runway-alerts (each ribbon SD+RBDT pair shows once)
  const seen = new Map();
  for (const a of alerts.alerts) {
    for (const r of a.ribbons) {
      const k = `${r.site}|${r.rbdtId}`;
      if (!seen.has(k)) seen.set(k, r);
    }
  }
  if (seen.size === 0) return "";
  const rows = [...seen.values()].map(r => {
    const empty = !r.lines || /^0+$/.test(r.lines);
    return `<div class="ribbon-row">
      <span class="rid">${r.site}/${r.rbdtId}</span>
      <span class="rline ${empty ? "empty" : ""}">${empty ? "(no display content)" : r.lines}</span>
    </div>`;
  }).join("");
  return `<div class="ribbon-card">
    <h3>RIBBON DISPLAYS</h3>
    ${rows}
  </div>`;
}

function renderStormCard(smSep) {
  if (!smSep) return cardEmpty("Storm Cells", "No SM SEP product", 3);
  const cls = smSep.numStorms === 0 ? "good" : "warn";
  return `<div class="card span3">
    <h3>STORM CELLS</h3>
    <div class="big-tile">
      <div class="v ${cls}">${smSep.numStorms}</div>
      <div class="l">cells tracked${smSep.numStorms === 0 ? " — clear" : ""}</div>
    </div>
    <div style="color: var(--dim); font-size: 11px;">
      Reference: ${smSep.lat?.toFixed(3)}, ${smSep.lon?.toFixed(3)}
    </div>
  </div>`;
}

function renderHazardCard(graphics, twxText) {
  // Two products carry human-readable text: Terminal Weather Graphics (legacy_map)
  // and Terminal Weather Text Normal Product (twx_text). Both are similar; prefer
  // showing both when present so users can compare.
  const blocks = [];
  if (graphics?.legacy) {
    blocks.push(`<div style="color:var(--dim); font-size:10px; margin-bottom:4px;">GRAPHICS PRODUCT</div>
      <div class="text-block">${graphics.legacy}</div>`);
  }
  if (twxText?.text) {
    blocks.push(`<div style="color:var(--dim); font-size:10px; margin:8px 0 4px;">TEXT NORMAL PRODUCT</div>
      <div class="text-block">${twxText.text}</div>`);
  }
  if (blocks.length === 0) return cardEmpty("Terminal Weather Text", "No text products available", 8);
  return `<div class="card span8"><h3>TERMINAL WEATHER TEXT</h3>${blocks.join("")}</div>`;
}

function renderForecastCard(f) {
  if (!f) return "";
  const cells = [
    ["sa30", "Storm Accuracy 30m", f.sa30], ["sa60", "Storm Accuracy 60m", f.sa60],
    ["sr30", "Storm Recall 30m",  f.sr30], ["sr60", "Storm Recall 60m",  f.sr60],
    ["wa30", "Weather Acc 30m",   f.wa30], ["wa60", "Weather Acc 60m",   f.wa60],
    ["wr30", "Weather Recall 30m",f.wr30], ["wr60", "Weather Recall 60m",f.wr60],
  ];
  const items = cells.map(([k, label, v]) => {
    const noData = v === null || v === -1;
    return `<div class="acc-cell${noData ? " n" : ""}">
      <div class="v">${noData ? "—" : v}</div>
      <div class="l">${label}</div>
    </div>`;
  }).join("");
  return `<div class="card span4">
    <h3>FORECAST ACCURACY</h3>
    <div class="acc-grid">${items}</div>
    <div style="margin-top:6px; color: var(--dim); font-size: 11px;">
      −1 / dash = no data (no recent storm/weather to score). Values are NN-scale (0-100).
    </div>
  </div>`;
}

function renderPrecipCard(precip) {
  if (!precip) return cardEmpty("Precipitation Grid", "No precip product", 8);
  const pctLevels = countPrecipLevels(precip);
  return `
    <div class="card span8">
      <h3>PRECIPITATION (TRACON, ${precip.cols}×${precip.rows} @ 1 km/cell)</h3>
      <div class="precip-wrap">
        <canvas id="precipCanvas" width="${precip.cols}" height="${precip.rows}"
                style="width:${Math.min(precip.cols, 500)}px; height:auto;"></canvas>
        <div>
          <div class="precip-legend">
            <div><span class="sw" style="background: var(--nws1)"></span>Level 1 — light</div>
            <div><span class="sw" style="background: var(--nws2)"></span>Level 2 — moderate</div>
            <div><span class="sw" style="background: var(--nws3)"></span>Level 3 — heavy</div>
            <div><span class="sw" style="background: var(--nws4)"></span>Level 4 — very heavy</div>
            <div><span class="sw" style="background: var(--nws5)"></span>Level 5 — extreme</div>
            <div><span class="sw" style="background: var(--nws6)"></span>Level 6 — hail/severe</div>
            <div><span class="sw" style="background: #333"></span>No coverage</div>
          </div>
          <div class="precip-stats">
            Max level seen: <b>${precip.maxLevel ?? 0}</b><br>
            Cells with precip: <b>${pctLevels.precipCells.toLocaleString()}</b>
              (${pctLevels.pctPrecip.toFixed(1)}%)<br>
            No-coverage cells: <b>${pctLevels.noCovCells.toLocaleString()}</b>
              (${pctLevels.pctNoCov.toFixed(1)}%)
          </div>
        </div>
      </div>
    </div>`;
}

function countPrecipLevels(precip) {
  let precipCells = 0, noCovCells = 0, total = precip.rows * precip.cols;
  for (let i = 0; i < precip.grid.length; i++) {
    const v = precip.grid[i];
    if (v === precip.noCov) noCovCells++;
    else if (v >= 1 && v <= 6) precipCells++;
  }
  return {
    precipCells, noCovCells,
    pctPrecip: (precipCells / total) * 100,
    pctNoCov: (noCovCells / total) * 100,
  };
}

// ── Leaflet weather map ─────────────────────────────────────────────
// Builds an OSM-backed map centered on the airport TRP, with the precip
// grid overlaid as a rotated canvas, plus storm cells / motion vectors
// when available. Replaces the old static-canvas card for everyone who
// wants spatial context.
function renderWeatherMapCard(precip, sm) {
  if (!precip?.geo) return "";
  return `
    <div class="card span12">
      <h3>WEATHER MAP — ${precip.geo.trpLat.toFixed(4)}, ${precip.geo.trpLon.toFixed(4)}
        <span class="ago">${precip.cols}×${precip.rows} @ ${precip.geo.dxM}m/cell</span></h3>
      <div id="wxMap"></div>
      <div class="wxmap-legend">
        <span><span class="sw" style="background: var(--nws1)"></span>L1</span>
        <span><span class="sw" style="background: var(--nws2)"></span>L2</span>
        <span><span class="sw" style="background: var(--nws3)"></span>L3</span>
        <span><span class="sw" style="background: var(--nws4)"></span>L4</span>
        <span><span class="sw" style="background: var(--nws5)"></span>L5</span>
        <span><span class="sw" style="background: var(--nws6)"></span>L6</span>
        <span style="margin-left:18px">${sm?.numStorms || 0} storm cell(s) tracked</span>
      </div>
    </div>`;
}

// Build the offscreen RGBA canvas for the precip grid (transparent for
// no-coverage so the basemap shows through, opaque colors for the precip
// levels). Returns an HTMLCanvasElement sized rows×cols.
function buildPrecipCanvas(precip) {
  const cnv = document.createElement("canvas");
  cnv.width = precip.cols;
  cnv.height = precip.rows;
  const ctx = cnv.getContext("2d");
  const img = ctx.createImageData(precip.cols, precip.rows);
  // Opacity 0 for no-data lets the basemap show through. Precip levels
  // get high opacity but not full so terrain remains legible.
  const palette = {
    0: [0, 0, 0, 0],
    1: [0, 176,  80, 200],
    2: [0, 255,   0, 210],
    3: [255, 255, 0, 220],
    4: [255, 128, 0, 230],
    5: [255, 0,   0, 235],
    6: [255, 0, 255, 240],
  };
  for (let y = 0; y < precip.rows; y++) {
    for (let x = 0; x < precip.cols; x++) {
      const v = precip.grid[y * precip.cols + x];
      let c;
      if (v === precip.noCov || v === 0)      c = [0, 0, 0, 0];
      else if (v === precip.bad || v === precip.apd || v === precip.att) c = [0,0,0,0];
      else c = palette[v] || [0, 0, 0, 0];
      const o = (y * precip.cols + x) * 4;
      img.data[o]=c[0]; img.data[o+1]=c[1]; img.data[o+2]=c[2]; img.data[o+3]=c[3];
    }
  }
  ctx.putImageData(img, 0, 0);
  return cnv;
}

// Custom Leaflet layer: a rotated affine-transformed canvas of the precip
// grid. The grid's 3 anchor corners are projected via gridPointToLatLon
// each redraw; the canvas context's setTransform handles the rotation +
// scale + translation in one matrix multiply.
const RotatedCanvasLayer = L.Layer.extend({
  initialize(srcCanvas, geo, gridCols, gridRows) {
    this._src = srcCanvas;
    this._geo = geo;       // {trpLat, trpLon, xOffsetM, yOffsetM, dxM, dyM, rotationDeg}
    this._gw = gridCols;
    this._gh = gridRows;
  },
  onAdd(map) {
    this._map = map;
    if (!this._canvas) {
      const c = L.DomUtil.create("canvas", "leaflet-zoom-animated");
      c.style.pointerEvents = "none";
      c.style.willChange = "transform";
      this._canvas = c;
    }
    map.getPanes().overlayPane.appendChild(this._canvas);
    map.on("viewreset zoom move zoomend moveend resize", this._reset, this);
    this._reset();
  },
  onRemove() {
    L.DomUtil.remove(this._canvas);
    this._map.off("viewreset zoom move zoomend moveend resize", this._reset, this);
  },
  _gridCornerLatLon(col, row) {
    const g = this._geo;
    const xm = g.xOffsetM + col * g.dxM;
    const ym = g.yOffsetM + row * g.dyM;
    return gridPointToLatLon(g.trpLat, g.trpLon, xm, ym, g.rotationDeg);
  },
  _reset() {
    if (!this._map || !this._canvas) return;
    const map = this._map;
    const size = map.getSize();
    const c = this._canvas;
    c.width = size.x; c.height = size.y;
    // Position the canvas at the map's current top-left corner.
    const topLeftPt = map.containerPointToLayerPoint([0, 0]);
    L.DomUtil.setPosition(c, topLeftPt);
    const ctx = c.getContext("2d");
    ctx.clearRect(0, 0, c.width, c.height);
    // ITWS grid convention: grid (0,0) is the SW corner with +y = north.
    // Image (canvas) convention: pixel (0,0) is the TOP-left with +y = down.
    // So we map image pixel (col, row) -> grid (col, gh - row).
    //   image (0,    0)     -> grid (0,  gh)   = NW corner
    //   image (gw,   0)     -> grid (gw, gh)   = NE corner
    //   image (0,    gh)    -> grid (0,  0)    = SW corner
    const pNW = this._gridCornerLatLon(0, this._gh);
    const pNE = this._gridCornerLatLon(this._gw, this._gh);
    const pSW = this._gridCornerLatLon(0, 0);
    const sNW = map.latLngToContainerPoint(pNW);
    const sNE = map.latLngToContainerPoint(pNE);
    const sSW = map.latLngToContainerPoint(pSW);
    // Affine from image-pixel (px, py) to screen (sx, sy):
    //   (0, 0)   -> sNW
    //   (gw, 0)  -> sNE
    //   (0, gh)  -> sSW
    const a = (sNE.x - sNW.x) / this._gw;
    const b = (sNE.y - sNW.y) / this._gw;
    const cM = (sSW.x - sNW.x) / this._gh;
    const d = (sSW.y - sNW.y) / this._gh;
    const e = sNW.x;
    const f = sNW.y;
    ctx.setTransform(a, b, cM, d, e, f);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this._src, 0, 0);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  },
});

let _wxMap = null, _wxMapAirport = null;
let _ovMap = null, _ovMarkers = null;   // national ITWS site map (default dashboard view)
// The map fills whatever height the window leaves, so it has to re-measure when the window changes.
window.addEventListener("resize", () => _ovMap && _ovMap.invalidateSize());

// Build/refresh the national overview: one marker per ITWS site (reuses the same OSM dark tiles
// and yellow marker style as the per-airport weather map). Click a marker → open its dashboard.
function renderOverview() {
  const el = document.getElementById("ovMap");
  if (!el) return;
  const sites = state.airports.filter(a => a.airport !== "ALL" && a.lat != null && a.lon != null);
  const cnt = document.getElementById("ovCount");
  if (cnt) cnt.textContent = `${sites.length} terminal areas`;
  if (!_ovMap) {
    _ovMap = L.map(el, { center: [39, -96], zoom: 4, minZoom: 3, maxZoom: 10,
      zoomControl: true, attributionControl: true, worldCopyJump: true });
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap | ITWS via SWIM", maxZoom: 19,
    }).addTo(_ovMap);
    _ovMarkers = L.layerGroup().addTo(_ovMap);
  }
  _ovMarkers.clearLayers();
  const pts = [];
  for (const a of sites) {
    pts.push([a.lat, a.lon]);
    L.circleMarker([a.lat, a.lon], {
      radius: 5, color: "#fff", weight: 1.5, fillColor: "#cccc44", fillOpacity: 1,
    }).addTo(_ovMarkers)
      .bindTooltip(`<b>${a.airport}</b> &middot; ${a.products.length}p`, { direction: "top" })
      .on("click", () => loadAirport(a.airport));
  }
  if (pts.length && !_ovMap._fitOnce) { _ovMap.fitBounds(pts, { padding: [30, 30], maxZoom: 6 }); _ovMap._fitOnce = true; }
  setTimeout(() => _ovMap && _ovMap.invalidateSize(), 0);
}

// Return from an airport dashboard to the national site map.
function showOverview() {
  state.selected = null;
  document.getElementById("dashContent").style.display = "none";
  document.getElementById("dashEmpty").style.display = "";
  history.replaceState({}, "", "/itws");
  for (const el of document.querySelectorAll(".ap-row")) el.classList.remove("active");
  renderOverview();
}
function paintWeatherMap(precip, sm, airport) {
  if (!precip?.geo) return;
  const el = document.getElementById("wxMap");
  if (!el) return;
  // The dashboard re-renders every update, so the map element is new each time. Rebuild the Leaflet
  // map, but keep the current pan/zoom when it is still the same airport. Only a fresh load or an
  // airport switch re-fits the view.
  const keepView = _wxMap && _wxMapAirport === airport
    ? { center: _wxMap.getCenter(), zoom: _wxMap.getZoom() } : null;
  if (_wxMap) { _wxMap.remove(); _wxMap = null; }
  _wxMapAirport = airport;
  _wxMap = L.map(el, {
    center: [precip.geo.trpLat, precip.geo.trpLon],
    zoom: 8, minZoom: 5, maxZoom: 12, zoomControl: true,
    attributionControl: true,
  });
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution: "&copy; OpenStreetMap | ITWS via SWIM",
    maxZoom: 19,
  }).addTo(_wxMap);

  // Precip overlay
  const srcCnv = buildPrecipCanvas(precip);
  new RotatedCanvasLayer(srcCnv, precip.geo, precip.cols, precip.rows).addTo(_wxMap);

  // Airport TRP marker
  L.circleMarker([precip.geo.trpLat, precip.geo.trpLon], {
    radius: 6, color: "#fff", weight: 2, fillColor: "#cccc44", fillOpacity: 1,
  }).addTo(_wxMap).bindTooltip("TRP", { permanent: false });

  // Storm cells (if SM SEP product present)
  if (sm?.storms?.length) {
    for (const s of sm.storms) {
      const [lat, lon] = gridPointToLatLon(sm.trpLat, sm.trpLon, s.x, s.y, sm.rotationDeg);
      // Cell marker color by NWS level
      const nwsColor = ["#333", "#00b050", "#00ff00", "#ffff00", "#ff8000", "#ff0000", "#ff00ff"];
      const col = nwsColor[Math.max(0, Math.min(6, s.maxNws))];
      L.circleMarker([lat, lon], {
        radius: 5, color: col, weight: 2, fillColor: col, fillOpacity: 0.7,
      }).addTo(_wxMap).bindTooltip(`Storm ${s.id} L${s.maxNws}`);
      // Motion vector — draw 10-minute extrapolation arrow
      const speed = Math.hypot(s.vx, s.vy);
      if (speed > 0.5) {
        // 10 min projection: vx/vy in knots × 10 min × 1852 m/nm / 60 min/h
        const dxM = s.vx * 10 / 60 * 1852;
        const dyM = s.vy * 10 / 60 * 1852;
        const [lat2, lon2] = gridPointToLatLon(sm.trpLat, sm.trpLon, s.x + dxM, s.y + dyM, sm.rotationDeg);
        L.polyline([[lat, lon], [lat2, lon2]], {
          color: col, weight: 2, opacity: 0.85, dashArray: "4,4",
        }).addTo(_wxMap);
      }
      // Forecast contour polylines
      for (const con of s.contours || []) {
        for (const seg of con.segs) {
          const path = seg.map(([px, py]) =>
            gridPointToLatLon(sm.trpLat, sm.trpLon, px, py, sm.rotationDeg));
          L.polyline(path, {
            color: col, weight: 1.5, opacity: 0.5,
            dashArray: con.extrapMin > 0 ? "2,3" : null,
          }).addTo(_wxMap);
        }
      }
    }
  }

  // Auto-fit to cover the precip grid (with some padding)
  const cornerNW = gridPointToLatLon(precip.geo.trpLat, precip.geo.trpLon,
    precip.geo.xOffsetM, precip.geo.yOffsetM, precip.geo.rotationDeg);
  const cornerSE = gridPointToLatLon(precip.geo.trpLat, precip.geo.trpLon,
    precip.geo.xOffsetM + precip.cols * precip.geo.dxM,
    precip.geo.yOffsetM + precip.rows * precip.geo.dyM,
    precip.geo.rotationDeg);
  if (keepView) _wxMap.setView(keepView.center, keepView.zoom, { animate: false });
  else _wxMap.fitBounds([cornerNW, cornerSE], { padding: [10, 10] });
}

function paintPrecip(precip) {
  if (!precip) return;
  const cnv = document.getElementById("precipCanvas");
  if (!cnv) return;
  const ctx = cnv.getContext("2d");
  const img = ctx.createImageData(precip.cols, precip.rows);
  const palette = {
    0: [10, 10, 10, 255],
    1: [0, 176, 80, 255], 2: [0, 255, 0, 255],
    3: [255, 255, 0, 255], 4: [255, 128, 0, 255],
    5: [255, 0, 0, 255], 6: [255, 0, 255, 255],
  };
  for (let y = 0; y < precip.rows; y++) {
    for (let x = 0; x < precip.cols; x++) {
      const v = precip.grid[y * precip.cols + x];
      let c;
      if (v === precip.noCov) c = [50, 50, 50, 255];
      else if (v === precip.bad) c = [80, 0, 80, 255];
      else if (v === precip.apd) c = [40, 40, 60, 255];
      else if (v === precip.att) c = [60, 60, 40, 255];
      else c = palette[v] || [25, 25, 25, 255];
      const o = (y * precip.cols + x) * 4;
      img.data[o]=c[0]; img.data[o+1]=c[1]; img.data[o+2]=c[2]; img.data[o+3]=c[3];
    }
  }
  ctx.putImageData(img, 0, 0);
}

function renderProductsCard(airport) {
  const list = state.byAirport.get(airport);
  if (!list) return "";
  const items = [];
  for (const [, msgs] of list) for (const m of msgs) items.push(m);
  items.sort((a, b) => a.productType.localeCompare(b.productType) || (a.subId || "").localeCompare(b.subId || ""));
  return `
    <div class="card span12">
      <h3>ALL ${items.length} PRODUCTS</h3>
      <div class="products-list">
        ${items.map(m => `<div class="product-row">
          <span class="pname">${m.productType}${m.subId ? ` · <span style="color:var(--accent)">${m.subId}</span>` : ""}</span>
          <span class="pmeta">${ago(new Date(m.receivedAt))} · ${m.xmlSize}B ·
            <a href="/api/itws/raw-by-key?key=${encodeURIComponent(m.key)}" target="_blank">XML ↗</a></span>
        </div>`).join("")}
      </div>
    </div>`;
}

// ───────── Dashboard build ──────────────────────────
async function loadAirport(airport) {
  state.selected = airport;
  $("dashEmpty").style.display = "none";
  $("dashContent").style.display = "block";
  if (!$("dashContent").innerHTML) {
    $("dashContent").innerHTML = `<div class="empty">Loading ${airport}…</div>`;
  }

  let data;
  try {
    data = await fetch(`/api/itws/airport/${encodeURIComponent(airport)}`).then(r => r.json());
  } catch (e) {
    $("dashContent").innerHTML = `<div class="empty">Failed to load ${airport}</div>`;
    return;
  }

  const byType = new Map();
  for (const m of data.products) {
    if (!byType.has(m.productType)) byType.set(m.productType, []);
    byType.get(m.productType).push(m);
  }
  state.byAirport.set(airport, byType);

  const findXml = (type) => {
    const list = byType.get(type);
    return list && list.length ? list[0].rawXml : null;
  };

  const alerts = (() => { const x = findXml("Configured Alerts Product"); return x ? parseAlerts(x) : null; })();
  const graphics = (() => { const x = findXml("Terminal Weather Graphics Product"); return x ? parseGraphics(x) : null; })();
  const twxText = (() => { const x = findXml("Terminal Weather Text Normal Product"); return x ? parseTwxText(x) : null; })();
  const ap = (() => { const x = findXml("AP Status"); return x ? parseApStatus(x) : null; })();
  const sm = (() => {
    const x = findXml("SM SEP TRACON Product") || findXml("SM SEP 5nm Product");
    return x ? parseSmSep(x) : null;
  })();
  const itws = (() => { const x = findXml("ITWS Status Information"); return x ? parseItwsStatus(x) : null; })();
  const fcst = (() => { const x = findXml("Forecast Accuracy Product"); return x ? parseForecast(x) : null; })();
  const precip = (() => {
    const x = findXml("Precipitation TRACON Product") || findXml("Precipitation 5nm Product");
    return x ? parsePrecip(x) : null;
  })();

  // History (24h trends) is captured server-side. Fetch in parallel with re-render.
  // The METAR is only wanted when ITWS isn't sending wind for this site.
  const [, metar] = await Promise.all([
    fetchHistory(airport),
    alerts ? Promise.resolve(null) : fetchMetar(airport),
  ]);

  $("dashContent").innerHTML = `
    <div class="grid">
      ${renderSiteBanner(airport, byType, sm, precip, metar)}
      ${alerts ? renderWindCard(alerts) : renderMetarWindCard(airport, metar)}
      ${renderWindHistoryCard()}
      ${renderRunwayWindsCard(alerts)}
      ${renderStatusCard(alerts, ap, itws)}
      ${renderStormCard(sm)}
      ${renderAlertsCard(alerts)}
      ${renderRibbonCard(alerts)}
      ${renderRadarsCard(ap)}
      ${renderForecastCard(fcst)}
      ${renderStormTrendCard()}
      ${renderPrecipTrendCard()}
      ${renderHazardCard(graphics, twxText)}
      ${renderWeatherMapCard(precip, sm)}
      ${renderPrecipCard(precip)}
      ${renderProductsCard(airport)}
    </div>`;

  if (precip) paintPrecip(precip);
  // Leaflet needs an active DOM container; tear down/build after the
  // dashboard innerHTML replace is committed.
  if (precip?.geo) requestAnimationFrame(() => paintWeatherMap(precip, sm, airport));
  for (const el of document.querySelectorAll(".ap-row")) {
    el.classList.toggle("active", el.dataset.ap === airport);
  }
  history.replaceState({}, "", `/itws/${airport}`);
}

// ───────── Airport list / polling / WS ──────────────
function renderAirports() {
  const html = state.airports
    .filter(a => a.airport !== "ALL" && a.airport !== "000")
    .sort((a, b) => a.airport.localeCompare(b.airport))
    .map(a => `<div class="ap-row${state.selected === a.airport ? " active" : ""}" data-ap="${a.airport}">
      <span class="n">${a.airport}</span><span class="c">${a.products.length}p</span></div>`)
    .join("");
  $("airportsList").innerHTML = html;
  for (const el of document.querySelectorAll(".ap-row")) {
    el.onclick = () => loadAirport(el.dataset.ap);
  }
}

let ws = null;
function connectWs() {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  ws = new WebSocket(proto + "//" + location.host + "/itws/ws");
  ws.onopen = () => { $("conn").textContent = "LIVE"; $("conn").className = "conn ok"; };
  ws.onclose = () => {
    $("conn").textContent = "DISCONNECTED";
    $("conn").className = "conn bad";
    setTimeout(connectWs, 5000);
  };
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.type === "update") {
      state.latestByKey.set(m.data.key, m.data);
      if (state.selected && m.data.site === state.selected) scheduleRefresh();
    } else if (m.type === "snapshot") {
      for (const item of m.data) state.latestByKey.set(item.key, item);
    }
  };
}
let refreshTimer = null;
function scheduleRefresh() {
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    if (state.selected) loadAirport(state.selected);
  }, 1500);
}
async function pollOverview() {
  try {
    const [stats, airports] = await Promise.all([
      fetch("/api/itws/stats").then(r => r.json()),
      fetch("/api/itws/airports").then(r => r.json()),
    ]);
    $("msgCount").textContent = stats.messageCount.toLocaleString();
    $("prodCount").textContent = stats.productTypeCount;
    $("siteCount").textContent = stats.siteCount;
    $("latestCount").textContent = stats.latestCount;
    state.airports = airports;
    renderAirports();
    if (!state.selected) renderOverview();   // keep the national map fresh while it's the visible view
  } catch (e) { /* ignore */ }
}

// ───────── Bootstrap ────────────────────────────────
{
  const m = location.pathname.match(/^\/itws\/([A-Za-z0-9]+)\/?$/);
  if (m) state.selected = m[1].toUpperCase();
}
document.getElementById("ovBtn").onclick = showOverview;
connectWs();
pollOverview().then(() => { if (state.selected) loadAirport(state.selected); });
SwimLive.every(pollOverview, 10000);
SwimLive.every(() => { if (state.selected) loadAirport(state.selected); }, 30000);
