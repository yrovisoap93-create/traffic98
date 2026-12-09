// One-click camera calibration check on the real Fairfax map. node autocaltest.js
// A virtual pole camera (known pose) watches the true sim. Its "detector" draws each car's 3D box (4.6 x 1.85 x 1.5 m,
// lane position, heading) into the picture, with pixel noise, misses and a wrong reported camera position. From those
// boxes alone autoCalibrate must find the camera: the picture laid on the ground must land within a few meters.
const fs = require('fs');
const N = require('./net.js'), O = require('./osm.js'), T = require('./twin.js'), C = require('./autocal.js');
const BBOX = [38.8420, -77.3130, 38.8500, -77.2995];
const net = N.buildNet(O.osmToBase(JSON.parse(fs.readFileSync(__dirname + '/data/raw.json', 'utf8')), BBOX));
let fail = 0;
const check = (ok, msg) => { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) fail++; };
let seed = 5;
const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
const W = 640, H = 480, D = Math.PI / 180;

// the true world, warmed up
const S = N.createNetSim(net, { seed: 3 });
while (S.t < 300) { O.spawnTick(S, 1500); N.stepNet(S); }
const carAt = (c) => {
  const p = N.edgePoint(net.edges[c.route[c.ri]], Math.max(0, c.s - c.len / 2)), lo = N.laneOffset(net, c.route[c.ri], c.lane);
  return { x: p.x + Math.sin(p.th) * lo, y: p.y - Math.cos(p.th) * lo, th: p.th };
};
// full 3D pinhole (camHi only covers the ground plane)
function proj(p, X, Y, Z) {
  const cy = Math.cos(p.yaw), sy = Math.sin(p.yaw), cp = Math.cos(p.pitch), sp = Math.sin(p.pitch);
  const d = [cp * cy, cp * sy, -sp], r = [sy, -cy, 0], u = [sp * cy, sp * sy, cp], q = [X - p.x, Y - p.y, Z - p.h];
  const z = q[0] * d[0] + q[1] * d[1] + q[2] * d[2];
  if (z < 1) return null;
  return { u: W / 2 + (p.f * (q[0] * r[0] + q[1] * r[1] + q[2] * r[2])) / z, v: H / 2 - (p.f * (q[0] * u[0] + q[1] * u[1] + q[2] * u[2])) / z };
}
function detect(p) {   // what a car detector would return for this camera right now
  const dets = [];
  for (const c of S.cars) {
    const a = carAt(c), ux = Math.cos(a.th), uy = Math.sin(a.th), L = c.len || 4.6, Wd = 1.85, P = [];
    for (const s of [-1, 1]) for (const t of [-1, 1]) for (const z of [0, 1.5]) P.push(proj(p, a.x + (ux * s * L) / 2 - (uy * t * Wd) / 2, a.y + (uy * s * L) / 2 + (ux * t * Wd) / 2, z));
    if (P.some((q) => !q)) continue;
    const us = P.map((q) => q.u), vs = P.map((q) => q.v), bx = Math.min(...us), by = Math.min(...vs), bw = Math.max(...us) - bx, bh = Math.max(...vs) - by;
    const u = bx + bw / 2, v = by + bh * 0.85;
    if (u < 0 || u > W || v < 0 || v > H || bh < 8 || Math.hypot(a.x - p.x, a.y - p.y) > 160) continue;
    if (rnd() < 0.1) continue;
    const nu = 2 * gauss(), nv = 2 * gauss();
    dets.push({ u: u + nu, v: v + nv, bu: u + nu, vb: by + bh + nv, bw: bw * (1 + 0.06 * gauss()), bh: bh * (1 + 0.06 * gauss()), cls: 'car' });
  }
  return dets;
}

