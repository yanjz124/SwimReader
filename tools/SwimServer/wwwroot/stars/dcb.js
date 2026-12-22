// ─────────────────────────────────────────────────────────────────────────────
// STARS Display Control Bar (DCB) — Phase 4.
//
// Ports from the WPF DGScope reference:
//   • scope/DCB.cs (full)              — DCB container, layout, draw frame
//   • scope/DCBButton.cs (full)        — button colors + states (Active,
//                                        Disabled, Hover, Dwell)
//   • scope/DCBMenu.cs (full)          — menu container, button list
//   • scope/RadarWindow.cs:3468-3608   — every button declaration, exact
//                                        Text, exact Height/Width, exact
//                                        AddButton ordering
//   • scope/RadarWindow.cs:3920-3995   — UpdateDcbButtonText (live label
//                                        formatters: "RANGE\n{Range}",
//                                        "RR\n{spacing}", brite labels)
//   • scope/RadarWindow.cs:3800-3815   — RR CNTR toggle behavior
//   • scope/RadarWindow.cs:4140-4180   — LDR/HISTORY +/− on right-click
//   • scope/RadarWindow.cs:4430-4520   — Brightness slider math (step=10)
//   • CRC docs § Display Control Bar  — button taxonomy & submenu layout
//
// All deviations: see docs/stars/KNOWN-DEVIATIONS.md (G14 added for the
// button colors which match the WPF DCBButton defaults exactly).
// ─────────────────────────────────────────────────────────────────────────────

// Color constants — DCBButton.cs lines 23-26 verbatim.
const DCB_COLOR = {
  ACTIVE_BG:        "rgb(0, 78, 0)",        // #004E00 selected
  INACTIVE_BG:      "rgb(0, 44, 0)",        // #002C00 unselected
  DISABLED_BG:      "rgb(0, 40, 0)",        // Color.FromArgb(0,40,0)
  FRAME_BG:         "rgb(0, 35, 15)",       // DCB.cs:96 — main panel fill
  TEXT:             "rgb(255, 255, 255)",   // Color.White
  TEXT_DWELL:       "rgb(255, 255, 0)",     // Color.Yellow
  TEXT_DISABLED:    "rgb(64, 64, 64)",      // Color.DarkGray
  BORDER:           "rgb(0, 60, 0)",
};

// Button factory — kept tiny because we render ~50 of them.
function btn(id, text, opts = {}) {
  return {
    id, text, ...opts,
    active: !!opts.active,
    disabled: !!opts.disabled,
  };
}

// Adjusted color per brightness slider — memoized cache
const dcbAdjustCache = new Map();
function dcbAdjust(rgbStr, brightness) {
  const key = `${rgbStr}:${brightness}`;
  if (dcbAdjustCache.has(key)) return dcbAdjustCache.get(key);
  // Parse "rgb(r,g,b)" → scaled
  const m = rgbStr.match(/\d+/g);
  const result = !m ? rgbStr : `rgb(${(m[0]|0)*brightness/100|0}, ${(m[1]|0)*brightness/100|0}, ${(m[2]|0)*brightness/100|0})`;
  dcbAdjustCache.set(key, result);
  return result;
}

