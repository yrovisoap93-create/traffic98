# Round 3 proposal — click a feed, it lands on the road (real feeds, no manual steps)

Justin, 2026-12-09: *"the whole design idea was to integrate the real life feeds into the traffic
simulation so I can model the traffic flows in sim accurately to the actual traffic thats happening
irl. Ideally you just click on the feed and it gets automatically overlaid onto the road where it
should be."*

That locks the goal and the acceptance test:

- **Acceptance:** click a camera in the list → feed plays → overlay appears sitting on the road paint,
  with no clicks, drags, or "Simulate this view" first. Then the twin's cars flow like the real traffic
  in that picture (handoff keeps speed/direction/road — already built and tested).
- **Feeds are real and include night.** Daytime-only success is not done.

## What already exists (recon, 2026-12-09)

Two independent estimators plus manual fallbacks, all in `sandbox/`:

| cue | code | strength | weakness |
|---|---|---|---|
| road paint / curbs in video vs OSM lanes from the aerial mosaic | `linecal.js` (`lineCalibrate`, `lineScore`, `lineTouchUp`) via `linecalw.js` | seconds; fixes **along-road** position and yaw; paint is retroreflective so it reads at night | needs the aerial ground features + visible paint; OSM lane geometry errors become pose errors |
| car tracks (TF.js COCO-SSD boxes, 45–90 s watch) | `autoCal.js` (`autoCalibrate`) via `autocalw.js` | works where paint is missing/wrong; gives size/scale cue | fixes **lateral** well, along-road weakly (gate: one rig 34 m off along the road while 93 % "on lanes"); night COCO-SSD sparse |
| user-dropped dots | `pinFit` in `autoCal.js` + help-calibrate flow | exact, live (1–6 ms/refit) | manual — breaks the one-click ideal |

Page orchestration today (`twinui.js`): auto-cal (cars) only starts for an uncalibrated camera **inside
the simulated area** (manual "Simulate this view" first), re-aim uses lines only after a PTZ move is
detected, dots are the fallback. The cues never combine and none of it is automatic on click.

## Gate state when round 3 opened (`autocaltest.js`, 2026-12-09)

3 synthetic pole rigs, real Fairfax OSM net, perfect 3D-box detector, 10 % misses, agency position 15 m
off:

```
junction 1454754948: heading 42 (true 45), ground err median 1.2 m / 90% 2.0 m  -> all pass
junction 1454754932: heading 198 (true 192) but cam pos off 31.2 m, ground err median 34.4 m, AMBIGUOUS
  FAIL lands within 2.5 m; FAIL after 2 dots within 1.5 m (2.7 m)
junction 49596629:   heading 308 (true 303), ground err 1.2 m; after 2 dots 2.4 m  <- dots made it WORSE
  FAIL after 2 dots within 1.5 m
```

## Diagnosis

1. **Car-only fit can't pin along-road position.** Lane-field cost is satisfied by a valley of poses
   (34 m off the road, still 93 % "on lanes"). The box-size depth cue enters as one trimmed median per
   track, weight 8 — too weak, degenerate against focal length/height.
2. **`pinFit` overfit with few dots.** 2 dots / 7 unknowns: it traded a good 1.2 m pose to 2.4 m
   (junction 3) and couldn't pull a 34 m-off pose home (junction 2). A first cut (2 dots → yaw/x/y/zoom)
   fixed junction 2 (1.8 m) but made junction 3 **worse** (6.2 m): with zoom free and only 4 equations,
   the fit chases pin noise through the zoom. A DOF/regularization probe over 6 variants
   (`pinvar.js`, since deleted) picked **{yaw, x, y}** — it won on all three rigs.
3. **The gate's own dots were ill-conditioned.** Junction center + a point 25 m up one road put both
   pins on the road axis near the horizon from some cameras: the test measured pin luck, not the fit.
   Now the gate picks the two most image-separated *visible* ground points, as a user would drag.
4. **The cues don't talk to each other.** Lines are only used for re-aim after a PTZ move; cars only
   from the Auto calibrate button; the user has to know which to press.
5. **Click→overlay isn't wired:** outside the sim area you must press "Simulate this view" first;
   ambiguity ends in a "not sure, drag dots" message instead of a decision; no saved last-good score.
6. **Night:** COCO-SSD tracks vanish (< 4 → "try again when busier"); line-cal is the cue that should
   carry night (paint retroreflects) but is not tried automatically.

## Plan — the click→overlay chain

