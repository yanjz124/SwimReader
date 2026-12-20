// Emergency airport / heliport readout and the Hospital list, TI 6191.409 §7.1, §7.2, §7.5-7.7.
//
//   *  <slew a/c or point> <slew near airport>   §7.1  readout for the field within 1 nm of the
//                                                      second slew, else bearing/range between them
//   *<0-4>[L] <slew>                            §7.2  closest field meeting the category (0 = helipad),
//                                                      L = lighting required; Enter steps to the next
//   *<line#> Enter                              §7.5  blink a hospital from the Hospital list
//   MULTI FUNC T H Enter / + slew               §7.6-7.7  show / hide / move the Hospital list
//
// The airport, heliport and hospital data are adaptation in real STARS; ours come from NASR
// through /api/stars/emergency and /api/stars/hospitals (Services/EmergencyAirports.cs).
// Pure parts load in node (globalThis.StarsEmergency); the fetch parts need a browser.
(function (root) {
  "use strict";

  const BLINK_MS = 30000;      // emergency airport square, "an adapted length of time"
  const HOSP_MS = 60000;       // hospital square and name, "up to 60 seconds"

  const state = {
    first: null,               // §7.1 first slew point {lat, lon}, waiting for the second
    results: [],               // §7.2 matches, closest first
    idx: 0,
    hospitals: null,           // [{name, lat, lon, helipad, lit}] once loaded
    hospitalsFor: null,        // "lat,lon" they were loaded for
    markers: [],               // [{lat, lon, label, until, solid}]
  };

  // What the text after "*" asks for. k is the token after the star ("", "1", "1L", "12").
  //   {kind:"point"}             plain * slew (§7.1)
  //   {kind:"emerg", cat, lit}   *<cat>[L] slew (§7.2)
  //   {kind:"hosp", n}           *<line#> Enter (§7.5)
  //   {err}                      a response message
  //   null                       not one of these (another * command)
  function parse(k, enter) {
    if (k === "") return enter ? null : { kind: "point" };
    if (enter) return /^\d{1,2}$/.test(k) ? { kind: "hosp", n: parseInt(k, 10) } : null;
    const m = /^(\d)(L?)$/.exec(k);
    if (!m) return /^\d/.test(k) ? { err: "FORMAT" } : null;
    const cat = parseInt(m[1], 10);
    if (cat > 4) return { err: "ILL CATEGORY" };
    return { kind: "emerg", cat, lit: m[2] === "L" };
  }

  // Figure 7-2: "0 BOSTON HOSPITAL H L" (H = helipad exists, L = helipad is lighted).
  function hospitalLines(list) {
    if (!list || !list.length) return [];
    const w = list.length > 10 ? 2 : 1;
    return list.map((h, i) =>
      `${String(i).padStart(w)} ${String(h.name).padEnd(15)} ${h.helipad ? "H" : " "} ${h.lit ? "L" : " "}`.trimEnd());
  }

  // §7.1 readout when no field is within 1 nm of the second slew: bearing/range, "123/18.41".
  function bearingRange(a, b) {
    const R = 3440.065, rad = Math.PI / 180;
    const p1 = a.lat * rad, p2 = b.lat * rad, dl = (b.lon - a.lon) * rad;
    const h = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
    const nm = 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
    const y = Math.sin(dl) * Math.cos(p2);
    const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
    let brg = Math.round((Math.atan2(y, x) / rad + 360) % 360);
    if (brg === 0) brg = 360;
    return `${String(brg).padStart(3, "0")}/${nm.toFixed(2)}`;
  }

  function mark(lat, lon, label, ms, solid, now) {
    state.markers = state.markers.filter(m => m.label !== label || m.solid !== solid);
    state.markers.push({ lat, lon, label, solid, until: (now ?? Date.now()) + ms });
  }
  function liveMarkers(now) {
    const t = now ?? Date.now();
    state.markers = state.markers.filter(m => m.until > t);
    return state.markers;
  }

  function reset() {
    state.first = null; state.results = []; state.idx = 0;
  }
  function clearMarkers() { state.markers = []; }

  // ── browser half ───────────────────────────────────────────────────────────
  async function getJson(url) {
    const r = await fetch(url);
    if (!r.ok) throw new Error(String(r.status));
    return r.json();
  }

  // §7.2: fetch every match once; Enter steps through them.
  async function closest(pt, cat, lit) {
    const d = await getJson(`/api/stars/emergency?lat=${pt.lat}&lon=${pt.lon}&cat=${cat}&lit=${lit ? 1 : 0}&n=50`);
    state.results = d.results || [];
    state.idx = 0;
    return current();
  }
  function current() {
    const r = state.results[state.idx];
    if (!r) return null;
    mark(r.lat, r.lon, r.id, BLINK_MS, true);
    return r.lines.join("\n");
  }
  function next() {
    if (!state.results.length) return null;
    state.idx++;
    const t = current();
    if (t == null) reset();
    return t;
  }

  // §7.1: field within 1 nm of the second point, measured from the first.
  async function pointToAirport(a, b) {
    const d = await getJson(`/api/stars/emergency?lat=${b.lat}&lon=${b.lon}&cat=any&maxNm=1&n=1&fromLat=${a.lat}&fromLon=${a.lon}`);
    const r = (d.results || [])[0];
    if (!r) return bearingRange(a, b);
    mark(r.lat, r.lon, r.id, BLINK_MS, true);
    return r.lines.join("\n");
  }

  // §7.6: the list holds hospitals adapted to the position's sectors; ours, those within 40 nm
  // of the facility's center.
  async function loadHospitals(center) {
    if (!center) return [];
    const key = `${center.lat.toFixed(3)},${center.lon.toFixed(3)}`;
    if (state.hospitals && state.hospitalsFor === key) return state.hospitals;
    const d = await getJson(`/api/stars/hospitals?lat=${center.lat}&lon=${center.lon}&maxNm=40&n=20`);
    state.hospitals = d.hospitals || [];
    state.hospitalsFor = key;
    return state.hospitals;
  }
  function showHospital(n) {
    const h = state.hospitals?.[n];
    if (!h) return false;
    mark(h.lat, h.lon, h.name, HOSP_MS, false);
    return true;
  }

  root.StarsEmergency = {
    state, parse, hospitalLines, bearingRange, mark, liveMarkers, reset, clearMarkers,
    closest, next, pointToAirport, loadHospitals, showHospital,
  };
})(typeof window !== "undefined" ? window : globalThis);
