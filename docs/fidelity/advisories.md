# ATCSCC advisories (`/tfm/advisories`)

Code: `tools/SwimServer/wwwroot/tfm/advisories.*`, `Services/TmiAdvisories.cs`.

Source: **ADV** = Advisories and General Messages v1.3 (CSC/TFMM-10/1077).

| Feature | Source | Status | Ours / reason |
|---|---|---|---|
| Advisory text as issued (general, reroute) | TFMS FI `advisoryText` | REAL | Verbatim |
| Composed GDP / GS / AFP / CTOP advisories | ADV layouts | APPROX | Built from program parameters; number `###` when unknown |
| 68-character body wrap, unwrapped header | ADV | REAL | |
| Page layout (advisory list) | none | OURS | No real screenshot of the ATCSCC advisory page exists in the folder |
| Light scrollbars | none | OURS | The page used the site's dark ones on white |
