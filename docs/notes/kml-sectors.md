# KML Sector Boundaries (legacy — see FAVs above)

Place KML files in the repo root (gitignored, not committed):
- `AllSectors.kml` — auto-loaded by eram.html via `/api/kml/AllSectors.kml`
- `AllHighSectors.kml`, `AllLowSectors.kml` — available via API, toggleable in sidebar
- KML categories parsed from `<name>` tags: UHI (ultra-high), HI (high), LO (low), APP (approach)
