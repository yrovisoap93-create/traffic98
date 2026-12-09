// Traffic98 one-click camera calibration. No clicking: watch the traffic for ~30 s, then find the camera
// (heading, tilt, height, zoom, small position correction) that puts every tracked car
//   1. inside a lane of a road, on the correct side for its direction of travel (OpenStreetMap lanes), and
//   2. at a real car's size (a car is ~1.85 m wide, ~4.6 m long; a detector box is its outline seen from the camera).
// A real camera has ~7 unknowns, not a free homography's 8, and the road map + car size pin them down.
// Cost: a coarse search over every heading/tilt/height/zoom/position (~48k cameras), then a polish of the best 40
// (20-45 s; the page runs it in a Web Worker so nothing freezes). A second
// good answer pointing somewhere else = "ambiguous": the caller says so and offers manual points instead.
// Pure (testable in node); the page supplies detections and the road net. Classic script that also exports for node.
// Needs from twin.js: applyH, twInv.

const AC = { NCAP: 3, CAP: 6, LANE: 3.3, CAR_W: 1.85, CAR_L: 4.6, MAXD: 180 };

// camera params -> ground->image homography. p: { x, y, h, yaw, pitch, f, roll }  (yaw from +x/east, pitch down)
function camHi(p, W, H) {
  const cy = Math.cos(p.yaw), sy = Math.sin(p.yaw), cp = Math.cos(p.pitch), sp = Math.sin(p.pitch);
  const cr = Math.cos(p.roll || 0), sr = Math.sin(p.roll || 0);
  const d = [cp * cy, cp * sy, -sp], r0 = [sy, -cy, 0], u0 = [sp * cy, sp * sy, cp];
  const r = [0, 1, 2].map((i) => cr * r0[i] + sr * u0[i]), u = [0, 1, 2].map((i) => -sr * r0[i] + cr * u0[i]);
  const rows = [[0, 1, 2].map((i) => p.f * r[i] + (W / 2) * d[i]), [0, 1, 2].map((i) => -p.f * u[i] + (H / 2) * d[i]), d];
  return rows.flatMap((R) => [R[0], R[1], -R[0] * p.x - R[1] * p.y - R[2] * p.h]);
}

// 3D point -> pixel for the same camera (for the car boxes); null if behind the camera
function camProj(p, W, H, X, Y, Z) {
  const cy = Math.cos(p.yaw), sy = Math.sin(p.yaw), cp = Math.cos(p.pitch), sp = Math.sin(p.pitch);
  const cr = Math.cos(p.roll || 0), sr = Math.sin(p.roll || 0);
  const d = [cp * cy, cp * sy, -sp], r0 = [sy, -cy, 0], u0 = [sp * cy, sp * sy, cp];
  const q = [X - p.x, Y - p.y, Z - p.h], z = q[0] * d[0] + q[1] * d[1] + q[2] * d[2];
  if (z < 0.5) return null;
  const a = q[0] * r0[0] + q[1] * r0[1], b = q[0] * u0[0] + q[1] * u0[1] + q[2] * u0[2];
  return { u: W / 2 + (p.f * (cr * a + sr * b)) / z, v: H / 2 - (p.f * (-sr * a + cr * b)) / z };
}
// detector box a car (4.6 x 1.85 x 1.5 m) at ground x, y heading th would get from this camera
function carBox(p, W, H, x, y, th) {
  const ux = Math.cos(th), uy = Math.sin(th);
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const s of [-1, 1]) for (const t of [-1, 1]) for (const z of [0, 1.5]) {
    const q = camProj(p, W, H, x + (ux * s * AC.CAR_L) / 2 - (uy * t * AC.CAR_W) / 2, y + (uy * s * AC.CAR_L) / 2 + (ux * t * AC.CAR_W) / 2, z);
    if (!q) return null;
    if (q.u < u0) u0 = q.u; if (q.u > u1) u1 = q.u; if (q.v < v0) v0 = q.v; if (q.v > v1) v1 = q.v;
  }
  return { bw: u1 - u0, bh: v1 - v0, bu: (u0 + u1) / 2, bv: v1 };
}

