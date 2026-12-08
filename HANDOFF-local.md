# Traffic98 — handoff to the local model (Qwen 30B)

You are continuing a hobby project for Justin: a Windows-98-style traffic simulator that runs on real
OpenStreetMap roads. Claude (the lead) is rate-limited and will pick up your work later. Your job: do the
tasks below **in order**, run the checks, and leave a report. Small, careful, honest steps beat big ones.

Project root: `C:\Users\godis\projects\traffic98\` (git repo; baseline commit `f4b7e4d`).
Read first: `design.md` (the whole plan), then skim `sandbox/net.js`, `sandbox/osm.js`.
Shell is git-bash on Windows. Node.js is installed. Run scripts from `sandbox/`.

## Hard rules (break one = stop and write it in the report)

1. **Do NOT edit** `sandbox/net.js`, `sandbox/osm.js`, `sandbox/map.html`, `sandbox/sim.js`, `design.md`.
   Claude integrates. You write **only new files** under `local-work/` (create it). If you think a core file
   needs a change, write the proposed diff in `local-work/proposals/<name>.md` instead.
2. **Never fabricate.** Every number, URL, license term or test result in your report must come from
   something you actually ran or read. Paste real command output. If you could not check it, write
   `UNVERIFIED`. "I don't know" is a good answer here.
3. **No accounts, no signups, no API keys, no emails/posts.** If a data feed needs registration, record that
   and move on. Justin decides about signups. Never put a key or password in any file.
4. **Traffic cameras: view-only, never stored.** Do not save camera images or video to disk except in
   `local-work/cache/` (git-ignored) for a test, and delete them when done. Never use frames to train
   anything. Read each agency's terms of use and quote the relevant line.
5. Tests must run **offline** from saved fixture files (small JSON samples you save in `local-work/fixtures/`).
   Only the "fetch a sample" steps touch the network.
6. Keep CPU light: Justin works on this PC. One run at a time, no loops of hundreds of sims.
7. Commit after each task: `git add local-work && git -c user.name=Qwen -c user.email=qwen@local commit -m "T<n>: <summary>"`.
   Only `local-work/` files. Never `git push`, never force, never rewrite history.

## The gate (run after EVERY task; all three must print their pass line)

```
cd C:/Users/godis/projects/traffic98/sandbox
node test.js | tail -1        # expect: ALL PASS
node edittest.js | tail -1    # expect: ALL PASS
node osmtest.js | tail -3     # expect: no line starting with FAIL
```
You don't touch these files, so they should stay green. If one goes red, you broke something: `git status`,
undo your change, note it in the report.

---

## Feature goal: live traffic data (speeds, incidents, cameras)

Why: right now the sim invents traffic. Live data lets us (a) compare sim speeds against real speeds per road
(calibration), (b) drop real incidents/closures into the sim as edits (`{op:'close', edge}` already exists),
(c) show the nearest traffic camera in a Win98 window so Justin can eyeball "is the sim right?".

Test area: Fairfax, VA. Bounding box `[38.8420, -77.3130, 38.8500, -77.2995]` (south, west, north, east).

### T1 — Catalog the sources (research only, no code)

Find live feeds for Virginia / DC / Maryland. Start with these leads (all UNVERIFIED, check every one):
- VDOT 511 Virginia / VDOT "SmarterRoads" data portal (cameras, incidents, travel speeds)
- DDOT (DC) traffic cameras and DC open data portal
- MDOT SHA / CHART (Maryland) cameras and incidents
- Any free open feed format they use (WZDx work-zone feeds, GTFS-realtime for buses, TMDD)
- Fairfax County / City of Fairfax open data (signal locations, signal timing if published)

Write `local-work/sources.md`, one table row per feed:
`name | URL of docs | data (speeds/incidents/cameras/...) | format (JSON/XML/MJPEG/HLS...) | update rate | needs signup? | terms quote + link | usable for us? (yes/no/ask Justin)`.
Check: every row has a real URL you opened. Rows you couldn't open = `UNVERIFIED`.

### T2 — Save fixtures (only for feeds that need NO signup)

For each no-signup feed with speeds or incidents: fetch ONE sample, trim it to the Fairfax box (or ~20
records), save to `local-work/fixtures/<source>-sample.json` (convert XML to JSON if needed, keep the original
field names). Write `local-work/fixtures/README.md`: where each came from, date fetched, what each field means.
No camera images in fixtures — only camera *metadata* (id, name, lat/lon, image/stream URL).
Check: `node -e "JSON.parse(require('fs').readFileSync('<file>','utf8'))"` succeeds for each file.

### T3 — Normalizer (`local-work/live/normalize.js`)

Turn each source's format into ONE common shape:
```js
// speed reading
{ kind: 'speed', source, id, lat, lon, bearing /*deg, 0=N, or null*/, road /*name or null*/,
  speedKmh, freeFlowKmh /*or null*/, time /*ISO*/ }
