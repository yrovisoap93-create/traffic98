// Camera twin check on the real Fairfax map. node twintest.js
// A "true" sim stands in for the real world. A virtual camera watches one road: its view of the true cars
// (with pixel noise and missed detections) is all the twin gets. The twin must put each camera car into its own
// sim and, when the car leaves the view, hand it over with the same road, direction, position and speed.
const fs = require('fs');
const N = require('./net.js'), O = require('./osm.js'), W = require('./twin.js');
const BBOX = [38.8420, -77.3130, 38.8500, -77.2995];
const net = N.buildNet(O.osmToBase(JSON.parse(fs.readFileSync(__dirname + '/data/raw.json', 'utf8')), BBOX));

let fail = 0;
const check = (ok, msg) => { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) fail++; };
let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());

// 1. calibration: 6 clicked pairs with ~3 px / 0.5 m click error recover the camera to well under a car length
const cam = [[0, 0], [640, 0], [640, 480], [0, 480]];
// pick the busiest long road: a 70 m stretch in the middle of it is the camera's ground footprint
const S0 = N.createNetSim(net, { seed: 3 }), use = {};
while (S0.t < 600) { O.spawnTick(S0, 1500); N.stepNet(S0); if (S0.k % 50 === 0) for (const c of S0.cars) use[c.route[c.ri]] = (use[c.route[c.ri]] || 0) + 1; }
const road = net.edges[Object.keys(use).filter((id) => net.edges[id].len > 120 && !net.edges[id].pts.slice(1, -1).length)
  .sort((a, b) => use[b] - use[a])[0] || Object.keys(use).sort((a, b) => use[b] - use[a])[0]];
const mid = N.edgePoint(road, road.len / 2), ux = Math.cos(mid.th), uy = Math.sin(mid.th);
const g = (a, b) => [mid.x + ux * a - uy * b, mid.y + uy * a + ux * b];   // along / left of road
// perspective: far edge (top of image) is wider on the ground than the near edge
const gq = [g(35, 22), g(35, -22), g(-35, -10), g(-35, 10)];
const truth = W.fitHomography(cam.map((img, i) => ({ img, gnd: gq[i] })));
const clicks = [[60, 40], [600, 50], [610, 450], [40, 430], [320, 240], [200, 120]].map((img) => {
  const p = W.applyH(truth.H, img[0], img[1]);
  return { img: [img[0] + 3 * gauss(), img[1] + 3 * gauss()], gnd: [p.x + 0.5 * gauss(), p.y + 0.5 * gauss()] };
});
const fit = W.fitHomography(clicks);
const probe = [[100, 100], [500, 300], [320, 470]].map(([u, v]) => { const a = W.applyH(truth.H, u, v), b = W.applyH(fit.H, u, v); return Math.hypot(a.x - b.x, a.y - b.y); });
console.log(`camera : watching ${road.name || road.id} (${road.len.toFixed(0)} m), calibration rms ${fit.rms.toFixed(2)} m, worst probe error ${Math.max(...probe).toFixed(2)} m`);
check(Math.max(...probe) < 2.5, 'calibration from 6 noisy clicks is good to under 2.5 m');

