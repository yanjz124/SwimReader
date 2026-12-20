const HALO_RADIUS = 14; // px — match the halo circle radius for click + hover detection

// ── Crosshair cursor + proximity halo ───────────────────────────────────────
const ch = document.getElementById('crosshair');
const statusBar = document.getElementById('statusbar');
let haloTid = null; // trackId of currently highlighted halo

// Pointer work runs once per animation frame, not once per mousemove event. The halo search needs
// each target's screen position, which is read from the DOM at most every HALO_CACHE_MS: reading it
// on every event made the browser re-lay out the page for each mouse move at a busy airport.
const HALO_CACHE_MS = 250;
let pendingPointer = null, pointerFrame = 0;
let haloPoints = [], haloPointsT = -Infinity;

document.addEventListener('mousemove', e => {
    // Hide crosshair if over status bar, UI panels, or popups
    const overUI = !!e.target.closest('.nav-home, #statusbar, #flight-list, #holdbar-panel, #replay-panel, #ldr-dir-overlay, #zulu-clock, #cmd-overlay, #fp-popup, #cs-list, #dcb');
    pendingPointer = { x: e.clientX, y: e.clientY, overUI };
    if (!pointerFrame) pointerFrame = requestAnimationFrame(applyPointer);
});

// Target centers in screen pixels, refreshed at most every HALO_CACHE_MS. A halo can lag a new batch
// or a pan by up to that long; the crosshair itself is never cached.
function haloCenters(now) {
    if (now - haloPointsT < HALO_CACHE_MS) return haloPoints;
    haloPoints = [];
    for (const [tid, marker] of Object.entries(markers)) {
        const el = marker.getElement();
        if (!el) continue;
        const a = iconAnchorOnScreen(el);
        haloPoints.push({ tid, x: a.x, y: a.y });
    }
    haloPointsT = now;
    return haloPoints;
}

function applyPointer() {
    pointerFrame = 0;
    const p = pendingPointer;
    if (!p) return;
    if (p.overUI) {
        ch.style.display = 'none';
        return;
    }

    // Proximity halo: nearest marker within radius. Done before the crosshair write below, so no
    // layout is forced in between.
    let bestTid = null, bestDist = Infinity;
    if (typeof markers !== 'undefined') {
        for (const t of haloCenters(performance.now())) {
            const dist = Math.hypot(p.x - t.x, p.y - t.y);
            if (dist < HALO_RADIUS && dist < bestDist) { bestDist = dist; bestTid = t.tid; }
        }
    }

    // transform, not left/top: moving with left/top re-lays out the page on every move
    ch.style.transform = `translate(${p.x}px, ${p.y}px)`;
    ch.style.display = 'block';

    if (bestTid !== haloTid) {
        // Remove old halo
        if (haloTid) {
            const old = markers[haloTid]?.getElement()?.querySelector('.halo');
            if (old) old.style.opacity = '0';
        }
        // Show new halo
        if (bestTid) {
            const halo = markers[bestTid]?.getElement()?.querySelector('.halo');
            if (halo) halo.style.opacity = '1';
        }
        haloTid = bestTid;
    }
}

document.addEventListener('mouseleave', () => {
    pendingPointer = null;
    ch.style.display = 'none';
    if (haloTid) {
        const old = markers[haloTid]?.getElement()?.querySelector('.halo');
        if (old) old.style.opacity = '0';
        haloTid = null;
    }
});

// ── Map rotation ────────────────────────────────────────────────────────────
let mapRotation = 0; // degrees, 360=north-up
let mapReady = false;   // `map` is a const declared further down — don't touch it before then
const rotInput = document.getElementById('rot');

// A screen delta expressed in the map container's own frame. The container is CSS-rotated by
// -mapRotation, so undoing that is a rotation by +mapRotation. It is the identity at ROT 360,
// which is why everything that skipped this step looked correct until someone rotated.
function screenToMap(dx, dy) {
    const rad = mapRotation * Math.PI / 180;
    const c = Math.cos(rad), s = Math.sin(rad);
    return [dx * c - dy * s, dx * s + dy * c];
}

// Where a marker's target symbol actually is on screen. getBoundingClientRect() returns the
// axis-aligned box of a *rotated* 200x18 icon, so its top-left corner is nowhere near the 9,9
// anchor once ROT is set — at ROT 090 the two are ~128 px apart, which is why hover halos, taps
// and clicks all pick the wrong target (or none) on a rotated scope. The box is always centered on
// the image of the icon's own center, whatever the rotation, so measure from there instead.
const ICON_ANCHOR_DX = 9 - 200 / 2, ICON_ANCHOR_DY = 9 - 18 / 2;   // anchor, from the icon's center
function iconAnchorOnScreen(el) {
    const r = el.getBoundingClientRect();
    const rad = -mapRotation * Math.PI / 180;   // the CSS rotation the icon inherits from #map
    const c = Math.cos(rad), s = Math.sin(rad);
    return {
        x: r.left + r.width / 2 + ICON_ANCHOR_DX * c - ICON_ANCHOR_DY * s,
        y: r.top + r.height / 2 + ICON_ANCHOR_DX * s + ICON_ANCHOR_DY * c,
    };
}

// Rotating a viewport-sized element leaves the screen's corners outside it, and
// .leaflet-container clips hard at its own edge — so at any angle that isn't a multiple of 360
// those corners have no map drawn in them at all. Size the element to the rectangle that still
// covers the screen once rotated: a w x h viewport needs w|cos| + h|sin| by w|sin| + h|cos|.
// That exact box rather than the simpler diagonal square (which would cover every angle at once)
// because every extra pixel is renderer surface, and this page runs with several hundred markers
// up at ORD/ATL.
function sizeMapForRotation() {
    const rad = mapRotation * Math.PI / 180;
    const c = Math.abs(Math.cos(rad)), s = Math.abs(Math.sin(rad));
    const w = window.innerWidth, h = window.innerHeight;
    const W = Math.ceil(w * c + h * s), H = Math.ceil(w * s + h * c);
    const el = document.getElementById('map');
    el.style.width = W + 'px';
    el.style.height = H + 'px';
    el.style.marginLeft = -(W / 2) + 'px';
    el.style.marginTop = -(H / 2) + 'px';
    // Leaflet caches the container size, so without this it keeps laying out for the old one.
    // pan (default true) holds the geographic center at the container's center — which is the
    // screen's center — so growing the box reveals the corners instead of shifting the view.
    if (mapReady) map.invalidateSize({ animate: false });
}
window.addEventListener('resize', sizeMapForRotation);

function applyRotation(deg) {
    mapRotation = ((deg % 360) + 360) % 360;
    // 360 = north-up (no rotation). Rotation = -(360 - value) = value - 360
    const cssAngle = mapRotation === 360 ? 0 : -mapRotation;
    sizeMapForRotation();
    document.getElementById('map').style.transform = `rotate(${cssAngle}deg)`;
    // Counter-rotate data blocks so text stays upright
    document.querySelectorAll('.db').forEach(el => {
        el.style.transform = `rotate(${-cssAngle}deg)`;
    });
    // ...and the numbers on coast/suspend targets.
    document.querySelectorAll('.cs-num').forEach(el => el.setAttribute('transform', `rotate(${-cssAngle})`));
}
rotInput.addEventListener('input', () => applyRotation(parseInt(rotInput.value) || 360));

// ── Font size adjustment ───────────────────────────────────────────────────
let dbFontSize = 15;
const fontInput = document.getElementById('font-size');
fontInput.addEventListener('input', () => {
    dbFontSize = parseInt(fontInput.value) || 13;
    // Invalidate all hashes so next batch re-creates icons with new font size
    for (const tid of Object.keys(hashes)) hashes[tid] = '';
});

// ── Data block field toggles ────────────────────────────────────────────────
let dbShowAlt  = true;   // Field D: Altitude
let dbShowType = true;   // Field F: Aircraft type
let dbShowSens = false;  // Field E: Sensors (FUS/CST)
let dbShowCat  = false;  // Field G: Wake category
let dbShowFix  = true;   // Field H: Fix/destination
let dbShowVel  = true;   // Field I: Velocity
let dbShowUnk  = true;   // Show unknown targets (no callsign/squawk)
let dbToggleVer = 0;     // bumped on any toggle change to invalidate hashes

// Shared view link (?view=...): write its snapshot to localStorage before the restores
// below read it, and set the DOM controls now. The map view and day/night are applied
// once the surface map has loaded (see the fetch below).
const SHARED_VIEW = window.ViewLink ? ViewLink.takeFromUrl() : null;
if (SHARED_VIEW) {
    ViewLink.restoreLocal(SHARED_VIEW.ls);
    if (SHARED_VIEW.font) { fontInput.value = SHARED_VIEW.font; dbFontSize = parseInt(SHARED_VIEW.font) || 15; }
    if (SHARED_VIEW.rot)  { rotInput.value = SHARED_VIEW.rot; applyRotation(parseInt(SHARED_VIEW.rot) || 360); }
}

// Restore from localStorage
try {
    const saved = JSON.parse(localStorage.getItem('asdex-db-toggles') || '{}');
    if (saved.alt  !== undefined) dbShowAlt  = saved.alt;
    if (saved.type !== undefined) dbShowType = saved.type;
    if (saved.sens !== undefined) dbShowSens = saved.sens;
    if (saved.cat  !== undefined) dbShowCat  = saved.cat;
    if (saved.fix  !== undefined) dbShowFix  = saved.fix;
    if (saved.vel  !== undefined) dbShowVel  = saved.vel;
    if (saved.unk  !== undefined) dbShowUnk  = saved.unk;
} catch(e) {}

function saveDbToggles() {
    localStorage.setItem('asdex-db-toggles', JSON.stringify({
        alt: dbShowAlt, type: dbShowType, sens: dbShowSens,
        cat: dbShowCat, fix: dbShowFix, vel: dbShowVel, unk: dbShowUnk
    }));
    dbToggleVer++;
    // Invalidate all hashes and immediately re-render all tracks
    for (const tid of Object.keys(hashes)) hashes[tid] = '';
    for (const t of Object.values(trackData)) applyTrack(t);
    updateCount();
}

// Toggle button wiring
const dbTogMap = { alt: () => dbShowAlt, type: () => dbShowType, sens: () => dbShowSens, cat: () => dbShowCat, fix: () => dbShowFix, vel: () => dbShowVel, unk: () => dbShowUnk };
const dbTogSet = { alt: v => dbShowAlt=v, type: v => dbShowType=v, sens: v => dbShowSens=v, cat: v => dbShowCat=v, fix: v => dbShowFix=v, vel: v => dbShowVel=v, unk: v => dbShowUnk=v };
document.querySelectorAll('.db-tog').forEach(btn => {
    const f = btn.dataset.field;
    if (dbTogMap[f]()) btn.classList.add('on');
    btn.addEventListener('click', () => {
        const nv = !dbTogMap[f]();
        dbTogSet[f](nv);
        btn.classList.toggle('on', nv);
        saveDbToggles();
    });
});

// UNKNOWNS toggle
const unkBtn = document.getElementById('unk-toggle');
if (dbShowUnk) unkBtn.classList.add('on');
unkBtn.addEventListener('click', () => {
    dbShowUnk = !dbShowUnk;
    unkBtn.classList.toggle('on', dbShowUnk);
    saveDbToggles();
    // If toggling UNKNOWNS off, remove all unknown markers
    if (!dbShowUnk) {
        for (const tid of Object.keys(markers)) {
            const t = trackData[tid];
            if (t && targetCategory(t) === 'unknown') removeTrack(tid);
        }
        updateCount();
    } else {
        // If toggling back on, re-render all unknown tracks
        for (const t of Object.values(trackData)) {
            if (targetCategory(t) === 'unknown') applyTrack(t);
        }
        updateCount();
    }
});

// Wake category mapping (RECAT A-F → CRC display letter)
function wakeToCategory(wake, acType) {
    if (!wake && !acType) return '';
    // Check B757 first
    if (acType && /^B75[237]$/.test(acType)) return 'B';
    if (!wake) return '';
    switch (wake) {
        case 'A': return 'J'; // Super → J (Jumbo)
        case 'B': return 'H'; // Upper Heavy → H
        case 'C': return 'H'; // Lower Heavy → H
        case 'D': return 'L'; // Upper Large → L
        case 'E': return 'L'; // Lower Large → L
        case 'F': return 'L'; // Upper Small → L
        case 'G': return 'S'; // Lower Small → S
        case 'H': return 'S'; // Light → S
        default: return wake.length === 1 ? wake : '';
    }
}