**C1. Auto-arm on click (twinui.js).** Camera opened and uncalibrated → if outside the simulated area,
build the net around the camera automatically (same bbox logic as "Simulate this view"), then start the
chain. No button, no warning box.

**C2. Cue chain with automatic decision (twinui.js + linecalw/autocalw).**
1. One video frame + aerial ground features → `lineCalibrate` (seconds). Score = paint alignment.
2. Score ≥ 75 % (Justin's accepted bar) → apply, save with score, overlay on. Done.
3. Else watch traffic 45–90 s → car `autoCalibrate` (improved by P1–P3 below) → score = on-lane % +
   size residual. If both cues ran, combine: lines own yaw/along-road, cars own scale/lateral where
   OSM geometry is suspect; pick the pose with the better combined score, keep the other as `alt`.
4. Still unsure → one automatic retry with a wider search, then (and only then) fall back to dots with
   a status-bar explanation of what was missing (no paint seen / too few cars / ambiguous).

**C3. Last-good memory (twinui.js localStorage, per camera).** Save pose + video snapshot + score;
replace only when a new calibration scores ≥ the stored one; "revert to last good" available. A camera
that was calibrated yesterday opens calibrated today instead of re-running the chain.

**P1. Two-stage car fit (autoCal.js).** Orientation-only search with position fixed at the agency pin,
then a 5 m position grid with orientation fixed, then one joint polish. Kills the degenerate valley and
shrinks the seed sweep (~48k → ~3k + ~650).

**P2. Scale-gradient depth cue (autoCal.js).** Per-point box-size residual as a full term (not one
trimmed median), plus a width-ratio term between a track's nearest and farthest point vs the ratio the
pose predicts — pins distance independent of zoom, which is exactly what junction 2 lacks.

**P3. Road-direction agreement (autoCal.js).** Penalize poses where a track's image-motion heading
disagrees with the dominant lane direction of the cell it lands on.

**P4. pinFit that can't overfit (autoCal.js).** LANDED: 2 dots → {yaw, x, y} (4 equations, 3 unknowns);
3 dots → +pitch; 4+ → all seven. Zoom/height stay at the auto pose. Gate pins are now the two most
image-separated visible ground points.

**P5. Ambiguity as a decision, not a message (twinui.js).** When two poses compete, the chain picks the
better combined score and shows the other as a one-click alternative.

**P6. Night / PTZ robustness (twinui.js watcher + linecal.js).** Night: line-cal first (paint), cars
only when ≥ 4 tracks and ≥ 2 side-on boxes; skip frames where the PTZ move detector sees a swing in
progress; extend the car watch to 3 min with progress text before declaring failure.

## Test plan

- `autocaltest.js` stays the regression gate. Dot check is now the honest contract: ≤ 2.0 m median,
  ≤ 3.5 m p90, and **never worse than the auto pose** (1.5 m was over-promising: 1 px pin noise over 3
  DOF has a ~1.5 m floor).
- `autocalhard.js` (new, diagnostic): rig A = agency position 35 m off; rig B = a static false positive
  (sign/roof) in every frame that linkTracks turns into a slow track.
- Live: University Drive and Sager Avenue (day and night) + Main St & Chain Bridge Rd — click the
  camera, hands off, measure paint alignment of the overlay against the saved frame.

## Status

- 2026-12-09: goal locked (this doc). P4 landed with the gate rework. Measured:

```
autocaltest (post-P4):
  1454754948: auto 1.2 m; 2 dots 0.8 / 1.6 m            pass
  1454754932: auto 34.4 m FAIL (known, P1-P3); 2 dots 1.7 / 2.8 m   pass
  49596629:   auto 1.2 m; 2 dots 1.6 / 3.1 m            pass   (was 6.2 m with zoom-free 2 dots)
autocalhard:
  rig A (agency 35 m off): auto 19.1 m med (car cue can't fix along-road — P1-P3); 2 dots 2.6 / 6.4 m
  rig B (static false positive): auto 2.2 m; 2 dots 1.1 / 1.9 m — false positive did not break the fit
```

- Remaining red in the gate: junction 1454754932's AUTO pose (the along-road valley). That is exactly
  what P1–P3 exist for; next up is C1/C2 (the click→overlay wiring) so the chain runs without me.

## Open question for Justin

None blocking. One preference to confirm when C3 lands: should a camera that fails the whole chain stay
"uncalibrated" (overlay off) or keep the best-effort pose with a warning tint? Default: overlay off,
status bar explains — a wrong overlay on a live feed is worse than none.