// distance-to-lane fields around the camera, one per travel direction (8 bins of 45 deg). A cell holds how far a car
// there is from the nearest lane of a road going that way (0 inside the lanes; two-way roads: right of center).
function laneField(net, cx, cy, R = 260, res = 1) {
  const n = Math.ceil((2 * R) / res), x0 = cx - R, y0 = cy - R, B = 8, CAP = AC.CAP;
  const F = Array.from({ length: B }, () => new Float32Array(n * n).fill(CAP));
  for (const e of net.list) {
    const two = /[fr]$/.test(e.id) && net.edges[e.id.slice(0, -1) + (e.id.endsWith('f') ? 'r' : 'f')], nl = e.nl || 1;
    const lo = two ? -0.5 : (-nl * AC.LANE) / 2, hi = two ? nl * AC.LANE : (nl * AC.LANE) / 2;
    for (let i = 0; i + 1 < e.pts.length; i++) {
      const [ax, ay] = e.pts[i], [bx, by] = e.pts[i + 1], dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy) || 1e-9;
      const pad = Math.max(Math.abs(lo), hi) + CAP;
      const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - pad - x0) / res)), i1 = Math.min(n - 1, Math.ceil((Math.max(ax, bx) + pad - x0) / res));
      const j0 = Math.max(0, Math.floor((Math.min(ay, by) - pad - y0) / res)), j1 = Math.min(n - 1, Math.ceil((Math.max(ay, by) + pad - y0) / res));
      if (i0 > i1 || j0 > j1) continue;
      const th = Math.atan2(dy, dx), ux = dx / L, uy = dy / L;
      const bins = [];
      for (let k = 0; k < B; k++) if (Math.abs(((th - (k * Math.PI) / 4 + 3 * Math.PI) % (2 * Math.PI)) - Math.PI) <= (3 * Math.PI) / 8) bins.push(F[k]);
      for (let j = j0; j <= j1; j++) for (let ii = i0; ii <= i1; ii++) {
        const px = x0 + (ii + 0.5) * res - ax, py = y0 + (j + 0.5) * res - ay;
        const s = px * ux + py * uy, lat = -(ux * py - uy * px);   // along, right of the drawn line
        const dl = s < 0 ? -s : s > L ? s - L : 0, dw = lat < lo ? lo - lat : lat > hi ? lat - hi : 0;
        const d = Math.hypot(dl, dw);
        if (d >= CAP) continue;
        const c = j * n + ii;
        for (const f of bins) if (d < f[c]) f[c] = d;
      }
    }
  }
  // direction-free field (stopped / slow cars): nearest lane of any direction
  const any = new Float32Array(n * n).fill(CAP);
  for (const f of F) for (let c = 0; c < n * n; c++) if (f[c] < any[c]) any[c] = f[c];
  return { F, any, n, x0, y0, res, cx, cy };
}
function fieldAt(LF, f, x, y) {   // bilinear, so the search sees a smooth slope instead of 1 m steps
  const fx = (x - LF.x0) / LF.res - 0.5, fy = (y - LF.y0) / LF.res - 0.5, i = Math.floor(fx), j = Math.floor(fy);
  if (i < 0 || j < 0 || i + 1 >= LF.n || j + 1 >= LF.n) return AC.CAP;
  const a = fx - i, b = fy - j, k = j * LF.n + i;
  return (f[k] * (1 - a) + f[k + 1] * a) * (1 - b) + (f[k + LF.n] * (1 - a) + f[k + LF.n + 1] * a) * b;
}

// frames: [{ t, dets: [{ u, v, bw, bh, cls }] }] (u, v = the car's ground point in pixels) -> image tracks
function linkTracks(frames, W) {
  const live = [], done = [], gate = 0.06 * W;
  for (const fr of frames) {
    const pairs = [];
    live.forEach((tr, i) => {
      const a = tr.pts[tr.pts.length - 1], b = tr.pts[tr.pts.length - 2], dt = fr.t - a.t;
      const pu = b ? a.u + ((a.u - b.u) / (a.t - b.t || 1)) * dt : a.u, pv = b ? a.v + ((a.v - b.v) / (a.t - b.t || 1)) * dt : a.v;
      fr.dets.forEach((d, j) => { const D = Math.hypot(d.u - pu, d.v - pv); if (D < gate + 0.15 * a.bw) pairs.push([D, i, j]); });
    });
    pairs.sort((a, b) => a[0] - b[0]);
    const uT = new Set(), uD = new Set();
    for (const [, i, j] of pairs) if (!uT.has(i) && !uD.has(j)) { uT.add(i); uD.add(j); live[i].pts.push({ ...fr.dets[j], t: fr.t }); }
    fr.dets.forEach((d, j) => { if (!uD.has(j)) live.push({ pts: [{ ...d, t: fr.t }] }); });
    for (let i = live.length - 1; i >= 0; i--) if (fr.t - live[i].pts[live[i].pts.length - 1].t > 1.2) done.push(...live.splice(i, 1));
  }
  return [...done, ...live].filter((tr) => tr.pts.length >= 5);
}