// ── Day/Night toggle ────────────────────────────────────────────────────────
const dnBtn = document.getElementById('dn-toggle');
dnBtn.addEventListener('click', () => {
    isNightMode = !isNightMode;
    // Aircraft, unknowns and the coast digits change color with the palette.
    for (const tid of Object.keys(hashes)) hashes[tid] = '';
    for (const t of Object.values(trackData)) applyTrack(t);
    if (window.CsList) CsList.render();
    asdexColors = isNightMode ? ASDEX_NIGHT : ASDEX_DAY;
    dnBtn.textContent = isNightMode ? 'NIGHT' : 'DAY';
    // Restyle surface polygons
    applyBrite();   // the background, scaled by its BRITE setting
    if (surfaceLayer) {
        surfaceLayer.setStyle(feature => {
            const sfc = (feature.properties && feature.properties.asdex) || 'structure';
            return {
                fillColor: asdexColors[sfc] || asdexColors.structure,
                fillOpacity: 1,
                color: asdexColors[sfc] || asdexColors.structure,
                weight: 0.5, opacity: 1
            };
        });
    }
});

// ── Fullscreen toggle ───────────────────────────────────────────────────────
const fsBtn = document.getElementById('fs-toggle');
fsBtn.addEventListener('click', () => {
    if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen();
    } else {
        document.exitFullscreen();
    }
});

// ── Share view: copy a link that reproduces this map view and its settings ─────
document.getElementById('share-view').addEventListener('click', async function () {
    const c = map.getCenter();
    const copied = await ViewLink.copy({
        ls: ViewLink.collectLocal(['asdex-']),
        view: { lat: +c.lat.toFixed(6), lng: +c.lng.toFixed(6), zoom: map.getZoom() },
        font: fontInput.value,
        rot: rotInput.value,
        night: isNightMode,
    });
    if (copied) {
        this.textContent = 'COPIED';
        setTimeout(() => { this.textContent = 'SHARE'; }, 1500);
    }
});
document.addEventListener('fullscreenchange', () => {
    fsBtn.textContent = document.fullscreenElement ? 'EXIT' : 'FULL';
});

// ── Airport from URL ─────────────────────────────────────────────────────────
const pathParts = window.location.pathname.split('/').filter(Boolean);
const AIRPORT = (pathParts[pathParts.length - 1] || 'UNKN').toUpperCase();
// Incident replay context: /asdex/{ap}?incident={id}. In this mode the page must NEVER open the
// live feed — if the replay can't start, showing live traffic under an incident URL looks exactly
// like a working replay (with a live clock), which is badly misleading.
const INCIDENT_ID = new URLSearchParams(location.search).get('incident') || '';
document.getElementById('airport-id').textContent = AIRPORT;
document.title = 'ASDE-X ' + AIRPORT;

// ── Leaflet map (right-click drag to pan) ───────────────────────────────────
const map = L.map('map', {
    center: [38.85, -77.04],
    zoom: 14,
    zoomControl: false,
    zoomSnap: 0,          // RANGE sets an exact range, so the zoom is continuous
    zoomDelta: 0.25,
    scrollWheelZoom: false,   // the wheel is handled below: zoom about the center, Alt about the cursor, Shift rotates
    attributionControl: false,
    dragging: false,
    doubleClickZoom: false,
    keyboard: false
});
mapReady = true;
map.createPane('surface').style.zIndex = 350;

// Right-click drag panning
(function() {
    let panning = false, startX, startY;
    const el = map.getContainer();
    el.addEventListener('contextmenu', e => e.preventDefault());
    el.addEventListener('mousedown', e => {
        if (e.button !== 2) return;
        panning = true;
        startX = e.clientX;
        startY = e.clientY;
        e.preventDefault();
    });
    document.addEventListener('mousemove', e => {
        if (!panning) return;
        const dx = e.clientX - startX, dy = e.clientY - startY;
        startX = e.clientX; startY = e.clientY;
        // Into the container's frame first, or the view slides off at an angle to the cursor.
        const [mdx, mdy] = screenToMap(dx, dy);
        map.panBy([-mdx, -mdy], { animate: false });
    });
    document.addEventListener('mouseup', e => {
        if (e.button === 2) panning = false;
    });
})();

// ── ASDEX surface colors (vNAS spec) ────────────────────────────────────────
const ASDEX_NIGHT = {
    bg:        '#393939',
    runway:    'rgb(0,0,0)',
    taxiway:   'rgb(17,39,80)',
    apron:     'rgb(18,55,97)',
    structure: 'rgb(34,63,103)'
};
const ASDEX_DAY = {
    bg:        '#005C73',
    runway:    'rgb(0,0,0)',
    taxiway:   'rgb(47,47,47)',
    apron:     'rgb(73,73,73)',
    structure: 'rgb(100,100,100)'
};
const _hour = new Date().getHours();
let isNightMode = _hour < 8 || _hour >= 19;
let asdexColors = isNightMode ? ASDEX_NIGHT : ASDEX_DAY;
let surfaceLayer = null;
document.getElementById('map').style.background = asdexColors.bg;
document.body.style.background = asdexColors.bg;
document.getElementById('dn-toggle').textContent = isNightMode ? 'NIGHT' : 'DAY';

// ── Load airport surface GeoJSON ────────────────────────────────────────────
let surfaceLoaded = false;
fetch(`/asdex/maps/${AIRPORT}.geojson`)
    .then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then(geojson => {
        // Sort features so runways render on top (drawn last)
        // Order: apron → taxiway → runway → structure (terminal buildings on top)
        const renderOrder = { apron: 0, taxiway: 1, runway: 2, structure: 3 };
        geojson.features.sort((a, b) => {
            const aType = a.properties?.asdex || 'structure';
            const bType = b.properties?.asdex || 'structure';
            return (renderOrder[aType] || 0) - (renderOrder[bType] || 0);
        });
        
        surfaceLayer = L.geoJSON(geojson, {
            pane: 'surface',
            style: feature => {
                const sfc = (feature.properties && feature.properties.asdex) || 'structure';
                return {
                    fillColor: asdexColors[sfc] || asdexColors.structure,
                    fillOpacity: 1,
                    color: asdexColors[sfc] || asdexColors.structure,
                    weight: 0.5,
                    opacity: 1
                };
            },
            interactive: false
        }).addTo(map);
        if (SHARED_VIEW?.view) map.setView([SHARED_VIEW.view.lat, SHARED_VIEW.view.lng], SHARED_VIEW.view.zoom, { animate: false });
        else map.fitBounds(surfaceLayer.getBounds(), { padding: [20, 20] });
        surfaceLoaded = true;
        centeredOnce = true;
    })
    .catch(() => {
        // No surface map — fall back to CartoDB dark tiles
        L.tileLayer('/basemap/dark_all/{z}/{x}/{y}{r}.png', {
            subdomains: 'abcd', maxZoom: 20
        }).addTo(map);
        if (SHARED_VIEW?.view) { map.setView([SHARED_VIEW.view.lat, SHARED_VIEW.view.lng], SHARED_VIEW.view.zoom, { animate: false }); centeredOnce = true; }
    });
// ── State ────────────────────────────────────────────────────────────────────
const markers  = {};   // trackId → L.marker
const hashes   = {};   // trackId → hash string for change detection
const trackData = {};  // trackId → latest track object (for flight list)
let   trackCount = 0;
let   centeredOnce = false;

// ── Data block positions (8 compass points) ─────────────────────────────────
const DB_ORDERS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

// Geometry: aircraft center in ac-icon coords = (CX, CY).
// lx/ly = leader line tip. wl/wt = db-wrap top-left. tf = CSS transform that
// anchors the correct edge/corner of the db to the (wl, wt) point so the gap
// between leader tip and nearest db edge is uniform (GAP px) in every direction.
function buildDbPos(LDR) {
    const CX = 9, CY = 9, GAP = 0;
    const D = Math.round(LDR / Math.SQRT2); // diagonal component ≈ 10
    window.DB_POS = {
        N:  { lx: CX,     ly: CY-LDR, wl: CX,     wt: CY-LDR-GAP, tf: 'translate(-50%,-100%)' },
        NE: { lx: CX+D,   ly: CY-D,   wl: CX+D+GAP, wt: CY-D-GAP, tf: 'translate(0,-100%)' },
        E:  { lx: CX+LDR, ly: CY,     wl: CX+LDR+GAP, wt: CY,     tf: 'translate(0,-50%)' },
        SE: { lx: CX+D,   ly: CY+D,   wl: CX+D+GAP, wt: CY+D+GAP, tf: 'translate(0,0)' },
        S:  { lx: CX,     ly: CY+LDR, wl: CX,     wt: CY+LDR+GAP, tf: 'translate(-50%,0)' },
        SW: { lx: CX-D,   ly: CY+D,   wl: CX-D-GAP, wt: CY+D+GAP, tf: 'translate(-100%,0)' },
        W:  { lx: CX-LDR, ly: CY,     wl: CX-LDR-GAP, wt: CY,     tf: 'translate(-100%,-50%)' },
        NW: { lx: CX-D,   ly: CY-D,   wl: CX-D-GAP, wt: CY-D-GAP, tf: 'translate(-100%,-100%)' },
    };
}
buildDbPos(22);   // LDR LNG 2; the DCB rebuilds it when the length changes

// Apply a DB_POS entry to a db-wrap element.
function setWrap(wrap, pos, forceVisible) {
    wrap.style.left      = pos.wl + 'px';
    wrap.style.top       = pos.wt + 'px';
    wrap.style.transform = pos.tf;
    if (forceVisible) wrap.style.display = '';
}

const dbPositions = {};  // trackId → 'N'|'NE'|..., default NE
const hiddenDbs = new Set();  // trackIds with hidden data blocks

// ── Auto offset (optional, OFF by default) ──────────────────────────────────
// Not an ASDE-X feature — real controllers place blocks by hand. Same idea as the
// ERAM scope's auto offset: when a data block would sit on top of another block or
// another target, move it to a different compass point. Two rules keep it calm:
//   1. Least movement — a block only moves when it is actually in conflict, then
//      takes the first free slot in preference order and is held there for
//      AUTO_OFF_HOLD_MS before it may move again.
//   2. Prefer abeam — candidates are ranked by how close they are to abeam the
//      aircraft's own heading (its left/right, not the screen's), which reads much
//      better than blocks scattered ahead of and behind the target.
// Unlike ERAM this DOES place stationary targets (using a fixed fallback order).
// On the surface most traffic is parked, and a gate apron is exactly where blocks
// pile up worst, so skipping them would miss the main thing this is for.
let autoOffset = localStorage.getItem('asdex-auto-offset') === 'on';
const autoDbPositions = {};   // trackId → auto-assigned compass point
const autoDbMovedAt   = {};   // trackId → ms of last auto move (thrash guard)
const AUTO_OFF_HOLD_MS = 10000;  // min time a block stays put once placed
const AUTO_OFF_PAD     = 2;      // px of clearance required around a block
const AUTO_OFF_MAX     = 300;    // give up above this many targets on screen
// Order used when a target has no usable heading (parked, or heading not reported).
const AUTO_OFF_NO_HDG = ['NE', 'SE', 'NW', 'SW', 'E', 'W', 'N', 'S'];
// Unit vector per compass point in icon space (x right, y down).
const DIR_VEC = {
    N: [0, -1], NE: [0.707, -0.707], E: [1, 0], SE: [0.707, 0.707],
    S: [0, 1], SW: [-0.707, 0.707], W: [-1, 0], NW: [-0.707, -0.707],
};
// Fraction of the block's OWN size that each DB_POS transform shifts it by, so a
// candidate's rectangle can be computed without touching the DOM.
const DB_ANCHOR = {
    N: [-0.5, -1], NE: [0, -1], E: [0, -0.5], SE: [0, 0],
    S: [-0.5, 0], SW: [-1, 0], W: [-1, -0.5], NW: [-1, -1],
};

