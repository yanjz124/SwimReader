/* The names below are called from inline on*= attributes in HTML that this file builds as
   template-literal strings, so no static analysis can see the reference. `exported` tells
   ESLint they are entry points rather than dead code — without it no-unused-vars reports
   them and the only way to a clean run would be deleting working features. Keep this list
   in step with the markup; a name that stops being referenced should be deleted, not listed. */
/* exported copyIcaoFpl, copyXml, toggleIcaoFpl, toggleSimbrief */
// ── State ────────────────────────────────────────────────────
const allFlights = new Map();
const knownFacilities = new Set();
let selectedGufi = null;
let currentDetail = null;
let activeTab = 'plan';
let expandedEvents = new Set();  // event indices with expanded XML
let xmlCache = {};               // `${gufi}:${index}` → xml string
let sortCol = 'callsign', sortAsc = true;
let searchTerm = '';
let ws = null;
let showIcao = false;
let showSb = false;      // SimBrief panel: picker + DISPATCH, revealed by the SIMBRIEF button
let lastIcaoText = '';

// Aircraft type → FAA legacy wake class (J/H/L/S+/S) — fallback when SFDPS doesn't
// publish wakeTurbulence for the flight (only ~1% of flights have it set).
let WAKE_BY_TYPE = {};
fetch('/wake-categories.json').then(r => r.json()).then(d => { WAKE_BY_TYPE = d; }).catch(() => {});

// FAA legacy wake → ICAO FPL wake category
//   J = Super  (e.g. A380, AN225)            ICAO: J
//   H = Heavy  (>136,000 kg)                  ICAO: H
//   L = Large  (FAA "Large", 41K–300K lb)    ICAO: M  (Medium)
//   S+ = Small medium (12.5K–41K lb)         ICAO: M  (mostly above 7,000 kg ICAO Medium boundary)
//   S = Small  (<12.5K lb)                    ICAO: L  (Light)
const LEGACY_TO_ICAO_WAKE = { J: 'J', H: 'H', L: 'M', 'S+': 'M', S: 'L' };

/**
 * Determine ICAO FPL Field 9 wake category for a flight.
 *  1. Use SFDPS aircraftDescription/@wakeTurbulence if it's already a valid ICAO code (J/H/M/L)
 *  2. Otherwise look up aircraft type in wake-categories.json (FAA legacy) and convert
 *  3. B757 family: FAA treats as Heavy for separation purposes — return H
 *  4. If unknown, return '?' (don't guess)
 */
function icaoWakeFor(d) {
    if (d.wakeCategory && /^[JHML]$/.test(d.wakeCategory)) return d.wakeCategory;
    const t = d.aircraftType;
    if (t) {
        // B757 family — FAA wake-classifies as Heavy
        if (/^B75[237]$/.test(t)) return 'H';
        const legacy = WAKE_BY_TYPE[t.toUpperCase()];
        if (legacy && LEGACY_TO_ICAO_WAKE[legacy]) return LEGACY_TO_ICAO_WAKE[legacy];
    }
    // Last-ditch: maybe SFDPS gave us a non-ICAO code — try translating
    if (d.wakeCategory && LEGACY_TO_ICAO_WAKE[d.wakeCategory]) return LEGACY_TO_ICAO_WAKE[d.wakeCategory];
    return '?';
}

// Historical flights: retained after server purge, size-capped
const MAX_HIST_BYTES = 50 * 1024 * 1024; // 50 MB
let historicalBytes = 0;

function trimHistorical() {
    if (historicalBytes <= MAX_HIST_BYTES) return;
    const hist = [];
    for (const [gufi, f] of allFlights) {
        if (f._historical) hist.push([gufi, f._removedAt || 0, f._histBytes || 0]);
    }
    hist.sort((a, b) => a[1] - b[1]); // oldest first
    while (historicalBytes > MAX_HIST_BYTES && hist.length > 0) {
        const [gufi, , bytes] = hist.shift();
        allFlights.delete(gufi);
        historicalBytes -= bytes;
    }
}

const statusEl   = document.getElementById('status');
const statsEl    = document.getElementById('stats');
const rowsEl     = document.getElementById('rows');
const searchEl   = document.getElementById('search');
const countEl    = document.getElementById('resultCount');
const filterStatus   = document.getElementById('filterStatus');
const filterFacility = document.getElementById('filterFacility');
const filterSector   = document.getElementById('filterSector');
const filterRules    = document.getElementById('filterRules');
const detailPanel = document.getElementById('detailPanel');
const detailBody  = document.getElementById('detailBody');

// ── WebSocket ────────────────────────────────────────────────
function connect() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(`${proto}//${location.host}/ws`);

    ws.onopen = () => {
        statusEl.textContent = 'LIVE';
        statusEl.className = 'status ok';
    };

    ws.onmessage = (e) => {
        const msg = JSON.parse(e.data);
        let dataChanged = false;
        if (msg.type === 'snapshot') {
            for (const f of msg.data) { allFlights.set(f.gufi, f); noteFacility(f); }
            dataChanged = true;
        } else if (msg.type === 'batch') {
            for (const f of msg.data) { allFlights.set(f.gufi, f); noteFacility(f); }
            dataChanged = true;
        } else if (msg.type === 'update') {
            allFlights.set(msg.data.gufi, msg.data);
            noteFacility(msg.data);
            dataChanged = true;
        } else if (msg.type === 'remove') {
            const rf = allFlights.get(msg.data.gufi);
            if (rf && !rf._historical) {
                rf._historical = true;
                rf._removedAt = Date.now();
                rf._histBytes = JSON.stringify(rf).length;
                historicalBytes += rf._histBytes;
                trimHistorical();
            }
            dataChanged = true;
        } else if (msg.type === 'stats') {
            // Stats updates the small status label only — no need to re-render the table.
            statsEl.textContent = `${(msg.data.flights || 0).toLocaleString()} flights  ${(msg.data.rate || 0).toFixed(0)} msg/s`;
        }
        if (dataChanged) scheduleRender();
    };

    ws.onclose = () => {
        statusEl.textContent = 'DISCONNECTED';
        statusEl.className = 'status';
        if (!window.idlePaused || !window.idlePaused()) setTimeout(connect, 2000);
    };
    ws.onerror = () => ws.close();
}

// Per-facility set of known sector IDs — used to populate the SECTOR dropdown
// when the user picks a facility. Sectors here are observed from any flight
// whose controllingFacility/handoffReceiving/handoffTransferring matches.
const knownSectors = new Map();  // facility (uppercase) -> Set<sector>
let _facDropdownDirty = false, _secDropdownDirty = false;

function noteFacility(f) {
    let changed = false;
    if (f.reportingFacility && !knownFacilities.has(f.reportingFacility)) {
        knownFacilities.add(f.reportingFacility);
        changed = true;
    }
    // Track sectors keyed by facility so the SECTOR dropdown can narrow
    // its options to whichever facility is currently selected.
    function note(facRaw, secRaw) {
        if (!facRaw || !secRaw) return;
        const fac = facRaw.trim().toUpperCase();
        const sec = secRaw.trim().toUpperCase();
        if (!fac || !sec) return;
        let s = knownSectors.get(fac);
        if (!s) { s = new Set(); knownSectors.set(fac, s); }
        if (!s.has(sec)) { s.add(sec); if (fac === (filterFacility.value || '').toUpperCase()) _secDropdownDirty = true; }
    }
    note(f.controllingFacility, f.controllingSector);
    if (f.handoffReceiving) {
        const [hf, hs] = String(f.handoffReceiving).split('/');
        note(hf, hs);
    }
    if (f.handoffTransferring) {
        const [hf, hs] = String(f.handoffTransferring).split('/');
        note(hf, hs);
    }
    if (changed) _facDropdownDirty = true;
}

// Defer dropdown rebuilds to the next animation frame so a snapshot of
// thousands of flights doesn't trigger thousands of innerHTML rewrites.
function flushDropdowns() {
    if (_facDropdownDirty) { _facDropdownDirty = false; rebuildFacilityDropdown(); }
    if (_secDropdownDirty) { _secDropdownDirty = false; rebuildSectorDropdown(); }
}
setInterval(flushDropdowns, 1000);

function rebuildFacilityDropdown() {
    const current = filterFacility.value;
    const sorted = [...knownFacilities].sort();
    filterFacility.innerHTML = '<option value="">All</option>' +
        sorted.map(f => `<option value="${f}"${f === current ? ' selected' : ''}>${f}</option>`).join('');
}

function rebuildSectorDropdown() {
    const fac = (filterFacility.value || '').toUpperCase();
    const current = filterSector.value;
    if (!fac) {
        // No facility selected → sector filter is disabled (everything else doesn't make sense).
        filterSector.innerHTML = '<option value="">All</option>';
        filterSector.disabled = true;
        return;
    }
    filterSector.disabled = false;
    const secs = [...(knownSectors.get(fac) || [])].sort();
    filterSector.innerHTML = '<option value="">All</option>' +
        secs.map(s => `<option value="${s}"${s === current ? ' selected' : ''}>${s}</option>`).join('');
    // If the previously-selected sector no longer matches the new facility,
    // fall back to "All" so we don't silently filter everyone out.
    if (current && !secs.includes(current)) filterSector.value = '';
}

// ── Render — virtualized rows ──
// We only render rows currently in the scroll viewport (~30 rows) instead of
// all 12K. The filter+sort step (`render()`) builds the full ordered list
// `filtered`; `renderViewport()` then materializes only the visible window.
//
// WS-driven re-renders are throttled to 500ms; user actions (sort/filter/
// search/scroll) bypass via renderNow() so the UI feels instant.
const ROW_HEIGHT = 24;          // px — must match .flight-row { height } in CSS
const ROW_BUFFER = 6;            // extra rows above/below viewport for smooth scroll
let filtered = [];               // current filter+sort result (full list)
let lastRenderedRange = { start: -1, end: -1 };

let renderPending = false;
const RENDER_THROTTLE_MS = 500;
let lastRenderAt = 0;
let renderTimer = null;
function scheduleRender() {
    if (renderPending) return;
    renderPending = true;
    const elapsed = Date.now() - lastRenderAt;
    const wait = Math.max(0, RENDER_THROTTLE_MS - elapsed);
    renderTimer = setTimeout(() => requestAnimationFrame(render), wait);
}
function renderNow() {
    if (renderTimer) { clearTimeout(renderTimer); renderTimer = null; }
    renderPending = false;
    requestAnimationFrame(render);
}


// ── Flights, not records ──────────────────────────────────────
// Each center's ERAM publishes its own copy of a flight plan under its own GUFI, so one airplane
// can arrive as two or three records. The server groups them (FlightGroups.cs) into one flight
// (`flightKey`), marks the copy that represents it (`flightPrimary`, omitted = true) and gives
// the flight a lifecycle. With ONE ROW PER FLIGHT on, only that copy is listed.
const LIFE_LABEL = {
    AIRBORNE: 'Airborne: radar positions arriving',
    PROPOSED: 'Proposed: filed, not departed',
    LANDED: 'Landed: SFDPS reported COMPLETED',
    CANCELLED: 'Cancelled',
    ENDED: 'Updates ended: SFDPS DROPPED and no radar for 60 s (left FAA airspace, went VFR, or landing never reported)',
    NO_RADAR: 'No radar: plan still ACTIVE but no position for 60 s',
    ARRIVED: 'Arrived: radar stopped within 20 nm of the destination, low over the field (SFDPS never reported the landing)',
    LEFT: 'Left FAA airspace: radar stopped, destination is outside the US',
};
function lifeOf(f) {
    if (f._historical) return 'HISTORICAL';
    if (f.lifecycle) return f.lifecycle;
    // Not grouped yet (first seconds after a restart): fall back to the raw status.
    return f.flightStatus === 'ACTIVE' ? 'AIRBORNE' : f.flightStatus === 'DROPPED' ? 'ENDED'
        : f.flightStatus === 'COMPLETED' ? 'LANDED' : (f.flightStatus || 'PROPOSED');
}
function passesStatus(f, fStatus) {
    const life = lifeOf(f);
    if (fStatus === 'historical') return life === 'HISTORICAL';
    if (life === 'HISTORICAL') return false;
    if (fStatus === 'active') return life === 'AIRBORNE';
    if (fStatus === 'dropped') return life === 'ENDED' || life === 'NO_RADAR' || life === 'LEFT';
    if (fStatus === 'proposed') return life === 'PROPOSED';
    if (fStatus === 'landed') return life === 'LANDED' || life === 'ARRIVED' || life === 'CANCELLED';
    return true;                                    // 'all'
}
const mergeCopiesEl = document.getElementById('mergeCopies');
// flightKey -> gufi of the copy to list. The server's pick, unless that copy is missing here
// (a pick that changed since the other copy's last update): then the freshest copy, so a flight
// can never end up with no row at all.
function representatives() {
    const best = new Map();
    for (const f of allFlights.values()) {
        if (f._historical || !f.flightKey) continue;
        const cur = best.get(f.flightKey);
        const score = (f.flightPrimary === false ? 0 : 1e6) - (f.posAge == null ? 1e5 : f.posAge);
        if (!cur || score > cur.score) best.set(f.flightKey, { gufi: f.gufi, score });
    }
    return best;
}
function hiddenCopy(f, reps) {
    if (!reps || f._historical || !f.flightKey) return false;
    const r = reps.get(f.flightKey);
    return !!r && r.gufi !== f.gufi;
}

