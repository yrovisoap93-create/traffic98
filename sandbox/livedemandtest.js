// Live-demand feedback check, no video: a "truth" sim (different seed, area level 60%, three entry roads 3x busier,
// i.e. a real day the model doesn't know) plays the cameras. Its density on 8 busy stretches is handed to
// livedemand.js as camera samples (one stretch every few seconds, like the camera round-robin, + count noise).
// The steered sim starts from the model's guess and must end up as busy as the truth on the watched stretches,
// and closer on roads no camera sees as well. node livedemandtest.js
const fs = require('fs'), vm = require('vm');
const N = require('./net.js'), O = require('./osm.js');
const BBOX = [38.8420, -77.3130, 38.8500, -77.2995];
const base = O.osmToBase(JSON.parse(fs.readFileSync(__dirname + '/data/raw.json', 'utf8')), BBOX);
const net = N.buildNet(base);
// browser stubs livedemand.js touches while loading
const el = () => ({ checked: true, textContent: '', onchange: null });
Object.assign(globalThis, { $: el, localStorage: { getItem: () => null, setItem() {} }, mapReady: new Promise(() => {}), map: {},
  setInterval: () => 0, window: globalThis, laneKey: N.laneKey, S: null });
vm.runInThisContext(fs.readFileSync(__dirname + '/livedemand.js', 'utf8') + '\n;globalThis.__L = { LIVE, liveStep, liveRatio, liveReset };');
const { LIVE, liveStep, liveRatio, liveReset } = globalThis.__L;
for (const k of ['CTL_DT', 'GAIN_G', 'GAIN_L', 'TAU_SIM']) if (process.env[k]) LIVE[k] = +process.env[k];

const VPH = 2500, INSIDE = 0.3, MAXC = 600;
const T = N.createNetSim(net, { seed: +(process.env.SEED || 5) }), M = N.createNetSim(net, { seed: 3 });
O.spawnTick(T, 0); O.spawnTick(M, 0);   // make the entry lists
const boost = new Set(T.entries.slice().sort((a, b) => b.w - a.w).slice(1, 4).map((e) => e.id));
const TG = +(process.env.TRUTH_G || 0.6), TB = +(process.env.BOOST || 3);
const ew = T.entries.map((e) => e.w * (boost.has(e.id) ? TB : 1)), eB = T.entries.reduce((a, b) => a + b.w, 0);
T.live = { G: TG, ew, eK: ew.reduce((a, b) => a + b, 0) / eB };
O.fillRoads(T, VPH * TG, MAXC); O.fillRoads(M, VPH, MAXC);
const step = (S) => { O.spawnTick(S, VPH, MAXC, INSIDE); N.stepNet(S); };
const dens = (S, id, s0, s1) => { const e = S.net.edges[id]; let n = 0; for (let l = 0; l < (e.nl || 1); l++) for (const c of S.on[N.laneKey(id, l)] || []) if (c.s >= s0 && c.s <= s1) n++; return n; };

// warm up the truth 5 min, pick the 8 busiest stretches (60-200 m of a road) as the "cameras"
while (T.t < 300) { step(T); step(M); }
const acc = {};
for (let k = 0; k < 600; k++) { step(T); step(M); if (k % 10 === 0) for (const e of net.list) acc[e.id] = (acc[e.id] || 0) + dens(T, e.id, 0, e.len) / e.len; }
const cams = net.list.filter((e) => e.len > 80).sort((a, b) => acc[b.id] - acc[a.id]).filter((e, i, a) => !a.slice(0, i).some((q) => q.id.slice(0, -1) === e.id.slice(0, -1))).slice(0, 8)
  .map((e) => ({ e: e.id, s0: 10, s1: Math.min(e.len - 10, 210) }));