// The position a block is actually drawn at: a hand-placed one always wins, then
// the auto choice, then the NE default.
function effDbPos(tid) {
    return dbPositions[tid] || autoDbPositions[tid] || 'NE';
}

// Container-space rect a block would occupy at `dir`. `pt` is the target's
// container point; the icon's anchor is (9,9), so the icon's origin is pt-(9,9).
function dbRectFor(dir, pt, w, h) {
    const p = DB_POS[dir], a = DB_ANCHOR[dir];
    return { x: pt.x - 9 + p.wl + a[0] * w, y: pt.y - 9 + p.wt + a[1] * h, w, h };
}

function rectsOverlap(a, b) {
    return a.x - AUTO_OFF_PAD < b.x + b.w && a.x + a.w + AUTO_OFF_PAD > b.x &&
           a.y - AUTO_OFF_PAD < b.y + b.h && a.y + a.h + AUTO_OFF_PAD > b.y;
}

// Overlapping area in px², same padding convention as rectsOverlap (`a` inflated).
// Only used to rank slots once the screen is saturated and nothing is free.
function overlapArea(a, b) {
    const w = Math.min(a.x + a.w + AUTO_OFF_PAD, b.x + b.w) - Math.max(a.x - AUTO_OFF_PAD, b.x);
    const h = Math.min(a.y + a.h + AUTO_OFF_PAD, b.y + b.h) - Math.max(a.y - AUTO_OFF_PAD, b.y);
    return (w > 0 && h > 0) ? w * h : 0;
}

// Compass points ranked by how close they are to abeam the target's heading, ties
// breaking to its right. Null when it isn't moving — heading is meaningless then.
// Headings are true/map-relative and the icon rotates with the map, so map rotation
// needs no correction here.
function autoOffsetCandidates(t) {
    if (t.hdg == null || !(t.spdKts > 3)) return null;
    const rad = t.hdg * Math.PI / 180;
    const dx = Math.sin(rad), dy = -Math.cos(rad);   // icon space: north is -y
    const rx = -dy, ry = dx;                         // rotate +90° → right of track
    return DB_ORDERS
        .map(d => {
            const v = DIR_VEC[d];
            const dot = v[0] * rx + v[1] * ry;
            return { d, abeam: Math.abs(dot), right: dot > 0 ? 1 : 0 };
        })
        .sort((a, b) => (b.abeam - a.abeam) || (b.right - a.right))
        .map(c => c.d);
}

// Move one block in the DOM without rebuilding the whole icon (setIcon would drop
// the halo and cost a full re-render). Mirrors what the drag handler does.
function applyDbPos(tid, dir) {
    const el = markers[tid] && markers[tid].getElement();
    if (!el) return;
    const pos = DB_POS[dir];
    const wrap = el.querySelector('.db-wrap');
    if (wrap) setWrap(wrap, pos, false);
    const line = el.querySelector('.ldr line');
    if (line) { line.setAttribute('x2', pos.lx); line.setAttribute('y2', pos.ly); }
}

// One placement pass over every visible data block. Reads the DOM first and writes
// after, so the whole pass costs one reflow rather than one per block.
function autoOffsetPass() {
    if (!autoOffset) return;
    const ids = Object.keys(markers);
    if (!ids.length || ids.length > AUTO_OFF_MAX) return;   // CPU guard, not a display policy
    const now = performance.now();

    // ── measure ──
    const movable = [], fixed = [];
    for (const tid of ids) {
        const t = trackData[tid];
        if (!t || t.lat == null) continue;
        const pt = map.latLngToContainerPoint([t.lat, t.lon]);
        // Every target symbol is an obstacle, block or not — an offset block should
        // never be parked on top of another return.
        fixed.push({ x: pt.x - 9, y: pt.y - 9, w: 18, h: 18 });
        if (hiddenDbs.has(tid)) continue;
        const el = markers[tid].getElement();
        const db = el && el.querySelector('.db');
        if (!db) continue;                       // unknown target / no callsign → no block
        const w = db.offsetWidth, h = db.offsetHeight;
        if (!w || !h) continue;                  // not laid out yet
        // A block the controller placed by hand is immovable; auto blocks work
        // around it, never the other way round.
        if (dbPositions[tid]) fixed.push(dbRectFor(dbPositions[tid], pt, w, h));
        else movable.push({ tid, t, pt, w, h });
    }
    if (!movable.length) return;

    // ── place ──
    // Deterministic order, so who yields to whom doesn't change as tracks come and go.
    movable.sort((a, b) => (a.tid < b.tid ? -1 : a.tid > b.tid ? 1 : 0));
    const placed = fixed.slice();
    const moved = [];

    const firstFree = (e, order) => {
        for (const dir of order) {
            const r = dbRectFor(dir, e.pt, e.w, e.h);
            if (!placed.some(o => rectsOverlap(r, o))) return { dir, r };
        }
        return null;
    };
    // Saturation fallback: when nothing is free (zoomed out, heavy traffic — overlap
    // is then unavoidable), take the slot that overlaps least instead of dumping the
    // block on its preferred side regardless. Ties keep the earlier, more-abeam slot.
    const leastOverlap = (e, order) => {
        let best = null;
        for (const dir of order) {
            const r = dbRectFor(dir, e.pt, e.w, e.h);
            let area = 0;
            for (const o of placed) area += overlapArea(r, o);
            if (!best || area < best.area) best = { dir, r, area };
        }
        return best;
    };
    const areaAt = (rect) => {
        let area = 0;
        for (const o of placed) area += overlapArea(rect, o);
        return area;
    };

    for (const e of movable) {
        const cands = autoOffsetCandidates(e.t);
        const order = cands || AUTO_OFF_NO_HDG;
        const cur = autoDbPositions[e.tid];

        // First sight: park it straight away rather than leaving it stacked at the
        // NE default until something happens to collide with it.
        if (!cur) {
            const pick = firstFree(e, order) || leastOverlap(e, order);
            autoDbPositions[e.tid] = pick.dir;
            autoDbMovedAt[e.tid] = now;
            placed.push(pick.r);
            moved.push([e.tid, pick.dir]);
            continue;
        }

        const curRect = dbRectFor(cur, e.pt, e.w, e.h);
        if (!placed.some(r => rectsOverlap(curRect, r))) {
            placed.push(curRect);               // still clear — leave it exactly where it is
            continue;
        }
        // In conflict, but hold anything placed recently so blocks don't chase each
        // other around the target on every update.
        if (now - (autoDbMovedAt[e.tid] || 0) < AUTO_OFF_HOLD_MS) {
            placed.push(curRect);
            continue;
        }
        let best = firstFree(e, order);
        if (!best) {
            // Saturated: only worth relocating if it measurably reduces the overlap.
            // Swapping one bad slot for an equally bad one is pure churn.
            const alt = leastOverlap(e, order);
            if (!alt || alt.area >= areaAt(curRect)) { placed.push(curRect); continue; }
            best = alt;
        }
        if (best.dir !== cur) {
            autoDbMovedAt[e.tid] = now;
            moved.push([e.tid, best.dir]);
        }
        autoDbPositions[e.tid] = best.dir;
        placed.push(best.r);
    }

    // ── write ──
    for (const [tid, dir] of moved) applyDbPos(tid, dir);
}

// Coalesce to one pass per frame — batches, map moves and zooms can all land together.
let autoOffsetRaf = 0;
function scheduleAutoOffset() {
    if (!autoOffset || autoOffsetRaf) return;
    autoOffsetRaf = requestAnimationFrame(() => { autoOffsetRaf = 0; autoOffsetPass(); });
}

// Drop every auto choice and put the blocks back where they would sit without it.
function clearAutoOffset() {
    const tids = Object.keys(autoDbPositions);
    for (const tid of tids) { delete autoDbPositions[tid]; delete autoDbMovedAt[tid]; }
    for (const tid of tids) applyDbPos(tid, effDbPos(tid));
}

// OFFSET (auto offset) toggle — see the auto-offset block above.
const aoBtn = document.getElementById('ao-toggle');
if (aoBtn) {
    if (autoOffset) aoBtn.classList.add('on');
    aoBtn.addEventListener('click', () => {
        autoOffset = !autoOffset;
        aoBtn.classList.toggle('on', autoOffset);
        localStorage.setItem('asdex-auto-offset', autoOffset ? 'on' : 'off');
        if (autoOffset) autoOffsetPass();
        else clearAutoOffset();
    });
}
// A pan or zoom changes which blocks collide without any track having moved.
map.on('moveend zoomend', scheduleAutoOffset);

// ── LDR DIR (numpad data block positioning) ─────────────────────────────────
// Numpad digit → compass direction (same layout as ERAM)
const NUMPAD_TO_DIR = { 1:'SW', 2:'S', 3:'SE', 4:'W', 5:'NE', 6:'E', 7:'NW', 8:'N', 9:'NE' };
let pendingLdrDir = null;  // null or digit 1-9

const ldrOverlay = document.getElementById('ldr-dir-overlay');
const ldrValueEl = document.getElementById('ldr-dir-value');

function showLdrOverlay(digit) {
    ldrValueEl.textContent = digit + '_';
    ldrOverlay.style.display = 'block';
}
function hideLdrOverlay() {
    pendingLdrDir = null;
    ldrOverlay.style.display = 'none';
}

// ── Command input (.FP etc.) ─────────────────────────────────────────────────
const cmdOverlay = document.getElementById('cmd-overlay');
let cmdText = '';

function showCmd() {
    cmdOverlay.textContent = cmdText + '_';
    cmdOverlay.style.display = 'block';
}
function hideCmd() {
    cmdText = '';
    cmdOverlay.style.display = 'none';
}

function lookupTrack(acid) {
    const up = acid.toUpperCase();
    return Object.values(trackData).find(t => t.callsign && t.callsign.toUpperCase() === up) || null;
}

// True when the user has typed .FP (with optional trailing space) and hasn't yet provided an ACID —
// meaning a click on a target should fill in the aircraft.
function isPendingFpClick() {
    if (!cmdText) return false;
    const parts = cmdText.trim().toUpperCase().split(/\s+/);
    return parts[0] === '.FP' && parts.length === 1;
}

function openFpPopup(t) {
    const pop    = document.getElementById('fp-popup');
    const title  = document.getElementById('fp-title');
    const fields = document.getElementById('fp-fields');
    const rte    = document.getElementById('fp-rte');

    const cs      = t.callsign || '???';
    const dep     = t.origin   || '—';
    const dest    = t.dest     || '—';
    const type    = t.acType   || '—';
    const wake    = t.wake     || '—';
    const bcn     = t.squawk   || '—';
    const route   = t.route    || '';
    const star    = t.star     || '';
    const rteText = [route, star].filter(Boolean).join(' ') || '—';

    title.textContent = cs;

    const cols = [
        { hdr: 'AID',  val: cs,   hi: true },
        { hdr: 'BCN',  val: bcn },
        { hdr: 'TYP',  val: type, hi: true },
        { hdr: 'WAKE', val: wake },
        { hdr: 'DEP',  val: dep,  hi: true },
        { hdr: 'DEST', val: dest, hi: true },
    ];

    fields.innerHTML = `<table class="fp-tbl"><thead><tr>${
        cols.map(c => `<th>${c.hdr}</th>`).join('')
    }</tr></thead><tbody><tr>${
        cols.map(c => `<td${c.hi ? ' class="hi"' : ''}>${c.val}</td>`).join('')
    }</tr></tbody></table>`;

    rte.innerHTML = `<span class="fp-rte-lbl">RTE</span><span>${rteText}</span>`;

    pop.style.display = 'block';
}

// Draggable FP popup
(function () {
    const pop = document.getElementById('fp-popup');
    const bar = document.getElementById('fp-titlebar');
    let dragging = false, ox = 0, oy = 0;
    bar.addEventListener('mousedown', e => {
        if (e.button !== 0) return;
        dragging = true;
        const r = pop.getBoundingClientRect();
        ox = e.clientX - r.left;
        oy = e.clientY - r.top;
        e.stopPropagation();
    });
    document.addEventListener('mousemove', e => {
        if (!dragging) return;
        pop.style.left = (e.clientX - ox) + 'px';
        pop.style.top  = (e.clientY - oy) + 'px';
    });
    document.addEventListener('mouseup', () => { dragging = false; });
    document.getElementById('fp-close').addEventListener('click', () => {
        pop.style.display = 'none';
    });
})();