function render() {
    renderPending = false;
    lastRenderAt = Date.now();
    const fStatus = filterStatus.value;
    const fFacility = filterFacility.value;
    const fSector = filterSector.value;
    const fRules = filterRules.value;
    const q = searchTerm.toUpperCase();
    const searching = q.length > 0;

    // ── Visibility rule (status filter is ABSOLUTE) ──
    //   historical = ONLY historical
    //   active     = ONLY live flightStatus='ACTIVE' (no historicals)
    //   dropped    = ONLY live flightStatus='DROPPED' (no historicals)
    //
    // When searching, hidden historical matches are surfaced via a count hint.

    filtered = [];   // module-level — drives renderViewport
    let histMatchesHidden = 0;
    const reps = mergeCopiesEl && mergeCopiesEl.checked ? representatives() : null;
    for (const f of allFlights.values()) {
        const isHist = !!f._historical;

        const okStatus = passesStatus(f, fStatus);

        if (!okStatus && isHist && searching && matchesSearch(f, q))
            histMatchesHidden++;

        if (!okStatus) continue;
        if (hiddenCopy(f, reps)) continue;
        if (fFacility && f.reportingFacility !== fFacility) continue;
        // SECTOR filter: match controlling OR either side of a handoff so
        // flights being handed in/out of the sector still show up in its view.
        if (fSector) {
            const want = fSector.toUpperCase();
            const cFac = (f.controllingFacility || '').toUpperCase();
            const cSec = (f.controllingSector || '').toUpperCase();
            const [hrFac, hrSec] = String(f.handoffReceiving || '').toUpperCase().split('/');
            const [htFac, htSec] = String(f.handoffTransferring || '').toUpperCase().split('/');
            const facMatch = (cFac === fFacility) || (hrFac === fFacility) || (htFac === fFacility);
            const secMatch = cSec === want || (hrSec === want) || (htSec === want);
            if (!facMatch || !secMatch) continue;
        }
        if (fRules && f.flightRules !== fRules) continue;
        if (searching && !matchesSearch(f, q)) continue;
        filtered.push(f);
    }

    filtered.sort((a, b) => {
        let va = getSortValue(a, sortCol);
        let vb = getSortValue(b, sortCol);
        if (va < vb) return sortAsc ? -1 : 1;
        if (va > vb) return sortAsc ? 1 : -1;
        return 0;
    });

    // Count display: clear, accurate, and offers a hint when historical
    // matches are hidden by the current Active/Dropped filter.
    let countText = `${filtered.length} shown`;
    if (histMatchesHidden > 0) {
        countText += `  (+${histMatchesHidden} historical hidden — switch filter to see)`;
    }
    countEl.textContent = countText;

    // Set the virtual list height so the scrollbar reflects the full
    // count even though we only render a window of rows.
    rowsEl.style.height = (filtered.length * ROW_HEIGHT) + 'px';
    lastRenderedRange = { start: -1, end: -1 };  // force re-render of viewport
    renderViewport();
}

// Render only the rows currently in (or near) the scroll viewport.
// Bound by row count + viewport height regardless of total filtered length.
function renderViewport() {
    const list = rowsEl.parentElement;   // .flight-list (the scroll container)
    if (!list) return;
    const scrollTop = list.scrollTop;
    const viewportH = list.clientHeight;
    const totalRows = filtered.length;

    let start = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - ROW_BUFFER);
    let end = Math.min(totalRows, Math.ceil((scrollTop + viewportH) / ROW_HEIGHT) + ROW_BUFFER);
    if (end <= start) { rowsEl.innerHTML = ''; return; }

    // Skip work when the visible window hasn't changed (common for live updates
    // that just bump filtered counts without changing what's in view).
    if (start === lastRenderedRange.start && end === lastRenderedRange.end) return;
    lastRenderedRange = { start, end };

    const html = [];
    for (let i = start; i < end; i++) {
        const f = filtered[i];
        const sel = f.gufi === selectedGufi ? ' selected' : '';
        html.push(renderRow(f, sel, i));
    }
    rowsEl.innerHTML = html.join('');

    rowsEl.querySelectorAll('.flight-row').forEach(el => {
        el.addEventListener('click', (e) => {
            if (e.target.dataset && e.target.dataset.action === 'pin') {
                e.stopPropagation();
                handlePinClick(el.dataset.gufi);
                return;
            }
            selectFlight(el.dataset.gufi);
        });
    });
}

// Listen to scroll events on the list container — re-render viewport
// on each scroll, throttled to one render per animation frame.
{
    let scrollPending = false;
    const list = rowsEl.parentElement;
    if (list) {
        list.addEventListener('scroll', () => {
            if (scrollPending) return;
            scrollPending = true;
            requestAnimationFrame(() => {
                scrollPending = false;
                renderViewport();
            });
        }, { passive: true });
    }
    // Also re-render on window resize (viewport height changes)
    window.addEventListener('resize', () => {
        lastRenderedRange = { start: -1, end: -1 };
        renderViewport();
    });
}

// Field-scoped search syntax (mirrors backend /api/history):
//   bare value         → matches default fields (callsign starts-with, origin/dest, reg, cid)
//   field:value        → matches a specific field (contains)
//   value with *       → wildcard (foo*, *foo, *foo*)
//   multiple terms     → AND'ed together (whitespace-separated)
const FIELD_ALIAS = {
    cs: 'callsign', callsign: 'callsign',
    op: 'operator', operator: 'operator', airline: 'operator',
    org: 'origin', origin: 'origin', from: 'origin', dep: 'origin',
    dest: 'destination', destination: 'destination', to: 'destination', arr: 'destination',
    type: 'aircraftType', actype: 'aircraftType', aircrafttype: 'aircraftType', ac: 'aircraftType',
    reg: 'registration', registration: 'registration',
    sq: 'squawk', squawk: 'squawk', beacon: 'squawk',
    rules: 'flightRules', flightrules: 'flightRules',
    ftype: 'flightType', flighttype: 'flightType',
    route: 'route', rte: 'route',
    star: 'star',
    rmk: 'remarks', remarks: 'remarks', rmks: 'remarks',
    altitude: 'assignedAltitude', alt: 'assignedAltitude',
    status: 'flightStatus', flightstatus: 'flightStatus',
    cid: 'computerId', computerid: 'computerId',
    fac: 'controllingFacility', facility: 'controllingFacility', controllingfacility: 'controllingFacility',
    sector: 'controllingSector', controllingsector: 'controllingSector',
    ho: 'handoffEvent', handoff: 'handoffEvent',
    text: 'clearanceText', clearancetext: 'clearanceText',
    tmi: 'tmiIds', tmiids: 'tmiIds',
    datalink: 'dataLinkCode', cpdlc: 'dataLinkCode',
    gufi: 'gufi', fdpsgufi: 'fdpsGufi'
};
// "All" mode default fields — broad match across the most useful fields.
const DEFAULT_FIELDS_ALL = [
    { f: 'callsign',            style: 'startsWith' },
    { f: 'origin',              style: 'airport' },
    { f: 'destination',         style: 'airport' },
    { f: 'aircraftType',        style: 'contains' },
    { f: 'route',               style: 'contains' },
    { f: 'remarks',             style: 'contains' },
    { f: 'squawk',              style: 'contains' },
    { f: 'registration',        style: 'startsWith' },
    { f: 'computerId',          style: 'exact' },
    { f: 'controllingFacility', style: 'contains' },
    { f: 'controllingSector',   style: 'contains' }
];

// Per-field default search style when the dropdown selects a single field
const SINGLE_FIELD_STYLE = {
    callsign:           'startsWith',
    aircraftType:       'contains',
    origin:             'airport',
    destination:        'airport',
    airport:            'airport',  // virtual: matches origin OR destination
    route:              'contains',
    remarks:            'contains',
    squawk:             'contains',
    registration:       'startsWith',
    computerId:         'exact',
    controllingSector:  'contains',
    tmiIds:             'contains'
};

let searchField = 'all';   // current dropdown selection

function defaultFieldsForCurrent() {
    if (searchField === 'all') return DEFAULT_FIELDS_ALL;
    if (searchField === 'airport')
        return [
            { f: 'origin',      style: 'airport' },
            { f: 'destination', style: 'airport' }
        ];
    return [{ f: searchField, style: SINGLE_FIELD_STYLE[searchField] || 'contains' }];
}

function parseQuery(raw) {
    const tokens = [];
    let buf = '', inQ = false;
    for (const c of raw) {
        if (c === '"') { inQ = !inQ; continue; }
        if (!inQ && /\s/.test(c)) {
            if (buf) { tokens.push(buf); buf = ''; }
        } else buf += c;
    }
    if (buf) tokens.push(buf);
    return tokens.map(t => {
        const i = t.indexOf(':');
        if (i > 0 && i < t.length - 1) return { field: t.slice(0, i).toLowerCase(), pat: t.slice(i + 1) };
        return { field: null, pat: t };
    });
}

function airportMatches(field, q) {
    field = (field || '').toUpperCase();
    q = (q || '').toUpperCase();
    if (field === q) return true;
    if (field.length === 4 && (field[0] === 'K' || field[0] === 'P') && field.slice(1) === q) return true;
    if (q.length === 4 && (q[0] === 'K' || q[0] === 'P') && field === q.slice(1)) return true;
    return false;
}

function wildcardMatch(value, pattern, defaultStyle) {
    value = String(value || '').toUpperCase();
    pattern = pattern.toUpperCase();
    if (pattern.indexOf('*') >= 0) {
        const lead = pattern.startsWith('*'), trail = pattern.endsWith('*');
        const core = pattern.replace(/^\*+|\*+$/g, '');
        if (!core) return value.length > 0;
        if (lead && trail) return value.includes(core);
        if (lead) return value.endsWith(core);
        if (trail) return value.startsWith(core);
        // Mid wildcards: split, anchor first/last
        const parts = pattern.split('*');
        let idx = 0;
        for (let i = 0; i < parts.length; i++) {
            if (!parts[i]) continue;
            const found = value.indexOf(parts[i], idx);
            if (found < 0) return false;
            if (i === 0 && found !== 0) return false;
            idx = found + parts[i].length;
        }
        if (parts[parts.length - 1] && !value.endsWith(parts[parts.length - 1])) return false;
        return true;
    }
    switch (defaultStyle) {
        case 'startsWith': return value.startsWith(pattern);
        case 'exact':      return value === pattern;
        case 'airport':    return airportMatches(value, pattern);
        case 'contains':
        default:           return value.includes(pattern);
    }
}

function matchesClause(f, c) {
    if (c.field) {
        const jsonField = FIELD_ALIAS[c.field];
        if (!jsonField) return false;
        const v = f[jsonField];
        if (v === undefined || v === null) return false;
        return wildcardMatch(String(v), c.pat, 'contains');
    }
    for (const { f: jf, style } of defaultFieldsForCurrent()) {
        const v = f[jf];
        if (v && wildcardMatch(String(v), c.pat, style)) return true;
    }
    return false;
}