// ── Menu definitions (button order matches RadarWindow.cs:3536-3590) ────────
function mainMenu(state, dcb) {
  const p = state.prefSet;
  // Heights verbatim from scope/RadarWindow.cs:3468-3608 button declarations.
  const list = [
    btn("RANGE", `RANGE\n${p.Range}`, { range: "RANGE", active: dcb?.selectedRange === "RANGE" }),  // 80
    btn("PLACE_CNTR", "PLACE\nCNTR", { half: true, placeBtn: true, active: dcb?.placeMode === "PLACE_CNTR" }),  // 40
    btn("OFF_CNTR", "OFF\nCNTR", { half: true }),                                        // 40
    btn("RR_NUM", `RR\n${p.RangeRingSpacing}`, { range: "RR_NUM", active: dcb?.selectedRange === "RR_NUM" }),  // 80
    btn("PLACE_RR", "PLACE\nRR", { half: true, placeBtn: true, active: dcb?.placeMode === "PLACE_RR" }),  // 40
    btn("RR_CNTR", "RR\nCNTR", { active: p.RangeRingsCentered, half: true }),            // 40
    btn("MAPS", "MAPS", { submenu: "MAPS", active: dcb?.popoutAnchorId === "MAPS" }),   // 80
  ];
  // Inline MAP buttons show the bound map's starsId + shortName, matching
  // WPF rendering ("37 MNORTH" / "38 MSOUTH" / ...). Falls back to "MAP n"
  // when no map is bound to that slot yet.
  for (let i = 0; i < 6; i++) {
    const m = state.dcbMapAt(i);
    let label;
    if (m) {
      const name = (m.shortName || m.name || "").slice(0, 8);
      label = m.starsId != null ? `${m.starsId}\n${name}` : (name || `MAP ${i + 1}`);
    } else {
      label = `MAP\n${i + 1}`;
    }
    list.push(btn(`MAP_${i}`, label, {
      active: !!(m && window.StarsMaps.isShown(m)), half: true,                                            // 40
      mapStarsId: m ? m.starsId : null,
      disabled: !m,
    }));
  }
  for (let i = 0; i < 6; i++) {
    list.push(btn(`WX_${i + 1}`, `WX${i + 1}`, {
      active: !!state.wxLevels[i], wx: i + 1, narrow: true,                              // 80h × 40w
    }));
  }
  list.push(btn("BRITE", "BRITE", { submenu: "BRITE", active: dcb?.popoutAnchorId === "BRITE" }));  // 80
  list.push(btn("LDR_DIR", `LDR DIR\n${ldrDirName(p.OwnedDataBlockPosition)}`,
    { half: true }));                                                                    // 40
  list.push(btn("LDR_LEN", `LDR LEN\n${p.LeaderLength}`, { half: true }));                // 40 (RadarWindow.cs:3946)
  list.push(btn("CHAR_SIZE", "CHAR\nSIZE", { submenu: "CHARSIZE", active: dcb?.popoutAnchorId === "CHARSIZE" }));  // 80
  list.push(btn("MODE", "MODE\nFSL", { disabled: true }));                               // 80
  list.push(btn("SITE", "SITE", { submenu: "SITE", active: dcb?.popoutAnchorId === "SITE" }));  // 80
  // TI 6191.409 Table 2-6 has these three on the Main DCB. Grayed ("not defined for this
  // site", §2.6 rule 12): preferences come from ?profile=, and the SSA and GI text have
  // no field filters here.
  list.push(btn("PREF", "PREF", { disabled: true }));                                    // 80
  list.push(btn("SSA_FILTER", "SSA\nFILTER", { disabled: true, half: true }));        // 40 (stacked as in Fig 2-13)
  list.push(btn("GI_TEXT_FILTER", "GI TEXT\nFILTER", { disabled: true, half: true }));  // 40
  list.push(btn("SHIFT", "SHIFT", { submenu: "AUX" }));                                  // 80
  return list;
}

function auxMenu(state, dcb) {
  const p = state.prefSet;
  // Heights verbatim from scope/RadarWindow.cs:3492-3508.
  const list = [
    btn("VOL", "VOL\nN/A", { disabled: true }),                                            // 80
    btn("HIST_NUM", `HISTORY\n${p.HistoryNum}`, { half: true }),                          // 40
    btn("HIST_RATE", `H_RATE\n${p.HistoryRate.toFixed(1)}`, { half: true }),              // 40 (RadarWindow.cs:3953)
    btn("CURSOR_HOME", "CURSOR\nHOME", { disabled: true }),                                // 80
    btn("CURSOR_SPEED", "CSR SPD\nN/A", { disabled: true }),                              // 80
    btn("MAP_UNCOR", "MAP\nUNCOR", { disabled: true }),                                    // 80
    btn("UNCOR", "UNCOR", { disabled: true }),                                             // 80
    btn("BEACON_MODE", "BEACON\nMODE-2", { disabled: true }),                              // 80
    btn("RTQC", "RTQC", { disabled: true }),                                               // 80
    btn("MCP", "MCP", { disabled: true }),                                                 // 80
    btn("DCB_TOP",    "DCB\nTOP",    { active: p.DCBLocation === "Top",    half: true }), // 40
    btn("DCB_LEFT",   "DCB\nLEFT",   { active: p.DCBLocation === "Left",   half: true }), // 40
    btn("DCB_RIGHT",  "DCB\nRIGHT",  { active: p.DCBLocation === "Right",  half: true }), // 40
    btn("DCB_BOTTOM", "DCB\nBOTTOM", { active: p.DCBLocation === "Bottom", half: true }), // 40
    btn("PTL_LEN", `PTL\nLNTH\n${p.PTLLength}`),                                           // 80 (RadarWindow.cs:3954)
    btn("PTL_OWN", "PTL OWN", { active: p.PTLOwn, half: true }),                          // 40
    btn("PTL_ALL", "PTL ALL", { active: p.PTLAll, half: true }),                          // 40
    // Table 2-6 Aux DCB: DWELL and the TPA/ATPA submenu. Grayed: dwell is fixed
    // (hover highlights), and TPA/ATPA are driven by the *B, *D+ and F 2 ATPA commands.
    btn("DWELL", "DWELL", { disabled: true, half: true }),                              // 40
    btn("TPA_ATPA", "TPA/ATPA", { disabled: true, half: true }),                         // 40
    // Not a real STARS button: CRC makes PDB ground speed a facility setting, so it
    // lives here as a user toggle. Lit = speed shown in partial data blocks.
    btn("PDB_SPD", "PDB\nSPD", { active: p.PdbGroundSpeed !== false }),                  // 80
    // Not a real STARS button: untagged targets with no beacon code are mostly
    // momentary clutter, so they are hidden unless this is lit.
    btn("NO_BCN", "NO\nBCN", { active: !!p.ShowNoBeaconTargets }),                       // 80
    btn("SHIFT", "SHIFT", { submenu: "MAIN" }),                                            // 80
  ];
  return list;
}

