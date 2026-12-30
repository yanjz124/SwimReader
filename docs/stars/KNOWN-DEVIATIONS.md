# Known Deviations from WPF DGScope

This file logs every place the web port can't bit-for-bit match the WPF
program. Every entry must include: WHAT differs, WHY (the platform constraint),
HOW CLOSE the workaround gets, and a TEST suggestion.

If you add a new feature and discover a new gap, append it here in the same
shape.

---

## Anticipated gaps (added before implementation; will revisit after)

### G1 — Font rendering pixel parity
- **What:** WinForms text rendering vs. browser text rendering produces
  slightly different anti-aliasing on glyph edges; ClearType behavior in
  WinForms is OS-controlled, browser is engine-controlled.
- **Why:** No browser API exposes WinForms-equivalent glyph hinting.
- **Workaround:** Ship the exact STARS font (TTF) the WPF program uses; force
  `text-rendering: geometricPrecision; -webkit-font-smoothing: none` on render
  surfaces; pixel-snap glyph positions.
- **Closeness:** ≥99% on individual glyphs; possible 1px shimmer on diagonals.
- **Test:** Side-by-side screenshot diff of a sample data block stack.

### G2 — Owned keyboard shortcuts
- **What:** Browser/OS owns `F11` (fullscreen), `F5`/`Ctrl+R` (reload),
  `Ctrl+W`/`Cmd+W` (close), `Ctrl+T` (new tab), `Ctrl+Tab`, system meta keys.
- **Why:** Browsers refuse to forward these to JavaScript.
- **Workaround:** Suppress what we can via `keydown` `preventDefault`; document
  substitute key sequences in the in-app help.
- **Closeness:** Full STARS coverage minus the listed system keys.
- **Test:** Walk the entire CRC keybinding table; mark each as native vs.
  substituted.

### G3 — Multi-monitor / secondary displays
- **What:** WPF opens additional `RadarWindow` instances; in a browser these
  become popup windows (require user gesture) or browser tabs.
- **Why:** Browser security model.
- **Workaround:** Secondary displays open via "Open Display" button (user
  gesture). Each window connects independently to the same backend.
- **Closeness:** Identical behavior inside each window; OS-level window
  management is the user's job.
- **Test:** Open two secondary displays, assign different TCPs, verify
  independence.

### G4 — Audio gating
- **What:** Browsers refuse to play audio before a user gesture.
- **Why:** Chrome/Firefox/Safari autoplay policies.
- **Workaround:** First alert beep silent; subsequent beeps play normally
  after any user click/key. Show one-time "Click to enable sound" banner.
- **Closeness:** ≥99% of session audio; first-ever sound on a fresh load is
  silent.
- **Test:** Trigger STCA at session start before any interaction.

### G5 — OpenGL → WebGL primitive parity
- **What:** WPF uses OpenTK (immediate-mode `GL.Begin`/`GL.Vertex`). Modern
  WebGL2 requires vertex buffers.
- **Why:** WebGL1/2 don't expose fixed-function pipeline.
- **Workaround:** Build a thin immediate-mode wrapper that batches the same
  primitive calls into VBOs each frame. Render order, color, line width
  preserved.
- **Closeness:** Visually identical; performance characteristics differ (web
  is typically faster on the same GPU).
- **Test:** Side-by-side render of a busy facility (>100 targets + maps).

### G6 — Right-click context menu
- **What:** WPF accepts right-click for STARS commands (`QU`, `QZ` insert,
  etc.); browsers default to OS context menu on right-click.
- **Why:** Browser default.
- **Workaround:** `contextmenu` event suppressed on the scope surface.
- **Closeness:** 100% inside scope; user's browser context menu still works
  on the title bar.
- **Test:** Right-click a target → expect MCA insertion, not browser menu.

---

### G7 — Mouse-wheel zoom (Phase 1)
- **What:** WPF cycles the `Range` value through preset steps via DCB buttons.
  Web port adds mouse-wheel zoom on the canvas (multiplies Range by 0.85/1.18 per
  scroll tick, clamped to [1, 400]) as a convenience while the DCB doesn't exist.
- **Why:** Without a DCB yet, there's no other way to change Range in the
  Phase 1 build. The DCB itself is built in Phase 4.
- **Workaround:** Mouse-wheel zoom is additive — it doesn't remove or change
  the DCB Range cycle behavior. When Phase 4 lands, DCB cycle continues to
  work identically to WPF.
- **Closeness:** Additive convenience only; no replacement of WPF behavior.
- **Test:** Phase 4 verifies DCB Range cycle still works after wheel zoom.
- **Touch (2026-12-30):** a phone or tablet has no wheel, so a two-finger pinch on the
  scope does the same job: spread for a smaller range, pinch together for a larger one,
  whole NM, 1 to 512. Moving the two fingers moves the scope (the mouse's right-button
  drag), and the place between them stays between them, as on the ERAM scope. One finger
  only slews. Touches on the DCB or a panel are left alone.