function matchesSearch(f, q) {
    // Cache parsed clauses per query string to avoid re-parsing every flight
    if (matchesSearch._lastQ !== q) {
        matchesSearch._lastQ = q;
        matchesSearch._clauses = parseQuery(q);
    }
    const clauses = matchesSearch._clauses;
    if (clauses.length === 0) return true;
    for (const c of clauses) {
        if (!matchesClause(f, c)) return false;
    }
    return true;
}

function getSortValue(f, col) {
    switch (col) {
        case 'callsign': return f.callsign || '';
        case 'aircraftType': return f.aircraftType || '';
        case 'origin': return f.origin || '';
        case 'destination': return f.destination || '';
        case 'assignedAltitude': return f.assignedAltitude || 0;
        case 'interimAltitude': return f.interimAltitude || 0;
        case 'flightRules': return f.flightRules || '';
        case 'controllingFacility': return (f.controllingFacility || '') + (f.controllingSector || '');
        case 'squawk': return f.squawk || '';
        case 'dataLinkCode': return f.dataLinkCode && f.dataLinkCode.includes('J') ? 0 : 1;
        default: return '';
    }
}

function renderRow(f, selClass, index) {
    const alt = fmtAlt(f);
    const altCls = f.assignedVfr ? ' vfr' : '';
    const intAlt = f.interimAltitude ? `FL${Math.round(f.interimAltitude / 100)}` : '';
    const rules = f.flightRules === 'IFR' ? 'I' : f.flightRules === 'VFR' ? 'V' : (f.flightRules || '');
    const sector = f.controllingFacility
        ? f.controllingFacility + (f.controllingSector ? '/' + f.controllingSector : '')
        : '';
    const histCls = f._historical ? ' historical' : '';
    const life = lifeOf(f);
    const stCls = 'life-' + life.toLowerCase();
    const stTitle = (LIFE_LABEL[life] || life) + (f.flightStatus ? ' (SFDPS: ' + f.flightStatus + ')' : '')
        + (f.flightCopies ? ' · ' + f.flightCopies.length + ' center copies' : '');
    const pinState = pinRecords.get(f.gufi);
    const pinCls = !pinState ? '' : (pinState.pinned ? ' pinned' : ' grace');
    const pinChar = pinState && pinState.pinned ? '★' : '☆';
    const pinTitle = !pinState
        ? 'Pin to protect from history cleanup'
        : pinState.pinned
            ? 'Unpin (will be kept ≥24h after unpin)'
            : 'Recently unpinned — click to re-pin';
    const top = (index || 0) * ROW_HEIGHT;
    return `<div class="flight-row${selClass}${histCls}" data-gufi="${f.gufi}" style="top:${top}px">
        <span class="pin${pinCls}" data-action="pin" title="${pinTitle}">${pinChar}</span>
        <span class="cs" title="${f.callsign || ''}">${f.callsign || '????'}</span>
        <span title="${f.aircraftType || ''}">${f.aircraftType || ''}</span>
        <span class="dep" title="${f.origin || ''}">${f.origin || ''}</span>
        <span class="arr${f.divertTo ? ' dvt' : ''}" title="${f.divertTo ? `Filed to ${f.destination}; the route now ends at ${f.divertTo}` : (f.destination || '')}">${f.destination || ''}</span>
        <span class="alt${altCls}">${alt}</span>
        <span class="int">${intAlt}</span>
        <span class="rules">${rules}</span>
        <span class="sector" title="${sector}">${sector}</span>
        <span class="sqk">${f.squawk || ''}</span>
        <span class="dl ${f.dataLinkCode && f.dataLinkCode.includes('J') ? 'yes' : 'no'}">${f.dataLinkCode && f.dataLinkCode.includes('J') ? 'J' : ''}</span>
        <span class="st ${stCls}" title="${esc(stTitle)}"></span>
    </div>`;
}

function fmtAlt(f) {
    if (f.assignedVfr) {
        if (f.assignedAltitude) return `VFR/${Math.round(f.assignedAltitude / 100)}`;
        return 'VFR';
    }
    if (f.blockFloor && f.blockCeiling)
        return `${Math.round(f.blockFloor / 100)}B${Math.round(f.blockCeiling / 100)}`;
    if (f.assignedAltitude) {
        const fl = Math.round(f.assignedAltitude / 100);
        return f.assignedAltitude >= 18000 ? `FL${fl}` : `${Math.round(f.assignedAltitude)}`;
    }
    return '';
}

// ── Detail panel ─────────────────────────────────────────────
// Update only the .selected class on affected rows instead of rebuilding the
// entire table — saves ~50-200ms on click with thousands of rows.
function updateSelectionClasses(prevGufi, nextGufi) {
    if (prevGufi) {
        const prev = rowsEl.querySelector(`.flight-row[data-gufi="${CSS.escape(prevGufi)}"]`);
        if (prev) prev.classList.remove('selected');
    }
    if (nextGufi) {
        const next = rowsEl.querySelector(`.flight-row[data-gufi="${CSS.escape(nextGufi)}"]`);
        if (next) next.classList.add('selected');
    }
}

// Update only the pin star/class on a single row instead of re-rendering
// the whole table.
function updatePinCell(gufi) {
    const row = rowsEl.querySelector(`.flight-row[data-gufi="${CSS.escape(gufi)}"]`);
    if (!row) return;
    const cell = row.querySelector('.pin');
    if (!cell) return;
    const state = pinRecords.get(gufi);
    cell.classList.remove('pinned', 'grace');
    if (state) {
        if (state.pinned) cell.classList.add('pinned');
        else cell.classList.add('grace');
    }
    cell.textContent = (state && state.pinned) ? '★' : '☆';
}

async function selectFlight(gufi) {
    const prev = selectedGufi;
    selectedGufi = gufi;
    expandedEvents.clear();
    xmlCache = {};
    detailPanel.classList.remove('collapsed');
    updateSelectionClasses(prev, gufi);  // O(1) DOM change, no full re-render

    const local = allFlights.get(gufi);
    // Fast path: render local data immediately so the panel appears
    // without waiting for the network. For historical flights this is
    // the only data we'll ever have — server's /api/flights only knows
    // live flights and would 404 (50-200ms wasted round-trip).
    if (local) {
        currentDetail = Object.assign({}, local, {
            // _historical: came from /api/history (has events without XML)
            // _purged: live flight that 404'd (no events at all)
            // Don't mark historical as _purged — it has real (limited) events.
            _historical: !!local._historical,
            _purged: false,
            events: local.events || []
        });
        renderDetailHeader(currentDetail);
        renderActiveTab();
    }
    // Historical flights: skip the API call (server has no record).
    if (local && local._historical) return;
    try {
        const resp = await fetch(`/api/flights/${encodeURIComponent(gufi)}`);
        if (selectedGufi !== gufi) return;  // user clicked another row mid-fetch
        if (resp.ok) {
            currentDetail = await resp.json();
            currentDetail._purged = false;
            renderDetailHeader(currentDetail);
            renderActiveTab();
        } else if (!local) {
            // 404 and no local fallback — nothing to show
            currentDetail = null;
            return;
        } else {
            // 404 but we already showed local data — flag as purged so the
            // events tab shows the banner (live-without-history case).
            currentDetail._purged = true;
            renderDetailHeader(currentDetail);
            // Re-render active tab only if user is on events
            if (activeTab !== 'plan') renderActiveTab();
        }
    } catch {}
}

function closeDetail() {
    const prev = selectedGufi;
    selectedGufi = null;
    currentDetail = null;
    detailPanel.classList.add('collapsed');
    updateSelectionClasses(prev, null);
}

function renderDetailHeader(d) {
    document.getElementById('detailCallsign').textContent = d.callsign || '????';
    document.getElementById('detailType').textContent = [d.aircraftType, d.wakeCategory].filter(Boolean).join('/');
    const statEl = document.getElementById('detailStatus');
    if (d._purged || d._historical) {
        statEl.textContent = 'HISTORICAL';
        statEl.className = 'status-badge historical';
    } else {
        statEl.textContent = (d.flightStatus || '') + (d.statusInferred ? '*' : '');
        statEl.className = 'status-badge ' + (d.flightStatus || '').toLowerCase();
        // SFDPS said DROPPED, then kept sending radar positions on this flight; see DroppedStatus.
        statEl.title = d.statusInferred
            ? 'SFDPS reports DROPPED, but radar positions are still arriving, so this is shown as ACTIVE.'
            : (d.flightStatus === 'DROPPED'
                ? 'SFDPS: updates stopped before landing. Not necessarily on the ground; often a center that handed the flight off.'
                : '');
    }
    const life = lifeOf(d);
    if (life !== 'HISTORICAL') statEl.title = (LIFE_LABEL[life] || life) + (statEl.title ? '\n' + statEl.title : '');
    document.getElementById('eventCount').textContent = d.events ? ` (${d.events.length})` : '';
}

function renderActiveTab() {
    if (!currentDetail) return;
    if (activeTab === 'plan') {
        detailBody.innerHTML = renderFlightPlan(currentDetail);
        if (showSb) sbHydrate(currentDetail);
    } else {
        // Historical flights have events from /api/history (no XML expansion);
        // _purged means the live flight was 404'd with nothing in our local cache.
        const hasEvents = Array.isArray(currentDetail.events) && currentDetail.events.length > 0;
        if (currentDetail._purged && !hasEvents) {
            detailBody.innerHTML = '<div class="purge-banner">PURGED FROM SERVER &mdash; EVENT LOG UNAVAILABLE</div>';
        } else if (!hasEvents) {
            detailBody.innerHTML = '<div class="loading">No events recorded</div>';
        } else {
            const banner = currentDetail._historical
                ? '<div class="purge-banner">HISTORICAL &mdash; XML NOT AVAILABLE FOR ARCHIVED EVENTS</div>'
                : '';
            detailBody.innerHTML = banner + renderEventLog(currentDetail);
            attachEventHandlers();
        }
    }
}

// ── ICAO FPL ────────────────────────────────────────────────
function toIcao(lid) {
    if (!lid) return 'ZZZZ';
    if (lid.length >= 4) return lid.toUpperCase();
    return 'K' + lid.toUpperCase();
}

