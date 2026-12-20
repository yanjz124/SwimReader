// ─────────────────────────────────────────────────────────────────────────────
// STARS System Status Area (SSA) — Phase 7.
//
// Sources of truth:
//   • scope/RadarWindow.cs:2942-3060   — RenderStatus, line-by-line content
//   • scope/RadarWindow.cs:747-752     — StatusArea TransparentLabel
//   • CRC docs § System Status Area    — taxonomy: time, weather, network,
//                                        altitude filters, beacon select,
//                                        SPCs, quick-look, CRDA info
//
// Content lines, in WPF order:
//   1. HHmm/ss + timeSyncInd + altimeter         (RenderStatus:2947)
//   2. ATIS [0..9]                                (:2950-2956)
//   3. SelectedBeaconCodes (space-separated)      (:2959-2966)
//   4. "{Range}NM PTL: {PTLLength}"               (:2967)
//   5. Altitude filter row                        (:2968)
//   6. INTRAIL ON: {ATPA volumes}                 (:2970-2986)
//   7. INTRAIL 2.5 ON: {volumes}
//   8. METAR pressure line for each station       (:2993+)
// ─────────────────────────────────────────────────────────────────────────────

const SSA = {
  // Mirrors RadarWindow.cs:1042-1057 — atises (char[10]) + gentexts (string[10]).
  atises: new Array(10).fill(null),
  gentexts: new Array(10).fill(null),
  // SelectedBeaconCodes — RadarWindow.cs:1058 (List<string>). Written by F B
  // command in preview.js.
  selectedBeaconCodes: [],
  // METAR cache — port-only (DGScope fetches via Weather.cs MetarRequester).
  metars: new Map(),                     // ICAO → { pressure, raw }
  altimeter: null,                       // primary station altimeter for header
  // timesync.Synchronized — RadarWindow.cs:2978. Set from /api/time-sync.
  timeSynchronized: true,
  replayTime: null,                      // ISO string while replaying an incident; null = live clock
};

// METAR fetcher — populates the SSA altimeter stations from the selected area's
// ssaAirports (e.g. RDU), plus the header altimeter (RadarWindow.cs:2947).
// /api/metars?ids= batches them into one aviationweather.gov (AWC) request.
function ssaStations() {
  const override = (new URLSearchParams(location.search)).get("metar");
  if (override) return override.split(",").map(s => s.trim()).filter(Boolean);
  // scope.js's own state (window.starsScopeState) holds the area + profile stations;
  // window.starsState is a different object (ATPA, min seps) and never had them.
  const st = window.starsScopeState || {};
  // STARS v2: the loaded DGScope profile's <AltimeterStations> drive the SSA (DGScope's source).
  const prof = st.profileAltimeters;
  if (Array.isArray(prof) && prof.length) return prof;
  const ap = st.area?.ssaAirports;
  if (Array.isArray(ap) && ap.length) return ap;
  if (st.facilityHomeStation) return [st.facilityHomeStation];
  return [];
}
const toIcao = s => (s.length === 3 ? "K" + s : s).toUpperCase();
// Parse one raw METAR line → { icao, pressure } (pressure null when it has no A/Q group).
function parseMetar(line) {
  const t = line.trim().replace(/^(METAR|SPECI)\s+/, "");
  const icao = (t.match(/^([A-Z0-9]{4})\s+\d{6}Z/) || [])[1];
  if (!icao) return null;                       // not a METAR (error page etc.) — WeatherService IsValid
  const a = t.match(/\bA(\d{4})\b/), q = t.match(/\bQ(\d{4})\b/);
  let pressure = null;
  if (a)      pressure = parseInt(a[1], 10) / 100;          // A2986 = 29.86 inHg
  else if (q) pressure = parseInt(q[1], 10) * 0.029530;     // hPa → inHg
  return { icao, pressure, raw: line.trim() };
}
// All stations in ONE request: /api/metars batches them into a single aviationweather.gov (AWC)
// call, cached server-side. Returns null when the fetch failed (keep the previous table).
async function fetchMetars(stations) {
  try {
    const ids = [...new Set(stations.map(s => String(s).toUpperCase()))].join(",");
    const r = await fetch(`/api/metars?ids=${encodeURIComponent(ids)}`);
    if (!r.ok) return null;
    const out = new Map();
    for (const line of (await r.text()).split(/\r?\n/)) {
      const m = parseMetar(line);
      if (m && !out.has(m.icao)) out.set(m.icao, m);   // AWC lists newest first
    }
    return out;
  } catch { return null; }
}
async function pollMetars() {
  const stations = ssaStations();
  if (!stations.length) return false;          // facility not loaded yet
  // Per WeatherService.Altimeter (WeatherService.cs:51-83): sum all valid
  // station pressures, divide by count of pressures that parsed. Default
  // 29.92 when none.
  //
  // The table shows ONLY the current AltimeterStations (WeatherService.Metars filters parsed
  // metars by `AltimeterStations.Contains(ICAO)`, cs:42), so it's rebuilt from each poll. A valid
  // METAR with no altimeter group still lists its station, as "00.00" (RadarWindow.cs
  // RenderStatus), but is left out of the header average (cs:61-65 decrements the count).
  const got = await fetchMetars(stations);
  if (!got) return false;
  const next = new Map();
  let sum = 0, count = 0;
  for (const s of stations) {
    const id = String(s).toUpperCase();
    const r = got.get(toIcao(id)) ||
      (id.length === 3 ? got.get("P" + id) || got.get("PA" + id.slice(1)) || got.get("PH" + id.slice(1)) : null);
    if (!r) continue;
    next.set(r.icao, { pressure: r.pressure, raw: r.raw });
    if (r.pressure != null && Number.isFinite(r.pressure)) { sum += r.pressure; count++; }
  }
  SSA.metars = next;
  SSA.altimeter = (count > 0) ? (sum / count) : 29.92;
  return true;
}