document.addEventListener('keydown', e => {
    // Don't intercept if typing in an input field
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

    // The DCB first: a selected value takes digits, Enter and Esc; Esc or Backspace leaves a submenu.
    if (window.AsdexDcb && (AsdexDcb.isEditing() || (!cmdText && pendingLdrDir === null))) {
        if (AsdexDcb.handleKey(e)) { e.preventDefault(); return; }
    }
    if (!cmdText) {
        // CRC keys: F6 DB on/off, F8 map reposition, F9 undo, F10 day/nite, Ctrl+Home default,
        // and / starts LDR LNG.
        const S = window.AsdexScope, act = (fn) => { S.pushUndo(); fn(); S.saved(); AsdexDcb.render(); e.preventDefault(); };
        if (e.key === 'F6')  { act(S.toggle.db); return; }
        if (e.key === 'F8')  { S.mapRpos(); AsdexDcb.render(); e.preventDefault(); return; }
        if (e.key === 'F9')  { S.undo(); AsdexDcb.render(); e.preventDefault(); return; }
        if (e.key === 'F10') { act(S.toggleNight); return; }
        if (e.key === 'Home' && e.ctrlKey) { act(S.defaults); return; }
        if (e.key === '/' && pendingLdrDir === null) { AsdexDcb.edit('ldr'); e.preventDefault(); return; }
    }

    if (e.key === 'Escape') {
        if (cmdText)                { hideCmd();        e.preventDefault(); return; }
        if (pendingLdrDir !== null) { hideLdrOverlay(); e.preventDefault(); }
        return;
    }

    // Command input mode — active once first char is '.'
    if (cmdText) {
        if (e.key === 'Backspace') {
            cmdText = cmdText.slice(0, -1);
            if (!cmdText) hideCmd(); else showCmd();
            e.preventDefault();
            return;
        }
        if (e.key === 'Enter') {
            const parts = cmdText.trim().toUpperCase().split(/\s+/);
            if (parts[0] === '.FP' && parts[1]) {
                const t = lookupTrack(parts[1]);
                if (t) openFpPopup(t);
            }
            hideCmd();
            e.preventDefault();
            return;
        }
        if (e.key.length === 1) {
            cmdText += e.key.toUpperCase();
            showCmd();
            e.preventDefault();
            return;
        }
        return;
    }

    // Backspace clears pending LDR DIR
    if (e.key === 'Backspace' && pendingLdrDir !== null) {
        hideLdrOverlay();
        e.preventDefault();
        return;
    }

    // Start command on '.'
    if (e.key === '.') {
        cmdText = '.';
        showCmd();
        e.preventDefault();
        return;
    }

    const digit = parseInt(e.key);
    if (digit >= 1 && digit <= 9) {
        pendingLdrDir = digit;
        showLdrOverlay(digit);
        e.preventDefault();
    }
});

// ── Data block drag (snap to 8 compass positions) ──────────────────────────
let dragTid = null, dragOrigin = null;

document.addEventListener('mousedown', e => {
    if (e.button !== 0) return;
    const db = e.target.closest('.db');
    if (!db) return;
    const icon = e.target.closest('.ac-icon[data-tid]');
    if (!icon) return;
    dragTid = icon.dataset.tid;
    const m = markers[dragTid];
    if (!m) { dragTid = null; return; }
    const el = m.getElement();
    if (!el) { dragTid = null; return; }
    dragOrigin = iconAnchorOnScreen(el);
    e.preventDefault();
    e.stopPropagation();
});

document.addEventListener('mousemove', e => {
    if (!dragTid) return;
    const sdx = e.clientX - dragOrigin.x;
    const sdy = e.clientY - dragOrigin.y;
    // Convert screen delta to icon-local (undo CSS rotation)
    const [ldx, ldy] = screenToMap(sdx, sdy);
    // Snap to nearest octant
    let angle = Math.atan2(ldx, -ldy) * 180 / Math.PI;
    if (angle < 0) angle += 360;
    const idx = Math.round(angle / 45) % 8;
    const dir = DB_ORDERS[idx];
    if (dbPositions[dragTid] === dir) return;
    dbPositions[dragTid] = dir;
    // Update DOM live
    const iconEl = document.querySelector(`.ac-icon[data-tid="${dragTid}"]`);
    if (!iconEl) return;
    const pos = DB_POS[dir];
    const wrap = iconEl.querySelector('.db-wrap');
    if (wrap) setWrap(wrap, pos, false);
    const line = iconEl.querySelector('.ldr line');
    if (line) { line.setAttribute('x2', pos.lx); line.setAttribute('y2', pos.ly); }
});

document.addEventListener('mouseup', () => { dragTid = null; dragOrigin = null; });

// ── Touch support: tap symbol to toggle DB, drag DB to reposition ────────────
let touchDragTid = null, touchOrigin = null, touchMoved = false;

document.addEventListener('touchstart', e => {
    const touch = e.touches[0];
    // Drag: start on data block
    const db = touch.target.closest('.db');
    if (db) {
        const icon = touch.target.closest('.ac-icon[data-tid]');
        if (!icon) return;
        touchDragTid = icon.dataset.tid;
        const m = markers[touchDragTid];
        if (!m) { touchDragTid = null; return; }
        const el = m.getElement();
        if (!el) { touchDragTid = null; return; }
        touchOrigin = iconAnchorOnScreen(el);
        touchMoved = false;
        e.preventDefault();
        return;
    }
    // Tap: on target symbol — track for toggle on touchend
    const sym = touch.target.closest('svg.sym');
    if (sym) { touchMoved = false; }
}, { passive: false });

document.addEventListener('touchmove', e => {
    touchMoved = true;
    if (!touchDragTid) return;
    const touch = e.touches[0];
    const sdx = touch.clientX - touchOrigin.x;
    const sdy = touch.clientY - touchOrigin.y;
    const [ldx, ldy] = screenToMap(sdx, sdy);
    let angle = Math.atan2(ldx, -ldy) * 180 / Math.PI;
    if (angle < 0) angle += 360;
    const idx = Math.round(angle / 45) % 8;
    const dir = DB_ORDERS[idx];
    if (dbPositions[touchDragTid] === dir) return;
    dbPositions[touchDragTid] = dir;
    const iconEl = document.querySelector(`.ac-icon[data-tid="${touchDragTid}"]`);
    if (!iconEl) return;
    const pos = DB_POS[dir];
    const wrap = iconEl.querySelector('.db-wrap');
    if (wrap) setWrap(wrap, pos, false);
    const line = iconEl.querySelector('.ldr line');
    if (line) { line.setAttribute('x2', pos.lx); line.setAttribute('y2', pos.ly); }
    e.preventDefault();
}, { passive: false });

document.addEventListener('touchend', e => {
    if (touchDragTid) { touchDragTid = null; touchOrigin = null; return; }
    if (touchMoved) return;
    const touch = e.changedTouches[0];
    // Use proximity-based detection (same as click handler)
    let bestTid = null, bestDist = Infinity;
    for (const [tid, marker] of Object.entries(markers)) {
        const el = marker.getElement();
        if (!el) continue;
        const a = iconAnchorOnScreen(el);
        const dist = Math.hypot(touch.clientX - a.x, touch.clientY - a.y);
        if (dist < HALO_RADIUS && dist < bestDist) { bestDist = dist; bestTid = tid; }
    }
    if (!bestTid) {
        if (pendingLdrDir !== null) hideLdrOverlay();
        return;
    }
    // LDR DIR mode: apply numpad position instead of toggling visibility
    if (pendingLdrDir !== null) {
        const dir = NUMPAD_TO_DIR[pendingLdrDir];
        dbPositions[bestTid] = dir;
        hiddenDbs.delete(bestTid);
        hashes[bestTid] = '';
        const iconEl = markers[bestTid]?.getElement()?.querySelector('.ac-icon');
        if (iconEl) {
            const pos = DB_POS[dir];
            const wrap = iconEl.querySelector('.db-wrap');
            if (wrap) setWrap(wrap, pos, true);
            const line = iconEl.querySelector('.ldr line');
            if (line) { line.setAttribute('x2', pos.lx); line.setAttribute('y2', pos.ly); }
            const ldr = iconEl.querySelector('.ldr');
            if (ldr) ldr.style.display = '';
        }
        hideLdrOverlay();
        e.preventDefault();
        return;
    }
    // Normal mode: toggle data block visibility
    if (hiddenDbs.has(bestTid)) hiddenDbs.delete(bestTid);
    else hiddenDbs.add(bestTid);
    const hidden = hiddenDbs.has(bestTid);
    const icon = markers[bestTid].getElement()?.querySelector('.ac-icon');
    if (!icon) return;
    const wrap = icon.querySelector('.db-wrap');
    const ldr = icon.querySelector('.ldr');
    if (wrap) wrap.style.display = hidden ? 'none' : '';
    if (ldr) ldr.style.display = hidden ? 'none' : '';
    e.preventDefault();
});

// ── Left-click target to toggle data block (or apply LDR DIR) ──────────────
// Bypass DOM hit-testing entirely: on any click, find the nearest marker center
// within the halo radius. This works regardless of overlapping data blocks.
document.addEventListener('click', e => {
    // Don't toggle if clicking UI elements
    if (e.target.closest('#statusbar, #flight-list, #holdbar-panel')) return;

    const clickPt = { x: e.clientX, y: e.clientY };
    let bestTid = null, bestDist = Infinity;

    for (const [tid, marker] of Object.entries(markers)) {
        const el = marker.getElement();
        if (!el) continue;
        const a = iconAnchorOnScreen(el);
        const dx = clickPt.x - a.x;
        const dy = clickPt.y - a.y;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist < HALO_RADIUS && dist < bestDist) {
            bestDist = dist;
            bestTid = tid;
        }
    }

    if (!bestTid) {
        // Clicked empty space — cancel LDR DIR if active
        if (pendingLdrDir !== null) hideLdrOverlay();
        return;
    }

    // .FP click-pick mode: open flight plan for clicked aircraft
    if (isPendingFpClick()) {
        const t = trackData[bestTid];
        if (t && t.callsign) openFpPopup(t);
        hideCmd();
        e.preventDefault();
        return;
    }

    // LDR DIR mode: apply numpad position instead of toggling visibility
    if (pendingLdrDir !== null) {
        const dir = NUMPAD_TO_DIR[pendingLdrDir];
        dbPositions[bestTid] = dir;
        // Also ensure the data block is visible
        hiddenDbs.delete(bestTid);
        // Invalidate hash so icon rebuilds with new position
        hashes[bestTid] = '';
        // Update DOM immediately
        const iconEl = markers[bestTid]?.getElement()?.querySelector('.ac-icon');
        if (iconEl) {
            const pos = DB_POS[dir];
            const wrap = iconEl.querySelector('.db-wrap');
            if (wrap) setWrap(wrap, pos, true);
            const line = iconEl.querySelector('.ldr line');
            if (line) { line.setAttribute('x2', pos.lx); line.setAttribute('y2', pos.ly); }
            const ldr = iconEl.querySelector('.ldr');
            if (ldr) ldr.style.display = '';
        }
        hideLdrOverlay();
        return;
    }

    // Normal mode: toggle data block visibility
    if (hiddenDbs.has(bestTid)) hiddenDbs.delete(bestTid);
    else hiddenDbs.add(bestTid);
    const hidden = hiddenDbs.has(bestTid);
    const icon = markers[bestTid].getElement()?.querySelector('.ac-icon');
    if (!icon) return;
    const wrap = icon.querySelector('.db-wrap');
    const ldr = icon.querySelector('.ldr');
    if (wrap) wrap.style.display = hidden ? 'none' : '';
    if (ldr) ldr.style.display = hidden ? 'none' : '';
});

const connEl  = document.getElementById('conn');
const cntEl   = document.getElementById('track-count');


