const facList = document.getElementById("facList");
const detail = document.getElementById("detail");
const filter = document.getElementById("filter");
const facSel = document.getElementById("facSel");   // narrow-screen stand-in for the list
const rangeSel = document.getElementById("rangeSel");
let data = [];        // array of facilities (was the whole body before; now from `.facilities`)
let rangeMin = 60;    // mirrors rangeSel
let showFreqs = false; // frequency visibility toggle
let selected = null;

// Allow ?facility=ZDC and ?range=180 and ?freqs=1 in the URL.
const initParams = new URLSearchParams(location.search);
const initFac = initParams.get("facility");
if (initFac) selected = initFac.toUpperCase();
const initRange = initParams.get("range");
if (initRange && /^\d+$/.test(initRange)) {
    rangeMin = parseInt(initRange, 10);
    if (rangeSel) rangeSel.value = String(rangeMin);
}
const initFreqs = initParams.get("freqs");
if (initFreqs === "1") {
    showFreqs = true;
}

// Boundary source for the split map. vNAS is the default; ?bnd=kml|fav wins over the saved choice.
const bndSel = document.getElementById("bndSel");
let bndSource = "fav";
try {
    const saved = localStorage.getItem("sectors.bnd");
    if (saved === "kml" || saved === "fav") bndSource = saved;
} catch {}
{
    const q = initParams.get("bnd");
    if (q === "kml" || q === "fav") bndSource = q;
}
bndSel.value = bndSource;
bndSel.addEventListener("change", () => {
    bndSource = bndSel.value === "kml" ? "kml" : "fav";
    try { localStorage.setItem("sectors.bnd", bndSource); } catch {}
    const url = new URL(location.href);
    url.searchParams.set("bnd", bndSource);
    history.replaceState(null, "", url);
    syncFavControls();
    if (selected) renderSplitMap(selected);
});

async function refresh() {
    try {
        const r = await fetch(`/api/sectors?rangeMin=${rangeMin}`);
        const body = await r.json();
        // Backwards-compat: older responses were a bare facility array.
        data = Array.isArray(body) ? body : (body.facilities || []);
        document.getElementById("totFac").textContent = data.length;
        document.getElementById("totSec").textContent = data.reduce((a, f) => a + f.sectorCount, 0);
        document.getElementById("totTrk").textContent = data.reduce((a, f) => a + f.totalTracks, 0).toLocaleString();
        document.getElementById("updated").textContent = new Date().toISOString().slice(11, 19) + "Z";
        renderList();
        renderPicker();
        renderDetail();
    } catch (e) {
        facList.innerHTML = `<div class="empty">Error loading /api/sectors</div>`;
    }
}

const PRIORITY_FACILITIES = ['ZAB', 'ZAU', 'ZBW', 'ZDC', 'ZDV', 'ZFW', 'ZHU', 'ZID', 'ZJX', 'ZKC', 'ZLA', 'ZLC', 'ZMA', 'ZME', 'ZMP', 'ZNY', 'ZOA', 'ZOB', 'ZSE', 'ZTL'];

const ARTCC_CITIES = {
    'ZAB': 'Albuquerque',
    'ZAU': 'Chicago',
    'ZBW': 'Boston',
    'ZDC': 'Washington',
    'ZDV': 'Denver',
    'ZFW': 'Fort Worth',
    'ZHU': 'Houston',
    'ZID': 'Indianapolis',
    'ZJX': 'Jacksonville',
    'ZKC': 'Kansas City',
    'ZLA': 'Los Angeles',
    'ZLC': 'Salt Lake City',
    'ZMA': 'Miami',
    'ZME': 'Memphis',
    'ZMP': 'Minneapolis',
    'ZNY': 'New York',
    'ZOA': 'Oakland',
    'ZOB': 'Cleveland',
    'ZSE': 'Seattle',
    'ZTL': 'Atlanta'
};

function renderList() {
    const q = filter.value.trim().toUpperCase();
    const filtered = q ? data.filter(d => d.facility.toUpperCase().includes(q)) : data;
    if (!filtered.length) { facList.innerHTML = `<div class="empty">No facilities match</div>`; return; }

    // Separate into priority and non-priority, maintaining order
    const priority = filtered.filter(d => PRIORITY_FACILITIES.includes(d.facility));
    const other = filtered.filter(d => !PRIORITY_FACILITIES.includes(d.facility));

    // Sort non-priority alphabetically
    other.sort((a, b) => a.facility.localeCompare(b.facility));

    // Build HTML: priority header, priority facilities, other header, then others
    let html = '';

    // Priority group header
    if (priority.length) {
        html += `<div class="group-header">U.S. ARTCCs</div>`;
    }

    // Priority group
    html += priority.map(d => {
        const active = selected === d.facility ? " active" : "";
        const city = ARTCC_CITIES[d.facility] || '';
        const nameHtml = city ? `${d.facility}<span class="city">${city}</span>` : d.facility;
        return `<div class="row${active}" data-fac="${d.facility}">
            <span class="name">${nameHtml}</span>
            <span class="stats"><span class="tracks">${d.totalTracks}</span> trk · ${d.sectorCount} sec</span>
        </div>`;
    }).join("");

    // Other facilities group header
    if (other.length) {
        html += `<div class="group-header">Other Facilities</div>`;
    }

    // Other facilities
    html += other.map(d => {
        const active = selected === d.facility ? " active" : "";
        // Resolve an ERAM NAS code (e.g. BBB) to its real TRACON id (e.g. C90) as a subline.
        const nameHtml = d.traconId ? `${d.facility}<span class="city">${d.traconId}</span>` : d.facility;
        return `<div class="row${active}" data-fac="${d.facility}">
            <span class="name">${nameHtml}</span>
            <span class="stats"><span class="tracks">${d.totalTracks}</span> trk · ${d.sectorCount} sec</span>
        </div>`;
    }).join("");

    facList.innerHTML = html;
    facList.querySelectorAll(".row").forEach(el => {
        el.addEventListener("click", () => selectFacility(el.dataset.fac));
    });
}

// Rebuilt only when the set of facilities changes: replacing the options every refresh would
// disturb a picker the user has open.
let pickerKey = null;
function renderPicker() {
    const ids = data.map(d => d.facility);
    if (selected && !ids.includes(selected)) ids.push(selected);
    ids.sort((a, b) => a.localeCompare(b));
    const key = ids.join();
    if (key !== pickerKey) {
        pickerKey = key;
        const tracon = new Map(data.map(d => [d.facility, d.traconId]));
        const group = (label, list) => {
            const g = document.createElement("optgroup");
            g.label = label;
            for (const id of list) {
                const name = ARTCC_CITIES[id] || tracon.get(id);
                g.appendChild(new Option(name ? `${id} · ${name}` : id, id));
            }
            return g;
        };
        const prompt = new Option("Select a facility…", "");
        prompt.disabled = true;
        facSel.replaceChildren(prompt,
            group("U.S. ARTCCs", ids.filter(id => PRIORITY_FACILITIES.includes(id))),
            group("Other Facilities", ids.filter(id => !PRIORITY_FACILITIES.includes(id))));
    }
    if (document.activeElement !== facSel) facSel.value = selected || "";
}
facSel.addEventListener("change", () => { if (facSel.value) selectFacility(facSel.value); });

