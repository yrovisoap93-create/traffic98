// tod.js check: does the rush-hour lean make the commute direction busier, and stay safe / not gridlock?
// node todtest.js  -> per rush strength b: inbound share of car-meters on radial roads (outside downtown), trips, safety
const fs = require('fs'), N = require('./net.js'), O = require('./osm.js'), T = require('./tod.js');
const d = JSON.parse(fs.readFileSync(process.env.AREA || 'data/lastarea.json'));
const base = O.osmToBase(d.osm, d.bbox), net = N.buildNet(base, d.edits || []);
const P = base.proj, city = T.cityNear(P.lon0, P.lat0);
if (!city) { console.log('no city near', d.name); process.exit(1); }
const cx = (city.lon - P.lon0) * P.kx, cy = (city.lat - P.lat0) * P.ky;
console.log(d.name, '->', city.name, city.km.toFixed(1), 'km');
const vph = Math.round(0.3 * O.osmDemand(net) / 0.5), MIN = +(process.env.MIN || 10);
let fail = 0;
for (const b of [0, 1, -1]) {
  const S = N.createNetSim(net, { seed: 1 });
  T.todSet(S, b, cx, cy);
  const U = S.tod;   // geometry only (lean also needs b, but in/out is by u)
  O.fillRoads(S, vph, 600);
  let inb = 0, outb = 0;
  while (S.t < MIN * 60) {
    O.spawnTick(S, vph, 600, 0.5); N.stepNet(S);
    if (S.k % 10) continue;
    for (const c of S.cars) {
      const id = c.route[c.ri];
      if (U.dc[id] < T.TOD.CORE || Math.abs(U.u[id]) < 0.5) continue;
      if (U.u[id] > 0) inb += c.v; else outb += c.v;   // car-meters/s heading in vs out
    }
  }
  const sh = inb / Math.max(1, inb + outb), bad = S.collisions + S.boxConflicts;
  console.log(`b ${String(b).padStart(2)}  inbound share ${(100 * sh).toFixed(0)}%  trips ${S.done}  on road ${S.cars.length}  collisions+box ${bad}  ${T.rushLabel(b, city)}`);
  if (bad) fail++;
  if (b > 0 && sh < 0.58) fail++;
  if (b < 0 && sh > 0.42) fail++;
}
console.log(fail ? 'FAIL' : 'ALL PASS');
