/* The names below are called from inline on*= attributes in HTML that this file builds as
   template-literal strings, so no static analysis can see the reference. `exported` tells
   ESLint they are entry points rather than dead code — without it no-unused-vars reports
   them and the only way to a clean run would be deleting working features. Keep this list
   in step with the markup; a name that stops being referenced should be deleted, not listed. */
/* exported closeFd, deleteCrrAircraft, deleteCrrGroupAllAircraft, deleteSelectedAltimeterStation, deleteSelectedWeatherStation, selectAltimeterStation, selectWeatherStation, setCrrColor */
// State
// ════════════════════════════════════════════════════════════════════════════
// Incident replay context: /eram/scope?incident={id}. In this mode the scope must NEVER open the
// live feed — if the replay can't start, live traffic under an incident URL looks exactly like a
// working replay (with a live clock), which is badly misleading.
const INCIDENT_ID = new URLSearchParams(location.search).get('incident') || '';
// True from the first line for any page that will end up in replay, whether from `#replay=` or an
// incident id. Gate live fetches on THIS, never on `replayActive` — that only becomes true once
// the ReplayBar has auto-started (a range fetch plus 500 ms later), and in the meantime the NEXRAD
// layer had already pulled a full screen of LIVE tiles over archived traffic. Same lesson the
// STARS scope learned with ReplayBar.isActive().
const REPLAY_PAGE = !!INCIDENT_ID
    || new URLSearchParams(location.hash.slice(1)).has('replay');
// Incident replay keeps its OWN facility/sector selection, stored per incident id. Reviewing an
// archive must neither inherit the facility+sectors you work live nor overwrite them when you pick
// something else in the replay. Every other setting (brightness, history, fonts…) stays shared —
// those are display preferences, not position assignments.
const ERAM_INCIDENT_SEL_KEY = 'eram-incident-sel';
let _liveSel = { facility: '', sectors: [] };   // the live selection, held aside while replaying
function loadIncidentSelection() {
    try { return (JSON.parse(localStorage.getItem(ERAM_INCIDENT_SEL_KEY) || '{}'))[INCIDENT_ID] || null; }
    catch (e) { return null; }
}
// Swap the live facility/sectors out for this incident's own. Called once after settings load —
// including the paths where there is no saved blob at all, so it must be idempotent-safe there too.
function applyIncidentSelection() {
    if (!INCIDENT_ID) return;
    _liveSel = { facility: myFacility, sectors: [...mySectors] };   // hold the live picks aside
    const sel = loadIncidentSelection();
    myFacility = sel ? (sel.facility || '') : '';                   // first open of this incident → All
    mySectors = new Set(sel && sel.sectors ? sel.sectors : []);
}
function saveIncidentSelection() {
    try {
        const all = JSON.parse(localStorage.getItem(ERAM_INCIDENT_SEL_KEY) || '{}');
        all[INCIDENT_ID] = { facility: myFacility, sectors: [...mySectors] };
        localStorage.setItem(ERAM_INCIDENT_SEL_KEY, JSON.stringify(all));
    } catch (e) { /* quota or storage disabled — the pick just won't persist */ }
}
const flights = new Map();          // current displayed state — datablock fields updated instantly
// Position updates applied immediately — history dots use time-based decay for scan simulation
const flightHistory = new Map();
let MAX_HISTORY = 5;
let TRACK_COLOR = '#cccc44';  // dynamic, updated by FDB brightness slider
let PR_HIST_COLOR = '#cccc44';  // dynamic, updated by PR HIST brightness slider
let UNP_HIST_COLOR = '#cccc44';  // dynamic, updated by UNP HIST brightness slider
const EMRG_COLOR = '#ff4444';
const RENDER_INTERVAL = 2000;  // render repaint interval (ms)
const SCAN_INTERVAL = 12000;   // SFDPS update cadence (used for history decay cutoff)
const SETTINGS_VERSION = 3;    // Increment when pushing breaking changes to reset user settings to defaults once

let myFacility = '';
let mySectors = new Set();
let facilityOnly = false;   // when true + facility selected, hide all non-facility aircraft

// ── Auto VCI (aftermarket automation, OFF by default) ────────────────────────
// Not real ERAM behavior: real controllers toggle VCI manually as a track checks
// in on frequency. As a sim aid, when enabled we auto-add VCI ~2.5 min after our
// sector takes control of a track, and auto-remove it ~1 min after control
// transfers away — i.e. after the handoff *completes*, not when it's proposed.
// We only auto-manage VCI we set ourselves — a manual toggle takes the track out
// of auto control so we never fight the controller.
// The ownership clock comes from the server's controlAgeSec (time since the
// sector took the handoff), not from when this page saw the track — so opening a
// sector mid-session immediately checks in everything already established on it.
let autoVci = false;
const AUTO_VCI_ON_DELAY_MS = 150000;   // 2.5 min of control before checking in
const AUTO_VCI_OFF_DELAY_MS = 60000;   // 1 min after control transfers away
const ownedSince = new Map();          // gufi → ms when our sector first owned it
const leftOwnAt = new Map();           // gufi → ms when it left our control (for auto-remove)
const vciAutoManaged = new Set();      // gufis whose VCI is currently auto-controlled

// ── Auto offset (aftermarket automation, OFF by default) ─────────────────────
// Also not real ERAM: real controllers offset blocks by hand. When enabled, FDBs
// that would overlap another FDB (or sit on top of another target) get nudged to
// a different octant. Two rules keep it from being distracting:
//   1. Minimize movement — a block only moves when it's actually in conflict,
//      and then it takes the first acceptable slot in preference order and is
//      held there for AUTO_OFF_HOLD_MS before it may move again.
//   2. Prefer the sides — candidates are ranked by how close they are to abeam
//      the aircraft's direction of travel (its own left/right, not screen
//      left/right), which reads far better than blocks scattered fore and aft.
let autoOffset = false;
const autoDbPositions = new Map();     // gufi → auto-assigned numpad position
const autoDbMovedAt = new Map();       // gufi → ms of last auto move (thrash guard)
const AUTO_OFF_HOLD_MS = 10000;        // min time a block stays put once placed
// Clearance around a block: set each pass by SwimAutoOffset.pad from the zoom and how much of
// the screen the blocks cover (shared/auto-offset.js).
let AUTO_OFF_PAD = 3;
const AUTO_OFF_MAX = 250;              // give up above this many on-screen FDBs
// Numpad octant → unit vector in screen space (x right, y down).
const OCTANT_VEC = {
    9: [ 0.707, -0.707], 8: [0, -1], 7: [-0.707, -0.707], 4: [-1, 0],
    1: [-0.707,  0.707], 2: [0,  1], 3: [ 0.707,  0.707], 6: [ 1, 0],
};
let showFdb = true;
let showHistory = true;
let vectorMinutes = 0;
// showBoundaries removed — boundaries always on, controlled by brightness sliders
let selectedGufi = null;
let msgRate = 0;
let altFilterLow = 0;      // FL (hundreds of feet), 0 = no filter
let altFilterHigh = 999;    // FL (hundreds of feet), 999 = no filter
// LDB altitude limits (Altitude Limits Filter Menu, CRC; TI 6110.100 App. A "Altitude Limit - LDBs"):
// an LDB outside them shows its target only. altFilterLow/High above are the Targets limits.
let ldbLimLow = 0, ldbLimHigh = 999;
let fontSize = 10;          // data block font size in px
let ldbBrightness = 50;     // 0-100, opacity for LDB history symbols (data block brightness now controlled by PR/UNP TGT sliders)
let scopeBckgrd = 0;        // 0-100, scope background brightness (BCKGRD). Default 0 = full black, matching real ERAM.
let scopeBcklght = 70;      // 0-100, scope backlight brightness (BCKLGHT DCB slider)
let showPortalFence = true; // two corner brackets on FDB with PO/R indicators
let showMapBg = false;      // tile layer hidden by default
let tmuMode = false;        // TMU mode: hide data blocks, show only icons (large scale view)
let line4Mode = 'DEST';     // 'DEST' | 'TYPE' | 'OFF' — what FDB line 4 shows
let boundaryStyle = 'dashed'; // 'solid' or 'dashed' — boundary line style
let replayActive = false;   // replay mode active (set by replay system IIFE)
let replayCurrentTime = null; // ISO string of current replay position
const quickLookSectors = new Set(); // QL sectors — force FDB on tracks in these sectors without claiming ownership
const quickLookDests = new Set();   // QL destinations — force FDB on flights to these airports (e.g. KCLT, KGSO)
const nkDests = new Set();           // NK arrival-airport force FDB (TMU function): NK <apt> ON/OFF forces all data blocks up for arrivals to <apt>
const fdbOverrides = new Map(); // gufi → true/false — user toggle for FDB/LDB per track
const wasOwnOrHo = new Set();  // tracks that were own/ho — keeps FDB sticky when they become other
const manuallyHidden = new Set(); // GUFIs user explicitly hid via middle-click cycle or QX command
// Position snapshot taken when a track was QX'd, so processFlightUpdate can
// auto-revive it when SFDPS publishes a genuinely-new position (≠ a stale
// resend with the same lat/lon). Cleared once the revive fires.
const qxSnapshot = new Map();   // gufi → { lat, lon, posAge, at }
// Auto-revived GUFIs — granted visibility unconditionally (subject to
// status/age checks at the top of isVisible). Bypasses the facility-only
// strict-mode bail and the wasOwnOrHo fallback so a track the user QX'd
// stays visible after revive even if SFDPS handed it to another facility.
// Cleared only by sector/facility reset or remove events.
const qxAutoRevived = new Set();
const lastVisibleAt = new Map(); // gufi → performance.now() — grace period prevents flicker on facility field changes

const knownFacilities = new Map();
const hoCompletedInfo = new Map(); // gufi → { time, receiving, transferring } — track completed handoffs for 60s O display
const dbPositions = new Map(); // gufi → position number 1-9 (data block placement)
const ldrLenOverrides = new Map(); // gufi → leader length level (0-3), default 1
const driActive = new Map();       // gufi → 'J' (standard 5nm) or 'T' (reduced 3nm)
const dwellLocked = new Set();     // GUFIs with persistent dwell emphasis (toggled via Field A click)
const vciActive = new Set();       // GUFIs with VCI (Visual Communications Indicator) toggled on
let codeButtonPressed = false;     // momentary CODE button state — show squawk codes when true
let speedButtonPressed = false;    // momentary SPEED button state — ground speed in Field E of every FDB (TI 6110.100 4.3.4.2)
let vriButtonPressed = false;      // momentary VRI button state — vertical rate after the reported altitude (4.3.5)
let fdbLdrDefault = 1;             // FDB LDR: leader length for every FDB without its own (0-3, 4.14)
let nonRvsmShow = true;            // NON-RVSM: coral box on the last character of Field B (4.12.1)
let nonAdsbShow = false;           // NONADSB: coral A in the RDB for flights not ADS-B equipped (4.2.5)
// Radar Filter toolbar (TI 6110.100 4.15, Table 4-6). SWIM carries no Beacon Code Selection List,
// so PR LDB / UNP LDB treat every code as listed: with ALL LDBS off they bring back the paired
// (flight plan) or unpaired LDBs. NON MODE-C off drops beacon targets with no Mode C.
let rfAllLdbs = true, rfPrLdb = false, rfUnpLdb = false, rfNonModeC = true;
let rdbFontSize = 0;               // FONT > RDB: 0 = follow the FDB font size
let ldbFontSize = 0;               // FONT > LDB (TI 6110.100 4.17): 0 = follow the FDB font size
let line4FontOff = 0;              // FONT > LINE 4: px relative to the FDB font (CRC shows "=")
let toolbarFontPx = 10;            // FONT > TOOLBAR: toolbar button label size (App. A-2)
// Row pitch in px. The fitted ERAM face packs rows as the real console does, 1.46 times the capital
// height (Data Comm training slide photo, owner 2026-12-23). The whole-pixel layout is for that face
// alone (`fontFace === 'eram'`); the others, ERAM pixel above all, stay as they were (owner, same day).
// Capital heights are the CUTS table in tools/fonts/fit_eram_font.py.
const ERAM_CAP_H = { 7: 5, 8: 6, 9: 7, 10: 7, 11: 8, 12: 9, 13: 9, 14: 10, 15: 11, 16: 11, 17: 12, 18: 13, 20: 14, 24: 17 };
function rowH(size) {
    return fontFace === 'eram' ? Math.round((ERAM_CAP_H[size] || size * 0.71) * 1.46) : size * 1.25;
}
function ldbLineH() { return rowH(ldbFontSize || fontSize); }
function dbLineH(dbEl) { return dbEl && dbEl.classList.contains('ldb') ? ldbLineH() : LINE_H; }
function ldbInLimits(f) { return EramTb.inLimit(f.reportedAltitude, ldbLimLow, ldbLimHigh); }
const eldbSet = new Set();         // GUFIs whose LDB is in Enhanced format (click the altitude field, 4.4)
const holdingNow = new Map();      // 'CALLSIGN|DEST' -> hold info, from the server's radar hold detection
const activeTearoffs = new Map();  // btnKey → { floatingEl, buttonClone } — toolbar tearoff state
const activeFloatingMenus = new Map(); // btnKey → { floatingMenuEl, anchorEl } — floating menu state
let tearoffDeleteMode = false;  // when true, left-click marks for deletion, middle-click deletes
const selectedTearoffsForDeletion = new Set();  // btnKey → marked for deletion
const incdecRepeatTimers = new Map();  // btnKey → { interval, button, direction } — active incdec hold timers
const incdecHandledInMousedown = new Set();  // btnKey → was handled in mousedown, skip click

// Controller-entered altitude overrides (QZ/QQ/QR commands)
// Local wins when present; SWIM clears local override only when it sends a genuinely NEW different value
const localAssignedAlt = new Map();  // gufi → { feet, rules, block, serverVal } — QZ assigned altitude
const localInterimAlt = new Map();   // gufi → { feet, type, serverVal } — QQ interim (type: 'I'|'P'|'L')
const localReportedAlt = new Map();  // gufi → { feet, serverVal } — QR controller-entered reported altitude

// HSF (Heading/Speed/Free text) data — QS command (local overrides)
const hsfData = new Map();     // gufi → { heading, speed, freeText } — local QS overrides
const hsfShowMap = new Set();  // GUFIs currently displaying HSF on line 4 (toggled by ↴ click or QS <FLID>)
const hsfClrSuppressed = new Map();  // gufi → {h,s,t} — suppressed server clearance values (after QS * clear)

// Effective HSF: merges server clearance data with local QS overrides (local wins per-field)
// Server clearanceSpeed may be bare number — normalize: 2-digit → M prefix, 3-digit → S prefix
function normalizeSpeed(s) {
    if (!s) return s;
    if (/^\d{2}[+-]?$/.test(s)) return 'M' + s;  // e.g. 75 → M75, 78+ → M78+
    if (/^\d{3}$/.test(s)) return 'S' + s;        // e.g. 250 → S250
    return s;  // 280+, 250-, M79, S270 etc. pass through
}
function normalizeHeading(h) {
    if (!h) return h;
    if (/^\d{3}$/.test(h)) return 'H' + h;  // e.g. 255 → H255
    return h;  // 15R, PH, VK etc. pass through
}
function getEffectiveHsf(f) {
    const local = hsfData.get(f.gufi);
    const heading = normalizeHeading(local?.heading ?? f.clearanceHeading ?? null);
    const speed = local?.speed ?? normalizeSpeed(f.clearanceSpeed) ?? null;
    const freeText = local?.freeText ?? f.clearanceText ?? null;
    if (!heading && !speed && !freeText) return null;
    return { heading, speed, freeText };
}

// Point-out state
const pointoutAcked = new Set();  // GUFIs with acknowledged point-outs (P→A)
const pointoutFirstSeen = new Map();  // GUFI → timestamp (ms) when PO first appeared on client
const PO_CLIENT_TIMEOUT = 3 * 60 * 1000;  // 3 minutes
const pointoutBlocked = new Set();  // GUFIs that had a point-out — FLID toggle blocked until QP <FLID>
let pointoutMenuGufi = null;       // GUFI of flight whose point-out menu is open

// Altimeter settings state
const altimeterStations = new Map();  // station → metarEntry(): { metar, parsed, time, altimeter }
let altimeterMenuOpen = false;
let altimeterSelectedStation = null;  // currently selected station for deletion

// Weather report state
const weatherStations = new Map();  // station → metarEntry(): { metar, parsed, time, altimeter }
let weatherMenuOpen = false;
let weatherSelectedStation = null;  // currently selected station for deletion

let crrMenuOpen = false;
let crrGroups = new Map();  // label -> { lat, lon, aircraft: [{ callsign/cid, gufi, distance }], color }
let crrSelectedGroup = null;
let crrColor = '#00D000';
let crrColorSelectorOpen = false;
let crrRdbEnabled = false;
let crrFixShow = false;     // ATC TOOLS > CRR FIX: draw each CRR group's fix on the scope
let crrRdbOffset = 3;  // 0=right, 1=left, 2=above-left, 3=bottom-left (cycles with Ctrl+Shift+O)

// ── TBFM metering RDBs (STA RDB / DELAY RDB / DELAY FORMAT) ──
// Data: /api/tbfm/eram, from the TBFM MIS feed (TbfmBridge). STA is the meter-fix STA (runway STA
// when no meter fix is scheduled), shown HHMM zulu. Delay = STA - ETA at the same point, i.e. the
// time the aircraft must lose (positive = must be delayed).
// Format reference: an ERAM STA / DCT / Both slide — "0432", "-12:20", "0432 -12:20", one line below
// the target, white-gray (not FDB yellow). Agrees with the NASA 2019 FIM study's MACS ERAM emulation
// (NTRS 20190000841, Figs. 4-5: "+00:10" below the target; meter list "1749" "+01:10"), which also
// gives the 10 s rounding and positive = must be delayed.
// DELAY FORMAT's real behavior is undocumented. OFF (the default) gives sign + MM:SS, "+03:20";
// ON gives whole minutes, "+3" — UNVERIFIED. Hence `delayFormatMinutes`: the flag was named
// `delayFormatSeconds` while doing the opposite of what it said.
// Live only: TBFM schedules are not recorded, so replay shows no metering rather than today's.
let staRdbEnabled = false;
let delayRdbEnabled = false;
let delayFormatMinutes = false;
let tbfmByCallsign = new Map(); // callsign -> [records], one per ARTCC metering the flight
// Flights the server's radar hold detection (ArrivalWatch) has in a hold now. Drives the H
// position symbol (TI 6110.100 4.5.2) and the HOLD LIST. Polled every 30 s; a hold is minutes long.
const HOLD_POLL_MS = 30000;
async function pollHolding() {
    if (REPLAY_PAGE) return;   // live only: replay has no hold history
    try {
        const r = await fetch('/api/arrivals/holding');
        if (!r.ok) return;
        const list = await r.json();
        const next = new Map();
        for (const h of list) next.set(`${h.cs}|${h.apt}`, h);
        const changed = next.size !== holdingNow.size || [...next.keys()].some(k => !holdingNow.has(k));
        holdingNow.clear();
        for (const [k, v] of next) holdingNow.set(k, v);
        if (changed) invalidateAllMarkers();
    } catch { /* keep the last answer */ }
}
setTimeout(pollHolding, 3000);
SwimLive.every(pollHolding, HOLD_POLL_MS);

const TBFM_POLL_MS = 15000;

async function pollTbfm() {
    if (!(staRdbEnabled || delayRdbEnabled || window.EramViews?.wantsTbfm?.()) || replayActive || INCIDENT_ID) {
        if (tbfmByCallsign.size) {
            tbfmByCallsign = new Map();
            invalidateAllMarkers();
        }
        return;
    }
    try {
        const r = await fetch('/api/tbfm/eram');
        if (!r.ok) return;
        const j = await r.json();
        const byCs = new Map();
        for (const t of (j.flights || [])) {
            if (t.aid) {
                const list = byCs.get(t.aid) || [];
                list.push(t);
                byCs.set(t.aid, list);
            }
        }
        tbfmByCallsign = byCs;
    } catch { /* keep the last good set */ }
}
SwimLive.every(pollTbfm, TBFM_POLL_MS);
setTimeout(pollTbfm, 1500);  // a toggle persisted ON shouldn't wait a full poll period

// The TBFM record THIS scope's controller would see. A flight carries one record per ARTCC metering
// it (extended metering: e.g. ZLC to D34S, ZDV to ABQ, ZAB to CME, all for one DFW arrival), each
// with that center's own meter point and STA. A controller only sees their own center's, so keep the
// record whose ctr is the selected facility (or, with none selected, the flight's controlling
// center) — same rule as CIDs — and show nothing when that center isn't metering the flight.
// Matched by callsign (+ destination when known): TBFM's gufi is ERAM's short form, which SFDPS
// doesn't publish.
function getTbfm(f) {
    if (!tbfmByCallsign.size || !f.callsign) return null;
    const list = tbfmByCallsign.get(f.callsign);
    if (!list) return null;
    const ctr = myFacility || f.controllingFacility;
    if (!ctr) return null;
    const dest = (f.destination || '').toUpperCase().replace(/^K(?=[A-Z0-9]{3}$)/, '');
    // Freshest wins: after a reroute a center can briefly hold two records for one flight (seen
    // live: UAL1770 in ZDV, old TBRMP schedule beside the new MNARK one) until the old one ages out.
    let best = null;
    for (const t of list) {
        if (t.ctr !== ctr || (dest && t.apt && t.apt !== dest)) continue;
        if (!best || (t.ageSec ?? 1e9) < (best.ageSec ?? 1e9)) best = t;
    }
    return best;
}

function _zuluHHMM(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return null;
    return String(d.getUTCHours()).padStart(2, '0') + String(d.getUTCMinutes()).padStart(2, '0');
}

// A center's schedule can carry several points, farthest out first: meter arcs o4a, o3a, ooa, oma,
// then the scheduled point (TBFM's <mfx>: a fix or an arc), then the runway. Which one a real sector sees is site adaptation SWIM
// doesn't publish, so show the NEXT point the flight hasn't reached yet: the outer arc until it
// crosses, then the meter fix, then the runway. "Reached" = its ETA (else STA) is in the past.
const TBFM_ARC_ORDER = ['o4a', 'o3a', 'ooa', 'oma'];
function tbfmNextPoint(t) {
    const pts = [];
    for (const a of TBFM_ARC_ORDER) {
        const p = t.arcs && t.arcs[a];
        if (p && p.sta) pts.push({ sta: p.sta, eta: p.eta });
    }
    if (t.staPoint) pts.push({ sta: t.staPoint, eta: t.etaPoint });
    if (t.staRwy) pts.push({ sta: t.staRwy, eta: t.etaRwy });
    const now = Date.now();
    return pts.find(p => new Date(p.eta || p.sta).getTime() > now) || null;
}

// The STA / delay parts of the RDB, or '' when nothing applies.
function tbfmRdbText(f) {
    if (!(staRdbEnabled || delayRdbEnabled)) return '';
    const t = getTbfm(f);
    if (!t) return '';
    const pt = tbfmNextPoint(t);
    if (!pt) return '';
    const sta = pt.sta, eta = pt.eta;
    const parts = [];
    if (staRdbEnabled && sta) {
        const hhmm = _zuluHHMM(sta);
        if (hhmm) parts.push(hhmm);
    }
    if (delayRdbEnabled && sta && eta) {
        const raw = (new Date(sta) - new Date(eta)) / 1000;
        if (isFinite(raw)) {
            const sec = Math.round(raw / 10) * 10;           // nearest 10 s, as ERAM's DCT
            const sign = sec < 0 ? '-' : '+';
            const a = Math.abs(sec);
            parts.push(delayFormatMinutes
                ? `${sign}${Math.round(a / 60)}`              // alternate: whole minutes (unverified)
                : `${sign}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`);
        }
    }
    return parts.join(' ');
}

function setCrrColor(color) {
    crrColor = color;
    updateCrrMenuBody();
}

function toggleCrrColorSelector() {
    crrColorSelectorOpen = !crrColorSelectorOpen;
    updateCrrMenuBody();
}

function updatePointoutMenuBody(f, poInfo) {
    const body = document.getElementById('po-menu-body');
    const acked = pointoutAcked.has(f.gufi);
    let html = '';
    if (poInfo.role === 'originator') {
        // Originator sees each receiving sector as a separate row
        for (const rs of poInfo.recvSectors) {
            const sectorId = rs.sector || '??';
            const pColor = acked ? '#fff' : '#cccc44';
            const sectorCls = acked ? 'po-acked' : 'po-orig-pending';
            html += `<div class="po-sector-row" data-gufi="${f.gufi}" data-role="${poInfo.role}"><span style="color:${pColor}">P</span> <span class="po-sector-box ${sectorCls}">${sectorId}</span></div>`;
        }
    } else {
        // Receiver sees initiating sector
        const sectorId = poInfo.origSector || '??';
        const pColor = acked ? '#fff' : '#00cccc';
        const sectorCls = acked ? 'po-acked' : 'po-recv-pending';
        html = `<div class="po-sector-row" data-gufi="${f.gufi}" data-role="${poInfo.role}"><span style="color:${pColor}">P</span> <span class="po-sector-box ${sectorCls}">${sectorId}</span></div>`;
    }
    body.innerHTML = html;
}

function openPointoutMenu(f, poInfo, clientX, clientY) {
    closePointoutMenu();
    pointoutMenuGufi = f.gufi;
    const menu = document.getElementById('po-menu');
    document.getElementById('po-menu-callsign').textContent = f.callsign || '???';

    updatePointoutMenuBody(f, poInfo);

    // Position to the right of the data block
    const container = document.getElementById('map-container');
    const cRect = container.getBoundingClientRect();
    const gufi = f.gufi;
    const marker = markers.get(gufi);
    let menuLeft = clientX - cRect.left + 10;
    let menuTop = clientY - cRect.top - 10;
    if (marker) {
        const mEl = marker.getElement();
        const dbEl = mEl?.querySelector('.ac-db');
        if (dbEl) {
            const dbRect = dbEl.getBoundingClientRect();
            menuLeft = dbRect.right - cRect.left + 6;
            menuTop = dbRect.top - cRect.top;
        }
    }
    menu.style.left = menuLeft + 'px';
    menu.style.top = menuTop + 'px';
    menu.style.bottom = 'auto';
    menu.style.right = 'auto';
    menu.style.display = 'block';
    requestAnimationFrame(() => clampBox(menu));
}

function closePointoutMenu() {
    pointoutMenuGufi = null;
    document.getElementById('po-menu').style.display = 'none';
}

// Age, altimeter digits and below-standard all come from the parsed report (shared/metar.js),
// so the 65 and 120 minute rules count from the observation, not from when we fetched it.
function metarEntry(m) {
    return { metar: m.raw, parsed: m, time: m.t || '????', altimeter: m.inHg || 'N/A' };
}

function updateAltimeterMenuBody() {
    const body = document.getElementById('altim-menu-body');
    if (altimeterStations.size === 0) {
        body.innerHTML = '<div style="color:#888; font-size:11px; padding:6px 4px; min-width:180px; text-align:center;">No stations</div>';
        return;
    }
    let html = '';
    for (const [station, data] of altimeterStations) {
        const timeStr = (data.time || '????Z').padEnd(6);
        const ageMin = SwimMetar.ageMin(data.parsed);

        // Determine altimeter display and styling
        let altimHtml;
        if (ageMin !== null && ageMin > 120) {
            // Too old — show -M-
            altimHtml = '<span class="altim-value-digits">-M-</span>';
        } else if (!data.altimeter || data.altimeter === 'N/A') {
            // Missing report
            altimHtml = '<span class="altim-value-digits">-M-</span>';
        } else {
            // Format as 3-digit code (e.g., "989" for 29.89)
            const formatted = data.parsed.alt;
            if (formatted) {
                const belowStandard = data.parsed.below;
                const underlineClass = belowStandard ? 'below-standard' : '';
                altimHtml = `<span class="altim-value-digits ${underlineClass}">${formatted}</span>`;
            } else {
                altimHtml = '<span class="altim-value-digits">-M-</span>';
            }
        }

        // Underline observation time if stale (>65 min)
        let timeStyle = '';
        if (ageMin !== null && ageMin > 65) {
            timeStyle = 'text-decoration: underline;';
        }

        const isSelected = altimeterSelectedStation === station;
        const selectedClass = isSelected ? 'altim-entry-selected' : '';
        html += `<div class="altim-entry ${selectedClass}" data-station="${station}" onclick="selectAltimeterStation('${station}', event)">
            <span class="altim-box"></span>
            <span class="altim-station">${station.padEnd(4)}</span>
            <span class="altim-time" style="${timeStyle}">${timeStr}</span>
            <span class="altim-value">${altimHtml}</span>
            ${isSelected ? '<span class="altim-delete-btn" onclick="deleteSelectedAltimeterStation(event)">DEL</span>' : ''}
        </div>`;
    }
    body.innerHTML = html;
}

function selectAltimeterStation(station, event) {
    event.stopPropagation();
    altimeterSelectedStation = altimeterSelectedStation === station ? null : station;
    updateAltimeterMenuBody();
}

function deleteSelectedAltimeterStation(event) {
    event.stopPropagation();
    if (altimeterSelectedStation) {
        removeAltimeterStation(altimeterSelectedStation);
        altimeterSelectedStation = null;
    }
}

let altimeterUpdateInterval = null;
let altimeterRefreshInterval = null;

async function refreshAllAltimeterStations() {
    try {
        const got = await SwimMetar.fetchMany([...altimeterStations.keys()]);
        for (const [station, m] of got) altimeterStations.set(station, metarEntry(m));
    } catch (e) {
        console.warn('[ALTIM] Refresh error:', e);
    }
    if (altimeterMenuOpen) updateAltimeterMenuBody();
}

function openAltimeterMenu() {
    altimeterMenuOpen = true;
    const menu = document.getElementById('altim-menu');
    updateAltimeterMenuBody();

    // Try to restore position from localStorage
    const savedPos = localStorage.getItem('boxPos_altim-menu');
    if (!savedPos) {
        // No saved position — set default (middle of screen)
        menu.style.left = 'calc(50vw - 110px)';
        menu.style.top = 'calc(50vh - 80px)';
        menu.style.bottom = 'auto';
        menu.style.right = 'auto';
    } else {
        // Restore from localStorage
        try {
            const pos = JSON.parse(savedPos);
            if (pos.left) menu.style.left = pos.left;
            if (pos.top) { menu.style.top = pos.top; menu.style.bottom = 'auto'; menu.style.right = 'auto'; }
            requestAnimationFrame(() => clampBox(menu));
        } catch(e) {
            // Fallback to default if parse fails
            menu.style.left = 'calc(50vw - 110px)';
            menu.style.top = 'calc(50vh - 80px)';
            menu.style.bottom = 'auto';
            menu.style.right = 'auto';
        }
    }

    menu.style.display = 'block';

    // Update the toolbar button state to reflect open menu
    updateAltimSetButtonState();

    // Start periodic updates to refresh observation ages
    if (altimeterUpdateInterval) clearInterval(altimeterUpdateInterval);
    altimeterUpdateInterval = setInterval(() => {
        if (altimeterMenuOpen) updateAltimeterMenuBody();
    }, 30000);  // Update every 30 seconds

    // Start periodic refresh of ATIS data (every 5 minutes)
    if (altimeterRefreshInterval) clearInterval(altimeterRefreshInterval);
    altimeterRefreshInterval = setInterval(() => {
        if (altimeterMenuOpen) refreshAllAltimeterStations();
    }, 5 * 60 * 1000);  // Refresh every 5 minutes
}

function closeAltimeterMenu() {
    altimeterMenuOpen = false;
    document.getElementById('altim-menu').style.display = 'none';
    if (altimeterUpdateInterval) {
        clearInterval(altimeterUpdateInterval);
        altimeterUpdateInterval = null;
    }
    if (altimeterRefreshInterval) {
        clearInterval(altimeterRefreshInterval);
        altimeterRefreshInterval = null;
    }
    // Update the toolbar button state to reflect closed menu
    updateAltimSetButtonState();
}

function updateAltimSetButtonState() {
    const buttons = document.querySelectorAll('.tb-btn');
    for (const btn of buttons) {
        const label = btn.querySelector('.tb-label');
        if (label && label.textContent.includes('ALTIM')) {
            btn.classList.toggle('tb-toggle-on', altimeterMenuOpen);
        }
    }
    // Also update tearoff buttons
    for (const [btnKey, tearoff] of activeTearoffs) {
        if (btnKey.includes('ALTIM')) {
            tearoff.buttonClone.classList.toggle('tb-toggle-on', altimeterMenuOpen);
        }
    }
}

function removeAltimeterStation(station) {
    altimeterStations.delete(station);
    updateAltimeterMenuBody();
}

async function addAltimeterStation(station) {
    // Normalize: strip leading K if present
    let stationCode = station.toUpperCase();
    if (stationCode.startsWith('K')) {
        stationCode = stationCode.substring(1);
    }

    try {
        const m = (await SwimMetar.fetchMany([stationCode])).get(stationCode);
        if (!m) {
            return { feedback: [{ type: 'err', text: `NO METAR FOR ${stationCode}` }] };
        }
        altimeterStations.set(stationCode, metarEntry(m));
        updateAltimeterMenuBody();
        return { feedback: [
            { type: 'ok', text: 'ACCEPT' },
            { type: 'info', text: `ALTIMETER ${stationCode}` },
            { type: 'info', text: `${m.inHg || 'N/A'}` }
        ]};
    } catch (e) {
        console.warn('[ALTIM] Error:', e);
        return { feedback: [{ type: 'err', text: `METAR REQ FAILED: ${e.message}` }] };
    }
}

// ── Weather Report Panel ──
// METAR reading and fetching live in shared/metar.js (window.SwimMetar), shared with the EDST.

function updateWeatherMenuBody() {
    const body = document.getElementById('wx-menu-body');
    if (weatherStations.size === 0) {
        body.innerHTML = '<div style="color:#888; font-size:11px; text-align:center; width:100%;">No stations</div>';
        body.style.display = 'flex';
        body.style.alignItems = 'center';
        body.style.justifyContent = 'center';
        return;
    }
    body.style.display = 'block';
    let html = '';
    const escHtml = SwimUtil.esc;
    for (const [station, data] of weatherStations) {
        const timeStr = data.time || '????';
        const ageMin = SwimMetar.ageMin(data.parsed);
        const staleClass = ageMin !== null && ageMin > 65 ? 'stale' : '';

        // METAR body — per CRC ERAM Fig. 17, the station ID + observation
        // time start the first line and the METAR text continues inline,
        // wrapping to indented continuation lines (hanging indent in CSS).
        // Too-old (>120min) or missing reports show -M-.
        let metarText;
        let metarClass = 'wx-metar';
        if ((ageMin !== null && ageMin > 120) || !data.metar || data.metar === 'N/A') {
            metarText = '-M-';
            metarClass += ' missing';
        } else {
            // Station and observation time have their own columns (CRC ERAM Fig. 17).
            metarText = data.parsed.body;
        }

        const isSelected = weatherSelectedStation === station;
        const selectedClass = isSelected ? 'wx-entry-selected' : '';
        // Single inline run: STA + 2 spaces + TIME + 2 spaces + METAR.
        // Monospace font + text-indent CSS gives the hanging indent so
        // continuation lines align under the METAR's first char.
        html += `<div class="wx-entry ${selectedClass}" data-station="${station}" onclick="selectWeatherStation('${station}', event)">
            <span class="wx-box" style="${isSelected ? 'background:#ff8844;' : ''}"></span>
            <span class="wx-content"><span class="wx-station">${station.padEnd(4)}</span> <span class="wx-time ${staleClass}">${timeStr}</span> <span class="${metarClass}">${escHtml(metarText)}</span></span>
            ${isSelected ? '<span class="wx-delete-btn" onclick="deleteSelectedWeatherStation(event)">DEL</span>' : ''}
        </div>`;
    }
    body.innerHTML = html;
}

function selectWeatherStation(station, event) {
    event.stopPropagation();
    weatherSelectedStation = weatherSelectedStation === station ? null : station;
    updateWeatherMenuBody();
}

function deleteSelectedWeatherStation(event) {
    event.stopPropagation();
    if (weatherSelectedStation) {
        removeWeatherStation(weatherSelectedStation);
        weatherSelectedStation = null;
    }
}

let weatherUpdateInterval = null;
let weatherRefreshInterval = null;

async function refreshAllWeatherStations() {
    try {
        const got = await SwimMetar.fetchMany([...weatherStations.keys()]);
        for (const [station, m] of got) weatherStations.set(station, metarEntry(m));
    } catch (e) {
        console.warn('[WX] Refresh error:', e);
    }
    if (weatherMenuOpen) updateWeatherMenuBody();
}

function openWeatherMenu() {
    weatherMenuOpen = true;
    const menu = document.getElementById('wx-menu');
    updateWeatherMenuBody();

    // Try to restore position from localStorage
    const savedPos = localStorage.getItem('boxPos_wx-menu');
    if (!savedPos) {
        // No saved position — set default (right side of screen)
        menu.style.left = 'auto';
        menu.style.right = '20px';
        menu.style.top = '100px';
        menu.style.bottom = 'auto';
    } else {
        // Restore from localStorage
        try {
            const pos = JSON.parse(savedPos);
            if (pos.left) menu.style.left = pos.left;
            if (pos.top) { menu.style.top = pos.top; menu.style.bottom = 'auto'; menu.style.right = 'auto'; }
            requestAnimationFrame(() => clampBox(menu));
        } catch(e) {
            // Fallback to default if parse fails
            menu.style.left = 'auto';
            menu.style.right = '20px';
            menu.style.top = '100px';
            menu.style.bottom = 'auto';
        }
    }

    menu.style.display = 'block';

    // Update the toolbar button state to reflect open menu
    updateWxButtonState();

    // Start periodic updates to refresh observation ages
    if (weatherUpdateInterval) clearInterval(weatherUpdateInterval);
    weatherUpdateInterval = setInterval(() => {
        if (weatherMenuOpen) updateWeatherMenuBody();
    }, 30000);  // Update every 30 seconds

    // Start periodic refresh of ATIS data (every 5 minutes)
    if (weatherRefreshInterval) clearInterval(weatherRefreshInterval);
    weatherRefreshInterval = setInterval(() => {
        if (weatherMenuOpen) refreshAllWeatherStations();
    }, 5 * 60 * 1000);  // Refresh every 5 minutes
}

function closeWeatherMenu() {
    weatherMenuOpen = false;
    document.getElementById('wx-menu').style.display = 'none';
    if (weatherUpdateInterval) {
        clearInterval(weatherUpdateInterval);
        weatherUpdateInterval = null;
    }
    if (weatherRefreshInterval) {
        clearInterval(weatherRefreshInterval);
        weatherRefreshInterval = null;
    }
    // Update the toolbar button state to reflect closed menu
    updateWxButtonState();
}

function updateWxButtonState() {
    const buttons = document.querySelectorAll('.tb-btn');
    for (const btn of buttons) {
        const label = btn.querySelector('.tb-label');
        if (label && label.textContent.includes('WX')) {
            btn.classList.toggle('tb-toggle-on', weatherMenuOpen);
        }
    }
    // Also update tearoff buttons
    for (const [btnKey, tearoff] of activeTearoffs) {
        if (btnKey.includes('WX')) {
            tearoff.buttonClone.classList.toggle('tb-toggle-on', weatherMenuOpen);
        }
    }
}

function removeWeatherStation(station) {
    weatherStations.delete(station);
    updateWeatherMenuBody();
}

async function addWeatherStation(station) {
    // Normalize: strip leading K if present
    let stationCode = station.toUpperCase();
    if (stationCode.startsWith('K')) {
        stationCode = stationCode.substring(1);
    }

    try {
        const m = (await SwimMetar.fetchMany([stationCode])).get(stationCode);
        if (!m) {
            return { feedback: [{ type: 'err', text: `NO METAR FOR ${stationCode}` }] };
        }
        weatherStations.set(stationCode, metarEntry(m));
        updateWeatherMenuBody();
        return { feedback: [
            { type: 'ok', text: 'ACCEPT' },
            { type: 'info', text: `WEATHER ${stationCode}` },
            { type: 'info', text: `${(m.t || '????') + 'Z'}` }
        ]};
    } catch (e) {
        console.warn('[WX] Error:', e);
        return { feedback: [{ type: 'err', text: `METAR REQ FAILED: ${e.message}` }] };
    }
}

// ── CRR (Continuous Range Readout) ──
function openCrrMenu() {
    crrMenuOpen = true;
    const menu = document.getElementById('crr-menu');
    updateCrrMenuBody();

    // Try to restore position from localStorage
    const savedPos = localStorage.getItem('boxPos_crr-menu');
    if (!savedPos) {
        menu.style.left = 'calc(50vw - 110px)';
        menu.style.top = 'calc(50vh - 80px)';
        menu.style.bottom = 'auto';
        menu.style.right = 'auto';
    } else {
        try {
            const pos = JSON.parse(savedPos);
            if (pos.left) menu.style.left = pos.left;
            if (pos.top) { menu.style.top = pos.top; menu.style.bottom = 'auto'; menu.style.right = 'auto'; }
            requestAnimationFrame(() => clampBox(menu));
        } catch(e) {
            menu.style.left = 'calc(50vw - 110px)';
            menu.style.top = 'calc(50vh - 80px)';
            menu.style.bottom = 'auto';
            menu.style.right = 'auto';
        }
    }

    menu.style.display = 'block';
    updateCrrButtonState();
}

function closeCrrMenu() {
    crrMenuOpen = false;
    document.getElementById('crr-menu').style.display = 'none';
    updateCrrButtonState();
}

function updateCrrButtonState() {
    const buttons = document.querySelectorAll('.tb-btn');
    for (const btn of buttons) {
        const label = btn.querySelector('.tb-label');
        if (label && label.textContent.includes('CRR')) {
            btn.classList.toggle('tb-toggle-on', crrMenuOpen);
        }
    }
    for (const [btnKey, tearoff] of activeTearoffs) {
        if (btnKey.includes('CRR') && !btnKey.includes('CRR FIX') && !btnKey.includes('CRR RDB')) {
            tearoff.buttonClone.classList.toggle('tb-toggle-on', crrMenuOpen);
        }
    }
}

function updateCrrMenuBody() {
    const body = document.getElementById('crr-menu-body');

    let html = '';

    // Color selector (only shown if toggled on)
    if (crrColorSelectorOpen) {
        const colorOptions = ['#00D000', '#cccc44', '#ff4444', '#00ccff', '#ff00ff', '#ffff00'];
        html += '<div style="padding:4px; border-bottom:1px solid #333; display:flex; gap:4px;">';
        for (const color of colorOptions) {
            const isSelected = crrColor === color;
            const borderStyle = isSelected ? 'border:3px solid #fff;' : 'border:1px solid #666;';
            html += `<div onclick="setCrrColor('${color}')" style="width:16px; height:16px; background:${color}; cursor:pointer; ${borderStyle}"></div>`;
        }
        html += '</div>';
    }

    if (crrGroups.size === 0) {
        body.innerHTML = html + '<div style="color:#888; font-size:11px; padding:4px; min-width:180px; text-align:center;">No groups</div>';
        return;
    }
    for (const [label, group] of crrGroups) {
        const isSelected = crrSelectedGroup === label;
        const selectedClass = isSelected ? 'crr-group-selected' : '';
        const groupColor = group.color || crrColor;

        let aircraftHtml = '';
        for (const ac of group.aircraft) {
            const id = ac.callsign || ac.cid || '?';
            const distStr = ac.distance !== null ? ac.distance.toFixed(1) : '?';
            aircraftHtml += `<div class="crr-aircraft" data-group="${label}" data-gufi="${ac.gufi}" data-callsign="${id}">${id.padEnd(10)} ${distStr.padStart(5)}</div>`;
        }

        html += `<div class="crr-group ${selectedClass}" data-label="${label}">
            <div class="crr-group-label" data-group="${label}" style="color:${groupColor}">${label}${isSelected ? ` <span class="crr-group-label-delete" data-delete="${label}">X</span>` : ''}</div>
            ${aircraftHtml}
        </div>`;
    }

    body.innerHTML = html;
}

// selectCrrGroup() used to live here. It was never called — the CRR menu is driven by
// the delegated [data-group] click/auxclick handlers further down — and its body
// referenced `mcaState.content`, `mcaState.selectedFlids` and `updateMcaPreview()`,
// none of which exist anywhere in this codebase (the MCA is `mca` + mcaRender()). It
// would have thrown ReferenceError on the first left-click. Removed rather than ported,
// since the handlers that replaced it already do the job.

function deleteCrrGroup(label, event) {
    if (event) event.stopPropagation();
    const group = crrGroups.get(label);
    // Invalidate markers for all aircraft in the deleted group
    if (group && group.aircraft) {
        for (const ac of group.aircraft) {
            invalidateMarker(ac.gufi);
        }
    }
    crrGroups.delete(label);
    crrSelectedGroup = null;
    closeCrrGroupDeletePopup();
    updateCrrMenuBody();
    lastRenderTime = 0;  // Force immediate render
}

let crrGroupDeletePopupOpen = false;

function openCrrGroupDeletePopup(label, event) {
    closeCrrGroupDeletePopup();
    crrGroupDeletePopupOpen = true;

    const group = crrGroups.get(label);
    const menu = document.getElementById('crr-group-delete-popup');
    const hasAircraft = group.aircraft.length > 0;

    let html = '';
    if (hasAircraft) {
        html = `<div class="crr-popup-option" onclick="deleteCrrGroupAllAircraft('${label}', event); event.stopPropagation();">Delete all aircraft</div>`;
        html += `<div class="crr-popup-option" onclick="deleteCrrGroup('${label}', event); event.stopPropagation();">Delete group</div>`;
    } else {
        html = `<div class="crr-popup-option" onclick="deleteCrrGroup('${label}', event); event.stopPropagation();">Delete group (empty)</div>`;
    }

    menu.innerHTML = html;
    menu.style.display = 'block';
    menu.style.left = event.clientX + 'px';
    menu.style.top = event.clientY + 'px';
}

function closeCrrGroupDeletePopup() {
    crrGroupDeletePopupOpen = false;
    const menu = document.getElementById('crr-group-delete-popup');
    if (menu) menu.style.display = 'none';
}

function deleteCrrGroupAllAircraft(label, event) {
    if (event) event.stopPropagation();
    const group = crrGroups.get(label);
    if (group) {
        // Invalidate markers for all aircraft in the group
        for (const ac of group.aircraft) {
            invalidateMarker(ac.gufi);
        }
        group.aircraft = [];
    }
    closeCrrGroupDeletePopup();
    updateCrrMenuBody();
    lastRenderTime = 0;  // Force immediate render
}

let crrAircraftDeletePopupOpen = false;

function openCrrAircraftDeletePopup(label, gufi, callsign, event) {
    closeCrrAircraftDeletePopup();
    crrAircraftDeletePopupOpen = true;

    const menu = document.getElementById('crr-aircraft-delete-popup');
    const html = `<div class="crr-popup-option" onclick="deleteCrrAircraft('${label}', '${gufi}', event); event.stopPropagation();">Delete ${callsign}</div>`;

    menu.innerHTML = html;
    menu.style.display = 'block';
    menu.style.left = event.clientX + 'px';
    menu.style.top = event.clientY + 'px';
}

function closeCrrAircraftDeletePopup() {
    crrAircraftDeletePopupOpen = false;
    const menu = document.getElementById('crr-aircraft-delete-popup');
    if (menu) menu.style.display = 'none';
}

function deleteCrrAircraft(label, gufi, event) {
    if (event) event.stopPropagation();
    const group = crrGroups.get(label);
    if (group) {
        group.aircraft = group.aircraft.filter(a => a.gufi !== gufi);
    }
    closeCrrAircraftDeletePopup();
    updateCrrMenuBody();
    invalidateMarker(gufi);  // Update RDB visibility
    lastRenderTime = 0;  // Force immediate render
}

function calculateNmDistance(lat1, lon1, lat2, lon2) { return SwimGeo.distNm(lat1, lon1, lat2, lon2); }

function getCrrRdbDistance(f) {
    // Find the closest CRR group this aircraft is in, return distance
    let minDistance = null;
    for (const [, group] of crrGroups) {
        for (const ac of group.aircraft) {
            if (ac.gufi === f.gufi) {
                const distance = calculateNmDistance(group.lat, group.lon, f.latitude, f.longitude);
                if (minDistance === null || distance < minDistance) {
                    minDistance = distance;
                }
            }
        }
    }
    return minDistance;
}

// Update distances for all CRR groups
function updateCrrDistances() {
    for (const [, group] of crrGroups) {
        for (const ac of group.aircraft) {
            const flight = flights.get(ac.gufi);
            if (flight && flight.latitude && flight.longitude) {
                ac.distance = calculateNmDistance(group.lat, group.lon, flight.latitude, flight.longitude);
            }
        }
    }
    if (crrMenuOpen) updateCrrMenuBody();
}

// .FIND overlay state
let findMarker = null;   // { ident, lat, lon, time } — active find highlight
let findTimer = null;    // auto-clear timeout
let findBlinkRaf = null; // setTimeout ID for blink redraw

function setFindMarker(ident, lat, lon) {
    clearFindMarker();
    findMarker = { ident, lat, lon, time: performance.now() };
    // Auto-clear after 30 seconds
    findTimer = setTimeout(clearFindMarker, 30000);
    // Start blink redraw — every 500ms to match blink rate
    (function blinkLoop() {
        if (!findMarker) return;
        drawOverlay();
        findBlinkRaf = setTimeout(blinkLoop, 500);
    })();
}

function clearFindMarker() {
    findMarker = null;
    if (findTimer) { clearTimeout(findTimer); findTimer = null; }
    if (findBlinkRaf) { clearTimeout(findBlinkRaf); findBlinkRaf = null; }
    drawOverlay();
}

// Global flash reference — updated once per 500ms tick so ALL tracks see the same phase
let flashTime = performance.now();

// Dedup: when a facility is selected, only show one GUFI per callsign (prefer our facility)
const bestGufiByCallsign = new Map();  // callsign → gufi — rebuilt each render cycle
// Callsigns that currently have a fresh, live ACTIVE record. Used to suppress a DROPPED sibling —
// during an inter-ARTCC handoff the losing center drops its track (RH → DROPPED) while the gaining
// center resumes under a *different* GUFI, orphaning the old record at DROPPED with a still-fresh
// position for up to 60s. If the same callsign is ACTIVE and moving elsewhere, it's plainly still
// flying, so the DROPPED orphan should never be shown (or win dedup). Rebuilt each render cycle.
const activeCallsignSet = new Set();
// callsign → merged {facility: cid} across all that callsign's GUFIs. Lets getCid() show the
// selected ARTCC's CID even when the displayed GUFI isn't the one carrying it — e.g. after an
// inter-ARTCC handoff the old center's CID lives on the old GUFI, but we still want to show it
// when viewing from that center. Rebuilt each render cycle (only when a facility is selected).
const cidUnionByCallsign = new Map();
function isDedupHidden(gufi, f) {
    return myFacility && f.callsign && bestGufiByCallsign.get(f.callsign) !== gufi;
}

// Facility handoff codes (handoff-codes.json, re-read on each page load) live in
// shared/eram-codes.js, shared with the EDST.
EramCodes.load();

// Look up handoff code for a facility, respecting per-scope overrides
function getHandoffCode(facility) {
    // Per-scope override first (e.g. ZDC scope sees PCT as "E"), then the default,
    // then the first character of the facility id.
    return EramCodes.handoff(myFacility, facility) || facility.charAt(0);
}

// Destination airport single-letter codes — loaded from destination-codes.json
// Structure: { ZDC: { A: ["ATL"], B: ["BWI"], ... }, ... }
// Reverse lookup: destCodeLookup[facility][airport] = letter
let destCodesConfig = {};
const destCodeLookup = {};  // facility → { airport → letter }

async function loadDestinationCodes() {
    try {
        const resp = await fetch('/destination-codes.json');
        if (!resp.ok) return;
        destCodesConfig = await resp.json();
        // Build reverse lookup: airport → letter for each facility
        for (const [fac, letters] of Object.entries(destCodesConfig)) {
            destCodeLookup[fac] = {};
            for (const [letter, airports] of Object.entries(letters)) {
                for (const apt of airports) {
                    destCodeLookup[fac][apt] = letter;
                }
            }
        }
        const facCount = Object.keys(destCodesConfig).length;
        console.log('[DestCodes] Loaded destination codes for', facCount, 'facilities');
    } catch (e) { console.warn('[DestCodes]', e); }
}
loadDestinationCodes();

// Look up single-letter destination code for an airport, using selected facility's config
function getDestinationLetter(dest) {
    if (!dest || !myFacility) return '';
    const lookup = destCodeLookup[myFacility];
    if (!lookup) return '';
    // Try as-is (FAA LID), then with K prefix stripped (ICAO→LID)
    return lookup[dest] || lookup[dest.replace(/^K/, '')] || '';
}

// ════════════════════════════════════════════════════════════════════════════
// Map setup
// ════════════════════════════════════════════════════════════════════════════
const map = L.map('map', {
    center: [39.0, -98.0],
    zoom: 6,
    dragging: false,       // disable left-click drag — we use right-click pan
    doubleClickZoom: false, // disable double-click zoom
    zoomControl: false,
    keyboard: false,       // disable numpad/+/- zoom — conflicts with MCA input
    attributionControl: false,
    zoomSnap: 0.1,        // granular zoom (0.1 steps)
    zoomDelta: 0.1,       // each scroll/click zooms by 0.1
    wheelPxPerZoomLevel: 200,  // smooth scroll zoom
    zoomAnimation: false, // instant zoom — no animation phase, so overlay elements (history,
                          // vectors/PTL, rings) don't vanish-and-reappear on every zoom step
    fadeAnimation: false, // no tile fade-in. Crossing a whole zoom level builds a fresh tile set,
                          // and Leaflet fades every new tile up from opacity 0 over ~200 ms. On the
                          // high-contrast NEXRAD layer that read as the weather flashing/resizing on
                          // each zoom; tiles now just appear when loaded, matching instant zoom.
});

const tileLayer = L.tileLayer('/basemap/dark_nolabels/{z}/{x}/{y}{r}.png', {
    subdomains: 'abcd', maxZoom: 19, opacity: 0.4
});

map.createPane('nexrad');
map.getPane('nexrad').style.zIndex = 250;
map.getPane('nexrad').style.pointerEvents = 'none';

map.createPane('routes');
map.getPane('routes').style.zIndex = 420;

map.createPane('targets');
map.getPane('targets').style.zIndex = 450;

const markers = new Map();

// QU route display: gufi → { polyline, destMarker, time, minutes }
// polyline = Leaflet L.polyline, destMarker = L.marker for destination X
// time = performance.now() when added (auto-remove after 30s for QU commands, null = persistent)
// minutes = display length in minutes (null = full route)
const activeRoutes = new Map();

// ════════════════════════════════════════════════════════════════════════════
// Canvas overlay for history dots + velocity vectors
// ════════════════════════════════════════════════════════════════════════════
const overlayCanvas = document.createElement('canvas');
overlayCanvas.style.position = 'absolute';
overlayCanvas.style.pointerEvents = 'none';
overlayCanvas.style.zIndex = '440';
map.getPane('overlayPane').appendChild(overlayCanvas);

// Draw a symbol as canvas geometry at (cx, cy) — same shapes as the HTML target symbols
const SYM_LINE_LEN = 14;   // length of \ and / lines (px)
const SYM_LINE_W = 2;      // stroke width
const SYM_DOT_R = 2.5;     // dot radius for • symbol
function drawSymbolGeometry(ctx, sym, cx, cy, color) {
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = SYM_LINE_W;
    const half = SYM_LINE_LEN / 2;
    if (sym === '\\') {
        // Backslash: top-left to bottom-right
        ctx.beginPath();
        ctx.moveTo(cx - half * 0.707, cy - half * 0.707);
        ctx.lineTo(cx + half * 0.707, cy + half * 0.707);
        ctx.stroke();
    } else if (sym === '/') {
        // Forward slash: bottom-left to top-right
        ctx.beginPath();
        ctx.moveTo(cx - half * 0.707, cy + half * 0.707);
        ctx.lineTo(cx + half * 0.707, cy - half * 0.707);
        ctx.stroke();
    } else if (sym === 'V') {
        ctx.beginPath();
        ctx.moveTo(cx - half * 0.45, cy - half * 0.8); ctx.lineTo(cx, cy + half * 0.8);
        ctx.lineTo(cx + half * 0.45, cy - half * 0.8);
        ctx.stroke();
    } else if (sym === '\u2022') {
        // Dot: filled circle
        ctx.beginPath();
        ctx.arc(cx, cy, SYM_DOT_R, 0, 2 * Math.PI);
        ctx.fill();
    } else if (sym === '#') {
        // Coast track: # — 2 horizontal lines + 2 slanted vertical lines (like /)
        const sz = half * 0.85, g = sz * 0.4, slant = sz * 0.2;
        ctx.beginPath();
        ctx.moveTo(cx - sz, cy - g); ctx.lineTo(cx + sz, cy - g);
        ctx.moveTo(cx - sz, cy + g); ctx.lineTo(cx + sz, cy + g);
        ctx.moveTo(cx - g + slant, cy - sz); ctx.lineTo(cx - g - slant, cy + sz);
        ctx.moveTo(cx + g + slant, cy - sz); ctx.lineTo(cx + g - slant, cy + sz);
        ctx.stroke();
    }
    // ◇ (diamond): history doesn't draw diamond overlay, only the current position marker does
}

function drawOverlay() {
    const size = map.getSize();
    if (size.x === 0 || size.y === 0) return;
    const bounds = map.getBounds();
    const topLeft = map.containerPointToLayerPoint([0, 0]);
    // Backing store at device pixels (Windows display scaling, high-DPI) so canvas text and
    // symbols are as sharp as the DOM data blocks; drawing stays in CSS pixels.
    const dpr = window.devicePixelRatio || 1;
    overlayCanvas.width = Math.round(size.x * dpr);
    overlayCanvas.height = Math.round(size.y * dpr);
    overlayCanvas.style.width = size.x + 'px';
    overlayCanvas.style.height = size.y + 'px';
    L.DomUtil.setPosition(overlayCanvas, topLeft);

    const ctx = overlayCanvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // ── History symbols (dimmer target symbols — drawn as geometry, not font) ──
    if (showHistory && !tmuMode) {
        const histNow = performance.now();
        const histCutoff = histNow - (MAX_HISTORY * SCAN_INTERVAL);
        for (const [gufi, hist] of flightHistory) {
            if (hist.length === 0) continue;
            const f = flights.get(gufi);
            if (!f || f.latitude == null) continue;
            if (!isVisible(f)) continue;
            if (isDedupHidden(gufi, f)) continue;
            if (manuallyHidden.has(gufi)) continue;

            const isFdb = shouldShowFdb(gufi, classifyTrack(f));
            const histAlpha = isFdb ? 0.30 : (ldbBrightness / 100) * 0.30;
            if (histAlpha <= 0) continue;

            // Use PR_HIST_COLOR for paired targets (with callsign), UNP_HIST_COLOR for unpaired, otherwise TRACK_COLOR
            const isPaired = f.callsign ? true : false;
            const isUnpaired = f.squawk && !f.callsign ? true : false;
            const color = isEmergency(f) ? EMRG_COLOR : (isPaired ? PR_HIST_COLOR : (isUnpaired ? UNP_HIST_COLOR : TRACK_COLOR));

            for (let i = 0; i < hist.length; i++) {
                if (hist[i].time && hist[i].time < histCutoff) continue;
                if (!bounds.contains([hist[i].lat, hist[i].lon])) continue;
                const pt = map.latLngToLayerPoint([hist[i].lat, hist[i].lon]);
                const x = pt.x - topLeft.x;
                const y = pt.y - topLeft.y;
                ctx.globalAlpha = histAlpha;
                drawSymbolGeometry(ctx, hist[i].sym || '\\', x, y, color);
            }
        }
    }

    // ── Velocity vectors ──
    if (vectorMinutes > 0 && !tmuMode) {
        ctx.lineWidth = 1.5;
        ctx.globalAlpha = 1.0;
        for (const [gufi, f] of flights) {
            if (f.latitude == null || f.longitude == null) continue;
            if (f.trackVelocityX == null || f.trackVelocityY == null) continue;
            if (!isVisible(f)) continue;
            if (isDedupHidden(gufi, f)) continue;
            if (manuallyHidden.has(gufi)) continue;
            if (isCoasting(f)) continue;  // no velocity vector for coast tracks
            if (!showFdb || !shouldShowFdb(gufi, classifyTrack(f))) continue;
            const vll = displayPosition(f);
            if (!bounds.contains(vll)) continue;

            const color = isEmergency(f) ? EMRG_COLOR : TRACK_COLOR;
            ctx.globalAlpha = stcaClassed.has(gufi) && stcaDimPhase() ? 0.4 : 1.0;

            const dLat = f.trackVelocityY * vectorMinutes / 3600;
            const dLon = f.trackVelocityX * vectorMinutes / (3600 * Math.cos(vll[0] * Math.PI / 180));

            const startPt = map.latLngToLayerPoint(vll);
            const endPt = map.latLngToLayerPoint([vll[0] + dLat, vll[1] + dLon]);

            ctx.strokeStyle = color;
            ctx.beginPath();
            ctx.moveTo(startPt.x - topLeft.x, startPt.y - topLeft.y);
            ctx.lineTo(endPt.x - topLeft.x, endPt.y - topLeft.y);
            ctx.stroke();
        }
        ctx.globalAlpha = 1.0;
    }

    // ── DRI halos (QP command — 5nm standard or 3nm reduced) ──
    if (driActive.size > 0) {
        ctx.lineWidth = 1.5;
        ctx.globalAlpha = 1.0;
        for (const [gufi, driType] of driActive) {
            const f = flights.get(gufi);
            if (!f || f.latitude == null || f.longitude == null) continue;
            if (!isVisible(f)) continue;
            if (isDedupHidden(gufi, f)) continue;
            if (manuallyHidden.has(gufi)) continue;
            const dll = displayPosition(f);
            if (!bounds.contains(dll)) continue;

            const radiusNm = driType === 'T' ? 3 : 5;
            const radiusDeg = radiusNm / 60; // 1 NM = 1/60 degree latitude
            const centerPt = map.latLngToLayerPoint(dll);
            const edgePt = map.latLngToLayerPoint([dll[0] + radiusDeg, dll[1]]);
            const radiusPx = Math.abs(centerPt.y - edgePt.y);
            const cx = centerPt.x - topLeft.x;
            const cy = centerPt.y - topLeft.y;
            const color = isEmergency(f) ? EMRG_COLOR : TRACK_COLOR;
            ctx.strokeStyle = color;

            if (driType === 'T') {
                // Reduced DRI: circle with 4 gaps (at N, E, S, W)
                const gapAngle = Math.PI / 12; // 15° gap at each cardinal
                for (let q = 0; q < 4; q++) {
                    const cardinal = -Math.PI / 2 + q * Math.PI / 2; // N, E, S, W
                    ctx.beginPath();
                    ctx.arc(cx, cy, radiusPx, cardinal + gapAngle, cardinal + Math.PI / 2 - gapAngle);
                    ctx.stroke();
                }
            } else {
                // Standard DRI: full circle
                ctx.beginPath();
                ctx.arc(cx, cy, radiusPx, 0, 2 * Math.PI);
                ctx.stroke();
            }
        }
    }

    // ── Airport overlay (NASR) ──
    if (airportOverlayData && nasrBrightness.airports > 0) {
        const aptCol = nasrColor(nasrBrightness.airports);
        ctx.strokeStyle = aptCol;
        ctx.fillStyle = aptCol;
        ctx.lineWidth = 1;
        ctx.font = `${Math.round(fontSize * 0.75)}px ${eramFontStack()}`;
        ctx.textBaseline = 'top';
        ctx.textAlign = 'left';
        ctx.globalAlpha = nasrBrightness.airports / 100;

        for (const apt of airportOverlayData) {
            if (!bounds.contains([apt.lat, apt.lon])) continue;
            const pt = map.latLngToLayerPoint([apt.lat, apt.lon]);
            const x = pt.x - topLeft.x;
            const y = pt.y - topLeft.y;

            if (apt.cls === 'B') {
                // Class B: hollow square 7×7
                ctx.strokeRect(x - 3.5, y - 3.5, 7, 7);
            } else if (apt.cls === 'C') {
                // Class C: smaller hollow square 5×5
                ctx.strokeRect(x - 2.5, y - 2.5, 5, 5);
            } else if (apt.cls === 'D') {
                // Class D: small hollow circle r=3
                ctx.beginPath();
                ctx.arc(x, y, 3, 0, Math.PI * 2);
                ctx.stroke();
            } else {
                // Class E/G: L-shape (top + left sides only)
                ctx.beginPath();
                ctx.moveTo(x - 2.5, y + 2.5);
                ctx.lineTo(x - 2.5, y - 2.5);
                ctx.lineTo(x + 2.5, y - 2.5);
                ctx.stroke();
            }

            // ICAO label: top-left of text at symbol center
            ctx.fillText(apt.icao || apt.lid, x, y);
        }
        ctx.globalAlpha = 1;
        ctx.textBaseline = 'alphabetic';
    }

    // ── ILS/LOC/LDA centerlines — dashed lines from threshold, 15 NM ──
    if (centerlineData && nasrBrightness.centerlines > 0) {
        const clCol = nasrColor(nasrBrightness.centerlines);
        ctx.strokeStyle = clCol;
        ctx.lineWidth = 1;
        ctx.globalAlpha = nasrBrightness.centerlines / 100;

        for (const cl of centerlineData) {
            // Quick bounds check: skip if both endpoints off-screen
            const clBounds = L.latLngBounds([cl.lat1, cl.lon1], [cl.lat2, cl.lon2]);
            if (!bounds.intersects(clBounds)) continue;

            const p1 = map.latLngToLayerPoint([cl.lat1, cl.lon1]);
            const p2 = map.latLngToLayerPoint([cl.lat2, cl.lon2]);
            const x1 = p1.x - topLeft.x, y1 = p1.y - topLeft.y;
            const x2 = p2.x - topLeft.x, y2 = p2.y - topLeft.y;

            // Compute 1 NM in pixels (total line = 15 NM)
            const dx = x2 - x1, dy = y2 - y1;
            const totalPx = Math.sqrt(dx * dx + dy * dy);
            const nmPx = totalPx / 15;

            ctx.setLineDash([nmPx, nmPx]);
            ctx.beginPath();
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
            ctx.stroke();
        }
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
    }

    // ── CRR fixes (ATC TOOLS > CRR FIX) — the group's label at its fix, in the group's color.
    // The manual does not show the symbol; a small triangle plus the label is ours.
    if (crrFixShow && crrGroups.size > 0) {
        const tri = Math.max(3, Math.round(fontSize * 0.35));
        ctx.lineWidth = 1;
        for (const [label, group] of crrGroups) {
            if (!bounds.contains([group.lat, group.lon])) continue;
            const pt = map.latLngToLayerPoint([group.lat, group.lon]);
            const x = pt.x - topLeft.x, y = pt.y - topLeft.y;
            const color = group.color || crrColor;
            ctx.globalAlpha = 1;
            ctx.strokeStyle = color;
            ctx.beginPath();
            ctx.moveTo(x, y - tri); ctx.lineTo(x + tri, y + tri); ctx.lineTo(x - tri, y + tri); ctx.closePath();
            ctx.stroke();
            ctx.fillStyle = color;
            ctx.fillText(label, x, y + tri + LINE_H);
        }
    }

    // ── .FIND highlight — blinking yellow square (full ↔ half bright) ──
    if (findMarker && bounds.contains([findMarker.lat, findMarker.lon])) {
        const blinkPhase = Math.floor(performance.now() / 500) % 2 === 0;
        const pt = map.latLngToLayerPoint([findMarker.lat, findMarker.lon]);
        const x = pt.x - topLeft.x;
        const y = pt.y - topLeft.y;
        const sz = Math.round(fontSize * 0.8);
        ctx.globalAlpha = blinkPhase ? 1.0 : 0.4;
        ctx.strokeStyle = TRACK_COLOR;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(x - sz / 2, y - sz - 2, sz, sz);
        // Label below — always full bright
        ctx.globalAlpha = 0.9;
        ctx.fillStyle = TRACK_COLOR;
        ctx.fillText(findMarker.ident, x, y + LINE_H);
    }

    ctx.globalAlpha = 1;
}

// Redraw the overlay on pan/zoom/resize. Zoom is instant (zoomAnimation:false), so each step
// just reprojects and redraws — the canvas is never cleared mid-zoom, so the overlay elements
// (history dots, velocity vectors/PTL, range rings) track the targets without popping in/out.
let _overlayRafPending = false;
// A drag pan moves the marker pane and the overlay canvas with it, so nothing needs redrawing
// while the hand is on the map. Forcing the full marker pass (doRender, 55-95 ms with a busy
// facility) on every 'move' event is what made dragging lag; now the overlay is redrawn at most
// every 150 ms during a pan (to fill the uncovered edge), and markers once the pan ends.
let _panOverlayLast = 0;
// movestart..moveend covers the drag, its inertia glide and programmatic pans alike.
let _mapMoving = false, _mapMovedAt = 0;
// The time guard keeps a lost moveend from holding the repaint for good.
function mapPanning() { return _mapMoving && performance.now() - _mapMovedAt < 1000; }
map.on('movestart move', () => { _mapMoving = true; _mapMovedAt = performance.now(); });
map.on('moveend', () => { _mapMoving = false; lastRenderTime = 0; });
map.on('move zoom viewreset resize', (ev) => {
    closePointoutMenu();
    closeFieldMenu();
    if (ev.type === 'move') {
        const t = performance.now();
        if (t - _panOverlayLast < 150) return;
        _panOverlayLast = t;
    } else {
        lastRenderTime = 0;  // Force immediate marker update so data blocks appear with history symbols
    }
    if (!_overlayRafPending) {
        _overlayRafPending = true;
        requestAnimationFrame(() => {
            _overlayRafPending = false;
            try { drawOverlay(); } catch(e) { console.error('[Overlay]', e); }
        });
    }
});

// ════════════════════════════════════════════════════════════════════════════
// Sector boundaries — two sources, same renderer
//
// `sectorShapes` holds whatever is being drawn, in one shape:
//     { artcc, name, sectorId, alt, category, coords, lowerAlt, upperAlt }
// Everything below (layer caching, brightness sliders, dash arrays, zoomToFacility) reads only
// that, so swapping the source is a data change, not a rendering change.
//
//   'fav'  vNAS Fixed Airspace Volumes — /api/airspace/favs/{ARTCC}. What ERAM actually
//          sectorizes with: one volume per sector, split into altitude slabs each with its own
//          polygon and numeric floor/ceiling. 2026-10-22 data, 20 ARTCCs.
//   'kml'  AllSectors.kml — flat rings, every altitude at once, April 2025, 4.5 MB parsed in the
//          browser. Kept because it covers Approach Control, which FAVs do not.
//
// FAV is the default; `?bnd=kml` or the sidebar BND SRC control switches back.
// ════════════════════════════════════════════════════════════════════════════
let sectorShapes = [];

let boundarySource = 'fav';           // 'fav' | 'kml'
let favAltFollow = false;             // FAV only: draw just the slabs the FL filter covers
const favCache = {};                  // ARTCC -> parsed shapes, so re-toggling is instant
let favLoadToken = 0;                 // guards against an out-of-order fetch winning
// Which ARTCC's volumes sectorShapes currently holds. Tracked explicitly rather than inferred
// from the array, because ZAN/ZHN/ZSU/ZUA publish NO volumes — inferring would leave the "not
// loaded yet" test true forever and rebuildAllBoundaryLayers would re-enter the fetch endlessly.
let loadedFavArtcc = null;

// A FAV module has numeric altitudes; the renderer wants one of the four ERAM strata. Bucket on
// the CEILING. Floor was the first attempt and it is wrong: a sector is a stack of slabs, so the
// lower ones all have low floors and 292 of ZDC's 347 volumes landed in LO — which is off by
// default, so the scope came up nearly blank. Measured over all 20 ARTCCs, ceiling gives UHI 690
// against the KML's 692 nationally, i.e. it reproduces what the KML calls ultra high; floor gave
// 250 and midpoint 499.
//
// Approach Control has no FAV equivalent — TRACON airspace is not published here — so that slider
// draws nothing in FAV mode, which the sidebar says.
function favCategory(lowerAlt, upperAlt) {
    if (upperAlt >= 35000) return 'Ultra High';
    if (upperAlt >= 24000) return 'High Altitude';
    return 'Low Altitude';
}

// With FL FOLLOW on, which stratum a slab nominally belongs to is beside the point — the altitude
// filterdecides what is relevant, and gating on the category sliders too just hides slabs the
// filter already selected. So everything collapses into one pseudo-category driven by the UHI
// slider, which is the one that is on by default.
const FL_CAT = 'FL Filter';
const flFollowActive = () => boundarySource === 'fav' && favAltFollow;
const activeCats = () => (flFollowActive() ? [FL_CAT] : BOUNDARY_CATS);
const catBrightness = (cat) => (cat === FL_CAT ? boundaryBrightness['Ultra High'] : boundaryBrightness[cat]);
const shapesForCat = (artcc, cat) => sectorShapes.filter(s =>
    s.artcc === artcc && shapeInAltFilter(s) && (cat === FL_CAT || s.category === cat));
const boundaryLayers = {};        // keyed by 'ARTCC:category'
let activeBoundaryArtcc = '';
const BOUNDARY_CATS = ['Ultra High', 'High Altitude', 'Low Altitude', 'Approach Control'];
const BOUNDARY_CAT_SLIDER = { 'Ultra High': 'rng-bnd-uhi', 'High Altitude': 'rng-bnd-hi', 'Low Altitude': 'rng-bnd-lo', 'Approach Control': 'rng-bnd-app' };
const BOUNDARY_CAT_LABEL = { 'Ultra High': 'lbl-bnd-uhi', 'High Altitude': 'lbl-bnd-hi', 'Low Altitude': 'lbl-bnd-lo', 'Approach Control': 'lbl-bnd-app' };
let boundaryBrightness = { 'Ultra High': 60, 'High Altitude': 60, 'Low Altitude': 0, 'Approach Control': 0 };

// ARTCC boundaries (GeoJSON)
let artccBoundShow = false;
let artccBoundLayer = null;
let artccBoundBrightness = 60;

// State boundaries (GeoJSON)
let stateBoundShow = false;
let stateBoundLayer = null;
let stateBoundBrightness = 60;

function bndColor(brightness) {
    const v = Math.round(brightness * 2.55);
    return `rgb(${v},${v},${v})`;
}

function getBoundaryDashArray(category) {
    if (boundaryStyle === 'dashed') {
        return category === 'Approach Control' ? '8 4' : '16 8';
    }
    return undefined;  // solid line (no dashArray)
}

// Parsed once and kept apart from sectorShapes. sectorShapes may BE a favCache array, so filling it
// in place would leave the vNAS volumes drawn under the KML and write KML into that cache.
let kmlShapes = null;

async function loadKml() {
    try {
        if (!kmlShapes) kmlShapes = await parseKml();
        if (boundarySource !== 'kml') return;   // switched away while it was loading
        sectorShapes = kmlShapes;
        // Clear any boundary layers cached before KML finished (they'd be empty)
        for (const key in boundaryLayers) {
            if (boundaryLayers[key]) map.removeLayer(boundaryLayers[key]);
            delete boundaryLayers[key];
        }
        if (myFacility) showBoundariesForFacility(myFacility);
    } catch (e) { console.warn('[KML]', e); }
}

// The parser itself now lives in /shared/kml-sectors.js, so the NAS map parses these files
// the same way this scope does. The categorization is the part that matters: most placemarks
// carry a FolderPath, the western ARTCCs carry none and have to be recovered from an ancestor
// Folder name, and a second copy of that would drift on the first change.
async function parseKml() {
    return window.KmlSectors.parse('AllSectors.kml');
}

// ── FAV source ──────────────────────────────────────────────────────────────

/// One ARTCC's FAVs, flattened into the renderer's shape. Exclusions and the 99k sentinel volumes
/// are left out: an exclusion is a hole in a volume, not a boundary a controller works to, and
/// drawing it as an outline would read as a sector that isn't there.
async function loadFavs(artcc) {
    if (!artcc) return [];
    // Cached even when empty (ZAN/ZHN/ZSU/ZUA publish no FAVs), so "no volumes" is answered from
    // memory instead of re-fetching — and so showBoundariesForFacility can't loop on it.
    if (favCache[artcc]) return favCache[artcc];
    const r = await fetch(`/api/airspace/favs/${encodeURIComponent(artcc)}`);
    if (!r.ok) { console.warn('[FAV] no airspace for', artcc, r.status); return []; }
    const g = await r.json();
    const out = [];
    for (const f of (g.features || [])) {
        const p = f.properties || {};
        if (p.exclude || p.sentinel) continue;
        const ring = (f.geometry && f.geometry.coordinates && f.geometry.coordinates[0]) || [];
        if (ring.length < 3) continue;
        out.push({
            artcc: p.artcc || artcc,
            name: p.favId,
            sectorId: p.sector,
            // Printed into the dwell/info text, so say "and above" rather than a fake ceiling.
            alt: p.unlimitedCeiling ? `${p.lowerAlt}-ABV` : `${p.lowerAlt}-${p.upperAlt}`,
            category: favCategory(p.lowerAlt, p.unlimitedCeiling ? 999999 : p.upperAlt),
            lowerAlt: p.lowerAlt,
            upperAlt: p.unlimitedCeiling ? 999999 : p.upperAlt,
            coords: ring.map(c => [c[1], c[0]]),   // GeoJSON is lon,lat — Leaflet wants lat,lon
        });
    }
    favCache[artcc] = out;
    console.log(`[FAV] ${artcc}: ${out.length} volumes`);
    return out;
}

/// Reload whatever source is selected for the ARTCC currently shown, then redraw.
async function reloadBoundarySource() {
    const artcc = activeBoundaryArtcc;
    const token = ++favLoadToken;              // an in-flight FAV fetch must not land over this
    if (boundarySource === 'kml') {
        loadedFavArtcc = null;                 // sectorShapes is about to stop holding FAVs
        await loadKml();                       // fills sectorShapes and redraws
        return;
    }
    const shapes = await loadFavs(artcc);
    if (token !== favLoadToken) return;        // a newer switch already won
    loadedFavArtcc = artcc;
    sectorShapes = shapes;
    rebuildAllBoundaryLayers();
}

/// In FAV mode with FL FOLLOW on, only the slabs overlapping the sidebar's altitude filter draw —
/// the whole point of volumes over flat rings. Bands are inclusive and tile with a 100 ft step
/// (see CLAUDE.md), so the ceiling counts as covering C+99 and FL230 doesn't fall through a gap.
function shapeInAltFilter(s) {
    if (boundarySource !== 'fav' || !favAltFollow) return true;
    if (s.lowerAlt === undefined) return true;
    const lo = (altFilterLow | 0) * 100;
    const hi = (altFilterHigh | 0) * 100;
    const top = s.upperAlt >= 999999 ? Infinity : s.upperAlt + 99;
    return s.lowerAlt <= hi && top >= lo;
}

function setBoundarySource(src) {
    if (src === boundarySource) return;
    boundarySource = src === 'kml' ? 'kml' : 'fav';
    try { localStorage.setItem('eram.bndSource', boundarySource); } catch (e) {}
    syncBoundarySourceUi();
    reloadBoundarySource();
}

function syncBoundarySourceUi() {
    const sel = document.getElementById('sel-bnd-src');
    if (sel) sel.value = boundarySource;
    const row = document.getElementById('row-bnd-altfollow');
    if (row) row.style.display = boundarySource === 'fav' ? '' : 'none';
    const note = document.getElementById('lbl-bnd-src-note');
    if (note) {
        note.textContent = boundarySource === 'fav'
            ? 'vNAS volumes — APP has no FAV equivalent'
            : 'AllSectors.kml — flat rings, all altitudes';
    }
    const cb = document.getElementById('chk-bnd-altfollow');
    if (cb) cb.checked = favAltFollow;
}

function rebuildAllBoundaryLayers() {
    // Clear all cached boundary layers when style changes
    for (const key in boundaryLayers) {
        if (boundaryLayers[key]) map.removeLayer(boundaryLayers[key]);
        delete boundaryLayers[key];
    }
    // Redraw current facility
    if (activeBoundaryArtcc) showBoundariesForFacility(activeBoundaryArtcc);
}

function showBoundariesForFacility(artcc) {
    // Remove all layers for the previous ARTCC
    if (activeBoundaryArtcc) {
        for (const cat of [...BOUNDARY_CATS, FL_CAT]) {
            const key = `${activeBoundaryArtcc}:${cat}`;
            if (boundaryLayers[key]) map.removeLayer(boundaryLayers[key]);
        }
    }
    activeBoundaryArtcc = artcc;
    if (!artcc) return;

    // FAV data is per-ARTCC, so selecting a facility is what triggers the fetch. Once it lands
    // this re-enters with the shapes in hand; the cache makes every later switch instant.
    if (boundarySource === 'fav' && loadedFavArtcc !== artcc) {
        const token = ++favLoadToken;
        loadFavs(artcc).then(shapes => {
            if (token !== favLoadToken || activeBoundaryArtcc !== artcc) return;
            loadedFavArtcc = artcc;
            sectorShapes = shapes;
            rebuildAllBoundaryLayers();
        });
        return;
    }

    for (const cat of activeCats()) {
        const br = catBrightness(cat);
        if (br <= 0) continue;
        const key = `${artcc}:${cat}`;
        if (!boundaryLayers[key]) {
            const group = L.layerGroup();
            const dashArray = getBoundaryDashArray(cat);
            const polylineOptions = { color: bndColor(br), weight: 1, opacity: 1, interactive: false, className: 'bnd-path' };
            if (dashArray) polylineOptions.dashArray = dashArray;
            for (const sec of shapesForCat(artcc, cat)) {
                L.polyline(sec.coords, polylineOptions).addTo(group);
            }
            boundaryLayers[key] = group;
        }
        boundaryLayers[key].addTo(map);
    }
    // Every source's landing comes back through here, so this is the one place a zoom that was
    // waiting on its shapes gets served.
    settleFacilityZoom();
}

function setBoundaryBrightness(cat, brightness) {
    boundaryBrightness[cat] = brightness;
    if (!activeBoundaryArtcc) return;
    // One pseudo-layer in FL FOLLOW mode, so per-category patching does not apply.
    if (flFollowActive()) { rebuildAllBoundaryLayers(); return; }
    const key = `${activeBoundaryArtcc}:${cat}`;
    if (brightness <= 0) {
        if (boundaryLayers[key]) map.removeLayer(boundaryLayers[key]);
        return;
    }
    const col = bndColor(brightness);
    if (!boundaryLayers[key]) {
        const group = L.layerGroup();
        const dashArray = getBoundaryDashArray(cat);
        const polylineOptions = { color: col, weight: 1, opacity: 1, interactive: false, className: 'bnd-path' };
        if (dashArray) polylineOptions.dashArray = dashArray;
        for (const sec of sectorShapes.filter(s => s.artcc === activeBoundaryArtcc && s.category === cat && shapeInAltFilter(s))) {
            L.polyline(sec.coords, polylineOptions).addTo(group);
        }
        boundaryLayers[key] = group;
        boundaryLayers[key].addTo(map);
    } else {
        const dashArray = getBoundaryDashArray(cat);
        const styleUpdate = { color: col };
        if (dashArray) styleUpdate.dashArray = dashArray;
        else delete styleUpdate.dashArray;
        boundaryLayers[key].eachLayer(l => l.setStyle(styleUpdate));
        if (!map.hasLayer(boundaryLayers[key])) boundaryLayers[key].addTo(map);
    }
}

// ARTCCs that publish no FAVs, so there are no shapes to frame. Approximate, and only ever used to
// aim the map; the feed still draws no boundaries for them in FAV mode.
const NO_FAV_ARTCC_BOUNDS = {
    ZAN: [[51, -175], [72, -130]],
    ZHN: [[18, -161], [23, -154]],
    ZSU: [[16, -69], [20, -63]],
    ZUA: [[12, 143], [15.5, 146]],
};

// Facility wanted in frame, held until its shapes exist. FAVs load per-ARTCC, so at the moment a
// facility is chosen sectorShapes still holds the PREVIOUS ARTCC's volumes (or nothing).
let pendingFacilityZoom = null;

function zoomToFacility(artcc) {
    pendingFacilityZoom = artcc || null;
    settleFacilityZoom();
}

function settleFacilityZoom() {
    const artcc = pendingFacilityZoom;
    if (!artcc) return;
    const ready = boundarySource === 'fav' ? loadedFavArtcc === artcc : sectorShapes === kmlShapes;
    if (!ready) return;   // still loading
    pendingFacilityZoom = null;
    const sectors = sectorShapes.filter(s => s.artcc === artcc);
    if (sectors.length === 0) {
        if (NO_FAV_ARTCC_BOUNDS[artcc]) map.fitBounds(NO_FAV_ARTCC_BOUNDS[artcc], { padding: [20, 20] });
        return;
    }
    let minLat = 90, maxLat = -90, minLon = 180, maxLon = -180;
    for (const sec of sectors) {
        for (const [lat, lon] of sec.coords) {
            if (lat < minLat) minLat = lat;
            if (lat > maxLat) maxLat = lat;
            if (lon < minLon) minLon = lon;
            if (lon > maxLon) maxLon = lon;
        }
    }
    map.fitBounds([[minLat, minLon], [maxLat, maxLon]], { padding: [20, 20] });
}

// Boot the chosen source. ?bnd=kml|fav wins over the saved setting, so a link can pin either.
try {
    const saved = localStorage.getItem('eram.bndSource');
    if (saved === 'kml' || saved === 'fav') boundarySource = saved;
    const q = new URLSearchParams(location.search).get('bnd');
    if (q === 'kml' || q === 'fav') boundarySource = q;
    favAltFollow = localStorage.getItem('eram.bndAltFollow') === '1';
} catch (e) {}
// FAV loads per-ARTCC, so it waits for showBoundariesForFacility to name one; the KML is one
// 4.5 MB file covering every ARTCC, so it loads up front as it always did.
if (boundarySource === 'kml') loadKml();

// ════════════════════════════════════════════════════════════════════════════
// ARTCC boundaries (GeoJSON overlay)
// ════════════════════════════════════════════════════════════════════════════

async function loadArtccBound() {
    try {
        const resp = await fetch('/ARTCC_BOUND.geojson');
        if (!resp.ok) {
            console.warn('[ARTCC BOUND]', resp.status);
            return null;
        }
        return await resp.json();
    } catch (e) {
        console.warn('[ARTCC BOUND]', e);
        return null;
    }
}

function toggleArtccBound(show) {
    artccBoundShow = show;
    if (show) {
        if (artccBoundLayer) {
            map.addLayer(artccBoundLayer);
        } else {
            loadArtccBound().then(data => {
                if (data && data.features) {
                    artccBoundLayer = L.geoJSON(data, {
                        style: {
                            color: bndColor(artccBoundBrightness),
                            weight: 1,
                            opacity: 1,
                            fillOpacity: 0
                        },
                        interactive: false,
                        className: 'bnd-path'
                    });
                    if (artccBoundShow) {
                        map.addLayer(artccBoundLayer);
                    }
                }
            });
        }
    } else {
        if (artccBoundLayer && map.hasLayer(artccBoundLayer)) {
            map.removeLayer(artccBoundLayer);
        }
    }
    saveSettingsToLocalStorage();
}

function setArtccBoundBrightness(brightness) {
    artccBoundBrightness = brightness;
    if (artccBoundLayer) {
        const col = bndColor(brightness);
        artccBoundLayer.eachLayer(l => l.setStyle({ color: col }));
    }
    saveSettingsToLocalStorage();
}

async function loadStateBound() {
    try {
        const resp = await fetch('/STATE_BOUND.json');
        if (!resp.ok) {
            console.warn('[STATE BOUND]', resp.status);
            return null;
        }
        return await resp.json();
    } catch (e) {
        console.warn('[STATE BOUND]', e);
        return null;
    }
}

function toggleStateBound(show) {
    stateBoundShow = show;
    if (show) {
        if (stateBoundLayer) {
            map.addLayer(stateBoundLayer);
        } else {
            loadStateBound().then(data => {
                if (data && data.features) {
                    stateBoundLayer = L.geoJSON(data, {
                        style: {
                            color: bndColor(stateBoundBrightness),
                            weight: 1,
                            opacity: 1,
                            fillOpacity: 0
                        },
                        interactive: false,
                        className: 'bnd-path'
                    });
                    if (stateBoundShow) {
                        map.addLayer(stateBoundLayer);
                    }
                }
            });
        }
    } else {
        if (stateBoundLayer && map.hasLayer(stateBoundLayer)) {
            map.removeLayer(stateBoundLayer);
        }
    }
    saveSettingsToLocalStorage();
}

function setStateBoundBrightness(brightness) {
    stateBoundBrightness = brightness;
    if (stateBoundLayer) {
        const col = bndColor(brightness);
        stateBoundLayer.eachLayer(l => l.setStyle({ color: col }));
    }
    saveSettingsToLocalStorage();
}

// ════════════════════════════════════════════════════════════════════════════
// NASR overlay layers (airways, VORs, SID/STARs)
// ════════════════════════════════════════════════════════════════════════════
const nasrLayers = {};    // 'jroutes'|'vroutes'|'vors'|'proc:DCA' → L.layerGroup
const nasrCache = {};     // same keys → raw API data (cache across toggles)
const nasrBrightness = { jroutes: 0, vroutes: 0, vors: 0, airports: 0, centerlines: 0, proc: 0 };
let airportOverlayData = null; // cached from /api/nasr/airports
let centerlineData = null;     // cached from /api/nasr/centerlines

const nasrLoading = {};   // guard against double-click during async fetch
function nasrColor(brightness) { return bndColor(brightness); }  // same gray ramp as boundaries

async function showNasrLayer(layerKey, url, renderer) {
    const br = nasrBrightness[layerKey];
    if (br <= 0) {
        if (nasrLayers[layerKey]) { map.removeLayer(nasrLayers[layerKey]); delete nasrLayers[layerKey]; }
        return;
    }
    // Already showing — just update color
    if (nasrLayers[layerKey]) {
        const col = nasrColor(br);
        nasrLayers[layerKey].eachLayer(l => l.setStyle({ color: col }));
        return;
    }
    if (nasrLoading[layerKey]) return;
    // Fetch data (cached)
    if (!nasrCache[layerKey]) {
        nasrLoading[layerKey] = true;
        try {
            const resp = await fetch(url);
            if (!resp.ok) { console.warn(`[NASR] ${layerKey}: ${resp.status}`); delete nasrLoading[layerKey]; return; }
            nasrCache[layerKey] = await resp.json();
        } catch (e) { console.warn(`[NASR] ${layerKey}:`, e); delete nasrLoading[layerKey]; return; }
        delete nasrLoading[layerKey];
    }
    // Re-check brightness after async fetch (slider may have changed to 0)
    const finalBr = nasrBrightness[layerKey];
    if (finalBr <= 0) return;
    const group = L.layerGroup();
    renderer(nasrCache[layerKey], group, finalBr);
    nasrLayers[layerKey] = group;
    group.addTo(map);
}

function renderAirways(data, group, br) {
    const col = nasrColor(br);
    for (const awy of data) {
        if (awy.points.length < 2) continue;
        L.polyline(awy.points, { color: col, weight: 1, opacity: 1, interactive: false, className: 'bnd-path' }).addTo(group);
    }
}

function renderVors(data, group, br) {
    const col = nasrColor(br);
    for (const vor of data) {
        L.circleMarker([vor.lat, vor.lon], {
            radius: 4, color: col, weight: 1, opacity: 1, fill: false, interactive: false, className: 'bnd-path'
        }).addTo(group);
    }
}

function setupNasrSlider(sliderId, labelId, layerKey, url, renderer) {
    document.getElementById(sliderId).addEventListener('input', function () {
        nasrBrightness[layerKey] = parseInt(this.value);
        document.getElementById(labelId).textContent = nasrBrightness[layerKey];
        showNasrLayer(layerKey, url, renderer);
        saveSettingsToLocalStorage();
    });
}
setupNasrSlider('rng-jroutes', 'lbl-jroutes', 'jroutes', '/api/nasr/airways?type=hi', renderAirways);
setupNasrSlider('rng-vroutes', 'lbl-vroutes', 'vroutes', '/api/nasr/airways?type=lo', renderAirways);
setupNasrSlider('rng-vors', 'lbl-vors', 'vors', '/api/nasr/navaids', renderVors);

// Airport overlay — drawn on canvas in drawOverlay()
document.getElementById('rng-airports').addEventListener('input', async function () {
    nasrBrightness.airports = parseInt(this.value);
    document.getElementById('lbl-airports').textContent = nasrBrightness.airports;
    if (nasrBrightness.airports > 0 && !airportOverlayData) {
        try {
            const resp = await fetch('/api/nasr/airports');
            if (resp.ok) airportOverlayData = await resp.json();
        } catch (e) { console.warn('[NASR] airports:', e); }
    }
    drawOverlay();
    saveSettingsToLocalStorage();
});

document.getElementById('rng-centerlines').addEventListener('input', async function () {
    nasrBrightness.centerlines = parseInt(this.value);
    document.getElementById('lbl-centerlines').textContent = nasrBrightness.centerlines;
    if (nasrBrightness.centerlines > 0 && !centerlineData) {
        try {
            const resp = await fetch('/api/nasr/centerlines');
            if (resp.ok) centerlineData = await resp.json();
        } catch (e) { console.warn('[NASR] centerlines:', e); }
    }
    drawOverlay();
    saveSettingsToLocalStorage();
});

// Procedure overlay — managed via .SID/.STAR/.PROC MCA commands
// activeProcedures: Map<string, { layer: L.layerGroup, procs: Array, query: string }>
const activeProcedures = new Map();

function renderProcedureLegs(data, group, br) {
    const col = nasrColor(br);
    for (const proc of data) {
        for (const leg of proc.legs) {
            if (leg.length >= 2) {
                L.polyline(leg, { color: col, weight: 1, opacity: 1, dashArray: '6 4', interactive: false, className: 'bnd-path' }).addTo(group);
            }
        }
    }
}

document.getElementById('rng-proc').addEventListener('input', function () {
    nasrBrightness.proc = parseInt(this.value);
    document.getElementById('lbl-proc').textContent = nasrBrightness.proc;
    const col = nasrColor(nasrBrightness.proc);
    for (const [, entry] of activeProcedures) {
        if (nasrBrightness.proc <= 0) {
            if (map.hasLayer(entry.layer)) map.removeLayer(entry.layer);
        } else {
            if (!map.hasLayer(entry.layer)) entry.layer.addTo(map);
            entry.layer.eachLayer(l => l.setStyle({ color: col }));
        }
    }
    saveSettingsToLocalStorage();
});

function clearProcOverlay() {
    for (const [, entry] of activeProcedures) {
        if (map.hasLayer(entry.layer)) map.removeLayer(entry.layer);
    }
    activeProcedures.clear();
}

// ════════════════════════════════════════════════════════════════════════════
// MRMS weather radar overlay — ERAM-style pixel rendering
// Source: NOAA nowCOAST WMS (MRMS base reflectivity composite)
// https://nowcoast.noaa.gov/geoserver/observations/weather_radar/ows
// Updates every ~4 minutes, CORS-enabled, transparent PNG tiles
// NWS standard radar colors → parsed on canvas → remapped to ERAM categories:
//   Moderate (20-40 dBZ, NWS greens/yellows) → solid blue #0044ff
//   Heavy (40-55 dBZ, NWS oranges/reds) → checkered cyan #00ccff / black
//   Extreme (55+ dBZ, NWS dark reds/magentas) → solid cyan #00ccff
// ════════════════════════════════════════════════════════════════════════════
let nexradLayer = null;
let nexradLevel = 3;           // 0=OFF, 1=extreme(3), 2=heavy+extreme(23), 3=all(123)
let nexradBrightness = 30;
let _nexradReplaySlot = null;  // last IEM 5-min archive slot rendered during replay
const MRMS_WMS_URL = 'https://nowcoast.noaa.gov/geoserver/observations/weather_radar/ows';
// Replay clock snapped to the IEM 5-minute archive slot (null when live → use nowCOAST).
function nexradReplayTime() {
    if (!replayActive || !replayCurrentTime) return null;
    const t = new Date(replayCurrentTime);
    if (isNaN(t)) return null;
    t.setUTCSeconds(0, 0);
    t.setUTCMinutes(Math.floor(t.getUTCMinutes() / 5) * 5);
    return t.toISOString().slice(0, 19) + 'Z';
}

// WMS GetMap URL for one LIVE tile. Replay does not go through here — see conusComposite().
function nexradTileUrl(bbox) {
    return `${MRMS_WMS_URL}?service=WMS&version=1.1.1&request=GetMap` +
        `&layers=conus_base_reflectivity_mosaic&srs=EPSG:4326` +
        `&bbox=${bbox}&width=256&height=256&format=image/png&transparent=true`;
}

// ── Archived weather for replay ─────────────────────────────────────────────
//
// This used to ask IEM's n0q.cgi WMS for `&time=<replay clock>`. **That service has no absolute
// time dimension**, so it answered with current weather and replay drew live radar over archived
// traffic — measured 2026-11-03: five requests spanning nine days returned byte-identical PNGs,
// and the layer name we sent (`nexrad-n0q`) isn't even in its GetCapabilities. IEM only offers
// relative `-m05m`/`-m10m` layers: you can step back from now, not address a past instant.
//
// What IS time-addressed is IEM's archived CONUS composite — one PNG per 5-minute slot. It is a
// whole-continent image rather than tiles, so we fetch it once per slot and let every tile crop
// from it. Georeferencing comes from its own `.wld`: 0.005 deg/px from upper-left -126.0, 50.0,
// over 12200x5400 px, i.e. exactly lon -126..-65 / lat 23..50.
const IEM_ARCHIVE_BASE = 'https://mesonet.agron.iastate.edu/archive/data';
const CONUS_W = -126, CONUS_E = -65, CONUS_S = 23, CONUS_N = 50;
const CONUS_SCALE = 4;   // 12200x5400 -> 3050x1350. At native size the RGBA buffer is ~263 MB.

function archiveUrlForSlot(slotIso) {
    const t = new Date(slotIso);
    const p = n => String(n).padStart(2, '0');
    const y = t.getUTCFullYear(), mo = p(t.getUTCMonth() + 1), d = p(t.getUTCDate());
    const hh = p(t.getUTCHours()), mi = p(t.getUTCMinutes());
    return `${IEM_ARCHIVE_BASE}/${y}/${mo}/${d}/GIS/uscomp/n0q_${y}${mo}${d}${hh}${mi}.png`;
}

const _conusCache = new Map();   // slot ISO -> Promise<canvas|null>
const _conusReady = new Map();   // slot ISO -> canvas|null, once decoded (sync lookup for createTile)
function conusComposite(slotIso) {
    if (_conusCache.has(slotIso)) return _conusCache.get(slotIso);
    const p = new Promise(resolve => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
            const c = document.createElement('canvas');
            c.width = Math.round(img.naturalWidth / CONUS_SCALE);
            c.height = Math.round(img.naturalHeight / CONUS_SCALE);
            const g = c.getContext('2d', { willReadFrequently: true });
            // Nearest-neighbor deliberately: smoothing blends adjacent palette colors into hues
            // classifyNwsPixel never sees, so a green/yellow boundary would classify as neither.
            g.imageSmoothingEnabled = false;
            g.drawImage(img, 0, 0, c.width, c.height);
            _conusReady.set(slotIso, c);
            resolve(c);
        };
        img.onerror = () => resolve(null);
        img.src = archiveUrlForSlot(slotIso);
    });
    _conusCache.set(slotIso, p);
    // Bounded: scrubbing invents a slot every 5 replay-minutes and each canvas is ~16 MB.
    while (_conusCache.size > 3) {
        const k = _conusCache.keys().next().value;
        _conusCache.delete(k); _conusReady.delete(k);
    }
    return p;
}

// Classify NWS radar pixel to ERAM NEXRAD level (0=none, 1=moderate, 2=heavy, 3=extreme)
// MRMS reflectivity palette: blue/cyan (5-20 dBZ) → green (20-35) → yellow (35-45) → orange (45-50) → red (50-65) → magenta (65+)
// Blue/cyan = moderate (1), green = heavy (2), yellow+ = extreme (3)
function classifyNwsPixel(r, g, b, a) {
    if (a < 128) return 0;                              // filter anti-aliased edges
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    if (max < 30) return 0;
    const delta = max - min;
    if (delta < 15) return 0;                            // filter grays/unsaturated
    // Yellow/orange/red/magenta: R is significant and B is low → extreme (35+ dBZ)
    if (r > 80 && b < r * 0.5 && b < g * 0.5) return 3;
    // Blue/cyan dominant: moderate (5-20 dBZ)
    if (b > r && b >= g) return 1;
    // Green dominant: heavy (20-35 dBZ)
    if (g > r && g > b) return 2;
    // Fallback: extreme
    return 3;
}

// Recolor one 256x256 tile in place: NWS reflectivity palette -> the three ERAM categories,
// honouring the NX LVL filter. Shared by the live WMS tile and the archived composite crop so
// replay and live cannot drift apart in appearance.
function remapTile(ctx, level) {
    const imageData = ctx.getImageData(0, 0, 256, 256);
    const d = imageData.data;
    let any = false;
    for (let i = 0; i < d.length; i += 4) {
        const cat = classifyNwsPixel(d[i], d[i + 1], d[i + 2], d[i + 3]);
        if (cat === 0) { d[i + 3] = 0; continue; }
        // NX LVL filtering: 1=extreme only, 2=heavy+extreme, 3=all
        if (level === 1 && cat < 3) { d[i + 3] = 0; continue; }
        if (level === 2 && cat < 2) { d[i + 3] = 0; continue; }
        const px = i / 4;
        const tx = px % 256, ty = Math.floor(px / 256);
        if (cat === 1) {
            // Moderate: solid blue (#0044ff)
            d[i] = 0; d[i + 1] = 68; d[i + 2] = 255;
        } else if (cat === 2) {
            // Heavy: checkered cyan (#00ccff) and black
            if ((Math.floor(tx / 4) + Math.floor(ty / 4)) % 2 === 0) {
                d[i] = 0; d[i + 1] = 204; d[i + 2] = 255;
            } else {
                d[i] = 0; d[i + 1] = 0; d[i + 2] = 0;
            }
        } else {
            // Extreme: solid cyan (#00ccff)
            d[i] = 0; d[i + 1] = 204; d[i + 2] = 255;
        }
        d[i + 3] = 255;
        any = true;
    }
    if (any) ctx.putImageData(imageData, 0, 0);
    else ctx.clearRect(0, 0, 256, 256);
    return any;
}

// ── Recolor work off the critical path ───────────────────────────────────────────────────
// remapTile reads back and rewrites 65,536 pixels: ~5 ms a tile. A zoom on a full-screen scope
// asks for ~120 tiles at once, and doing them all inside createTile froze the page for 0.6-0.8 s
// (measured live, 2026-12-21). Now (1) each recolored tile is cached, so a tile the prefetch
// already did is one drawImage, and (2) the recolor itself runs in 8 ms slices between frames,
// visible tiles first, prefetch after. Leaflet keeps the previous zoom's tiles up until the new
// ones report done, so a tile finishing a frame later never shows a hole. Empty tiles (most of
// the map) are cached as EMPTY and cost no memory.
const WX_EMPTY = 'empty';
const _wxRemapCache = new Map();   // `${gen}|${level}|${key}` -> canvas | WX_EMPTY
const WX_REMAP_MAX = 600;          // entries; only tiles with weather hold a 256 KB canvas
function wxRemapGet(key) {
    const e = _wxRemapCache.get(key);
    if (e !== undefined) { _wxRemapCache.delete(key); _wxRemapCache.set(key, e); }   // LRU touch
    return e;
}
function wxRemapPut(key, v) {
    _wxRemapCache.set(key, v);
    while (_wxRemapCache.size > WX_REMAP_MAX) _wxRemapCache.delete(_wxRemapCache.keys().next().value);
}
// Draw `paint(ctx)` into a scratch canvas, recolor it, cache and return the result.
function wxRemapNow(key, level, paint) {
    const hit = wxRemapGet(key);
    if (hit !== undefined) return hit;
    const c = document.createElement('canvas');
    c.width = c.height = 256;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.imageSmoothingEnabled = false;
    paint(g);
    const v = remapTile(g, level) ? c : WX_EMPTY;
    wxRemapPut(key, v);
    return v;
}
const _wxJobsNow = [], _wxJobsLater = [];
let _wxSliceQueued = false;
function wxSchedule(job, visible) {
    (visible ? _wxJobsNow : _wxJobsLater).push(job);
    if (!_wxSliceQueued) { _wxSliceQueued = true; setTimeout(_wxSlice, 0); }
}
function _wxSlice() {
    _wxSliceQueued = false;
    const t0 = performance.now();
    while (_wxJobsNow.length || _wxJobsLater.length) {
        const job = _wxJobsNow.length ? _wxJobsNow.shift() : _wxJobsLater.shift();
        try { job(); } catch (e) { console.error('[NEXRAD]', e); }
        if (performance.now() - t0 > 8) break;
    }
    if (_wxJobsNow.length || _wxJobsLater.length) { _wxSliceQueued = true; setTimeout(_wxSlice, 0); }
}
function wxPaintTile(ctx, v) {
    if (v && v !== WX_EMPTY) ctx.drawImage(v, 0, 0);
}

// ── Weather tile cache + neighbor-zoom prefetch ────────────────────────────────────────────
// Crossing a zoom level builds a new tile set, and fetching it from nowCOAST takes long enough
// to see the old stretched weather swap out piece by piece. So fetched images are cached by URL,
// and after the map settles the zoom levels either side of the current one are fetched in the
// background. A zoom then finds its tiles already decoded, draws them in the same frame, and
// looks like nothing changed. Cached entries are PNG Images (mostly empty, a few KB each), not
// canvases, so the bound is cheap. `wxGen` changes on each 5-min refresh so stale weather is
// never served from cache.
let wxGen = 0;
const _wxImgCache = new Map();   // `${gen}|${url}` -> { img, state: 'loading'|'ok'|'err', waiters }
const WX_CACHE_MAX = 1500;
function wxImage(url) {
    const key = `${wxGen}|${url}`;
    let e = _wxImgCache.get(key);
    if (e) { _wxImgCache.delete(key); _wxImgCache.set(key, e); return e; }   // LRU touch
    e = { img: new Image(), state: 'loading', waiters: [] };
    const settle = st => { e.state = st; const w = e.waiters; e.waiters = []; for (const cb of w) cb(e); };
    e.img.crossOrigin = 'anonymous';
    e.img.onload = () => settle('ok');
    e.img.onerror = () => { settle('err'); _wxImgCache.delete(key); };   // retry next time
    e.img.src = url;
    _wxImgCache.set(key, e);
    while (_wxImgCache.size > WX_CACHE_MAX) _wxImgCache.delete(_wxImgCache.keys().next().value);
    return e;
}

const MrmsEramLayer = L.GridLayer.extend({
    createTile: function (coords, done) {
        const tile = document.createElement('canvas');
        tile.width = tile.height = 256;
        const ctx = tile.getContext('2d');
        const level = this.options.nxLevel || 3;
        // Build WMS GetMap URL
        const bounds = this._tileCoordsToBounds(coords);
        const sw = bounds.getSouthWest(), ne = bounds.getNorthEast();
        const bbox = `${sw.lng},${sw.lat},${ne.lng},${ne.lat}`;
        // GridLayer registers the tile only after createTile returns, so even a tile drawn
        // synchronously from cache must report on a microtask, never inline.
        const finish = () => Promise.resolve().then(() => done(null, tile));

        // Replay: crop this tile out of the archived CONUS composite for the current 5-min slot.
        // The lat/lon -> pixel mapping is linear, which is what the live WMS path already assumes
        // by asking for an EPSG:4326 bbox for a Mercator tile — so this adds no new distortion.
        const slot = nexradReplayTime();
        if (slot) {
            const rkey = `${slot}|${level}|${coords.z}/${coords.x}/${coords.y}`;
            const crop = (src, g) => {
                const x1 = (sw.lng - CONUS_W) / (CONUS_E - CONUS_W) * src.width;
                const x2 = (ne.lng - CONUS_W) / (CONUS_E - CONUS_W) * src.width;
                const y1 = (CONUS_N - ne.lat) / (CONUS_N - CONUS_S) * src.height;
                const y2 = (CONUS_N - sw.lat) / (CONUS_N - CONUS_S) * src.height;
                // Wholly outside the CONUS composite (Alaska, Hawaii, ocean) → leave it blank.
                if (x2 <= 0 || x1 >= src.width || y2 <= 0 || y1 >= src.height) return;
                g.drawImage(src, x1, y1, x2 - x1, y2 - y1, 0, 0, 256, 256);
            };
            const later = src => wxSchedule(() => {
                if (src) wxPaintTile(ctx, wxRemapNow(rkey, level, g => crop(src, g)));
                done(null, tile);
            }, true);
            const hit = wxRemapGet(rkey);
            if (hit !== undefined) { wxPaintTile(ctx, hit); finish(); return tile; }
            if (_conusReady.has(slot)) { later(_conusReady.get(slot)); return tile; }
            conusComposite(slot).then(later).catch(() => done(null, tile));
            return tile;
        }

        const url = nexradTileUrl(bbox);
        const rkey = `${wxGen}|${level}|${url}`;
        const hit = wxRemapGet(rkey);
        if (hit !== undefined) { wxPaintTile(ctx, hit); finish(); return tile; }
        const e = wxImage(url);
        const later = ent => wxSchedule(() => {
            if (ent.state === 'ok')   // blank tile on error
                wxPaintTile(ctx, wxRemapNow(rkey, level, g => g.drawImage(ent.img, 0, 0, 256, 256)));
            done(null, tile);
        }, true);
        if (e.state !== 'loading') later(e);
        else e.waiters.push(later);
        return tile;
    }
});

// Keep weather tiles loaded just beyond the screen, like aircraft are, so neither a pan nor a
// zoom ever shows a tile arriving. Two rings are kept warm in the image cache:
//   * the current zoom level, padded by PAD_NEAR of a screen on every side (pan margin)
//   * the levels either side, padded by PAD_ZOOM (zoom margin)
// Live only: replay crops one whole-CONUS composite already cached per slot.
//
// Requests go through a small queue (WX_PREFETCH_PARALLEL at a time, nearest to center first)
// rather than being fired all at once. Browsers cap connections per host, so a few hundred
// speculative requests would otherwise sit in front of a tile the user actually needs now.
// Tiles the layer asks for itself call wxImage() directly and never wait in this queue; a queued
// URL the layer has since fetched is simply skipped.
const WX_PAD_NEAR = 0.75, WX_PAD_ZOOM = 0.25, WX_PREFETCH_PARALLEL = 4, WX_PREFETCH_MAX = 500;
let _wxPrefetchTimer = null, _wxQueue = [], _wxActive = 0;
function _wxPump() {
    while (_wxActive < WX_PREFETCH_PARALLEL && _wxQueue.length) {
        const job = _wxQueue.shift();
        if (job.gen !== wxGen) continue;                       // refreshed since: stale weather
        if (_wxImgCache.has(`${wxGen}|${job.url}`)) continue;  // layer already fetched it
        const e = wxImage(job.url);
        if (e.state !== 'loading') continue;
        _wxActive++;
        const gen = job.gen, url = job.url;
        e.waiters.push(ent => {
            _wxActive--; _wxPump();
            const level = nexradLevel;
            if (ent.state === 'ok' && gen === wxGen && level > 0)
                wxSchedule(() => {
                    if (gen === wxGen) wxRemapNow(`${gen}|${level}|${url}`, level, g => g.drawImage(ent.img, 0, 0, 256, 256));
                }, false);
        });
    }
}
function _wxQueueRing(layer, z, pad, out) {
    if (z < 0 || z > layer.options.maxZoom) return;
    const b = map.getBounds().pad(pad);
    const nw = map.project(b.getNorthWest(), z).divideBy(256).floor();
    const se = map.project(b.getSouthEast(), z).divideBy(256).floor();
    const max = Math.pow(2, z);
    const cx = (nw.x + se.x) / 2, cy = (nw.y + se.y) / 2;
    for (let y = Math.max(0, nw.y); y <= Math.min(max - 1, se.y); y++) {
        for (let x = nw.x; x <= se.x; x++) {
            const c = L.point(((x % max) + max) % max, y); c.z = z;
            const tb = layer._tileCoordsToBounds(c);
            const sw = tb.getSouthWest(), ne = tb.getNorthEast();
            out.push({ gen: wxGen, d: Math.hypot(x - cx, y - cy) / Math.max(1, se.x - nw.x),
                       url: nexradTileUrl(`${sw.lng},${sw.lat},${ne.lng},${ne.lat}`) });
        }
    }
}
function prefetchNexradNeighbors() {
    if (!nexradLayer || !map.hasLayer(nexradLayer) || nexradReplayTime()) return;
    const layer = nexradLayer;
    const tz = Math.round(map.getZoom());
    const jobs = [];
    _wxQueueRing(layer, tz, WX_PAD_NEAR, jobs);
    _wxQueueRing(layer, tz + 1, WX_PAD_ZOOM, jobs);
    _wxQueueRing(layer, tz - 1, WX_PAD_ZOOM, jobs);
    // Nearest the screen's center first, whichever zoom it is at, and a cap so a huge window at
    // a deep zoom can't hammer nowCOAST. Replaces anything still queued from the last position.
    jobs.sort((p, q) => p.d - q.d);
    _wxQueue = jobs.slice(0, WX_PREFETCH_MAX);
    _wxPump();
}
// Settle (400 ms after the map stops) covers zooms and the end of a pan; the throttled 'move'
// keeps the ring following a long drag so the edge is already loaded when it arrives.
let _wxMoveLast = 0;
map.on('moveend', () => {
    clearTimeout(_wxPrefetchTimer);
    _wxPrefetchTimer = setTimeout(prefetchNexradNeighbors, 400);
});
map.on('move', () => {
    const now = performance.now();
    if (now - _wxMoveLast < 500) return;
    _wxMoveLast = now;
    prefetchNexradNeighbors();
});

function createNexradLayer() {
    const layer = new MrmsEramLayer({
        pane: 'nexrad',
        opacity: nexradBrightness / 100,
        maxZoom: 16,
        tileSize: 256,
        nxLevel: nexradLevel,
    });
    // Warm the neighboring zoom levels as soon as this view's tiles are in, so the very first
    // zoom after load/refresh is covered too (not only zooms after a pan).
    layer.on('load', () => {
        clearTimeout(_wxPrefetchTimer);
        _wxPrefetchTimer = setTimeout(prefetchNexradNeighbors, 400);
    });
    return layer;
}

function updateNexrad() {
    if (nexradLayer) { map.removeLayer(nexradLayer); nexradLayer = null; }
    if (nexradLevel === 0) return;
    nexradLayer = createNexradLayer();
    nexradLayer.addTo(map);
}

// Double-buffer refresh: add a fresh layer on top, remove the old one once new tiles load.
// Used by the 5-min live timer AND when the replay clock crosses a 5-min archive slot.
function refreshNexrad() {
    if (!nexradLayer) return;
    wxGen++;   // new weather: don't serve the previous 5 minutes from cache
    for (const k of _wxImgCache.keys()) if (!k.startsWith(`${wxGen}|`)) _wxImgCache.delete(k);
    if (!nexradReplayTime()) for (const k of _wxRemapCache.keys()) if (!k.startsWith(`${wxGen}|`)) _wxRemapCache.delete(k);
    _wxJobsLater.length = 0;   // background recolors of the old weather
    const oldLayer = nexradLayer;
    const newLayer = createNexradLayer();
    nexradLayer = newLayer;
    newLayer.addTo(map);
    newLayer.once('load', () => { if (map.hasLayer(oldLayer)) map.removeLayer(oldLayer); });
    // Safety: remove old layer after 15s even if load event doesn't fire
    setTimeout(() => { if (map.hasLayer(oldLayer)) map.removeLayer(oldLayer); }, 15000);
}

// Auto-refresh every 5 minutes (nowCOAST updates every ~4 min)
// A replay page builds no NEXRAD layer yet: it has no clock to ask the archive for, and
// building one now would fetch live weather. onStart creates it once the clock exists.
if (nexradLevel > 0 && !REPLAY_PAGE) updateNexrad();
SwimLive.every(refreshNexrad, 5 * 60 * 1000);

document.getElementById('sel-nxlvl').addEventListener('change', function () {
    const v = this.value;
    nexradLevel = v === '123' ? 3 : v === '23' ? 2 : v === '3' ? 1 : 0;
    updateNexrad();
    saveSettingsToLocalStorage();
});

document.getElementById('rng-nx').addEventListener('input', function () {
    nexradBrightness = parseInt(this.value);
    document.getElementById('lbl-nx').textContent = nexradBrightness;
    if (nexradLayer) nexradLayer.setOpacity(nexradBrightness / 100);
    saveSettingsToLocalStorage();
});

// ════════════════════════════════════════════════════════════════════════════
// Visibility & classification
// ════════════════════════════════════════════════════════════════════════════
function isEmergency(f) {
    return f.squawk === '7700' || f.squawk === '7600' || f.squawk === '7500';
}

// Seconds since the CLIENT last received an update for this track.
function clientAgeSec(f) {
    return f._clientLastUpdate != null ? (performance.now() - f._clientLastUpdate) / 1000 : 0;
}
// Effective track age. The server stops sending a GUFI's batches once another facility
// takes over (inter-ARTCC handoff), which FREEZES its server-side posAge at a small value
// — so a stale duplicate would otherwise look "fresh" forever, lingering as a frozen ghost
// and winning the callsign dedup over the live track (causing the disappear/reappear flicker).
// Taking the max with client-receipt age lets these ghosts age out and release the live track.
function effAgeSec(f) {
    return Math.max(f.posAge != null ? f.posAge : 0, clientAgeSec(f));
}

// How long a silent ACTIVE track stays on the scope.
// SFDPS routinely goes quiet on a GUFI for 5+ minutes and then resumes on the SAME GUFI, so dropping
// every track at 300s made live aircraft blink off and pop back mid-flight. Now 300s only hides a track
// when a live sibling GUFI is actually carrying the flight (the inter-ARTCC handoff case this guard was
// written for) — with nothing else to show we keep drawing it, already rendered as a coast track, until
// the hard drop. The server sends an explicit "remove" when a flight really ends, so we needn't guess.
const STALE_HIDE_SEC = 300;    // silent, and a live sibling is carrying the flight → hand over to it
const STALE_DROP_SEC = 1200;   // silent with nothing else to show → give up
function staleHidden(f) {
    if (f.flightStatus !== 'ACTIVE' || f.handoffEvent) return false;
    const age = effAgeSec(f);
    if (age <= STALE_HIDE_SEC) return false;
    if (age > STALE_DROP_SEC) return true;
    return !!(f.callsign && activeCallsignSet.has(f.callsign));
}

// isVisible is asked ~3 times per flight per redraw (callsign map, the marker loop, the overlay,
// STCA), ~30,000 calls on a full feed: measured live 2026-12-21 at ~50 ms of each 2-second
// redraw. The answer is kept per flight for one visibility epoch. doRender starts a new epoch
// once activeCallsignSet is rebuilt, and invalidateAllMarkers starts one on any display change,
// so between redraws every caller sees the same answer the drawn markers were built from.
let _visEpoch = 1;
function isVisible(f) {
    if (f._visE === _visEpoch) return f._vis;
    const v = _isVisibleNow(f);
    f._visE = _visEpoch; f._vis = v;
    return v;
}
function _isVisibleNow(f) {
    if (f.latitude == null || f.longitude == null) return false;
    // Allow DROPPED flights briefly — 1 minute grace for handoff transitions where
    // old center drops the track but new center hasn't sent position yet.
    // Uses server-side posAge (seconds since last position) — immune to snapshot resets.
    if (f.flightStatus === 'CANCELLED') return false;
    if (f.flightStatus === 'DROPPED' && (f.posAge == null || f.posAge > 60)) return false;
    // A DROPPED record whose callsign is ACTIVE and moving elsewhere is an orphaned handoff drop —
    // the aircraft is still flying, so don't show it as dropped (applies with or without a facility
    // selected, so it's hidden even in "All" where the callsign dedup doesn't run).
    if (f.flightStatus === 'DROPPED' && f.callsign && activeCallsignSet.has(f.callsign)) return false;
    if (f.flightStatus && f.flightStatus !== 'ACTIVE' && f.flightStatus !== 'DROPPED') return false;
    // Hide a silent ACTIVE track only once a live sibling is carrying the flight (or it's been silent
    // long enough to give up entirely) — see staleHidden().
    if (staleHidden(f)) return false;

    // Altitude filter (reported altitude in feet → FL in hundreds)
    // Exempt: FDB tracks, and any track the user explicitly toggled (fdbOverrides entry)
    if (altFilterLow > 0 || altFilterHigh < 999) {
        const cls = classifyTrack(f);
        if (!shouldShowFdb(f.gufi, cls) && !fdbOverrides.has(f.gufi)) {
            const alt = f.reportedAltitude;
            if (alt != null) {
                const fl = Math.round(alt / 100);
                if (fl < altFilterLow || fl > altFilterHigh) return false;
            }
        }
    }

    // NON MODE-C off: beacon targets without Mode C are not displayed (TI 6110.100 Table 4-6).
    if (!rfNonModeC && f.reportedAltitude == null && !fdbOverrides.has(f.gufi)
        && !shouldShowFdb(f.gufi, classifyTrack(f))) return false;

    // Auto-revived (post-QX, new moving position arrived) — grant visibility
    // unconditionally so the revive isn't a single-frame blink under
    // facility-only mode or after a handoff out of our facility. Status/age
    // filters above still apply, so a re-DROPPED ghost won't sneak back in.
    if (qxAutoRevived.has(f.gufi)) return true;
    // No facility selected → show all
    if (!myFacility) return true;
    // Show if controlling/reporting facility matches
    // In facilityOnly mode, only controllingFacility counts — reportingFacility alternates
    // between centers on each SFDPS update, causing flicker if used for strict filtering
    const fac = f.controllingFacility || '';
    const rptFac = f.reportingFacility || '';
    if (fac === myFacility || (!facilityOnly && rptFac === myFacility)) return true;
    // Show if handoff involves our facility
    if (f.handoffReceiving && extractFac(f.handoffReceiving) === myFacility) return true;
    if (f.handoffTransferring && extractFac(f.handoffTransferring) === myFacility) return true;
    // "Facility only" — strict mode: only show aircraft reported by our facility (above checks)
    if (facilityOnly) return false;
    // Keep flights visible that were previously own/ho (prevents disappearing during handoff transitions)
    if (wasOwnOrHo.has(f.gufi)) return true;
    // Keep flights visible that have a recent completed handoff involving us
    if (hoCompletedInfo.has(f.gufi)) return true;
    // Grace period: keep recently-visible flights for 300s to prevent flicker on facility field changes
    const lastVis = lastVisibleAt.get(f.gufi);
    if (lastVis && performance.now() - lastVis < 300000) return true;
    return false;
}

// Do we actually control this track right now? This is ownership in the ERAM
// sense (the controlling unit is one of our sectors) and is deliberately blind
// to handoff state: an outgoing handoff we've proposed but the receiver hasn't
// accepted still leaves us controlling. Callers that care about display class
// want classifyTrack(); callers that care about "is this on my frequency" —
// auto VCI — want this.
function iControl(f) {
    if (!myFacility || mySectors.size === 0) return false;
    const fac = f.controllingFacility || f.reportingFacility || '';
    return fac === myFacility && mySectors.has(f.controllingSector || '');
}

function classifyTrack(f) {
    if (isEmergency(f)) return 'emrg';
    if (!myFacility) return 'other';
    // Sectors must be selected to have own/ho tracks — prevents entire ARTCC from being FDB
    if (mySectors.size === 0) return 'other';

    const hoEvt = hoEventType(f.handoffEvent);

    // Active handoff involving our sector(s)
    if (hoEvt) {
        const recvFac = extractFac(f.handoffReceiving);
        const xferFac = extractFac(f.handoffTransferring);
        const recvSec = extractSec(f.handoffReceiving);
        const xferSec = extractSec(f.handoffTransferring);
        const recvIsMe = recvFac === myFacility && mySectors.has(recvSec);
        const xferIsMe = xferFac === myFacility && mySectors.has(xferSec);
        if (recvIsMe || xferIsMe) return 'ho';
    }

    if (iControl(f)) return 'own';
    return 'other';
}

function extractFac(unitStr) { return unitStr ? unitStr.split('/')[0] : ''; }
function extractSec(unitStr) { if (!unitStr) return ''; const p = unitStr.split('/'); return p.length > 1 ? p[1] : ''; }

// Get CID for the observed facility (each ARTCC assigns its own CID to a flight)
function getCid(f) {
    // Each ARTCC assigns its own CID — only show the selected facility's CID.
    // Never show a foreign facility's CID (controllers only see their own).
    let cid;
    if (myFacility) {
        cid = (f.computerIds && f.computerIds[myFacility]) || '';
        // This facility recycled the CID to a different flight — the number now belongs to that one, so
        // don't label this track with it, and don't go looking for it on a sibling either. (The track
        // itself stays on the scope: a recycled CID says nothing about whether THIS aircraft is still
        // flying, and hiding it outright made live targets vanish mid-flight.)
        if (f.gufi && isCidRecycled(f.gufi, f)) cid = '';
        // Fallback: the displayed GUFI may not carry this facility's CID (it lives on a sibling
        // GUFI of the same callsign after a handoff) — pull it from the per-callsign union. The
        // union spans the aircraft's whole history here too, so a number this ARTCC has since
        // given to a different aircraft must not be borrowed back.
        else if (!cid && f.callsign) {
            cid = cidUnionByCallsign.get(f.callsign)?.[myFacility] || '';
            if (cid && _cidHeldByOther(cid, f.callsign)) cid = '';
        }
    } else {
        // No facility selected ("All") — show most recent CID from any facility
        cid = f.computerId || '';
    }
    // ERAM CIDs are 3 characters — SFDPS sometimes sends 4-digit with leading zero
    if (cid.length > 3) cid = cid.replace(/^0+/, '').padStart(3, '0');
    return cid;
}

// Handoff event classification — SFDPS sends INITIATION/ACCEPTANCE/UPDATE/EXECUTION
function hoEventType(evt) {
    if (!evt) return '';
    const e = evt.toUpperCase();
    if (e === 'INITIATION' || e.startsWith('PROPOS')) return 'PROPOSED';
    if (e === 'ACCEPTANCE' || e.startsWith('ACCEPT')) return 'ACCEPTED';
    if (e === 'UPDATE') return 'PROPOSED';  // UPDATE during active handoff — treat as proposed
    if (e.startsWith('EXECUT')) return 'EXECUTING';
    return '';  // CANCELLATION, COMPLETED, etc. — not active
}

// ════════════════════════════════════════════════════════════════════════════
// ERAM Full Data Block formatting
// ════════════════════════════════════════════════════════════════════════════
//
// Line 0: P/A (point out) — above data block
// Column 0: R (not your control) — left of data block, bulges out
// Line 1: Field A (callsign) + SatComm (*)
// Line 2: Field B (assigned alt) + status char + Field C (reported alt)
// Line 3: Field D (CID) + Field E (GS/Hxxx/Oxxx/EMRG)
// Line 4: Field F (destination ICAO)
//
// Status chars: C=conforming(hide Field C), T=interim, L=local interim,
//   P=procedure, ↑=climbing, ↓=descending, +=above, -=below,
//   X=no Mode C, N=no target, B=block alt, /=VFR

const LDR_LEN = 40; // leader line length
// Character pitch in px. The fitted ERAMv300 advances whole pixels, 0.7 of the size rounded (the
// CUTS table in tools/fonts/fit_eram_font.py); the other faces keep the approximate 0.625.
function charW(size) { return fontFace === 'eram' ? Math.round(size * 0.7) : size * 0.625; }
// Column 0 (R / VCI) is 1.5 characters, on a whole pixel so the text after it stays on one too.
function col0Css(size) { return fontFace === 'eram' ? `${Math.ceil(charW(size) * 1.5)}px` : '1.5ch'; }
// Portal fence and dwell border: top edge (under line 0 when there is one) and the fence's 3 rows.
function fenceTop(line0) {
    if (fontFace === 'eram') return line0 ? 'calc(1lh + 1px)' : '0px';
    return line0 ? 'calc(1.25em + 3px)' : '2px';
}
function fenceHeight() { return fontFace === 'eram' ? '3lh' : '3.75em'; }
let CHAR_W = Math.round(fontSize * 0.7);    // updateFontSize() keeps both current
let LINE_H = 10;                            // line-height

// Data block position offsets (numpad layout):
//   Standard (789 top):  7=NW 8=N  9=NE / 4=W 5=def 6=E / 1=SW 2=S 3=SE
//   Inverted (123 top):  1=NW 2=N  3=NE / 4=W 5=def 6=E / 7=SW 8=S 9=SE
const NUMPAD_INVERT = { 1: 7, 2: 8, 3: 9, 7: 1, 8: 2, 9: 3 };
function numpadPos(n) {
    // When "Std numpad (789 top)" is checked, standard layout — no remap.
    // When unchecked (inverted, 123 top), swap top/bottom rows.
    const inverted = !document.getElementById('numpad-inverted')?.checked;
    return inverted ? (NUMPAD_INVERT[n] ?? n) : n;
}
// Effective data block position: an explicit controller placement always wins,
// otherwise the auto-offset pass's choice, otherwise 0 (= NE default).
function effDbPos(gufi) {
    return dbPositions.get(gufi) ?? autoDbPositions.get(gufi) ?? 0;
}

// posOverride lets the auto-offset pass ask "where would the block land if it
// were at position N?" without mutating state.
function getLeaderOffset(gufi, posOverride) {
    const pos = posOverride ?? effDbPos(gufi);
    const level = ldrLenOverrides.get(gufi) ?? fdbLdrDefault;
    const len = level * LDR_LEN;
    if (len === 0) return { dx: 0, dy: 0 };
    let D = len * 0.707; // diagonal distance
    if (fontFace === 'eram') D = Math.round(D);   // whole px: the block's text hangs from it
    if (!pos || pos === 9) return { dx: D, dy: -D };             // NE (default)
    switch (pos) {
        case 1: return { dx: -D, dy: D };      // SW
        case 2: return { dx: 0, dy: len };      // S
        case 3: return { dx: D, dy: D };        // SE
        case 4: return { dx: -len, dy: 0 };     // W
        case 5:
        case 6: return { dx: len, dy: 0 };      // E
        case 7: return { dx: -D, dy: -D };      // NW
        case 8: return { dx: 0, dy: -len };     // N
        case 9: return { dx: D, dy: -D };       // NE
        default: return { dx: D, dy: -D };     // NE (default)
    }
}

// Position data block so the leader line endpoint aligns with the correct edge/line.
// FDB anchor varies by direction:
//   N:  left edge, between lines 3-4    NE: left edge, between lines 1-2 (manual Fig 4-26)
//   E:  left edge, between lines 2-3    SE: left edge, between lines 1-2
//   S:  left edge, between lines 1-2    SW: right edge, between lines 1-2
//   W:  right edge, between lines 2-3   NW: right edge, between lines 2-3
// xShift: 0 = left-aligned (text extends right), -1 = right-aligned (text extends left)
function getDbAnchor(gufi, numLines, posOverride) {
    const pos = posOverride ?? (effDbPos(gufi) || 9);
    const isLeft = (pos === 1 || pos === 4 || pos === 7);

    if (numLines === 2) {
        // LDB: anchor between lines 1-2 for all directions
        return { xShift: isLeft ? -1 : 0, yShift: -LINE_H };
    }

    // FDB (4 lines): direction-specific anchor
    switch (pos) {
        case 8: return { xShift: 0,  yShift: -3 * LINE_H };  // N:  left edge, between 3-4
        case 9: return { xShift: 0,  yShift: -LINE_H };       // NE: left edge, between 1-2 (TI 6110.100 Fig 4-26; CRC draws it at 2-3)
        case 5:
        case 6: return { xShift: 0,  yShift: -2 * LINE_H };  // E:  left edge, between 2-3
        case 3: return { xShift: 0,  yShift: -LINE_H };       // SE: left edge, between 1-2
        case 2: return { xShift: 0,  yShift: -LINE_H };       // S:  left edge, between 1-2
        case 1:
        case 4: {
            // TI 6110.100 4.14 note + Fig 4-28: a short call sign in the W or SW position
            // takes the leader to line one, ending at the end of the call sign.
            const sw = shortCallsignLine1(gufi);
            if (sw != null) return { xShift: -1, yShift: fontFace === 'eram' ? -Math.round(0.5 * LINE_H) : -0.5 * LINE_H, line1W: sw };
            return pos === 1
                ? { xShift: -1, yShift: -LINE_H }                 // SW: right edge, between 1-2
                : { xShift: -1, yShift: -2 * LINE_H };            // W:  right edge, between 2-3
        }
        case 7: return { xShift: -1, yShift: -2 * LINE_H };   // NW: right edge, between 2-3
        default: return { xShift: 0, yShift: -2 * LINE_H };
    }
}

// Width in px of FDB line 1 (Column 0 + call sign) when the call sign is shorter than
// the lines under it, else null. Used for the W/SW short call sign leader (Fig 4-28).
function shortCallsignLine1(gufi) {
    const f = flights.get(gufi);
    if (!f) return null;
    const cs = (f.callsign || '???').length;
    const below = Math.max(7, (formatAltLine(f) || '').length);
    if (cs >= below) return null;
    return Math.round((1.5 + cs) * CHAR_W);
}

// Check if flight is in reduced separation area (at or below FL230)
function isReducedSep(f) {
    const alt = f.reportedAltitude ?? f.assignedAltitude;
    return alt != null && alt <= 23000;
}

function isCoasting(f) {
    // Primary: ERAM-authoritative coast indicator (from SFDPS position @coastIndicator attribute)
    if (f.CoastIndicator) return true;
    // Fallback: time-based heuristic — no position update for >26s (2 SFDPS cycles + 1s batch + jitter)
    if (f.posAge != null && f.flightStatus === 'ACTIVE' && f.posAge > 26) return true;
    return false;
}

// Compute display position: extrapolate using track velocity when position is stale (>12s).
// Uses ERAM-predicted target position as the 12s extrapolation point, then continues with
// velocity vector beyond that. Returns [lat, lon] for marker placement.
function displayPosition(f) {
    const age = f.posAge ?? 0;
    // Fresh position or no velocity — use actual
    if (age <= 12 || f.trackVelocityX == null || f.trackVelocityY == null)
        return [f.latitude, f.longitude];
    // Coasting (ERAM-confirmed or >26s) — freeze at last known position
    if (isCoasting(f)) return [f.latitude, f.longitude];
    // Stale (12-26s): extrapolate using velocity vector
    const dt = age / 3600;  // hours
    const dLat = f.trackVelocityY * dt / 60;  // knots → degrees lat (1° ≈ 60nm)
    const dLon = f.trackVelocityX * dt / (60 * Math.cos(f.latitude * Math.PI / 180));
    return [f.latitude + dLat, f.longitude + dLon];
}

// Check if this flight's CID has been recycled to a different, fresher flight.
// Built lazily on first call per render frame, then cached.
const _cidOwnerCache = new Map();  // cid → { gufi, claim, age } of the record that holds it now
let _cidCacheFrame = 0;
// Treat a candidate as eligible to "claim" a CID only if it would actually
// render — otherwise CANCELLED/COMPLETED/no-position/stale records (which
// still carry a computerIds entry) silently steal the slot from a live
// flight and hide it. Mirrors the status guards in the callsign-dedup pass
// (renderTracks ~line 3241). Returns false for anything that isVisible()
// would already reject so the cache and the renderer agree on who counts.
function _cidEligible(f) {
    if (!f) return false;
    if (f.flightStatus === 'CANCELLED') return false;
    if (f.latitude == null || f.longitude == null) return false;
    if (f.flightStatus === 'DROPPED' && (f.posAge == null || f.posAge > 60)) return false;
    if (f.flightStatus && f.flightStatus !== 'ACTIVE' && f.flightStatus !== 'DROPPED') return false;
    if (staleHidden(f)) return false;
    return true;
}
// Who may hold this facility's CID. `computerIds` is a permanent per-flight history: once ZDC
// assigns a flight a CID the entry is kept for the life of the record (60 min), so a flight that
// crossed ZDC an hour ago still carries ZDC's number long after ERAM recycled it to someone else.
// With ~6K flights carrying up to 7 ARTCC CIDs each, collisions are constant — measured 50-77
// colliding CIDs per center at any moment.
//
// Freshness cannot arbitrate that: both records are getting position updates every few seconds
// from their *current* centers, so `posAge` picked an essentially arbitrary winner and blanked the
// loser — including when the loser was the one actually in this ARTCC's airspace. That's what made
// CIDs go missing on live, in-facility targets (3-10% of the scope).
//
// Presence decides instead: the number belongs to whoever this ARTCC is working or publishing now.
// Checked against live traffic, this resolves every collision — either exactly one record is at the
// facility, or none is (both have moved on, so neither is on this controller's scope and there is
// nothing to arbitrate).
function _cidClaim(f) {
    if (f.controllingFacility === myFacility) return 3;   // this ARTCC is working it
    if (f.reportingFacility === myFacility) return 2;     // still being published by this ARTCC
    return 0;                                             // gone — its CID entry is a leftover
}
function _buildCidCache() {
    _cidOwnerCache.clear();
    if (!myFacility) return;
    for (const [gufi, f] of flights) {
        const cid = f.computerIds?.[myFacility];
        if (!cid) continue;
        if (!_cidEligible(f)) continue;   // ghost records can't claim a CID
        const claim = _cidClaim(f);
        if (!claim) continue;             // left the facility — can't take the number off someone here
        // Use a high default so "no posAge" loses to any concrete posAge,
        // rather than the previous `?? 0` which made unknown look freshest.
        const age = f.posAge ?? Number.POSITIVE_INFINITY;
        const prev = _cidOwnerCache.get(cid);
        if (!prev || claim > prev.claim || (claim === prev.claim && age < prev.age))
            _cidOwnerCache.set(cid, { gufi, claim, age });
    }
}
// Is this CID currently held at this facility by a *different* aircraft? (A sibling GUFI of the
// same callsign is the same airplane, so that doesn't count.) Used to vet a CID borrowed from the
// per-callsign union, which `isCidRecycled` can't see — it reads the record's own entry.
function _cidHeldByOther(cid, callsign) {
    if (!myFacility) return false;
    if (_cidCacheFrame !== renderFrameCount) {
        _cidCacheFrame = renderFrameCount;
        _buildCidCache();
    }
    const owner = _cidOwnerCache.get(cid);
    if (!owner) return false;
    return flights.get(owner.gufi)?.callsign !== callsign;
}

function isCidRecycled(gufi, f) {
    if (!myFacility) return false;
    const cid = f.computerIds?.[myFacility];
    if (!cid) return false;
    // Rebuild cache once per render frame
    if (_cidCacheFrame !== renderFrameCount) {
        _cidCacheFrame = renderFrameCount;
        _buildCidCache();
    }
    const owner = _cidOwnerCache.get(cid);
    // No owner means nobody at this facility holds the number — then a leftover entry is simply
    // this ARTCC's last CID for the aircraft, in use by no one, so it's left on display.
    return owner != null && owner.gufi !== gufi;
}

// History symbol character per target type (drawn on canvas)
function getSymbolChar(f) {
    // Coast: no position update for >2 scan cycles
    if (isCoasting(f)) return '#';
    // Reduced separation: at or below FL230 → dot
    if (f.callsign && isReducedSep(f)) return '\u2022';  // • dot
    if (String(f.squawk || '') === '1200') return 'V';  // Code 1200 Beacon (TI 6110.100 Table 4-1)
    if (f.callsign) return '\\';   // Correlated Beacon (most common)
    if (f.squawk) return '/';      // Uncorrelated Beacon
    return '\u25C7';               // ◇ Unknown
}

// Should column 0 "R" indicator show? (track not under our control)
// R = position does not own the track:
//   - Outgoing ACCEPTED/completed: we gave it away → R
//   - Incoming PROPOSED: offered to us but not yet accepted → R
//   - Incoming ACCEPTED/completed: we accepted, we own it → no R
//   - Outgoing PROPOSED: we initiated but still own it → no R
//   - Other tracks not ours at all → R
function shouldShowR(f, cls) {
    if (!myFacility || mySectors.size === 0) return false;
    if (cls === 'emrg') return false;

    // Controlling sector is authoritative — trust what SFDPS says
    if (cls === 'own') return false;
    const ctrlFac = f.controllingFacility || '';
    const ctrlSec = f.controllingSector || '';
    if (ctrlFac === myFacility && mySectors.has(ctrlSec)) return false;

    // Active handoff involving our sector(s)
    const hoEvt = hoEventType(f.handoffEvent);
    if (hoEvt && f.handoffReceiving) {
        const recvFac = extractFac(f.handoffReceiving);
        const recvSec = extractSec(f.handoffReceiving);
        const xferFac = extractFac(f.handoffTransferring);
        const xferSec = extractSec(f.handoffTransferring);
        const recvIsMe = recvFac === myFacility && mySectors.has(recvSec);
        const xferIsMe = xferFac === myFacility && mySectors.has(xferSec);

        if (xferIsMe && hoEvt === 'PROPOSED') return false;  // We initiated, still own it
        if (xferIsMe && hoEvt === 'ACCEPTED') return true;   // We gave it away
        if (recvIsMe && hoEvt === 'PROPOSED') return true;    // Incoming, not yet accepted
        if (recvIsMe && hoEvt === 'ACCEPTED') return false;   // We accepted, we own it
    }

    // Completed handoff — informational (O display), R follows controlling sector above
    const completed = hoCompletedInfo.get(f.gufi);
    if (completed) {
        const recvIsMe = extractFac(completed.receiving) === myFacility && mySectors.has(extractSec(completed.receiving));
        if (recvIsMe) return false;  // Incoming completed — we now own it, no R
        const xferIsMe = extractFac(completed.transferring) === myFacility && mySectors.has(extractSec(completed.transferring));
        if (xferIsMe) return true;   // Outgoing completed — show R
    }

    // Default: R for any track we don't own
    return true;
}

// Determine if a track should show FDB (full data block) or LDB (limited)
function shouldShowFdb(gufi, cls) {
    // User override takes priority
    if (fdbOverrides.has(gufi)) return fdbOverrides.get(gufi);
    // Quick Look sectors: force FDB on tracks in QL'd sectors
    if (quickLookSectors.size > 0) {
        const f = flights.get(gufi);
        if (f) {
            const sec = f.controllingSector || '';
            if (quickLookSectors.has(sec)) return true;
        }
    }
    // Quick Look destinations: force FDB on flights to QL'd airports
    if (quickLookDests.size > 0) {
        const f = flights.get(gufi);
        if (f && f.destination && quickLookDests.has(f.destination.toUpperCase())) return true;
    }
    // NK arrival force (TMU): force FDB on every flight landing at an NK-enabled airport
    if (nkDests.size > 0) {
        const f = flights.get(gufi);
        if (f && f.destination && nkDests.has(f.destination.toUpperCase())) return true;
    }
    // Point-out tracks force FDB
    {
        const f = flights.get(gufi);
        if (f && getPointoutIndicator(f)) return true;
    }
    // Default: own and handoff tracks get FDB, others get LDB
    return cls === 'own' || cls === 'ho' || cls === 'emrg';
}

// Dwell emphasis helpers — apply/remove box + LDB brightness boost
function applyDwell(el, gufi) {
    const dbEl = el.querySelector('.ac-db');
    if (!dbEl) return;
    dbEl.classList.add('dwell');

    // Hide portal fence while dwell is active (use class so it persists after HTML rebuilds)
    el.classList.add('dwell-hide-fence');

    // FDB: add a real border element sized from actual DOM measurements
    if (dbEl.classList.contains('fdb') && !dbEl.querySelector('.dwell-border')) {
        const b = document.createElement('div');
        b.className = 'dwell-border';
        const w = dbEl.offsetWidth;
        const h = dbEl.offsetHeight;
        // Past column 0 + VCI, scales with font size. The fitted face needs column 0 exactly, or the
        // right edge cuts the last character.
        const chOff = fontFace === 'eram' ? parseInt(col0Css(fontSize), 10) : Math.round(CHAR_W * 2.2);
        // If Line 0 (point-out indicator) is present, exclude it from the dwell border
        const f0 = flights.get(gufi);
        const hasLine0 = f0 && getPointoutIndicator(f0);
        const heightAdj = hasLine0 ? Math.round(LINE_H) : 0;
        // Use fence positioning for top/left, but data block dimensions for width/height
        const topStyle = fenceTop(hasLine0);
        b.style.cssText = `position:absolute;top:${topStyle};left:calc(var(--ac-col0,1.5ch) + 1px);width:${w - chOff}px;height:${h - heightAdj}px;border:1px solid #FFFF44;pointer-events:none;box-sizing:border-box;z-index:10;opacity:1;`;
        dbEl.appendChild(b);
    }
    // Brighten both FDB and LDB on hover
    dbEl.style.opacity = '1';
}
function removeDwell(el, gufi) {
    const dbEl = el.querySelector('.ac-db');
    if (!dbEl) return;
    dbEl.classList.remove('dwell');
    const b = dbEl.querySelector('.dwell-border');
    if (b) b.remove();

    // Show portal fence again
    el.classList.remove('dwell-hide-fence');

    const f = flights.get(gufi);
    if (f && !shouldShowFdb(gufi, classifyTrack(f))) dbEl.style.opacity = String(ldbBrightness / 100);
}

// Build target symbol as pure CSS geometry — no font metrics, pixel-perfect centering at (0,0)
// Aircraft icon for TMU mode (pointing north/up, rotated by heading)
const AIRCRAFT_ICON_PATH = 'M 0 -8 L 1.3 -5 L 1.3 -1 L 8 2 L 7.5 3 L 1.8 1.5 L 1.8 5 L 4 7 L 0 6 L -4 7 L -1.8 5 L -1.8 1.5 L -7.5 3 L -8 2 L -1.3 -1 L -1.3 -5 Z';

// FDB position symbol (Table 4-2): H for a flight in hold, else the flat-track diamond. A coast
// track shows # instead (4.5.2), which the caller handles by drawing neither.
function positionSymHtml(f, emrgCls) {
    if (holdInfo(f)) return `<div class="ac-sym-hold${emrgCls}">H</div>`;
    return `<div class="ac-sym-flat-track${emrgCls}"></div>`;
}

function buildTargetSym(symChar, isEmrg, extraStyle) {
    const c = isEmrg ? '#ff4444' : '#cccc44';
    const st = extraStyle ? extraStyle + ';' : '';
    // Invisible 16×16 hit area centered at (0,0) so thin symbols are easy to click
    const hit = `<div style="position:absolute;width:16px;height:16px;left:-8px;top:-8px;pointer-events:auto;cursor:inherit;z-index:2;"></div>`;
    if (symChar === '\\') {
        // Correlated beacon: 2px × 14px line, rotate(-45deg) = backslash \
        return hit + `<div style="position:absolute;width:2px;height:14px;left:-1px;top:-7px;background:${c};transform:rotate(-45deg);pointer-events:none;z-index:2;${st}"></div>`;
    }
    if (symChar === '/') {
        // Uncorrelated beacon: 2px × 14px line, rotate(45deg) = forward slash /
        return hit + `<div style="position:absolute;width:2px;height:14px;left:-1px;top:-7px;background:${c};transform:rotate(45deg);pointer-events:none;z-index:2;${st}"></div>`;
    }
    if (symChar === 'V') {
        // Code 1200 beacon: two strokes meeting at the bottom
        return hit + `<div style="position:absolute;pointer-events:none;z-index:2;${st}">`
            + `<div style="position:absolute;width:2px;height:12px;left:-4px;top:-6px;background:${c};transform:rotate(-20deg)"></div>`
            + `<div style="position:absolute;width:2px;height:12px;left:2px;top:-6px;background:${c};transform:rotate(20deg)"></div>`
            + `</div>`;
    }
    if (symChar === '\u2022') {
        // Reduced separation: 5px filled circle centered at (0,0)
        return hit + `<div style="position:absolute;width:5px;height:5px;left:-2.5px;top:-2.5px;border-radius:50%;background:${c};pointer-events:none;z-index:2;${st}"></div>`;
    }
    if (symChar === '#') {
        // Coast track: # — 2 horizontal lines + 2 slanted vertical lines (like /)
        const sz = 14, g = 5, w = 2;
        return hit + `<div style="position:absolute;pointer-events:none;z-index:2;${st}">`
            + `<div style="position:absolute;width:${sz}px;height:${w}px;left:${-sz/2}px;top:${-g/2 - w/2}px;background:${c}"></div>`
            + `<div style="position:absolute;width:${sz}px;height:${w}px;left:${-sz/2}px;top:${g/2 - w/2}px;background:${c}"></div>`
            + `<div style="position:absolute;width:${w}px;height:${sz}px;left:${-g/2 - w/2}px;top:${-sz/2}px;background:${c};transform:skewX(-15deg)"></div>`
            + `<div style="position:absolute;width:${w}px;height:${sz}px;left:${g/2 - w/2}px;top:${-sz/2}px;background:${c};transform:skewX(-15deg)"></div>`
            + `</div>`;
    }
    // Diamond (◇): FDB draws via ac-sym-flat-track; LDB still needs a hit area
    return hit;
}

function buildMarkerHtml(f, cls) {
    const isEmrg = cls === 'emrg';
    const emrgCls = isEmrg ? ' emrg' : '';

    const symChar = getSymbolChar(f);

    const coast = symChar === '#';

    if (!showFdb) {
        // Data blocks off — just target symbol + diamond (no diamond for coast tracks)
        let html = buildTargetSym(symChar, isEmrg);
        if (!coast) html += positionSymHtml(f, emrgCls);
        return html;
    }

    const useFdb = shouldShowFdb(f.gufi, cls);

    // TMU mode: render aircraft icon instead of data block (only for FDB flights with position)
    if (tmuMode && useFdb && f.latitude && f.longitude) {
        const c = isEmrg ? '#ff4444' : '#cccc44';
        const hdg = f.trackVelocityX && f.trackVelocityY
            ? Math.atan2(f.trackVelocityX, f.trackVelocityY) * 180 / Math.PI
            : 0;
        const hit = `<div style="position:absolute;width:24px;height:24px;left:-12px;top:-12px;pointer-events:auto;cursor:inherit;z-index:2;"></div>`;
        const icon = `<svg viewBox="-9 -9 18 18" width="18" height="18" style="position:absolute;left:-9px;top:-9px;pointer-events:none;z-index:1;"><g transform="rotate(${hdg})"><path d="${AIRCRAFT_ICON_PATH}" fill="${c}"/></g></svg>`;
        return hit + icon;
    }

    // FDB: diamond + symbol; LDB: just the symbol character (no diamond for coast tracks)
    let html;
    if (useFdb) {
        html = buildTargetSym(symChar, isEmrg);
        if (!coast) html += positionSymHtml(f, emrgCls);
    } else {
        const ldbOp = ldbBrightness / 100;
        html = buildTargetSym(symChar, isEmrg, `opacity:${ldbOp}`);
    }

    const color = isEmrg ? EMRG_COLOR : TRACK_COLOR;
    const ldr = getLeaderOffset(f.gufi);
    const numLines = useFdb ? 4 : 2;
    const anchor = getDbAnchor(f.gufi, numLines);
    const isLeftPos = anchor.xShift === -1;
    const pos = effDbPos(f.gufi) || 9;
    const isVertical = (pos === 2 || pos === 8);

    // Gap from leader endpoint to data block (Column 0 is inline, provides visual separation)
    const dbGap = Math.ceil(CHAR_W * 0.5);

    // Compute data block CSS position
    let leftStyle;
    if (anchor.line1W != null) leftStyle = `left:${ldr.dx - dbGap - anchor.line1W}px`;
    else if (isLeftPos) leftStyle = `right:${-ldr.dx + dbGap}px`;
    else if (isVertical) leftStyle = `left:${ldr.dx - Math.round(CHAR_W * 1.5) - 2}px`;  // N/S: col0 sits left of leader endpoint
    else leftStyle = `left:${ldr.dx + dbGap}px`;

    // Left-positioned blocks: fixed min-width to prevent jitter during flash
    const leftExtra = (isLeftPos && anchor.line1W == null) ? ` min-width:${Math.ceil(CHAR_W * 9.5)}px;` : '';

    if (useFdb) {
        // Full Data Block (lines 1-4) — with leader line
        const showR = shouldShowR(f, cls);
        const showVci = vciActive.has(f.gufi);
        // Leader extends into col0 area for right-side positions (E/NE/SE)
        let ldrX2 = ldr.dx, ldrY2 = ldr.dy;
        if (!isLeftPos && !isVertical && ldr.dx !== 0) {
            if (showR || showVci) {
                // R/VCI present: end just before the character (left edge of col0)
                ldrX2 += dbGap;
            } else {
                // No R/VCI: extend through empty col0 to reach text
                ldrX2 += dbGap + Math.round(CHAR_W * 1.5);
            }
        }
        const leaderClass = isEmrg ? 'ac-leader emrg' : 'ac-leader fdb-leader';
        html += `<svg class="${leaderClass}" width="1" height="1" overflow="visible"><line x1="0" y1="0" x2="${ldrX2}" y2="${ldrY2}" stroke="${color}" stroke-width="1"/></svg>`;

        const db = formatFdbHtml(f, cls);
        const dbCls = isEmrg ? ' emrg' : '';
        // Line 0 (point-out indicator) adds height — shift div up so Lines 1-4 stay anchored
        const poOffset = getPointoutIndicator(f) ? -LINE_H : 0;
        html += `<div class="ac-db fdb${dbCls}" style="${leftStyle}; top:${ldr.dy + anchor.yShift + poOffset}px;${leftExtra}">${db}</div>`;

        // CRR RDB (Range Data Block) — distance to group location in nautical miles
        // Position relative to target icon (0,0), cycling around it
        const rdbParts = [];
        if (crrRdbEnabled && f.latitude && f.longitude) {
            const rdbDist = getCrrRdbDistance(f);
            if (rdbDist !== null) rdbParts.push(rdbDist.toFixed(1) + 'nm');
        }
        // STA / DCT draw white-gray (per the ERAM STA/DCT/Both reference), distinct from both the
        // yellow FDB and the CRR distance's magenta.
        const tbfmText = tbfmRdbText(f);
        if (tbfmText) rdbParts.push(`<span class="ac-rdb-tbfm">${tbfmText}</span>`);
        // Non-ADS-B indicator (TI 6110.100 4.2.5): coral A, only when the plan positively lacks ADS-B out.
        if (nonAdsbShow && f.adsb === false) rdbParts.push('<span class="ac-rdb-nonadsb">A</span>');
        if (rdbParts.length) {
            const rdbText = rdbParts.join(' ');

            // RDB offsets cycle around the target symbol (0,0)
            const offsetConfigs = [
                { left: Math.ceil(CHAR_W * 2.5), top: -Math.ceil(LINE_H * 0.5) },  // right
                { left: -Math.ceil(CHAR_W * 8) - 20, top: -Math.ceil(LINE_H * 0.5) },  // left
                { left: -Math.ceil(CHAR_W * 3) - 10, top: -Math.ceil(LINE_H * 2) },  // above-left
                { left: -Math.ceil(CHAR_W * 3) - 10, top: Math.ceil(LINE_H * 0.5) }  // bottom-left
            ];
            const cfg = offsetConfigs[crrRdbOffset];

            html += `<div class="ac-rdb" style="left:${cfg.left}px; top:${cfg.top}px;">${rdbText}</div>`;
        }
    } else if (ldbBrightness > 0 && radarFilterShowsLdb(f) && ldbInLimits(f)) {
        // VCI clears when track goes to LDB
        vciActive.delete(f.gufi);
        // Limited Data Block (2-3 lines) — no leader line, right next to target
        const ldbOp = ldbBrightness / 100;
        const l1 = esc(f.callsign || '???');
        const alt = f.reportedAltitude ?? f.assignedAltitude;
        // Enhanced format (E-LDB): line 2 is the FDB's line 2 (TI 6110.100 4.3, 4.4).
        const eldb = eldbSet.has(f.gufi);
        let l2 = eldb ? esc(formatAltLine(f)) : (alt != null ? String(Math.round(alt / 100)).padStart(3, '0') : '');
        if (eldb && vriButtonPressed) { const v = vriText(f); if (v) l2 += ` <span class="ac-vri">${v}</span>`; }
        const dbCls = isEmrg ? ' emrg' : '';
        // Line 3: special code text always; the reported code while CODE is held (4.3.4.1).
        // No line 3 when there is no reported code.
        let ldbContent = `${l1}\n${l2}`;
        const code = reportedCodeText(f);
        if (code && (codeButtonPressed || /^[A-Z]/.test(code))) {
            ldbContent += `\n${code}`;
        }
        html += `<div class="ac-db ldb${dbCls}" style="left:${Math.ceil(CHAR_W)}px; top:${-ldbLineH()}px; opacity:${ldbOp};">${ldbContent}</div>`;
    }
    // ldbBrightness === 0 for LDB → no data block at all

    return html;
}

// Paired = the track is associated with a flight plan (TI 6110.100 4.15).
function isPairedTrack(f) {
    return !!(f.origin || f.destination || f.route || f.aircraftType);
}
// Whether the radar filter lets this non-FDB track carry an LDB (target symbol stays either way).
function radarFilterShowsLdb(f) {
    if (rfAllLdbs || eldbSet.has(f.gufi)) return true;
    return isPairedTrack(f) ? rfPrLdb : rfUnpLdb;
}

// Format FDB with Column 0 inline (VCI, R) — returns HTML
const VCI_SVG = '<svg viewBox="0 0 16 16" width="1.2em" height="1.2em" style="vertical-align:-0.2em;"><path d="M3,5 L3,13 L11,13" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M5,8 A3,3 0 0,1 8,11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><path d="M5,5.5 A5.5,5.5 0 0,1 10.5,11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';

function formatLine4(f, hsfCol) {
    const hsf = getEffectiveHsf(f);
    const showHsf = hsfShowMap.has(f.gufi);

    // HSF mode: show heading/speed/free text
    // Speed positioned so last digit sits under ↴ (at hsfCol), +/- extends one past
    if (showHsf && hsf) {
        if (hsf.freeText) return esc(hsf.freeText);
        const h = hsf.heading || '';
        const s = hsf.speed || '';
        if (s) {
            const hasModifier = /[+-]$/.test(s);
            // ↴ is at hsfCol; last digit under it, +/- one past
            const sEnd = hasModifier ? hsfCol + 2 : hsfCol + 1;
            const sStart = sEnd - s.length;
            if (h) {
                const pad = Math.max(1, sStart - h.length);
                return esc(h + '\u00a0'.repeat(pad) + s);
            }
            const pad = Math.max(0, sStart);
            return esc('\u00a0'.repeat(pad) + s);
        }
        return esc(h);
    }

    // Normal mode: based on line4Mode setting
    if (line4Mode === 'DEST') return f.destination ? esc(f.destination) : '';
    if (line4Mode === 'TYPE') {
        const t = f.aircraftType || '';
        const eq = f.equipmentQualifier ? '/' + f.equipmentQualifier : '';
        return t ? esc(t + eq) : '';
    }
    return ''; // OFF
}

function formatFdbHtml(f, cls) {
    const showVci = vciActive.has(f.gufi);
    const showR = shouldShowR(f, cls);
    const hsf = getEffectiveHsf(f);

    const l1 = esc(f.callsign || '???');
    const altLine = formatAltLine(f);
    let l2 = esc(altLine);
    // Coral box around the last character of Field B (the first three characters).
    if (nonRvsmEligible(f) && /^\d{3}/.test(altLine))
        l2 = esc(altLine.slice(0, 2)) + `<span class="ac-nonrvsm">${esc(altLine[2])}</span>` + esc(altLine.slice(3));
    if (vriButtonPressed) {
        const v = vriText(f);
        if (v) l2 += ` <span class="ac-vri">${v}</span>`;
    }
    const l3text = formatLine3(f, cls);
    const l3esc = esc(l3text);
    const l4 = formatLine4(f, l3text.length);

    // ↴ indicator appended directly at end of line 3 (no gap)
    const hasServerClr = f.clearanceHeading || f.clearanceSpeed || f.clearanceText;
    let l3;
    if (hsf && (hasServerClr || hsf.heading || hsf.speed || hsf.freeText)) {
        const hsfInd = '<span class="ac-hsf-ind" style="pointer-events:auto;cursor:inherit;">\u21b4</span>';
        l3 = l3esc + hsfInd;
    } else {
        l3 = l3esc;
    }

    // Column 0: inline spans — VCI hit area on lines 1-2, R on line 3
    const col0Hit = '<span class="ac-vci-hit" style="display:inline-block;width:var(--ac-col0,1.5ch);pointer-events:auto;cursor:inherit;">\u00a0</span>';
    const col0Vci = `<span class="ac-vci-hit ac-vci on-freq" style="display:inline-block;width:var(--ac-col0,1.5ch);text-align:center;pointer-events:auto;cursor:inherit;">${VCI_SVG}</span>`;
    const col0R   = '<span class="ac-col0 ac-r" style="display:inline-block;width:var(--ac-col0,1.5ch);text-align:center;">R</span>';
    const col0Sp  = '<span style="display:inline-block;width:var(--ac-col0,1.5ch);">\u00a0</span>';

    // Line 0: Point-out P/A indicator (between 2nd and 3rd char position)
    const poInfo = getPointoutIndicator(f);
    let html = '';
    if (poInfo) {
        html += `<span class="ac-po-line0" style="pointer-events:auto;cursor:inherit;">${col0Sp}\u00a0\u00a0<span class="ac-po-${poInfo.cls}">${poInfo.ch}</span></span>\n`;
    }
    html += `${col0Hit}${l1}\n`;
    html += `${showVci ? col0Vci : col0Hit}${l2}\n`;
    html += `${showR ? col0R : col0Sp}${l3}`;
    if (l4) html += `\n${col0Sp}<span class="ac-line4">${l4}</span>`;
    if (showPortalFence && (poInfo || showR)) {
        let fenceColor;
        if (cls === 'emrg') {
            fenceColor = '#ff4444';
        } else {
            const v = Math.round(tbState.bright.fence * 2.55);
            const hexVal = v.toString(16).padStart(2, '0');
            fenceColor = `#${hexVal}${hexVal}${hexVal}`;
        }
        // Use CSS ch/em units for sizing (matches actual font metrics) and SVG rendering for flicker-free strokes.
        const topStyle = fenceTop(poInfo);
        html += `<svg class="ac-portal-fence" style="position:absolute;top:${topStyle};left:calc(var(--ac-col0,1.5ch) + 1px);width:3ch;height:${fenceHeight()};overflow:visible;pointer-events:none;z-index:1;" viewBox="0 0 100 100" preserveAspectRatio="none"><polyline points="100,0.5 0.5,0.5 0.5,100" fill="none" stroke="${fenceColor}" stroke-width="1" vector-effect="non-scaling-stroke" stroke-linejoin="miter"/></svg>`;
    }
    return html;
}

// Determine point-out indicator for a flight.
// Returns {ch, cls, role, origSector, origFac, recvSectors:[{fac,sector}]} or null.
// recvSectors is always an array (may have multiple receiving sectors).
function getPointoutIndicator(f) {
    if (!f.pointoutOriginatingUnit && !f.pointoutReceivingUnit) {
        pointoutFirstSeen.delete(f.gufi);
        return null;
    }
    // DROPPED flights should not show point-outs — clear the data
    if (f.flightStatus === 'DROPPED') {
        f.pointoutOriginatingUnit = null;
        f.pointoutReceivingUnit = null;
        pointoutAcked.delete(f.gufi);
        pointoutFirstSeen.delete(f.gufi);
        if (pointoutMenuGufi === f.gufi) closePointoutMenu();
        return null;
    }
    if (!myFacility || mySectors.size === 0) return null;

    const origFac = (f.pointoutOriginatingUnit || '').split('/')[0];
    const origSector = (f.pointoutOriginatingUnit || '').split('/')[1] || '';

    // Parse comma-separated receiving units (may be multiple: "ZDV/07,ZDV/34")
    const recvSectors = (f.pointoutReceivingUnit || '').split(',').filter(Boolean)
        .map(u => ({ fac: u.split('/')[0], sector: u.split('/')[1] || '' }));

    // Show P only if a selected sector is the originator or any receiver
    const isOrig = myFacility === origFac && mySectors.has(origSector);
    const isRecv = recvSectors.some(r => myFacility === r.fac && mySectors.has(r.sector));
    if (isOrig || isRecv) {
        // Client-side 3-minute timeout: auto-expire if user hasn't interacted
        const now = Date.now();
        if (!pointoutFirstSeen.has(f.gufi)) {
            pointoutFirstSeen.set(f.gufi, now);
        } else if (now - pointoutFirstSeen.get(f.gufi) > PO_CLIENT_TIMEOUT) {
            // Expired — clear point-out data silently
            f.pointoutOriginatingUnit = null;
            f.pointoutReceivingUnit = null;
            pointoutAcked.delete(f.gufi);
            pointoutFirstSeen.delete(f.gufi);
            if (pointoutMenuGufi === f.gufi) closePointoutMenu();
            return null;
        }
        pointoutBlocked.add(f.gufi);  // block FLID toggle until QP <FLID> (CRC spec)
        const role = isOrig ? 'originator' : 'receiver';
        const acked = pointoutAcked.has(f.gufi);
        return { ch: acked ? 'A' : 'P', cls: acked ? 'accepted' : 'pending',
                 role, origSector, origFac, recvSectors };
    }
    return null;
}

function formatAltLine(f) {
    // Local controller overrides win when present; the server fills gaps. Server auto-clears
    // local overrides only when it sends genuinely new values. The text rules are shared with
    // the EDST GPD in shared/eram-fmt.js.
    const localA = localAssignedAlt.get(f.gufi);
    const localI = localInterimAlt.get(f.gufi);
    const localR = localReportedAlt.get(f.gufi);
    const assigned = localA ? localA.feet : (f.assignedAltitude ?? null);
    const reported = localR ? localR.feet : (f.reportedAltitude ?? null);
    const interim = localI ? localI.feet : (f.interimAltitude ?? null);

    // VFR/OTP: local QZ override wins, then the server's assignedVfr
    let vfr = null;
    if (localA && (localA.rules === 'VFR' || localA.rules === 'OTP')) vfr = localA.rules;
    else if (!localA && f.assignedVfr) vfr = 'VFR';

    let block = null;
    if (localA && localA.block) block = { text: localA.block, floor: localA.floorFeet, ceil: localA.ceilFeet };
    else if (!localA && f.blockFloor != null && f.blockCeiling != null) block = { floor: f.blockFloor, ceil: f.blockCeiling };

    return EramFmt.altLine({
        assigned, reported, interim, vfr, block,
        interimInd: localI ? localI.type : null,
        initSide: f._altInitialSide || 0,
    });
}

// Special code text for a reported beacon code (Table 4-3), else the code itself.
const SPECIAL_CODE_TEXT = { '7500': 'HIJK', '7600': 'RDOF', '7700': 'EMRG' };
function reportedCodeText(f) {
    if (!f.squawk) return '';
    const c = String(f.squawk).padStart(4, '0');
    return SPECIAL_CODE_TEXT[c] || c;
}

// Vertical rate in ft/min from the reported altitudes of the last ~minute (VRI, 4.3.5).
// SFDPS carries no vertical rate, so it is the slope over the samples held; null under
// two samples 8 s apart.
function noteAltSample(f) {
    if (!f || f.reportedAltitude == null) return;
    const t = histClock() - (f.fixAge != null ? f.fixAge * 1000 : 0);
    const a = f._altSamples || (f._altSamples = []);
    const last = a[a.length - 1];
    if (last && (t < last.t - 60000)) a.length = 0;          // replay seek backwards
    if (last && Math.abs(t - last.t) < 1000) { last.alt = f.reportedAltitude; return; }
    a.push({ t, alt: f.reportedAltitude });
    while (a.length > 2 && t - a[0].t > 60000) a.shift();
}
function vertRateFpm(f) {
    const a = f._altSamples;
    if (!a || a.length < 2) return null;
    const first = a[0], last = a[a.length - 1];
    const dt = (last.t - first.t) / 60000;
    if (dt < 8 / 60) return null;
    return (last.alt - first.alt) / dt;
}
// "+18" / "-18": hundreds of ft/min, nothing under 100 ft/min (Figure 4-11).
function vriText(f) {
    const r = vertRateFpm(f);
    if (r == null || Math.abs(r) < 100) return '';
    const h = Math.round(Math.abs(r) / 100);
    return (r > 0 ? '+' : '-') + h;
}

// ── Conflict alert (STCA) ──
// The rules are in eram/stca.js (window.EramStca). This runs a detection pass every 5 s over the
// tracks on this scope, keeps the pairs, and marks which FDBs blink (TI 6110.100 4.3.10: text array,
// leader, vector and position symbol, bright/dim). ERAM generates an alert only when one of the pair
// is owned in your facility, so nothing is computed with no facility selected. A pair suppressed in
// the CONFLICT ALERT view (11.2, middle-click X) keeps its entry and stops blinking.
const stcaPairs = new Map();       // pair key (callsigns, sorted) → { key, a, b, ga, gb, startSec, minNm }
const stcaSuppressed = new Set();  // pair keys suppressed in the Conflict Alert view
let stcaGufis = new Set();         // gufis in an unsuppressed pair
let stcaClassed = new Set();       // gufis whose marker currently carries the blink class
function stcaKey(f) { return f.callsign || f.gufi; }
function stcaPairKey(a, b) { const x = stcaKey(a), y = stcaKey(b); return x < y ? `${x}|${y}` : `${y}|${x}`; }
function stcaTrack(gufi, f) {
    if (f.latitude == null || f.longitude == null || f.reportedAltitude == null) return null;
    if (f.trackVelocityX == null || f.trackVelocityY == null || isCoasting(f)) return null;
    const la = localAssignedAlt.get(gufi), li = localInterimAlt.get(gufi);
    const assigned = la ? la.feet : (f.assignedAltitude ?? null);
    const interim = li ? li.feet : (f.interimAltitude ?? null);
    const vfr = la ? (la.rules === 'VFR' || la.rules === 'OTP') : (!!f.assignedVfr || f.flightRules === 'VFR');
    // Bring every fix to the same instant before projecting it (fixes are up to a scan old).
    const age = Math.min(effAgeSec(f), 26) / 3600;
    const cos = Math.cos(f.latitude * Math.PI / 180) || 1;
    return {
        key: gufi, callsign: f.callsign || '', modeS: f.modeSCode || '', squawk: f.squawk || '',
        lat: f.latitude + f.trackVelocityY * age / 60,
        lon: f.longitude + f.trackVelocityX * age / 60 / cos,
        alt: f.reportedAltitude, dbAlt: interim ?? assigned, vr: vertRateFpm(f),
        vx: f.trackVelocityX, vy: f.trackVelocityY, vfr, nonRvsm: f.rvsm === false,
        own: (f.controllingFacility || '') === myFacility,
    };
}
function stcaPass() {
    stcaPairs.clear();
    if (!myFacility || !window.EramStca) { stcaGufis = new Set(); return; }
    const tracks = [];
    for (const [gufi, f] of flights) {
        if (!isVisible(f) || isDedupHidden(gufi, f) || manuallyHidden.has(gufi)) continue;
        const t = stcaTrack(gufi, f);
        if (t) tracks.push(t);
    }
    const next = new Set();
    for (const p of window.EramStca.detect(tracks, t => t.own)) {
        const fa = flights.get(p.a), fb = flights.get(p.b);
        if (!fa || !fb) continue;
        const key = stcaPairKey(fa, fb);
        stcaPairs.set(key, { key, a: stcaKey(fa), b: stcaKey(fb), ga: p.a, gb: p.b, startSec: p.startSec, minNm: p.minNm });
        if (!stcaSuppressed.has(key)) { next.add(p.a); next.add(p.b); }
    }
    // A suppression ends with its conflict.
    for (const k of stcaSuppressed) if (!stcaPairs.has(k)) stcaSuppressed.delete(k);
    stcaGufis = next;
    applyStcaClasses();
}
// FDBs only: the blink is the FDB's (4.3.10), and an LDB partner keeps its LDB.
function stcaBlinking(gufi) {
    if (!stcaGufis.has(gufi) || !showFdb || tmuMode) return false;
    const f = flights.get(gufi);
    return !!f && shouldShowFdb(gufi, classifyTrack(f));
}
function applyStcaClasses() {
    const next = new Set();
    for (const g of stcaGufis) if (stcaBlinking(g)) next.add(g);
    for (const g of stcaClassed) if (!next.has(g)) markers.get(g)?.getElement()?.classList.remove('stca');
    for (const g of next) markers.get(g)?.getElement()?.classList.add('stca');
    const changed = next.size !== stcaClassed.size || [...next].some(g => !stcaClassed.has(g));
    stcaClassed = next;
    if (changed) drawOverlay();
}
// The bright/dim phase shared by the CSS blink and the canvas vectors (1 s cycle).
function stcaDimPhase() { return Math.floor(Date.now() / 500) % 2 === 1; }
setInterval(() => { try { stcaPass(); } catch (e) { console.error('[STCA]', e); } }, 5000);
// Vectors are on the canvas, so they blink only if it is redrawn at the blink rate.
// One phase for both, toggled on <body> rather than per-element CSS animations so every
// blinking block is bright or dim together with its vector.
setInterval(() => {
    document.body.classList.toggle('stca-dim', stcaClassed.size > 0 && stcaDimPhase());
    if (stcaClassed.size) drawOverlay();
}, 500);

// Non-RVSM indicator (4.12.1): a flight whose plan positively lacks RVSM approval, assigned
// inside RVSM airspace (FL290-FL410). The server sends rvsm=false only when item 10a is present
// and has no W, so nothing is flagged on a guess.
function nonRvsmEligible(f) {
    if (!nonRvsmShow || f.rvsm !== false) return false;
    const la = localAssignedAlt.get(f.gufi);
    if (la ? (la.rules === 'VFR' || la.rules === 'OTP') : f.assignedVfr) return false;
    const a = la ? la.feet : f.assignedAltitude;
    return a != null && a >= 29000 && a <= 41000;
}

function holdInfo(f) {
    if (!f.callsign || !f.destination) return null;
    const d = String(f.destination).toUpperCase();
    return holdingNow.get(`${String(f.callsign).toUpperCase()}|${d.length === 4 && d[0] === 'K' ? d.slice(1) : d}`) || null;
}

function formatLine3(f, cls) {
    const cidVal = getCid(f);
    const cid = cidVal ? String(cidVal).padStart(3, ' ') : '   ';
    const gs = f.groundSpeed != null ? String(Math.round(f.groundSpeed)).padStart(3, '0') : '';
    const destLetter = getDestinationLetter(f.destination);
    // Normal Field E: single-letter destination + 3-digit groundspeed, or just groundspeed
    const gsStr = destLetter && gs ? `${cid}${destLetter}${gs}` : gs ? `${cid} ${gs}` : cid;

    // ── CODE override (TI 6110.100 4.3.4.1): the surveillance reported code in Field E, no
    //    timesharing. A special code shows its text instead; no reported code is 4 blanks.
    if (codeButtonPressed) return `${cid} ${reportedCodeText(f) || '    '}`;

    // ── SPEED override (4.3.4.2): ground speed in Field E of ALL FDBs, no timesharing.
    if (speedButtonPressed) return gs ? `${cid} ${gs}` : `${cid}    `;

    // ── ERAM Field E priority (per specification) ──

    // 1. Special squawk codes (highest priority, static display)
    if (f.squawk === '7500') return `${cid} HIJK`;
    if (f.squawk === '7600') return `${cid} RDOF`;
    if (f.squawk === '7700') return `${cid} EMRG`;
    if (f.squawk === '1276') return `${cid} ADIZ`;
    if (f.squawk === '7400') return `${cid} LLNK`;
    if (f.squawk === '7777') return `${cid} AFIO`;

    // 2. Active handoff — flash in Field E (uses global flashTime so ALL tracks sync)
    //    H = proposed, O = accepted/executing, K = forced acceptance (/OK)
    //    HUNK/OUNK/KUNK = unknown sector variant
    const hoEvt = hoEventType(f.handoffEvent);
    if (hoEvt && f.handoffReceiving) {
        const recvSec = extractSec(f.handoffReceiving);
        const isUnknown = !recvSec;
        let hoLetter;
        if (f.handoffForced) hoLetter = 'K';
        else if (hoEvt === 'PROPOSED') hoLetter = 'H';
        else hoLetter = 'O';

        const hoStr = isUnknown
            ? `${cid} ${hoLetter === 'H' ? 'HUNK' : hoLetter === 'K' ? 'KUNK' : 'OUNK'}`
            : `${cid}${hoLetter}${handoffSuffix(f.handoffReceiving, f.handoffTransferring)}`;
        const padLen = Math.max(hoStr.length, gsStr.length);
        if (hoEvt === 'PROPOSED' && !f.handoffForced) {
            // Fast blink: 0.5s on/off, alternate H-xx / GS every 6s
            const tick = Math.floor(flashTime / 500) % 24;
            const phase = tick < 12 ? 0 : 1;
            const visible = tick % 2 === 0;
            if (!visible) return cid.padEnd(padLen);
            if (phase === 0) return hoStr.padEnd(padLen);
            return gsStr.padEnd(padLen);
        } else {
            // Slow 6-second cycle: 3s indicator, 3s GS (O/K — no rapid on/off)
            const phase = Math.floor(flashTime / 3000) % 2;
            if (phase === 0) return hoStr.padEnd(padLen);
            return gsStr.padEnd(padLen);
        }
    }

    // 3. Completed handoff — rotate indicator / groundspeed for 60 seconds (5 cycles of 12s)
    //    Uses K for forced (/OK) completions, O for normal
    const completed = hoCompletedInfo.get(f.gufi);
    if (completed && flashTime - completed.time < 60000) {
        const recvSec = extractSec(completed.receiving);
        const isUnknown = !recvSec;
        const letter = completed.forced ? 'K' : 'O';
        const hoStr = isUnknown
            ? `${cid} ${letter === 'K' ? 'KUNK' : 'OUNK'}`
            : `${cid}${letter}${handoffSuffix(completed.receiving, completed.transferring)}`;
        const padLen = Math.max(hoStr.length, gsStr.length);
        // 12s per cycle: 6s indicator, 6s groundspeed
        const phase = Math.floor((flashTime - completed.time) / 6000) % 2;
        if (phase === 0) return hoStr.padEnd(padLen);
        return gsStr.padEnd(padLen);
    }

    // 4. Coast track → CST in Field E (per CRC spec)
    if (isCoasting(f)) return `${cid} CST`;

    // 5. Beacon code mismatch (per CRC spec: #### if received differs from assigned, NONE if no received)
    if (f.assignedSquawk) {
        if (!f.squawk) return `${cid} NONE`;
        if (f.squawk !== f.assignedSquawk) return `${cid} ${f.squawk}`;
    }

    // 6. Normal: destination letter + groundspeed
    return gsStr;
}

// Build handoff suffix: intra-facility = -xx, inter-facility = Nxx (handoff code)
function handoffSuffix(receiving, transferring) {
    const recvFac = extractFac(receiving);
    const recvSec = extractSec(receiving);
    const xferFac = transferring ? extractFac(transferring) : '';
    if (!recvFac || !recvSec) return `-${(recvSec || '??').padStart(2, '0')}`;
    // Inter-facility: use handoff code of receiving facility
    if (xferFac && xferFac !== recvFac) {
        const code = getHandoffCode(recvFac);
        return `${code}${recvSec.padStart(2, '0')}`;
    }
    // Intra-facility: use dash
    return `-${recvSec.padStart(2, '0')}`;
}

// ════════════════════════════════════════════════════════════════════════════
// History tracking
// ════════════════════════════════════════════════════════════════════════════
// One history symbol per radar scan. A track seen by more than one sensor gets position updates
// every few seconds; recording each would bunch the dots and halve the trail's length for the same
// history count. Spacing is measured on the DATA clock (replay time in replay, wall clock live) so
// a 10x replay thins the same way live does. 9 s = one 12 s scan with room for jitter. Mirrors
// FlightState.MinHistorySpacing on the server, which seeds the snapshot trail.
const HIST_MIN_SPACING_MS = 9000;
function histClock() {
    const rb = window.ReplayBar;
    if (rb && rb.isActive && rb.isActive()) {
        const t = rb.currentTime && rb.currentTime();
        const ms = t ? Date.parse(t) : NaN;
        if (!isNaN(ms)) return ms;
    }
    return Date.now();
}
function addHistoryPoint(gufi, lat, lon, sym) {
    if (!flightHistory.has(gufi)) flightHistory.set(gufi, []);
    const hist = flightHistory.get(gufi);
    const clk = histClock();
    const last = hist[hist.length - 1];
    // clk < last.clk: the clock jumped back (replay seek) — start counting afresh.
    if (last && last.clk != null && clk >= last.clk && clk - last.clk < HIST_MIN_SPACING_MS) return;
    hist.push({ lat, lon, sym: sym || '\\', time: performance.now(), clk });
    if (hist.length > MAX_HISTORY) hist.shift();
}

// ════════════════════════════════════════════════════════════════════════════
// Flight update processing (shared by 'update' and 'batch' message types)
// ════════════════════════════════════════════════════════════════════════════
function processFlightUpdate(f) {
    trackFacility(f);

    // Auto-revive a QX'd track when SFDPS publishes a genuinely-new
    // position — i.e. lat/lon has CHANGED since the QX moment, and the
    // server marks the position fresh (posAge <= 30s). A stale resend at
    // the same coords doesn't count, so QX'ing a coasting / dropped target
    // keeps it hidden until it actually starts moving again.
    if (manuallyHidden.has(f.gufi) && qxSnapshot.has(f.gufi) &&
        f.latitude != null && f.longitude != null) {
        const snap = qxSnapshot.get(f.gufi);
        const moved = snap.lat == null || snap.lon == null
                   || Math.abs(f.latitude  - snap.lat) > 1e-5
                   || Math.abs(f.longitude - snap.lon) > 1e-5;
        const fresh = (f.posAge != null && f.posAge <= 30) ||
                      (f.flightStatus === 'ACTIVE' && f.posAge == null);
        if (moved && fresh) {
            manuallyHidden.delete(f.gufi);
            qxSnapshot.delete(f.gufi);
            // wasOwnOrHo is the sticky "I once owned this" flag; restore so
            // the FDB-promotion path keeps treating the flight as familiar.
            // qxAutoRevived is the visibility grant that survives
            // facility-only mode AND post-handoff facility flips — the
            // wasOwnOrHo fallback inside isVisible() lives BELOW the
            // facility-only bail, so it alone wasn't enough.
            wasOwnOrHo.add(f.gufi);
            qxAutoRevived.add(f.gufi);
            const m = markers.get(f.gufi);
            if (m) { const el = m.getElement(); if (el) el.style.display = ''; }
        }
    }

    const existing = flights.get(f.gufi);
    if (existing) {
        existing._clientLastUpdate = performance.now();
        // Capture old state BEFORE overwriting
        const oldHoEvt = hoEventType(existing.handoffEvent);
        const oldHoRecv = existing.handoffReceiving;
        const oldHoXfer = existing.handoffTransferring;
        const oldHoForced = existing.handoffForced;
        const oldCuFac = existing.controllingFacility;
        const oldCuSec = existing.controllingSector;
        const hadClr = existing.clearanceHeading || existing.clearanceSpeed || existing.clearanceText;

        // Track vertical rate for altitude status indicators
        if (f.reportedAltitude != null && existing.reportedAltitude != null) {
            existing._vertRate = f.reportedAltitude - existing.reportedAltitude;
        }

        // Track initial side for altitude status indicators (↑↓ vs +-)
        // Reset when assigned altitude changes (new clearance = new intent)
        if ('assignedAltitude' in f && f.assignedAltitude !== existing.assignedAltitude) {
            existing._altInitialSide = 0;
        }

        // Record history from old position, then apply new position immediately
        if (f.latitude != null && f.longitude != null) {
            const oldLat = existing.latitude;
            const oldLon = existing.longitude;
            if (oldLat != null && oldLon != null) {
                const dlat = Math.abs(oldLat - f.latitude);
                const dlon = Math.abs(oldLon - f.longitude);
                if (dlat > 0.0001 || dlon > 0.0001) {
                    addHistoryPoint(f.gufi, oldLat, oldLon, getSymbolChar(existing));
                }
            }
        }
        // Suppress server clearance fields that were manually cleared via QS *
        const sup = hsfClrSuppressed.get(f.gufi);
        if (sup) {
            if ('clearanceHeading' in f) {
                if ((f.clearanceHeading || null) === sup.h) f.clearanceHeading = null;
                else sup.h = null;
            }
            if ('clearanceSpeed' in f) {
                if ((f.clearanceSpeed || null) === sup.s) f.clearanceSpeed = null;
                else sup.s = null;
            }
            if ('clearanceText' in f) {
                if ((f.clearanceText || null) === sup.t) f.clearanceText = null;
                else sup.t = null;
            }
            if (!sup.h && !sup.s && !sup.t) hsfClrSuppressed.delete(f.gufi);
        }

        // Apply all fields including position
        for (const key in f) {
            existing[key] = f[key];
        }
        if ('reportedAltitude' in f) noteAltSample(existing);

        // Set initial side for altitude indicators after merge (when we have both values)
        // _altInitialSide: -1 = started below assigned (climbing), +1 = started above (descending)
        if (existing.assignedAltitude != null && existing.reportedAltitude != null) {
            const aAlt = Math.round(existing.assignedAltitude / 100);
            const rAlt = Math.round(existing.reportedAltitude / 100);
            const d = rAlt - aAlt;
            if (Math.abs(d) <= 2) {
                existing._altInitialSide = 0;  // Conforming — clear
            } else if (!existing._altInitialSide) {
                existing._altInitialSide = d < 0 ? -1 : 1;  // First non-conforming — record side
            }
        }

        // SWIM data overrides local controller entries ONLY when genuinely new
        // (stale repeats of the same value don't clear local overrides)
        if ('assignedAltitude' in f) {
            const la = localAssignedAlt.get(f.gufi);
            if (la && f.assignedAltitude !== la.serverVal) localAssignedAlt.delete(f.gufi);
        }
        if ('interimAltitude' in f) {
            const li = localInterimAlt.get(f.gufi);
            if (li && f.interimAltitude !== li.serverVal) localInterimAlt.delete(f.gufi);
        }
        if ('reportedAltitude' in f) {
            const lr = localReportedAlt.get(f.gufi);
            if (lr && f.reportedAltitude !== lr.serverVal) localReportedAlt.delete(f.gufi);
        }

        // Auto-show HSF when server clearance data first arrives
        const hasClr = existing.clearanceHeading || existing.clearanceSpeed || existing.clearanceText;
        if (hasClr && !hadClr) hsfShowMap.add(f.gufi);

        // Detect handoff completion via two paths:
        // 1) HO event cleared by server (HO-DONE) + CU matches recv
        // 2) CU changed to match recv (covers missed initiation)
        const newHoEvt = hoEventType(existing.handoffEvent);
        const cuChanged = existing.controllingFacility !== oldCuFac || existing.controllingSector !== oldCuSec;
        const recv = oldHoRecv || existing.handoffReceiving;
        if (recv && !hoCompletedInfo.has(f.gufi)) {
            const recvFac = extractFac(recv);
            const recvSec = extractSec(recv);
            const cuMatchesRecv = existing.controllingFacility === recvFac && existing.controllingSector === recvSec;
            if (cuMatchesRecv && ((!newHoEvt && oldHoEvt) || cuChanged)) {
                hoCompletedInfo.set(f.gufi, {
                    time: performance.now(),
                    receiving: recv,
                    transferring: oldHoXfer || existing.handoffTransferring || '',
                    forced: oldHoForced || existing.handoffForced || false
                });
            }
        }
    } else {
        // New flight — add fully (including position)
        f._clientLastUpdate = performance.now();
        if (f.assignedAltitude != null && f.reportedAltitude != null) {
            const aAlt = Math.round(f.assignedAltitude / 100);
            const rAlt = Math.round(f.reportedAltitude / 100);
            const d = rAlt - aAlt;
            f._altInitialSide = Math.abs(d) <= 2 ? 0 : (d < 0 ? -1 : 1);
        }
        flights.set(f.gufi, f);
        noteAltSample(f);
    }

    // Handoff targeting our sector → immediately set FDB + rebuild marker
    if (hoEventType(f.handoffEvent)) {
        const cur = flights.get(f.gufi);
        if (cur) {
            const cls = classifyTrack(cur);
            if (cls === 'ho' && !fdbOverrides.has(f.gufi)) {
                fdbOverrides.set(f.gufi, true);
                const marker = markers.get(f.gufi);
                if (marker) {
                    const el = marker.getElement();
                    if (el) el._lastHash = '';
                }
                lastRenderTime = 0;
            }
        }
    }

    // Auto-switch QP T → QP J when aircraft climbs above FL230
    if (driActive.get(f.gufi) === 'T') {
        const alt = f.reportedAltitude ?? f.assignedAltitude;
        if (alt != null && alt > 23000) {
            driActive.set(f.gufi, 'J');
            lastRenderTime = 0;
        }
    }
}

// ════════════════════════════════════════════════════════════════════════════
// WebSocket
// ════════════════════════════════════════════════════════════════════════════
let _ws = null;
function connectWs() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = _ws = new WebSocket(`${proto}//${location.host}/ws`);

    ws.onopen = () => {
        document.getElementById('connection-status').textContent = 'Connected';
        document.getElementById('connection-status').style.color = '#cccc44';
    };

    ws.onclose = () => {
        document.getElementById('connection-status').textContent = 'Disconnected \u2014 reconnecting...';
        document.getElementById('connection-status').style.color = '#cc4444';
        if (!window.idlePaused || !window.idlePaused()) setTimeout(connectWs, 3000);
    };

    ws.onmessage = (evt) => {
        const msg = JSON.parse(evt.data);

        if (msg.type === 'snapshot') {
            // Fresh start — seed history from server (survives refresh)
            for (const [, m] of markers) map.removeLayer(m);
            markers.clear();
            flights.clear();
            flightHistory.clear();
            for (const f of msg.data) {
                // Apply clearance suppression from QS * clears (survives reconnect within session)
                const sup = hsfClrSuppressed.get(f.gufi);
                if (sup) {
                    if (sup.h && (f.clearanceHeading || null) === sup.h) f.clearanceHeading = null;
                    else if (f.clearanceHeading) sup.h = null;
                    if (sup.s && (f.clearanceSpeed || null) === sup.s) f.clearanceSpeed = null;
                    else if (f.clearanceSpeed) sup.s = null;
                    if (sup.t && (f.clearanceText || null) === sup.t) f.clearanceText = null;
                    else if (f.clearanceText) sup.t = null;
                    if (!sup.h && !sup.s && !sup.t) hsfClrSuppressed.delete(f.gufi);
                }
                f._clientLastUpdate = performance.now();
                // Initialize altitude initial side for snapshot flights
                if (f.assignedAltitude != null && f.reportedAltitude != null) {
                    const aAlt = Math.round(f.assignedAltitude / 100);
                    const rAlt = Math.round(f.reportedAltitude / 100);
                    const d = rAlt - aAlt;
                    f._altInitialSide = Math.abs(d) <= 2 ? 0 : (d < 0 ? -1 : 1);
                }
                flights.set(f.gufi, f);
                trackFacility(f);
                if (f.history && f.history.length > 0) {
                    const now = performance.now();
                    const clkNow = histClock();
                    const hist = f.history.map(h => ({
                        lat: h.lat, lon: h.lon, sym: h.sym || '\\',
                        time: now - ((h.age || 0) * 1000),
                        clk: clkNow - ((h.age || 0) * 1000)
                    }));
                    while (hist.length > MAX_HISTORY) hist.shift();
                    flightHistory.set(f.gufi, hist);
                }
                // Auto-show HSF for flights with server clearance data
                if (f.clearanceHeading || f.clearanceSpeed || f.clearanceText) {
                    hsfShowMap.add(f.gufi);
                }
            }
        } else if (msg.type === 'update') {
            processFlightUpdate(msg.data);
        } else if (msg.type === 'batch') {
            // Batched updates — array of flight summaries
            for (const f of msg.data) {
                processFlightUpdate(f);
            }
        } else if (msg.type === 'remove') {
            flights.delete(msg.data.gufi);
            flightHistory.delete(msg.data.gufi);
            fdbOverrides.delete(msg.data.gufi);
            wasOwnOrHo.delete(msg.data.gufi);
            manuallyHidden.delete(msg.data.gufi);
            qxSnapshot.delete(msg.data.gufi);
            qxAutoRevived.delete(msg.data.gufi);
            hoCompletedInfo.delete(msg.data.gufi);
            lastVisibleAt.delete(msg.data.gufi);
            driActive.delete(msg.data.gufi);
            pointoutBlocked.delete(msg.data.gufi);
            autoDbPositions.delete(msg.data.gufi);
            autoDbMovedAt.delete(msg.data.gufi);
            ownedSince.delete(msg.data.gufi);
            leftOwnAt.delete(msg.data.gufi);
            vciAutoManaged.delete(msg.data.gufi);
            const m = markers.get(msg.data.gufi);
            if (m) { map.removeLayer(m); markers.delete(msg.data.gufi); }
            removeRoute(msg.data.gufi);
        } else if (msg.type === 'stats') {
            msgRate = msg.data.rate;
        }
    };
}
if (INCIDENT_ID) {
    // Wait for the ReplayBar to auto-start from the #replay= hash instead of opening the live feed.
    const _cs = document.getElementById('connection-status');
    if (_cs) { _cs.textContent = 'INCIDENT REPLAY'; _cs.style.color = '#ff8c00'; }
} else {
    connectWs();
}

// ════════════════════════════════════════════════════════════════════════════
// Facility/sector tracking
// ════════════════════════════════════════════════════════════════════════════
function trackFacility(f) {
    const fac = f.controllingFacility || f.reportingFacility || '';
    if (!fac) return;
    const sec = f.controllingSector || '';
    if (!knownFacilities.has(fac)) knownFacilities.set(fac, new Set());
    if (sec) knownFacilities.get(fac).add(sec);
}

let _lastFacilityInDropdown = false;
function rebuildFacilityDropdown() {
    const sel = document.getElementById('sel-facility');
    const facs = [...knownFacilities.keys()].filter(f => f.startsWith('Z')).sort();
    let html = '<option value="">All</option>';
    for (const fac of facs) html += `<option value="${esc(fac)}">${esc(fac)}</option>`;
    sel.innerHTML = html;
    // Restore selection (myFacility may have been set from URL before facilities were known)
    sel.value = myFacility || '';
    // First time our facility appears in the dropdown — trigger boundary display
    if (myFacility && !_lastFacilityInDropdown && facs.includes(myFacility)) {
        _lastFacilityInDropdown = true;
        showBoundariesForFacility(myFacility);
        rebuildSectorCheckboxes();
    }
}

function rebuildSectorCheckboxes() {
    const container = document.getElementById('sector-checkboxes');
    if (!myFacility) {
        container.innerHTML = '<span class="sec-empty">Select facility first</span>';
        return;
    }
    const secs = knownFacilities.has(myFacility) ? [...knownFacilities.get(myFacility)].sort() : [];
    if (secs.length === 0) {
        container.innerHTML = '<span class="sec-empty">No sectors found yet</span>';
        return;
    }
    // Compact chip grid: each sector is a button that toggles its membership
    // in `mySectors`. Layout: 5-col grid (auto-shrinks via the CSS minmax).
    // Quick-actions row up top: ALL / NONE so users don't have to click each chip.
    const activeCount = secs.filter(s => mySectors.has(s)).length;
    let html = '<div class="sec-actions">' +
        `<span class="sec-count">${activeCount}/${secs.length}</span>` +
        '<button type="button" class="sec-act" data-act="all">ALL</button>' +
        '<button type="button" class="sec-act" data-act="none">NONE</button>' +
        '</div><div class="sec-grid">';
    for (const sec of secs) {
        const on = mySectors.has(sec);
        html += `<button type="button" class="sec-chip${on ? ' on' : ''}" data-sec="${esc(sec)}">${esc(sec)}</button>`;
    }
    html += '</div>';
    container.innerHTML = html;

    container.querySelectorAll('.sec-chip').forEach(btn => {
        btn.addEventListener('click', function () {
            const sec = this.dataset.sec;
            if (mySectors.has(sec)) {
                mySectors.delete(sec);
                this.classList.remove('on');
                demoteSectorFlights(sec);
            } else {
                mySectors.add(sec);
                this.classList.add('on');
            }
            const cnt = container.querySelector('.sec-count');
            if (cnt) cnt.textContent = `${mySectors.size}/${secs.length}`;
            purgeStaleWasOwnOrHo();
            invalidateAllMarkers();
            saveSettingsToLocalStorage();
        });
    });
    container.querySelectorAll('.sec-act').forEach(btn => {
        btn.addEventListener('click', function () {
            if (this.dataset.act === 'all') {
                for (const s of secs) mySectors.add(s);
            } else {
                // demote any previously-tracked flight from removed sectors
                for (const s of [...mySectors]) demoteSectorFlights(s);
                mySectors.clear();
            }
            purgeStaleWasOwnOrHo();
            rebuildSectorCheckboxes();
            invalidateAllMarkers();
            saveSettingsToLocalStorage();
        });
    });
}

// A data block the controller has "touched" — explicitly toggled FDB/LDB, moved/rotated the block
// (dbPositions), changed its leader length, or toggled VCI. These keep their state across a sector
// switch so deliberate work isn't lost.
function isManipulated(gufi) {
    return fdbOverrides.has(gufi) || dbPositions.has(gufi) || ldrLenOverrides.has(gufi) || vciActive.has(gufi);
}

// Auto VCI lifecycle (opt-in). Adds VCI after AUTO_VCI_ON_DELAY_MS of continuous
// control; removes it AUTO_VCI_OFF_DELAY_MS after control transfers away. Only
// touches VCI it set itself (vciAutoManaged) so a manual // toggle is never
// overridden.
//
// Keyed on iControl(f) — who actually controls the track — NOT on the display
// class. classifyTrack() returns 'ho' the moment any handoff involves us, which
// includes an outgoing handoff we just initiated while we're still working the
// aircraft; keying on that started the removal clock at handoff *initiation*
// instead of completion. Control only moves when the receiving sector accepts,
// so this drops VCI a minute after the handoff completes. It also stops an
// emergency (cls 'emrg') on our own frequency from losing its VCI.
function applyAutoVci(gufi, now, f) {
    if (iControl(f)) {
        leftOwnAt.delete(gufi);                       // back under control — cancel any removal timer
        if (!ownedSince.has(gufi)) {
            // Seed from the server's controlAgeSec (time since this sector took the
            // handoff) rather than from "now", so opening a sector mid-session — or
            // reloading the page — doesn't restart the clock on tracks that have
            // already been on frequency. A track owned longer than the delay gets
            // VCI on this very render.
            const heldMs = (f && f.controlAgeSec != null) ? f.controlAgeSec * 1000 : 0;
            ownedSince.set(gufi, now - heldMs);
        }
        // Add VCI only if the controller hasn't already set it manually.
        if (!vciActive.has(gufi) && !vciAutoManaged.has(gufi) &&
            now - ownedSince.get(gufi) >= AUTO_VCI_ON_DELAY_MS) {
            vciActive.add(gufi);
            vciAutoManaged.add(gufi);
            invalidateMarker(gufi);
            stationVci(gufi);
        }
    } else {
        ownedSince.delete(gufi);
        // Control has transferred away — the handoff is complete (an outgoing
        // handoff that's merely proposed still leaves us controlling). Drop the
        // VCI a minute later, and only the VCI we added ourselves.
        if (vciAutoManaged.has(gufi)) {
            if (!leftOwnAt.has(gufi)) leftOwnAt.set(gufi, now);
            if (now - leftOwnAt.get(gufi) >= AUTO_VCI_OFF_DELAY_MS) {
                vciActive.delete(gufi);
                vciAutoManaged.delete(gufi);
                leftOwnAt.delete(gufi);
                invalidateMarker(gufi);
                stationVci(gufi);
            }
        }
    }
}

// ── Auto offset engine ───────────────────────────────────────────────────────
// Screen rect a data block would occupy at numpad position `pos`, mirroring the
// placement maths in buildMarkerHtml() (which is why both sides go through
// getLeaderOffset/getDbAnchor rather than duplicating the octant table).
function dbRectFor(gufi, pos, pt, w, h) {
    const ldr = getLeaderOffset(gufi, pos);
    const anchor = getDbAnchor(gufi, 4, pos);
    const dbGap = Math.ceil(CHAR_W * 0.5);
    let left;
    if (anchor.line1W != null) left = ldr.dx - dbGap - anchor.line1W; // short call sign, W/SW
    else if (anchor.xShift === -1) left = ldr.dx - dbGap - w;        // right-aligned block
    else if (pos === 2 || pos === 8) left = ldr.dx - Math.round(CHAR_W * 1.5) - 2;
    else left = ldr.dx + dbGap;
    return { x: pt.x + left, y: pt.y + ldr.dy + anchor.yShift, w, h };
}

// Candidate octants ranked by how close they are to abeam the aircraft's own
// direction of travel — its left/right, not the screen's. Blocks parked off a
// wingtip read much better than ones sitting ahead of or behind the target.
// Ties break toward the right side so a formation doesn't split randomly.
// Returns null when the track has no usable vector (stationary, or velocity not
// yet reported) — the caller leaves those alone rather than guessing a side.
function autoOffsetCandidates(f) {
    const octs = [9, 8, 7, 4, 1, 2, 3, 6];
    const vx = f.trackVelocityX, vy = f.trackVelocityY;
    const spd = (vx == null || vy == null) ? 0 : Math.hypot(vx, vy);
    if (spd < 1) return null;
    const dx = vx / spd, dy = -vy / spd;      // screen space: north is -y
    const rx = -dy, ry = dx;                  // rotate +90° → right of track
    return octs
        .map(o => {
            const v = OCTANT_VEC[o];
            const dot = v[0] * rx + v[1] * ry;
            return { o, abeam: Math.abs(dot), right: dot > 0 ? 1 : 0 };
        })
        .sort((a, b) => (b.abeam - a.abeam) || (b.right - a.right))
        .map(c => c.o);
}

// Order used when the track has no vector to be abeam of: ERAM default first,
// then the other corners, then the cardinals.
const AUTO_OFF_NO_VECTOR = [9, 3, 7, 1, 6, 4, 8, 2];

// One placement pass over the on-screen FDBs, by the shared engine (shared/auto-offset.js):
// least movement, hold after a move, never cover a target or history dot when a slot avoids
// it. `entries` is [{gufi, f, pt, w, h}]; `fixed` is the obstacles auto blocks must avoid but
// can't move (hand-placed blocks, every target symbol, every history dot).
function autoOffsetPass(entries, fixed, now) {
    const moved = SwimAutoOffset.place({
        entries: entries.map((e) => Object.assign({ id: e.gufi }, e)),
        obstacles: fixed,
        rectFor: (e, pos) => dbRectFor(e.gufi, pos, e.pt, e.w, e.h),
        // Abeam the track; tracks with no vector stay at the default until they move.
        order: (e) => autoOffsetCandidates(e.f) || AUTO_OFF_NO_VECTOR,
        initial: (e) => (autoOffsetCandidates(e.f) ? null : 9),
        state: { pos: autoDbPositions, movedAt: autoDbMovedAt },
        now, holdMs: AUTO_OFF_HOLD_MS, pad: AUTO_OFF_PAD,
    });
    for (const [gufi] of moved) invalidateMarker(gufi);
}

// Restore every data block to its live SWIM ("IRL") state: drop all local edits
// the controller made — FDB/LDB toggles, block placement, leader length, VCI,
// and local ALT/HSF overrides. Point-out acknowledgment state is left alone.
function restoreAllBlocks() {
    fdbOverrides.clear();
    wasOwnOrHo.clear();
    manuallyHidden.clear();
    dbPositions.clear();
    autoDbPositions.clear();
    autoDbMovedAt.clear();
    ldrLenOverrides.clear();
    vciActive.clear();
    vciAutoManaged.clear();
    ownedSince.clear();
    leftOwnAt.clear();
    localAssignedAlt.clear();
    localInterimAlt.clear();
    localReportedAlt.clear();
    hsfData.clear();
    hsfShowMap.clear();
    hsfClrSuppressed.clear();
    invalidateAllMarkers();
    if (typeof drawOverlay === 'function') drawOverlay();
}

// When a sector is deactivated (a sector *switch*, not a combine — combining just adds a sector and
// leaves its blocks up), revert its own/ho flights back to LDB, EXCEPT any the controller manually
// manipulated, which stay up.
function demoteSectorFlights(sector) {
    for (const [gufi, f] of flights) {
        const fac = f.controllingFacility || f.reportingFacility || '';
        const sec = f.controllingSector || '';
        const hoRecvSec = extractSec(f.handoffReceiving);
        const hoXferSec = extractSec(f.handoffTransferring);
        // Flight belongs to the deactivated sector if it's controlled by it or in handoff with it
        if (fac === myFacility && sec === sector ||
            extractFac(f.handoffReceiving) === myFacility && hoRecvSec === sector ||
            extractFac(f.handoffTransferring) === myFacility && hoXferSec === sector) {
            if (isManipulated(gufi)) continue;   // controller touched it — keep it up
            wasOwnOrHo.delete(gufi);
        }
    }
}

// After changing sector selection, purge stale state for flights that no longer
// belong to any selected sector (prevents sticky FDB, mid-flash O, etc. from old selections)
function purgeStaleWasOwnOrHo() {
    for (const gufi of [...wasOwnOrHo]) {
        const f = flights.get(gufi);
        if (!f) continue;

        const fac = f.controllingFacility || f.reportingFacility || '';
        const sec = f.controllingSector || '';
        const hoRecvSec = extractSec(f.handoffReceiving);
        const hoXferSec = extractSec(f.handoffTransferring);
        const hoEvt = hoEventType(f.handoffEvent);

        // Keep if currently controlled by a selected sector
        if (fac === myFacility && mySectors.has(sec)) {
            continue;
        }

        // Keep if in active handoff that involves a selected sector
        // But only if it's an actual active handoff event, not just old data
        if (hoEvt && f.handoffReceiving) {
            const recvIsMe = extractFac(f.handoffReceiving) === myFacility && mySectors.has(hoRecvSec);
            const xferIsMe = extractFac(f.handoffTransferring) === myFacility && mySectors.has(hoXferSec);
            if (recvIsMe || xferIsMe) {
                continue;  // Active handoff with selected sector, keep sticky FDB
            }
        }

        // Flight doesn't belong to any selected sector → remove sticky FDB
        wasOwnOrHo.delete(gufi);
    }

    // Also clean up completed handoff flash indicators for flights no longer in selected sectors
    for (const gufi of [...hoCompletedInfo.keys()]) {
        const f = flights.get(gufi);
        if (!f) {
            hoCompletedInfo.delete(gufi);
            continue;
        }
        const completed = hoCompletedInfo.get(gufi);
        // Keep O indicator only if it involves a currently selected sector
        const recvIsMe = extractFac(completed.receiving) === myFacility && mySectors.has(extractSec(completed.receiving));
        const xferIsMe = extractFac(completed.transferring) === myFacility && mySectors.has(extractSec(completed.transferring));
        if (!recvIsMe && !xferIsMe) {
            hoCompletedInfo.delete(gufi);
        }
    }

    // Also remove sticky FDB for flights no longer in selected sectors
    // (these got set when track transitioned from own/ho to other)
    for (const gufi of [...fdbOverrides.keys()]) {
        const f = flights.get(gufi);
        if (!f) {
            fdbOverrides.delete(gufi);
            continue;
        }
        const fac = f.controllingFacility || f.reportingFacility || '';
        const sec = f.controllingSector || '';
        const hoRecvSec = extractSec(f.handoffReceiving);
        const hoXferSec = extractSec(f.handoffTransferring);
        const hoEvt = hoEventType(f.handoffEvent);

        // Keep sticky FDB only if flight currently belongs to/involves a selected sector
        if ((fac === myFacility && mySectors.has(sec)) ||
            (hoEvt && f.handoffReceiving && extractFac(f.handoffReceiving) === myFacility && mySectors.has(hoRecvSec)) ||
            (hoEvt && f.handoffTransferring && extractFac(f.handoffTransferring) === myFacility && mySectors.has(hoXferSec))) {
            continue;
        }
        // Flight doesn't belong to selected sectors, remove sticky FDB
        fdbOverrides.delete(gufi);
    }
}

// Shared with the EDST and the other pages (shared/util.js). A declaration, not a const, so it
// is hoisted like the helper it replaces.
function esc(s) { return SwimUtil.esc(s); }

// ════════════════════════════════════════════════════════════════════════════
// Change detection — lightweight hash to avoid rebuilding marker HTML
// ════════════════════════════════════════════════════════════════════════════
function flightHash(f, cls) {
    const useFdb = shouldShowFdb(f.gufi, cls);
    // Flash animation is handled by the 500ms flash timer (data block text only),
    // so flashKey is NOT in the hash — prevents full marker rebuild every tick.
    // Include hoCompleted + R state so marker rebuilds when handoff completes
    const hoc = hoCompletedInfo.has(f.gufi) ? 1 : 0;
    const rInd = shouldShowR(f, cls) ? 1 : 0;
    const dbPos = effDbPos(f.gufi);
    const ldrLen = ldrLenOverrides.get(f.gufi) ?? fdbLdrDefault;
    const vci = vciActive.has(f.gufi) ? 1 : 0;
    const la = localAssignedAlt.get(f.gufi);
    const li = localInterimAlt.get(f.gufi);
    const lr = localReportedAlt.get(f.gufi);
    const laH = la ? `${la.feet}${la.rules||''}${la.block||''}` : '';
    const liH = li ? `${li.feet}${li.type}` : '';
    const lrH = lr ? lr.feet : '';
    const hsf = getEffectiveHsf(f);
    const hsfH = hsf ? `${hsf.heading||''}${hsf.speed||''}${hsf.freeText||''}` : '';
    const hsfS = hsfShowMap.has(f.gufi) ? 1 : 0;
    const poAck = pointoutAcked.has(f.gufi) ? 1 : 0;
    const coast = isCoasting(f) ? 1 : 0;
    const ais = f._altInitialSide || 0;
    const tbfmH = tbfmRdbText(f);
    return `${tbfmH}|${f.latitude}|${f.longitude}|${f.callsign}|${f.reportedAltitude}|${f.assignedAltitude}|${f.interimAltitude}|${f.assignedVfr||0}|${f.blockFloor||''}|${f.blockCeiling||''}|${f.squawk}|${f.assignedSquawk||''}|${f.handoffEvent}|${f.handoffReceiving}|${f.controllingFacility}|${f.controllingSector}|${f.groundSpeed}|${f.destination}|${getCid(f)}|${cls}|${useFdb}|${useFdb ? 0 : ldbBrightness}|${hoc}|${rInd}|${dbPos}|${ldrLen}|${vci}|${laH}|${liH}|${lrH}|${line4Mode}|${f.aircraftType||''}|${hsfH}|${hsfS}|${f.clearanceHeading||''}|${f.clearanceSpeed||''}|${f.clearanceText||''}|${poAck}|${f.pointoutOriginatingUnit||''}|${f.pointoutReceivingUnit||''}|${coast}|${f.flightStatus||''}|${ais}|${showPortalFence?1:0}|${fdbLdrDefault}|${nonRvsmEligible(f)?1:0}|${eldbSet.has(f.gufi)?1:0}|${holdInfo(f)?1:0}|${nonAdsbShow && f.adsb === false ? 1 : 0}|${radarFilterShowsLdb(f)?1:0}`;
}

// ════════════════════════════════════════════════════════════════════════════
// Render loop — guaranteed to never stop via requestAnimationFrame-first
// ════════════════════════════════════════════════════════════════════════════
let lastRenderTime = 0;
let renderFrameCount = 0;

// Force all markers to rebuild on next render (invalidate hashes)
function invalidateAllMarkers() {
    for (const [, m] of markers) {
        const el = m.getElement();
        if (el) el._lastHash = '';
    }
    _visEpoch++;
    lastRenderTime = 0; // trigger immediate render on next frame
}

function render() {
    requestAnimationFrame(render);  // ALWAYS schedule next — loop never dies

    const now = performance.now();
    if (now - lastRenderTime < RENDER_INTERVAL) return;
    // Hold the 2 s repaint while the map is being dragged (it would stall the drag); it runs as
    // soon as the pan ends (moveend resets lastRenderTime).
    if (mapPanning()) return;
    lastRenderTime = now;

    try {
        doRender();
    } catch (e) {
        console.error('[Render]', e);
    }
}

function doRender() {
    // Auto-close point-out menu if the flight no longer has an indicator
    if (pointoutMenuGufi) {
        const pmf = flights.get(pointoutMenuGufi);
        if (!pmf || !getPointoutIndicator(pmf)) closePointoutMenu();
    }
    renderFrameCount++;
    const now = performance.now();
    // Update QU route lines to follow aircraft positions
    if (activeRoutes.size > 0) updateActiveRoutes();
    // Update CRR distances
    if (crrGroups.size > 0) updateCrrDistances();
    // Update beacon codes menu in real-time if open
    if (beaconMenuOpen) updateBeaconMenuBody();

    const mapBounds = map.getBounds();
    // Expand bounds by ~20% to account for data blocks that extend beyond target position
    const padFactor = 0.2;
    const padLat = (mapBounds.getNorth() - mapBounds.getSouth()) * padFactor;
    const padLon = (mapBounds.getEast() - mapBounds.getWest()) * padFactor;
    const paddedBounds = L.latLngBounds(
        [mapBounds.getSouth() - padLat, mapBounds.getWest() - padLon],
        [mapBounds.getNorth() + padLat, mapBounds.getEast() + padLon]
    );
    const onScreenGufis = new Set();
    const autoOffsetTracks = [];   // filled only when the Auto offset toggle is on
    const counts = { own: 0, ho: 0, other: 0, emrg: 0 };

    // Deduplicate: same callsign reported by multiple ARTCCs → keep only the best GUFI.
    // Priority: (1) passes isVisible status/age checks, (2) has position, (3) facility matches,
    // (4) fresher posAge. Only considers candidates that would pass isVisible() status checks
    // to prevent a "dead" GUFI from winning dedup over a "live" one during GUFI transitions.
    bestGufiByCallsign.clear();
    cidUnionByCallsign.clear();
    // Which callsigns are live-ACTIVE right now (fresh position). A DROPPED sibling of one of these
    // is an orphaned handoff record, not a real drop — suppressed in isVisible() and dedup below.
    activeCallsignSet.clear();
    for (const [, f] of flights) {
        if (f.callsign && f.flightStatus === 'ACTIVE' && f.latitude != null && f.longitude != null && effAgeSec(f) <= 60)
            activeCallsignSet.add(f.callsign);
    }
    _visEpoch++;   // fresh visibility for this redraw (see isVisible)
    // Build a fast lookup of visible flights by callsign (for validation pass)
    // Structure: callsign → {set: Set<gufi>, first: gufi} for O(1) lookup and iteration
    const visibleByCallsign = new Map();  // callsign → {set, first}
    for (const [gufi, f] of flights) {
        if (!f.callsign || !isVisible(f)) continue;
        const cs = f.callsign;
        if (!visibleByCallsign.has(cs)) visibleByCallsign.set(cs, {set: new Set(), first: gufi});
        else visibleByCallsign.get(cs).set.add(gufi);
    }

    if (myFacility) {
        for (const [gufi, f] of flights) {
            if (!f.callsign) continue;
            // Merge this GUFI's per-facility CIDs into the callsign union (don't overwrite).
            if (f.computerIds) {
                let u = cidUnionByCallsign.get(f.callsign);
                if (!u) cidUnionByCallsign.set(f.callsign, u = {});
                for (const k in f.computerIds) if (!(k in u)) u[k] = f.computerIds[k];
            }
            if (f.flightStatus === 'CANCELLED') continue;
            // Mirror isVisible() status/age guards — a flight that would fail isVisible()
            // must never win dedup and shadow a visible sibling GUFI
            if (f.latitude == null || f.longitude == null) continue;
            if (f.flightStatus === 'DROPPED' && (f.posAge == null || f.posAge > 60)) continue;
            if (f.flightStatus && f.flightStatus !== 'ACTIVE' && f.flightStatus !== 'DROPPED') continue;
            // Same staleness rule as isVisible(), so a track that's still drawable can still win the
            // slot — excluding it here would leave the callsign with no winner, which hides every
            // sibling and takes the aircraft off the scope entirely.
            if (staleHidden(f)) continue;
            const cs = f.callsign;
            const prev = bestGufiByCallsign.get(cs);
            if (!prev) { bestGufiByCallsign.set(cs, gufi); continue; }
            const prevF = flights.get(prev);
            // A live ACTIVE record always beats a DROPPED one for the same callsign — never let an
            // orphaned handoff drop shadow the track that's actually flying.
            const prevDropped = prevF.flightStatus === 'DROPPED', curDropped = f.flightStatus === 'DROPPED';
            if (curDropped && !prevDropped) continue;
            if (!curDropped && prevDropped) { bestGufiByCallsign.set(cs, gufi); continue; }
            const prevHasPos = prevF.latitude != null && prevF.longitude != null;
            const curHasPos = f.latitude != null && f.longitude != null;
            // Strong preference: has position beats no position
            if (curHasPos && !prevHasPos) { bestGufiByCallsign.set(cs, gufi); continue; }
            if (!curHasPos && prevHasPos) continue;
            const prevAge = effAgeSec(prevF);
            const curAge = effAgeSec(f);
            // A clearly-fresh track beats a clearly-stale one regardless of facility — stops a
            // frozen ghost (old ARTCC, server stopped updating it) from suppressing the live track.
            if (curAge < 60 && prevAge > 120) { bestGufiByCallsign.set(cs, gufi); continue; }
            if (prevAge < 60 && curAge > 120) continue;
            // Both comparably fresh: prefer our facility
            const prevFac = prevF.controllingFacility || prevF.reportingFacility || '';
            const curFac = f.controllingFacility || f.reportingFacility || '';
            if (curFac === myFacility && prevFac !== myFacility) {
                bestGufiByCallsign.set(cs, gufi);
                continue;
            }
            if (prevFac === myFacility && curFac !== myFacility) continue;
            // Both same facility (or neither ours): prefer fresher track
            // But add hysteresis — current winner must be 15s staler to lose (prevents flip-flop)
            if (curAge + 15 < prevAge) {
                bestGufiByCallsign.set(cs, gufi);
            }
        }
        // The guards above mirror isVisible()'s status/age checks but not its facility ones, so the
        // winner can still be a GUFI that isVisible() then rejects (e.g. it just moved to another
        // center) — and because every sibling is dedup-hidden behind the winner, that made the whole
        // aircraft disappear even though a perfectly showable sibling existed. Hand the slot over.
        // Use the pre-computed visibleByCallsign map to avoid O(n²) rescanning.
        for (const [cs, gufi] of bestGufiByCallsign) {
            const v = visibleByCallsign.get(cs);
            if (v && v.set.has(gufi)) continue;
            if (v) {
                bestGufiByCallsign.set(cs, v.first);
            }
        }
    }

    for (const [gufi, f] of flights) {
        if (!isVisible(f)) continue;
        // Skip duplicate callsigns — only show the best GUFI per callsign
        if (isDedupHidden(gufi, f)) continue;
        // A CID recycled to another flight only means the NUMBER belongs to that one now — the aircraft
        // is still up there, so it keeps its target and data block (minus the CID; see getCid).
        // Skip manually hidden flights (middle-click cycle or QX command)
        if (manuallyHidden.has(gufi)) continue;
        lastVisibleAt.set(gufi, now);  // stamp for grace period

        const cls = classifyTrack(f);
        counts[cls]++;

        // Aftermarket auto-VCI lifecycle (opt-in; no-op when the toggle is off).
        if (autoVci) applyAutoVci(gufi, now, f);

        // Sticky FDB: when a track transitions from own/ho to other, keep FDB
        if (cls === 'own' || cls === 'ho') {
            wasOwnOrHo.add(gufi);
        } else if (cls === 'other' && wasOwnOrHo.has(gufi) && !fdbOverrides.has(gufi)) {
            fdbOverrides.set(gufi, true);
        }

        // Viewport culling — count all visible flights but only render on-screen ones
        // Use paddedBounds to keep data blocks visible even when target position goes off-screen
        const ll = displayPosition(f);
        if (!paddedBounds.contains(ll)) continue;

        onScreenGufis.add(gufi);
        if (autoOffset) autoOffsetTracks.push({ gufi, f, ll, fdb: shouldShowFdb(gufi, cls) });
        const hash = flightHash(f, cls);

        const existing = markers.get(gufi);
        if (existing) {
            existing.setLatLng(ll);
            const el = existing.getElement();
            if (el) {
                // Unhide if previously hidden (flight became visible again)
                if (el.style.display === 'none') el.style.display = '';
                // Only rebuild HTML when flight data actually changes
                if (el._lastHash !== hash) {
                    el.innerHTML = buildMarkerHtml(f, cls);
                    el._lastHash = hash;
                    // Re-apply dwell emphasis after rebuild
                    if (dwellLocked.has(gufi) || el._isHovering) applyDwell(el, gufi);
                }
            }
        } else {
            const html = buildMarkerHtml(f, cls);
            const icon = L.divIcon({ className: 'ac-group', html, iconSize: [0, 0], iconAnchor: [0, 0] });
            const m = L.marker(ll, { icon, pane: 'targets', interactive: false });
            m.addTo(map);
            const el = m.getElement();
            if (el) {
                el._lastHash = hash;
                el.style.pointerEvents = 'auto';
                el.style.cursor = 'inherit';
                el._isHovering = false;
                el._gufi = gufi;
                // Dwell emphasis — hover
                el.addEventListener('mouseenter', () => {
                    el._isHovering = true;
                    applyDwell(el, gufi);
                });
                el.addEventListener('mouseleave', () => {
                    el._isHovering = false;
                    if (!dwellLocked.has(gufi)) removeDwell(el, gufi);
                });
                // Click: VCI hit area → toggle VCI; Field A → dwell lock; MCA has text → insert target ▽; else → toggle
                el.addEventListener('click', (e) => {
                    // Target symbol priority: if click is on another target's symbol, redirect
                    const redirectGufi = findTargetUnderClick(e, gufi);
                    if (redirectGufi) {
                        if (mca.text.trim().length > 0) {
                            e.stopPropagation();
                            const rf = flights.get(redirectGufi);
                            const rflid = getFlid(rf);
                            if (rflid) mcaInsertTarget(rflid);
                        } else {
                            toggleTrackSelect(redirectGufi);
                        }
                        return;
                    }
                    // Point-out Line 0: P → open menu; A → remove indicator (CRC spec)
                    if (e.target.closest('.ac-po-line0')) {
                        const pf = flights.get(gufi);
                        if (pf) {
                            const poInfo = getPointoutIndicator(pf);
                            if (poInfo) {
                                if (poInfo.cls === 'accepted') {
                                    // Click A (originator) → remove indicator from FDB
                                    pointoutAcked.delete(pf.gufi);
                                    pf.pointoutOriginatingUnit = null;
                                    pf.pointoutReceivingUnit = null;
                                    closePointoutMenu();
                                    invalidateMarker(pf.gufi);
                                } else {
                                    // Click P (either role) → open pop-up menu
                                    openPointoutMenu(pf, poInfo, e.clientX, e.clientY);
                                }
                            }
                        }
                        return;
                    }
                    // VCI toggle: click on Column 0 hit area
                    if (e.target.closest('.ac-vci-hit')) {
                        if (vciActive.has(gufi)) vciActive.delete(gufi);
                        else vciActive.add(gufi);
                        vciAutoManaged.delete(gufi);  // manual toggle → stop auto-managing this track
                        stationVci(gufi);
                        el._lastHash = '';
                        lastRenderTime = 0;
                        return;
                    }
                    // HSF indicator toggle: click ↴ to switch line 4 between DEST/TYPE and HSF
                    if (e.target.closest('.ac-hsf-ind')) {
                        if (hsfShowMap.has(gufi)) hsfShowMap.delete(gufi);
                        else hsfShowMap.add(gufi);
                        el._lastHash = '';
                        lastRenderTime = 0;
                        return;
                    }
                    const dbEl = el.querySelector('.ac-db');
                    if (dbEl) {
                        const rect = dbEl.getBoundingClientRect();
                        // Offset Field A detection when Line 0 (point-out) is present
                        const lf = flights.get(gufi);
                        const hasL0 = lf && getPointoutIndicator(lf);
                        const fieldATop = rect.top + (hasL0 ? LINE_H : 0);
                        if (e.clientX >= rect.left && e.clientX <= rect.right &&
                            e.clientY >= fieldATop && e.clientY <= fieldATop + dbLineH(dbEl)) {
                            // Click on Field A → toggle dwell lock
                            if (dwellLocked.has(gufi)) {
                                dwellLocked.delete(gufi);
                                if (!el._isHovering) removeDwell(el, gufi);
                            } else {
                                dwellLocked.add(gufi);
                                applyDwell(el, gufi);
                            }
                            return;
                        }
                        // LDB altitude field: toggle paired LDB <-> Enhanced LDB (TI 6110.100 4.4)
                        if (dbEl.classList.contains('ldb') && mca.text.trim().length === 0
                            && Math.floor((e.clientY - fieldATop) / dbLineH(dbEl)) === 1) {
                            if (eldbSet.has(gufi)) eldbSet.delete(gufi); else eldbSet.add(gufi);
                            el._lastHash = '';
                            lastRenderTime = 0;
                            return;
                        }
                        // Field menu detection (FDB only): line 2 = altitude, line 3 = heading/speed, line 4 = free text
                        if (dbEl.classList.contains('fdb') && mca.text.trim().length === 0) {
                            const lineIdx = Math.floor((e.clientY - fieldATop) / LINE_H);
                            if (lineIdx === 1) { // Line 2: altitude
                                openAltMenu(gufi, e.clientX, e.clientY);
                                return;
                            }
                            if (lineIdx === 2) { // Line 3: CID (left) / Field E (right)
                                const col0W = CHAR_W * 1.5;
                                const charPos = (e.clientX - rect.left - col0W) / CHAR_W;
                                if (charPos < 5) {
                                    openHdgMenu(gufi, e.clientX, e.clientY); // Field D (CID area) → heading
                                } else {
                                    openSpdMenu(gufi, e.clientX, e.clientY); // Field E → speed
                                }
                                return;
                            }
                            if (lineIdx === 3) { // Line 4: HSF area
                                const lfm = flights.get(gufi);
                                const hsf = lfm ? getEffectiveHsf(lfm) : null;
                                if (hsf && hsf.freeText) {
                                    openTxtMenu(gufi, e.clientX, e.clientY);
                                } else if (hsf && hsf.heading) {
                                    openHdgMenu(gufi, e.clientX, e.clientY);
                                } else if (hsf && hsf.speed) {
                                    openSpdMenu(gufi, e.clientX, e.clientY);
                                }
                                return;
                            }
                        }
                    }
                    // If MCA has content, left-click inserts a ▽ target placeholder
                    if (mca.text.trim().length > 0) {
                        e.stopPropagation(); // prevent map click from also firing
                        const f = flights.get(gufi);
                        const flid = getFlid(f);
                        if (flid) mcaInsertTarget(flid);
                        return;
                    }
                    // Left-click does NOT toggle FDB/LDB — use middle-click on target symbol
                });
                // Middle-click: target symbol → toggle FDB/LDB; Field A → QF; VCI → toggle; MCA content → CID Enter
                el.addEventListener('auxclick', (e) => {
                    if (e.button !== 1) return;
                    e.preventDefault();
                    // Target symbol priority: if click is on another target's symbol, redirect
                    const redirectGufi = findTargetUnderClick(e, gufi);
                    if (redirectGufi) {
                        if (mca.text.trim().length > 0) {
                            const rf = flights.get(redirectGufi);
                            const rflid = getFlid(rf);
                            if (rflid) {
                                if (mca.text[mca.text.length - 1] !== ' ') mca.text += ' ';
                                mca.text += rflid;
                                mca.cursor = mca.text.length;
                                mcaExecute();
                            }
                        } else {
                            toggleTrackSelect(redirectGufi);
                        }
                        return;
                    }
                    // Check if click is on the target symbol (within 8px of marker center)
                    const markerPos = map.latLngToContainerPoint(m.getLatLng());
                    const onTarget = Math.abs(e.clientX - markerPos.x - mapEl.getBoundingClientRect().left) <= 8
                                  && Math.abs(e.clientY - markerPos.y - mapEl.getBoundingClientRect().top) <= 8;
                    if (onTarget) {
                        // MCA has content → middle-click target = append FLID + execute (CRC spec)
                        if (mca.text.trim().length > 0) {
                            const tf = flights.get(gufi);
                            const tflid = getFlid(tf);
                            if (tflid) {
                                if (mca.text[mca.text.length - 1] !== ' ') mca.text += ' ';
                                mca.text += tflid;
                                mca.cursor = mca.text.length;
                                mcaExecute();
                            }
                        } else {
                            toggleTrackSelect(gufi);
                        }
                        return;
                    }
                    // Point-out Line 0: P → open menu; A → remove indicator (CRC spec)
                    if (e.target.closest('.ac-po-line0')) {
                        const pf = flights.get(gufi);
                        if (pf) {
                            const poInfo = getPointoutIndicator(pf);
                            if (poInfo) {
                                if (poInfo.cls === 'accepted') {
                                    // Click A (originator) → remove indicator from FDB
                                    pointoutAcked.delete(pf.gufi);
                                    pf.pointoutOriginatingUnit = null;
                                    pf.pointoutReceivingUnit = null;
                                    closePointoutMenu();
                                    invalidateMarker(pf.gufi);
                                } else {
                                    // Click P (either role) → open pop-up menu
                                    openPointoutMenu(pf, poInfo, e.clientX, e.clientY);
                                }
                            }
                        }
                        return;
                    }
                    // VCI hit area: toggle VCI
                    if (e.target.closest('.ac-vci-hit')) {
                        if (vciActive.has(gufi)) vciActive.delete(gufi);
                        else vciActive.add(gufi);
                        vciAutoManaged.delete(gufi);  // manual toggle → stop auto-managing this track
                        stationVci(gufi);
                        el._lastHash = '';
                        lastRenderTime = 0;
                        return;
                    }
                    // HSF indicator: toggle HSF display on line 4
                    if (e.target.closest('.ac-hsf-ind')) {
                        if (hsfShowMap.has(gufi)) hsfShowMap.delete(gufi);
                        else hsfShowMap.add(gufi);
                        el._lastHash = '';
                        lastRenderTime = 0;
                        return;
                    }
                    const f = flights.get(gufi);
                    if (!f) return;
                    const flid = getFlid(f);
                    // Field A (line 1): middle-click → execute QF
                    const dbEl = el.querySelector('.ac-db');
                    if (dbEl) {
                        const rect = dbEl.getBoundingClientRect();
                        // Offset Field A detection when Line 0 (point-out) is present
                        const hasL0 = f && getPointoutIndicator(f);
                        const fieldATop = rect.top + (hasL0 ? LINE_H : 0);
                        if (mca.text.trim().length === 0 &&
                            e.clientX >= rect.left && e.clientX <= rect.right &&
                            e.clientY >= fieldATop && e.clientY <= fieldATop + dbLineH(dbEl)) {
                            // Implied flight plan readout (TI 6110.100 4.6): the CFR view
                            // when it is open, else the RA.
                            if (window.EramViews?.isOpen('cfr')) window.EramViews.cfrAdd(f);
                            else showFlightInRA(f);
                            return;
                        }
                        // LDB altitude field: toggle paired LDB <-> Enhanced LDB (TI 6110.100 4.4)
                        if (dbEl.classList.contains('ldb') && mca.text.trim().length === 0
                            && Math.floor((e.clientY - fieldATop) / dbLineH(dbEl)) === 1) {
                            if (eldbSet.has(gufi)) eldbSet.delete(gufi); else eldbSet.add(gufi);
                            el._lastHash = '';
                            lastRenderTime = 0;
                            return;
                        }
                        // Field menu detection (FDB only, middle-click): same as left-click
                        if (dbEl.classList.contains('fdb') && mca.text.trim().length === 0) {
                            const lineIdx = Math.floor((e.clientY - fieldATop) / LINE_H);
                            if (lineIdx === 1) { openAltMenu(gufi, e.clientX, e.clientY); return; }
                            if (lineIdx === 2) {
                                const col0W = CHAR_W * 1.5;
                                const charPos = (e.clientX - rect.left - col0W) / CHAR_W;
                                if (charPos < 5) openHdgMenu(gufi, e.clientX, e.clientY);
                                else openSpdMenu(gufi, e.clientX, e.clientY);
                                return;
                            }
                            if (lineIdx === 3) {
                                const hsf = getEffectiveHsf(f);
                                if (hsf && hsf.freeText) openTxtMenu(gufi, e.clientX, e.clientY);
                                else if (hsf && hsf.heading) openHdgMenu(gufi, e.clientX, e.clientY);
                                else if (hsf && hsf.speed) openSpdMenu(gufi, e.clientX, e.clientY);
                                return;
                            }
                        }
                    }
                    // Middle-click on data block area:
                    //   MCA has content → append FLID + execute (CID Enter)
                    if (mca.text.trim().length > 0 && flid) {
                        if (mca.text.length > 0 && mca.text[mca.text.length - 1] !== ' ') {
                            mca.text += ' ';
                        }
                        mca.text += flid;
                        mca.cursor = mca.text.length;
                        mcaExecute();
                    }
                });
            }
            markers.set(gufi, m);
        }
    }

    // Persistent markers: only REMOVE markers for flights that no longer exist (server removed).
    // All other off-screen/invisible flights just get hidden — no DOM destroy/recreate flicker.
    for (const [gufi, m] of markers) {
        if (!flights.has(gufi)) {
            map.removeLayer(m);
            markers.delete(gufi);
        } else if (!onScreenGufis.has(gufi)) {
            const el = m.getElement();
            if (el && el.style.display !== 'none') el.style.display = 'none';
        }
    }

    // Conflict alert blink: markers created this frame pick up the class here.
    if (stcaGufis.size || stcaClassed.size) applyStcaClasses();

    // Auto offset: runs after the markers exist so block sizes can be measured
    // from the DOM. Any position change lands on the next render (the new
    // position is in flightHash, so the marker rebuilds itself).
    if (autoOffset && autoOffsetTracks.length && autoOffsetTracks.length <= AUTO_OFF_MAX) {
        // All measurement first, then all writes — keeps this to one reflow.
        const estW = Math.ceil(CHAR_W * 10), estH = 4 * LINE_H;
        const movable = [], fixed = [];
        const histCut = performance.now() - (MAX_HISTORY * SCAN_INTERVAL);
        const hw = Math.max(4, CHAR_W * 0.8), hh = Math.max(4, LINE_H * 0.6);
        for (const t of autoOffsetTracks) {
            const pt = map.latLngToContainerPoint(t.ll);
            // Target symbols are obstacles for every track, FDB or not — an
            // offset block should never be parked on top of another return.
            fixed.push({ x: pt.x - CHAR_W, y: pt.y - LINE_H / 2, w: CHAR_W * 2, h: LINE_H, wt: SwimAutoOffset.W_TARGET });
            // So are the history dots, its own and everyone else's, while history is shown.
            if (showHistory && !tmuMode) {
                for (const h of flightHistory.get(t.gufi) || []) {
                    if (h.time && h.time < histCut) continue;
                    const hp = map.latLngToContainerPoint([h.lat, h.lon]);
                    fixed.push({ x: hp.x - hw / 2, y: hp.y - hh / 2, w: hw, h: hh, wt: SwimAutoOffset.W_HIST });
                }
            }
            if (!t.fdb) continue;
            const el = markers.get(t.gufi)?.getElement();
            const db = el && el.querySelector('.ac-db');
            const w = db?.offsetWidth || estW, h = db?.offsetHeight || estH;
            // A block the controller placed by hand is immovable — auto blocks
            // work around it, never the other way round.
            if (dbPositions.has(t.gufi)) fixed.push(dbRectFor(t.gufi, dbPositions.get(t.gufi), pt, w, h));
            else movable.push({ gufi: t.gufi, f: t.f, pt, w, h });
        }
        const sz = map.getSize();
        let blocksArea = 0;
        for (const m of movable) blocksArea += m.w * m.h;
        // Zoom 6 (a whole center) is the wide end: 2 px there, +1 px per level in.
        AUTO_OFF_PAD = SwimAutoOffset.pad(SwimAutoOffset.roomForZoom(map.getZoom(), 6), blocksArea, sz.x * sz.y);
        autoOffsetPass(movable, fixed, now);
    }

    // Redraw canvas overlay
    drawOverlay();

    // Update counters
    document.getElementById('cnt-own').textContent = counts.own;
    document.getElementById('cnt-ho').textContent = counts.ho;
    document.getElementById('cnt-other').textContent = counts.other;
    document.getElementById('cnt-total').textContent = counts.own + counts.ho + counts.other + counts.emrg;
}

requestAnimationFrame(render);

// ── Handoff flash timer (500ms) ─────────────────────────────────────────────
// Updates DATA BLOCK TEXT for tracks in active handoff OR completed handoff (O display).
// Does NOT rebuild the entire marker — symbol and leader line stay intact.
setInterval(() => {
    // Update global flash reference — ALL tracks see the same phase
    flashTime = performance.now();

    // Cleanup expired hoCompletedInfo entries
    for (const [gufi, info] of hoCompletedInfo) {
        if (flashTime - info.time >= 60000) hoCompletedInfo.delete(gufi);
    }

    for (const [gufi, m] of markers) {
        const f = flights.get(gufi);
        if (!f) continue;

        const hasActiveHo = hoEventType(f.handoffEvent) && f.handoffReceiving;
        const hasCompletedHo = hoCompletedInfo.has(gufi);
        if (!hasActiveHo && !hasCompletedHo) continue;

        const el = m.getElement();
        if (!el) continue;
        const dbEl = el.querySelector('.ac-db');
        if (!dbEl) continue;
        const cls = classifyTrack(f);
        if (shouldShowFdb(gufi, cls)) {
            // Column 0 is inline — just regenerate full HTML (includes R, VCI)
            // Preserve dwell border if present during innerHTML update
            const hasDwell = dbEl.classList.contains('dwell');
            const dwellBorder = hasDwell ? dbEl.querySelector('.dwell-border') : null;
            dbEl.innerHTML = formatFdbHtml(f, cls);
            if (dwellBorder && hasDwell) {
                dbEl.appendChild(dwellBorder);
            }
        }
    }
}, 500);

// ════════════════════════════════════════════════════════════════════════════
// Hidden setting controls (the old sidebar; state only, see eram.css #sidebar-wrapper)
// ════════════════════════════════════════════════════════════════════════════
document.getElementById('sel-facility').addEventListener('change', function () {
    myFacility = this.value;
    mySectors.clear();
    // Changing facility: revert all tracks to default LDB
    fdbOverrides.clear();
    quickLookSectors.clear();
    quickLookDests.clear();
    wasOwnOrHo.clear();
    manuallyHidden.clear();
    qxSnapshot.clear();
    qxAutoRevived.clear();
    pointoutBlocked.clear();
    closePointoutMenu();
    invalidateAllMarkers();
    rebuildSectorCheckboxes();
    showBoundariesForFacility(myFacility);
    zoomToFacility(myFacility);
    saveSettingsToLocalStorage();
});

document.getElementById('chk-facility-only').addEventListener('change', function () {
    facilityOnly = this.checked;
    invalidateAllMarkers();
    saveSettingsToLocalStorage();
});

document.getElementById('sel-histcount').addEventListener('change', function () {
    MAX_HISTORY = parseInt(this.value);
    for (const [, hist] of flightHistory) {
        while (hist.length > MAX_HISTORY) hist.shift();
    }
    invalidateAllMarkers();
    saveSettingsToLocalStorage();
});

document.getElementById('rng-ldb-brightness').addEventListener('input', function () {
    ldbBrightness = parseInt(this.value);
    document.getElementById('lbl-ldb-brightness').textContent = ldbBrightness;
    saveSettingsToLocalStorage();
});

document.getElementById('sel-vector').addEventListener('change', function () {
    vectorMinutes = parseInt(this.value);
    invalidateAllMarkers();
    saveSettingsToLocalStorage();
});

document.getElementById('sel-line4').addEventListener('change', function () {
    line4Mode = this.value;
    invalidateAllMarkers();
    saveSettingsToLocalStorage();
});

// ── Boundary source controls ────────────────────────────────────────────────
{
    const sel = document.getElementById('sel-bnd-src');
    if (sel) sel.addEventListener('change', function () { setBoundarySource(this.value); });
    const cb = document.getElementById('chk-bnd-altfollow');
    if (cb) cb.addEventListener('change', function () {
        favAltFollow = this.checked;
        try { localStorage.setItem('eram.bndAltFollow', favAltFollow ? '1' : '0'); } catch (e) {}
        rebuildAllBoundaryLayers();
    });
    syncBoundarySourceUi();
}

// With FL FOLLOW on, moving the altitude filter has to redraw the boundaries too — that is the
// whole reason to prefer volumes over flat rings.
for (const id of ['inp-alt-low', 'inp-alt-high']) {
    const el = document.getElementById(id);
    if (el) el.addEventListener('change', () => {
        if (boundarySource === 'fav' && favAltFollow) rebuildAllBoundaryLayers();
    });
}

for (const [cat, id] of Object.entries(BOUNDARY_CAT_SLIDER)) {
    const lblId = BOUNDARY_CAT_LABEL[cat];
    document.getElementById(id).addEventListener('input', function () {
        setBoundaryBrightness(cat, parseInt(this.value));
        document.getElementById(lblId).textContent = this.value;
    });
    document.getElementById(id).addEventListener('change', function () {
        setBoundaryBrightness(cat, parseInt(this.value));
        document.getElementById(lblId).textContent = this.value;
        saveSettingsToLocalStorage();
    });
}

document.getElementById('chk-mapbg').addEventListener('change', function () {
    showMapBg = this.checked;
    if (showMapBg) tileLayer.addTo(map);
    else map.removeLayer(tileLayer);
    saveSettingsToLocalStorage();
});

// Scroll-wheel zoom toggle. Off = the mouse wheel no longer zooms (avoids accidental
// zoom); deliberate zoom still works via the RANGE toolbar control. Default on.
function applyScrollZoom() {
    const on = document.getElementById('chk-scroll-zoom')?.checked !== false;
    if (on) map.scrollWheelZoom.enable();
    else map.scrollWheelZoom.disable();
}
document.getElementById('chk-scroll-zoom').addEventListener('change', function () {
    applyScrollZoom();
    saveSettingsToLocalStorage();
});

document.getElementById('chk-mca-kb').addEventListener('change', function () {
    document.getElementById('mca').classList.toggle('show-kb', this.checked);
    saveSettingsToLocalStorage();
});

let preTmuLdbBrightness = 50;  // Store LDB brightness before TMU mode
// TMU mode (ours): LDBs off for a flow view. Was a sidebar box; now XX TMU ON|OFF.
function setTmuMode(on) {
    if (!!on === tmuMode) return;
    tmuMode = !!on;
    if (tmuMode) {
        preTmuLdbBrightness = ldbBrightness;
        ldbBrightness = 0;
    } else {
        ldbBrightness = preTmuLdbBrightness;
    }
    document.getElementById('rng-ldb-brightness').value = ldbBrightness;
    document.getElementById('lbl-ldb-brightness').textContent = ldbBrightness;
    document.body.classList.toggle('tmu-mode', tmuMode);
    invalidateAllMarkers();
    drawOverlay();
}

// Single entry point for the Auto VCI toggle — used by both the sidebar
// checkbox and the XX VCI ON/OFF command so they can't drift apart.
function setAutoVci(on) {
    autoVci = !!on;
    const chk = document.getElementById('chk-auto-vci');
    if (chk) chk.checked = autoVci;
    if (!autoVci) {
        // Turning it off releases auto-managed VCI (remove the auto-added indicators)
        // but leaves anything the controller set by hand.
        for (const gufi of vciAutoManaged) vciActive.delete(gufi);
        vciAutoManaged.clear();
        ownedSince.clear();
        leftOwnAt.clear();
        invalidateAllMarkers();
    }
    saveSettingsToLocalStorage();
}

document.getElementById('chk-auto-vci').addEventListener('change', function () {
    setAutoVci(this.checked);
});

// Same pattern for Auto offset — one setter shared by the checkbox and XX OFFSET.
function setAutoOffset(on) {
    autoOffset = !!on;
    const chk = document.getElementById('chk-auto-offset');
    if (chk) chk.checked = autoOffset;
    if (!autoOffset) {
        // Turning it off snaps every auto-placed block back to the default
        // position; manual placements (dbPositions) are untouched.
        autoDbPositions.clear();
        autoDbMovedAt.clear();
    }
    invalidateAllMarkers();
    saveSettingsToLocalStorage();
}

document.getElementById('chk-auto-offset').addEventListener('change', function () {
    setAutoOffset(this.checked);
});


const chkMca = document.getElementById('chk-mca');
const chkRa = document.getElementById('chk-ra');
const chkTime = document.getElementById('chk-time');
if (chkMca) {
    chkMca.addEventListener('change', function () {
        const mca = document.getElementById('mca');
        if (mca) mca.style.display = this.checked ? 'block' : 'none';
        saveSettingsToLocalStorage();
    });
}
if (chkRa) {
    chkRa.addEventListener('change', function () {
        const ra = document.getElementById('ra');
        if (ra) ra.style.display = this.checked ? 'block' : 'none';
        saveSettingsToLocalStorage();
    });
}
if (chkTime) {
    chkTime.addEventListener('change', function () {
        const timeView = document.getElementById('time-view');
        if (timeView) timeView.style.display = this.checked ? 'block' : 'none';
        saveSettingsToLocalStorage();
    });
}

// Transp MCA: reserved for future use
// document.getElementById('chk-transp-mca').addEventListener('change', function () {
//     document.getElementById('map-container').classList.toggle('transp-mca', this.checked);
//     saveSettingsToLocalStorage();
// });

// Share view (XX SHARE): copy a link that reproduces this scope (facility, settings, map view, menu positions).
async function shareViewLink() {
    saveSettingsToLocalStorage();   // make sure eram-settings reflects the current view
    return ViewLink.copy({
        ls: ViewLink.collectLocal(['eram-settings', 'boxPos_', 'checklist-pos-']),
    });
}

// Font face: 'eram' (default, vEDST's ERAMv300), 'edst' (EDSTv300), 'mono' (DejaVu) or 'pixel'
// (ERAMv110.ttf). Owner's choices 2026-12-21, ledger docs/fidelity/eram.md.
const FONT_FACES = ['eram', 'edst', 'mono', 'pixel'];
let fontFace = 'eram';
function eramFontStack() {
    return getComputedStyle(document.documentElement).getPropertyValue('--eram-font').trim() || 'monospace';
}
function applyFontFace() {
    const root = document.documentElement;
    root.classList.toggle('eram-pixel-font', fontFace === 'pixel');
    root.classList.toggle('eram-face-edst', fontFace === 'edst');
    root.classList.toggle('eram-face-mono', fontFace === 'mono');
    const sel = document.getElementById('sel-fontface');
    if (sel) sel.value = fontFace;
    try { updateFontSize(); invalidateAllMarkers(); drawOverlay(); } catch { /* scope not built yet: first render picks the face up */ }
}
document.getElementById('sel-fontface').addEventListener('change', function () {
    fontFace = FONT_FACES.includes(this.value) ? this.value : 'eram';
    applyFontFace();
    saveSettingsToLocalStorage();
});

document.getElementById('sel-fontsize').addEventListener('change', function () {
    fontSize = parseInt(this.value);
    updateFontSize();
    saveSettingsToLocalStorage();
});

document.getElementById('sel-boundary-style').addEventListener('change', function () {
    boundaryStyle = this.value;
    rebuildAllBoundaryLayers();
    saveSettingsToLocalStorage();
});

document.getElementById('inp-alt-low').addEventListener('change', function () {
    altFilterLow = parseInt(this.value) || 0;
    saveSettingsToLocalStorage();
    refreshAltLimButtons();
});

document.getElementById('inp-alt-high').addEventListener('change', function () {
    altFilterHigh = parseInt(this.value) || 999;
    saveSettingsToLocalStorage();
    refreshAltLimButtons();
});

function updateScopeBackground() {
    const b = scopeBckgrd / 100;
    const l = scopeBcklght / 100;
    const blue = Math.floor(b * (82 + 45 * l));
    const color = `rgb(0,0,${blue})`;
    const lc = document.querySelector('.leaflet-container');
    if (lc) lc.style.setProperty('background', color, 'important');

    // Apply backlight to toolbar and floating tearoffs
    const backlightFactor = 0.6 + (l * 0.5);
    const toolbarPanel = document.getElementById('master-toolbar-container');
    if (toolbarPanel) {
        toolbarPanel.style.filter = `brightness(${backlightFactor})`;
    }

    // Apply backlight to tearoff button (visibility toggle)
    const tearoffContainer = document.getElementById('tb-tearoff');
    if (tearoffContainer) {
        tearoffContainer.style.filter = `brightness(${backlightFactor})`;
    }

    // Update floating tearoff colors with backlight (floating menus inherit this since they're children)
    for (const [, tearoff] of activeTearoffs) {
        if (tearoff.floatingEl) {
            tearoff.floatingEl.style.filter = `brightness(${backlightFactor})`;
        }
    }

    updateToolbarBrightness();
}

function updateButtonBrightness() {
    updateToolbarBrightness();
}

function updateBorderBrightness() {
    try {
        // Border brightness: 0-1, where 1=white, 0=black
        const borderFactor = tbState.bright.border / 100;

        // Create or update dynamic CSS for borders
        let styleEl = document.getElementById('dynamic-border-brightness');
        if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = 'dynamic-border-brightness';
            document.head.appendChild(styleEl);
        }

        // Interpolate border color from white (at 100) to black (at 0)
        const borderColor = interpolateColor('#FFFFFF', borderFactor);

        styleEl.textContent = `
            .tb-btn {
                border-top-color: ${borderColor} !important;
                border-right-color: ${borderColor} !important;
                border-bottom-color: ${borderColor} !important;
                border-left-color: ${borderColor} !important;
            }
            .tb-btn .tb-tear { border-right-color: ${borderColor} !important; }
        `;
    } catch (e) {
        // tbState not yet initialized
    }
}

function updateToolbarBackgroundBrightness() {
    try {
        // Toolbar brightness: 0-1, where 1=#C5C5C5 (light gray), 0=black
        const toolbarFactor = tbState.bright.toolbar / 100;

        // Create or update dynamic CSS for toolbar background
        let styleEl = document.getElementById('dynamic-toolbar-bg-brightness');
        if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = 'dynamic-toolbar-bg-brightness';
            document.head.appendChild(styleEl);
        }

        // Interpolate toolbar background from light gray (at 100) to black (at 0)
        const toolbarBgColor = interpolateColor('#C5C5C5', toolbarFactor);

        styleEl.textContent = `
            #master-toolbar-container { background-color: ${toolbarBgColor} !important; }
            .tb-master-grid { background-color: ${toolbarBgColor} !important; }
            .tb-submenu { background-color: ${toolbarBgColor} !important; }
            .tb-side-bar { background-color: ${toolbarBgColor} !important; }
            .tb-side-bar .tb-arrow-btn { background-color: ${toolbarBgColor} !important; }
            .tb-side-bar .tb-arrow-btn:hover { background-color: ${interpolateColor('#D3D3D3', toolbarFactor)} !important; }
        `;
    } catch (e) {
        // tbState not yet initialized
    }
}

function updateTextBrightness() {
    try {
        // Text brightness: 0-1, where 1=#F3F3F3 (light gray/white), 0=black
        const textFactor = tbState.bright.text / 100;

        // Create or update dynamic CSS for text color
        let styleEl = document.getElementById('dynamic-text-brightness');
        if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = 'dynamic-text-brightness';
            document.head.appendChild(styleEl);
        }

        // Interpolate text color from light gray (at 100) to black (at 0)
        const textColor = interpolateColor('#F3F3F3', textFactor);

        styleEl.textContent = `
            .tb-btn .tb-label { color: ${textColor} !important; }
            .tb-btn .tb-value { color: ${textColor} !important; }
            #tb-tearoff-btn .tb-tearoff-label { color: ${textColor} !important; }
        `;
    } catch (e) {
        // tbState not yet initialized
    }
}

function updateToolbarBorderColor() {
    try {
        // Toolbar border brightness: 0-1, where 1=white, 0=black
        const borderFactor = tbState.bright.tbBrdr / 100;

        // Create or update dynamic CSS for toolbar border
        let styleEl = document.getElementById('dynamic-toolbar-border-color');
        if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = 'dynamic-toolbar-border-color';
            document.head.appendChild(styleEl);
        }

        // Interpolate border color from white (at 100) to black (at 0)
        const borderColor = interpolateColor('#FFFFFF', borderFactor);

        styleEl.textContent = `
            #master-toolbar-container { border-bottom: 1px solid ${borderColor} !important; }
        `;
    } catch (e) {
        // tbState not yet initialized
    }
}

function updateCursorBrightness() {
    initEdgeCursor();
    try {
        // Cursor brightness: 0-1, where 1=white, 0=black
        const cursorFactor = tbState.bright.cursor / 100;

        // Interpolate cursor stroke color from white (at 100) to black (at 0)
        const cursorColor = interpolateColor('#FFFFFF', cursorFactor);
        drawEdgeCursor(cursorColor);

        // Create dynamic CSS with updated cursor SVG
        let styleEl = document.getElementById('dynamic-cursor-brightness');
        if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = 'dynamic-cursor-brightness';
            document.head.appendChild(styleEl);
        }

        // Generate new SVG cursor with interpolated color
        // CURSOR SIZE 1-5 (TI 6110.100 5.4): 16 px at 1, 4 px more per step, to 32 px at 5.
        const px = 16 + 4 * (Math.max(1, Math.min(5, tbState.cursorSize || 1)) - 1);
        const cursorSvg = `url("${eramCursorUri(cursorColor, px)}") ${px / 2} ${px / 2}, default`;

        styleEl.textContent = `
            :root { --eram-cursor: ${cursorSvg}; }
        `;
    } catch (e) {
        // tbState not yet initialized
    }
}

// Chrome replaces a custom cursor image with its fallback whenever the image would
// extend past the viewport edge, i.e. within half the cursor size (8px) of an edge.
// Inside that band only, the native cursor is hidden (html.eram-cursor-edge sets
// --eram-cursor to none) and the same cursor is drawn as a DOM element, which is
// clipped by the viewport and slides off the edge. Everywhere else the native image
// cursor is used, so normal movement has no drawn-cursor lag.
const CURSOR_EDGE_PX = 9;

function eramCursorUri(color, px) {
    const c = encodeURIComponent(color);
    px = px || 16;
    return `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='${px}' height='${px}' viewBox='0 0 16 16'%3E%3Cline x1='8' y1='1' x2='8' y2='4' stroke='${c}' stroke-width='4.5'/%3E%3Cline x1='8' y1='12' x2='8' y2='15' stroke='${c}' stroke-width='4.5'/%3E%3Cline x1='1' y1='8' x2='4' y2='8' stroke='${c}' stroke-width='4.5'/%3E%3Cline x1='12' y1='8' x2='15' y2='8' stroke='${c}' stroke-width='4.5'/%3E%3Crect x='4' y='4' width='8' height='8' fill='none' stroke='${c}' stroke-width='1.3'/%3E%3C/svg%3E`;
}

// The native cursor is rasterized at 16x16 and then scaled for the display's DPI, which
// softens the thin box to gray. Drawing the same SVG into a 16x16 canvas and letting the
// browser upscale that bitmap reproduces the same look; an inline SVG would render crisp.
function drawEdgeCursor(color) {
    const canvas = initEdgeCursor();
    const img = new Image();
    img.onload = () => {
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, 16, 16);
        ctx.drawImage(img, 0, 0, 16, 16);
    };
    img.src = eramCursorUri(color);
}

let edgeCursorEl = null;
function initEdgeCursor() {
    if (edgeCursorEl) return edgeCursorEl;
    const style = document.createElement('style');
    style.textContent = ':root.eram-cursor-edge { --eram-cursor: none; }';
    document.head.appendChild(style);
    edgeCursorEl = document.createElement('canvas');
    edgeCursorEl.width = 16;
    edgeCursorEl.height = 16;
    edgeCursorEl.style.cssText = 'position:fixed;left:0;top:0;width:16px;height:16px;pointer-events:none;z-index:2147483647;display:none;';
    document.body.appendChild(edgeCursorEl);
    drawEdgeCursor('#FFFFFF');

    const root = document.documentElement;
    let inEdge = false, lastTarget = null, lastShow = false;
    const hide = () => {
        edgeCursorEl.style.display = 'none';
        if (inEdge) { inEdge = false; root.classList.remove('eram-cursor-edge'); }
    };
    document.addEventListener('pointermove', (e) => {
        if (e.pointerType !== 'mouse') { hide(); return; }
        const x = e.clientX, y = e.clientY;
        const edge = x < CURSOR_EDGE_PX || y < CURSOR_EDGE_PX ||
                     x > root.clientWidth - CURSOR_EDGE_PX || y > root.clientHeight - CURSOR_EDGE_PX;
        if (!edge) { hide(); return; }
        if (!inEdge) { inEdge = true; root.classList.add('eram-cursor-edge'); lastTarget = null; }
        if (e.target !== lastTarget) {
            lastTarget = e.target;
            // Only draw where the ERAM cursor applies (computed cursor is now `none`)
            lastShow = e.target instanceof Element && getComputedStyle(e.target).cursor === 'none';
        }
        // The OS stops the pointer at the last pixel, so it can never travel off-screen;
        // once pinned against the right edge, hide it as if it had moved off.
        const offRight = x >= root.clientWidth - 1;
        edgeCursorEl.style.display = lastShow && !offRight ? 'block' : 'none';
        edgeCursorEl.style.transform = `translate(${x - 8}px, ${y - 8}px)`;
    }, { passive: true, capture: true });
    root.addEventListener('pointerleave', hide);
    window.addEventListener('blur', hide);
    return edgeCursorEl;
}

function interpolateColor(hexColor, factor) {
    // Parse hex color (e.g., #00CD00 -> [0, 205, 0])
    const r = parseInt(hexColor.slice(1, 3), 16);
    const g = parseInt(hexColor.slice(3, 5), 16);
    const b = parseInt(hexColor.slice(5, 7), 16);

    // Interpolate toward black: color * factor + black * (1 - factor)
    const newR = Math.round(r * factor);
    const newG = Math.round(g * factor);
    const newB = Math.round(b * factor);

    return `rgb(${newR}, ${newG}, ${newB})`;
}

// Refresh the ALT LIM toolbar value in-place (master panel + any tear-offs).
// The button's getValue() reads altFilterLow/altFilterHigh but is only
// re-invoked on a full toolbar re-render — invoke it directly so QD
// commands and onDec middle-click clears flip the readout immediately.
// ── Range (TI 6110.100 3.1): the display's vertical extent in NM ──
// Set exactly: zoomSnap is lifted for the one call so a typed 120 reads 120, not the nearest 0.1
// zoom step. Two passes because the Mercator span is not quite linear in zoom.
let rangePrevNm = null;
function getRangeNm() {
    const b = map.getBounds();
    return (b.getNorth() - b.getSouth()) * 60;
}
function setRangeNm(nm, remember = true) {
    const want = EramTb.clampRange(nm);
    if (want == null) return;
    const before = Math.round(getRangeNm());
    if (want === before) return;
    if (remember) rangePrevNm = before;
    const snap = map.options.zoomSnap;
    map.options.zoomSnap = 0;
    try {
        for (let i = 0; i < 2; i++) {
            const z = EramTb.zoomForRange(map.getZoom(), getRangeNm(), want);
            map.setZoom(Math.max(map.getMinZoom(), Math.min(map.getMaxZoom(), z)), { animate: false });
        }
    } finally { map.options.zoomSnap = snap; }
    saveSettingsToLocalStorage();
}

// Set the Targets limits, the LDB limits or both ('tgt' | 'ldb' | 'both'); QD sets both.
function setAltLimits(which, lo, hi) {
    if (which !== 'ldb') {
        altFilterLow = lo; altFilterHigh = hi;
        const loEl = document.getElementById('inp-alt-low');
        const hiEl = document.getElementById('inp-alt-high');
        if (loEl) loEl.value = lo;
        if (hiEl) hiEl.value = hi;
    }
    if (which !== 'tgt') { ldbLimLow = lo; ldbLimHigh = hi; }
    invalidateAllMarkers();
    lastRenderTime = 0;
    saveSettingsToLocalStorage();
    refreshAltLimButtons();
}
function altLimDisplay() {
    return EramTb.altLimLabel({ lo: altFilterLow, hi: altFilterHigh }, { lo: ldbLimLow, hi: ldbLimHigh });
}
function refreshAltLimButtons() {
    const display = altLimDisplay();
    for (const btn of document.querySelectorAll('.tb-btn')) {
        const labelEl = btn.querySelector('.tb-label');
        if (!labelEl) continue;
        if ((labelEl.textContent || '').trim() === 'ALT LIM') {
            const valDiv = btn.querySelector('.tb-value');
            if (valDiv) valDiv.textContent = display;
        }
    }
}

function updateToolbarBrightness() {
    try {
        // Button brightness: 0-1, where 1=full color, 0=black
        const buttonFactor = tbState.bright.button / 100;

        // Backlight factor: 0.6-1.0 range (affects tearoff color for floating buttons)
        const backlightFactor = 0.6 + ((scopeBcklght / 100) * 0.5);

        // Combined factor for floating tearoff colors
        const combinedFactor = buttonFactor * backlightFactor;

        // Create or update dynamic CSS for button backgrounds
        let styleEl = document.getElementById('dynamic-button-brightness');
        if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = 'dynamic-button-brightness';
            document.head.appendChild(styleEl);
        }

        // Define original button colors
        const colors = {
            'tb-green': '#00CD00',
            'tb-blue': '#0000D4',
            'tb-tan': '#DCA09B',
            'tb-teal': '#00C7D1',
            'tb-dark': '#000000',
            'tb-toggle-gray': '#000000',
            'tb-nosim': '#000066',
            'tb-toggle-on': '#0000D4',
            'tb-menu-open': '#DCA09B',
        };

        // Generate CSS with interpolated colors
        let css = '';
        for (const [className, color] of Object.entries(colors)) {
            const interpolated = interpolateColor(color, buttonFactor);
            css += `.tb-btn.${className} { background: ${interpolated} !important; }\n`;
        }

        // Toggle gray ON state (light gray)
        css += `.tb-btn.tb-toggle-gray.tb-toggle-on { background: ${interpolateColor('#C7C7C7', buttonFactor)} !important; }\n`;

        // Default button color
        css += `.tb-btn { background: ${interpolateColor('#0000D4', buttonFactor)} !important; }\n`;

        // Tearoff strip color (interpolate toward black with backlight)
        const tearoffColor = interpolateColor('#FFFFA1', combinedFactor);
        css += `.tb-btn .tb-tear { background: ${tearoffColor} !important; }\n`;

        // Disabled tearoff strip color (interpolate gray toward black with backlight)
        const disabledTearoffColor = interpolateColor('#C7C7C7', combinedFactor);
        css += `.tb-btn .tb-tear.tb-tear-disabled { background: ${disabledTearoffColor} !important; }\n`;

        // Toolbar toggle button (#tb-tearoff-btn) — green button that shows/hides the toolbar
        const tearoffBtnColor = interpolateColor('#00CD00', buttonFactor);
        css += `#tb-tearoff-btn { background: ${tearoffBtnColor} !important; }\n`;
        css += `#tb-tearoff-btn:hover { background: ${tearoffBtnColor} !important; }\n`;

        // Toolbar toggle button gold strip (affected by backlight like button tearoff strips)
        const tearoffBtnGoldColor = interpolateColor('#FFFFA1', combinedFactor);
        css += `#tb-tearoff-btn .tb-gold-strip { background: ${tearoffBtnGoldColor} !important; }\n`;

        styleEl.textContent = css;
    } catch (e) {
        // tbState not yet initialized
    }
}

function updateFdbBrightness() {
    try {
        // FDB brightness: 0-1, where 1=#FFFF44 (bright yellow), 0=black
        // At 30% brightness, color is #606038 to avoid greenish mid-tones
        const brightness = tbState.bright.fdb;

        // Create or update dynamic CSS for FDB color
        let styleEl = document.getElementById('dynamic-fdb-brightness');
        if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = 'dynamic-fdb-brightness';
            document.head.appendChild(styleEl);
        }

        // Piecewise interpolation: black → #606038 (0-30) → #FFFF44 (30-100)
        let fdbColor;
        if (brightness <= 30) {
            // 0-30: interpolate from black to #606038
            const factor = brightness / 30;
            fdbColor = interpolateColor('#606038', factor);
        } else {
            // 30-100: interpolate from #606038 to #FFFF44
            const factor = (brightness - 30) / 70;
            const r0 = 96, g0 = 96, b0 = 56;  // #606038
            const r1 = 255, g1 = 255, b1 = 68;  // #FFFF44
            const r = Math.round(r0 + (r1 - r0) * factor);
            const g = Math.round(g0 + (g1 - g0) * factor);
            const b = Math.round(b0 + (b1 - b0) * factor);
            fdbColor = `rgb(${r}, ${g}, ${b})`;
        }

        // Update global TRACK_COLOR for canvas vector drawing
        TRACK_COLOR = fdbColor;
        // Force immediate canvas redraw
        lastRenderTime = 0;

        styleEl.textContent = `
            .ac-col0 { color: ${fdbColor} !important; }
            .fdb { color: ${fdbColor} !important; }
            .ac-po-pending, .ac-po-accepted { color: ${fdbColor} !important; }
            .fdb-leader line { stroke: ${fdbColor} !important; }
            .ac-sym-flat-track { border-color: ${fdbColor} !important; }
            .fdb.dwell { color: ${dwellColor()} !important; }
            .fdb.dwell .ac-col0 { color: ${dwellColor()} !important; }
            .fdb.dwell .ac-po-pending, .fdb.dwell .ac-po-accepted { color: ${dwellColor()} !important; }
            .fdb-leader.dwell line { stroke: ${dwellColor()} !important; }
            .ac-sym-flat-track.dwell { border-color: ${dwellColor()} !important; }
        `;
        updateLine4Brightness();
    } catch (e) {
        // tbState not yet initialized
    }
}

// The yellow data block ramp shared by FDB/LDB: black -> #606038 (0-30) -> #FFFF44 (30-100).
function dbYellow(brightness) {
    if (brightness <= 30) return interpolateColor('#606038', brightness / 30);
    const t = (brightness - 30) / 70;
    return `rgb(${Math.round(96 + 159 * t)}, ${Math.round(96 + 159 * t)}, ${Math.round(56 + 12 * t)})`;
}

// DWELL (Table 4-7): brightness of the dwell emphasis. 50 (the default) is full #FFFF44, as before.
function dwellColor() {
    try { return dbYellow(Math.min(100, 30 + (tbState.bright.dwell / 50) * 70)); } catch (e) { return '#FFFF44'; }
}

function updateDwellBrightness() {
    updateFdbBrightness();
    updateLdbBrightness();
    invalidateAllMarkers();
}

// LINE 4 (Table 4-7): FDB line 4 and the FDB VRI. 50 (the default) matches the FDB.
function updateLine4Brightness() {
    try {
        let styleEl = document.getElementById('dynamic-line4-brightness');
        if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = 'dynamic-line4-brightness';
            document.head.appendChild(styleEl);
        }
        const b = tbState.bright.line4b;
        styleEl.textContent = b === 50 ? '' : `
            .fdb .ac-line4, .fdb .ac-vri { color: ${dbYellow(Math.round(tbState.bright.fdb * b / 50))} !important; }
            .fdb.dwell .ac-line4, .fdb.dwell .ac-vri { color: ${dwellColor()} !important; }
        `;
    } catch (e) {
        // tbState not yet initialized
    }
}

function updateLdbBrightness() {
    try {
        // LDB brightness: same color interpolation as FDB but for limited data blocks
        const brightness = tbState.bright.ldb;

        // Create or update dynamic CSS for LDB color
        let styleEl = document.getElementById('dynamic-ldb-brightness');
        if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = 'dynamic-ldb-brightness';
            document.head.appendChild(styleEl);
        }

        // Piecewise interpolation: black → #606038 (0-30) → #FFFF44 (30-100)
        let ldbColor;
        if (brightness <= 30) {
            // 0-30: interpolate from black to #606038
            const factor = brightness / 30;
            ldbColor = interpolateColor('#606038', factor);
        } else {
            // 30-100: interpolate from #606038 to #FFFF44
            const factor = (brightness - 30) / 70;
            const r0 = 96, g0 = 96, b0 = 56;  // #606038
            const r1 = 255, g1 = 255, b1 = 68;  // #FFFF44
            const r = Math.round(r0 + (r1 - r0) * factor);
            const g = Math.round(g0 + (g1 - g0) * factor);
            const b = Math.round(b0 + (b1 - b0) * factor);
            ldbColor = `rgb(${r}, ${g}, ${b})`;
        }

        styleEl.textContent = `
            .ldb { color: ${ldbColor} !important; }
            .ldb.dwell { color: ${dwellColor()} !important; }
        `;
    } catch (e) {
        // tbState not yet initialized
    }
}

function updateOnFreqBrightness() {
    try {
        // ON-FREQ brightness: same color interpolation as FDB
        const brightness = tbState.bright.onFreq;

        // Create or update dynamic CSS for ON-FREQ color
        let styleEl = document.getElementById('dynamic-onfreq-brightness');
        if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = 'dynamic-onfreq-brightness';
            document.head.appendChild(styleEl);
        }

        // VCI is the "on frequency" indicator — it must be GREEN. Piecewise brightness ramp:
        // black → #307030 (0-30) → #44FF44 (30-100).
        let onFreqColor;
        if (brightness <= 30) {
            // 0-30: interpolate from black to #307030
            const factor = brightness / 30;
            onFreqColor = interpolateColor('#307030', factor);
        } else {
            // 30-100: interpolate from #307030 to #44FF44
            const factor = (brightness - 30) / 70;
            const r0 = 48, g0 = 112, b0 = 48;   // #307030
            const r1 = 68, g1 = 255, b1 = 68;   // #44FF44
            const r = Math.round(r0 + (r1 - r0) * factor);
            const g = Math.round(g0 + (g1 - g0) * factor);
            const b = Math.round(b0 + (b1 - b0) * factor);
            onFreqColor = `rgb(${r}, ${g}, ${b})`;
        }

        styleEl.textContent = `
            .on-freq { color: ${onFreqColor} !important; }
            .on-freq.dwell { color: #66FF66 !important; }
        `;
    } catch (e) {
        // tbState not yet initialized
    }
}

function updatePrTgtBrightness() {
    try {
        // PR TGT brightness: same color interpolation as FDB for paired target symbols
        const brightness = tbState.bright.prTgtr;

        // Create or update dynamic CSS for PR TGT color
        let styleEl = document.getElementById('dynamic-prtgt-brightness');
        if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = 'dynamic-prtgt-brightness';
            document.head.appendChild(styleEl);
        }

        // Piecewise interpolation: black → #606038 (0-30) → #FFFF44 (30-100)
        let prTgtColor;
        if (brightness <= 30) {
            // 0-30: interpolate from black to #606038
            const factor = brightness / 30;
            prTgtColor = interpolateColor('#606038', factor);
        } else {
            // 30-100: interpolate from #606038 to #FFFF44
            const factor = (brightness - 30) / 70;
            const r0 = 96, g0 = 96, b0 = 56;  // #606038
            const r1 = 255, g1 = 255, b1 = 68;  // #FFFF44
            const r = Math.round(r0 + (r1 - r0) * factor);
            const g = Math.round(g0 + (g1 - g0) * factor);
            const b = Math.round(b0 + (b1 - b0) * factor);
            prTgtColor = `rgb(${r}, ${g}, ${b})`;
        }

        styleEl.textContent = `
            div[style*="rotate(-45deg)"] { background: ${prTgtColor} !important; }
            div[style*="border-radius:50%"] { background: ${prTgtColor} !important; }
        `;
    } catch (e) {
        // tbState not yet initialized
    }
}

function updatePrHistBrightness() {
    try {
        // PR HIST brightness: same color interpolation as FDB for paired target history
        const brightness = tbState.bright.prHist;

        // Piecewise interpolation: black → #606038 (0-30) → #FFFF44 (30-100)
        let prHistColor;
        if (brightness <= 30) {
            // 0-30: interpolate from black to #606038
            const factor = brightness / 30;
            prHistColor = interpolateColor('#606038', factor);
        } else {
            // 30-100: interpolate from #606038 to #FFFF44
            const factor = (brightness - 30) / 70;
            const r0 = 96, g0 = 96, b0 = 56;  // #606038
            const r1 = 255, g1 = 255, b1 = 68;  // #FFFF44
            const r = Math.round(r0 + (r1 - r0) * factor);
            const g = Math.round(g0 + (g1 - g0) * factor);
            const b = Math.round(b0 + (b1 - b0) * factor);
            prHistColor = `rgb(${r}, ${g}, ${b})`;
        }

        // Update global PR_HIST_COLOR for canvas history drawing
        PR_HIST_COLOR = prHistColor;
        // Force immediate canvas redraw
        lastRenderTime = 0;
    } catch (e) {
        // tbState not yet initialized
    }
}

function updateUnpTgtBrightness() {
    try {
        // UNP TGT brightness: same color interpolation as FDB for unpaired target symbols
        const brightness = tbState.bright.unpTgt;

        // Create or update dynamic CSS for UNP TGT color
        let styleEl = document.getElementById('dynamic-unptgt-brightness');
        if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = 'dynamic-unptgt-brightness';
            document.head.appendChild(styleEl);
        }

        // Piecewise interpolation: black → #606038 (0-30) → #FFFF44 (30-100)
        let unpTgtColor;
        if (brightness <= 30) {
            // 0-30: interpolate from black to #606038
            const factor = brightness / 30;
            unpTgtColor = interpolateColor('#606038', factor);
        } else {
            // 30-100: interpolate from #606038 to #FFFF44
            const factor = (brightness - 30) / 70;
            const r0 = 96, g0 = 96, b0 = 56;  // #606038
            const r1 = 255, g1 = 255, b1 = 68;  // #FFFF44
            const r = Math.round(r0 + (r1 - r0) * factor);
            const g = Math.round(g0 + (g1 - g0) * factor);
            const b = Math.round(b0 + (b1 - b0) * factor);
            unpTgtColor = `rgb(${r}, ${g}, ${b})`;
        }

        styleEl.textContent = `
            div[style*="rotate(45deg)"] { background: ${unpTgtColor} !important; }
        `;
    } catch (e) {
        // tbState not yet initialized
    }
}

function updateUnpHistBrightness() {
    try {
        // UNP HIST brightness: same color interpolation as FDB for unpaired target history
        const brightness = tbState.bright.unpHist;

        // Piecewise interpolation: black → #606038 (0-30) → #FFFF44 (30-100)
        let unpHistColor;
        if (brightness <= 30) {
            // 0-30: interpolate from black to #606038
            const factor = brightness / 30;
            unpHistColor = interpolateColor('#606038', factor);
        } else {
            // 30-100: interpolate from #606038 to #FFFF44
            const factor = (brightness - 30) / 70;
            const r0 = 96, g0 = 96, b0 = 56;  // #606038
            const r1 = 255, g1 = 255, b1 = 68;  // #FFFF44
            const r = Math.round(r0 + (r1 - r0) * factor);
            const g = Math.round(g0 + (g1 - g0) * factor);
            const b = Math.round(b0 + (b1 - b0) * factor);
            unpHistColor = `rgb(${r}, ${g}, ${b})`;
        }

        // Update global UNP_HIST_COLOR for canvas history drawing
        UNP_HIST_COLOR = unpHistColor;
        // Force immediate canvas redraw
        lastRenderTime = 0;
    } catch (e) {
        // tbState not yet initialized
    }
}

function updateFontSize() {
    CHAR_W = charW(fontSize);
    LINE_H = rowH(fontSize);
    // Update data block and symbol CSS dynamically
    let styleEl = document.getElementById('dynamic-fontsize');
    if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = 'dynamic-fontsize';
        document.head.appendChild(styleEl);
    }
    styleEl.textContent = `
        .ac-db {
            font-size: ${fontSize}px !important;
            line-height: ${LINE_H}px !important;
            --ac-col0: ${col0Css(fontSize)};
        }
        ${fontFace === 'eram' ? `.ac-rdb { line-height: ${rowH(rdbFontSize || 10)}px; }` : ''}
        ${rdbFontSize ? `.ac-rdb { font-size: ${rdbFontSize}px !important; }` : ''}
        ${ldbFontSize ? `.ac-db.ldb { font-size: ${ldbFontSize}px !important; line-height: ${ldbLineH()}px !important; --ac-col0: ${col0Css(ldbFontSize)}; }` : ''}
        ${line4FontOff ? `.ac-db .ac-line4 { font-size: ${Math.max(6, fontSize + line4FontOff)}px; }` : ''}
        .tb-btn .tb-label { font-size: ${toolbarFontPx}px; line-height: ${toolbarFontPx + 1}px; }
        .tb-btn .tb-value { font-size: ${toolbarFontPx - 1}px; line-height: ${toolbarFontPx}px; }
    `;
}

setInterval(() => {
    rebuildFacilityDropdown();
    rebuildSectorCheckboxes();
    document.getElementById('stat-flights').textContent = flights.size;
    document.getElementById('stat-rate').textContent = msgRate;
    // Debug metrics: flight plan coverage
    let nRoute = 0, nCallsign = 0, nType = 0, nAlt = 0, nPos = 0;
    for (const [, f] of flights) {
        if (f.route) nRoute++;
        if (f.callsign) nCallsign++;
        if (f.aircraftType) nType++;
        if (f.assignedAltitude) nAlt++;
        if (f.latitude != null && f.longitude != null) nPos++;
    }
    const t = flights.size || 1;
    document.getElementById('stat-fp').textContent =
        `FP: ${nRoute}/${t} rte ${nCallsign}/${t} cs ${nType}/${t} typ ${nAlt}/${t} alt ${nPos}/${t} pos`;
}, 5000);

// ════════════════════════════════════════════════════════════════════════════
// Click target priority: symbols win over overlapping data blocks
// ════════════════════════════════════════════════════════════════════════════
// When a click lands on a data block that overlaps another target's position symbol,
// redirect the click to the underlying target. Returns the target gufi, or null.
function findTargetUnderClick(e, currentGufi) {
    const m = markers.get(currentGufi);
    if (!m) return null;
    const mapRect = map.getContainer().getBoundingClientRect();
    const cx = e.clientX - mapRect.left;
    const cy = e.clientY - mapRect.top;
    // If click is near our own symbol center, no redirect needed
    const myPt = map.latLngToContainerPoint(m.getLatLng());
    if (Math.hypot(cx - myPt.x, cy - myPt.y) <= 10) return null;
    // Check if another target's symbol is at the click point
    for (const [gufi, om] of markers) {
        if (gufi === currentGufi || !om._icon) continue;
        const pt = map.latLngToContainerPoint(om.getLatLng());
        if (Math.abs(cx - pt.x) <= 10 && Math.abs(cy - pt.y) <= 10) return gufi;
    }
    return null;
}

// ════════════════════════════════════════════════════════════════════════════
// Flight detail panel
// ════════════════════════════════════════════════════════════════════════════
function toggleTrackSelect(gufi) {
    const f = flights.get(gufi);
    if (!f) return;
    const cls = classifyTrack(f);

    // Own/handoff/emergency tracks: default FDB, clicking does NOT toggle to LDB
    if (cls === 'own' || cls === 'ho' || cls === 'emrg') {
        mca.feedback = [
            { type: 'err', text: 'USER ACTION NOT ALLOWED ON A\nCONTROLLED FLIGHT' },
            { type: 'info', text: `FORCED DATA BLK ${f.callsign || '???'}` }
        ];
        mcaRender();
        showFlightDetail(gufi);
        return;
    }

    // Point-out active or was active: cannot toggle to LDB — use QP command (CRC spec:
    // "even if the point out has been accepted and cleared")
    if (getPointoutIndicator(f) || pointoutBlocked.has(gufi)) {
        mca.feedback = [
            { type: 'err', text: 'POINT OUT ACTIVE \u2014 USE QP' },
            { type: 'info', text: `${f.callsign}/${getCid(f) || '???'}` }
        ];
        mcaRender();
        showFlightDetail(gufi);
        return;
    }

    // Other tracks: toggle LDB ↔ FDB (use QX to explicitly drop/hide)
    if (manuallyHidden.has(gufi)) {
        // Currently hidden (via QX) → restore to FDB
        manuallyHidden.delete(gufi);
        fdbOverrides.set(gufi, true);
    } else {
        const currentlyFdb = shouldShowFdb(gufi, cls);
        if (currentlyFdb) {
            // FDB → LDB: also clear dwell emphasis
            fdbOverrides.delete(gufi);
            wasOwnOrHo.delete(gufi);
            dwellLocked.delete(gufi);
            const mel = markers.get(gufi)?.getElement();
            if (mel) removeDwell(mel, gufi);
        } else {
            // LDB → FDB
            fdbOverrides.set(gufi, true);
        }
    }

    // Force immediate canvas redraw so velocity vector updates instantly
    lastRenderTime = 0;
    // Immediately rebuild the marker so the change is instant (don't wait for render cycle)
    const m = markers.get(gufi);
    if (m) {
        const el = m.getElement();
        if (el) {
            if (el.style.display === 'none') el.style.display = '';
            const newHash = flightHash(f, cls);
            el.innerHTML = buildMarkerHtml(f, cls);
            el._lastHash = newHash;
            if (dwellLocked.has(gufi) || el._isHovering) applyDwell(el, gufi);
        }
    }

    showFlightDetail(gufi);
}

function showFlightDetail(gufi) {
    selectedGufi = gufi;
    const f = flights.get(gufi);
    if (!f) return;

    document.getElementById('fd-title').textContent =
        `${f.callsign || '???'}  ${f.aircraftType || ''}`;

    const cls = classifyTrack(f);
    const heading = (f.trackVelocityX != null && f.trackVelocityY != null)
        ? `${Math.round((Math.atan2(f.trackVelocityX, f.trackVelocityY) * 180 / Math.PI + 360) % 360)}\u00b0` : '';
    const tvSpd = (f.trackVelocityX != null && f.trackVelocityY != null)
        ? `${Math.round(Math.sqrt(f.trackVelocityX ** 2 + f.trackVelocityY ** 2))} kt` : '';

    const rows = [
        ['ODP', `${f.origin || ''}\u2192${f.destination || ''}`],
        ['Track', cls === 'own' ? 'OWN' : cls === 'ho' ? 'HANDOFF' : cls === 'emrg' ? 'EMERGENCY' : 'OTHER'],
        ['Facility', `${f.controllingFacility || f.reportingFacility || ''}`],
        ['Sector', f.controllingSector || ''],
        ['Squawk', f.assignedSquawk && f.squawk !== f.assignedSquawk
            ? `${f.squawk || 'NONE'} (asgn ${f.assignedSquawk})` : f.squawk],
        ['Assigned', f.blockFloor != null && f.blockCeiling != null
            ? `FL${Math.round(f.blockFloor / 100)}B${Math.round(f.blockCeiling / 100)}`
            : f.assignedVfr
                ? (f.assignedAltitude != null ? `VFR/FL${Math.round(f.assignedAltitude / 100)}` : 'VFR')
                : f.assignedAltitude != null ? `FL${Math.round(f.assignedAltitude / 100)}` : ''],
        ['Reported', f.reportedAltitude != null ? `FL${Math.round(f.reportedAltitude / 100)}` : ''],
        ['Interim', f.interimAltitude != null ? `FL${Math.round(f.interimAltitude / 100)}` : ''],
        ['GS', f.groundSpeed != null ? `${Math.round(f.groundSpeed)} kt` : ''],
        ['Heading', heading],
        ['T/V Speed', tvSpd],
        ['Route', fRoute(f)],
        ['Rules', f.flightRules || ''],
        ['STAR', f.star || ''],
        ['Coord Fix', f.coordinationFix || ''],
        ['Coord Time', f.coordinationTime || ''],
        ['ETD', f.actualDepartureTime || ''],
        ['ETA', f.eta || ''],
        ['Handoff', f.handoffEvent ? `${f.handoffEvent} ${f.handoffReceiving || ''} \u2190 ${f.handoffTransferring || ''}` : ''],
        ['HO Debug', (() => {
            const parts = [];
            const hoEvt = hoEventType(f.handoffEvent);
            if (hoEvt) parts.push(`active=${hoEvt}`);
            if (f.handoffReceiving) parts.push(`recv=${f.handoffReceiving}`);
            if (f.handoffTransferring) parts.push(`xfer=${f.handoffTransferring}`);
            if (f.handoffAccepting) parts.push(`accept=${f.handoffAccepting}`);
            const comp = hoCompletedInfo.get(f.gufi);
            if (comp) {
                const secsAgo = Math.round((performance.now() - comp.time) / 1000);
                parts.push(`completed=${secsAgo}s ago recv=${comp.receiving}`);
            }
            return parts.join(' | ');
        })()],
        ['CID', getCid(f) || (myFacility ? '' : f.computerId)],
        ['Operator', f.operator],
        ['A/C Type', f.aircraftType || ''],
        ['Reg', f.registration || ''],
        ['Wake', f.wakeCategory],
        ['Equip', f.equipmentQualifier || ''],
        ['Datalink', f.dataLinkCode],
        ['Remarks', String(f.remarks || '').replace(/\|/g, ' ').trim()],
        ['Last msg', f.lastMsgSource],
        ['Last seen', f.lastSeen],
    ];

    let html = '';
    for (const [label, val] of rows) {
        if (!val) continue;
        html += `<div class="fd-row"><span class="fd-label">${label}</span><span class="fd-val">${esc(String(val))}</span></div>`;
    }
    document.getElementById('fd-body').innerHTML = html;
    document.getElementById('flight-detail-section').style.display = 'block';
}

function closeFd() {
    selectedGufi = null;
    document.getElementById('flight-detail-section').style.display = 'none';
}

// ── Route line display ──
// ── QU route display system ──────────────────────────────────────────────
// Great-circle distance in nautical miles between two lat/lon points
// Great-circle math is shared with the EDST (shared/geo.js).
function gcDistNm(lat1, lon1, lat2, lon2) { return SwimGeo.distNm(lat1, lon1, lat2, lon2); }

// Initial true bearing (degrees 0-360) from point 1 to point 2
function gcBearing(lat1, lon1, lat2, lon2) { return SwimGeo.bearing(lat1, lon1, lat2, lon2); }

// Magnetic declination for CONUS (2025 epoch, bilinear interpolation)
// Returns degrees (positive = east, negative = west)
const _magVarGrid = {
    lats: [25, 30, 35, 40, 45, 50],
    lons: [-125, -115, -105, -95, -85, -75, -65],
    // Rows = lat (25→50), cols = lon (-125→-65)
    data: [
        [11, 9, 5, 1, -4, -8, -13],
        [12, 10, 6, 1, -5, -10, -15],
        [13, 11, 7, 2, -5, -11, -16],
        [14, 12, 8, 3, -6, -12, -17],
        [15, 14, 9, 3, -7, -14, -18],
        [17, 16, 11, 4, -8, -16, -20],
    ]
};
function magDeclination(lat, lon) {
    const g = _magVarGrid;
    // Clamp to grid bounds
    const clat = Math.max(g.lats[0], Math.min(g.lats[g.lats.length - 1], lat));
    const clon = Math.max(g.lons[0], Math.min(g.lons[g.lons.length - 1], lon));
    // Find grid cell
    let li = 0, lj = 0;
    for (let i = 0; i < g.lats.length - 1; i++) { if (clat >= g.lats[i]) li = i; }
    for (let j = 0; j < g.lons.length - 1; j++) { if (clon >= g.lons[j]) lj = j; }
    // Bilinear interpolation
    const tLat = (clat - g.lats[li]) / (g.lats[li + 1] - g.lats[li]);
    const tLon = (clon - g.lons[lj]) / (g.lons[lj + 1] - g.lons[lj]);
    const v00 = g.data[li][lj], v10 = g.data[li + 1][lj];
    const v01 = g.data[li][lj + 1], v11 = g.data[li + 1][lj + 1];
    return v00 * (1 - tLat) * (1 - tLon) + v10 * tLat * (1 - tLon) +
           v01 * (1 - tLat) * tLon + v11 * tLat * tLon;
}

// Resolve a location string to { lat, lon, gs, isTrack, name }
// Accepts: FLID (callsign/CID), DDMMN/DDDMMW lat/lon, or fix/navaid/airport
async function resolveLocation(loc) {
    // Try as DDMMN/DDDMMW lat/lon first
    const llMatch = loc.match(/^(\d{2,4})([NS])\/(\d{3,5})([EW])$/i);
    if (llMatch) {
        const rawLat = llMatch[1], latDir = llMatch[2].toUpperCase();
        const rawLon = llMatch[3], lonDir = llMatch[4].toUpperCase();
        let lat, lon;
        if (rawLat.length <= 2) lat = parseInt(rawLat);
        else { lat = parseInt(rawLat.substring(0, rawLat.length - 2)) + parseInt(rawLat.substring(rawLat.length - 2)) / 60; }
        if (rawLon.length <= 3) lon = parseInt(rawLon);
        else { lon = parseInt(rawLon.substring(0, rawLon.length - 2)) + parseInt(rawLon.substring(rawLon.length - 2)) / 60; }
        if (latDir === 'S') lat = -lat;
        if (lonDir === 'W') lon = -lon;
        return { lat, lon, gs: null, isTrack: false, name: loc };
    }
    // Try as track (callsign/CID)
    const f = findFlight(loc);
    if (f && f.latitude != null && f.longitude != null) {
        return { lat: f.latitude, lon: f.longitude, gs: f.groundSpeed, isTrack: true, name: f.callsign || loc };
    }
    // Try as fix/navaid/airport via NASR
    try {
        const resp = await fetch(`/api/nasr/find/${encodeURIComponent(loc)}`);
        if (resp.ok) {
            const data = await resp.json();
            return { lat: data.lat, lon: data.lon, gs: null, isTrack: false, name: data.ident };
        }
    } catch {}
    return null;
}

// Circle Location Text Box (TI 6110.100 5.5): a fix name, a fix-radial-distance (BOS090010,
// magnetic radial) or a latitude/longitude. Returns the point, null when the fix is not known
// (NOT FOUND), or false when the entry is not one of those forms (INVALID).
async function resolveCircleLocation(text) {
    const t = String(text || '').trim().toUpperCase();
    const frd = t.match(/^([A-Z][A-Z0-9]{1,4})(\d{3})(\d{3})$/);
    if (frd) {
        const fix = await resolveLocation(frd[1]);
        if (!fix || fix.isTrack) return null;
        const trueBrg = (parseInt(frd[2], 10) + magDeclination(fix.lat, fix.lon) + 360) % 360;
        const d = parseInt(frd[3], 10) / 3440.065, b = trueBrg * Math.PI / 180;
        const la1 = fix.lat * Math.PI / 180, lo1 = fix.lon * Math.PI / 180;
        const la2 = Math.asin(Math.sin(la1) * Math.cos(d) + Math.cos(la1) * Math.sin(d) * Math.cos(b));
        const lo2 = lo1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la1), Math.cos(d) - Math.sin(la1) * Math.sin(la2));
        return { lat: la2 * 180 / Math.PI, lon: lo2 * 180 / Math.PI };
    }
    if (!/^[A-Z][A-Z0-9]{1,4}$/.test(t) && !/^\d{2,4}[NS]\/\d{3,5}[EW]$/.test(t)) return false;
    const loc = await resolveLocation(t);
    return loc && !loc.isTrack ? { lat: loc.lat, lon: loc.lon } : null;
}

// Format bearing/distance/time for RA display
function formatRangeResult(dist, bearing, useMag, fromLat, fromLon, speed, name1, name2) {
    let brg = bearing;
    let brgLabel = 'T';
    if (useMag) {
        brg = (bearing - magDeclination(fromLat, fromLon) + 360) % 360;
        brgLabel = 'M';
    }
    let text = `${name1} - ${name2}\n`;
    text += `${String(Math.round(brg)).padStart(3, '0')}${brgLabel}  ${dist.toFixed(1)} NM`;
    if (speed != null && speed > 0) {
        const hours = dist / speed;
        const min = Math.round(hours * 60);
        text += `  GS${Math.round(speed)}  ${min < 60 ? min + ' MIN' : Math.floor(hours) + ':' + String(min % 60).padStart(2, '0')}`;
    }
    return text;
}

// Find closest segment on route to aircraft position, return { index, frac }
// index = segment start index, frac = 0-1 fraction along that segment
function findRouteProgress(waypoints, lat, lon, vx, vy) {
    // vx/vy = trackVelocityX/Y (knots, X=east, Y=north) — used for direction tiebreaking
    let bestDist = Infinity, bestIdx = 0, bestFrac = 0;
    const hasVel = vx != null && vy != null && (vx !== 0 || vy !== 0);

    const cosLat = Math.cos(lat * Math.PI / 180);  // longitude scaling at aircraft latitude
    for (let i = 0; i < waypoints.length - 1; i++) {
        const [aLat, aLon] = waypoints[i];
        const [bLat, bLon] = waypoints[i + 1];
        // Project point onto segment (equirectangular — scale lon by cos(lat))
        const dx = (bLon - aLon) * cosLat, dy = bLat - aLat;
        const lenSq = dx * dx + dy * dy;
        let t = lenSq > 0 ? (((lon - aLon) * cosLat) * dx + (lat - aLat) * dy) / lenSq : 0;
        t = Math.max(0, Math.min(1, t));
        const pLat = aLat + t * (bLat - aLat), pLon = aLon + t * (bLon - aLon);
        let d = gcDistNm(lat, lon, pLat, pLon);
        // Direction penalty: if aircraft velocity opposes this segment direction, add penalty
        // dx/dy are already equirectangular-scaled (lon*cosLat, lat) — same space as vx(east)/vy(north)
        if (hasVel && lenSq > 0) {
            const segLen = Math.sqrt(lenSq);
            const dot = (dx * vx + dy * vy) / (segLen * Math.sqrt(vx * vx + vy * vy));
            if (dot < 0) d += 50;  // 50nm penalty for backwards-facing segments
        }
        if (d < bestDist) { bestDist = d; bestIdx = i; bestFrac = t; }
    }
    // Also check if aircraft is closest to a waypoint directly (within forward direction)
    for (let i = 0; i < waypoints.length; i++) {
        let d = gcDistNm(lat, lon, waypoints[i][0], waypoints[i][1]);
        // For waypoint-only check, penalize waypoints that are behind the aircraft
        if (hasVel && i < waypoints.length - 1) {
            const toBearing = Math.atan2(waypoints[i][1] - lon, waypoints[i][0] - lat);
            const velBearing = Math.atan2(vx, vy);
            const angleDiff = Math.abs(((toBearing - velBearing + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
            if (angleDiff > Math.PI / 2) d += 50;  // behind the aircraft
        }
        if (d < bestDist) { bestDist = d; bestIdx = Math.max(0, i - 1); bestFrac = i === 0 ? 0 : 1; }
    }
    return { index: bestIdx, frac: bestFrac };
}

// Trim route from aircraft position forward by maxNm nautical miles
// Returns { latlngs, reachedDest } — latlngs is array of [lat,lon], reachedDest is bool
function trimRouteForward(waypoints, startIdx, startFrac, maxNm) {
    if (waypoints.length < 2) return { latlngs: [], reachedDest: false };
    const result = [];
    // Interpolated start point
    const [aLat, aLon] = waypoints[startIdx];
    const [bLat, bLon] = waypoints[Math.min(startIdx + 1, waypoints.length - 1)];
    const sLat = aLat + startFrac * (bLat - aLat);
    const sLon = aLon + startFrac * (bLon - aLon);
    result.push([sLat, sLon]);

    if (maxNm === null) {
        // Full route — add all remaining waypoints
        for (let i = startIdx + 1; i < waypoints.length; i++) {
            result.push(waypoints[i]);
        }
        return { latlngs: result, reachedDest: true };
    }

    let remaining = maxNm;
    // Distance from start point to end of current segment
    const segRemain = gcDistNm(sLat, sLon, bLat, bLon);
    if (segRemain >= remaining) {
        // Trim within this segment
        const f = remaining / Math.max(segRemain, 0.001);
        result.push([sLat + f * (bLat - sLat), sLon + f * (bLon - sLon)]);
        return { latlngs: result, reachedDest: false };
    }
    remaining -= segRemain;
    result.push([bLat, bLon]);

    for (let i = startIdx + 2; i < waypoints.length; i++) {
        const segDist = gcDistNm(waypoints[i - 1][0], waypoints[i - 1][1],
            waypoints[i][0], waypoints[i][1]);
        if (segDist >= remaining) {
            const f = remaining / Math.max(segDist, 0.001);
            const pLat = waypoints[i - 1][0] + f * (waypoints[i][0] - waypoints[i - 1][0]);
            const pLon = waypoints[i - 1][1] + f * (waypoints[i][1] - waypoints[i - 1][1]);
            result.push([pLat, pLon]);
            return { latlngs: result, reachedDest: false };
        }
        remaining -= segDist;
        result.push(waypoints[i]);
    }
    return { latlngs: result, reachedDest: true };
}

// Remove a single route display by gufi
function removeRoute(gufi) {
    const r = activeRoutes.get(gufi);
    if (!r) return;
    if (r.polyline) map.removeLayer(r.polyline);
    if (r.destMarker) map.removeLayer(r.destMarker);
    activeRoutes.delete(gufi);
}

// Clear all route displays
function clearAllRoutes() {
    for (const [gufi] of activeRoutes) removeRoute(gufi);
}

// Show route line for a flight — called by QU command and dwell/detail
// minutes: number of minutes to show, null = full route, 0 = max
// persistent: if true, no 30s auto-remove (used by dwell lock / flight detail)
async function showRouteForFlight(gufi, minutes = null, persistent = false) {
    const f = flights.get(gufi);
    if (!f || !f.route) return 'NO ROUTE';

    // Fetch full route waypoints from server
    let waypoints;
    try {
        const resp = await fetch(`/api/route/${encodeURIComponent(gufi)}`);
        if (!resp.ok) return 'ROUTE RESOLVE FAILED';
        const data = await resp.json();
        waypoints = data.waypoints;
        if (!waypoints || waypoints.length < 2) return 'ROUTE NOT RESOLVED';
    } catch (e) { return 'ROUTE FETCH ERROR'; }

    // Remove existing route for this flight
    removeRoute(gufi);

    // Calculate route from aircraft's current position
    let latlngs, reachedDest;
    if (f.latitude != null && f.longitude != null && minutes !== null) {
        // Use filed speed (requestedSpeed / nasAirspeed), fall back to groundSpeed
        const speed = f.requestedSpeed || f.groundSpeed || 250;
        const mins = minutes === 0 ? 9999 : (minutes || 20);  // 0 = /M (max), default 20
        const maxNm = speed * mins / 60;
        const prog = findRouteProgress(waypoints, f.latitude, f.longitude,
            f.trackVelocityX, f.trackVelocityY);
        ({ latlngs, reachedDest } = trimRouteForward(waypoints, prog.index, prog.frac, maxNm));
        // Always start the route line from the aircraft's actual position
        if (latlngs.length > 0) {
            latlngs[0] = [f.latitude, f.longitude];
        }
    } else {
        // No position or full route requested — show entire route
        latlngs = waypoints;
        reachedDest = true;
    }

    if (latlngs.length < 2) return 'ROUTE TOO SHORT';

    const polyline = L.polyline(latlngs, {
        pane: 'routes',
        color: '#cccc44',
        weight: 2,
        opacity: 0.8,
        interactive: false
    }).addTo(map);

    // Endpoint marker: X at destination, or small solid square at truncated endpoint
    let destMarker = null;
    if (latlngs.length >= 2) {
        const last = latlngs[latlngs.length - 1];
        if (reachedDest) {
            destMarker = L.marker(last, {
                pane: 'routes',
                interactive: false,
                icon: L.divIcon({
                    className: '',
                    html: `<div style="color:#cccc44;font-family:ERAM,Consolas,monospace;font-size:${fontSize}px;text-decoration:underline;width:${fontSize}px;height:${fontSize}px;line-height:${fontSize}px;text-align:center;">X</div>`,
                    iconSize: [fontSize, fontSize],
                    iconAnchor: [fontSize / 2, fontSize / 2]
                })
            }).addTo(map);
        } else {
            const sz = Math.max(4, Math.round(fontSize * 0.4));
            destMarker = L.marker(last, {
                pane: 'routes',
                interactive: false,
                icon: L.divIcon({
                    className: '',
                    html: `<div style="width:${sz}px;height:${sz}px;background:#cccc44;"></div>`,
                    iconSize: [sz, sz],
                    iconAnchor: [sz / 2, sz / 2]
                })
            }).addTo(map);
        }
    }

    activeRoutes.set(gufi, {
        polyline,
        destMarker,
        time: persistent ? null : performance.now(),
        minutes,
        waypoints  // cached for dynamic updates
    });

    return null;  // success
}

// Update active QU routes to follow aircraft position
function updateActiveRoutes() {
    for (const [gufi, r] of activeRoutes) {
        if (!r.waypoints || r.minutes === null) continue; // full route, no trimming
        const f = flights.get(gufi);
        if (!f || f.latitude == null || f.longitude == null) continue;

        const speed = f.requestedSpeed || f.groundSpeed || 250;
        const mins = r.minutes === 0 ? 9999 : (r.minutes || 20);
        const maxNm = speed * mins / 60;
        const prog = findRouteProgress(r.waypoints, f.latitude, f.longitude,
            f.trackVelocityX, f.trackVelocityY);
        const { latlngs } = trimRouteForward(r.waypoints, prog.index, prog.frac, maxNm);
        if (latlngs.length > 0) latlngs[0] = [f.latitude, f.longitude];
        if (latlngs.length < 2) continue;

        r.polyline.setLatLngs(latlngs);
        // Update endpoint marker position
        if (r.destMarker) {
            r.destMarker.setLatLng(latlngs[latlngs.length - 1]);
        }
    }
}

// Auto-remove expired QU route displays (30s timeout)
setInterval(() => {
    const now = performance.now();
    for (const [gufi, r] of activeRoutes) {
        if (r.time !== null && now - r.time >= 30000) {
            removeRoute(gufi);
        }
    }
}, 1000);

setInterval(() => { if (selectedGufi) showFlightDetail(selectedGufi); }, 5000);

// ════════════════════════════════════════════════════════════════════════════
// Scope options written by the /eram config page (SCOPE OPTIONS). The settings sidebar is
// gone; its controls stay hidden and hold the state, so a change made on the config page in
// another window is applied here by setting the hidden control and firing its own handler.
// ════════════════════════════════════════════════════════════════════════════
const SCOPE_OPTION_CONTROLS = [
    // [settings key, control id, kind, invert]
    ['facilityOnly', 'chk-facility-only', 'check'],
    ['autoVci', 'chk-auto-vci', 'check'],
    ['autoOffset', 'chk-auto-offset', 'check'],
    ['scrollZoom', 'chk-scroll-zoom', 'check'],
    ['mcaKb', 'chk-mca-kb', 'check'],
    ['numinv', 'numpad-inverted', 'check', true],
    ['showMapBg', 'chk-mapbg', 'check'],
    ['mcaVisible', 'chk-mca', 'check'],
    ['raVisible', 'chk-ra', 'check'],
    ['timeVisible', 'chk-time', 'check'],
    ['fontFace2', 'sel-fontface', 'select'],
    ['boundaryStyle', 'sel-boundary-style', 'select'],
];
function applyScopeOptions(settings) {
    for (const [key, id, kind, invert] of SCOPE_OPTION_CONTROLS) {
        if (settings[key] === undefined) continue;
        const el = document.getElementById(id);
        if (!el) continue;
        if (kind === 'check') {
            const want = invert ? !settings[key] : !!settings[key];
            if (el.checked !== want) { el.checked = want; el.dispatchEvent(new Event('change')); }
        } else if (el.value !== String(settings[key])) {
            el.value = String(settings[key]);
            el.dispatchEvent(new Event('change'));
        }
    }
    const nb = settings.nasrBrightness || {};
    for (const [k, id] of [['centerlines', 'rng-centerlines'], ['proc', 'rng-proc']]) {
        const el = document.getElementById(id);
        if (el && nb[k] !== undefined && parseInt(el.value) !== nb[k]) {
            el.value = nb[k];
            el.dispatchEvent(new Event('input'));
        }
    }
}
window.addEventListener('storage', (e) => {
    if (e.key === 'eram-settings' && e.newValue) {
        try { applyScopeOptions(JSON.parse(e.newValue)); } catch (err) { console.warn('[ERAM] scope options:', err); }
    } else if (e.key === 'eram.bndSource' && e.newValue) {
        setBoundarySource(e.newValue);
    } else if (e.key === 'eram.bndAltFollow' && e.newValue) {
        const cb = document.getElementById('chk-bnd-altfollow');
        const want = e.newValue === '1';
        if (cb && cb.checked !== want) { cb.checked = want; cb.dispatchEvent(new Event('change')); }
    }
});

// ════════════════════════════════════════════════════════════════════════════
// URL-based settings persistence
// ════════════════════════════════════════════════════════════════════════════
function loadSettingsFromLocalStorage() {
    try {
        const saved = localStorage.getItem('eram-settings');
        if (!saved) {
            // No saved settings, but still need to apply rendering with defaults
            updateScopeBackground();
            return;
        }

        const settings = JSON.parse(saved);

        // Check if settings version is outdated — if so, reset to defaults
        if (!settings.settingsVersion || settings.settingsVersion < SETTINGS_VERSION) {
            // Settings are from an older version — discard and use defaults
            localStorage.removeItem('eram-settings');
            updateScopeBackground();
            return;
        }

        myFacility = settings.facility || '';
        mySectors = new Set(settings.sectors || []);
        if (settings.showFdb !== undefined) showFdb = settings.showFdb;
        if (settings.showHistory !== undefined) showHistory = settings.showHistory;
        if (settings.MAX_HISTORY !== undefined) MAX_HISTORY = settings.MAX_HISTORY;
        if (settings.vectorMinutes !== undefined) vectorMinutes = settings.vectorMinutes;
        if (settings.boundaryBrightness) Object.assign(boundaryBrightness, settings.boundaryBrightness);
        if (settings.boundaryStyle !== undefined) boundaryStyle = settings.boundaryStyle;
        if (settings.line4Mode) line4Mode = settings.line4Mode;
        if (settings.showMapBg !== undefined) showMapBg = settings.showMapBg;
        if (settings.fontSize !== undefined) fontSize = settings.fontSize;
        // fontFace2: the old fontFace 'edst' meant DejaVu, before the vEDST faces; it is not carried over.
        if (FONT_FACES.includes(settings.fontFace2)) { fontFace = settings.fontFace2; applyFontFace(); }
        else if (settings.fontFace === 'pixel') { fontFace = 'pixel'; applyFontFace(); }
        if (settings.altFilterLow !== undefined) altFilterLow = settings.altFilterLow;
        if (settings.altFilterHigh !== undefined) altFilterHigh = settings.altFilterHigh;
        if (settings.ldbBrightness !== undefined) ldbBrightness = settings.ldbBrightness;
        if (settings.facilityOnly !== undefined) facilityOnly = settings.facilityOnly;
        if (settings.autoVci !== undefined) autoVci = settings.autoVci;
        if (settings.autoOffset !== undefined) autoOffset = settings.autoOffset;
        if (settings.mcaKb !== undefined) document.getElementById('chk-mca-kb').checked = settings.mcaKb;
        if (settings.scrollZoom !== undefined) document.getElementById('chk-scroll-zoom').checked = settings.scrollZoom;
        // MCA / RA / Time visibility: apply both the checkbox and the element's display
        // (these were saved but never restored, so unchecking them didn't persist).
        for (const [key, chkId, elId] of [
            ['mcaVisible', 'chk-mca', 'mca'],
            ['raVisible', 'chk-ra', 'ra'],
            ['timeVisible', 'chk-time', 'time-view'],
        ]) {
            if (settings[key] !== undefined) {
                const chk = document.getElementById(chkId);
                const el = document.getElementById(elId);
                if (chk) chk.checked = settings[key];
                if (el) el.style.display = settings[key] ? 'block' : 'none';
            }
        }
        if (settings.numinv !== undefined) document.getElementById('numpad-inverted').checked = !settings.numinv;
        if (settings.nasrBrightness) Object.assign(nasrBrightness, settings.nasrBrightness);
        if (settings.nexradLevel !== undefined) nexradLevel = settings.nexradLevel;
        if (settings.nexradBrightness !== undefined) nexradBrightness = settings.nexradBrightness;
        if (settings.scopeBckgrd !== undefined) scopeBckgrd = settings.scopeBckgrd;
        if (settings.scopeBcklght !== undefined) scopeBcklght = settings.scopeBcklght;
        if (settings.tbVisible !== undefined) window._tbVisible = settings.tbVisible;
        if (settings.tbBottom !== undefined) setToolbarBottom(settings.tbBottom);
        // DB-fields toggles
        if (settings.showPortalFence !== undefined) showPortalFence = settings.showPortalFence;
        if (Number.isInteger(settings.fdbLdrDefault) && settings.fdbLdrDefault >= 0 && settings.fdbLdrDefault <= 3) fdbLdrDefault = settings.fdbLdrDefault;
        if (settings.nonRvsmShow !== undefined) nonRvsmShow = !!settings.nonRvsmShow;
        if (settings.nonAdsbShow !== undefined) nonAdsbShow = !!settings.nonAdsbShow;
        if (settings.rfAllLdbs !== undefined) rfAllLdbs = !!settings.rfAllLdbs;
        if (settings.rfPrLdb !== undefined) rfPrLdb = !!settings.rfPrLdb;
        if (settings.rfUnpLdb !== undefined) rfUnpLdb = !!settings.rfUnpLdb;
        if (settings.rfNonModeC !== undefined) rfNonModeC = !!settings.rfNonModeC;
        if (settings.rdbFontSize !== undefined) rdbFontSize = settings.rdbFontSize | 0;
        if (settings.ldbFontSize !== undefined) ldbFontSize = settings.ldbFontSize | 0;
        if (settings.line4FontOff !== undefined) line4FontOff = Math.max(EramTb.LINE4_MIN, Math.min(EramTb.LINE4_MAX, settings.line4FontOff | 0));
        if (settings.toolbarFontPx >= 8 && settings.toolbarFontPx <= 14) toolbarFontPx = settings.toolbarFontPx | 0;
        if (settings.ldbLimLow !== undefined) ldbLimLow = settings.ldbLimLow | 0;
        if (settings.ldbLimHigh !== undefined) ldbLimHigh = settings.ldbLimHigh | 0;
        else if (settings.altFilterHigh !== undefined) { ldbLimLow = altFilterLow; ldbLimHigh = altFilterHigh; }
        if (settings.crrRdbEnabled !== undefined) crrRdbEnabled = settings.crrRdbEnabled;
        if (settings.crrRdbOffset !== undefined) crrRdbOffset = settings.crrRdbOffset;
        if (settings.staRdbEnabled !== undefined) staRdbEnabled = settings.staRdbEnabled;
        if (settings.delayRdbEnabled !== undefined) delayRdbEnabled = settings.delayRdbEnabled;
        // DELAY FORMAT is a hold-down button now (TI 6110.100 4.9), so a saved state is not restored.
        if (settings.cursorSize >= 1 && settings.cursorSize <= 5) tbState.cursorSize = settings.cursorSize;
        if (settings.artccBoundShow !== undefined) artccBoundShow = settings.artccBoundShow;
        if (settings.artccBoundBrightness !== undefined) artccBoundBrightness = settings.artccBoundBrightness;
        if (settings.stateBoundShow !== undefined) stateBoundShow = settings.stateBoundShow;
        if (settings.stateBoundBrightness !== undefined) stateBoundBrightness = settings.stateBoundBrightness;

        // Sync button state with restored global variables
        tbState.bright.bckgrd = scopeBckgrd;
        tbState.bright.bcklght = scopeBcklght;

        // Restore map position/zoom
        if (settings.mapCenter && settings.mapZoom !== undefined) {
            map.setView([settings.mapCenter.lat, settings.mapCenter.lng], settings.mapZoom);
        }
    } catch (e) {
        console.warn('Failed to load settings from localStorage:', e);
    }

    // Apply to UI controls
    document.getElementById('sel-facility').value = myFacility;
    document.getElementById('sel-histcount').value = MAX_HISTORY;
    document.getElementById('sel-vector').value = vectorMinutes;
    for (const [cat, id] of Object.entries(BOUNDARY_CAT_SLIDER)) {
        document.getElementById(id).value = boundaryBrightness[cat];
        document.getElementById(BOUNDARY_CAT_LABEL[cat]).textContent = boundaryBrightness[cat];
    }
    document.getElementById('chk-facility-only').checked = facilityOnly;
    document.getElementById('chk-auto-vci').checked = autoVci;
    document.getElementById('chk-auto-offset').checked = autoOffset;
    document.getElementById('chk-mapbg').checked = showMapBg;
    applyScrollZoom();
    document.getElementById('sel-line4').value = line4Mode;
    document.getElementById('sel-boundary-style').value = boundaryStyle;
    document.getElementById('sel-fontsize').value = fontSize;
    document.getElementById('inp-alt-low').value = altFilterLow;
    document.getElementById('inp-alt-high').value = altFilterHigh;
    document.getElementById('rng-ldb-brightness').value = ldbBrightness;
    document.getElementById('lbl-ldb-brightness').textContent = ldbBrightness;
    document.getElementById('rng-jroutes').value = nasrBrightness.jroutes;
    document.getElementById('lbl-jroutes').textContent = nasrBrightness.jroutes;
    document.getElementById('rng-vroutes').value = nasrBrightness.vroutes;
    document.getElementById('lbl-vroutes').textContent = nasrBrightness.vroutes;
    document.getElementById('rng-vors').value = nasrBrightness.vors;
    document.getElementById('lbl-vors').textContent = nasrBrightness.vors;
    document.getElementById('rng-airports').value = nasrBrightness.airports;
    document.getElementById('lbl-airports').textContent = nasrBrightness.airports;
    document.getElementById('rng-centerlines').value = nasrBrightness.centerlines;
    document.getElementById('lbl-centerlines').textContent = nasrBrightness.centerlines;
    document.getElementById('rng-proc').value = nasrBrightness.proc;
    document.getElementById('lbl-proc').textContent = nasrBrightness.proc;
    document.getElementById('sel-nxlvl').value = nexradLevel === 3 ? '123' : nexradLevel === 2 ? '23' : nexradLevel === 1 ? '3' : '0';
    document.getElementById('rng-nx').value = nexradBrightness;
    document.getElementById('lbl-nx').textContent = nexradBrightness;
    updateFontSize();
    if (showMapBg) tileLayer.addTo(map);
    if (nexradLevel > 0) updateNexrad();
    // Restore NASR overlays if brightness > 0
    if (nasrBrightness.jroutes > 0) showNasrLayer('jroutes', '/api/nasr/airways?type=hi', renderAirways);
    if (nasrBrightness.vroutes > 0) showNasrLayer('vroutes', '/api/nasr/airways?type=lo', renderAirways);
    if (nasrBrightness.vors > 0) showNasrLayer('vors', '/api/nasr/navaids', renderVors);
    if (nasrBrightness.airports > 0 && !airportOverlayData) {
        fetch('/api/nasr/airports').then(r => r.ok ? r.json() : null).then(d => { if (d) { airportOverlayData = d; drawOverlay(); } });
    }
    if (nasrBrightness.centerlines > 0 && !centerlineData) {
        fetch('/api/nasr/centerlines').then(r => r.ok ? r.json() : null).then(d => { if (d) { centerlineData = d; drawOverlay(); } });
    }
    if (artccBoundShow) {
        toggleArtccBound(true);
    }
    if (stateBoundShow) {
        toggleStateBound(true);
    }
    showBoundariesForFacility(myFacility);
    updateScopeBackground();
}

function saveSettingsToLocalStorage() {
    if (window._prefSetLoading) return;   // a Pref Set is being invoked: the page reloads with it
    // While replaying an incident the facility/sectors belong to that incident, not to the live
    // scope — persist them separately and leave the live selection exactly as it was.
    if (INCIDENT_ID) saveIncidentSelection();
    else stationAnnounce();
    const settings = {
        settingsVersion: SETTINGS_VERSION,
        facility: INCIDENT_ID ? _liveSel.facility : myFacility,
        sectors: INCIDENT_ID ? [..._liveSel.sectors] : [...mySectors],
        showFdb,
        showHistory,
        MAX_HISTORY,
        vectorMinutes,
        boundaryBrightness,
        boundaryStyle,
        line4Mode,
        showMapBg,
        fontSize,
        fontFace2: fontFace,
        altFilterLow,
        altFilterHigh,
        ldbBrightness,
        facilityOnly,
        autoVci,
        autoOffset,
        mcaKb: document.getElementById('chk-mca-kb')?.checked || false,
        scrollZoom: document.getElementById('chk-scroll-zoom')?.checked !== false,
        mcaVisible: document.getElementById('chk-mca')?.checked !== false,
        raVisible: document.getElementById('chk-ra')?.checked !== false,
        timeVisible: document.getElementById('chk-time')?.checked !== false,
        numinv: !document.getElementById('numpad-inverted')?.checked,
        nasrBrightness,
        nexradLevel,
        nexradBrightness,
        scopeBckgrd,
        scopeBcklght,
        // DB-fields toggles — user explicitly asked these be persisted so
        // PORTAL FENCE doesn't have to be turned off on every page refresh.
        showPortalFence,
        fdbLdrDefault, nonRvsmShow, nonAdsbShow, rfAllLdbs, rfPrLdb, rfUnpLdb, rfNonModeC, rdbFontSize,
        ldbFontSize, line4FontOff, toolbarFontPx, ldbLimLow, ldbLimHigh,
        crrRdbEnabled,
        crrRdbOffset,
        staRdbEnabled,
        delayRdbEnabled,
        cursorSize: tbState.cursorSize,
        artccBoundShow,
        artccBoundBrightness,
        stateBoundShow,
        stateBoundBrightness,
        tbVisible: window._tbVisible,
        tbBottom: !!window._tbBottom,
        tbState: { bright: tbState.bright },
        // Map position/zoom
        mapCenter: map.getCenter(),
        mapZoom: map.getZoom()
    };
    try {
        localStorage.setItem('eram-settings', JSON.stringify(settings));
    } catch (e) {
        console.warn('Failed to save settings to localStorage:', e);
    }
}

// ════════════════════════════════════════════════════════════════════════════
// Right-click pan (replaces default left-click drag)
// ════════════════════════════════════════════════════════════════════════════
const mapEl = document.getElementById('map');
mapEl.addEventListener('contextmenu', e => e.preventDefault());
// Prevent middle-click auto-scroll icon on the map
mapEl.addEventListener('mousedown', e => { if (e.button === 1) e.preventDefault(); });

let _rightDragging = false;
let _rightDragStart = null;

mapEl.addEventListener('mousedown', e => {
    if (e.button === 2) {
        _rightDragging = true;
        _rightDragStart = { x: e.clientX, y: e.clientY };
        mapEl.style.cursor = 'grabbing';
        e.preventDefault();
    }
});

document.addEventListener('mousemove', e => {
    if (!_rightDragging) return;
    const dx = e.clientX - _rightDragStart.x;
    const dy = e.clientY - _rightDragStart.y;
    map.panBy([-dx, -dy], { animate: false });
    _rightDragStart = { x: e.clientX, y: e.clientY };
});

document.addEventListener('mouseup', e => {
    if (e.button === 2 && _rightDragging) {
        _rightDragging = false;
        mapEl.style.cursor = '';
    }
});

// Map click: when MCA has content, left-clicking empty map inserts a ▽ location placeholder
map.on('click', (e) => {
    // With nothing being typed, a click is offered to the D-side, which may use it to pick a
    // direct-to fix (ours, EDST Options Menu). Tolerance: 12 px at this zoom.
    if (!mca.text.trim() && window.EramLink && !REPLAY_PAGE) {
        const a = map.containerPointToLatLng([0, 0]), b = map.containerPointToLatLng([12, 0]);
        EramLink.send('mapclick', { lat: e.latlng.lat, lon: e.latlng.lng, tolNm: Math.abs(b.lng - a.lng) * 60 * Math.cos(e.latlng.lat * Math.PI / 180) });
    }
    if (mca.text.trim().length > 0) {
        // Format lat/lon as DDMMN/DDDMMW for ERAM-style location entry
        const lat = e.latlng.lat;
        const lon = e.latlng.lng;
        const latDir = lat >= 0 ? 'N' : 'S';
        const lonDir = lon >= 0 ? 'E' : 'W';
        const absLat = Math.abs(lat);
        const absLon = Math.abs(lon);
        const latDeg = Math.floor(absLat).toString().padStart(2, '0');
        const latMin = Math.round((absLat % 1) * 60).toString().padStart(2, '0');
        const lonDeg = Math.floor(absLon).toString().padStart(3, '0');
        const lonMin = Math.round((absLon % 1) * 60).toString().padStart(2, '0');
        let locStr = `${latDeg}${latMin}${latDir}/${lonDeg}${lonMin}${lonDir}`;
        // For LF commands, prepend // automatically
        if (mca.text.trim().toUpperCase().startsWith('LF')) {
            locStr = '//' + locStr;
        }
        mcaInsertTarget(locStr);
    }
});

// Map middle-click: when MCA has content, insert location + execute immediately (CRC spec)
mapEl.addEventListener('auxclick', (e) => {
    if (e.button !== 1) return;
    if (mca.text.trim().length === 0) return;
    e.preventDefault();
    const pt = map.containerPointToLatLng([e.clientX - mapEl.getBoundingClientRect().left,
                                           e.clientY - mapEl.getBoundingClientRect().top]);
    const lat = pt.lat, lon = pt.lng;
    const latDir = lat >= 0 ? 'N' : 'S';
    const lonDir = lon >= 0 ? 'E' : 'W';
    const absLat = Math.abs(lat);
    const absLon = Math.abs(lon);
    const latDeg = Math.floor(absLat).toString().padStart(2, '0');
    const latMin = Math.round((absLat % 1) * 60).toString().padStart(2, '0');
    const lonDeg = Math.floor(absLon).toString().padStart(3, '0');
    const lonMin = Math.round((absLon % 1) * 60).toString().padStart(2, '0');
    let locStr = `${latDeg}${latMin}${latDir}/${lonDeg}${lonMin}${lonDir}`;
    // For LF commands, prepend // automatically
    if (mca.text.trim().toUpperCase().startsWith('LF')) {
        locStr = '//' + locStr;
    }
    if (mca.text[mca.text.length - 1] !== ' ') mca.text += ' ';
    mca.text += locStr;
    mca.cursor = mca.text.length;
    mcaExecute();
});

// ════════════════════════════════════════════════════════════════════════════
// MCA (Message Composition Area)
// ════════════════════════════════════════════════════════════════════════════
// The MCA model (editing, BUSY lock, RECALL, feedback layout) is shared with EDST's D-side MCA
// (shared/eram-mca.js); each position has its own instance (TI 6110.101 1.2.6.2).
const mca = EramMca.create({ maxChars: 120, process: (cmd) => processCommand(cmd), render: () => mcaRender() });

// Get the best FLID for a flight: CID (if facility selected) or callsign
function getFlid(f) {
    if (!f) return '';
    const cid = getCid(f);
    if (cid) return cid;
    return f.callsign || '';
}

const mcaInsertChar = (ch) => mca.insertChar(ch);
const mcaInsertTarget = (flid) => mca.insertTarget(flid);
const mcaBackspace = () => mca.backspace();
const mcaDelete = () => mca.del();
const mcaExecute = () => mca.execute();
const mcaClear = () => mca.clear();
const mcaRecall = () => mca.recall();

function mcaRender() {
    document.getElementById('mca-preview').innerHTML = EramMca.previewHtml(mca);
    document.getElementById('mca-feedback').innerHTML = EramMca.feedbackHtml(mca.feedback);
}

// ════════════════════════════════════════════════════════════════════════════
// Command processor
// ════════════════════════════════════════════════════════════════════════════

// Find flight by FLID: CID (facility-specific only), callsign, or squawk
function findFlight(id) {
    const needle = id.toUpperCase();
    // CID match — matches the CID shown in the FDB (getCid logic)
    // Priority: 1) own-facility + visible, 2) visible, 3) ACTIVE, 4) any
    // "Own-facility" = controllingFacility or reportingFacility matches selected.
    // This prevents recycled CIDs from matching the wrong flight after handoff.
    if (myFacility) {
        let ownFacMatch = null;   // controlled by our facility + visible
        let visibleMatch = null;  // visible but not our facility
        let activeFallback = null;
        let anyFallback = null;
        for (const [gufi, f] of flights) {
            // Match by displayed CID (same logic as getCid)
            const displayedCid = getCid(f);
            if (displayedCid && displayedCid.toUpperCase() === needle) {
                const active = !f.flightStatus || f.flightStatus === 'ACTIVE';
                const visible = active && isVisible(f) && !isDedupHidden(gufi, f) && !isCidRecycled(gufi, f);
                const ownFac = f.controllingFacility === myFacility || f.reportingFacility === myFacility;
                if (visible && ownFac && !ownFacMatch) ownFacMatch = f;
                else if (visible && !visibleMatch) visibleMatch = f;
                else if (active && !activeFallback) activeFallback = f;
                if (!anyFallback) anyFallback = f;
            }
        }
        if (ownFacMatch) return ownFacMatch;
        if (visibleMatch) return visibleMatch;
        if (activeFallback) return activeFallback;
        if (anyFallback) return anyFallback;
    } else {
        for (const f of flights.values()) {
            if (f.computerId && f.computerId.toUpperCase() === needle) return f;
        }
    }
    // Then callsign match — prefer visible
    let csFallback = null;
    for (const [gufi, f] of flights) {
        if (f.callsign?.toUpperCase() === needle) {
            if (isVisible(f) && !isDedupHidden(gufi, f)) return f;
            if (!csFallback) csFallback = f;
        }
    }
    if (csFallback) return csFallback;
    // Then squawk (beacon code) match — prefer visible, per CRC "beacon codes are FLIDs"
    let sqFallback = null;
    for (const [gufi, f] of flights) {
        if (f.squawk === needle) {
            if (isVisible(f) && !isDedupHidden(gufi, f)) return f;
            if (!sqFallback) sqFallback = f;
        }
    }
    if (sqFallback) return sqFallback;
    return null;
}

// Parse altitude string (2-3 digit FL) → feet, returns null if invalid
function parseAltitude(s) {
    if (!s || !/^\d{2,3}$/.test(s)) return null;
    return parseInt(s) * 100;
}

// Resolve multiple FLIDs (split by /) → { found: [flight...], notFound: [string...] }
function resolveFlids(flids) {
    const found = [], notFound = [];
    for (const flid of flids) {
        const f = findFlight(flid);
        if (f) found.push(f);
        else notFound.push(flid);
    }
    return { found, notFound };
}

// Check if a flight is owned by our position (own or handoff to us)
function isOwnTrack(f) {
    const cls = classifyTrack(f);
    return cls === 'own' || cls === 'ho';
}

// Standard rejection for commands requiring track ownership
function rejectNotOwned(cmdName, f) {
    return { feedback: [
        { type: 'err', text: 'REJECT - NOT YOUR TRACK' },
        { type: 'info', text: cmdName },
        { type: 'info', text: `${f.callsign || '???'}/${getCid(f) || '???'}` }
    ]};
}

// Invalidate a single marker's hash to force rebuild on next render
function invalidateMarker(gufi) {
    const m = markers.get(gufi);
    if (m) { const el = m.getElement(); if (el) el._lastHash = ''; }
    lastRenderTime = 0;
    stationFlightData(gufi);
}

function processCommand(cmd) {
    const parts = cmd.trim().split(/\s+/);
    const verb = parts[0]?.toUpperCase();

    // <1-9>/<0-3> <FLID> — Combined position + leader length (CRC spec)
    if (/^[1-9]\/[0-3]$/.test(verb) && parts.length >= 2) {
        const pos = numpadPos(parseInt(verb.charAt(0)));
        const level = parseInt(verb.charAt(2));
        const flid = parts.slice(1).join('').toUpperCase();
        const f = findFlight(flid);
        if (f) {
            dbPositions.set(f.gufi, pos);
            ldrLenOverrides.set(f.gufi, level);
            const m = markers.get(f.gufi);
            if (m) { const el = m.getElement(); if (el) el._lastHash = ''; }
            lastRenderTime = 0;
            return { feedback: [
                { type: 'ok', text: 'ACCEPT' },
                { type: 'info', text: `OFFSET DATA BLK LDR ${level}` },
                { type: 'info', text: `${f.callsign}/${getCid(f) || '???'}` }
            ]};
        }
        return { feedback: [{ type: 'err', text: 'FLIGHT NOT FOUND' }] };
    }

    // <1-9> <FLID> — Position data block (numpad layout)
    if (/^[1-9]$/.test(verb) && parts.length >= 2) {
        const pos = numpadPos(parseInt(verb));
        const flid = parts.slice(1).join('').toUpperCase();
        const f = findFlight(flid);
        if (f) {
            dbPositions.set(f.gufi, pos);
            // Invalidate marker hash so it rebuilds immediately
            const m = markers.get(f.gufi);
            if (m) { const el = m.getElement(); if (el) el._lastHash = ''; }
            lastRenderTime = 0;
            return { feedback: [
                { type: 'ok', text: 'ACCEPT' },
                { type: 'info', text: 'OFFSET DATA BLK' },
                { type: 'info', text: `${f.callsign}/${getCid(f) || '???'}` }
            ]};
        }
        return { feedback: [{ type: 'err', text: 'FLIGHT NOT FOUND' }] };
    }

    // //<FLID> or // <FLID> — Toggle VCI (Visual Communications Indicator)
    {
        let vciFlid = null;
        if (verb === '//' && parts.length >= 2) vciFlid = parts.slice(1).join('').toUpperCase();
        else if (verb.startsWith('//') && verb.length > 2) vciFlid = verb.substring(2).toUpperCase();
        if (vciFlid) {
            const f = findFlight(vciFlid);
            if (f) {
                const cls = classifyTrack(f);
                if (!shouldShowFdb(f.gufi, cls)) {
                    return { feedback: [{ type: 'err', text: 'NOT IN FDB' }] };
                }
                if (vciActive.has(f.gufi)) vciActive.delete(f.gufi);
                else vciActive.add(f.gufi);
                vciAutoManaged.delete(f.gufi);  // manual // toggle → stop auto-managing this track
                stationVci(f.gufi);
                const m4 = markers.get(f.gufi);
                if (m4) { const el = m4.getElement(); if (el) el._lastHash = ''; }
                lastRenderTime = 0;
                return { feedback: [
                    { type: 'ok', text: 'ACCEPT' },
                    { type: 'info', text: 'TOGGLE ON-FREQUENCY' },
                    { type: 'info', text: `${f.callsign}/${getCid(f) || '???'}` }
                ]};
            }
            return { feedback: [{ type: 'err', text: 'FLIGHT NOT FOUND' }] };
        }
    }

    // /<0-3> <FLID> — Set individual leader line length
    if (/^\/[0-3]$/.test(verb) && parts.length >= 2) {
        const level = parseInt(verb.charAt(1));
        const flid = parts.slice(1).join('').toUpperCase();
        const f = findFlight(flid);
        if (f) {
            ldrLenOverrides.set(f.gufi, level);
            const m3 = markers.get(f.gufi);
            if (m3) { const el = m3.getElement(); if (el) el._lastHash = ''; }
            lastRenderTime = 0;
            return { feedback: [
                { type: 'ok', text: 'ACCEPT' },
                { type: 'info', text: `LDR LEN ${level}` },
                { type: 'info', text: `${f.callsign}/${getCid(f) || '???'}` }
            ]};
        }
        return { feedback: [{ type: 'err', text: 'FLIGHT NOT FOUND' }] };
    }

    // QU [minutes] [FLID...] — Route display
    // QU alone clears all route lines
    // QU <FLID> clears route for that flight
    // QU <minutes> <FLID> shows route for N minutes (default 20, /M = max)
    // Multiple FLIDs: QU 30 JBU123/429/AAL924
    if (verb === 'QU') {
        if (parts.length === 1) {
            // QU alone — clear all QU route displays
            clearAllRoutes();
            return { feedback: [
                { type: 'ok', text: 'ACCEPT' },
                { type: 'info', text: 'ROUTE DISPLAY' }
            ]};
        }

        // Parse: first non-verb token might be minutes or /M, rest are FLIDs
        // Minutes: 1-99 (1-2 digit number). CID: always 3 alphanumeric chars.
        let minutes = 20;  // default
        let flidStart = 1;
        const arg1 = parts[1].toUpperCase();
        if (arg1 === '/M') {
            minutes = 0;  // 0 = max/full route
            flidStart = 2;
        } else if (/^\d{1,2}$/.test(arg1) && parts.length > 2) {
            // 1-2 digit number with more args — treat as minutes
            minutes = parseInt(arg1);
            flidStart = 2;
        }
        // 3+ char tokens (including 3-digit CIDs) treated as FLIDs

        // Remaining parts are FLIDs — may contain slashes for multiple (QU 30 JBU123/429/AAL924)
        const flidStr = parts.slice(flidStart).join(' ').toUpperCase();
        if (!flidStr) {
            // QU <minutes> with no FLID — error
            return { feedback: [{ type: 'err', text: 'MESSAGE TOO SHORT' }] };
        }

        // Split on / to get individual FLIDs
        const flids = flidStr.split('/').map(s => s.trim()).filter(s => s);

        // If single FLID with no minutes specified and arg1 is the FLID itself
        if (flidStart === 1) {
            // QU <FLID> — if flight has active route, clear it; else show default 20 min
            if (flids.length === 1) {
                const f = findFlight(flids[0]);
                if (!f) {
                    return { feedback: [
                        { type: 'err', text: 'REJECT - FLID NOT STORED' },
                        { type: 'info', text: 'REROUTE' },
                        { type: 'info', text: cmd }
                    ]};
                }
                if (activeRoutes.has(f.gufi)) {
                    removeRoute(f.gufi);
                    return { feedback: [
                        { type: 'ok', text: 'ACCEPT' },
                        { type: 'info', text: 'ROUTE DISPLAY' },
                        { type: 'info', text: `${f.callsign}/${getCid(f) || '???'}` }
                    ]};
                }
            }
        }

        // Show route for each FLID
        const found = [];
        const notFound = [];
        for (const flid of flids) {
            const f = findFlight(flid);
            if (f) found.push(f);
            else notFound.push(flid);
        }
        if (found.length === 0) {
            return { feedback: [
                { type: 'err', text: 'REJECT - FLID NOT STORED' },
                { type: 'info', text: 'REROUTE' },
                { type: 'info', text: cmd }
            ]};
        }

        // Async: fetch routes for all found flights
        return (async () => {
            const feedback = [{ type: 'ok', text: 'ACCEPT' }];
            for (const f of found) {
                const err = await showRouteForFlight(f.gufi, minutes, false);
                if (err) {
                    feedback.push({ type: 'err', text: `${f.callsign}: ${err}` });
                } else {
                    feedback.push({ type: 'info', text: 'ROUTE DISPLAY' });
                    feedback.push({ type: 'info', text: `${f.callsign}/${getCid(f) || '???'}` });
                }
            }
            if (notFound.length > 0) {
                for (const nf of notFound) {
                    feedback.push({ type: 'err', text: `REJECT - FLID NOT STORED` });
                    feedback.push({ type: 'info', text: `QU ${nf}` });
                }
            }
            return { feedback };
        })();
    }

    // QF <callsign> — Query Flight plan → show in RA
    // With the CFR view open the flight plan goes there instead (TI 6110.100 ch. 8);
    // QF R <FLID> still forces it to the Response Area.
    if (verb === 'QF' && parts.length >= 2) {
        const toRa = parts.length >= 3 && parts[1].toUpperCase() === 'R';
        const cs = (toRa ? parts.slice(2) : parts.slice(1)).join('').toUpperCase();
        const f = findFlight(cs);
        if (f) {
            if (!toRa && window.EramViews?.isOpen('cfr')) {
                window.EramViews.cfrAdd(f);
                return { feedback: [{ type: 'ok', text: 'ACCEPT' }] };
            }
            showFlightInRA(f);
            return { feedback: [{ type: 'ok', text: 'ACCEPT' }] };
        }
        return { feedback: [{ type: 'err', text: 'FLIGHT NOT FOUND' }] };
    }

    // ═══════════════════════════════════════════════════════════════════════
    // QD — Altitude limits / altimeter / clear Response Area
    //   QD <lo>B<hi>   set altitude limits (hundreds of feet, e.g. QD 100B230)
    //   QD CLR | QD *  clear the altitude limits filter
    //   QD             clear Response Area  (legacy convenience, not in CRC docs)
    //   (QD <station>  altimeter toggle — not implemented; ALT LIM view absent)
    // CRC ERAM Reference §"QD Command" + Command Reference table.
    // ═══════════════════════════════════════════════════════════════════════
    if (verb === 'QD') {
        // Bare QD with no args → clear Response Area (legacy behavior kept
        // so existing muscle memory still works).
        if (parts.length === 1) {
            document.getElementById('ra-content').textContent = '';
            return { feedback: [{ type: 'ok', text: 'ACCEPT' }] };
        }
        const arg = parts.slice(1).join('').toUpperCase();
        // Clear forms
        if (arg === 'CLR' || arg === '*') {
            setAltLimits('both', 0, 999);
            return { feedback: [{ type: 'ok', text: 'ACCEPT — ALT LIM CLEARED' }] };
        }
        // QD <lo>B<hi> — both bounds in hundreds of feet
        const m = arg.match(/^(\d{1,3})B(\d{1,3})$/);
        if (m) {
            const lo = parseInt(m[1], 10);
            const hi = parseInt(m[2], 10);
            if (lo >= hi) {
                return { feedback: [{ type: 'err', text: 'REJECT — LOWER MUST BE < UPPER' }] };
            }
            if (lo < 0 || hi > 999) {
                return { feedback: [{ type: 'err', text: 'REJECT — LIMITS OUT OF RANGE 000-999' }] };
            }
            setAltLimits('both', lo, hi);
            const fmt = (v) => String(v).padStart(3, '0');
            return { feedback: [{ type: 'ok', text: `ACCEPT — ALT LIM ${fmt(lo)}B${fmt(hi)}` }] };
        }
        // QD <station> — toggle altimeter setting display.
        // Per CRC ERAM Reference §Command Reference: this is the same action
        // as `AR <station>`; share the existing add/remove path.
        if (/^[A-Z][A-Z0-9]{2,3}$/.test(arg)) {
            let stationInput = arg.startsWith('K') ? arg.substring(1) : arg;
            if (altimeterStations.has(stationInput)) {
                removeAltimeterStation(stationInput);
                altimeterSelectedStation = null;
                return { feedback: [
                    { type: 'ok', text: 'ACCEPT' },
                    { type: 'info', text: `ALTIMETER ${stationInput}` },
                    { type: 'info', text: 'REMOVED' }
                ]};
            }
            return addAltimeterStation(stationInput);
        }
        return { feedback: [{ type: 'err', text: 'REJECT — QD SYNTAX' }] };
    }

    // ═══════════════════════════════════════════════════════════════════════
    // WR R <station>        — weather request: display METAR in Response Area
    // ═══════════════════════════════════════════════════════════════════════
    if (verb === 'WR' && parts.length >= 3 && parts[1].toUpperCase() === 'R') {
        const station = parts.slice(2).join('').toUpperCase();
        if (!station) return { feedback: [{ type: 'err', text: 'WR R REQUIRES STATION ID' }] };
        const icao = station.length === 3 ? 'K' + station : station;
        return (async () => {
            try {
                const resp = await fetch(`/api/metar/${encodeURIComponent(station)}`);
                if (resp.status === 404) {
                    return { feedback: [{ type: 'err', text: `NO METAR FOR ${icao}` }] };
                }
                if (!resp.ok) {
                    return { feedback: [{ type: 'err', text: `WX REQ FAILED (${resp.status})` }] };
                }
                const text = (await resp.text()).trim();
                if (!text) {
                    return { feedback: [{ type: 'err', text: `NO METAR FOR ${icao}` }] };
                }
                const ra = document.getElementById('ra-content');
                ra.textContent = text;
                return { feedback: [
                    { type: 'ok', text: 'ACCEPT' },
                    { type: 'info', text: `METAR ${icao}` }
                ]};
            } catch {
                return { feedback: [{ type: 'err', text: 'WX REQ FAILED' }] };
            }
        })();
    }

    // ═══════════════════════════════════════════════════════════════════════
    // AR <station>           — add/remove altimeter setting for station (toggle)
    // ═══════════════════════════════════════════════════════════════════════
    if (verb === 'AR' && parts.length >= 2) {
        let stationInput = parts.slice(1).join('').toUpperCase();
        if (stationInput.startsWith('K')) {
            stationInput = stationInput.substring(1);
        }
        if (!stationInput) return { feedback: [{ type: 'err', text: 'AR REQUIRES STATION ID' }] };

        // Check if already exists — toggle remove
        if (altimeterStations.has(stationInput)) {
            removeAltimeterStation(stationInput);
            altimeterSelectedStation = null;
            return { feedback: [
                { type: 'ok', text: 'ACCEPT' },
                { type: 'info', text: `ALTIMETER ${stationInput}` },
                { type: 'info', text: 'REMOVED' }
            ]};
        }

        // Otherwise add
        return addAltimeterStation(stationInput);
    }

    // ═══════════════════════════════════════════════════════════════════════
    // QB <code1> <code2> ...  — add/remove beacon codes (toggle)
    // ═══════════════════════════════════════════════════════════════════════
    if (verb === 'QB' && parts.length >= 2) {
        let feedback = [];
        for (let i = 1; i < parts.length; i++) {
            const code = parts[i].toUpperCase();
            if (!code || code.length !== 4) continue;

            if (beaconCodes.has(code)) {
                beaconCodes.delete(code);
                feedback.push({ type: 'info', text: `${code} REMOVED` });
            } else {
                // Find flight with this squawk code
                let flight = null;
                for (const [, f] of flights) {
                    if (f.squawk === code) {
                        flight = f;
                        break;
                    }
                }

                // Only allow manual add if it's an 'other' aircraft
                if (flight && classifyTrack(flight) === 'other') {
                    beaconCodes.set(code, { manual: true });
                    feedback.push({ type: 'info', text: `${code} ADDED` });
                } else if (!flight) {
                    feedback.push({ type: 'err', text: `${code} NOT FOUND` });
                } else {
                    feedback.push({ type: 'err', text: `${code} NOT OTHER AIRCRAFT` });
                }
            }
        }
        if (feedback.length > 0) {
            // Check if any codes were actually added
            const hasAddOrRemove = feedback.some(f => f.text.includes('ADDED') || f.text.includes('REMOVED'));
            if (hasAddOrRemove) {
                feedback.unshift({ type: 'ok', text: 'ACCEPT' });
                updateBeaconMenuBody();
                if (!beaconMenuOpen) openBeaconMenu();
            }
        } else {
            feedback = [{ type: 'err', text: 'QB REQUIRES BEACON CODES' }];
        }
        return { feedback };
    }

    // ═══════════════════════════════════════════════════════════════════════
    // WR <station>           — add/remove weather report for station (toggle)
    // ═══════════════════════════════════════════════════════════════════════
    if (verb === 'WR' && parts.length >= 2 && parts[1].toUpperCase() !== 'R') {
        let stationInput = parts.slice(1).join('').toUpperCase();
        if (stationInput.startsWith('K')) {
            stationInput = stationInput.substring(1);
        }
        if (!stationInput) return { feedback: [{ type: 'err', text: 'WR REQUIRES STATION ID' }] };

        // Check if already exists — toggle remove
        if (weatherStations.has(stationInput)) {
            removeWeatherStation(stationInput);
            weatherSelectedStation = null;
            return { feedback: [
                { type: 'ok', text: 'ACCEPT' },
                { type: 'info', text: `WEATHER ${stationInput}` },
                { type: 'info', text: 'REMOVED' }
            ]};
        }

        // Otherwise add and open menu
        return (async () => {
            const result = await addWeatherStation(stationInput);
            if (result.feedback && result.feedback.some(f => f.type === 'ok')) {
                if (!weatherMenuOpen) openWeatherMenu();
            }
            return result;
        })();
    }

    // ═══════════════════════════════════════════════════════════════════════
    // LA <loc1> <loc2> [/<speed>|T/<speed>|T]  — range/bearing between two locations
    // LB <fix> <loc> | LB <fix>/<speed> <track> — range/bearing from fix to location
    // LC <fix>/<time> <track>                   — speed adjustment to reach fix at time
    // ═══════════════════════════════════════════════════════════════════════
    if (verb === 'LA' || verb === 'LB' || verb === 'LC') {
        const ra = document.getElementById('ra-content');
        return (async () => {
            try {
                if (verb === 'LA') {
                    // LA <loc1> <loc2> [/<speed> | T/<speed> | T]
                    if (parts.length < 3) return { feedback: [{ type: 'err', text: 'LA REQUIRES 2 LOCATIONS' }] };
                    const loc1Str = parts[1].toUpperCase();
                    const loc2Str = parts[2].toUpperCase();
                    // Optional 3rd param: /<speed>, T/<speed>, or T
                    let overrideSpeed = null, useTrueBearing = false;
                    if (parts.length >= 4) {
                        const opt = parts[3].toUpperCase();
                        if (opt === 'T') {
                            useTrueBearing = true;
                        } else if (opt.startsWith('T/')) {
                            useTrueBearing = true;
                            overrideSpeed = parseInt(opt.substring(2));
                        } else if (opt.startsWith('/')) {
                            overrideSpeed = parseInt(opt.substring(1));
                        }
                    }

                    const loc1 = await resolveLocation(loc1Str);
                    const loc2 = await resolveLocation(loc2Str);
                    if (!loc1) return { feedback: [{ type: 'err', text: `${loc1Str} NOT FOUND` }] };
                    if (!loc2) return { feedback: [{ type: 'err', text: `${loc2Str} NOT FOUND` }] };

                    const dist = gcDistNm(loc1.lat, loc1.lon, loc2.lat, loc2.lon);
                    const trueBrg = gcBearing(loc1.lat, loc1.lon, loc2.lat, loc2.lon);
                    const speed = overrideSpeed || (loc1.isTrack ? loc1.gs : null);
                    ra.textContent = formatRangeResult(dist, trueBrg, !useTrueBearing, loc1.lat, loc1.lon, speed, loc1.name, loc2.name);
                    return { feedback: [{ type: 'ok', text: 'ACCEPT' }] };
                }

                if (verb === 'LB') {
                    // LB <fix>[/<speed>] <loc|track>
                    if (parts.length < 3) return { feedback: [{ type: 'err', text: 'LB REQUIRES FIX AND LOCATION' }] };
                    let fixStr = parts[1].toUpperCase();
                    const loc2Str = parts[2].toUpperCase();
                    let overrideSpeed = null;
                    // Check for /<speed> appended to fix
                    const slashIdx = fixStr.indexOf('/');
                    if (slashIdx > 0) {
                        overrideSpeed = parseInt(fixStr.substring(slashIdx + 1));
                        fixStr = fixStr.substring(0, slashIdx);
                    }

                    const fix = await resolveLocation(fixStr);
                    const loc2 = await resolveLocation(loc2Str);
                    if (!fix) return { feedback: [{ type: 'err', text: `${fixStr} NOT FOUND` }] };
                    if (!loc2) return { feedback: [{ type: 'err', text: `${loc2Str} NOT FOUND` }] };

                    const dist = gcDistNm(fix.lat, fix.lon, loc2.lat, loc2.lon);
                    const trueBrg = gcBearing(fix.lat, fix.lon, loc2.lat, loc2.lon);
                    const speed = overrideSpeed || (loc2.isTrack ? loc2.gs : null);
                    ra.textContent = formatRangeResult(dist, trueBrg, true, fix.lat, fix.lon, speed, fix.name, loc2.name);
                    return { feedback: [{ type: 'ok', text: 'ACCEPT' }] };
                }

                if (verb === 'LC') {
                    // LC <fix>/<time> <track>
                    if (parts.length < 3) return { feedback: [{ type: 'err', text: 'LC REQUIRES FIX/TIME AND TRACK' }] };
                    let fixStr = parts[1].toUpperCase();
                    const trackStr = parts[2].toUpperCase();
                    const slashIdx = fixStr.indexOf('/');
                    if (slashIdx <= 0) return { feedback: [{ type: 'err', text: 'FORMAT: LC <FIX>/<TIME> <TRACK>' }] };
                    const timeStr = fixStr.substring(slashIdx + 1);
                    fixStr = fixStr.substring(0, slashIdx);
                    // Parse time as HHMM zulu
                    if (!/^\d{4}$/.test(timeStr)) return { feedback: [{ type: 'err', text: `INVALID TIME ${timeStr}` }] };
                    const tgtHours = parseInt(timeStr.substring(0, 2));
                    const tgtMinutes = parseInt(timeStr.substring(2, 4));

                    const fix = await resolveLocation(fixStr);
                    const track = await resolveLocation(trackStr);
                    if (!fix) return { feedback: [{ type: 'err', text: `${fixStr} NOT FOUND` }] };
                    if (!track || !track.isTrack) return { feedback: [{ type: 'err', text: `${trackStr} NOT A TRACK` }] };

                    const dist = gcDistNm(track.lat, track.lon, fix.lat, fix.lon);
                    const trueBrg = gcBearing(track.lat, track.lon, fix.lat, fix.lon);
                    // Time until target time
                    const now = new Date();
                    const nowMin = now.getUTCHours() * 60 + now.getUTCMinutes();
                    let tgtMin = tgtHours * 60 + tgtMinutes;
                    if (tgtMin <= nowMin) tgtMin += 1440; // next day
                    const minutesLeft = tgtMin - nowMin;
                    if (minutesLeft <= 0) return { feedback: [{ type: 'err', text: 'TIME ALREADY PASSED' }] };
                    const reqSpeed = Math.round(dist / (minutesLeft / 60));
                    const magBrg = (trueBrg - magDeclination(track.lat, track.lon) + 360) % 360;
                    let text = `${track.name} - ${fix.name}\n`;
                    text += `${String(Math.round(magBrg)).padStart(3, '0')}M  ${dist.toFixed(1)} NM\n`;
                    text += `REQ SPD ${reqSpeed} KT  AT ${timeStr}Z (${minutesLeft} MIN)`;
                    if (track.gs != null) text += `\nCUR GS${Math.round(track.gs)}  ADJ ${reqSpeed - Math.round(track.gs) >= 0 ? '+' : ''}${reqSpeed - Math.round(track.gs)}`;
                    ra.textContent = text;
                    return { feedback: [{ type: 'ok', text: 'ACCEPT' }] };
                }
            } catch {
                return { feedback: [{ type: 'err', text: 'RANGE CALC FAILED' }] };
            }
        })();
    }

    // LF <location> [<label>] [<aircraft>] — Create CRR group
    // LF <label> <aircraft> — Add aircraft to existing CRR group
    if (verb === 'LF') {
        return (async () => {
            try {
                if (parts.length < 2) {
                    return { feedback: [{ type: 'err', text: 'LF REQUIRES LOCATION AND/OR LABEL' }] };
                }

                const arg1 = parts[1].toUpperCase();
                const isLocationPrefix = arg1.startsWith('//');

                // If arg1 doesn't have //, treat it as a group label (existing or to be added to)
                if (!isLocationPrefix && parts.length >= 3) {
                    // LF <label> <aircraft> — Add or remove from existing group (toggle)
                    const label = arg1;
                    if (!crrGroups.has(label)) {
                        return { feedback: [{ type: 'err', text: `GROUP ${label} NOT FOUND` }] };
                    }

                    const group = crrGroups.get(label);
                    const acParts = parts.slice(2).join('/').split('/');
                    let addedCount = 0, removedCount = 0;

                    for (const acStr of acParts) {
                        const f = findFlight(acStr.toUpperCase());
                        if (!f || !f.latitude || !f.longitude) {
                            return { feedback: [{ type: 'err', text: `${acStr} NOT FOUND OR NO POS` }] };
                        }

                        const existingIdx = group.aircraft.findIndex(a => a.gufi === f.gufi);
                        if (existingIdx >= 0) {
                            // Aircraft already in group — remove it
                            group.aircraft.splice(existingIdx, 1);
                            removedCount++;
                            // Invalidate marker to update RDB visibility
                            invalidateMarker(f.gufi);
                        } else {
                            // Aircraft not in group — add it
                            const distance = calculateNmDistance(group.lat, group.lon, f.latitude, f.longitude);
                            group.aircraft.push({
                                gufi: f.gufi,
                                callsign: f.callsign,
                                cid: getCid(f),
                                distance: distance
                            });
                            addedCount++;
                            // Invalidate marker to update RDB visibility
                            invalidateMarker(f.gufi);
                        }
                    }

                    updateCrrMenuBody();
                    lastRenderTime = 0;  // Force immediate render
                    let msg = '';
                    if (addedCount > 0) msg += `${addedCount} AC ADDED `;
                    if (removedCount > 0) msg += `${removedCount} AC REMOVED`;
                    return { feedback: [
                        { type: 'ok', text: 'ACCEPT' },
                        { type: 'info', text: `CRR ${label} ${msg}` }
                    ]};
                }

                // Try to resolve arg1 as a location (must have // prefix)
                const loc = isLocationPrefix ? await resolveLocation(arg1.substring(2)) : null;

                if (loc) {
                    // LF <location> [<label>] [<aircraft>]
                    // Label is optional if location is a fix/navaid
                    let label = loc.name || arg1;  // Use location name as default label
                    let aircraftStartIdx = 2;

                    // If second arg looks like a label (1-5 chars), use it as label
                    if (parts.length >= 3 && /^[A-Z0-9]{1,5}$/.test(parts[2].toUpperCase())) {
                        label = parts[2].toUpperCase();
                        aircraftStartIdx = 3;
                    }

                    // Validate label: 1-5 alphanumeric characters
                    if (!/^[A-Z0-9]{1,5}$/.test(label)) {
                        return { feedback: [{ type: 'err', text: 'LABEL MUST BE 1-5 ALPHANUMERIC' }] };
                    }

                    if (crrGroups.has(label)) {
                        return { feedback: [{ type: 'err', text: `GROUP ${label} EXISTS` }] };
                    }

                    // Create the group with selected color
                    crrGroups.set(label, { lat: loc.lat, lon: loc.lon, aircraft: [], color: crrColor });

                    // If aircraft specified, add them
                    if (parts.length >= aircraftStartIdx + 1) {
                        const acParts = parts.slice(aircraftStartIdx).join('/').split('/');
                        for (const acStr of acParts) {
                            const f = findFlight(acStr.toUpperCase());
                            if (!f || !f.latitude || !f.longitude) {
                                crrGroups.delete(label);
                                return { feedback: [{ type: 'err', text: `${acStr} NOT FOUND OR NO POS` }] };
                            }
                            const distance = calculateNmDistance(loc.lat, loc.lon, f.latitude, f.longitude);
                            crrGroups.get(label).aircraft.push({
                                gufi: f.gufi,
                                callsign: f.callsign,
                                cid: getCid(f),
                                distance: distance
                            });
                            // Invalidate marker to update RDB visibility
                            invalidateMarker(f.gufi);
                        }
                    }

                    updateCrrMenuBody();
                    lastRenderTime = 0;  // Force immediate render
                    return { feedback: [
                        { type: 'ok', text: 'ACCEPT' },
                        { type: 'info', text: `CRR ${label}` }
                    ]};
                } else {
                    return { feedback: [{ type: 'err', text: 'LF FORMAT ERROR' }] };
                }
            } catch (e) {
                console.warn('[LF] Error:', e);
                return { feedback: [{ type: 'err', text: 'LF COMMAND FAILED' }] };
            }
        })();
    }

    // QL [sector/dest ...] — Quick Look: force FDB on specific sectors or destinations; QL alone clears all
    // Sectors are numeric-only (e.g. 32, 05); destinations contain letters (e.g. KCLT, DCA)
    if (verb === 'QL') {
        const args = parts.slice(1).map(s => s.toUpperCase());
        quickLookSectors.clear();
        quickLookDests.clear();
        for (const a of args) {
            if (/^\d+$/.test(a)) {
                quickLookSectors.add(a);
            } else {
                // SFDPS stores ICAO (KDCA); accept both KDCA and DCA
                quickLookDests.add(a);
                if (a.length === 3) quickLookDests.add('K' + a);
            }
        }
        invalidateAllMarkers();
        lastRenderTime = 0;
        const feedback = [
            { type: 'ok', text: 'ACCEPT' },
            { type: 'info', text: 'QUICK LOOK' },
        ];
        if (args.length > 0) feedback.push({ type: 'info', text: args.join(' ') });
        return { feedback };
    }

    // NK <apt> [ON|OFF]  — TMU arrival force: force all data blocks up (FDB) for every
    // flight landing at <apt>. `NK <apt> ON` enables, `NK <apt> OFF` disables. `NK <apt>`
    // alone toggles. `NK` alone lists / `NK OFF` (no apt) clears all. This is a facility-wide
    // TMU function (not per-controller), so it persists until turned off — unlike QL.
    // Note: not part of the CRC/vNAS command set; models the real-ERAM TMU capability.
    if (verb === 'NK') {
        const args = parts.slice(1).map(s => s.toUpperCase());
        // NK  /  NK OFF (no airport) → list or clear all
        if (args.length === 0) {
            const list = nkDests.size ? [...nkDests].join(' ') : 'NONE';
            return { feedback: [{ type: 'info', text: 'NK ARRIVAL FORCE' }, { type: 'info', text: list }] };
        }
        if (args.length === 1 && (args[0] === 'OFF' || args[0] === 'CLEAR')) {
            nkDests.clear();
            invalidateAllMarkers(); lastRenderTime = 0;
            return { feedback: [{ type: 'ok', text: 'ACCEPT' }, { type: 'info', text: 'NK CLEARED' }] };
        }
        // Otherwise: first token is the airport, optional ON/OFF follows (default ON).
        const apt = args[0];
        const state = args[1] || 'ON';
        if (!/^[A-Z]{3,4}$/.test(apt) || (state !== 'ON' && state !== 'OFF')) {
            return { feedback: [{ type: 'err', text: 'FORMAT' }, { type: 'info', text: 'NK <APT> ON|OFF' }] };
        }
        // Accept both ICAO (KSLC) and 3-letter (SLC) — SFDPS stores ICAO.
        const keys = apt.length === 3 ? [apt, 'K' + apt] : [apt];
        const on = state === 'ON';
        for (const k of keys) { if (on) nkDests.add(k); else nkDests.delete(k); }
        invalidateAllMarkers(); lastRenderTime = 0;
        return { feedback: [
            { type: 'ok', text: 'ACCEPT' },
            { type: 'info', text: 'NK ' + apt + ' ' + state },
        ] };
    }

    // QP J <FLID>          — toggle standard DRI (5nm halo)
    // QP T <FLID>          — toggle reduced DRI (3nm halo)
    // QP A [sector] <FLID> — acknowledge a pending point out (P→A)
    // QP <FLID>            — clear point-out + FDB→LDB
    if (verb === 'QP') {
        if (parts.length < 2) {
            return { feedback: [{ type: 'err', text: 'MESSAGE TOO SHORT' }] };
        }
        const sub = parts[1].toUpperCase();

        // DRI: QP J / QP T
        if ((sub === 'J' || sub === 'T') && parts.length >= 3) {
            const flid = parts.slice(2).join('').toUpperCase();
            const f = findFlight(flid);
            if (f) {
                const cid = getCid(f) || '???';
                if (sub === 'T') {
                    const alt = f.reportedAltitude ?? f.assignedAltitude;
                    if (alt != null && alt > 23000) {
                        return { feedback: [
                            { type: 'err', text: `REJECT - ${cid} NOT ELIGIBLE` },
                            { type: 'err', text: 'FOR REDUCED SEPARATION' },
                            { type: 'info', text: `REQ/DELETE DRI ${f.callsign}` }
                        ]};
                    }
                }
                const existing = driActive.get(f.gufi);
                if (existing === sub) {
                    driActive.delete(f.gufi);
                } else {
                    driActive.set(f.gufi, sub);
                }
                lastRenderTime = 0;
                return { feedback: [
                    { type: 'ok', text: 'ACCEPT' },
                    { type: 'info', text: 'REQ/DELETE DRI' },
                    { type: 'info', text: `${f.callsign}/${cid}` }
                ]};
            }
            return { feedback: [{ type: 'err', text: 'FLIGHT NOT FOUND' }] };
        }

        // Point-out acknowledge: QP A [sector] <FLID>
        if (sub === 'A' && parts.length >= 3) {
            const flidStr = parts[parts.length - 1].toUpperCase();
            const f = findFlight(flidStr);
            if (!f) return { feedback: [{ type: 'err', text: 'FLID NOT STORED' }] };
            const poInfo = getPointoutIndicator(f);
            if (!poInfo) {
                return { feedback: [{ type: 'err', text: 'NO POINT OUT' }] };
            }
            if (poInfo.role === 'receiver') {
                f.pointoutOriginatingUnit = null;
                f.pointoutReceivingUnit = null;
                pointoutAcked.delete(f.gufi);
            } else {
                pointoutAcked.add(f.gufi);
            }
            closePointoutMenu();
            invalidateMarker(f.gufi);
            return { feedback: [
                { type: 'ok', text: 'ACCEPT \u2014 ACKNOWLEDGE PO' },
                { type: 'info', text: f.callsign || '???' }
            ]};
        }

        // Clear point-out + FDB→LDB: QP <FLID>
        {
            const flidStr = parts.slice(1).join('').toUpperCase();
            const f = findFlight(flidStr);
            if (!f) return { feedback: [{ type: 'err', text: 'FLID NOT STORED' }] };
            pointoutAcked.delete(f.gufi);
            pointoutBlocked.delete(f.gufi);  // only QP <FLID> unblocks the FLID toggle
            f.pointoutOriginatingUnit = null;
            f.pointoutReceivingUnit = null;
            pointoutFirstSeen.delete(f.gufi);
            closePointoutMenu();
            const cls = classifyTrack(f);
            if (cls !== 'own' && cls !== 'ho' && cls !== 'emrg') {
                fdbOverrides.set(f.gufi, false);
            }
            invalidateMarker(f.gufi);
            return { feedback: [
                { type: 'ok', text: 'ACCEPT' },
                { type: 'info', text: `PO CLR ${f.callsign || '???'}` }
            ]};
        }
    }

    // ═══════════════════════════════════════════════════════════════════════
    // QZ <altitude> <FLID> — Set assigned (flight plan) altitude
    // QZ VFR <FLID> | QZ VFR/<alt> <FLID> | QZ OTP <FLID>
    // QZ <floor>B<ceiling> <FLID> — Block altitude
    // ═══════════════════════════════════════════════════════════════════════
    if (verb === 'QZ') {
        if (parts.length < 2) {
            return { feedback: [{ type: 'err', text: 'FLID NOT STORED' }] };
        }

        const arg1 = parts[1].toUpperCase();

        // QZ VFR <FLID> or QZ VFR/<alt> <FLID> or QZ OTP <FLID>
        if (arg1 === 'VFR' || arg1.startsWith('VFR/') || arg1 === 'OTP') {
            let rules, altFeet = null;
            if (arg1 === 'OTP') {
                rules = 'OTP';
            } else if (arg1.startsWith('VFR/')) {
                rules = 'VFR';
                const altStr = arg1.substring(4);
                altFeet = parseAltitude(altStr);
                if (altFeet == null) return { feedback: [{ type: 'err', text: 'INVALID ALTITUDE' }] };
            } else {
                rules = 'VFR';
            }
            const flidStr = parts.slice(2).join('').toUpperCase();
            if (!flidStr) return { feedback: [{ type: 'err', text: 'FLID NOT STORED' }] };
            const f = findFlight(flidStr);
            if (!f) return { feedback: [{ type: 'err', text: 'FLID NOT STORED' }] };
            if (!isOwnTrack(f)) return rejectNotOwned('ASSIGNED ALT', f);
            localAssignedAlt.set(f.gufi, { feet: altFeet, rules, block: null, serverVal: f.assignedAltitude ?? null });
            invalidateMarker(f.gufi);
            const altDisp = altFeet != null ? '/' + String(Math.round(altFeet / 100)).padStart(3, '0') : '';
            return { feedback: [
                { type: 'ok', text: 'ACCEPT' },
                { type: 'info', text: 'ASSIGNED ALT' },
                { type: 'info', text: `${f.callsign || '???'}/${rules}${altDisp}` }
            ]};
        }

        // QZ <floor>B<ceiling> <FLID> — Block altitude
        const blockMatch = arg1.match(/^(\d{2,3})B(\d{2,3})$/);
        if (blockMatch) {
            const flidStr = parts.slice(2).join('').toUpperCase();
            if (!flidStr) return { feedback: [{ type: 'err', text: 'FLID NOT STORED' }] };
            const f = findFlight(flidStr);
            if (!f) return { feedback: [{ type: 'err', text: 'FLID NOT STORED' }] };
            if (!isOwnTrack(f)) return rejectNotOwned('ASSIGNED ALT', f);
            const floor = parseInt(blockMatch[1]) * 100;
            const blockDisp = blockMatch[1].padStart(3, '0') + 'B' + blockMatch[2].padStart(3, '0');
            localAssignedAlt.set(f.gufi, { feet: floor, rules: null, block: blockDisp, serverVal: f.assignedAltitude ?? null });
            invalidateMarker(f.gufi);
            return { feedback: [
                { type: 'ok', text: 'ACCEPT' },
                { type: 'info', text: 'ASSIGNED ALT' },
                { type: 'info', text: `${f.callsign || '???'}/${blockDisp}` }
            ]};
        }

        // QZ <altitude> <FLID> — Normal assigned altitude
        const altFeet = parseAltitude(arg1);
        if (altFeet != null) {
            const flidStr = parts.slice(2).join('').toUpperCase();
            if (!flidStr) return { feedback: [{ type: 'err', text: 'FLID NOT STORED' }] };
            const f = findFlight(flidStr);
            if (!f) return { feedback: [{ type: 'err', text: 'FLID NOT STORED' }] };
            if (!isOwnTrack(f)) return rejectNotOwned('ASSIGNED ALT', f);
            localAssignedAlt.set(f.gufi, { feet: altFeet, rules: null, block: null, serverVal: f.assignedAltitude ?? null });
            invalidateMarker(f.gufi);
            const altDisp = String(Math.round(altFeet / 100)).padStart(3, '0');
            return { feedback: [
                { type: 'ok', text: 'ACCEPT' },
                { type: 'info', text: 'ASSIGNED ALT' },
                { type: 'info', text: `${f.callsign || '???'}/${altDisp}` }
            ]};
        }

        // QZ <FLID> with no altitude — error
        return { feedback: [{ type: 'err', text: 'FLID NOT STORED' }] };
    }

    // ═══════════════════════════════════════════════════════════════════════
    // QQ <altitude> <FLID...> — Set interim altitude
    // QQ R<alt> <FLID> — Set interim + reported altitude
    // QQ L<alt> <FLID> — Set local interim altitude
    // QQ P<alt> <FLID> — Set procedure altitude
    // QQ <FLID> — Clear interim/procedure altitude
    // QQ L <FLID> — Clear local interim altitude
    // Multiple FLIDs: QQ 110 JBU123/429/AAL924
    // Override: QQ /TT P150 JBU123
    // ═══════════════════════════════════════════════════════════════════════
    if (verb === 'QQ') {
        if (parts.length < 2) {
            return { feedback: [{ type: 'err', text: 'MESSAGE TOO SHORT' }] };
        }

        // Check for /TT override prefix (skip logic checks)
        let argStart = 1;
        if (parts[1].toUpperCase() === '/TT' || parts[1] === '///') {
            argStart = 2;
            if (parts.length < 3) return { feedback: [{ type: 'err', text: 'MESSAGE TOO SHORT' }] };
        }

        const qqArg1 = parts[argStart].toUpperCase();

        // QQ L <FLID> — Clear local interim altitude (L followed by space then FLID)
        if (qqArg1 === 'L' && parts.length > argStart + 1) {
            const qqFlids = parts.slice(argStart + 1).join('').toUpperCase().split('/').filter(s => s);
            const qqRes = resolveFlids(qqFlids);
            if (qqRes.found.length === 0) {
                return { feedback: [
                    { type: 'err', text: 'REJECT - CID NOT STORED' },
                    { type: 'info', text: 'INTERIM ALT' },
                    { type: 'info', text: `QQ ${parts.slice(1).join(' ')}` }
                ]};
            }
            const qqFb = [{ type: 'ok', text: 'ACCEPT' }, { type: 'info', text: 'INTERIM ALT' }];
            for (const f of qqRes.found) {
                const li = localInterimAlt.get(f.gufi);
                if (li && li.type === 'L') {
                    localInterimAlt.delete(f.gufi);
                    invalidateMarker(f.gufi);
                    qqFb.push({ type: 'info', text: `${f.callsign || '???'}/CLR` });
                } else {
                    qqFb.push({ type: 'err', text: 'REJECT - NO INTERIM ALTITUDE' });
                    qqFb.push({ type: 'info', text: `QQ ${getCid(f) || f.callsign || '???'}` });
                }
            }
            return { feedback: qqFb };
        }

        // Parse altitude prefix: R, L, P, or plain
        let qqAltPrefix = '';
        let qqAltArg = qqArg1;
        if (/^[RLP]\d/.test(qqArg1)) {
            qqAltPrefix = qqArg1.charAt(0);
            qqAltArg = qqArg1.substring(1);
        }

        const qqAltFeet = parseAltitude(qqAltArg);
        const qqFlidAfter = parts.slice(argStart + 1).join('').toUpperCase();

        // QQ [R|L|P]<altitude> <FLID...> — Set interim/procedure/local altitude
        if (qqAltFeet != null && qqFlidAfter) {
            const qqFlids = qqFlidAfter.split('/').filter(s => s);
            const qqRes = resolveFlids(qqFlids);
            if (qqRes.found.length === 0) {
                return { feedback: [
                    { type: 'err', text: 'REJECT - CID NOT STORED' },
                    { type: 'info', text: 'INTERIM ALT' },
                    { type: 'info', text: `QQ ${parts.slice(1).join(' ')}` }
                ]};
            }
            const qqAltDisp = String(Math.round(qqAltFeet / 100)).padStart(3, '0');
            const qqFb = [];
            let qqAnyOk = false;
            for (const f of qqRes.found) {
                // Ownership check: QQ L (local interim) exempt; all others require ownership
                if (qqAltPrefix !== 'L' && !isOwnTrack(f)) {
                    qqFb.push({ type: 'err', text: 'REJECT - NOT YOUR TRACK' });
                    qqFb.push({ type: 'info', text: `INTERIM ALT ${f.callsign || '???'}` });
                    continue;
                }
                const itype = qqAltPrefix === 'P' ? 'P' : qqAltPrefix === 'L' ? 'L' : 'I';
                localInterimAlt.set(f.gufi, { feet: qqAltFeet, type: itype, serverVal: f.interimAltitude ?? null });
                if (qqAltPrefix === 'R') localReportedAlt.set(f.gufi, { feet: qqAltFeet, serverVal: f.reportedAltitude ?? null });
                invalidateMarker(f.gufi);
                qqFb.push({ type: 'info', text: `${f.callsign || '???'}/${qqAltDisp}` });
                qqAnyOk = true;
            }
            if (qqAnyOk) qqFb.unshift({ type: 'ok', text: 'ACCEPT' }, { type: 'info', text: 'INTERIM ALT' });
            for (const nf of qqRes.notFound) {
                qqFb.push({ type: 'err', text: 'REJECT - CID NOT STORED' });
                qqFb.push({ type: 'info', text: `QQ ${nf}` });
            }
            return { feedback: qqFb };
        }

        // QQ P<alt> or QQ R<alt> with no FLID — error (prefixed altitudes require a FLID)
        if (qqAltFeet != null && qqAltPrefix) {
            return { feedback: [
                { type: 'err', text: 'REJECT - CID NOT STORED' },
                { type: 'info', text: 'INTERIM ALT' },
                { type: 'info', text: `QQ ${parts.slice(1).join(' ')}` }
            ]};
        }

        // QQ <FLID> — Clear interim/procedure altitude
        // (includes bare numbers like QQ 046 where 046 is a CID, not an altitude)
        const qqClearStr = parts.slice(argStart).join('').toUpperCase();
        const qqClearFlids = qqClearStr.split('/').filter(s => s);
        const qqClearRes = resolveFlids(qqClearFlids);
        if (qqClearRes.found.length === 0) {
            return { feedback: [
                { type: 'err', text: 'REJECT - CID NOT STORED' },
                { type: 'info', text: 'INTERIM ALT' },
                { type: 'info', text: `QQ ${parts.slice(1).join(' ')}` }
            ]};
        }
        const qqClearFb = [];
        let qqClearAnyOk = false;
        for (const f of qqClearRes.found) {
            if (!isOwnTrack(f)) {
                qqClearFb.push({ type: 'err', text: 'REJECT - NOT YOUR TRACK' });
                qqClearFb.push({ type: 'info', text: `INTERIM ALT ${f.callsign || '???'}` });
                continue;
            }
            const li = localInterimAlt.get(f.gufi);
            const hasSwimInterim = f.interimAltitude != null;
            if (li || hasSwimInterim) {
                // Set null sentinel to suppress stale server interim (local wins = null = no interim)
                // Auto-clear will remove this when server sends genuinely new data
                if (hasSwimInterim) {
                    localInterimAlt.set(f.gufi, { feet: null, type: null, serverVal: f.interimAltitude });
                } else {
                    localInterimAlt.delete(f.gufi);
                }
                invalidateMarker(f.gufi);
                qqClearFb.push({ type: 'info', text: `${f.callsign || '???'}/CLR` });
                qqClearAnyOk = true;
            } else {
                qqClearFb.push({ type: 'err', text: 'REJECT - NO INTERIM ALTITUDE' });
                qqClearFb.push({ type: 'info', text: 'INTERIM ALT' });
                qqClearFb.push({ type: 'info', text: `QQ ${getCid(f) || f.callsign || '???'}` });
            }
        }
        if (qqClearAnyOk) qqClearFb.unshift({ type: 'ok', text: 'ACCEPT' }, { type: 'info', text: 'INTERIM ALT' });
        return { feedback: qqClearFb };
    }

    // ═══════════════════════════════════════════════════════════════════════
    // QR <altitude> <FLID> — Set controller-entered reported altitude (CERA)
    // ═══════════════════════════════════════════════════════════════════════
    if (verb === 'QR') {
        if (parts.length < 3) {
            return { feedback: [{ type: 'err', text: 'MESSAGE TOO SHORT' }] };
        }
        const altFeet = parseAltitude(parts[1].toUpperCase());
        if (altFeet == null) {
            return { feedback: [{ type: 'err', text: 'INVALID ALTITUDE' }] };
        }
        const flidStr = parts.slice(2).join('').toUpperCase();
        const f = findFlight(flidStr);
        if (!f) return { feedback: [{ type: 'err', text: 'FLID NOT STORED' }] };
        if (!isOwnTrack(f)) return rejectNotOwned('REPORTED ALT', f);
        localReportedAlt.set(f.gufi, { feet: altFeet, serverVal: f.reportedAltitude ?? null });
        invalidateMarker(f.gufi);
        const altDisp = String(Math.round(altFeet / 100)).padStart(3, '0');
        return { feedback: [
            { type: 'ok', text: 'ACCEPT' },
            { type: 'info', text: 'REPORTED ALT' },
            { type: 'info', text: `${f.callsign || '???'}/${altDisp}` }
        ]};
    }

    // ═══════════════════════════════════════════════════════════════════════
    // QS — Heading/Speed/Free text (HSF) data
    // QS `<text> <FLID>   — set free text (backtick = ⵔ clear weather symbol)
    // QS <heading> <FLID>  — set heading (3-digit, 001-360)
    // QS /<speed> <FLID>   — set speed
    // QS */ <FLID>         — delete heading
    // QS /* <FLID>         — delete speed
    // QS * <FLID>          — delete all HSF
    // QS <FLID>            — toggle HSF display on line 4
    // ═══════════════════════════════════════════════════════════════════════
    if (verb === 'QS') {
        if (parts.length < 2) {
            return { feedback: [{ type: 'err', text: 'MESSAGE TOO SHORT' }] };
        }

        const qsArg1 = parts[1];
        const qsArg1Up = qsArg1.toUpperCase();

        // QS * <FLID> — delete all HSF
        if (qsArg1 === '*' && parts.length >= 3) {
            const flidStr = parts.slice(2).join('').toUpperCase();
            const f = findFlight(flidStr);
            if (!f) return { feedback: [{ type: 'err', text: 'FLID NOT STORED' }] };
            if (!isOwnTrack(f)) return rejectNotOwned('HSF', f);
            hsfData.delete(f.gufi);
            hsfShowMap.delete(f.gufi);
            // Suppress server clearance data — record what we're hiding so incoming
            // updates with the SAME values don't re-apply. New/different values will show.
            hsfClrSuppressed.set(f.gufi, {
                h: f.clearanceHeading || null, s: f.clearanceSpeed || null, t: f.clearanceText || null
            });
            f.clearanceHeading = null;
            f.clearanceSpeed = null;
            f.clearanceText = null;
            invalidateMarker(f.gufi);
            return { feedback: [
                { type: 'ok', text: 'ACCEPT' },
                { type: 'info', text: 'CLR ALL HSF' },
                { type: 'info', text: `${f.callsign || '???'}/${getCid(f) || '???'}` }
            ]};
        }

        // QS */ <FLID> — delete heading
        if (qsArg1 === '*/' && parts.length >= 3) {
            const flidStr = parts.slice(2).join('').toUpperCase();
            const f = findFlight(flidStr);
            if (!f) return { feedback: [{ type: 'err', text: 'FLID NOT STORED' }] };
            if (!isOwnTrack(f)) return rejectNotOwned('HSF', f);
            const hsf = hsfData.get(f.gufi);
            if (hsf) { hsf.heading = null; if (!hsf.speed && !hsf.freeText) { hsfData.delete(f.gufi); hsfShowMap.delete(f.gufi); } }
            const sup = hsfClrSuppressed.get(f.gufi) || { h: null, s: null, t: null };
            sup.h = f.clearanceHeading || null;
            hsfClrSuppressed.set(f.gufi, sup);
            f.clearanceHeading = null;
            invalidateMarker(f.gufi);
            return { feedback: [
                { type: 'ok', text: 'ACCEPT' },
                { type: 'info', text: 'CLR HEADING' },
                { type: 'info', text: `${f.callsign || '???'}/${getCid(f) || '???'}` }
            ]};
        }

        // QS /* <FLID> — delete speed
        if (qsArg1 === '/*' && parts.length >= 3) {
            const flidStr = parts.slice(2).join('').toUpperCase();
            const f = findFlight(flidStr);
            if (!f) return { feedback: [{ type: 'err', text: 'FLID NOT STORED' }] };
            if (!isOwnTrack(f)) return rejectNotOwned('HSF', f);
            const hsf = hsfData.get(f.gufi);
            if (hsf) { hsf.speed = null; if (!hsf.heading && !hsf.freeText) { hsfData.delete(f.gufi); hsfShowMap.delete(f.gufi); } }
            const sup2 = hsfClrSuppressed.get(f.gufi) || { h: null, s: null, t: null };
            sup2.s = f.clearanceSpeed || null;
            hsfClrSuppressed.set(f.gufi, sup2);
            f.clearanceSpeed = null;
            invalidateMarker(f.gufi);
            return { feedback: [
                { type: 'ok', text: 'ACCEPT' },
                { type: 'info', text: 'CLR SPEED' },
                { type: 'info', text: `${f.callsign || '???'}/${getCid(f) || '???'}` }
            ]};
        }

        // QS `<text> <FLID> — set free text (backtick prefix)
        if (qsArg1.startsWith('`') && parts.length >= 3) {
            const text = qsArg1.substring(1) + (parts.length > 3 ? ' ' + parts.slice(2, -1).join(' ') : '');
            const flidStr = parts[parts.length - 1].toUpperCase();
            const f = findFlight(flidStr);
            if (!f) return { feedback: [{ type: 'err', text: 'FLID NOT STORED' }] };
            if (!isOwnTrack(f)) return rejectNotOwned('HSF', f);
            const hsf = hsfData.get(f.gufi) || {};
            hsf.freeText = text.toUpperCase();
            hsf.heading = null;
            hsf.speed = null;
            hsfData.set(f.gufi, hsf);
            hsfShowMap.add(f.gufi);
            invalidateMarker(f.gufi);
            return { feedback: [
                { type: 'ok', text: 'ACCEPT' },
                { type: 'info', text: 'FDB DATA' },
                { type: 'info', text: `${f.callsign || '???'}/${getCid(f) || '???'}` }
            ]};
        }

        // QS /<speed> <FLID> — set speed (/ prefix required)
        // Speed formats: /S<knots>, /M<mach>, /M<mach>+, /M<mach>-, /<knots>+, /<knots>-
        if (qsArg1.startsWith('/') && qsArg1.length > 1 && parts.length >= 3) {
            const spdVal = qsArg1.substring(1).toUpperCase();
            let qsSpeed = null;
            // S<knots>
            const sMatch = /^S(\d{1,4})$/i.exec(spdVal);
            if (sMatch) qsSpeed = 'S' + sMatch[1];
            // M<digits>[+/-]
            if (!qsSpeed) {
                const mMatch = /^M(\d{1,3})([+-]?)$/i.exec(spdVal);
                if (mMatch) qsSpeed = 'M' + mMatch[1] + mMatch[2];
            }
            // <digits>+/-
            if (!qsSpeed) {
                const kMatch = /^(\d{1,4})([+-])$/.exec(spdVal);
                if (kMatch) qsSpeed = kMatch[1] + kMatch[2];
            }
            if (!qsSpeed) return { feedback: [{ type: 'err', text: 'INVALID SPEED FORMAT' }] };
            const flidStr = parts.slice(2).join('').toUpperCase();
            const f = findFlight(flidStr);
            if (!f) return { feedback: [{ type: 'err', text: 'FLID NOT STORED' }] };
            if (!isOwnTrack(f)) return rejectNotOwned('HSF', f);
            const hsf = hsfData.get(f.gufi) || { heading: null, speed: null, freeText: null };
            hsf.speed = qsSpeed;
            hsf.freeText = null;
            hsfData.set(f.gufi, hsf);
            hsfShowMap.add(f.gufi);
            invalidateMarker(f.gufi);
            return { feedback: [
                { type: 'ok', text: 'ACCEPT' },
                { type: 'info', text: 'FDB DATA' },
                { type: 'info', text: `${f.callsign || '???'}/${getCid(f) || '???'}` }
            ]};
        }

        // QS <heading> <FLID> — set heading
        // Heading formats: H<degrees 001-360>, <degrees>L, <degrees>R (deviation)
        if (parts.length >= 3) {
            const val = qsArg1Up;
            let qsHeading = null;
            // H<degrees>
            const hMatch = /^H(\d{1,3})$/i.exec(val);
            if (hMatch) {
                const deg = parseInt(hMatch[1]);
                if (deg >= 1 && deg <= 360) qsHeading = 'H' + String(deg).padStart(3, '0');
            }
            // Heading deviation: <digits>L or <digits>R
            if (!qsHeading) {
                const devMatch = /^(\d{1,3})([LR])$/i.exec(val);
                if (devMatch) {
                    const deg = parseInt(devMatch[1]);
                    if (deg >= 1 && deg <= 180) qsHeading = String(deg) + devMatch[2].toUpperCase();
                }
            }
            if (qsHeading) {
                const flidStr = parts.slice(2).join('').toUpperCase();
                const f = findFlight(flidStr);
                if (!f) return { feedback: [{ type: 'err', text: 'FLID NOT STORED' }] };
                if (!isOwnTrack(f)) return rejectNotOwned('HSF', f);
                const hsf = hsfData.get(f.gufi) || { heading: null, speed: null, freeText: null };
                hsf.heading = qsHeading;
                hsf.freeText = null;
                hsfData.set(f.gufi, hsf);
                hsfShowMap.add(f.gufi);
                invalidateMarker(f.gufi);
                return { feedback: [
                    { type: 'ok', text: 'ACCEPT' },
                    { type: 'info', text: 'FDB DATA' },
                    { type: 'info', text: `${f.callsign || '???'}/${getCid(f) || '???'}` }
                ]};
            }
            // Invalid heading format if it looks like a heading attempt
            if (/^H/i.test(val) || /\d[LR]$/i.test(val)) {
                return { feedback: [{ type: 'err', text: 'INVALID HEADING FORMAT' }] };
            }
        }

        // QS <FLID> — toggle HSF display (single argument, not a heading)
        {
            const flidStr = parts.slice(1).join('').toUpperCase();
            const f = findFlight(flidStr);
            if (f) {
                if (hsfShowMap.has(f.gufi)) hsfShowMap.delete(f.gufi);
                else hsfShowMap.add(f.gufi);
                invalidateMarker(f.gufi);
                return { feedback: [
                    { type: 'ok', text: 'ACCEPT' },
                    { type: 'info', text: hsfShowMap.has(f.gufi) ? 'SHOW HSF' : 'HIDE HSF' },
                    { type: 'info', text: `${f.callsign || '???'}/${getCid(f) || '???'}` }
                ]};
            }
        }

        return { feedback: [{ type: 'err', text: 'FLID NOT STORED' }] };
    }

    // (QP handler consolidated above with DRI + point-out + clear)

    // ═══════════════════════════════════════════════════════════════════════
    // QX <FLID>            — drop a track from display (instant timeout)
    // ═══════════════════════════════════════════════════════════════════════
    if (verb === 'QX') {
        if (parts.length < 2) return { feedback: [{ type: 'err', text: 'QX REQUIRES FLID' }] };
        const flid = parts.slice(1).join('').toUpperCase();
        const f = findFlight(flid);
        if (!f) return { feedback: [{ type: 'err', text: `${flid} NOT FOUND` }] };
        manuallyHidden.add(f.gufi);
        // Snapshot the QX-time position so processFlightUpdate can auto-revive
        // the track when SFDPS sends an actually-new position (≠ stale resend).
        qxSnapshot.set(f.gufi, {
            lat: f.latitude, lon: f.longitude,
            posAge: f.posAge ?? null,
            at: performance.now(),
        });
        wasOwnOrHo.delete(f.gufi);
        fdbOverrides.delete(f.gufi);
        const m = markers.get(f.gufi);
        if (m) { const el = m.getElement(); if (el) el.style.display = 'none'; }
        return { feedback: [
            { type: 'ok', text: 'ACCEPT' },
            { type: 'info', text: `DROP ${f.callsign || '???'}` }
        ]};
    }

    // .FIND <ident> — highlight a fix/navaid/airport on the scope
    if ((verb === '.FIND' || verb === '.F') && parts.length >= 2) {
        const ident = parts.slice(1).join('').toUpperCase();
        return (async () => {
            try {
                const resp = await fetch(`/api/nasr/find/${encodeURIComponent(ident)}`);
                if (!resp.ok) {
                    return { feedback: [{ type: 'err', text: `${ident} NOT FOUND` }] };
                }
                const data = await resp.json();
                setFindMarker(data.ident, data.lat, data.lon);
                return { feedback: [
                    { type: 'ok', text: 'ACCEPT' },
                    { type: 'info', text: `FIND ${data.ident}` }
                ]};
            } catch {
                return { feedback: [{ type: 'err', text: 'NASR DATA UNAVAILABLE' }] };
            }
        })();
    }

    // .SID/.STAR/.PROC — toggle procedure overlays on the map
    if (verb === '.SID' || verb === '.STAR' || verb === '.PROC') {
        const apiType = verb === '.SID' ? 'DP' : verb === '.STAR' ? 'STAR' : '';
        const displayType = verb === '.SID' ? 'SID' : verb === '.STAR' ? 'STAR' : 'PROC';
        const args = parts.slice(1).map(a => a.toUpperCase());

        // No args: show active procedures in Response Area
        if (args.length === 0) {
            const relevant = [...activeProcedures.entries()]
                .filter(([k]) => displayType === 'PROC' || k.startsWith(displayType + ':'));
            if (relevant.length === 0) return { feedback: [{ type: 'info', text: `NO ACTIVE ${displayType}` }] };
            const ra = document.getElementById('ra-content');
            let text = `ACTIVE ${displayType}\n`;
            for (const [k, v] of relevant) {
                const names = v.procs.map(p => `${p.airport}/${p.id}`).join(' ');
                text += `${k}: ${names}\n`;
            }
            ra.textContent = text.trimEnd();
            return { feedback: [{ type: 'ok', text: 'ACCEPT' }] };
        }

        // Ensure PROC slider brightness > 0
        if (nasrBrightness.proc <= 0) {
            nasrBrightness.proc = 60;
            document.getElementById('rng-proc').value = 60;
            document.getElementById('lbl-proc').textContent = 60;
        }

        return (async () => {
            const feedback = [];
            for (const arg of args) {
                const key = `${displayType}:${arg}`;
                // Toggle: if already active, remove
                if (activeProcedures.has(key)) {
                    const entry = activeProcedures.get(key);
                    if (map.hasLayer(entry.layer)) map.removeLayer(entry.layer);
                    activeProcedures.delete(key);
                    feedback.push({ type: 'info', text: `${key} REMOVED` });
                    continue;
                }
                // Fetch from server
                try {
                    const typeParam = apiType ? `&type=${apiType}` : '';
                    const resp = await fetch(`/api/nasr/procgeo?q=${encodeURIComponent(arg)}${typeParam}`);
                    if (!resp.ok) { feedback.push({ type: 'err', text: `${arg} NOT FOUND` }); continue; }
                    const data = await resp.json();
                    if (!data || data.length === 0) { feedback.push({ type: 'err', text: `${arg} NOT FOUND` }); continue; }
                    const group = L.layerGroup();
                    renderProcedureLegs(data, group, nasrBrightness.proc);
                    group.addTo(map);
                    activeProcedures.set(key, { layer: group, procs: data, query: arg });
                    const names = data.map(p => `${p.airport}/${p.id}`).join(' ');
                    feedback.push({ type: 'info', text: `${key}: ${names}` });
                } catch {
                    feedback.push({ type: 'err', text: 'NASR DATA UNAVAILABLE' });
                }
            }
            if (feedback.length === 0) return { feedback: [{ type: 'ok', text: 'ACCEPT' }] };
            return { feedback: [{ type: 'ok', text: 'ACCEPT' }, ...feedback] };
        })();
    }

    // .NOPROC — clear all procedure overlays
    if (verb === '.NOPROC') {
        clearProcOverlay();
        return { feedback: [{ type: 'ok', text: 'ACCEPT' }, { type: 'info', text: 'CLEAR PROCEDURES' }] };
    }

    // <FLID> — toggle FDB/LDB (single argument, not a known verb)
    if (parts.length === 1 && verb) {
        const f = findFlight(verb);
        if (f) {
            // If manually hidden, restore it first
            if (manuallyHidden.has(f.gufi)) {
                manuallyHidden.delete(f.gufi);
                fdbOverrides.set(f.gufi, true);
                invalidateMarker(f.gufi);
                lastRenderTime = 0;
                return { feedback: [
                    { type: 'ok', text: 'ACCEPT' },
                    { type: 'info', text: `RESTORE ${f.callsign || '???'}` }
                ]};
            }
            const cls = classifyTrack(f);
            const currentlyFdb = shouldShowFdb(f.gufi, cls);
            // Controlled flights (own/ho) cannot be toggled to LDB
            if (currentlyFdb && (cls === 'own' || cls === 'ho')) {
                return { feedback: [
                    { type: 'err', text: 'USER ACTION NOT ALLOWED ON A\nCONTROLLED FLIGHT' },
                    { type: 'info', text: `FORCED DATA BLK ${f.callsign}` }
                ]};
            }
            // Point-out tracks cannot be toggled to LDB — use QP <FLID> instead (CRC spec:
            // "even if the point out has been accepted and cleared")
            if (currentlyFdb && (getPointoutIndicator(f) || pointoutBlocked.has(f.gufi))) {
                return { feedback: [
                    { type: 'err', text: 'POINT OUT ACTIVE \u2014 USE QP' },
                    { type: 'info', text: `${f.callsign}/${getCid(f) || '???'}` }
                ]};
            }
            fdbOverrides.set(f.gufi, !currentlyFdb);
            // FDB → LDB: clear dwell emphasis
            if (currentlyFdb) {
                dwellLocked.delete(f.gufi);
                const mel = markers.get(f.gufi)?.getElement();
                if (mel) removeDwell(mel, f.gufi);
            }
            // Invalidate marker hash so it rebuilds immediately
            const m2 = markers.get(f.gufi);
            if (m2) { const el = m2.getElement(); if (el) el._lastHash = ''; }
            lastRenderTime = 0;
            return { feedback: [
                { type: 'ok', text: 'ACCEPT' },
                { type: 'info', text: currentlyFdb ? 'SUPPRESS DATA BLK' : 'FORCE DATA BLK' },
                { type: 'info', text: `${f.callsign}/${getCid(f) || '???'}` }
            ]};
        }
    }

    // ═══════════════════════════════════════════════════════════════════════
    // XX — Facility/sector selection + Replay control
    // XX FAC ZDC — select facility
    // XX SEC 01 02 — select sectors
    // XX FAC ZDC SEC 03 05 — select facility + sectors
    // XX SEC +02 — add sector
    // XX SEC -03 — remove sector
    // XX SEC NONE — deselect all sectors
    // XX SEC ALL — select all sectors
    // XX RP | XX REPLAY                       — open/toggle the replay bar
    // XX REPLAY <time>                        — open + start replay at Zulu time
    //   Accepted time formats:
    //     YYYY-MM-DD HH:MM[:SS]    (ISO-ish; trailing Z optional)
    //     HHMMSSMMDDYYYY           (14 packed digits, e.g. 235906222026)
    //     HHMMMMDDYYYY             (12 packed digits, e.g. 235906222026 short)
    //     HHMM[Z] DDMMMYYYY        (e.g. 2359Z 22JUN2026 or 2359 22JUN2026)
    //     HHMM[SS]                 (today UTC; if future, slides to yesterday)
    // XX REPLAY +<sec>|-<sec>                  — seek relative (e.g. +60 or -300)
    // XX REPLAY 0.5X|1X|2X|4X|8X|16X|60X       — set playback speed
    // XX REPLAY STOP | XX RP STOP              — back to LIVE
    // XX REPLAY MIN | XX RP MIN                — minimize the bar
    // ═══════════════════════════════════════════════════════════════════════
    if (verb === 'XX') {
        const args = parts.slice(1).map(s => s.toUpperCase());
        if (args.length === 0) return { feedback: [{ type: 'err', text: 'XX FAC <id> | XX SEC <sectors> | XX VCI|OFFSET|TMU ON|OFF | XX EDST|RESTORE|SHARE|FULL | XX REPLAY [time]' }] };

        // XX VCI [ON|OFF] / XX OFFSET [ON|OFF] — the two aftermarket automations,
        // same switches as the sidebar checkboxes. Bare form reports the state.
        if (args[0] === 'VCI' || args[0] === 'OFFSET') {
            const isVci = args[0] === 'VCI';
            const label = isVci ? 'AUTO VCI' : 'AUTO OFFSET';
            const state = args[1];
            if (!state) {
                return { feedback: [
                    { type: 'info', text: label },
                    { type: 'info', text: (isVci ? autoVci : autoOffset) ? 'ON' : 'OFF' },
                ] };
            }
            if (state !== 'ON' && state !== 'OFF') {
                return { feedback: [{ type: 'err', text: 'FORMAT' }, { type: 'info', text: 'XX ' + args[0] + ' ON|OFF' }] };
            }
            if (isVci) setAutoVci(state === 'ON'); else setAutoOffset(state === 'ON');
            return { feedback: [
                { type: 'ok', text: 'ACCEPT' },
                { type: 'info', text: label + ' ' + state },
            ] };
        }

        // Station actions that used to be sidebar buttons (the sidebar is gone; ledger
        // docs/fidelity/eram.md "Settings sidebar removed"). All ours, not ERAM commands.
        if (args[0] === 'EDST' || args[0] === 'DSIDE') {
            if (!window.EramLink) return { feedback: [{ type: 'err', text: 'FUNCTION UNAVAILABLE' }] };
            EramLink.openPartner(myFacility, stationSector());
            return { feedback: [{ type: 'ok', text: 'ACCEPT' }, { type: 'info', text: 'D-SIDE OPENED' }] };
        }
        if (args[0] === 'RESTORE') {
            restoreAllBlocks();
            return { feedback: [{ type: 'ok', text: 'ACCEPT' }, { type: 'info', text: 'BLOCKS RESTORED' }] };
        }
        if (args[0] === 'TMU') {
            const st = args[1];
            if (st && st !== 'ON' && st !== 'OFF') return { feedback: [{ type: 'err', text: 'FORMAT' }, { type: 'info', text: 'XX TMU ON|OFF' }] };
            setTmuMode(st ? st === 'ON' : !tmuMode);
            return { feedback: [{ type: 'ok', text: 'ACCEPT' }, { type: 'info', text: 'TMU ' + (tmuMode ? 'ON' : 'OFF') }] };
        }
        if (args[0] === 'SHARE') {
            shareViewLink();
            return { feedback: [{ type: 'ok', text: 'ACCEPT' }, { type: 'info', text: 'VIEW LINK COPIED' }] };
        }
        if (args[0] === 'FULL') {
            if (window.EramLink) EramLink.toggleFullscreen();
            return { feedback: [{ type: 'ok', text: 'ACCEPT' }] };
        }

        // XX RP | XX REPLAY  — replay control. Delegates to the shared bar.
        if (args[0] === 'RP' || args[0] === 'REPLAY') {
            const RB = window.ReplayBar;
            if (!RB) return { feedback: [{ type: 'err', text: 'REPLAY BAR NOT READY' }] };
            const sub = args.slice(1);
            if (sub.length === 0) { RB.toggle(); return { feedback: [{ type: 'ok', text: RB.isOpen() ? 'REPLAY OPEN' : 'REPLAY CLOSED' }] }; }
            if (sub[0] === 'STOP' || sub[0] === 'LIVE')  { RB.stop(); return { feedback: [{ type: 'ok', text: 'LIVE' }] }; }
            if (sub[0] === 'MIN'  || sub[0] === 'MINIMIZE') { RB.open(); RB.minimize(true); return { feedback: [{ type: 'ok', text: 'REPLAY MIN' }] }; }
            // Relative seek: +N or -N (seconds)
            const relMatch = sub[0].match(/^([+-])(\d+)$/);
            if (relMatch) {
                if (!RB.isActive()) return { feedback: [{ type: 'err', text: 'NO REPLAY' }] };
                const sec = parseInt(relMatch[2], 10) * (relMatch[1] === '-' ? -1 : 1);
                RB.relSeek(sec);
                return { feedback: [{ type: 'ok', text: `SEEK ${relMatch[1]}${relMatch[2]}s` }] };
            }
            // Speed: e.g. 0.5X, 2X
            const spdMatch = sub[0].match(/^(\d+(?:\.\d+)?)X$/);
            if (spdMatch && sub.length === 1) {
                if (!RB.isActive()) return { feedback: [{ type: 'err', text: 'NO REPLAY' }] };
                RB.setSpeed(spdMatch[1]);
                return { feedback: [{ type: 'ok', text: `SPEED ${spdMatch[1]}X` }] };
            }
            // Otherwise: treat the rest as a time string (could be 1-2 tokens, e.g. "2359 22JUN2026")
            const timeStr = sub.join(' ');
            const d = RB.parseZulu(timeStr);
            if (!d) return { feedback: [{ type: 'err', text: `BAD TIME: ${timeStr}` }] };
            // If already in replay → seek; else start fresh.
            if (RB.isActive()) { RB.seek(d.toISOString()); return { feedback: [{ type: 'ok', text: `SEEK ${d.toISOString().slice(11,19)}Z` }] }; }
            const ok = RB.startAt(d);
            return { feedback: [{ type: ok ? 'ok' : 'err', text: ok ? `REPLAY ${d.toISOString().slice(0,19)}Z` : 'REPLAY FAILED' }] };
        }

        let newFacility = null;
        let secArgs = null;
        const secIdx = args.indexOf('SEC');
        const facIdx = args.indexOf('FAC');

        if (facIdx >= 0) {
            if (facIdx + 1 >= args.length || args[facIdx + 1] === 'SEC')
                return { feedback: [{ type: 'err', text: 'XX FAC REQUIRES FACILITY ID' }] };
            newFacility = args[facIdx + 1];
        }
        if (secIdx >= 0) {
            secArgs = args.slice(secIdx + 1).filter(s => s !== 'FAC' && s !== newFacility);
        }
        if (facIdx < 0 && secIdx < 0) {
            return { feedback: [{ type: 'err', text: 'XX FAC <id> | XX SEC <sectors>' }] };
        }

        // Apply facility change
        if (newFacility !== null) {
            // Check if facility exists in known facilities or the dropdown
            const facSelect = document.getElementById('sel-facility');
            const facOptions = [...facSelect.options].map(o => o.value.toUpperCase());
            if (!facOptions.includes(newFacility) && !knownFacilities.has(newFacility)) {
                return { feedback: [{ type: 'err', text: `FACILITY ${newFacility} NOT FOUND` }] };
            }
            facSelect.value = newFacility;
            myFacility = newFacility;
            mySectors.clear();
            fdbOverrides.clear();
            quickLookSectors.clear();
            quickLookDests.clear();
            wasOwnOrHo.clear();
            manuallyHidden.clear();
            qxSnapshot.clear();
            qxAutoRevived.clear();
            pointoutBlocked.clear();
            closePointoutMenu();
            rebuildSectorCheckboxes();
            showBoundariesForFacility(myFacility);
            zoomToFacility(myFacility);
        }

        // Apply sector selection
        const feedback = [];
        if (secArgs !== null && secArgs.length > 0) {
            if (!myFacility) {
                return { feedback: [{ type: 'err', text: 'SELECT FACILITY FIRST' }] };
            }
            const knownSecs = knownFacilities.has(myFacility) ? knownFacilities.get(myFacility) : new Set();

            if (secArgs[0] === 'NONE') {
                mySectors.clear();
                feedback.push({ type: 'info', text: 'SECTORS: NONE' });
            } else if (secArgs[0] === 'ALL') {
                mySectors.clear();
                for (const s of knownSecs) mySectors.add(s);
                feedback.push({ type: 'info', text: `SECTORS: ALL (${mySectors.size})` });
            } else {
                // If any arg uses +/- prefix, keep existing sectors and modify; otherwise replace all
                const isIncremental = secArgs.some(s => s.startsWith('+') || s.startsWith('-'));
                if (!isIncremental) mySectors.clear();
                for (const s of secArgs) {
                    if (s.startsWith('+')) {
                        mySectors.add(s.slice(1));
                    } else if (s.startsWith('-')) {
                        const sec = s.slice(1);
                        mySectors.delete(sec);
                        demoteSectorFlights(sec);
                    } else {
                        mySectors.add(s);
                    }
                }
                feedback.push({ type: 'info', text: `SECTORS: ${[...mySectors].sort().join(' ') || 'NONE'}` });
            }
            purgeStaleWasOwnOrHo();
            rebuildSectorCheckboxes();
        } else if (secArgs !== null) {
            // XX SEC with no args
            feedback.push({ type: 'info', text: `SECTORS: ${[...mySectors].sort().join(' ') || 'NONE'}` });
        }

        invalidateAllMarkers();
        saveSettingsToLocalStorage();

        feedback.unshift({ type: 'ok', text: 'ACCEPT' });
        if (myFacility) feedback.splice(1, 0, { type: 'info', text: `FAC: ${myFacility}` });
        return { feedback };
    }

    return { feedback: [{ type: 'err', text: 'INVALID ENTRY' }] };
}

function showFlightInRA(f) {
    if (window.EramLink && !REPLAY_PAGE) EramLink.send('select', { gufi: f.gufi, callsign: f.callsign });
    // FP readout in the layout of TI 6110.100 Figure 6-5 (Response Area View):
    //   0020
    //   A 049 AWE965 A321/Q 2477 467 KPHL E0025 340 T
    //   KPHL..PTW.PTW320.SARAA.J64.HLC.J80.OAL.MOD3.KSFO
    // i.e. time; [coral A non-ADS-B] CID ACID type/equip beacon filed-TAS coordination fix,
    // coordination time, altitude, [cyan T pending reroute]; then the route and remarks.
    // The figure carries no owning sector (CRC adds one in parentheses; the manual wins).
    const ra = document.getElementById('ra-content');
    const now = new Date();
    const zulu = String(now.getUTCHours()).padStart(2, '0') + String(now.getUTCMinutes()).padStart(2, '0');
    const pad3 = v => String(Math.round(v / 100)).padStart(3, '0');
    const cidVal = getCid(f);
    const cid = cidVal ? String(cidVal).padStart(3, '0') : '???';
    const cs = f.callsign || '???';
    const type = (f.aircraftType || '????') + (f.equipmentQualifier ? '/' + f.equipmentQualifier : '');
    const bcn = f.assignedSquawk || f.squawk || '';
    // Filed true airspeed (FIXM requested speed), not the radar ground speed.
    const tas = f.requestedSpeed != null ? String(Math.round(f.requestedSpeed)).padStart(3, '0') : '';
    const alt = f.blockFloor != null && f.blockCeiling != null ? `${pad3(f.blockFloor)}B${pad3(f.blockCeiling)}`
        : f.assignedVfr ? (f.assignedAltitude != null ? `VFR/${pad3(f.assignedAltitude)}` : 'VFR')
        : f.assignedAltitude != null ? pad3(f.assignedAltitude) : '';
    // Coordination fix and time. SFDPS gives the time as ISO; ERAM prints HHMM after a letter.
    // The figure shows E (estimated). P for a proposed flight is our reading of the convention.
    const ct = f.coordinationTime ? new Date(f.coordinationTime) : null;
    const ctStr = ct && !isNaN(ct) ? String(ct.getUTCHours()).padStart(2, '0') + String(ct.getUTCMinutes()).padStart(2, '0') : '';
    const prefix = (f.flightStatus || '').toUpperCase() === 'PROPOSED' ? 'P' : 'E';
    const coordFix = f.coordinationFix || f.origin || '';
    const coord = coordFix ? (ctStr ? `${coordFix} ${prefix}${ctStr}` : coordFix) : '';
    const dest = f.destination || '';

    let routeStr = fRoute(f);
    if (f.star && !routeStr.toUpperCase().includes(f.star.toUpperCase())) routeStr += (routeStr ? '.' : '') + f.star;
    const lastToken = routeStr.toUpperCase().split(/[.\s]/).filter(Boolean).pop() || '';
    if (dest && lastToken !== dest.toUpperCase() && !lastToken.startsWith(dest.toUpperCase() + '/')) routeStr += (routeStr ? '.' : '') + dest;
    // The route has no spaces, so allow a wrap after each separator (zero-width space).
    const routeWrapped = routeStr.replace(/([./])/g, '$1\u200b');

    ra.textContent = '';
    const line = (...parts) => { const d = document.createElement('div'); d.append(...parts); ra.append(d); };
    const span = (cls, text) => { const e = document.createElement('span'); e.className = cls; e.textContent = text; return e; };
    line(zulu);
    const head = [];
    if (f.adsb === false) head.push(span('ra-nonadsb', 'A'), ' ');   // shown in the RA whatever NONADSB says (6.2)
    head.push([cid, cs, type, bcn, tas, coord, alt].filter(Boolean).join(' '));
    // The cyan T (pending TFM reroute) is not drawn: the scope has no reroute data per flight.
    line(...head);
    line(routeWrapped);
    // SFDPS starts the remarks with a "|" separator (51 of 53 sampled 2026-12-21); it is not
    // part of the text, so every "|" reads as a space, as on the FDIO strip.
    const rmk = String(f.remarks || '').replace(/\|/g, ' ').replace(/\s+/g, ' ').trim();
    if (rmk) line(rmk);
}

// ════════════════════════════════════════════════════════════════════════════
// Global keyboard capture → MCA
// ════════════════════════════════════════════════════════════════════════════
// ── Mobile keyboard bridge ──
const mcaMobileInput = document.getElementById('mca-mobile-input');
document.getElementById('mca-kb-btn').addEventListener('click', e => {
    e.stopPropagation();
    mcaMobileInput.value = '';
    mcaMobileInput.focus();
});
mcaMobileInput.addEventListener('input', () => {
    const val = mcaMobileInput.value.toUpperCase();
    mcaMobileInput.value = '';
    for (const ch of val) mcaInsertChar(ch);
});

document.addEventListener('keydown', e => {
    // Don't capture when focused on sidebar form elements (but allow our mobile input)
    const ae = document.activeElement;
    const tag = ae?.tagName;
    if ((tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') && ae !== mcaMobileInput) return;

    // Typing goes to the MCA, which comes to the top of the view stack (101 1.3.3).
    if (!e.ctrlKey && !e.altKey && !e.metaKey && (e.key.length === 1 || e.key === 'Enter' || e.key === 'Backspace'))
        raiseView(document.getElementById('mca'));

    // Escape → clear MCA
    if (e.key === 'Escape') { clearFindMarker(); mcaClear(); closeFieldMenu(); e.preventDefault(); return; }

    // Ctrl+R → recall last command
    if (e.ctrlKey && (e.key === 'r' || e.key === 'R')) { mcaRecall(); e.preventDefault(); return; }

    // Ctrl+Delete → clear RA
    if (e.ctrlKey && e.key === 'Delete') {
        document.getElementById('ra-content').textContent = '';
        e.preventDefault(); return;
    }

    // Ctrl+Shift+O → cycle CRR RDB offset
    if (e.ctrlKey && e.shiftKey && (e.key === 'o' || e.key === 'O')) {
        if (crrRdbEnabled || staRdbEnabled || delayRdbEnabled) {
            crrRdbOffset = (crrRdbOffset + 1) % 4;
            invalidateAllMarkers();
        }
        e.preventDefault(); return;
    }

    // Shift+PageUp / Shift+PageDown → zoom in / out (keyboard zoom, same as the
    // RANGE toolbar control) so you don't have to reach for the toolbar. Map's own
    // keyboard zoom is disabled (conflicts with the MCA), so this is explicit.
    if (e.shiftKey && e.key === 'PageUp')   { map.zoomIn(1);  e.preventDefault(); return; }
    if (e.shiftKey && e.key === 'PageDown') { map.zoomOut(1); e.preventDefault(); return; }

    // PageUp / PageDown → cycle vector line minutes (0,1,2,4,8).
    //
    // We update the toolbar VECTOR button's text DIRECTLY via DOM query
    // rather than going through refreshButton(key) / tbElements. The
    // tbElements path proved unreliable here — likely because of tearoff
    // clones or panel-rebuild lifecycle — and the user kept seeing the
    // old number even though the vector LINE on the scope updated. A
    // direct DOM write hits every visible button (master + tearoff +
    // sub-menu copies) in one pass and is what the user actually
    // observes.
    const vectorSteps = [0, 1, 2, 4, 8];
    const applyVectorChange = (next) => {
        vectorMinutes = next;
        const sel = document.getElementById('sel-vector');
        if (sel) sel.value = vectorMinutes;
        // Find every visible VECTOR toolbar cell (master panel + tearoffs)
        // and rewrite its value display in place.
        const display = String(vectorMinutes);
        for (const btn of document.querySelectorAll('.tb-btn')) {
            const labelEl = btn.querySelector('.tb-label');
            if (!labelEl) continue;
            if ((labelEl.textContent || '').trim() === 'VECTOR') {
                const valDiv = btn.querySelector('.tb-value');
                if (valDiv) valDiv.textContent = display;
            }
        }
        lastRenderTime = 0;
        // 250ms throttle: rapid PageUp presses don't write LS each tap.
        if (!applyVectorChange._t) {
            applyVectorChange._t = setTimeout(() => {
                applyVectorChange._t = null;
                saveSettingsToLocalStorage();
            }, 250);
        }
    };
    if (e.key === 'PageUp' && !e.ctrlKey && !e.shiftKey) {
        const idx = vectorSteps.indexOf(vectorMinutes);
        applyVectorChange(idx < vectorSteps.length - 1 ? vectorSteps[idx + 1] : vectorSteps[vectorSteps.length - 1]);
        e.preventDefault(); return;
    }
    if (e.key === 'PageDown' && !e.ctrlKey && !e.shiftKey) {
        const idx = vectorSteps.indexOf(vectorMinutes);
        applyVectorChange(idx > 0 ? vectorSteps[idx - 1] : vectorSteps[0]);
        e.preventDefault(); return;
    }

    // Enter → execute command
    if (e.key === 'Enter' && !e.ctrlKey) { mcaExecute(); e.preventDefault(); return; }

    // Ctrl+Enter → newline in preview
    if (e.key === 'Enter' && e.ctrlKey) { mcaInsertChar('\n'); e.preventDefault(); return; }

    // Arrow keys
    if (e.key === 'ArrowLeft') {
        if (mca.cursor > 0) mca.cursor--;
        mcaRender(); e.preventDefault(); return;
    }
    if (e.key === 'ArrowRight') {
        if (mca.cursor < mca.text.length) mca.cursor++;
        mcaRender(); e.preventDefault(); return;
    }

    // Home / End / Ctrl+PgUp / Ctrl+PgDn
    if (e.key === 'Home' || (e.ctrlKey && e.key === 'PageUp')) {
        mca.cursor = 0; mcaRender(); e.preventDefault(); return;
    }
    if (e.key === 'End' || (e.ctrlKey && e.key === 'PageDown')) {
        mca.cursor = mca.text.length; mcaRender(); e.preventDefault(); return;
    }

    // Backspace / Delete
    if (e.key === 'Backspace') { mcaBackspace(); e.preventDefault(); return; }
    if (e.key === 'Delete') { mcaDelete(); e.preventDefault(); return; }

    // Insert → toggle overstrike/insert mode
    if (e.key === 'Insert') { mca.overstrike = !mca.overstrike; mcaRender(); e.preventDefault(); return; }

    // F-key shortcuts: initiate commands in MCA (CRC spec)
    const fKeyMap = {
        'F1':  'QF ', 'F2':  'QP ', 'F4': 'QX ', 'F5': 'QZ ',
        'F6':  'QU ', 'F7':  'QL ', 'F8': 'QQ ', 'F9': 'QB '
    };
    const fKeyShiftMap = {
        'F2': 'QD ', 'F7': 'WR ', 'F8': 'QR '
    };
    if (e.shiftKey && fKeyShiftMap[e.key]) {
        mcaClear();
        for (const ch of fKeyShiftMap[e.key]) mcaInsertChar(ch);
        e.preventDefault(); return;
    }
    if (!e.shiftKey && !e.ctrlKey && fKeyMap[e.key]) {
        mcaClear();
        for (const ch of fKeyMap[e.key]) mcaInsertChar(ch);
        e.preventDefault(); return;
    }

    // Printable characters → type into MCA (uppercase)
    if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
        mcaInsertChar(e.key.toUpperCase());
        e.preventDefault();
        return;
    }
});

// ════════════════════════════════════════════════════════════════════════════
// MCA & RA box drag/drop (click to pick up, click to drop)
// ════════════════════════════════════════════════════════════════════════════
let _boxDragging = null;
let _boxDragOffset = { x: 0, y: 0 };

// Anchor a box to its nearest horizontal + vertical edge (right/bottom when its center is in
// that half). Right/bottom-anchored boxes hold their edge on window resize (so they don't
// drift left/up) and grow inward with content — so a wide RA readout never limits how far
// right you can place it.
function applyEdgeAnchor(el, left, top, cRect, eRect) {
    if (left + eRect.width / 2 > cRect.width / 2) {
        el.style.right = Math.max(0, cRect.width - (left + eRect.width)) + 'px'; el.style.left = 'auto';
    } else { el.style.left = Math.max(0, left) + 'px'; el.style.right = 'auto'; }
    if (top + eRect.height / 2 > cRect.height / 2) {
        el.style.bottom = Math.max(0, cRect.height - (top + eRect.height)) + 'px'; el.style.top = 'auto';
    } else { el.style.top = Math.max(0, top) + 'px'; el.style.bottom = 'auto'; }
}

// anchor=true converts the final position to nearest-edge anchors (used on drop / layout /
// restore / resize). anchor=false keeps raw left/top for smooth live dragging.
function clampBox(el, anchor = true) {
    const container = el.parentElement;
    if (!container) return;
    const cRect = container.getBoundingClientRect();
    const eRect = el.getBoundingClientRect();
    if (eRect.width === 0 && eRect.height === 0) return;   // hidden/unmeasured — don't anchor to 0,0
    let left = eRect.left - cRect.left;
    let top = eRect.top - cRect.top;
    left = Math.max(0, Math.min(left, cRect.width - eRect.width));
    top = Math.max(0, Math.min(top, cRect.height - eRect.height));
    // Push away from any "no-overlap" sibling (MCA ↔ RA pairing). The first
    // siblingId that the element knows of wins; ties broken on the axis of
    // smallest penetration so dragging slides along the sibling's edge.
    const siblingId = el.dataset.noOverlapWith;
    if (siblingId) {
        const other = document.getElementById(siblingId);
        if (other && other !== el) {
            const oRect = other.getBoundingClientRect();
            const oLeft = oRect.left - cRect.left;
            const oTop = oRect.top - cRect.top;
            const overlapX = Math.min(left + eRect.width, oLeft + oRect.width)
                           - Math.max(left, oLeft);
            const overlapY = Math.min(top + eRect.height, oTop + oRect.height)
                           - Math.max(top, oTop);
            if (overlapX > 0 && overlapY > 0) {
                // Resolve along the smaller overlap axis. Pick the side with
                // more free space so the box stays on-screen.
                if (overlapX < overlapY) {
                    const pushLeft  = oLeft - eRect.width;
                    const pushRight = oLeft + oRect.width;
                    const fitsLeft  = pushLeft >= 0;
                    const fitsRight = pushRight + eRect.width <= cRect.width;
                    if (fitsLeft && (!fitsRight || (left + eRect.width / 2) < (oLeft + oRect.width / 2)))
                        left = pushLeft;
                    else if (fitsRight) left = pushRight;
                    else left = pushLeft;   // best effort — both sides clipped
                } else {
                    const pushUp   = oTop - eRect.height;
                    const pushDown = oTop + oRect.height;
                    const fitsUp   = pushUp >= 0;
                    const fitsDown = pushDown + eRect.height <= cRect.height;
                    if (fitsUp && (!fitsDown || (top + eRect.height / 2) < (oTop + oRect.height / 2)))
                        top = pushUp;
                    else if (fitsDown) top = pushDown;
                    else top = pushUp;
                }
                // Final clamp after push, in case the resolution moved us
                // outside the container.
                left = Math.max(0, Math.min(left, cRect.width - eRect.width));
                top  = Math.max(0, Math.min(top,  cRect.height - eRect.height));
            }
        }
    }
    if (anchor) {
        applyEdgeAnchor(el, left, top, cRect, eRect);
    } else {
        el.style.left = left + 'px';
        el.style.top = top + 'px';
        el.style.bottom = 'auto';
        el.style.right = 'auto';
    }
}

// Clamp into the container only when the box is actually poking outside it.
// Unlike clampBox this leaves an untouched box on its CSS bottom/right anchor,
// so a content-sized box keeps growing in the direction its anchor implies.
function clampIntoContainer(el) {
    const container = el.parentElement;
    if (!container) return false;
    const c = container.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (r.left >= c.left && r.top >= c.top && r.right <= c.right && r.bottom <= c.bottom) return false;
    const left = Math.max(0, Math.min(r.left - c.left, c.width - r.width));
    const top  = Math.max(0, Math.min(r.top - c.top,  c.height - r.height));
    el.style.left = left + 'px';
    el.style.top = top + 'px';
    el.style.right = 'auto';
    el.style.bottom = 'auto';
    return true;
}

// The MCA and RA are sized by their content (no scrollbars — see eram.css), so
// either can change size at any moment: a long QF/METAR readout widens and
// lengthens the RA, a wrapped feedback line grows the MCA upward. Re-run this
// on every size/viewport change to keep both fully inside #map-container and
// off each other.
const BOX_GAP = 4;
function layoutMcaRa() {
    const mca = document.getElementById('mca');
    const ra = document.getElementById('ra');
    if (!mca || !ra) return;
    if (_boxDragging === mca || _boxDragging === ra) return;  // don't fight a drag
    // MCA is the anchor box — it's kept on-screen but never moved for the RA.
    if (mca.style.display !== 'none') clampIntoContainer(mca);
    if (ra.style.display === 'none') return;
    if (ra.dataset.dragged === '1') {
        // Re-apply the user's placed edge anchor first, then clamp. Because the RA is
        // anchored to its nearest edge (right/bottom when placed there), a shorter/taller
        // readout grows inward from that edge instead of ratcheting the box across the map.
        if (ra.dataset.homePos) {
            try { applyStoredAnchor(ra, JSON.parse(ra.dataset.homePos)); } catch (e) {}
        }
        clampBox(ra);               // keep it inside the display and off the MCA
        return;
    }
    // Undragged default: right-aligned with the MCA and sitting directly on
    // top of it, so the RA grows upward and can't cover the MCA no matter how
    // tall either box gets.
    const c = ra.parentElement.getBoundingClientRect();
    const m = mca.getBoundingClientRect();
    ra.style.left = 'auto';
    ra.style.top = 'auto';
    if (mca.style.display === 'none' || m.width === 0) {
        ra.style.right = '30px';
        ra.style.bottom = '30px';
    } else {
        ra.style.right = Math.max(0, c.right - m.right) + 'px';
        ra.style.bottom = Math.max(0, c.bottom - m.top + BOX_GAP) + 'px';
    }
    clampIntoContainer(ra);
}

let _boxLayoutQueued = false;
function scheduleBoxLayout() {
    if (_boxLayoutQueued) return;
    _boxLayoutQueued = true;
    requestAnimationFrame(() => { _boxLayoutQueued = false; layoutMcaRa(); });
}

function saveBoxPosition(el) {
    const key = 'boxPos_' + el.id;
    el.dataset.dragged = '1';
    // clampBox already set nearest-edge anchors (some of left/right/top/bottom are 'auto').
    // Store all four so the box holds its edge on resize and re-applies to the same spot.
    const pos = { left: el.style.left, right: el.style.right, top: el.style.top, bottom: el.style.bottom };
    el.dataset.homePos = JSON.stringify(pos);
    localStorage.setItem(key, JSON.stringify(pos));
}

function applyStoredAnchor(el, pos) {
    el.style.left = pos.left || 'auto';
    el.style.right = pos.right || 'auto';
    el.style.top = pos.top || 'auto';
    el.style.bottom = pos.bottom || 'auto';
}

function restoreBoxPosition(el) {
    const key = 'boxPos_' + el.id;
    const saved = localStorage.getItem(key);
    if (saved) {
        try {
            const pos = JSON.parse(saved);   // new format has edge anchors; old had only {left, top}
            applyStoredAnchor(el, pos);
            const placed = (pos.left && pos.left !== 'auto') || (pos.right && pos.right !== 'auto');
            if (placed) { el.dataset.dragged = '1'; el.dataset.homePos = JSON.stringify(pos); }
        } catch(e) {}
    }
    // Clamp to viewport on restore (handles window resize since last save).
    // Only a box the user actually placed gets pinned to explicit left/top —
    // everything else keeps its CSS anchor so it can still grow with content.
    requestAnimationFrame(() => {
        if (el.dataset.dragged === '1') clampBox(el); else clampIntoContainer(el);
    });
}

function dropBox() {
    if (!_boxDragging) return;
    clampBox(_boxDragging);
    saveBoxPosition(_boxDragging);
    _boxDragging.classList.remove('box-dragging');
    _boxDragging = null;
}

function setupBoxDrag(el, handleEl) {
    restoreBoxPosition(el);
    (handleEl || el).addEventListener('mousedown', e => {
        if (e.button !== 0) return;
        e.stopPropagation();

        if (_boxDragging === el) {
            // Already dragging this box → drop it
            dropBox();
            return;
        }
        // Drop any currently dragged box
        if (_boxDragging) dropBox();
        // Pick up this box
        _boxDragging = el;
        el.dataset.dragged = '1';
        el.classList.add('box-dragging');
        const rect = el.getBoundingClientRect();
        _boxDragOffset = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    });
}

document.addEventListener('mousemove', e => {
    if (!_boxDragging) return;
    // Apply the new mouse position, then defer to clampBox for boundary +
    // sibling no-overlap resolution. clampBox reads getBoundingClientRect
    // which means we must commit the desired position first, then clamp.
    const container = _boxDragging.parentElement;
    const cRect = container.getBoundingClientRect();
    let left = e.clientX - cRect.left - _boxDragOffset.x;
    let top  = e.clientY - cRect.top  - _boxDragOffset.y;
    _boxDragging.style.left = left + 'px';
    _boxDragging.style.top = top + 'px';
    _boxDragging.style.bottom = 'auto';
    _boxDragging.style.right = 'auto';
    clampBox(_boxDragging, false);   // raw left/top while dragging; edge-anchor on drop
});

// Click outside the dragged box → drop it
document.addEventListener('mousedown', e => {
    if (_boxDragging && e.button === 0 && !_boxDragging.contains(e.target)) {
        dropBox();
    }
});

// Re-clamp on window resize
window.addEventListener('resize', () => {
    const poMenu = document.getElementById('po-menu');
    if (poMenu.style.display !== 'none') clampBox(poMenu);
    const altimMenu = document.getElementById('altim-menu');
    if (altimMenu.style.display !== 'none') clampBox(altimMenu);
    clampBox(document.getElementById('time-view'));
    const fm = document.getElementById('field-menu');
    if (fm.style.display !== 'none') clampBox(fm);
    scheduleBoxLayout();
});

setupBoxDrag(document.getElementById('mca'));
setupBoxDrag(document.getElementById('ra'));

// MCA and RA never overlap (owner's rule 2026-12-21; the manual is silent). A drag is pushed
// clear in clampBox; this also catches either view growing into the other (new RA lines, WIDTH,
// FONT, PA LINES), by moving the RA clear of the MCA.
function keepMcaRaApart() {
    const mca = document.getElementById('mca'), ra = document.getElementById('ra');
    if (!mca || !ra || ra.offsetParent === null || mca.offsetParent === null || _boxDragging) return;
    const a = mca.getBoundingClientRect(), b = ra.getBoundingClientRect();
    if (a.width && b.width && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) clampBox(ra);
}
if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(() => requestAnimationFrame(keepMcaRaApart));
    ro.observe(document.getElementById('mca'));
    ro.observe(document.getElementById('ra'));
}

// ── View stack (TI 6110.101 2.3, 1.2.6.3; TI 6110.100 6.2) ──────────────
// ERAM views overlap freely and sit in one stack: a click in a view raises it, the RA is
// raised when a message is written to it, and the MCA when a key is typed into it. Nothing is
// pinned on top. Views stay inside the situation display (clampBox) but may cover toolbars.
// z-index runs 1000 + stack position, below pop-up menus (1100).
const _viewStack = [];
function raiseView(el) {
    if (!el) return;
    const i = _viewStack.indexOf(el);
    if (i >= 0) _viewStack.splice(i, 1);
    _viewStack.push(el);
    _viewStack.forEach((v, k) => { v.style.zIndex = String(1000 + k); });
}
function stackView(el) {
    if (!el || _viewStack.includes(el)) return;
    _viewStack.unshift(el);
    _viewStack.forEach((v, k) => { v.style.zIndex = String(1000 + k); });
    el.addEventListener('mousedown', () => raiseView(el), true);
}
stackView(document.getElementById('mca'));
stackView(document.getElementById('ra'));
new MutationObserver(() => {
    const rc = document.getElementById('ra-content');
    if (rc && rc.textContent.trim()) raiseView(document.getElementById('ra'));
}).observe(document.getElementById('ra-content'), { childList: true, characterData: true, subtree: true });

// ── MCA and RA view menus (TI 6110.100 6.1.1, Fig 6-2; 6.2, Fig 6-6) ──
// Middle-click either view for its menu. WIDTH switches 30/50 (MCA) or 25/50 (RA); FONT 1-3 and
// BRIGHT 0-100 (steps of 2) go down on a left click and up on a middle click; PA LINES (MCA) the
// same; CLEAR (RA) empties the RA. Sizes and defaults are shared with the EDST (EramMca.viewStyle).
const _mcaRaView = (() => {
    const KEY = 'eram-mcara-view';
    let cfg;
    try { cfg = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { cfg = null; }
    cfg = {
        mca: Object.assign({}, EramMca.VIEW_DEFAULTS.mca, cfg && cfg.mca),
        ra: Object.assign({}, EramMca.VIEW_DEFAULTS.ra, cfg && cfg.ra),
    };
    const mcaEl = document.getElementById('mca'), raEl = document.getElementById('ra');
    function apply() {
        const ms = EramMca.viewStyle(cfg.mca), rs = EramMca.viewStyle(cfg.ra);
        Object.assign(mcaEl.style, { fontSize: ms.fontSize, width: ms.width, filter: ms.filter });
        document.getElementById('mca-preview').style.minHeight = ms.paMinHeight;
        Object.assign(raEl.style, { fontSize: rs.fontSize, width: rs.width, maxWidth: 'calc(100vw - 60px)', filter: rs.filter });
        scheduleBoxLayout();
    }
    function save() { try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch { /* private mode */ } }
    let menu = null, menuFor = null;
    function close() { if (menu) menu.remove(); menu = null; menuFor = null; }
    function rows(id) {
        const c = cfg[id];
        const out = [];
        if (id === 'mca') out.push({ label: `PA LINES ${c.paLines}`, step: (d) => { c.paLines = Math.max(2, Math.min(30, c.paLines + d)); } });
        const ws = id === 'mca' ? [30, 50] : [25, 50];
        out.push({ label: `WIDTH ${c.width}`, step: () => { c.width = c.width === ws[0] ? ws[1] : ws[0]; } });
        out.push({ label: `FONT ${c.font}`, step: (d) => { c.font = Math.max(1, Math.min(3, c.font + d)); } });
        out.push({ label: `BRIGHT ${c.bright}`, step: (d) => { c.bright = Math.max(0, Math.min(100, c.bright + 2 * d)); } });
        if (id === 'ra') out.push({ label: 'CLEAR', step: () => { document.getElementById('ra-content').textContent = ''; } });
        return out;
    }
    function open(id, x, y) {
        close();
        menuFor = id;
        menu = document.createElement('div');
        menu.className = 'mcara-vmenu';
        const draw = () => {
            menu.innerHTML = `<div class="mcara-vmenu-title"><span>${id === 'mca' ? 'MCA' : 'RA'}</span><span class="mcara-vmenu-x">X</span></div>`
                + rows(id).map((r, i) => `<div class="mcara-vmenu-row" data-i="${i}">${r.label}</div>`).join('');
        };
        draw();
        const act = (e, d) => {
            if (e.target.closest('.mcara-vmenu-x')) { close(); return; }
            const row = e.target.closest('.mcara-vmenu-row');
            if (!row) return;
            rows(id)[+row.dataset.i].step(d);
            save(); apply(); draw();
        };
        menu.addEventListener('mousedown', (e) => { e.stopPropagation(); if (e.button === 1) e.preventDefault(); });
        menu.addEventListener('click', (e) => { e.stopPropagation(); act(e, -1); });
        menu.addEventListener('auxclick', (e) => { if (e.button !== 1) return; e.preventDefault(); e.stopPropagation(); act(e, 1); });
        document.body.appendChild(menu);
        const r = menu.getBoundingClientRect();
        menu.style.left = Math.max(0, Math.min(innerWidth - r.width, x)) + 'px';
        menu.style.top = Math.max(0, Math.min(innerHeight - r.height, y)) + 'px';
    }
    for (const [id, el] of [['mca', mcaEl], ['ra', raEl]]) {
        el.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
        el.addEventListener('auxclick', (e) => {
            if (e.button !== 1) return;
            e.preventDefault(); e.stopPropagation();
            if (menuFor === id) close(); else open(id, e.clientX, e.clientY);
        });
    }
    document.addEventListener('mousedown', (e) => { if (menu && !menu.contains(e.target)) close(); });
    apply();
    return { apply, close, cfg };
})();
// Either box changing size (new RA readout, wrapped MCA feedback, UI scale
// change, box hidden/shown) re-runs the layout.
if (window.ResizeObserver) {
    const boxRo = new ResizeObserver(() => scheduleBoxLayout());
    boxRo.observe(document.getElementById('mca'));
    boxRo.observe(document.getElementById('ra'));
}
scheduleBoxLayout();
setupBoxDrag(document.getElementById('po-menu'), document.getElementById('po-menu-title'));
setupBoxDrag(document.getElementById('altim-menu'), document.getElementById('altim-menu-title'));
setupBoxDrag(document.getElementById('wx-menu'), document.getElementById('wx-menu-title'));
setupBoxDrag(document.getElementById('beacon-menu'), document.getElementById('beacon-menu-title'));
setupBoxDrag(document.getElementById('crr-menu'), document.getElementById('crr-menu-title'));
['altim-menu', 'wx-menu', 'crr-menu'].forEach((id) => stackView(document.getElementById(id)));

// Point-out menu: close button (left + middle click)
document.getElementById('po-menu-close').addEventListener('click', (e) => {
    e.stopPropagation();
    closePointoutMenu();
});
document.getElementById('po-menu-close').addEventListener('auxclick', (e) => {
    if (e.button === 1) { e.preventDefault(); e.stopPropagation(); closePointoutMenu(); }
});
// Point-out menu: middle-click title bar → close menu
document.getElementById('po-menu-title').addEventListener('auxclick', (e) => {
    if (e.button === 1) { e.preventDefault(); e.stopPropagation(); closePointoutMenu(); }
});

// Altimeter menu: close button (left + middle click)
document.getElementById('altim-menu-close').addEventListener('mousedown', (e) => {
    e.stopPropagation();  // Prevent drag initiation
});
document.getElementById('altim-menu-close').addEventListener('click', (e) => {
    e.stopPropagation();
    closeAltimeterMenu();
});
document.getElementById('altim-menu-close').addEventListener('auxclick', (e) => {
    if (e.button === 1) { e.preventDefault(); e.stopPropagation(); closeAltimeterMenu(); }
});
// Altimeter menu: middle-click title bar → close menu
document.getElementById('altim-menu-title').addEventListener('auxclick', (e) => {
    if (e.button === 1) { e.preventDefault(); e.stopPropagation(); closeAltimeterMenu(); }
});

// Weather menu: close button (left + middle click)
document.getElementById('wx-menu-close').addEventListener('mousedown', (e) => {
    e.stopPropagation();  // Prevent drag initiation
});
document.getElementById('wx-menu-close').addEventListener('click', (e) => {
    e.stopPropagation();
    closeWeatherMenu();
});
document.getElementById('wx-menu-close').addEventListener('auxclick', (e) => {
    if (e.button === 1) { e.preventDefault(); e.stopPropagation(); closeWeatherMenu(); }
});
// Weather menu: middle-click title bar → open rows popup
document.getElementById('wx-menu-title').addEventListener('auxclick', (e) => {
    if (e.button === 1) {
        e.preventDefault();
        e.stopPropagation();
        openWxRowsPopup(e);
    }
});

// Beacon menu: close button (left + middle click)
document.getElementById('beacon-menu-close').addEventListener('mousedown', (e) => {
    e.stopPropagation();
});
document.getElementById('beacon-menu-close').addEventListener('click', (e) => {
    e.stopPropagation();
    closeBeaconMenu();
});
document.getElementById('beacon-menu-close').addEventListener('auxclick', (e) => {
    if (e.button === 1) { e.preventDefault(); e.stopPropagation(); closeBeaconMenu(); }
});
// Beacon menu: middle-click title bar → open rows popup
document.getElementById('beacon-menu-title').addEventListener('auxclick', (e) => {
    if (e.button === 1) {
        e.preventDefault();
        e.stopPropagation();
        openBeaconRowsPopup(e);
    }
});

// Beacon codes state
const beaconCodes = new Map();  // code → { manual: boolean }
let beaconMenuOpen = false;
let beaconVisibleRows = 8;  // Default 8 rows
let beaconRowsPopupOpen = false;

function updateBeaconMenuBody() {
    const body = document.getElementById('beacon-menu-body');

    try {
        // Collect all unique squawk codes from owned tracks (regardless of handoff status)
        const allCodes = new Set();

        for (const [, flight] of flights) {
            if (flight.squawk) {
                const cls = classifyTrack(flight);
                // Show tracks you own ('own' class or 'ho' in handoff)
                if (cls === 'own' || cls === 'ho') {
                    allCodes.add(flight.squawk);
                }
            }
        }

        // Add manually tracked codes
        for (const code of beaconCodes.keys()) {
            allCodes.add(code);
        }

        if (allCodes.size === 0) {
            body.innerHTML = '<div style="color:#888; font-size:11px; text-align:center; margin-right:16px;">No code</div>';
            body.style.display = 'flex';
            body.style.alignItems = 'center';
            body.style.justifyContent = 'center';
            body.style.flexDirection = 'column';
            return;
        }
        body.style.display = 'block';

        // Sort codes and display
        const sortedCodes = Array.from(allCodes).sort();
        let html = '';
        for (const code of sortedCodes) {
            const isManual = beaconCodes.has(code);
            const suffix = isManual ? '.' : '';
            html += `<div class="beacon-entry">${code}${suffix}</div>`;
        }
        body.innerHTML = html;
    } catch (e) {
        console.error('Error updating beacon menu:', e);
        body.innerHTML = '<div style="color:#888; font-size:11px; text-align:center; margin-right:16px;">Error</div>';
    }
}

function openBeaconMenu() {
    beaconMenuOpen = true;
    const menu = document.getElementById('beacon-menu');
    updateBeaconMenuBody();

    const savedPos = localStorage.getItem('boxPos_beacon-menu');
    if (!savedPos) {
        menu.style.left = 'auto';
        menu.style.right = '20px';
        menu.style.top = '150px';
        menu.style.bottom = 'auto';
    } else {
        try {
            const pos = JSON.parse(savedPos);
            if (pos.left) menu.style.left = pos.left;
            if (pos.top) { menu.style.top = pos.top; menu.style.bottom = 'auto'; menu.style.right = 'auto'; }
            requestAnimationFrame(() => clampBox(menu));
        } catch(e) {
            menu.style.left = 'auto';
            menu.style.right = '20px';
            menu.style.top = '150px';
            menu.style.bottom = 'auto';
        }
    }

    menu.style.display = 'block';
    updateBeaconButtonState();
}

function closeBeaconMenu() {
    beaconMenuOpen = false;
    document.getElementById('beacon-menu').style.display = 'none';
    if (beaconUpdateInterval) {
        clearInterval(beaconUpdateInterval);
        beaconUpdateInterval = null;
    }
    updateBeaconButtonState();
}

function updateBeaconButtonState() {
    const buttons = document.querySelectorAll('.tb-btn');
    for (const btn of buttons) {
        const label = btn.querySelector('.tb-label');
        if (label && label.textContent.includes('CODE')) {
            btn.classList.toggle('tb-toggle-on', beaconMenuOpen);
        }
    }
}

function openBeaconRowsPopup(event) {
    if (beaconRowsPopupOpen) {
        closeBeaconRowsPopup();
        return;
    }

    const popup = document.getElementById('beacon-rows-popup');
    document.getElementById('beacon-rows-display').textContent = beaconVisibleRows;

    const menu = document.getElementById('beacon-menu');
    const title = document.getElementById('beacon-menu-title');
    popup.style.left = menu.offsetLeft + 'px';
    popup.style.top = (menu.offsetTop + title.offsetHeight) + 'px';
    popup.style.display = 'block';
    beaconRowsPopupOpen = true;
}

function setBeaconVisibleRows(rows) {
    beaconVisibleRows = Math.max(2, Math.min(15, rows));
    const body = document.getElementById('beacon-menu-body');
    body.style.maxHeight = (beaconVisibleRows * 18) + 'px';
    document.getElementById('beacon-rows-display').textContent = beaconVisibleRows;
}

function closeBeaconRowsPopup() {
    document.getElementById('beacon-rows-popup').style.display = 'none';
    beaconRowsPopupOpen = false;
}

let beaconUpdateInterval = null;

// Weather menu: rows popup
let wxRowsPopupOpen = false;
let wxVisibleRows = 8;  // Default 8 rows

function openWxRowsPopup(event) {
    if (wxRowsPopupOpen) {
        closeWxRowsPopup();
        return;
    }

    const popup = document.getElementById('wx-rows-popup');
    document.getElementById('wx-rows-display').textContent = wxVisibleRows;

    // Position popup below the title
    const menu = document.getElementById('wx-menu');
    const title = document.getElementById('wx-menu-title');
    popup.style.left = menu.offsetLeft + 'px';
    popup.style.top = (menu.offsetTop + title.offsetHeight) + 'px';
    popup.style.display = 'block';
    wxRowsPopupOpen = true;
}

function setWxVisibleRows(rows) {
    wxVisibleRows = Math.max(2, Math.min(15, rows));
    const body = document.getElementById('wx-menu-body');
    body.style.maxHeight = (wxVisibleRows * 18) + 'px';
    document.getElementById('wx-rows-display').textContent = wxVisibleRows;
}

function closeWxRowsPopup() {
    document.getElementById('wx-rows-popup').style.display = 'none';
    wxRowsPopupOpen = false;
}

// Rows popup buttons
document.getElementById('wx-rows-minus').addEventListener('click', (e) => {
    e.stopPropagation();
    setWxVisibleRows(wxVisibleRows - 1);
});

document.getElementById('wx-rows-plus').addEventListener('click', (e) => {
    e.stopPropagation();
    setWxVisibleRows(wxVisibleRows + 1);
});

// Close popup on outside click
document.addEventListener('click', (e) => {
    if (wxRowsPopupOpen && !e.target.closest('#wx-rows-popup') && !e.target.closest('#wx-menu-title')) {
        closeWxRowsPopup();
    }
});

// Weather menu: custom scroll controls
document.getElementById('wx-scroll-up').addEventListener('click', (e) => {
    e.stopPropagation();
    const body = document.getElementById('wx-menu-body');
    body.scrollTop = Math.max(0, body.scrollTop - 16);
});

document.getElementById('wx-scroll-down').addEventListener('click', (e) => {
    e.stopPropagation();
    const body = document.getElementById('wx-menu-body');
    body.scrollTop = Math.min(body.scrollHeight - body.clientHeight, body.scrollTop + 16);
});

// Beacon menu: custom scroll controls
document.getElementById('beacon-scroll-up').addEventListener('click', (e) => {
    e.stopPropagation();
    const body = document.getElementById('beacon-menu-body');
    body.scrollTop = Math.max(0, body.scrollTop - 16);
});

document.getElementById('beacon-scroll-down').addEventListener('click', (e) => {
    e.stopPropagation();
    const body = document.getElementById('beacon-menu-body');
    body.scrollTop = Math.min(body.scrollHeight - body.clientHeight, body.scrollTop + 16);
});

// Beacon rows popup buttons
document.getElementById('beacon-rows-minus').addEventListener('click', (e) => {
    e.stopPropagation();
    setBeaconVisibleRows(beaconVisibleRows - 1);
});

document.getElementById('beacon-rows-plus').addEventListener('click', (e) => {
    e.stopPropagation();
    setBeaconVisibleRows(beaconVisibleRows + 1);
});

// Close beacon rows popup on outside click
document.addEventListener('click', (e) => {
    if (beaconRowsPopupOpen && !e.target.closest('#beacon-rows-popup') && !e.target.closest('#beacon-menu-title')) {
        closeBeaconRowsPopup();
    }
});

// CRR menu: close button
document.getElementById('crr-menu-close').addEventListener('mousedown', (e) => {
    e.stopPropagation();
});
document.getElementById('crr-menu-close').addEventListener('click', (e) => {
    e.stopPropagation();
    closeCrrMenu();
});
document.getElementById('crr-menu-close').addEventListener('auxclick', (e) => {
    if (e.button === 1) { e.preventDefault(); e.stopPropagation(); closeCrrMenu(); }
});
// CRR menu: middle-click title bar → toggle color selector
document.getElementById('crr-menu-title').addEventListener('auxclick', (e) => {
    if (e.button === 1) { e.preventDefault(); e.stopPropagation(); toggleCrrColorSelector(); }
});

// Close CRR popups on outside click
document.addEventListener('click', (e) => {
    if (crrGroupDeletePopupOpen && !e.target.closest('#crr-group-delete-popup')) {
        closeCrrGroupDeletePopup();
    }
    if (crrAircraftDeletePopupOpen && !e.target.closest('#crr-aircraft-delete-popup')) {
        closeCrrAircraftDeletePopup();
    }
});

// CRR menu body event delegation
document.addEventListener('click', (e) => {
    const labelEl = e.target.closest('[data-group]');
    if (labelEl && labelEl.closest('#crr-menu-body')) {
        const label = labelEl.dataset.group;
        e.stopPropagation();
        const mcaInput = document.getElementById('mca-mobile-input');
        if (mcaInput) {
            mcaInput.value = `LF ${label} `;
            mcaInput.focus();
            mcaInput.dispatchEvent(new Event('input', { bubbles: true }));
        }
    }
});

document.addEventListener('auxclick', (e) => {
    const labelEl = e.target.closest('[data-group]');
    if (labelEl && labelEl.closest('#crr-menu-body') && e.button === 1) {
        // Check if it's an aircraft row or group label
        if (labelEl.classList.contains('crr-aircraft')) {
            // Aircraft middle-click
            e.preventDefault();
            e.stopPropagation();
            const label = labelEl.dataset.group;
            const gufi = labelEl.dataset.gufi;
            const callsign = labelEl.dataset.callsign;
            openCrrAircraftDeletePopup(label, gufi, callsign, e);
        } else if (labelEl.classList.contains('crr-group-label')) {
            // Group label middle-click
            const label = labelEl.dataset.group;
            e.preventDefault();
            e.stopPropagation();
            openCrrGroupDeletePopup(label, e);
        }
    }
});

// Aircraft left/middle-click handler
document.addEventListener('click', (e) => {
    const aircraftEl = e.target.closest('.crr-aircraft');
    if (aircraftEl && aircraftEl.closest('#crr-menu-body')) {
        const label = aircraftEl.dataset.group;
        const gufi = aircraftEl.dataset.gufi;
        const callsign = aircraftEl.dataset.callsign;
        e.stopPropagation();
        openCrrAircraftDeletePopup(label, gufi, callsign, e);
    }
});

// CRR group delete button (X) click handler
document.addEventListener('click', (e) => {
    const deleteBtn = e.target.closest('.crr-group-label-delete');
    if (deleteBtn && deleteBtn.closest('#crr-menu-body')) {
        const label = deleteBtn.dataset.delete;
        e.stopPropagation();
        deleteCrrGroup(label, e);
    }
});

// Point-out menu: sector row click handler (shared for left + middle click)
function handlePoSectorClick(e) {
    const row = e.target.closest('.po-sector-row');
    if (!row) return;
    e.stopPropagation();
    const gufi = row.dataset.gufi;
    const role = row.dataset.role;
    const f = flights.get(gufi);
    if (!f) return;
    const isAcked = pointoutAcked.has(gufi);

    if (role === 'receiver' && !isAcked) {
        // CRC spec: click sector → cyan/boxed changes to white/unboxed → then P removed
        // Brief visual transition before clearing (all sectors acked = P removed from FDB)
        pointoutAcked.add(gufi);
        invalidateMarker(gufi);
        const poInfo2 = getPointoutIndicator(f);
        if (poInfo2) updatePointoutMenuBody(f, poInfo2);
        mca.feedback = [
            { type: 'ok', text: 'ACCEPT \u2014 ACKNOWLEDGE PO' },
            { type: 'info', text: f.callsign || '???' }
        ];
        mcaRender();
        setTimeout(() => {
            f.pointoutOriginatingUnit = null;
            f.pointoutReceivingUnit = null;
            pointoutAcked.delete(gufi);
            invalidateMarker(gufi);
            closePointoutMenu();
        }, 300);
    } else if (role === 'receiver' && isAcked) {
        // Already acked → remove from display, clear PO
        f.pointoutOriginatingUnit = null;
        f.pointoutReceivingUnit = null;
        pointoutAcked.delete(gufi);
        invalidateMarker(gufi);
        closePointoutMenu();
    } else if (role === 'originator' && !isAcked) {
        // Originator clicks pending sector → simulate remote ack (P→A on line 0)
        pointoutAcked.add(gufi);
        invalidateMarker(gufi);
        // Update menu in place (stays open, now shows white/unboxed)
        const poInfo = getPointoutIndicator(f);
        if (poInfo) updatePointoutMenuBody(f, poInfo);
    } else if (role === 'originator' && isAcked) {
        // Originator clicks acked sector → clear PO, close menu
        pointoutAcked.delete(gufi);
        f.pointoutOriginatingUnit = null;
        f.pointoutReceivingUnit = null;
        invalidateMarker(gufi);
        closePointoutMenu();
    }
}
document.getElementById('po-menu-body').addEventListener('click', handlePoSectorClick);
document.getElementById('po-menu-body').addEventListener('auxclick', (e) => {
    if (e.button === 1) { e.preventDefault(); handlePoSectorClick(e); }
});

// ════════════════════════════════════════════════════════════════════════════
// Checklist Menus (POS CHECK, EMERG CHECK)
// ════════════════════════════════════════════════════════════════════════════
const CHECKLISTS = {
    'pos': {
        title: 'POS CHECK',
        items: [
            'SIAS',
            'TRAFFIC MANAGEMENT INITIATIVES',
            'SPECIAL USE AIRSPACE/SPECIAL ACTIVITIES',
            'WEATHER/RIDES/ALTIMETERS',
            'SURROUNDING AIRSPACE CONFIGURATIONS',
            'TRAFFIC AND COMMUNICATION STATUS',
        ]
    },
    'emerg': {
        title: 'EMERG CHECK',
        items: [
            'AIRCRAFT CALLSIGN AND TYPE',
            'NATURE OF EMERGENCY',
            'PILOTS INTENTIONS',
            '',  // separator line
            'FUEL REMAINING IN TIME',
            'NUMBER OF PEOPLE ON BOARD',
            'POINT OF DEPARTURE AND DESTINATION',
            '',  // separator line
            'OTHER PERTINENT INFORMATION',
        ]
    }
};

let checklistState = {};  // type → Set of checked item indices
let currentChecklistOpen = null;  // track which checklist is currently open

function openChecklist(type, clientX, clientY) {
    const checklist = CHECKLISTS[type];
    if (!checklist) return;

    // Initialize checked state if needed
    if (!checklistState[type]) {
        checklistState[type] = new Set();
    }

    const menu = document.getElementById('checklist-menu');
    document.getElementById('checklist-menu-title-text').textContent = checklist.title;
    currentChecklistOpen = type;

    let html = '';
    for (let i = 0; i < checklist.items.length; i++) {
        const item = checklist.items[i];
        if (item === '') {
            // Separator line
            html += `<div class="checklist-separator"></div>`;
        } else {
            const isChecked = checklistState[type].has(i);
            html += `<div class="checklist-item${isChecked ? ' checked' : ''}" data-type="${type}" data-index="${i}">${item}</div>`;
        }
    }
    document.getElementById('checklist-menu-body').innerHTML = html;

    // Try to restore saved position, otherwise use provided coordinates
    const container = document.getElementById('map-container');
    const cRect = container.getBoundingClientRect();
    const savedPos = localStorage.getItem(`checklist-pos-${type}`);

    if (savedPos) {
        const pos = JSON.parse(savedPos);
        menu.style.left = pos.left + 'px';
        menu.style.top = pos.top + 'px';
    } else {
        menu.style.left = (clientX - cRect.left + 10) + 'px';
        menu.style.top = (clientY - cRect.top - 10) + 'px';
    }

    menu.style.right = 'auto';
    menu.style.bottom = 'auto';
    menu.style.display = 'block';
    requestAnimationFrame(() => clampBox(menu));
}

function closeChecklist() {
    const menu = document.getElementById('checklist-menu');

    // Save current position
    if (currentChecklistOpen && menu.style.display !== 'none') {
        const left = parseInt(menu.style.left);
        const top = parseInt(menu.style.top);
        localStorage.setItem(`checklist-pos-${currentChecklistOpen}`, JSON.stringify({ left, top }));
    }

    menu.style.display = 'none';
    currentChecklistOpen = null;

    // Update toolbar button state immediately and persistently
    const updateChecklistButtons = () => {
        const allButtons = document.querySelectorAll('.tb-btn');
        allButtons.forEach(btn => {
            const labels = btn.querySelectorAll('.tb-label');
            labels.forEach(label => {
                const text = label.textContent || '';
                if ((text.includes('POS') && text.includes('CHECK')) ||
                    (text.includes('EMERG') && text.includes('CHECK'))) {
                    btn.classList.remove('tb-toggle-on');
                }
            });
        });
    };

    // Update immediately
    updateChecklistButtons();

    // Also update on next frame to ensure it sticks
    requestAnimationFrame(updateChecklistButtons);
}

document.getElementById('checklist-menu-close').addEventListener('click', (e) => {
    e.stopPropagation();
    e.preventDefault();
    closeChecklist();
});

document.getElementById('checklist-menu-close').addEventListener('mousedown', (e) => {
    e.stopPropagation();
    e.preventDefault();
});

document.getElementById('checklist-menu-body').addEventListener('click', (e) => {
    const item = e.target.closest('.checklist-item');
    if (!item) return;

    const type = item.dataset.type;
    const index = parseInt(item.dataset.index);

    if (!checklistState[type]) checklistState[type] = new Set();

    if (checklistState[type].has(index)) {
        checklistState[type].delete(index);
        item.classList.remove('checked');
    } else {
        checklistState[type].add(index);
        item.classList.add('checked');
    }
});

setupBoxDrag(document.getElementById('checklist-menu'), document.getElementById('checklist-menu-title'));
stackView(document.getElementById('checklist-menu'));

// Close checklist when clicking outside
document.addEventListener('mousedown', e => {
    const cm = document.getElementById('checklist-menu');
    if (cm.style.display !== 'none' && !cm.contains(e.target)) closeChecklist();
});

// ════════════════════════════════════════════════════════════════════════════
// Zulu Time View
// ════════════════════════════════════════════════════════════════════════════
setupBoxDrag(document.getElementById('time-view'));
stackView(document.getElementById('time-view'));
// During replay the clock shows the REPLAY time (Zulu), so it matches what's on the scope;
// it tracks replayCurrentTime (which freezes when paused). Live shows wall-clock Zulu.
function clockNow() {
    if (replayActive && replayCurrentTime) {
        const d = new Date(replayCurrentTime);
        if (!isNaN(d)) return d;
    }
    return new Date();
}
function renderClock() {
    const now = clockNow();
    const hh = String(now.getUTCHours()).padStart(2, '0');
    const mm = String(now.getUTCMinutes()).padStart(2, '0');
    const ss = String(now.getUTCSeconds()).padStart(2, '0');
    document.getElementById('time-view').textContent = `${hh}${mm} ${ss}`;
}
setInterval(renderClock, 1000);
renderClock();  // immediate
// Middle-click toggles border
document.getElementById('time-view').addEventListener('auxclick', e => {
    if (e.button === 1) { e.preventDefault(); e.currentTarget.classList.toggle('bordered'); }
});

// ════════════════════════════════════════════════════════════════════════════
// Field Menus (Altitude, Heading, Speed, Free Text)
// ════════════════════════════════════════════════════════════════════════════
let fieldMenuGufi = null;
let fieldMenuType = null;  // 'alt' | 'hdg' | 'spd' | 'txt'

function closeFieldMenu() {
    fieldMenuGufi = null;
    fieldMenuType = null;
    document.getElementById('field-menu').style.display = 'none';
}

function openFieldMenu(gufi, type, clientX, clientY, bodyHtml) {
    closeFieldMenu();
    closePointoutMenu();
    const f = flights.get(gufi);
    if (!f) return;
    fieldMenuGufi = gufi;
    fieldMenuType = type;
    const menu = document.getElementById('field-menu');
    document.getElementById('fm-cs').textContent = f.callsign || '???';
    document.getElementById('fm-body').innerHTML = bodyHtml;
    // Position near click
    const container = document.getElementById('map-container');
    const cRect = container.getBoundingClientRect();
    menu.style.left = (clientX - cRect.left + 10) + 'px';
    menu.style.top = (clientY - cRect.top - 10) + 'px';
    menu.style.right = 'auto';
    menu.style.bottom = 'auto';
    menu.style.display = 'block';
    requestAnimationFrame(() => clampBox(menu));
}

setupBoxDrag(document.getElementById('field-menu'), document.getElementById('fm-title'));
document.getElementById('fm-close').addEventListener('click', e => { e.stopPropagation(); closeFieldMenu(); });
document.getElementById('fm-close').addEventListener('auxclick', e => {
    if (e.button === 1) { e.preventDefault(); e.stopPropagation(); closeFieldMenu(); }
});
document.getElementById('fm-title').addEventListener('auxclick', e => {
    if (e.button === 1) { e.preventDefault(); e.stopPropagation(); closeFieldMenu(); }
});
// Close field menu when clicking anywhere outside it
document.addEventListener('mousedown', e => {
    const fm = document.getElementById('field-menu');
    if (fm.style.display !== 'none' && !fm.contains(e.target)) closeFieldMenu();
});

// ── Helpers: directly set local state (bypass ownership checks) ──
function menuSetAlt(gufi, fl) {
    const f = flights.get(gufi);
    if (!f) return;
    const feet = parseInt(fl) * 100;
    localAssignedAlt.set(gufi, { feet, rules: null, block: null, serverVal: f.assignedAltitude ?? null });
    invalidateMarker(gufi);
}
function menuSetInterim(gufi, fl, type) {
    const f = flights.get(gufi);
    if (!f) return;
    const feet = parseInt(fl) * 100;
    localInterimAlt.set(gufi, { feet, type: type || 'I', serverVal: f.interimAltitude ?? null });
    invalidateMarker(gufi);
}
function menuClearInterim(gufi) {
    localInterimAlt.delete(gufi);
    invalidateMarker(gufi);
}
function menuSetHsf(gufi, field, value) {
    const entry = hsfData.get(gufi) || {};
    entry[field] = value;
    hsfData.set(gufi, entry);
    invalidateMarker(gufi);
}
function menuClearHsf(gufi, field) {
    const entry = hsfData.get(gufi);
    if (entry) { delete entry[field]; if (!entry.heading && !entry.speed && !entry.freeText) hsfData.delete(gufi); }
    hsfShowMap.delete(gufi);
    invalidateMarker(gufi);
}
function menuClearAllHsf(gufi) {
    hsfData.delete(gufi);
    hsfShowMap.delete(gufi);
    invalidateMarker(gufi);
}

// ── Altitude Menu ──
let altMenuPage = 0;
let altMenuLocalTalt = false;
let altMenuProcedure = false;

function openAltMenu(gufi, clientX, clientY) {
    const f = flights.get(gufi);
    if (!f) return;
    altMenuPage = 0;
    altMenuLocalTalt = false;
    altMenuProcedure = false;
    const localA = localAssignedAlt.get(gufi);
    const assigned = localA ? localA.feet : (f.assignedAltitude ?? null);
    if (assigned != null) {
        const fl = Math.round(assigned / 100);
        altMenuPage = Math.max(0, Math.floor((fl - 10) / 70));
    }
    openFieldMenu(gufi, 'alt', clientX, clientY, buildAltMenuBody(gufi));
}

function buildAltMenuBody(gufi) {
    const f = flights.get(gufi);
    if (!f) return '';
    const localA = localAssignedAlt.get(gufi);
    const localI = localInterimAlt.get(gufi);
    const assigned = localA ? localA.feet : (f.assignedAltitude ?? null);
    const interim = localI ? localI.feet : (f.interimAltitude ?? null);
    const interimType = localI ? localI.type : 'I';
    const assignedFL = assigned != null ? Math.round(assigned / 100) : null;
    const interimFL = interim != null ? Math.round(interim / 100) : null;

    let html = '';
    // FP assigned row — shown when interim is active; click clears interim
    if (interim != null && assigned != null) {
        html += `<div class="field-menu-row fm-toggle" data-action="clear-interim">\u00a0\u00a0FP\u00a0\u00a0${String(assignedFL).padStart(3,'0')}</div>`;
    }
    // Current interim row (if interim set, show its value + type letter)
    if (interim != null) {
        const ifl = String(interimFL).padStart(3, '0');
        const letter = interimType === 'L' ? 'L' : interimType === 'P' ? 'P' : 'T';
        html += `<div class="field-menu-row fm-toggle">\u00a0\u00a0${ifl}\u00a0\u00a0${letter}</div>`;
    }
    // LOCAL TALT / PROCEDURE toggles
    html += `<div class="field-menu-row fm-toggle${altMenuLocalTalt ? ' toggle-active' : ''}" data-action="toggle-local">LOCAL\u00a0\u00a0TALT</div>`;
    html += `<div class="field-menu-row fm-toggle${altMenuProcedure ? ' toggle-active' : ''}" data-action="toggle-proc">PROCEDURE</div>`;
    html += `<div class="field-menu-divider"></div>`;

    // 7 altitude values per page with right-side scrollbar
    // Always show a full page; if near the end, shift back so last item is 600
    let startFL = (altMenuPage * 7 + 1) * 10;
    const minStartFL = 10;
    const maxStartFL = 600 - 60;  // Last item shown will be 600
    startFL = Math.max(minStartFL, Math.min(maxStartFL, startFL));
    // Calculate which page we're actually on (for scrollbar position)
    const actualPage = Math.max(0, (startFL - minStartFL) / 70);
    const maxPage = (maxStartFL - minStartFL) / 70;
    const thumbPct = 1 / (maxPage + 1) * 100;
    const thumbTop = (maxPage - actualPage) / (maxPage + 1) * 100;
    html += '<div class="field-menu-values">';
    html += '<div class="field-menu-values-col">';
    for (let i = 6; i >= 0; i--) {
        const fl = startFL + i * 10;
        if (fl > 600) continue;
        const flStr = String(fl).padStart(3, '0');
        const isCurrent = (assignedFL === fl);
        const isInterim = (interimFL === fl);
        // Letter reflects toggle mode: L if LOCAL TALT active, P if PROCEDURE active, else T
        const tLetter = altMenuLocalTalt ? 'L' : altMenuProcedure ? 'P' : 'T';
        const cls = isCurrent ? ' current' : '';
        const isInterimHl = isInterim && (
            (interimType === 'L' && altMenuLocalTalt) ||
            (interimType === 'P' && altMenuProcedure) ||
            (interimType === 'I' && !altMenuLocalTalt && !altMenuProcedure)
        );
        html += `<div class="field-menu-row${cls}" data-action="set-alt" data-fl="${fl}">\u00a0\u00a0${flStr}\u00a0\u00a0<span data-action="set-interim" data-fl="${fl}"${isInterimHl ? ' style="background:#cd5c5c"' : ''}>${tLetter}</span></div>`;
    }
    html += '</div>';
    html += `<div class="field-menu-scrollbar"><div class="sb-arrow" data-action="scroll-up">\u25B2</div><div class="sb-track"><div class="sb-thumb" style="top:${thumbTop}%;height:${thumbPct}%"></div></div><div class="sb-arrow" data-action="scroll-down">\u25BC</div></div>`;
    html += '</div>';
    return html;
}

function refreshAltMenu() {
    if (fieldMenuType !== 'alt' || !fieldMenuGufi) return;
    document.getElementById('fm-body').innerHTML = buildAltMenuBody(fieldMenuGufi);
}

// ── Heading Menu ──
let hdgMenuPage = 0;
let hdgMenuLT = false;
let hdgMenuRT = false;

function openHdgMenu(gufi, clientX, clientY) {
    const f = flights.get(gufi);
    if (!f) return;
    hdgMenuPage = 0;
    hdgMenuLT = false;
    hdgMenuRT = false;
    const hsf = getEffectiveHsf(f);
    if (hsf && hsf.heading) {
        const h = parseInt(String(hsf.heading).replace(/^H/, ''));
        if (!isNaN(h)) hdgMenuPage = Math.max(0, Math.floor((h - 5) / 70));
    }
    openFieldMenu(gufi, 'hdg', clientX, clientY, buildHdgMenuBody(gufi));
}

function buildHdgMenuBody(gufi) {
    const f = flights.get(gufi);
    if (!f) return '';
    const hsf = getEffectiveHsf(f);
    const rawHdg = String(hsf?.heading || '').replace(/^H/, '');
    const curHdg = /^\d+$/.test(rawHdg) ? parseInt(rawHdg) : null;

    let html = '<div class="field-menu-hdr">';
    html += `<span data-action="hdg-lt"${hdgMenuLT ? ' class="active"' : ''}>LT</span>`;
    html += `<span data-action="hdg-ph">PH</span>`;
    html += `<span data-action="hdg-rt"${hdgMenuRT ? ' class="active"' : ''}>RT</span>`;
    html += '</div><div class="field-menu-divider"></div>';

    // 14 heading values per page (2 columns × 7 rows) with right-side scrollbar
    // Always show a full page; if near the end, shift back so last item is 360
    let startH = hdgMenuPage * 70 + 5;
    const minStartH = 5;
    const maxStartH = 360 - 70;  // Last item shown will be 360
    startH = Math.max(minStartH, Math.min(maxStartH, startH));
    // Calculate which page we're actually on (for scrollbar position)
    const hdgActualPage = Math.max(0, (startH - minStartH) / 70);
    const hdgMaxPageCalc = (maxStartH - minStartH) / 70;
    const hdgThumbPct = 1 / (hdgMaxPageCalc + 1) * 100;
    const hdgThumbTop = (hdgMaxPageCalc - hdgActualPage) / (hdgMaxPageCalc + 1) * 100;
    html += '<div class="field-menu-values">';
    html += '<div class="field-menu-values-col">';
    for (let row = 6; row >= 0; row--) {
        const h1 = startH + row * 10;
        const h2 = startH + row * 10 + 5;
        let rowHtml = '<div style="display:flex;gap:8px;padding:1px 4px;">';
        for (const h of [h1, h2]) {
            if (h > 360) { rowHtml += '<span style="width:4ch">\u00a0</span>'; continue; }
            const suffix = hdgMenuLT ? 'L' : hdgMenuRT ? 'R' : '';
            const display = String(h).padStart(3, '0') + suffix;
            const cls = (curHdg === h) ? ' current' : '';
            rowHtml += `<span class="field-menu-row${cls}" data-action="set-hdg" data-hdg="${h}" style="cursor:pointer;padding:0 2px">${display}</span>`;
        }
        rowHtml += '</div>';
        html += rowHtml;
    }
    html += '</div>';
    html += `<div class="field-menu-scrollbar"><div class="sb-arrow" data-action="scroll-up">\u25B2</div><div class="sb-track"><div class="sb-thumb" style="top:${hdgThumbTop}%;height:${hdgThumbPct}%"></div></div><div class="sb-arrow" data-action="scroll-down">\u25BC</div></div>`;
    html += '</div>';
    if (curHdg != null) html += `<div class="field-menu-row field-menu-footer" data-action="delete-hdg" style="color:#aaa">DELETE</div>`;
    return html;
}

function refreshHdgMenu() {
    if (fieldMenuType !== 'hdg' || !fieldMenuGufi) return;
    document.getElementById('fm-body').innerHTML = buildHdgMenuBody(fieldMenuGufi);
}

// ── Speed Menu ──
let spdMenuPage = 0;
let spdMenuMach = false;
let spdMenuPlus = false;
let spdMenuMinus = false;

function openSpdMenu(gufi, clientX, clientY) {
    const f = flights.get(gufi);
    if (!f) return;
    spdMenuPage = 0;
    const hsf = getEffectiveHsf(f);
    spdMenuMach = !!(hsf && hsf.speed && /^M/i.test(hsf.speed));
    spdMenuPlus = !!(hsf && hsf.speed && /\+$/.test(hsf.speed));
    spdMenuMinus = !!(hsf && hsf.speed && /-$/.test(hsf.speed));
    openFieldMenu(gufi, 'spd', clientX, clientY, buildSpdMenuBody(gufi));
}

function buildSpdMenuBody(gufi) {
    const f = flights.get(gufi);
    if (!f) return '';
    const hsf = getEffectiveHsf(f);
    const curSpd = hsf ? hsf.speed : null;

    let html = '<div class="field-menu-hdr">';
    html += `<span data-action="spd-mach"${spdMenuMach ? ' class="active"' : ''}>${spdMenuMach ? 'M' : 'KT'}</span>`;
    html += `<span data-action="spd-plus"${spdMenuPlus ? ' class="active"' : ''}>+</span>`;
    html += `<span data-action="spd-minus"${spdMenuMinus ? ' class="active"' : ''}>-</span>`;
    html += '</div><div class="field-menu-divider"></div>';

    // Speed values with right-side scrollbar
    // Always show a full page; if near the end, shift back so last item is max
    let startM, startK, spdActualPage, spdMaxPageCalc;
    if (spdMenuMach) {
        startM = 92 - spdMenuPage * 7;
        const minStartM = 66;  // Show down to 60
        startM = Math.max(minStartM, Math.min(92, startM));
        spdActualPage = (92 - startM) / 7;
        spdMaxPageCalc = (92 - minStartM) / 7;
    } else {
        startK = 500 - spdMenuPage * 70;
        const minStartK = 160;  // Show down to 100
        startK = Math.max(minStartK, Math.min(500, startK));
        spdActualPage = (500 - startK) / 70;
        spdMaxPageCalc = (500 - minStartK) / 70;
    }
    const spdThumbPct = 1 / (spdMaxPageCalc + 1) * 100;
    const spdThumbTop = spdActualPage / (spdMaxPageCalc + 1) * 100;
    html += '<div class="field-menu-values">';
    html += '<div class="field-menu-values-col">';
    if (spdMenuMach) {
        for (let i = 0; i < 7; i++) {
            const m = startM - i;
            if (m < 60) continue;
            const suffix = spdMenuPlus ? '+' : spdMenuMinus ? '-' : '';
            const display = `.${m}${suffix}`;
            const isCurrent = curSpd && curSpd.replace(/[+-]/g, '').toUpperCase() === `M${m}`;
            const cls = isCurrent ? ' current' : '';
            html += `<div class="field-menu-row${cls}" data-action="set-spd" data-spd="M${m}">\u00a0\u00a0${display}</div>`;
        }
    } else {
        const startK = 500 - spdMenuPage * 70;
        for (let i = 0; i < 7; i++) {
            const k = startK - i * 10;
            if (k < 100) continue;
            const suffix = spdMenuPlus ? '+' : spdMenuMinus ? '-' : '';
            const display = `${k}${suffix}`;
            const isCurrent = curSpd && parseInt(String(curSpd).replace(/^S/, '').replace(/[+-]/g, '')) === k;
            const cls = isCurrent ? ' current' : '';
            html += `<div class="field-menu-row${cls}" data-action="set-spd" data-spd="${k}">\u00a0\u00a0${display}</div>`;
        }
    }
    html += '</div>';
    html += `<div class="field-menu-scrollbar"><div class="sb-arrow" data-action="scroll-up">\u25B2</div><div class="sb-track"><div class="sb-thumb" style="top:${spdThumbTop}%;height:${spdThumbPct}%"></div></div><div class="sb-arrow" data-action="scroll-down">\u25BC</div></div>`;
    html += '</div>';
    if (curSpd) {
        html += `<div class="field-menu-footer" style="display:flex;justify-content:space-between;">`;
        html += `<span class="field-menu-row" data-action="delete-spd" style="padding:0;color:#aaa">DEL</span>`;
        html += `<span style="color:#aaa">${curSpd}</span></div>`;
    }
    return html;
}

function refreshSpdMenu() {
    if (fieldMenuType !== 'spd' || !fieldMenuGufi) return;
    document.getElementById('fm-body').innerHTML = buildSpdMenuBody(fieldMenuGufi);
}

// ── Free Text Menu ──
function openTxtMenu(gufi, clientX, clientY) {
    const f = flights.get(gufi);
    if (!f) return;
    const hsf = getEffectiveHsf(f);
    const curText = hsf ? (hsf.freeText || '') : '';
    let html = `<input class="field-menu-input" id="fm-txt-input" value="${curText.replace(/"/g, '&quot;')}" maxlength="20">`;
    if (curText) {
        html += `<div class="field-menu-row field-menu-footer" data-action="delete-txt" style="color:#aaa">DELETE</div>`;
    }
    openFieldMenu(gufi, 'txt', clientX, clientY, html);
    const inp = document.getElementById('fm-txt-input');
    if (inp) {
        inp.focus();
        inp.addEventListener('keydown', e => {
            e.stopPropagation();
            if (e.key === 'Enter') {
                const text = inp.value.trim().toUpperCase();
                if (text && fieldMenuGufi) {
                    menuSetHsf(fieldMenuGufi, 'freeText', text);
                    hsfShowMap.add(fieldMenuGufi);
                }
                closeFieldMenu();
            } else if (e.key === 'Escape') {
                closeFieldMenu();
            }
        });
    }
}

// ── Field menu body click handler (directly sets local state — no ownership check) ──
function handleFieldMenuClick(e) {
    const el = e.target.closest('[data-action]');
    const action = el?.dataset?.action;
    if (!action) return;
    e.stopPropagation();
    const gufi = fieldMenuGufi;
    if (!gufi) return;
    const f = flights.get(gufi);
    if (!f) return;

    // Altitude menu actions
    if (fieldMenuType === 'alt') {
        if (action === 'clear-interim') {
            menuClearInterim(gufi);
            closeFieldMenu();
        } else if (action === 'toggle-local') {
            altMenuLocalTalt = !altMenuLocalTalt;
            if (altMenuLocalTalt) altMenuProcedure = false;
            refreshAltMenu();
        } else if (action === 'toggle-proc') {
            altMenuProcedure = !altMenuProcedure;
            if (altMenuProcedure) altMenuLocalTalt = false;
            refreshAltMenu();
        } else if (action === 'set-alt') {
            const fl = el.closest('[data-fl]')?.dataset?.fl;
            if (!fl) return;
            if (altMenuLocalTalt) menuSetInterim(gufi, fl, 'L');
            else if (altMenuProcedure) menuSetInterim(gufi, fl, 'P');
            else menuSetAlt(gufi, fl);
            closeFieldMenu();
        } else if (action === 'set-interim') {
            const fl = el.closest('[data-fl]')?.dataset?.fl;
            if (!fl) return;
            menuSetInterim(gufi, fl, 'I');
            closeFieldMenu();
        } else if (action === 'scroll-up') {
            const maxPage = Math.floor((600 - 10) / 70);
            altMenuPage = Math.min(maxPage, altMenuPage + 1);
            refreshAltMenu();
        } else if (action === 'scroll-down') {
            altMenuPage = Math.max(0, altMenuPage - 1);
            refreshAltMenu();
        }
    }

    // Heading menu actions
    if (fieldMenuType === 'hdg') {
        if (action === 'hdg-lt') {
            hdgMenuLT = !hdgMenuLT; if (hdgMenuLT) hdgMenuRT = false;
            refreshHdgMenu();
        } else if (action === 'hdg-rt') {
            hdgMenuRT = !hdgMenuRT; if (hdgMenuRT) hdgMenuLT = false;
            refreshHdgMenu();
        } else if (action === 'hdg-ph') {
            const hdg = f.trackVelocityX != null && f.trackVelocityY != null
                ? Math.round(((Math.atan2(f.trackVelocityX, f.trackVelocityY) * 180 / Math.PI + 360) % 360) / 5) * 5 || 360
                : null;
            if (hdg) menuSetHsf(gufi, 'heading', String(hdg).padStart(3, '0'));
            closeFieldMenu();
        } else if (action === 'set-hdg') {
            const hdg = el.closest('[data-hdg]')?.dataset?.hdg;
            if (!hdg) return;
            menuSetHsf(gufi, 'heading', String(hdg).padStart(3, '0'));
            closeFieldMenu();
        } else if (action === 'delete-hdg') {
            menuClearHsf(gufi, 'heading');
            closeFieldMenu();
        } else if (action === 'scroll-up') {
            const hdgMaxPage = Math.floor((360 - 5) / 70);
            hdgMenuPage = Math.min(hdgMaxPage, hdgMenuPage + 1); refreshHdgMenu();
        } else if (action === 'scroll-down') {
            hdgMenuPage = Math.max(0, hdgMenuPage - 1); refreshHdgMenu();
        }
    }

    // Speed menu actions
    if (fieldMenuType === 'spd') {
        if (action === 'spd-mach') {
            spdMenuMach = !spdMenuMach; spdMenuPage = 0; refreshSpdMenu();
        } else if (action === 'spd-plus') {
            spdMenuPlus = !spdMenuPlus; if (spdMenuPlus) spdMenuMinus = false; refreshSpdMenu();
        } else if (action === 'spd-minus') {
            spdMenuMinus = !spdMenuMinus; if (spdMenuMinus) spdMenuPlus = false; refreshSpdMenu();
        } else if (action === 'set-spd') {
            let spd = el.closest('[data-spd]')?.dataset?.spd;
            if (!spd) return;
            const suffix = spdMenuPlus ? '+' : spdMenuMinus ? '-' : '';
            menuSetHsf(gufi, 'speed', spd + suffix);
            closeFieldMenu();
        } else if (action === 'delete-spd') {
            menuClearHsf(gufi, 'speed');
            closeFieldMenu();
        } else if (action === 'scroll-up') {
            spdMenuPage = Math.max(0, spdMenuPage - 1); refreshSpdMenu();
        } else if (action === 'scroll-down') {
            const spdMaxPage = spdMenuMach ? Math.floor((92 - 60) / 7) : Math.floor((500 - 100) / 70);
            spdMenuPage = Math.min(spdMaxPage, spdMenuPage + 1); refreshSpdMenu();
        }
    }

    // Free text menu actions
    if (fieldMenuType === 'txt') {
        if (action === 'delete-txt') {
            menuClearAllHsf(gufi);
            closeFieldMenu();
        }
    }
}

document.getElementById('fm-body').addEventListener('click', handleFieldMenuClick);
document.getElementById('fm-body').addEventListener('auxclick', e => {
    if (e.button === 1) { e.preventDefault(); handleFieldMenuClick(e); }
});

// ════════════════════════════════════════════════════════════════════════════
// Toolbar state (must be global for updateToolbarBrightness access, and BEFORE loadSettingsFromLocalStorage)
// ════════════════════════════════════════════════════════════════════════════
const tbState = {
    masterVisible: false,
    openMenu: null,       // currently open sub-menu id string
    openSubMenu: null,    // nested sub-menu id (e.g. 'weather' under 'atc-tools')
    // Brightness values (0-100) for buttons not yet wired
    bright: {
        bckgrd: 0, cursor: 100, text: 100, prTgtr: 80, unpTgt: 80,
        prHist: 80, unpHist: 80, ldb: 50, bcklght: 70, button: 70,
        border: 30, toolbar: 30, tbBrdr: 30, fdb: 80, portal: 50,
        onFreq: 70, line4b: 50, dwell: 50, fence: 80, sldb: 50,
    },
    // Cursor sub-menu
    cursorSize: 1,
};

// Shared view link (?view=...): write its localStorage snapshot before the restores below
// and loadSettingsFromLocalStorage() read it back.
const _sharedView = window.ViewLink ? ViewLink.takeFromUrl() : null;
if (_sharedView) ViewLink.restoreLocal(_sharedView.ls);

// Restore toolbar brightness state from localStorage (must be AFTER tbState is defined)
try {
    const saved = localStorage.getItem('eram-settings');
    if (saved) {
        const settings = JSON.parse(saved);
        if (settings.tbState && settings.tbState.bright) {
            Object.assign(tbState.bright, settings.tbState.bright);
        }
    }
} catch (e) {
    console.warn('Failed to restore toolbar brightness state:', e);
}

// ════════════════════════════════════════════════════════════════════════════
// Init
// ════════════════════════════════════════════════════════════════════════════
loadSettingsFromLocalStorage();
applyIncidentSelection();   // incident replay uses its own facility/sectors, not the live ones
// Deep-link: /eram/scope?facility=ZDC&sectors=32,34[&center=1] pre-selects a facility + sector(s)
// so a link from Track-a-Flight / Flight Table lands on the scope already working that sector.
try {
    const _q = new URLSearchParams(location.search);
    const _fac = (_q.get('facility') || _q.get('fac') || '').trim().toUpperCase();
    if (_fac) {
        myFacility = _fac;
        const _secs = (_q.get('sectors') || _q.get('sector') || _q.get('sec') || '').split(',').map(s => s.trim()).filter(Boolean);
        mySectors = new Set(_secs);
        facilityOnly = false;
        saveSettingsToLocalStorage();
        // Don't wait for the WS snapshot to name this facility: settings load drew the saved one.
        showBoundariesForFacility(myFacility);
    }
    // Fresh LAUNCH from the picker or a deep link (?center=1): frame the chosen ARTCC, overriding
    // the restored last-session view. One-shot, so a later refresh keeps wherever the user panned.
    // (RESUME omits center=1, so it keeps the saved view.)
    if (_q.get('center') === '1') {
        if (myFacility) zoomToFacility(myFacility);
        history.replaceState(null, '', location.pathname + location.hash);
    }
} catch (e) { /* ignore bad deep-link params */ }
rebuildFacilityDropdown();
rebuildSectorCheckboxes();

// ════════════════════════════════════════════════════════════════════════════
// Station link: this scope (R-side) and an EDST (D-side) open in another window of the same
// browser work as one sector (shared/eram-link.js). What crosses follows TI 6110.100/101: the
// sector position, and the on-frequency (VCI) state, which the RA manual says the ACL shows when
// the radar controller sets it on the FDB (6110.101 3.1.3.1). Selections, QU routes and
// highlights stay at their own position, as in both manuals. Auto-following the other window's
// sector is ours (real positions sign on separately, 6110.100 1.4.8).
// ════════════════════════════════════════════════════════════════════════════
function stationSector() {
    if (!mySectors.size) return '';
    return [...mySectors].sort((a, b) => (parseInt(a, 10) || 0) - (parseInt(b, 10) || 0) || a.localeCompare(b))[0];
}
function stationAnnounce(force) {
    if (!window.EramLink || REPLAY_PAGE) return;
    const sec = stationSector();
    if (myFacility && sec) EramLink.announce(myFacility, sec, force);
}
function stationVci(gufi) {
    if (!window.EramLink) return;
    const f = flights.get(gufi);
    EramLink.send('vci', { gufi, callsign: f ? f.callsign : null, on: vciActive.has(gufi) });
}
// A route amended at the linked EDST (ours, for simulation; owner 2026-12-22): kept in this page
// only, shown in the flight plan readout and the flight detail, and dropped once SWIM sends this
// flight a route other than the one it was amended over. The drawn route line stays SWIM's.
const routeOverride = new Map();    // gufi -> { route, base }
function fRoute(f) {
    const o = routeOverride.get(f.gufi);
    if (o) {
        if (o.base === (f.route || '')) return o.route;
        routeOverride.delete(f.gufi);
    }
    return f.route || '';
}
function stationFind(m) {
    if (m.gufi && flights.has(m.gufi)) return flights.get(m.gufi);
    if (!m.callsign) return null;
    for (const f of flights.values()) if (f.callsign === m.callsign && isVisible(f)) return f;
    return null;
}
if (window.EramLink && !REPLAY_PAGE) {
    EramLink.on('position', (m) => {
        const norm = EramLink.normSec;
        const known = knownFacilities.has(m.fac) ? [...knownFacilities.get(m.fac)] : [];
        const sec = known.find(s => norm(s) === m.sec) || m.sec.padStart(2, '0');
        if (myFacility === m.fac && mySectors.has(sec)) { stationSendVci(); return; }
        if (myFacility !== m.fac) {
            const facSelect = document.getElementById('sel-facility');
            if (![...facSelect.options].some(o => o.value === m.fac)) {
                const o = document.createElement('option'); o.value = o.textContent = m.fac; facSelect.appendChild(o);
            }
            facSelect.value = m.fac;
            facSelect.dispatchEvent(new Event('change'));
        } else {
            for (const s of [...mySectors]) demoteSectorFlights(s);
            mySectors.clear();
        }
        mySectors.add(sec);
        purgeStaleWasOwnOrHo();
        rebuildSectorCheckboxes();
        invalidateAllMarkers();
        saveSettingsToLocalStorage();
        stationSendVci();
    });
    EramLink.on('hello', () => { stationAnnounce(true); stationSendVci(); stationSendFlightData(); });
    // Heading/speed and point-out acknowledgment entered at the D-side (shared flight data).
    EramLink.on('fdata', (m) => {
        const f = stationFind(m);
        if (!f) return;
        const hsf = hsfData.get(f.gufi) || { heading: null, speed: null, freeText: null };
        hsf.heading = m.h || null; hsf.speed = m.s || null;
        if (hsf.heading || hsf.speed || hsf.freeText) { hsfData.set(f.gufi, hsf); hsfShowMap.add(f.gufi); }
        else { hsfData.delete(f.gufi); hsfShowMap.delete(f.gufi); }
        if (m.poAck) pointoutAcked.add(f.gufi);
        stationSent.set(f.gufi, stationSig(f.gufi));
        invalidateMarker(f.gufi);
    });
    EramLink.on('route', (m) => {
        const f = stationFind(m);
        if (f && m.route) routeOverride.set(f.gufi, { route: String(m.route), base: f.route || '' });
        else if (f) routeOverride.delete(f.gufi);   // the D-side undid its amendment (Previous Route)
    });
    // An entry typed at the D-side MCA (ours: on a real station one ERAM host serves both
    // positions). It runs here, on the flight data both positions share; its feedback and any
    // Response Area readout go back to the D-side, and this RA is left as it was.
    EramLink.on('cmd', (m) => {
        if (!m.id || !m.cmd || m.fac !== myFacility) return;
        if (![...mySectors].some(s => EramLink.normSec(s) === EramLink.normSec(m.sec))) return;
        const ra = document.getElementById('ra-content');
        const before = ra ? ra.innerHTML : '';
        let res;
        try { res = processCommand(String(m.cmd)); } catch (e) { console.warn('[station cmd]', e); res = { feedback: [{ type: 'err', text: 'INVALID ENTRY' }] }; }
        Promise.resolve(res).then((r) => {
            let lines = null;
            if (ra && ra.innerHTML !== before) {
                lines = [...ra.children].map(d => d.textContent).filter(Boolean);
                ra.innerHTML = before;
            }
            EramLink.send('cmdreply', { id: m.id, feedback: (r && r.feedback) || [], ra: lines });
        }, () => EramLink.send('cmdreply', { id: m.id, feedback: [{ type: 'err', text: 'INVALID ENTRY' }] }));
    });
    // Optional links (ours; switched on in EDST's Options Menu): a D-side trial plan drawn
    // dashed on the scope.
    EramLink.on('trial', (m) => {
        if (stationTrialLayer) { map.removeLayer(stationTrialLayer); stationTrialLayer = null; }
        const pts = (m.pts || []).filter(p => p && p[0] != null && p[1] != null);
        if (pts.length < 2) return;
        stationTrialLayer = L.layerGroup([
            L.polyline(pts.map(p => [p[0], p[1]]), { color: '#d0d0d0', weight: 1, dashArray: '6 6', interactive: false }),
            L.marker(pts[pts.length - 1].slice(0, 2), { interactive: false, icon: L.divIcon({ className: 'dside-trial-lbl', html: esc(m.id || ''), iconSize: null }) }),
        ]).addTo(map);
    });
    // A flight picked at the D-side marks nothing here: selections are per position (owner's
    // call 2026-12-21, "keep it real").
    EramLink.on('vci', (m) => {
        const f = stationFind(m);
        if (!f) return;
        if (m.on) vciActive.add(f.gufi); else vciActive.delete(f.gufi);
        vciAutoManaged.delete(f.gufi);
        invalidateMarker(f.gufi);
        lastRenderTime = 0;
    });
    stationAnnounce();
}
// Shared flight data (TI 6110.101 / 6110.100: the R and D positions share heading/speed and
// point-out acknowledgment): sent when a flight's entry changes. invalidateMarker() runs after
// every such change, so it is the one hook; the signature keeps unchanged flights quiet.
const stationSent = new Map();   // gufi -> last signature sent or received
let stationTrialLayer = null;
const stationHs = v => v ? String(v).replace(/^[HS](?=\d)/, '') : null;
// The altitude field as EDST writes it (EdstLists.AltField: 340, VFR/105, 250B270, 110T340)
// when an assigned (QZ) or interim (QQ) altitude was entered here; null leaves the feed's.
function stationAlt(gufi) {
    const a = localAssignedAlt.get(gufi);
    const li = localInterimAlt.get(gufi);
    const i = li && li.type === 'L' ? null : li;   // a local interim stays on this scope (QQ L)
    if (!a && !i) return null;
    const f = flights.get(gufi);
    const H = ft => String(Math.round(ft / 100)).padStart(3, '0');
    let base;
    if (a) base = a.block ? a.block : a.rules === 'VFR' ? (a.feet != null ? 'VFR/' + H(a.feet) : 'VFR') : a.rules === 'OTP' ? 'OTP' : (a.feet != null ? H(a.feet) : '');
    else base = f && f.assignedAltitude != null ? H(f.assignedAltitude) : '';
    if (i && i.feet != null && (!a || (!a.block && !a.rules))) return H(i.feet) + 'T' + base;
    return base || null;
}
function stationSig(gufi) {
    const h = hsfData.get(gufi);
    return `${stationHs(h && h.heading) || ''}/${stationHs(h && h.speed) || ''}/${pointoutAcked.has(gufi) ? 1 : 0}/${stationAlt(gufi) || ''}`;
}
function stationFlightData(gufi, force) {
    if (!window.EramLink || REPLAY_PAGE || !gufi) return;
    const sig = stationSig(gufi);
    if (!force && (stationSent.get(gufi) || '//0/') === sig) return;
    stationSent.set(gufi, sig);
    const f = flights.get(gufi);
    const h = hsfData.get(gufi);
    EramLink.send('fdata', { gufi, callsign: f ? f.callsign : null,
        h: stationHs(h && h.heading), s: stationHs(h && h.speed), poAck: pointoutAcked.has(gufi), alt: stationAlt(gufi) });
}
function stationSendFlightData() {
    for (const g of new Set([...hsfData.keys(), ...pointoutAcked, ...localAssignedAlt.keys(), ...localInterimAlt.keys()])) stationFlightData(g, true);
}
// The whole on-frequency list, for a D-side that has just signed on.
function stationSendVci() {
    if (!window.EramLink) return;
    const list = [];
    for (const g of vciActive) { const f = flights.get(g); list.push({ gufi: g, callsign: f ? f.callsign : null }); }
    EramLink.send('vcistate', { list });
}

// Save map position/zoom on pan/zoom (debounced)
let _mapSaveTimer = null;
map.on('moveend', () => {
    clearTimeout(_mapSaveTimer);
    _mapSaveTimer = setTimeout(saveSettingsToLocalStorage, 500);
});

window.idleOnPause = () => { if (_ws) { _ws.onclose = null; _ws.close(); _ws = null; } };
window.idleOnResume = () => { connectWs(); };

document.getElementById('numpad-inverted').addEventListener('change', saveSettingsToLocalStorage);

// ════════════════════════════════════════════════════════════════════════════
// Master Toolbar System
// ════════════════════════════════════════════════════════════════════════════
(function () {


// ── Helper: get current value from an existing control ──
function getSelectVal(id) {
    const el = document.getElementById(id);
    return el ? el.value : '';
}
function getRangeVal(id) {
    const el = document.getElementById(id);
    return el ? parseInt(el.value) : 0;
}
function setSelectVal(id, val) {
    const el = document.getElementById(id);
    if (!el) return;
    el.value = val;
    el.dispatchEvent(new Event('change'));
}
function setRangeVal(id, val) {
    const el = document.getElementById(id);
    if (!el) return;
    el.value = val;
    el.dispatchEvent(new Event('input'));
}

// ── Vector cycle values ──
const VECTOR_STEPS = [0, 1, 2, 4, 8];

// ── NX LVL cycle: select option values ──
const NXLVL_STEPS = ['0', '3', '23', '123'];
function nxlvlLabel(val) {
    if (val === '0') return 'OFF';
    return val;
}

// ── Font size steps ──
const FONT_STEPS = [8, 9, 10, 11, 12, 14];

// ── Button spec builder helpers ──
function nosim(label, opts) { return { label, type: 'nosim', ...opts }; }
function menu(label, menuId, opts) { return { label, type: 'menu', menu: menuId, ...opts }; }
function toggle(label, opts) { return { label, type: 'toggle', ...opts }; }
function incdec(label, opts) { return { label, type: 'incdec', ...opts }; }
function cmd(label, opts) { return { label, type: 'cmd', ...opts }; }

// ════════════════════════════════════════════════════════════════════════════
// Button definitions — Master Toolbar
// ════════════════════════════════════════════════════════════════════════════
const TB_MASTER = {
    id: 'master',
    rows: [
        [
            // TI 6110.100 Table 2-3: DRAW opens the Draw menu (5.2, 5.3, 5.5).
            menu('DRAW', 'draw'),
            menu('ATC\nTOOLS', 'atc-tools'),
            // 3.1: RANGE shows the current range and opens the Range View.
            menu('RANGE', 'range', {
                cls: 'tb-dark',
                getValue: () => Math.round(getRangeNm()),
                formatValue: v => String(v),
            }),
            menu('CURSOR', 'cursor'),
            menu('BRIGHT', 'bright'),
            menu('FONT', 'font'),
            menu('DB\nFIELDS', 'db-fields'),
            incdec('VECTOR', {
                cls: 'tb-green',
                getValue: () => parseInt(getSelectVal('sel-vector')),
                formatValue: v => String(v),
                onDec: () => {
                    const cur = parseInt(getSelectVal('sel-vector'));
                    const idx = VECTOR_STEPS.indexOf(cur);
                    const next = idx > 0 ? VECTOR_STEPS[idx - 1] : VECTOR_STEPS[VECTOR_STEPS.length - 1];
                    setSelectVal('sel-vector', next);
                },
                onInc: () => {
                    const cur = parseInt(getSelectVal('sel-vector'));
                    const idx = VECTOR_STEPS.indexOf(cur);
                    const next = idx < VECTOR_STEPS.length - 1 ? VECTOR_STEPS[idx + 1] : VECTOR_STEPS[0];
                    setSelectVal('sel-vector', next);
                },
            }),
        ],
        [
            menu('VIEWS', 'views'),
            menu('CHECK\nLISTS', 'check-lists'),
            // Table 2-3: opens the Command Menus. Not built; CRC: not simulated.
            nosim('COMMAND\nMENUS'),
            menu('MAP', 'geomap'),
            // Altitude Limits Filter Menu (CRC; TI 6110.100 App. A): the shared limit, or
            // XXXXXXX when the Targets and LDB limits differ.
            menu('ALT LIM', 'alt-lim', {
                cls: 'tb-dark',
                getValue: () => altLimDisplay(),
                formatValue: v => v,
            }),
            menu('RADAR\nFILTER', 'radar-filter'),
            // Table 2-3 PREF SET menu (5.1).
            cmd('PREFSET', {
                cls: 'tb-dark',
                onCmd: (key) => {
                    const ent = tbElements.get(key);
                    if (ent && window.EramPrefSet) EramPrefSet.toggle(ent.el);
                },
            }),
            cmd('DELETE\nTEAROFF', {
                cls: 'tb-teal',
                onCmd: () => {
                    // If exiting delete mode, clear any marked selections
                    if (tearoffDeleteMode) {
                        for (const key of selectedTearoffsForDeletion) {
                            const tearoff = activeTearoffs.get(key);
                            if (tearoff && tearoff.buttonClone) {
                                tearoff.buttonClone.classList.remove('tb-delete-selected');
                            }
                        }
                        selectedTearoffsForDeletion.clear();
                    }
                    tearoffDeleteMode = !tearoffDeleteMode;
                    closeAllSubMenus();
                    refreshAllButtons();
                },
            }),
        ],
    ],
};

// ════════════════════════════════════════════════════════════════════════════
// Sub-menu definitions
// ════════════════════════════════════════════════════════════════════════════

const TB_ATC_TOOLS = {
    id: 'atc-tools',
    rows: [
        [
            // TI 6110.100 2.2: display or suppress the CRR fix data (CRC: "displays CRR fixes").
            toggle('CRR FIX', {
                cls: 'tb-toggle-gray',
                isOn: () => crrFixShow,
                onToggle: (on) => { crrFixShow = on; drawOverlay(); },
            }),
            // GIM-S speed advisories are not on any feed. CRC: not simulated.
            nosim('SPEED\nADVSRY'),
            menu('WX', 'weather'),
        ],
    ],
};

const TB_WEATHER = {
    id: 'weather',
    parentMenu: 'atc-tools',
    rows: [
        [
            // NEXRAD here is a composite image with no altitude strata (NX ddd ddd).
            nosim('NX 000\n600'),
            incdec('NX LVL', {
                cls: 'tb-green',
                getValue: () => nxlvlLabel(getSelectVal('sel-nxlvl')),
                formatValue: v => v,
                onDec: () => {
                    const cur = getSelectVal('sel-nxlvl');
                    const idx = NXLVL_STEPS.indexOf(cur);
                    const next = idx > 0 ? NXLVL_STEPS[idx - 1] : NXLVL_STEPS[NXLVL_STEPS.length - 1];
                    setSelectVal('sel-nxlvl', next);
                },
                onInc: () => {
                    const cur = getSelectVal('sel-nxlvl');
                    const idx = NXLVL_STEPS.indexOf(cur);
                    const next = idx < NXLVL_STEPS.length - 1 ? NXLVL_STEPS[idx + 1] : NXLVL_STEPS[0];
                    setSelectVal('sel-nxlvl', next);
                },
            }),
        ],
        [
            // ATC weather (WX1-3) is radar-processor data that SWIM does not publish.
            nosim('WX1'),
            nosim('WX2'),
            nosim('WX3'),
        ],
    ],
};

const TB_VIEWS = {
    id: 'views',
    rows: [
        [
            toggle('ALTIM\nSET', {
                cls: 'tb-toggle-gray',
                isOn: () => altimeterMenuOpen,
                onToggle: () => {
                    if (altimeterMenuOpen) {
                        closeAltimeterMenu();
                    } else {
                        openAltimeterMenu();
                    }
                },
            }),
            nosim('AUTO HO\nINHIB'),
            toggle('CFR', {
                cls: 'tb-toggle-gray',
                isOn: () => !!window.EramViews?.isOpen('cfr'),
                onToggle: () => window.EramViews?.toggle('cfr'),
            }),
            toggle('CODE', {
                cls: 'tb-toggle-gray',
                isOn: () => beaconMenuOpen,
                onToggle: () => {
                    if (beaconMenuOpen) {
                        closeBeaconMenu();
                    } else {
                        openBeaconMenu();
                    }
                },
            }),
            toggle('CONFLCT\nALERT', {
                cls: 'tb-toggle-gray',
                isOn: () => !!window.EramViews?.isOpen('ca'),
                onToggle: () => window.EramViews?.toggle('ca'),
            }),
            nosim('CPDLC\nADV'),
            nosim('CPDLC\nHIST'),
            nosim('CPDLC\nTOC SET'),
            toggle('CRR', {
                cls: 'tb-toggle-gray',
                isOn: () => crrMenuOpen,
                onToggle: () => {
                    if (crrMenuOpen) {
                        closeCrrMenu();
                    } else {
                        openCrrMenu();
                    }
                },
            }),
        ],
        [
            toggle('DEPT\nLIST', {
                cls: 'tb-toggle-gray',
                isOn: () => !!window.EramViews?.isOpen('dept'),
                onToggle: () => window.EramViews?.toggle('dept'),
            }),
            nosim('FLIGHT\nEVENT'),
            nosim('GROUP\nSUP'),
            toggle('HOLD\nLIST', {
                cls: 'tb-toggle-gray',
                isOn: () => !!window.EramViews?.isOpen('hold'),
                onToggle: () => window.EramViews?.toggle('hold'),
            }),
            toggle('INBND\nLIST', {
                cls: 'tb-toggle-gray',
                isOn: () => !!window.EramViews?.isOpen('inbnd'),
                onToggle: () => window.EramViews?.toggle('inbnd'),
            }),
            toggle('MRP\nLIST', {
                cls: 'tb-toggle-gray',
                isOn: () => !!window.EramViews?.isOpen('mrp'),
                onToggle: () => window.EramViews?.toggle('mrp'),
            }),
            nosim('SAA\nFILTER'),   // TI 6110.100 Table 2-4 (CRC spells it SSA)
            nosim('UA'),
            toggle('WX\nREPORT', {
                cls: 'tb-toggle-gray',
                isOn: () => weatherMenuOpen,
                onToggle: () => {
                    if (weatherMenuOpen) {
                        closeWeatherMenu();
                    } else {
                        openWeatherMenu();
                    }
                },
            }),
        ],
    ],
};

const TB_CHECK_LISTS = {
    id: 'check-lists',
    rows: [
        [
            toggle('POS\nCHECK', {
                cls: 'tb-toggle-gray',
                isOn: () => document.getElementById('checklist-menu').style.display !== 'none' && document.getElementById('checklist-menu-title-text').textContent === 'POS CHECK',
                onToggle: () => {
                    const menu = document.getElementById('checklist-menu');
                    const isOpen = menu.style.display !== 'none';
                    const isPosOpen = isOpen && document.getElementById('checklist-menu-title-text').textContent === 'POS CHECK';

                    if (isPosOpen) {
                        closeChecklist();
                    } else {
                        openChecklist('pos', window.innerWidth / 2, window.innerHeight / 2);
                    }
                },
            }),
            toggle('EMERG\nCHECK', {
                cls: 'tb-toggle-gray',
                isOn: () => document.getElementById('checklist-menu').style.display !== 'none' && document.getElementById('checklist-menu-title-text').textContent === 'EMERG CHECK',
                onToggle: () => {
                    const menu = document.getElementById('checklist-menu');
                    const isOpen = menu.style.display !== 'none';
                    const isEmergOpen = isOpen && document.getElementById('checklist-menu-title-text').textContent === 'EMERG CHECK';

                    if (isEmergOpen) {
                        closeChecklist();
                    } else {
                        openChecklist('emerg', window.innerWidth / 2, window.innerHeight / 2);
                    }
                },
            }),
        ],
    ],
};

const TB_CURSOR = {
    id: 'cursor',
    rows: [
        [
            // TI 6110.100 5.4: trackball speed 1-3. A browser cannot change the pointer speed.
            nosim('SPEED'),
            incdec('SIZE', {
                cls: 'tb-green',
                getValue: () => tbState.cursorSize,
                formatValue: v => String(v),
                // TI 6110.100 5.4: 1 (smallest) to 5 (largest), visibly resizing the cursor.
                onDec: () => { tbState.cursorSize = Math.max(1, tbState.cursorSize - 1); updateCursorBrightness(); saveSettingsToLocalStorage(); },
                onInc: () => { tbState.cursorSize = Math.min(5, tbState.cursorSize + 1); updateCursorBrightness(); saveSettingsToLocalStorage(); },
            }),
            // TI 6110.100 5.4: alarm tone volume 0-5. The scope plays no tones; CRC: not simulated.
            nosim('VOLUME'),
        ],
    ],
};

const TB_GEOMAP = {
    id: 'geomap',
    rows: [
        [
            toggle('UHI', {
                cls: 'tb-toggle-gray',
                isOn: () => getRangeVal('rng-bnd-uhi') > 0,
                onToggle: (on) => setRangeVal('rng-bnd-uhi', on ? 60 : 0),
            }),
            toggle('HI', {
                cls: 'tb-toggle-gray',
                isOn: () => getRangeVal('rng-bnd-hi') > 0,
                onToggle: (on) => setRangeVal('rng-bnd-hi', on ? 60 : 0),
            }),
            toggle('LO', {
                cls: 'tb-toggle-gray',
                isOn: () => getRangeVal('rng-bnd-lo') > 0,
                onToggle: (on) => setRangeVal('rng-bnd-lo', on ? 60 : 0),
            }),
            toggle('APP', {
                cls: 'tb-toggle-gray',
                isOn: () => getRangeVal('rng-bnd-app') > 0,
                onToggle: (on) => setRangeVal('rng-bnd-app', on ? 60 : 0),
            }),
            toggle('STATE\nBOUND', {
                cls: 'tb-toggle-gray',
                isOn: () => stateBoundShow,
                onToggle: (on) => toggleStateBound(on),
            }),
        ],
        [
            toggle('HI AWY', {
                cls: 'tb-toggle-gray',
                isOn: () => getRangeVal('rng-jroutes') > 0,
                onToggle: (on) => setRangeVal('rng-jroutes', on ? 60 : 0),
            }),
            toggle('LO AWY', {
                cls: 'tb-toggle-gray',
                isOn: () => getRangeVal('rng-vroutes') > 0,
                onToggle: (on) => setRangeVal('rng-vroutes', on ? 60 : 0),
            }),
            toggle('VORs', {
                cls: 'tb-toggle-gray',
                isOn: () => getRangeVal('rng-vors') > 0,
                onToggle: (on) => setRangeVal('rng-vors', on ? 60 : 0),
            }),
            toggle('APTs', {
                cls: 'tb-toggle-gray',
                isOn: () => getRangeVal('rng-airports') > 0,
                onToggle: (on) => setRangeVal('rng-airports', on ? 60 : 0),
            }),
            toggle('ARTCC\nBOUND', {
                cls: 'tb-toggle-gray',
                isOn: () => artccBoundShow,
                onToggle: (on) => toggleArtccBound(on),
            }),
        ],
    ],
};

const TB_BRIGHT = {
    id: 'bright',
    rows: [
        [
            menu('MAP\nBRIGHT', 'map-bright', { cls: 'tb-blue' }),
            nosim('CPDLC', { cls: 'tb-blue' }),
            incdec('BCKGRD', { cls: 'tb-green', getValue: () => tbState.bright.bckgrd, formatValue: v => v, onDec: () => { scopeBckgrd = Math.max(0, scopeBckgrd - 2); tbState.bright.bckgrd = scopeBckgrd; updateScopeBackground(); saveSettingsToLocalStorage(); }, onInc: () => { scopeBckgrd = Math.min(100, scopeBckgrd + 2); tbState.bright.bckgrd = scopeBckgrd; updateScopeBackground(); saveSettingsToLocalStorage(); } }),
            incdec('CURSOR', { cls: 'tb-green', getValue: () => tbState.bright.cursor, formatValue: v => v, onDec: () => { tbState.bright.cursor = Math.max(0, tbState.bright.cursor - 2); updateCursorBrightness(); saveSettingsToLocalStorage(); }, onInc: () => { tbState.bright.cursor = Math.min(100, tbState.bright.cursor + 2); updateCursorBrightness(); saveSettingsToLocalStorage(); } }),
            incdec('TEXT', { cls: 'tb-green', getValue: () => tbState.bright.text, formatValue: v => v, onDec: () => { tbState.bright.text = Math.max(0, tbState.bright.text - 2); updateTextBrightness(); saveSettingsToLocalStorage(); }, onInc: () => { tbState.bright.text = Math.min(100, tbState.bright.text + 2); updateTextBrightness(); saveSettingsToLocalStorage(); } }),
            incdec('PR TGT', { cls: 'tb-green', getValue: () => tbState.bright.prTgtr, formatValue: v => v, onDec: () => { tbState.bright.prTgtr = Math.max(0, tbState.bright.prTgtr - 2); updatePrTgtBrightness(); saveSettingsToLocalStorage(); }, onInc: () => { tbState.bright.prTgtr = Math.min(100, tbState.bright.prTgtr + 2); updatePrTgtBrightness(); saveSettingsToLocalStorage(); } }),
            incdec('UNP TGT', { cls: 'tb-green', getValue: () => tbState.bright.unpTgt, formatValue: v => v, onDec: () => { tbState.bright.unpTgt = Math.max(0, tbState.bright.unpTgt - 2); updateUnpTgtBrightness(); saveSettingsToLocalStorage(); }, onInc: () => { tbState.bright.unpTgt = Math.min(100, tbState.bright.unpTgt + 2); updateUnpTgtBrightness(); saveSettingsToLocalStorage(); } }),
            incdec('PR HST', { cls: 'tb-green', getValue: () => tbState.bright.prHist, formatValue: v => v, onDec: () => { tbState.bright.prHist = Math.max(0, tbState.bright.prHist - 2); updatePrHistBrightness(); saveSettingsToLocalStorage(); }, onInc: () => { tbState.bright.prHist = Math.min(100, tbState.bright.prHist + 2); updatePrHistBrightness(); saveSettingsToLocalStorage(); } }),
            incdec('UNP HST', { cls: 'tb-green', getValue: () => tbState.bright.unpHist, formatValue: v => v, onDec: () => { tbState.bright.unpHist = Math.max(0, tbState.bright.unpHist - 2); updateUnpHistBrightness(); saveSettingsToLocalStorage(); }, onInc: () => { tbState.bright.unpHist = Math.min(100, tbState.bright.unpHist + 2); updateUnpHistBrightness(); saveSettingsToLocalStorage(); } }),
            incdec('LDB', {
                cls: 'tb-green',
                getValue: () => tbState.bright.ldb,
                formatValue: v => v,
                onDec: () => { tbState.bright.ldb = Math.max(0, tbState.bright.ldb - 2); updateLdbBrightness(); saveSettingsToLocalStorage(); },
                onInc: () => { tbState.bright.ldb = Math.min(100, tbState.bright.ldb + 2); updateLdbBrightness(); saveSettingsToLocalStorage(); },
            }),
            nosim('SLDB'),
            nosim('WX'),
            incdec('NEXRAD', {
                cls: 'tb-green',
                getValue: () => getRangeVal('rng-nx'),
                formatValue: v => v,
                onDec: () => setRangeVal('rng-nx', Math.max(0, getRangeVal('rng-nx') - 2)),
                onInc: () => setRangeVal('rng-nx', Math.min(100, getRangeVal('rng-nx') + 2)),
            }),
        ],
        [
            incdec('BCKLGHT', { cls: 'tb-green', getValue: () => tbState.bright.bcklght, formatValue: v => v, onDec: () => { scopeBcklght = Math.max(0, scopeBcklght - 2); tbState.bright.bcklght = scopeBcklght; updateScopeBackground(); saveSettingsToLocalStorage(); }, onInc: () => { scopeBcklght = Math.min(100, scopeBcklght + 2); tbState.bright.bcklght = scopeBcklght; updateScopeBackground(); saveSettingsToLocalStorage(); } }),
            incdec('BUTTON', { cls: 'tb-green', getValue: () => tbState.bright.button, formatValue: v => v, onDec: () => { tbState.bright.button = Math.max(0, tbState.bright.button - 2); updateButtonBrightness(); saveSettingsToLocalStorage(); }, onInc: () => { tbState.bright.button = Math.min(100, tbState.bright.button + 2); updateButtonBrightness(); saveSettingsToLocalStorage(); } }),
            incdec('BORDER', { cls: 'tb-green', getValue: () => tbState.bright.border, formatValue: v => v, onDec: () => { tbState.bright.border = Math.max(0, tbState.bright.border - 2); updateBorderBrightness(); saveSettingsToLocalStorage(); }, onInc: () => { tbState.bright.border = Math.min(100, tbState.bright.border + 2); updateBorderBrightness(); saveSettingsToLocalStorage(); } }),
            incdec('TOOLBAR', { cls: 'tb-green', getValue: () => tbState.bright.toolbar, formatValue: v => v, onDec: () => { tbState.bright.toolbar = Math.max(0, tbState.bright.toolbar - 2); updateToolbarBackgroundBrightness(); saveSettingsToLocalStorage(); }, onInc: () => { tbState.bright.toolbar = Math.min(100, tbState.bright.toolbar + 2); updateToolbarBackgroundBrightness(); saveSettingsToLocalStorage(); } }),
            incdec('TB BRDR', { cls: 'tb-green', getValue: () => tbState.bright.tbBrdr, formatValue: v => v, onDec: () => { tbState.bright.tbBrdr = Math.max(0, tbState.bright.tbBrdr - 2); updateToolbarBorderColor(); saveSettingsToLocalStorage(); }, onInc: () => { tbState.bright.tbBrdr = Math.min(100, tbState.bright.tbBrdr + 2); updateToolbarBorderColor(); saveSettingsToLocalStorage(); } }),
            nosim('AB BRDR'),
            incdec('FDB', { cls: 'tb-green', getValue: () => tbState.bright.fdb, formatValue: v => v, onDec: () => { tbState.bright.fdb = Math.max(0, tbState.bright.fdb - 2); updateFdbBrightness(); saveSettingsToLocalStorage(); }, onInc: () => { tbState.bright.fdb = Math.min(100, tbState.bright.fdb + 2); updateFdbBrightness(); saveSettingsToLocalStorage(); } }),
            nosim('PORTAL'),
            nosim('SATCOMM'),
            incdec('ON-FREQ', { cls: 'tb-green', getValue: () => tbState.bright.onFreq, formatValue: v => v, onDec: () => { tbState.bright.onFreq = Math.max(0, tbState.bright.onFreq - 2); updateOnFreqBrightness(); saveSettingsToLocalStorage(); }, onInc: () => { tbState.bright.onFreq = Math.min(100, tbState.bright.onFreq + 2); updateOnFreqBrightness(); saveSettingsToLocalStorage(); } }),
            incdec('LINE 4', { cls: 'tb-green', getValue: () => tbState.bright.line4b, formatValue: v => v, onDec: () => { tbState.bright.line4b = Math.max(0, tbState.bright.line4b - 2); updateLine4Brightness(); saveSettingsToLocalStorage(); }, onInc: () => { tbState.bright.line4b = Math.min(100, tbState.bright.line4b + 2); updateLine4Brightness(); saveSettingsToLocalStorage(); } }),
            incdec('DWELL', { cls: 'tb-green', getValue: () => tbState.bright.dwell, formatValue: v => v, onDec: () => { tbState.bright.dwell = Math.max(0, tbState.bright.dwell - 2); updateDwellBrightness(); saveSettingsToLocalStorage(); }, onInc: () => { tbState.bright.dwell = Math.min(100, tbState.bright.dwell + 2); updateDwellBrightness(); saveSettingsToLocalStorage(); } }),
            incdec('FENCE', { cls: 'tb-green', getValue: () => tbState.bright.fence, formatValue: v => v, onDec: () => { tbState.bright.fence = Math.max(0, tbState.bright.fence - 2); invalidateAllMarkers(); saveSettingsToLocalStorage(); }, onInc: () => { tbState.bright.fence = Math.min(100, tbState.bright.fence + 2); invalidateAllMarkers(); saveSettingsToLocalStorage(); } }),
            nosim('DBFEL'),
            nosim('OUTAGE'),
        ],
    ],
};

const TB_MAP_BRIGHT = {
    id: 'map-bright',
    parentMenu: 'bright',
    rows: [
        // Map brightness steps by 2, 0-100 (TI 6110.100 3.2).
        [
            incdec('UHI', {
                cls: 'tb-green',
                getValue: () => getRangeVal('rng-bnd-uhi'),
                formatValue: v => v,
                onDec: () => setRangeVal('rng-bnd-uhi', Math.max(0, getRangeVal('rng-bnd-uhi') - 2)),
                onInc: () => setRangeVal('rng-bnd-uhi', Math.min(100, getRangeVal('rng-bnd-uhi') + 2)),
            }),
            incdec('HI', {
                cls: 'tb-green',
                getValue: () => getRangeVal('rng-bnd-hi'),
                formatValue: v => v,
                onDec: () => setRangeVal('rng-bnd-hi', Math.max(0, getRangeVal('rng-bnd-hi') - 2)),
                onInc: () => setRangeVal('rng-bnd-hi', Math.min(100, getRangeVal('rng-bnd-hi') + 2)),
            }),
            incdec('LO', {
                cls: 'tb-green',
                getValue: () => getRangeVal('rng-bnd-lo'),
                formatValue: v => v,
                onDec: () => setRangeVal('rng-bnd-lo', Math.max(0, getRangeVal('rng-bnd-lo') - 2)),
                onInc: () => setRangeVal('rng-bnd-lo', Math.min(100, getRangeVal('rng-bnd-lo') + 2)),
            }),
            incdec('APP', {
                cls: 'tb-green',
                getValue: () => getRangeVal('rng-bnd-app'),
                formatValue: v => v,
                onDec: () => setRangeVal('rng-bnd-app', Math.max(0, getRangeVal('rng-bnd-app') - 2)),
                onInc: () => setRangeVal('rng-bnd-app', Math.min(100, getRangeVal('rng-bnd-app') + 2)),
            }),
            incdec('HI AWY', {
                cls: 'tb-green',
                getValue: () => getRangeVal('rng-jroutes'),
                formatValue: v => v,
                onDec: () => setRangeVal('rng-jroutes', Math.max(0, getRangeVal('rng-jroutes') - 2)),
                onInc: () => setRangeVal('rng-jroutes', Math.min(100, getRangeVal('rng-jroutes') + 2)),
            }),
            incdec('LO AWY', {
                cls: 'tb-green',
                getValue: () => getRangeVal('rng-vroutes'),
                formatValue: v => v,
                onDec: () => setRangeVal('rng-vroutes', Math.max(0, getRangeVal('rng-vroutes') - 2)),
                onInc: () => setRangeVal('rng-vroutes', Math.min(100, getRangeVal('rng-vroutes') + 2)),
            }),
            incdec('VORS', {
                cls: 'tb-green',
                getValue: () => getRangeVal('rng-vors'),
                formatValue: v => v,
                onDec: () => setRangeVal('rng-vors', Math.max(0, getRangeVal('rng-vors') - 2)),
                onInc: () => setRangeVal('rng-vors', Math.min(100, getRangeVal('rng-vors') + 2)),
            }),
            incdec('APTS', {
                cls: 'tb-green',
                getValue: () => getRangeVal('rng-airports'),
                formatValue: v => v,
                onDec: () => setRangeVal('rng-airports', Math.max(0, getRangeVal('rng-airports') - 2)),
                onInc: () => setRangeVal('rng-airports', Math.min(100, getRangeVal('rng-airports') + 2)),
            }),
            incdec('ARTCC\nBND', {
                cls: 'tb-green',
                getValue: () => artccBoundBrightness,
                formatValue: v => v,
                onDec: () => {
                    if (artccBoundShow) {
                        setArtccBoundBrightness(Math.max(0, artccBoundBrightness - 2));
                        setRangeVal('rng-artcc-bnd', artccBoundBrightness);
                    }
                },
                onInc: () => {
                    if (artccBoundShow) {
                        setArtccBoundBrightness(Math.min(100, artccBoundBrightness + 2));
                        setRangeVal('rng-artcc-bnd', artccBoundBrightness);
                    }
                },
            }),
            incdec('STATE\nBND', {
                cls: 'tb-green',
                getValue: () => stateBoundBrightness,
                formatValue: v => v,
                onDec: () => {
                    if (stateBoundShow) {
                        setStateBoundBrightness(Math.max(0, stateBoundBrightness - 2));
                        setRangeVal('rng-state-bnd', stateBoundBrightness);
                    }
                },
                onInc: () => {
                    if (stateBoundShow) {
                        setStateBoundBrightness(Math.min(100, stateBoundBrightness + 2));
                        setRangeVal('rng-state-bnd', stateBoundBrightness);
                    }
                },
            }),
        ],
    ],
};

const TB_FONT = {
    id: 'font',
    // TI 6110.100 4.17, Fig 4-31 and the CRC Font Toolbar image: LINE 4 / FDB / TOOLBAR over
    // LDB / RDB / OUTAGE. Left-click decreases, middle-click increases. Sizes are pixels, except
    // LINE 4, which is relative to the FDB size as in CRC ("=" for the same size).
    rows: [
        [
            incdec('LINE 4', {
                cls: 'tb-green',
                getValue: () => line4FontOff,
                formatValue: v => EramTb.line4Label(v),
                onDec: () => { line4FontOff = Math.max(EramTb.LINE4_MIN, line4FontOff - 1); updateFontSize(); saveSettingsToLocalStorage(); },
                onInc: () => { line4FontOff = Math.min(EramTb.LINE4_MAX, line4FontOff + 1); updateFontSize(); saveSettingsToLocalStorage(); },
            }),
            incdec('FDB', {
                cls: 'tb-green',
                getValue: () => parseInt(getSelectVal('sel-fontsize')),
                formatValue: v => v,
                onDec: () => {
                    const cur = parseInt(getSelectVal('sel-fontsize'));
                    const idx = FONT_STEPS.indexOf(cur);
                    if (idx > 0) setSelectVal('sel-fontsize', FONT_STEPS[idx - 1]);
                },
                onInc: () => {
                    const cur = parseInt(getSelectVal('sel-fontsize'));
                    const idx = FONT_STEPS.indexOf(cur);
                    if (idx < FONT_STEPS.length - 1) setSelectVal('sel-fontsize', FONT_STEPS[idx + 1]);
                },
            }),
            incdec('TOOLBAR', {
                cls: 'tb-green',
                getValue: () => toolbarFontPx,
                formatValue: v => v,
                onDec: () => { toolbarFontPx = Math.max(8, toolbarFontPx - 1); updateFontSize(); saveSettingsToLocalStorage(); },
                onInc: () => { toolbarFontPx = Math.min(14, toolbarFontPx + 1); updateFontSize(); saveSettingsToLocalStorage(); },
            }),
        ],
        [
            incdec('LDB', {
                cls: 'tb-green',
                getValue: () => ldbFontSize || fontSize,
                formatValue: v => v,
                onDec: () => { ldbFontSize = Math.max(8, (ldbFontSize || fontSize) - 1); updateFontSize(); invalidateAllMarkers(); saveSettingsToLocalStorage(); },
                onInc: () => { ldbFontSize = Math.min(24, (ldbFontSize || fontSize) + 1); updateFontSize(); invalidateAllMarkers(); saveSettingsToLocalStorage(); },
            }),
            incdec('RDB', {
                cls: 'tb-green',
                getValue: () => rdbFontSize || fontSize,
                formatValue: v => v,
                onDec: () => { rdbFontSize = Math.max(8, (rdbFontSize || fontSize) - 1); updateFontSize(); saveSettingsToLocalStorage(); },
                onInc: () => { rdbFontSize = Math.min(24, (rdbFontSize || fontSize) + 1); updateFontSize(); saveSettingsToLocalStorage(); },
            }),
            // The outage list is not built (no ERAM outage data on any feed).
            nosim('OUTAGE'),
        ],
    ],
};

// ── Range View (TI 6110.100 3.1, Fig 3-1) ──
// RANGE -/+ steps 25 NM (left-click less, middle-click more); RETURN goes back to the previous
// range; a preset value is applied by a middle-click and changed by a left-click and typing (not
// while it is the range in use); the reading above the slider takes a typed range on a left-click.
// The slider: left/middle-click it to drag by 1 NM, middle-click to keep or left-click to cancel;
// a click beside it steps 10 NM.
function tbInlineInput(host, initial, onEnter, width) {
    const inp = document.createElement('input');
    inp.className = 'tbw-input';
    inp.value = initial;
    inp.style.width = width || '5ch';
    inp.spellcheck = false;
    inp.autocomplete = 'off';
    host.textContent = '';
    host.appendChild(inp);
    let finished = false;
    const done = () => {
        if (finished) return;
        finished = true;
        if (inp.isConnected) inp.remove();
        refreshAllButtons();
    };
    inp.addEventListener('keydown', e => {
        e.stopPropagation();
        if (e.key === 'Escape') { done(); return; }
        if (e.key === 'Enter') { const v = inp.value.trim().toUpperCase(); done(); onEnter(v); }
    });
    inp.addEventListener('blur', () => setTimeout(done, 0));
    inp.addEventListener('mousedown', e => e.stopPropagation());
    inp.focus(); inp.select();
    setTimeout(() => { if (document.activeElement !== inp && inp.isConnected) { inp.focus(); inp.select(); } }, 0);
}
const _rangePresets = (() => {
    try {
        const v = JSON.parse(localStorage.getItem('eram-range') || 'null');
        if (Array.isArray(v) && v.length === EramTb.RANGE_PRESETS.length && v.every(n => EramTb.parseRange(String(n)) != null)) return v;
    } catch { /* default */ }
    return EramTb.RANGE_PRESETS.slice();
})();
function rangePresetWidget(i) {
    return {
        label: 'PRESET', type: 'widget', cls: 'tbw-preset',
        build(el) {
            el.innerHTML = '<div class="tbw-cell"></div>';
            el.addEventListener('mousedown', e => {
                if (e.target.closest('input')) return;
                e.preventDefault(); e.stopPropagation();
                const inUse = Math.round(getRangeNm()) === _rangePresets[i];
                if (e.button === 1) { setRangeNm(_rangePresets[i]); refreshAllButtons(); }
                else if (e.button === 0 && !inUse) {
                    tbInlineInput(el.firstChild, String(_rangePresets[i]), v => {
                        const n = EramTb.parseRange(v);
                        if (n == null) return;
                        _rangePresets[i] = n;
                        try { localStorage.setItem('eram-range', JSON.stringify(_rangePresets)); } catch { /* blocked */ }
                    });
                }
            });
            this.refresh(el);
        },
        refresh(el) {
            const cell = el.firstChild;
            if (!cell || cell.querySelector('input')) return;
            cell.textContent = String(_rangePresets[i]);
            el.classList.toggle('tbw-grayed', Math.round(getRangeNm()) === _rangePresets[i]);
        },
    };
}
// Slider position is drawn on a log scale so 50-400 NM is not crushed at one end (ours).
const _rangeFrac = nm => Math.log(nm / EramTb.RANGE_MIN) / Math.log(EramTb.RANGE_MAX / EramTb.RANGE_MIN);
const RANGE_SLIDER = {
    label: 'SLIDER', type: 'widget', cls: 'tbw-slider',
    build(el) {
        el.innerHTML = '<div class="tbw-range-read"></div><div class="tbw-track"><div class="tbw-thumb"></div></div>';
        const read = el.querySelector('.tbw-range-read');
        const track = el.querySelector('.tbw-track');
        const thumb = el.querySelector('.tbw-thumb');
        let drag = null;   // { x0, v0, v }
        const show = v => {
            read.textContent = String(v);
            thumb.style.left = `calc(${(_rangeFrac(v) * 100).toFixed(2)}% - 4px)`;
        };
        const endDrag = keep => {
            document.removeEventListener('mousemove', onMove, true);
            document.removeEventListener('mousedown', onEnd, true);
            el.classList.remove('tbw-dragging');
            const v = drag && drag.v;
            drag = null;
            if (keep && v != null) setRangeNm(v);
            refreshAllButtons();
        };
        const onMove = e => {
            if (!drag) return;
            drag.v = EramTb.clampRange(drag.v0 + (e.clientX - drag.x0));
            show(drag.v);
        };
        const onEnd = e => {
            if (!drag || (e.button !== 0 && e.button !== 1)) return;
            e.preventDefault(); e.stopPropagation();
            endDrag(e.button === 1);
        };
        read.addEventListener('mousedown', e => {
            if (e.button !== 0 || e.target.closest('input')) return;
            e.preventDefault(); e.stopPropagation();
            tbInlineInput(read, String(Math.round(getRangeNm())), v => { const n = EramTb.parseRange(v); if (n != null) setRangeNm(n); });
        });
        track.addEventListener('mousedown', e => {
            if (drag || (e.button !== 0 && e.button !== 1)) return;
            e.preventDefault(); e.stopPropagation();
            const cur = Math.round(getRangeNm());
            if (e.target === thumb) {
                drag = { x0: e.clientX, v0: cur, v: cur };
                el.classList.add('tbw-dragging');
                setTimeout(() => {
                    document.addEventListener('mousemove', onMove, true);
                    document.addEventListener('mousedown', onEnd, true);
                }, 0);
                return;
            }
            const tr = thumb.getBoundingClientRect();
            setRangeNm(cur + (e.clientX < tr.left ? -1 : 1) * EramTb.RANGE_SLIDER_STEP);
            refreshAllButtons();
        });
        this._show = show;
        this._busy = () => !!drag;
        show(Math.round(getRangeNm()));
    },
    refresh(el) {
        if (this._busy && this._busy()) return;
        if (el.querySelector('.tbw-range-read input')) return;
        if (this._show) this._show(Math.round(getRangeNm()));
    },
};
const TB_RANGE = {
    id: 'range',
    rows: [
        [
            incdec('RANGE\n-/+', {
                cls: 'tb-dark',
                getValue: () => Math.round(getRangeNm()),
                formatValue: v => String(v),
                onDec: () => setRangeNm(Math.round(getRangeNm()) - EramTb.RANGE_STEP),
                onInc: () => setRangeNm(Math.round(getRangeNm()) + EramTb.RANGE_STEP),
            }),
            cmd('RETURN', {
                cls: 'tb-dark',
                onCmd: () => {
                    if (rangePrevNm == null) return;
                    const back = rangePrevNm;
                    rangePrevNm = Math.round(getRangeNm());
                    setRangeNm(back, false);
                    refreshAllButtons();
                },
            }),
            ...EramTb.RANGE_PRESETS.map((_, i) => rangePresetWidget(i)),
        ],
        [RANGE_SLIDER],
    ],
};

// ── Altitude Limits Filter Menu (CRC ERAM docs; TI 6110.100 App. A lists the Targets and LDBs
// input boxes) ──
// One ALTITUDE LIMITS box while the two limits match; a click splits it into TARGETS and LDB.
// A click on a box clears it for typing dddBddd; Enter sets it, Esc keeps the old value.
let _altLimSplit = false;
const ALT_LIM_BOXES = {
    label: 'ALT LIM BOXES', type: 'widget', cls: 'tbw-altlim',
    build(el) {
        el.addEventListener('mousedown', e => {
            if (e.button !== 0 && e.button !== 1) return;
            if (e.target.closest('input')) return;
            e.preventDefault(); e.stopPropagation();
            const box = e.target.closest('.tbw-box');
            if (!box) return;
            if (box.dataset.which === 'both') { _altLimSplit = true; this.refresh(el); return; }
            const val = box.querySelector('.tbw-val');
            tbInlineInput(val, '', v => {
                const lim = EramTb.parseLimit(v);
                if (!lim) return;
                setAltLimits(box.dataset.which, lim.lo, lim.hi);
            }, '7ch');
        });
        this.refresh(el);
    },
    refresh(el) {
        if (el.querySelector('input')) return;
        const tgt = EramTb.fmtLimit(altFilterLow, altFilterHigh);
        const ldb = EramTb.fmtLimit(ldbLimLow, ldbLimHigh);
        const split = _altLimSplit || tgt !== ldb;
        el.classList.toggle('tbw-split', split);
        el.innerHTML = split
            ? `<div class="tbw-box" data-which="tgt"><div class="tbw-lbl">TARGETS</div><div class="tbw-val">${tgt}</div></div>`
              + `<div class="tbw-box" data-which="ldb"><div class="tbw-lbl">LDB</div><div class="tbw-val">${ldb}</div></div>`
            : `<div class="tbw-box" data-which="both"><div class="tbw-lbl">ALTITUDE LIMITS</div><div class="tbw-val">${tgt}</div></div>`;
    },
};
const TB_ALTLIM = { id: 'alt-lim', rows: [[ALT_LIM_BOXES]] };

// ── Draw menu (TI 6110.100 5.2, Table 5-1; 5.3; 5.5) ──
function drawModeBtn(label, mode) {
    return toggle(label, {
        cls: 'tb-toggle-gray',
        isOn: () => !!window.EramDraw && EramDraw.mode() === mode,
        onToggle: () => window.EramDraw && EramDraw.setMode(mode),
    });
}
const CIRCLE_LOC = {
    label: 'CIRCLE LOC', type: 'widget', cls: 'tbw-circleloc',
    build(el) {
        el.innerHTML = '<div class="tbw-lbl">CIRCLE LOC</div><div class="tbw-val"></div>';
        el.addEventListener('mousedown', e => {
            if ((e.button !== 0 && e.button !== 1) || e.target.closest('input')) return;
            e.preventDefault(); e.stopPropagation();
            const val = el.querySelector('.tbw-val');
            tbInlineInput(val, '', async v => {
                if (!v) return;
                const loc = await resolveCircleLocation(v);
                val.dataset.err = loc ? '' : (loc === null ? 'NOT FOUND' : 'INVALID');
                if (loc) EramDraw.circleAt(loc.lat, loc.lon);
                this.refresh(el);
            }, '12ch');
        });
    },
    refresh(el) {
        const val = el.querySelector('.tbw-val');
        if (!val || val.querySelector('input')) return;
        val.textContent = val.dataset.err || '';
    },
};
const TB_DRAW = {
    id: 'draw',
    rows: [
        [
            drawModeBtn('\u25AD', 'rect'),
            drawModeBtn('\u25CB', 'circle'),
            incdec('O SIZE', {
                cls: 'tb-green',
                getValue: () => window.EramDraw ? EramDraw.circleNm() : 5,
                formatValue: v => (window.EramDraw && EramDraw.anchor() === 'disp') ? 'X' : String(v),
                onDec: () => { if (EramDraw.anchor() === 'map') EramDraw.circleStep(-1); },
                onInc: () => { if (EramDraw.anchor() === 'map') EramDraw.circleStep(1); },
            }),
            drawModeBtn('\u2571', 'line'),
            drawModeBtn('A', 'text'),
            incdec('COLOR', {
                cls: 'tb-green',
                getValue: () => window.EramDraw ? EramDraw.bright() : 60,
                formatValue: v => String(v),
                onDec: () => EramDraw.brightStep(-2),
                onInc: () => EramDraw.brightStep(2),
            }),
        ],
        [
            cmd('\u25A0', {
                cls: 'tb-dark',
                labelFn: () => '\u25A0',
                styleFn: (b) => { const l = b.querySelector('.tb-label'); if (l && window.EramDraw) l.style.setProperty('color', EramDraw.colorHex(), 'important'); },
                onCmd: (key, mid) => { EramDraw.cycleColor(mid ? -1 : 1); refreshAllButtons(); },
            }),
            cmd('FONT', {
                cls: 'tb-dark',
                getValue: () => EramTb.FONT_DEFAULT,
                formatValue: v => String(v),
                onCmd: () => { EramDraw.fontDefault(); refreshAllButtons(); },
            }),
            incdec('A FONT', {
                cls: 'tb-green',
                getValue: () => window.EramDraw ? EramDraw.font() : 2,
                formatValue: v => String(v),
                onDec: () => EramDraw.fontStep(-1),
                onInc: () => EramDraw.fontStep(1),
            }),
            cmd('DISP/MAP', {
                cls: 'tb-dark',
                getValue: () => window.EramDraw ? EramDraw.anchor() : 'map',
                formatValue: v => v === 'map' ? 'M' : 'D',
                onCmd: () => { EramDraw.toggleAnchor(); refreshAllButtons(); },
            }),
            drawModeBtn('DEL', 'del'),
            toggle('DEL ALL', {
                cls: 'tb-toggle-gray',
                isOn: () => !!window.EramDraw && EramDraw.delAllArmed(),
                onToggle: () => EramDraw.delAll(),
            }),
            CIRCLE_LOC,
        ],
    ],
};

// DB Fields sub-menu — DEST and TYPE are mutually exclusive toggles wired to sel-line4
const TB_DB_FIELDS = {
    id: 'db-fields',
    rows: [
        [
            toggle('NON-\nRVSM', {
                cls: 'tb-toggle-gray',
                isOn: () => nonRvsmShow,
                onToggle: (on) => { nonRvsmShow = on; invalidateAllMarkers(); saveSettingsToLocalStorage(); },
            }),
            toggle('VRI', {
                cls: 'tb-toggle-gray',
                isOn: () => false,
                onToggle: () => {},
                isMomentary: true,
            }),
            toggle('CODE', {
                cls: 'tb-toggle-gray',
                isOn: () => false,
                onToggle: () => {},
                isMomentary: true,
            }),
            toggle('SPEED', {
                cls: 'tb-toggle-gray',
                isOn: () => false,
                onToggle: () => {},
                isMomentary: true,
            }),
            toggle('DEST', {
                cls: 'tb-toggle-gray',
                isOn: () => getSelectVal('sel-line4') === 'DEST',
                onToggle: (on) => {
                    setSelectVal('sel-line4', on ? 'DEST' : 'OFF');
                    refreshAllSubMenus();
                },
            }),
            toggle('TYPE', {
                cls: 'tb-toggle-gray',
                isOn: () => getSelectVal('sel-line4') === 'TYPE',
                onToggle: (on) => {
                    setSelectVal('sel-line4', on ? 'TYPE' : 'OFF');
                    refreshAllSubMenus();
                },
            }),
            incdec('FDB LDR', {
                cls: 'tb-green',
                getValue: () => fdbLdrDefault,
                formatValue: v => v,
                // TI 6110.100 4.14: left-click shortens, middle-click lengthens, range 0-3
                onDec: () => { if (fdbLdrDefault > 0) { fdbLdrDefault--; invalidateAllMarkers(); saveSettingsToLocalStorage(); } },
                onInc: () => { if (fdbLdrDefault < 3) { fdbLdrDefault++; invalidateAllMarkers(); saveSettingsToLocalStorage(); } },
            }),
            // Broadcast (ADS-B) FLID shows in unpaired E-LDBs (CRC); SFDPS carries no unpaired targets.
            nosim('BCAST\nFLID'),
            toggle('PORTAL\nFENCE', {
                cls: 'tb-toggle-gray',
                isOn: () => showPortalFence,
                onToggle: (on) => {
                    showPortalFence = on;
                    invalidateAllMarkers();
                    saveSettingsToLocalStorage();   // persist across refreshes
                },
            }),
        ],
        [
            // Not described in TI 6110.100; CRC: not simulated.
            nosim('NON-\nADS-B'),
            toggle('NONADSB', {
                cls: 'tb-toggle-gray',
                isOn: () => nonAdsbShow,
                onToggle: (on) => { nonAdsbShow = on; invalidateAllMarkers(); saveSettingsToLocalStorage(); },
            }),
            // SatComm indicator (CRC): SFDPS gives no SatComm capability we can trust.
            nosim('SAT\nCOMM'),
            // Not described in TI 6110.100; CRC: not simulated.
            nosim('TFM\nREROUTE'),
            toggle('CRR\nRDB', {
                cls: 'tb-toggle-gray',
                isOn: () => crrRdbEnabled,
                onToggle: (on) => {
                    crrRdbEnabled = on;
                    crrRdbOffset = 3;  // Reset offset to bottom-left when toggling on
                    invalidateAllMarkers();
                    saveSettingsToLocalStorage();
                },
            }),
            toggle('STA RDB', {
                cls: 'tb-toggle-gray',
                isOn: () => staRdbEnabled,
                onToggle: (on) => {
                    staRdbEnabled = on;
                    pollTbfm().then(invalidateAllMarkers);
                    invalidateAllMarkers();
                    saveSettingsToLocalStorage();
                },
            }),
            toggle('DELAY\nRDB', {
                cls: 'tb-toggle-gray',
                isOn: () => delayRdbEnabled,
                onToggle: (on) => {
                    delayRdbEnabled = on;
                    pollTbfm().then(invalidateAllMarkers);
                    invalidateAllMarkers();
                    saveSettingsToLocalStorage();
                },
            }),
            // TI 6110.100 4.9 note: VRI, CODE, SPEED and DELAY FORMAT are held down for display.
            toggle('DELAY\nFORMAT', {
                cls: 'tb-toggle-gray',
                isOn: () => false,
                onToggle: () => {},
                isMomentary: true,
                onHold: (down) => { delayFormatMinutes = down; invalidateAllMarkers(); },
            }),
        ],
    ],
};

const TB_RADAR_FILTER = {
    id: 'radar-filter',
    rows: [
        [
            toggle('ALL\nLDBS', {
                cls: 'tb-toggle-gray',
                isOn: () => rfAllLdbs,
                onToggle: (on) => { rfAllLdbs = on; invalidateAllMarkers(); saveSettingsToLocalStorage(); },
            }),
            toggle('PR LDB', {
                cls: 'tb-toggle-gray',
                isOn: () => rfPrLdb,
                onToggle: (on) => { rfPrLdb = on; invalidateAllMarkers(); saveSettingsToLocalStorage(); },
            }),
            toggle('UNP\nLDB', {
                cls: 'tb-toggle-gray',
                isOn: () => rfUnpLdb,
                onToggle: (on) => { rfUnpLdb = on; invalidateAllMarkers(); saveSettingsToLocalStorage(); },
            }),
            // No primary-only returns in SFDPS (correlation happens inside ERAM).
            nosim('ALL\nPRIM'),
            toggle('NON\nMODE C', {
                cls: 'tb-toggle-gray',
                isOn: () => rfNonModeC,
                onToggle: (on) => { rfNonModeC = on; invalidateAllMarkers(); saveSettingsToLocalStorage(); },
            }),
        ],
        [
            // No Beacon Code List, permanent echoes or strobes on SWIM.
            nosim('SELECT\nBEACON'),
            nosim('PERM\nECHO'),
            nosim('STROBE\nLINES'),
            incdec('HISTORY', {
                cls: 'tb-green',
                getValue: () => parseInt(getSelectVal('sel-histcount')),
                formatValue: v => v,
                onDec: () => {
                    const cur = parseInt(getSelectVal('sel-histcount'));
                    if (cur > 0) setSelectVal('sel-histcount', cur - 1);
                },
                onInc: () => {
                    const cur = parseInt(getSelectVal('sel-histcount'));
                    if (cur < 5) setSelectVal('sel-histcount', cur + 1);   // range 0-5 (TI 6110.100 4.19)
                },
            }),
        ],
    ],
};

// Registry of all sub-menus
const SUB_MENUS = {
    'atc-tools': TB_ATC_TOOLS,
    'weather': TB_WEATHER,
    'views': TB_VIEWS,
    'check-lists': TB_CHECK_LISTS,
    'cursor': TB_CURSOR,
    'geomap': TB_GEOMAP,
    'bright': TB_BRIGHT,
    'map-bright': TB_MAP_BRIGHT,
    'font': TB_FONT,
    'db-fields': TB_DB_FIELDS,
    'radar-filter': TB_RADAR_FILTER,
    'range': TB_RANGE,
    'alt-lim': TB_ALTLIM,
    'draw': TB_DRAW,
};

// ════════════════════════════════════════════════════════════════════════════
// Rendering
// ════════════════════════════════════════════════════════════════════════════

// Active DOM references for refresh
const tbElements = new Map();  // btnKey → { el, spec }
let masterPanelEl = null;
let subMenuContainerEl = null;
let subSubMenuContainerEl = null;

function btnKey(panelId, rowIdx, colIdx) {
    return panelId + ':' + rowIdx + ':' + colIdx;
}

function updateTearoffColors() {
    // Update all tearoff strips: tan if no active tearoff, gray if one exists for this button
    for (const [key, entry] of tbElements) {
        const tear = entry.el.querySelector('.tb-tear');
        if (!tear) continue;

        const hasActiveTearoff = activeTearoffs.has(key);

        if (hasActiveTearoff) {
            // Gray (#C7C7C7) + disabled
            tear.classList.add('tb-tear-disabled');
            tear.style.cursor = 'default';
            tear.dataset.disabled = 'true';
        } else {
            // Tan (#FFFFA1) + enabled
            tear.classList.remove('tb-tear-disabled');
            tear.style.cursor = 'var(--eram-cursor)';
            tear.dataset.disabled = 'false';
        }
    }
}

function createFloatingTearoff(btnKey, spec) {
    // Create floating container (just wraps the button)
    const container = document.createElement('div');
    container.className = 'tb-floating-tearoff';
    container.style.cssText = `
        position: fixed;
        z-index: 970;
        user-select: none;
    `;

    // Clone the button
    let buttonClone = null;
    const sourceEntry = tbElements.get(btnKey);
    if (sourceEntry) {
        buttonClone = sourceEntry.el.cloneNode(true);

        // Re-attach event listeners to the clone
        if (!spec.nosim && spec.type !== 'nosim') {
            // Left click (skip if on tearoff strip)
            buttonClone.addEventListener('click', (e) => {
                if (!e.target.closest('.tb-tear')) {
                    e.stopPropagation();
                    // Skip if this was already handled in mousedown (incdec buttons)
                    if (incdecHandledInMousedown.has(btnKey)) {
                        incdecHandledInMousedown.delete(btnKey);
                        return;
                    }

                    // Skip normal toggle for momentary buttons (they only respond to hold, not click)
                    if (!(spec.type === 'toggle' && spec.isMomentary)) {
                        // In delete mode, left-click marks tearoff for deletion
                        if (tearoffDeleteMode) {
                            if (selectedTearoffsForDeletion.has(btnKey)) {
                                selectedTearoffsForDeletion.delete(btnKey);
                                buttonClone.classList.remove('tb-delete-selected');
                            } else {
                                selectedTearoffsForDeletion.add(btnKey);
                                buttonClone.classList.add('tb-delete-selected');
                            }
                        } else {
                            // For menu buttons, pass the buttonClone as the anchor so menu opens next to floating button
                            handleBtnAction(spec, btnKey, false, spec.type === 'menu' ? buttonClone : undefined);
                        }
                    }
                }
            });

            // Mousedown: handle momentary toggle, middle-click, and incdec hold
            buttonClone.addEventListener('mousedown', (e) => {
                const isTearoff = e.target.closest('.tb-tear');

                // Momentary toggle: left-click shows "on" state while held
                if (e.button === 0 && !isTearoff && spec.type === 'toggle' && spec.isMomentary) {
                    e.preventDefault();
                    e.stopPropagation();

                    // Check delete mode first (allow marking for deletion)
                    if (tearoffDeleteMode) {
                        if (selectedTearoffsForDeletion.has(btnKey)) {
                            selectedTearoffsForDeletion.delete(btnKey);
                            buttonClone.classList.remove('tb-delete-selected');
                        } else {
                            selectedTearoffsForDeletion.add(btnKey);
                            buttonClone.classList.add('tb-delete-selected');
                        }
                        return;
                    }

                    buttonClone.classList.add('tb-toggle-on');
                    updateMomentaryIndicator(buttonClone, spec, true);
                    // Track momentary button state
                    if (spec.label === 'CODE') {
                        codeButtonPressed = true;
                        invalidateAllMarkers();
                    } else if (spec.label === 'SPEED') {
                        speedButtonPressed = true;
                        invalidateAllMarkers();
                    } else if (spec.label === 'VRI') {
                        vriButtonPressed = true;
                        invalidateAllMarkers();
                    }
                    if (spec.onHold) spec.onHold(true);
                    return;
                }

                // Incdec hold: start repeating inc/dec on left or middle click
                if (!isTearoff && spec.type === 'incdec') {
                    // Skip incdec if in delete mode (let deletion handler take over)
                    if (tearoffDeleteMode) {
                        // Let the middle-click delete handler run instead
                        if (e.button === 1) {
                            e.preventDefault();
                            e.stopPropagation();
                        }
                    } else {
                        const direction = e.button === 0 ? 'dec' : (e.button === 1 ? 'inc' : null);
                        if (direction) {
                            // Mark that we handled this in mousedown so click event doesn't double-execute
                            incdecHandledInMousedown.add(btnKey);

                        // Clear any existing timer for this button
                        if (incdecRepeatTimers.has(btnKey)) {
                            clearInterval(incdecRepeatTimers.get(btnKey).interval);
                            incdecRepeatTimers.delete(btnKey);
                        }

                        // Call the action immediately
                        if (direction === 'dec' && spec.onDec) {
                            spec.onDec();
                        } else if (direction === 'inc' && spec.onInc) {
                            spec.onInc();
                        }

                        // Update displays (both clone and master)
                        const updateDisplays = () => {
                            const valDiv = buttonClone.querySelector('.tb-value');
                            if (valDiv && spec.getValue) {
                                valDiv.textContent = spec.formatValue(spec.getValue());
                            }
                            updateFloatingMenuButton(buttonClone, spec);
                            // Also sync to master button
                            const masterEntry = tbElements.get(btnKey);
                            if (masterEntry && masterEntry.el) {
                                const masterValDiv = masterEntry.el.querySelector('.tb-value');
                                if (masterValDiv && spec.getValue) {
                                    masterValDiv.textContent = spec.formatValue(spec.getValue());
                                }
                            }
                        };
                        updateDisplays();

                        // Track initial mouse position to detect drag
                        const startX = e.clientX;
                        const startY = e.clientY;
                        let dragDetected = false;

                        // Start repeat after 300ms delay
                        const repeatTimer = setTimeout(() => {
                            // Only start repeat if no drag detected yet
                            if (!dragDetected) {
                                const interval = setInterval(() => {
                                    // Stop if drag was detected
                                    if (dragDetected) {
                                        clearInterval(interval);
                                        return;
                                    }
                                    if (direction === 'dec' && spec.onDec) {
                                        spec.onDec();
                                    } else if (direction === 'inc' && spec.onInc) {
                                        spec.onInc();
                                    }
                                    updateDisplays();
                                }, 50);

                                incdecRepeatTimers.set(btnKey, { interval, button: buttonClone, direction });
                            }
                        }, 300);

                        // Store timeout ID so we can cancel if needed
                        incdecRepeatTimers.set(btnKey, { interval: repeatTimer, button: buttonClone, direction, isTimeout: true });

                        // Track mousemove to detect drag
                        const dragDetectHandler = (moveE) => {
                            const dx = Math.abs(moveE.clientX - startX);
                            const dy = Math.abs(moveE.clientY - startY);
                            if (dx > 10 || dy > 10) {
                                dragDetected = true;
                                // Cancel the repeat timer
                                if (incdecRepeatTimers.has(btnKey)) {
                                    const timer = incdecRepeatTimers.get(btnKey);
                                    clearInterval(timer.interval);
                                    incdecRepeatTimers.delete(btnKey);
                                }
                                window.removeEventListener('mousemove', dragDetectHandler);
                            }
                        };

                        window.addEventListener('mousemove', dragDetectHandler, { once: false });

                        // Cleanup the drag detect handler on mouseup
                        const cleanupHandler = () => {
                            window.removeEventListener('mousemove', dragDetectHandler);
                        };
                        window.addEventListener('mouseup', cleanupHandler, { once: true });

                        return;
                        }
                    }
                }

                // Middle click (non-incdec)
                if (e.button === 1 && !isTearoff) {
                    e.preventDefault();
                    e.stopPropagation();
                    // Check if in delete mode and delete the floating tearoff
                    if (tearoffDeleteMode) {
                        // Delete the middle-clicked tearoff plus all selected ones
                        selectedTearoffsForDeletion.add(btnKey);

                        for (const key of selectedTearoffsForDeletion) {
                            const tearoff = activeTearoffs.get(key);
                            if (tearoff) {
                                tearoff.floatingEl.remove();
                                activeTearoffs.delete(key);
                            }
                        }

                        selectedTearoffsForDeletion.clear();
                        updateTearoffColors();
                        // Turn off delete mode after deleting
                        tearoffDeleteMode = false;
                        refreshAllButtons();
                        console.log('Tearoffs deleted');
                    } else {
                        handleBtnAction(spec, btnKey, true, spec.type === 'menu' ? buttonClone : undefined);
                    }
                }
            });

            // Mouseup: revert momentary toggle to off state, stop incdec repeating
            buttonClone.addEventListener('mouseup', (e) => {
                if (spec.type === 'toggle' && spec.isMomentary) {
                    e.stopPropagation();
                    buttonClone.classList.remove('tb-toggle-on');
                    updateMomentaryIndicator(buttonClone, spec, false);
                    // Track momentary button state
                    if (spec.label === 'CODE') {
                        codeButtonPressed = false;
                        invalidateAllMarkers();
                    } else if (spec.label === 'SPEED') {
                        speedButtonPressed = false;
                        invalidateAllMarkers();
                    } else if (spec.label === 'VRI') {
                        vriButtonPressed = false;
                        invalidateAllMarkers();
                    }
                    if (spec.onHold) spec.onHold(false);
                }

                // Stop incdec repeating
                if (spec.type === 'incdec' && incdecRepeatTimers.has(btnKey)) {
                    const timer = incdecRepeatTimers.get(btnKey);
                    clearInterval(timer.interval);
                    incdecRepeatTimers.delete(btnKey);
                }
            });

            // Mouseleave: revert momentary toggle if mouse leaves button while held, stop incdec repeating
            buttonClone.addEventListener('mouseleave', (e) => {
                if (spec.type === 'toggle' && spec.isMomentary) {
                    buttonClone.classList.remove('tb-toggle-on');
                    updateMomentaryIndicator(buttonClone, spec, false);
                    // Track momentary button state
                    if (spec.label === 'CODE') {
                        codeButtonPressed = false;
                        invalidateAllMarkers();
                    } else if (spec.label === 'SPEED') {
                        speedButtonPressed = false;
                        invalidateAllMarkers();
                    } else if (spec.label === 'VRI') {
                        vriButtonPressed = false;
                        invalidateAllMarkers();
                    }
                    if (spec.onHold) spec.onHold(false);
                }

                // Stop incdec repeating
                if (spec.type === 'incdec' && incdecRepeatTimers.has(btnKey)) {
                    const timer = incdecRepeatTimers.get(btnKey);
                    clearInterval(timer.interval);
                    incdecRepeatTimers.delete(btnKey);
                }
            });

            // Context menu prevention
            buttonClone.addEventListener('contextmenu', (e) => e.preventDefault());
        }

        container.appendChild(buttonClone);
    }

    // Add middle-click handler to delete tearoff when delete mode is active (BEFORE Leaflet event disabling)
    container.addEventListener('mousedown', (e) => {
        if (e.button === 1) {  // middle click
            e.preventDefault();
            e.stopPropagation();
            if (tearoffDeleteMode) {
                // Delete the middle-clicked tearoff plus all selected ones
                selectedTearoffsForDeletion.add(btnKey);

                for (const key of selectedTearoffsForDeletion) {
                    const tearoff = activeTearoffs.get(key);
                    if (tearoff) {
                        tearoff.floatingEl.remove();
                        activeTearoffs.delete(key);
                    }
                }

                selectedTearoffsForDeletion.clear();
                updateTearoffColors();
                // Turn off delete mode after deleting
                tearoffDeleteMode = false;
                refreshAllButtons();
                console.log('Tearoffs deleted');
            }
        }
    });

    // Add to page
    document.body.appendChild(container);

    // Prevent Leaflet from capturing events
    L.DomEvent.disableClickPropagation(container);
    L.DomEvent.disableScrollPropagation(container);

    // Setup dragging via the tearoff strip (use standard setupBoxDrag)
    const tearStrip = container.querySelector('.tb-tear');
    setupBoxDrag(container, tearStrip);

    // Position at the source button's location
    const sourceBtn = sourceEntry?.el;
    if (sourceBtn) {
        const rect = sourceBtn.getBoundingClientRect();
        container.style.left = rect.left + 'px';
        container.style.top = rect.top + 'px';
    } else {
        // Fallback position
        container.style.left = '100px';
        container.style.top = '100px';
    }

    // Start drag mode immediately after creation
    setTimeout(() => {
        const tearStrip = container.querySelector('.tb-tear');
        if (tearStrip && document.elementFromPoint(tearStrip.getBoundingClientRect().left + 5, tearStrip.getBoundingClientRect().top + 5) === tearStrip) {
            // Simulate mousedown on tearoff strip to start dragging
            const event = new MouseEvent('mousedown', {
                bubbles: true,
                cancelable: true,
                clientX: tearStrip.getBoundingClientRect().left + 5,
                clientY: tearStrip.getBoundingClientRect().top + 5,
            });
            tearStrip.dispatchEvent(event);
        }
    }, 0);

    return { container, buttonClone };
}

function setupTearoffDrag(tearEl, spec, btnKey) {
    tearEl.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;

        e.preventDefault();
        e.stopPropagation();

        // Gray tearoff strip (disabled) is non-functional - don't create tearoffs when one already exists
        if (tearEl.dataset.disabled === 'true') {
            return;
        }

        // Create new floating tearoff (only if one doesn't exist)
        if (!activeTearoffs.has(btnKey)) {
            const result = createFloatingTearoff(btnKey, spec);
            activeTearoffs.set(btnKey, { floatingEl: result.container, buttonClone: result.buttonClone });
            updateTearoffColors();

            // Apply current backlight brightness to the new tearoff immediately
            const l = scopeBcklght / 100;
            const backlightFactor = 0.6 + (l * 0.5);
            result.container.style.filter = `brightness(${backlightFactor})`;
        }
    });
}

function updateFloatingMenuButton(clickedEl, spec) {
    // Find which floating menu this button is in (if any)
    const isInToolbarMenu = (subMenuContainerEl && subMenuContainerEl.contains(clickedEl)) ||
                            (subSubMenuContainerEl && subSubMenuContainerEl.contains(clickedEl));
    const floatingMenuEl = clickedEl.closest('.tb-floating-menu');
    const isInFloatingMenu = !!floatingMenuEl;

    // If button was clicked in toolbar menu, update corresponding button in floating menu
    if (isInToolbarMenu) {
        const floatingMenus = document.querySelectorAll('.tb-floating-menu');
        for (const floatingMenu of floatingMenus) {
            const buttons = floatingMenu.querySelectorAll('.tb-btn');
            const clickedRow = clickedEl.closest('.tb-row');
            const rowIndex = Array.from(clickedRow.parentElement.children).indexOf(clickedRow);
            const colIndex = Array.from(clickedRow.children).indexOf(clickedEl);

            // For nested submenus, subtract 1 from rowIndex to account for parent button row in toolbar
            const isNestedSubmenu = subSubMenuContainerEl && subSubMenuContainerEl.contains(clickedEl);
            const adjustedRowIndex = isNestedSubmenu ? Math.max(0, rowIndex - 1) : rowIndex;
            const clickedBtnPosition = adjustedRowIndex * 10 + colIndex;

            if (buttons[clickedBtnPosition]) {
                const correspondingBtn = buttons[clickedBtnPosition];
                if (spec.type === 'toggle' && spec.isOn) {
                    const shouldBeOn = spec.isOn();
                    correspondingBtn.classList.toggle('tb-toggle-on', shouldBeOn);
                } else if (spec.type === 'incdec' && spec.getValue) {
                    const valDiv = correspondingBtn.querySelector('.tb-value');
                    if (valDiv) {
                        valDiv.textContent = spec.formatValue(spec.getValue());
                    }
                }
            }
        }
    }
    // If button was clicked in floating menu, update corresponding button in toolbar menu
    else if (isInFloatingMenu) {
        // Get position of clicked button
        const buttons = floatingMenuEl.querySelectorAll('.tb-btn');
        const clickedBtnIndex = Array.from(buttons).indexOf(clickedEl);

        // Find corresponding toolbar menu container and button
        let toolbarMenuContainer = null;
        if (subMenuContainerEl && subMenuContainerEl.style.display !== 'none') {
            toolbarMenuContainer = subMenuContainerEl;
        } else if (subSubMenuContainerEl && subSubMenuContainerEl.style.display !== 'none') {
            toolbarMenuContainer = subSubMenuContainerEl;
        }

        if (toolbarMenuContainer) {
            const toolbarButtons = toolbarMenuContainer.querySelectorAll('.tb-btn');
            if (toolbarButtons[clickedBtnIndex]) {
                const correspondingBtn = toolbarButtons[clickedBtnIndex];
                if (spec.type === 'toggle' && spec.isOn) {
                    const shouldBeOn = spec.isOn();
                    correspondingBtn.classList.toggle('tb-toggle-on', shouldBeOn);
                } else if (spec.type === 'incdec' && spec.getValue) {
                    const valDiv = correspondingBtn.querySelector('.tb-value');
                    if (valDiv) {
                        valDiv.textContent = spec.formatValue(spec.getValue());
                    }
                }
            }
        }
    }
}

function updateMomentaryIndicator(el, spec, isPressed) {
    const ind = el.querySelector('.tb-momentary-ind');
    if (!ind) return;

    // For momentary buttons, determine color based on whether button is currently pressed
    // When pressed (isPressed=true): button is ON (gray), so show BLACK triangle
    // When not pressed (isPressed=false): button is OFF (black), so show GRAY triangle
    const triangleColor = isPressed ? '#000000' : '#C7C7C7';

    // Set triangle color
    ind.style.color = triangleColor;
}

function createButton(spec, panelId, rowIdx, colIdx) {
    const el = document.createElement('div');
    el.className = 'tb-btn';
    const key = btnKey(panelId, rowIdx, colIdx);
    el.dataset.tbKey = key;

    // A widget is a menu cell that draws itself (Range slider, preset values, limit boxes).
    if (spec.type === 'widget') {
        el.classList.add('tb-widget', 'tb-dark');
        if (spec.cls) el.classList.add(spec.cls);
        tbElements.set(key, { el, spec, valDiv: null });
        L.DomEvent.disableClickPropagation(el);
        el.addEventListener('contextmenu', e => e.preventDefault());
        el.addEventListener('mousedown', e => { if (e.button === 1) e.preventDefault(); });
        spec.build(el);
        return el;
    }

    const isNosim = spec.type === 'nosim' || spec.nosim;

    if (isNosim) el.classList.add('tb-nosim');
    if (spec.cls) el.classList.add(spec.cls);

    // Gold tearoff strip (every button has one, per CRC spec)
    const tear = document.createElement('div');
    tear.className = 'tb-tear';
    el.appendChild(tear);

    // Content area (label + value + indicator)
    const content = document.createElement('div');
    content.className = 'tb-content';

    // Label
    const labelDiv = document.createElement('div');
    labelDiv.className = 'tb-label';
    labelDiv.textContent = spec.label;
    content.appendChild(labelDiv);

    // Value (for incdec)
    let valDiv = null;
    if ((spec.type === 'incdec' || spec.type === 'menu' || spec.type === 'toggle' || spec.type === 'cmd') && spec.getValue) {
        valDiv = document.createElement('div');
        valDiv.className = 'tb-value';
        valDiv.textContent = spec.formatValue(spec.getValue());
        content.appendChild(valDiv);
    }

    // No menu indicator: a menu button carries no triangle on the real toolbar (TI 6110.100
    // Table 2-3; CRC toolbar images). The only triangle is the momentary cut corner below.

    // Momentary toggle indicator triangle
    if (spec.type === 'toggle' && spec.isMomentary) {
        const momInd = document.createElement('div');
        momInd.className = 'tb-momentary-ind';
        momInd.textContent = '◀';
        el.appendChild(momInd);
        updateMomentaryIndicator(el, spec, false);
    }

    el.appendChild(content);

    // Toggle state
    if (spec.type === 'toggle' && !isNosim && spec.isOn && spec.isOn()) {
        el.classList.add('tb-toggle-on');
    }

    // Store reference (include valDiv for incdec buttons to avoid query overhead)
    tbElements.set(key, { el, spec, valDiv });

    // Setup tearoff drag for the strip
    setupTearoffDrag(tear, spec, key);

    // Event handling
    if (!isNosim) {
        // Left click
        el.addEventListener('click', (e) => {
            e.stopPropagation();
            // Ignore clicks on the tearoff strip
            if (!e.target.closest('.tb-tear')) {
                // Skip if this was already handled in mousedown (incdec buttons)
                if (incdecHandledInMousedown.has(key)) {
                    incdecHandledInMousedown.delete(key);
                    return;
                }

                // Skip normal toggle for momentary buttons (they only respond to hold, not click)
                if (!(spec.type === 'toggle' && spec.isMomentary)) {
                    // For menu buttons in floating menus, pass the button element as anchor
                    const isInFloatingMenu = el.closest('.tb-floating-menu');
                    const anchorForMenu = (spec.type === 'menu' && isInFloatingMenu) ? el : undefined;
                    handleBtnAction(spec, key, false, anchorForMenu);
                    // Update this button's visual state immediately (for menu buttons and floating menu buttons)
                    if (spec.type === 'toggle' && spec.isOn) {
                        const shouldBeOn = spec.isOn();
                        el.classList.toggle('tb-toggle-on', shouldBeOn);
                        // Also update floating menu button if in a floating menu
                        updateFloatingMenuButton(el, spec);
                    } else if (spec.type === 'incdec' && spec.getValue) {
                        const valDiv = el.querySelector('.tb-value');
                        if (valDiv) {
                            valDiv.textContent = spec.formatValue(spec.getValue());
                        }
                        // Also update floating menu button if in a floating menu
                        updateFloatingMenuButton(el, spec);
                        // Sync to tearoff
                        refreshButton(key);
                    }
                }
            }
        });

        // Mousedown: handle momentary toggle, middle-click, and incdec hold
        el.addEventListener('mousedown', (e) => {
            const isTearoff = e.target.closest('.tb-tear');

            // Momentary toggle: left-click shows "on" state while held
            if (e.button === 0 && !isTearoff && spec.type === 'toggle' && spec.isMomentary) {
                e.preventDefault();
                e.stopPropagation();

                // Check delete mode first (allow marking for deletion)
                if (tearoffDeleteMode) {
                    if (selectedTearoffsForDeletion.has(key)) {
                        selectedTearoffsForDeletion.delete(key);
                        el.classList.remove('tb-delete-selected');
                    } else {
                        selectedTearoffsForDeletion.add(key);
                        el.classList.add('tb-delete-selected');
                    }
                    return;
                }

                el.classList.add('tb-toggle-on');
                updateMomentaryIndicator(el, spec, true);
                // Track momentary button state
                if (spec.label === 'CODE') {
                    codeButtonPressed = true;
                    invalidateAllMarkers();
                } else if (spec.label === 'SPEED') {
                    speedButtonPressed = true;
                    invalidateAllMarkers();
                } else if (spec.label === 'VRI') {
                    vriButtonPressed = true;
                    invalidateAllMarkers();
                }
                if (spec.onHold) spec.onHold(true);
                return;
            }

            // Incdec hold: start repeating inc/dec on left or middle click
            if (!isTearoff && spec.type === 'incdec') {
                const direction = e.button === 0 ? 'dec' : (e.button === 1 ? 'inc' : null);
                if (direction) {
                    e.preventDefault();
                    e.stopPropagation();

                    // Mark that we handled this in mousedown so click event doesn't double-execute
                    incdecHandledInMousedown.add(key);

                    // Clear any existing timer for this button
                    if (incdecRepeatTimers.has(key)) {
                        clearInterval(incdecRepeatTimers.get(key).interval);
                        incdecRepeatTimers.delete(key);
                    }

                    // Call the action immediately
                    if (direction === 'dec' && spec.onDec) {
                        spec.onDec();
                    } else if (direction === 'inc' && spec.onInc) {
                        spec.onInc();
                    }

                    // Start repeat after 300ms delay
                    const repeatTimer = setTimeout(() => {
                        const interval = setInterval(() => {
                            if (direction === 'dec' && spec.onDec) {
                                spec.onDec();
                            } else if (direction === 'inc' && spec.onInc) {
                                spec.onInc();
                            }
                            // Update display and sync to tearoff
                            const valDiv = el.querySelector('.tb-value');
                            if (valDiv && spec.getValue) {
                                valDiv.textContent = spec.formatValue(spec.getValue());
                            }
                            updateFloatingMenuButton(el, spec);
                            // Sync to tearoff
                            refreshButton(key);
                        }, 50);

                        incdecRepeatTimers.set(key, { interval, button: el, direction });
                    }, 300);

                    // Store timeout ID so we can cancel if needed
                    incdecRepeatTimers.set(key, { interval: repeatTimer, button: el, direction, isTimeout: true });

                    // Update display and sync to tearoff
                    const valDiv = el.querySelector('.tb-value');
                    if (valDiv && spec.getValue) {
                        valDiv.textContent = spec.formatValue(spec.getValue());
                    }
                    updateFloatingMenuButton(el, spec);
                    // Sync to tearoff
                    refreshButton(key);
                    return;
                }
            }

            // Middle click for non-incdec buttons
            if (e.button === 1) {
                e.preventDefault();
                e.stopPropagation();
                // Ignore middle-clicks on the tearoff strip
                if (!isTearoff) {
                    handleBtnAction(spec, key, true);
                    // Update this button's visual state immediately
                    if (spec.type === 'incdec' && spec.getValue) {
                        const valDiv = el.querySelector('.tb-value');
                        if (valDiv) {
                            valDiv.textContent = spec.formatValue(spec.getValue());
                        }
                        // Also update floating menu button if in a floating menu
                        updateFloatingMenuButton(el, spec);
                        // Sync to tearoff
                        refreshButton(key);
                    }
                }
            }
        });

        // Mouseup: revert momentary toggle to off state, stop incdec repeating
        el.addEventListener('mouseup', (e) => {
            if (spec.type === 'toggle' && spec.isMomentary) {
                e.stopPropagation();
                el.classList.remove('tb-toggle-on');
                updateMomentaryIndicator(el, spec, false);
                // Track momentary button state
                if (spec.label === 'CODE') {
                    codeButtonPressed = false;
                    invalidateAllMarkers();
                } else if (spec.label === 'SPEED') {
                    speedButtonPressed = false;
                    invalidateAllMarkers();
                } else if (spec.label === 'VRI') {
                    vriButtonPressed = false;
                    invalidateAllMarkers();
                }
                if (spec.onHold) spec.onHold(false);
            }

            // Stop incdec repeating
            if (spec.type === 'incdec' && incdecRepeatTimers.has(key)) {
                const timer = incdecRepeatTimers.get(key);
                clearInterval(timer.interval);
                incdecRepeatTimers.delete(key);
            }
        });

        // Mouseleave: revert momentary toggle if mouse leaves button while held, stop incdec repeating
        el.addEventListener('mouseleave', (e) => {
            if (spec.type === 'toggle' && spec.isMomentary) {
                el.classList.remove('tb-toggle-on');
                updateMomentaryIndicator(el, spec, false);
                // Track momentary button state
                if (spec.label === 'CODE') {
                    codeButtonPressed = false;
                    invalidateAllMarkers();
                } else if (spec.label === 'SPEED') {
                    speedButtonPressed = false;
                    invalidateAllMarkers();
                } else if (spec.label === 'VRI') {
                    vriButtonPressed = false;
                    invalidateAllMarkers();
                }
                if (spec.onHold) spec.onHold(false);
            }

            // Stop incdec repeating
            if (spec.type === 'incdec' && incdecRepeatTimers.has(key)) {
                const timer = incdecRepeatTimers.get(key);
                clearInterval(timer.interval);
                incdecRepeatTimers.delete(key);
            }
        });

        // Prevent context menu on right-click
        el.addEventListener('contextmenu', (e) => e.preventDefault());
    } else {
        // nosim: prevent map interaction but no action
        el.addEventListener('click', (e) => e.stopPropagation());
        el.addEventListener('mousedown', (e) => {
            if (e.button === 1) { e.preventDefault(); e.stopPropagation(); }
        });
        el.addEventListener('contextmenu', (e) => e.preventDefault());
    }

    return el;
}

function renderPanel(spec, container) {
    const panel = document.createElement('div');
    panel.className = 'tb-panel';
    panel.dataset.tbPanel = spec.id;

    for (let ri = 0; ri < spec.rows.length; ri++) {
        const row = spec.rows[ri];
        const rowEl = document.createElement('div');
        rowEl.className = 'tb-row';
        for (let ci = 0; ci < row.length; ci++) {
            const btnEl = createButton(row[ci], spec.id, ri, ci);
            rowEl.appendChild(btnEl);
        }
        panel.appendChild(rowEl);
    }

    container.appendChild(panel);
    return panel;
}

function refreshButton(key) {
    const entry = tbElements.get(key);
    if (!entry) return;
    const { el, spec, valDiv } = entry;
    if (spec.type === 'widget') { if (spec.refresh && el.isConnected) spec.refresh(el); return; }
    if (spec.labelFn) { const l = el.querySelector('.tb-label'); if (l) l.textContent = spec.labelFn(); }
    if (spec.styleFn) spec.styleFn(el);
    const isNosim = spec.type === 'nosim' || spec.nosim;

    // Update value display (if valDiv exists and getValue is defined)
    if (valDiv && spec.getValue) {
        const newValue = String(spec.formatValue(spec.getValue()));
        valDiv.textContent = newValue;
        // Force browser repaint of the entire button
        if (el && el.offsetHeight) {
            void el.offsetHeight;
        }
    }

    // Update toggle state
    if (spec.type === 'toggle' && !isNosim && spec.isOn) {
        el.classList.toggle('tb-toggle-on', spec.isOn());
        // Update momentary indicator if it's a momentary button (only if not currently pressed)
        if (spec.isMomentary && !el.classList.contains('tb-toggle-on')) {
            updateMomentaryIndicator(el, spec, false);
        }
    }

    // Update menu-open state
    if (spec.type === 'menu') {
        const isOpen = tbState.openMenu === spec.menu || tbState.openSubMenu === spec.menu;
        el.classList.toggle('tb-menu-open', isOpen);
    }

    // Sync floating tearoff button clone if one exists
    const tearoff = activeTearoffs.get(key);
    if (tearoff && tearoff.buttonClone) {
        // Update clone's value display
        const cloneValDiv = tearoff.buttonClone.querySelector('.tb-value');
        if (cloneValDiv && spec.getValue) {
            const newValue = String(spec.formatValue(spec.getValue()));
            cloneValDiv.textContent = newValue;
        }

        // Update clone's toggle state (match original button exactly)
        if (spec.type === 'toggle' && !isNosim && spec.isOn) {
            const shouldBeOn = spec.isOn();
            if (shouldBeOn) {
                tearoff.buttonClone.classList.add('tb-toggle-on');
            } else {
                tearoff.buttonClone.classList.remove('tb-toggle-on');
            }
        }

        // Don't sync menu-open state to floating tearoff buttons — they remain independent
    }

    // Handle DELETE TEAROFF button styling when in delete mode
    if (spec.label && spec.label.includes('DELETE')) {
        if (tearoffDeleteMode) {
            el.classList.add('tb-menu-open');
        } else {
            el.classList.remove('tb-menu-open');
        }
        // Sync to floating tearoff if one exists
        const tearoff = activeTearoffs.get(key);
        if (tearoff && tearoff.buttonClone) {
            if (tearoffDeleteMode) {
                tearoff.buttonClone.classList.add('tb-menu-open');
            } else {
                tearoff.buttonClone.classList.remove('tb-menu-open');
            }
        }
    }
}

function refreshAllButtons() {
    for (const key of tbElements.keys()) {
        refreshButton(key);
    }
    if (window.EramDraw) EramDraw.setMenuOpen(tbState.openMenu === 'draw');
    updateTearoffColors();
}

function refreshAllSubMenus() {
    refreshAllButtons();
}

// ── Sub-menu management ──
// CRC behavior: when a menu opens, the master toolbar disappears and is replaced
// by a new toolbar: [pink parent button] + [sub-menu items extending right]

function cleanupMenuScrolling(containerEl) {
    if (!containerEl) return;
    if (containerEl._wheelHandler) { containerEl.removeEventListener('wheel', containerEl._wheelHandler); delete containerEl._wheelHandler; }
    if (containerEl._dragDown) { containerEl.removeEventListener('mousedown', containerEl._dragDown); window.removeEventListener('mousemove', containerEl._dragMove); window.removeEventListener('mouseup', containerEl._dragUp); delete containerEl._dragDown; delete containerEl._dragMove; delete containerEl._dragUp; }
    containerEl.style.cursor = '';
}

function setupMenuScrolling(containerEl) {
    if (!containerEl) return;
    cleanupMenuScrolling(containerEl);
    // Check if menu needs scrolling
    const menuRect = containerEl.getBoundingClientRect();
    if (menuRect.right > window.innerWidth - 4) {
        containerEl.style.maxWidth = (window.innerWidth - menuRect.left - 4) + 'px';
        containerEl.style.overflowX = 'auto';
        containerEl._wheelHandler = (e) => {
            if (e.deltaY !== 0) { e.preventDefault(); containerEl.scrollLeft += e.deltaY; }
        };
        containerEl.addEventListener('wheel', containerEl._wheelHandler, { passive: false });
        // Drag-to-scroll
        let _dragX = null, _dragScroll = 0;
        containerEl._dragDown = (e) => {
            if (e.button !== 0) return;
            _dragX = e.clientX; _dragScroll = containerEl.scrollLeft;
            containerEl.style.cursor = 'grabbing';
            e.preventDefault();
        };
        containerEl._dragMove = (e) => {
            if (_dragX === null) return;
            containerEl.scrollLeft = _dragScroll - (e.clientX - _dragX);
        };
        containerEl._dragUp = () => {
            _dragX = null; containerEl.style.cursor = 'grab';
        };
        containerEl.style.cursor = 'grab';
        containerEl.addEventListener('mousedown', containerEl._dragDown);
        window.addEventListener('mousemove', containerEl._dragMove);
        window.addEventListener('mouseup', containerEl._dragUp);
    }
}

function closeAllSubMenus() {
    tbState.openMenu = null;
    tbState.openSubMenu = null;
    if (subMenuContainerEl) {
        cleanupMenuScrolling(subMenuContainerEl);
        subMenuContainerEl.innerHTML = ''; subMenuContainerEl.style.display = 'none'; subMenuContainerEl.style.left = ''; subMenuContainerEl.style.top = ''; subMenuContainerEl.style.maxWidth = ''; subMenuContainerEl.style.overflowX = ''; subMenuContainerEl.scrollLeft = 0;
    }
    if (subSubMenuContainerEl) {
        cleanupMenuScrolling(subSubMenuContainerEl);
        subSubMenuContainerEl.innerHTML = ''; subSubMenuContainerEl.style.display = 'none'; subSubMenuContainerEl.style.left = ''; subSubMenuContainerEl.style.top = ''; subSubMenuContainerEl.style.maxWidth = ''; subSubMenuContainerEl.style.overflowX = ''; subSubMenuContainerEl.scrollLeft = 0;
    }
    // Restore all master buttons visibility and remove pink state
    if (masterPanelEl) {
        masterPanelEl.querySelectorAll('.tb-btn').forEach(btn => {
            btn.style.visibility = '';
            btn.classList.remove('tb-menu-open');
        });
    }
    refreshAllButtons();
}

function openFloatingMenu(menuId, anchorEl) {
    const menuSpec = SUB_MENUS[menuId];
    if (!menuSpec) return;

    // Get the button key from the anchor element
    const btnKey = anchorEl.dataset.tbKey;

    // Check if menu already open for this button — close it (toggle)
    if (activeFloatingMenus.has(btnKey)) {
        const existing = activeFloatingMenus.get(btnKey);
        if (existing.floatingMenuEl) {
            existing.floatingMenuEl.remove();
        }
        // Remove menu-open class from the button
        anchorEl.classList.remove('tb-menu-open');
        activeFloatingMenus.delete(btnKey);
        return;
    }

    // Create floating menu container
    const floatingMenu = document.createElement('div');
    floatingMenu.className = 'tb-floating-menu';

    // Check if this is a nested menu (parent menu is already floating)
    const parentFloatingMenu = anchorEl.closest('.tb-floating-menu');
    const isNestedMenu = !!parentFloatingMenu;

    if (isNestedMenu) {
        // Nested menu: position absolutely relative to viewport
        const anchorRect = anchorEl.getBoundingClientRect();
        floatingMenu.style.cssText = `
            position: fixed;
            left: ${anchorRect.right + 4}px;
            top: ${anchorRect.top}px;
            z-index: 972;
            user-select: none;
            background: #0000D4;
            border: 1px solid #FFFFFF;
        `;
    } else {
        // Top-level floating menu: position relative to parent container
        floatingMenu.style.cssText = `
            position: absolute;
            top: 0;
            left: 100%;
            margin-left: 4px;
            z-index: 971;
            user-select: none;
            background: #0000D4;
            border: 1px solid #FFFFFF;
        `;
    }

    // Build menu items into the floating container (don't force 2 rows for floating menus)
    buildSubMenuItems(menuSpec, menuId, floatingMenu, 0, false);

    // Append to the floating tearoff container so it moves with the button (for top-level menus)
    // or to the body (for nested menus that need fixed positioning)
    if (isNestedMenu) {
        document.body.appendChild(floatingMenu);
    } else {
        const floatingTearoff = anchorEl.closest('.tb-floating-tearoff');
        if (floatingTearoff) {
            floatingTearoff.appendChild(floatingMenu);
        } else {
            // Fallback: append to body if not in a floating tearoff (shouldn't happen)
            document.body.appendChild(floatingMenu);
        }
    }

    // Apply current backlight brightness to the floating menu
    const l = scopeBcklght / 100;
    const backlightFactor = 0.6 + (l * 0.5);
    floatingMenu.style.filter = `brightness(${backlightFactor})`;

    // Add menu-open class to the button for visual feedback
    anchorEl.classList.add('tb-menu-open');

    // Store in active menus map
    activeFloatingMenus.set(btnKey, { floatingMenuEl: floatingMenu, anchorEl: anchorEl });

    // Prevent Leaflet from capturing events
    L.DomEvent.disableClickPropagation(floatingMenu);
    L.DomEvent.disableScrollPropagation(floatingMenu);

    // Close menu when clicking outside (but not on the anchor button itself, toolbar buttons, or inside toolbar menus)
    const closeHandler = (e) => {
        // Check if click is on a toolbar menu button or inside a toolbar menu container
        const clickedBtn = e.target.closest('.tb-btn');
        const isToolbarBtn = clickedBtn && tbElements.has(clickedBtn.dataset.tbKey);
        const isInsideToolbarMenu = (subMenuContainerEl && subMenuContainerEl.contains(e.target)) ||
                                     (subSubMenuContainerEl && subSubMenuContainerEl.contains(e.target));

        if (!floatingMenu.contains(e.target) && !anchorEl.contains(e.target) && !isToolbarBtn && !isInsideToolbarMenu) {
            floatingMenu.remove();
            anchorEl.classList.remove('tb-menu-open');
            activeFloatingMenus.delete(btnKey);
            document.removeEventListener('mousedown', closeHandler);
        }
    };
    document.addEventListener('mousedown', closeHandler);

    // Close menu when an item is clicked
    floatingMenu.addEventListener('click', (e) => {
        if (e.target.closest('.tb-btn')) {
            setTimeout(() => {
                floatingMenu.remove();
                anchorEl.classList.remove('tb-menu-open');
                activeFloatingMenus.delete(btnKey);
            }, 10);
            document.removeEventListener('mousedown', closeHandler);
        }
    });
}

function openSubMenu(menuId, anchorEl) {
    const menuSpec = SUB_MENUS[menuId];
    if (!menuSpec) return;

    if (menuSpec.parentMenu) {
        // Nested sub-menu (e.g. weather under atc-tools, map-bright under bright)
        if (tbState.openSubMenu === menuId) {
            tbState.openSubMenu = null;
            if (subSubMenuContainerEl) {
                cleanupMenuScrolling(subSubMenuContainerEl);
                subSubMenuContainerEl.innerHTML = ''; subSubMenuContainerEl.style.display = 'none';
                subSubMenuContainerEl.style.maxWidth = ''; subSubMenuContainerEl.style.overflowX = ''; subSubMenuContainerEl.scrollLeft = 0;
            }
            refreshAllButtons();
            return;
        }
        tbState.openSubMenu = menuId;
        if (subSubMenuContainerEl) {
            cleanupMenuScrolling(subSubMenuContainerEl);
            subSubMenuContainerEl.innerHTML = '';
            subSubMenuContainerEl.style.display = 'block';
            subSubMenuContainerEl.style.maxWidth = '';
            subSubMenuContainerEl.style.overflowX = '';
            subSubMenuContainerEl.scrollLeft = 0;
            // Position at nested button's left edge within masterGrid
            const gridRect = subSubMenuContainerEl.parentElement.getBoundingClientRect();
            const anchorRect = anchorEl.getBoundingClientRect();
            subSubMenuContainerEl.style.left = (anchorRect.left - gridRect.left) + 'px';
            subSubMenuContainerEl.style.top = '0';
            buildInlineSubMenu(menuSpec, menuId, subSubMenuContainerEl);
            // Setup scrolling for nested submenu (was missing before)
            setupMenuScrolling(subSubMenuContainerEl);
        }
        refreshAllButtons();
        return;
    }

    // Top-level sub-menu
    if (tbState.openMenu === menuId) {
        closeAllSubMenus();
        return;
    }

    // Open new menu: keep clicked button in place (turn pink), hide others,
    // sub-menu items extend to the right of the clicked button.
    tbState.openMenu = menuId;
    tbState.openSubMenu = null;
    if (subSubMenuContainerEl) {
        cleanupMenuScrolling(subSubMenuContainerEl);
        subSubMenuContainerEl.innerHTML = ''; subSubMenuContainerEl.style.display = 'none'; subSubMenuContainerEl.style.left = '';
    }

    // Hide all master buttons except the clicked one (it stays in place, turns pink)
    masterPanelEl.querySelectorAll('.tb-btn').forEach(btn => {
        if (btn === anchorEl) {
            btn.classList.add('tb-menu-open');
        } else {
            btn.style.visibility = 'hidden';
        }
    });

    if (subMenuContainerEl) {
        subMenuContainerEl.innerHTML = '';
        subMenuContainerEl.style.display = 'block';
        const desiredLeft = anchorEl.offsetLeft + anchorEl.offsetWidth;
        subMenuContainerEl.style.left = desiredLeft + 'px';
        subMenuContainerEl.style.top = '0';
        const anchorRow = anchorEl.closest('.tb-row');
        const parentRowIdx = anchorRow ? Array.from(anchorRow.parentElement.children).indexOf(anchorRow) : 0;
        buildSubMenuItems(menuSpec, menuId, subMenuContainerEl, parentRowIdx);
        // Setup scrolling for top-level submenu
        setupMenuScrolling(subMenuContainerEl);
    }
    refreshAllButtons();
}

// Menu label lookup (maps menu ID → display label for the pink parent button)
const MENU_LABELS = {
    'atc-tools': 'ATC\nTOOLS', 'weather': 'WX', 'views': 'VIEWS',
    'check-lists': 'CHECK\nLISTS', 'cursor': 'CURSOR', 'geomap': 'MAP',
    'bright': 'BRIGHT', 'map-bright': 'MAP\nBRIGHT', 'font': 'FONT',
    'db-fields': 'DB\nFIELDS', 'radar-filter': 'RADAR\nFILTER',
    'range': 'RANGE', 'alt-lim': 'ALT LIM', 'draw': 'DRAW',
};

// Build sub-menu items only (no parent button — the real one stays in the master panel).
// parentRow = which visual row the parent is on. Data row 0 goes on parentRow, row 1 on parentRow+1, etc.
// forceMinRows = if true, render at least 2 rows (for toolbar); if false, render only needed rows (for floating menus)
function buildSubMenuItems(menuSpec, menuId, container, parentRow, forceMinRows = true) {
    if (parentRow === undefined) parentRow = 0;
    // For toolbar menus, always render at least 2 rows. For floating menus, render only what's needed.
    const totalRows = forceMinRows ? Math.max(2, menuSpec.rows.length) : menuSpec.rows.length;

    for (let vi = 0; vi < totalRows; vi++) {
        const rowEl = document.createElement('div');
        rowEl.className = 'tb-row';
        rowEl.style.height = '34px';

        if (vi < menuSpec.rows.length) {
            const rowData = menuSpec.rows[vi];
            for (let ci = 0; ci < rowData.length; ci++) {
                rowEl.appendChild(createButton(rowData[ci], menuSpec.id, vi, ci));
            }
        }

        container.appendChild(rowEl);
    }
}

// Legacy wrapper for nested sub-menus (still creates a pink parent button)
function buildInlineSubMenu(menuSpec, menuId, container, parentRow) {
    if (parentRow === undefined) parentRow = 0;
    const totalRows = Math.max(2, menuSpec.rows.length);

    for (let ri = 0; ri < totalRows; ri++) {
        const rowEl = document.createElement('div');
        rowEl.className = 'tb-row';
        rowEl.style.height = '34px';

        if (ri === 0) {
            const parentLabel = MENU_LABELS[menuId] || menuId.toUpperCase();
            const parentSpec = { label: parentLabel, type: 'menu', menu: menuId, cls: 'tb-tan' };
            const parentBtn = createButton(parentSpec, menuSpec.id + '-parent', 0, 0);
            parentBtn.classList.add('tb-menu-open');
            rowEl.appendChild(parentBtn);
        }

        const rowData = menuSpec.rows[ri];
        if (rowData) {
            for (let ci = 0; ci < rowData.length; ci++) {
                rowEl.appendChild(createButton(rowData[ci], menuSpec.id, ri, ci));
            }
        }
        container.appendChild(rowEl);
    }
}

function handleBtnAction(spec, key, isMiddle, anchorEl) {
    if (spec.type === 'menu') {
        // If anchorEl is provided (from floating tearoff), create a floating menu
        if (anchorEl && anchorEl.closest('.tb-floating-tearoff')) {
            openFloatingMenu(spec.menu, anchorEl);
        } else if (anchorEl && anchorEl.closest('.tb-floating-menu')) {
            // Menu button clicked in a floating menu - open nested menu as floating
            openFloatingMenu(spec.menu, anchorEl);
        } else {
            // Otherwise, use toolbar menu system
            const anchor = anchorEl || tbElements.get(key)?.el;
            if (anchor) openSubMenu(spec.menu, anchor);
        }
    } else if (spec.type === 'toggle') {
        if (spec.isOn && spec.onToggle) {
            spec.onToggle(!spec.isOn());
        }
        refreshAllButtons();
    } else if (spec.type === 'incdec') {
        if (isMiddle) {
            if (spec.onInc) spec.onInc();
        } else {
            if (spec.onDec) spec.onDec();
        }
        refreshButton(key);
        refreshAllButtons();
    } else if (spec.type === 'cmd') {
        if (spec.onCmd) spec.onCmd(key, isMiddle);
    }
}

// ════════════════════════════════════════════════════════════════════════════
// Build the toolbar DOM
// ════════════════════════════════════════════════════════════════════════════

function buildToolbar() {
    const tearoffContainer = document.getElementById('tb-tearoff');
    const masterContainer = document.getElementById('master-toolbar-container');

    // ── Tearoff button ──
    const tearoffBtn = document.createElement('div');
    tearoffBtn.id = 'tb-tearoff-btn';
    const goldStrip = document.createElement('div');
    goldStrip.className = 'tb-gold-strip';
    const tearLabel = document.createElement('div');
    tearLabel.className = 'tb-tearoff-label';
    tearLabel.textContent = 'TOOLBAR';
    tearoffBtn.appendChild(goldStrip);
    tearoffBtn.appendChild(tearLabel);
    tearoffContainer.appendChild(tearoffBtn);

    L.DomEvent.disableClickPropagation(tearoffContainer);
    L.DomEvent.disableScrollPropagation(tearoffContainer);

    // Gold strip = reposition; label area = toggle toolbar
    setupBoxDrag(tearoffContainer, goldStrip);

    tearLabel.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleMasterToolbar();
    });
    tearLabel.addEventListener('mousedown', (e) => {
        if (e.button === 1) {
            e.preventDefault();
            e.stopPropagation();
            toggleMasterToolbar();
        }
    });
    tearoffBtn.addEventListener('contextmenu', (e) => e.preventDefault());

    // ── Master toolbar container (fixed at top, not draggable) ──
    // Layout: [left gray bar + arrow] [button grid] [right gray bar]
    const masterRow = document.createElement('div');
    masterRow.className = 'tb-master-row';

    // Left gray bar with the toolbar's Up/Down arrow (TI 6110.100 2.2.5, Fig 2-8): it moves the
    // Master Toolbar between the top and bottom of the display. The manual's four containers
    // (two top, two bottom) collapse to top and bottom here: the Master Toolbar is the only
    // horizontal toolbar.
    const leftBar = document.createElement('div');
    leftBar.className = 'tb-side-bar';
    const arrowBtn = document.createElement('div');
    arrowBtn.className = 'tb-arrow-btn';
    arrowBtn.title = 'Move the toolbar to the other edge of the display';
    arrowBtn.innerHTML = '<svg viewBox="0 0 10 18"><line x1="5" y1="2" x2="5" y2="14" stroke="#fff" stroke-width="1.5"/><polygon points="1,11 5,17 9,11" fill="#fff"/></svg>';
    arrowBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        setToolbarBottom(!window._tbBottom);
        saveSettingsToLocalStorage();
    });
    arrowBtn.addEventListener('mousedown', (e) => {
        if (e.button === 1) { e.preventDefault(); e.stopPropagation(); }
    });
    // EDST (ours, owner 2026-12-22): in the empty gray above the arrow, opens or brings forward
    // the EDST (D-side) for this sector, as XX EDST does. Not an ERAM toolbar button.
    if (window.EramLink && !REPLAY_PAGE) {
        const ds = document.createElement('div');
        ds.className = 'tb-dside-btn';
        ds.textContent = 'EDST';
        ds.title = 'Not an ERAM button: open or bring forward the EDST (D-side) for this sector';
        ds.addEventListener('click', (e) => { e.stopPropagation(); EramLink.openPartner(myFacility, stationSector()); });
        ds.addEventListener('mousedown', (e) => { if (e.button === 1) { e.preventDefault(); e.stopPropagation(); } });
        leftBar.appendChild(ds);
    }
    leftBar.appendChild(arrowBtn);
    masterRow.appendChild(leftBar);

    // Button grid — master panel + sub-menus live here (same vertical position)
    const masterGrid = document.createElement('div');
    masterGrid.className = 'tb-master-grid';
    masterPanelEl = renderPanel(TB_MASTER, masterGrid);

    // Sub-menu container (replaces master panel in-place when menu is open)
    subMenuContainerEl = document.createElement('div');
    subMenuContainerEl.className = 'tb-submenu';
    subMenuContainerEl.style.display = 'none';
    masterGrid.appendChild(subMenuContainerEl);

    // Sub-sub-menu container (for nested menus like weather)
    subSubMenuContainerEl = document.createElement('div');
    subSubMenuContainerEl.className = 'tb-submenu';
    subSubMenuContainerEl.style.display = 'none';
    masterGrid.appendChild(subSubMenuContainerEl);

    masterRow.appendChild(masterGrid);

    // Right gray bar (extends to window edge)
    const rightBar = document.createElement('div');
    rightBar.className = 'tb-side-bar tb-right';
    masterRow.appendChild(rightBar);

    masterContainer.appendChild(masterRow);

    // Prevent map interactions
    L.DomEvent.disableClickPropagation(masterContainer);
    L.DomEvent.disableScrollPropagation(masterContainer);

    // Update RANGE display when map zooms or the window resizes
    map.on('zoomend resize', () => {
        refreshAllButtons();
    });
}

// Master Toolbar at the top or bottom of the display (the Up/Down arrow, 100 2.2.5).
function setToolbarBottom(bottom) {
    window._tbBottom = !!bottom;
    document.body.classList.toggle('tb-bottom', window._tbBottom);
}
setToolbarBottom(window._tbBottom);

function toggleMasterToolbar() {
    tbState.masterVisible = !tbState.masterVisible;
    const container = document.getElementById('master-toolbar-container');
    container.classList.toggle('tb-visible', tbState.masterVisible);
    document.getElementById('tb-tearoff-btn').classList.toggle('tb-active', tbState.masterVisible);
    document.body.classList.toggle('tb-active', tbState.masterVisible);

    if (!tbState.masterVisible) {
        closeAllSubMenus();
    } else {
        refreshAllButtons();
    }
    window._tbVisible = tbState.masterVisible;
    saveSettingsToLocalStorage();
}

// ── URL persistence for toolbar visibility ──
// Default to on; tb=0 in URL to hide
const _tbInitParams = new URLSearchParams(window.location.hash.slice(1));
if (_tbInitParams.get('tb') !== '0') {
    tbState.masterVisible = true;
    window._tbVisible = true;
}

// ── Initialize ──
buildToolbar();
if (window.EramDraw) {
    EramDraw.init(map, {
        changed: () => refreshAllButtons(),
        reject: (why) => { mca.feedback = [{ type: 'err', text: 'REJECT - ' + why }]; mcaRender(); },
    });
}
refreshAllButtons();  // Refresh button displays to show correct initial values
updateTearoffColors();  // Initialize tearoff strip colors
updateBorderBrightness();  // Initialize border brightness
updateToolbarBackgroundBrightness();  // Initialize toolbar background brightness
updateTextBrightness();  // Initialize text brightness
updateFdbBrightness();  // Initialize FDB brightness
updateLdbBrightness();  // Initialize LDB brightness
updateOnFreqBrightness();  // Initialize ON-FREQ brightness
updateLine4Brightness();   // Initialize LINE 4 brightness (TI 6110.100 Table 4-7)
updatePrTgtBrightness();  // Initialize PR TGT brightness
updatePrHistBrightness();  // Initialize PR HIST brightness
updateUnpTgtBrightness();  // Initialize UNP TGT brightness
updateUnpHistBrightness();  // Initialize UNP HIST brightness
updateToolbarBorderColor();  // Initialize toolbar border color
updateCursorBrightness();  // Initialize cursor brightness

// Apply initial visibility from URL
if (tbState.masterVisible) {
    document.getElementById('master-toolbar-container').classList.add('tb-visible');
    document.body.classList.add('tb-active');
    document.getElementById('tb-tearoff-btn').classList.add('tb-active');
}

})();  // end toolbar IIFE

// ════════════════════════════════════════════════════════════════════════════
// Replay system — delegates UI to /shared/replay-bar.js. The callbacks here
// stitch its high-level events (snapshot/batch/remove/time/seek/stop/start)
// into ERAM's existing flight-table, marker rendering, NEXRAD archive swap,
// and clock display.
// ════════════════════════════════════════════════════════════════════════════
(function() {

const replayToggleBtn = document.getElementById('replay-toggle-btn');

let replayPendingFlights = new Map(); // gufi → latest flight object (merged across batches)
let replayPendingRemoves = []; // gufi list
let replayRafId = null;

// Current map bounds expanded by a 50% buffer, as the server's viewport filter expects.
// The buffer keeps edge tracks (and their leaders/vectors) present and absorbs small pans.
function paddedBounds() {
    const b = map.getBounds().pad(0.5);
    return {
        minLat: b.getSouth(), minLon: b.getWest(),
        maxLat: b.getNorth(), maxLon: b.getEast()
    };
}

function replayFlush() {
    replayRafId = null;
    // Apply pending removes
    for (const gufi of replayPendingRemoves) {
        replayPendingFlights.delete(gufi);
        flights.delete(gufi);
        flightHistory.delete(gufi);
        const m = markers.get(gufi);
        if (m) { map.removeLayer(m); markers.delete(gufi); }
    }
    replayPendingRemoves = [];
    // Apply merged flights — each gufi processed exactly once with its latest state
    if (replayPendingFlights.size > 0) {
        for (const [, f] of replayPendingFlights) {
            processFlightUpdate(f);
        }
        replayPendingFlights.clear();
    }
}


function applyReplaySnapshot(arr) {
    // Reconcile instead of clear-all: update/add flights in the snapshot, then drop only
    // the ones no longer present (e.g. panned out of view).
    const seen = new Set();
    for (const f of arr) {
        f._clientLastUpdate = performance.now();
        if (f.assignedAltitude != null && f.reportedAltitude != null) {
            const aAlt = Math.round(f.assignedAltitude / 100);
            const rAlt = Math.round(f.reportedAltitude / 100);
            const d = rAlt - aAlt;
            f._altInitialSide = Math.abs(d) <= 2 ? 0 : (d < 0 ? -1 : 1);
        }
        flights.set(f.gufi, f);
        trackFacility(f);
        if (f.clearanceHeading || f.clearanceSpeed || f.clearanceText) {
            hsfShowMap.add(f.gufi);
        }
        seen.add(f.gufi);
    }
    for (const gufi of [...flights.keys()]) {
        if (seen.has(gufi)) continue;
        flights.delete(gufi);
        flightHistory.delete(gufi);
        const m = markers.get(gufi);
        if (m) { map.removeLayer(m); markers.delete(gufi); }
    }
}

function clearReplayState() {
    for (const [, m] of markers) map.removeLayer(m);
    markers.clear();
    flights.clear();
    flightHistory.clear();
    replayPendingFlights.clear();
    replayPendingRemoves = [];
    if (replayRafId) { cancelAnimationFrame(replayRafId); replayRafId = null; }
}

function initReplayBar() {
    if (!window.ReplayBar) { setTimeout(initReplayBar, 50); return; }
    // Incident replay: ?incident=<id> points the ReplayBar at the archived incident's own ERAM slice.
    const _incident = new URLSearchParams(location.search).get('incident');
    window.ReplayBar.init({
        wsPath:   _incident ? `/replay/incident/${encodeURIComponent(_incident)}/ws` : '/replay/ws',
        rangeUrl: _incident ? `/api/incident/${encodeURIComponent(_incident)}/range` : '/api/replay/range',
        rangeKey: 'eram',
        viewport: paddedBounds,
        onStart: () => {
            if (_ws) { _ws.onclose = null; _ws.close(); _ws = null; }
            clearReplayState();
            replayActive = true;
            _nexradReplaySlot = null;
            document.getElementById('connection-status').textContent = 'REPLAY';
            document.getElementById('connection-status').style.color = '#ff8c00';
        },
        onTime: (iso) => {
            replayCurrentTime = iso;
            renderClock();
            if (nexradLevel > 0) {
                const slot = nexradReplayTime();
                // Build the layer on the FIRST tick, not in onStart: onStart runs before any
                // clock exists, so nexradReplayTime() would still be null there and every tile
                // would fetch live weather — the bug this whole gate is for.
                if (slot && !nexradLayer) { _nexradReplaySlot = slot; updateNexrad(); }
                else if (slot && slot !== _nexradReplaySlot) { _nexradReplaySlot = slot; refreshNexrad(); }
            }
        },
        onSnapshot: (arr) => { applyReplaySnapshot(arr); },
        onBatch: (arr) => {
            for (const f of arr) if (f.gufi) replayPendingFlights.set(f.gufi, f);
            if (!replayRafId) replayRafId = requestAnimationFrame(replayFlush);
        },
        onRemove: (data) => {
            if (data && data.gufi) replayPendingRemoves.push(data.gufi);
            if (!replayRafId) replayRafId = requestAnimationFrame(replayFlush);
        },
        onSeek: () => clearReplayState(),
        onStop: () => {
            replayActive = false;
            replayCurrentTime = null;
            clearReplayState();
            _nexradReplaySlot = null;
            renderClock();
            if (nexradLevel > 0) refreshNexrad();
            saveSettingsToLocalStorage();
            if (INCIDENT_ID) {
                // Incident view: there is no live equivalent to return to.
                const _cs = document.getElementById('connection-status');
                if (_cs) { _cs.textContent = 'INCIDENT REPLAY — STOPPED'; _cs.style.color = '#ff8c00'; }
                return;
            }
            connectWs();
        },
    });

    // Push viewport updates when the map moves.
    map.on('moveend zoomend', () => window.ReplayBar.scheduleViewportSend && window.ReplayBar.scheduleViewportSend());

    // Sidebar REPLAY launcher toggles the floating bar.
    if (replayToggleBtn) {
        replayToggleBtn.addEventListener('click', () => {
            window.ReplayBar.toggle();
            replayToggleBtn.style.color = window.ReplayBar.isOpen() ? '#cccc44' : '';
        });
    }
}
initReplayBar();

})();  // end replay IIFE