function selectFacility(newFac) {
    // Switching facility invalidates any sector selection from the
    // previous facility — its transitions panel was facility-scoped.
    if (newFac !== selected) {
        selectedSector = null;
        transitionsCache = null;
        // Reset map for facility change
        splitMap = null;
        splitView = null;
        splitChanges = null;
        viewAt = null;
        altStops = [];
        lastRenderedFacility = null;
        primaryColorMap = {};  // reset colors for new facility
    }
    selected = newFac;
    facSel.value = selected;
    const url = new URL(location.href);
    url.searchParams.set("facility", selected);
    url.searchParams.delete("sector");
    history.replaceState(null, "", url);
    renderList();
    renderDetail();
    // Render map after detail is rendered (only for priority facilities)
    setTimeout(() => {
        if (PRIORITY_FACILITIES.includes(selected)) {
            lastRenderedFacility = selected;
            ensureSplitMap();
            renderSplitMap(selected);
        }
    }, 0);
}

let selectedSector = null;     // sector ID within the current facility
let transitionsCache = null;   // last fetched { into, outOf }
let lastRenderedFacility = null;  // track facility change to avoid re-rendering map on every refresh
const initSec = (new URLSearchParams(location.search)).get("sector");
if (initSec) selectedSector = initSec.toUpperCase();

const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const secNum = s => String(s).replace(/^0+(?=.)/, '');   // "003" and "03" are the same sector

