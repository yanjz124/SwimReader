# FSM demand, GDP and GS modeler (`/tfm/demand`)

Code: `tools/SwimServer/wwwroot/tfm/demand.*`, `TfmsDemand.cs`, `Services/GsModel.cs`.

Sources: **ALG** = FSM v8.4 Algorithms (App. C RBS++, C.5.7 ground stop, C.6 airborne holding);
**ADL** = ADL File Specification v14.1; **REF** = March 2012 FSM refresher and FSM/ESM 13 deck
(screenshots); **ADV** = Advisories and General Messages v1.3.

| Feature | Source | Status | Ours / reason |
|---|---|---|---|
| Bar graph window, 15/30/60, tabs, legend, colors | REF | REAL | |
| Status colors (Arrived, Active, EDCT, Irregular, Departing, Past Dept) | REF | REAL | EDCT from SFDPS; Irregular from TFMS diversion flag only |
| "Arr/Dep Status" tab content | REF | OPEN | Not confirmed what FSM shows there |
| Rate line from AAR/ADR | FSM | APPROX | TFMS aptc, TFDM, TBFM; TFDM forecast dots are ours |
| ETD/ETA prefixes | ADL items 7, 10 | APPROX | Only A/P/S/E/C derived; L/T/N/R/M never produced |
| GDP modeler | ALG App. C | APPROX | No compression, substitutions or existing EDCTs |
| GS modeler | ALG C.5.7 | APPROX | No arrival fix / type / carrier filters |
| Proposed advisory draft | ADV | REAL | Marked as a model |
| Menu bar File / View / Bar Graph / Display / Help, Open Element, Rates | REF | OPEN | Compare item by item |