// A real ICAO aerodrome is exactly 4 letters. Anything else — a lat/long point
// (SFDPS "2802N/08913W" for oil-rig heli ops), a named fix, etc. — is NOT valid in
// ICAO field 13/16 and must be filed as ZZZZ with the point in field 18 (DEP//DEST//ALTN/).
// Putting the raw coordinate in field 13 breaks VATSIM's parser: it mis-reads the
// departure/off-block and then fails to split field 15, leaving speed+level in the route.
function isIcaoApt(code) { return /^[A-Z]{4}$/.test(code || ''); }
// Sanitize a non-airport point for field 18: strip slashes/spaces → clean token (2802N08913W).
function fieldPoint(s) { return (s || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }

function nasToIcaoRoute(route, origin, dest) {
    if (!route) return 'DCT';
    let r = route;
    r = r.replace(/\/\d{4}$/, '');           // strip trailing /HHMM ETE
    r = r.replace(/\.\./g, ' DCT ');         // .. = direct-to
    r = r.replace(/\./g, ' ');               // . = element separator
    // Strip origin/dest ICAO codes at boundaries
    if (origin) {
        const oI = toIcao(origin);
        r = r.replace(new RegExp('^\\s*(' + origin + '|' + oI + ')\\s*'), '');
    }
    if (dest) {
        const dI = toIcao(dest);
        r = r.replace(new RegExp('\\s*(' + dest + '|' + dI + ')\\s*$'), '');
    }
    return r.replace(/\s+/g, ' ').trim() || 'DCT';
}

function buildIcaoFpl(d) {
    // Field 7: Aircraft identification
    const f7 = d.callsign || 'ZZZZ';

    // Field 8: Flight rules + type of flight (S=scheduled, N=non-scheduled, G=GA, M=military, X=other)
    const rules = d.flightRules ? d.flightRules.charAt(0).toUpperCase() : 'I';
    const ftypeMap = { SCHEDULED: 'S', NON_SCHEDULED: 'N', GENERAL: 'G', MILITARY: 'M', OTHER: 'X' };
    const ftype = d.flightType ? (ftypeMap[d.flightType] || 'N') : 'N';
    const f8 = rules + ftype;

    // Field 9: Type/Wake (ICAO FPL conventions)
    //   - SFDPS aircraftDescription/@wakeTurbulence already uses ICAO codes (J/H/M/L)
    //   - For flights without it (~99% of our data), look up type in wake-categories.json
    //   - B757 family: FAA treats as Heavy
    //   - Unknown: '?' rather than guessing
    const acType = d.aircraftType || 'ZZZZ';
    const wake = icaoWakeFor(d);
    const f9 = acType + '/' + wake;

    // Field 10: Equipment & Capabilities / Surveillance
    // 10a: COM/NAV equipment letters (concatenated, no spaces)
    let f10a = '';
    if (d.communicationCode) f10a += d.communicationCode.replace(/\s+/g, '');
    if (d.navigationCode) f10a += d.navigationCode.replace(/\s+/g, '');
    // J codes from dataLinkCode (J1-J7 = CPDLC capabilities, e.g. "J4 J5")
    if (d.dataLinkCode) {
        const jCodes = d.dataLinkCode.match(/J\d/g) || [];
        for (const jc of jCodes) { if (!f10a.includes(jc)) f10a += jc; }
    }
    if (!f10a) f10a = d.equipmentQualifier || 'S';
    // S = Standard (VOR, VHF, ILS) — always present for IFR aircraft
    if (!f10a.includes('S')) f10a = 'S' + f10a;

    // Build Field 18 PBN/NAV first so we can set R and Z in 10a
    let pbnStr = '', navStr = '';
    if (d.pbnCode) {
        // PBN/ allows up to 8 codes; additional PBN capabilities (Z1,Z2,Z5,R1,P1,M1,M2) overflow to NAV/
        const allCodes = d.pbnCode.replace(/\s+/g, '').match(/.{2}/g) || [];
        const additional = new Set(['Z1','Z2','Z5','R1','P1','M1','M2']);
        const pbnCodes = [], navCodes = [];
        for (const c of allCodes) {
            if (additional.has(c)) navCodes.push(c);
            else pbnCodes.push(c);
        }
        // If standard codes exceed 8, overflow to NAV/ too
        if (pbnCodes.length > 8) navCodes.push(...pbnCodes.splice(8));
        pbnCodes.sort();
        navCodes.sort();
        pbnStr = pbnCodes.join('');
        navStr = navCodes.join('');
    }
    const hasDAT = !!d.otherDataLink;
    const hasCOM = !!d.otherCommunicationCapabilities;
    const hasNAV = navStr.length > 0 || !!d.otherNavigationCapabilities;
    // R in 10a when filing PBN/ in Field 18
    if (pbnStr && !f10a.includes('R')) f10a += 'R';
    // Z in 10a when filing NAV/, COM/, or DAT/ in Field 18
    if ((hasDAT || hasCOM || hasNAV) && !f10a.includes('Z')) f10a += 'Z';
    // Sort alphabetically: S always first, then remaining tokens sorted
    // Tokens are letter+digit pairs (E3, J4, B1) or single letters (D, G, R, W, Z)
    {
        const tokens = f10a.match(/[A-Z]\d|[A-Z]/g) || [];
        const rest = tokens.filter(t => t !== 'S');
        rest.sort();
        f10a = 'S' + rest.join('');
    }

    // 10b: Surveillance equipment (concatenated, no spaces)
    const f10b = d.surveillanceCode ? d.surveillanceCode.replace(/\s+/g, '') : 'C';
    const f10 = f10a + '/' + f10b;

    // Field 13: Departure aerodrome + EOBT (estimated off-block time).
    // ICAO FPL convention uses 0000 as placeholder when EOBT is unknown / non-scheduled.
    const depIcao = toIcao(d.origin);
    const depValid = isIcaoApt(depIcao);
    const dep = depValid ? depIcao : 'ZZZZ';
    let depTime = '0000';
    if (d.actualDepartureTime) {
        const dt = new Date(d.actualDepartureTime);
        depTime = String(dt.getUTCHours()).padStart(2, '0') +
                  String(dt.getUTCMinutes()).padStart(2, '0');
    }
    const f13 = dep + depTime;

    // Field 15: Cruising speed + level + route.
    // ICAO format requires N#### for speed and F### for level — use 0000/000 as
    // placeholder when filed values are unknown.
    // Prefer the pilot's filed TAS (requestedSpeed). Fall back to current ground
    // speed only when airborne (>40 kt) so a taxiing/parked value isn't filed as cruise.
    let speed = 'N0000';
    if (d.requestedSpeed) {
        speed = 'N' + String(Math.round(d.requestedSpeed)).padStart(4, '0');
    } else if (d.groundSpeed && d.groundSpeed > 40) {
        speed = 'N' + String(Math.round(d.groundSpeed)).padStart(4, '0');
    }
    // ICAO Field 15 shows the FILED level, not the current/interim ATC-assigned one.
    // Three-tier fallback, in order of how "filed" the value is:
    //   1) requestedAltitude — the pilot's own filed cruise from SFDPS
    //      <requestedAltitude>. This is the true "initial request" and must win:
    //      when we catch a flight already en route, originalAssignedAltitude can be
    //      a mid-flight interim/stepped level, not the filed cruise.
    //   2) originalAssignedAltitude — first ATC-assigned value we snapshotted, so
    //      later amendments don't overwrite it (used when no requested value exists)
    //   3) current assignedAltitude — last resort (very old flights, pre-feature)
    const filedAlt = d.requestedAltitude ?? d.originalAssignedAltitude ?? d.assignedAltitude;
    const filedVfr = d.originalAssignedVfr ?? d.assignedVfr;
    let level = 'F000';
    if (filedVfr) {
        level = 'VFR';
        if (filedAlt) level += '/' + String(Math.round(filedAlt / 100)).padStart(3, '0');
    } else if (d.blockFloor && d.blockCeiling) {
        // Block altitude is rare; use current since block isn't captured as
        // an "original" field.
        level = 'F' + String(Math.round(d.blockFloor / 100)).padStart(3, '0') +
                'F' + String(Math.round(d.blockCeiling / 100)).padStart(3, '0');
    } else if (filedAlt) {
        if (filedAlt >= 18000) {
            level = 'F' + String(Math.round(filedAlt / 100)).padStart(3, '0');
        } else {
            level = 'A' + String(Math.round(filedAlt / 100)).padStart(3, '0');
        }
    }
    // Use original (filed) route for ICAO FPL, fall back to current
    const routeSource = d.originalRoute || d.route;
    const route = nasToIcaoRoute(routeSource, d.origin, d.destination);
    const f15 = speed + level + ' ' + route;

    // Field 16: Destination + EET (estimated elapsed time) + alternate(s).
    // ICAO uses 0000 as placeholder when EET unknown.
    const destIcao = toIcao(d.destination);
    const destValid = isIcaoApt(destIcao);
    const dest = destValid ? destIcao : 'ZZZZ';
    let eet = '0000';
    if (d.eta && d.actualDepartureTime) {
        const diffMin = Math.round((new Date(d.eta) - new Date(d.actualDepartureTime)) / 60000);
        if (diffMin > 0 && diffMin < 6000) {
            eet = String(Math.floor(diffMin / 60)).padStart(2, '0') +
                  String(diffMin % 60).padStart(2, '0');
        }
    }
    // Alternate aerodrome(s) from SFDPS <arrivalAerodromeAlternate code="KMIA"/>.
    // Non-airport alternates become ZZZZ here and go to field 18 ALTN/ (same as dep/dest).
    let altnStr = '';
    const altnPoints = [];
    if (d.alternateAerodrome) {
        const mapped = d.alternateAerodrome.split(' ').filter(Boolean).map(a => {
            const ic = toIcao(a);
            if (isIcaoApt(ic)) return ic;
            altnPoints.push(fieldPoint(a));
            return 'ZZZZ';
        });
        altnStr = ' ' + mapped.join(' ');
    }
    const f16 = dest + eet + altnStr;

    // Field 18: Other information (per FAA FPL Quick Guide)
    const f18 = [];
    if (pbnStr) f18.push('PBN/' + pbnStr);
    // NAV/: PBN overflow codes + otherNavigationCapabilities from FIXM
    const navParts = [];
    if (navStr) navParts.push(navStr);
    if (d.otherNavigationCapabilities) navParts.push(d.otherNavigationCapabilities);
    if (navParts.length) f18.push('NAV/' + navParts.join(' '));
    if (d.otherCommunicationCapabilities) f18.push('COM/' + d.otherCommunicationCapabilities.trim());
    if (hasDAT) f18.push('DAT/' + d.otherDataLink.trim());
    // SUR/: from FIXM <surveillance otherSurveillanceCapabilities="...">
    // AAL Airbus flights file codes concatenated (260BC2I0 CANMANDATE) but SFDPS
    // spaces them out. Concatenate codes only for AAL+Airbus; keep raw for everyone else.
    if (d.otherSurveillanceCapabilities) {
        const isAalAirbus = /^AAL/.test(d.callsign || '') && /^A\d/.test(d.aircraftType || '');
        let sur = d.otherSurveillanceCapabilities.trim();
        if (isAalAirbus) {
            const surTokens = sur.split(/\s+/);
            sur = ''; let needSpace = false;
            for (const t of surTokens) {
                const isCode = /\d/.test(t);
                if (!isCode && sur) needSpace = true;
                if (needSpace) sur += ' ';
                sur += t;
                needSpace = !isCode;
            }
        }
        f18.push('SUR/' + sur);
    }
    // DEP/ DEST/ ALTN/ — required in field 18 when the aerodrome was filed as ZZZZ
    // (non-airport lat/long points). ICAO order places these after SUR, before DOF.
    if (!depValid && d.origin) f18.push('DEP/' + fieldPoint(d.origin));
    if (!destValid && d.destination) f18.push('DEST/' + fieldPoint(d.destination));
    if (altnPoints.length) f18.push('ALTN/' + altnPoints.join(' '));
    // DOF: date of flight (YYMMDD)
    if (d.actualDepartureTime) {
        const dt = new Date(d.actualDepartureTime);
        const dof = String(dt.getUTCFullYear() % 100).padStart(2, '0') +
                    String(dt.getUTCMonth() + 1).padStart(2, '0') +
                    String(dt.getUTCDate()).padStart(2, '0');
        f18.push('DOF/' + dof);
    }
    if (d.registration) f18.push('REG/' + d.registration);
    // EET/: estimated elapsed times to FIR boundaries
    if (d.estimatedElapsedTimes) f18.push('EET/' + d.estimatedElapsedTimes);
    // OPR/: operating organization name from SFDPS <operator><organization name="...">
    if (d.operator) f18.push('OPR/' + d.operator);
    // ORGN/: originator AFTN address from SFDPS <originator><aftnAddress>
    if (d.originator) f18.push('ORGN/' + d.originator);
    if (d.selcal) f18.push('SEL/' + d.selcal);
    if (d.modeSCode) f18.push('CODE/' + d.modeSCode);
    if (d.aircraftPerformance) f18.push('PER/' + d.aircraftPerformance);
    if (d.remarks) f18.push('RMK/' + d.remarks.replace(/\|/g, '').trim());
    const f18str = f18.length > 0 ? f18.join(' ') : '0';

    // Field 19 (supplementary info) intentionally omitted — SFDPS doesn't carry it
    // and placeholder values were misleading.
    return `(FPL-${f7}-${f8}\n-${f9}-${f10}\n-${f13}\n-${f15}\n-${f16}\n-${f18str})`;
}

// choice = what the AIRFRAME / VARIANT selectors below are set to:
//   choice.af      undefined -> use the flight's own registration (default)
//                  null      -> generic: send no tail data
//                  object    -> an aircraft-DB record {registration, type, selcal, icao24}
//   choice.variant a SimBrief "Variant or Airframe" id — passed as `type` so SimBrief opens on it.
// Picking the variant here matters: choosing it inside SimBrief afterwards wipes the registration,
// SELCAL and Mode-S that were pre-filled. Same reasoning as the dispatch page.
function buildSimBriefUrl(d, choice) {
    const af = choice ? choice.af : undefined;
    const variant = (choice && choice.variant) || '';
    return SimBrief.url(sbFlight(d), af, variant, choice && choice.type);
}

// A flight-table record -> the shared SimBrief flight shape (/shared/simbrief.js).
//
// Three things the old local builder got wrong, all of which failed silently because SimBrief
// ignores a parameter it doesn't recognize and just opens with the field blank:
//   - `hexcode` was sent top-level; it is an acdata field, so Mode-S never arrived.
//   - `extrarmk` was sent top-level for RMK/; it is an acdata field too, so remarks never arrived
//     (and the acdata copy only carried COM/DAT/SUR).
//   - cat / equip / transponder were set independently; SimBrief needs all three or it discards
//     all three, so any flight with no surveillance code silently lost its equipment string.
// The module applies the documented contract in one place for both pages.
function sbFlight(d) {
    const cs = d.callsign || '';
    const m = cs.match(/^([A-Z]{3})([A-Z0-9]+)$/);
    const altns = (d.alternateAerodrome || '').split(' ').filter(Boolean);
    const routeSource = d.originalRoute || d.route;
    const route = routeSource ? nasToIcaoRoute(routeSource, d.origin, d.destination) : '';
    const wake = icaoWakeFor(d);
    return {
        callsign: cs,
        airline: m ? m[1] : '',
        fltnum: m ? m[2] : cs,
        type: d.aircraftType,
        reg: d.registration,
        modeS: d.modeSCode,
        orig: d.origin, dest: d.destination, altn: altns[0] || '',
        route: (route && route !== 'DCT') ? route : '',
        altFt: (d.assignedAltitude && !d.assignedVfr) ? Math.round(d.assignedAltitude) : null,
        vfr: !!d.assignedVfr,
        wake: (wake && wake !== '?') ? wake : '',
        comCode: d.communicationCode, navCode: d.navigationCode,
        datalinkCode: d.dataLinkCode, equipQualifier: d.equipmentQualifier,
        transponder: d.surveillanceCode, pbn: d.pbnCode,
        comOther: d.otherCommunicationCapabilities,
        datOther: d.otherDataLink,
        surOther: d.otherSurveillanceCapabilities,
        remarks: d.remarks,
    };
}

function toggleIcaoFpl() {
    showIcao = !showIcao;
    renderActiveTab();
}

// SIMBRIEF opens the panel rather than jumping straight out, so the airframe and variant can be
// set before dispatching. Nothing about the flight is fetched until it's opened.
function toggleSimbrief() {
    showSb = !showSb;
    renderActiveTab();
}

// Robust clipboard copy. On mobile / iOS Safari navigator.clipboard is often
// unavailable or rejects silently (no secure-context gesture, permissions policy,
// not-focused) — the old code had no .catch/fallback so the button did nothing.
// Try the async API, fall back to a temporary textarea + execCommand (with the
// iOS-safe range selection), and always give the button visible feedback.
function copyText(text, btn, okLabel, idleLabel) {
    okLabel = okLabel || 'COPIED';
    idleLabel = idleLabel || (btn ? btn.textContent : '');
    const flash = label => { if (btn) { btn.textContent = label; setTimeout(() => { btn.textContent = idleLabel; }, 1500); } };
    const legacy = () => {
        let ok = false;
        try {
            const ta = document.createElement('textarea');
            ta.value = text;
            // iOS Safari WON'T copy from a readonly field via execCommand — it must be
            // contentEditable + not readonly. font-size:16px stops the focus-zoom. This
            // path also works over plain HTTP, where navigator.clipboard is unavailable.
            ta.contentEditable = 'true';
            ta.style.cssText = 'position:fixed;top:0;left:-9999px;font-size:16px;';
            document.body.appendChild(ta);
            const range = document.createRange();
            range.selectNodeContents(ta);
            const sel = window.getSelection();
            sel.removeAllRanges(); sel.addRange(range);
            ta.setSelectionRange(0, text.length);   // iOS needs an explicit range
            ok = document.execCommand('copy');
            sel.removeAllRanges();
            document.body.removeChild(ta);
        } catch (e) { ok = false; }
        if (ok) { flash(okLabel); return; }
        // Last resort (e.g. some iOS-over-HTTP cases): surface the text so it can be
        // selected + copied by hand, and hint that HTTPS makes one-tap copy work.
        flash('✕ COPY FAILED');
        try { window.prompt('Copy failed — select all, then copy. (One-tap copy needs HTTPS.)', text); } catch (e) {}
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(() => flash(okLabel)).catch(legacy);
    } else {
        legacy();
    }
}

function copyIcaoFpl(ev) {
    ev.stopPropagation();
    copyText(lastIcaoText, ev.currentTarget || ev.target, 'COPIED', 'COPY');
}

// ── Fake fuel endurance — VATSIM prefile ONLY ────────────────────────────────
// SWIM/SFDPS carries no fuel or endurance data (ICAO Field 19 is never in the feed),
// so the ICAO FPL we build/display/copy deliberately omits it. But VATSIM's prefile
// form has a required "Fuel Endurance" field that would otherwise have to be invented
// by hand every time. We synthesize a realistic value from the flight's enroute time:
//   endurance = enroute + reserve,  reserve = max(FUEL_RESERVE_MIN, FUEL_RESERVE_PCT × enroute)
// This is injected ONLY into the VATSIM prefile link (buildVatsimRaw), never into the
// ICAO FPL text shown or copied.
//
// The E/ value is ALWAYS emitted, even when we have no enroute basis. VATSIM's
// prefile form pre-populates from your last saved plan and the raw= import only
// *sets* the fields the raw actually contains — anything absent keeps the
// previous flight's value. Endurance is a required field there, so omitting it
// guaranteed a stale carry-over from the flight you prefiled before this one.
// Same reasoning as the '0000' EET placeholder in field 16: assert the field.
const FUEL_RESERVE_MIN = 45;    // minimum extra endurance beyond enroute time (minutes)
const FUEL_RESERVE_PCT = 0.15;  // ...or this fraction of enroute time, whichever is larger
const FUEL_FALLBACK_HHMM = '0200';  // placeholder when enroute time is unknown

// Enroute time (minutes) from filed ETA vs off-block — same basis as Field 16 EET.
function enrouteMinutes(d) {
    if (!d.eta || !d.actualDepartureTime) return null;
    const m = Math.round((new Date(d.eta) - new Date(d.actualDepartureTime)) / 60000);
    return (m > 0 && m < 6000) ? m : null;
}

// Synthesized endurance as ICAO HHMM. Never null — see the note above on why the
// field must always be asserted for the VATSIM prefile.
function fakeEnduranceHHMM(d) {
    const enroute = enrouteMinutes(d);
    if (enroute == null) return FUEL_FALLBACK_HHMM;
    const reserve = Math.max(FUEL_RESERVE_MIN, Math.round(enroute * FUEL_RESERVE_PCT));
    const total = enroute + reserve;
    return String(Math.floor(total / 60)).padStart(2, '0') + String(total % 60).padStart(2, '0');
}

// VATSIM prefile raw = the ICAO FPL with a Field 19 endurance (E/hhmm) appended before
// the closing paren.
function buildVatsimRaw(d, icaoText) {
    // VATSIM's raw-FPL importer doesn't understand the ICAO "A" (below-transition
    // altitude) level format, so a low-level plan (e.g. A030 for a 3000 ft heli) leaves
    // the Altitude/Airspeed fields blank and dumps the whole "N0139A030 …" field 15 into
    // the route. Rewrite the field-15 level A###→F### for the VATSIM link ONLY (F030 =
    // 3000 ft to VATSIM); the displayed/copied ICAO FPL keeps the correct A### form.
    // Anchored to the speed token at a field-line start so route fixes are never touched.
    let raw = icaoText.replace(/(\n-[KNM]\d{3,4})A(\d{3})\b/, '$1F$2');
    return raw.replace(/\)\s*$/, `\n-E/${fakeEnduranceHHMM(d)})`);
}