// 2. twin run: true world and twin both run 15 min; the twin also has its own (lighter) spawned traffic
const view = { Hi: fit.Hi, W: 640, H: 480, cut: 0 };
const trueView = { Hi: truth.Hi, W: 640, H: 480, cut: 0 };
const ST = N.createNetSim(net, { seed: 3 }), SW = N.createNetSim(net, { seed: 11 });
const tw = W.createTwin(SW, view);
const handoffs = [], passed = new Set();
let missed = 0, nDet = 0, wasExt = new Set();
while (ST.t < 900) {
  O.spawnTick(ST, 1500); N.stepNet(ST);
  O.spawnTick(SW, 600); N.stepNet(SW);
  if (ST.k % 2 === 0) {   // camera runs at 5 fps
    const dets = [];
    for (const c of ST.cars) {
      // the camera sees each car at its lane position, not on the drawn center line
      const p = N.edgePoint(net.edges[c.route[c.ri]], Math.max(0, c.s - c.len / 2)), lo = N.laneOffset(net, c.route[c.ri], c.lane);
      p.x += Math.sin(p.th) * lo; p.y -= Math.cos(p.th) * lo;
      if (!W.inView(trueView, p.x, p.y)) continue;
      passed.add(c.id);
      if (rnd() < 0.1) { missed++; continue; }   // detector misses a car now and then
      const im = W.applyH(truth.Hi, p.x, p.y), gp = W.applyH(fit.H, im.x + 2 * gauss(), im.y + 2 * gauss());
      dets.push({ x: gp.x, y: gp.y }); nDet++;
    }
    W.trackerUpdate(tw.tracker, dets, ST.t);
  }
  W.twinSync(tw, ST.t);
  // handoff check: a twin car that just stopped being camera-driven vs the true car nearest to it
  const nowExt = new Set(SW.cars.filter((c) => c.ext).map((c) => c.id));
  for (const c of SW.cars) if (wasExt.has(c.id) && !c.ext) {
    const at = (k) => {   // where a car really is: its lane, not the drawn center line (else it matches the car beside it)
      const q = N.edgePoint(net.edges[k.route[k.ri]], Math.max(0, k.s - k.len / 2)), lo = N.laneOffset(net, k.route[k.ri], k.lane);
      return { x: q.x + Math.sin(q.th) * lo, y: q.y - Math.cos(q.th) * lo };
    };
    const p = at(c);
    let best = null;
    for (const t of ST.cars) {
      const q = at(t), d = Math.hypot(p.x - q.x, p.y - q.y);
      if (!best || d < best.d) best = { d, t };
    }
    if (best) handoffs.push({ d: best.d, dv: Math.abs(c.v - best.t.v), same: best.t.route[best.t.ri] === c.route[c.ri], v: best.t.v });
  }
  wasExt = nowExt;
}
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)] ?? NaN; };
const p90 = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length * 0.9)] ?? NaN; };
const moving = handoffs.filter((h) => h.v > 3);
console.log(`run    : ${passed.size} real cars crossed the view (${nDet} detections, ${missed} missed), twin made ${tw.stats.made}, handed off ${tw.stats.released}, dropped ${tw.stats.dropped}, absorbed ${tw.stats.absorbed} sim cars`);
console.log(`handoff: ${handoffs.length} checked; position error median ${med(handoffs.map((h) => h.d)).toFixed(1)} m / 90% ${p90(handoffs.map((h) => h.d)).toFixed(1)} m; ` +
  `speed error (moving cars) median ${(med(moving.map((h) => h.dv)) * 3.6).toFixed(1)} km/h / 90% ${(p90(moving.map((h) => h.dv)) * 3.6).toFixed(1)} km/h; same road+direction ${handoffs.filter((h) => h.same).length}/${handoffs.length}`);
check(Math.abs(tw.stats.made - passed.size) <= Math.max(3, 0.25 * passed.size), `one twin car per real car (${tw.stats.made} vs ${passed.size})`);
check(handoffs.length >= 0.6 * passed.size, `most real cars handed off when they leave (${handoffs.length}/${passed.size})`);
check(med(handoffs.map((h) => h.d)) < 5, 'handoff position: median under 5 m');
check(med(moving.map((h) => h.dv)) * 3.6 < 6, 'handoff speed: median under 6 km/h');
check(handoffs.filter((h) => h.same).length >= 0.85 * handoffs.length, 'handoff on the same road in the same direction (85%+)');
check(SW.collisions === 0, `twin sim collisions ${SW.collisions}`);
check(SW.boxConflicts === 0, `twin sim crossing conflicts ${SW.boxConflicts}`);
console.log(`       camera-vs-sim junction mismatches (reality disagreed with sim traffic): ${SW.camConflicts || 0} steps`);
// measured at the car's centre: that is the point the tracker follows and the twin releases on (front bumper can poke out)
check(SW.cars.filter((c) => c.ext).every((c) => { const p = N.edgePoint(net.edges[c.route[c.ri]], Math.max(0, c.s - c.len / 2)); return W.inView(view, p.x, p.y, -20); }),
  'camera-driven cars only exist inside the view');
process.exit(fail ? 1 : 0);
