# Traffic98 — handoff to the local model (round 2)

This is Justin's hobby project: a traffic simulator with a Windows 98 look, running on real OpenStreetMap roads.
Claude (the lead) is out of weekly tokens. Work the tasks below **in order**. Keep each step small and run
the checks after it. Be honest about what you actually checked. The round 1 plan (live data T1–T7) is done
and lives in git history (`git show f4b7e4d:HANDOFF-local.md`); its results are in `local-work/`.

- Root: `C:\Users\godis\projects\traffic98\`. Branch `master`, remote `origin` =
  github.com/yrovisoap93-create/traffic98 (**private**). Baseline for this round: commit `cd985ed`.
- Shell: git-bash on Windows. Run node scripts from `sandbox/`. App: `node serve.js` (port 8098), then open
  `http://localhost:8098/map.html`.
- Read first: `design.md`, then this file. Core files: `sandbox/net.js` (engine, lanes), `sandbox/osm.js`
  (OSM → network, demand), `sandbox/twinui.js` (camera calibration + PTZ), `sandbox/camfleet.js` (background
  camera preload), `sandbox/map.html` (UI).

## Hard rules
1. **Never fabricate.** Every number in your report must come from output you actually ran. Paste it. If you
   couldn't check something, write `UNVERIFIED`.
2. **The gate** must stay green after every change (below). If it goes red: `git checkout -- <file>`, then note it.
3. **CPU light.** Justin works on this PC. Run one sim at a time, and no sweeps or overnight runs.
4. **Commit locally** after each task: `git add -A && git -c user.name=Qwen -c user.email=qwen@local commit -m "R2-T<n>: ..."`.
   **Never `git push`.** Justin tests every change himself, then pushes. No force, no history rewrites.
5. No accounts, signups, API keys, emails or posts. `sandbox/data/camcache.json` holds stream tokens and is
   git-ignored. Keep it that way.
6. Edit core files only in the task that names them, and keep the change as small as possible. If a fix needs
   more than about 40 changed lines, write it as a proposal in `local-work/proposals/<name>.md` instead.

## The gate (run after EVERY task)
```
cd C:/Users/godis/projects/traffic98/sandbox
node test.js | tail -1        # expect: ALL PASS
node edittest.js | tail -1    # expect: ALL PASS
node osmtest.js | tail -3     # expect: no line starting with FAIL
```
At `cd985ed` all three pass (checked 2026-12-08).

## Where things stand (all as of cd985ed)

**Lane wiring (net.js `laneRule` / `laneRange` / `laneTo`).** Every movement i→o returns `[lo, hi, shift]`.
`lo..hi` are the in-lanes allowed to make the move (lane 0 = curb/right lane), and in-lane `l` lands on
out-lane `l + shift`. Forks and merges lay the branches side by side. The branch that best continues the road
(`mainOf`: closest lane count, then straightest) stays lined up. Branches on its right take the curb lanes and
branches on its left take the inner lanes (`sideBySide`). `laneTo(net, l, inEdge, outEdge)` needs both edges.
Soak result (600 s, 50% rush), before → after this change: LA 405 cars stuck >2 min went 319 → 98, mean
freeway speed 14 → 21 km/h, 0 collisions.

**Camera calibration (twinui.js).** An uncalibrated camera opens the "Help calibrate" box (`helpOpen`,
`helpFit`). The user clicks the pole, then the map spot in the middle of the picture, then sets the height and
presses Calibrate. The aim and zoom are then searched against the road paint from the aerial photo, over the
worker pool (~4–8 s). **PTZ:** the user ticks "PTZ camera", picks the number of views (2–6) and clicks the
center of each. These are saved as `swings` in `localStorage['twin:<camera name>']`. When the camera moves,
`reAim` tries `aimSwings` first (±20° around each mark) and only does the full-circle `aimSplit` if the fit
is < 0.35. camfleet.js now only preloads the feeds and saved calibrations. It no longer calibrates in the
background.

## Tasks

### R2-T1 — LA 405 merge stalls (net.js, small fix or proposal)
The soak still stalls at two LA nodes. Tools: `local-work/lanesoak.js` and `local-work/nodeinfo.js`. They need
serve.js running, because they fetch OSM through it.
```
node ../local-work/lanesoak.js 600 la_405        # cars / stuck>2m / mean fast-road km/h / worst nodes
node ../local-work/nodeinfo.js 33.930,-118.375,33.945,-118.360 143455510 13330131851
```
If the scripts fail with a require/path error, they were written in a scratch folder. Fix only the require
paths so they point at `../sandbox/`, and note it.

Known facts from the last run:
- Node 143455510: 6 lanes split into a 2-lane exit + 4-lane mainline. Ranges come out as 0–1 and 2–5. Correct.
- Node 13330131851: a 4-lane mainline and a 1-lane `I 405 EXPR` meet a 4-lane road and a 1-lane EXPR. This is a
  cross-over between the express lane and the mainline, not a plain fork or merge. Its movement
  `769195650 → 1561737779` gets range `3,3` with shift `-4`, so it lands at lane clamp(-1) = 0. Check whether
  that's sane.

Steps:
1. Run both commands and paste the output.
2. Check whether cars waiting at 13330131851 are waiting on each other ("junction wait" blame) because both
   movements are treated as conflicting in the junction box.
3. Fix it only if the fix is obvious and ≤ 40 lines. Re-run the soak and report stuck>2m before and after, then
   run the gate. Otherwise write `local-work/proposals/la405-crossover.md`.
4. Also run `lanesoak.js 600 houston_katy` and `lanesoak.js 600 fairfax_big` before and after. They must not
   get worse (last run: Katy stuck 4, Fairfax stuck 37).

### R2-T2 — Help-calibrate smoke test (browser, no code change unless broken)
If you can drive a browser: open map.html, zoom to Old Town Fairfax (38.846, -77.306) and press
"Simulate this view". Open camera "University Drive and Sager Avenue" and walk through Help calibrate, once
with PTZ ticked and 2 views marked. Report the message text it shows and whether `localStorage` has `swings`.
Notes:
- A background browser tab never finishes loading (the map doesn't render), so bring the tab to the front.
- In a small viewport the side panels cover the map. In that case simulate map clicks with
  `map.fire('click', {lngLat: new maplibregl.LngLat(lon, lat), point: map.project([lon, lat]), originalEvent: {}})`.
  Wrap that in `void`: returning the map object breaks CDP.

If you can't drive a browser, write `UNVERIFIED` and skip it.

### R2-T3 — Report
Write `local-work/REPORT-R2.md`: status per task, the gate output (pasted), soak numbers before and after,
and any questions for Justin. Commit. Don't push.

## Open items for Claude / Justin later (don't start these)
- Live PTZ swing on a real camera has not been watched end to end yet. Justin should mark a real PTZ camera.
- The help-calibrate accuracy with real (not simulated) clicks is unmeasured.
- Chrome memory growth during long camera runs (earlier session) was not root-caused.
