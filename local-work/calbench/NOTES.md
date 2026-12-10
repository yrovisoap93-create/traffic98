# Calibration bench — status (2026-12-10, ~00:30 ET)

Bench: 42 cams captured (frames + aerial + OSM roads + Justin's saved hand calibration as truth).
`node bench.js <algo>` / `bash run.sh <algo> 4` (TRUST=1 = only the 16 cams whose hand cal still matches the view).
Tools: diag.js (paint score: truth vs found), diag2.js (dense gradient score), dbg.js (polar seeds), viz.js + sheet.py (overlay sheets).

## Findings
1. **ALL frames were captured at night.** Every result below is night-only; not representative of the daytime ~65%.
2. 26/42 saved calibrations no longer match the live view (PTZ moved / preset changed) — moveCheck flags them. Only 16 are usable truth.
3. **Hand-calibrated camera positions sit 10–35 m from the listed camera spot** (Burke 11 m, N Glebe 36 m, RT 50 34 m, Wilson 28 m, S Glebe 26 m...).
   The shipped chain locks position at the listed spot (posErr 1 m), so it cannot reach the right answer on those cams. Likely a big part of the 5-min manual fix.
4. Night, paint score (shipped): prefers a wrong pose over the hand cal on 15/16. base = 0/16, ~35 s per cam.
5. Dense gradient score (dense.js) prefers the hand cal over base's answer 12/15 locally, but globally wrong poses still beat truth at night.
6. Polar one-pass heading sweep (polar.js): ~1 s coarse, ~7 s total; finds the right heading when tilt/zoom are right (Veitch), but 0/16 end-to-end at night even with true position.

## Next
- Recapture in daylight (capture.js via browser, same truth.json) and rerun base / polarCal / dense.
- Free the position (search ±40 m, or one click on the pole) — test on day frames.

## Daylight rerun (2026-12-10 ~15:00 ET)
Night data moved to data_night/ raw_night/ results_night/ (trusted_night.json). Day capture = 24 cams; 14 trusted
(RT 50 + Gallows changed preset since last night). unpack.py = data -> raw.
- base (shipped): 0/14 OK, ~26 s/cam. baseTruthPos (given the TRUE position + height): still 0/14 (2 within 10 px).
  -> position is not the main blocker in daylight either.
- diag.js (paint score): prefers a wrong pose over the hand cal on 13/14 in DAYLIGHT. The score is the failure,
  not the search and not night. Polishing from the hand cal drifts 10-20 px.
- diag2.js (dense gradient score): prefers hand cal on 7/13; polish-from-truth drift <=9 px on 9/13. Better judge,
  still not decisive. polarTruthPos 0/14.
Conclusion: matching video against the aerial cannot reliably tell right from wrong on these cams with either score.
Next idea: geometry from car MOTION (vanishing point of traffic flow -> pitch/roll/focal; flow direction vs OSM road
bearings -> heading), then aerial match only for the final few-px polish. Needs ~30 s clips per cam (capture.js: more frames).

## Learned matcher test (2026-12-10 ~15:40 ET, daylight)
Justin calibrates by eye with the sliders (warp pins unused). Test: render aerial into the camera (rend.js, no mask),
match video<->render with SuperPoint+LightGlue ONNX (local-work/models/splg.onnx, CPU ~1.3 s/pair), RANSAC ground
homography (lgtest.py). Render at the hand pose lines up visibly with the video (rendcheck.png).
- Strong consistent matches (15-108 inliers) on ~5/14: Highland, Kirkwood, Burke, N Ft Myer, Key Bridge (+S Glebe weak);
  still matches with yaw off 8-20 deg / zoom x1.3 / pitch +6 on those. Inliers sit 10-40 px (640-wide) from the hand
  cal (hand cal itself ~15 px off at Highland crosswalk, so not all of that is matcher error).
- ~9/14 get <8 inliers: 320x240 frames are too low-res. Next: use native-resolution still (capture already saves it).
Product idea: rough slider set by Justin -> "Snap" button: render-match-homography refine loop.