// cost of one camera guess. Lower is better; ~0 = every car in a lane at the right size.
function acCost(p, obs, LF, W, H, prior) {
  const Hi = camHi(p, W, H), Hm = twInv(Hi);
  if (!Hm) return 1e9;
  let cost = 0, n = 0, onLane = 0;
  const trk = [];
  let c0 = 0;
  const wErr = [];
  for (const tr of obs) {
    const g = [];
    for (const q of tr.pts) {
      const a = applyH(Hm, q.u, q.v);
      if (!(a.w > 0) || Math.hypot(a.x - p.x, a.y - p.y) > AC.MAXD) { g.push(null); continue; }
      g.push(a);
    }
    const ok = g.filter(Boolean);
    if (ok.length < 3) { cost += tr.pts.length * AC.NCAP * AC.NCAP; n += tr.pts.length; trk.push(cost - c0); c0 = cost; continue; }
    const ws = [];
    // local travel direction per point (turning cars change bins along the way)
    const hd = g.map((a, k) => {
      if (!a) return null;
      let A = null, Z = null;
      for (let m = k; m >= 0 && !A; m--) if (g[m] && Math.hypot(g[m].x - a.x, g[m].y - a.y) > 2.5) A = g[m];
      for (let m = k; m < g.length && !Z; m++) if (g[m] && Math.hypot(g[m].x - a.x, g[m].y - a.y) > 2.5) Z = g[m];
      const s0 = A || a, s1 = Z || a;
      return { moved: Math.hypot(s1.x - s0.x, s1.y - s0.y), head: Math.atan2(s1.y - s0.y, s1.x - s0.x) };
    });
    // the box bottom is the car's nearest corner, not its middle: under this camera, move to the car's center
    g.forEach((a, k) => {
      const q = tr.pts[k];
      if (!a || q.vb === undefined || hd[k].moved <= 3) return;
      const b = carBox(p, W, H, a.x, a.y, hd[k].head), c = b && camProj(p, W, H, a.x, a.y, 0);
      if (!c) return;
      const r = applyH(Hm, q.bu + (c.u - b.bu), q.vb + (c.v - b.bv));
      if (r.w > 0) g[k] = r;
    });
    g.forEach((a, k) => {
      n++;
      if (!a) { cost += AC.NCAP * AC.NCAP; return; }
      const { moved, head } = hd[k];
      const f = moved > 3 ? LF.F[((Math.round(head / (Math.PI / 4)) % 8) + 8) % 8] : LF.any;
      const d = fieldAt(LF, f, a.x, a.y);
      // in units of how far this point could be off by chance: box jitter (px) x meters per pixel here + map slop.
      // Without this a zoomed-in camera always "fits better" (its pixels are smaller in meters).
      const q0 = tr.pts[k], b1 = applyH(Hm, q0.u, q0.v + 1), b0 = applyH(Hm, q0.u, q0.v);
      const mpp = b1.w > 0 && b0.w > 0 ? Math.hypot(b1.x - b0.x, b1.y - b0.y) : 1;
      const dn = Math.min(d >= AC.CAP ? AC.NCAP : d / ((3 + 0.03 * (q0.bh || 30)) * mpp + 0.7), AC.NCAP);
      cost += dn * dn; if (d < 1.5) onLane++;
      const q = tr.pts[k];
      if (q.cls !== 'car' || moved <= 3 || !q.bh) return;
      // box shape: the 3D car this camera would see there, that way round (width = scale, height/width = tilt)
      const want = carBox(p, W, H, a.x, a.y, head);
      if (!want) return;
      const ew = Math.log(q.bw / want.bw), eh = Math.log(q.bh / want.bh);
      ws.push(ew * ew + eh * eh);
    });
    if (ws.length) { ws.sort((x, y) => x - y); wErr.push(ws[ws.length >> 1]); }
    trk.push(cost - c0); c0 = cost;
  }
  // trimmed: the worst 15% of tracks (a car in a parking lot, a false detection) don't steer the answer
  if (trk.length >= 5) { trk.sort((x, y) => x - y); const drop = trk.slice(Math.ceil(trk.length * 0.85)); for (const x of drop) cost -= x; }
  let c = cost / Math.max(1, n);
  if (wErr.length) { wErr.sort((x, y) => x - y); c += 8 * Math.min(wErr[wErr.length >> 1], 1); }
  else c += 8;   // no car seen side-on enough to judge size: the scale is a guess
  // a real camera: a pole 4-30 m, looking down 2-75 deg, within ~25 m of where the agency says it is
  const off = Math.hypot(p.x - prior.x, p.y - prior.y);
  c += Math.max(0, off - prior.r) ** 2 / 50 + (p.h < 4 ? (4 - p.h) ** 2 : p.h > 30 ? (p.h - 30) ** 2 : 0);
  if (p.pitch < 0.03 || p.pitch > 1.3) c += 50;
  const PD = 50 * Math.PI / 180; if (p.pitch > PD) c += 4 * (p.pitch - PD) ** 2 / 0.03;   // road cameras look along the road, not straight down
  return c;
}

