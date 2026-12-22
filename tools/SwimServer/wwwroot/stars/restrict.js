// Restriction areas and Workstation notes — FAA TI 6191.409 (STARS operator manual) §6.6 and §6.15.
//
// Both are AR commands (preview label "AR"). The manual's PC keyboard table (Appendix D, Table
// D-1) has the AR key on F12 and SIGN ON on Insert; the owner kept SIGN ON on F12, so the AR key
// is Shift+F12 here (KNOWN-DEVIATIONS G24). <AR> below is that key.
//
//   <AR> G[ ]text1[ text2][ Δ] <loc>              text only (§6.6.1)
//   <AR> C<radius>[ ]text1[ text2][ Δ+] <loc>     circle, 1-125 nm, + = shaded (§6.6.2)
//   <AR> P <vertex>... text1[ text2][ Δ+] + slew   closed polygon, 3-10 vertices (§6.6.3)
//   <AR> A <vertex>... text1[ text2][ Δ] + slew    open polygon, 2-10 vertices (§6.6.4)
//   <AR> <id>*[Δ] <loc>                           move (§6.6.5)
//   <AR> <id>DEL                                  delete (§6.6.6)
//   <AR> <id>T[ ]text1[ text2][ Δ]                change text (§6.6.7)
//   <AR> <id>T[ Δ]                                hide / show text (§6.6.8)
//   <AR> <id>E | <id>I | <id>                     show / hide / stop blinking or toggle (§6.6.9)
//   F7 T R A [+ slew]                            hide / show or move the list (§6.6.10-11, in preview.js)
//   <AR> N1..N4 [+ slew]                          hide / show, or move, a workstation note (§6.15.1-2)
//   <AR> N1 text  Enter  [text]  Enter            create / modify (§6.15.3)
//   <AR> N1 *                                     delete the note's text (§6.15.4)
//
// <loc> is a slew (left click), a latitude/longitude DDMMSSH/DDDMMSSH, or a fix name with an
// optional magnetic bearing and range ("JFK 090 10"). Δ is typed as a comma, the RPO keyboard's
// delta key (Table D-2), or as the Δ character. Periods in text become spaces.
//
// Ours, not the manual's: areas and notes are kept in this browser (localStorage, per facility)
// rather than shared with every TCW/TDW at the site; there are no adapted areas (IDs 101-200);
// the list and notes default to the top right of the scope.
//
// Colors, TI 6191.409 Table B-1 (pp. B-4, B-5): border and fill "Geo. Rest. Border/Fill" color 1,
// dim gray 140; text "Geo. Rest. Text" yellow, blinking yellow when blinking. Colors 2-8 exist
// but "changing the color of a Restriction area is for DoD sites only" (§6.6, p. 6-36), so an FAA
// TCW keeps color 1. Graphics use the Map B brightness (§6.6) and text the list brightness.
(function () {
  "use strict";

  const MAX_TEXT = 32;
  const facKey = (location.pathname || "").toUpperCase().replace(/[^A-Z0-9/]/g, "");
  const AREA_KEY = "stars.restrict.v1." + facKey;
  const NOTE_KEY = "stars.wsnotes.v1." + facKey;

  const areas = new Map();          // id -> area
  const notes = {};                 // "N1".."N4" -> {lines:[..], shown, loc:{X,Y}|null}
  let pending = null;               // polygon being built: {kind:"poly"|"open", verts:[{lat,lon}]}

  function load() {
    try {
      const a = JSON.parse(localStorage.getItem(AREA_KEY) || "[]");
      for (const r of a) if (r && r.id >= 1 && r.id <= 100) areas.set(r.id, r);
    } catch { /* storage blocked or corrupt: start empty */ }
    try {
      const n = JSON.parse(localStorage.getItem(NOTE_KEY) || "{}");
      for (const k of ["N1", "N2", "N3", "N4"]) if (n[k]) notes[k] = n[k];
    } catch { }
  }
  function save() {
    try {
      localStorage.setItem(AREA_KEY, JSON.stringify([...areas.values()]));
      localStorage.setItem(NOTE_KEY, JSON.stringify(notes));
    } catch { }
  }
  load();

  // ── Location parsing ────────────────────────────────────────────────────────────────────────
  // DDMMSSH/LLLMMSSH (§6.6.1 step 7b). Longitude degrees must be three digits.
  function parseLatLon(tok) {
    const m = /^(\d{2})(\d{2})(\d{2})([NS])\/(\d{3})(\d{2})(\d{2})([EW])$/.exec(tok);
    if (!m) return null;
    const [, dd, mm, ss, h, ddd, lm, ls, eh] = m;
    if (+dd > 90 || +ddd > 180 || +mm > 59 || +ss > 59 || +lm > 59 || +ls > 59) return undefined;
    let lat = +dd + +mm / 60 + +ss / 3600;
    let lon = +ddd + +lm / 60 + +ls / 3600;
    if (h === "S") lat = -lat;
    if (eh === "W") lon = -lon;
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return undefined;
    return { lat, lon };
  }
  // Magnetic declination over CONUS, degrees east-positive. Same 2025 grid as the ERAM scope.
  const MV = {
    lats: [25, 30, 35, 40, 45, 50], lons: [-125, -115, -105, -95, -85, -75, -65],
    data: [[11, 9, 5, 1, -4, -8, -13], [12, 10, 6, 1, -5, -10, -15], [13, 11, 7, 2, -5, -11, -16],
           [14, 12, 8, 3, -6, -12, -17], [15, 14, 9, 3, -7, -14, -18], [17, 16, 11, 4, -8, -16, -20]],
  };
  function declination(lat, lon) {
    const clat = Math.max(25, Math.min(50, lat)), clon = Math.max(-125, Math.min(-65, lon));
    let i = 0, j = 0;
    for (let a = 0; a < MV.lats.length - 1; a++) if (clat >= MV.lats[a]) i = a;
    for (let b = 0; b < MV.lons.length - 1; b++) if (clon >= MV.lons[b]) j = b;
    const ti = (clat - MV.lats[i]) / 5, tj = (clon - MV.lons[j]) / 10;
    const d = MV.data;
    return d[i][j] * (1 - ti) * (1 - tj) + d[i + 1][j] * ti * (1 - tj) + d[i][j + 1] * (1 - ti) * tj + d[i + 1][j + 1] * ti * tj;
  }
  // Great-circle destination from a point, true bearing, range in nm.
  function project(p, brgTrue, nm) {
    const R = 3440.065, δ = nm / R, θ = brgTrue * Math.PI / 180;
    const φ1 = p.lat * Math.PI / 180, λ1 = p.lon * Math.PI / 180;
    const φ2 = Math.asin(Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ));
    const λ2 = λ1 + Math.atan2(Math.sin(θ) * Math.sin(δ) * Math.cos(φ1), Math.cos(δ) - Math.sin(φ1) * Math.sin(φ2));
    return { lat: φ2 * 180 / Math.PI, lon: ((λ2 * 180 / Math.PI + 540) % 360) - 180 };
  }
  const isBearing = (s) => /^\d{1,3}$/.test(s) && +s >= 1 && +s <= 360;
  const isRange = (s) => /^\d{0,3}(\.\d{1,2})?$/.test(s) && s !== "" && s !== "." && +s >= 0.01 && +s <= 125;

  // Split the trailing location off a token list: [latlon] or [fix] or [fix brg rng].
  // Returns {locTokens, rest} or null when the tail is not a location.
  function splitLocation(tokens) {
    const n = tokens.length;
    if (n >= 3 && isBearing(tokens[n - 2]) && isRange(tokens[n - 1]) && /^[A-Z][A-Z0-9]{1,4}$/.test(tokens[n - 3]))
      return { locTokens: tokens.slice(n - 3), rest: tokens.slice(0, n - 3) };
    if (n >= 1 && tokens[n - 1].includes("/")) return { locTokens: tokens.slice(n - 1), rest: tokens.slice(0, n - 1) };
    if (n >= 1 && /^[A-Z][A-Z0-9]{1,4}$/.test(tokens[n - 1])) return { locTokens: tokens.slice(n - 1), rest: tokens.slice(0, n - 1) };
    return null;
  }
  // Resolve location tokens. Promise of {lat,lon}, or null (ILL GEO LOC).
  async function resolveLoc(locTokens) {
    if (locTokens.length === 1 && locTokens[0].includes("/")) return parseLatLon(locTokens[0]) || null;
    const fixName = locTokens[0];
    const resolver = typeof resolveStarsWaypoint === "function" ? resolveStarsWaypoint : null;
    const wp = resolver ? await resolver(fixName) : null;
    if (!wp) return null;
    if (locTokens.length === 1) return { lat: wp.lat, lon: wp.lon };
    const brgMag = +locTokens[1], rng = +locTokens[2];
    return project({ lat: wp.lat, lon: wp.lon }, (brgMag + declination(wp.lat, wp.lon) + 360) % 360, rng);
  }
  function geoOf(g) {
    if (!g) return null;
    if (g.Latitude != null) return { lat: g.Latitude, lon: g.Longitude };
    if (g.lat != null) return { lat: g.lat, lon: g.lon };
    return null;
  }

  // ── Text / flag parsing ─────────────────────────────────────────────────────────────────────
  const isFlags = (s) => /^[,Δ+]+$/.test(s);
  const clean = (s) => s.replace(/\./g, " ").replace(/\s+$/, "");
  // tokens -> {lines:[l1,l2], blink, shade} or {error}
  function parseText(tokens, allowShade) {
    let blink = false, shade = false;
    const t = tokens.slice();
    if (t.length && isFlags(t[t.length - 1])) {
      const f = t.pop();
      blink = /[,Δ]/.test(f);
      shade = f.includes("+");
      if (shade && !allowShade) return { error: "FORMAT" };
    }
    if (t.length > 2) return { error: "FORMAT" };
    for (const s of t) if (s.length > MAX_TEXT) return { error: "CAPACITY" };
    return { lines: t.map(clean), blink, shade };
  }

  function nextId() {
    for (let i = 1; i <= 100; i++) if (!areas.has(i)) return i;
    return null;
  }
  function say(msg) { if (typeof window.setResponse === "function") window.setResponse(msg); }
  function changed() { save(); window.refreshSsa?.(); }

  function create(kind, fields) {
    const id = nextId();
    if (id == null) { say("CAPACITY"); return; }
    areas.set(id, Object.assign({
      id, kind, lines: [], blink: false, shade: false, textHidden: false, hidden: false, created: Date.now(),
    }, fields));
    changed();
  }

  // ── Command entry ─────────────────────────────────────────────────────────────────────────────
  // rest: the command text after the AR prefix (may hold "\n" for a note's second line).
  // opts: {clicked, enter, geo}. Returns "keep" to leave the command in the preview area.
  function command(rest, opts) {
    const enter = !!opts.enter;
    const clickGeo = geoOf(opts.geo) || (opts.clicked && opts.clicked.Location ? geoOf(opts.clicked.Location) : null);
    rest = rest.replace(/^\s+/, "");
    if (!rest) return;

    // Workstation notes.
    const nm = /^N(\S*)/.exec(rest);
    if (nm) return noteCommand(rest, nm[1], enter);

    const lines = rest.split("\n");
    const tokens = lines.join(" ").trim().split(/\s+/);
    const head = tokens[0];

    // Creation.
    if (head[0] === "G") return createText(head.slice(1), tokens.slice(1), enter, clickGeo);
    if (head[0] === "C") return createCircle(head.slice(1), tokens.slice(1), enter, clickGeo);
    if (head === "P" || head === "A") return polygonStep(head === "P" ? "poly" : "open", tokens.slice(1), enter, clickGeo);

    // ID commands.
    const im = /^(\d{1,3})(.*)$/.exec(head);
    if (im) return idCommand(+im[1], im[2], tokens.slice(1), enter, clickGeo);
    say("FORMAT");
  }

  function createText(attached, tokens, enter, clickGeo) {
    const all = attached ? [attached, ...tokens] : tokens;
    return placeNew(all, enter, clickGeo, false, (loc, txt) =>
      create("text", { at: loc, lines: txt.lines, blink: txt.blink }));
  }
  function createCircle(attached, tokens, enter, clickGeo) {
    const m = /^(\d{1,3})(.*)$/.exec(attached);
    if (!m) { say("FORMAT"); return; }
    const radius = +m[1];
    if (radius < 1 || radius > 125) { say("ILL RANGE"); return; }
    const all = m[2] ? [m[2], ...tokens] : tokens;
    return placeNew(all, enter, clickGeo, true, (loc, txt) =>
      create("circle", { at: loc, radius, lines: txt.lines, blink: txt.blink, shade: txt.shade }));
  }
  // Location by slew (every token is text) or, on Enter, from the trailing tokens.
  function placeNew(all, enter, clickGeo, allowShade, make) {
    if (!enter) {
      if (!clickGeo) return "keep";
      const txt = parseText(all, allowShade);
      if (txt.error) { say(txt.error); return; }
      make(clickGeo, txt);
      return;
    }
    const sp = splitLocation(all);
    if (!sp) { say("FORMAT"); return; }
    const txt = parseText(sp.rest, allowShade);
    if (txt.error) { say(txt.error); return; }
    resolveLoc(sp.locTokens).then(loc => {
      if (!loc) { say("ILL GEO LOC"); return; }
      make(loc, txt);
    });
  }

  // Polygons: vertices come one at a time (a slew with nothing typed after the letter, or a
  // keyboard location + Enter); the text, if any, is typed last and placed with a slew.
  function polygonStep(kind, tokens, enter, clickGeo) {
    if (!pending || pending.kind !== kind) pending = { kind, verts: [] };
    const reset = () => { window.PA && (window.PA.buffer = "AR\n" + (kind === "poly" ? "P" : "A")); };
    const addVertex = (v) => {
      if (pending.verts.length >= 10) { say("CAPACITY - MAX 10 VERTICES"); reset(); return; }
      pending.verts.push(v);
    };
    if (!enter) {
      if (!clickGeo) return "keep";
      if (!tokens.length) { addVertex(clickGeo); reset(); return "keep"; }
      const min = kind === "poly" ? 3 : 2;
      if (pending.verts.length < min) { pending = null; say(`ILL FNCT - MIN ${min} VERTICES`); return; }
      const txt = parseText(tokens, kind === "poly");
      if (txt.error) { pending = null; say(txt.error); return; }
      const verts = pending.verts;
      pending = null;
      create(kind, { at: clickGeo, verts, lines: txt.lines, blink: txt.blink, shade: txt.shade });
      return;
    }
    if (!tokens.length) { reset(); return "keep"; }
    const sp = splitLocation(tokens);
    if (!sp || sp.rest.length) { say("FORMAT"); return "keep"; }
    resolveLoc(sp.locTokens).then(loc => {
      if (!loc) { say("ILL GEO LOC"); reset(); window.refreshPreviewArea?.(); return; }
      addVertex(loc);
      window.refreshPreviewArea?.();
    });
    reset();
    return "keep";
  }

  function idCommand(id, suffix, tokens, enter, clickGeo) {
    const a = areas.get(id);
    if (!a || id < 1 || id > 200) { say("ILL GEO ID"); return; }
    // <id>*[Δ] <loc> — move.
    if (suffix[0] === "*") {
      const flag = suffix.slice(1);
      if (flag && !/^[,Δ]$/.test(flag)) { say("FORMAT"); return; }
      const doMove = (loc) => {
        const dLat = loc.lat - a.at.lat, dLon = loc.lon - a.at.lon;
        a.at = loc;
        if (a.verts) a.verts = a.verts.map(v => ({ lat: v.lat + dLat, lon: v.lon + dLon }));
        a.hidden = false;
        if (flag) a.blink = true;
        changed();
      };
      if (!enter) {
        if (!clickGeo) return "keep";
        if (tokens.length) { say("FORMAT"); return; }
        doMove(clickGeo);
        return;
      }
      const sp = splitLocation(tokens);
      if (!sp || sp.rest.length) { say("FORMAT"); return; }
      resolveLoc(sp.locTokens).then(loc => { if (!loc) say("ILL GEO LOC"); else doMove(loc); });
      return;
    }
    if (!enter) return "keep";
    if (suffix === "DEL") {
      if (tokens.length) { say("FORMAT"); return; }
      areas.delete(id); changed(); return;
    }
    if (suffix[0] === "T") {
      const all = suffix.length > 1 ? [suffix.slice(1), ...tokens] : tokens;
      // Hide / show text: nothing after T, or only Δ (§6.6.8).
      if (!all.length || (all.length === 1 && /^[,Δ]$/.test(all[0]))) {
        if (all.length) { a.textHidden = false; a.blink = true; }
        else a.textHidden = !a.textHidden;
        if (!a.textHidden) a.hidden = false;
        changed(); return;
      }
      const txt = parseText(all, false);
      if (txt.error) { say(txt.error); return; }
      a.lines = txt.lines; a.blink = txt.blink; a.textHidden = false;
      changed(); return;
    }
    if (tokens.length) { say("FORMAT"); return; }
    if (suffix === "E") { a.hidden = false; a.textHidden = false; changed(); return; }
    if (suffix === "I") { a.hidden = true; changed(); return; }
    if (suffix === "") {
      if (a.blink && !a.hidden) a.blink = false;
      else { a.hidden = !a.hidden; if (!a.hidden) a.textHidden = false; }
      changed(); return;
    }
    say("FORMAT");
  }

  function noteCommand(rest, after, enter) {
    const m = /^([1-4])(?=\s|$)/.exec(after);
    if (!m) { say("FORMAT"); return; }
    const id = "N" + m[1];
    const note = notes[id] ||= { lines: [], shown: false, loc: null };
    const body = rest.slice(2);
    if (!enter) {
      if (body.trim()) { say("FORMAT"); return; }
      const s = window.mouseScreen?.();
      if (s) note.loc = { X: s.x, Y: s.y };
      note.shown = true;
      changed(); return;
    }
    if (!body.trim()) { note.shown = !note.shown; changed(); return; }
    if (body[0] !== " " && body[0] !== "\n") { say("FORMAT"); return; }
    const text = body.slice(1);
    if (text.trim() === "*" && !text.includes("\n")) { note.lines = []; changed(); return; }
    const nl = text.indexOf("\n");
    // Enter on an empty second line: the note is one line long.
    if (nl < 0 && window.PA && window.PA.buffer === "AR\n" + id + " " + text + "\n") {
      note.lines = [text]; note.shown = true; changed(); return;
    }
    if (nl < 0) {
      // First line entered: keep it in the preview area and wait for the second (§6.15.3 step 5).
      if (text.length > MAX_TEXT) { say("CAPACITY"); return; }
      if (window.PA) window.PA.buffer = "AR\n" + id + " " + text + "\n";
      return "keep";
    }
    const l1 = text.slice(0, nl), l2 = text.slice(nl + 1);
    if (l1.length > MAX_TEXT || l2.length > MAX_TEXT) { say("CAPACITY"); return; }
    note.lines = l2.trim() ? [l1, l2] : [l1];
    note.shown = true;
    changed();
  }

  // ── Rendering ───────────────────────────────────────────────────────────────────────────────
  function blinkOn() { return Math.floor(Date.now() / 500) % 2 === 0; }
  function screenOf(p) { return window.geoToScreen ? window.geoToScreen({ Latitude: p.lat, Longitude: p.lon }) : null; }

  function draw(ctx) {
    if (!ctx || typeof window.geoToScreen !== "function") return;
    const ps = window.prefSet || (typeof prefSet !== "undefined" ? prefSet : null);
    if (!ps) return;
    const b = ps.Brightness || {};
    const mapB = (b.VideoMapB ?? b.MapB ?? 100) / 100;
    const listB = (b.Lists ?? 100) / 100;
    const gray = `rgb(${(140 * mapB) | 0},${(140 * mapB) | 0},${(140 * mapB) | 0})`;
    const shadeFill = `rgba(${(140 * mapB) | 0},${(140 * mapB) | 0},${(140 * mapB) | 0},0.25)`;
    const yellow = `rgb(${(255 * listB) | 0},${(255 * listB) | 0},0)`;   // Table B-1 "Geo. Rest. Text"
    const size = ps.CharSize?.Lists ?? 12;
    ctx.save();
    ctx.lineWidth = 1;
    ctx.font = `${size}px FixedDemiBold, ui-monospace, monospace`;
    // A polygon still being entered: the vertices so far, joined in order.
    if (pending && pending.verts.length) {
      ctx.strokeStyle = gray;
      ctx.beginPath();
      pending.verts.forEach((v, i) => { const p = screenOf(v); if (p) (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)); });
      if (pending.verts.length === 1) { const p = screenOf(pending.verts[0]); if (p) ctx.rect(p.x - 2, p.y - 2, 4, 4); }
      ctx.stroke();
    }
    for (const a of [...areas.values()].sort((x, y) => x.id - y.id)) {
      if (a.hidden) continue;
      ctx.strokeStyle = gray; ctx.fillStyle = shadeFill;
      if (a.kind === "circle") {
        const c = screenOf(a.at), e = screenOf(project(a.at, 0, a.radius));
        if (c && e) {
          const r = Math.hypot(e.x - c.x, e.y - c.y);
          ctx.beginPath(); ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
          if (a.shade) ctx.fill();
          ctx.stroke();
        }
      } else if ((a.kind === "poly" || a.kind === "open") && a.verts?.length) {
        ctx.beginPath();
        a.verts.forEach((v, i) => { const p = screenOf(v); if (p) (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)); });
        if (a.kind === "poly") { ctx.closePath(); if (a.shade) ctx.fill(); }
        ctx.stroke();
      }
      // Text: "[id]line1", line 2 aligned under line 1, the block centered on its location
      // (Figure 6-4). With the text hidden only the ID stays (§6.6.8).
      const p = screenOf(a.at);
      if (!p) continue;
      if (a.blink && !blinkOn()) continue;
      const tag = `[${a.id}]`;
      const lines = a.textHidden ? [] : a.lines.filter(l => l !== "");
      const rows = lines.length ? [tag + lines[0], ...lines.slice(1).map(l => " ".repeat(tag.length) + l)] : [tag];
      const w = Math.max(...rows.map(r => ctx.measureText(r).width));
      const lh = size * 1.25;
      ctx.fillStyle = yellow;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      rows.forEach((r, i) => ctx.fillText(r, p.x - w / 2, p.y + (i - (rows.length - 1) / 2) * lh));
    }
    ctx.restore();
  }

  // Restriction area list (Figure 6-5) and the four workstation notes (Figure 6-14), as DOM lists
  // styled like the SSA. Default spots are ours: the top right of the scope, notes under the list.
  function boxFor(id) {
    let el = document.getElementById(id);
    if (!el) {
      el = document.createElement("div");
      el.id = id;
      el.style.cssText = "position:fixed;background:transparent;font-family:FixedDemiBold, ui-monospace, monospace;" +
        "white-space:pre;line-height:1.3;padding:4px 8px;z-index:17;pointer-events:none;";
      document.body.appendChild(el);
    }
    return el;
  }
  const esc = (s) => String(s).replace(/[<>&]/g, c => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" }[c]));
  function styleList(el, ps) {
    const b = (ps.Brightness?.Lists ?? 100) / 100;
    el.style.color = `rgb(0, ${(255 * b) | 0}, 0)`;
    el.style.fontSize = (ps.CharSize?.Lists ?? 12) + "px";
  }
  function place(el, loc, fallback) {
    el.style.right = "auto";
    if (loc && typeof loc.X === "number") { el.style.left = loc.X + "px"; el.style.top = loc.Y + "px"; return; }
    el.style.left = Math.max(0, window.innerWidth - el.offsetWidth - 16) + "px";
    el.style.top = fallback + "px";
  }
  function renderLists() {
    const ps = window.prefSet || (typeof prefSet !== "undefined" ? prefSet : null);
    if (!ps) return;
    let y = 60;
    const list = boxFor("restrictlist");
    if (listShown()) {
      const rows = [...areas.values()].sort((x, y) => x.id - y.id)
        .map(a => `${String(a.id).padEnd(3)} ${(a.lines[0] || "").slice(0, MAX_TEXT)}`.trimEnd());
      list.innerHTML = ["GEO RESTRICTIONS", ...rows].map(esc).join("<br>");
      list.style.display = "";
      styleList(list, ps);
      place(list, ps.RestrictListLocation, y);
      if (!ps.RestrictListLocation) y += list.offsetHeight + 8;
    } else list.style.display = "none";
    for (const k of ["N1", "N2", "N3", "N4"]) {
      const el = boxFor("wsnote" + k);
      const n = notes[k];
      if (!n || !n.shown) { el.style.display = "none"; continue; }
      el.innerHTML = [`${k}:NOTE ${k[1]}`, ...n.lines].map(esc).join("<br>");
      el.style.display = "";
      styleList(el, ps);
      place(el, n.loc, y);
      if (!n.loc) y += el.offsetHeight + 8;
    }
  }

  function cancel() { pending = null; }
  function listShown() {
    const ps = window.prefSet || (typeof prefSet !== "undefined" ? prefSet : null);
    if (!ps) return false;
    return ps.ShowRestrictList === true || (ps.ShowRestrictList !== false && areas.size > 0);
  }

  window.StarsRestrict = {
    command, draw, renderLists, cancel, listShown,
    // for tests
    _areas: areas, _notes: notes, _pending: () => pending, _parseLatLon: parseLatLon, _splitLocation: splitLocation,
    _project: project, _declination: declination,
  };
})();
