
## Camera twin (twin.js + twinui.js)
- [x] Calibrate: click 4+ matching spots, picture <-> map (homography). Saved per camera in the browser.
- [x] Projected video: the picture is warped onto the ground in WebGL and drawn under the roads/cars. Rows past ~150 m are cut off (near the horizon they stretch to nonsense).
- [x] Detector: COCO-SSD lite (TensorFlow.js, in the browser, ~15 ms/frame on the 4090, ~6 fps loop). No frame is stored.
- [x] Tracker: alpha-beta filter + greedy matching; a track needs 3 hits before it becomes a car.
- [x] Twin: camera cars drive themselves from the video (c.ext). They leave the view -> normal sim car, same road/direction/speed. Sim cars that drive into the view are removed (the camera says what is there).
- [x] twintest.js: virtual camera with click noise, pixel noise, 10% missed detections. Handoff median 0.7 m / 3.3 km/h, 66/68 on the right road, 0 collisions, 0 crossing conflicts.
- [ ] Night: headlights make the detector weak (scores 0.1-0.5 on I-95 at midnight). Daytime check still to do.
- [ ] Highway cameras pan/zoom on operator command -> calibration goes stale. Needs a "view moved" check.
- [ ] One camera only. Several at once = one twin per camera.

## Demand by lanes (freeways showed one lane of cars)
- Old: one Traffic total (veh/h, scaled by road-km vs Old Town) split across map entries by rank^2; inside spawns by length x rank; car cap 30/road-km. Katy Fwy got ~3,400 veh/h for the WHOLE map -> ~17 cars on 2 km of 10-lane freeway.
- New: each entry road brings nl x PER_LANE[rank] (osm.js: freeway 1700, primary 700, secondary 450, tertiary 250, local 60 veh/h/lane; UNVERIFIED round numbers). Slider = % of that rush hour (default 30%). Inside spawns weighted len x nl x PER_LANE. Car cap 25/lane-km (600..8000). MAX_LANES 6 -> 8.
- Zoom >= 16: roads drawn one line per lane at its offset, colored by that lane's speed.
- Spawn safety: no spawn if a car on the previous edge would arrive within 2 s; spawn point >= ~4 s before the next junction (fixed an LA freeway rear-end + 6 ramp-merge box conflicts).


### 11m. Background cameras and PTZ accuracy

- Zoomed in (zoom >= 14), every live-video camera in view (nearest-first, up to 24) runs in the background
  (`camfleet.js`): details fetched, HLS stream on a hidden video, saved calibration loaded, or a traffic calibration
  started if it has none and is inside the sim (4 at a time; they share the one detector). The aerial-photo paint
  each camera re-aims from is prepared up front. Opening one is then instant; if it's mid-calibration the window
  waits for that run instead of starting over. Cameras out of view are dropped after 30 s.
- View > "Project all cams in view" lays every calibrated one on the map together. One WebGL context warps all of
  them (Chrome caps contexts at ~16); each gets its own canvas source.
- PTZ: the move watch runs on every running camera, not just the open one. Full-circle re-aim is split into heading
  slices across a worker pool (hardware threads - 2, max 16): ~12-14 s single-thread becomes the slowest slice, ~2-3 s.
- Touch-up: a steady view gets a +-3 deg / +-15% zoom correction against the road paint ~5 s after it settles and
  once a minute, taken only when it clearly fits the paint better. Catches presets that come back slightly off and
  slow drift - both too small for the move detector (~1 deg). Gated in linecaltest.js: 1-2 m error -> ~0.2-0.3 m,
  a correct aim left untouched.

### Manual view adjust (twinui.js)
- "Adjust view..." panel: height / direction / tilt / roll / zoom sliders, the picture follows live while dragging
  (coalesced to one rebuild per frame), saved on release. Steps 0.1 deg (0.5 zoom), readouts to 0.1.
- A manually adjusted view is flagged `manual: true` - auto touch-up and auto-fit leave it alone. This replaced
  the old drag-the-warp-dots editor, which lost drags and fought the touch-up.
- Traffic-lines opacity slider (roads + lanes line-opacity): live on input, saved on change (twin:linesOp),
  re-applied after style load. Fades the paint under the video when the lines clutter the picture.

### Area changes keep the session glued (twinReanchor)
- `loadArea` re-anchors the metric plane to the new bbox's center, so session locals (camera pose, auto pose,
  warp pins, calibration-pair ground points) would land tens of km off in the new area (measured: 32 km).
- `twinReanchor(oldProj)` in twinui.js round-trips them through lon/lat (osmLonLat on the old plane, toXYp on
  the new) and rebuilds the fit + overlay with `setCamModel(..., save=false)` - no storage write, so a save
  after the area change can never bake the plane shift in. No-op with no session open.

### Camera window uses the Win9x menu bar (twinui.js + map.html)
- The six calibration buttons fell off the window's bottom edge, so the camera window now carries the same
  `.menu` bar mechanism as the main window (inserted `afterbegin`, i.e. above the livestream): File = Help
  calibrate / Auto calibrate / Points, Edit = Adjust view / Move on map / Back to last good, View = Start/Stop twin.
- The old button row survives as a hidden `#twCmds` div: menu items `.click()` those buttons, so every existing
  enable/disable, label ("Cancel" while auto-calibrating, "Stop twin" while running) and handler stays untouched.
- map.html: the menu wiring loop became `wireMenu(sp)` so any bar can use it; the outside-click close test is
  `.menu` instead of `#menubar`; Alt+letter now opens the menu of the window that has focus (falls back to the
  main bar), the way Win9x did it.

### Reopen where you left off (map.html)
- Map view (center/zoom/pitch/bearing) saves to `twin:view` on every `moveend`; floating-window on-screen
  positions save to `twin:win:<id>` on drag-end. On load both are read back before the map is created / before
  the drag loop runs, so the app reopens looking like it did when it closed. No save (first run) = the original
  hardcoded defaults.

### Video trim (map-space keep-rectangle) (twinui.js)
- Edit > "Trim video..." enters trim mode: drag a rectangle ON THE MAP, over the warped projection. What's
  inside stays; what's outside is cut from the map projection (buildProj intersects the ground footprint box
  with the rect, empty intersection drops the layer). The video window keeps the full frame. Reset clears it.
- The rect is stored in lon/lat (`twin:<cam>.trim`, saved with the view) so it survives pan/zoom/reload and
  works BEFORE any calibration exists: a trim-only save gets a placeholder view (saveViews no longer bails on
  vi<0, useView tolerates a null cam, twinOpenCam applies trim-only saves without waiting on roads) and a dead
  stream no longer strands it (5 s fallback + reject-tolerant ensureCamArea).
