# REPORT-R3 — click-to-overlay auto-chain (live-verified)

Commit: e307274 (sandbox/twinui.js). Gates green: test.js, edittest.js, osmtest.js, twintest.js; autocaltest.js / autocalhard.js green.

## What Justin asked for
"Click on the feed and it gets automatically overlaid onto the road where it
should be" — no manual calibration steps, ever, for a first overlay.

## What now happens on a click (twinui.js `autoChain`)
1. Camera has no saved view -> auto-chain starts, no dialog.
2. Road-paint alignment: 16-thread paint/curb match of the aerial photo inside
   a ~0.6 km box around the camera (`bboxAroundCam`). Fit >= 0.45 -> save view,
   overlay on.
3. Below threshold -> traffic-watch fallback `autoCal()` (vehicle trajectories,
   ~90 s).
4. PTZ cameras: movement detected -> hold overlay -> re-aim from paint; view
   returned -> reuse saved view; residual -> small touch-up. All observed live.

## Live verification (agent browser, VDOT cam "Main St and University Drive",
idx 22163, Old Town Fairfax)
- t+5 s: "Auto-calibrating: lining up the road paint from the aerial photo".
- t=15 s: calibrated + saved + overlay on (camP=1).
- t=20-135 s: PTZ cycle observed: re-aim 71% -> 62%, "moved back to a view it
  had before", touch-ups (0.2 deg / 0.9 deg / 3%).
- Map state: `twProj` canvas source 1024x917 with warped night frame (~28%
  alpha coverage), ground quad over the camera block; overlay quad visible on
  the map at zoom 18.5 (faint at night - video frame is dark).
- Sim running alongside: 187 cars, speed-colored; Diagnose window attributing
  red-light / junction-wait losses.

## Environment lessons (agent browser, NOT app bugs)
- maplibre style.load never fires in a backgrounded tab (rAF throttled) ->
  `cdp('Page.bringToFront')` before touching a map page. This was the whole
  "style never loads" mystery from round 2.
- `js()` returning a maplibre object -> "Object reference chain is too long";
  wrap in an IIFE that returns a string/number.
- browser-harness daemon can zombie (port-file PermissionError on restart);
  start a fresh named session instead of fighting it.

## Open
- Night feeds project faint (dark video frame); consider a small floor on
  raster-opacity or auto-exposure on the warped frame.
- Camera names drift between feed refreshes (index shifts); chain is
  name-keyed via localStorage, so a renamed camera re-calibrates once. Harmless.