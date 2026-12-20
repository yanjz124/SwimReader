# CRC STARS Reference

**Authoritative source:** https://docs.virtualnas.net/crc/stars/ — the official CRC/vNAS STARS
documentation. This file is a curated local capture of the rules the web STARS port (`/stars`,
`tools/SwimServer/wwwroot/stars/`) must match. **When porting any STARS feature, command, color,
or behavior, consult this file and the live docs first — match exactly, invent nothing.** If a
detail isn't captured here, fetch the live page and add it.

The live docs cover these sections: Display Control Bar (DCB), System Status Area (SSA), Preview
Area, System Lists, Video Maps, Compass Rose, Tracking Aircraft, Handoffs, Point Outs,
Consolidation, Coordination, Data Blocks, Quick Look, Flight Plans, Track Association, Short Term
Conflict Alerts (STCA), Special Purpose Codes, Predicted Track Lines (PTLs), TPA J-Rings and
Cones, ATPA, ATIS/GI Text, CRDA, Secondary STARS Displays, NEXRAD, VATSIMisms, Display Settings,
Differences From vSTARS, Command Reference.

---

## Colors & Ownership

| Element | Color |
|---|---|
| Owned track (you have / had control) | **white** |
| Track owned by another controller | **green** |
| Point out (to/from you) | **yellow** (blinking yellow when incoming, pending) |
| Pending handoff (accepted) | **blinking white** for 5 s, then green |
| Conflict Alert (CA) annotation | **blinking red** (unacknowledged) → **solid red** (acknowledged) |

- Taking control: "the data block will turn white and the position symbol will change to yours."
- Dropping: position symbol returns to an asterisk (or other symbol per factors).

## Position / Target Symbols (Tracking Aircraft)

| Symbol | Meaning |
|---|---|
| `*` (asterisk) | Unassociated track receiving a beacon code |
| `V` | Unassociated track squawking 1200 |
| square | Track squawking a selected beacon code group |
| `◇` (diamond) | Primary-only track (no transponder) |
| (your sector char) | A track you own — position symbol becomes yours |