// Boot loop: keep retrying every 3s until we get the first successful poll
// (i.e. until starsState.area has populated and at least one airport returned
// a parseable METAR). Once we have data, fall back to the 5-minute cadence
// matching the publish frequency of METAR. Without this, an empty first poll
// would leave the SSA stuck on "00.00 …" for 5 full minutes after page load.
async function startMetarPoll() {
  let ready = false;
  while (!ready) {
    ready = await pollMetars();
    if (!ready) await new Promise(r => setTimeout(r, 3000));
  }
  setInterval(pollMetars, 5 * 60 * 1000);
}

function mountSsa() {
  const el = document.createElement("div");
  el.id = "ssa";
  el.style.cssText = `
    position:fixed;
    left:20px; top:120px;   /* below the DCB, nudged in for breathing room; StatusAreaLocation overrides */
    background:transparent;
    color:#0f0;
    font-family:FixedDemiBold, ui-monospace, monospace; font-size:12px;
    padding:4px 8px; min-width:200px;
    z-index:17;
    white-space:pre; line-height:1.3;
    pointer-events:auto; user-select:none;
  `;
  el.draggable = false;
  document.body.appendChild(el);

  setInterval(refreshSsa, 1000);
  refreshSsa();
  startMetarPoll();

  // PrefSet.StatusAreaLocation = where the user dragged this. DGScope cs:3080
  // anchors it BOTTOM-LEFT, so save bottom-anchored too — restoreSsaLocation
  // will reverse the height offset on next load.
  makeDraggable(el, (x, y) => {
    const h = el.getBoundingClientRect().height || 0;
    prefSet.StatusAreaLocation = { X: x, Y: y + h };
  });
}

function makeDraggable(el, onMove) {
  let dragging = false, ox = 0, oy = 0;
  el.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    if (e.shiftKey) {
      // Shift+drag moves the panel — leaves plain click for STARS commands.
      dragging = true;
      const r = el.getBoundingClientRect();
      ox = e.clientX - r.left;
      oy = e.clientY - r.top;
      e.preventDefault();
    }
  });
  document.addEventListener("mousemove", (e) => {
    if (!dragging) return;
    const x = e.clientX - ox, y = e.clientY - oy;
    el.style.left = x + "px";
    el.style.top = y + "px";
    onMove(x, y);
  });
  document.addEventListener("mouseup", () => { dragging = false; });
}

// Restore from PrefSet (saved location) if present.
// DGScope cs:3080 anchors StatusLocation as BOTTOM-LEFT
// (`StatusArea.LocationF = (StatusLocation.X, StatusLocation.Y - SizeF.Height)`).
// Our CSS positions use top-left. Translate by subtracting the SSA's
// rendered height — defer to next animation frame to get the real height.
function restoreSsaLocation(el) {
  const l = prefSet.StatusAreaLocation;
  if (l && typeof l.X === "number") {
    el.style.left = l.X + "px";
    requestAnimationFrame(() => {
      const h = el.getBoundingClientRect().height || 0;
      el.style.top = (l.Y - h) + "px";
    });
  }
}

