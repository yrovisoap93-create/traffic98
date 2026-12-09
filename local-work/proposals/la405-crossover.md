# R2-T1 — LA-405 @ 13330131851 (mainline/express-lane crossover): diagnosis

**Notes only. No net.js change — per the handoff decision rule (fix only if obvious and
≤40 lines), the verdict is: not obvious, because the engine is correct and the delay is
physical demand. Evidence below, all verified 2026-12-08 on this box.**

Edge/node ids below are the last 6 digits of the OSM ids (as printed by the probes).

## 1. Symptom (soak: `local-work/lanesoak.js 600 la_405`, 50% rush, seed 1)

- 1576 cars, **0 collisions, 0 box conflicts**, 98 stuck >2 min, 132.3 veh-h lost.
- Blame #3: `junction wait @ 13330131851` = **8% of lost veh-h** (~10.6 veh-h).
  (Blame attribution: net.js:620-628 — loss of cars stopped at the node on green;
  red-light waits are blamed separately as `red light`; the whole upstream queue
  inherits the leader's root.)
- Node 143455510 (the other suspect) is clean: zero conflicting movements
  (`local-work/nodeprobe2.js` boxClash matrix — all dots).
- Baseline gates green (`test.js`, `edittest.js`, `osmtest.js`); Katy (stuck 4) and
  Fairfax (stuck 37) reproduce the handoff numbers exactly — the problem is local
  to this node, not a global regression.

## 2. Node anatomy (verified: `nodeprobe2.js`, `sandbox/osm.js`, `sandbox/net.js`)

4-lane mainline (…650 in) meeting a 1-lane express lane (…333 in, …779 out):

| movement | lanes | boxClash |
|---|---|---|
| mainline straight 650→629 | L0-3 | free |
| mainline→EXPR merge 650 L3→779 | **only L3** (laneRule [3,3], shift -4 — wiring verified correct) | conflicts with 779→629 (lateral crossover, `movesConflict`) and with 333→779 (shared exit lane) |
| EXPR straight 333→779 | L0 | conflicts as above |
| EXPR→mainline 779→629 | L0→L3 | the crossover movement |

The single exit lane **779 L0** is fed by two movements (mainline merge + EXPR
straight) and drained by one (EXPR→mainline crossover + whatever 779 continues to).

## 3. Mechanism — single-lane exit saturation, not an engine bug

- At 50% rush the demand on 779 L0 exceeds its capacity → the exit edge queues →
  `exitRoom` (required by `mayEnter` before a claim is granted) blocks **every** merge
  until the queue clears. Each merge then waits for the previous car to fully clear the
  box at crawl speed: long serial queues (probe examples at t=15 and t=54: 4-5 cars
  queued on 333→779 plus the 650→779 merge behind them).
- The 779→629 crossover further reduces 779's throughput by alternating with the merges.
- **Wrong-lane bucket (23%):** mainline L1/L2 cars whose random-walk route picked the
  EXPR movement but that never made it over to L3 (lane changes are disabled near the
  node — LC_KEEP). The escape hatch `rerouteIfGridlocked` (net.js:509) **is live and
  correct**: `S.reroute` is set by `spawnTick` (osm.js:230) in both the app
  (map.html:781) and the soak; the hatch re-plans via `c.route.slice(0, k+1).concat(tail)`
  with `c.ri` untouched — the car stays on its current edge, no off-by-one. Measured
  effect: ~13 s per car (152 cars, 2012 s), i.e. the 20 s bound works. Part of this
  bucket is a demand-model artifact: random-walk trips never pre-position lanes the way
  real drivers do.

## 4. Decomposition (`local-work/boxprobe.js` v2, 600 s, 8615 car-s stopped-at-node)

| bucket | s | share | cars | reading |
|---|---|---|---|---|
| cross | 4092 | 47% | 88 | **contaminated**: cars with *any* crossing blocker; the binding constraint is usually the same-lane queue (t=54 example: 4 same-lane cars at d=17-50 m + 1 crossover at d=83 m) |
| wrong | 2012 | 23% | 152 | missed merges, bounded by the 20 s reroute hatch |
| merge | 1798 | 21% | 49 | pure same-exit-lane serialization |
| other | 713 | 8% | 208 | no conflicting blocker (creeping / leader queue) |

The probe counts only fully-stopped cars holding a claim; the soak's blame share is
larger because it also counts creeping cars and the inherited upstream queue. Relative
shares are what matter: **every bucket is a facet of the one saturated exit lane.**

## 5. Why there is no ≤40-line net.js fix

- Engine correctness verified end to end: laneRule wiring correct; boxClash physically
  correct; reroute escape live and correctly implemented; 0 collisions / 0 box conflicts
  across all three areas.
- The bottleneck is **capacity**: a 1-lane exit lane passes ~1800 veh/h max. No
  claim/merge policy change creates capacity; the serial merge is conservative but safe.
- Micro-fixes considered and rejected:
  1. relax same-exit-lane serialization across approaches → unsafe at crawl speed
     (box conflicts / rear-end risk);
  1b. **giveUp reroute (tried 2026-12-08, reverted)** — reroute a car the moment its
     IDM stop-distance at the gore exceeds comfortable braking (`nIdm(...) < -d.b`),
     instead of letting it queue to the stop line. Intent: shorten the merge wait.
     Result: **0 collisions but 32/59 osmtest box-crossing conflicts** (edittest: 4
     scenarios fail "no conflicts"). Mechanism: the reroute loop checks `exitRoom` on
     the new exit but never `boxClash` against traffic already committed to the box
     (`mayEnter` :483 returns false only for claimants with `go`; a rerouted moving car
     re-approaches on a conflicting movement). HEAD reroutes only *stopped* cars, which
     then wait for `mayEnter` — my version reroutes *moving* cars into conflicting
     movements. No trivial gating exists (a giveUp car is by definition too close to
     the box to reroute safely), so this is reverted; the diff is saved for reference.
  2. ~~"fix" the FCFS tie-break~~ → **no defect exists**: `claim.t` is set once per
     claim (net.js:564, only when `!c.claim || c.claim.node !== J.node`; line 565
     refreshes dist/inLane/outLane but not `t`), so the `k.t < c.claim.t` check at
     :496 is genuine arrival-order FCFS. (Corrected 2026-12-08 after an independent
     Opus 5.5 trace flagged this line of my reasoning as wrong.)
  3. shorten WRONG_LANE_WAIT 20→10 s → bounded by exitRoom availability anyway, and 20 s
     is a deliberate design constant;
  4. shrink LC_KEEP → global behavior change, unsafe merges at every other junction.

## 6. Options if Justin wants this delay down (design pass, not ≤40 lines)

1. **Signalize/meter the merge** at the node (the engine already has `signalState`):
   a metering light on the 650→779 approach smooths the merge and protects the crossover.
2. **Map data:** model the connection as 2 lanes (the real 405 express connection is
   wider/signed) — changes capacity, not the engine.
3. **Demand model:** pre-position lanes for routed movements (real-driver behavior) —
   would shrink the wrong-lane bucket (23%) toward zero.
4. **Accept it:** 8% delay at a saturated freeway merge is realistic congestion, not a
   bug — arguably the sim's most honest output so far.

## 7. Verdict

The 8% delay is real congestion at a saturated merge — the engine is correct, and the
node behaves exactly as a single-lane exit fed by a 4-lane mainline should under
saturation. **However**, the independent Opus 5.5 cross-check (§8) proposes two concrete
candidate fixes that fit the 40-line limit, contradicting the earlier "no fix" verdict.
They are **untested**; my less-guarded version of one of them caused crossing conflicts
(§5.1b). Clean HEAD state re-verified (osmtest 0/0). Implementation + soak verification
deferred to Justin.

## 8. Independent cross-check (Opus 5.5, 2026-12-08) — two candidate fixes ≤40 lines

Dispatched in parallel (§7); completed. Confirms the FCFS finding (§5.2) and the live
reroute (§3), but proposes fixes. **The cross-check traced code only — it ran no
simulation, so nothing below is measured.**

### 8.1 Merge-priority tiebreaker ("squeezes" rule) — targets cause 1 (merge serialization, ~47%)

`[3,3]` wiring is correct, but mainline L3→EXPR and EXPR→EXPR both enter 779 lane 0 at
equal priority (`lv=51`). At freeway speed a claim starts ~180 m out, so whichever car
gets `go` blocks the other approach for its whole ~6 s approach even in free flow; the
queue then zippers at ~1 car/4 s from standstill. Fix — the movement whose lane carries
on keeps priority; the one squeezing into a shared edge lane yields (lane-drop rule):

```js
// next to boxClash: my in-lane lands past the exit road's lanes = I squeeze into a shared edge lane
const squeezes = (net, i, o, l) => { const x = (l || 0) + (laneRange(net, i, o)[2] || 0); return x < 0 || x >= nlOf(net, o); };
// in mayEnter, after `const merge = k.outEdge === J.outEdge;` (:490), BEFORE the zipper line (:491):
if (merge && lv === mine) {
  const a = squeezes(S.net, k.inEdge, k.outEdge, k.inLane), b = squeezes(S.net, J.inEdge, J.outEdge, J.inLane);
  if (a !== b) lv += b ? 1 : -1;
}
```

At the crossover: mainline L3→EXPR lands at −1 (squeezes → yields); EXPR→EXPR lands at 0
(priority); EXPR→mainline lands at 4 (squeezes → yields). Ordinary on-ramps already have
differing ranks, so nothing changes there; crawling (<5 m/s) still falls back to the
zipper by design. **Caveat: changes merge priority at every junction — global effect unverified.**

### 8.2 Guarded wrong-lane giveUp reroute — targets cause 2 (wrong-lane cars in through lanes, ~23%)

The guarded version of my §5.1b attempt. §5.1b rerouted **all** cars that couldn't stop →
crossing conflicts. The cross-check fires only for **wrong-lane** cars at **unsignalized
forks**:

```js
// rerouteIfGridlocked: add force param; :513 → if (!force && S.t - c.claim.fullSince < (wrong ? WRONG_LANE_WAIT : REROUTE_WAIT)) return false;
const isFork = (net, i) => { const nd = net.edges[i].to, bk = net.edges[i].from, outs = net.outs[nd].filter((x) => net.edges[x].to !== bk);
  return outs.length > 1 && outs.every((x) => Math.abs(turnAngle(net, i, x)) < FORK_ANG); };
// stepNet: replace the :583 reroute condition:
const giveUp = c.claim.wrong && !c.claim.go && !net.signals[J.node] && isFork(net, J.inEdge) &&
  nIdm(c.v, c.v, stopAt, d.v0, d.T, 0.5, d.a, d.b) < -d.b;   // would brake hard at the gore: miss the exit
if (!c.claim.go && S.reroute && !c.loop && (c.v < 0.5 || giveUp) && sig !== 'R' && sig !== 'Y' && rerouteIfGridlocked(S, c, J, giveUp)) {
```

If the reroute fails (no room/route) the car stops exactly as today. Mandatory lane
changes still get the whole approach. **Caveat: the guards are the difference from §5.1b,
but unverified — §5.1b's unguarded variant failed 32/59 osmtest.**

### 8.3 Status / verification path

- **Untested.** Cross-check ran no sims. §5.1b is direct evidence the giveUp idea is
  risky without the guards; §8.1 is new and principled but globally scoped.
- If Justin wants them tried: implement, run `test.js` / `edittest.js` / `osmtest.js` /
  `twintest.js` / `_bigcheck.js` (need coll 0, box 0), then `lanesoak.js 600` on la_405
  (before: 98 stuck / 132.3 veh-h) + Katy (≤4 stuck) + Fairfax (≤37). If boxConflicts > 0,
  raise the merge gap to 3 s for a yielder starting from v<0.5.
- **Not implemented here** — clean HEAD verified; per the working rule (he tests every
  push himself, no extra test rounds), implementation is left to Justin.