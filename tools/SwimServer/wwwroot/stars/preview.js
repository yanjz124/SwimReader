// ─────────────────────────────────────────────────────────────────────────────
// STARS Preview Area (PA) — Phase 5.
//
// Sources of truth:
//   • scope/RadarWindow.cs:1417-2900   — ProcessCommand giant switch
//   • scope/RadarWindow.cs:742-748     — PreviewArea + StatusArea label model
//   • scope/RadarWindow.cs:970-971     — KeyDown / KeyPress wiring
//   • scope/RadarWindow.cs:2920-2945   — PreviewArea render
//   • CRC docs § Command Reference     — full keybinding table & dot commands
//
// All keybindings here mirror the CRC table verbatim. F-key prefixes insert
// the command prefix into the preview buffer; subsequent keystrokes complete
// the command and Enter executes.
// ─────────────────────────────────────────────────────────────────────────────

const PA = {
  buffer: "",          // current preview-area input
  response: "",        // last system response shown to user
  responseColor: null,
  clickedPlane: null,  // the aircraft last left-clicked (for "+ click" commands)
  f7Initiated: false,  // true if current F prefix came from F7 key (not typed)
  caInitiated: false,  // true if the current "CA" came from the CA key (Ctrl+F11), not typed letters
  trkReadout: null,    // track shown by MULTI FUNC Z (§6.28), until Enter / CLR / a function key
  textReadout: null,   // emergency airport / bearing-range readout (§7.1-7.2), until Enter / CLR
  sigFirst: null,      // *F first slew point {lat, lon}, waiting for the second (§6.18)
  keyLabel: null,      // label a Table D-3 key put in the Preview area ("RANGE", "MAP", ...)
};

// STARS F-key prefixes — real STARS keyboards have dedicated function keys for
// these operations. CRC simulates them via F-key mappings, and DGScope's
// Window_KeyDown (RadarWindow.cs:3271-3450) wires each F-key to a KeyCode
// enum value (RadarWindow.cs:1395-1409). The preview text rendered for each
// KeyCode comes from GeneratePreviewString (RadarWindow.cs:3190-3240).
//
// Verified against WPF RadarWindow.cs Window_KeyDown (Preview.Add(e.Key), line
// 3433) + GeneratePreviewString (3190-3213). OpenTK Key.F1=10..F12=21, and the
// KeyCode enum values alias those F-key codes, so the physical key → preview is:
//   F1  — Beacon Code Readout (hold-to-show, no prefix inserted)
//   F3  — INIT CNTL  → "IC"  (InitCntl=12=F3)
//   F4  — TERM CNTL  → "TC"  (TermCntl=13=F4)
//   F5  — HND OFF    → "HO"  (HndOff=14=F5)
//   F6  — VFR PLAN   → "VP"  (VP=15=F6)
//   F7  — MULTI FUNC → "F"   (MultiFunc=16=F7)
//   F9  — FLT DATA   → "FD"  (FltData=18=F9)
//   Ctrl+F11 — CA    → "CA" (§7.9-7.17, §8.1-8.2; the TCW has CA in the F11 slot, but F11 keeps the CRC layout)
//   F12 — SIGN ON    → "SIGN ON" (as in DGScope; the owner's choice, KNOWN-DEVIATIONS G24)
//   Insert — SIGN ON → "SIGN ON" too (TI 6191.409 Table D-2)
//   Shift+F12 — AR   → "AR" (restriction areas, workstation notes; Table D-1 has AR on plain F12)
// F2 and F11 (plain) are NOT STARS preview prefixes (no GeneratePreviewString case).
//
// NOTE: previous ERAM-style mappings (QF, QP, QX, QZ, QU, QL, QQ, QB, QS) were
// wrong - those are ERAM commands, NOT STARS. Removed entirely.
const FKEY_PREFIX = {
  F3:  "IC",
  F4:  "TC",
  F5:  "HO",
  F6:  "VP",   // was "FD" — corrected (VP=15=F6)
  F7:  "F",
  F9:  "FD",   // was "VP" — corrected (FltData=18=F9)
  F12: "SIGN ON",    // DGScope's key, kept by the owner (G24); TCP typed on the next line
  Insert: "SIGN ON", // TI 6191.409 Table D-2: the manual's SIGN ON key
  "Shift+F12": "AR", // Table D-1 has AR on F12, which is SIGN ON here
};

// Ctrl+F-key bindings per CRC docs.
//   Ctrl+F1: Re-center scope
//   Ctrl+F2: Open MAPS submenu
//   Ctrl+F3: Open BRITE submenu
//   Ctrl+F7: Toggle DCB menu position
//   Ctrl+F8: Toggle DCB visible
const FKEY_CTRL_ACTION = {
  F1: "recenter",
  F2: "open-maps",
  F3: "open-brite",
  F7: "dcb-position",
  F8: "dcb-visible",
};

// TI 6191.409 Appendix D, Table D-3 (p. D-4): the TCW keys a PC (non-SUN) keyboard reaches
// through Shift+F-keys and the navigation block. A `label` key puts its Table D-3 "On-screen
// Label" in the Preview area, like the F-keys, and the typed rest runs on Enter; an `act` key
// acts at once. F1-F11 without Shift keep the CRC layout (KNOWN-DEVIATIONS G25).
const RPO_KEYS = {
  "Shift+F1":  { act: "core" },      // CORE: same as MULTI FUNC I * (§4.9.2, p. 4-49)
  "Shift+F2":  { label: "SITE" },    // §4.2.1, p. 4-23
  "Shift+F3":  { label: "WX" },      // §4.6, p. 4-42
  "Shift+F4":  { act: "mode" },      // MODE: grayed on our DCB, so ILL FNCT
  "Shift+F5":  { act: "brite" },     // §4.10, p. 4-72: opens the BRITE submenu
  "Shift+F6":  { label: "LDR" },     // §4.14.3, p. 4-95
  "Shift+F8":  { act: "charsize" },  // §4.9.1, p. 4-47: opens the CHAR SIZE submenu
  "Shift+F9":  { label: "PREF" },    // §4.1.3, p. 4-10
  "Shift+F10": { label: "RR" },      // §6.1.1, p. 6-8
  PageUp:      { label: "MAP" },     // §4.5.1, p. 4-37
  PageDown:    { label: "RANGE" },   // §4.4.1, p. 4-33
  Home:        { act: "cntr" },      // §4.4.3, p. 4-35
  Delete:      { act: "clear" },     // §2.5, p. 2-12: CLEAR
  Pause:       { label: "TG" },      // TGT GEN, Table 2-4
  PrintScreen: { label: "RD" },      // F13, coordination messages (Table 2-4, §5.2)
};
function rpoKeyName(e) {
  if (e.ctrlKey || e.altKey || e.metaKey) return null;
  if (/^F\d+$/.test(e.key)) return e.shiftKey ? "Shift+" + e.key : null;
  return e.shiftKey ? null : e.key;
}
function openPopout(id) {
  if (!window.dcb) return;
  window.dcb.openSubmenu(id);
}
// Put a key's on-screen label in the Preview area; the typed rest runs on Enter.
function startLabel(label) {
  window.StarsRestrict?.cancel();
  PA.fpReadout = null; PA.trkReadout = null;
  PA.textReadout = null; PA.sigFirst = null; window.StarsEmergency?.reset();
  PA.response = "";
  PA.buffer = label + "\n";
  PA.keyLabel = label;
  PA.f7Initiated = false; PA.caInitiated = false;
  refreshPreview();
}
// Returns true when the key was one of Table D-3's.
function handleRpoKey(e) {
  const name = rpoKeyName(e);
  const k = name && RPO_KEYS[name];
  if (!k) return false;
  e.preventDefault();
  if (k.label) { startLabel(k.label); return true; }
  switch (k.act) {
    case "core":     clearPreviewAndTools(); break;
    case "clear":    window.dcb?.escape(); clearPreviewAndTools(); break;
    case "mode":     setResponse("ILL FNCT"); break;
    case "brite":    openPopout("BRITE"); break;
    case "charsize": openPopout("CHARSIZE"); break;
    case "cntr":     window.handleDcbClick?.("OFF_CNTR"); break;
  }
  return true;
}