function refreshSsa() {
  const el = document.getElementById("ssa");
  if (!el) return;
  const lines = [];

  // RenderStatus — RadarWindow.cs:2947 verbatim:
  //   CurrentTime.ToString("HHmm/ss") + timesyncind + wx.Altimeter.Value.ToString("00.00")
  // No TCP line, no other prefix lines. DGScope simply does not display a
  // signed-on TCP in the SSA — that earlier addition was invented; removed.
  // During incident replay the clock shows the REPLAY time (SSA.replayTime, set from the ReplayBar's
  // onTime), so it matches the traffic on screen; live otherwise.
  const _rt = SSA.replayTime ? new Date(SSA.replayTime) : null;
  const d = (_rt && !isNaN(_rt)) ? _rt : new Date();
  const hhmm = String(d.getUTCHours()).padStart(2, "0") + String(d.getUTCMinutes()).padStart(2, "0");
  const ss = String(d.getUTCSeconds()).padStart(2, "0");
  const syncInd = SSA.timeSynchronized ? " " : "*";
  // wx.Altimeter.Value defaults to 29.92 (WeatherService.cs:172) when no
  // METARs are loaded; we use the same fallback instead of "00.00" so the
  // SSA never shows a value that's outside the realistic 28-31 inHg range.
  const altInHg = (SSA.altimeter != null) ? SSA.altimeter : 29.92;
  // Weather level status, TI 6191.409 Table 2-15 field D (cyan): the levels the radar is reporting,
  // those enabled for display in parentheses, e.g. "1 (2) (3) 5 6". Shown once NEXRAD has a volume.
  const avail = window.Nexrad?.availableLevels?.() | 0;
  if (avail) {
    const on = window.starsState?.wxLevels || [];
    const txt = [1, 2, 3, 4, 5, 6].filter(n => avail & (1 << (n - 1)))
      .map(n => on[n - 1] ? `(${n})` : `${n}`).join(" ");
    const b = (prefSet.Brightness.Lists ?? 100) / 100;
    lines.push({ html: `<span style="color:rgb(0,${(255 * b) | 0},${(255 * b) | 0})">${escapeHtml(txt)}</span>` });
  }
  lines.push(`${hhmm}/${ss}${syncInd}${altInHg.toFixed(2)}`);

  // Line 2..N — ATIS
  for (let i = 0; i < 10; i++) {
    if (SSA.atises[i]) {
      const suf = SSA.gentexts[i] ? " " + SSA.gentexts[i] : "";
      lines.push(`${SSA.atises[i]}${suf}`);
    }
  }

  // Selected beacon codes
  if (SSA.selectedBeaconCodes.length) lines.push(SSA.selectedBeaconCodes.join(" "));

  // Active SPC codes — TI 6191.409 Rev 30 Fig. 2-24 field I, "HJ RF EM LL MI", in red (primary: HJ RF
  // EM LL) or yellow (secondary: MI and other adapted codes). CRC shows the same line in red
  // ("The red RF EM line"). One entry per code in effect anywhere on the scope.
  const spcs = activeSpcCodes();
  if (spcs.length) {
    const b = prefSet.Brightness.Lists / 100;
    lines.push({ html: spcs.map(c => {
      const rgb = PRIMARY_SPCS.has(c) ? [255, 0, 0] : [255, 255, 0];
      return `<span style="color:rgb(${rgb.map(v => (v * b) | 0).join(",")})">${escapeHtml(c)}</span>`;
    }).join(" ") });
  }

  // System off indicators — field J ("MSAW CA ZONE"): MSAW (F V M I), CA and MCI (<CA> A I,
  // <CA> M I, §8.1-8.2), and "CA INHIB <TCP>" at this position after <CA> C (§7.13).
  const off = [];
  if (window.starsState?.MSAWActive === false) off.push("MSAW");
  off.push(...(window.StarsCaInhibit?.ssaOff((window.ownTcp?.() || "").trim().toUpperCase()) || []));
  if (off.length) lines.push(off.join(" "));

  // Range + PTL — format from RadarWindow.cs:2967 ((int) cast truncates toward zero).
  lines.push(`${Math.trunc(prefSet.Range)}NM PTL: ${prefSet.PTLLength.toFixed(1)}`);

  // Altitude filter — WPF ToFilterAltitudeString format.
  lines.push(`${fa(prefSet.AltitudeFilterUnAssociatedMin)} ${fa(prefSet.AltitudeFilterUnAssociatedMax)} U ` +
             `${fa(prefSet.AltitudeFilterAssociatedMin)} ${fa(prefSet.AltitudeFilterAssociatedMax)} A`);

  // INTRAIL (RenderStatus order: after the altitude filter, before METARs).
  // Reads window.starsState.ATPA — single source of truth, written by the
  // F 2 ATPA command (preview.js). Mirrors RadarWindow.cs:3001-3019:
  // emit "INTRAIL ON: …" when ATPA.Active and the volume is Active,
  // then "INTRAIL 2.5 ON: …" for active 2.5nm-enabled volumes.
  const atpa = window.starsState && window.starsState.ATPA;
  if (atpa && atpa.Active && Array.isArray(atpa.Volumes)) {
    const onVols = atpa.Volumes.filter(v => v.Active);
    if (onVols.length) {
      lines.push(`INTRAIL ON: ${onVols.map(v => v.VolumeId).join(" ")}`);
      const t25 = onVols.filter(v => v.TwoPointFiveEnabled && v.TwoPointFiveActive);
      if (t25.length) lines.push(`INTRAIL 2.5 ON: ${t25.map(v => v.VolumeId).join(" ")}`);
    }
  }

  // TCW/TDW OFF indicators — field R, "TW OFF: ADS" (TI 6191.409 Rev 30 Table 2-19). Only the
  // ADS-B indicators (F A D S *) can be turned off per display here.
  const twOff = [];
  if (prefSet.AdsbIndicatorsInhibited) twOff.push("ADS");
  if (twOff.length) lines.push("TW OFF: " + twOff.join(" "));

  // METAR altimeters — DGScope packs 3 stations per line (RadarWindow.cs:3019-3028).
  const sorted = [...SSA.metars.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  let metarRow = [];
  for (const [icao, m] of sorted) {
    const station = (icao.length === 4 && icao[0] === "K") ? icao.slice(1) : icao;
    metarRow.push(`${station} ${m.pressure != null ? m.pressure.toFixed(2) : "00.00"}`);
    if (metarRow.length === 3) { lines.push(metarRow.join(" ")); metarRow = []; }
  }
  if (metarRow.length) lines.push(metarRow.join(" "));

  // Quick Look TCPs — the LAST block in RenderStatus (cs:3040, after METAR/FPS).
  const ql = prefSet.QuickLookedTCPs || [];
  if (ql.length > 0) lines.push("QL: " + ql.join(" "));

  el.innerHTML = lines.map(l => (typeof l === "string" ? escapeHtml(l) : l.html)).join("<br>");
  // RadarWindow.cs:2943: StatusArea.ForeColor = AdjustedColor(DataBlockColor,
  // Brightness.Lists). DataBlockColor is the configured green; brightness
  // multiplies linearly. No bold, no shadow.
  const b = prefSet.Brightness.Lists / 100;
  el.style.color = `rgb(0, ${(255 * b) | 0}, 0)`;
  el.style.fontSize = (prefSet.CharSize?.Lists ?? 12) + "px";

  const caList = renderLaCaMciList(el) || el;
  const mciEl = renderMciSuppList(caList) || caList;
  const zoneEl = renderCaZoneList(mciEl) || mciEl;
  const below = renderCoastList(renderHospitalList(zoneEl) || zoneEl);
  window.StarsRestrict?.renderLists();     // GEO RESTRICTIONS list + workstation notes (§6.6, §6.15)

  // Keep the preview (MCA) pinned just below the SSA so it follows when the SSA
  // grows/shrinks (e.g. signing on adds a TCP line) — otherwise the SSA grows
  // down OVER the preview and the typed text disappears. Stops tracking once the
  // user drags it (userMoved) or sets PreviewLocation by command.
  const mca = document.getElementById("mca");
  if (mca && !mca.dataset.userMoved && !prefSet.PreviewLocation) {
    const r = (below || el).getBoundingClientRect();
    mca.style.top = (r.bottom + 8) + "px";
    mca.style.left = r.left + "px";
    mca.style.bottom = "auto";
  }
}

// SPC codes in effect on any track: from the squawk (7500/7600/7700/7400/7777) and assigned by
// the controller (t._spc). Primary codes first in the manual's order, then the rest.
const SPC_BY_SQUAWK = { "7500": "HJ", "7600": "RF", "7700": "EM", "7400": "LL", "7777": "MI" };
const PRIMARY_SPCS = new Set(["HJ", "RF", "EM", "LL"]);
const SPC_ORDER = ["HJ", "RF", "EM", "LL", "MI"];
function activeSpcCodes() {
  const tracks = window.tracks;
  if (!tracks) return [];
  const seen = new Set();
  for (const t of tracks.values()) {
    const c = SPC_BY_SQUAWK[t.Squawk];
    if (c) seen.add(c);
    if (Array.isArray(t._spc)) for (const s of t._spc) seen.add(s);
  }
  const rank = c => { const i = SPC_ORDER.indexOf(c); return i < 0 ? SPC_ORDER.length : i; };
  return [...seen].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

// LA/CA/MCI list — TI 6191.409 Rev 30 §2.15.3, Figure 2-31 (DGScope's RenderLACAMCIList put the
// abbreviation first; the manual puts it last). One line per alert:
//   UAL1234     018            LA      ACID, Mode C altitude in hundreds (CST when coasting)
//   UAL6789*TWA278             CA      both ACIDs joined by "*"
//   TWA987*2312                MCI     the intruder's beacon code in place of an ACID
// Most recent alert event at the top. A flight is listed only while its full data block is shown
// at this position. The title follows which alert functions are enabled: "LA/CA/MCI", or
// "CA/MCI" with MSAW inhibited (CA and MCI are not switchable here). Hidden when empty.
// The list cannot be resized (§2.15.3); F7 T M moves it (§4.9.6).
const _alertSince = new Map();      // alert key -> scope time first seen
function lacamciId(t) {
  const fp = window.trackToFp && window.trackToFp.get(t.Guid);
  if (fp && fp.Callsign) return String(fp.Callsign).trim().toUpperCase();
  return t.Squawk ? String(t.Squawk).padStart(4, "0") : "    ";
}
function lacamciFdb(t) {
  const fp = window.trackToFp && window.trackToFp.get(t.Guid);
  return typeof window.dataBlockMode !== "function" || window.dataBlockMode(t, fp) === "FDB";
}
function lacamciAlt(t) {
  if (typeof window.isCoasting === "function" && window.isCoasting(t)) return "CST";
  const alt = t.Altitude?.Value;
  return alt != null ? String(Math.max(0, Math.trunc(alt / 100))).padStart(3, "0") : "XXX";
}
function lacamciEntries() {
  const tracks = window.tracks;
  const out = [];
  if (!tracks) return out;
  const msawOn = window.starsState?.MSAWActive !== false;
  if (msawOn) {
    for (const t of tracks.values()) {
      if (!t._msaw || t._msawInhibited || !lacamciFdb(t)) continue;
      out.push({ key: "LA|" + t.Guid, text: `${lacamciId(t).padEnd(12)}${lacamciAlt(t).padEnd(15)}LA` });
    }
  }
  for (const [a, b, kind] of (window.caPairs || [])) {
    const ta = tracks.get(a) || tracks.get(String(a)), tb = tracks.get(b) || tracks.get(String(b));
    if (!ta || !tb) continue;
    if (!lacamciFdb(ta) && !lacamciFdb(tb)) continue;
    const abbr = kind === "MCI" ? "MCI" : "CA";
    out.push({ key: abbr + "|" + a + "|" + b, text: `${(lacamciId(ta) + "*" + lacamciId(tb)).padEnd(27)}${abbr}` });
  }
  const now = typeof window.scopeNow === "function" ? window.scopeNow() : Date.now();
  const live = new Set(out.map(e => e.key));
  for (const k of [..._alertSince.keys()]) if (!live.has(k)) _alertSince.delete(k);
  for (const e of out) { if (!_alertSince.has(e.key)) _alertSince.set(e.key, now); e.since = _alertSince.get(e.key); }
  out.sort((x, y) => y.since - x.since);
  return out;
}
function renderLaCaMciList(ssaEl) {
  let el = document.getElementById("lacamci");
  if (!el) {
    el = document.createElement("div");
    el.id = "lacamci";
    el.style.cssText = "position:fixed;background:transparent;font-family:FixedDemiBold, ui-monospace, monospace;" +
      "white-space:pre;line-height:1.3;padding:4px 8px;z-index:17;pointer-events:none;";
    document.body.appendChild(el);
  }
  // The list holds at most 50 entries (TI 6191.409 Rev 30 §2.15.3); newest first, so the oldest drop off.
  const rows = prefSet.ShowLACAMCIList !== false ? lacamciEntries().slice(0, 50) : [];
  if (!rows.length) { el.style.display = "none"; return null; }
  el.style.display = "";
  const title = window.starsState?.MSAWActive !== false ? "LA/CA/MCI" : "CA/MCI";
  el.innerHTML = [title, ...rows.map(r => r.text)].map(escapeHtml).join("<br>");
  const b = prefSet.Brightness.Lists / 100;
  el.style.color = `rgb(0, ${(255 * b) | 0}, 0)`;
  el.style.fontSize = (prefSet.CharSize?.Lists ?? 12) + "px";
  return placeList(el, "LaCaMciListLocation", ssaEl) ? null : el;
}

// MCI Suppression list — TI 6191.409 §7.17-7.19, Figure 7-4. One line per owned track whose MCI
// alerts are suppressed with <CA> M: ACID, its own beacon code, the suppressed code.
//   MCI SUPPRESSION
//   LOBO34 2234 0477
// Hidden when empty; F7 T Q Enter hides / shows it, F7 T Q + slew moves it.
function renderMciSuppList(aboveEl) {
  let el = document.getElementById("mcisupp");
  if (!el) {
    el = document.createElement("div");
    el.id = "mcisupp";
    el.style.cssText = "position:fixed;background:transparent;font-family:FixedDemiBold, ui-monospace, monospace;" +
      "white-space:pre;line-height:1.3;padding:4px 8px;z-index:17;pointer-events:none;";
    document.body.appendChild(el);
  }
  const rows = [];
  const tracks = window.tracks;
  for (const [g, code] of (window.StarsCaInhibit?.state.mci || [])) {
    const t = tracks?.get(g);
    if (!t) continue;
    const bcn = t.Squawk ? String(t.Squawk).padStart(4, "0") : "    ";
    rows.push(`${lacamciId(t).padEnd(7)} ${bcn} ${code}`);
  }
  if (!rows.length || prefSet.ShowMciSuppList === false) { el.style.display = "none"; return null; }
  el.style.display = "";
  el.innerHTML = ["MCI SUPPRESSION", ...rows].map(escapeHtml).join("<br>");
  const b = prefSet.Brightness.Lists / 100;
  el.style.color = `rgb(0, ${(255 * b) | 0}, 0)`;
  el.style.fontSize = (prefSet.CharSize?.Lists ?? 12) + "px";
  return placeList(el, "MciSuppListLocation", aboveEl) ? null : el;
}

// CA Suppression zone list — TI 6191.409 §4.9.14, Figure 4-10. Toggled with CA Q Q [apt], moved
// with CA Q Q + slew (§4.9.10).
function renderCaZoneList(aboveEl) {
  let el = document.getElementById("cazone");
  if (!el) {
    el = document.createElement("div");
    el.id = "cazone";
    el.style.cssText = "position:fixed;background:transparent;font-family:FixedDemiBold, ui-monospace, monospace;" +
      "white-space:pre;line-height:1.3;padding:4px 8px;z-index:17;pointer-events:none;";
    document.body.appendChild(el);
  }
  const lines = window.StarsCaInhibit?.zoneListLines();
  if (!lines) { el.style.display = "none"; return null; }
  el.style.display = "";
  el.innerHTML = lines.map(escapeHtml).join("<br>");
  const b = prefSet.Brightness.Lists / 100;
  el.style.color = `rgb(0, ${(255 * b) | 0}, 0)`;
  el.style.fontSize = (prefSet.CharSize?.Lists ?? 12) + "px";
  return placeList(el, "CaZoneListLocation", aboveEl) ? null : el;
}

// Hospital list — TI 6191.409 §7.6-7.7, Figure 7-2. MULTI FUNC T H Enter shows / hides it,
// + slew moves it; *<line#> Enter (§7.5) blinks one hospital and removes the list.
function renderHospitalList(aboveEl) {
  let el = document.getElementById("hosplist");
  if (!el) {
    el = document.createElement("div");
    el.id = "hosplist";
    el.style.cssText = "position:fixed;background:transparent;font-family:FixedDemiBold, ui-monospace, monospace;" +
      "white-space:pre;line-height:1.3;padding:4px 8px;z-index:17;pointer-events:none;";
    document.body.appendChild(el);
  }
  const lines = prefSet.ShowHospitalList ? (window.StarsEmergency?.hospitalLines(window.StarsEmergency.state.hospitals) || []) : [];
  if (!lines.length) { el.style.display = "none"; return null; }
  el.style.display = "";
  el.innerHTML = lines.map(escapeHtml).join("<br>");
  const b = prefSet.Brightness.Lists / 100;
  el.style.color = `rgb(0, ${(255 * b) | 0}, 0)`;
  el.style.fontSize = (prefSet.CharSize?.Lists ?? 12) + "px";
  return placeList(el, "HospitalListLocation", aboveEl) ? null : el;
}

// A list moved with F7 T (§4.9.6) keeps its top-left corner in prefSet[locKey] (screen px) and
// drops out of the stack under the SSA; otherwise it sits under the element above it.
// Returns true when the list was placed at a saved location.
function placeList(el, locKey, aboveEl) {
  const loc = prefSet[locKey];
  if (loc && typeof loc.X === "number") {
    el.style.left = loc.X + "px"; el.style.top = loc.Y + "px";
    return true;
  }
  const r = aboveEl.getBoundingClientRect();
  el.style.left = r.left + "px";
  el.style.top = (r.bottom + 4) + "px";
  return false;
}

// ── Tab line numbers — TI 6191.409 §2.15 General Rules 1-2 ──────────────────────────────────
// 0-99, shared by every flight list: an aircraft in two lists carries the same number in both.
// When all 100 are in use a new flight gets none until one frees up, and unnumbered
// Coast/Suspend entries are served first. Keyed by flight plan guid.
const TabLines = (function () {
  const byKey = new Map();    // key -> number
  const used = new Set();
  function get(key) {
    if (byKey.has(key)) return byKey.get(key);
    for (let n = 0; n < 100; n++) {
      if (!used.has(n)) { used.add(n); byKey.set(key, n); return n; }
    }
    return null;
  }
  function release(key) {
    if (!byKey.has(key)) return;
    used.delete(byKey.get(key)); byKey.delete(key);
  }
  function has(key) { return byKey.has(key); }
  function keyOf(n) { for (const [k, v] of byKey) if (v === n) return k; return null; }
  return { get, release, has, keyOf };
})();
window.TabLines = TabLines;

// ── Coast/Suspend list — TI 6191.409 Rev 30 §2.15.2, Figures 2-29 and 2-30, Table 2-23 ─────────────
// Coast phase 1 (symbol "#", "CST" for altitude) is drawn by scope.js. Phase 2: once a track has
// coasted for the total coast VSP (30 s, LOST_TARGET_MS) it leaves the display and, if this
// position owns it, its ACID and flight data go here. The entry goes away when the flight plan
// re-associates to a reporting track, or when the flight plan is terminated (deleted by the feed).
// Sorted by time added, most recent at the bottom. Columns: tab line number, ACID, status
// (C = coasting; S = suspended, which needs the Suspend Flight Plan command and is not built),
// beacon code, then altitude in hundreds, or "RDR" for a primary-only track.
// Our rule, not the manual's: an entry is dropped after COAST_LIST_MAX_MS even if the feed never
// deletes the flight plan, since TAIS does not always send the termination.
const COAST_TOTAL_MS = 30000;
const COAST_LIST_MAX_MS = 30 * 60000;
const coastEntries = new Map();     // fp guid -> {acid, beacon, alt, primary, trackGuid, added}
function coastNow() { return typeof window.scopeNow === "function" ? window.scopeNow() : Date.now(); }
function updateCoastList() {
  const tracks = window.tracks, t2fp = window.trackToFp, fps = window.flightPlans;
  const H = window.Handoff;
  if (!tracks || !t2fp || !H) return;
  const now = coastNow();
  const freshCallsigns = new Set();
  for (const t of tracks.values()) {
    if (now - (t.lastUpdate ?? t.lastPosUpdate ?? 0) > COAST_TOTAL_MS) continue;
    const fp = t2fp.get(t.Guid);
    const cs = (fp?.Callsign || t.Callsign || "").trim().toUpperCase();
    if (cs) freshCallsigns.add(cs);
  }
  // Phase 2 entries.
  if (H.me()) {
    for (const t of tracks.values()) {
      const fp = t2fp.get(t.Guid);
      if (!fp || !fp.Callsign || coastEntries.has(fp.Guid)) continue;
      const age = now - (t.lastUpdate ?? t.lastPosUpdate ?? 0);
      if (age <= COAST_TOTAL_MS) continue;
      if (t.IsOnGround) continue;
      if (!H.isOwned(t, fp)) continue;
      if (freshCallsigns.has(String(fp.Callsign).trim().toUpperCase())) continue;
      const alt = t.Altitude?.Value;
      coastEntries.set(fp.Guid, {
        acid: String(fp.Callsign).trim().toUpperCase(),
        beacon: t.Squawk ? String(t.Squawk).padStart(4, "0") : (fp.AssignedSquawk || ""),
        alt: alt != null ? String(Math.max(0, Math.trunc(alt / 100))).padStart(3, "0") : "",
        primary: !t.Squawk,
        trackGuid: t.Guid,
        added: now,
      });
      TabLines.get(fp.Guid);
    }
  }
  // Rule 2: unnumbered Coast/Suspend entries get the next free number before any other list.
  for (const g of coastEntries.keys()) if (!TabLines.has(g)) TabLines.get(g);
  // Removal: re-associated (the same flight reporting again), flight plan terminated, or aged out.
  for (const [g, e] of coastEntries) {
    const t = tracks.get(e.trackGuid);
    const back = (t && now - (t.lastUpdate ?? t.lastPosUpdate ?? 0) <= COAST_TOTAL_MS)
              || freshCallsigns.has(e.acid);
    const gone = fps && !fps.has(g);
    if (back || gone || now - e.added > COAST_LIST_MAX_MS) {
      coastEntries.delete(g); TabLines.release(g);
    }
  }
}
window.coastListEntries = () => [...coastEntries.entries()]
  .sort((a, b) => a[1].added - b[1].added)
  .map(([g, e]) => Object.assign({ fpGuid: g, tab: TabLines.has(g) ? TabLines.get(g) : null }, e));
function renderCoastList(aboveEl) {
  updateCoastList();
  let el = document.getElementById("coastlist");
  if (!el) {
    el = document.createElement("div");
    el.id = "coastlist";
    el.style.cssText = "position:fixed;background:transparent;font-family:FixedDemiBold, ui-monospace, monospace;" +
      "white-space:pre;line-height:1.3;padding:4px 8px;z-index:17;pointer-events:none;";
    document.body.appendChild(el);
  }
  const rows = window.coastListEntries();
  if (!rows.length || prefSet.ShowCoastList === false) { el.style.display = "none"; return aboveEl; }
  el.style.display = "";
  // §2.15: "If six flights are shown but nine are actually in the list, the indicator
  // 'MORE: 6/9' appears." There is no way to scroll. F7 T C <n> sets the size (§4.9.15).
  const size = Math.max(1, Math.min(100, prefSet.CoastListLines || 100));
  const lines = [];
  if (rows.length > size) lines.push(`MORE: ${size}/${rows.length}`);
  lines.push("COAST/SUSPEND LIST");
  for (const r of rows.slice(0, size)) {
    const tab = r.tab == null ? "  " : String(r.tab).padStart(2, " ");
    const alt = r.primary ? "RDR" : r.alt;
    lines.push(`${tab} ${r.acid.padEnd(8, " ")} C ${String(r.beacon).padEnd(4, " ")} ${alt}`.trimEnd());
  }
  el.innerHTML = lines.map(escapeHtml).join("<br>");
  const b = prefSet.Brightness.Lists / 100;
  el.style.color = `rgb(0, ${(255 * b) | 0}, 0)`;
  el.style.fontSize = (prefSet.CharSize?.Lists ?? 12) + "px";
  return placeList(el, "CoastListLocation", aboveEl) ? aboveEl : el;
}

function fa(altFt) {
  // ToFilterAltitudeString (RadarWindow.cs:3053-3060): negative → "N99",
  // else abs(altitude/100) as a 3-digit string (e.g. 99900 → "999").
  if (altFt == null) return "N99";
  if (altFt < 0) return "N99";
  return String(Math.abs(Math.trunc(altFt / 100))).padStart(3, "0");
}
function escapeHtml(s) {
  return String(s).replace(/[<>&]/g, c => ({"<":"&lt;",">":"&gt;","&":"&amp;"}[c]));
}

// External hooks: parts of scope.js or future METAR fetches can poke SSA state.
window.SSA = SSA;
window.mountSsa = mountSsa;
window.refreshSsa = refreshSsa;
window.pollMetars = pollMetars;   // scope.js re-polls after loading profile altimeter stations