function nelderMead(fn, x0, step, iters) {
  const n = x0.length;
  let P = [x0, ...x0.map((_, i) => x0.map((v, j) => v + (i === j ? step[i] : 0)))].map((x) => ({ x, f: fn(x) }));
  for (let it = 0; it < iters; it++) {
    P.sort((a, b) => a.f - b.f);
    const c = x0.map((_, j) => P.slice(0, n).reduce((s, p) => s + p.x[j], 0) / n), W = P[n];
    const at = (k) => c.map((v, j) => v + k * (W.x[j] - v)), tr = (k) => { const x = at(k); return { x, f: fn(x) }; };
    const R = tr(-1);
    if (R.f < P[0].f) { const E = tr(-2); P[n] = E.f < R.f ? E : R; }
    else if (R.f < P[n - 1].f) P[n] = R;
    else { const C = tr(0.5); if (C.f < W.f) P[n] = C; else P = P.map((p, i) => (i ? (() => { const x = p.x.map((v, j) => P[0].x[j] + 0.5 * (v - P[0].x[j])); return { x, f: fn(x) }; })() : p)); }
  }
  P.sort((a, b) => a.f - b.f);
  return P[0];
}

// obs: image tracks (linkTracks). cam: { x, y } where the feed says the camera is (local meters), net: road net.
// returns { H, Hi, p, cost, onLane, cars, ambiguous, alt } or null when there is not enough traffic to go on.
function autoCalibrate(net, cam, obs, W, H, o = {}) {
  obs = obs.filter((tr) => Math.hypot(tr.pts[tr.pts.length - 1].u - tr.pts[0].u, tr.pts[tr.pts.length - 1].v - tr.pts[0].v) > 0.03 * W || tr.pts.length >= 10);
  if (obs.length < 4) return null;
  // thin to <= 12 points per track so long-stopped cars don't outvote moving ones
  obs = obs.map((tr) => ({ pts: tr.pts.filter((_, i) => i % Math.max(1, Math.ceil(tr.pts.length / 12)) === 0) }));
  const LF = o.field || laneField(net, cam.x, cam.y), prior = { x: cam.x, y: cam.y, r: o.posErr || 25 };
  const P = (v) => ({ x: cam.x + v[4], y: cam.y + v[5], yaw: v[0], pitch: v[1], h: Math.exp(v[2]), f: Math.exp(v[3]), roll: v[6] });
  const fn = (v) => acCost(P(v), obs, LF, W, H, prior);
  const D = Math.PI / 180, seeds = [];
  const offs = [[0, 0], [15, 0], [-15, 0], [0, 15], [0, -15]];
  for (const [ox, oy] of offs) for (let yaw = 0; yaw < 360; yaw += 6) for (let pitch = 5; pitch <= 50; pitch += 5) for (const h of [7, 11, 16, 23]) for (const fov of [30, 45, 60, 80]) {
    const v = [yaw * D, pitch * D, Math.log(h), Math.log(W / 2 / Math.tan((fov * D) / 2)), ox, oy, 0];
    seeds.push({ v, f: fn(v) });
  }
  seeds.sort((a, b) => a.f - b.f);
  // polish the best few distinct headings
  const picks = [];
  for (const s of seeds) { if (picks.length >= (o.polish || 40)) break; if (picks.every((q) => Math.abs(((s.v[0] - q.v[0] + 3 * Math.PI) % (2 * Math.PI)) - Math.PI) > 10 * D || Math.abs(s.v[1] - q.v[1]) > 8 * D || Math.hypot(s.v[4] - q.v[4], s.v[5] - q.v[5]) > 10)) picks.push(s); }
  const step = [4 * D, 3 * D, 0.2, 0.2, 5, 5, 2 * D];
  const res = picks.map((s) => { let r = nelderMead(fn, s.v, step, 250); r = nelderMead(fn, r.x, step.map((x) => x / 4), 250); return r; }).sort((a, b) => a.f - b.f);
  const best = res[0], p = P(best.x), Hi = camHi(p, W, H), Hm = twInv(Hi);
  // ambiguous: another camera looking at different ground fits almost as well
  const ctr = (q) => { const g = applyH(twInv(camHi(q, W, H)), W / 2, H * 0.8); return g; };
  const c0 = ctr(p);
  const alt = res.slice(1).find((r) => { const g = ctr(P(r.x)); return Math.hypot(g.x - c0.x, g.y - c0.y) > 15 && r.f < best.f * 1.3 + 0.03; });
  let onLane = 0, tot = 0;
  { const LFa = LF; for (const tr of obs) for (const q of tr.pts) { const a = applyH(Hm, q.u, q.v); tot++; if (a.w > 0 && fieldAt(LFa, LFa.any, a.x, a.y) < 1.5) onLane++; } }
  return { H: Hm, Hi, p, cost: best.f, onLane: onLane / Math.max(1, tot), cars: obs.length, ambiguous: !!alt, alt: alt ? P(alt.x) : null };
}

