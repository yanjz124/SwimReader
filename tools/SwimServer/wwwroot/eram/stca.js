// ERAM Short-Term Conflict Alert (STCA), as the R-side sees it. Pure: no DOM, no globals, so it
// also loads in node (globalThis.EramStca) and its rules can be checked outside a browser.
//
// Sources, in the order they govern:
//  - FAA TI 6110.100 (ERAM R-Position User Manual, Jan 2017): 1.2.2 (CA uses the separation of the
//    airspace the aircraft will be in, so a pair still 3 NM apart in reduced-separation airspace
//    alerts when they are predicted to lose 5 NM above it), 1.2.3 (separate, tighter parameters for
//    VFR, example 2 NM), 4.3.10 (the FDB text array, leader, vector and position symbol blink
//    bright/dim while the flight is eligible for CA display), 11.2 (the Conflict Alert view and its
//    middle-click X suppression).
//  - CRC ERAM docs (docs/crc-eram-reference.md, "Conflict Alert Processing"): a pass every 5 s, a
//    3D prediction 4 minutes ahead from ground track, ground speed and vertical speed, 5 NM, or
//    3 NM when both are at or below FL230, and 1,000 ft; only pairs with at least one track owned
//    in your facility; the data block altitude (interim, else assigned) is where a climbing or
//    descending aircraft levels off, and a level aircraft may leave its altitude for it at any time.
//
// Ours, because the real values are site adaptation that SWIM does not carry:
//  - FLOOR_FT: no alert while either aircraft is below 3,000 ft (ERAM's CA floor and its Aircraft
//    Alert Volumes, 1.2.4, are adapted per facility; terminal traffic is the TRACON's).
//  - The vertical minimum also doubles to 2,000 ft above FL410, or at FL290 and above when either
//    aircraft is not RVSM approved (FAA JO 7110.65 4-5-1); CRC states only 1,000 ft.
//  - VFR pairs use 2 NM (the manual's example) and the same vertical minimum.
//  - The vertical rate is the scope's own slope over the last minute of Mode C (SFDPS publishes no
//    vertical rate); under VR_LEVEL_FPM an aircraft is treated as level.
//  - The LOA "transitional" criteria (3 NM increasing to 5 NM, 1.2.2) are not applied: they are
//    adapted per sector and only where a letter of agreement allows them.
(function (root) {
    'use strict';

    const LOOKAHEAD_SEC = 240;
    const STEP_SEC = 5;
    const PASS_MS = 5000;
    const LAT_NM = 5;
    const LAT_REDUCED_NM = 3;
    const REDUCED_CEIL_FT = 23000;
    const VFR_LAT_NM = 2;
    const FLOOR_FT = 3000;
    const VR_LEVEL_FPM = 300;

    function vertMin(hiFt, nonRvsmA, nonRvsmB) {
        if (hiFt > 41000) return 2000;
        if (hiFt >= 29000 && (nonRvsmA || nonRvsmB)) return 2000;
        return 1000;
    }

    // Altitude band [lo, hi] the aircraft may occupy t seconds from now.
    function band(t, sec) {
        const cur = t.alt;
        const db = t.dbAlt;
        const vr = t.vr;
        if (vr != null && Math.abs(vr) >= VR_LEVEL_FPM) {
            let a = cur + vr * sec / 60;
            // Climbing or descending toward the data block altitude: it levels off there.
            if (db != null) {
                if (vr > 0 && db >= cur) a = Math.min(a, db);
                else if (vr < 0 && db <= cur) a = Math.max(a, db);
            }
            return [a, a];
        }
        // Level: it may leave for its data block altitude at any moment.
        if (db != null && Math.abs(db - cur) > 100) return [Math.min(cur, db), Math.max(cur, db)];
        return [cur, cur];
    }

    function pos(t, sec) {
        const h = sec / 3600;
        const lat = t.lat + t.vy * h / 60;
        const cos = Math.cos(t.lat * Math.PI / 180);
        const lon = t.lon + (cos > 0.01 ? t.vx * h / 60 / cos : 0);
        return [lat, lon];
    }

    function nm(lat1, lon1, lat2, lon2) {
        const dLat = (lat2 - lat1) * 60;
        const dLon = (lon2 - lon1) * 60 * Math.cos((lat1 + lat2) / 2 * Math.PI / 180);
        return Math.sqrt(dLat * dLat + dLon * dLon);
    }

    // Records that are one airplane: the same callsign from two centers, or two legs of one
    // airframe (same Mode S, or the same code at the same spot and altitude).
    function sameAircraft(a, b) {
        if (a.callsign && a.callsign === b.callsign) return true;
        if (a.modeS && a.modeS === b.modeS) return true;
        if (a.squawk && a.squawk === b.squawk && nm(a.lat, a.lon, b.lat, b.lon) < 0.5 && Math.abs(a.alt - b.alt) < 300) return true;
        return false;
    }

    // First predicted loss of separation for one pair, or null. Times are seconds from now.
    function pair(a, b, lookahead) {
        const vfr = a.vfr || b.vfr;
        let minNm = Infinity, start = -1;
        for (let s = 0; s <= lookahead; s += STEP_SEC) {
            const ba = band(a, s), bb = band(b, s);
            if (ba[1] < FLOOR_FT || bb[1] < FLOOR_FT) continue;
            const gap = Math.max(0, Math.max(ba[0], bb[0]) - Math.min(ba[1], bb[1]));
            if (gap >= vertMin(Math.max(ba[1], bb[1]), a.nonRvsm, b.nonRvsm)) continue;
            const pa = pos(a, s), pb = pos(b, s);
            const d = nm(pa[0], pa[1], pb[0], pb[1]);
            let lat = LAT_NM;
            if (vfr) lat = VFR_LAT_NM;
            else if (Math.max(ba[1], bb[1]) <= REDUCED_CEIL_FT) lat = LAT_REDUCED_NM;
            if (d < lat) {
                if (start < 0) start = s;
                if (d < minNm) minNm = d;
            }
        }
        if (start < 0) return null;
        return { startSec: start, minNm: Math.round(minNm * 10) / 10 };
    }

    // Every predicted conflict among `tracks` with at least one track for which owned(t) is true.
    // Track: { key, callsign, lat, lon, alt, dbAlt, vr, vx, vy, vfr, nonRvsm, modeS, squawk }.
    // Returns [{ a, b, startSec, minNm }] with a < b by key.
    function detect(tracks, owned, lookahead) {
        const la = lookahead || LOOKAHEAD_SEC;
        const list = tracks.filter(t => t && Number.isFinite(t.lat) && Number.isFinite(t.lon) && Number.isFinite(t.alt)
            && Number.isFinite(t.vx) && Number.isFinite(t.vy));
        const mine = list.filter(t => owned(t));
        // Sorted by latitude so each owned track scans only the band it could reach.
        const byLat = list.slice().sort((p, q) => p.lat - q.lat);
        let maxGs = 0;
        for (const t of byLat) maxGs = Math.max(maxGs, Math.hypot(t.vx, t.vy));
        const out = [];
        const seen = new Set();
        for (const a of mine) {
            const gsA = Math.hypot(a.vx, a.vy);
            const band = ((gsA + maxGs) * la / 3600 + LAT_NM) / 60;
            let lo = 0, hi = byLat.length;
            while (lo < hi) { const m = (lo + hi) >> 1; if (byLat[m].lat < a.lat - band) lo = m + 1; else hi = m; }
            for (let i = lo; i < byLat.length && byLat[i].lat <= a.lat + band; i++) {
                const b = byLat[i];
                if (a === b || a.key === b.key) continue;
                const k = a.key < b.key ? a.key + '|' + b.key : b.key + '|' + a.key;
                if (seen.has(k)) continue;
                // Two aircraft cannot close faster than the sum of their speeds.
                const reach = (gsA + Math.hypot(b.vx, b.vy)) * la / 3600 + LAT_NM;
                if (nm(a.lat, a.lon, b.lat, b.lon) > reach) continue;
                seen.add(k);
                if (sameAircraft(a, b)) continue;
                const c = pair(a, b, la);
                if (!c) continue;
                const [x, y] = a.key < b.key ? [a, b] : [b, a];
                out.push({ a: x.key, b: y.key, startSec: c.startSec, minNm: c.minNm });
            }
        }
        out.sort((p, q) => p.startSec - q.startSec || (p.a < q.a ? -1 : p.a > q.a ? 1 : 0));
        return out;
    }

    root.EramStca = {
        LOOKAHEAD_SEC, STEP_SEC, PASS_MS, LAT_NM, LAT_REDUCED_NM, REDUCED_CEIL_FT, VFR_LAT_NM, FLOOR_FT, VR_LEVEL_FPM,
        detect, pair, band, vertMin, sameAircraft,
    };
})(typeof window !== 'undefined' ? window : globalThis);