### G8 — RangeRingsCentered initial value (Phase 1)
- **What:** WPF PrefSet defaults `RangeRingsCentered = false`. We default it
  to `true` on first load so users see range rings centered on the facility
  immediately. Right-click anywhere resets it to `false` exactly as WPF does
  (RadarWindow.cs line 1317-1318).
- **Why:** A fresh PrefSet has no saved `RangeRingLocation`, so a
  WPF-faithful `false` default would draw zero rings on first load (rings at
  geo 0,0 are far off-screen).
- **Workaround:** Centered-on-load; right-click to opt out (matches WPF
  behavior thereafter).
- **Closeness:** After first right-click, identical to WPF.
- **Test:** Open scope → see rings. Right-click 50nm NE → rings move there.

### G9 — Temp topbar (Phase 1 only)
- **What:** A non-WPF debug topbar at the top of the scope shows facility
  name, current Range, RR spacing, ScreenCenterPoint, and a link back to
  the picker.
- **Why:** During the port, having scope state visible helps verify
  behavior without an SSA.
- **Workaround:** Will be deleted in Phase 7 (SSA implementation).
- **Closeness:** Marked TEMP — Phase 7 removes it.
- **Test:** Phase 7 commit removes `#topbar` and CSS rules.

### G10 — RESOLVED: vNAS does serve video-map GeoJSON publicly
- **What it claimed:** that `data-api.vnas.vatsim.net` published only the
  video-map *catalog* and never the geometry, so an operator had to seed a
  CRC export tree by hand.
- **Why it was wrong:** we were looking at the wrong endpoint.
  `/api/artccs/{id}/video-maps/{mapId}` is the **admin** API and returns
  **401**, which read as "not public". CRC doesn't use it. CRC hardcodes no
  endpoints at all — it asks `https://configuration.vnas.vatsim.net/` where
  everything lives, and that config names a static file store:

  ```
  videoMapBaseUrl = https://data-api.vnas.vatsim.net/Files/VideoMaps
  {videoMapBaseUrl}/{ARTCC}/{mapId}.geojson      → 200, no auth
  ```

  Verified byte-identical to the local CRC copy (ZJX
  `01KTWZMWDCE96H2S8XMBGT8XH0.geojson`, 132,419 B both sides). The same
  config also names `artccBoundariesUrl`, `nexradBoundingBoxesUrl`,
  `navDataUrl`, `aircraftCwtUrl` and the environment hub URLs, all public.
- **Now:** `StarsBridge` resolves `videoMapBaseUrl` from that config on its
  daily refresh (resolved, not hardcoded, so a move follows automatically)
  and fetches maps on demand. `crc-export/` is still written, but as a
  **cache**: a cached file is served only when it is at least as new as the
  catalog's `lastUpdatedAt` for that map, otherwise it is refetched. That is
  the same rule CRC applies, and it is what the old arrangement lacked — the
  Pi's seeded 2.8 GB tree had silently drifted dozens of maps per ARTCC from
  the published set.
- **Still true:** `POST /api/stars/upload-export` remains, for an offline
  install or an ARTCC vNAS doesn't carry. A download failure falls back to
  whatever stale copy is cached, since the wrong-vintage map still draws the
  right airport.
- **Test:** `GET /api/stars/videoMaps/{artcc}` reports `published` vs
  `cached` and which `source` it used; deleting a cached `.geojson` and
  re-requesting it through `GET /api/stars/videoMap/{artcc}/{mapId}` should
  return the same bytes.

### G11 — Max-blend → additive blend (Phase 2)
- **What:** RadarWindow.cs line 5310 sets `GL.BlendEquation(Max)` before
  drawing video map lines (overlapping lines show the brighter color).
  Canvas2D has no max-blend; the closest mode is `globalCompositeOperation
  = "lighter"` which is additive.
- **Why:** Browser 2D context limitation. WebGL supports MAX but the
  Phase 1 render path is 2D; switching to WebGL is a Phase 11 cleanup.
- **Workaround:** Use additive blending. For gray lines at 100% brightness
  overlap looks brighter (additive: 280→clipped to 255 white) instead of
  identical (max: 140→140). At default brightness ≤ 50% this is
  imperceptible. Phase 11 may move to WebGL2 and restore exact MAX.
- **Closeness:** Identical at low brightness; slight brightening at
  overlap points when brightness > 70%.
- **Test:** Side-by-side comparison of crossed map lines.

### G12 — FDB time-share timing is DGScope's
- **What:** The FDB cycles altitude+speed, scratchpad 1+type, altitude+speed, scratchpad 2 (or 1)+
  requested altitude, on DGScope's ONE_TWO_ONE_THREE clock (2.0 / 1.5 / 2.0 / 1.5 s).
- **Why:** TI 6191.409 §2.12 says which fields alternate (Fig. 2-20) but not how long each item
  shows or which field 3 item pairs with which field 5 item; both are site adaptation.
- **Closeness:** contents per the manual; only the timing and pairing are ours.

### G13 — Leader start point uses circle approximation (Phase 3b)
- **What:** WPF reads `PositionIndicator.BoundsF` (the rendered glyph's
  exact bounding box) to start the leader line. We approximate with a
  5-pixel radius from target center in the leader-direction vector.
