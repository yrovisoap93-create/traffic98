const fs = require('fs'), N = require('./net.js'), O = require('./osm.js');
const BBOX = [38.835, -77.330, 38.865, -77.280];
const net = N.buildNet(O.osmToBase(JSON.parse(fs.readFileSync('data/big.json', 'utf8')), BBOX));
const km = net.list.reduce((s, e) => s + e.len, 0) / 1000, scale = km / 20.7;
const vph = Math.round(+(process.argv[2] || 1500) * scale), maxCars = Math.round(30 * km), inside = +(process.argv[4] ?? 0.5);
const S = N.createNetSim(net, { seed: 3 });
let t = Date.now(); const n0 = O.fillRoads(S, vph, maxCars); console.log(`vph ${vph} cap ${maxCars}: filled ${n0} cars in ${Date.now() - t} ms`);
t = Date.now(); let last = t;
const T = +(process.argv[3] || 600);
// where are the cars? share of cars in the middle 50% of the box
const mid = () => { let m = 0; for (const c of S.cars) { const p = N.edgePoint(net.edges[c.route[c.ri]], c.s); if (Math.abs(p.x) < 1080 && Math.abs(p.y) < 830) m++; } return (m / Math.max(1, S.cars.length) * 100).toFixed(0) + '%'; };
console.log('middle share at start', mid());
while (S.t < T) { O.spawnTick(S, vph, maxCars, inside); N.stepNet(S);
  if (S.k % 600 === 0) { const n = Date.now(); console.log(`t=${S.t.toFixed(0)}s cars ${S.cars.length} mid ${mid()} done ${S.done} mean ${(N.netStats(S).mean*3.6).toFixed(1)} km/h ${((n-last)/600).toFixed(2)} ms/step coll ${S.collisions} box ${S.boxConflicts}`); last = n; } }
