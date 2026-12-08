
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