- **Why:** Measuring per-glyph bounding box would require offscreen
  text measurement each frame; deferred to performance pass.
- **Workaround:** 5px radius circle approximation. Leader meets target at
  approximately the same point.
- **Closeness:** ≥99% visual match for the diamond glyph; up to 2px
  offset for `/` and `\` glyphs whose ink extends further from the
  geometric center.
- **Test:** Side-by-side diff at high zoom.

### G14 — DCB drag-to-scrub not implemented (Phase 4)
- **What:** WPF `DCBAdjustmentButton` lets the user middle-drag a button
  (RANGE, RR, LDR, brightness, etc.) for continuous scrubbing. Phase 4
  supports click (+1), right-click (−1), wheel (±1).
- **Why:** Drag math is straightforward but adds substantial pointer-
  capture complexity; deferred to Phase 11 polish.
- **Workaround:** Wheel and rapid clicks achieve the same end state.
- **Closeness:** Same final values, slower to scrub large jumps.
- **Test:** Try ranging from 6 to 200 via wheel — works, just takes ~30
  rotations.

### G15 — Brightness categories collapsed (Phase 4)
- **What:** WPF has `Brightness.FullDataBlocks`,
  `Brightness.LimitedDataBlocks`, `Brightness.OtherFDBs`,
  `Brightness.BeaconTargets`, `Brightness.PrimaryTargets` as separate
  fields. Phase 4 collapses to PrefSet-default `DataBlock`, `Position`,
  etc. FDB/LDB/OTH BRITE buttons all adjust `DataBlock`; BCN/PRI adjust
  `Position`.
- **Why:** Phase 1 PrefSet was simplified; revisiting now would dirty
  Phase 1's commit history.
- **Workaround:** All blocks/positions share one brightness value.
- **Closeness:** Identical when the user keeps all of them at one
  brightness (typical real-world usage); diverges if user sets FDB ≠
  LDB.
- **Test:** Phase 11 polish will expand PrefSet.Brightness and split
  the mapping.

### G16 — Command set incomplete (Phase 5)
- **What:** Phase 5 implements ~15 of the ~80 commands in CRC's Command
  Reference. Major omissions: INIT/TERM tracking, all handoff workflows,
  point-outs, CRDA setup, all dot commands.
- **Why:** Each command class has prerequisite state (sector ownership,
  CRDA RPC definitions, etc.) that arrives in later phases.
- **Workaround:** Unimplemented commands return "UNKNOWN CMD"; user can
  still operate the scope.
- **Closeness:** Highest-frequency 15 commands work; full table arrives
  through Phases 8 (handoffs/point-outs), 9 (CRDA), 11 (dot commands).
- **Test:** Walk the CRC keybinding table and mark each as
  implemented/deferred.

### G17 — Buffer model uses string vs WPF List\<object\>
- **What:** WPF accumulates `List<object>` of typed chars + F-key tokens.
  We use a plain string. F-key insertion writes the prefix into the
  buffer rather than as a distinct token.
- **Why:** Browser key events expose `e.key` as a string; a list-of-
  objects model adds no benefit.
- **Workaround:** Behaviorally identical for the printable character
  subset; F-key prefix insertion mirrors the user-visible effect.
- **Closeness:** 100% for currently implemented commands.
- **Test:** Press F5 → expect `QZ ` in preview; types after are
  appended; Enter dispatches.

### G18 — Handoff actions are local-only (Phase 8)
- **What:** INIT/TERM/`*`/PO/QP commands mutate `FlightPlan.Owner` and
  `PendingHandoff` in the local browser only. SwimReader's DSTARS
  endpoint is read-only — there's no upstream channel to propagate
  these state changes.
- **Why:** Server-side writes require: SwimReader.Server adapter to
  accept inbound updates, DSTARS auth handshake, SFDPS upstream
  injection (which doesn't exist — SFDPS publishes facility state, it
  doesn't accept controller actions). Bidirectional support is genuinely
  out of scope for a strict port pass.
- **Workaround:** Local-only state. The user sees the visual feedback,
  but other connected scopes don't see their handoffs.
- **Closeness:** Visual identical; behavior visible only locally.
- **Test:** Two browser tabs of the same facility/TCP: handoffs in tab 1
  not reflected in tab 2 until a fresh DSTARS update arrives (which
  won't carry the local changes).

### G19 — ATPA volumes + CRDA deferred to Phase 11 (Phase 9)
- **What:** ATPA's volume editor (per-runway airspace polygons + required
  separation tables) and CRDA's setup (runway-pair config, ghost track
  generation, stagger/tie modes) are not implemented in Phase 9.
- **Why:** ATPAVolume.cs is ~430 lines + a Windows Forms editor;
  CRDA depends on a full radar plot model. Both are substantial UI
  modules that need dedicated focus.
- **Workaround:** None for now. STCA covers the most operationally
  critical conflict detection.
- **Closeness:** STCA fires correctly for owned pairs; CRDA totally absent.
- **Update (2026-12-21):** ATPA is no longer inert where a DGScope ScopeServer
  profile exists (PCT): the server computes cones from the profile's
  `ATPAVolumes`, and the client keeps the F 2 ATPA state. Those volumes are
  community-authored, not FAA adaptation, and facilities without a profile
  have no ATPA at all. See G33 for the SSA lines.
- **Test:** Phase 11 polish will land both.

### G20 — MinSep uses now-snapshot vs future-projection (Phase 9)
- **What:** WPF `MinSep.CalculateMinSep` projects both aircraft forward
  along their tracks at velocity and finds the minimum-separation point.
  Phase 9 implements only the current-distance snapshot.
- **Why:** Future-projection search has a `DESIREDPRECISION = 0.01`
  iterative refine loop; faithful porting is straightforward but
  consumes a focused session.
- **Workaround:** Now-snapshot is operationally useful for "what's the
  current spacing?" queries; future-projection answer comes in Phase 11.
- **Closeness:** Identical when aircraft are not converging; conservative
  (overstates separation) when they are.
- **Test:** Phase 11 brings the projection search.

### G21 — Coast/Suspend list follows TI 6191.409, not DGScope (2026-12-20)
- **What:** DGScope drops a track 30 s after its last message and nothing
  else. The STARS operator manual (TI 6191.409 §2.15.2, Table 2-23) moves an
  owned track that has coasted for the total coast VSP (default 30 s) into the
  COAST/SUSPEND LIST, and keeps a track in a Special Condition on the scope
  until it reports again or the condition is acknowledged. Both are built
  (`renderCoastList` in `ssa.js`, `heldBySpecialCondition` in `scope.js`).
  Tab line numbers 0-99 are shared through `window.TabLines` for the flight
  lists that follow.
- **Not built:** status S (Suspend Flight Plan command), the NT/OR/SDBC/ZZ
  altitude indicators, center-owned tracks in the previous owner's list.
- **Our rule:** an entry also leaves after 30 minutes if the feed never
  deletes the flight plan.

### G22 — MULTI FUNC D flight plan readout is partial (2026-12-20)
- **What:** F7 D + slew, or F7 D + ACID / beacon code / tab line number +
  Enter, shows the flight plan in the readout area in the Table 5-17 layout
  (TI 6191.409 §5.7.1), with duplicate ACIDs or beacon codes in brackets.
  Enter on an empty preview erases it. More than 32 characters on one input
  line answers CAPACITY (Table 2-21).
- **Not built:** TAIS publishes no flight type, coordination or acquisition
  time, number of aircraft or Mode S equipage, so those fields are left out,
  and the format is chosen from which fixes the plan carries. "MORE" with
  Enter cycling through duplicates, and the modify mode the command starts,
  are not built. MULTI FUNC Z (track information, Table 6-1 in Rev 30, Table 6-19 in Rev 25) is not built:
  its heading is magnetic and most fields (sensor history, uncertainty,
  eligibility) are not in the feed.

### G23 — LA/CA/MCI list and list commands follow TI 6191.409 (2026-12-20)
- **What:** the LA/CA/MCI list is laid out as Figure 2-31 of Rev 30 (Figure 2-28 in Rev 25) (ACID, altitude or
  CST, abbreviation last; `A*B` pairs; newest alert on top; only flights whose
  full data block is shown here; title `CA/MCI` with MSAW inhibited). DGScope
  printed the abbreviation first. F7 T C / F7 T M + slew move the Coast/Suspend
  and LA/CA/MCI lists; F7 T C n sizes the Coast/Suspend list, with the
  `MORE: n/m` line when it overflows (§2.15, §4.9.6, §4.9.15). The LA/CA/MCI list holds at
  most 50 entries (Rev 30 §2.15.3).
- **Not built:** the VFR and Flight Plan lists (F7 T V, F7 T) answer ILL FNCT:
  they hold flight plans not yet tracked, which TAIS does not publish. The
  default Coast/Suspend size is adaptation; ours is 100. Lists are not pushed
  apart when moved over each other.

### G24 — Restriction areas and workstation notes (Shift+F12 AR) follow TI 6191.409 (2026-12-20)
- **Manual:** §6.6 (restriction areas: text, circles, closed and open polygons, move,
  delete, change / hide text, show / hide / stop blinking, the GEO RESTRICTIONS list) and
  §6.15 (workstation notes N1-N4). Appendix D Table D-1 puts these on F12 (preview "AR") and
  Table D-2 puts SIGN ON on Insert.
- **Key, owner's choice (2026-12-22): F12 is SIGN ON, as in DGScope, and AR is Shift+F12.**
  From 2026-12-20 to 12-22 the scope followed the manual (F12 AR, Insert SIGN ON); the owner
  asked for F12 back. Insert still signs on too.
- **Ours, not the manual's:** areas and notes live in this browser (localStorage, per
  facility) instead of being shared with every TCW/TDW at the site; there are no adapted
  areas (IDs 101-200) and no altitude restriction areas; graphics use the Map B brightness
  and color 1, dim gray, and the text is yellow (TI 6191.409 Table B-1 "Geo. Rest. Text";
  corrected 2026-12-21: it was list green, and this note wrongly said the manual gives no
  colors). Area colors 2-8 are "for DoD sites only" (§6.6, p. 6-36), so an FAA TCW keeps color 1; the list and notes default to the top right of the scope. A fix + bearing
  location converts the magnetic bearing with the same CONUS declination grid the ERAM
  scope uses.
- **Not built:** emergency airport display (*0-*4; the categories and runway criteria are
  adaptation) and the significant point (*F), plus the other AR functions in Table D-1
  (automatic runway assignment, system messages).

### G25 — Quick look, requested altitude and F I * follow TI 6191.409 (2026-12-20)
- **Manual:** `F Q` Enter / `F Q +` Enter disable quick look (§6.13.15); `F Q ALL[+]` Enter
  sets ALL or ALL+ and reads out "QL ALL" / "QL ALL+" (§6.13.14; it is not a toggle);
  `F R A [E|I]` Enter / slew shows or removes the requested altitude in Full data blocks
  (§6.13.23-24); `F I *` Enter clears the Preview area (§4.9.2).
- **Ours:** requested altitude is shown by default (the manual does not give the default),
  and a per-track choice wins over the position-wide one. The cursor home commands
  (`F I H S`, `F I N C`, `F I N H`) answer ILL FNCT, since a mouse has no home position.
- **Key layout:** the manual's PC key table (Appendix D) is the RPO keyboard, which differs
  from CRC's F-key layout on nearly every key (F1 IC, F2 RP, F3 SU, F5 HD, F6 DA, F9 VP,
  F11 CA, Page Up MAP, Page Down RANGE...). Insert (SIGN ON) follows it, though F12 is also
  SIGN ON and AR is Shift+F12 (owner's choice, G24), and so
  (2026-12-21) do the Table D-3 keys that do not clash with CRC: Shift+F1-F10 (CORE, SITE, WX,
  MODE, BRITE, LDR, CHAR SIZE, PREF, RNG RING), Page Up MAP, Page Down RANGE, Home CNTR, Delete
  CLEAR, Pause TGT GEN and Print Screen F13. MODE, PREF, TGT GEN and F13 answer ILL FNCT, since
  those functions are not built. LDR takes the length straight after the key; the manual goes
  through the DCB LDR button (§4.14.3). F1-F11 keep the CRC / DGScope layout, and End stays MIN
  (CRC) rather than the manual's DCB key.

### Which manual: TI 6191.409 Rev 30 (2026-12-20)
G21-G25 were written against Rev 25 (2016). They were rechecked against **Rev 30** (20 Aug
2019, STARS S6.00R8) and TI 6191.410 Rev 30 (the quick reference). The section, table and
Appendix D numbers they cite are the same in Rev 30, except the track data table (G22). Figure numbers moved by two or three
(the FDB is Fig. 2-20, the SDB is the new Fig. 2-21, the PDB is Fig. 2-22, the LDB Fig. 2-23,
the SSA Fig. 2-24, the LA/CA/MCI list Fig. 2-31), and code comments now cite Rev 30. Rev 30
keeps the RPO key table in Appendix D with F12 = AR (ours is Shift+F12, G24). Neither PDF is in the
repo. Their text layer is scrambled; reading them takes OCR (`pdftoppm` + `tesseract`).

### G26 — ADS-B indicators follow Rev 30 (2026-12-20)
- **Manual:** Fig. 2-20 field 1 and Fig. 2-22: a filled circle before the ACID (FDB) or the
  altitude (PDB) means the aircraft is not ADS-B equipped, a hollow circle means ADS-B data
  loss. Field 3 `ADB` is the data loss indicator, removed by a slew (§5.7.7) and, by default,
  after 10 s. Field 6 `DA` is an ADS-B duplicate target address, removed by a slew of the
  owned track (§5.7.8). `MULTI FUNC A D S * [E|I]` Enter toggles the indicators (not DA) at
  this display, with `ADS` in the SSA's `TW OFF:` line while off (§4.14.10, Table 2-19).
- **Ours:** the input is the TAIS `<adsb>` flag, now passed to the scope as `Adsb`. Its
  meaning is read as "ADS-B contributes to this track"; the TAIS spec is not in the repo, so
  that is **unverified**. Because a feed that never sets the flag would otherwise mark every
  aircraft not equipped, nothing is drawn until the scope has received at least one track
  with the flag set. "Not equipped" means a track that has never had the flag; one that had
  it and lost it is a loss. The circles are drawn shapes in the cell left of the block, so
  the ACID stays in column 0 over the altitude. DA is two live tracks with one Mode S code
  more than 3 NM apart (one facility briefly carrying two track numbers for one aircraft is
  not this condition). Slew removal is local to this browser.
- **Not built:** the ADS-B Ground Station list (§6.25) and the SSA's ADS-B station status:
  not in the feed. Replay recordings do not carry the flag, so replay shows no indicators.

### G27 — Secondary data block from TBFM (2026-12-20)
- **Manual:** the SDB is new in Rev 30 (§2.12, Fig. 2-21, §6.13.29-30). `FLT DATA` (F9) +
  right-button slew toggles one track's SDB (ILL TRK without a Full data block); a right
  slew with nothing pending removes it (ILL TRK if none). One at a time, on the side of the
  FDB away from the leader, both inside a box; not drawn when it has no data. Its fields are
  TSAS tools from TBFM: E + time to the runway ETA, S + time to the runway STA (m:ss under
  ten minutes), speed advisory fix, IAS.
- **Ours:** E and S come from TBFM MIS (`/api/tbfm/eram`), the record for this callsign and
  destination with a runway schedule, polled every 15 s only while an SDB is up. A right
  click that does not drag is the right-button slew; a drag still pans. Live only.
- **Not built:** the speed advisory fix and IAS (TBFM MIS has neither), and the rest of TSAS
  (§6.29): slot markers, trajectories, timelines, the TSAS sequence number in field 0, the
  RNP `>`, early/late and advised airspeed in field 7, the TBFM runway in field 6, the TSAS
  DCB submenu and status list. TSAS exists only at adapted sites and its tools come from
  TBFM data our feed does not carry (advisories, slots).

### G28 — Other Rev 26-30 changes, checked (2026-12-20)
- **Built or already matching:** Lost Link 7400 `LL` SPC; RANGE 6-512 (the wheel zoom now
  also stops at 512); three clock phases for timesharing; LA/CA/MCI list cap of 50; VFR on
  top shows `P` when the feed's flight rules say so (Table 2-14); the aircraft category is
  shown as TAIS sends it, which at RECAT sites is the A-F wake category (Table 2-13).
- **Not built:** the RNAV caret next to the category (TAIS publishes no RNAV flag); field 2
  `▼` (FMA inhibit is not implemented; `Δ` and `+` are now G29); RBL bearing `777` (it marks
  an endpoint off the radar tileset, which has no meaning here); restriction area colors
  (DoD sites only); four-character exit fixes, ECID formats, Force PO coloring, PCT `*BBBB`,
  multiple-airport satellite lists, `WHO` in the LDB, `NOM`/`ISR`/`TRK`/`ZZ` (sensor and
  fusion states the feed does not carry).

### G29 — CA inhibit commands and MCI suppression follow TI 6191.409 §7.9-7.19, §8.1-8.2 (2026-12-20)
- **Built:** the CA key is **Ctrl+F11**. The TCW keyboard has CA in the F11 slot (F9 F10 CA
  F12), but F1-F11 keep the CRC layout the user chose (G25), which leaves F11 to the browser. `<CA> K` slew or ACID
  (§7.9), `<CA>` slew (§7.10), `<CA> P` slew, ACID, or ACID + slew (§7.11-7.12), `<CA> C [E|I]`
  with `CA INHIB <TCP>` in the SSA (§7.13), `<CA> M [code]` slew or `M ACID [code]` with the
  0477 default and the MCI SUPPRESSION list (§7.17), F7 T Q Enter / slew to hide and move it
  (§7.18-7.19), and the supervisor `<CA> A E|I` / `<CA> M E|I` (§8.1-8.2, SSA `CA` / `MCI`).
  Field 2 shows `Δ` for a CA or MCI inhibited track and `+` with MSAW inhibited too. Inhibits
  drop on handoff, a dropped or disassociated track, or lost ownership; MCI survives a coast.
  Rules in `stars/cainhib.js`, response messages per the manual's tables.
- **Ours:** everything is local to this scope. The manual makes all of these system-wide, but
  nothing is written back to the feed, so another scope still shows the alert. CA itself is still
  DGScope's server engine; the commands only filter which pairs are shown. Supervisor privilege
  is not checked. No CAPACITY - PAIR (the pair limit is adaptation). Clicking a server CA now
  acknowledges it: `starsAckCA` read only the local fallback scan's pairs, so it acked nothing.

### G30 — CA separation by area type and CA suppression zones, TI 6191.409 §2.16.3, §4.9.10/14, §8.4-8.5 (2026-12-20)
- **Built:** the server classifies every track into the manual's four area types (type 1 runway,
  type 2 approach, type 3 near, type 4 far, `src/SwimReader.Server/Ca/CaAreas.cs`) and checks each
  pair against the smaller of its two tracks' lateral standards. The type 1 and type 2 zones are
  per runway, as §8.4 places them on the runway capture box. Commands: `<CA> Q Q [apt]` toggles the
  CA Suppression zone list (Fig. 4-10, `BOS CA ZONE STATUS` / `ARPT CLR` / one line per type 2
  zone), `<CA> Q Q` + slew moves it, `<CA> Q apt [zone] S|C` suppresses or clears the airport's
  type 1 zones or one type 2 zone, `<CA> Q Z` clears them all; SSA `CA ZONE` while a zone set by
  command is in effect (see below).
  A track in a set zone takes no CA or MCI alert.
- **Ours, because it is adaptation:** every number. Type 1 is the cutoff point (1 NM out) to 2 NM
  down the runway, 0.5 NM either side, below field + 1,000 ft; type 2 the cutoff to the initiate
  point (20 NM out), 1 NM either side to 10 NM and widening to 1.5 NM at 20 NM, below the 3°
  glideslope + 1,500 ft; type 3 within 15 NM of
  a runway threshold below field + 6,000 ft; type 4 the rest. Lateral standards from JO 7110.65
  5-5-4: 1 NM in type 1 (7110.65 has no radar standard on the runway), 2.5 NM in type 2 within 10 NM (3 NM
  in its outer part, where 5-5-4 does not allow 2.5), 3 NM in types 3 and 4 (5-5-4's 5 NM applies beyond 40 NM of the antenna, and the antennas are not known
  here). Vertical stays 1,000 ft. Zones exist only for K/P four-letter airports in the runway DB;
  type 2 zones are named by runway id, not an adapted name. Defaults: type 2 zones SET, type 1 CLR
  (as Fig. 4-10 shows BOS). The default airport for `CA Q Q` is the zone airport nearest the scope
  center. Zone state is local to this scope like G29, and the supervisor privilege is not checked.
- **Replaced:** DGScope's auto-built 30 NM final-approach corridors, which suppressed CA on every
  final from the threshold out. A profile's own `ConflictAlertSuppressionVolumes` still apply.
- **Changed 2026-12-21:** type 2 first ended 10 NM out and was 1 NM wide. Parallel finals join
  12-20 NM out, so aircraft side by side there (often about 1 NM apart, converging in altitude on
  the step-down) took the 3 NM type 3 standard and alerted on almost every parallel approach. The
  zone now reaches 20 NM and widens past 10 NM to take aircraft still turning on. Trade-off: an
  aircraft that overshoots toward the next final inside a set zone does not alert.
- **Ours, 2026-12-21:** §8.5 lights SSA `CA ZONE` while any zone is set. Our default SET type 2
  zones stand in for adaptation and exist at every K/P airport in the facility, so the indicator was
  on at every scope all the time. It now counts only zones a controller set: type 1 zones, or type 2
  zones set again after `<CA> Q Z`.

### G31 — Emergency airports / heliports and the Hospital list, TI 6191.409 §7.1, §7.2, §7.5-7.7 (2026-12-20)

- **Built:** `*` + slew + slew near a field (§7.1: readout for the field within 1 NM of the second
  slew, else `brg/range` between the two points), `*<0-4>[L]` + slew (§7.2: closest field taking
  that category, 0 = helipad, L = lighted; Enter steps to the next, `NOT FOUND` after the last,
  `ILL CATEGORY` for 5-9), the Figure 7-1 readout in the preview area until Enter or CLR, a
  blinking solid square on the field. `MULTI FUNC T H` Enter shows / hides the Hospital list
  (Fig. 7-2), `+ slew` moves it, `*<line#>` Enter blinks the hospital with its name for 60 s and
  removes the list (`ILL HOSP` for no such line). `stars/emergency.js`, `Services/EmergencyAirports.cs`,
  `/api/stars/emergency`, `/api/stars/hospitals`.