// cameras on poles beside the busiest junctions, looking into them at different headings/tilts/zooms
const busy = {};
for (const c of S.cars) { const e = net.edges[c.route[c.ri]]; busy[e.to] = (busy[e.to] || 0) + 1; }
const nodes = Object.keys(busy).filter((j) => net.junctions.has(j)).sort((a, b) => busy[b] - busy[a]).slice(0, 3);
const rigs = nodes.map((j, i) => {
  const n = net.nodes[j], az = [40, 200, 300][i] * D, back = [35, 45, 30][i];
  return { j, p: { x: n.x - Math.cos(az) * back, y: n.y - Math.sin(az) * back, h: [12, 9, 16][i], yaw: az + [5, -8, 3][i] * D, pitch: [17, 12, 24][i] * D,
    f: W / 2 / Math.tan(([55, 40, 65][i] * D) / 2), roll: 0 } };
});
for (const { j, p } of rigs) {
  // video at 6 fps (the sim keeps driving underneath)
  // like the page: watch until 15 cars have been followed (or 60 s)
  const frames = [];
  // same rule as the page: watch at least 45 s, then until 25 cars have been followed, at most 90 s
  for (let k = 0; k < 90 * 6 && (k < 45 * 6 || C.linkTracks(frames, W).length < 25); k++) { for (let s = 0; s < 1; s++) { O.spawnTick(S, 1500); N.stepNet(S); } if (k % 1 === 0) frames.push({ t: S.t, dets: detect(p) }); }
  const obs = C.linkTracks(frames, W);
  const said = { x: p.x + 12, y: p.y - 9 };   // the feed's camera location is ~15 m off
  const t0 = Date.now(), r = C.autoCalibrate(net, said, obs, W, H), ms = Date.now() - t0;
  if (!r) { check(false, `junction ${j}: calibration found enough traffic (${obs.length} tracks)`); continue; }
  const truthHm = T.twInv(C.camHi(p, W, H));
  const gErr = (Hm) => {
    const errs = [];
    for (let v = H * 0.45; v < H; v += 30) for (let u = 20; u < W; u += 60) {
      const a = T.applyH(truthHm, u, v), b = T.applyH(Hm, u, v);
      if (a.w > 0 && Math.hypot(a.x - p.x, a.y - p.y) < 120) errs.push(Math.hypot(a.x - b.x, a.y - b.y));
    }
    errs.sort((x, y) => x - y);
    return [errs[errs.length >> 1], errs[Math.floor(errs.length * 0.9)]];
  };
  const [med, p90] = gErr(r.H);
  console.log(`junction ${j}: ${obs.length} tracks, ${(ms / 1000).toFixed(1)} s compute; found heading ${(r.p.yaw / D).toFixed(0)} (true ${(p.yaw / D).toFixed(0)}), ` +
    `tilt ${(r.p.pitch / D).toFixed(0)} (${(p.pitch / D).toFixed(0)}), height ${r.p.h.toFixed(1)} (${p.h}) m, cam pos off ${Math.hypot(r.p.x - p.x, r.p.y - p.y).toFixed(1)} m; ` +
    `ground error median ${med.toFixed(1)} m / 90% ${p90.toFixed(1)} m; ${(r.onLane * 100).toFixed(0)}% on lanes${r.ambiguous ? ', AMBIGUOUS' : ''}`);
  check(med < 2.5 && p90 < 5, `junction ${j}: picture lands on the ground within 2.5 m median / 5 m 90%`);
  check(ms < 60000, `junction ${j}: compute under 60 s`);
  // the dots: two well-separated VISIBLE ground points (max image separation), as a user would drag
  // them onto real features. Mechanical points on the road axis near the horizon are ill-conditioned
  // and would test pin luck instead of the fit.
  const n = net.nodes[j];
  const cands = [[n.x, n.y]];
  for (const e of net.list) if (e.from === j || e.to === j) for (const t of [8, 18, 28, 38]) {
    const q = N.edgePoint(e, e.from === j ? t : e.len - t);
    if (q) cands.push([q.x, q.y]);
  }
  const vis = cands.map((g) => ({ g, m: C.camProj(p, W, H, g[0], g[1], 0) }))
    .filter((c) => c.m && c.m.u > 0.08 * W && c.m.u < 0.92 * W && c.m.v > 0.35 * H && c.m.v < 0.95 * H && Math.hypot(c.g[0] - p.x, c.g[1] - p.y) < 90);
  let pair = vis.slice(0, 2), best = -1;
  for (let a = 0; a < vis.length; a++) for (let b = a + 1; b < vis.length; b++) {
    const d = Math.abs(vis[a].m.u - vis[b].m.u) / W + Math.abs(vis[a].m.v - vis[b].m.v) / H;
    if (d > best) { best = d; pair = [vis[a], vis[b]]; }
  }
  const pins = pair.map((c) => ({ gnd: c.g, img: [c.m.u + gauss(), c.m.v + gauss()] }));
  const t1 = Date.now(), pp = C.pinFit(r.p, pins, W, H), pms = Date.now() - t1, [m2, q2] = gErr(T.twInv(C.camHi(pp, W, H)));
  console.log(`   after dragging ${pins.length} dots: median ${m2.toFixed(1)} m / 90% ${q2.toFixed(1)} m (${pms} ms)`);
  check(m2 < 2.0 && q2 < 3.5 && m2 <= med + 0.5, `junction ${j}: after 2 dots, within 2.0 m median / 3.5 m 90% and never worse than the auto pose`);
  check(pms < 100, `junction ${j}: dot refit fast enough to follow the mouse`);
}
// no traffic -> says so instead of guessing
check(C.autoCalibrate(net, { x: 0, y: 0 }, [], W, H) === null, 'no traffic seen -> no calibration (asks for manual points)');
process.exit(fail ? 1 : 0);
