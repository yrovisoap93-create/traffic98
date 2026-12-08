# Source Catalog — DC-region traffic data (T1)

Survey date: 2026-12-08 (~02:45–03:00 ET). Every URL was actually fetched or its
terms page was actually read on that date; the exact quote/observation is recorded
next to each source. "Fixture" = trimmed sample saved in `local-work/fixtures/`.

---

## A. Working feeds — no signup, no key (fixtures saved)

### 1. MDOT WZDx work zones (GeoJSON) — PRIMARY FEED
- URL: `https://filter.ritis.org/wzdx_v4.1/mdot.geojson`
- Fetched 2026-12-08: HTTP 200, 116,027 bytes, 103 active work zones.
- Update frequency: `feed_info.feed_publish_frequency_minutes: 60` (feed's own field).
- Terms (from the feed itself): `"copyrightText": "© Maryland DOT"`,
  `"license": "https://creativecommons.org/publicdomain/zero/1.0/"` — **CC0 1.0**.
- Listed in USDOT's WZDx registry: `https://www.transportation.gov/work-zone-data-exchange-wzdx-0`
  → `workzones.datagov/` ("All 38 states and DC publish WZDx feeds; updated daily or more").
- Use: lane closures / activities / start-end for T3 normalize + T5 apply.
- Fixture: `mdot_wzdx.json` (16 of 103 features, feed_info verbatim).

### 2. MDOT CHART incidents / events (JSON)
- URL: `https://chartexp1.sha.maryland.gov/CHARTExportClientService/getEventMapDataJSON.do`
- Fetched: HTTP 200, 60 events. Fields: `lat, lon, description, incidentType, direction,
  lanes, closed, createTime, source, roadName, ...` (original names preserved).
- Terms: no explicit data license on the feed or its page; site footer reads
  "© Copyright chart.maryland.gov. All rights reserved." The feed is linked publicly
  (no auth) from MDOT's official Data Feeds page `https://chart.maryland.gov/DataFeeds/GetDataFeeds`
  ("Open JSON" buttons). Treat: free to view/use for this project; ask MDOT before redistribution.
- Use: incidents for T3.
- Fixture: `chart_incidents.json` (8 of 60).

### 3. MDOT CHART active closures (JSON)
- URL: `https://chartexp1.sha.maryland.gov/CHARTExportClientService/getActiveClosureMapDataJSON.do`
- Fetched: HTTP 200, 88 closures. Fields include per-lane status (`lanes: [{lane, status: open|closed}]`),
  `lanesClosed`, `closureStartDate/closureEndDate`, `lat, lon, description`.
- Terms: same as #2 (public JSON, no explicit license, site copyright notice).
- Use: lane-level closures for T3/T5.
- Fixture: `chart_closures.json` (7 of 88, lane-detail preferred).

### 4. MDOT CHART cameras (JSON) + live HLS streams — T6 CAMERA WINDOW
- URL: `https://chartexp1.sha.maryland.gov/CHARTExportClientService/getCameraMapDataJSON.do`
- Fetched: HTTP 200, 553 cameras; 168 tagged `cameraCategories: ["Wash. DC"]` covering the
  DC metro area (I-270 corridor, ICC MD 200, I-95/495, Rockville Pk MD 355, US 29 Columbia Pk, ...).
- Fields: `cameraId, name, description, lat, lon, routePrefix, routeNumber, milePost,
  opStatus, publicVideoURL, cctvIp, cameraCategories`.
- Stream (verified, no token): `publicVideoURL` pages embed
  `https://<cctvIp>/rtplive/<cameraId>/playlist.m3u8` (HLS). Direct fetch of
  `https://strmr5.sha.maryland.gov/rtplive/7a00a1dc01250075004d823633235daa/playlist.m3u8`
  → HTTP 200, `application/vnd.apple.mpegurl`, valid variant playlist. **No signup, no key.**
- Terms: same as #2 (public JSON; MDOT site copyright notice).
- Use: T6 live camera window (feed camera lat/lon into the sandbox map + embed the stream).
- Fixture: `chart_cameras.json` (12 of 553, DC-area routes preferred).

### 5. MDOT CHART travel-time-source spot speeds (JSON) — speedCompare
- URL: `https://chartexp1.sha.maryland.gov/CHARTExportClientService/getTSSMapDataJSON.do`
- Fetched: HTTP 200, 298 sensors. Fields: `name, lat, lon, speed, opStatus, zones: [{bearing, direction, speed}], lastUpdateTime`.
- Units: **mph** — confirmed on `https://chart.maryland.gov/TrafficSpeedData/GetSpeedData`
  (table shows "57 mph", "over 65 mph"; legend "0-29 mph / 30-49 mph / 50+ mph").
- Observation: at fetch time (~02:50 ET Sunday) every `speed` read 0 (178 opStatus OK,
  118 COMM_FAILURE); the evening web table for the same sensors showed 53–65+ mph.
  So 0 = night/no-vehicle reading, not a dead feed. Re-check at peak hours before
  calibrating against it.
- Terms: same as #2.
- Use: live spot speeds for the speedCompare view.
- Fixture: `chart_speeds.json` (12 of 298, mixed statuses).

### 6. DC open-data "Traffic Camera" layer (ArcGIS, currently empty)
- URL: `https://maps2.dcgis.dc.gov/dcgis/rest/services/DCGIS_DATA/Transportation_Sensors_WebMercator/MapServer/93/query?where=1%3D1&outFields=*&f=json`
- Fetched: HTTP 200, but **0 features** (asset layer exists, no records at fetch time).
- Terms (dataset page `opendata.dc.gov`): **"CC BY 4.0 License"** (verbatim from the page).
- Use: DC camera positions once the layer is populated; keep the empty response as a fixture
  so the normalize step has an honest DC input.
- Fixture: `dc_camera_locations.json` (empty + field metadata).

---

## B. Catalog-only — signup, key, agreement, or app required (NO fixture)

### 7. VDOT SmarterRoads (developer program)
- `https://smarterroads.vdot.virginia.gov/` — "Raw data for developers: traffic, work zone,
  incident data." Access requires **registration**: `https://smarterroads.vdot.virginia.gov/register`.
- The VDOT WZDx feed (`data.511-atis-ttrip-prod.iteriscloud.com/.../workZone.json?token=***`)
  is listed in the USDOT WZDx registry behind that token.
- Status: NOT fetched (registration required). Candidate next step if Justin registers.

### 8. VDOT 511 video / cameras
- `https://www.vdot.virginia.gov/news-events/media` (verbatim): "In order to access the
  video, a **user agreement** is required with the organization or company."
- 800+ live cameras viewable free on the 511 website/app (consumer view, not a data feed).
- Status: NOT fetched (agreement required).

### 9. VDOT 511 website / app
- `https://511.vdot.virginia.gov/` — free to view (incidents, work zones, cameras, speeds).
- Angular SPA; inspected `main-XSKF5FD7.js` + `scripts-75TZXZQF.js`: no public API
  endpoint (no iteris/ttrip/api URLs in the bundles). Consumer site only.
- Status: catalog-only.

### 10. WMATA GTFS-RT (bus/rail vehicle positions)
- `https://api.wmata.com/gtfs/bus-gtfsrt-vehiclepositions.pb` → HTTP 401,
  verbatim: `"Access denied due to missing subscription key."`
- Key from WMATA developer portal (developer.wmata.com). Bus/rail only — no car speeds.
- Status: NOT fetched (key required).

### 11. Fairfax County open data
- `https://data-fairfaxcountygis.opendata.arcgis.com/` — 147 static GIS layers,
  "offered in several formats including CSV, KML, shapefile, and JSON" (hub page).
- Searched the hub: "signal" → 0 results; "traffic" → 1 irrelevant result (Easements).
  **No signal-timing or real-time traffic layer exists on the county open-data site.**
- No explicit data-license statement found on the hub.
- Status: catalog-only; nothing usable for live DC-region traffic.

### 12. USDOT ITS JPO DataHub (Socrata)
- `https://data.transportation.gov/` — free, no key ("click the Data tab or Export
  button to download current work zone data or CSV"). Hosts the WZDx registry and
  archived work-zone datasets. Metadata/archives only — not a live DC feed.
- Status: catalog-only (registry source for #1).

### 13. DDOT live camera app — DOWN
- `http://app.ddot.dc.gov/` → redirects to `https://ddottrafficmap.azurewebsites.net/`
  → **HTTP 500** at fetch time. DDOT's consumer camera map is currently broken.

### 14. DDOT automated safety cameras (enforcement, not traveler info)
- `https://asc.ddot.dc.gov/` — red-light/speed enforcement camera **locations** dashboard.
- Also: `https://ddot.dc.gov/publication/automated-traffic-enforcement-camera-locations`.
- Status: catalog-only (enforcement locations, not live video).

### 15. FHWA District of Columbia traffic page
- `https://highways.dot.gov/traffic-info/district-columbia-traffic-information` —
  links DC's newsroom advisories + enforcement cameras; no live feed of its own.

---

## Summary for the build
- **T3/T5 (closures, incidents, work zones):** MDOT WZDx (CC0) + CHART incidents/closures.
- **speedCompare:** CHART TSS speeds (mph), re-checked at peak hours.
- **T6 camera window:** CHART cameras — JSON positions + token-free HLS streams;
  168 DC-area cameras. DC's own layer is empty and DDOT's app is down, so MDOT is
  the only working DC-metro camera source right now (the handoff said prefer MDOT/VDOT
  cameras covering the DC metro — satisfied).
- **Not fetched (signup/agreement/app):** VDOT SmarterRoads, VDOT video (Iteris
  agreement), WMATA GTFS-RT (key). Recorded above so nobody re-does the survey.