// incident / closure
{ kind: 'incident', source, id, lat, lon, road, type /*crash|closure|work|other*/,
  lanesBlocked /*number or null*/, allLanes /*bool*/, start, end /*ISO or null*/, text }
// camera
{ kind: 'camera', source, id, lat, lon, name, imageUrl /*or null*/, streamUrl /*or null*/, bearing /*or null*/ }
```
One function per source: `normalizeVdot(raw) -> [records]` etc. Export them with `module.exports`.
Test file `local-work/live/test-normalize.js`: load each fixture, normalize, assert every record has the
required fields with the right types, lat/lon inside Virginia/DC/MD (lat 36–40, lon −84 to −75). Print
`ALL PASS` at the end or `FAIL <reason>` lines.

### T4 — Snap records onto the sim's roads (`local-work/live/match.js`)

The sim's road network comes from:
```js
const fs = require('fs'), N = require('../../sandbox/net.js'), O = require('../../sandbox/osm.js');
const base = O.osmToBase(JSON.parse(fs.readFileSync('../../sandbox/data/raw.json','utf8')), [38.8420,-77.3130,38.8500,-77.2995]);
const net = N.buildNet(base);
// net.list = directed roads: { id, name, from, to, pts:[{x,y}] in local meters, len }
// base.proj = {lat0, lon0, kx, ky}:  x = (lon - lon0) * kx,  y = (lat - lat0) * ky   (meters; inverse is
// osmLonLat in osm.js line ~166 — it may not be exported, so just use these two formulas)
```
Write `matchRecord(net, proj, rec) -> { edge, dist, angleDiff } | null`:
- convert rec lat/lon to local x/y
- nearest directed road by point-to-polyline distance; skip if farther than 25 m
- if rec.bearing is known, pick the direction whose heading is within 45° of it, else return both directions
- if rec.road is known and a candidate's `name` matches (case-insensitive, ignore St/Street/Rd/Road), prefer it
Test `local-work/live/test-match.js` with **hand-made** records: take 5 real edges from `net.list`, put a
point 5 m off the middle of each, give the edge's own bearing → must match that exact edge. Put one point
200 m away from everything → must return null. Print `ALL PASS`.

### T5 — Live → sim (pure functions, no UI)

In `local-work/live/apply.js`:
- `incidentsToEdits(net, proj, incidents)` → edit list. `allLanes:true` → `{op:'close', edge}`. Partial
  blockages: return them separately as `{edge, note}` (the engine has no lane blocks yet; Claude adds that).
- `speedCompare(net, proj, speeds, simEdgeSpeeds)` → rows `{edge, name, realKmh, simKmh, diff}` plus a
  GEH-like score. `simEdgeSpeeds` is a plain object `{edgeId: kmh}` — for the test, make one up by hand.
Test `local-work/live/test-apply.js`: a closure incident on a known edge → produces exactly that close edit,
and `N.buildNet(base, edits)` doesn't throw. Print `ALL PASS`.

### T6 — Camera window proposal (proposal only — do NOT edit map.html)

Write `local-work/proposals/camera-window.md`: how to show the nearest camera when Justin clicks a junction.
Include: the camera layer (small camera icons from the normalized camera records), a Win98 window with the
snapshot `<img>` refreshed every N seconds (N from the source's update rate) or the stream if it's a browser-
playable format, the source/credit line the terms require, and what happens when the image fails to load
(CORS, offline). Check in a browser that at least one no-signup camera image URL actually loads; say which
one and how you checked. Write the HTML/JS as a snippet Claude can paste in. No image saving.

### T7 (stretch, only if T1–T6 are done) — counting cars from a camera: feasibility notes only

`local-work/proposals/camera-counting.md`: could we count cars per minute from a camera snapshot with a small
local detector (e.g. a YOLO-class model on the 4090)? List: frame rate available, image size, whether the terms
allow automated processing (quote them), what we'd need. **Do not download models or run detection.** This is
Justin's call.

---

## Delivery (how Claude picks it up)

When you stop — finished, stuck, or out of context — **always** leave `local-work/REPORT.md`:

```
# Local model report — <date/time>
## Status
| Task | Status (DONE / PARTIAL / BLOCKED / NOT STARTED) | Commit | One line |
## Gate output (paste the last run, real output)
## Per task
### T<n>
- Files: ...
- Commands run + real output (trimmed): ...
- What works / what doesn't:
- UNVERIFIED items:
## Questions for Justin (signups, terms, judgment calls)
## Proposed core changes (pointers to local-work/proposals/*)
```
Then commit it. Claude will read `REPORT.md`, `git log f4b7e4d..HEAD`, rerun every test itself, and
integrate. If something is half done, say so — a truthful PARTIAL is far more useful than a fake DONE.