// ── Flight list panel ────────────────────────────────────────────────────────
const flPanel = document.getElementById('flight-list');
let flVisible = false;
let flInterval = null;

function routeSnippet(route, origin, dest) {
    if (!route) return origin && dest ? `${origin}-${dest}` : origin || dest || '';
    const tokens = route.split('.')
        .filter(t => t && t !== 'DCT' && t !== origin && t !== dest
                   && t !== ('K' + origin) && t !== ('K' + dest)
                   && !/^\d+$/.test(t));
    return tokens.slice(0, 3).join(' ') || (origin && dest ? `${origin}-${dest}` : '');
}

function renderFlightList() {
    const lid = AIRPORT.replace(/^K/, '');  // KDCA → DCA
    const icao = AIRPORT;

    const tracks = Object.values(trackData)
        .filter(t => t.callsign && t.tgtType !== 'vehicle' && t.tgtType !== 'unknown')
        .sort((a, b) => (a.callsign || '').localeCompare(b.callsign || ''));

    const departures = tracks.filter(t => t.origin === lid || t.origin === icao);
    const arrivals   = tracks.filter(t => t.dest   === lid || t.dest   === icao);
    const other      = tracks.filter(t =>
        (t.origin !== lid && t.origin !== icao) &&
        (t.dest   !== lid && t.dest   !== icao));

    document.getElementById('fl-count').textContent = tracks.length + ' aircraft';

    const COLS = `<colgroup><col style="width:7em"><col style="width:3.5em"><col style="width:3.5em"><col></colgroup>`;
    const THEAD = `<tr><th>CALLSIGN</th><th>DEP</th><th>ARR</th><th>ROUTE</th></tr>`;

    function sectionHtml(label, color, list) {
        if (!list.length) return '';
        let h = `<tr class="fl-section-hdr"><td colspan="4" style="color:${color};padding:4px 6px 2px;border-bottom:1px solid #333;font-size:10px">${label} (${list.length})</td></tr>`;
        h += THEAD;
        for (const t of list) {
            const cs  = t.callsign || '';
            const dep = t.origin || '';
            const arr = t.dest || '';
            const rte = routeSnippet(t.route, dep, arr);
            h += `<tr data-tid="${t.trackId}"><td class="fl-cs">${cs}</td><td class="fl-apt">${dep}</td><td class="fl-apt">${arr}</td><td class="fl-route">${rte}</td></tr>`;
        }
        return h;
    }

    document.getElementById('fl-tbody').innerHTML =
        sectionHtml('DEPARTURES', '#00cc88', departures) +
        sectionHtml('ARRIVALS',   '#4488ff', arrivals)   +
        sectionHtml('OTHER',      '#888',    other);
}

document.getElementById('fl-toggle').onclick = () => {
    flVisible = !flVisible;
    flPanel.style.display = flVisible ? 'flex' : 'none';
    if (flVisible) {
        renderFlightList();
        flInterval = setInterval(renderFlightList, 2000);
    } else {
        if (flInterval) { clearInterval(flInterval); flInterval = null; }
    }
};

// Click flight list row → center map on that target
document.getElementById('fl-tbody').addEventListener('click', (e) => {
    const row = e.target.closest('tr');
    if (!row) return;
    const tid = row.dataset.tid;
    const t = trackData[tid];
    if (t && t.lat != null && t.lon != null) map.setView([t.lat, t.lon], Math.max(map.getZoom(), 16));
});

// ── Hold bar debug panel ─────────────────────────────────────────────────────

const hbPanel = document.getElementById('holdbar-panel');
const hbBtn = document.getElementById('hb-toggle');
let hbVisible = false;
let holdbarOverlayVisible = localStorage.getItem('asdex-holdbars') === 'on';
hbBtn.style.color = holdbarOverlayVisible ? '#ff8c00' : '#ccc';

hbBtn.onclick = (e) => {
    if (e.shiftKey) {
        // Shift+click: toggle debug panel
        hbVisible = !hbVisible;
        hbPanel.style.display = hbVisible ? 'flex' : 'none';
    } else {
        // Normal click: toggle holdbar overlay on map
        holdbarOverlayVisible = !holdbarOverlayVisible;
        localStorage.setItem('asdex-holdbars', holdbarOverlayVisible ? 'on' : 'off');
        if (holdbarLayerGroup) {
            if (holdbarOverlayVisible) holdbarLayerGroup.addTo(map);
            else map.removeLayer(holdbarLayerGroup);
        }
    }
    hbBtn.style.color = holdbarOverlayVisible ? '#ff8c00' : '#ccc';
};

// ── Holdbar GeoJSON overlay ─────────────────────────────────────────────────
let holdbarLines = [];       // ordered LineString features from GeoJSON
let holdbarLayers = [];      // L.polyline layers (same order as holdbarLines)
let holdbarLayerGroup = null;
let holdbarGeoReady = false; // true once GeoJSON loaded and layers created
let lastHoldbarData = null;  // latest WS holdbar data (kept for re-apply)
let holdbarBitMap = null;    // learned mapping: { "176": 3, "177": 7, ... } (bit→lineIdx)
let holdbarMapPolled = 0;    // how many times we've polled for mapping updates

// Custom pane so hold bars render above surface polygons but below markers
map.createPane('holdbar');
map.getPane('holdbar').style.zIndex = 450;

// Load GeoJSON and learned bit mapping in parallel
Promise.all([
    fetch(`/api/asdex/${AIRPORT}/holdbar-geo`).then(r => r.ok ? r.json() : null),
    fetch(`/api/asdex/${AIRPORT}/holdbar-map`).then(r => r.ok ? r.json() : null)
]).then(([geojson, bitMap]) => {
    if (!geojson) { console.warn('[HOLDBAR] No GeoJSON for this airport'); return; }
    holdbarLines = geojson.features.filter(f => f.geometry.type === 'LineString');
    holdbarLayerGroup = L.layerGroup();
    if (holdbarOverlayVisible) holdbarLayerGroup.addTo(map);
    for (const feat of holdbarLines) {
        const coords = feat.geometry.coordinates.map(c => [c[1], c[0]]);
        const layer = L.polyline(coords, {
            color: '#555', weight: 1, opacity: 0.4, interactive: false,
            pane: 'holdbar'
        });
        holdbarLayers.push(layer);
        holdbarLayerGroup.addLayer(layer);
    }
    holdbarBitMap = (bitMap && Object.keys(bitMap).length > 0) ? bitMap : null;
    holdbarGeoReady = true;
    console.log(`[HOLDBAR] loaded ${holdbarLines.length} lines, ${holdbarBitMap ? Object.keys(holdbarBitMap).length + ' mapped bits' : 'no mapping yet (learning...)'}`);
    if (lastHoldbarData) applyHoldbarToMap(lastHoldbarData);
}).catch(err => console.warn('[HOLDBAR] fetch failed:', err));

// Re-poll the learned mapping every 60s so newly learned correlations appear
setInterval(() => {
    fetch(`/api/asdex/${AIRPORT}/holdbar-map`)
        .then(r => r.ok ? r.json() : null)
        .then(bitMap => {
            if (!bitMap || Object.keys(bitMap).length === 0) return;
            const newCount = Object.keys(bitMap).length;
            const oldCount = holdbarBitMap ? Object.keys(holdbarBitMap).length : 0;
            if (newCount !== oldCount) {
                console.log(`[HOLDBAR] mapping updated: ${oldCount} → ${newCount} bits`);
                holdbarBitMap = bitMap;
                if (lastHoldbarData && holdbarGeoReady) applyHoldbarToMap(lastHoldbarData);
            }
        }).catch(() => {});
}, 60000);

function parseHoldbarBits(hex) {
    const bits = [];
    for (let i = 0; i < hex.length; i++) {
        const nibble = parseInt(hex[i], 16);
        if (isNaN(nibble)) { bits.push(false, false, false, false); continue; }
        for (let b = 3; b >= 0; b--) bits.push(!!((nibble >> b) & 1));
    }
    return bits;
}

function applyHoldbarToMap(data) {
    const bits = parseHoldbarBits(data.status || '');
    const litLines = new Set();

    if (holdbarBitMap) {
        // Use learned mapping: bit position → seed line index
        for (const [bitStr, lineIdx] of Object.entries(holdbarBitMap)) {
            const bitPos = parseInt(bitStr);
            if (bitPos < bits.length && bits[bitPos] && lineIdx < holdbarLines.length) {
                litLines.add(lineIdx);
            }
        }
        // Propagate: hold bars activate per runway, so when any line on runway X is lit,
        // light ALL lines tagged with that runwayId (each intersection along the runway)
        if (litLines.size > 0) {
            const litRunways = new Set();
            for (const li of litLines) {
                const rwy = holdbarLines[li].properties?.runwayId;
                if (rwy) litRunways.add(rwy);
            }
            for (let li = 0; li < holdbarLines.length; li++) {
                const rwy = holdbarLines[li].properties?.runwayId;
                if (rwy && litRunways.has(rwy)) litLines.add(li);
            }
        }
    }

    // Update existing layer styles in-place — never clear/re-add, which causes tearing mid-drag
    let litCount = 0;
    for (let li = 0; li < holdbarLayers.length; li++) {
        const on = litLines.has(li);
        if (on) litCount++;
        holdbarLayers[li].setStyle(on
            ? { color: '#00cc00', opacity: 1 }
            : { color: '#555', opacity: 0.4 });
    }

    const activeBits = bits.map((b, i) => b ? i : -1).filter(i => i >= 0);
    const mappedCount = holdbarBitMap ? Object.keys(holdbarBitMap).length : 0;
    console.log(`[HOLDBAR] ${litCount}/${holdbarLines.length} lines lit, ${activeBits.length} active bits, ${mappedCount} mapped`);
}

function renderHoldBar(data) {
    lastHoldbarData = data;

    // Update map if GeoJSON is loaded
    if (holdbarGeoReady) applyHoldbarToMap(data);

    // Update debug panel
    const statusEl = document.getElementById('hb-status');
    const bitsEl = document.getElementById('hb-bits');
    const rawEl = document.getElementById('hb-raw');
    if (!statusEl || !bitsEl) return;

    const bits = parseHoldbarBits(data.status || '');
    const activeBitPositions = bits.map((b, i) => b ? i : -1).filter(i => i >= 0);
    statusEl.textContent = `ctrl=${data.control}  ${activeBitPositions.length} active  ${data.ageSec || 0}s ago`;

    let html = '';
    for (let i = 0; i < bits.length; i++) {
        const on = bits[i];
        html += `<div class="hb-bit ${on ? 'on' : 'off'}" title="Bit ${i}"></div>`;
        if ((i + 1) % 8 === 0 && i < bits.length - 1) html += `<div class="hb-nibble-gap"></div>`;
    }
    bitsEl.innerHTML = html;
    rawEl.textContent = `Active bits: ${activeBitPositions.join(', ') || 'none'}  |  ${holdbarLines.length} GeoJSON lines`;
}

// ── Wake turbulence detection (FAA 7360.1D type→weight class) ────────────────
// Loaded from wake-categories.json: { "A320": "L", "B738": "L", "C172": "S", "C17": "H", ... }
// Weight classes: J=Super, H=Heavy, L=Large, S=Small, S+=Small 12.5-41K lbs
let WAKE_MAP = {};  // populated async on load
fetch('/wake-categories.json').then(r => r.json()).then(data => {
    WAKE_MAP = data;
    // Invalidate all hashes so icons rebuild with correct wake colors
    for (const tid of Object.keys(hashes)) hashes[tid] = '';
}).catch(() => {});

function targetCategory(t) {
    // unknown = no callsign/squawk, OR tgtType explicitly unknown
    if (t.tgtType === 'unknown') return 'unknown';
    if (t.tgtType === 'vehicle') return 'vehicle';
    if (!t.callsign && !t.squawk) return 'unknown';
    // RECAT wake category A-E from SMES = heavy (orange)
    if (t.wake && 'ABCDE'.includes(t.wake.toUpperCase())) return 'heavy';
    if (t.acType) {
        const wt = WAKE_MAP[t.acType.toUpperCase()];
        if (wt === 'J' || wt === 'H') return 'heavy';
    }
    return 'aircraft';
}

