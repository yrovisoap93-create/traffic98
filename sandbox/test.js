// node test.js — validation gates for the ring road (no deps)
const { createRing, createSim, step, stats, saturation } = require('./sim.js');
const assert = require('assert');

function run(params, secs) {
  const S = createRing(params);
  let minSpeedLate = Infinity, stdLate = 0, samples = 0;
  while (S.t < secs) {
    step(S);
    if (S.t > secs - 120 && S.k % 10 === 0) {
      const st = stats(S); minSpeedLate = Math.min(minSpeedLate, st.min); stdLate += st.std; samples++;
    }
  }
  return { S, st: stats(S), minSpeedLate, stdLate: stdLate / samples };
}

// Control: perfect robots (no noise, no delay, identical) on a uniform ring stay uniform.
const robots = run({ noise: 0, tau: 0, spread: 0 }, 600);
console.log('robots :', fmt(robots));
assert(robots.stdLate < 0.05, 'robot ring should stay uniform');
assert.strictEqual(robots.S.collisions, 0);

// Sugiyama: 22 human drivers on 230 m, no bottleneck -> stop-and-go jam emerges.
const humans = run({}, 600);
console.log('humans :', fmt(humans));
assert(humans.minSpeedLate < 1.0, 'phantom jam should bring someone to (near) a stop');
assert(humans.stdLate > 1.0, 'speeds should be non-uniform (a jam wave)');
assert.strictEqual(humans.S.collisions, 0, 'no overlaps allowed');

// Determinism: same seed -> identical run.
const a = run({ seed: 7 }, 120).S, b = run({ seed: 7 }, 120).S;
assert.deepStrictEqual(a.cars.map((c) => c.x), b.cars.map((c) => c.x), 'seeded runs must replay exactly');

// Sparse ring: few cars -> free flow, no jam.
const sparse = run({ n: 8 }, 600);
console.log('sparse :', fmt(sparse));
assert(sparse.minSpeedLate > 5, 'sparse ring should flow freely');



function fmt(r) {
  return `mean ${(r.st.mean * 3.6).toFixed(1)} km/h, late-min ${(r.minSpeedLate * 3.6).toFixed(1)} km/h, ` +
    `late-std ${r.stdLate.toFixed(2)} m/s, flow ${r.st.flow.toFixed(0)} veh/h, collisions ${r.S.collisions}`;
}

// Signal: saturation flow and start-up lost time land in the HCM band (3 seeds, 1 h each, oversaturated demand).
let sat = 0, lost = 0, first = 0, col = 0, red = 0;
for (const seed of [1, 2, 3]) {
  const S = createSim({ track: 'signal', demand: 1800, seed });
  while (S.t < 3600) step(S);
  const s = saturation(S);
  sat += s.satFlow / 3; lost += s.lost / 3; first += s.first[0] / 3; col += S.collisions; red += S.redRunners;
}
console.log(`signal : sat flow ${sat.toFixed(0)} veh/h/ln, lost ${lost.toFixed(2)} s, 1st headway ${first.toFixed(2)} s, ` +
  `collisions ${col}, red-runners ${red}`);
assert(sat > 1700 && sat < 2000, 'saturation flow should be ~1800-1900 veh/h/ln');
assert(lost > 1.0 && lost < 3.5, 'start-up lost time should be ~2 s');
assert.strictEqual(col, 0, 'no collisions at the signal');

// Undersaturated: light demand clears every green, low delay.
const light = createSim({ track: 'signal', demand: 400, seed: 4 });
while (light.t < 1800) step(light);
console.log(`light  : avg delay ${stats(light).delay.toFixed(1)} s/veh, still on road ${light.cars.length}`);
assert(stats(light).delay < 30, 'light demand should see modest delay');

// ---------- road network (net.js): grade separation 5b, edits layer 11k, blame log 11j ----------
const N = require('./net.js');
const base = N.fig8Base(), baseCopy = JSON.stringify(base);
const bridge = N.buildNet(base), noBridge = N.buildNet(base, N.FIG8_NO_BRIDGE);
assert.strictEqual(bridge.junctions.size, 0, 'bridge: roads drawn across each other must not connect');
assert.deepStrictEqual([...noBridge.junctions], ['m2'], 'removing the bridge (an edit) must create one junction');
assert.strictEqual(JSON.stringify(base), baseCopy, 'edits must never modify the base map');