- **Ours, because it is adaptation:** the field list is NASR's operational public-use airports plus
  every operational heliport. The aircraft category a field takes is from its longest hard-surface
  runway: 8,000 ft and up 1, 5,000 2, 3,000 3, anything shorter 4 (1 is the most demanding, as
  §7.2's note implies). The name is the NASR name with generic words (RGNL, MUNI, INTL, ...)
  dropped, cut to 12 characters. UNICOM is FRQ.csv's UNICOM, else CTAF. Pilot controlled lighting
  is not read, so PL is always blank. The square lasts 30 s. Bearings are magnetic with the field's
  declination; the §7.1 point-to-point fallback is true. The Hospital list is the heliports within
  40 NM of the facility's center whose name says hospital / medical / health (so every entry shows
  H; a real list can name hospitals without a helipad), closest first, at most 20.

### G32 — Significant point readout, weather command and weather status, TI 6191.409 §6.18, §4.6, Table 2-15 (2026-12-20)

- **Significant point (§6.18, Fig. 6-20):** `*F` + slew the point of interest, then slew near a
  significant point (the nearest one whatever the distance, plus up to five more within 1.0 nm) or
  type its name and Enter. The readout goes to the preview area as `brg/range name` over a second
  line, bearing and range left off under 1 nm, and a square blinks on each point in the blinking
  data block color. `FORMAT` for an unknown name. `Services/SignificantPoints.cs`, `/api/stars/sigpoint`,
  `cmdSigPoint` in `preview.js`.
  **Ours, because it is adaptation:** the significant points are NASR's fixes, navaids and airports,
  and the second line is the NASR navaid type, `FIX`, or the airport name. The square lasts 30 s.
  Bearings are magnetic with the declination of the nearest airport within 150 nm of the first slew.