// ── Target symbols ───────────────────────────────────────────────────────────
// Shapes and colors come from asdex/targets.js (traced from the FAA ASDE-X CHI figures).
// The heavy's hole is a mask that has to exist once in the document.
document.body.insertAdjacentHTML('beforeend', AsdexTargets.maskDefs());

// CRC: an aircraft Track coasts when ASDE-X no longer detects its Target; field E reads CST
// and it goes on the Coast/Suspend List until it is detected again or dropped (45 s, the
// server's purge). The Target keeps its own symbol: CRC has no coast symbol (the numbered
// circle was the 2001 prototype's, and drew a large gray disc on every stale track).
// ASDE-X reports once a second, but this process can see a share of the STDDS queue, so a
// few seconds of silence is routine; 15 s is a real loss, not a gap between our messages.
const COAST_SEC = 15;
// Symbols are drawn 1.3x their 16-unit design size: at 1:1 a regular aircraft is a 16 px
// speck, and the CHI evaluation's top complaint was icons too small to tell apart.
const SYMBOL_SCALE = 1.3;
const coastNumbers = new AsdexTargets.CoastNumbers(300, 999);
function isCoasting(t) {
    const cat = targetCategory(t);
    return cat !== 'unknown' && cat !== 'vehicle' && (t.ageSec || 0) > COAST_SEC;
}

function makeIcon(t) {
    const cat = targetCategory(t);
    const hdg = t.hdg ?? 0;

    // Every target is drawn by category, coasting or not (CRC); a coasting track only gets a
    // coast number for the C/S list and CST in field E. Unknowns rotate when the server could
    // derive a heading for them.
    const coastNo = isCoasting(t) ? coastNumbers.get(t.trackId) : null;
    const symHtml = `<g transform="scale(${SYMBOL_SCALE})">${AsdexTargets.symbol(cat, cat === 'unknown' ? t.hdg : hdg, isNightMode)}</g>`;

    // Data block — skip for targets with no callsign and no squawk
    const cs  = t.callsign || t.squawk || '';
    const alt = (dbShowAlt && t.altFt != null) ? Math.round(t.altFt / 100).toString().padStart(3, '0') : '';
    // Field E: a coasted track shows CST even with the field turned off.
    const sens = coastNo != null ? 'CST' : (dbShowSens ? 'FUS' : '');
    const spd = (dbShowVel && t.spdKts != null) ? Math.round(t.spdKts / 10).toString().padStart(2, '0') : '';
    const typ = dbShowType ? (t.acType || '') : '';
    const catLetter = dbShowCat ? wakeToCategory(t.wake, t.acType) : '';
    const fix = dbShowFix ? (t.gateCode || '') : '';

    let dbHtml = '';
    // Counter-rotate the data block so text stays upright when the map is rotated.
    // Baked in here (not just applyRotation) so it survives icon rebuilds on updates.
    const dbCounter = mapRotation === 360 ? 0 : mapRotation;
    const dbStyle = `font-size:${dbFontSize}px;line-height:${Math.round(dbFontSize * 0.87)}px;transform:rotate(${dbCounter}deg)`;
    if (cs && cat !== 'unknown') {
        if (cat !== 'vehicle') {
            // Line 1: {callsign} {altitude?} {sensors?}
            // A partial data block (DB EDIT FULL/PART) is the ID or beacon code alone; field E
            // still shows CST on a coasted track.
            const parts1 = (dbFull ? [cs, alt, sens] : [cs, coastNo != null ? 'CST' : '']).filter(Boolean).join(' ');
            // Line 2: {type?} {cat?} {fix?} {velocity?}
            const parts2 = dbFull ? [typ, catLetter, fix, spd].filter(Boolean).join(' ') : '';
            dbHtml = `<div class="db" style="${dbStyle}">
                <div class="db-line1">${parts1}</div>
                ${parts2 ? `<div class="db-line2">${parts2}</div>` : ''}
            </div>`;
        } else {
            dbHtml = `<div class="db" style="${dbStyle}"><div class="db-line1">${cs}</div></div>`;
        }
    }

    const posKey = effDbPos(t.trackId);
    const pos = DB_POS[posKey];
    const hideStyle = (!dbAllOn || hiddenDbs.has(t.trackId)) ? ';display:none' : '';
    const showLdr = cs && cat !== 'unknown';
    const ldrHtml = showLdr ? `<svg class="ldr" width="18" height="18" viewBox="0 0 18 18" style="position:absolute;left:0;top:0;overflow:visible${hideStyle}">
            <line x1="9" y1="9" x2="${pos.lx}" y2="${pos.ly}" stroke="#00cc00" stroke-width="0.5" opacity="0.6"/>
        </svg>` : '';

    const html = `<div class="ac-icon" data-tid="${t.trackId}">
        <svg class="sym" width="18" height="18" viewBox="-9 -9 18 18" style="display:block"><circle cx="0" cy="0" r="14" fill="transparent"/>${symHtml}<circle class="halo" cx="0" cy="0" r="11" fill="none" stroke="#fff" stroke-width="1"/></svg>
        ${ldrHtml}
        <div class="db-wrap" style="left:${pos.wl}px;top:${pos.wt}px;transform:${pos.tf}${hideStyle}">${dbHtml}</div>
    </div>`;

    return L.divIcon({ className: '', html, iconSize: [200, 18], iconAnchor: [9, 9] });
}

function trackHash(t) {
    return `${t.lat?.toFixed(5)},${t.lon?.toFixed(5)},${t.callsign||''},${t.altFt||0},${t.spdKts||0},${t.hdg?.toFixed(0)||0},${t.tgtType||''},${t.acType||''},${t.wake||''},${t.gateCode||''},${isCoasting(t) ? 'C' : ''},${isNightMode ? 'N' : 'D'},${dbToggleVer}`;
}

// ── Apply one track update ───────────────────────────────────────────────────
function applyTrack(t) {
    if (t.lat == null || t.lon == null) return;
    trackData[t.trackId] = t;
    if (!isCoasting(t)) coastNumbers.release(t.trackId);
    const ll  = [t.lat, t.lon];
    const h   = trackHash(t);
    const tid = t.trackId;

    // Skip rendering if this is an unknown target and they're filtered out
    const isUnknown = targetCategory(t) === 'unknown';
    if (isUnknown && !dbShowUnk) {
        if (markers[tid]) removeTrack(tid);
        return;
    }

    if (!markers[tid]) {
        markers[tid] = L.marker(ll, { icon: makeIcon(t), zIndexOffset: 0 }).addTo(map);
    } else {
        markers[tid].setLatLng(ll);
        if (hashes[tid] !== h) {
            markers[tid].setIcon(makeIcon(t));
            // setIcon replaces the DOM element — re-apply halo if this is the hovered track
            if (tid === haloTid) {
                const halo = markers[tid]?.getElement()?.querySelector('.halo');
                if (halo) halo.style.opacity = '1';
            }
        }
    }
    hashes[tid] = h;
    recordHistory(t);
    scheduleTrails();
}

function removeTrack(trackId) {
    if (markers[trackId]) { map.removeLayer(markers[trackId]); delete markers[trackId]; }
    delete hashes[trackId];
    delete trackData[trackId];
    coastNumbers.release(trackId);
    delete trackHistory[trackId];
    scheduleTrails();
    delete autoDbPositions[trackId];
    delete autoDbMovedAt[trackId];
}

function updateCount() {
    trackCount = Object.keys(markers).length;
    cntEl.textContent = trackCount + ' track' + (trackCount !== 1 ? 's' : '');
}

// ── Center map on track centroid ─────────────────────────────────────────────
function centerOnTracks(tracks) {
    if (!tracks.length || centeredOnce) return;
    const lat = tracks.reduce((s, t) => s + t.lat, 0) / tracks.length;
    const lon = tracks.reduce((s, t) => s + t.lon, 0) / tracks.length;
    map.setView([lat, lon], 14);
    centeredOnce = true;
}

// ── Zulu clock ───────────────────────────────────────────────────────────────
// During replay the clock shows the REPLAY time (fed via the ReplayBar's onTime), not the live
// wall clock, so it matches the traffic on screen (its color is unchanged — the orange REPLAY
// indicator already signals the mode). window._setReplayClock(iso) sets it; falsy reverts to live.
let _replayClockTime = null;
(function () {
    const el = document.getElementById('zulu-clock');

    function tick() {
        const src = _replayClockTime ? new Date(_replayClockTime) : new Date();
        const now = isNaN(src) ? new Date() : src;
        const hh  = String(now.getUTCHours()).padStart(2, '0');
        const mm  = String(now.getUTCMinutes()).padStart(2, '0');
        const ss  = String(now.getUTCSeconds()).padStart(2, '0');
        el.textContent = `${hh}${mm}/${ss}`;
    }
    tick();
    setInterval(tick, 1000);
    // Setter used by the ReplayBar wiring below.
    window._setReplayClock = (iso) => { _replayClockTime = iso || null; tick(); };

    // Restore saved position (right-anchored default)
    const saved = localStorage.getItem('asdex-clock-pos');
    if (saved) {
        try {
            const { x, y } = JSON.parse(saved);
            el.style.right = '';
            el.style.left  = x + 'px';
            el.style.top   = y + 'px';
        } catch (_) {}
    }

    // Drag
    let dragging = false, ox = 0, oy = 0;
    el.addEventListener('mousedown', e => {
        if (e.button !== 0) return;
        dragging = true;
        const r = el.getBoundingClientRect();
        ox = e.clientX - r.left;
        oy = e.clientY - r.top;
        // Switch from CSS right-anchor to explicit left so drag math works
        el.style.left  = r.left + 'px';
        el.style.right = '';
        e.stopPropagation();
    });
    document.addEventListener('mousemove', e => {
        if (!dragging) return;
        el.style.left = (e.clientX - ox) + 'px';
        el.style.top  = (e.clientY - oy) + 'px';
    });
    document.addEventListener('mouseup', e => {
        if (!dragging) return;
        dragging = false;
        localStorage.setItem('asdex-clock-pos', JSON.stringify({
            x: parseInt(el.style.left),
            y: parseInt(el.style.top)
        }));
    });
})();

// ── Display Control Bar settings, history trails and vectors ────────────────
// The DCB itself (asdex/dcb.js) draws the buttons; everything it changes lives here. Settings are
// kept in localStorage 'asdex-dcb', so SHARE carries them like the other asdex- keys.
const DB_CHAR_PX  = { 1: 12, 2: 15, 3: 17, 4: 19, 5: 22, 6: 25 };
const DCB_CHAR_PX = { 1: 11, 2: 13, 3: 15 };
const LIST_CHAR_PX = { 1: 10, 2: 13, 3: 15, 4: 17, 5: 20, 6: 23 };
const DCB_DEFAULTS = {
    vectorOn: false, vectorLen: 10,    // VECTOR: seconds of travel (CRC gives no unit)
    histOn: false, histN: 7,           // HISTORY 1-7
    ldr: 2,                            // LDR LNG 1-15
    dbOn: true, dbFull: true,          // DB ON/OFF, DB EDIT FULL/PART
    coastOn: true,                     // TOOLS > COAST: the Coast/Suspend list
    char: { db: 2, dcb: 2, cs: 2, preview: 2 },
    brite: { holdbars: 95, surface: 95, bg: 95, track: 95, db: 95, lists: 95, dcb: 95 },
    dcbPos: 'top',
};
function dcbClone(o) { return JSON.parse(JSON.stringify(o)); }
let dcbCfg = dcbClone(DCB_DEFAULTS);
let dcbSavedState = {};
try {
    const s = JSON.parse(localStorage.getItem('asdex-dcb') || '{}');
    for (const k of Object.keys(DCB_DEFAULTS)) {
        if (s[k] === undefined) continue;
        dcbCfg[k] = (typeof DCB_DEFAULTS[k] === 'object') ? Object.assign(dcbClone(DCB_DEFAULTS[k]), s[k]) : s[k];
    }
    dcbSavedState = { collapsed: !!s.collapsed };
} catch (_) { /* defaults */ }
let dbAllOn = dcbCfg.dbOn;
let dbFull = dcbCfg.dbFull;
let csFontSize = LIST_CHAR_PX[dcbCfg.char.cs] || 13;
const ldrPx = (n) => 8 + 7 * n;      // LDR LNG 2 = the 22 px the scope has always drawn
buildDbPos(ldrPx(dcbCfg.ldr));
if (!SHARED_VIEW?.font) { dbFontSize = DB_CHAR_PX[dcbCfg.char.db] || 15; fontInput.value = dbFontSize; }