// Inline SVG sparkline of one sector's track history. `max` is the facility's, not the sector's
// own, so line height compares across cards: 1 track must not look as busy as 15.
function sparkSvg(history, max, w = 100, h = 16) {
    if (!history || history.length === 0) return "";
    const stepX = w / Math.max(1, history.length - 1);
    const pts = history.map((v, i) => {
        const x = i * stepX;
        const y = h - 1 - (v / max) * (h - 2);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
        <polyline fill="none" stroke="var(--accent)" stroke-width="1" points="${pts.join(' ')}"/>
    </svg>`;
}

const facilityPeak = d => Math.max(1, ...d.sectors.flatMap(s => s.history || []));

function detailTitle(d) {
    const rangeLabel = rangeMin >= 60 ? `${rangeMin / 60} h` : `${rangeMin} min`;
    return `${d.facility}${d.traconId ? ' · ' + d.traconId : ''} <small>${d.sectors.length} known position(s) &middot; sparkline ${rangeLabel} (oldest → now), same scale on every card, top = ${facilityPeak(d)} trk</small>`;
}

function sectorCards(d) {
    const max = facilityPeak(d);
    return d.sectors.map(s => {
        const zero = s.tracks === 0 ? ' zero' : '';
        const sel = s.id === selectedSector ? ' selected' : '';
        const hin = s.handoffsIn ? `<span class="h-in">↘${s.handoffsIn}</span>` : '';
        const hout = s.handoffsOut ? `<span class="h-out">↗${s.handoffsOut}</span>` : '';
        const peak = Math.max(s.tracks, ...(s.history || []));
        return `<div class="sec-cell${zero}${sel}" data-sec="${s.id}" title="Sector ${s.id}">
            <div class="top">
                <span class="id">${s.id}</span>
                <span class="tracks">${s.tracks} trk</span>
            </div>
            ${sparkSvg(s.history, max)}
            <div class="meta">${hin}${hout}<span class="peak" title="Most tracks in the window">peak ${peak}</span></div>
        </div>`;
    }).join('');
}

function renderDetail() {
    if (!selected) { detail.innerHTML = `<div class="empty">Select a facility on the left</div>`; return; }
    const d = data.find(x => x.facility === selected);
    if (!d) { detail.innerHTML = `<div class="empty">${esc(selected)} has no current tracks</div>`; return; }

    // Check if we're updating the same facility (preserve map)
    const sameF = selected === lastRenderedFacility;

    if (sameF) {
        // Same facility: only update summary and sector grid, preserve map
        const h2 = detail.querySelector('h2');
        const summary = detail.querySelector('.summary');
        const grid = detail.querySelector('#secGrid');
        const trans = detail.querySelector('#transPanel');

        if (h2 && summary && grid) {
            h2.innerHTML = detailTitle(d);
            summary.innerHTML = `
                <div class="stat accent"><b>${d.totalTracks}</b>Tracks</div>
                <div class="stat accent"><b>${d.sectorCount}</b>Active controllers</div>
                <div class="stat"><b>${d.sectors.reduce((a,s)=>a+s.handoffsIn,0)}</b>Handoffs in</div>
                <div class="stat"><b>${d.sectors.reduce((a,s)=>a+s.handoffsOut,0)}</b>Handoffs out</div>`;
            grid.innerHTML = sectorCards(d);
            if (trans) trans.style.display = selectedSector ? '' : 'none';
        }
    } else {
        // New facility: full rebuild with new map section
        const showMap = PRIORITY_FACILITIES.includes(d.facility);
        detail.innerHTML = `
            <h2>${detailTitle(d)}</h2>
            <div class="summary">
                <div class="stat accent"><b>${d.totalTracks}</b>Tracks</div>
                <div class="stat accent"><b>${d.sectorCount}</b>Active controllers</div>
                <div class="stat"><b>${d.sectors.reduce((a,s)=>a+s.handoffsIn,0)}</b>Handoffs in</div>
                <div class="stat"><b>${d.sectors.reduce((a,s)=>a+s.handoffsOut,0)}</b>Handoffs out</div>
            </div>
            ${showMap ? `<div class="split-section" id="splitSection">
                <h3>SECTOR SPLIT MAP <small id="splitMapMeta">loading assignment data…</small></h3>
                <div class="alt-bar" id="altBar"></div>
                <div class="past-bar" id="pastBar" hidden></div>
                <div id="splitMap"></div>
                <div class="sec-info" id="secInfo"></div>
                <div class="split-below">
                    <div id="splitLegend"></div>
                    <div id="splitLog"></div>
                </div>
            </div>` : ''}
            <div class="sec-grid" id="secGrid">
            ${sectorCards(d)}
            </div>
            <div class="trans-panel" id="transPanel" ${selectedSector ? '' : 'style="display:none;"'}>
            </div>`;
    }

    if (selectedSector) renderTransitionPanel();
    renderSecInfo();
}

// Closing the label ends the selection, except when we close it ourselves.
let quiet = false;
function quietly(fn) {
    const was = quiet;
    quiet = true;
    try { fn(); } finally { quiet = was; }
}

// One selection shared by the map, the legend and the cards.
function selectSector(id, fromMap = false) {
    const next = !fromMap && selectedSector === id ? null : id;
    if (next === selectedSector) return;
    selectedSector = next;
    if (!fromMap) quietly(() => splitMap?.closePopup());   // a label left open would name the old sector
    const url = new URL(location.href);
    if (selectedSector) url.searchParams.set("sector", selectedSector);
    else url.searchParams.delete("sector");
    history.replaceState(null, "", url);
    transitionsCache = null;
    renderDetail();
    applySelection();
    if (selectedSector) loadTransitions();
}

// Delegated: the cards are rebuilt every refresh, which would drop a per-element listener mid-click.
detail.addEventListener("click", e => {
    const el = e.target.closest("[data-act], .sec-cell");
    if (!el || el.disabled) return;
    if (el.classList.contains("sec-cell")) return selectSector(el.dataset.sec);
    switch (el.dataset.act) {
        case "select": return selectSector(el.dataset.sec);
        case "clear": return selectSector(null);
        case "handoffs": return document.getElementById("transPanel")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
        case "level": return setLevel(+el.dataset.ft / 100);
        case "cat": return setCategory(el.dataset.cat);
        case "step": return stepLevel(+el.dataset.dir);
        case "view": return viewSplit(el.dataset.at === viewAt ? null : el.dataset.at);
        case "live": return viewSplit(null);
    }
});
detail.addEventListener("keydown", e => {
    if ((e.key === "Enter" || e.key === " ") && e.target.matches(".legend-row")) {
        e.preventDefault();
        selectSector(e.target.dataset.sec);
    }
});

// ── Sector split map (Leaflet + KML + AIXM assignments) ───────────────────
let selectedCat = 'Ultra High';  // default to Ultra High
const GROUP_COLORS = [
    '#FF3333', '#FF8C00', '#FFD700', '#00CC00', '#00CCCC', '#0033FF', '#9933FF', '#228B22', '#556B2F', '#00FF99',
    '#4B0082', '#00CED1', '#32CD32', '#FF4500', '#4169E1', '#DC143C', '#00FA9A', '#2F4F4F', '#87CEEB', '#FF7F50',
    '#ADFF2F', '#8B4513', '#00BFFF', '#FF6347', '#20B2AA', '#191970', '#F0E68C', '#7FFFD4', '#FF8C69', '#48D1CC'
];

let splitMap = null;
let splitMapLayer = null;
let kmlSectorsCache = null;
let airspaceCache = {};
let renderingMap = false;  // prevent concurrent renders
let renderPending = null;  // a render asked for mid-render (a toggle must not be dropped)
let primaryColorMap = {};  // track unique color per primary sector
let hoverLine = null;         // outline over the polygon under the pointer

function colorForPrimary(primary) {
    if (!primaryColorMap[primary]) {
        // Assign next available color
        const usedCount = Object.keys(primaryColorMap).length;
        primaryColorMap[primary] = GROUP_COLORS[usedCount % GROUP_COLORS.length];
    }
    return primaryColorMap[primary];
}

function closeRing(coords) {
    if (coords.length < 3) return coords;
    const [fLat, fLon] = coords[0];
    const [lLat, lLon] = coords[coords.length - 1];
    if (fLat === lLat && fLon === lLon) return coords;
    return [...coords, coords[0]];
}

function ringCentroid(coords) {
    let lat = 0, lon = 0;
    for (const [la, lo] of coords) { lat += la; lon += lo; }
    return [lat / coords.length, lon / coords.length];
}

function pointToSegmentDistance(p, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    if (dx === 0 && dy === 0) return Math.sqrt((p[0]-a[0])**2 + (p[1]-a[1])**2);
    let t = ((p[0]-a[0])*dx + (p[1]-a[1])*dy) / (dx*dx + dy*dy);
    t = Math.max(0, Math.min(1, t));
    const closest = [a[0] + t*dx, a[1] + t*dy];
    return Math.sqrt((p[0]-closest[0])**2 + (p[1]-closest[1])**2);
}

function largestInscribedCircleCenter(coords) {
    if (!coords || coords.length < 3) return ringCentroid(coords);

    // Start with basic centroid
    let point = ringCentroid(coords);
    const minClearance = 0.25;
    const maxIterations = 20;

    // Iteratively push the point away from nearest edges
    for (let iter = 0; iter < maxIterations; iter++) {
        let nearestEdgeIdx = -1;
        let minDistToEdge = Infinity;

        // Find nearest edge
        for (let i = 0; i < coords.length; i++) {
            const d = pointToSegmentDistance(point, coords[i], coords[(i+1) % coords.length]);
            if (d < minDistToEdge) {
                minDistToEdge = d;
                nearestEdgeIdx = i;
            }
        }

        // If far enough from all edges, we're done
        if (minDistToEdge > minClearance) {
            break;
        }

        // Find the closest point on the nearest edge
        const [lat1, lon1] = coords[nearestEdgeIdx];
        const [lat2, lon2] = coords[(nearestEdgeIdx + 1) % coords.length];

        const dx = lon2 - lon1, dy = lat2 - lat1;
        if (dx === 0 && dy === 0) break;

        let t = ((point[1] - lon1) * dx + (point[0] - lat1) * dy) / (dx * dx + dy * dy);
        t = Math.max(0, Math.min(1, t));

        const closestLat = lat1 + t * dy;
        const closestLon = lon1 + t * dx;

        // Calculate unit vector pointing away from edge
        const towardX = point[1] - closestLon;
        const towardY = point[0] - closestLat;
        const dist = Math.sqrt(towardX * towardX + towardY * towardY);

        if (dist < 0.0001) {
            // Point is on edge, push perpendicular
            const perpX = -dy / Math.sqrt(dx * dx + dy * dy);
            const perpY = dx / Math.sqrt(dx * dx + dy * dy);
            point[0] += perpY * 0.03;
            point[1] += perpX * 0.03;
        } else {
            // Push away from nearest edge
            const pushDist = (minClearance - minDistToEdge) * 2;
            point[0] += (towardY / dist) * pushDist;
            point[1] += (towardX / dist) * pushDist;
        }
    }

    return point;
}




async function loadKmlSectors() {
    if (kmlSectorsCache) return kmlSectorsCache;
    const resp = await fetch('/api/kml/AllSectors.kml');
    if (!resp.ok) return [];
    const text = await resp.text();
    const xml = new DOMParser().parseFromString(text, 'text/xml');
    const out = [];
    for (const pm of xml.querySelectorAll('Placemark')) {
        const name = pm.querySelector('name')?.textContent || '';
        const desc = pm.querySelector('description')?.textContent || '';
        const coordEl = pm.querySelector('coordinates');
        if (!coordEl) continue;
        const descDoc = new DOMParser().parseFromString(desc, 'text/html');
        const tds = descDoc.querySelectorAll('td');
        const data = {};
        for (let i = 0; i < tds.length - 1; i += 2)
            data[tds[i].textContent.trim()] = tds[i + 1].textContent.trim();
        const folderPath = data['FolderPath'] || '';
        const parts = folderPath.split('/');
        let artcc = parts.length >= 2 ? parts[1] : '';
        let category = '';
        let sectorId = name;

        // Check for ZLA-style oceanic sectors (SEC field in table)
        if (!artcc && data['SEC']) {
            artcc = 'ZLA';
            // For ZLA, format SEC as 2-digit zero-padded sector ID (matches first 2 digits of FAV)
            const secVal = parseInt(data['SEC'], 10);
            sectorId = secVal.toString().padStart(2, '0');

            const area = data['AREA'] || '';

            // Check folder name for ZLA altitude category
            let folderName = '';
            let el = pm.parentElement;
            while (el) {
                if (el.tagName === 'Folder') {
                    folderName = (el.querySelector(':scope > name')?.textContent || '').toUpperCase();
                    if (folderName) break;
                }
                el = el.parentElement;
            }

            // Categorize by folder name or area
            if (area.toUpperCase().includes('OCEANIC') || name.toUpperCase().includes('OCEANIC')) {
                category = 'Oceanic';
            } else if (folderName.includes('HIGH')) {
                category = 'High Altitude';
            } else if (folderName.includes('LOW')) {
                category = 'Low Altitude';
            } else if (folderName.includes('ULTRA')) {
                category = 'Ultra High';
            } else {
                category = 'High Altitude';  // default fallback
            }
        } else if (artcc) {
            const catRaw = parts.length >= 3 ? parts[2] : '';
            category = catRaw.replace(/\s*\(\d+\)$/, '');
            sectorId = parts.length >= 4 ? parts[3] : name;
        } else {
            let el = pm.parentElement;
            while (el) {
                const fn = el.tagName === 'Folder' ? (el.querySelector(':scope > name')?.textContent || '') : '';
                const m = fn.match(/^(Z[A-Z]{2})[_ ]/);
                if (m) {
                    artcc = m[1];
                    const upper = fn.toUpperCase();
                    if (upper.includes('ULTRA')) category = 'Ultra High';
                    else if (upper.includes('HIGH')) category = 'High Altitude';
                    else if (upper.includes('LOW')) category = 'Low Altitude';
                    else if (upper.includes('APPROACH')) category = 'Approach Control';
                    else category = 'High Altitude';
                    break;
                }
                el = el.parentElement;
            }
        }
        if (!artcc) continue;
        const coords = coordEl.textContent.trim().split(/\s+/).map(c => {
            const [lon, lat] = c.split(',');
            return [parseFloat(lat), parseFloat(lon)];
        }).filter(c => !isNaN(c[0]) && !isNaN(c[1]));
        if (coords.length < 3) continue;

        // Extract altitude range from PopupInfo (format: "SECTORID (letter) floor / ceiling")
        let altFloor = null, altCeiling = null;
        const popupInfo = data['PopupInfo'] || '';
        const altMatch = popupInfo.match(/(\d+)\s*\/\s*(\d+)/);
        if (altMatch) {
            altFloor = parseInt(altMatch[1], 10);
            altCeiling = parseInt(altMatch[2], 10);
        }

        out.push({ artcc, sectorId, category, coords, altFloor, altCeiling });
    }
    kmlSectorsCache = out;
    return out;
}

// ── vNAS Fixed Airspace Volumes ───────────────────────────────────────────
// A volume is one altitude slab of one sector, `favId` = {sector:3}{volume:2}, with its own polygon.
// The AIXM feed lists, per position, the favIds it owns — the SAME ids, so coloring is a direct
// join (no sector-name guessing, which is what the KML path needs and why ZLA was special-cased).
// Slabs tile in altitude, so the map shows one flight level at a time rather than a category.
const FAV_LEVEL = { 'Ultra High': 390, 'High Altitude': 300, 'Low Altitude': 180 };
let favFl = null;                // user-entered flight level; null = follow the category
const favCache = {};             // ARTCC -> shapes

const favLevel = () => (favFl ?? FAV_LEVEL[selectedCat] ?? 300);

// Bands are inclusive and tile with a 100 ft step, so a ceiling of C also covers C+99.
function favCovers(s, ft) {
    return s.lowerAlt <= ft && (s.upperAlt == null || s.upperAlt + 99 >= ft);
}

async function loadFavSectors(artcc) {
    if (favCache[artcc]) return favCache[artcc];
    let g;
    try {
        const r = await fetch(`/api/airspace/favs/${encodeURIComponent(artcc)}`);
        if (r.status === 404) return (favCache[artcc] = []);   // none held for this ARTCC
        if (!r.ok) return [];                                  // transient: don't cache
        g = await r.json();
    } catch { return []; }
    const out = [];
    for (const f of (g.features || [])) {
        const p = f.properties || {};
        if (p.exclude || p.sentinel) continue;    // an exclusion is a hole in 3-D, not a sector
        const ring = f.geometry?.coordinates?.[0] || [];
        if (ring.length < 3) continue;
        const favId = String(p.favId || '').padStart(5, '0');
        out.push({
            artcc: p.artcc || artcc,
            sectorId: favId,
            favId,
            category: null,
            coords: ring.map(c => [c[1], c[0]]),      // GeoJSON is lon,lat; Leaflet wants lat,lon
            lowerAlt: p.lowerAlt,
            upperAlt: p.unlimitedCeiling ? null : p.upperAlt,
            altFloor: Math.round(p.lowerAlt / 100),
            altCeiling: p.unlimitedCeiling ? 'ABV' : Math.round(p.upperAlt / 100),
        });
    }
    return (favCache[artcc] = out);
}

// ── Altitude control ──────────────────────────────────────────────────────
// The map only changes where some volume starts or ends, so those altitudes are the slider's stops.
const MAX_FT = 60000;            // above this are placeholder bands, not airspace
let altStops = [];               // [{ from, to }] in feet; `to` null = and above

function computeAltStops(shapes) {
    const edges = new Set();
    for (const s of shapes) {
        edges.add(s.lowerAlt);
        if (s.upperAlt != null) edges.add(s.upperAlt + 100);
    }
    const all = [...edges].filter(ft => ft <= MAX_FT).sort((a, b) => a - b);
    return all.map((from, i) => ({ from, to: i + 1 < all.length ? all[i + 1] - 100 : null }))
        .filter(st => shapes.some(s => favCovers(s, st.from)));
}

function stopIndex(ft) {
    let at = 0;
    altStops.forEach((st, i) => { if (st.from <= ft) at = i; });
    return at;
}

const fmtFt = ft => ft === 0 ? 'SFC' : ft < 18000 ? ft.toLocaleString('en-US') : `FL${Math.round(ft / 100)}`;
const fmtBand = st => st.to == null ? `${fmtFt(st.from)} and up` : st.to <= st.from ? fmtFt(st.from) : `${fmtFt(st.from)}–${fmtFt(st.to)}`;
const levelFt = () => Math.round(favLevel() * 100);

function setLevel(fl) {
    favFl = Number.isFinite(fl) && fl >= 0 ? fl : null;
    syncFavControls();
    if (selected) renderSplitMap(selected);
}
function setCategory(cat) {
    selectedCat = cat;
    setLevel(null);              // back to that category's own level
}
function stepLevel(dir) {
    const st = altStops[stopIndex(levelFt()) + dir];
    if (st) setLevel(st.from / 100);
}

function buildAltBar() {
    const bar = document.getElementById('altBar');
    if (!bar) return;
    const presets = [['Low Altitude', 'LOW'], ['High Altitude', 'HIGH'], ['Ultra High', 'ULTRA']];
    bar.innerHTML = `
        <div class="alt-presets">${presets.map(([c, label]) =>
            `<button type="button" data-act="cat" data-cat="${c}">${label}</button>`).join('')}</div>
        <div class="alt-slide" id="altSlide">
            <button type="button" data-act="step" data-dir="-1" aria-label="Next level down">−</button>
            <input type="range" id="altRange" min="0" max="0" step="1" aria-label="Altitude band">
            <button type="button" data-act="step" data-dir="1" aria-label="Next level up">+</button>
            <span id="altBand"></span>
            <label title="Flight level. Type any level; the slider moves to the band that holds it.">FL
                <input type="number" id="flIn" min="0" max="600" step="10"></label>
        </div>
        <label><input type="checkbox" id="mapShowFreqs" ${showFreqs ? 'checked' : ''}> FREQ</label>`;
    bar.querySelector('#altRange').addEventListener('input', e => {
        const st = altStops[+e.target.value];
        if (st) setLevel(st.from / 100);
    });
    bar.querySelector('#flIn').addEventListener('change', e => setLevel(parseInt(e.target.value, 10)));
    bar.querySelector('#mapShowFreqs').addEventListener('change', e => {
        showFreqs = e.target.checked;
        const url = new URL(location.href);
        if (showFreqs) url.searchParams.set("freqs", "1");
        else url.searchParams.delete("freqs");
        history.replaceState(null, "", url);
        if (selected) renderSplitMap(selected);
    });
}

// Everything in the bar is drawn from the one level, so its parts cannot disagree. The slider only
// means something for vNAS shapes; the KML has three fixed categories.
function syncFavControls() {
    const slide = document.getElementById('altSlide');
    if (!slide) return;
    const fav = bndSource === 'fav' && altStops.length > 0;
    slide.style.display = fav ? '' : 'none';
    const ft = levelFt(), at = stopIndex(ft), st = altStops[at];
    const covered = st && ft >= st.from && (st.to == null || ft < st.to + 100);
    for (const b of document.querySelectorAll('.alt-presets button')) {
        const cat = b.dataset.cat;
        b.classList.toggle('on', fav ? covered && stopIndex(FAV_LEVEL[cat] * 100) === at : cat === selectedCat);
    }
    if (!fav) return;
    const range = document.getElementById('altRange');
    range.max = altStops.length - 1;
    range.value = at;
    const band = covered ? fmtBand(st) : 'no airspace';
    document.getElementById('altBand').textContent = band;
    range.setAttribute('aria-valuetext', band);
    const [down, up] = slide.querySelectorAll('button');
    down.disabled = at === 0;
    up.disabled = at === altStops.length - 1;
    const inp = document.getElementById('flIn');
    if (document.activeElement !== inp) inp.value = Math.round(favLevel());
}

// ── Split changes ─────────────────────────────────────────────────────────
let viewAt = null;               // `at` of the logged change being shown; null = live
let splitChanges = null;         // newest first; null = not available
let changesHeld = null;          // { facility, at, list }

async function changesFor(facility) {
    if (changesHeld?.facility === facility && Date.now() - changesHeld.at < 55000) return changesHeld.list;
    const list = await fetchChanges(facility);
    changesHeld = { facility, at: Date.now(), list };
    return list;
}

async function fetchChanges(facility) {
    try {
        const r = await fetch(`/api/airspace/${encodeURIComponent(facility)}/changes?hours=48`);
        return r.ok ? (await r.json()).changes || [] : null;
    } catch { return null; }
}

// The assignments as they stood right after the change at `at`: undo every later one.
function assignmentsAt(airspace, changes, at) {
    const owner = new Map();
    for (const p of airspace.positions || [])
        for (const f of p.favNumbers || []) owner.set(String(f).padStart(5, '0'), p.primarySector);
    const upTo = Date.parse(airspace.updatedAt), target = Date.parse(at);
    for (const c of changes) {
        const t = Date.parse(c.at);
        if (t > upTo) continue;          // newer than the assignments held here
        if (t <= target) break;
        for (const m of c.moves) m.from ? owner.set(m.volume, m.from) : owner.delete(m.volume);
    }
    const byPos = new Map(), sectorToGroup = {};
    for (const [v, p] of owner) {
        if (!byPos.has(p)) byPos.set(p, []);
        byPos.get(p).push(v);
        sectorToGroup[v] = p;
    }
    const positions = [...byPos].sort(([a], [b]) => a.localeCompare(b)).map(([p, vols]) => ({
        primarySector: p,
        controlledSectors: vols,
        favNumbers: vols.map(v => v.replace(/^0/, '')),   // the feed's own four-digit form
    }));
    return { ...airspace, positions, sectorToGroup };
}

function fmtWhen(iso) {
    const d = new Date(iso);
    const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
    return d.toDateString() === new Date().toDateString() ? time
        : `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${time}`;
}
const fmtZulu = iso => new Date(iso).toISOString().slice(0, 16).replace('T', ' ') + 'Z';

// Positions such as 05 or 85 own volumes nobody publishes a shape for; their changes are not airspace.
function visibleLines(c) {
    const shapes = favCache[selected];
    if (!shapes?.length) return c.lines;
    const drawn = new Set(shapes.map(s => s.favId));
    return c.lines.filter(l => l.volumes.some(v => drawn.has(v)));
}
const visibleChanges = () => (splitChanges || []).filter(c => visibleLines(c).length);

function viewSplit(at) {
    viewAt = at;
    const c = at && splitChanges?.find(x => x.at === at);
    const shapes = favCache[selected];
    if (c && bndSource === 'fav' && shapes?.length) {
        const moved = new Set(c.moves.map(m => m.volume));
        const ft = nearestLevel(s => moved.has(s.favId));
        if (ft != null && ft !== levelFt()) favFl = ft / 100;
    }
    syncFavControls();
    if (selected) renderSplitMap(selected);
}

// The level closest to the current one where a matching shape exists; the current one if it does.
function nearestLevel(match) {
    const shapes = (favCache[selected] || []).filter(match);
    const ft = levelFt();
    if (shapes.some(s => favCovers(s, ft))) return ft;
    const at = stopIndex(ft);
    const hits = altStops.map((st, i) => [Math.abs(i - at), st.from])
        .filter(([, from]) => shapes.some(s => favCovers(s, from)))
        .sort((a, b) => a[0] - b[0]);
    return hits.length ? hits[0][1] : null;
}

function renderSplitLog() {
    const el = document.getElementById('splitLog');
    const bar = document.getElementById('pastBar');
    if (!el || !bar) return;
    const list = visibleChanges();
    const rows = list.map(c => {
        const lines = visibleLines(c), more = lines.length - 4;
        const when = c.since ? `${fmtWhen(c.since)} – ${fmtWhen(c.at)}` : fmtWhen(c.at);
        return `<button type="button" class="log-row${c.at === viewAt ? ' on' : ''}" data-act="view" data-at="${esc(c.at)}" title="${fmtZulu(c.at)} · click to show this split on the map">
            <span class="when">${when}</span>
            <span class="what">${lines.slice(0, 4).map(l => `<div>${esc(l.text)}</div>`).join('')}${
                more > 0 ? `<div title="${esc(lines.slice(4).map(l => l.text).join('; '))}">+${more} more</div>` : ''}${
                c.since ? '<div class="gap">Server was off; changed at some point in this span</div>' : ''}</span>
        </button>`;
    }).join('');
    const html = `<div class="panel-title">SPLIT CHANGES <small>last 48 hours, your local time</small></div>` +
        (rows || `<div style="color:var(--dim);">${splitChanges === null
            ? 'Split log unavailable.'
            : 'None recorded yet. Changes are logged while the server is running.'}</div>`);
    if (el._html !== html) { el.innerHTML = html; el._html = html; }

    bar.hidden = !viewAt;
    if (viewAt) {
        const i = list.findIndex(c => c.at === viewAt);
        const btn = (c, label) => `<button type="button" data-act="view" data-at="${c ? esc(c.at) : ''}" ${c ? '' : 'disabled'}>${label}</button>`;
        bar.innerHTML = `<span>Showing the split after ${fmtWhen(viewAt)}. Dashed outline = changed. Track counts are live.</span>
            ${btn(list[i + 1], '◀ OLDER')}${btn(i > 0 ? list[i - 1] : null, 'NEWER ▶')}
            <button type="button" data-act="live">BACK TO LIVE</button>`;
    }
}

// ── Shared selection ──────────────────────────────────────────────────────
let splitView = null;            // what the map last drew: { polys, primaries, ownerOf, shapes, fav }

const shapeSector = s => secNum(/^\d{5}$/.test(s.sectorId) ? s.sectorId.slice(0, 3) : s.sectorId);

// A position that is open means everything it works. A closed one means its own sector's airspace,
// whoever is working it now.
function selectionMatch() {
    if (!selectedSector || !splitView) return null;
    return splitView.primaries.has(selectedSector)
        ? s => splitView.ownerOf(s) === selectedSector
        : s => shapeSector(s) === secNum(selectedSector);
}

function applySelection() {
    if (splitView) {
        const match = selectionMatch();
        const any = match && splitView.polys.some(p => match(p._shape));
        for (const poly of splitView.polys) {
            const hit = any && match(poly._shape);
            poly._style = { ...poly._base };
            if (any && !hit) poly._style.fillOpacity *= 0.35;
            if (hit) Object.assign(poly._style, { color: '#fff', weight: 3, fillOpacity: 0.8, dashArray: null });
            poly.setStyle(poly._style);
            if (hit) poly.bringToFront();
        }
    }
    document.querySelectorAll('.legend-row').forEach(r => r.classList.toggle('on', r.dataset.sec === selectedSector));
    renderSecInfo();
}

function renderSecInfo() {
    const el = document.getElementById('secInfo');
    if (!el) return;
    let html = '<span>Select a sector on the map, in the legend or on a card.</span>';
    if (selectedSector) {
        const s = data.find(x => x.facility === selected)?.sectors.find(x => x.id === selectedSector);
        const freq = sectorFreqs[`${selected}/${selectedSector}`];
        const parts = [`<span class="sec-name">SECTOR ${esc(selectedSector)}</span>`];
        if (freq) parts.push(`<b>${esc(freq)}</b>`);
        if (s) parts.push(`<span><b>${s.tracks}</b> trk</span>`);
        const match = selectionMatch();
        if (match) {
            const here = splitView.polys.map(p => p._shape).filter(match);
            const all = splitView.shapes.filter(match);
            if (!splitView.primaries.has(selectedSector)) {
                const by = [...new Set((here.length ? here : all).map(splitView.ownerOf).filter(Boolean))];
                parts.push(by.length ? `<span>Closed, airspace worked by <b>${by.map(esc).join(', ')}</b></span>` : '<span>Not open</span>');
            }
            if (here.length) {
                const air = esc(legendSectors(here, new Set()));
                parts.push(`<span class="air" title="${air}">Airspace <b>${air}</b></span>`);
            }
            else {
                const ft = splitView.fav ? nearestLevel(match) : null;
                parts.push(all.length || ft != null ? '<span>No airspace at this level</span>' : '<span>No airspace published</span>');
                if (ft != null) parts.push(`<button type="button" data-act="level" data-ft="${ft}">GO TO ${fmtFt(ft)}</button>`);
            }
        }
        const top = xs => xs.slice(0, 3).map(x => `${esc(x.facility === selected ? x.sector : `${x.facility}/${x.sector}`)} (${x.count})`).join(', ');
        // Always a line of its own, so the strip keeps its height while the handoffs load.
        const hand = !transitionsCache ? '<span>loading handoffs…</span>'
            : (transitionsCache.into.length ? `<span>↘ from <b>${top(transitionsCache.into)}</b></span>` : '')
            + (transitionsCache.outOf.length ? `<span>↗ to <b>${top(transitionsCache.outOf)}</b></span>` : '')
            || '<span>No handoffs recorded</span>';
        parts.push('<button type="button" class="push" data-act="handoffs">ALL HANDOFFS ↓</button>',
            '<button type="button" data-act="clear" aria-label="Clear selection">✕</button>');
        html = `<div class="sec-row">${parts.join('')}</div><div class="sec-row">${hand}</div>`;
    }
    if (el._html !== html) { el.innerHTML = html; el._html = html; }
}

// Biggest polygon by bounding box — where a combined position's label sits, instead of the mean of
// volumes that can be hundreds of miles apart (and land the label inside someone else's sector).
function largestShape(shapes) {
    let best = null, bestArea = -1;
    for (const s of shapes) {
        let a = 90, b = -90, c = 180, d = -180;
        for (const [lat, lon] of s.coords) {
            if (lat < a) a = lat;
            if (lat > b) b = lat;
            if (lon < c) c = lon;
            if (lon > d) d = lon;
        }
        const area = (b - a) * (d - c);
        if (area > bestArea) { bestArea = area; best = s; }
    }
    return best;
}

let sectorFreqs = {};  // cache sector frequencies globally

let freqsAt = 0;
async function fetchSectorFreqs() {
    if (Date.now() - freqsAt < 55000) return sectorFreqs;   // dragging the slider redraws constantly
    try {
        const r = await fetch('/api/sectors/freqs');
        if (!r.ok) return sectorFreqs;
        const f = await r.json();
        freqsAt = Date.now();
        return f;
    } catch { return sectorFreqs; }
}

async function fetchAirspace(facility) {
    if (airspaceCache[facility]?.fetchedAt && Date.now() - airspaceCache[facility].fetchedAt < 55000)
        return airspaceCache[facility].data;
    try {
        const r = await fetch(`/api/airspace/${encodeURIComponent(facility)}`);
        if (!r.ok) return null;
        const data = await r.json();
        airspaceCache[facility] = { data, fetchedAt: Date.now() };
        return data;
    } catch { return null; }
}

function ensureSplitMap() {
    const mapEl = document.getElementById('splitMap');
    if (!mapEl) return;

    // Check if map needs to be recreated (element was replaced)
    if (splitMap && splitMap.getContainer() !== mapEl) {
        splitMap.remove();
        splitMap = null;
    }

    if (splitMap) return;

    splitMap = L.map('splitMap', { zoomControl: true, attributionControl: false, zoomSnap: 0.25 })
        .setView([39, -98], 5);

    // Add dark basemap for geographic context
    L.tileLayer('/basemap/dark_nolabels/{z}/{x}/{y}{r}.png', {
        attribution: '',
        opacity: 0.45,
        zIndex: 1
    }).addTo(splitMap);

    splitMapLayer = L.layerGroup().addTo(splitMap);

    const map = splitMap;
    map.on('click', () => selectSector(null, true));
    map.on('popupclose', () => {
        if (quiet) return;
        // Clicking another sector closes this label and opens the next within the same event.
        setTimeout(() => {
            if (map !== splitMap || map._popup?.isOpen()) return;
            selectSector(null, true);
        });
    });
    map.on('popupopen', e => placePopup(map, e.popup));

    buildAltBar();
    syncFavControls();
}

// Keep a label inside the map by shifting the label. Leaflet would slide the whole map instead.
function placePopup(map, popup) {
    const el = popup.getElement();
    const at = map.latLngToContainerPoint(popup.getLatLng()), w = el.offsetWidth / 2 + 4, h = el.offsetHeight;
    const x = Math.max(w - at.x, Math.min(0, map.getSize().x - w - at.x));
    const below = at.y < h;
    popup.options.offset = [x, below ? h + 8 : 7];
    el.classList.toggle('edge', below || x !== 0);
    popup.update();
}

// Legend text for the shapes one position has on the map: each vNAS sector with its altitude band in
// hundreds of feet. A sector in `shared` is split between positions at this level, so its volume
// number is added (068/01) to tell the parts apart.
function legendSectors(shapes, shared) {
    const bands = new Map();   // sector -> set of bands
    for (const s of shapes) {
        const sector = s.favId ? s.favId.slice(0, 3) : s.sectorId;
        const id = s.favId && shared.has(sector) ? `${sector}/${s.favId.slice(3)}` : sector;
        if (!bands.has(id)) bands.set(id, new Set());
        if (!s.favId) continue;   // KML altitudes are not in hundreds of feet; list the sector alone
        const floor = s.altFloor === 0 ? 'SFC' : String(s.altFloor).padStart(3, '0');
        const ceiling = s.altCeiling === 'ABV' ? 'ABV' : String(s.altCeiling).padStart(3, '0');
        bands.get(id).add(`${floor}–${ceiling}`);
    }
    return [...bands].sort(([a], [b]) => a.localeCompare(b))
        .map(([id, b]) => b.size ? `${id} (${[...b].join(', ')})` : id)
        .join(' · ');
}

async function renderSplitMap(facility) {
    if (renderingMap) { renderPending = facility; return; }  // run once more when this one ends
    renderingMap = true;

    try {
        const meta = document.getElementById('splitMapMeta');
        const legend = document.getElementById('splitLegend');
        if (!facility || !meta || !legend) {
            renderingMap = false;
            return;
        }

        ensureSplitMap();

        let useFav = bndSource === 'fav';
        const [current, loaded, changes] = await Promise.all([
            fetchAirspace(facility),
            useFav ? loadFavSectors(facility) : loadKmlSectors(),
            changesFor(facility),
            fetchSectorFreqs().then(freqs => { sectorFreqs = freqs; }),
        ]);
        if (facility !== selected) return;   // switched away while loading; that switch draws its own
        splitChanges = changes;
        const viewed = viewAt && current ? changes?.find(c => c.at === viewAt) : null;
        if (!viewed) viewAt = null;
        const airspace = viewed ? assignmentsAt(current, changes, viewAt) : current;
        const changed = new Set(viewed ? viewed.moves.map(m => m.volume) : []);
        if (useFav) altStops = computeAltStops(loaded);
        syncFavControls();
        renderSplitLog();

        // Cleared only once the new data is here. The open popup is reopened on the redrawn shape.
        let openSectorId = null, openAt = null;
        splitMapLayer.eachLayer(l => {
            if (l._sectorId && l.isPopupOpen()) { openSectorId = l._sectorId; openAt = l.getPopup().getLatLng(); }
        });
        quietly(() => splitMapLayer.clearLayers());
        splitView = null;

        let sectors, note = '';
        if (useFav) {
            const favShapes = loaded.filter(s => s.artcc === facility);
            if (favShapes.length) {
                const ft = favLevel() * 100;
                sectors = favShapes.filter(s => favCovers(s, ft));
            } else {
                // ZAN/ZHN/ZSU/ZUA publish no volumes: fall back rather than draw nothing.
                useFav = false;
                note = ' · vNAS has no volumes here, showing KML';
                const kml = await loadKmlSectors();
                sectors = kml.filter(s => s.artcc === facility && s.category === selectedCat);
            }
        } else {
            sectors = loaded.filter(s => s.artcc === facility && s.category === selectedCat);
        }
        if (!sectors.length) {
            meta.textContent = useFav ? `no vNAS volumes at FL${Math.round(favLevel())}` : 'no KML boundaries for this facility';
            legend.textContent = '';
            legend.appendChild(document.createElement('span')).textContent = useFav
                ? 'No volume covers this level. Try another altitude.'
                : 'No sector geometry loaded (AllSectors.kml)';
            renderSecInfo();
            return;
        }

        let groupMap = airspace?.sectorToGroup || {};
        const positions = airspace?.positions || [];

        // For ZLA, rebuild groupMap using first 2 digits of FAV numbers
        if (!useFav && facility === 'ZLA' && positions.length > 0) {
            groupMap = {};
            const seenSectors = new Set();
            for (const pos of positions) {
                const zlaSectorIds = [];
                const seenInPos = new Set();
                for (const fav of pos.favNumbers || []) {
                    const sectorId = fav.substring(0, 2);
                    if (!seenInPos.has(sectorId)) {
                        zlaSectorIds.push(sectorId);
                        seenInPos.add(sectorId);
                    }
                    if (!seenSectors.has(sectorId)) {
                        groupMap[sectorId] = pos.primarySector;
                        seenSectors.add(sectorId);
                    }
                }
                // Update position's controlledSectors to use 2-digit format for label rendering
                pos.controlledSectors = zlaSectorIds;
            }
        }

        // vNAS: the AIXM favNumbers ARE the volume ids, so ownership is a direct lookup.
        const favOwner = {};
        if (useFav) {
            for (const pos of positions)
                for (const f of pos.favNumbers || [])
                    favOwner[String(f).padStart(5, '0')] = pos.primarySector;
        }
        const primaryOf = sec => useFav ? favOwner[sec.favId] : groupMap[sec.sectorId];
        const hasSplits = useFav ? Object.keys(favOwner).length > 0 : Object.keys(groupMap).length > 0;

        if (!hasSplits) {
            meta.textContent = 'no AIXM assignment data yet';
            for (const sec of sectors) {
                L.polygon(closeRing(sec.coords), {
                    color: '#555', weight: 1, fillColor: '#222', fillOpacity: 0.4,
                }).bindTooltip(sec.sectorId).addTo(splitMapLayer);
            }
            legend.textContent = '';
            legend.appendChild(document.createElement('span')).textContent = 'Showing sector outlines only — split assignments appear when AIXM data is received.';
        } else {
            const ageMin = airspace.updatedAt
                ? Math.round((Date.now() - new Date(airspace.updatedAt).getTime()) / 60000)
                : null;

            // The feed can list a position more than once, so count and label each primary once.
            const uniquePositions = [...new Map(positions.map(p => [p.primarySector, p])).values()];
            const shownByPrimary = new Map();   // primary -> its shapes drawn at this altitude
            for (const sec of sectors) {
                const primary = primaryOf(sec);
                if (!primary) continue;
                if (!shownByPrimary.has(primary)) shownByPrimary.set(primary, []);
                shownByPrimary.get(primary).push(sec);
            }
            meta.textContent = `${shownByPrimary.size} of ${uniquePositions.length} positions shown` +
                (viewed ? ` · as of ${fmtWhen(viewAt)}` : ageMin != null ? ` · updated ${ageMin < 120 ? ageMin + 'm' : Math.round(ageMin / 60) + 'h'} ago` : '');

            let reopen = null;
            const polys = [];
            for (const sec of sectors) {
                const primary = primaryOf(sec);
                const fill = primary ? colorForPrimary(primary) : '#333333';
                const fillOpacity = primary ? 0.62 : 0.15;
                const isChanged = changed.has(sec.favId || sec.sectorId);
                const base = {
                    color: isChanged ? '#fff' : primary ? fill : '#666',
                    weight: isChanged ? 2.5 : primary ? 1.5 : 1,
                    dashArray: isChanged ? '5 4' : null,
                    fillColor: fill,
                    fillOpacity,
                };
                const poly = L.polygon(closeRing(sec.coords), base).addTo(splitMapLayer);
                poly._shape = sec;
                poly._base = poly._style = base;
                polys.push(poly);
                if (primary) poly.on('click', () => selectSector(primary, true));
                else poly.on('click', () => selectSector(null, true));

                // Add popup on click with radar styling
                let popupHtml = `<strong>${sec.sectorId}</strong>`;
                if (primary) popupHtml += `<br/>Primary: ${primary}`;
                if (sec.altFloor !== null && sec.altCeiling !== null) {
                    popupHtml += `<br/>ALT: ${sec.altFloor}-${sec.altCeiling}`;
                }
                poly.bindPopup(popupHtml, {
                    className: 'sector-popup',
                    autoPan: false
                });
                poly._sectorId = sec.sectorId;
                if (sec.sectorId === openSectorId) reopen = poly;

                // The outline is its own unclickable shape. Raising the polygon itself re-inserts it in
                // the page, and when that lands between press and release (every tap) the click is lost.
                poly.on('mouseover', () => {
                    if (hoverLine) hoverLine.remove();
                    hoverLine = L.polygon(closeRing(sec.coords), {
                        color: '#FFFF00', weight: 4, fill: false, interactive: false,
                    }).addTo(splitMapLayer);
                });
                poly.on('mouseout', () => { hoverLine?.remove(); hoverLine = null; });
            }

            if (reopen) reopen.openPopup(openAt);

            // Primary-sector labels at largest inscribed circle center
            for (const pos of uniquePositions) {
                const polys = useFav
                    ? [largestShape(sectors.filter(s => favOwner[s.favId] === pos.primarySector))].filter(Boolean)
                    : pos.controlledSectors
                        .map(id => sectors.find(s => s.sectorId === id))
                        .filter(Boolean);
                if (!polys.length) continue;

                // For each individual sector polygon, find best point, then average
                let bestPoints = [];
                for (const poly of polys) {
                    bestPoints.push(largestInscribedCircleCenter(poly.coords));
                }
                // Use the mean of all best points
                const c = [
                    bestPoints.reduce((a, p) => a + p[0], 0) / bestPoints.length,
                    bestPoints.reduce((a, p) => a + p[1], 0) / bestPoints.length
                ];
                // Look up frequency for this primary sector
                let labelHtml = pos.primarySector;
                if (showFreqs) {
                    const freqKey = facility + "/" + pos.primarySector;
                    const freq = sectorFreqs[freqKey];
                    if (freq) {
                        labelHtml = `<div style="text-align:center;line-height:1.1;">${pos.primarySector}<span class="split-freq">${freq}</span></div>`;
                    }
                }
                L.marker(c, {
                    icon: L.divIcon({
                        className: 'split-label',
                        html: labelHtml,
                        iconSize: [0, 0],
                        iconAnchor: [0, 0]
                    }),
                    interactive: false,
                }).addTo(splitMapLayer);
            }

            legend.textContent = '';

            // Add header
            const header = document.createElement('div');
            header.className = 'panel-title';
            header.textContent = 'LEGEND';
            legend.appendChild(header);

            const table = document.createElement('div');
            table.className = 'legend-table';

            const sectorOwner = new Map(), sharedSectors = new Set();
            for (const [primary, shapes] of shownByPrimary) {
                for (const s of shapes) {
                    if (!s.favId) continue;
                    const sector = s.favId.slice(0, 3);
                    if (sectorOwner.has(sector) && sectorOwner.get(sector) !== primary) sharedSectors.add(sector);
                    sectorOwner.set(sector, primary);
                }
            }

            for (const pos of uniquePositions) {
                const shown = shownByPrimary.get(pos.primarySector);
                if (!shown) continue; // skip if not visible

                const col = colorForPrimary(pos.primarySector);
                const secs = legendSectors(shown, sharedSectors);
                const row = document.createElement('div');
                row.className = 'legend-row';
                row.dataset.act = 'select';
                row.dataset.sec = pos.primarySector;
                row.tabIndex = 0;
                row.setAttribute('role', 'button');
                row.innerHTML = `
                    <div class="legend-swatch" style="background:${col}"></div>
                    <div class="legend-primary" style="background:${col}20;">${pos.primarySector}</div>
                    <div class="legend-sectors">${secs}</div>`;
                table.appendChild(row);
            }
            legend.appendChild(table);

            splitView = {
                polys, ownerOf: primaryOf, fav: useFav,
                primaries: new Set(uniquePositions.map(p => p.primarySector)),
                shapes: useFav ? loaded : sectors,
            };
        }
        applySelection();

        if (useFav) meta.textContent += ` · vNAS FL${Math.round(favLevel())}`;
        meta.textContent += note;
        const bounds = L.latLngBounds(sectors.flatMap(s => s.coords));
        // Fit once per facility: refreshes and control changes keep the user's pan and zoom.
        if (bounds.isValid() && splitMap._fittedFor !== facility) {
            splitMap.fitBounds(bounds, { padding: [16, 16] });
            splitMap._fittedFor = facility;
        }
        setTimeout(() => splitMap.invalidateSize(), 50);
    } finally {
        renderingMap = false;
        if (renderPending) { const f = renderPending; renderPending = null; renderSplitMap(f); }
    }
}

async function loadTransitions() {
    if (!selected || !selectedSector) return;
    const fac = selected, sec = selectedSector;
    try {
        const r = await fetch(`/api/sectors/${encodeURIComponent(selected)}/${encodeURIComponent(selectedSector)}/transitions`);
        const t = await r.json();
        if (fac !== selected || sec !== selectedSector) return;   // moved on while it loaded
        transitionsCache = t;
        renderTransitionPanel();
        renderSecInfo();
    } catch {
        const el = document.getElementById("transPanel");
        if (el && !transitionsCache && sec === selectedSector) {
            el.style.opacity = '';
            el.innerHTML = `<h3>${esc(fac)}/${esc(sec)} <small>handoff history unavailable</small></h3>`;
        }
    }
}

function renderTransitionPanel() {
    const el = document.getElementById("transPanel");
    if (!el || !selectedSector) return;
    el.style.opacity = '';
    if (!transitionsCache) {
        // Keep the last sector's rows, dimmed, until the new ones land: emptying the panel for a few
        // milliseconds makes the whole page jump.
        if (el.querySelector('.trans-cols')) {
            el.querySelector('h3').innerHTML = `${esc(selected)}/${esc(selectedSector)} <small>loading transitions…</small>`;
            el.style.opacity = '0.4';
            return;
        }
        el.innerHTML = `<h3>${esc(selected)}/${esc(selectedSector)} <small>loading transitions…</small></h3>`;
        return;
    }
    const t = transitionsCache;
    const max = Math.max(1, ...t.into.map(x=>x.count), ...t.outOf.map(x=>x.count));
    const row = (kind, x) => `<div class="trans-row ${kind}">
        <span class="who">${x.facility}/${x.sector}</span>
        <span class="bar"><i style="width:${(x.count/max*100).toFixed(0)}%"></i></span>
        <span class="cnt">${x.count}</span>
    </div>`;
    el.innerHTML = `
        <h3>${esc(selected)}/${esc(selectedSector)} <small>handoff history since server start</small></h3>
        <div class="trans-cols">
            <div class="trans-col">
                <div class="title in">↘ FROM (top 12)</div>
                ${t.into.length ? t.into.map(x => row('in', x)).join("") : '<div style="color:var(--dim);font-size:11px;">No data yet</div>'}
            </div>
            <div class="trans-col">
                <div class="title out">↗ TO (top 12)</div>
                ${t.outOf.length ? t.outOf.map(x => row('out', x)).join("") : '<div style="color:var(--dim);font-size:11px;">No data yet</div>'}
            </div>
        </div>`;
}

filter.addEventListener("input", () => {
    filter.value = filter.value.toUpperCase();
    renderList();
});
if (rangeSel) rangeSel.addEventListener("change", () => {
    rangeMin = parseInt(rangeSel.value, 10);
    const url = new URL(location.href);
    if (rangeMin !== 60) url.searchParams.set("range", String(rangeMin));
    else url.searchParams.delete("range");
    history.replaceState(null, "", url);
    refresh();
});
refresh().then(() => {
    // Render map after initial data load (only for priority facilities)
    if (selected && PRIORITY_FACILITIES.includes(selected)) {
        lastRenderedFacility = selected;
        renderSplitMap(selected);
    }
    if (selected && selectedSector) loadTransitions();
});
SwimLive.every(refresh, 5000);
setInterval(() => {
    // Refresh map data periodically (AIXM assignments, etc.) - only for priority facilities
    if (selected && selected === lastRenderedFacility && PRIORITY_FACILITIES.includes(selected)) {
        renderSplitMap(selected);
    }
}, 60000);
// Refresh transitions slower since counts only change on handoffs.
SwimLive.every(() => { if (selected && selectedSector) loadTransitions(); }, 30000);