// ── Wiring ──────────────────────────────────────────────────────────────────
function mountPreview() {
  // Preview area + status area DOM (positioned per PrefSet.PreviewAreaLocation
  // in the WPF; web port renders bottom-left for now — exact corner is
  // user-configurable via dot command later).
  const pa = document.createElement("div");
  pa.id = "mca";
  pa.style.cssText = `
    position:fixed; left:20px; top:360px;
    background:transparent; color:#0f0;
    font-family:FixedDemiBold, ui-monospace, monospace; font-size:13px;
    padding:4px 8px; min-width:240px;
    z-index:18;
    white-space:pre; line-height:1.3;
  `;
  document.body.appendChild(pa);

  // Restore saved PreviewAreaLocation if profile/localStorage has one.
  // DGScope cs:2960 anchors LocationF as BOTTOM-LEFT (Y - SizeF.Height), so
  // translate to CSS top-left by waiting for the first render to get height.
  const savedPL = window.prefSet && window.prefSet.PreviewAreaLocation;
  if (savedPL && typeof savedPL.X === "number") {
    pa.style.left = savedPL.X + "px";
    requestAnimationFrame(() => {
      const h = pa.getBoundingClientRect().height || 0;
      pa.style.top = (savedPL.Y - h) + "px";
      pa.dataset.userMoved = "1";  // suppress SSA auto-pin below SSA
    });
  }

  // Shift+drag to move the preview area (its default is below the SSA). Plain
  // clicks pass through so they don't interfere with scope commands.
  {
    let dragging = false, ox = 0, oy = 0;
    pa.addEventListener("mousedown", (e) => {
      if (e.button !== 0 || !e.shiftKey) return;
      const r = pa.getBoundingClientRect();
      dragging = true; ox = e.clientX - r.left; oy = e.clientY - r.top;
      pa.dataset.userMoved = "1"; e.preventDefault();
    });
    window.addEventListener("mousemove", (e) => {
      if (!dragging) return;
      pa.style.left = (e.clientX - ox) + "px";
      pa.style.top = (e.clientY - oy) + "px";
      pa.style.bottom = "auto";
      // PrefSet uses PreviewAreaLocation (cs:STARS/PrefSet.cs:20), and DGScope
      // anchors it BOTTOM-LEFT (RadarWindow.cs:2960 — LocationF = Location.Y -
      // SizeF.Height). Save as bottom-left so a profile/localStorage reload
      // restores the same visible position.
      if (window.prefSet) {
        const h = pa.getBoundingClientRect().height || 0;
        window.prefSet.PreviewAreaLocation = {
          X: e.clientX - ox,
          Y: e.clientY - oy + h,
        };
      }
    });
    window.addEventListener("mouseup", () => { dragging = false; });
  }

  document.addEventListener("keydown", onKeyDown);
  // A displayed flight plan follows changes to the plan (§5.7.1 Results).
  setInterval(() => { if (PA.fpReadout || PA.trkReadout) refreshPreview(); }, 1000);
  // F1 release - clear hold-to-show-all-callsigns (RadarWindow.cs:3444-3450).
  document.addEventListener("keyup", (e) => {
    if (e.key === "F1") window.showAllCallsigns = false;
    if (e.key === "PrintScreen" && !(e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA"))) handleRpoKey(e);
  });
  // End = MIN key (CRC Table 17). It inserts "MIN" into the preview area; the
  // tool itself runs from executeCommand: MIN + slew track 1 arms, MIN + slew
  // track 2 commits the pair (RadarWindow.cs:2579-2605), MIN + Enter with no
  // track clears every min-sep line. This used to act on PA.clickedPlane at
  // the moment End was pressed — a plane remembered from whatever was clicked
  // last — so the "no track = clear all" branch was unreachable after the
  // first click of the session.
  document.addEventListener("keydown", (e) => {
    if (e.key !== "End") return;
    if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA")) return;
    e.preventDefault();
    PA.buffer = "MIN";
    PA.f7Initiated = false; PA.caInitiated = false;
    refreshPreview();
  });
  refreshPreview();
}

function refreshPreview() {
  const el = document.getElementById("mca");
  if (!el) return;
  // RenderPreview — RadarWindow.cs:2949-2961. Priority:
  //   1. previewmessage set, not expired, buffer empty → message  (cs:2954-2955)
  //   2. else → GeneratePreviewString(Preview)                    (cs:2957)
  //   Color = AdjustedColor(DataBlockColor, FullDataBlocks)       (cs:2959)
  //   Font  = standard scope font                                  (cs:2956)
  // Readout area (up to 3 lines) over the preview display area, TI 6191.409 Rev 30 Figure 2-25. A flight
  // plan shown by MULTI FUNC D stays up, updated as the plan changes, until Enter / CLR erases it.
  if (PA.fpReadout) {
    const fp = window.flightPlans?.get(PA.fpReadout);
    if (fp && fp.Callsign) PA.fpReadoutText = formatFlightPlanReadout(fp);   // terminated: keep last text
  }
  if (PA.trkReadout) {
    const t = tracks.get(PA.trkReadout);
    if (t) PA.trkReadoutText = formatTrackData(t);   // dropped: keep last text (§6.28 Results)
  }
  const readout = PA.trkReadout ? (PA.trkReadoutText || "")
                : PA.fpReadout ? (PA.fpReadoutText || "")
                : PA.textReadout ? PA.textReadout
                : (PA.response && PA.buffer ? PA.response : "");
  if (PA.response && !PA.buffer) el.textContent = PA.response;
  else el.textContent = (readout ? readout + "\n" : "") + PA.buffer + " ";
  if (window.prefSet) {
    // FullDataBlocks brightness per cs:2959 — was reading the collapsed
    // DataBlock alias before the cac9cf9 split which is now wrong.
    const b = (window.prefSet.Brightness.FullDataBlocks ?? 100) / 100;
    el.style.color = `rgb(0, ${(255 * b) | 0}, 0)`;
    // DGScope uses the scope's standard Font (typically DataBlock CharSize);
    // Lists fontsize is for the SSA list area, not the preview.
    el.style.fontSize = (window.prefSet.CharSize?.DataBlock ?? 14) + "px";
  }
}

function onKeyDown(e) {
  // Ignore typing inside text inputs (none currently, but defensive).
  if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA")) return;

  // F11 stays the browser's fullscreen toggle: the user kept CRC's F1-F11 layout
  // (KNOWN-DEVIATIONS G25), which leaves F11 alone. The CA key is Ctrl+F11 instead (below).
  if (e.key === "F11" && !e.ctrlKey) return;

  // Table D-3 keys first: Shift+F3 must not fall through to plain F3. Print Screen is taken on
  // keyup (Windows does not deliver its keydown to the page).
  if (e.key !== "PrintScreen" && handleRpoKey(e)) return;

  // STARS F-key handling per CRC docs / RadarWindow.cs Window_KeyDown.
  if (e.key && /^(F\d+|Insert)$/.test(e.key)) {
    e.preventDefault();
    const k = e.key === "Insert" ? "Insert" : e.key.toUpperCase();
    // Ctrl+F-keys are scope-control shortcuts, not preview prefixes.
    if (e.ctrlKey && k === "F11") {
      // CA key (TI 6191.409 §7.9-7.17, §8.1-8.2). The TCW keyboard has CA in the F11 slot, but
      // the CRC layout kept here leaves F11 to the browser, so it is Ctrl+F11.
      window.StarsRestrict?.cancel();
      PA.fpReadout = null; PA.trkReadout = null;
      PA.buffer = "CA"; PA.f7Initiated = false; PA.caInitiated = true;
      refreshPreview();
      return;
    }
    if (e.ctrlKey) {
      // Ctrl+Shift+F1 → RECENTER prompt (cs:3591); Ctrl+F9 → range-ring entry (cs:3604-3606).
      if (k === "F1" && e.shiftKey) { PA.buffer = "RECENTER "; refreshPreview(); return; }
      if (k === "F9") { PA.buffer = "RR "; refreshPreview(); return; }
      const action = FKEY_CTRL_ACTION[k];
      if (!action) return;
      if (action === "recenter" && typeof window.recenterScope === "function") {
        window.recenterScope();
      } else if (action === "open-maps" && e.shiftKey) {
        window.toggleMapSelector?.();      // ours: the checklist of every map, DGScope's Ctrl+F2
      } else if (action === "open-maps") {
        // CRC's <MAPS> key: opens the MAPS submenu, and <MAPS>(###)<ENTER> toggles a map.
        openPopout("MAPS");
        startLabel("MAP");
      } else if (action === "open-brite") {
        openPopout("BRITE");
      } else if (action === "dcb-visible" && window.prefSet) {
        window.prefSet.DCBVisible = !window.prefSet.DCBVisible;
        const root = document.getElementById("dcb");
        if (root) root.style.display = window.prefSet.DCBVisible ? "flex" : "none";
        if (window.dcb) window.dcb.render();
        if (window.pushUrlState) window.pushUrlState();
        if (window.saveDCBVisibilityToSession) window.saveDCBVisibilityToSession();
      }
      return;
    }
    // F1 is hold-to-show-all-callsigns - no preview prefix (RadarWindow.cs:3421).
    // Just clear preview and set the flag.
    if (k === "F1") {
      window.showAllCallsigns = true;
      return;
    }
    // Other F-keys insert the STARS preview text from the KeyCode table.
    const prefix = FKEY_PREFIX[k === "F12" && e.shiftKey ? "Shift+F12" : k];
    if (prefix) {
      window.StarsRestrict?.cancel();
      PA.fpReadout = null; PA.trkReadout = null;      // selecting a function key clears the readout (§6.28 Results)
      PA.textReadout = null; PA.sigFirst = null; window.StarsEmergency?.reset();
      // DGScope GeneratePreviewString emits "<prefix>\r\n" — the readout sits on
      // its own line and the typed value goes on the next (e.g. "SIGN ON" then
      // "1N"). EXCEPT F7 multifunction, whose subcommand concatenates into one
      // token ("F" + "2ATPAE" → "F2ATPAE"); whitespace there would break parsing.
      PA.buffer = (prefix === "F") ? prefix : prefix + "\n";
      PA.f7Initiated = prefix === "F";
      PA.caInitiated = false;
      PA.keyLabel = null;
      refreshPreview();
    }
    return;
  }

  if (e.key === "Enter") {
    e.preventDefault();
    // §5.7.1: once a flight plan is shown, Enter erases it.
    if ((PA.fpReadout || PA.trkReadout) && !PA.buffer.trim()) { PA.fpReadout = null; PA.trkReadout = null; refreshPreview(); return; }
    // §7.2 step 6: Enter shows the next closest emergency airport, NOT FOUND after the last.
    const SE = window.StarsEmergency;
    if (!PA.buffer.trim() && SE?.state.results.length) {
      const t = SE.next();
      PA.textReadout = t;
      if (t == null) setResponse("NOT FOUND"); else refreshPreview();
      return;
    }
    if (PA.textReadout && !PA.buffer.trim()) { PA.textReadout = null; refreshPreview(); return; }
    PA.fpReadout = null; PA.trkReadout = null;      // a new command replaces the readout (F D sets it again)
    PA.textReadout = null; SE?.reset();
    // Enter never carries a slewed track: DGScope's enter path runs ProcessCommand
    // with clickedplane = false. Passing the last-clicked plane here turned every
    // "clear all" form (*T, MIN, **J …) into a per-track action on a stale target.
    const r = executeCommand(PA.buffer.trim(), { clickedPlane: null, enter: true });
    if (r !== "keep") { PA.buffer = ""; PA.f7Initiated = false; PA.caInitiated = false; PA.keyLabel = null; }
    refreshPreview();
    return;
  }
  if (e.key === "Escape") {
    e.preventDefault();
    clearPreviewAndTools();
    return;
  }
  if (e.key === "Backspace") {
    e.preventDefault();
    // If F7-initiated and buffer is just "F", don't delete it (only Escape clears)
    if ((PA.f7Initiated && PA.buffer === "F") || (PA.caInitiated && PA.buffer === "CA")) {
      return;
    }
    PA.buffer = PA.buffer.slice(0, -1);
    refreshPreview();
    return;
  }
  // Ctrl+Q = toggle global QuickLook (RadarWindow.cs:3308-3310 — inside the
  // `if (e.Control)` block, so this is Ctrl+Q, not bare Q).
  if (e.ctrlKey && !e.shiftKey && e.key && e.key.toUpperCase() === "Q") {
    e.preventDefault();
    if (window.prefSet) window.prefSet.QuickLookAll = !window.prefSet.QuickLookAll;
    refreshPreview();
    return;
  }
  // Printable
  if (e.key.length === 1) {
    e.preventDefault();
    // Table 2-21: more than 32 characters on one preview input line answers CAPACITY.
    const curLine = PA.buffer.slice(PA.buffer.lastIndexOf("\n") + 1);
    if (curLine.length >= 32) {
      PA.response = "CAPACITY";
      refreshPreview();
      setTimeout(() => { if (PA.response === "CAPACITY") { PA.response = ""; refreshPreview(); } }, 5000);
      return;
    }
    PA.buffer += e.key.toUpperCase();
    refreshPreview();
    return;
  }
}

// ── Command execution ──────────────────────────────────────────────────────
//
// Strict port of scope/RadarWindow.cs ProcessCommand (lines 1417-2900). Every
// branch cites its WPF line. ERAM-style Q-prefixes from earlier phases are
// removed entirely - those were wrong, STARS commands look nothing like ERAM.
//
// LEADER-DIRECTION KEY MAP (per RadarWindow.cs:1505-1593, numeric keypad):
//   1=NW   2=N   3=NE         (InvertKeyboard swaps 1/7, 2/8, 3/9)
//   4=W    5=clear  6=E
//   7=SW   8=S   9=SE
//
// PREVIEW MESSAGES (WPF DisplayPreviewMessage strings, RadarWindow.cs):
//   "ILL TRK"   — illegal action on track (not owned, pending handoff)
//   "ILL FNCT"  — illegal function (no TPA, ATPA not active, etc.)
//   "ILL POS"   — illegal position (empty TCP, etc.)
//   "ILL VOL"   — illegal volume (ATPA volume not found)
//   "FORMAT"    — bad command format
//   "NO FLIGHT" — no clicked aircraft for command
//   "NO TRK"    — no track (similar to ILL TRK)
//   "NO CHANGE" — state already matches requested
//
// IMPORTANT: This is a partial port. Sections marked TODO(test-in-crc) need
// you to test the WPF/CRC behavior so we can match it exactly.

// Esc / CLR: empty the preview area, drop any readout still on screen, and
// abandon a tool that is waiting for its second slew (an open *T line that
// follows the cursor, an armed MIN pair). Without this an open range/bearing
// line could only be finished, never cancelled.
function clearPreviewAndTools() {
  PA.buffer = "";
  PA.response = "";
  PA.fpReadout = null; PA.trkReadout = null;
  PA.textReadout = null; PA.sigFirst = null;
  PA.f7Initiated = false; PA.caInitiated = false;
  PA.clickedPlane = null;
  PA.keyLabel = null;
  window.StarsEmergency?.clearMarkers();
  cancelPendingTools();
  window.StarsRestrict?.cancel();
  if (window.starsState) window.starsState.findMarker = null;   // Esc also drops a .find highlight
  refreshPreview();
}
function cancelPendingTools() {
  const st = window.starsState;
  if (!st) return;
  if (st.tempLine) {
    const rbls = st.rangeBearingLines || [];
    const i = rbls.indexOf(st.tempLine);
    if (i >= 0 && !st.tempLine.endPlane && !st.tempLine.end) rbls.splice(i, 1);
    st.tempLine = null;
  }
  st.tempMinSep = null;
  window.StarsEmergency?.reset();      // a * slew waiting for its second point
}

function setResponse(msg, seconds = 5) {
  // DisplayPreviewMessage (RadarWindow.cs:2935-2940): store message + expiry and
  // CLEAR the typed buffer (cs:2937) — the readout replaces the buffer. Default
  // expiry 5s (some call-sites override to 10s/30s).
  PA.response = msg;
  PA.buffer = "";
  refreshPreview();
  setTimeout(() => {
    if (PA.response === msg) { PA.response = ""; refreshPreview(); }
  }, seconds * 1000);
}

// CA key commands, TI 6191.409 §7.9-7.13, §7.17, §8.1-8.2. The rules live in cainhib.js; this
// resolves tracks and owners against the scope. Local to this scope: nothing is sent to the feed.
function cmdConflictAlert(rest, clicked, enter) {
  const CI = window.StarsCaInhibit;
  if (!CI) return;
  const fpOf = g => trackToFp.get(g) || trackToFp.get(String(g));
  const trackOf = g => tracks.get(g) ?? tracks.get(String(g));
  const owned = g => {
    const t = trackOf(g);
    return !!t && !illTrk(t, fpOf(t.Guid));
  };
  const find = tok => {
    const up = tok.toUpperCase();
    const byId = [...tracks.values()].filter(t => (fpOf(t.Guid)?.Callsign || "").trim().toUpperCase() === up);
    if (byId.length > 1) return { err: "DUP ID" };
    if (byId.length === 1) return { guid: String(byId[0].Guid) };
    if (/^[0-7]{4}$/.test(up)) {
      const byBcn = [...tracks.values()].filter(t => (t.Squawk || "").trim() === up);
      if (byBcn.length > 1) return { err: "DUP BCN" };
      if (byBcn.length === 1) return { guid: String(byBcn[0].Guid) };
    }
    return null;
  };
  // The TCP's default airport is adaptation; ours is the zone airport nearest the scope's center.
  const defaultApt = () => {
    const c = prefSet.ScreenCenterPoint;
    let best = null, bd = Infinity;
    for (const [apt, z] of Object.entries(CI.state.zoneList || {})) {
      if (!c) return apt;
      const d = (z.Lat - c.Latitude) ** 2 + ((z.Lon - c.Longitude) * Math.cos(c.Latitude * Math.PI / 180)) ** 2;
      if (d < bd) { bd = d; best = apt; }
    }
    return best;
  };
  const r = CI.command({
    rest, enter, clicked: clicked ? String(clicked.Guid) : null,
    raw: window.caPairsRaw || [], owned, find, defaultApt,
  });
  if (r.response) setResponse(r.response);
  if (r.move) {                                                 // §4.9.10 CA Q Q <slew>
    const m = window.mouseScreen?.();
    if (m) prefSet.CaZoneListLocation = { X: m.x, Y: m.y };
  }
  window.starsApplyCaPairs?.();
  window.refreshSsa?.();
}

// Hospital list rows come from the server; draw the list once they are in.
function loadHospitalList() {
  const c = window.starsState?.facilityLocation;
  window.StarsEmergency?.loadHospitals(c ? { lat: c.Latitude, lon: c.Longitude } : null)
    .then(() => window.refreshSsa?.()).catch(() => {});
}


// Map keypad digit 1-9 to LeaderDirection, honoring InvertKeyboard.
// Source: RadarWindow.cs:1505-1593.
function leaderDirFromDigit(d, invert = false) {
  if (d === "5") return null;   // 5 = clear
  if (d === "4") return "W";
  if (d === "6") return "E";
  if (d === "1") return invert ? "SW" : "NW";
  if (d === "2") return invert ? "S"  : "N";
  if (d === "3") return invert ? "SE" : "NE";
  if (d === "7") return invert ? "NW" : "SW";
  if (d === "8") return invert ? "N"  : "S";
  if (d === "9") return invert ? "NE" : "SE";
  return undefined;
}

// Precondition (RadarWindow.cs:1608, 2426): ILL TRK if a handoff is pending OR
// the track's controlling position isn't mine. DGScope tests PositionInd; our
// feed carries that controlling sector in fp.Owner. Empty/other owner = not mine
// (so an unsigned-on observer can't manipulate owned tracks — sign on first).
function illTrk(plane, fp) {
  if (!fp) return true;
  if (fp.PendingHandoff) return true;
  const me = (window.ownTcp && window.ownTcp()) || "";
  if ((fp.Owner || "") !== me) return true;
  return false;
}

// Execute a command string. `clickedPlane` is the aircraft last left-clicked
// (or null). `enter` distinguishes Enter-pressed (true) from click-executed
// (false) - matches the WPF `enter` flag (RadarWindow.cs:1421-1431).
function executeCommand(line, opts = {}) {
  // The slewed track for THIS command only. Never fall back to a plane remembered
  // from an earlier click — see the Enter handler.
  const clicked = opts.clickedPlane || null;
  const clickedplane = clicked != null;
  const enter = opts.enter !== false;     // default = Enter-key path

  // Implied command on aircraft click with empty buffer.
  // Full priority chain from ProcessImpliedCommand (RadarWindow.cs:2688-2769).
  if (!line && clickedplane) {
    return processImplied(clicked);
  }
  if (!line) return;

  // AR (Shift+F12): restriction areas and workstation notes, TI 6191.409 §6.6 and §6.15. The text
  // after the AR readout line goes to restrict.js whole, line breaks included.
  if (/^AR(\n|$)/.test(line)) {
    return window.StarsRestrict?.command(line.slice(2), {
      clicked, enter, geo: (!enter && !clickedplane) ? opts_mapGeo() : null,
    });
  }

  // CA key (F11): conflict alert inhibit / MCI suppression (cainhib.js).
  if (PA.caInitiated && line.startsWith("CA")) {
    return cmdConflictAlert(line.slice(2), clicked, enter);
  }

  // Parse: WPF splits on space char. Each `keys[i]` is a token; keys[0] is
  // the verb. RadarWindow.cs:1453-1481.
  const parts = line.split(/\s+/);
  const keys = parts.map(s => s.split(""));
  const first = keys[0]?.[0];
  if (first == null) return;

  // ── Dot commands (CRC Table 39) ────────────────────────────────────────
  //   .find <fix>     highlight an airport, navaid or fix
  //   .center <fix>   center the display on it
  //   .rings <fix>    center the range rings on it
  // These had no handler at all: ".FIND KDCA" fell through to the slew catch-all and did nothing.
  // Typed with or without a space after the verb isn't distinguished by CRC; we require the space.
  if (first === "." && keys[0].length > 1) {
    const verb = parts[0].toUpperCase();
    const ident = parts.slice(1).join("").toUpperCase();
    if (verb === ".FIND" || verb === ".CENTER" || verb === ".RINGS") {
      if (!ident) { setResponse("FORMAT"); return; }
      resolveStarsWaypoint(ident).then(wp => {
        if (!wp) { setResponse("ILL FIX"); return; }
        if (verb === ".FIND") {
          window.starsState.findMarker = { id: ident, lat: wp.lat, lon: wp.lon, until: Date.now() + 30000 };
        } else if (verb === ".CENTER") {
          prefSet.ScreenCenterPoint = { Latitude: wp.lat, Longitude: wp.lon };
          window.afterPrefChange?.();
        } else {
          prefSet.RangeRingLocation = { Latitude: wp.lat, Longitude: wp.lon };
          prefSet.RangeRingsCentered = false;
          window.afterPrefChange?.();
        }
      });
      return;
    }
    // .autotrack (CRC Table 39) starts tracks on departure under your TCP. Track ownership here is the
    // live facility's, from TAIS, so there is nothing to take control of: answered, not acted on.
    if (verb === ".AUTOTRACK") { setResponse("ILL FNCT"); return; }
  }

  // ── MIN (End key) — minimum separation tool (RadarWindow.cs:2579-2605) ──
  if (parts[0] === "MIN") {
    const st = window.starsState;
    const ms = st.minSeps ||= [];
    if (clickedplane) {
      if (!st.tempMinSep) { st.tempMinSep = { plane1: clicked, plane2: null }; return "keep"; }
      if (st.tempMinSep.plane1 === clicked) return "keep";      // same track twice: wait for the other one
      ms.push({ plane1: st.tempMinSep.plane1, plane2: clicked });
      st.tempMinSep = null;
      return;
    }
    if (enter) { ms.length = 0; st.tempMinSep = null; }
    return;
  }

  // ── Single-digit leader direction on clicked target (1505-1593) ─────────
  if (keys[0].length === 1 && /^[1-9]$/.test(first)) {
    if (!clickedplane) return;
    const dir = leaderDirFromDigit(first, prefSet?.InvertKeyboard);
    if (dir !== undefined) clicked._leaderOverride = dir;
    return;
  }

  // F3/F5/F6/F9 (IC/HO/VP/FD) are NO-OPS in DGScope ProcessCommand (F3 body is
  // commented out at 1595-1603; F5/F6/F9 have no case → fall to default with a
  // single enum token = no effect). Return so the typed prefix can't be treated
  // as a 2-char handoff/scratchpad on a clicked plane.
  // MULTI FUNC (F7) + D types the same two letters as the F9 prefix, so only a non-F7 "FD" is F9.
  if (["IC", "HO", "VP", "FD"].includes(keys[0].join("")) && !(PA.f7Initiated && keys[0].join("") === "FD")) return;

  // ── F4 + clicked plane = drop flight plan (1604-1622) ───────────────────
  // (F4 here means the token was parsed as F4 KeyCode literal; in our port
  // the user gets here by typing 'TC' after pressing F4. We accept both.)
  if (first === "T" && keys[0].length === 2 && keys[0][1] === "C") {
    if (!clickedplane) { setResponse("NO FLIGHT"); return; }
    const fp = trackToFp.get(clicked.Guid);
    if (illTrk(clicked, fp)) { setResponse("ILL TRK"); return; }   // cs:1608
    // DeleteFP — terminate the flight-plan association (keep the radar track).
    if (fp) { fp.Owner = null; fp.Callsign = null; fp.AircraftType = null; trackToFp.delete(clicked.Guid); }
    // Share the drop: DeletionUpdate (cs:1615 FpDeleted → Plane_FpDeleted).
    window.sendFpUpdate?.(clicked.Guid, { UpdateType: 2 });
    return;
  }

  // ── F12 SIGN ON (cs:1623-1635) — set ThisPositionIndicator ──
  // DGScope reads keys[0] (the F12 KeyCode token + the TCP string the user
  // typed after it). KeyCode.SignOn renders as "SIGN ON\r\n" in the
  // preview area (GeneratePreviewString cs:3208-3210), so by the time the
  // line reaches us it looks like  "SIGN ON" + "\n" + "<tcp>"  or, after
  // Enter joins the lines via the executeCommand path,  "SIGN ON TCP".
  // The plain "SIGN ON*" form clears the position.  No invented ".SO"
  // shorthand and no preview echo — DGScope doesn't echo either.
  {
    const so = line.trim().match(/^SIGN\s+ON\s*(\S*)$/i);
    if (so) {
      const tcp = so[1].toUpperCase();
      window.setOwnTcp?.(tcp === "*" ? "" : tcp);
      return;
    }
  }

  // ── '*' splat commands (1636-1893) ──────────────────────────────────────
  if (first === "*") {
    return processSplat(keys[0], parts, clicked, clickedplane, enter);
  }

  // ── '.' clear scratchpad #1 on clicked plane (1894-1909) ────────────────
  if (first === "." && keys[0].length === 1 && clickedplane) {
    const fp = trackToFp.get(clicked.Guid);
    if (illTrk(clicked, fp)) { setResponse("ILL TRK"); return; }
    if (fp) fp.Scratchpad1 = "";
    window.sendFpUpdate?.(clicked.Guid, { Scratchpad1: "" });
    return;
  }

  // ── '+' clear scratchpad #2 on clicked plane (1910-1925) ────────────────
  if (first === "+" && keys[0].length === 1 && clickedplane) {
    const fp = trackToFp.get(clicked.Guid);
    if (illTrk(clicked, fp)) { setResponse("ILL TRK"); return; }
    if (fp) fp.Scratchpad2 = "";
    window.sendFpUpdate?.(clicked.Guid, { Scratchpad2: "" });
    return;
  }

  // ── F7 multifunction tree (1926-2577) ───────────────────────────────────
  // Multifunction commands only work if F was initiated via F7, not typed directly.
  if (first === "F" && (keys[0].length >= 2 || parts.length >= 2)) {
    if (PA.f7Initiated) {
      return processMultifunction(keys[0], parts, clicked, clickedplane, enter);
    }
    // Typed F without F7 is not a valid command
    setResponse("FORMAT");
    return;
  }

  // ── KeyCode commands the user can type explicitly ──────────────────────
  // Table D-3 keys (handleRpoKey): the label the key put in the Preview area picks the command.
  // Keyed on PA.keyLabel so that typing the same letters without the key changes nothing.
  if (enter && PA.keyLabel && parts[0] === PA.keyLabel) {
    const arg = parts.slice(1).join("");
    switch (PA.keyLabel) {
      case "RANGE": return cmdRange(arg);
      case "MAP":   return cmdMap(arg);
      case "LDR":   return cmdLeaderLength(arg);
      case "SITE":  return cmdSite(arg);
      // No preference sets (the DCB PREF button is grayed), target generator or
      // coordination messages here.
      case "PREF": case "TG": case "RD": setResponse("ILL FNCT"); return;
    }
  }
  if (parts[0] === "RR")       return cmdRangeRings(parts);       // 2528-2541
  if (enter && /^WX/.test(parts[0])) return cmdWeather(parts.join("")); // TI 6191.409 §4.6
  if (parts[0] === "RECENTER") return cmdRecenter(parts);         // 2558-2577

  // ── Implied quick look: owner's TCP [+] Enter (TI 6191.410 p. 9; 409 §6.13.11-12) ─────────
  // Another owner's TCP toggles quick look of its tracks (with + they show as FDBs); this
  // position's own TCP lists what is quick looked. There is no bare "Q" form: DGScope's
  // Q<pos> is MULTI FUNC Q on a real keyboard, which processMultifunction handles.
  if (enter && !clickedplane && parts.length === 1 && /^\d[A-Z]\+?$/.test(parts[0])) {
    const plus = parts[0].endsWith("+");
    const pos = plus ? parts[0].slice(0, -1) : parts[0];
    const ql = (prefSet.QuickLookedTCPs ||= []);
    if (pos === (window.ownTcp?.() || "").trim().toUpperCase()) {
      if (plus) { setResponse("FORMAT"); return; }
      setResponse(ql.length ? "QL " + ql.join(" ") : "QL");
      return;
    }
    const i = ql.indexOf(pos), ip = ql.indexOf(pos + "+");
    if (plus) {
      if (i >= 0) ql.splice(i, 1);
      if (ip >= 0) ql.splice(ql.indexOf(pos + "+"), 1); else ql.push(pos + "+");
    } else {
      if (i >= 0) ql.splice(i, 1);
      else if (ip >= 0) ql.splice(ip, 1);
      else ql.push(pos);
    }
    window.refreshSsa?.();
    return;
  }

  // ── Default catchall on clicked plane (cs:2606-2683) ───────────────────
  if (clickedplane && keys[0].length >= 2 && keys[0].length <= 9 && parts.length <= 2) {
    return cmdDefaultClickedPlane(line, clicked);
  }

  // Not a command: STARS answers FORMAT (TI 6191.409 §2.15 response messages). DGScope
  // silently did nothing here.
  setResponse("FORMAT");
}

// Resolve a STARS waypoint (fix / navaid / airport) to lat/lon for RBL anchoring, on demand.
// Cached in window.starsWaypoints; misses hit the server's NASR lookup (/api/nasr/find/{ident}).
async function resolveStarsWaypoint(id) {
  id = String(id || "").trim().toUpperCase();
  if (!id) return null;
  window.starsWaypoints ||= [];
  const cached = window.starsWaypoints.find(w => w.id === id);
  if (cached) return cached;
  try {
    const r = await fetch(`/api/nasr/find/${encodeURIComponent(id)}`);
    if (!r.ok) return null;
    const d = await r.json();
    if (d && typeof d.lat === "number" && typeof d.lon === "number") {
      const wp = { id, lat: d.lat, lon: d.lon };
      window.starsWaypoints.push(wp);
      return wp;
    }
  } catch (e) { /* network error → unresolved */ }
  return null;
}

// Emergency airport / heliport and hospital commands, TI 6191.409 §7.1, §7.2, §7.5 (emergency.js).
// The slewed point is the track's position, or the map location.
function cmdEmergency(em, clicked, clickedplane) {
  const SE = window.StarsEmergency;
  if (em.err) { setResponse(em.err); return; }
  if (em.kind === "hosp") {
    const c = window.starsState?.facilityLocation;
    SE.loadHospitals(c ? { lat: c.Latitude, lon: c.Longitude } : null)
      .then(() => {
        if (!SE.showHospital(em.n)) { setResponse("ILL HOSP"); return; }
        prefSet.ShowHospitalList = false;                 // §7.5: the list is removed
        window.refreshSsa?.();
      })
      .catch(() => setResponse("ILL HOSP"));
    return;
  }
  let p = null;
  if (clickedplane) {
    const g = window.displayPos?.(clicked) || clicked.Location;
    if (g) p = { lat: g.Latitude, lon: g.Longitude };
  } else {
    const g = opts_mapGeo();
    if (g) p = { lat: g.Latitude ?? g.lat, lon: g.Longitude ?? g.lon };
  }
  if (!p) return;
  const show = t => { PA.textReadout = t; refreshPreview(); };
  if (em.kind === "emerg") {
    SE.reset();
    SE.closest(p, em.cat, em.lit)
      .then(t => { if (t == null) setResponse("NOT FOUND"); else show(t); })
      .catch(() => setResponse("NOT FOUND"));
    return;
  }
  // §7.1: the first slew is the point of interest; keep "*" up for the slew near the airport.
  if (!SE.state.first) { SE.state.first = p; return "keep"; }
  const a = SE.state.first;
  SE.state.first = null;
  SE.pointToAirport(a, p).then(show).catch(() => show(SE.bearingRange(a, p)));
  return;
}

// Significant point readout, TI 6191.409 §6.18 / Figure 6-20 (Services/SignificantPoints.cs).
// First slew is the point of interest and keeps "*F" up. The second slew picks the significant
// point nearest it, whatever the distance, plus up to five more within 1 nm; or a typed name and
// Enter picks that point. The readout goes to the Preview area and a square blinks over the point
// for an adapted time (ours 30 s), in the blinking data block color (drawEmergencyMarkers).
const SIGPOINT_MS = 30000;
function cmdSigPoint(k, parts, clicked, clickedplane, enter) {
  const name = (k.slice(2).join("") + parts.slice(1).join("")).toUpperCase();
  const show = d => {
    const rs = d?.results || [];
    if (!rs.length) { setResponse("FORMAT"); return; }
    for (const r of rs) window.StarsEmergency?.mark(r.lat, r.lon, "SP:" + r.id, SIGPOINT_MS, true);
    PA.textReadout = rs.map(r => r.lines.join("\n")).join("\n");
    refreshPreview();
  };
  const ask = q => fetch(`/api/stars/sigpoint?${q}`)
    .then(r => r.ok ? r.json() : null).then(show).catch(() => setResponse("FORMAT"));
  if (enter) {
    const a = PA.sigFirst;
    PA.sigFirst = null;
    if (!a || !name) { setResponse("FORMAT"); return; }
    ask(`id=${encodeURIComponent(name)}&fromLat=${a.lat}&fromLon=${a.lon}`);
    return;
  }
  let p = null;
  if (clickedplane) {
    const g = window.displayPos?.(clicked) || clicked.Location;
    if (g) p = { lat: g.Latitude, lon: g.Longitude };
  } else {
    const g = opts_mapGeo();
    if (g) p = { lat: g.Latitude ?? g.lat, lon: g.Longitude ?? g.lon };
  }
  if (!p) return;
  if (!PA.sigFirst) {
    if (name) { setResponse("FORMAT"); return; }
    PA.sigFirst = p;
    return "keep";
  }
  const a = PA.sigFirst;
  PA.sigFirst = null;
  if (name) { setResponse("FORMAT"); return; }
  ask(`lat=${p.lat}&lon=${p.lon}&fromLat=${a.lat}&fromLon=${a.lon}`);
}

// ── '*' splat command tree (RadarWindow.cs:1636-1893) ─────────────────────
//   *B [E|I]    — DrawATPAMonitorCones toggle/enable/inhibit
//   *D+ [E|I]   — TPASize toggle/enable/inhibit (system-wide or per-plane)
//   *T          — TODO(test-in-crc)
//   *J          — TODO(test-in-crc) — J-ring radius prompt
//   *P          — TODO(test-in-crc)
//   **J / **P   — TODO(test-in-crc)
function processSplat(k, parts, clicked, clickedplane, enter) {
  const em = window.StarsEmergency?.parse(k.slice(1).join(""), enter);
  if (em && parts.length > 1) { setResponse("FORMAT"); return; }
  if (em) return cmdEmergency(em, clicked, clickedplane);
  if (k.length < 2) return;
  const sub = k[1];
  // *F significant point readout, TI 6191.409 §6.18: *F, slew the point of interest, then slew near
  // a significant point or type its name and Enter. NASR stands in for the adapted points.
  if (sub === "F") return cmdSigPoint(k, parts, clicked, clickedplane, enter);
  // *B (1641-1651): ATPA monitor cones
  if (sub === "B" && k.length === 3 && enter) {
    if (k[2] === "E") window.starsState.DrawATPAMonitorCones = true;
    else if (k[2] === "I") window.starsState.DrawATPAMonitorCones = false;
    return;
  }
  // *D+ (1652-1717): TPA size toggle/enable/inhibit
  if (sub === "D" && k.length >= 3 && k[2] === "+") {
    if (enter) {
      const v = window.starsState.TPASize;
      if (k.length === 3) window.starsState.TPASize = !v;
      else if (k[3] === "E") window.starsState.TPASize = true;
      else if (k[3] === "I") window.starsState.TPASize = false;
      else { setResponse("FORMAT"); return; }
    } else if (clickedplane) {
      const plane = clicked;
      if (!plane.TPA) { setResponse("ILL FNCT"); return; }
      if (k.length === 3) plane.TPA.ShowSize = !plane.TPA.ShowSize;
      else if (k[3] === "E") plane.TPA.ShowSize = true;
      else if (k[3] === "I") plane.TPA.ShowSize = false;
      else { setResponse("FORMAT"); return; }
    } else {
      setResponse("NO TRK");
    }
    return;
  }
  // *T Range/Bearing Line tool (cs:1718-1801)
  // Three operating modes, mirroring the WPF case structure exactly:
  //   clicked-plane branch (cs:1719-1757)
  //     • If no tempLine yet, create one anchored to the clicked plane.
  //     • If keys[0].Length > 2 (typed extra chars after "*T"), the
  //       entered string is Substring(1) of the full token (so "*T5"
  //       becomes "T5"). int.TryParse("T5") FAILS — that branch only
  //       matters when the user typed a pure-digit prefix that we
  //       skipped, which doesn't happen here. The waypoint branch
  //       looks up "T5" as a fix name (cs:1742); if found, redirect
  //       tempLine.StartGeo to it. Either way, since clickedplane is
  //       still true, the line then bound to EndPlane = clicked and
  //       tempLine = null (cs:1750-1754).
  //   enter branch (cs:1758-1792)
  //     • length == 2  → rangeBearingLines.Clear()  (cs:1762)
  //     • length > 2  → entered = Substring(2), int parses index for
  //                     delete or waypoint creates a new RBL.
  //   click-empty branch (cs:1793-1798)
  //     • tempLine == null → start new RBL from ScreenToGeoPoint(clicked).
  if (sub === "T") {
    const rbls = window.starsState.rangeBearingLines ||= [];
    if (clickedplane) {
      // Second slew: an open line exists, so bind its far end to this track and
      // finish it. Without this branch a plain "*T" + slew could start a line
      // but never complete one — it followed the cursor until the page reloaded.
      if (window.starsState.tempLine && k.length === 2) {
        window.starsState.tempLine.endPlane = clicked;
        window.starsState.tempLine = null;
        return;
      }
      // Create an open RBL anchored to the clicked plane if we don't have one yet.
      if (!window.starsState.tempLine) {
        window.starsState.tempLine = { startPlane: clicked };
        rbls.push(window.starsState.tempLine);
        if (k.length === 2) return "keep";    // keep "*T" up for the second slew
      }
      if (k.length > 2) {
        // *T<wpt> anchored to the clicked plane: resolve the waypoint (fix/navaid/airport) via
        // NASR, then bind the far end to the plane. Async — resolveStarsWaypoint fetches + caches.
        const entered = k.slice(2).join("");                           // waypoint id after "*T"
        resolveStarsWaypoint(entered).then(wp => {
          if (!window.starsState.tempLine) return;
          if (wp) {
            window.starsState.tempLine.startGeo = { lat: wp.lat, lon: wp.lon };
            delete window.starsState.tempLine.startPlane;   // render prefers startPlane: plane→plane = zero length
          }
          window.starsState.tempLine.endPlane = clicked;
          window.starsState.tempLine = null;
        });
      }
      return;
    }
    if (enter) {
      if (k.length === 2) { rbls.length = 0; window.starsState.tempLine = null; return; }  // cs:1762
      // (tempLine must go too: left pointing at a deleted line it blocked every new *T.)
      if (k.length > 2) {
        const entered = k.slice(2).join("");                            // strip "*T"
        const idx = parseInt(entered, 10);
        if (Number.isFinite(idx) && String(idx) === entered) {
          if (idx <= rbls.length && idx >= 1) rbls.splice(idx - 1, 1);  // cs:1770-1775
        } else {                                                        // cs:1779-1789 — RBL from a waypoint
          resolveStarsWaypoint(entered).then(wp => {
            if (wp) rbls.push({ startGeo: { lat: wp.lat, lon: wp.lon }, end: window.mouseGeo?.() });
            else setResponse("ILL FIX");
          });
        }
      }
      return;
    }
    // No clicked plane and no Enter → user clicked an empty map location.
    const here = opts_mapGeo();
    if (!window.starsState.tempLine) {                                  // cs:1793-1798
      if (!here) return;
      window.starsState.tempLine = { startGeo: here };
      rbls.push(window.starsState.tempLine);
      return "keep";
    }
    if (here) { window.starsState.tempLine.end = here; window.starsState.tempLine = null; }
    return;
  }
  // *J<miles> + clicked plane (cs:1802-1828): JRing TPA of N miles.
  // No miles (just "*J" + click) -> plane.TPA = null (clears ANY TPA).
  // DGScope's `if (clickedplane)` wrapper means no-clicked-plane is a silent
  // no-op — there is NO "NO TRK" response on *J.
  if (sub === "J") {
    if (!clickedplane) return;                                       // cs:1803 wrapper
    if (k.length >= 3 && k.length <= 5) {
      const miles = parseFloat(k.slice(2).join(""));
      if (!Number.isFinite(miles)) return;                            // decimal.TryParse fail = silent (cs:1809)
      if (miles > 0 && miles <= 30) {
        // drawJRings reads t._jRing (number = NM radius). Matches the
        // MCA shortcut at window.starsJRing (scope.js:~1741). DGScope
        // stores it on plane.TPA but our renderer uses the simpler scalar.
        clicked._jRing = miles;
      } else {
        setResponse("FORMAT");                                        // cs:1817
      }
    } else {
      clicked._jRing = 0;                                             // cs:1824 — clear
    }
    return;
  }
  // *P<miles> + clicked plane (cs:1829-1858): PCone TPA of N miles.
  // Unlike *J, the *P case has an explicit `else DisplayPreviewMessage("NO TRK")`
  // when there's no clicked plane (cs:1855-1858).
  if (sub === "P") {
    if (!clickedplane) { setResponse("NO TRK"); return; }            // cs:1856-1857
    if (k.length >= 3 && k.length <= 5) {
      const miles = parseFloat(k.slice(2).join(""));
      if (!Number.isFinite(miles)) return;                            // silent on parse fail
      if (miles > 0 && miles <= 30) {
        clicked.TPA = { type: "PCone", miles, color: COLORS.TPA, showSize: window.starsState.TPASize };
      } else {
        setResponse("FORMAT");                                        // cs:1844
      }
    } else {
      clicked.TPA = null;                                             // cs:1851
    }
    return;
  }
  // **J / **P / **<pos> (cs:1860-1889)
  if (sub === "*" && k.length > 2) {
    const c = k[2];
    // **J — clear every J-Ring (cs:1865-1868).
    if (c === "J") {
      for (const t of tracks.values()) t._jRing = 0;
      return;
    }
    // **P — clear every PCone (cs:1870-1873). PCone render not yet ported;
    // the state field is t.TPA when/if PCone draws land.
    if (c === "P") {
      for (const t of tracks.values()) if (t.TPA?.type === "PCone") t.TPA = null;
      return;
    }
    // **<pos> 4 chars + clicked plane: if pos == ThisPositionIndicator set
    // ForceQuickLook (cs:1875-1887).
    if (k.length === 4) {
      const pos = k.slice(2).join("");
      if (clickedplane && pos === window.ownTcp?.()) {
        clicked._forceQuickLook = true;
      }
    }
    return;
  }
}

// ── F7 multifunction tree (RadarWindow.cs:1926-2577) ──────────────────────
//   F 2 ATPA E|I        — system-wide ATPA enable/inhibit  (1932-2023)
//   F 2 ATPA <vol> E|I  — per-volume ATPA enable/inhibit
//   F 2 2.5 <vol> E|I   — per-volume 2.5nm enable/inhibit  (2024-2086)
//   F B                 — toggle LDB beacon code display    (2092-2110)
//   F B E|I             — enable/inhibit LDB beacon codes
//   F B <squawk>        — toggle SelectedBeaconCodes        (2111-2119)
//   F B *               — clear SelectedBeaconCodes         (2120-2124)
//   F D *               — show clicked lat/lon DMS          (2126-2137)
//   F F NNNMMM          — set unassociated alt filter min/max  (2138-2167)
//   F F NNNMMM MMMNNN   — also associated min/max           (2168-2204)
//   F L <dir>           — own data block leader direction   (2206-2284)
//   F L <dir> *         — unowned data block leader
//   F L <dir> U         — unassociated leader
//   F L <pos><dir>      — per-other-owner leader direction
//   F P + click         — set PreviewLocation               (2316-2322)
//   F Q <pos>[+]        — quick-look toggle (+ = QL+ inverse) (2323-2357)
//   F S                 — set StatusLocation                (2358-2362)
//   F S <letter> [text] — set ATIS code + optional gentext  (2364-2398)
//   F O E|I             — auto-offset enable/inhibit        (2400-2410)
//   F R + click         — toggle ShowPTL on clicked plane   (2412-2418)
//   F Y                 — clear/set Scratchpad on clicked plane (2420-2480)
//   F Y <text>          — set Scratchpad
//   F Y +<text>         — set Scratchpad2
//   F Y <FLID> <text>   — set Scratchpad on typed FLID
// Flight selection by ACID, beacon code or tabular line number (TI 6191.409 §2.15, §5.7.1).
function findFlightPlan(ident) {
  const up = String(ident).toUpperCase();
  const fps = window.flightPlans;
  if (!fps) return null;
  if (/^\d{1,2}$/.test(up) && window.TabLines) {
    const g = window.TabLines.keyOf(parseInt(up, 10));
    return g ? fps.get(g) || null : null;
  }
  const live = fp => fp && fp.Callsign;
  for (const fp of fps.values()) if (live(fp) && fp.Callsign.trim().toUpperCase() === up) return fp;
  if (/^[0-7]{4}$/.test(up)) {
    for (const fp of fps.values()) if (live(fp) && String(fp.AssignedSquawk || "").trim() === up) return fp;
    for (const [g, fp] of (window.trackToFp || new Map())) {
      const t = tracks.get(g);
      if (live(fp) && t && t.Squawk === up) return fp;
    }
  }
  return null;
}

// Table 5-17 formats. TAIS publishes no flight type, coordination or acquisition time, number of
// aircraft or Mode S equipage, so those fields are left out; the format is picked from which fixes
// the plan carries (entry only = arrival, exit only = departure, both = overflight).
function formatFlightPlanReadout(fp) {
  if (!fp) return "";
  const fps = window.flightPlans || new Map();
  const acid = String(fp.Callsign || "").trim().toUpperCase();
  const bcn = String(fp.AssignedSquawk || "").trim();
  let dupAcid = false, dupBcn = false;
  for (const o of fps.values()) {
    if (o === fp || !o.Callsign) continue;
    if (o.Callsign.trim().toUpperCase() === acid) dupAcid = true;
    if (bcn && String(o.AssignedSquawk || "").trim() === bcn) dupBcn = true;
  }
  const acidS = dupAcid ? `[${acid}]` : acid;
  const bcnS = bcn ? (dupBcn ? `[${bcn}]` : bcn) : "";
  // [ac type] [/] [ac cat.] [/equip. suffix] — Note 6 delimiter rules.
  const type = String(fp.AircraftType || "").trim();
  const cat = String(fp.WakeCategory || fp.Category || "").trim();
  const eq = String(fp.EquipmentSuffix || "").trim();
  let ac = type;
  if (ac) {
    if (cat && eq) ac += `/${cat}/${eq}`;
    else if (cat) ac += `/${cat}`;
    else if (eq) ac += `//${eq}`;
  }
  const owner = String(fp.Owner || "").trim();
  const entry = String(fp.EntryFix || "").trim(), exit = String(fp.ExitFix || "").trim();
  const vfr = fp.FlightRules && String(fp.FlightRules)[0] === "V";
  const req = vfr ? "VFR" : (fp.RequestedAltitude ? "R" + String(Math.round(fp.RequestedAltitude / 100)).padStart(3, "0") : "");
  const dest = String(fp.Destination || "").trim();
  const t = fp.AssociatedTrackGuid ? tracks.get(fp.AssociatedTrackGuid) : null;
  const j = a => a.filter(Boolean).join(" ");
  if (exit && !entry) {
    if (t) return [j([acidS, bcnS]), j([exit, req, ac])].join("\n");          // active departure
    return [j([acidS, ac, bcnS, owner]), j([exit, req])].join("\n");          // proposed departure
  }
  if (entry && exit) return [j([acidS, ac, bcnS, owner]), j([entry, exit, req])].join("\n");  // overflight
  return [j([acidS, ac, bcnS, owner]), j([entry, dest])].join("\n");          // arrival
}

function processMultifunction(k, parts, clicked, clickedplane, enter) {
  if (k.length < 2 && parts.length < 2) return;
  const sub = k[1] || parts[1]?.[0];
  // F A D S * [E|I] — enable / inhibit the ADS-B indicators at this display (TI 6191.409 Rev 30
  // §4.14.10). No E or I toggles. "ADS" shows in the SSA's TW OFF line while inhibited.
  if (sub === "A" && k.join("").startsWith("FADS*")) {
    if (!enter) return;
    const rest = k.slice(5).join("");
    if (parts.length > 1 || !/^[EI]?$/.test(rest)) { setResponse("FORMAT"); return; }
    prefSet.AdsbIndicatorsInhibited = rest ? rest === "I" : !prefSet.AdsbIndicatorsInhibited;
    window.SSA?.render?.();
    return;
  }
  // F B (2092-2125)
  if (sub === "B") {
    if (k.length === 2 && enter) {
      prefSet.LdbBeaconCodesInhibited = !prefSet.LdbBeaconCodesInhibited;
      return;
    }
    if (k.length === 3 && k[2] === "E" && enter) { prefSet.LdbBeaconCodesInhibited = false; return; }
    if (k.length === 3 && k[2] === "I" && enter) { prefSet.LdbBeaconCodesInhibited = true; return; }
    if (k.length >= 4 && k.length <= 6 && enter) {
      const sq = k.slice(2).join("");
      const arr = window.SSA?.selectedBeaconCodes || [];
      const i = arr.indexOf(sq);
      if (i >= 0) arr.splice(i, 1); else arr.push(sq);
      return;
    }
    if (k.length === 3 && k[2] === "*") {
      if (window.SSA) window.SSA.selectedBeaconCodes = [];
      return;
    }
    return;
  }
  // F F  alt filter (2138-2204) — TODO(test-in-crc) for layout precise format
  if (sub === "F") {
    if (k.length === 8) {
      const alts = k.slice(2).join("");
      const min = parseInt(alts.substring(0, 3), 10);
      const max = parseInt(alts.substring(3), 10);
      if (Number.isFinite(min) && Number.isFinite(max)) {
        prefSet.AltitudeFilterUnAssociatedMin = (min === 0) ? -9990 : min * 100;
        prefSet.AltitudeFilterUnAssociatedMax = max * 100;
        if (parts.length === 2 && parts[1].length === 6) {
          const alts2 = parts[1];
          const min2 = parseInt(alts2.substring(0, 3), 10);
          const max2 = parseInt(alts2.substring(3), 10);
          if (Number.isFinite(min2) && Number.isFinite(max2)) {
            prefSet.AltitudeFilterAssociatedMin = (min2 === 0) ? -9990 : min2 * 100;
            prefSet.AltitudeFilterAssociatedMax = max2 * 100;
          } else setResponse("FORMAT");
        }
        if (typeof window.refreshSsa === "function") window.refreshSsa();
        return;
      }
    }
    setResponse("FORMAT");
    return;
  }
  // F L  leader direction (2206-2314) — InvertKeyboard is honored via
  // prefSet.InvertKeyboard loaded by profile.js:223 into leaderDirFromDigit.
  if (sub === "L") {
    if (k.length <= 2) return;
    let dirpos = 2, pos = null;
    if (k.length === 5) { dirpos = 4; pos = k.slice(2, 4).join(""); }
    const digit = k[dirpos];
    if (!/^[1-9]$/.test(digit)) { setResponse("FORMAT"); return; }
    const direction = leaderDirFromDigit(digit, prefSet?.InvertKeyboard);
    if (k.length === 3 && direction !== undefined) {
      prefSet.OwnedDataBlockPosition = direction;
    } else if (k.length === 4 && k[3] === "*" && direction !== undefined) {
      prefSet.UnownedDataBlockPosition = direction;
    } else if (k.length === 4 && k[3] === "U" && direction !== undefined) {
      prefSet.UnassociatedDataBlockPosition = direction;
    } else if (pos != null) {
      prefSet.OtherOwnersLeaderDirections ??= {};
      if (digit === "5") delete prefSet.OtherOwnersLeaderDirections[pos];
      else if (direction !== undefined) prefSet.OtherOwnersLeaderDirections[pos] = direction;
    }
    return;
  }
  // F Q Enter / F Q + Enter — disable quick look for all tracks (TI 6191.409 §6.13.15). Without +
  // the quick looked TCPs go back to PDBs; with + the quick looked plus ones do.
  if (sub === "Q" && enter && (k.length === 2 || (k.length === 3 && k[2] === "+"))) {
    if (parts.length > 1) { setResponse("FORMAT"); return; }
    const plus = k.length === 3;
    prefSet.QuickLookedTCPs = (prefSet.QuickLookedTCPs || []).filter(q => q.endsWith("+") !== plus);
    if (!plus) prefSet.QuickLookAll = false;
    window.refreshSsa?.();
    return;
  }
  // F Q ALL [+] Enter — quick look all other owners' tracks (§6.13.14). Not a toggle: it sets ALL
  // or ALL+, and the readout says which.
  if (sub === "Q" && enter && /^ALL\+?$/.test(k.slice(2).join(""))) {
    if (parts.length > 1) { setResponse("FORMAT"); return; }
    const v = k.slice(2).join("");
    prefSet.QuickLookedTCPs = (prefSet.QuickLookedTCPs || []).filter(q => q !== "ALL" && q !== "ALL+");
    prefSet.QuickLookedTCPs.push(v);
    setResponse("QL " + v);
    window.refreshSsa?.();
    return;
  }
  // F Q  quick-look (2323-2357)
  if (sub === "Q" && k.length >= 4 && k.length <= 6 && enter) {
    const qlstring = k.slice(1).join(""); // includes the Q
    // WPF takes Substring(1) so we get the position+optional+
    const after = qlstring.substring(1);
    const qlplus = after.endsWith("+");
    const qlpos = qlplus ? after.slice(0, -1) : after;
    if (!qlpos) { setResponse("ILL POS"); return; }
    const ql = prefSet.QuickLookedTCPs ||= [];
    const idx = ql.indexOf(qlpos);
    const idxPlus = ql.indexOf(qlpos + "+");
    if (qlplus) {
      if (idx >= 0) ql.splice(idx, 1);
      if (idxPlus >= 0) ql.splice(idxPlus, 1);
      else ql.push(qlpos + "+");
    } else {
      if (idx >= 0) ql.splice(idx, 1);
      else if (idxPlus >= 0) ql.splice(idxPlus, 1);
      else ql.push(qlpos);
    }
    return;
  }
  // F V  MSAW processing (cs:2456-2485). Slew: toggle per-track MSAW inhibit. VME/VMI: enable/inhibit
  // system-wide. MSAW is computed server-side, so these suppress the LA display client-side.
  if (sub === "V") {
    if (clickedplane && k.length === 2) { clicked._msawInhibited = !clicked._msawInhibited; return; }
    if (enter && k.length === 4 && k[2] === "M") {
      if (k[3] === "E") window.starsState.MSAWActive = true;
      else if (k[3] === "I") window.starsState.MSAWActive = false;
      else setResponse("FORMAT");
      return;
    }
    return;
  }
  // F Q <slew> on a track currently in MSAW alert → inhibit its MSAW (cs:2486-2500).
  if (sub === "Q" && clickedplane && k.length === 2) {
    if (clicked._msaw) clicked._msawInhibited = true;
    else setResponse("ILL TRK");
    return;
  }
  // F O  auto-offset (2400-2410)
  if (sub === "O" && k.length === 3 && enter) {
    if (k[2] === "I") window.starsState.AutoOffset = false;
    else if (k[2] === "E") window.starsState.AutoOffset = true;
    return;
  }
  // F R A [E|I] — requested altitude in Full data blocks (TI 6191.409 §6.13.23-24): Enter for every
  // FDB at this position, slew for one track. No E or I toggles.
  if (sub === "R" && k[2] === "A") {
    if (k.length > 4 || parts.length > 1 || (k.length === 4 && !/^[EI]$/.test(k[3]))) { setResponse("FORMAT"); return; }
    const want = k.length === 4 ? k[3] === "E" : null;
    if (clickedplane) {
      const fp = trackToFp.get(clicked.Guid);
      if (dataBlockMode(clicked, fp) !== "FDB") { setResponse("ILL TRK"); return; }
      if (!(fp?.RequestedAltitude > 0)) { setResponse("ILL FNCT"); return; }
      const cur = clicked._showReqAlt ?? (prefSet.ShowRequestedAltitude !== false);
      clicked._showReqAlt = want ?? !cur;
      return;
    }
    if (!enter) return;
    const cur = prefSet.ShowRequestedAltitude !== false;
    prefSet.ShowRequestedAltitude = want ?? !cur;
    return;
  }
  // F R  toggle PTL on clicked plane (2412-2418)
  if (sub === "R" && clickedplane) {
    clicked._showPtl = !clicked._showPtl;
    return;
  }
  // F Y  scratchpad (2420-2480)
  if (sub === "Y") {
    if (clickedplane && parts.length === 1) {
      const fp = trackToFp.get(clicked.Guid);
      if (illTrk(clicked, fp)) { setResponse("ILL TRK"); return; }
      if (k.length === 2) { if (fp) fp.Scratchpad1 = ""; window.sendFpUpdate?.(clicked.Guid, { Scratchpad1: "" }); return; }
      if (k.length === 3 && k[2] === "+") { if (fp) fp.Scratchpad2 = ""; window.sendFpUpdate?.(clicked.Guid, { Scratchpad2: "" }); return; }
      if (k.length >= 3 && k.length <= 6 && k[2] !== "+") {
        const v = k.slice(2).join("");
        if (fp) fp.Scratchpad1 = v;
        window.sendFpUpdate?.(clicked.Guid, { Scratchpad1: v });
        return;
      }
      if (k.length >= 4 && k.length <= 7 && k[2] === "+") {
        const v = k.slice(3).join("");
        if (fp) fp.Scratchpad2 = v;
        window.sendFpUpdate?.(clicked.Guid, { Scratchpad2: v });
        return;
      }
      setResponse("FORMAT");
      return;
    }
    // Untargeted form: F Y <FLID> [text] - TODO(verify exact format-vs-FLID parsing)
    return;
  }
  // F D *  display clicked location as lat/lon DMS (cs:2126-2137)
  if (sub === "D" && k.length === 3 && k[2] === "*" && !enter) {
    const geo = window.mouseGeo?.();
    if (geo) setResponse(geoToDms(geo));
    return;
  }
  // F D <flight> — Display flight plan in Preview area (TI 6191.409 §5.7.1, Table 5-17).
  // MULTI FUNC D, then slew the track, or type ACID / beacon code / tab line number and Enter.
  if (sub === "D" && !(k.length === 3 && k[2] === "*")) {
    const ident = (k.slice(2).join("") + (parts.slice(1).join(""))).trim();
    let fp = null;
    if (clickedplane) {
      if (ident) { setResponse("FORMAT"); return; }
      fp = trackToFp.get(clicked.Guid) || null;
    } else {
      if (!enter) return;                         // empty-location slew: nothing to show
      if (!ident) { setResponse("FORMAT"); return; }
      fp = findFlightPlan(ident);
    }
    if (!fp) { setResponse("NO FLIGHT"); return; }
    PA.fpReadout = fp.Guid;
    PA.response = "";
    return;
  }
  // F I * Enter — clear the Preview area (TI 6191.409 §4.9.2), the same as Esc here. The cursor
  // home position commands (F I H S, F I N C, F I N H) have no meaning for a mouse.
  if (sub === "I") {
    if (!enter) return;
    if (k.length === 3 && k[2] === "*" && parts.length === 1) { clearPreviewAndTools(); return; }
    if (k.length === 3 && k[2] === "*") { setResponse("FORMAT"); return; }
    setResponse("ILL FNCT");
    return;
  }
  // F T — aircraft lists (TI 6191.409 §4.9.6, §4.9.11, §4.9.15). The list letter: C Coast/Suspend,
  // M LA/CA/MCI, X video maps (§4.5.3-4.5.4), Q MCI Suppression (§7.18-7.19), V VFR, none = Flight Plan list. The VFR and Flight Plan lists hold flight plans
  // not yet tracked, which TAIS does not publish, so they do not exist here (ILL FNCT).
  //   F T <list> + slew          move the list's top-left corner to the slewed point
  //   F T <list> <n> Enter       size the list to n lines (1-100)
  //   F T <list> Enter           hide / show (the Coast/Suspend and LA/CA/MCI lists cannot be hidden)
  if (sub === "T") {
    const list = k.slice(2).join("");
    const LOC = { C: "CoastListLocation", M: "LaCaMciListLocation", Q: "MciSuppListLocation", RA: "RestrictListLocation",
                  H: "HospitalListLocation", X: "MapListLocation" };
    if (list === "RA") {                                            // GEO RESTRICTIONS list (§6.6.9)
      if (!enter) {
        const m = window.mouseScreen?.();
        if (m) prefSet.RestrictListLocation = { X: m.x, Y: m.y };
        prefSet.ShowRestrictList = true;                            // a hidden list reappears (§6.6.11)
      } else if (parts.length > 1) { setResponse("FORMAT"); return; }
      else prefSet.ShowRestrictList = !(window.StarsRestrict?.listShown?.() ?? false);
      window.refreshSsa?.();
      return;
    }
    if (list.length > 1) { setResponse("FORMAT"); return; }
    if (!LOC[list]) { setResponse("ILL FNCT"); return; }
    if (!enter) {
      const m = window.mouseScreen?.();
      if (m) prefSet[LOC[list]] = { X: m.x, Y: m.y };
      if (list === "H") { prefSet.ShowHospitalList = true; loadHospitalList(); }   // §7.7 Note
      if (list === "X") prefSet.MapListMode = prefSet.MapListMode || "GEO";         // §4.5.3: a hidden list is shown
      window.refreshSsa?.();
      return;
    }
    if (parts.length === 2) {
      if (list !== "C") { setResponse("ILL FNCT"); return; }       // LA/CA/MCI size is fixed (§2.15.3)
      if (!/^\d{1,3}$/.test(parts[1])) { setResponse("FORMAT"); return; }
      const n = parseInt(parts[1], 10);
      if (n < 1 || n > 100) { setResponse("ILL PARAM"); return; }
      prefSet.CoastListLines = n;
      window.refreshSsa?.();
      return;
    }
    if (parts.length > 2) { setResponse("FORMAT"); return; }
    if (list === "H") {                                             // Hospital list (§7.6)
      prefSet.ShowHospitalList = !prefSet.ShowHospitalList;
      loadHospitalList();
      window.refreshSsa?.();
      return;
    }
    if (list === "X") {                                             // Map category list (§4.5.4)
      window.StarsMaps.toggleList(prefSet.MapListMode || "GEO");
      window.dcb?.render();
      return;
    }
    if (list === "Q") {                                             // MCI Suppression list (§7.18)
      prefSet.ShowMciSuppList = prefSet.ShowMciSuppList === false;
      window.refreshSsa?.();
      return;
    }
    setResponse("ILL FNCT");                                        // not subject to hide / show
    return;
  }
  // F P  set Preview Area location to clicked screen point (cs:2316-2322 /
  // cs:2338 `PreviewLocation = (PointF)clicked`). DGScope anchors LocationF
  // as BOTTOM-LEFT — the click point becomes the bottom edge of the preview,
  // which floats UP from there.
  if (sub === "P" && !clickedplane) {
    const m = window.mouseScreen?.();
    if (m) {
      prefSet.PreviewAreaLocation = { X: m.x, Y: m.y };
      const el = document.getElementById("mca");
      if (el) {
        el.style.left = m.x + "px"; el.style.bottom = "auto";
        const h = el.getBoundingClientRect().height || 0;
        el.style.top = (m.y - h) + "px";
        el.dataset.userMoved = "1";
      }
    }
    return;
  }
  // F S  set SSA location to clicked screen point (cs:2358-2362) - only when length 2
  if (sub === "S" && k.length === 2 && !clickedplane) {
    const m = window.mouseScreen?.();
    if (m) {
      // cs:2380 `StatusLocation = (PointF)clicked` — bottom-left anchor.
      prefSet.StatusAreaLocation = { X: m.x, Y: m.y };
      const el = document.getElementById("ssa");
      if (el) {
        el.style.left = m.x + "px";
        const h = el.getBoundingClientRect().height || 0;
        el.style.top = (m.y - h) + "px";
      }
    }
    return;
  }
  // F S <letter> [text...]  set ATIS slot 0 + free text (cs:2364-2398)
  if (sub === "S" && !clickedplane && k.length >= 3 && /^[A-Z]$/.test(k[2])) {
    const letter = k[2];
    window.SSA.atises[0] = letter;
    if (k.length > 3) {
      let text = k.slice(3).join("");
      // Additional tokens after first space append to free text with a space prefix.
      if (parts.length > 1) text += " " + parts.slice(1).join(" ");
      window.SSA.gentexts[0] = text;
    }
    return;
  }
  // F 2 ATPA[ <vol>] E|I  (cs:1932-2023)
  // F 2 2.5 <vol> E|I  (cs:2024-2086)
  if (sub === "2") {
    const rest = k.slice(2).join("");
    if (rest.startsWith("ATPA")) {
      const atpa = window.starsState.ATPA ||= { Active: false, Volumes: [] };
      if (rest.length === 5) {
        const op = rest[4];
        if (atpa.Volumes.length === 0) { setResponse("ILL FNCT"); return; }
        if (op === "E") {
          if (atpa.Active) { setResponse("NO CHANGE"); return; }
          atpa.Active = true; return;
        }
        if (op === "I") {
          if (!atpa.Active) { setResponse("NO CHANGE"); return; }
          atpa.Active = false; return;
        }
        setResponse("FORMAT"); return;
      }
      if (rest.length >= 6 && rest.length <= 10) {
        if (!atpa.Active) { setResponse("ILL FNCT"); return; }
        const op = rest[rest.length - 1];
        const volname = rest.substring(4, rest.length - 1);
        const vols = atpa.Volumes.filter(v => v.VolumeId === volname);
        if (vols.length !== 1) { setResponse("ILL VOL"); return; }
        const vol = vols[0];
        if (op === "E") {
          if (vol.Active) { setResponse("NO CHANGE"); return; }
          vol.Active = true; return;
        }
        if (op === "I") {
          if (!vol.Active) { setResponse("NO CHANGE"); return; }
          vol.Active = false; return;
        }
        setResponse("FORMAT"); return;
      }
    }
    if (rest.startsWith(".5")) {   // "2" already consumed as sub → rest = ".5<vol><op>"
      const atpa = window.starsState.ATPA ||= { Active: false, Volumes: [] };
      if (!atpa.Active) { setResponse("ILL FNCT"); return; }
      if (rest.length >= 4 && rest.length <= 8) {
        const op = rest[rest.length - 1];
        const volname = rest.substring(2, rest.length - 1);
        const vols = atpa.Volumes.filter(v => v.VolumeId === volname && v.Active);
        if (vols.length !== 1) { setResponse("ILL VOL"); return; }
        const vol = vols[0];
        if (!vol.TwoPointFiveEnabled) { setResponse("ILL FNCT"); return; }
        if (op === "E") {
          if (vol.TwoPointFiveActive) { setResponse("NO CHANGE"); return; }
          vol.TwoPointFiveActive = true; return;
        }
        if (op === "I") {
          if (!vol.TwoPointFiveActive) { setResponse("NO CHANGE"); return; }
          vol.TwoPointFiveActive = false; return;
        }
        setResponse("FORMAT"); return;
      }
      setResponse("FORMAT"); return;
    }
    setResponse("FORMAT");
    return;
  }
  // F Y <FLID> <scratchpad>  - typed FLID variant (cs:2481-2520)
  if (sub === "Y" && !clickedplane && parts.length === 2) {
    const planestring = k.slice(2).join("");
    const planes = [];
    for (const t of tracks.values()) {
      const fp = trackToFp.get(t.Guid);
      if (fp?.Callsign?.trim() === planestring) planes.push({ t, fp });
      else if (fp?.AssignedSquawk?.trim() === planestring) planes.push({ t, fp });
    }
    if (planes.length !== 1) { setResponse("NO FLIGHT"); return; }
    const { t: ptrk, fp } = planes[0];
    const tok = parts[1];
    if (tok.startsWith("+") && tok.length >= 2 && tok.length <= 5) {
      fp.Scratchpad2 = tok.slice(1);
      window.sendFpUpdate?.(ptrk.Guid, { Scratchpad2: tok.slice(1) });
      return;
    }
    if (!tok.startsWith("+") && tok.length >= 1 && tok.length <= 4) {
      fp.Scratchpad1 = tok;
      window.sendFpUpdate?.(ptrk.Guid, { Scratchpad1: tok });
      return;
    }
    setResponse("FORMAT");
    return;
  }
  // F E [E|I] Enter — forced FDBs for every overflight at this display (TI 6191.409 §4.14.9).
  // No E or I toggles. No responses are listed for the command.
  if (sub === "E" && enter && parts.length === 1 && k.length <= 3) {
    const opt = k[2];
    if (opt != null && opt !== "E" && opt !== "I") { setResponse("FORMAT"); return; }
    prefSet.ForceOverflightFdb = opt ? opt === "E" : !prefSet.ForceOverflightFdb;
    return;
  }
  // F K Enter — reconfigure to the default display characteristics (§4.1.10).
  if (sub === "K" && enter) {
    if (k.length > 2 || parts.length > 1) { setResponse("FORMAT"); return; }
    window.starsResetDefaults?.();
    return;
  }
  // F M + slew — toggle the Mode C altitude of an owned associated track (§5.6.14). Turning it
  // back on clears a pilot-reported altitude. The other F M forms modify the host flight plan.
  if (sub === "M" && k.length === 2 && parts.length === 1) {
    if (!clickedplane) { setResponse(enter ? "FORMAT" : "ILL TRK"); return; }
    const fp = trackToFp.get(clicked.Guid);
    if (!fp || !fp.Callsign) { setResponse("ILL TRK"); return; }
    if (illTrk(clicked, fp)) { setResponse("ILL TRK"); return; }
    clicked._modeCOff = !clicked._modeCOff;
    if (!clicked._modeCOff) clicked._pilotAlt = null;
    return;
  }
  // F Z + slew, or F Z ACID / beacon code / tab line # Enter — track data in the Preview area
  // (§6.28, Table 6-1). The other F Z forms (audio test, print, hold, tile data) are not built.
  if (sub === "Z" && !/^(A|[ED][EI]|P|Z|R|T)$/.test(k.slice(2).join(""))) {
    let t = null;
    const ident = (k.slice(2).join("") + parts.slice(1).join("")).trim();
    if (clickedplane) {
      if (ident) { setResponse("FORMAT"); return; }
      t = clicked;
    } else {
      if (!enter) return;
      if (!ident) { setResponse("FORMAT"); return; }
      const fp = findFlightPlan(ident);
      if (!fp) { setResponse("NO FLIGHT"); return; }
      for (const [g, f] of trackToFp) if (f === fp) { t = tracks.get(g); break; }
    }
    if (!t) { setResponse("ILL TRK"); return; }
    PA.trkReadout = t.Guid;
    PA.response = "";
    return;
  }
  // Remaining MULTI FUNC letters in TI 6191.410 act on the host, the system or supervisor
  // settings, which this scope has no access to; anything else is not a command.
  setResponse(/^[0-9A-Z]$/.test(sub || "") ? "ILL FNCT" : "FORMAT");
}

// Table 6-1 track data for MULTI FUNC Z (TI 6191.409 §6.28). Fields TAIS does not publish
// (track number, sim ID, sensor history, uncertainty, eligibility, partial filters, system FP
// number, ECID/TCID) are left blank, the manual's way of showing unavailable data.
function formatTrackData(t) {
  if (!t) return "";
  const n3 = v => (v == null || !Number.isFinite(v)) ? "" : String(Math.round(v)).padStart(3, "0");
  const hd = n3(t.GroundTrack != null ? ((t.GroundTrack % 360) + 360) % 360 : null);
  const tr = t._rateOfTurn != null && Number.isFinite(t._rateOfTurn) ? (-t._rateOfTurn).toFixed(1) : "";
  const ar = t.VerticalRate != null ? String(Math.round(t.VerticalRate / 60)) : "";
  const now = window.scopeNow?.() ?? Date.now();
  const coast = (now - (t.lastPosUpdate ?? t.lastUpdate ?? now)) > 24000;
  const loc = t.Location;
  const dms = (deg, w, pos, neg) => {
    const v = Math.abs(deg), d = Math.floor(v), m = Math.floor((v - d) * 60);
    const sec = Math.round(((v - d) * 60 - m) * 60);
    return `${String(d).padStart(w, "0")}${String(m).padStart(2, "0")}${String(Math.min(sec, 59)).padStart(2, "0")}${deg >= 0 ? pos : neg}`;
  };
  const ll = loc ? `${dms(loc.Latitude, 2, "N", "S")}/${dms(loc.Longitude, 3, "E", "W")}` : "";
  const line1 = `TK: SIM: HD:${hd} TR:${tr} AR:${ar} CS:${coast ? 2 : 0}`;
  const line2 = `${" ".repeat(10)} ${ll} UN: EL:`;
  const fp = trackToFp.get(t.Guid);
  let line3;
  if (fp && fp.Callsign) line3 = `PF:\nSF/E/T/A://${String(fp.Callsign).trim()}`;
  else if (t.Squawk) line3 = String(t.Squawk);
  else line3 = "";
  return [line1, line2, line3].filter(x => x !== "").join("\n");
}

// Geo helpers used by F D *.
function geoToDms(geo) {
  const fmt = (deg, posCh, negCh) => {
    const ch = deg >= 0 ? posCh : negCh;
    const v = Math.abs(deg);
    const d = Math.floor(v);
    const m = Math.floor((v - d) * 60);
    const s = ((v - d) * 60 - m) * 60;
    return `${ch}${String(d).padStart(2,"0")}${String(m).padStart(2,"0")}${s.toFixed(2).padStart(5,"0")}`;
  };
  return `${fmt(geo.lat, "N", "S")} ${fmt(geo.lon, "E", "W")}`;
}

// ── ProcessImpliedCommand — DELEGATED to handoff.js ─────────────────────
// The canonical state machine + 8-step chain (RadarWindow.cs:2688-2769)
// lives in handoff.js. This wrapper kept for the existing call sites.
function processImplied(plane) {
  if (window.Handoff) return window.Handoff.processImplied(plane);
  // Fallback to the local copy below if handoff.js failed to load.
  return processImpliedLocal(plane);
}

// ── ProcessImpliedCommand — local fallback (kept for safety) ─────────────
// Empty-Preview click on an aircraft. DGScope's 8-step priority chain:
//   1. PendingHandoff == us            -> ACCEPT  (cs:2712-2717)
//                                          plane.PositionInd = me
//                                          plane.PendingHandoff = null
//                                          plane.SendUpdate()
//   2. PositionInd == us && pending    -> RECALL  (cs:2718-2722)
//                                          plane.PendingHandoff = null
//   3. Pointout                         -> clear pointout (cs:2724-2727)
//   4. ForceQuickLook                   -> clear FQL (cs:2728-2731)
//   5. Owned && PositionInd != us       -> RELEASE (cs:2744-2747)
//                                          plane.Owned = false
//   6. Owned && callsign                -> BEACON READOUT (cs:2752-2755)
//                                          "{callsign} {squawk} {assigned}"
//   7. !Owned && callsign               -> toggle FDB (cs:2757-2760)
//   8. no callsign (unassociated)       -> toggle FDB (cs:2764-2767)
//
// Our model maps DGScope state as:
//   fp.Owner          = PositionInd  (controlling sector ID string)
//   plane._owned      = Owned bool   (set true on accept, false on release)
//   fp.PendingHandoff = same name    (target sector during a handoff)
//   plane._forcedMode = FDB/LDB override the renderer reads
//   plane._forceQuickLook = ForceQuickLook
//
// Handoff mutations are local-only (read-only SFDPS feed, G18).
function processImpliedLocal(plane) {
  const fp = trackToFp.get(plane.Guid) || {};
  const me = window.ownTcp?.() || "";
  const callsign = fp.Callsign || "";
  // 1. ACCEPT — cs:2712-2717 sets PositionInd + clears PendingHandoff +
  // SendUpdate(). No preview-area text in DGScope. SendUpdate() side effect
  // is server-bound; we just mutate local state.
  if (fp.PendingHandoff && fp.PendingHandoff === me) {
    fp.Owner = me;
    fp.PendingHandoff = null;
    fp._updatedAt = Date.now();   // mergedFp freshness — see handoff.js
    plane._owned = true;
    window.sendFpUpdate?.(plane.Guid, { Owner: me, PendingHandoff: "" });
    return;
  }
  // 2. RECALL — cs:2718-2722. Clear PendingHandoff. No preview text in DGScope.
  if (fp.Owner === me && fp.PendingHandoff) {
    fp.PendingHandoff = null;
    fp._updatedAt = Date.now();
    window.sendFpUpdate?.(plane.Guid, { PendingHandoff: "" });
    return;
  }
  // 3. Clear pointout
  if (fp._pointoutTarget) { fp._pointoutTarget = null; return; }
  // 4. Clear force-quicklook
  if (plane._forceQuickLook) { plane._forceQuickLook = false; return; }
  // 5. RELEASE — Owned bool true but controlling sector has moved away.
  // Happens after the receiver accepts a handoff we initiated: the SFDPS
  // feed flips fp.Owner to the new sector but our _owned bool stays true
  // until the user clicks once to acknowledge.
  if (plane._owned && fp.Owner && fp.Owner !== me) {
    plane._owned = false;
    return;
  }
  // 6. BEACON READOUT on owned + associated tracks.
  if (plane._owned && callsign) {
    setResponse(`${callsign} ${plane.Squawk || ""} ${fp.AssignedSquawk || ""}`.trim());
    return;
  }
  // 7/8. Toggle FDB on/off for both associated-not-owned and unassociated.
  const cur = (typeof dataBlockMode === "function") ? dataBlockMode(plane, fp) : "LDB";
  plane._forcedMode = (cur === "FDB") ? "LDB" : "FDB";
}

// ── KeyCode.RngRing  "RR <interval>" + enter (RadarWindow.cs:2528-2541) ──
// Range ring spacing, TI 6191.409 §6.1.1 (p. 6-8): 2, 5, 10 or 20 nm; another number is ILL
// VALUE and anything else FORMAT. (DGScope took any number.)
function cmdRangeRings(parts) {
  if (parts.length < 2) return;
  const v = parts.slice(1).join("");
  if (!/^\d+$/.test(v)) { setResponse("FORMAT"); return; }
  if (![2, 5, 10, 20].includes(+v)) { setResponse("ILL VALUE"); return; }
  prefSet.RangeRingSpacing = +v;
  window.dcb?.render();
  window.afterPrefChange?.();
}

// Display range, §4.4.1 (p. 4-33): 6 to the adapted maximum (512 here, as on the DCB button);
// outside it RANGE LIMIT, non-numeric FORMAT.
function cmdRange(arg) {
  if (!/^\d+$/.test(arg)) { setResponse("FORMAT"); return; }
  const n = +arg;
  if (n < 6 || n > 512) { setResponse("RANGE LIMIT"); return; }
  prefSet.Range = n;
  window.recomputeScale?.();
  window.dcb?.render();
  window.afterPrefChange?.();
}

// Display / remove maps, §4.5.1 (pp. 4-37, 4-38): <n> toggles map n, <n>E shows it, <n>I removes
// it, A removes every map. ILL MAP for a map that does not exist, FORMAT for other keys,
// CAPACITY-MAX MAPS past 50 maps on screen. The manual numbers maps 1-749; vNAS adaptations use
// higher numbers too (ZDC has 800), so any number this facility has is accepted.
function cmdMap(arg) {
  if (arg === "A") { window.handleDcbClick?.("MAPS_CLEAR"); return; }
  const m = /^(\d+)([EI]?)$/.exec(arg);
  if (!m) { setResponse("FORMAT"); return; }
  const n = +m[1];
  const map = (window.videoMaps || []).find(x => Number(x.starsId) === n);
  if (!map) { setResponse("ILL MAP"); return; }
  const want = m[2] === "E" ? true : m[2] === "I" ? false : !map.visible;
  if (want === map.visible) return;
  if (want && (window.videoMaps || []).filter(x => x.visible).length >= 50) { setResponse("CAPACITY-MAX MAPS"); return; }
  window.handleMapToggle?.(map.starsId);
  window.dcb?.render();
}

// Leader line length, §4.14.3 (p. 4-95): 0-7. The manual's keyboard form goes through the DCB
// (LDR, SPACE to the LDR button, ENTER, the length, ENTER); here the length follows the LDR key
// directly. Over 7 is RANGE LIMIT, non-numeric FORMAT.
function cmdLeaderLength(arg) {
  if (!/^\d+$/.test(arg)) { setResponse("FORMAT"); return; }
  if (+arg > 7) { setResponse("RANGE LIMIT"); return; }
  prefSet.LeaderLength = +arg;
  window.dcb?.render();
  window.afterPrefChange?.();
}

// Sensor selection, §4.2.1 (pp. 4-23, 4-24): + is Fused mode, Δ Multi-sensor, or a sensor ID.
// The feed is already fused (SWIM carries no single-sensor picture), so + is accepted and
// stays as it is; Multi-sensor and the adapted sensors answer RDR UNAVAIL, a number past the
// adapted sensors RANGE LIMIT, and anything else ILL PARAM.
function cmdSite(arg) {
  if (arg === "+") return;
  if (!arg) { setResponse("FORMAT"); return; }
  if (arg === "," || arg === "Δ") { setResponse("RDR UNAVAIL"); return; }
  const sites = window.starsState?.asrSites || [];
  const hit = sites.some((s, i) => String(i + 1) === arg || String(s.id || "").toUpperCase() === arg ||
    String(s.asrId || "").toUpperCase() === arg);
  if (hit) { setResponse("RDR UNAVAIL"); return; }
  if (/^\d+$/.test(arg)) { setResponse("RANGE LIMIT"); return; }
  setResponse("ILL PARAM");
}

// ── Display / remove weather, TI 6191.409 §4.6 (keyboard form) ──────────────
//   WX<1-6>       toggle one level            WX<1-6>E / WX<1-6>I  enable / inhibit it
//   WXA           all levels, or back to the levels enabled before (toggle)
//   WXC           clear: no levels
// Errors per §4.6: a digit outside 1-6 is RANGE LIMIT, anything else FORMAT. Works through the
// same level state as the DCB WX1-WX6 buttons (scope.js setWxLevels).
function cmdWeather(text) {
  const r = text.toUpperCase().slice(2);
  const cur = [...(window.starsState?.wxLevels || [false, false, false, false, false, false])];
  let next = null;
  let m;
  if ((m = /^(\d)([EI]?)$/.exec(r))) {
    const n = +m[1];
    if (n < 1 || n > 6) { setResponse("RANGE LIMIT"); return; }
    next = cur.slice();
    next[n - 1] = m[2] === "E" ? true : m[2] === "I" ? false : !cur[n - 1];
  } else if (r === "A") {
    if (cur.every(Boolean) && PA.wxBeforeAll) { next = PA.wxBeforeAll; PA.wxBeforeAll = null; }
    else { PA.wxBeforeAll = cur; next = cur.map(() => true); }
  } else if (r === "C") {
    next = cur.map(() => false);
  } else if (/^\d/.test(r)) { setResponse("RANGE LIMIT"); return; }
  else { setResponse("FORMAT"); return; }
  window.setWxLevels?.(next);
}

// ── KeyCode.RecenterEverything  "RECENTER <ICAO>" (RadarWindow.cs:2558-2577)
function cmdRecenter(parts) {
  if (parts.length !== 2) return;
  const code = parts[1].toUpperCase();
  // Look up in vNAS airports loaded by scope.js applyProfile.
  const airport = (window.starsAirports || []).find(a => a.id === code);
  if (!airport) { setResponse("NO AIRPORT"); return; }
  prefSet.ScopeCentered = true;
  prefSet.RangeRingLocation = { Latitude: airport.lat, Longitude: airport.lon };
  if (window.recenterScope) window.recenterScope(airport.lat, airport.lon);
  if (airport.magVar != null) prefSet.ScreenRotation = airport.magVar;
}

// ── Default catchall — typed text on clicked plane (cs:2606-2683) ─────────
//   1 token, 3 chars: Scratchpad1                 (cs:2627-2640)
//   1 token, 4 chars trailing '+': Scratchpad2    (cs:2641-2654)
//   1 token, 4 chars no '+': aircraft Type        (cs:2655-2668)
//   1 token, 2 chars: PendingHandoff (initiate)   (cs:2669-2683)
//   tempLine end-target (RBL):                    (cs:2607-2626) TODO(rbl)
const SPC_CODES = ["HJ", "RF", "EM", "MI", "LL", "OD", "ME", "MF", "LN"];
function cmdDefaultClickedPlane(line, clicked) {
  const token = line.trim();
  // Manual SPC / alert tag — RadarWindow.cs:1619-1635. A 2-letter SPC code + slew toggles it on
  // the track. Checked BEFORE the ownership/flight-plan guards (DGScope runs this before the
  // default switch) so it works on any slewed track. Cleared by slewing again with the same code.
  if (token.length === 2 && SPC_CODES.includes(token.toUpperCase())) {
    const code = token.toUpperCase();
    if (!Array.isArray(clicked._spc)) clicked._spc = [];
    const i = clicked._spc.indexOf(code);
    if (i >= 0) clicked._spc.splice(i, 1);
    else { clicked._spc.push(code); clicked._spcAcked = false; }   // new SPC blinks until acked
    return;
  }
  const fp = trackToFp.get(clicked.Guid);
  const parts = token.toUpperCase().split(/\s+/);
  // Two characters in TCP form (digit, letter) are the handoff (§5.1.1); Table 5-15 forbids a
  // 2-character scratchpad that matches a TCP, so that reading wins, as in DGScope.
  if (parts.length === 1 && /^\d[A-Z]$/.test(parts[0])) {
    if (illTrk(clicked, fp)) { setResponse("ILL TRK"); return; }
    if (!fp) return;
    fp.PendingHandoff = parts[0];
    fp._updatedAt = Date.now();
    window.sendFpUpdate?.(clicked.Guid, { PendingHandoff: parts[0] });
    return;
  }
  const r = parseImpliedEntry(parts);
  if (r.err) { setResponse(r.err); return; }
  if (illTrk(clicked, fp)) { setResponse("ILL TRK"); return; }
  if (!fp) return;
  applyImpliedEntry(r, clicked, fp);
}

// The implied entry of TI 6191.409 §5.6.2 (aircraft type) and §5.6.3 (scratchpad or altitude,
// and aircraft type), Table 5-15. Pure: returns what to change, or { err } with the manual's
// message. Forms, followed by a slew:
//   ab[cd] [type]   scratchpad #1, 2-4 characters (4 only with a type, else it is a type)
//   ddd [type]      pilot-reported altitude (000 removes it)
//   +text [type]    scratchpad #2, 1-4 characters
//   +ddd [type]     assigned altitude          ++ddd [type]  requested altitude
//   [n/]type[/s]    aircraft type alone: 4 chars, or 3 + "*", or 2 + "**"; first a letter
const SCR_RESERVED = ["NAT", "CST", "AMB", "RDR", "ADB", "XXX"];
function parseAcType(s) {
  const m = /^(?:(\d{1,2})\/)?([A-Z0-9*]{4})(?:\/([A-Z0-9]))?$/.exec(s);
  if (!m) return null;
  let t = m[2];
  if (/^[A-Z0-9]{3}\*$/.test(t)) t = t.slice(0, 3);
  else if (/^[A-Z0-9]{2}\*\*$/.test(t)) t = t.slice(0, 2);
  else if (t.includes("*")) return null;
  if (!/^[A-Z]/.test(t) || (m[3] && !/^[A-Z]$/.test(m[3]))) return { err: "FORMAT" };
  if (m[1] != null && +m[1] < 2) return { err: "ILL NUM" };
  return { type: t, num: m[1] != null ? +m[1] : null, suffix: m[3] || null };
}
function parseImpliedEntry(parts) {
  if (parts.length > 2) return { err: "FORMAT" };
  const [a, b] = parts;
  let type = null;
  if (b != null) { type = parseAcType(b); if (!type) return { err: "FORMAT" }; if (type.err) return type; }
  const out = { type };
  let m;
  if ((m = /^\+\+(\d{3})$/.exec(a))) out.reqAlt = +m[1];
  else if ((m = /^\+(\d{3})$/.exec(a))) out.asgAlt = +m[1];
  else if (a.startsWith("+")) {
    const t = a.slice(1);
    if (!/^[A-Z0-9/.*^+]{1,4}$/.test(t) || t.startsWith("+")) return { err: "FORMAT" };
    if (SCR_RESERVED.some(x => t.startsWith(x)) || /^\d{3}/.test(t)) return { err: "ILL SCR" };
    out.sp2 = t;
  } else if (/^\d{3}$/.test(a)) out.pilotAlt = +a;
  else if (b == null && (a.length === 4 || /[*/]/.test(a))) {
    // Four characters with no type after them are a type (Table 5-15 note).
    const t = parseAcType(a);
    if (!t) return { err: "FORMAT" };
    if (t.err) return t;
    out.type = t;
  } else {
    if (!/^[A-Z0-9/.*^]{2,4}$/.test(a)) return { err: "FORMAT" };
    if (SCR_RESERVED.some(x => a.startsWith(x)) || /^C\d{2}/.test(a)) return { err: "ILL SCR" };
    out.sp1 = a;
  }
  return out;
}
function applyImpliedEntry(r, t, fp) {
  if (r.sp1 != null) { fp.Scratchpad1 = r.sp1; window.sendFpUpdate?.(t.Guid, { Scratchpad1: r.sp1 }); }
  if (r.sp2 != null) { fp.Scratchpad2 = r.sp2; window.sendFpUpdate?.(t.Guid, { Scratchpad2: r.sp2 }); }
  // The altitudes live on the track, in this browser only: the shared update channel carries
  // scratchpads, type, owner and handoff, nothing else.
  if (r.reqAlt != null) t._reqAltOverride = r.reqAlt === 0 ? 0 : r.reqAlt * 100;
  if (r.asgAlt != null) t._assignedAlt = r.asgAlt === 0 ? null : r.asgAlt * 100;
  if (r.pilotAlt != null) {
    // "Pilot-reported altitude cannot be entered if Mode-C is available" (§5.6.3, ILL FNCT).
    const hasModeC = t.Altitude?.Value != null && t.Altitude.AltitudeType !== 2;
    if (hasModeC && !t._modeCOff) { setResponse("ILL FNCT"); return; }
    t._pilotAlt = r.pilotAlt === 0 ? null : r.pilotAlt * 100;
  }
  if (r.type) {
    fp.AircraftType = r.type.type;
    window.sendFpUpdate?.(t.Guid, { AircraftType: r.type.type });
  }
}

// Aircraft click → set as "clicked plane" + handle implicit commands.
// scope.js binds clicks; we expose this entry point.
window.setResponse = setResponse;
window.PA = PA;
window.previewSetClickedPlane = (plane) => {
  PA.clickedPlane = plane;
  if (!PA.buffer) {
    // Clicking a track in an unacknowledged Conflict Alert acknowledges it first
    // (CRC STARS § STCA: "click either of the two tracks") — silences the alert
    // and turns CA solid red. Consumes the click.
    if (plane && plane._stca && !plane._caAcked && window.starsAckCA?.(plane)) {
      refreshPreview();
      return;
    }
    // Slewing a track with an unacknowledged SPC / MSAW alert acknowledges it first
    // (RadarWindow.cs:2885-2909) — the annotation stops blinking. Consumes the click.
    const beaconSpcSquawks = ["7500", "7600", "7700", "7777", "7400"];
    const hasSpc = plane && (beaconSpcSquawks.includes(plane.Squawk) ||
      (Array.isArray(plane._spc) && plane._spc.length) || plane._msaw);
    if (hasSpc && !plane._spcAcked) {
      plane._spcAcked = true;
      if (plane._msaw) plane._laAcked = true;
      refreshPreview();
      return;
    }
    // Slewing a track showing "ADB" removes it (Rev 30 §5.7.7); slewing an owned track showing
    // "DA" removes that (§5.7.8). Local to this scope: nothing is sent back to the feed.
    if (plane && window.starsAdsb?.adb(plane)) {
      plane._adbUntil = 0;
      refreshPreview();
      return;
    }
    if (plane && plane._owned && window.starsDaShown?.(plane)) {
      plane._daRemoved = true;
      refreshPreview();
      return;
    }
    // Empty buffer + click = the implied-command priority chain (accept handoff,
    // clear pointout, beacon readout, toggle FDB) — RadarWindow.cs:2708-2768.
    processImplied(plane);
  } else {
    // Buffer + slew = run the typed command against this track (DGScope
    // ProcessCommand(Preview, clickedplane, enter: false)). The callsign used to
    // be appended to the text first, so "2A" became "2A AAL123" and every
    // length-routed slew command (handoff, scratchpad, type, SPC) did nothing.
    const r = executeCommand(PA.buffer.trim(), { clickedPlane: plane, enter: false });
    if (r !== "keep") { PA.buffer = ""; PA.f7Initiated = false; PA.caInitiated = false; }
  }
  PA.clickedPlane = null;
  refreshPreview();
};
// Right-button slew (TI 6191.409 Rev 30 §6.13.29-30). FLT DATA (F9) + right slew toggles the
// track's Secondary data block (ILL TRK unless it has a Full data block); a right slew with
// nothing pending removes the SDB it shows (ILL TRK if it shows none). Only one SDB at a time.
window.previewRightClick = (plane) => {
  const st = window.starsState;
  if (!st || !plane) return;
  const line = PA.buffer.trim();
  if (line === "FD" && !PA.f7Initiated) {
    PA.buffer = "";
    const fp = trackToFp.get(plane.Guid);
    if (dataBlockMode(plane, fp) !== "FDB") { setResponse("ILL TRK"); return; }
    st.sdbGuid = st.sdbGuid === plane.Guid ? null : plane.Guid;
    if (st.sdbGuid) window.starsPollTbfmForSdb?.();
    refreshPreview();
    return;
  }
  if (line) return;
  if (st.sdbGuid === plane.Guid) { st.sdbGuid = null; refreshPreview(); return; }
  setResponse("ILL TRK");
};
// Slew of an empty map location with something in the preview area (*T from a
// point, F P / F S / F D * placement, …). With an empty preview a map click is
// just a click.
let _mapClickGeo = null;
function opts_mapGeo() { return _mapClickGeo || window.mouseGeo?.() || null; }
window.previewMapClick = (geo) => {
  if (!PA.buffer) return false;
  _mapClickGeo = geo;
  try {
    const r = executeCommand(PA.buffer.trim(), { clickedPlane: null, enter: false });
    if (r !== "keep") { PA.buffer = ""; PA.f7Initiated = false; PA.caInitiated = false; }
  } finally { _mapClickGeo = null; }
  refreshPreview();
  return true;
};
window.previewClearAll = clearPreviewAndTools;
window.refreshPreviewArea = refreshPreview;
window.mountPreview = mountPreview;
