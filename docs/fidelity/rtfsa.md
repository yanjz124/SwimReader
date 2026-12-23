# RT-FSA compliance (`/tfm/compliance`)

Code: `tools/SwimServer/wwwroot/tfm/compliance.*`, `Services/EdctCompliance.cs`.

Source: **UG** = RT-FSA 9.0 User's Guide (Compliance Report, Exclusions, How RT-FSA Measures
Compliance, App. A and B); 8.4 also held.

| Feature | Source | Status | Ours / reason |
|---|---|---|---|
| Title banner, left menu, report / summary / main / admin / help views | UG | REAL | |
| GDP/AFP window (-5, +5), CTD held at departure | UG | REAL | |
| GS rule (ARTD >= CTD) | UG App. A | REAL | |
| Control Action inference | UG | APPROX | SFDPS `TMI_IDS` format unread; inferred from TFMS |
| Exclusions | UG App. B | APPROX | Only "ARTD changed after it was received". Ours: a flight whose CTD was first seen after takeoff is left out, since the CTD it held is unknown |
| Non-compliance reasons | UG | REAL | Stored on our server |
| Report layout, TEXT VERSION, workbook CSV | UG | REAL | |
| FCA Arrival Compliance, Cancels That Flew | UG | GRAYED | No CTA / cancellation data |
| Light scrollbars | none | OURS | The page used the site's dark ones on white (rule in `demand.css`) |