function renderFlightPlan(d) {
    const routeHtml = d.route
        ? `<div class="section"><h3>ROUTE</h3><div class="route-text">${esc(d.route)}</div></div>`
        : '';
    const purgeBanner = d._purged
        ? '<div class="purge-banner">PURGED FROM SERVER &mdash; SHOWING LAST KNOWN DATA</div>'
        : (d._historical
            ? '<div class="purge-banner">HISTORICAL &mdash; loaded from saved history</div>'
            : '');

    // ICAO FPL toggle
    lastIcaoText = buildIcaoFpl(d);
    const icaoHtml = showIcao
        ? `<div class="icao-block"><button class="icao-copy" onclick="copyIcaoFpl(event)">COPY</button>${esc(lastIcaoText).replace(/\n/g, '<br>')}</div>`
        : '';
    const icaoBtn = `<button class="icao-btn" onclick="toggleIcaoFpl()">${showIcao ? 'HIDE ICAO FPL' : 'ICAO FPL'}</button>`;
    const sbBtn = `<button class="icao-btn" onclick="toggleSimbrief()">${showSb ? 'HIDE SIMBRIEF' : 'SIMBRIEF'}</button>`;
    const vatUrl = 'https://my.vatsim.net/pilots/flightplan?raw=' + encodeURIComponent(buildVatsimRaw(d, lastIcaoText));
    const vatBtn = `<a class="icao-btn simbrief-btn" href="${esc(vatUrl)}" target="_blank" rel="noopener">VATSIM</a>`;
    // TDLS history for this callsign — every CPDLC clearance and departure event it has on record,
    // across every day and airport. Useful for a historical flight, where the live TDLS view has
    // nothing left to show.
    // FlightAware for this flight. /live/flight/ takes the ident, which is the callsign (a GA
    // flight's callsign is its tail), and lands on the current leg or the most recent one.
    const faBtn = d.callsign
        ? `<a class="icao-btn simbrief-btn" href="https://www.flightaware.com/live/flight/${encodeURIComponent(d.callsign)}" target="_blank" rel="noopener">FLIGHTAWARE</a>`
        : '';
    const tdlsBtn = d.callsign
        ? `<a class="icao-btn simbrief-btn" href="/tdls?mode=history&q=${encodeURIComponent(d.callsign)}" target="_blank" rel="noopener" title="CPDLC clearances and departure events recorded for ${esc(d.callsign)}">TDLS HISTORY</a>`
        : '';

    return `${purgeBanner}${icaoBtn}${sbBtn}${vatBtn}${faBtn}${tdlsBtn}${showSb ? sbPickerHtml(d) : ''}${icaoHtml}
        ${section('Identity', [
            ['Callsign', d.callsign],
            ['Aircraft Type', d.aircraftType],
            ['Registration', d.registration],
            ['Wake Category', d.wakeCategory],
            ['Mode S', d.modeSCode],
            ['SELCAL', selcalFor(d)],
            ['CID', fmtCids(d)],
            ['GUFI', d.gufi],
        ])}
        ${section('Flight Plan', [
            ['Origin', d.origin],
            ['Destination', d.destination],
            // The route was amended to end at another airport, the destination was not; see RouteDiversion.
            ['Route ends at', d.divertTo ? d.divertTo + ' (possible diversion)' : null, 'warn'],
            ['Alternate', d.alternateAerodrome],
            ['Flight Rules', d.flightRules],
            ['Flight Type', d.flightType],
            ['STAR', d.star],
            ['Req. Altitude', d.requestedAltitude ? `FL${Math.round(d.requestedAltitude / 100)}` : null],
            ['Req. Speed', d.requestedSpeed ? Math.round(d.requestedSpeed) + ' kt' : null],
            ['EET (FIR)', d.estimatedElapsedTimes],
            ['Operator', d.operator],
            ['Originator', d.originator],
            ['Remarks', d.remarks, d.remarks ? 'warn' : ''],
        ])}
        ${routeHtml}
        ${d.originalRoute && d.originalRoute !== d.route
            ? `<div class="section"><h3>ORIGINAL ROUTE</h3><div class="route-text">${esc(d.originalRoute)}</div></div>`
            : ''}
        ${section('Altitude', [
            ['Assigned', d.assignedAltitude ? fmtAltDetail(d) : null, 'hl'],
            ['Interim', d.interimAltitude ? `FL${Math.round(d.interimAltitude / 100)} (${Math.round(d.interimAltitude)} ft)` : null, 'warn'],
            ['Reported', d.reportedAltitude ? `FL${Math.round(d.reportedAltitude / 100)}` : null],
        ])}
        ${section('Position', [
            ['Latitude', d.latitude?.toFixed(4)],
            ['Longitude', d.longitude?.toFixed(4)],
            ['Ground Speed', d.groundSpeed ? Math.round(d.groundSpeed) + ' kt' : null],
        ])}
        ${section('Ownership', [
            ['Reporting', d.reportingFacility, 'accent'],
            ['Controlling', d.controllingFacility ? d.controllingFacility + (d.controllingSector ? '/' + d.controllingSector : '') : null, 'accent'],
            ['Handoff', d.handoffEvent ? `${d.handoffEvent}: ${d.handoffTransferring || '?'} \u2192 ${d.handoffReceiving || '?'}` : null, 'accent'],
            ['Accepting', d.handoffAccepting],
            ['Point-out', d.pointoutOriginatingUnit ? `${d.pointoutOriginatingUnit} \u2192 ${d.pointoutReceivingUnit || '?'}` : null],
        ])}
        ${eramScopeLink(d)}
        ${section('Beacon', [
            ['Squawk', d.squawk],
            ['Assigned Sqk', d.assignedSquawk],
        ])}
        ${section('Clearance', [
            ['Heading', d.clearanceHeading],
            ['Speed', d.clearanceSpeed],
            ['Text', d.clearanceText],
        ])}
        ${section('Equipment / Capabilities', [
            ['Equipment (10a)', d.equipmentQualifier],
            ['PBN', d.pbnCode],
            ['Navigation', [d.navigationCode, d.otherNavigationCapabilities].filter(Boolean).join('  ') || null],
            ['Communication', [d.communicationCode, d.otherCommunicationCapabilities].filter(Boolean).join('  ') || null],
            ['Data Link', [d.dataLinkCode, d.otherDataLink].filter(Boolean).join('  ') || null, d.dataLinkCode?.includes('J') ? 'accent' : ''],
            ['Surveillance', [d.surveillanceCode, d.otherSurveillanceCapabilities].filter(Boolean).join('  ') || null],
            ['Performance', d.aircraftPerformance],
        ])}
        ${section('Times', [
            ['Dep Time', d.actualDepartureTime ? fmtTime(d.actualDepartureTime) : null],
            ['ETA', d.eta ? fmtTime(d.eta) : null],
            ['Coord Time', d.coordinationTime ? fmtTime(d.coordinationTime) : null],
            ['Coord Fix', d.coordinationFix],
        ])}
        ${section('TMI', [
            ['TMI IDs', d.tmiIds],
        ])}
    `;
}