function briteMenu(state) {
  const b = state.prefSet.Brightness;
  // BRITE submenu — every adjustment button reads the SPECIFIC PrefSet
  // BrightnessSettings field per RadarWindow.cs:3963-3975 + cs:3511-3526:
  //   POS → PositionSymbols      (cs:3963)
  //   BCN → BeaconTargets        (cs:3969)
  //   PRI → PrimaryTargets       (cs:3970)
  //   FDB → FullDataBlocks       (cs:3964)
  //   LDB → LimitedDataBlocks    (cs:3967)
  //   OTH → OtherFDBs            (cs:3968)
  //   TLS → Tools                (cs:3966 — TLS = TOOLS, not Lists)
  //   LST → Lists                (cs:3965)
  //   MPA / MPB → MapA / MapB    (cs:3961-3962)
  //   WX  / WXC → Weather / WeatherContrast (cs:3974-3975)
  // The 15-field BrightnessSettings split happened in PrefSet.cs:72-152.
  const items = [
    ["DCB",     "DCB",     b.DCB],
    ["BKC",     "BKC",     b.Background],
    ["MPA",     "MPA",     b.MapA            ?? b.VideoMapA],
    ["MPB",     "MPB",     b.MapB            ?? b.VideoMapB],
    ["FDB",     "FDB",     b.FullDataBlocks  ?? b.DataBlock],
    ["LST",     "LST",     b.Lists],
    ["POS",     "POS",     b.PositionSymbols ?? b.Position],
    ["LDB",     "LDB",     b.LimitedDataBlocks ?? b.DataBlock],
    ["OTH",     "OTH",     b.OtherFDBs       ?? b.DataBlock],
    ["TLS",     "TLS",     b.Tools],
    ["RR",      "RR",      b.RangeRings],
    ["CMP",     "CMP",     b.Compass],
    ["BCN",     "BCN",     b.BeaconTargets   ?? b.Position],
    ["PRI",     "PRI",     b.PrimaryTargets  ?? b.Position],
    ["HST",     "HST",     b.History],
    ["WX",      "WX",      b.Weather],
    ["WXC",     "WXC",     b.WeatherContrast ?? b.Weather],
  ];
  const list = items.map(([id, label, v]) =>
    btn(`BRITE_${id}`, `${label} ${v}`, { brite: id, half: true }));
  list.push(btn("BRITE_DONE", "DONE", { submenu: "MAIN" }));     // 80
  return list;
}

function mapsMenu(state) {
  // MAPS submenu, CRC STARS docs Fig. 4 and TI 6191.409 §4.5.1 Fig. 4-4: DONE and CLR ALL, the 32
  // map buttons of the position's vNAS map group (slots 7-38), then GEO MAPS and CURRENT. DGScope
  // stops at slot 32, which hid the last six maps of a full group. An unbound slot is grayed.
  const list = [
    btn("MAPS_DONE", "DONE", { submenu: "MAIN", half: true }),
    btn("MAPS_CLEAR", "CLR ALL", { half: true }),
  ];
  for (let i = 0; i < window.StarsMaps.SUBMENU_SLOTS; i++) {
    const slotNumber = i + window.StarsMaps.INLINE_SLOTS + 1;
    const m = state.dcbSubmenuMapAt ? state.dcbSubmenuMapAt(i) : null;
    let label;
    if (m) {
      // First row = map number, second row = mnemonic (RadarWindow.cs:3962).
      const name = (m.shortName || m.name || "").slice(0, 8);
      label = m.starsId != null ? `${m.starsId}\n${name}` : (name || `MAP ${slotNumber}`);
    } else {
      label = `MAP\n${slotNumber}`;
    }
    list.push(btn(`MAP_SUB_${i}`, label, {
      active: !!(m && window.StarsMaps.isShown(m)),
      mapStarsId: m ? m.starsId : null,
      half: true,
      disabled: !m,                       // empty slots grayed (Enabled=false)
    }));
  }
  const mode = state.prefSet.MapListMode;
  list.push(btn("MAPS_GEO", "GEO\nMAPS", { half: true, active: mode === "GEO" }));
  list.push(btn("MAPS_CURRENT", "CURRENT", { half: true, active: mode === "CURRENT" }));
  return list;
}

// CHAR SIZE submenu — per CRC docs § DCB CHAR SIZE: 5 adjustable categories.
function charSizeMenu(state) {
  const c = state.prefSet.CharSize;
  const list = [
    btn("CSZ_DONE", "DONE", { submenu: "MAIN" }),
    btn("CSZ_DB",   `DATA\nBLOCKS\n${c.DataBlock}`, { csz: "DataBlock" }),
    btn("CSZ_LST",  `LISTS\n${c.Lists}`,     { csz: "Lists" }),
    btn("CSZ_DCB",  `DCB\n${c.DCB}`,         { csz: "DCB" }),
    btn("CSZ_TLS",  `TOOLS\n${c.Tools}`,     { csz: "Tools" }),
    btn("CSZ_POS",  `POS\n${c.Position}`,    { csz: "Position" }),
  ];
  return list;
}

