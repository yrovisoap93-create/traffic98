// Hard-rig diagnostic for camera auto-calibration. node autocalhard.js
// Two rigs the easy gate doesn't cover:
//   A) the feed's reported camera position is ~35 m off (mast-arm offset / wrong pole)
//   B) a static false positive (sign, roof) present in every frame, which linkTracks turns
//      into a slow track and the car-fit happily tries to explain with camera pose
// For each rig it prints what autoCalibrate finds, and whether 2 dragged dots ever make the
// pose WORSE than the auto pose (the P4 contract). Diagnostic only for now: always exits 0;
// the assertions get promoted once P1-P4 land and the numbers are recorded in the proposal.
const fs = require('fs');
const N = require('./net.js'), O = require('./osm.js'), T = require('./twin.js'), C = require('./autocal.js');
const BBOX = [38.8420, -77.3130, 38.8500, -77.2995];
const net = N.buildNet(O.osmToBase(JSON.parse(fs.readFileSync(__dirname + '/data/raw.json', 'utf8')), BBOX));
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
// what a car detector returns; opts.fp adds one static false positive every frame (rig B)
function detect(p, opts) {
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
  if (opts && opts.fp) dets.push({ u: W * 0.62, v: H * 0.52, bu: W * 0.62 - 14, vb: H * 0.52 + 10, bw: 28, bh: 18, cls: 'car' });
  return dets;
}

// two pole rigs at the two busiest junctions
const busy = {};
for (const c of S.cars) { const e = net.edges[c.route[c.ri]]; busy[e.to] = (busy[e.to] || 0) + 1; }
const nodes = Object.keys(busy).filter((j) => net.junctions.has(j)).sort((a, b) => busy[b] - busy[a]).slice(0, 2);
const rigs = [
  { name: 'A agency 35 m off', j: nodes[0], p: { x: 0, y: 0, h: 12, yaw: 40 * D, pitch: 17 * D, f: W / 2 / Math.tan((55 * D) / 2), roll: 0 }, said: [25, -25], fp: false },
  { name: 'B static false positive', j: nodes[1], p: { x: 0, y: 0, h: 9, yaw: 200 * D, pitch: 12 * D, f: W / 2 / Math.tan((40 * D) / 2), roll: 0 }, said: [12, -9], fp: true },
];
for (const rig of rigs) {
  const n = net.nodes[rig.j], az = rig.p.yaw, back = rig.name[0] === 'A' ? 35 : 45;
  const p = { ...rig.p, x: n.x - Math.cos(az) * back, y: n.y - Math.sin(az) * back };
  const frames = [];
  for (let k = 0; k < 90 * 6 && (k < 45 * 6 || C.linkTracks(frames, W).length < 25); k++) { O.spawnTick(S, 1500); N.stepNet(S); frames.push({ t: S.t, dets: detect(p, { fp: rig.fp }) }); }
  const obs = C.linkTracks(frames, W);
  const said = { x: p.x + rig.said[0], y: p.y + rig.said[1] };
  const t0 = Date.now(), r = C.autoCalibrate(net, said, obs, W, H), ms = Date.now() - t0;
  if (!r) { console.log(`rig ${rig.name}: junction ${rig.j}: no calibration from ${obs.length} tracks`); continue; }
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
  const posOff = Math.hypot(r.p.x - p.x, r.p.y - p.y);
  console.log(`rig ${rig.name}: junction ${rig.j}, ${obs.length} tracks, ${(ms / 1000).toFixed(1)} s;`);
  console.log(`   auto: heading ${(r.p.yaw / D).toFixed(0)} (true ${(p.yaw / D).toFixed(0)}), tilt ${(r.p.pitch / D).toFixed(0)} (${(p.pitch / D).toFixed(0)}), height ${r.p.h.toFixed(1)} (${p.h}) m, pos off ${posOff.toFixed(1)} m, ground err med ${med.toFixed(1)} / p90 ${p90.toFixed(1)} m, ${(r.onLane * 100).toFixed(0)}% on lanes${r.ambiguous ? ', AMBIGUOUS' : ''}`);
  // the dots: two well-separated VISIBLE ground points (max image separation), as a user would drag
  const cands = [[n.x, n.y]];
  for (const e of net.list) if (e.from === rig.j || e.to === rig.j) for (const t of [8, 18, 28, 38]) {
    const q = N.edgePoint(e, e.from === rig.j ? t : e.len - t);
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
  const pp = C.pinFit(r.p, pins, W, H), [m2, q2] = gErr(T.twInv(C.camHi(pp, W, H)));
  const worse = m2 > med + 0.3;
  console.log(`   after 2 dots: med ${m2.toFixed(1)} / p90 ${q2.toFixed(1)} m  ->  ${worse ? 'DOTS MADE IT WORSE' : 'dots did not worsen'}`);
}
process.exit(0);