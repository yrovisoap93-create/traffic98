# Round 3 proposal — camera auto-calibration that lands on the road

Justin, 2026-12-09: "need to figure out how to get the cameras to auto calibrate their direction and
project properly onto the road."

## What already exists (recon, 2026-12-09)

- `sandbox/autoCal.js` (pure, node-testable): coarse search of ~48k camera poses
  (yaw 6° × pitch 5° × height {7,11,16,23} m × FOV {30,45,60,80} × 5 position offsets), Nelder-Mead
  polish of the 40 best distinct poses, ambiguity flag when a second pose points at different ground.
  Cost = distance-to-lane field (per travel-direction bin) + detector-box size vs a 3D car box
  (`carBox`, 4.6×1.85×1.5 m) + priors (position within 25 m of the agency pin, height 4–30 m,
  pitch 2–75°). Tracks come from `linkTracks` over detector boxes.
- `sandbox/twinui.js` `autoCalCore`/`autoCal`: watches the live video 45–90 s (min 45 s, then until
  25 cars followed), detects with an in-browser TF.js COCO-SSD (`getModel`, `detect`), links tracks,
  runs `autocalw.js` worker, then `setCamModel` + dots + "check the lines" message when
  `ambiguous || onLane < 0.8`. `pinFit` refits live while dots are dragged (few ms).
- Gate: `sandbox/autocaltest.js` — three synthetic pole rigs on the real Fairfax OSM net with a
  perfect 3D-box "detector", 10 % misses, 2 px noise, agency position 15 m off.

## Current gate result (pasted, run 2026-12-09)

```
junction 1454754948: 25 tracks, 33.1 s compute; found heading 42 (true 45), tilt 15 (17), height 11.4 (12) m,
  cam pos off 3.2 m; ground error median 1.2 m / 90% 2.0 m; 92% on lanes            -> all pass
junction 1454754932: 25 tracks, 27.7 s compute; found heading 198 (true 192), tilt 14 (12), height 9.8 (9) m,
  cam pos off 31.2 m; ground error median 34.4 m / 90% 37.6 m; 93% on lanes, AMBIGUOUS
  FAIL picture lands on the ground within 2.5 m median / 5 m 90%
  FAIL after 2 dots, within 1.5 m median / 3 m 90%   (2.7 m / 5.2 m)
junction 49596629:   15 tracks, 20.0 s compute; found heading 308 (true 303), tilt 30 (24), height 16.2 (16) m,
  cam pos off 6.2 m; ground error median 1.2 m / 90% 3.1 m; 100% on lanes
  FAIL after 2 dots, within 1.5 m median / 3 m 90%   (2.4 m / 5.8 m)   <- dots made a good pose worse
ok   no traffic seen -> no calibration (asks for manual points)
```

## Diagnosis — why it doesn't always land on the road

1. **Position is weakly identifiable.** Junction 2's pose has the right heading/tilt/height but slid
   31 m in position while still putting 93 % of cars "on lanes". Car *positions* alone don't pin the
   camera: many (pos, yaw, f, h) valleys put the same tracks on lane cells. The only depth cue is the
   box-size term, and it enters as one trimmed median per track with weight 8 — too weak, and it
   degenerates against focal length/height (a farther camera with a longer lens matches sizes too).
2. **The position prior is too soft.** `(off − 25 m)²/50` accepts a pose 31 m from truth easily, and
   real agency pins (mast-arm offsets, wrong poles) can be worse than the test's 15 m.
3. **`pinFit` is under-constrained with 2 dots / 7 unknowns.** It happily trades pose accuracy for pin
   error: junction 3 went 1.2 m → 2.4 m after two 1-px-noise dots; junction 2's 34 m-off pose can't be
   pulled home by 2 dots either. The 0.05-weight regularization is far weaker than the pin term
   (1 px ≈ 0.25 units).
4. **Ambiguity is detected but only reported.** When `alt` exists the page says "not sure, drag dots"
   and keeps the worse pose; there is no automatic disambiguation and no way for the user to pick the
   alternative.
5. **Real-feed gaps the synthetic gate doesn't cover:** night COCO-SSD sparsity (< 4 tracks → null →
   "try again when busier"), PTZ swing mid-watch corrupting tracks, false positives swamping the 15 %
   trim, agency positions off by more than the 25 m prior radius.

## Proposed plan (ordered; P1–P4 are the core)

- **P1 — two-stage fit (autoCal.js).** Stage A: orientation-only search (position fixed at the agency
  pin) over yaw/pitch/h/f/roll. Stage B: with orientation fixed, search position on a 5 m grid out to
  40 m. Then one joint polish from the best of both. Kills the degenerate valley, and is *faster*
  (the 48k-seed sweep shrinks to ~3k + ~650).
- **P2 — stronger depth cue (autoCal.js).** Use the per-point box-size residual (`ew/eh`, currently
  median-per-track, weight 8) as a full per-point term, and add a scale-*gradient* term: for each track,
  the ratio of box widths between its nearest and farthest point vs the ratio the pose predicts.
  The gradient pins distance independently of focal length/height, which is exactly what junction 2
  needs.
- **P3 — road-direction agreement (autoCal.js).** Penalize poses where a track's observed image-motion
  heading disagrees with the dominant lane direction of the cell it lands on (the lane field already
  bins by direction; today a wrong-bin pose is only charged distance, not direction mismatch).
- **P4 — pinFit that can't make things worse (autoCal.js/twinui.js).** With ≤ 3 pins fit only the
  knobs pins constrain (yaw, x, y, f) and regularize the rest hard; with ≥ 4 pins solve the ground
  homography first and decompose to a pose, then full `pinFit`. Add a guard: if the refit moves the
  pose more than ~10 m / ~10° from the auto pose while pins < 4, keep the auto pose and say why.
- **P5 — ambiguity as a choice (twinui.js).** When `alt` exists, offer both poses ("use this angle" /
  "use that angle") scored with the strengthened cost instead of a single "not sure" message.
- **P6 — real-feed robustness (twinui.js watcher).** Night: extend the watch to 3 min with progress
  messages instead of bailing at 90 s; skip frames where `grabFrame` diff shows a PTZ swing in
  progress; require ≥ 4 tracks *and* ≥ 2 side-on car boxes before fitting, else say what was missing.

## Test plan

- Extend `autocaltest.js`: a rig with the agency position 30 m off, a rig with 10 % false-positive
  boxes, and an assertion that 2 dots never make the pose worse than the auto pose (P4). Keep all
  existing gates (`autocaltest`, `twintest`, `test/edittest/osmtest` for the sim side).
- Manual: the live University Drive and Sager Avenue feed at a busy hour — auto calibrate, then check
  the projected lane lines against the paint; same at night for P6.

## Effort / risk

P1–P3 touch `autoCal.js` only (pure functions, node-testable): about a day. P4 is small. P5 is UI-only.
P6 is the watcher loop and needs live-camera time. Risk: changing cost weights can move junction 1's
margins — the gate run above is the baseline to beat on every rig, including the passing ones.

## Open question for Justin

Is the target "works on real feeds including night" (then P6 is first-class and the manual live-camera
pass is part of done), or "works on the synthetic gate + daytime feeds" (P1–P4 first, P6 later)?