function siteMenu(state) {
  // RadarWindow.cs:3737-3770 — one button per ASR site, then MULTI (disabled),
  // then FUSED. No DONE button (WPF closes on a site click).
  const list = [];
  for (const s of state.asrSites) {
    list.push(btn(`SITE_${s.id}`, s.asrId || s.id.slice(0, 5),
      { active: state.radar === s.id }));
  }
  list.push(btn("SITE_MULTI", "MULTI", { disabled: true }));            // RadarWindow.cs:3757 Enabled=false
  list.push(btn("SITE_FUSED", "FUSED", { active: state.radar === "FUSED" || state.radar == null }));
  return list;
}

function ldrDirName(v) {
  return ["INV","NW","N","NE","W","","E","SW","S","SE"][v|0] || "N";
}

// ── Layout + render ─────────────────────────────────────────────────────────
// Submenu mode: AUX replaces the main menu (SHIFT navigation), but BRITE /
// MAPS / SITE / CHARSIZE are popouts that float next to their parent
// button while the main DCB stays visible underneath dimmed. Mirrors CRC's
// behavior where most submenus pop out.
const POPOUT_SUBMENUS = new Set(["BRITE", "MAPS", "SITE", "CHARSIZE"]);

class DCB {
  constructor(rootEl, state) {
    this.root = rootEl;
    this.state = state;
    this.active = "MAIN";        // base menu always one of MAIN / AUX
    this.popout = null;           // current popout submenu key, or null
    this.popoutAnchorId = null;   // ID of the parent button so we can find rect
    this.selectedBrite = null;     // brite ID currently in adjustment mode (e.g., "RR")
    this.selectedBriteEl = null;   // DOM element of selected brightness button
    this.selectedRange = null;     // range control ID currently in adjustment mode ("RANGE" or "RR_NUM")
    this.selectedRangeEl = null;   // DOM element of selected range button
    this.placeMode = null;         // place mode active: "PLACE_CNTR" or "PLACE_RR" or null
    this.handlers = {};
    this.buttonCache = new Map();  // id → {el, active state}

    // Add static styles for DCB buttons (once)
    if (!document.getElementById("dcb-styles")) {
      const style = document.createElement("style");
      style.id = "dcb-styles";
      style.textContent = `
        .dcb-btn:hover:not([data-disabled="1"]) {
          color: #FFFF99 !important;
        }
      `;
      document.head.appendChild(style);
    }

    this._installEscape();
    rootEl.addEventListener("click", (e) => this._onClick(e));
    rootEl.addEventListener("contextmenu", (e) => this._onRClick(e));
    rootEl.addEventListener("wheel",     (e) => this._onWheel(e), { passive: false });
    // Backdrop + popout overlay containers, mounted as siblings of the DCB
    this.backdrop = document.createElement("div");
    this.backdrop.id = "dcb-backdrop";
    this.backdrop.style.cssText = `
      position: fixed; inset: 0;
      background: transparent;
      z-index: 19;
      display: none;
    `;
    this.backdrop.addEventListener("click", () => {
      this.popout = null;
      this.popoutAnchorId = null;
      this._deselectBrite();
      this._deselectRange();
      this.render();
    });
    document.body.appendChild(this.backdrop);
    this.popoutEl = document.createElement("div");
    this.popoutEl.id = "dcb-popout";
    this.popoutEl.style.cssText = `
      position: fixed; z-index: 21;
      display: none;
      background: ${DCB_COLOR.FRAME_BG};
      padding: 0;
      box-sizing: border-box;
      align-content: flex-start;
      font-family: FixedDemiBold, ui-monospace, monospace;
      overflow: hidden;
    `;
    this.popoutEl.addEventListener("click", (e) => this._onPopoutClick(e));
    this.popoutEl.addEventListener("contextmenu", (e) => this._onPopoutRClick(e));
    this.popoutEl.addEventListener("wheel", (e) => this._onPopoutWheel(e), { passive: false });
    document.body.appendChild(this.popoutEl);
  }
  on(event, fn) { (this.handlers[event] ||= []).push(fn); }
  emit(event, ...args) { (this.handlers[event] || []).forEach(fn => fn(...args)); }

  updateButtonState(id, active) {
    // Fast state update without full render
    const btn = this.root.querySelector(`[data-id="${id}"]`);
    if (btn) {
      if (active) {
        btn.setAttribute("data-active", "1");
      } else {
        btn.removeAttribute("data-active");
      }
    }
  }

  buttons() {
    // Only MAIN/AUX render in the base DCB. Popout submenus render in
    // the popoutEl overlay.
    switch (this.active) {
      case "MAIN": return mainMenu(this.state, this);
      case "AUX":  return auxMenu(this.state, this);
    }
    return [];
  }
  popoutButtons() {
    switch (this.popout) {
      case "BRITE":    return briteMenu(this.state);
      case "MAPS":     return mapsMenu(this.state);
      case "SITE":     return siteMenu(this.state);
      case "CHARSIZE": return charSizeMenu(this.state);
    }
    return [];
  }