function saveDcb() {
    const st = window.AsdexDcb ? AsdexDcb.state() : dcbSavedState;
    localStorage.setItem('asdex-dcb', JSON.stringify(Object.assign({}, dcbCfg, { collapsed: !!st.collapsed })));
}
const briteFactor = (k) => Math.min(1, (dcbCfg.brite[k] || 95) / 95);

// Redraw every target: data block settings are baked into the icon HTML.
function rerenderTracks() {
    dbToggleVer++;
    for (const tid of Object.keys(hashes)) hashes[tid] = '';
    for (const t of Object.values(trackData)) applyTrack(t);
    scheduleTrails();
}

// ── History trails and vectors ──
// A target's last positions and its velocity vector, both in the target's own color (manual).
// One canvas over the map in its own pane, so they rotate and pan with it.
const trackHistory = {};   // trackId → [{lat, lon}], oldest first, current position last
function recordHistory(t) {
    const h = trackHistory[t.trackId] || (trackHistory[t.trackId] = []);
    const last = h[h.length - 1];
    if (last && map.distance([last.lat, last.lon], [t.lat, t.lon]) < 3) return;   // not moved
    h.push({ lat: t.lat, lon: t.lon });
    if (h.length > 8) h.shift();
}

function targetColor(t) {
    return AsdexTargets.colors(isNightMode)[targetCategory(t)] || '#ffffff';
}

map.createPane('trails').style.zIndex = 450;
map.getPane('trails').style.pointerEvents = 'none';
const TrailLayer = L.Layer.extend({
    onAdd(m) {
        this._c = L.DomUtil.create('canvas', 'asdex-trails');
        m.getPane('trails').appendChild(this._c);
        m.on('move zoom viewreset resize moveend zoomend', this._reset, this);
        this._reset();
    },
    onRemove(m) {
        m.off('move zoom viewreset resize moveend zoomend', this._reset, this);
        this._c.remove();
    },
    _reset() {
        const s = map.getSize(), dpr = window.devicePixelRatio || 1;
        L.DomUtil.setPosition(this._c, map.containerPointToLayerPoint([0, 0]));
        if (this._c.width !== Math.round(s.x * dpr) || this._c.height !== Math.round(s.y * dpr)) {
            this._c.width = Math.round(s.x * dpr); this._c.height = Math.round(s.y * dpr);
            this._c.style.width = s.x + 'px'; this._c.style.height = s.y + 'px';
        }
        this.draw();
    },
    draw() {
        const c = this._c; if (!c) return;
        const ctx = c.getContext('2d'), dpr = window.devicePixelRatio || 1;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, c.width, c.height);
        if (!dcbCfg.histOn && !dcbCfg.vectorOn) return;
        const f = briteFactor('track');
        for (const tid of Object.keys(markers)) {
            const t = trackData[tid];
            if (!t) continue;
            const col = targetColor(t);
            ctx.fillStyle = col; ctx.strokeStyle = col;
            if (dcbCfg.histOn) {
                const h = trackHistory[tid] || [];
                const n = Math.min(dcbCfg.histN, h.length - 1);
                for (let i = 0; i < n; i++) {
                    const p = map.latLngToContainerPoint([h[h.length - 2 - i].lat, h[h.length - 2 - i].lon]);
                    ctx.globalAlpha = f * (1 - i / (n + 1));
                    ctx.beginPath(); ctx.arc(p.x, p.y, 2, 0, 2 * Math.PI); ctx.fill();
                }
            }
            if (dcbCfg.vectorOn && !isCoasting(t) && t.hdg != null && (t.spdKts || 0) >= 1) {
                const d = t.spdKts * 1852 / 3600 * dcbCfg.vectorLen;     // meters
                const rad = t.hdg * Math.PI / 180;
                const lat2 = t.lat + d * Math.cos(rad) / 111320;
                const lon2 = t.lon + d * Math.sin(rad) / (111320 * Math.cos(t.lat * Math.PI / 180));
                const a = map.latLngToContainerPoint([t.lat, t.lon]), b = map.latLngToContainerPoint([lat2, lon2]);
                ctx.globalAlpha = f; ctx.lineWidth = 1;
                ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
            }
        }
        ctx.globalAlpha = 1;
    },
});
const trailLayer = new TrailLayer().addTo(map);
let trailFrame = 0;
function scheduleTrails() {
    if (trailFrame) return;
    trailFrame = requestAnimationFrame(() => { trailFrame = 0; trailLayer.draw(); });
}

// ── RANGE: the width of the screen in hundreds of feet ──
function currentRange() {
    const s = map.getSize(), y = s.y / 2;
    const m = map.distance(map.containerPointToLatLng([s.x / 2 - 50, y]), map.containerPointToLatLng([s.x / 2 + 50, y])) / 100;
    return Math.round(window.innerWidth * m * 3.28084 / 100);
}
function setRange(v) {
    const cur = currentRange();
    if (!cur || !v) return;
    map.setZoom(map.getZoom() + Math.log2(cur / v), { animate: false });
}

// The screen point (clientX/Y) as a point in the (possibly rotated, enlarged) map container.
function screenToContainer(x, y) {
    const s = map.getSize();
    const [dx, dy] = screenToMap(x - window.innerWidth / 2, y - window.innerHeight / 2);
    return L.point(s.x / 2 + dx, s.y / 2 + dy);
}

// ── MAP RPOS: the next left-click on the map becomes its center ──
let rposArmed = false, rposSwallowClick = false;
document.addEventListener('mousedown', (e) => {
    if (!rposArmed || e.button !== 0) return;
    if (e.target.closest('#dcb, #statusbar, #flight-list, #holdbar-panel, #fp-popup, #replay-panel, #cs-list')) return;
    rposArmed = false; rposSwallowClick = true;
    e.preventDefault(); e.stopPropagation();
    map.setView(map.containerPointToLatLng(screenToContainer(e.clientX, e.clientY)), map.getZoom(), { animate: false });
    saveDcb();
    if (window.AsdexDcb) AsdexDcb.render();
}, true);
document.addEventListener('click', (e) => {
    if (!rposSwallowClick) return;
    rposSwallowClick = false; e.stopPropagation(); e.preventDefault();
}, true);

// ── Brightness and character size ──
function scaleHex(hex, f) {
    const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
    if (!m) return hex;
    return '#' + [m[1], m[2], m[3]].map((x) => Math.round(parseInt(x, 16) * f).toString(16).padStart(2, '0')).join('');
}
function applyBrite() {
    const r = document.documentElement.style;
    r.setProperty('--br-track', briteFactor('track'));
    r.setProperty('--br-db', briteFactor('db'));
    r.setProperty('--br-lists', briteFactor('lists'));
    r.setProperty('--br-dcb', briteFactor('dcb'));
    const sf = briteFactor('surface');
    map.getPane('surface').style.filter = sf < 1 ? `brightness(${sf})` : '';
    const hb = map.getPane('holdbar');
    if (hb) hb.style.opacity = briteFactor('holdbars');
    const bg = scaleHex(asdexColors.bg, briteFactor('bg'));
    document.getElementById('map').style.background = bg;
    document.body.style.background = bg;
    scheduleTrails();
}
function applyChar() {
    const el = window.AsdexDcb && AsdexDcb.element();
    if (el) el.style.fontSize = (DCB_CHAR_PX[dcbCfg.char.dcb] || 13) + 'px';
    csFontSize = LIST_CHAR_PX[dcbCfg.char.cs] || 13;
    const pv = (LIST_CHAR_PX[dcbCfg.char.preview] || 13) + 'px';
    for (const id of ['cmd-overlay', 'ldr-dir-overlay']) document.getElementById(id).style.fontSize = pv;
    if (window.CsList) CsList.render();
}
function applyDcbPos() {
    const el = window.AsdexDcb && AsdexDcb.element();
    if (!el) return;
    for (const p of ['top', 'left', 'right', 'bottom']) el.classList.toggle('dcb-' + p, dcbCfg.dcbPos === p);
    el.classList.toggle('dcb-vert', dcbCfg.dcbPos === 'left' || dcbCfg.dcbPos === 'right');
    document.body.dataset.dcb = dcbCfg.dcbPos;
}

// ── UNDO and DEFAULT ──
const dcbUndo = [];
function snapshot() {
    const c = map.getCenter();
    return { lat: c.lat, lng: c.lng, zoom: map.getZoom(), rot: mapRotation, cfg: dcbClone(dcbCfg) };
}
function applyCfg(prev) {
    const ldrChanged = prev.ldr !== dcbCfg.ldr;
    dbAllOn = dcbCfg.dbOn; dbFull = dcbCfg.dbFull;
    if (ldrChanged) buildDbPos(ldrPx(dcbCfg.ldr));
    dbFontSize = DB_CHAR_PX[dcbCfg.char.db] || 15; fontInput.value = dbFontSize;
    applyBrite(); applyChar(); applyDcbPos();
    if (window.CsList) CsList.show(dcbCfg.coastOn);
    rerenderTracks();
}
function restore(s) {
    const prev = dcbCfg;
    dcbCfg = s.cfg;
    applyRotation(s.rot); rotInput.value = s.rot || 360;
    map.setView([s.lat, s.lng], s.zoom, { animate: false });
    applyCfg(prev);
    saveDcb();
}
function dcbDefaults() {
    const prev = dcbCfg;
    dcbCfg = Object.assign(dcbClone(DCB_DEFAULTS), { dcbPos: prev.dcbPos });
    applyRotation(0); rotInput.value = 360;
    if (surfaceLayer) map.fitBounds(surfaceLayer.getBounds(), { padding: [20, 20], animate: false });
    applyCfg(prev);
    saveDcb();
}

// The object asdex/dcb.js works through.
window.AsdexScope = {
    get: {
        range: currentRange,
        rotate: () => Math.round(mapRotation) % 360,
        night: () => isNightMode,
        vectorOn: () => dcbCfg.vectorOn, vectorLen: () => dcbCfg.vectorLen,
        histOn: () => dcbCfg.histOn, histN: () => dcbCfg.histN,
        ldr: () => dcbCfg.ldr,
        dbOn: () => dcbCfg.dbOn,
        coastOn: () => dcbCfg.coastOn,
        char: (k) => dcbCfg.char[k],
        brite: (k) => dcbCfg.brite[k],
        dbField: (k) => (k === 'full' ? dcbCfg.dbFull : dbTogMap[k]()),
    },
    set: {
        range: setRange,
        rotate: (v) => { applyRotation(v); rotInput.value = v || 360; scheduleTrails(); },
        vectorLen: (v) => { dcbCfg.vectorLen = v; scheduleTrails(); },
        histN: (v) => { dcbCfg.histN = v; scheduleTrails(); },
        ldr: (v) => { dcbCfg.ldr = v; buildDbPos(ldrPx(v)); rerenderTracks(); },
        char: (k, v) => {
            dcbCfg.char[k] = v;
            if (k === 'db') { dbFontSize = DB_CHAR_PX[v] || 15; fontInput.value = dbFontSize; rerenderTracks(); }
            applyChar();
        },
        brite: (k, v) => { dcbCfg.brite[k] = v; applyBrite(); },
        dcbPos: (p) => { dcbCfg.dcbPos = p; applyDcbPos(); },
    },
    toggle: {
        vector: () => { dcbCfg.vectorOn = !dcbCfg.vectorOn; scheduleTrails(); },
        history: () => { dcbCfg.histOn = !dcbCfg.histOn; scheduleTrails(); },
        db: () => { dcbCfg.dbOn = dbAllOn = !dcbCfg.dbOn; rerenderTracks(); },
        coast: () => { dcbCfg.coastOn = !dcbCfg.coastOn; if (window.CsList) CsList.show(dcbCfg.coastOn); },
        dbField: (k) => {
            if (k === 'full') { dcbCfg.dbFull = dbFull = !dcbCfg.dbFull; rerenderTracks(); return; }
            const nv = !dbTogMap[k]();
            dbTogSet[k](nv);
            document.querySelector(`.db-tog[data-field="${k}"]`)?.classList.toggle('on', nv);
            saveDbToggles();
        },
    },
    mapRpos: () => { rposArmed = !rposArmed; },
    isRposArmed: () => rposArmed,
    undo: () => { const s = dcbUndo.pop(); if (s) restore(s); },
    defaults: dcbDefaults,
    toggleNight: () => dnBtn.click(),
    coastRpos: () => { if (window.CsList) { dcbCfg.coastOn = true; CsList.show(true); CsList.startMove(); } },
    pushUndo: () => { dcbUndo.push(snapshot()); if (dcbUndo.length > 20) dcbUndo.shift(); },
    saved: saveDcb,
};