function renderEventLog(d) {
    if (!d.events || d.events.length === 0) {
        return '<div class="loading">No events recorded</div>';
    }

    // Show all events newest first, but group consecutive TH/HZ runs
    const events = d.events.slice().reverse();
    const html = [];
    let i = 0;
    while (i < events.length) {
        const e = events[i];
        if (e.source === 'TH' || e.source === 'HZ') {
            // Count consecutive TH/HZ
            let count = 0;
            while (i < events.length && (events[i].source === 'TH' || events[i].source === 'HZ')) {
                count++;
                i++;
            }
            html.push(`<div class="th-group" data-thgroup="1">\u2022\u2022\u2022 ${count} position update${count > 1 ? 's' : ''} \u2022\u2022\u2022</div>`);
        } else {
            const srcLc = (e.source || '').toLowerCase();
            const xmlInd = e.hasXml ? 'has-xml' : '';
            const idx = e.index;
            const isExpanded = expandedEvents.has(idx);
            const xmlKey = `${d.gufi}:${idx}`;
            const xmlHtml = isExpanded && xmlCache[xmlKey] !== undefined
                ? `<div class="xml-block open"><button class="xml-copy-btn" onclick="copyXml(event,'${xmlKey}')">Copy</button>${highlightXml(xmlCache[xmlKey])}</div>`
                : isExpanded
                ? `<div class="xml-block open"><span class="loading">Loading XML...</span></div>`
                : '';
            html.push(`<div class="event-row" data-idx="${idx}" data-hasxml="${e.hasXml ? '1' : '0'}">
                <div class="ev-line">
                    <span class="ev-time">${fmtTime(e.time)}</span>
                    <span class="ev-src ${srcLc}">${e.source}</span>
                    <span class="ev-center">${e.center}</span>
                    <span class="ev-summary">${esc(e.summary)}</span>
                    <span class="ev-xml-indicator ${xmlInd}">${e.hasXml ? 'XML' : ''}</span>
                </div>
                ${xmlHtml}
            </div>`);
            i++;
        }
    }

    return html.join('');
}

function attachEventHandlers() {
    detailBody.querySelectorAll('.event-row[data-idx]').forEach(el => {
        el.addEventListener('click', () => toggleEventXml(el));
    });
}

async function toggleEventXml(el) {
    const idx = parseInt(el.dataset.idx);
    const hasXml = el.dataset.hasxml === '1';
    if (!hasXml) return;

    if (expandedEvents.has(idx)) {
        expandedEvents.delete(idx);
    } else {
        expandedEvents.add(idx);
        // Fetch XML if not cached
        const key = `${selectedGufi}:${idx}`;
        if (xmlCache[key] === undefined) {
            xmlCache[key] = null; // mark as loading
            try {
                const resp = await fetch(`/api/event-xml/${idx}/${encodeURIComponent(selectedGufi)}`);
                if (resp.ok) {
                    const data = await resp.json();
                    xmlCache[key] = data.xml || '(no XML available)';
                } else {
                    xmlCache[key] = '(failed to load)';
                }
            } catch {
                xmlCache[key] = '(failed to load)';
            }
        }
    }
    // Re-render events tab
    renderActiveTab();
}

function copyXml(ev, key) {
    ev.stopPropagation();
    const xml = xmlCache[key];
    if (!xml) return;
    copyText(xml, ev.currentTarget || ev.target, 'Copied', 'Copy');
}

function highlightXml(xml) {
    if (!xml) return '<span class="xml-text">(no XML)</span>';
    // Simple XML syntax highlighting
    return esc(xml)
        .replace(/(&lt;\/?[\w:.-]+)/g, '<span class="xml-tag">$1</span>')
        .replace(/(&gt;)/g, '<span class="xml-tag">$1</span>')
        .replace(/([\w:-]+)=(&quot;[^&]*&quot;)/g, '<span class="xml-attr">$1</span>=<span class="xml-val">$2</span>')
        .replace(/([\w:-]+)=(&apos;[^&]*&apos;)/g, '<span class="xml-attr">$1</span>=<span class="xml-val">$2</span>');
}

// Deep-link to the ERAM scope, pre-selecting the flight's controlling ARTCC + sector. Only for
// en-route ARTCC facilities (Zxx) — the ERAM scope doesn't render terminal facilities.
function eramScopeLink(d) {
    const fac = (d.controllingFacility || '').toUpperCase();
    if (!/^Z[A-Z]{2}$/.test(fac)) return '';
    const sec = d.controllingSector ? '&sectors=' + encodeURIComponent(d.controllingSector) : '';
    const tag = fac + (d.controllingSector ? '/' + d.controllingSector : '');
    const lbl = 'Open ERAM ' + fac + (d.controllingSector ? ' sector ' + d.controllingSector : '');
    return `<div class="section"><a href="/eram/scope?facility=${encodeURIComponent(fac)}${sec}&center=1" target="_blank" rel="noopener" title="${esc(lbl)}" style="display:inline-block;color:#cccc44;text-decoration:none;font-size:12px;border:1px solid #4a4a2a;padding:2px 9px;border-radius:3px">▶ Open in ERAM scope · ${esc(tag)}</a></div>`;
}
// SELCAL for the Identity section. Most flight plans don't file one, so when this plan didn't,
// fall back to the airframe's known SELCAL from the aircraft DB (by registration, else Mode S) and
// say where it came from. Looked up once per airframe; the panel re-renders when it arrives.
const _dbSelcal = new Map();   // airframe key -> SELCAL string, or null (looked up / in flight / none)
// ── SimBrief airframe / variant picker ───────────────────────────────────────
// Mirrors the dispatch page: choose which real tail SimBrief is pre-filled with, and which SimBrief
// "Variant or Airframe" it opens on. The variant preference is stored under the same localStorage
// key dispatch uses, so picking "Fenix A321 CFM" once applies on both pages.
const sbChoice = new Map();          // gufi -> { af, variant, recs, varType, hydrated }
// Tail / fleet / variant lookups live in /shared/simbrief.js, shared with /dispatch.
// Every ICAO type SimBrief has an airframe for; fills the TYPE box's datalist. Fetched once, but
// refilled on every call — the picker (and with it the <datalist>) is rebuilt per selected flight.
let _sbTypes = null;
function sbLoadTypes() {
    if (!_sbTypes) _sbTypes = SimBrief.types();
    _sbTypes.then(list => {
        const dl = document.getElementById('sbtypes');
        if (dl && dl.options.length !== list.length)
            dl.innerHTML = list.map(t => `<option value="${esc(t.type)}">${esc(t.name)}</option>`).join('');
    });
    return _sbTypes;
}
const SB_VAR_KEY = SimBrief.variantKey;

const sbGetTail = SimBrief.tail;
const sbGetFleet = SimBrief.fleet;
const sbGetVariants = SimBrief.variants;
const sbAfLabel = SimBrief.label;
// The operator for a fleet lookup is the callsign's 3-letter ICAO prefix (AAL123 -> AAL).
const sbOperator = d => (String(d.callsign || '').match(/^([A-Z]{3})[A-Z0-9]+$/) || [])[1] || '';

function sbPickerHtml(d) {
    const own = d.registration && d.registration !== 'LADD' ? d.registration : '';
    return `<div class="af" data-gufi="${esc(d.gufi || '')}">
        <label>AIRFRAME</label>
        <select class="afsel" title="Which real aircraft to pre-fill SimBrief with">
            ${own ? `<option value="${esc(own)}" selected>${esc(own)} — this flight</option>` : ''}
            <option value=""${own ? '' : ' selected'}>Generic — no tail data</option>
        </select>
        <label>TYPE</label>
        <input class="aftype" list="sbtypes" maxlength="4" spellcheck="false" autocomplete="off"
               value="${esc(d.aircraftType || '')}"
               title="ICAO type SimBrief should use — change it when the filed type has no airframe, or you fly a different variant of the same aircraft">
        <label>VARIANT</label>
        <select class="afvar" title="SimBrief's Variant or Airframe — picked here so SimBrief opens on it and keeps the tail data">
            <option value="">SimBrief default</option>
        </select>
        <div class="afinfo">${own ? 'Looking up ' + esc(own) + '…' : 'No registration filed — pick a tail or leave generic.'}</div>
        <a class="sb-dispatch" href="${esc(buildSimBriefUrl(d, sbChoice.get(d.gufi)))}" target="_blank" rel="noopener"
           title="Open SimBrief with this route, tail and variant">DISPATCH &#8599;</a>
        <datalist id="sbtypes"></datalist>
    </div>`;
}

// Fill the selectors once the panel is in the DOM. Re-entrant: the plan tab renders twice per
// selection (local data, then the /api/flights response), and the choice must survive that.
async function sbHydrate(d) {
    const wrap = detailBody.querySelector('.af[data-gufi]');
    if (!wrap || !d) return;
    const st = sbChoice.get(d.gufi) || { af: undefined, variant: '', recs: new Map() };
    sbChoice.set(d.gufi, st);
    sbLoadTypes();
    const tbox = detailBody.querySelector('.af[data-gufi] .aftype');
    if (tbox && st.type) tbox.value = st.type;
    // The plan tab re-renders (local data, then the /api/flights response), so the VARIANT <select>
    // here is a fresh empty element. Forget which type we loaded or loadVariants would early-return
    // and leave it empty.
    st.varType = null;
    const own = d.registration && d.registration !== 'LADD' ? d.registration : '';
    const [ownRec, fleet] = await Promise.all([sbGetTail(own), sbGetFleet(d.aircraftType, sbOperator(d))]);
    const live = detailBody.querySelector(`.af[data-gufi="${CSS.escape(d.gufi || '')}"]`);
    if (!live) return;                                   // panel changed while we were fetching
    if (ownRec) st.recs.set(ownRec.registration, ownRec);
    for (const a of fleet) if (a.registration) st.recs.set(a.registration, a);
    // Restore the previous pick, else this flight's own tail. Resolve it to the DB record when there
    // is one — otherwise the flight's own tail would be sent without the SELCAL and Mode-S the
    // aircraft DB knows about, which is most of the reason for pre-filling SimBrief at all.
    const want = st.af === undefined ? own : (st.af ? st.af.registration : '');
    sbFillAfSelect(d, live, own, ownRec, fleet, d.aircraftType || '',
        sel => [...sel.options].some(o => o.value === want) ? want : (own || ''));
}

