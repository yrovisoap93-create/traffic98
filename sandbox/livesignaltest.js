// Live signal timing check, no video: a "truth" sim whose signal at one junction runs a timing the model doesn't
// know (cycle, split, offset) plays the camera. A fake camera watching that junction's approaches sees the truth's
// cars with position noise and misses, 3 frames/s, in short windows (like live demand's camera round-robin).
// livesignal.js must recover the cycle and put the steered sim's light in step with the truth's, on its own clock.
// node livesignaltest.js   (env: J junction, CYC, SPLIT, OFF, WIN s on, GAP s off, MIN minutes, SEED)
const fs = require('fs');
const N = require('./net.js'), O = require('./osm.js'), L = require('./livesignal.js');
const BBOX = [38.8420, -77.3130, 38.8500, -77.2995];
const base = O.osmToBase(JSON.parse(fs.readFileSync(__dirname + '/data/raw.json', 'utf8')), BBOX);
const J = process.env.J || '49600189', CYC = +(process.env.CYC || 100), SPLIT = +(process.env.SPLIT || 0.42), OFF = +(process.env.OFF || 37);
const WIN = +(process.env.WIN || 30), GAP = +(process.env.GAP || 40), MIN = +(process.env.MIN || 30);   // the page looks 30 s at a signal camera
const netT = N.buildNet(base, [{ op: 'signal', node: J, cycle: CYC, split: SPLIT, offset: OFF }]), netM = N.buildNet(base);
const VPH = 2500, MAXC = 600, INSIDE = 0.3;
const T = N.createNetSim(netT, { seed: +(process.env.SEED || 5) }), M = N.createNetSim(netM, { seed: 3 });
O.fillRoads(T, VPH, MAXC); O.fillRoads(M, VPH, MAXC);
const step = (S) => { O.spawnTick(S, VPH, MAXC, INSIDE); N.stepNet(S); };
// the model's own sim runs on a different clock: started 213 s earlier
while (M.t < 213) step(M);
while (T.t < 120) { step(T); step(M); }
L.SIG.now = () => T.t;   // the real clock = the truth's time
const userTimed = () => false;

// camera: every approach of J, whole edge visible
const apps = L.sigApproaches(netT, T.p, netT.ins[J].map((eid) => ({ e: eid, s0: 0, s1: netT.edges[eid].len })));
console.log(`junction ${J}: truth cycle ${CYC} s, split ${SPLIT}, offset ${OFF}; model starts at cycle ${netM.signals[J].cycle}, split ${netM.signals[J].split}; ` +
  `camera sees ${apps.length} approaches, ${WIN} s every ${WIN + GAP} s`);
let rng = 12345; const rnd = () => ((rng = (rng * 1103515245 + 12345) % 2147483648) / 2147483648);
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
let prev = null, prevT = 0, nextF = T.t, frames = 0;
const go = (S, e) => { const st = N.signalState(S, J, e); return st === 'G' || st === 'Y'; };
let agree = 0, cnt = 0, agree0 = 0;
const M0 = N.createNetSim(N.buildNet(base), { seed: 3 }); M0.t = M.t;   // the untouched estimate, for comparison (lights only)
const t0 = T.t;
while (T.t - t0 < MIN * 60) {
  step(T); step(M); M0.t = M.t;
  const inWin = ((T.t - t0) % (WIN + GAP)) < WIN;
  if (inWin && T.t >= nextF) {
    nextF = T.t + 1 / 3;
    const cur = [];
    for (const a of apps) for (let l = 0; l < (netT.edges[a.eid].nl || 1); l++) for (const c of T.on[N.laneKey(a.eid, l)] || []) {
      if (rnd() < 0.15) continue;   // detector miss
      cur.push({ e: a.eid, s: c.s + 0.6 * gauss() });
    }
    L.sigSpeeds(prev, cur, T.t - prevT);
    L.sigFrame(apps, cur, T.t);
    prev = cur; prevT = T.t; frames++;
  } else if (!inWin) prev = null;
  if (M.k % 5 === 0) L.sigTick(M, userTimed);
  if (T.t - t0 > (MIN - 10) * 60 && M.k % 5 === 0) for (const e of netT.ins[J]) { cnt++; agree += go(T, e) === go(M, e); agree0 += go(T, e) === go(M0, e); }
  if (Math.round(T.t * 10) % 3000 === 0) {
    const f = L.SIG.fits.get(J);
    console.log(`t=${((T.t - t0) / 60).toFixed(0).padStart(3)} min  samples ${(L.SIG.obs.get(J) || []).length}  ` +
      (f ? `fit cycle ${f.C.toFixed(2)} s, main green ${M.net.signals[J].g[0].toFixed(1)} s, score ${f.score.toFixed(2)}` : 'no fit yet'));
  }
}
if (!L.SIG.fits.get(J)) { const ff = L.sigFit(L.SIG.obs.get(J) || [], netT.signals[J].phaseOf); console.log('no fit:', ff && { score: ff.score, n: ff.n, span: ff.span }, 'phases', JSON.stringify(netT.signals[J].phaseOf)); }
if (process.env.DBG) { const rows = L.SIG.obs.get(J); fs.writeFileSync(process.env.DBG, JSON.stringify({ rows, phaseOf: netT.signals[J].phaseOf, sg: netT.signals[J] })); }
const f = L.SIG.fits.get(J), sg = M.net.signals[J];
const tg = netT.signals[J].g[0];
if (f && f.C) { const C = netT.signals[J].cycle, g0s = ((-OFF % C) + C) % C;
  console.log(`fit green start ${((((f.g0s - g0s) % C) + 1.5 * C) % C - C / 2).toFixed(1)} s off the truth's; main green ${f.gMain} vs ${tg.toFixed(1)}`); }
console.log(`truth: cycle ${netT.signals[J].cycle} s, main green ${tg.toFixed(1)} s | sim now: cycle ${sg.cycle.toFixed(2)} s, main green ${sg.g[0].toFixed(1)} s, from camera ${!!sg.fromCam}`);
console.log(`last 10 min, light the same as the truth's (go/stop, every approach): from camera ${(100 * agree / cnt).toFixed(0)}%, estimated timing ${(100 * agree0 / cnt).toFixed(0)}%`);
let fail = 0; const check = (ok, m) => { console.log((ok ? 'ok   ' : 'FAIL ') + m); if (!ok) fail++; };
check(f && Math.abs(f.C - netT.signals[J].cycle) < 1, `cycle found within 1 s (${f ? f.C.toFixed(2) : '-'} vs ${netT.signals[J].cycle})`);
check(Math.abs(sg.g[0] - tg) < 8, `main green within 8 s (${sg.g[0].toFixed(1)} vs ${tg.toFixed(1)})`);
check(agree / cnt > 0.85, `lights agree with the truth > 85% of the time (${(100 * agree / cnt).toFixed(0)}%)`);
check(M.collisions === 0 && M.boxConflicts === 0, `steered sim: collisions ${M.collisions}, box conflicts ${M.boxConflicts}`);
process.exit(fail ? 1 : 0);