// The user dragged dots: pins = [{ gnd: [x, y], img: [u, v] }] (a map point and where it really is in the picture).
// Move the camera as little as possible so every pin lands where it was dropped; the whole overlay follows.
// Fast (a few ms), so it runs live while a dot is being dragged.
function pinFit(p0, pins, W, H) {
  if (!pins.length) return p0;
  const D = Math.PI / 180;
  const P = (v) => ({ x: p0.x + v[4], y: p0.y + v[5], yaw: p0.yaw + v[0], pitch: p0.pitch + v[1], h: p0.h * Math.exp(v[2]), f: p0.f * Math.exp(v[3]), roll: (p0.roll || 0) + v[6] });
  // how far each knob "costs" to move: a few degrees ~ a couple of meters ~ 10% height/zoom
  const sc = [3 * D, 2 * D, 0.1, 0.1, 2.5, 2.5, 1.5 * D];
  // With few dots only fit the knobs the pins can actually constrain (P4): 2 dots -> yaw/x/y (4 eqns
  // for 3 unknowns, noise-robust), 3 dots -> +pitch, 4+ -> all seven. Zoom/height stay at the auto
  // pose: fitting them from 2 dots overfits (gate: a good 1.2 m pose went to 6.2 m when zoom was free).
  const free = pins.length >= 4 ? [0, 1, 2, 3, 4, 5, 6] : pins.length === 3 ? [0, 1, 4, 5] : [0, 4, 5];
  const fn = (w) => {
    const v = [0, 0, 0, 0, 0, 0, 0];
    free.forEach((i, k) => { v[i] = w[k]; });
    const p = P(v);
    let c = 0;
    for (const i of free) c += (v[i] / sc[i]) ** 2 * 0.05;
    for (const q of pins) {
      const m = camProj(p, W, H, q.gnd[0], q.gnd[1], 0);
      if (!m) { c += 1e6; continue; }
      c += ((m.u - q.img[0]) ** 2 + (m.v - q.img[1]) ** 2) / 4;   // 2 px ~ one unit
    }
    return c;
  };
  let r = nelderMead(fn, free.map(() => 0), free.map((i) => sc[i]), 300);
  r = nelderMead(fn, r.x, free.map((i) => sc[i] / 5), 300);
  const v = [0, 0, 0, 0, 0, 0, 0];
  free.forEach((i, k) => { v[i] = r.x[k]; });
  return P(v);
}

if (typeof module !== 'undefined') {
  const T = require('./twin.js');
  Object.assign(globalThis, { applyH: T.applyH, twInv: T.twInv });
  module.exports = { nelderMead, pinFit, camHi, camProj, carBox, laneField, linkTracks, autoCalibrate, acCost, AC };
}