// Rebuild the AIRFRAME options. `fleetType` is the type the fleet was fetched for: the filed type
// on hydrate, the chosen TYPE after an override. `choose` picks the selection from the new list.
function sbFillAfSelect(d, live, own, ownRec, fleet, fleetType, choose) {
    const sel = live.querySelector('.afsel'); if (!sel) return;
    const others = fleet.filter(a => a.registration && a.registration !== own);
    let html = '';
    if (own) html += `<optgroup label="This flight"><option value="${esc(own)}">${esc(ownRec ? sbAfLabel(ownRec) : own + '  ·  not in aircraft DB')}</option></optgroup>`;
    if (others.length) html += `<optgroup label="${esc(sbOperator(d))} ${esc(fleetType)} fleet — ${others.length} tail${others.length === 1 ? '' : 's'}">${
        others.map(a => `<option value="${esc(a.registration)}">${esc(sbAfLabel(a))}</option>`).join('')}</optgroup>`;
    // Only worth saying "no tails on record" when there was an operator to look up; a flight with
    // no 3-letter callsign prefix (a private tail) never had a fleet to show.
    else if (sbOperator(d) && fleetType && fleetType !== (d.aircraftType || ''))
        html += `<optgroup label="${esc(sbOperator(d))} ${esc(fleetType)} fleet"><option value="" disabled>no ${esc(sbOperator(d))} ${esc(fleetType)} tails on record</option></optgroup>`;
    html += `<option value="">Generic — no tail data</option>`;
    sel.innerHTML = html;
    sel.value = choose(sel) ?? '';
    sbSetAirframe(d, sel.value, false);
}

// TYPE overridden by hand: reload the operator's fleet for the NEW type, not just the variants.
// Same reasoning as the route finder (dispatch/index.html setSbType) — otherwise the tail list
// still shows the filed type's airframes and SimBrief gets a tail whose real type contradicts
// the type just chosen.
let _sbTypeSeq = 0;
async function sbSetType(d, raw) {
    const st = sbChoice.get(d.gufi); if (!st) return;
    st.type = (raw || '').trim().toUpperCase();
    const eff = st.type || (st.af && st.af.type) || d.aircraftType;
    sbLoadVariants(d, eff);

    const seq = ++_sbTypeSeq;
    const own = d.registration && d.registration !== 'LADD' ? d.registration : '';
    const selNow = detailBody.querySelector('.af[data-gufi] .afsel');
    const prev = selNow ? selNow.value : '';
    const [ownRec, fleet] = await Promise.all([sbGetTail(own), sbGetFleet(eff, sbOperator(d))]);
    if (seq !== _sbTypeSeq) return;                      // a later type change supersedes this one
    const live = detailBody.querySelector(`.af[data-gufi="${CSS.escape(d.gufi || '')}"]`);
    if (!live) return;                                   // panel changed while we were fetching
    if (ownRec) st.recs.set(ownRec.registration, ownRec);
    for (const a of fleet) if (a.registration) st.recs.set(a.registration, a);

    sbFillAfSelect(d, live, own, ownRec, fleet, eff, sel =>
        SimBrief.chooseTailForType(prev, st.recs, fleet, eff,
            !!prev && [...sel.options].some(o => o.value === prev && !o.disabled)));
}

function sbSetAirframe(d, reg, keepDefault) {
    const st = sbChoice.get(d.gufi); if (!st) return;
    const rec = reg ? st.recs.get(reg) : null;
    // A tail that isn't in the DB still gets its registration sent; SELCAL / Mode-S are just unknown.
    st.af = keepDefault ? undefined : (reg ? (rec || { registration: reg, type: d.aircraftType }) : null);
    st.afInDb = !!rec;
    sbRelink(d);
    sbLoadVariants(d, st.type || (st.af && st.af.type) || d.aircraftType);
}

function sbRelink(d) {
    const st = sbChoice.get(d.gufi) || {};
    const link = detailBody.querySelector('a.sb-dispatch');
    if (link) link.href = buildSimBriefUrl(d, st);
    const wrap = detailBody.querySelector('.af[data-gufi]');
    const info = wrap && wrap.querySelector('.afinfo');
    if (!info) return;
    const vsel = wrap.querySelector('.afvar');
    const vlabel = st.variant && vsel && vsel.selectedOptions[0] ? vsel.selectedOptions[0].textContent : '';
    const vpart = vlabel ? `  ·  variant <b>${esc(vlabel)}</b>` : '';
    // Before hydration finishes, st.af is undefined — fall back to what the flight itself filed.
    const af = st.af === undefined
        ? (d.registration && d.registration !== 'LADD'
            ? { registration: d.registration, type: d.aircraftType, icao24: d.modeSCode } : null)
        : st.af;
    if (!af) {
        info.innerHTML = 'Sends no tail data' + vpart
            + (vlabel ? '' : ' — SimBrief uses its default <b>' + esc(d.aircraftType || '') + '</b> airframe.');
        return;
    }
    const parts = [`REG <b>${esc(af.registration)}</b>`, `type <b>${esc(af.type || d.aircraftType || '?')}</b>`];
    parts.push(af.selcal ? `SELCAL <b>${esc(af.selcal)}</b>` : '<span class="warn">no SELCAL on file</span>');
    parts.push(af.icao24 ? `Mode-S <b>${esc(af.icao24)}</b>` : '<span class="warn">no Mode-S on file</span>');
    info.innerHTML = 'SimBrief gets ' + parts.join('  ·  ') + vpart
        + (st.af !== undefined && !st.afInDb ? '  <span class="warn">(tail not in the aircraft DB)</span>' : '');
}

async function sbLoadVariants(d, type) {
    const st = sbChoice.get(d.gufi); if (!st) return;
    type = (type || '').toUpperCase();
    if (st.varType === type) return;
    st.varType = type;
    const list = await sbGetVariants(type);
    if (st.varType !== type) return;                      // tail changed again meanwhile
    const sel = detailBody.querySelector('.af[data-gufi] .afvar');
    if (!sel) return;
    if (!list.length) {
        sel.innerHTML = `<option value="">No SimBrief variants for ${esc(type || 'this type')} — default</option>`;
        st.variant = ''; sbRelink(d); return;
    }
    sel.innerHTML = list.map(v =>
        `<option value="${esc(v.id)}">${esc(v.label)}${v.engines && !v.isDefault ? '  ·  ' + esc(v.engines) : ''}</option>`).join('');
    // Variants can be shared across a family (E170/E75L/E75S/E75X); the server reports the
    // family head, so one pick covers all of them.
    const key = (list[0] && list[0].fam) || type;
    st.varKey = key;
    let pick = '';
    try { pick = localStorage.getItem(SB_VAR_KEY(key)) || ''; } catch { }
    if (!list.some(v => v.id === pick)) pick = (list.find(v => v.isDefault) || list[0]).id;
    sel.value = pick;
    st.variant = pick;
    sbRelink(d);
}

detailBody.addEventListener('change', e => {
    const d = currentDetail; if (!d) return;
    const t = e.target.closest('.aftype');
    if (t) {
        sbSetType(d, t.value);
        return;
    }
    const a = e.target.closest('.afsel');
    if (a) { sbSetAirframe(d, a.value, false); return; }
    const v = e.target.closest('.afvar');
    if (v) {
        const st = sbChoice.get(d.gufi); if (!st) return;
        st.variant = v.value;
        try { if (st.varKey) localStorage.setItem(SB_VAR_KEY(st.varKey), v.value); } catch { }
        sbRelink(d);
    }
});

function selcalFor(d) {
    if (d.selcal) return d.selcal;
    const reg = (d.registration || '').toUpperCase();
    const key = (reg && reg !== 'LADD') ? reg : (d.modeSCode || '').toUpperCase();
    if (!key) return null;
    if (_dbSelcal.has(key)) { const v = _dbSelcal.get(key); return v ? v + '  (aircraft DB)' : null; }
    _dbSelcal.set(key, null);
    fetch('/api/aircraft/' + encodeURIComponent(key))
        .then(r => r.ok ? r.json() : null)
        .then(a => {
            if (!a || !a.selcal) return;
            _dbSelcal.set(key, a.selcal);
            if (currentDetail && activeTab === 'plan') renderActiveTab();
        })
        .catch(() => {});
    return null;
}

function section(title, fields) {
    const rows = fields.filter(f => f[1] != null && f[1] !== '');
    if (rows.length === 0) return '';
    return `<div class="section"><h3>${title}</h3><div class="field-grid">
        ${rows.map(([label, value, cls]) =>
            `<span class="field-label">${label}</span><span class="field-value${cls ? ' ' + cls : ''}">${esc(String(value))}</span>`
        ).join('')}
    </div></div>`;
}

function fmtCids(d) {
    if (d.computerIds && Object.keys(d.computerIds).length > 0) {
        return Object.entries(d.computerIds).map(([fac, cid]) => `${fac}/${cid}`).join('  ');
    }
    return d.computerId || null;
}

function fmtAltDetail(d) {
    if (d.assignedVfr) {
        if (d.assignedAltitude) return `VFR/${Math.round(d.assignedAltitude / 100)}`;
        return 'VFR';
    }
    if (d.blockFloor && d.blockCeiling)
        return `${Math.round(d.blockFloor / 100)}B${Math.round(d.blockCeiling / 100)}`;
    if (d.assignedAltitude) {
        const ft = Math.round(d.assignedAltitude);
        return d.assignedAltitude >= 18000 ? `FL${Math.round(ft / 100)} (${ft} ft)` : `${ft} ft`;
    }
    return '';
}

// ── Helpers ──────────────────────────────────────────────────
function fmtTime(iso) {
    if (!iso) return '';
    try {
        const d = new Date(iso);
        return d.toISOString().substring(11, 19) + 'Z';
    } catch { return iso; }
}

