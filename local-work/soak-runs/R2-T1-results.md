# R2-T1 soak results — §8 crossover fix (squeezes tie-break + guarded giveUp)

Run: 2026-12-08 · `lanesoak.js 600` (600 s sim, seed 1, 50 % rush) · server on :8098
Baseline = `cd985ed`/`7c1df13` net.js, **re-measured this session** (stash → soak → pop). It reproduces the
documented baselines exactly (la_405 98, katy 4, fairfax 37), so the soak is deterministic and the reference is sound.

## Headline

| Area | stuck>2m before → after | lost veh-h | fast-road v | trips done | wrong | coll/box |
|---|---|---|---|---|---|---|
| la_405 | 98 → **112** (+14) | 132.3 → **107.1** (−19 %) | 21 → **26** km/h | 4781 → **5000** | 0 → 0 | 0/0 → 0/0 |
| houston_katy | 4 → **1** (−3) | 73.6 → 64.9 | 40 → 41 | 4228 → 4298 | 0 → 0 | 0/0 → 0/0 |
| fairfax_big | 37 → **46** (+9) | 81.1 → **81.7** (flat) | 14 → 13 | 2919 → 2890 | 3 → 1 | 0/0 → 0/0 |

Gates re-confirmed green on the fixed net.js: test.js / edittest.js / osmtest.js all PASS (0 collisions, 0 box conflicts).

## Findings

- **la_405 target achieved.** The crossover node `13330131851` dropped out of top blame (8 % → out of top 5).
  Total delay −19 %, mean speed +24 %, throughput +219 trips, fewer cars queued at end (1576 → 1365).
- **The la_405 stuck +14 is NOT at the crossover.** `13330131851` is absent from the top stuck-at list in both runs
  (its problem was merge *wait*, which the giveUp reroute resolved). The extra >2 min cars sit at unrelated
  signalized nodes (50782609, 3856536769) — traffic redistribution after the reroutes, not the merge itself.
- **katy improved** (4 → 1).
- **fairfax REGRESSED on the stuck metric (37 → 46), tripping the handoff "must not get worse" gate.**
  Mitigating: total lost is flat (81.1 → 81.7) and wrong-lane count fell (3 → 1) — it reads as stuck cars being
  redistributed across signal nodes, not a net delay increase. **Cause not yet isolated** (merge tie-break vs giveUp reroute).

## Status

Fix was committed (`sandbox/net.js`, `d4f69e8`) with the fairfax stuck trade-off documented here, then
**reverted at `73db9b0`** on Justin's decision (2026-12-09) — net.js is byte-identical to pre-fix `7c1df13`
again and the la_405 soak reproduces the baseline exactly (98 stuck, 132.3 veh-h). The fix diff survives in
history (`d4f69e8`) and in `proposals/la405-crossover.md`.
Raw output: `soak-runs/{baseline,postfix}-{la_405,houston_katy,fairfax_big}.txt`.