- **Weather command (§4.6, keyboard form):** `WX<1-6>` toggles a level, `WX<1-6>E` / `I` enables or
  inhibits it, `WXA` toggles between all levels and the ones enabled before, `WXC` clears; a digit
  outside 1-6 answers `RANGE LIMIT`, anything else `FORMAT`. It drives the same state as the DCB
  WX1-WX6 buttons.
- **Weather colors (Fig. 4-6):** levels 1-3 one color, 4-6 another, each trio no / light / dense
  stipple, drawn behind every other graphic. The manual names the colors only (blue, mustard); the
  RGB values are DGScope's. Fig. 4-6 puts the light stipple on 2 and 5; the §4.6 prose says 2 and 4,
  and the figure is followed.
- **Weather level status (Table 2-15 field D):** the SSA lists in cyan the levels the current NEXRAD
  volume has echo in, enabled ones in parentheses (`1 (2) (3) 5 6`). "Being received" is read as
  "present in the volume", since a NEXRAD product has no per-level receive status. The SSA FILTER
  WX button is not built (the scope has no SSA filter).
- **`.autotrack` (CRC Table 39)** answers `ILL FNCT`: it takes track control of departures, and
  track ownership here is the live facility's, from TAIS.

- **G33: implied assigned, pilot-reported and requested altitudes are local** (409 Table 5-15).
  The scope's update channel to the server carries only scratchpads, type, owner and handoff, so
  +ddd, ddd and ++ddd are kept on the track in this browser and are not seen by other positions.

