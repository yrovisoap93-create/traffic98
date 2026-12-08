// Real-map check: Old Town Fairfax from OSM. node osmtest.js
const fs = require('fs');
const N = require('./net.js'), O = require('./osm.js');
const BBOX = [38.8420, -77.3130, 38.8500, -77.2995];
const osm = JSON.parse(fs.readFileSync(__dirname + '/data/raw.json', 'utf8'));
const base = O.osmToBase(osm, BBOX);
const net = N.buildNet(base);
const sig = Object.keys(net.signals).length;
console.log(`map    : ${Object.keys(base.nodes).length} nodes, ${base.edges.length} directed roads, ${net.junctions.size} junctions, ${sig}/${base.signals.length} signals placed, ${O.osmEntries(net).length} entries`);

let fail = 0;
const check = (ok, msg) => { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) fail++; };
for (const vph of [1500, 4000]) {
  const S = N.createNetSim(net, { seed: 3 });
  const t0 = Date.now();
  let peak = 0, done25 = 0;
  while (S.t < 1800) { O.spawnTick(S, vph); N.stepNet(S); peak = Math.max(peak, S.cars.length); if (S.k === 15000) done25 = S.done; }
  const st = N.netStats(S), ms = Date.now() - t0;
  console.log(`\n${vph} veh/h for 30 min: ${S.done} finished trips (avg ${(S.tripSum / Math.max(1, S.done)).toFixed(0)} s), ${st.n} on road (peak ${peak}), mean speed ${(st.mean * 3.6).toFixed(1)} km/h, red-light runs ${S.redRuns}, ${ms} ms CPU`);
  for (const b of N.topBlame(S, 4)) console.log(`   ${(b.share * 100).toFixed(0).padStart(3)}%  ${b.why}`);
  check(S.collisions === 0, `collisions ${S.collisions}`);
  check(S.boxConflicts === 0, `crossing conflicts in a junction box ${S.boxConflicts}`);
  // gridlock = nothing gets out anymore; an oversaturated net that still drains trips is congested, not locked
  check(S.done - done25 > vph / 12 * 0.1, `not gridlocked: ${S.done - done25} trips finished in the last 5 min`);
}
process.exit(fail ? 1 : 0);
