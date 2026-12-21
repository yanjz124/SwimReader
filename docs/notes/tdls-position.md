# TDLS clearance delivery position (`/tdls/{airport}/position`)

A replica of the TDLS PDC/CPDLC clearance delivery screen, after the vNAS vTDLS documentation
(no FAA TDLS manual is published): DCL list of flights to clear (FDIO terminal strips, 45 min
lead, ours), PDC and CPDLC lists from live TDES clearances, a flight plan window whose per-SID
defaults are learned from the airport's own clearances, D-ATIS letter. `wwwroot/tdls/position.*`
and `pdc-parse.js` (parses and composes the clearance text). Send and Dump stay in the browser;
nothing reaches an aircraft. Workstation app `tdls` (Applications > Tower). Every feature's
source and every deviation is in `docs/tdls-sim.md`; keep it current when the page changes.