- **G34: MULTI FUNC M and Z are partial** (409 §5.6.14, §6.28, Table 6-1). Mode C off (F M +
  slew) changes this browser's data block only: conflict alert runs on the server and keeps
  using Mode C. The Z track readout leaves TK, SIM, UN, EL and PF blank because TAIS does not
  carry them, and HD is the true ground track, not magnetic.

- **G35: auto offset uses our shared rule, not STARS's** (409 §4.14.4, 2026-12-21). The manual
  says auto offset moves Full data blocks, by leader length first (if adapted) and then leader
  direction, to avoid other Full data blocks and TCP position symbols, and leaves a block whose
  direction was set by hand or by rules adaptation alone unless the track is in a conflict or MCI
  alert. It gives no algorithm. DGScope re-picked every direction each frame. Ours, owner's ask:
  the shared engine in `shared/auto-offset.js` (also on ERAM and ASDE-X) keeps the preferred
  direction until it conflicts, then takes the first free direction and holds it 10 s; it also
  avoids every target symbol and history dot (the manual names position symbols only); the
  clearance grows as the range shrinks and shrinks as blocks fill the screen. Not built: leader
  length positioning and the conflict/MCI exception (a hand-set direction never moves). On a
  crowded screen two refinement sweeps re-place each movable block against all the others'
  final places, weighting a covered target 6, a history dot 3 and another block 2 (2026-12-22).

