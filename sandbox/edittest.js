// A/B test of road edits on the Fairfax slice: same demand + seeds, before vs after.
const fs = require('fs'), N = require('./net.js'), O = require('./osm.js');
const base = O.osmToBase(JSON.parse(fs.readFileSync(__dirname + '/data/raw.json', 'utf8')), [38.8420, -77.3130, 38.8500, -77.2995]);
const run = (edits, node) => { const g = O.runScenario(N.buildNet(base, edits), { vph: 1500, node }); let r; while (!(r = g.next()).done); return r.value; };
let fails = 0; const check = (ok, m) => { console.log((ok ? 'ok   ' : 'FAIL ') + m); if (!ok) fails++; };
const J = '1454754948';   // Main St & Chain Bridge Rd
const show = (n, r) => console.log(`${n.padEnd(22)} trip ${r.trip.toFixed(0)} s, lost ${r.lost.toFixed(2)} veh-h (local ${r.local.toFixed(2)}), ${r.trips.toFixed(0)} trips, noise ±${(r.noise.trip / 2).toFixed(0)} s`);
const a = run([], J); show('base', a);
check(a.bad === 0, 'base: no collisions/conflicts');
const b = run([{ op: 'signal', node: J, off: true }], J); show('signal removed', b);
check(b.bad === 0, 'signal removed: no collisions/conflicts');
const sg = N.buildNet(base).signals[J];
const c = run([{ op: 'signal', node: J, cycle: sg.cycle, split: 0.75 }], J); show('main road 75% green', c);
check(c.bad === 0, 'retimed: no collisions/conflicts');
const d = run([{ op: 'signal', node: J, cycle: 150, split: 0.6 }], J); show('150 s cycle', d);
check(d.local > a.local, 'a needlessly long cycle makes that junction worse');
const closeE = N.buildNet(base).ins[J][0];
const e = run([{ op: 'close', edge: closeE }], J); show('close ' + closeE, e);
check(e.bad === 0, 'closure: no collisions/conflicts');
const net0 = N.buildNet(base), A1 = O.runScenario(net0, { vph: 1500, seeds: [4] }); let r1; while (!(r1 = A1.next()).done);
const A2 = O.runScenario(N.buildNet(base), { vph: 1500, seeds: [4] }); let r2; while (!(r2 = A2.next()).done);
check(r1.value.trip === r2.value.trip, 'same seed -> identical result (A/B is apples to apples)');
console.log(fails ? `${fails} FAILED` : 'ALL PASS');
