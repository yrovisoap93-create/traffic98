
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