### G36 — Video maps per position and area, and the MAPS submenu (2026-12-22)
- **CRC / vNAS:** the DCB maps are "determined by the TCP that the display is configured for"; a
  `mapGroup` has 38 slots: 6 on the Main DCB and 32 on the MAPS submenu, then GEO MAPS and
  CURRENT (docs Fig. 4 draws 32, though its table says 30; 409 Table 2-6 says up to 32).
- **Ours:** the scope can be opened on an area with no TCP signed on, which CRC cannot do. It then
  uses the group of that area's positions, a starred position first. A TCP that no group lists
  falls back to the area's group and then to the facility's first, where CRC would have no maps.
- **Ours:** a submenu too long for the window runs off the end and scrolls with the wheel (a
  wrapped second row was tried on 2026-12-22 and the owner rejected its look). It slides back over
  the bar only when its button is at the very end. The CURRENT list's title ("CURRENT MAPS") and the lists'
  starting place are guesses; a long list scrolls with the wheel. Whether CRC lets an always
  visible map be switched off is not documented; here it cannot be.

(Phase implementations will append G37+ as discovered.)

### G33 — SSA INTRAIL lines follow TI 6191.409 Rev 30 fields M2/M3 (2026-12-21)
- **What was wrong:** the SSA printed "INTRAIL ON: " followed by every active
  ATPA volume (at PCT about 40 IDs on one line), and "INTRAIL 2.5 ON: " with
  every 2.5 nm volume. That was DGScope's `RenderStatus`; the real SSA does not
  list enabled volumes.
- **Manual (409 Rev 30 Table 2-19, p. 8-53, p. 8-55):** M2 shows "INTRAIL ON"
  with no list when none of the volumes of interest to this TCP has been
  disabled since the last configuration change, else "INTRAIL OFF" and the
  disabled volume IDs (example "INTRAIL OFF: RG1 RG2 RG3 RG4"). M3 lists the
  volumes with 2.5 nm reduced separation enabled ("INTRAIL 2.5 ON: RG5 RG6").
  Both end in "+" when the volumes don't fit, and neither shows when ATPA is
  disabled system-wide, in which case "INTRAIL" goes on the System OFF
  indicators line.
- **Now:** `stars/intrail.js` (tested in `tests/js/stars-intrail.test.js`)
  builds both lines that way and `ssa.js` shows them.
- **Ours:** the manual gives no width for "space limitations". We cut at 32
  characters, the length STARS uses for the SSA's other free text (GI text,
  system messages). "Of interest to this TCP" is per-position adaptation we
  don't have, so every volume in the profile counts; the 2.5 line can still
  be long at PCT and ends in "+".
- **Data:** the volumes come from the DGScope profile, not FAA adaptation (G19).