function runNet(net, route, n, secs, prm = {}) {
  const S = N.createNetSim(net, prm); N.placeEven(S, route, n);
  while (S.t < secs) N.stepNet(S);
  return S;
}
const flen = N.FIG8_ROUTE.reduce((s, id) => s + bridge.edges[id].len, 0);
const ringNet = N.buildNet(N.ringBase(flen));
// Bridge = no interaction at the crossing: the figure-8 behaves exactly like a plain ring of the same length.
const f8 = runNet(bridge, N.FIG8_ROUTE, 20, 300), r8 = runNet(ringNet, ['ring'], 20, 300);
const maxDiff = Math.max(...f8.cars.map((c, i) => Math.abs(c.odo - r8.cars[i].odo)));
console.log(`fig8   : bridge vs plain ring max position difference ${maxDiff.toExponential(1)} m, junction waits ${f8.waits}`);
assert(maxDiff < 1e-6, 'figure-8 with bridge must match a ring of equal length');
assert.strictEqual(f8.waits + f8.boxConflicts + f8.collisions, 0);

// No bridge: cars take turns at the crossing; never two approaches inside the crossing at once, no gridlock.
let col8 = 0, box8 = 0, minDist = Infinity;
for (const n of [10, 30, 50]) for (const seed of [1, 2, 3]) {
  const S = runNet(noBridge, N.FIG8_ROUTE, n, 600, { seed });
  col8 += S.collisions; box8 += S.boxConflicts;
  minDist = Math.min(minDist, S.cars.reduce((s, c) => s + c.odo, 0) / n);
}
console.log(`fig8   : no bridge, 9 runs: collisions ${col8}, crossing conflicts ${box8}, slowest run avg ${minDist.toFixed(0)} m driven`);
assert.strictEqual(col8, 0, 'no overlaps at the junction');
assert.strictEqual(box8, 0, 'two approaches must never be inside the crossing together');
assert(minDist > 200, 'no gridlock: every run keeps moving');

// Blame log: queue delay is charged to its root cause (the crossing), not to "car ahead".
const jb = runNet(noBridge, N.FIG8_ROUTE, 20, 600), top = N.topBlame(jb)[0];
console.log(`blame  : no bridge top cause "${top.why}" ${(top.share * 100).toFixed(0)}% of ${(jb.lost / 3600).toFixed(2)} veh-h lost`);
assert(top.why === 'junction wait @ m2' && top.share > 0.9, 'crossing must be the root cause of the delay');
const pj = runNet(ringNet, ['ring'], 50, 600), ptop = N.topBlame(pj)[0];
console.log(`blame  : dense ring top cause "${ptop.why}" ${(ptop.share * 100).toFixed(0)}%`);
assert(ptop.why.startsWith('car-following'), 'a jam with no fixed cause is blamed on car-following (phantom jam)');

// ---------- multi-lane (lanes per direction, MOBIL lane changes, lane use at junctions) ----------
// Passing: one slow driver on a ring. Two lanes: the others go around it. One lane (control): everyone is stuck behind.
function slowRing(nl, seed = 1) {
  const net = N.buildNet(N.ringBase(1000), nl > 1 ? [{ op: 'set', edge: 'ring', key: 'nl', value: nl }] : []);
  const S = N.createNetSim(net, { seed }); N.placeEven(S, ['ring'], 20);
  S.cars[0].z[0] = -4;   // desired speed factor clamps to 0.5
  while (S.t < 600) N.stepNet(S);
  return S;
}
const odo = (S) => S.cars.slice(1).reduce((s, c) => s + c.odo, 0) / (S.cars.length - 1);
const r1 = slowRing(1), r2 = slowRing(2), r2b = slowRing(2);
console.log(`lanes  : slow car on a ring: 1 lane ${odo(r1).toFixed(0)} m, 2 lanes ${odo(r2).toFixed(0)} m driven by the others, ${r2.laneChanges} lane changes, collisions ${r2.collisions}`);
assert.strictEqual(r1.laneChanges, 0, 'one lane: nowhere to change to');
assert(r2.laneChanges > 10 && odo(r2) > 1.3 * odo(r1), 'two lanes: faster drivers pass the slow one');
assert.strictEqual(r2.collisions, 0, 'lane changes never cause a collision');
assert(r2.cars.every((c, i) => c.odo === r2b.cars[i].odo && c.lane === r2b.cars[i].lane), 'multi-lane runs are deterministic');