  // Open a submenu from the keyboard. Its button is on the Main DCB, so go there first.
  openSubmenu(id) {
    this.active = "MAIN";
    this.popout = id; this.popoutAnchorId = id;
    this.render();
  }

  render() {
    const p = this.state.prefSet;
    const loc = p.DCBLocation;
    const vertical = (loc === "Left" || loc === "Right");
    const sizeAxis = 80;

    // Horizontal DCB: flex-flow: column wrap inside an 80-tall strip → items
    // flow TOP→BOTTOM, then wrap to next column. Two 40-tall items stack in
    // the same column; an 80-tall item takes the column alone.
    // Vertical DCB: flex-flow: row wrap inside an 80-wide strip → items flow
    // LEFT→RIGHT then wrap. Two 40-wide items share a row.
    // Horizontal DCB: flex-flow:column wrap with EXACT 80px inner height so
    // 40+40 half buttons sum to 80 and stack into one column. Any internal
    // margin/padding pushes the sum past 80 and forces a new column for each
    // half button (the bug seen in chrome).
    Object.assign(this.root.style, {
      position: "fixed",
      background: dcbAdjust(DCB_COLOR.FRAME_BG, p.Brightness.DCB),
      pointerEvents: "auto",
      userSelect: "none",
      fontFamily: "FixedDemiBold, ui-monospace, monospace",
      display: p.DCBVisible !== false ? "flex" : "none",
      gap: "0",
      padding: "0",
      zIndex: 20,
      alignContent: "flex-start",
      boxSizing: "border-box",
      // Clear the last location's edges and size, or DCB RIGHT after DCB LEFT stays on the left.
      top: "", bottom: "", left: "", right: "", width: "", height: "",
      ...(vertical
          ? { top: 0, bottom: 0, width: sizeAxis + "px",
              [loc === "Left" ? "left" : "right"]: 0,
              flexFlow: "row wrap", overflowY: "hidden" }
          : { left: 0, right: 0, height: sizeAxis + "px",
              [loc === "Top" ? "top" : "bottom"]: 0,
              flexFlow: "column wrap", overflowX: "hidden" }),
    });

    const halfAxis = sizeAxis / 2;   // 40
    const html = this.buttons().map(b => {
      let w, h;
      if (vertical) {
        h = b.narrow ? halfAxis : sizeAxis;
        w = b.half ? halfAxis : sizeAxis;
      } else {
        w = b.narrow ? halfAxis : sizeAxis;
        h = b.half ? halfAxis : sizeAxis;
      }
      const fs = (p.CharSize?.DCB ?? 11);
      // DCBButton.Draw (DCBButton.cs:60-130) renders a 3-pixel BEVEL:
      //   inactive (raised):
      //     top-left poly  = DarkGray  (cs:71  drawactive=false)
      //     bot-right poly = Black     (cs:81  drawactive=false → drawactive used inverted)
      //   active (pressed) — colors SWAP, looks recessed.
      // bordersize is 3 (cs:12). Easiest CSS analog is 4 differently-colored
      // borders. AdjustedColor scales DarkGray (128,128,128) by Brightness.DCB.
      const bri = (p.Brightness?.DCB ?? 100) / 100;
      const dark    = `rgb(${(85*bri)|0},${(85*bri)|0},${(85*bri)|0})`;  // Darker gray
      const black   = "rgb(0,0,0)";
      // drawactive in WPF starts true when Active != (mousePressed && mouseInside).
      // Without hover state in our HTML render path, treat active = pressed look.
      const tl = b.active ? black : dark;       // top + left bevel
      const br = b.active ? dark  : black;      // bottom + right bevel
      const isSelected = (b.brite && this.selectedBrite === b.brite) || (b.range && this.selectedRange === b.range);
      const fgColor = b.disabled ? DCB_COLOR.TEXT_DISABLED : DCB_COLOR.TEXT;
      const activeBg = isSelected ? dcbAdjust(DCB_COLOR.ACTIVE_BG, p.Brightness.DCB) : dcbAdjust((b.active ? DCB_COLOR.ACTIVE_BG : DCB_COLOR.INACTIVE_BG), p.Brightness.DCB);
      const disabledBg = dcbAdjust(DCB_COLOR.DISABLED_BG, p.Brightness.DCB);
      const finalBg = b.disabled ? disabledBg : activeBg;
      return `<div class="dcb-btn" data-id="${b.id}"
        ${b.mapStarsId != null ? `data-map-stars="${b.mapStarsId}"` : ""}
        ${b.brite ? `data-brite="${b.brite}"` : ""}
        ${b.range ? `data-range="${b.range}"` : ""}
        ${b.placeBtn ? `data-place-btn="${b.id}"` : ""}
        ${b.wx ? `data-wx="${b.wx}"` : ""}
        ${b.csz ? `data-csz="${b.csz}"` : ""}
        ${b.submenu ? `data-submenu="${b.submenu}"` : ""}
        ${b.disabled ? `data-disabled="1"` : ""}
        ${(b.active || isSelected) ? `data-active="1"` : ""}
        ${isSelected ? `data-selected="1"` : ""}
        style="
          width:${w}px; height:${h}px;
          background:${finalBg};
          color:${fgColor};
          border-top:2px solid ${tl};
          border-left:2px solid ${tl};
          border-right:2px solid ${br};
          border-bottom:2px solid ${br};
          display:flex; align-items:center; justify-content:center;
          text-align:center; line-height:1.05; font-size:${fs}px;
          white-space:pre; cursor:${b.disabled ? "default" : "crosshair"};
          flex:none; box-sizing:border-box;
          user-select:none; -webkit-user-select:none; pointer-events:auto;
        ">${b.text}</div>`;
    }).join("");
    // Only touch the DOM when the markup changed. Compare with what we last wrote, not with
    // innerHTML: the browser re-serializes that, so it never matched, every button was replaced
    // once a second, and a press that straddled the swap was lost.
    if (this._html !== html) {
      this._html = html;
      this.root.innerHTML = html;
    }
    this._renderPopout();
  }

