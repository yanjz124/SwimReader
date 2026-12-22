// STARS video map adaptation: which map group a position or area gets, how the DCB submenus are
// laid out, and the Video Map Lists. Pure except for the two small functions at the bottom that
// draw the list. Loads in node (tests/js/stars-maps.test.js).
//
// Sources: vNAS adaptation (mapGroups, tcps, positions); CRC STARS docs "DCB MAPS Submenu" and
// "Video Map Lists"; TI 6191.409 Rev 30 §4.5.1-4.5.4 (pp. 4-36 to 4-41).
(function (root) {
  "use strict";

  const INLINE_SLOTS = 6;       // MAP buttons on the Main DCB
  const SUBMENU_SLOTS = 32;     // "Up to 32 map buttons" (409 Table 2-6); CRC Fig. 4 draws 32
  const SLOTS = INLINE_SLOTS + SUBMENU_SLOTS;   // = the 38 entries of a vNAS mapGroup.mapIds
  const CELL = 80;

  const norm = (s) => String(s ?? "").trim().toUpperCase();

  /** vNAS tcp id -> the code STARS shows ("1J" = subset 1, sector J). */
  function tcpCodes(tcps) {
    const out = new Map();
    for (const t of tcps || []) out.set(t.id, norm(`${t.subset ?? ""}${t.sectorId ?? ""}`));
    return out;
  }

  function groupForTcp(groups, tcp) {
    const me = norm(tcp);
    if (!me) return null;
    return (groups || []).find(g => (g.tcps || []).some(t => norm(t) === me)) || null;
  }

  /**
   * The map group most of an area's positions use. vNAS ties maps to a TCP and a TCP to an area
   * through its positions, so an area opened without signing on still has a right answer. A
   * starred position is the area's primary one and outranks any number of others.
   */
  function groupForArea(groups, tcps, positions, areaId) {
    if (!areaId) return null;
    const codes = tcpCodes(tcps);
    const score = new Map();
    for (const p of positions || []) {
      if (p.areaId !== areaId) continue;
      const g = groupForTcp(groups, codes.get(p.tcpId));
      if (g) score.set(g, (score.get(g) || 0) + (p.starred ? 1000 : 1));
    }
    let best = null;
    for (const [g, n] of score) if (!best || n > score.get(best)) best = g;
    return best;
  }

  /** { group, source }: source is "tcp", "area", or "default" (a guess: the first group). */
  function pickGroup({ groups, tcps, positions, areaId, tcp }) {
    let group = groupForTcp(groups, tcp);
    if (group) return { group, source: "tcp" };
    group = groupForArea(groups, tcps, positions, areaId);
    if (group) return { group, source: "area" };
    return { group: (groups || [])[0] || null, source: "default" };
  }

  /** The area a TCP works, so signing on from the picker centers the scope on that area. */
  function areaIdForTcp(tcps, positions, tcp) {
    const me = norm(tcp);
    if (!me) return null;
    const codes = tcpCodes(tcps);
    const mine = (positions || []).filter(p => p.areaId && codes.get(p.tcpId) === me);
    return (mine.find(p => p.starred) || mine[0])?.areaId || null;
  }

  function slotIds(group) {
    const ids = group && Array.isArray(group.mapIds) ? group.mapIds : [];
    return Array.from({ length: SLOTS }, (_, i) => ids[i] ?? null);
  }

  /**
   * Lay out a DCB submenu. Buttons fill 80 px cells along the bar, two half buttons to a cell.
   * The strip starts after its anchor button; when it does not fit there it slides back over the
   * bar, and when it is longer than the whole bar it wraps into extra rows (columns on a
   * left/right DCB). Every button is therefore always on screen.
   *   items: [{half}], barLength: px, anchorEnd: px along the bar
   * Returns { start, length, bands, cells: [{along, band, second}] }.
   */
  function submenuLayout(items, barLength, anchorEnd) {
    const place = [];
    let cell = -1, open = false;
    for (const it of items) {
      if (it.half && open) { place.push({ cell, second: true }); open = false; }
      else { cell++; place.push({ cell, second: false }); open = !!it.half; }
    }
    const count = cell + 1;
    const perBand = Math.min(count, Math.max(1, Math.floor(barLength / CELL)));
    const bands = count ? Math.ceil(count / perBand) : 0;
    const length = perBand * CELL;
    const start = Math.max(0, Math.min(anchorEnd, barLength - length));
    return {
      start, length, bands,
      cells: place.map(p => ({ along: (p.cell % perBand) * CELL, band: Math.floor(p.cell / perBand), second: p.second })),
    };
  }

  const isShown = (m) => !!(m.visible || m.always);

  /** Video Map List text (CRC Fig. 21). mode "GEO" = every map, "CURRENT" = those on screen. */
  function listLines(maps, mode) {
    if (mode !== "GEO" && mode !== "CURRENT") return [];
    const rows = (maps || [])
      .filter(m => m.starsId != null && (mode === "GEO" || isShown(m)))
      .sort((a, b) => a.starsId - b.starsId);
    const w = Math.max(7, ...rows.map(m => (m.shortName || "").length)) + 1;
    return [mode === "GEO" ? "GEOGRAPHIC MAPS" : "CURRENT MAPS",
      ...rows.map(m => `${isShown(m) ? ">" : " "}${String(m.starsId).padStart(3)} ${(m.shortName || "").padEnd(w)}${m.name || ""}`.trimEnd())];
  }

  // ── Drawing the list ──────────────────────────────────────────────────────
  // For reference only (409 §4.5.1): it does not select maps, and only takes the wheel so a list
  // taller than the screen can be read.
  function renderList() {
    const pref = root.prefSet;
    let el = document.getElementById("maplist");
    const lines = pref ? listLines(root.starsState?.videoMaps, pref.MapListMode) : [];
    if (!lines.length) { if (el) el.style.display = "none"; return; }
    if (!el) {
      el = document.createElement("div");
      el.id = "maplist";
      el.style.cssText = "position:fixed;background:transparent;white-space:pre;line-height:1.3;padding:4px 8px;" +
        "z-index:17;overflow-y:auto;scrollbar-width:none;font-family:FixedDemiBold, ui-monospace, monospace;";
      document.body.appendChild(el);
    }
    const text = lines.join("\n");
    if (el.textContent !== text) el.textContent = text;
    el.style.display = "";
    el.style.color = `rgb(0, ${(255 * pref.Brightness.Lists / 100) | 0}, 0)`;
    el.style.fontSize = (pref.CharSize?.Lists ?? 12) + "px";
    const loc = pref.MapListLocation;
    const x = loc ? loc.X : Math.round(root.innerWidth * 0.55), y = loc ? loc.Y : 170;
    el.style.left = x + "px";
    el.style.top = y + "px";
    el.style.maxHeight = Math.max(60, root.innerHeight - y - 10) + "px";
  }

  /** GEO MAPS / CURRENT buttons and MULTI FUNC T X: the same category again hides the list. */
  function toggleList(mode) {
    const pref = root.prefSet;
    pref.MapListMode = pref.MapListMode === mode ? null : mode;
    renderList();
  }

  root.StarsMaps = {
    INLINE_SLOTS, SUBMENU_SLOTS, SLOTS, tcpCodes, groupForTcp, groupForArea, pickGroup, areaIdForTcp,
    slotIds, submenuLayout, isShown, listLines, renderList, toggleList,
  };
})(typeof window !== "undefined" ? window : globalThis);
