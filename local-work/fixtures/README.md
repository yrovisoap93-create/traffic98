# Fixtures — trimmed real-feed samples (T2)

All fixtures were fetched live on **2026-12-08 ~02:45–03:00 ET** with `curl`
(DNS-over-HTTPS via 8.8.8.8; this machine's DNS can't resolve some government
hosts directly — see sources.md). Trimmed to representative subsets; **original
field names preserved** so normalize/match tests run against real shapes.
Each file carries a `_trim_note` (and `_units` where relevant) explaining the cut.
The raw, untrimmed responses stay in `local-work/cache/` (not committed to the
handoff tree; they are large).

| File | Source | Records (kept/total) | Terms |
|---|---|---|---|
| `mdot_wzdx.json` | filter.ritis.org WZDx v4.1 (MD) | 16 / 103 | CC0 1.0 (feed's own license field) |
| `chart_incidents.json` | CHART getEventMapDataJSON.do | 8 / 60 | public JSON, no explicit license (see sources.md #2) |
| `chart_closures.json` | CHART getActiveClosureMapDataJSON.do | 7 / 88 | same |
| `chart_cameras.json` | CHART getCameraMapDataJSON.do | 12 / 553 | same |
| `chart_speeds.json` | CHART getTSSMapDataJSON.do | 12 / 298 | same; speeds in **mph** |
| `dc_camera_locations.json` | maps2.dcgis.dc.gov MapServer/93 | 0 (empty layer) | CC BY 4.0 (opendata.dc.gov) |

Regenerate with: `node local-work/tools/fetch_raw.js` (re-fetches raw feeds into
`local-work/cache/`; if a gov host fails on system DNS, use the curl+DoH commands
in sources.md), then `node local-work/tools/make_fixtures.js`.

## Caveats found while fetching
- CHART TSS speeds read **0 for every sensor at ~02:50 ET** (Sunday night). The
  CHART web table for the same sensors showed 53–65+ mph the previous evening.
  Treat 0 as "no vehicle / night", not as a dead feed; re-fetch at peak hours
  before using speeds for calibration.
- MDOT announced CHART **maintenance Tue Dec 8 + Wed Dec 9, 10 AM–12 PM ET**
  (site banner) — feeds may be stale/unavailable in that window.
- The DC open-data traffic-camera layer returned **0 features** — kept as an honest
  empty fixture; DC camera positions are not currently published there.
- DDOT's consumer camera app (app.ddot.dc.gov → ddottrafficmap.azurewebsites.net)
  returned HTTP 500 at fetch time.