  _renderPopout() {
    if (!this.popout) {
      this.popoutEl.style.display = "none";
      this.backdrop.style.display = "none";
      return;
    }
    // Find anchor button in the main DCB.
    const anchor = this.popoutAnchorId
      ? this.root.querySelector(`[data-id="${this.popoutAnchorId}"]`)
      : null;
    const p = this.state.prefSet;
    const sizeAxis = 80;
    const halfAxis = 40;
    const items = this.popoutButtons();
    const vertical = (p.DCBLocation === "Left" || p.DCBLocation === "Right");
    // Explicit geometry (maps.js submenuLayout). This used to be a wrapping flex box that
    // sized itself: on a screen too narrow for the 18 columns of MAPS the far buttons were cut
    // off, and after the DCB had been on a side once, a leftover width kept every submenu at a
    // single cell, so MAPS opened to nothing but DONE and CLR ALL.
    const bar = this.root.getBoundingClientRect();
    const a = anchor ? anchor.getBoundingClientRect() : { right: 0, bottom: 0 };
    const layout = window.StarsMaps.submenuLayout(items,
      vertical ? window.innerHeight : window.innerWidth, vertical ? a.bottom : a.right);
    const across = layout.bands * sizeAxis;
    const loc = p.DCBLocation;
    // Extra bands grow toward the middle of the scope. With the DCB hidden the bar has no size.
    const edge = !bar.width ? 0 : loc === "Bottom" ? bar.bottom - across
      : loc === "Right" ? bar.right - across : loc === "Left" ? bar.left : bar.top;
    Object.assign(this.popoutEl.style, {
      display: "block",
      left:   (vertical ? edge : layout.start) + "px",
      top:    (vertical ? layout.start : edge) + "px",
      width:  (vertical ? across : layout.length) + "px",
      height: (vertical ? layout.length : across) + "px",
      background: dcbAdjust(DCB_COLOR.FRAME_BG, p.Brightness.DCB),
      boxShadow: "0 0 12px #000",
    });

    const html = items.map((b, i) => {
      let w, h;
      if (vertical) {
        h = b.narrow ? halfAxis : sizeAxis;
        w = b.half   ? halfAxis : sizeAxis;
      } else {
        w = b.narrow ? halfAxis : sizeAxis;
        h = b.half   ? halfAxis : sizeAxis;
      }
      const c = layout.cells[i];
      const alongPx = c.along, acrossPx = c.band * sizeAxis;
      const x = vertical ? acrossPx + (c.second ? halfAxis : 0) : alongPx;
      const y = vertical ? alongPx : acrossPx + (c.second ? halfAxis : 0);
      const fs = (p.CharSize?.DCB ?? 11);
      // Bevel — same as main DCB (DCBButton.cs:60-130).
      const bri = (p.Brightness?.DCB ?? 100) / 100;
      const dark  = `rgb(${(128*bri)|0},${(128*bri)|0},${(128*bri)|0})`;
      const black = "rgb(0,0,0)";
      const tl = b.active ? black : dark;
      const br = b.active ? dark  : black;
      const isSelected = (b.brite && this.selectedBrite === b.brite) || (b.range && this.selectedRange === b.range);
      const fgColor = b.disabled ? DCB_COLOR.TEXT_DISABLED : DCB_COLOR.TEXT;
      const activeBg = isSelected ? dcbAdjust(DCB_COLOR.ACTIVE_BG, p.Brightness.DCB) : dcbAdjust((b.active ? DCB_COLOR.ACTIVE_BG : DCB_COLOR.INACTIVE_BG), p.Brightness.DCB);
      const disabledBg = dcbAdjust(DCB_COLOR.DISABLED_BG, p.Brightness.DCB);
      const finalBg = b.disabled ? disabledBg : activeBg;
      return `<div class="dcb-btn" data-id="${b.id}"
        ${b.mapStarsId != null ? `data-map-stars="${b.mapStarsId}"` : ""}
        ${b.brite ? `data-brite="${b.brite}"` : ""}
        ${b.range ? `data-range="${b.range}"` : ""}
        ${b.placeBtn ? `data-place-btn="${b.id}"` : ""}
        ${b.wx ? `data-wx="${b.wx}"` : ""}
        ${b.csz ? `data-csz="${b.csz}"` : ""}
        ${b.submenu ? `data-submenu="${b.submenu}"` : ""}
        ${b.disabled ? `data-disabled="1"` : ""}
        ${(b.active || isSelected) ? `data-active="1"` : ""}
        ${isSelected ? `data-selected="1"` : ""}
        style="position:absolute; left:${x}px; top:${y}px;
          width:${w}px; height:${h}px;
          background:${finalBg};
          color:${fgColor};
          border-top:2px solid ${tl};
          border-left:2px solid ${tl};
          border-right:2px solid ${br};
          border-bottom:2px solid ${br};
          display:flex; align-items:center; justify-content:center;
          text-align:center; line-height:1.05; font-size:${fs}px;
          white-space:pre; cursor:${b.disabled ? "default" : "crosshair"};
          flex:none; box-sizing:border-box;
          user-select:none; -webkit-user-select:none; pointer-events:auto;
        ">${b.text}</div>`;
    }).join("");
    if (this._popoutHtml !== html) {
      this._popoutHtml = html;
      this.popoutEl.innerHTML = html;
    }

    this.backdrop.style.display = "block";
  }