STARS has **no** ERAM-style coast `#` / `\` / `+` glyphs.

## Data Blocks

- **LDB (Limited):** unassociated tracks. Beacon code + altitude by default; clicking reveals
  ground speed temporarily.
- **PDB (Partial):** associated tracks owned by **other** controllers. Line-2 content only
  (altitude / ground speed time-sharing with scratchpad and aircraft type). Shown in **green**.
- **FDB (Full):** tracks you own, being handed off to you, or pointed out to you. Shown in
  **white** (own) / **blinking yellow** (incoming point out) / **blinking white** (accepted handoff).
  - **Line 1:** aircraft callsign
  - **Line 2:** Mode C altitude (time-shares with scratchpad 1/2) · handoff-recipient indicator
    (single char, center) · ground speed (time-shares with aircraft type / requested altitude)
  - **Line 3:** reported and assigned beacon codes if not squawking the assigned code

## Special Purpose Codes (SPC)

Displayed as a **two-character** identifier in data-block **line 1**, plus an SSA indication and
an audible alert. **Acknowledge by clicking the track.**

| Squawk | Code | Meaning |
|---|---|---|
| 7700 | `EM` | Emergency |
| 7600 | `RF` | Radio failure |
| 7500 | `HJ` | Hijack |
| 7777 | `MI` | Military intercept |
| 7400 | `LL` | Lost link |

**Non-beacon SPCs (CRC Table 13)** — assignable only by hand, never from a squawk:

| Code | Meaning |
|---|---|
| `OD` | Opposite Direction Operations |
| `ME` | Medical Emergency |
| `MF` | Minimum Fuel |
| `LN` | Medevac |

### What CRC does NOT specify here (checked against the live docs, 2026-11-03)

Worth recording, because the gaps are where it is tempting to "fix" us into matching DGScope and
thereby move *away* from the standard:

- **No colour is given for the SPC identifier in the data block.** The only colour CRC states is
  for the SSA, "The red `RF EM` line displays any currently-active SPCs" — so the SSA SPC line is
  **red**, and that example is **space-separated**. DGScope renders `OD/ME/MF/LN` in yellow as a
  second label and joins codes with `/`; both are DGScope's choices, not CRC's. We draw the
  two-char id red, consistent with that SSA line.
- **The whole data block does NOT turn red for an SPC, and we no longer do it.** CRC says only
  that "the associated two-character identifier will be displayed in the first line of the data
  block"; its one red data-block item is CA, "blinking red in the top line". Its target-colour
  descriptions are white = owned, green = another controller's, cyan = highlighted, yellow =
  incoming point out, red = CA — there is no emergency block colour. DGScope has one
  (`RadarWindow.cs:5436 if (Emergency) → DataBlockEmergencyColor`) and this port copied it,
  which **overwrote the ownership colour**: an emergency on your own frequency rendered exactly
  like one three sectors away. That is the warning at the top of this section happening for real.
- **No separator is documented for multiple codes in a data block.** CRC's only multi-code example
  is that space-separated SSA line, which is what we follow.
- **No blink behaviour is stated for the SPC identifier.** Only CA is documented as blinking.
- **The LA/CA/MCI list's colour and ordering are not specified.**

### Where the real STARS manual fills these gaps (TI 6191.409 S6.00R4, 2016)

The FAA/Raytheon operator manual (TI 6191.409, §2.11-2.13, Figs. 2-18 to 2-21, Table 2-11) and its
quick reference cards (TI 6191.410) answer most of the above. They are not in the repo; where they
settle something CRC leaves open, the scope now follows them:

- **Field 0 colors and separator.** "Special Conditions and Safety Alerts (in Red) and Cautions
  (in Yellow)". Primary SPCs HJ RF EM LL and LA/CA are red; MI and other adapted secondary codes
  (here OD/ME/MF/LN) are yellow. Each "flashes ... before acknowledgement and steady ...
  after". "If multiple indicators apply, they are separated by a virgule ( / )."
- **SSA field I, "Active SPC Codes (Red or Yellow)"**, e.g. `HJ RF EM LL MI`, space-separated,
  and field J system off indicators (`MSAW` when MSAW is inhibited system-wide).
- **LDB** (Fig. 2-20): line 1 reported beacon code (plus `ID` on SPI), line 2 Mode C altitude,
  two blanks, ground speed (`2234` / `120 15`). **This differs from the CRC line above** ("Beacon
  code + altitude by default; clicking reveals ground speed"); the scope follows the manual.
- **PDB** (Fig. 2-19): altitude time-shares with scratchpad 1 only; then the handoff receiver,
  ground speed, `V` for VFR and the aircraft category (`085 H`); `ID` on SPI.
- **FDB**: `CST` replaces the altitude on a coasting track; while LA or CA is up the altitude
  stops time-sharing with the scratchpads; `*` after the ACID marks MSAW inhibited.
- **Unassociated position symbols** (Table 2-11): `*` Mode C, `+` no Mode C, `□` / `Δ` the same
  when the code is selected, `V` for 1200 ahead of a selected code, `◇` primary only.


## Short Term Conflict Alert (STCA / CA)

**Trigger logic:** two tracks within **3 NM horizontally AND 1,000 ft vertically** **with
non-increasing separation** (closing or constant — a passing/diverging pair does NOT alert).
Detection runs continuously.

**Display:** the conflicting track shows **`CA` in blinking red in the top line of the data
block**, and an **alert tone sounds continuously** until acknowledged. (It is an annotation — the
rest of the block keeps its normal color; it is NOT a whole-block multi-color flash.)

**Acknowledge:** **click on either of the two tracks** → tone silenced, the `CA` text becomes
**solid red**.

**LA/CA/MCI list:** lists tracks in MSAW/Low-Altitude alert (not yet in CRC STARS), Conflict
Alert, or **Mode C Intruder (MCI)** status. MCI = an unassociated track in conflict-alert status;
it shows its **beacon code** instead of a callsign.

> Verified against our implementation 2026-11-03: `ssa.js lacamciId()` returns the flight-plan
> callsign when there is one and the padded reported beacon code otherwise, which is this rule.
> `DgScopeAdapter` labels a pair `CA` when both tracks are associated and `MCI` otherwise — also
> this rule. **DGScope decides it from `FlightPlanCallsign` being empty instead; do not "correct"
> ours to match it.** CRC defines associated as *owned*, which is what we key on.

**Who can alert (vSTARS Controller's Guide / Command Reference, DGScope `MSAW.cs` + `ConflictAlertSystem.cs`
— CRC doesn't document MSAW/LA):**
- **Associated vs unassociated here = owned vs unowned** — a track someone has in track control vs one
  nobody owns (an uncorrelated 1200, or a plan with no owner).
- **LA (MSAW)** — only associated tracks. An unassociated target **never** raises LA. VFR plans are
  auto-MSAW-inhibited (shown with `*` after the ID); `<MULTIFUNC>V/Q <SLEW>` inhibits/toggles per track,
  `VMI`/`VME` inhibit/enable system-wide. MSAW suppression volumes (e.g. approach paths) inhibit by area.
- **CA** — at least one of the pair must be an owned associated track. Associated + associated = **CA**;
  associated + unassociated = **MCI** in the list (the intruder shows its beacon code); two unassociated
  targets never alert. Tone sounds only if you track either target (vSTARS). `<CA>K <SLEW>` toggles CA for
  a track; `<CA>AI`/`AE` inhibit/enable. CA suppression volumes cover localizers/patterns.

## Handoffs

- **Outgoing:** data block changes to indicate pending handoff. When accepted, the receiving
  controller's position symbol shows for **5 s in blinking white**, then converts to green.
- **Incoming:** data-block format changes to the incoming-handoff state. **Accept by clicking the
  target**; position symbol converts to yours.

## Point Outs

- **Incoming:** FDB appears in **blinking yellow** with a `PO` indicator **after the callsign**.
- **Outgoing:** `PO` indicator after the callsign with the receiving TCP shown.
- **Accept** by clicking (blinking stops, returns to solid yellow). **Reject** with the `UN`
  command. **Convert to handoff** with the `**` command.

## Track control commands (Tracking Aircraft)

- **Start track:** `F3` (INIT CNTL) → aircraft ID → click target. Track must be associated with a
  flight plan and assigned squawk.
- **Drop track:** `F4` (TERM CNTL) + click target, or `F4` + callsign/beacon + Enter.