// ── Coast/Suspend list ──────────────────────────────────────────────────────
// Header: "COAST/SUSPEND", the Zulu date (MM/DD/YY) and time (HHMM/SS). Then one line per
// coasted track, `C nnn ID`, by number; ID is the callsign, else the beacon code. Five entries
// a page with arrows to page; a left-click on the header expands the page to the rest of the
// display. A middle-click on the header picks the list up; it follows the cursor until a
// left-click puts it down. (CRC Coast/Suspend List; layout from the ASDE-X CHI figures.)
window.CsList = (function () {
    const PAGE = 5;
    const el = document.createElement('div');
    el.id = 'cs-list';
    el.innerHTML = '<div class="cs-head"><div class="cs-date"></div><div class="cs-time"></div></div><div class="cs-body"></div>';
    document.body.appendChild(el);
    const head = el.querySelector('.cs-head');
    const body = el.querySelector('.cs-body');
    let page = 0, expanded = false, moving = false;

    try {
        const p = JSON.parse(localStorage.getItem('asdex-cslist-pos') || 'null');
        if (p) { el.style.left = p.x + 'px'; el.style.top = p.y + 'px'; el.style.right = 'auto'; el.style.bottom = 'auto'; }
    } catch (_) { /* default position */ }

    function entries() {
        const out = [];
        for (const t of Object.values(trackData)) {
            if (!isCoasting(t)) continue;
            const n = coastNumbers.get(t.trackId);
            if (n == null) continue;
            out.push({ kind: 'C', n, id: t.callsign || t.squawk || '' });
        }
        out.sort((a, b) => a.n - b.n);
        return out;
    }

    function render() {
        const now = (typeof _replayClockTime !== 'undefined' && _replayClockTime) ? new Date(_replayClockTime) : new Date();
        const d = isNaN(now) ? new Date() : now;
        const p2 = (v) => String(v).padStart(2, '0');
        el.querySelector('.cs-date').textContent = `${p2(d.getUTCMonth() + 1)}/${p2(d.getUTCDate())}/${p2(d.getUTCFullYear() % 100)}`;
        el.querySelector('.cs-time').textContent = `${p2(d.getUTCHours())}${p2(d.getUTCMinutes())}/${p2(d.getUTCSeconds())}`;
        el.style.fontSize = csFontSize + 'px';

        const all = entries();
        let size = PAGE;
        if (expanded) {
            const lineH = el.querySelector('.cs-head').getBoundingClientRect().height / 2 || 14;
            const room = window.innerHeight - el.getBoundingClientRect().top - 2 * lineH - 40;
            size = Math.max(PAGE, Math.floor(room / lineH));
        }
        const pages = Math.max(1, Math.ceil(all.length / size));
        if (page >= pages) page = pages - 1;
        const shown = all.slice(page * size, page * size + size);
        body.textContent = '';
        shown.forEach((e, i) => {
            const row = document.createElement('div');
            row.className = 'cs-row';
            row.textContent = `${e.kind} ${e.n} ${e.id}`;
            if (i === 0 && page > 0) row.appendChild(arrow('\u25B2', -1));
            if (i === shown.length - 1 && page < pages - 1) row.appendChild(arrow('\u25BC', 1));
            body.appendChild(row);
        });
    }

    function arrow(ch, dir) {
        const a = document.createElement('span');
        a.className = 'cs-arrow';
        a.textContent = ch;
        a.addEventListener('click', (e) => { e.stopPropagation(); page += dir; render(); });
        return a;
    }

    head.addEventListener('mousedown', (e) => {
        if (e.button === 1) { moving = true; e.preventDefault(); e.stopPropagation(); }
    });
    head.addEventListener('click', () => { if (!moving) { expanded = !expanded; page = 0; render(); } });
    document.addEventListener('mousemove', (e) => {
        if (!moving) return;
        el.style.left = e.clientX + 'px'; el.style.top = e.clientY + 'px';
        el.style.right = 'auto'; el.style.bottom = 'auto';
    });
    document.addEventListener('mousedown', (e) => {
        if (!moving || e.button !== 0) return;
        moving = false;
        e.preventDefault(); e.stopPropagation();
        localStorage.setItem('asdex-cslist-pos', JSON.stringify({ x: parseInt(el.style.left), y: parseInt(el.style.top) }));
    }, true);

    render();
    setInterval(render, 1000);
    // TOOLS > COAST shows or hides the list; COAST RPOS picks it up as a middle-click does.
    function show(on) { el.style.display = on ? '' : 'none'; }
    function startMove() { moving = true; }
    return { render, element: el, show, startMove };
})();

// ── Display Control Bar ──────────────────────────────────────────────────────
AsdexDcb.init(AsdexScope, dcbSavedState);
applyBrite(); applyChar(); applyDcbPos();
CsList.show(dcbCfg.coastOn);
map.on('zoomend moveend', () => { if (!AsdexDcb.isEditing()) AsdexDcb.render(); });

// The wheel: a selected DCB value takes it; otherwise plain zooms about the screen center,
// Alt zooms about the cursor and Shift rotates (CRC).
window.addEventListener('wheel', (e) => {
    if (AsdexDcb.handleWheel(e)) { e.preventDefault(); return; }
    if (e.target.closest('#flight-list, #holdbar-panel, #fp-popup, #replay-panel, #statusbar, #dcb')) return;
    e.preventDefault();
    const up = (e.deltaY || e.deltaX) < 0;
    if (e.shiftKey) {
        AsdexScope.set.rotate((Math.round(mapRotation) + (up ? 5 : -5) + 360) % 360);
        AsdexDcb.render();
        return;
    }
    const z = map.getZoom() + (up ? 0.25 : -0.25);
    if (e.altKey) map.setZoomAround(screenToContainer(e.clientX, e.clientY), z, { animate: false });
    else map.setZoom(z, { animate: false });
}, { passive: false });

// A shared link's day/night wins over the hour-of-day default. Clicking the toggle
// restyles the surface and sets the map background, so it's done after the map is up.
if (SHARED_VIEW && SHARED_VIEW.night !== undefined && SHARED_VIEW.night !== isNightMode) dnBtn.click();

// ── WebSocket ────────────────────────────────────────────────────────────────
let ws = null;
let wsRetryTimer = null;

function connect() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url   = `${proto}//${location.host}/asdex/ws/${AIRPORT}`;
    ws = new WebSocket(url);
    connEl.textContent = 'CONNECTING';
    connEl.className   = 'waiting';

    ws.onopen = () => {
        connEl.textContent = 'LIVE';
        connEl.className   = 'ok';
        if (wsRetryTimer) { clearTimeout(wsRetryTimer); wsRetryTimer = null; }
    };

    ws.onmessage = ev => {
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }

        if (msg.type === 'snapshot') {
            // Remove stale markers not in snapshot
            const incoming = new Set((msg.data.tracks || []).map(t => t.trackId));
            for (const tid of Object.keys(markers)) {
                if (!incoming.has(tid)) removeTrack(tid);
            }
            for (const t of (msg.data.tracks || [])) applyTrack(t);
            centerOnTracks(msg.data.tracks || []);
            updateCount();
            scheduleAutoOffset();

        } else if (msg.type === 'batch') {
            // Batch contains ALL current (deduped) tracks — remove any not present
            const batchIds = new Set((msg.data || []).map(t => t.trackId));
            for (const tid of Object.keys(markers)) {
                if (!batchIds.has(tid)) removeTrack(tid);
            }
            for (const t of (msg.data || [])) applyTrack(t);
            updateCount();
            scheduleAutoOffset();

        } else if (msg.type === 'remove') {
            removeTrack(msg.data.trackId);
            updateCount();

        } else if (msg.type === 'holdbar') {
            renderHoldBar(msg.data);
        }
    };

    ws.onclose = () => {
        connEl.textContent = 'DISCONNECTED';
        connEl.className   = '';
        if (!window.idlePaused || !window.idlePaused()) wsRetryTimer = setTimeout(connect, 5000);
    };

    ws.onerror = () => { ws.close(); };
}

window.idleOnPause = () => { if (ws) { ws.onclose = null; ws.close(); ws = null; } if (wsRetryTimer) { clearTimeout(wsRetryTimer); wsRetryTimer = null; } };
window.idleOnResume = () => { if (!INCIDENT_ID) connect(); };

if (INCIDENT_ID) {
    // Wait for the ReplayBar to auto-start from the #replay= hash. If it never does, the status
    // stays on this message rather than quietly showing live traffic.
    connEl.textContent = 'INCIDENT REPLAY';
    connEl.className   = '';
    connEl.style.color = '#ff8c00';
} else {
    connect();
}

// ── Replay system — delegates to /shared/replay-bar.js ────────────────────
(function() {
const rpBtn = document.getElementById('replay-btn');

function applyTracks(arr) {
    for (const t of (arr || [])) applyTrack(t);
    scheduleAutoOffset();
}

function init() {
    if (!window.ReplayBar) { setTimeout(init, 50); return; }
    // Incident replay: ?incident=<id> points the ReplayBar at the archived incident's ASDE-X slice.
    const _incident = new URLSearchParams(location.search).get('incident');
    const _ap = AIRPORT.toUpperCase();
    window.ReplayBar.init({
        wsPath:   _incident ? `/replay/incident/${encodeURIComponent(_incident)}/asdex/ws/${_ap}` : ('/replay/asdex/ws/' + _ap),
        rangeUrl: _incident ? `/api/incident/${encodeURIComponent(_incident)}/range` : '/api/replay/range',
        rangeKey: 'asdex',
        rangeSubKey: _ap,
        onStart: () => {
            if (ws) { ws.onclose = null; ws.close(); ws = null; }
            if (wsRetryTimer) { clearTimeout(wsRetryTimer); wsRetryTimer = null; }
            for (const tid of Object.keys(markers)) removeTrack(tid);
            updateCount();
            connEl.textContent = 'REPLAY';
            connEl.className = '';
            connEl.style.color = '#ff8c00';
        },
        onTime: (t) => { if (window._setReplayClock) window._setReplayClock(t); },
        onSnapshot: (arr) => {
            for (const tid of Object.keys(markers)) removeTrack(tid);
            applyTracks(arr);
            updateCount();
        },
        onBatch: (arr) => {
            const ids = new Set((arr || []).map(t => t.trackId));
            for (const tid of Object.keys(markers)) {
                if (!ids.has(tid)) removeTrack(tid);
            }
            applyTracks(arr);
            updateCount();
        },
        onRemove: (data) => {
            if (data && data.trackId) { removeTrack(data.trackId); updateCount(); }
        },
        onSeek: () => {
            for (const tid of Object.keys(markers)) removeTrack(tid);
            updateCount();
        },
        onStop: () => {
            if (window._setReplayClock) window._setReplayClock(null);   // back to live time
            if (INCIDENT_ID) {
                // Incident view: there is no live equivalent to return to.
                connEl.textContent = 'INCIDENT REPLAY — STOPPED';
                connEl.style.color = '#ff8c00';
                return;
            }
            connEl.style.color = '';
            connect();
        },
        onMessage: (msg) => {
            if (msg.type === 'holdbar') renderHoldBar(msg.data);
        },
    });
    if (rpBtn) {
        rpBtn.addEventListener('click', () => {
            window.ReplayBar.toggle();
            rpBtn.style.color = window.ReplayBar.isOpen() ? '#ff8c00' : '#ccc';
        });
    }
}
init();
})();
