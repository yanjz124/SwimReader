// FDIO: strip printer, strip bays and terminal. See index.html for the sources and what is approximated.
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const POLL_MS = 15000;
  const TRAY_MAX = 120;

  // ── State, kept per position in localStorage ──────────────────────────────────────────────
  let setup = null;     // { mode, apts[], pos, dep, arr, fac, sec, lead }
  let st = null;        // { printed:{key:rev}, tray:[strip], bays:{name:[strip]}, notes:{id:{blk:text}}, ink:{id:[stroke]}, amend:{key:{...}}, local:{key:plan}, seq, online, queue:[] }
  let last = [];        // the last strips the server returned
  let selected = null;  // bay strip id
  const cleared = {};   // DELETE ALL / CLEAR ALL undo, by scope ("all", "tray" or a bay name)

  function load(k, d) { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch { return d; } }
  function save(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { } }
  // Strip size: 100% is 8 in by 1 in at CSS's 96 px per inch. Shared by every position.
  let stripScale = Math.min(200, Math.max(50, +load("fdio.scale", 100) || 100));
  function applyScale() {
    document.documentElement.style.setProperty("--sw", (768 * stripScale / 100) + "px");
    const l = document.getElementById("sizeLbl"); if (l) l.textContent = stripScale + "%";
  }
  function setScale(d) { stripScale = Math.min(200, Math.max(50, stripScale + d)); save("fdio.scale", stripScale); applyScale(); }
  applyScale();
  // One panel at a time, full screen (iPad), or all of them. Touch screens start with one.
  let view = load("fdio.view", null);   // "printer", a bay name, or "crt"
  let oneMode = load("fdio.one", matchMedia("(pointer: coarse)").matches);
  const posKey = () => setup.mode === "enroute" ? `fdio.v1.${setup.fac}.${setup.sec}` : `fdio.v1.${setup.apts.join(",")}.${setup.pos}`;
  function persist() { if (setup) { inkGc(); save(posKey(), st); } }
  // Pencil ink belongs to one strip: drop it once that strip has left the tray and the bays.
  function inkGc() {
    if (!st.ink) return;
    const ids = new Set(st.tray.map((d) => d.id));
    for (const l of Object.values(st.bays)) for (const d of l) ids.add(d.id);
    for (const id of Object.keys(st.ink)) if (!ids.has(id)) delete st.ink[id];
  }
  function fresh() { return { printed: {}, tray: [], bays: {}, notes: {}, ink: {}, amend: {}, local: {}, seq: 0, online: true, queue: [] }; }

  // ── Text helpers ───────────────────────────────────────────────────────────────────────────
  const utc = (d = new Date()) => String(d.getUTCHours()).padStart(2, "0") + String(d.getUTCMinutes()).padStart(2, "0");
  // The ERAM strip printer prints slashed zeros (TI 6110.100 Fig 1-20).
  const sz = (s) => setup && setup.mode === "enroute" ? String(s ?? "").replace(/0/g, "\u00d8") : String(s ?? "");
  const up = (s) => String(s ?? "").toUpperCase();
  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

  // ── Strip drawing ──────────────────────────────────────────────────────────────────────────
  // Positions are percentages of the strip, measured off FAA JO 7110.65 Fig 2-3-2 (en route)
  // and Fig 2-3-4 (terminal).
  function put(strip, cls, text, x, y, w) {
    if (text == null || text === "") return null;
    const b = el("span", "b " + (cls || ""), text);
    b.style.left = x + "%"; b.style.top = y + "%";
    if (w) b.style.width = w + "%";
    strip.appendChild(b);
    return b;
  }
  // Rules are snapped to whole pixels: at a fractional offset (81.5% of 768 px is 625.92 px) the
  // browser spreads a 1 px line over two pixels and it reads as a thicker line.
  const SNAP = typeof CSS !== "undefined" && CSS.supports?.("left", "round(down, 10.5px, 1px)");
  const atX = (x) => SNAP ? `round(down, calc(var(--sw) * ${x / 100}), 1px)` : x + "%";
  const atY = (y) => SNAP ? `round(down, calc(var(--sw) / 8 * ${y / 100}), 1px)` : y + "%";
  function vline(strip, x, y0 = 0, y1 = 100) { const l = el("i", "ln"); Object.assign(l.style, { left: atX(x), top: y0 + "%", width: "1px", height: (y1 - y0) + "%" }); strip.appendChild(l); }
  function hline(strip, y, x0 = 0, x1 = 100) { const l = el("i", "ln"); Object.assign(l.style, { top: atY(y), left: x0 + "%", height: "1px", width: (x1 - x0) + "%" }); strip.appendChild(l); }

  // Block areas a pen note can go in, per form: [block, x, y] where the note is written.
  // En route anchors follow JO 7110.65 Fig 2-3-2; terminal cells are set below from the frame.
  const ENR_NOTE = { b13: [19, 40], b14: [19, 56], b14a: [19, 84], b17: [29, 70], b18: [38.5, 70], b20a: [60, 84], b22: [60.5, 52], b23: [65, 66], b26: [70, 84], b28: [90.5, 40], b29: [90.5, 84] };
  // Terminal: each note box is a cell of the printed frame, [x0, x1, y0, y1] in percent, so a
  // double-click lands in the box it is inside rather than the nearest anchor point.
  const T_ROWS = [0, 33.3, 66.6, 100];
  const TERM_CELL = {
    b8A: [30.1, 44.1, 33.3, 66.6], b8B: [30.1, 44.1, 66.6, 100],          // under the airports
    b9B: [63, 81.5, 0, 33.3], b9D: [63, 81.5, 33.3, 66.6], b9C: [63, 81.5, 66.6, 100], // right of the route
    b9A: [44.1, 63, 66.6, 100],
  };
  for (let i = 0; i < 9; i++) {
    const c = i % 3, r = Math.floor(i / 3);
    TERM_CELL["b" + (10 + i)] = [[81.5, 87.67, 93.83][c], [87.67, 93.83, 99.85][c], T_ROWS[r], T_ROWS[r + 1]];
  }
  const TERM_NOTE = {};
  for (const [k, [x0, , y0]] of Object.entries(TERM_CELL)) TERM_NOTE[k] = [x0 + 0.5, y0 + 6];
  // The box a double-click at (x, y) percent of a strip w x h px wants: the terminal cell it is
  // inside, else the nearest anchor measured in pixels (percent of width and of height differ 8:1).
  function noteBlockAt(term, x, y, w, h) {
    if (term) for (const [k, [x0, x1, y0, y1]] of Object.entries(TERM_CELL)) if (x >= x0 && x < x1 && y >= y0 && y < y1) return k;
    const pts = term ? Object.fromEntries(Object.entries(TERM_CELL).map(([k, [x0, x1, y0, y1]]) => [k, [(x0 + x1) / 2, (y0 + y1) / 2]])) : ENR_NOTE;
    let best = null, bd = Infinity;
    for (const [k, p] of Object.entries(pts)) {
      const dd = Math.hypot((p[0] - x) * w / 100, (p[1] - y) * h / 100);
      if (dd < bd) { bd = dd; best = k; }
    }
    return best;
  }

  function enrFrame(s) {
    hline(s, 0); hline(s, 98.9); vline(s, 0); vline(s, 99.8);
    for (const x of [18.5, 28.0, 47.7, 59.6, 69.2, 89.7]) vline(s, x);
    hline(s, 67, 28, 47.7); hline(s, 83, 28, 47.7); vline(s, 37.4, 67, 83);
  }
  // Terminal strips are laid out after vNAS vStrips (measured off its departure strip):
  // ID / type / CID, beacon / time / altitude, airports, three route lines, a 3x3 box grid.
  const T_COL = [21.7, 30.1, 44.1, 81.5, 87.67, 93.83, 99.85]; // boxes run to the right edge
  function termFrame(s) {
    for (const x of T_COL) vline(s, x);
    hline(s, 33.3, T_COL[0], T_COL[1]); hline(s, 66.6, T_COL[0], T_COL[1]);
    hline(s, 33.3, T_COL[3], T_COL[6]); hline(s, 66.6, T_COL[3], T_COL[6]);
  }
  const T_ROW = [9, 42, 75];
  // vFSP's strip font (Printer.ttf, family "Flight Strip Printer") draws 0 slashed and puts its
  // remarks circle on the euro sign. It is not in the repo; when it is missing the page falls
  // back to Consolas and draws those two itself.
  let stripFont = false;
  if (document.fonts) document.fonts.load('13px "FdioStrip"').then((f) => { if (f.length) { stripFont = true; renderTray(); renderBays(); } }).catch(() => {});
  const RMK = () => (stripFont ? "\u20ac" : "\u25cb");
  // Code 39 of the CID (start and stop *), where vStrips prints its barcode. Narrow 1px, wide 2px.
  const C39 = { 0: "nnnwwnwnn", 1: "wnnwnnnnw", 2: "nnwwnnnnw", 3: "wnwwnnnnn", 4: "nnnwwnnnw", 5: "wnnwwnnnn", 6: "nnwwwnnnn",
    7: "nnnwnnwnw", 8: "wnnwnnwnn", 9: "nnwwnnwnn", A: "wnnnnwnnw", B: "nnwnnwnnw", C: "wnwnnwnnn", D: "nnnnwwnnw", E: "wnnnwwnnn",
    F: "nnwnwwnnn", G: "nnnnnwwnw", H: "wnnnnwwnn", I: "nnwnnwwnn", J: "nnnnwwwnn", K: "wnnnnnnww", L: "nnwnnnnww", M: "wnwnnnnwn",
    N: "nnnnwnnww", O: "wnnnwnnwn", P: "nnwnwnnwn", Q: "nnnnnnwww", R: "wnnnnnwwn", S: "nnwnnnwwn", T: "nnnnwnwwn", U: "wwnnnnnnw",
    V: "nwwnnnnnw", W: "wwwnnnnnn", X: "nwnnwnnnw", Y: "wwnnwnnnn", Z: "nwwnwnnnn", "*": "nwnnwnwnn" };
  function barcode(cid) {
    const txt = "*" + up(cid).replace(/[^0-9A-Z]/g, "") + "*";
    const stops = []; let x = 0;
    for (const ch of txt) {
      const pat = C39[ch]; if (!pat) continue;
      [...pat].forEach((e, i) => {
        const w = e === "w" ? 2 : 1;
        stops.push(`${i % 2 === 0 ? "#111" : "transparent"} calc(var(--u) * ${x}) calc(var(--u) * ${x + w})`);
        x += w;
      });
      stops.push(`transparent calc(var(--u) * ${x}) calc(var(--u) * ${x + 1})`); x += 1; // inter-character gap
    }
    const b = el("i", "bc");
    b.style.width = `calc(var(--u) * ${x})`;
    b.style.background = `linear-gradient(90deg, ${stops.join(", ")})`;
    b.title = "Code 39: " + up(cid);
    return b;
  }
  // Route block: the departure airport, the route, then the destination (owner's photo of real
  // strips: "KDCA CLTCH3 FLASK OZZZI1 KATL"),
  // wrapped on words; remarks take the third line when the route leaves it free (vStrips).
  function termLines(route, remarks, width, dest) {
    const words = route.split(" ").filter(Boolean), lines = [];
    let cur = "";
    for (const w of words) {
      const join = cur ? cur + " " + w : w;
      if (join.length <= width || !cur) { cur = join; continue; }
      lines.push(cur); cur = w;
    }
    if (cur) lines.push(cur);
    if (lines.length > 3 && dest) {
      // A route longer than the block is cut on the third line and closed with "***" and the
      // destination, as on the real PHL strips ("WINDU***KAUS", "THANK***TNCM"); no remarks then.
      const body = words.slice(0, words.length - 1);
      const out = []; let c = "", i = 0;
      for (; i < body.length && out.length < 2; i++) {
        const j = c ? c + " " + body[i] : body[i];
        if (j.length <= width || !c) { c = j; continue; }
        out.push(c); c = ""; i--;
      }
      for (; i < body.length; i++) {
        const j = c ? c + " " + body[i] : body[i];
        if ((j + "***" + dest).length > width) break;
        c = j;
      }
      out.push(c + "***" + dest);
      return out.map((l) => l.slice(0, width));
    }
    if (remarks && lines.length < 3) lines.push(RMK() + remarks);
    return lines.slice(0, 3).map((l) => l.slice(0, width));
  }
  // An amended route marks the part that changed with "+" before its first word and after its
  // last (cheat sheet photo: "+MXE V474 PADRE DELRO+"), worked out against the route last printed
  // for the flight.
  function markAmended(prev, route, orig, dest) {
    const bare = (r) => {
      const t = String(r || "").split(" ").filter(Boolean);
      const same = (a, b) => a && b && (a === b || a.replace(/^K/, "") === b.replace(/^K/, ""));
      if (orig && same(t[0], orig)) t.shift();
      if (dest && same(t[t.length - 1], dest)) t.pop();
      return t;
    };
    const a = bare(prev), b = bare(route);
    if (!b.length || a.join(" ") === b.join(" ")) return null;
    let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++;
    let j = 0; while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
    if (i >= b.length - j) return null;                 // only words removed: nothing to mark
    const m = b.slice();
    m[i] = "+" + m[i]; m[b.length - 1 - j] += "+";
    return m.join(" ");
  }
  function routeWithDest(route, orig, dest) {
    let toks = route.split(" ").filter(Boolean);
    if (orig && toks[0] !== orig) toks.unshift(orig);
    const same = (a, b) => a && b && (a === b || a.replace(/^K/, "") === b.replace(/^K/, ""));
    if (dest && toks.length > 1 && same(toks[toks.length - 1], dest)) toks.pop();
    let out = toks.join(" ");
    if (dest) out += (out ? " " : "") + dest;
    return out;
  }

  function drawEnroute(d) {
    const s = el("div", "strip enr");
    enrFrame(s);
    put(s, "aid", d.acid, 1, 6);
    put(s, "", d.rev > 1 ? String(d.rev) : "", 15, 5);                       // 2 revision
    put(s, "", sz(d.type), 1, 39);                                             // 4
    put(s, "", sz([d.tas ? "T" + d.tas : "", d.gs ? "G" + d.gs : ""].filter(Boolean).join(" ")), 1, 54); // 5, 8
    put(s, "", sz(d.sector ? d.sector.padStart(2, "0") : ""), 6, 69);         // 6 sector
    put(s, "", d.sr || "", 11, 69);                                            // 9 SR originator
    put(s, "", sz(d.cid), 1, 84);                                              // 7 CID
    put(s, "", sz(String(d.no).padStart(2, "0") + "/" + d.rev), 11.5, 84);    // 10 strip/revision
    put(s, "", d.prevFix, 19.2, 6);                                            // 11
    put(s, "", sz(d.prevTime), 20.2, 22);                                      // 12
    if (d.kind === "edep") {
      put(s, "", sz(d.fix + (d.pTime ? " " + d.pTime : "")), 28.8, 85);       // 19 + proposed time
    } else {
      const t = d.fixTime || "";
      put(s, "min", sz(t.slice(2)), 36.5, 4);                                  // 15 center estimate
      put(s, "hr", sz(t.slice(0, 2)), 29.5, 20);
      put(s, "", d.fix, 28.8, 85);                                             // 19 fix
    }
    put(s, "arrow", d.arrow, 45, 3);                                           // 16
    put(s, "", sz(d.vfr ? "VFR" : d.alt), 51.5, 5);                           // 20
    put(s, "", d.nextFix, 60.2, 6);                                            // 21
    put(s, "", sz(d.nextTime), 60.6, 26);                                      // 22
    put(s, "", sz(d.reqAlt), 60.2, 84);                                        // 24
    put(s, "route", d.route, 69.8, 5, 19.4);                                   // 25
    put(s, "", d.remarks ? d.remarks.slice(0, 24) : "", 69.8, 84);            // 26
    put(s, "", sz(d.beacon), 91.5, 16);                                        // 27
    if (d.edct) put(s, "", sz("EDCT " + d.edct), 90.5, 40);                    // 28 control data
    put(s, "", d.nextCtr, 95, 84);                                             // 30 next center (Fig 2-3-2 prints ZNY there)
    return s;
  }

  function drawTerminal(d) {
    const s = el("div", "strip term");
    termFrame(s);
    const z = (v) => (stripFont ? String(v ?? "") : String(v ?? "").replace(/0/g, "\u00d8"));
    const orig = d.origIcao || d.orig || "", dest = d.destIcao || d.dest || "";
    put(s, "aid", z(d.acid), 2.8, T_ROW[0]);                                   // 1
    put(s, "rev", d.rev > 1 ? String(d.rev - 1) : "", 2.8, 30);               // 2 revision: none on the first strip, then 1, 2 (PHL photo)
    put(s, "rev", d.sr || "", 15, 30);                                         // 2A SR originator
    put(s, "", z(d.type), 2.8, T_ROW[1]);                                      // 3
    put(s, "", z(d.cid), 2.8, T_ROW[2]);                                       // 4
    if (setup.bc === true && d.cid) { const bc = barcode(d.cid); bc.style.left = "10.3%"; s.appendChild(bc); }
    put(s, "", z(d.beacon), 22.4, T_ROW[0]);                                   // 5
    const width = 32;
    let lines;
    if (d.kind === "dep") {
      put(s, "", z(d.pTime), 22.4, T_ROW[1]);                                  // 6 proposed time
      const ra = d.vfr ? "VFR" + (d.reqAlt ? "/" + d.reqAlt : "") : d.reqAlt;
      put(s, ra && ra.length > 5 ? "sm" : "", z(ra), 22.4, T_ROW[2]);          // 7 requested altitude
      put(s, "", orig, 31, T_ROW[0]);                                          // 8 departure airport (TBL 2-3-4, photo)
      lines = termLines(routeWithDest(d.amRoute || d.route || "", orig, dest), d.remarks, width, dest); // 9 route, destination, remarks
    } else if (d.kind === "ovf") {
      // Overflight, TBL 2-3-5 on the frame of Fig 2-3-6: 5 beacon, 6 coordination fix, 7 the
      // overflight coordination indicator (the facility FDIO forwarded the data to: not on our
      // feeds, left blank), 8 ETA at the fix, 9 altitude and route through the terminal area.
      put(s, "", z(d.fix), 22.4, T_ROW[1]);                                    // 6 coordination fix
      put(s, "", z(d.fixTime), 31, T_ROW[0]);                                  // 8 ETA
      const alt = d.vfr ? "VFR" + (d.alt ? "/" + d.alt : "") : d.alt || d.reqAlt;
      lines = termLines([alt, d.through].filter(Boolean).join(" "), d.remarks, width); // 9
    } else {
      put(s, "", z(d.fixTime), 22.4, T_ROW[1]);                                // 8 ETA at the coordination fix
      put(s, "", z(d.vfr ? "VFR" : d.alt), 22.4, T_ROW[2]);                    // 9 altitude
      put(s, "", [orig, dest].filter(Boolean).join(" "), 31, T_ROW[0]);        // airports, 9A destination
      put(s, "", d.fix, 31, T_ROW[1]);                                         // 7 coordination fix
      put(s, "", d.prevFix, 31, T_ROW[2]);                                     // 6 previous fix
      lines = termLines("", d.remarks, width);                                  // arrivals print no route (TBL 2-3-3)
    }
    lines.forEach((l, i) => put(s, "", z(l), 44.8, T_ROW[i]));
    return s;
  }

  function drawStrip(d) {
    let s;
    if (d.kind === "blank") {
      s = el("div", "strip blank " + (d.lines ? (setup.mode === "enroute" ? "enr" : "term") : "plain"));
      if (d.lines) (setup.mode === "enroute" ? enrFrame : termFrame)(s);
    } else if (d.kind === "test") {
      s = el("div", "strip test");
      const a = put(s, "", "MSG TYPE 1FDEP FSP TEST RIBBON SHIFT BLACK ", 2, 10);
      if (a) { a.append(el("span", "red", "RED"), " BLACK ", el("span", "red", "RED")); }
      put(s, "", "TABS" + utc() + String(new Date().getUTCSeconds()).padStart(2, "0"), 2, 32);
      put(s, "", "THE QUICK BROWN FOX JUMPS OVER THE LAZY DOG 1234567890-@*./ COURAGE", 2, 54);
      const b = put(s, "rtxt", "THE QUICK BROWN FOX JUMPS OVER THE LAZY DOG 1234567890 COURAGE ", 2, 76);
      if (b) b.append(el("span", "red", "NO." + String(d.no).padStart(2, "0")));
    } else if (d.kind === "advzy") {
      // Advisory: a normal strip with the message text typed across it in the strip font, three
      // lines to a strip and no format lines, as on a real FDIO advisory strip (owner's photo).
      s = el("div", "strip adv");
      const z = (v) => (stripFont ? v : v.replace(/0/g, "\u00d8"));
      (d.lines || advLines(d.text).slice(0, 3)).forEach((l, i) => put(s, "", z(l), 2.8, T_ROW[i]));
    } else if (d.kind === "diag") {
      s = el("div", "strip diag");
      put(s, "", "*** DIAGNOSTIC TICKET ***", 30, 8);
      put(s, "", " !\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_", 2, 36);
      put(s, "", "*** SIM PRINTER ***", 34, 68);
    } else {
      // Paper: drawn as printed. An amendment prints a new strip; it never changes this one.
      // A beacon code that arrives late is written in (d.lateBcn), not reprinted: the real FDIO
      // prints with the code already assigned, and ours is blank only because the feed is late.
      s = setup.mode === "enroute" ? drawEnroute(d) : drawTerminal(d);
    }
    // Pen notes the controller wrote on this strip.
    const notes = st.notes[d.id] || {};
    const map = s.classList.contains("enr") ? ENR_NOTE : TERM_NOTE;
    for (const [blk, txt] of Object.entries(notes)) {
      const p = map[blk]; if (!p) continue;
      const n = el("span", "n", txt); n.style.left = p[0] + "%"; n.style.top = p[1] + "%"; s.appendChild(n);
    }
    // JO 7110.65 2-3-1 defines no mark for a whole strip: strips no longer needed are removed, and
    // an "X" deletes an item without erasing it. A done or superseded strip here gets that "X",
    // drawn corner to corner in pencil (see .xo), rather than an invented pen line.
    if (d.xo) s.appendChild(el("i", "xo"));
    if (st.ink?.[d.id]?.length) drawInk(s, st.ink[d.id]);
    s.dataset.id = d.id;
    return s;
  }

  // ── Amendments (AM) are local; they reprint the strip with the next revision ───────────────
  const AM_FIELDS = { "02": "acid", AID: "acid", ACID: "acid", "03": "type", TYP: "type", "04": "beacon", BCN: "beacon", "05": "tas", SPD: "tas", "06": "fix", FIX: "fix",
    "07": "fixTime", TIM: "fixTime", "08": "alt", ALT: "alt", "09": "reqAlt", RAL: "reqAlt", "10": "route", RTE: "route", "11": "remarks", RMK: "remarks" };
  function withAmend(d) {
    const a = st.amend[d.key];
    return a ? { ...d, ...a.f, rev: (d.baseRev ?? d.rev) + a.n } : d;
  }

  // ── Bay order: by event time (proposed time, coordination fix or posted fix time) ─────────
  // SORT BY TIME (ours): a strip posted to a bay goes in at its time, earliest at the top; strips
  // with no time (blank, advisory) stay where they are. A strip dropped on another goes there.
  const FLIGHT_KINDS = ["dep", "arr", "ovf", "enr", "edep"];
  const tOf = (d) => { const t = d.eventAt ? Date.parse(d.eventAt) : NaN; return Number.isFinite(t) ? t : null; };
  function placeInBay(name, d) {
    const arr = (st.bays[name] ||= []);
    const t = tOf(d);
    if (setup.sort === false || t == null) { arr.push(d); return; }
    const i = arr.findIndex((x) => { const u = tOf(x); return u != null && u > t; });
    if (i < 0) arr.push(d); else arr.splice(i, 0, d);
  }
  // Sort every bay now: timed strips take the timed slots in time order; the rest stay put.
  function sortBays() {
    for (const l of Object.values(st.bays)) {
      const slots = [], timed = [];
      l.forEach((d, i) => { if (tOf(d) != null) { slots.push(i); timed.push(d); } });
      timed.sort((a, b) => tOf(a) - tOf(b));
      slots.forEach((i, k) => { l[i] = timed[k]; });
    }
    persist(); renderBays();
  }

  // ── Printing ───────────────────────────────────────────────────────────────────────────────
  function print(d, opts = {}) {
    const p = { ...d, id: "s" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), at: utc() };
    st.seq = (st.seq % 99) + 1; p.no = st.seq;
    if (!["blank", "test", "diag", "advzy"].includes(p.kind)) {
      if (opts.sr) p.sr = setup.mode === "enroute" ? setup.sec : setup.pos || "";
      Object.assign(p, withAmend(p));
      if (p.key && p.route != null && p.kind === "dep") {
        const r = (st.routes ||= {}), prev = r[p.key];
        if (prev && prev.rev === p.rev) p.amRoute = prev.m;
        else {
          p.amRoute = prev && p.rev > prev.rev ? markAmended(prev.r, p.route, p.orig, p.dest) : null;
          r[p.key] = { r: p.route, rev: p.rev, m: p.amRoute };
        }
      }
    }
    if (!st.online && !opts.force) { st.queue.push(p); persist(); renderStatus(); return; }
    supersede(p);
    if (setup.autoPost && FLIGHT_KINDS.includes(p.kind)) { placeInBay(bayFor(p), p); persist(); renderBays(); return; }
    st.tray.unshift(p);
    if (st.tray.length > TRAY_MAX) st.tray.length = TRAY_MAX;
    persist();
    renderTray(p.id);
  }

  // A strip that comes out with a higher revision replaces the copies already printed for that
  // flight, which are struck through (an SR reprint at the same revision leaves them alone).
  function supersede(p) {
    if (!p.key || setup?.xo === false || ["blank", "test", "diag", "advzy"].includes(p.kind) || !(p.rev > 0)) return false;
    let changed = false;
    for (const d of copiesOf(p.key)) {
      if (d === p || d.xo || d.xoOff || !(d.rev < p.rev)) continue;
      d.xo = "rev"; d.xoAt = Date.now(); changed = true;
    }
    if (changed) renderBays();
    return changed;
  }

  // Every printed copy of a flight's strip, wherever it is: tray, bays or held off line.
  function copiesOf(key) {
    const out = [...st.tray, ...st.queue];
    for (const l of Object.values(st.bays)) out.push(...l);
    return out.filter((d) => d.key === key && !["blank", "test", "diag", "advzy"].includes(d.kind));
  }

  // A strip whose flight the server no longer lists (landed, cancelled, passed out of the sector)
  // is marked done after XO_MIN. A departure strip is not: a departure simply leaving the list is
  // the normal end of it (owner's call, 2026-12-20), and the controller pulls it by hand.
  const XO_MIN = 2;
  // Only a flight the server has listed can drop off its list, so a strip SR printed for a flight
  // this position never had (another field, a sector it never enters) is not crossed out.
  function crossOut(keys, now) {
    st.seen ||= {};
    for (const k of keys) st.seen[k] = now;
    let changed = false;
    const all = [...st.tray, ...st.queue];
    for (const l of Object.values(st.bays)) all.push(...l);
    for (const d of all) {
      if (!d.key || ["blank", "test", "diag", "advzy"].includes(d.kind)) continue;
      if (d.kind === "dep") { if (d.xo === "auto") { delete d.xo; delete d.xoAt; changed = true; } continue; }
      if (keys.has(d.key)) { if (d.xo === "auto") { delete d.xo; delete d.xoAt; changed = true; } continue; }
      const seen = st.seen[d.key];
      if (setup.xo !== false && !d.xo && !d.xoOff && seen && now - seen >= XO_MIN * 60000) { d.xo = "auto"; d.xoAt = now; changed = true; }
    }
    for (const k of Object.keys(st.seen)) if (now - st.seen[k] > 24 * 3600000) delete st.seen[k];
    return changed;
  }

  // DELETE CROSSED-OUT STRIPS (ours): a strip that has carried its X for XO_DEL_MIN is removed
  // from the tray and the bays, so done strips do not pile up. 7110.65 2-3-1 has the controller
  // remove strips no longer needed; the delay leaves time to see the X and take it off.
  const XO_DEL_MIN = 5;
  function deleteCrossed(now) {
    let n = 0;
    const drop = (l) => l.filter((d) => {
      if (!d.xo) return true;
      d.xoAt ||= now;                     // crossed out before xoAt existed: start its clock now
      if (now - d.xoAt < XO_DEL_MIN * 60000) return true;
      delete st.notes[d.id]; n++; return false;
    });
    st.tray = drop(st.tray); st.queue = drop(st.queue);
    for (const b of Object.keys(st.bays)) st.bays[b] = drop(st.bays[b]);
    if (n && selected && !where(selected)) selected = null;
    return n > 0;
  }

  // DELETE DEPARTED STRIPS (ours): a departure strip is deleted DEP_DEL_MIN after its flight's
  // wheels-up time (SFDPS actual departure). A flight the server reports airborne with no
  // departure time yet is timed from when this page first heard it had gone.
  const DEP_DEL_MIN = 5;
  function deleteDeparted(departed, now) {
    st.offSeen ||= {};
    const due = new Set();
    for (const { key, off } of departed) {
      const t = off ? Date.parse(off) : (st.offSeen[key] ||= now);
      if (now - t >= DEP_DEL_MIN * 60000) due.add(key);
    }
    for (const k of Object.keys(st.offSeen)) if (now - st.offSeen[k] > 6 * 3600000) delete st.offSeen[k];
    if (!due.size) return false;
    let n = 0;
    const drop = (l) => l.filter((d) => { const x = d.kind === "dep" && d.key && due.has(d.key); if (x) { delete st.notes[d.id]; n++; } return !x; });
    st.tray = drop(st.tray); st.queue = drop(st.queue);
    for (const b of Object.keys(st.bays)) st.bays[b] = drop(st.bays[b]);
    if (n && selected && !where(selected)) selected = null;
    return n > 0;
  }

  // A cancelled flight's strips leave the tray and the bays (DELETE CANCELLED STRIPS, ours).
  function pullCancelled(keys) {
    if (!keys.size) return false;
    let n = 0;
    const drop = (l) => l.filter((d) => { const x = d.key && keys.has(d.key) && !["blank", "test", "diag", "advzy"].includes(d.kind); if (x) { delete st.notes[d.id]; n++; } return !x; });
    st.tray = drop(st.tray); st.queue = drop(st.queue);
    for (const b of Object.keys(st.bays)) st.bays[b] = drop(st.bays[b]);
    if (n && selected && !where(selected)) selected = null;
    return n > 0;
  }

  function ingest(strips, cancelled = [], departed = []) {
    last = strips;
    let redraw = false;
    if (setup.depDel !== false && deleteDeparted(departed, Date.now())) redraw = true;
    if (setup.autoDel !== false && pullCancelled(new Set(cancelled))) redraw = true;
    for (const s of strips) {
      if (!s.due) continue;
      if ((s.kind === "dep" && setup.pDep === false) || (s.kind === "arr" && setup.pArr === false) || (s.kind === "ovf" && setup.pOvf !== true)) continue;
      const rev = s.rev + (st.amend[s.key]?.n || 0);
      if (st.printed[s.key] === rev) {
        // Same revision: a code that has arrived since printing is written into the printed strip.
        if (s.beacon && !st.amend[s.key]?.f?.beacon)
          for (const d of copiesOf(s.key)) if (!d.beacon) { d.beacon = s.beacon; d.lateBcn = true; redraw = true; }
        continue;
      }
      st.printed[s.key] = rev;
      print({ ...s, baseRev: s.rev });
    }
    // Keep the printed record to strips the server still knows, plus a day of the rest.
    const keys = new Set(strips.map((s) => s.key));
    for (const k of Object.keys(st.printed)) if (!keys.has(k) && !k.startsWith("adv:") && Object.keys(st.printed).length > 3000) delete st.printed[k];
    if (st.routes) for (const k of Object.keys(st.routes)) if (!keys.has(k) && Object.keys(st.routes).length > 1500) delete st.routes[k];
    if (crossOut(keys, Date.now())) redraw = true;
    if (setup.xoDel !== false && deleteCrossed(Date.now())) redraw = true;
    if (redraw) { renderTray(); renderBays(); }
    persist();
    renderStatus();
  }

  async function poll() {
    if (!setup) return;
    let url;
    if (setup.mode === "enroute") url = `/api/fdio/enroute?fac=${encodeURIComponent(setup.fac)}&sec=${encodeURIComponent(setup.sec)}&lead=${setup.lead}`;
    else url = `/api/fdio/terminal?apts=${encodeURIComponent(setup.apts.join(","))}&dep=${setup.dep}&arr=${setup.arr}`
      + (setup.pOvf === true ? `&ovf=1&ovfNm=${setup.ovfNm || 30}&ovfTop=${setup.ovfTop || 170}` : "");
    try {
      const r = await fetch(url, { cache: "no-store" });
      if (!r.ok) throw new Error(r.status);
      const j = await r.json();
      ingest(j.strips || [], j.cancelled || [], j.departed || []);
    } catch {
      $("pending").textContent = "NO DATA";
    }
  }

  // ── ATCSCC advisories (TFMS) print as tickets when they concern this position ─────────────
  const ADV_FRESH_MIN = 15;
  const lidOf = (a) => String(a || "").toUpperCase().replace(/^K(?=[A-Z0-9]{3}$)/, "");
  function advRelevant(a) {
    const words = new Set(String(a.text || "").toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean));
    if (setup.mode === "enroute") {
      return a.center === setup.fac || lidOf(a.element) === setup.fac || words.has(setup.fac);
    }
    return setup.apts.some((x) => { const l = lidOf(x); return lidOf(a.element) === l || words.has(l) || words.has("K" + l); });
  }
  // An advisory's text as strip lines, as a general information message prints (owner's photos):
  // "GI E2 " before the text, every later line indented one space, its own line breaks kept, long
  // lines wrapped at word boundaries to ADV_COLS (the photos wrap between 62 and 69 characters),
  // blank lines dropped. The printer types every character upper case.
  const ADV_COLS = 64, ADV_HEAD = "GI E2 ";
  function advLines(text) {
    const out = [];
    let first = true;
    for (const raw of String(text || "").toUpperCase().replace(/\r/g, "").split("\n")) {
      let line = raw.replace(/\s+$/, "").replace(/^\s+/, "");
      if (!line) continue;
      for (;;) {
        const lead = first ? ADV_HEAD : " ", room = ADV_COLS - lead.length;
        first = false;
        if (line.length <= room) { out.push(lead + line); break; }
        let cut = line.lastIndexOf(" ", room);
        if (cut <= 0) cut = room;
        out.push(lead + line.slice(0, cut).replace(/\s+$/, ""));
        line = line.slice(cut).replace(/^\s+/, "");
        if (!line) break;
      }
    }
    return out;
  }
  // The same text seen again under another key (a TFMS refresh, or the issued and composed copies
  // of one advisory) prints once.
  function advTextKey(text) {
    const t = String(text || "").toUpperCase().replace(/\s+/g, " ").trim();
    let h = 5381;
    for (let i = 0; i < t.length; i++) h = ((h * 33) ^ t.charCodeAt(i)) >>> 0;
    return "advt:" + h.toString(36) + ":" + t.length;
  }
  async function pollAdvisories() {
    if (!setup || setup.adv === false) return;
    try {
      const r = await fetch("/api/tfms/advisories?hours=6", { cache: "no-store" });
      if (!r.ok) return;
      const j = await r.json();
      const now = Date.now(), first = !st.advInit;
      const list = (j.advisories || []).slice().sort((a, b) => Date.parse(a.issued) - Date.parse(b.issued));
      for (const a of list) {
        const k = "adv:" + a.key;
        if (st.printed[k]) continue;
        st.printed[k] = 1;
        const text = a.text || a.title || "";
        const tk = advTextKey(text);
        if (!text.trim() || st.printed[tk] || !advRelevant(a)) continue;
        st.printed[tk] = 1;
        // At sign-on only what was issued in the last few minutes prints; older ones are marked seen.
        if (first && now - Date.parse(a.issued) > ADV_FRESH_MIN * 60000) continue;
        // A message longer than one strip continues on the next ones, printed in order.
        const lines = advLines(text);
        const n = Math.ceil(lines.length / 3);
        for (let i = 0; i < n; i++) print({ kind: "advzy", key: k, lines: lines.slice(i * 3, i * 3 + 3), part: i + 1, of: n, asIssued: a.asIssued });
      }
      st.advInit = true; persist();
    } catch { /* advisories are optional; strips keep printing */ }
  }

  // ── Rendering: tray, bays, status ──────────────────────────────────────────────────────────
  function renderStatus() {
    const pend = last.filter((s) => !s.due).length;
    const q = st.queue.length;
    $("pending").textContent = `${pend} STRIPS PENDING` + (q ? ` · ${q} HELD OFF LINE` : "");
    const ps = $("pstat");
    ps.textContent = st.online ? "ONLINE" : "OFFLINE";
    ps.classList.toggle("on", st.online);
  }

  function renderTray(freshId) {
    const t = $("tray"), top = t.scrollTop;
    t.replaceChildren(...st.tray.map((d) => {
      const s = drawStrip(d);
      if (d.id === freshId) s.classList.add("fresh");
      s.title = ["blank", "test", "diag", "advzy"].includes(d.kind) ? "Click to post. Alt+click to discard, right-click for the strip menu" : `Printed ${d.at}Z. Click to post in the bay, or drag it to a bay or the trash.`;
      return s;
    }));
    t.scrollTop = top;
    renderTabs();
    renderHandle(freshId);
  }
  // Stow the printer to the left edge (ours): the handle shows how many strips wait in the tray.
  let stowed = load("fdio.stow", false);
  function renderHandle(freshId) {
    const h = $("pHandle"); if (!h || !st) return;
    $("pHandleN").textContent = stowed && st.tray.length ? String(st.tray.length) : "";
    if (stowed && freshId) { h.classList.remove("fresh"); void h.offsetWidth; h.classList.add("fresh"); }
  }
  function setStow(on) {
    stowed = on; save("fdio.stow", on);
    document.body.classList.toggle("stowed", on);
    $("pHandle").title = on ? "Pull out the strip printer. Click or drag the handle to the right." : "Stow the strip printer to the left edge. Click or drag the handle to the left.";
    renderHandle();
  }
  {
    // Click toggles; a drag of 30 px or more stows (to the left) or pulls out (to the right).
    const h = $("pHandle"); let x0 = null, dragged = false;
    h.addEventListener("pointerdown", (e) => { x0 = e.clientX; dragged = false; h.setPointerCapture(e.pointerId); });
    h.addEventListener("pointermove", (e) => {
      if (x0 == null || dragged) return;
      const dx = e.clientX - x0;
      if (dx <= -30 && !stowed) { setStow(true); dragged = true; } else if (dx >= 30 && stowed) { setStow(false); dragged = true; }
    });
    h.addEventListener("pointerup", () => { if (x0 != null && !dragged) setStow(!stowed); x0 = null; });
    h.addEventListener("pointercancel", () => { x0 = null; });
    document.body.classList.toggle("stowed", stowed);
  }

  function bayNames() {
    if (setup.mode === "enroute") return [`SECTOR ${setup.sec.padStart(2, "0")}`, "PENDING"];
    return setup.pOvf === true ? ["DEPARTURES", "ARRIVALS", "OVERFLIGHTS"] : ["DEPARTURES", "ARRIVALS"];
  }
  function bayFor(d) {
    const n = bayNames();
    if (setup.mode === "enroute") return n[0];
    if (d.kind === "ovf") return n[2] || n[1];
    return d.kind === "arr" ? n[1] : n[0];
  }

  // Rebuilding a bay replaces its scrolling list, so each list's scroll position (and the row's)
  // is carried over; moving or deleting a strip must not jump the bay back to the top.
  function renderBays() {
    const row = $("bays");
    const keep = {}, left = row.scrollLeft, winY = window.scrollY;
    row.querySelectorAll(".bl").forEach((l) => { keep[l.dataset.bay] = l.scrollTop; });
    row.replaceChildren(...bayNames().map((name) => {
      const bay = el("div", "bay");
      const bh = el("div", "bh");
      const bdel = el("button", "bdel", cleared[name] ? "UNDO DELETE" : "DELETE ALL");
      bdel.type = "button";
      bdel.title = cleared[name] ? `Put back the strips just deleted from ${name}` : `Delete every strip in ${name}. Press again to undo.`;
      bdel.addEventListener("click", (e) => { e.stopPropagation(); clearScope(name); });
      bh.append(el("span", "bn", name), bdel);
      bay.append(bh);
      const list = el("div", "bl");
      const items = st.bays[name] || [];
      if (!items.length) list.append(el("div", "empty", "EMPTY"));
      for (const d of items) {
        const h = el("div", "holder" + (d.id === selected ? " sel" : ""));
        h.dataset.id = d.id; h.dataset.bay = name;
        h.append(drawStrip(d));
        list.append(h);
      }
      list.dataset.bay = name;
      bay.dataset.bay = name;
      if (oneMode && view === name) bay.classList.add("on");
      bay.append(list);
      return bay;
    }));
    row.scrollLeft = left;
    row.querySelectorAll(".bl").forEach((l) => { if (keep[l.dataset.bay]) l.scrollTop = keep[l.dataset.bay]; });
    if (window.scrollY !== winY) window.scrollTo(window.scrollX, winY);
    renderTabs();
  }

  function findBay(id) {
    for (const [name, list] of Object.entries(st.bays)) {
      const i = list.findIndex((d) => d.id === id);
      if (i >= 0) return { name, list, i };
    }
    return null;
  }

  // ── Strip handling (ours, owner's choices 2026-12-21; ledger D24-D26) ────────────────────────
  // Mouse: click a tray strip to post it; click a bay strip to highlight it; Alt+click deletes a
  // strip; right-click opens the strip menu; drag moves a strip (onto a bay, a bay tab or the
  // trash); double-click writes a pen note. Touch: tap as a click; press and hold, then drag to
  // move; press and hold and let go for the strip menu. One pointer path serves both, since
  // HTML5 drag and drop does not work by touch.
  const bays = $("bays");
  const trayEl = $("tray");

  // ── Apple Pencil ink (owner, 2026-12-24) ───────────────────────────────────────────────────
  // The Pencil writes on a strip as a controller writes on paper; a finger still drags strips
  // and holds for the menu, so the two never fight, and a resting palm (a touch) does nothing
  // while the Pencil is down. Write only: a mistake is fixed by printing a new strip, as on paper
  // (owner). Strokes are kept per strip in a 800 x 100 box, so they scale with the strip size.
  const SVGNS = "http://www.w3.org/2000/svg";
  const inkPath = (k) => k.p.map((q, i) => (i ? "L" : "M") + q[0] + " " + q[1]).join("") + (k.p.length === 1 ? "l0.01 0" : "");
  function inkLayer(s) {
    let g = s.querySelector("svg.ink");
    if (!g) {
      g = document.createElementNS(SVGNS, "svg"); g.setAttribute("class", "ink");
      g.setAttribute("viewBox", "0 0 800 100"); g.setAttribute("preserveAspectRatio", "none");
      s.appendChild(g);
    }
    return g;
  }
  function inkStroke(g, k) {
    const e = document.createElementNS(SVGNS, "path");
    e.setAttribute("d", inkPath(k)); e.setAttribute("stroke-width", k.w);
    g.appendChild(e); return e;
  }
  function drawInk(s, list) { const g = inkLayer(s); for (const k of list) inkStroke(g, k); }
  let pen = null;          // the stroke being written: { id, k, e, s }
  let penUntil = 0;        // touches are a resting palm until this time
  const r1 = (v) => Math.round(v * 10) / 10;
  function penPoint(e) {
    let s = pen.s;
    if (!s.isConnected) {   // the bay re-rendered under the Pencil: carry on on the new copy
      s = document.querySelector(`.strip[data-id="${CSS.escape(pen.id)}"]`); if (!s) return;
      pen.s = s; pen.e = inkStroke(inkLayer(s), pen.k);
    }
    const b = s.getBoundingClientRect();
    const co = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    for (const c of co.length ? co : [e]) {
      pen.k.p.push([r1((c.clientX - b.left) / b.width * 800), r1((c.clientY - b.top) / b.height * 100)]);
      if (c.pressure > 0) { pen.pr += c.pressure; pen.n++; }
    }
    pen.e.setAttribute("d", inkPath(pen.k));
  }
  function penDown(e) {
    if (e.pointerType !== "pen") {
      // Palm rejection: a touch that lands while the Pencil writes is ignored.
      if (e.pointerType === "touch" && (pen || Date.now() < penUntil) && e.target.closest(".strip")) { e.stopImmediatePropagation(); e.preventDefault(); }
      return;
    }
    const s = e.target.closest(".strip"); if (!s || !s.dataset.id) return;
    e.stopImmediatePropagation(); e.preventDefault();
    closeMenu();
    const k = { w: 1.6, p: [] };
    pen = { id: s.dataset.id, k, s, e: inkStroke(inkLayer(s), k), pr: 0, n: 0, pointerId: e.pointerId };
    try { s.setPointerCapture(e.pointerId); } catch { /* gone */ }
    penPoint(e);
  }
  function penMove(e) { if (pen && e.pointerId === pen.pointerId) { e.preventDefault(); e.stopImmediatePropagation(); penPoint(e); } }
  function penUp(e) {
    if (!pen || e.pointerId !== pen.pointerId) return;
    e.stopImmediatePropagation();
    const p = pen; pen = null; penUntil = Date.now() + 600;
    // Pressure sets the line: a light touch writes thin, a firm one about twice as wide.
    if (p.n) { p.k.w = r1(1 + 1.6 * Math.min(1, p.pr / p.n)); p.e.setAttribute("stroke-width", p.k.w); }
    if (!where(p.id)) return;
    ((st.ink ||= {})[p.id] ||= []).push(p.k);
    persist();
  }
  for (const root of [trayEl, bays]) {
    root.addEventListener("pointerdown", penDown, true);
    // iPad Safari pans the page under a Pencil unless its touch is cancelled; a finger still scrolls.
    root.addEventListener("touchstart", (e) => {
      if ([...e.changedTouches].some((t) => t.touchType === "stylus") && e.target.closest(".strip")) e.preventDefault();
    }, { passive: false });
    root.addEventListener("click", (e) => { if (Date.now() < penUntil && e.target.closest(".strip")) { e.stopImmediatePropagation(); e.preventDefault(); } }, true);
  }
  addEventListener("pointermove", penMove, { capture: true, passive: false });
  addEventListener("pointerup", penUp, true);
  addEventListener("pointercancel", penUp, true);
  const where = (id) => {
    const t = st.tray.findIndex((d) => d.id === id);
    if (t >= 0) return { tray: true, list: st.tray, i: t, d: st.tray[t] };
    const b = findBay(id); return b ? { name: b.name, list: b.list, i: b.i, d: b.list[b.i] } : null;
  };
  function pull(id) {
    const w = where(id); if (!w) return;
    w.list.splice(w.i, 1); delete st.notes[id];
    if (selected === id) selected = null;
    persist(); w.tray ? renderTray() : renderBays();
  }
  function post(id) {
    const i = st.tray.findIndex((d) => d.id === id); if (i < 0) return;
    const [d] = st.tray.splice(i, 1);
    placeInBay(bayFor(d), d);
    persist(); renderTray(); renderBays();
  }
  // Put a strip in bay `to`, before strip `beforeId` (or at the end).
  function moveTo(id, to, beforeId) {
    const w = where(id); if (!w || !to) return;
    if (beforeId === id) return;
    const [d] = w.list.splice(w.i, 1);
    const arr = (st.bays[to] ||= []);
    const at = beforeId ? arr.findIndex((x) => x.id === beforeId) : -1;
    if (at >= 0) arr.splice(at, 0, d); else placeInBay(to, d);
    persist(); if (w.tray) renderTray(); renderBays();
  }

  function openNote(s, cx, cy) {
    const r = s.getBoundingClientRect();
    const x = (cx - r.left) / r.width * 100, y = (cy - r.top) / r.height * 100;
    const best = noteBlockAt(!s.classList.contains("enr"), x, y, r.width, r.height);
    if (!best) return;
    const box = $("note"), inp = $("noteIn");
    box.hidden = false;
    box.style.left = Math.min(cx, innerWidth - 170) + "px"; box.style.top = Math.min(cy, innerHeight - 40) + "px";
    inp.value = st.notes[s.dataset.id]?.[best] || "";
    inp.focus();
    const done = (keep) => {
      box.hidden = true; inp.onkeydown = null; inp.onblur = null;
      if (!keep) return;
      const v = inp.value.trim().toUpperCase();
      const n = (st.notes[s.dataset.id] ||= {});
      if (v) n[best] = v; else delete n[best];
      persist(); renderBays();
    };
    inp.onkeydown = (k) => { if (k.key === "Enter") done(true); else if (k.key === "Escape") done(false); };
    inp.onblur = () => done(true);
  }

  // The strip menu (right-click, or press and hold by touch).
  const menu = $("smenu");
  function closeMenu() { menu.hidden = true; menu.replaceChildren(); }
  function openMenu(s, cx, cy) {
    const id = s.dataset.id, w = where(id); if (!w) return;
    const items = [];
    if (w.tray) {
      for (const b of bayNames()) items.push([`POST TO ${b}`, () => moveTo(id, b)]);
    } else {
      for (const b of bayNames()) if (b !== w.name) items.push([`MOVE TO ${b}`, () => moveTo(id, b)]);
      items.push(["MOVE TO TOP", () => moveTo(id, w.name, w.list[0]?.id)]);
      items.push(["WRITE IN THIS BOX", () => openNote(s, cx, cy)]);
      if (st.notes[id] && Object.keys(st.notes[id]).length) items.push(["ERASE NOTES", () => { delete st.notes[id]; persist(); renderBays(); }]);
    }
    items.push([w.d.xo ? "REMOVE X" : "CROSS OUT", () => {
      // A hand-removed X stays off: the automatic cross-outs skip that strip from then on.
      if (w.d.xo) { delete w.d.xo; delete w.d.xoAt; w.d.xoOff = true; } else { w.d.xo = "hand"; w.d.xoAt = Date.now(); delete w.d.xoOff; }
      persist(); w.tray ? renderTray() : renderBays();
    }]);
    items.push(["DELETE", () => pull(id), "del"]);
    menu.replaceChildren(el("div", "mh", w.d.acid || w.d.aid || up(w.d.kind)), ...items.map(([t, fn, c]) => {
      const b = el("button", c || "", t); b.type = "button";
      b.addEventListener("click", () => { closeMenu(); fn(); });
      return b;
    }));
    menu.hidden = false;
    const r = menu.getBoundingClientRect();
    menu.style.left = Math.max(4, Math.min(cx, innerWidth - r.width - 4)) + "px";
    menu.style.top = Math.max(4, Math.min(cy, innerHeight - r.height - 4)) + "px";
  }
  document.addEventListener("pointerdown", (e) => { if (!menu.hidden && !menu.contains(e.target)) closeMenu(); }, true);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !menu.hidden) closeMenu(); });
  addEventListener("resize", closeMenu);
  // Not on "scroll": every re-render restores the lists' scroll positions, which fires it.
  addEventListener("wheel", closeMenu, { passive: true });

  // Where a dragged strip would land, from the point under the finger or cursor.
  function dropAt(cx, cy) {
    // The trash catches a strip let go anywhere within TRASH_REACH px of it, so it does not take
    // a pixel-exact aim (owner, 2026-12-21: the small bin was hard to hit).
    if (trashDist(cx, cy) <= TRASH_REACH) return { trash: true, el: $("trash") };
    const t = document.elementFromPoint(cx, cy); if (!t) return null;
    if (t.closest("#trash")) return { trash: true, el: $("trash") };
    const tab = t.closest(".vtab[data-bay]"); if (tab) return { bay: tab.dataset.bay, el: tab };
    const h = t.closest(".holder"); if (h) return { bay: h.dataset.bay, before: h.dataset.id, el: h };
    const l = t.closest(".bl"); if (l) return { bay: l.dataset.bay, el: l };
    return null;
  }

  const TRASH_REACH = 48, TRASH_GROW = 220;
  function trashDist(cx, cy) {
    const r = $("trash").getBoundingClientRect();
    const dx = Math.max(r.left - cx, 0, cx - r.right), dy = Math.max(r.top - cy, 0, cy - r.bottom);
    return Math.hypot(dx, dy);
  }
  let drag = null;     // { id, s, sx, sy, mode: "wait"|"drag", timer, ghost, over, pointerId, touch }
  const HOLD_MS = 450, SLOP = 8;
  function startDrag(cx, cy) {
    drag.mode = "drag";
    const g = drag.s.cloneNode(true);
    g.classList.add("ghost"); g.classList.remove("fresh");
    const r = drag.s.getBoundingClientRect();
    drag.dx = cx - r.left; drag.dy = cy - r.top;
    document.body.append(g); drag.ghost = g;
    drag.s.classList.add("lifted");
    document.body.classList.add("dragging");
    moveGhost(cx, cy);
  }
  function moveGhost(cx, cy) {
    drag.ghost.style.left = (cx - drag.dx) + "px"; drag.ghost.style.top = (cy - drag.dy) + "px";
    // The bin grows as the strip comes toward it.
    $("trash").style.setProperty("--near", Math.max(0, 1 - trashDist(cx, cy) / TRASH_GROW).toFixed(2));
    const at = dropAt(cx, cy);
    if (drag.over && drag.over !== at?.el) drag.over.classList.remove("over");
    drag.over = at?.el || null; if (drag.over) drag.over.classList.add("over");
    // Hovering a bay tab opens that bay, so the strip can be placed among its strips.
    if (at && !at.trash && at.el.classList.contains("vtab") && !drag.tabTimer) {
      const b = at.bay; drag.tabTimer = setTimeout(() => { if (drag) { drag.tabTimer = null; showView(b); } }, 500);
    } else if ((!at || !at.el.classList.contains("vtab")) && drag.tabTimer) { clearTimeout(drag.tabTimer); drag.tabTimer = null; }
  }
  function endDrag(cx, cy, cancel) {
    const d = drag; drag = null;
    clearTimeout(d.timer); clearTimeout(d.tabTimer);
    if (d.mode !== "drag") return false;
    d.ghost.remove(); d.s.classList.remove("lifted");
    document.body.classList.remove("dragging");
    $("trash").style.removeProperty("--near");
    if (d.over) d.over.classList.remove("over");
    if (cancel) return true;
    const at = dropAt(cx, cy);
    if (at?.trash) pull(d.id);
    else if (at?.bay) moveTo(d.id, at.bay, at.before);
    return true;
  }
  let swallowClick = false;
  function onDown(e) {
    if (drag || e.button !== 0 || e.altKey) return;
    const s = e.target.closest(".strip"); if (!s || !s.dataset.id) return;
    const touch = e.pointerType !== "mouse";
    drag = { id: s.dataset.id, s, sx: e.clientX, sy: e.clientY, mode: "wait", touch, pointerId: e.pointerId };
    if (touch) drag.timer = setTimeout(() => {
      if (!drag || drag.mode !== "wait") return;
      drag.mode = "held"; s.classList.add("held");
      if (navigator.vibrate) navigator.vibrate(15);
    }, HOLD_MS);
  }
  function onMove(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    const far = Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > SLOP;
    if (drag.mode === "wait") {
      if (!far) return;
      if (drag.touch) { clearTimeout(drag.timer); drag = null; return; }  // a scroll, not a drag
      startDrag(e.clientX, e.clientY);
    } else if (drag.mode === "held") {
      if (!far) return;
      drag.s.classList.remove("held"); startDrag(e.clientX, e.clientY);
    }
    if (drag.mode === "drag") { e.preventDefault(); moveGhost(e.clientX, e.clientY); }
  }
  function onUp(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    const d = drag;
    if (d.mode === "held") {
      drag = null; d.s.classList.remove("held");
      swallowClick = true; setTimeout(() => { swallowClick = false; }, 400);
      openMenu(d.s, e.clientX, e.clientY);
      return;
    }
    if (endDrag(e.clientX, e.clientY, e.type === "pointercancel")) { swallowClick = true; setTimeout(() => { swallowClick = false; }, 0); }
  }
  for (const root of [trayEl, bays]) {
    root.addEventListener("pointerdown", onDown);
    root.addEventListener("dragstart", (e) => e.preventDefault());
  }
  addEventListener("pointermove", onMove, { passive: false });
  addEventListener("pointerup", onUp);
  addEventListener("pointercancel", onUp);
  // iOS starts a scroll on its own unless the touchmove is cancelled once a strip is held.
  addEventListener("touchmove", (e) => { if (drag && drag.mode !== "wait") e.preventDefault(); }, { passive: false });

  function onClick(e, inTray) {
    if (swallowClick) { e.preventDefault(); return; }
    const s = e.target.closest(".strip"); if (!s || !s.dataset.id) return;
    if (e.altKey) { e.preventDefault(); pull(s.dataset.id); return; }
    if (inTray) { post(s.dataset.id); return; }
    selected = selected === s.dataset.id ? null : s.dataset.id;
    for (const x of bays.querySelectorAll(".holder")) x.classList.toggle("sel", x.dataset.id === selected);
  }
  trayEl.addEventListener("click", (e) => onClick(e, true));
  bays.addEventListener("click", (e) => onClick(e, false));
  for (const root of [trayEl, bays]) root.addEventListener("contextmenu", (e) => {
    const s = e.target.closest(".strip"); if (!s || !s.dataset.id) return;
    e.preventDefault();
    if (drag && drag.touch) return;  // press and hold opens the menu on release
    openMenu(s, e.clientX, e.clientY);
  });
  bays.addEventListener("dblclick", (e) => {
    const s = e.target.closest(".strip"); if (!s) return;
    openNote(s, e.clientX, e.clientY);
  });
  $("trash").addEventListener("click", () => {
    const t = $("trash"); t.classList.add("hint"); setTimeout(() => t.classList.remove("hint"), 1200);
  });

  // ── View: every panel at once, or one at a time full screen (iPad) ─────────────────────────
  function showView(v) {
    view = v; save("fdio.view", v);
    const desk = document.querySelector(".desk");
    desk.dataset.view = v === "printer" || v === "crt" ? v : "bay";
    for (const b of bays.querySelectorAll(".bay")) b.classList.toggle("on", b.dataset.bay === v);
    for (const t of document.querySelectorAll(".vtab")) t.classList.toggle("on", t.dataset.v === v);
    closeMenu();
  }
  function setOne(on) {
    oneMode = on; save("fdio.one", on);
    document.body.classList.toggle("one", on);
    $("btnView").textContent = on ? "ALL PANELS" : "ONE BAY";
    renderTabs();
    if (on) showView(view && (view === "printer" || view === "crt" || bayNames().includes(view)) ? view : bayNames()[0]);
  }
  function renderTabs() {
    const tabs = $("vtabs"); if (!setup || !st) return;
    const n = (name) => (st.bays[name] || []).length;
    const mk = (v, label, count, bay) => {
      const t = el("button", "vtab" + (v === view ? " on" : ""));
      t.type = "button"; t.dataset.v = v; if (bay) t.dataset.bay = v;
      t.append(label); if (count != null) t.append(el("span", "cnt", String(count)));
      t.addEventListener("click", () => showView(v));
      return t;
    };
    tabs.replaceChildren(mk("printer", "PRINTER", st.tray.length), ...bayNames().map((b) => mk(b, b, n(b), true)), mk("crt", "TERMINAL"));
  }
  $("btnView").addEventListener("click", () => setOne(!oneMode));

  // ── Printer buttons ────────────────────────────────────────────────────────────────────────
  $("btnOnline").addEventListener("click", () => {
    st.online = !st.online;
    if (st.online) { const q = st.queue.splice(0); for (const d of q) { supersede(d); st.tray.unshift(d); } renderTray(); }
    persist(); renderStatus();
  });
  // CLEAR ALL empties the tray and the bays (ours; a real position pulls strips by hand). The
  // printed record stays, so nothing reprints. One UNDO puts back what was cleared. The printer
  // and each bay also have their own DELETE ALL (scope "tray" or the bay's name), each with its
  // own UNDO, so clearing the departures leaves the arrivals and the printer alone.
  const takeNotes = (list) => { const n = {}; for (const d of list) if (st.notes[d.id]) { n[d.id] = st.notes[d.id]; delete st.notes[d.id]; } return n; };
  function clearScope(scope) {
    const c = cleared[scope];
    if (c) {
      if (c.tray) st.tray = [...c.tray, ...st.tray];
      for (const [b, l] of Object.entries(c.bays || {})) st.bays[b] = [...l, ...(st.bays[b] || [])];
      Object.assign(st.notes, c.notes);
      delete cleared[scope];
    } else if (scope === "all") {
      if (!st.tray.length && !Object.values(st.bays).some((l) => l.length)) return;
      cleared.all = { tray: st.tray, bays: st.bays, notes: st.notes };
      st.tray = []; st.bays = {}; st.notes = {}; selected = null;
    } else if (scope === "tray") {
      if (!st.tray.length) return;
      cleared.tray = { tray: st.tray, notes: takeNotes(st.tray) };
      st.tray = [];
    } else {
      const l = st.bays[scope] || [];
      if (!l.length) return;
      if (l.some((d) => d.id === selected)) selected = null;
      cleared[scope] = { bays: { [scope]: l }, notes: takeNotes(l) };
      st.bays[scope] = [];
    }
    persist(); renderTray(); renderBays(); clearLabels();
  }
  function clearLabels() {
    $("btnClear").textContent = cleared.all ? "UNDO CLEAR" : "CLEAR ALL";
    $("btnTrayDel").textContent = cleared.tray ? "UNDO DELETE" : "DELETE ALL";
  }
  $("btnClear").addEventListener("click", () => clearScope("all"));
  $("btnTrayDel").addEventListener("click", () => clearScope("tray"));
  $("btnSort").addEventListener("click", sortBays);
  $("btnBlank").addEventListener("click", () => print({ kind: "blank", lines: st.online }, { force: true }));
  $("btnDiag").addEventListener("click", () => print({ kind: "diag" }, { force: true }));
  $("btnSmaller").addEventListener("click", () => setScale(-10));
  $("btnLarger").addEventListener("click", () => setScale(10));
  applyScale();

  // ── Terminal ───────────────────────────────────────────────────────────────────────────────
  function out(text, cls) {
    const o = $("crtOut");
    const line = el("div", cls || "", text);
    o.append(line);
    while (o.childElementCount > 200) o.firstChild.remove();
    o.scrollTop = o.scrollHeight;
  }

  // Strips this position holds, newest first: tray, bays, then the server's list.
  function known(flid) {
    const id = up(flid);
    const hit = (d) => d.acid === id || d.cid === id || d.beacon === id;
    for (const d of st.tray) if (hit(d)) return d;
    for (const l of Object.values(st.bays)) for (const d of l) if (hit(d)) return d;
    for (const d of last) if (hit(d)) return d;
    for (const d of Object.values(st.local)) if (hit(d)) return d;
    return null;
  }

  async function srFetch(flid) {
    const q = setup.mode === "enroute" ? `fac=${encodeURIComponent(setup.fac)}&sec=${encodeURIComponent(setup.sec)}` : `apts=${encodeURIComponent(setup.apts.join(","))}`;
    const r = await fetch(`/api/fdio/flight?flid=${encodeURIComponent(flid)}&${q}`, { cache: "no-store" });
    if (!r.ok) return null;
    const j = await r.json();
    return j.found ? j.strip : null;
  }

  const CMDS = {
    async SR(args) {
      if (args.length < 1) return rej("FORMAT");
      const flid = args[0];
      let d = known(flid);
      if (!d || !d.key) d = await srFetch(flid);
      if (!d) return rej("FLID NOT STORED");
      print({ ...d, baseRev: d.baseRev ?? d.rev }, { sr: true, force: false });
      ok(`${d.acid} ${d.cid || ""}`.trim());
    },
    FP(args) {
      // FP AID TYP [BCN] SPD FIX TIM RAL RTE... [RMK text]
      if (args.length < 7) return rej("FORMAT");
      const a = args.slice();
      const acid = a.shift(), type = a.shift();
      const beacon = /^[0-7]{4}$/.test(a[0]) && a.length >= 6 ? a.shift() : String(1001 + Math.floor(Math.random() * 300)).replace(/[89]/g, "7");
      const tas = a.shift(), fix = a.shift(), tim = a.shift(), ral = a.shift();
      if (!/^\d{1,4}$/.test(tas) || !/^P?\d{4}$/.test(tim) || !/^(\d{2,3}|VFR(\/\d{2,3})?)$/.test(ral)) return rej("FORMAT");
      const ri = a.indexOf("RMK");
      const route = (ri >= 0 ? a.slice(0, ri) : a).join(" ");
      const remarks = ri >= 0 ? a.slice(ri + 1).join(" ") : "";
      const cid = String(100 + Math.floor(Math.random() * 900));
      const key = "local-" + acid;
      const vfr = ral.startsWith("VFR");
      const t = tim.replace(/^P/, "");
      const d = {
        key, kind: setup.mode === "enroute" ? "edep" : "dep", acid, rev: 1, baseRev: 1, cid, type, tas: +tas, beacon,
        reqAlt: vfr ? (ral.split("/")[1] || "").padStart(3, "0").replace(/^000$/, "") : ral.padStart(3, "0"), alt: "", route, remarks, orig: fix, fix, pTime: "P" + t, fixTime: t,
        vfr, sector: setup.mode === "enroute" ? setup.sec : null, due: true,
      };
      st.local[key] = d; persist();
      print(d);
      ok(`${acid} ${cid}`);
    },
    async AM(args) {
      if (args.length < 3) return rej("FORMAT");
      const d = known(args[0]);
      if (!d || !d.key) return rej("FLID NOT STORED");
      // ICAO-only fields (cheat sheet photo: AM <ACID> EQP +R, AM <ACID> RND 1 RNE 2 RNA 1) are
      // kept for the FR I readout; nothing on a terminal strip shows them, so no strip prints.
      const ICAO = { EQP: "eqp", RND: "rnd", RNE: "rne", RNA: "rna" };
      if (ICAO[up(args[1])]) {
        const ic = ((st.icao ||= {})[d.key] ||= {});
        if (ic.eqp == null && args.some((a) => up(a) === "EQP")) ic.eqp = await filedEqp(d.acid);
        for (let i = 1; i < args.length; i += 2) {
          const k = ICAO[up(args[i])], v = up(args[i + 1] || "");
          if (!k || !v) return rej("FORMAT");
          if (k === "eqp" && /^[+-][A-Z0-9]+$/.test(v)) {
            const cur = ic.eqp ?? "";
            ic.eqp = v[0] === "+" ? (cur.includes(v.slice(1)) ? cur : cur + v.slice(1)) : cur.replace(v.slice(1), "");
          } else if (k === "eqp" || /^\d{1,2}$/.test(v)) ic[k] = v;
          else return rej("FORMAT");
        }
        persist();
        return ok(`${d.acid} ${d.cid || ""}`.trim());
      }
      const f = {};
      for (let i = 1; i < args.length;) {
        const fld = AM_FIELDS[up(args[i])];
        if (!fld) return rej("FORMAT");
        if (fld === "route" || fld === "remarks") { f[fld] = args.slice(i + 1).join(" "); break; }
        const v = args[i + 1]; if (v == null) return rej("FORMAT");
        f[fld] = fld === "tas" ? +v : (fld === "alt" || fld === "reqAlt") && /^\d{2}$/.test(v) ? "0" + v : v;
        i += 2;
      }
      const a = (st.amend[d.key] ||= { n: 0, f: {} });
      a.n += 1; Object.assign(a.f, f);
      const base = { ...d, baseRev: d.baseRev ?? d.rev };
      st.printed[d.key] = base.baseRev + a.n;
      persist();
      print(base);
      ok(`${d.acid} ${d.cid || ""}`.trim());
    },
    DM(args) {
      if (args.length < 1) return rej("FORMAT");
      const d = known(args[0]);
      if (!d) return rej("FLID NOT STORED");
      const t = args[1] && /^\d{4}$/.test(args[1]) ? args[1] : utc();
      // Departure time goes in block 10 of the departure strip (TBL 2-3-4) / block 18 en route.
      for (const l of Object.values(st.bays)) for (const x of l) if (x.key === d.key) (st.notes[x.id] ||= {})[setup.mode === "enroute" ? "b18" : "b10"] = t;
      persist(); renderBays();
      ok(`${d.acid} ${t}`);
    },
    // FR <FLID>: one-line flight plan readout on the CRT, NAS form (as the readouts on the owner's
    // strip photo). FR <FLID> I: the ICAO fields, in the form of the cheat sheet by the real
    // keyboard ("644 UAL123 FLR I FLT S WAK M EQP SGRZ SRV C RND 1 RNE 2 RNA 1"); RND/RNE/RNA
    // only when amended here, since the feed carries no RNP values.
    async FR(args) {
      if (args.length < 1) return rej("FORMAT");
      let d = known(args[0]);
      if (!d || !d.key) d = (await srFetch(args[0])) || d;
      if (!d) return rej("FLID NOT STORED");
      d = withAmend(d);
      const ic = st.icao?.[d.key] || {};
      if (up(args[1] || "") === "I") {
        let f = null;
        try {
          const r = await fetch(`/api/track/${encodeURIComponent(d.acid)}`, { cache: "no-store" });
          if (r.ok) f = ((await r.json()).sfdps || [])[0] || null;
        } catch { /* readout from what the strip has */ }
        const rules = f?.rules ? up(f.rules)[0] : "";
        const ft = f?.flightType ? ({ SCHEDULED: "S", NON_SCHEDULED: "N", GENERAL: "G", MILITARY: "M", OTHER: "X" })[up(f.flightType)] || up(f.flightType)[0] : "";
        const eqp = ic.eqp ?? [f?.comm, f?.nav].filter(Boolean).join("");
        const parts = [d.cid || f?.cid || "", d.acid];
        const add = (k, v) => { if (v) parts.push(k, v); };
        add("FLR", rules); add("FLT", ft); add("WAK", f?.wake ? up(f.wake)[0] : ""); add("EQP", eqp); add("SRV", f?.surv || "");
        add("RND", ic.rnd); add("RNE", ic.rne); add("RNA", ic.rna);
        return out(parts.join(" "), "ok");
      }
      const typ = String(d.type || "").split("/").length === 3 ? String(d.type).replace(/^[A-Z]\//, "") : d.type || "";
      const time = d.kind === "dep" || d.kind === "edep" ? (d.pTime || "") : (d.fixTime || "");
      const o = d.origIcao || d.orig || "", de = d.destIcao || d.dest || "";
      const route = [o, ...(String(d.route || "").split(" ").filter(Boolean)), de].filter((w, i, a) => w && (i === 0 || w !== a[i - 1])).join("..");
      out([d.cid || "", d.acid, typ, d.beacon || "", d.tas || "", o || d.fix || "", time, d.vfr ? "VFR" : (d.reqAlt || d.alt || ""), route].filter((x) => x !== "").join(" "), "ok");
    },
    TD() { print({ kind: "test" }); ok("TEST STRIP"); },
    HELP() {
      out("SR <FLID> STRIP REQUEST · FR <FLID> [I] READOUT · FP AID TYP [BCN] SPD FIX TIM RAL RTE [RMK ...]", "rj");
      out("AM <FLID> <FIELD> <DATA>  FIELDS 02 AID 03 TYP 04 BCN 05 SPD 06 FIX 07 TIM 08 ALT 09 RAL 10 RTE 11 RMK · EQP +X/-X · RND RNE RNA", "rj");
      out("DM <FLID> [TIME] · TD TEST STRIP · CLR", "rj");
    },
    HM() { na("HM"); },
    PR() { na("PR"); },
    RF() { na("RF"); },
    CLR() { $("crtOut").replaceChildren(); },
  };
  async function filedEqp(acid) {
    try {
      const r = await fetch(`/api/track/${encodeURIComponent(acid)}`, { cache: "no-store" });
      const f = r.ok ? ((await r.json()).sfdps || [])[0] : null;
      return [f?.comm, f?.nav].filter(Boolean).join("");
    } catch { return ""; }
  }
  function ok(t) { out("ACCEPT", "ok"); if (t) out(t, "ok"); }
  function rej(why) { out("REJECT - " + why, "rj"); }
  function na(c) { out(`${c}: NOT AVAILABLE IN THIS SIMULATION (NO HOST TO SEND TO)`, "rj"); }

  // A click or tap anywhere on the terminal puts the cursor on the command line. On iOS the
  // focus has to happen inside the tap's own handler or the keyboard does not come up.
  // Dragging out a selection of earlier output is left alone so it can still be copied.
  document.querySelector(".crt").addEventListener("click", (e) => {
    const line = $("crtLine");
    if (e.target === line) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim()) return;
    line.focus({ preventScroll: true });
    const n = line.value.length; line.setSelectionRange(n, n);
  });

  // Soft keys for the FDIO keyboard keys that are not typed commands (keyboard photo).
  $("crtKeys").addEventListener("click", (e) => {
    const k = e.target.closest("button")?.dataset.k;
    if (k === "help") CMDS.HELP();
    else if (k === "line") $("crtLine").value = "";
    else if (k === "scrn") $("crtOut").replaceChildren();
  });
  $("crtLine").addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); $("crtLine").value = ""; } });

  $("crtForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const line = up($("crtLine").value).trim();
    $("crtLine").value = "";
    if (!line) return;
    out(line);
    const [cmd, ...args] = line.split(/\s+/);
    const fn = CMDS[cmd];
    if (!fn) return rej("FORMAT");
    try { await fn(args); } catch { rej("SYSTEM ERROR"); }
  });

  // ── Setup ──────────────────────────────────────────────────────────────────────────────────
  function showSetup() {
    const s = setup || { mode: "terminal", apts: [], pos: "", dep: 30, arr: 30, fac: "", sec: "", lead: 30 };
    for (const r of document.querySelectorAll("input[name=mode]")) r.checked = r.value === s.mode;
    $("suApts").value = s.apts.join(" "); $("suPos").value = s.pos;
    $("suDep").value = s.dep; $("suArr").value = s.arr;
    $("suFac").value = s.fac; $("suSec").value = s.sec; $("suLead").value = s.lead;
    $("suAdv").checked = s.adv !== false;
    $("suPDep").checked = s.pDep !== false; $("suPArr").checked = s.pArr !== false;
    $("suPOvf").checked = s.pOvf === true; $("suOvfNm").value = s.ovfNm || 30; $("suOvfTop").value = s.ovfTop || 170;
    $("suBc").checked = s.bc === true;
    $("suGreen").checked = s.paper === "green";
    $("suXo").checked = s.xo !== false;
    $("suXoDel").checked = s.xoDel !== false;
    $("suDepDel").checked = s.depDel !== false;
    $("suAutoPost").checked = s.autoPost === true;
    $("suAutoDel").checked = s.autoDel !== false;
    $("suSort").checked = s.sort !== false;
    $("setup").hidden = false;
  }
  $("btnSetup").addEventListener("click", showSetup);
  $("suCancel").addEventListener("click", () => { if (setup) $("setup").hidden = true; });
  $("setupForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const mode = document.querySelector("input[name=mode]:checked").value;
    const num = (id) => Math.max(0, Math.min(120, parseInt($(id).value, 10) || 30));
    const s = {
      mode,
      apts: up($("suApts").value).split(/[\s,]+/).filter(Boolean),
      pos: up($("suPos").value).trim(),
      dep: num("suDep"), arr: num("suArr"),
      fac: up($("suFac").value).trim(), sec: up($("suSec").value).trim().replace(/^0+(?=\d)/, ""),
      lead: num("suLead"),
      adv: $("suAdv").checked,
      pDep: $("suPDep").checked, pArr: $("suPArr").checked, pOvf: $("suPOvf").checked,
      ovfNm: Math.max(5, Math.min(100, parseInt($("suOvfNm").value, 10) || 30)),
      ovfTop: Math.max(10, Math.min(600, parseInt($("suOvfTop").value, 10) || 170)),
      bc: $("suBc").checked, paper: $("suGreen").checked ? "green" : "white",
      xo: $("suXo").checked, xoDel: $("suXoDel").checked, depDel: $("suDepDel").checked,
      autoPost: $("suAutoPost").checked, autoDel: $("suAutoDel").checked, sort: $("suSort").checked,
    };
    if (mode === "terminal" && !s.apts.length) return;
    if (mode === "enroute" && (s.fac.length !== 3 || !s.sec)) return;
    signOn(s);
  });

  function signOn(s) {
    setup = s; save("fdio.setup", s);
    document.body.classList.toggle("green", s.paper === "green");
    st = { ...fresh(), ...load(posKey(), {}) };
    last = []; selected = null; for (const k of Object.keys(cleared)) delete cleared[k]; clearLabels();
    $("setup").hidden = true;
    $("pos").textContent = s.mode === "enroute" ? `${s.fac} SECTOR ${s.sec.padStart(2, "0")}` : `${s.apts.join(" ")}${s.pos ? " · POS " + s.pos : ""}`;
    $("crtOut").replaceChildren();
    out("FDIO READY " + utc() + "Z");
    CMDS.HELP();
    renderTray(); renderBays(); renderStatus(); setOne(oneMode);
    poll(); pollAdvisories();
  }

  // ── Start ──────────────────────────────────────────────────────────────────────────────────
  setInterval(() => { $("clock").textContent = utc() + "Z"; }, 1000);
  $("clock").textContent = utc() + "Z";
  SwimLive.every(poll, POLL_MS);
  SwimLive.every(pollAdvisories, 60000);
  // Crossed-out strips are also cleared on their own timer, so they go even while the server
  // does not answer (poll() reaches ingest() only on a good response).
  setInterval(() => {
    if (!setup || !st || setup.xoDel === false) return;
    if (deleteCrossed(Date.now())) { persist(); renderTray(); renderBays(); }
  }, 30000);

  const q = new URLSearchParams(location.search);
  const saved = load("fdio.setup", null);
  if (q.get("apts")) signOn({ mode: "terminal", apts: up(q.get("apts")).split(/[\s,]+/).filter(Boolean), pos: up(q.get("pos") || ""), dep: +(q.get("dep") || 30), arr: +(q.get("arr") || 30), fac: "", sec: "", lead: 30 });
  else if (q.get("fac") && q.get("sec")) signOn({ mode: "enroute", apts: [], pos: "", dep: 30, arr: 30, fac: up(q.get("fac")), sec: q.get("sec").replace(/^0+(?=\d)/, ""), lead: +(q.get("lead") || 30) });
  else if (saved) signOn(saved);
  else showSetup();
})();
