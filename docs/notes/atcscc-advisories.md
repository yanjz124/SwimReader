# ATCSCC advisories (`/tfm/advisories`)

GDP, ground stop, AFP, CTOP, reroute and general advisories as ATCSCC advisory text.
`Services/TmiAdvisories.cs` (`TmiAdvisories`, `AdvisoryFormat`, `FiInventory`), fed from
`TfmsBridge.ProcessFiMessage`; `GET /api/tfms/advisories?program=&apt=&hours=&all=`,
`/api/tfms/programs`, `/api/tfms/fi-inventory`; `TmiAdvisoryTests` pins it.

**The TFMData Flow Information schema carries all of it** (msgType GDP/GS/AFP/CTOP/GADV/REROUTE:
`gdpAdvisory`, `gdpCancel`, `gdpBlanket`, `gdpCompression`, `gsAdvisory`, `gsCancel`,
`afpAdvisory`, `afpCancel`, `afpCompression`, `ctopDefinition`, `ctopCancel`, `generalAdvisory`,
`reroute`), and before this the bridge dropped every one of them. **Whether our queue delivers
them was not known when this was written**: the raw sampler (`/api/tfms/msgtypes`) only looks at
the first 500 messages after a restart, and those are all flight lists. `/api/tfms/fi-inventory`
counts every msgType/first-element pair since start (samples with `?samples=true`, operator only),
which answers it after a day of traffic. A program is advised a few times a day at most, so an
empty page on a quiet day is not evidence either way.

Two kinds of text, labeled on the page:
- **AS ISSUED**: `generalAdvisory/advisoryText` and `reroute/.../advisoryText`, shown verbatim.
- **COMPOSED**: built from program parameters in the layout of the ATCSCC advisory reference
  (CSC/TFMM-10/1077 "Advisories and General Messages" v1.3; not in the repo). A line is left out
  when TFMS sent no value for it, and the number is `###` because program messages carry none.
  When a general advisory for the same action arrives (same element in its title, same header
  words, within 10 min) the composed copy takes its number and is hidden behind it unless
  `?all=true`.

Rules that render as plausible text when wrong:
- TFMS re-sends programs on refresh (`refresh="RFRS"`); the key is kind + element + status +
  update time, so a refresh is the same advisory seen again (`seen`), a revision a new one.
- **The header is never wrapped**: the reference's own proposed-GDP header is 69 characters,
  one over the 68-character body limit. Body lines wrap at 68.
- A CTOP cancel names the program only by `ctopName`; the definition is remembered by name to
  fill in its CTPnnn id and program time. Program time is earliest to latest **controlled** bin.
- "In force" (`Active`) is the latest composed advisory per program and element that is not a
  cancel, not PURGED, and not past `pgmExpTime`/valid end. Proposed programs are listed, marked.
- Kept 36 h, persisted to `flight-cache/tmi-advisories.json` on the TFMS purge timer and at
  shutdown, because a program is advised once and runs for hours.