// feeder: cars arrive at `vph` on entry edges, random lane, only if the lane start is clear
function feed(S, entries, vph, rng) {
  S.spawnAcc += (vph / 3600) * S.p.dt;
  while (S.spawnAcc >= 1) {
    S.spawnAcc -= 1;
    const route = entries[Math.floor(rng() * entries.length)], e = S.net.edges[route[0]], l = Math.floor(rng() * (e.nl || 1));
    const q = S.on[N.laneKey(route[0], l)], tail = q && q[q.length - 1];
    if (tail && tail.s - tail.len < 15) continue;
    const c = N.addCar(S, route, 0, 0, 8, false); c.lane = l; N.sortEdges(S);
  }
}
// Lane drop between junctions: 2 lanes -> 1. The inner lane merges before the end; nothing crosses in a lane that ended.
{
  const net = N.buildNet({ nodes: { a: { x: 0, y: 0 }, m: { x: 400, y: 0 }, b: { x: 800, y: 0 } },
    edges: [{ id: 'A', from: 'a', to: 'm', pts: [[0, 0], [400, 0]], nl: 2 }, { id: 'B', from: 'm', to: 'b', pts: [[400, 0], [800, 0]] }] });
  const S = N.createNetSim(net, { seed: 2 }), rng = N.nRng(99);
  while (S.t < 900) { feed(S, [['A', 'B']], 1400, rng); N.stepNet(S); }
  console.log(`lanes  : lane drop 2->1 at 1400 veh/h: ${S.done} through in 15 min (${(S.done / 0.25).toFixed(0)} veh/h), ${S.laneChanges} merges, wrong-lane ${S.wrongLane}, collisions ${S.collisions}`);
  assert.strictEqual(S.collisions, 0, 'lane drop: no collisions');
  assert.strictEqual(S.wrongLane, 0, 'lane drop: every car merged before its lane ended');
  assert(S.done / 0.25 > 1000, 'lane drop: the remaining lane still carries the traffic');
}
// Cross junction, 2-lane main road, 1-lane side road: left turns from the inner lane, rights from the curb lane,
// with and without a signal. No collisions/box conflicts, no wrong-lane turns, traffic gets through.
{
  const P = { c: [0, 0], W: [-300, 0], E: [300, 0], Nn: [0, 300], Sn: [0, -300] }, nodes = {}, edges = [];
  for (const k in P) nodes[k] = { x: P[k][0], y: P[k][1] };
  for (const k of ['W', 'E', 'Nn', 'Sn']) {
    const main = k === 'W' || k === 'E', o = { nl: main ? 2 : 1, rank: main ? 3 : 1 };
    edges.push({ id: k + 'i', from: k, to: 'c', pts: [P[k], P.c], ...o }, { id: k + 'o', from: 'c', to: k, pts: [P.c, P[k]], ...o });
  }
  const arms = ['W', 'E', 'Nn', 'Sn'], routes = [];
  for (const a of arms) for (const b of arms) if (a !== b) routes.push([a + 'i', b + 'o']);
  for (const sig of [false, true]) {
    const net = N.buildNet({ nodes, edges, signals: sig ? [{ id: 'c', x: 0, y: 0 }] : [] });
    const S = N.createNetSim(net, { seed: 3, box: 16 }), rng = N.nRng(7);
    let lefts = 0;
    const turnsLeft = (r) => N.turnAngle(net, r[0], r[1]) > 0.5;
    while (S.t < 900) { feed(S, routes, 1100, rng); N.stepNet(S); }
    for (const r of routes) if (turnsLeft(r)) lefts++;
    console.log(`lanes  : cross ${sig ? 'signal' : 'priority'}: ${S.done} trips, ${S.laneChanges} lane changes, wrong-lane ${S.wrongLane}, collisions ${S.collisions}, box conflicts ${S.boxConflicts}, ${S.cars.length} still on road`);
    assert.strictEqual(S.collisions + S.boxConflicts, 0, 'cross: no collisions / box conflicts');
    assert.strictEqual(S.wrongLane, 0, 'cross: lefts from the inner lane, rights from the curb lane');
    assert(S.done > 150 && lefts === 4, 'cross: traffic gets through');
  }
}

console.log('ALL PASS');
