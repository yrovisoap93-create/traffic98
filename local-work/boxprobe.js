// Dynamic probe v2: decompose junction-wait blame at a node by cause.
// usage: node boxprobe.js [T] [area] [nodeId]
const D = 'C:/Users/godis/projects/traffic98/sandbox/';
const N = require(D + 'net.js'), O = require(D + 'osm.js');
const T = +(process.argv[2] || 600), area = process.argv[3] || 'la_405', target = process.argv[4] || '13330131851';
const share = 0.5, INSIDE = 0.5;
const areas = { houston_katy: [29.780, -95.565, 29.792, -95.545], la_405: [33.930, -118.375, 33.945, -118.360], fairfax_big: [38.800, -77.360, 38.900, -77.250] };
// boxClash / moveLevel are not exported; same logic as net.js ~450-460
const boxClash = (net, node, a, b) => {
  if (a.outEdge === b.outEdge) {
    if ((a.outLane || 0) !== (b.outLane || 0) || a.past || b.past) return false;
    return a.inEdge !== b.inEdge || (a.inLane || 0) !== (b.inLane || 0);
  }
  return N.movesConflict(net, node, a.inEdge, a.outEdge, b.inEdge, b.outEdge);
};
const mv = (net, k) => `${k.inEdge.slice(-6)}>${k.outEdge.slice(-6)} L${k.inLane ?? '?'}->L${k.outLane ?? '?'}`;
(async () => {
  const b = areas[area];
  const osm = await (await fetch(`http://localhost:8098/osm?bbox=${b.join(',')}&bld=0`)).json();
  const net = N.buildNet(O.osmToBase({ elements: osm.elements.filter((e) => e.type === 'node' || (e.tags && e.tags.highway)) }, b));
  const vph = Math.round(share * O.osmDemand(net) / (1 - INSIDE));
  const laneKm = net.list.reduce((s, e) => s + e.len * (e.nl || 1), 0) / 1000;
  const maxCars = Math.max(600, Math.min(8000, Math.round(25 * laneKm)));
  const S = N.createNetSim(net, { seed: 1 }); O.fillRoads(S, vph, maxCars);
  // category aggregation over the whole run: wrong-lane / crossover / merge-same-lane / other
  const cat = { wrong: 0, cross: 0, merge: 0, other: 0 };
  const catCars = { wrong: new Set(), cross: new Set(), merge: new Set(), other: new Set() };
  const examples = {};
  let totalWait = 0, samples = 0;
  while (S.t < T) {
    const t0 = S.t;
    O.spawnTick(S, vph, maxCars, INSIDE); N.stepNet(S);
    const dt = S.t - t0;
    for (const c of S.cars) {
      if (!c.claim || c.claim.node !== target || c.claim.go || c.v >= 0.5) continue;
      const k = c.claim, J = { node: target, inEdge: k.inEdge, outEdge: k.outEdge, inLane: k.inLane, outLane: k.outLane };
      let kind = 'other';
      if (k.wrong) kind = 'wrong';
      else {
        let cross = false, merge = false;
        const clash = (kk) => {
          if (!kk || kk.node !== target || kk.inEdge === J.inEdge || kk.inside || (kk.red && !kk.go) || (kk.wrong && !kk.go)) return;
          if (!boxClash(net, target, J, kk)) return;
          if (kk.outEdge !== J.outEdge) cross = true; else merge = true;
        };
        for (const o of S.claimAt[target] || []) clash(o.claim);
        for (const o of S.occ[target] || []) clash(o.claim);
        kind = cross ? 'cross' : merge ? 'merge' : 'other';
      }
      cat[kind] += dt; catCars[kind].add(c.id); totalWait += dt;
      if (!examples[kind] && samples < 12) {
        examples[kind] = `\nt=${S.t.toFixed(0)} [${kind}] car ${c.id} ${mv(net, k)} wrong=${!!k.wrong}`;
        const bl = [];
        const add = (o, inBox) => {
          const kk = o.claim;
          if (!kk || kk.node !== target || kk.inEdge === J.inEdge || (inBox ? false : kk.inside) || (kk.red && !kk.go) || (kk.wrong && !kk.go)) return;
          if (!boxClash(net, target, J, kk)) return;
          bl.push(`${o.id} ${mv(net, kk)}${inBox ? ' IN-BOX' : ''} go=${kk.go} t=${kk.t.toFixed(1)} d=${kk.dist.toFixed(1)} v=${o.v.toFixed(1)}`);
        };
        for (const o of S.claimAt[target] || []) add(o, false);
        for (const o of S.occ[target] || []) add(o, true);
        examples[kind] += '\n   blockers: ' + (bl.join(' | ') || '(none - box empty?)');
        samples++;
      }
    }
  }
  console.log(`\n=== ${target} (${area}, ${T}s) ===`);
  for (const e in examples) console.log(examples[e]);
  console.log(`\njunction-wait seconds at ${target}: ${totalWait.toFixed(0)}`);
  for (const k in cat) console.log(`  ${k.padEnd(6)} ${cat[k].toFixed(0).padStart(6)} s  (${(100 * cat[k] / Math.max(1, totalWait)).toFixed(0)}%)  cars: ${catCars[k].size}`);
})();