  _btn(target) {
    return target.closest(".dcb-btn");
  }
  _handleButton(el, baseAdjust) {
    // Shared click handling for both base DCB and popout. baseAdjust is +1
    // or -1 depending on left- vs right-click.
    if (!el || el.dataset.disabled) return;
    const id = el.dataset.id;
    const submenu = el.dataset.submenu;
    this.emit("click", { id, el });
    // Force immediate render after state change (ERAM pattern)
    if (window.forceDcbRender) window.forceDcbRender();
    if (submenu) {
      // SHIFT/Aux replace; everything else pops out.
      if (POPOUT_SUBMENUS.has(submenu)) {
        // DCBSubmenuButton.OnClick (DCBButton.cs:313-326) toggles the
        // submenu's Active state — re-clicking the parent CLOSES the popout.
        // Web port mirrors that: same id + same popout already open → close.
        if (this.popout === submenu && this.popoutAnchorId === id) {
          this.popout = null;
          this.popoutAnchorId = null;
          this._deselectBrite();
          this._deselectRange();
        } else {
          this.popout = submenu;
          this.popoutAnchorId = id;
        }
      } else if (submenu === "AUX" || submenu === "MAIN") {
        this.active = submenu;
        this.popout = null; this.popoutAnchorId = null;
        this._deselectBrite();
        this._deselectRange();
      } else {
        this.active = submenu;
      }
      this.render();
      return;
    }
    if (el.dataset.placeBtn) {
      // Place mode toggle - enter place mode or cancel
      const btnId = el.dataset.placeBtn;
      if (this.placeMode === btnId) {
        // Already in place mode, cancel
        this.placeMode = null;
        this.render();
      } else {
        // Enter place mode
        this.placeMode = btnId;
        this.emit("placeMode", btnId);
        this.render();
      }
      return;
    }
    if (el.dataset.mapStars != null) {
      // Dispatch by STARS map number; scope.js resolves to the live videoMaps entry.
      this.emit("mapToggle", +el.dataset.mapStars);
      // Update button appearance immediately
      this.render();
      return;
    }
    if (el.dataset.wx) {
      this.emit("wxToggle", +el.dataset.wx);
      requestAnimationFrame(() => this.render());
      return;
    }
    if (el.dataset.range) {
      // Range modal selection: click to toggle selection, scroll to adjust
      const rangeId = el.dataset.range;
      if (this.selectedRange === rangeId) {
        // Already selected, click again to deselect/save
        this._deselectRange();
      } else {
        // Select this range button (deselect any brite first)
        this._deselectBrite();
        this._snapshotAdjust("range");
        this.selectedRange = rangeId;
        this.selectedRangeEl = el;
        this._setupRangeSelection();
      }
      this.render();
      return;
    }
    if (el.dataset.brite) {
      // Brightness modal selection: click to toggle selection, scroll to adjust
      const briteId = el.dataset.brite;
      if (this.selectedBrite === briteId) {
        // Already selected, click again to deselect/save
        this._deselectBrite();
      } else {
        // Select this brightness button (deselect any range first)
        this._deselectRange();
        this._snapshotAdjust("brite");
        this.selectedBrite = briteId;
        this.selectedBriteEl = el;
        this._setupBriteSelection();
      }
      this.render();
      return;
    }
    if (el.dataset.csz) {
      this.emit("cszAdjust", el.dataset.csz, baseAdjust);
      requestAnimationFrame(() => this.render());
      return;
    }
    this.emit("numAdjust", id, baseAdjust);
  }
  _onClick(e) {
    e.preventDefault();
    e.stopPropagation();
const el = this._btn(e.target);
    this._handleButton(el, +1);
  }
  _onPopoutClick(e) {
    e.preventDefault();
    e.stopPropagation();
    this._skipRenderUntil = Date.now() + 150;
    const el = this._btn(e.target);
    this._handleButton(el, +1);
  }
  _onPopoutRClick(e) {
    e.preventDefault();
    e.stopPropagation();
    const el = this._btn(e.target);
    this._handleButton(el, -1);
  }
  _onPopoutWheel(e) {
    e.preventDefault();
    const el = this._btn(e.target);
    if (!el || el.dataset.disabled) return;
    const dir = e.deltaY < 0 ? +1 : -1;
    // Range only adjusts if already selected
    if (el.dataset.range) {
      if (this.selectedRange === el.dataset.range) {
        this.emit("rangeAdjust", el.dataset.range, dir);
      }
      return;
    }
    // Brightness only adjusts if already selected
    if (el.dataset.brite) {
      if (this.selectedBrite === el.dataset.brite) {
        this.emit("briteAdjust", el.dataset.brite, dir * 5);
      }
      return;
    }
    if (el.dataset.csz)   { this.emit("cszAdjust",   el.dataset.csz,   dir);     return; }
  }
  _onRClick(e) {
    e.preventDefault();
    e.stopPropagation();
    this._skipRenderUntil = Date.now() + 150;
    const el = this._btn(e.target);
    this._handleButton(el, -1);
  }
  _onWheel(e) {
    const el = this._btn(e.target);
    if (!el || el.dataset.disabled) return;
    e.preventDefault();
    e.stopPropagation();
    this._skipRenderUntil = Date.now() + 150;
    const dir = e.deltaY < 0 ? +1 : -1;
    // Range only adjusts if already selected
    if (el.dataset.range) {
      if (this.selectedRange === el.dataset.range) {
        this.emit("rangeAdjust", el.dataset.range, dir);
      }
      return;
    }
    // Brightness only adjusts if already selected
    if (el.dataset.brite) {
      if (this.selectedBrite === el.dataset.brite) {
        this.emit("briteAdjust", el.dataset.brite, dir * 5);
      }
      return;
    }
    if (el.dataset.csz)   { this.emit("cszAdjust",   el.dataset.csz,   dir);     return; }
    this.emit("numAdjust", el.dataset.id, dir);
  }