function esc(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

// ── Tabs ─────────────────────────────────────────────────────
document.querySelectorAll('.tab').forEach(tab => {
    tab.addEventListener('click', () => {
        activeTab = tab.dataset.tab;
        document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
        tab.classList.add('active');
        renderActiveTab();
    });
});

// ── Close detail ─────────────────────────────────────────────
document.getElementById('detailClose').addEventListener('click', closeDetail);

// ── Sort ─────────────────────────────────────────────────────
document.getElementById('colHeader').addEventListener('click', (e) => {
    const col = e.target.dataset?.col;
    if (!col) return;
    if (sortCol === col) sortAsc = !sortAsc;
    else { sortCol = col; sortAsc = true; }
    document.querySelectorAll('.col-header span').forEach(s => s.classList.remove('sorted'));
    e.target.classList.add('sorted');
    renderNow();
});

// ── Historical flight search ─────────────────────────────────
// On-disk JSONL history (flight-history/YYYY-MM-DD.jsonl) is queried by the
// /api/history endpoint. We load matching records into allFlights with
// _historical=true so they appear alongside live flights.
let historyDates = [];
const historyLoaded = new Set();  // `${term}:${date}` keys, to avoid duplicate fetches
const HIST_MAX_DATES = 7;          // search at most this many recent dates per query

async function loadHistoryDates() {
    try {
        const r = await fetch('/api/history/dates');
        if (!r.ok) return;
        const arr = await r.json();
        historyDates = arr.map(d => d.date).slice(0, HIST_MAX_DATES);
    } catch {}
}
loadHistoryDates();

async function searchHistory(query) {
    if (query.length < 2 || historyDates.length === 0) return;
    // If the dropdown selected a specific field and the user didn't already type
    // a field:value clause, scope the history query to that field.
    let apiQuery = query;
    if (searchField !== 'all' && !query.includes(':')) {
        const fieldKey = (searchField === 'airport') ? 'origin' : searchField;
        apiQuery = `${fieldKey}:${query}`;
        // For 'airport' we'd ideally OR origin/destination — backend doesn't support OR yet,
        // so we accept origin-only; user can type dest:KORD explicitly for arrival queries.
    }
    const cacheKey = apiQuery;
    const dates = historyDates.filter(d => !historyLoaded.has(`${cacheKey}:${d}`));
    if (dates.length === 0) return;
    const fetches = dates.map(d => {
        historyLoaded.add(`${cacheKey}:${d}`);
        return fetch(`/api/history?q=${encodeURIComponent(apiQuery)}&date=${d}`)
            .then(r => r.ok ? r.json() : [])
            .catch(() => []);
    });
    const results = await Promise.all(fetches);
    let added = 0;
    for (const dayResults of results) {
        if (!Array.isArray(dayResults)) continue;
        for (const f of dayResults) {
            if (!f.gufi) continue;
            // Don't overwrite a live flight with a historical record
            const existing = allFlights.get(f.gufi);
            if (existing && !existing._historical) continue;
            f._historical = true;
            f._removedAt = f.lastSeen ? new Date(f.lastSeen).getTime() : 0;
            f._histBytes = JSON.stringify(f).length;
            if (!existing) historicalBytes += f._histBytes;
            allFlights.set(f.gufi, f);
            noteFacility(f);
            added++;
        }
    }
    if (added) {
        trimHistorical();
        renderNow();   // history results just arrived — show immediately
    }
}

// ── Filter events ────────────────────────────────────────────
const searchFieldEl = document.getElementById('searchField');

// URL persistence — keep search / field / status / facility / rules in the
// hash so links are shareable. hash is preferred over query so server doesn't
// need to handle them.
let _saveUrlTimer = null;
function saveSearchToUrl() {
    if (_saveUrlTimer) clearTimeout(_saveUrlTimer);
    _saveUrlTimer = setTimeout(() => {
        _saveUrlTimer = null;
        const p = new URLSearchParams();
        if (searchTerm) p.set('q', searchTerm);
        if (searchField && searchField !== 'all') p.set('field', searchField);
        if (filterStatus && filterStatus.value) p.set('status', filterStatus.value);
        if (filterFacility && filterFacility.value) p.set('facility', filterFacility.value);
        if (filterSector && filterSector.value) p.set('sector', filterSector.value);
        if (filterRules && filterRules.value) p.set('rules', filterRules.value);
        const s = p.toString();
        history.replaceState(null, '', s ? '#' + s : location.pathname + location.search);
    }, 200);
}

// Restore from URL hash on initial load
(function restoreSearchFromUrl() {
    try {
        const p = new URLSearchParams(location.hash.slice(1));
        const q = p.get('q'); if (q) { searchTerm = q; searchEl.value = q; }
        const f = p.get('field'); if (f && searchFieldEl) { searchField = f; searchFieldEl.value = f; }
        const st = p.get('status'); if (st && filterStatus) filterStatus.value = st;
        const fac = p.get('facility'); if (fac && filterFacility) filterFacility.value = fac;
        const sec = p.get('sector');   if (sec && filterSector)   filterSector.value   = sec;
        const r = p.get('rules'); if (r && filterRules) filterRules.value = r;
        // Initial sector dropdown reflects facility (if any).
        if (filterSector) {
            rebuildSectorDropdown();
            if (sec) filterSector.value = sec;     // re-apply after rebuild
        }
    } catch {}

    // Kick off the data load that the restored filters imply. Without this, a shared
    // or refreshed link (e.g. ?q=PHM&status=historical) shows an empty table until the
    // user pokes a filter: historical records are only fetched by searchHistory(), and
    // renderNow() only runs on filter changes / WS snapshots. Run both once on load.
    // loadHistoryDates() may still be in flight, so wait for it before searching.
    Promise.resolve(loadHistoryDates()).then(() => {
        if (searchTerm && searchTerm.length >= 2) searchHistory(searchTerm.toUpperCase());
        renderNow();
    });
})();

let searchTimeout;
searchEl.addEventListener('input', () => {
    clearTimeout(searchTimeout);
    searchTimeout = setTimeout(() => {
        searchTerm = searchEl.value.trim();
        if (searchTerm.length >= 2) searchHistory(searchTerm.toUpperCase());
        // Invalidate the parsed-clauses cache when query changes
        matchesSearch._lastQ = null;
        renderNow();   // user typed — show new filter immediately
        saveSearchToUrl();
    }, 200);
});
if (searchFieldEl) {
    searchFieldEl.addEventListener('change', () => {
        searchField = searchFieldEl.value;
        matchesSearch._lastQ = null;
        if (searchTerm.length >= 2) searchHistory(searchTerm.toUpperCase());
        renderNow();
        saveSearchToUrl();
    });
}
filterStatus.addEventListener('change', () => { renderNow(); saveSearchToUrl(); });
if (mergeCopiesEl) {
    try { const v = localStorage.getItem('ft.mergeCopies'); if (v !== null) mergeCopiesEl.checked = v === '1'; } catch { }
    mergeCopiesEl.addEventListener('change', () => {
        try { localStorage.setItem('ft.mergeCopies', mergeCopiesEl.checked ? '1' : '0'); } catch { }
        renderNow();
    });
}
filterFacility.addEventListener('change', () => {
    // Facility changed → narrow the sector list to that facility (or disable it for All).
    rebuildSectorDropdown();
    renderNow();
    saveSearchToUrl();
});
filterSector.addEventListener('change', () => { renderNow(); saveSearchToUrl(); });
filterRules.addEventListener('change', () => { renderNow(); saveSearchToUrl(); });

// ── Pin / unpin (server-side, persists across users + restarts) ─
// Map gufi → { pinned, pinnedAt, unpinnedAt, callsign, origin, destination }
const pinRecords = new Map();

async function loadPinState() {
    try {
        const r = await fetch('/api/history/pins');
        if (!r.ok) return;
        const obj = await r.json();
        pinRecords.clear();
        for (const [gufi, rec] of Object.entries(obj)) pinRecords.set(gufi, rec);
        // Also fetch full pinned-flight records and merge into table
        const pr = await fetch('/api/history/pinned');
        if (pr.ok) {
            const pinnedFlights = await pr.json();
            if (Array.isArray(pinnedFlights)) {
                for (const f of pinnedFlights) {
                    if (!f.gufi) continue;
                    const existing = allFlights.get(f.gufi);
                    if (existing && !existing._historical) continue;  // live wins
                    f._historical = true;
                    f._pinned = true;
                    f._removedAt = f.lastSeen ? new Date(f.lastSeen).getTime() : 0;
                    f._histBytes = JSON.stringify(f).length;
                    if (!existing) historicalBytes += f._histBytes;
                    allFlights.set(f.gufi, f);
                    noteFacility(f);
                }
                trimHistorical();
            }
        }
        scheduleRender();
    } catch (e) { console.error('loadPinState failed', e); }
}
// Refresh pin state every 60s so multiple users stay in sync
SwimLive.every(loadPinState, 60000);
loadPinState();

function showConfirm(title, body, onConfirm, dangerLabel) {
    const overlay = document.createElement('div');
    overlay.className = 'confirm-overlay';
    overlay.innerHTML = `
        <div class="confirm-box">
            <h3>${title}</h3>
            <div>${body}</div>
            <div class="actions">
                <button data-action="cancel">Cancel</button>
                <button data-action="confirm" class="danger">${dangerLabel || 'Confirm'}</button>
            </div>
        </div>`;
    document.body.appendChild(overlay);
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) document.body.removeChild(overlay);
        if (e.target.dataset?.action === 'cancel') document.body.removeChild(overlay);
        if (e.target.dataset?.action === 'confirm') {
            document.body.removeChild(overlay);
            onConfirm();
        }
    });
}

async function handlePinClick(gufi) {
    const existing = pinRecords.get(gufi);
    const isPinnedActive = existing && existing.pinned;
    const flight = allFlights.get(gufi);

    if (isPinnedActive) {
        // Unpin → confirm
        const cs = flight?.callsign || existing.callsign || gufi.slice(0, 8);
        showConfirm(
            'Unpin flight?',
            `<b>${cs}</b> will no longer be protected from automatic history cleanup. ` +
            `It will be kept for at least <b>24 hours</b>, and up to 4 days if disk space allows. ` +
            `After that it may be removed.`,
            async () => {
                try {
                    const r = await fetch('/api/history/unpin', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ gufi })
                    });
                    if (r.ok) {
                        existing.pinned = false;
                        existing.unpinnedAt = new Date().toISOString();
                        updatePinCell(gufi);   // O(1) cell update
                    }
                } catch (e) { console.error('unpin failed', e); }
            },
            'Unpin'
        );
        return;
    }

    // Pin (or re-pin if in grace period)
    const body = { gufi };
    if (flight) body.record = flight;
    try {
        const r = await fetch('/api/history/pin', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
        if (r.ok) {
            pinRecords.set(gufi, {
                pinned: true,
                pinnedAt: new Date().toISOString(),
                callsign: flight?.callsign,
                origin: flight?.origin,
                destination: flight?.destination
            });
            updatePinCell(gufi);   // O(1) cell update
        } else {
            const err = await r.json().catch(() => ({}));
            alert('Pin failed: ' + (err.error || r.status));
        }
    } catch (e) { console.error('pin failed', e); alert('Pin failed: ' + e.message); }
}

// ── CSV export ────────────────────────────────────────────────
const exportBtn = document.getElementById('exportCsv');
if (exportBtn) {
    exportBtn.addEventListener('click', () => {
        // Re-run the same filter as render() to get visible rows
        const fStatus = filterStatus.value;
        const fFacility = filterFacility.value;
        const fRules = filterRules.value;
        const q = searchTerm.toUpperCase();

        const rows = [];
        const reps = mergeCopiesEl && mergeCopiesEl.checked ? representatives() : null;
        for (const f of allFlights.values()) {
            if (!passesStatus(f, fStatus)) continue;
            if (hiddenCopy(f, reps)) continue;
            if (fFacility && f.reportingFacility !== fFacility) continue;
            if (fRules && f.flightRules !== fRules) continue;
            if (q && !matchesSearch(f, q)) continue;
            rows.push(f);
        }

        const cols = [
            'gufi','callsign','aircraftType','origin','destination','assignedAltitude',
            'interimAltitude','flightRules','flightType','controllingFacility','controllingSector',
            'squawk','assignedSquawk','dataLinkCode','flightStatus','registration','wakeCategory',
            'route','star','remarks','clearanceHeading','clearanceSpeed','clearanceText',
            'reportingFacility','operator','originator','equipmentQualifier','tmiIds',
            'latitude','longitude','groundSpeed','lastSeen','lastMsgSource'
        ];
        const esc = v => {
            if (v === null || v === undefined) return '';
            const s = String(v);
            if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
            return s;
        };
        const lines = [
            ['#pinned', ...cols].join(','),  // first column is pinned flag
            ...rows.map(f => [
                pinRecords.get(f.gufi)?.pinned ? '1' : '',
                ...cols.map(c => esc(f[c]))
            ].join(','))
        ];
        const csv = lines.join('\r\n');
        const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `flights-${stamp}.csv`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    });
}

// ── Auto-refresh selected flight every 3s ────────────────────
const _fdioDetailRefresh = () => { if (selectedGufi && !(currentDetail && currentDetail._purged)) fetch(`/api/flights/${encodeURIComponent(selectedGufi)}`).then(r => r.ok ? r.json() : null).then(d => { if (d) { currentDetail = d; currentDetail._purged = false; renderDetailHeader(d); renderActiveTab(); } }).catch(() => {}); };
let _fdioDetailTimer = SwimLive.every(_fdioDetailRefresh, 3000);

window.idleOnPause = () => { if (ws) { ws.onclose = null; ws.close(); ws = null; } clearInterval(_fdioDetailTimer); };
window.idleOnResume = () => { connect(); _fdioDetailTimer = SwimLive.every(_fdioDetailRefresh, 3000); };

// ── Init ─────────────────────────────────────────────────────
connect();
