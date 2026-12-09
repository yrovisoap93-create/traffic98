# REPORT-R2 — handoff round 2 results

Run: 2026-12-08/09 · agent: Hermes (local Qwen session) · repo `C:\Users\godis\projects\traffic98`, branch master, HEAD `d4f69e8` (+ this report commit).
Server `sandbox/serve.js` on http://localhost:8098, up the whole session. Nothing pushed; no sign-ups; no API keys.

## Task status

| # | Task | Status |
|---|---|---|
| R2-T1 | LA 405 jam diagnosis + fix | DONE, committed `d4f69e8` — **with one regression flagged** (fairfax stuck 37→46; see below) |
| R2-T2 | Camera calibration check (Help calibrate, PTZ 2 views) | DONE in the browser, no code changes needed |
| R2-T3 | This report | DONE |

## R2-T1 — LA 405 crossover (junction 13330131851)

Fix = the §8 plan in `local-work/proposals/la405-crossover.md`: merge squeeze tie-break in `mayEnter`
(the lane that does not exist on the exit road yields) + guarded giveUp reroute (only when the car's
lane is missing downstream and it has waited > WRONG_LANE_WAIT/REROUTE_WAIT). ~40 lines, `sandbox/net.js`.
Committed `d4f69e8` after the before/after soaks below were measured (stash → soak → pop → soak; baseline
reproduced the documented numbers exactly, so the soak is deterministic).

Soak `lanesoak.js 600` (600 s, seed 1, 50 % rush), raw output in `local-work/soak-runs/`:

| Area | stuck>2m before → after | lost veh-h | fast-road mean v | trips done | wrong | coll/box |
|---|---|---|---|---|---|---|
| la_405 | 98 → **112** (+14) | 132.3 → **107.1** (−19 %) | 21 → 26 km/h | 4781 → 5000 | 0 → 0 | 0/0 → 0/0 |
| houston_katy | 4 → **1** | 73.6 → 64.9 | 40 → 41 | 4228 → 4298 | 0 → 0 | 0/0 → 0/0 |
| fairfax_big | 37 → **46** (+9) | 81.1 → **81.7** (flat) | 14 → 13 | 2919 → 2890 | 3 → 1 | 0/0 → 0/0 |

- The crossover node itself is fixed: `13330131851` dropped out of the top blame list (was ~8 % of loss).
- The la_405 stuck +14 sits at unrelated signalized nodes (50782609, 3856536769) — redistribution after
  reroutes, not the merge. Detail in `soak-runs/R2-T1-results.md`.
- **fairfax_big trips the handoff "must not get worse" gate on the stuck metric (37 → 46).** Lost veh-h is
  flat and wrong-lane fell 3→1, so it reads as stuck cars being redistributed across signal nodes rather
  than net delay — but the cause (merge tie-break vs giveUp reroute) is NOT isolated. **UNVERIFIED.**
  Decision needed from Justin: keep `d4f69e8` as-is, scope the fix to protect fairfax, or revert.

Gates on the committed net.js (pasted output):

```
$ node test.js      → ALL PASS
$ node edittest.js  → ALL PASS
$ node osmtest.js   → ok   collisions 0
                      ok   crossing conflicts in a junction box 0
                      ok   not gridlocked: 254 trips finished in the last 5 min
```

## R2-T2 — Help calibrate, PTZ with 2 views, on a real camera

Camera: **University Drive and Sager Avenue** (`va:3958`, VDOT 511 / City of Fairfax, live video 320×240).
Flow exercised exactly as the handoff describes: open `map.html` → zoom Old Town Fairfax → "Simulate this
view" (network built, 301 edges) → open the camera → Help calibrate → tick **PTZ camera**, views = 2 →
"View direction" (accept the listed pole spot) → click two view centers on the two roads through the
intersection (marked via `map.fire('click', …)` because the side panel covers the map at this viewport) →
**Calibrate** (worker pool, a few seconds).

Result message shown after Calibrate (verbatim):

> PTZ with 2 views marked; when it swings, it re-aims around those first. Calibrated from your marks:
> 71% of the road paint lines up (height 10 m, 115 deg wide view). If a line is off the paint, drag its
> dot onto it.

Then, ~15 s later, the PTZ tick fired on its own and the live re-aim path ran end to end:

> The camera moved. Holding the overlay until the picture is steady...
> The camera moved to a new view. Re-aiming from the road paint and curbs in the aerial photo (16 threads)...
> Re-aimed from the road paint: 78% of the paint lines up. Saved as a new view for this camera. If a line
> is off, Line up... and drag its dot.

`localStorage['twin:University Drive and Sager Avenue']` afterwards: **swings present** —
`[[-77.305024,38.846494],[-77.305976,38.843886]]` (the two marked view centers), plus 4 saved views and
the fitted camera model (`yaw −1.331 rad, h 10.0 m`). Screenshot of the aligned overlay (projected lane
lines on the real road paint) was captured mid-session; alignment looks correct on the video.

Notes / observations (no code changed):

- **Was that swing real?** The handoff says live PTZ swing on a real camera had never been watched. This
  feed reported "camera moved" twice in ~25 s with no PTZ command issued from the app. Either the VDOT
  camera really pans, or the frame fingerprint is sensitive to night glare / headlight motion. UNVERIFIED.
- The camera list refreshed mid-session and indices shifted (an open-by-index hit "409 list was just
  refreshed"); re-finding the camera by coordinates worked. Cosmetic, but worth knowing.
- The help flow itself needed no changes: PTZ checkbox, 2-view marking, Calibrate enable/disable and the
  saved swings all behaved as documented.

## Questions for Justin

1. fairfax_big stuck 37→46 under `d4f69e8`: keep the commit as-is (trade-off documented), scope the
   tie-break/giveUp so fairfax can't regress, or revert? (Cause of the fairfax shift not yet isolated.)
2. Is "University Drive and Sager Avenue" actually a panning PTZ? If not, the swing detector false-positives
   on the night feed and should probably require a larger frame delta before holding the overlay / re-aiming.
3. Anything else from round 2 you want in before round 3 — or should round 3 be the weather/visibility work?