const seen = new Set(cams.map((c) => c.e));
globalThis.S = M; liveReset();
// truth density on each watched stretch: same ~3 min running average the camera side keeps
const tK = Object.fromEntries(cams.map((c) => [c.e, null]));
let rr = 10, ci = 0, nextCam = M.t;
// scoring: car counts summed over each 10 min window (every 10 s), truth vs steered, per watched stretch and per
// unwatched road; "off by" = median |log ratio| as a %. MODE=oracle gives the sim the truth's demand (noise floor),
// MODE=off leaves the model's guess alone.
const MODE = process.env.MODE || 'steer';
if (MODE === 'oracle') { M.live = T.live; LIVE.on = false; } else if (MODE === 'off') LIVE.on = false;
const other = net.list.filter((e) => !seen.has(e.id) && e.len > 60);
let W = null; const newW = () => ({ cT: cams.map(() => 0), cM: cams.map(() => 0), oT: other.map(() => 0), oM: other.map(() => 0), nT: 0, nM: 0 });
const sample = () => {
  cams.forEach((c, i) => { W.cT[i] += dens(T, c.e, c.s0, c.s1); W.cM[i] += dens(M, c.e, c.s0, c.s1); });
  other.forEach((e, i) => { W.oT[i] += dens(T, e.id, 0, e.len); W.oM[i] += dens(M, e.id, 0, e.len); });
  W.nT += T.cars.length; W.nM += M.cars.length;
};
const offBy = (a, b) => { const l = a.map((x, i) => Math.abs(Math.log((x + 3) / (b[i] + 3)))).sort((p, q) => p - q); return l[l.length >> 1]; };
const pc = (l) => Math.round((Math.exp(l) - 1) * 100) + '%';
const hist = [];
const report = (tag) => {
  const r = { w: offBy(W.cT, W.cM), u: offBy(W.oT, W.oM), cars: Math.log(W.nM / W.nT) };
  hist.push(r);
  console.log(`${tag.padEnd(7)} ${MODE} t=${(M.t / 60).toFixed(0).padStart(3)} min  watched off by ${pc(r.w).padStart(4)}  unwatched off by ${pc(r.u).padStart(4)}` +
    `  cars in map sim/truth ${(W.nM / W.nT).toFixed(2)}  G ${LIVE.G.toFixed(2)}  sources steered ${LIVE.m.size}`);
  W = newW();
};
W = newW();
const t0 = M.t; let first = null;
while (M.t - t0 < 3600) {
  step(T); step(M); liveStep();
  for (const c of cams) { const k = dens(T, c.e, c.s0, c.s1) / (c.s1 - c.s0); tK[c.e] = tK[c.e] === null ? k : tK[c.e] + (1 - Math.exp(-M.p.dt / LIVE.TAU_CAM)) * (k - tK[c.e]); }
  if (M.t >= nextCam) {   // one camera sample every 4 s, round robin; Poisson-ish count noise
    const c = cams[ci++ % cams.length], key = 't|' + c.e, len = c.s1 - c.s0;
    const noisy = Math.max(0, tK[c.e] * len + (Math.random() - 0.5) * 2 * Math.sqrt(tK[c.e] * len + 0.1)) / len;
    let o = LIVE.obs.get(key);
    if (!o) LIVE.obs.set(key, o = { cam: 't', e: c.e, s0: c.s0, s1: c.s1, len, kC: noisy, vC: null, nB: 0, tC: 0, kS: null, vS: null, tS0: M.t, src: new Map() });
    else o.kC += 0.3 * (noisy - o.kC);
    o.nB++; o.tC = performance.now() / 1000; nextCam = M.t + 4;
  }
  if (M.k % 100 === 0) sample();
  if (M.t - t0 >= rr * 60) { report('window'); rr += 10; }
}
// last 30 min (after it has had 30 min to settle)
const tail = hist.slice(-3), avg = (k) => tail.reduce((a, b) => a + b[k], 0) / tail.length;
console.log(`last 30 min: watched off by ${pc(avg('w'))}, unwatched off by ${pc(avg('u'))}, cars ${Math.round(Math.exp(avg('cars')) * 100)}% of truth`);
let fail = 0; const check = (ok, m) => { console.log((ok ? 'ok   ' : 'FAIL ') + m); if (!ok) fail++; };
if (MODE === 'steer') {
  // bars from runs against the noise floor (MODE=oracle): day ~22%, night ~48% (few cars per window); unsteered day 83%
  const bar = +(process.env.BAR || 1.4);
  check(avg('w') < Math.log(bar), `watched stretches within ${pc(Math.log(bar))} of the truth over the last 30 min (${pc(avg('w'))})`);
  check(Math.abs(avg('cars')) < Math.log(1.3), `whole map within 30% of the truth's car count (${Math.round(Math.exp(avg('cars')) * 100)}%)`);
}
check(M.collisions === 0 && M.boxConflicts === 0, `steered sim: collisions ${M.collisions}, box conflicts ${M.boxConflicts}`);
process.exit(fail ? 1 : 0);