  // Esc is CLEAR (TI 6191.409 §2.5, p. 2-12) and backs out one level, innermost first:
  //   - an adjustment in progress is exited and "the corresponding parameter is returned to the
  //     value that was in place before adjustment began" (it used to keep the new value);
  //   - an armed PLACE CNTR / PLACE RR is cancelled;
  //   - a displayed submenu is removed;
  //   - with the auxiliary DCB up, "it is replaced by the Main DCB".
  // Selecting the button again still freezes the new value. preview.js clears the preview area
  // on the same keypress.
  escape() {
    if (this.selectedBrite || this.selectedRange) {
      this._restoreAdjust();
      this._deselectBrite(); this._deselectRange();
    } else if (this.placeMode) {
      this.placeMode = null;
    } else if (this.popout) {
      this.popout = null; this.popoutAnchorId = null;
    } else if (this.active === "AUX") {
      this.active = "MAIN";
    } else {
      return false;
    }
    this.render();
    return true;
  }
  _installEscape() {
    if (this._escapeKeyListener) return;
    this._escapeKeyListener = (e) => {
      if (e.key !== "Escape") return;
      if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA")) return;
      this.escape();
    };
    document.addEventListener("keydown", this._escapeKeyListener);
  }

  // The values an adjustment can change, saved when it begins so CLEAR can put them back.
  _snapshotAdjust(kind) {
    const p = this.state.prefSet;
    this._adjustSaved = kind === "range"
      ? { kind, Range: p.Range, RangeRingSpacing: p.RangeRingSpacing }
      : { kind, Brightness: Object.assign({}, p.Brightness) };
  }
  _restoreAdjust() {
    const s = this._adjustSaved, p = this.state.prefSet;
    this._adjustSaved = null;
    if (!s) return;
    if (s.kind === "range") { p.Range = s.Range; p.RangeRingSpacing = s.RangeRingSpacing; }
    else Object.assign(p.Brightness, s.Brightness);
    this.emit("adjustRestored", s.kind);
  }

  _setupBriteSelection() { this._installEscape(); }
  _setupRangeSelection() { this._installEscape(); }

  _deselectBrite() {
    this.selectedBrite = null;
    this.selectedBriteEl = null;
  }

  _deselectRange() {
    this.selectedRange = null;
    this.selectedRangeEl = null;
  }

  exitPlaceMode() {
    if (this.placeMode) {
      this.placeMode = null;
      this.render();
    }
  }
}

window.DCB = DCB;
