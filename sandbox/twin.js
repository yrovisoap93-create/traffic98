// Traffic98 camera twin: a traffic camera's video projected onto the ground, its cars tracked, and those cars
// put into the sim. Inside the camera's view the real cars ARE the sim cars; when one leaves the view it becomes a
// normal sim car with the same speed and direction.
//
// Pieces (all pure, testable in node):
//   fitHomography(pairs)  image pixels <-> ground meters, from 4+ clicked point pairs (camera calibration)
//   createTracker()       detections (ground points) -> tracks with velocity (alpha-beta filter, greedy matching)
//   snapToRoad()          ground point + heading -> directed sim edge + distance along it
//   createTwin()/twinSync() keeps sim cars in step with tracks: create / move / release / absorb
// Nothing here touches pixels: the browser runs the detector and calls tracker.update with ground points.
// Classic script (works from file://) that also exports for node tests.

// ---------- homography ----------
// solve A x = b (n x n) by Gaussian elimination with partial pivoting
function twSolve(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
}
// normalize points (centroid 0, mean distance sqrt2) so the least-squares fit is well conditioned
function twNorm(P) {
  const n = P.length, cx = P.reduce((s, p) => s + p[0], 0) / n, cy = P.reduce((s, p) => s + p[1], 0) / n;
  const d = P.reduce((s, p) => s + Math.hypot(p[0] - cx, p[1] - cy), 0) / n || 1, k = Math.SQRT2 / d;
  return { T: [k, 0, -k * cx, 0, k, -k * cy, 0, 0, 1], P: P.map((p) => [(p[0] - cx) * k, (p[1] - cy) * k]) };
}
const twMul = (A, B) => [0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => A[3 * r] * B[c] + A[3 * r + 1] * B[3 + c] + A[3 * r + 2] * B[6 + c]));
function twInv(m) {
  const [a, b, c, d, e, f, g, h, i] = m, A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g, det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-15) return null;
  return [A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d].map((v) => v / det);
}
function applyH(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8];
  return { x: (H[0] * x + H[1] * y + H[2]) / w, y: (H[3] * x + H[4] * y + H[5]) / w, w };
}
// pairs: [{ img: [u, v] pixels, gnd: [x, y] meters }], 4 or more, no 3 in a line.
// returns { H: image->ground, Hi: ground->image, err: per-pair ground error in meters, rms } or null
function fitHomography(pairs) {
  if (pairs.length < 4) return null;
  const a = twNorm(pairs.map((p) => p.img)), b = twNorm(pairs.map((p) => p.gnd));
  const AtA = Array.from({ length: 8 }, () => new Array(8).fill(0)), Atb = new Array(8).fill(0);
  const add = (row, rhs) => { for (let i = 0; i < 8; i++) { Atb[i] += row[i] * rhs; for (let j = 0; j < 8; j++) AtA[i][j] += row[i] * row[j]; } };
  for (let k = 0; k < pairs.length; k++) {
    const [u, v] = a.P[k], [x, y] = b.P[k];
    add([u, v, 1, 0, 0, 0, -u * x, -v * x], x);
    add([0, 0, 0, u, v, 1, -u * y, -v * y], y);
  }
  const h = twSolve(AtA, Atb);
  if (!h) return null;
  const Tbi = twInv(b.T), H = twMul(twMul(Tbi, [...h, 1]), a.T), Hi = twInv(H);
  if (!Hi) return null;
  const err = pairs.map((p) => { const g = applyH(H, p.img[0], p.img[1]); return Math.hypot(g.x - p.gnd[0], g.y - p.gnd[1]); });
  return { H, Hi, err, rms: Math.sqrt(err.reduce((s, e) => s + e * e, 0) / err.length) };
}

// ---------- tracker ----------
// alpha-beta filter per track, greedy nearest matching inside a gate. Times in seconds.
function createTracker(o = {}) {
  return { tracks: [], nextId: 1, gate: o.gate || 6, alpha: o.alpha || 0.5, beta: o.beta || 0.25, confirm: o.confirm || 3,
    maxAge: o.maxAge || 1.5, vmax: o.vmax || 45, ended: [] };
}
function trackAt(tr, t) { const dt = t - tr.t; return { x: tr.x + tr.vx * dt, y: tr.y + tr.vy * dt }; }
// dets: [{ x, y }] ground meters seen at time t. Ended tracks are appended to T.ended (caller drains it).
function trackerUpdate(T, dets, t) {
  const pairs = [];
  T.tracks.forEach((tr, i) => {
    const p = trackAt(tr, t), g = T.gate + Math.hypot(tr.vx, tr.vy) * 0.3;
    dets.forEach((d, j) => { const dist = Math.hypot(d.x - p.x, d.y - p.y); if (dist < g) pairs.push([dist, i, j]); });
  });
  pairs.sort((a, b) => a[0] - b[0]);
  const usedT = new Set(), usedD = new Set();
  for (const [, i, j] of pairs) {
    if (usedT.has(i) || usedD.has(j)) continue;
    usedT.add(i); usedD.add(j);
    const tr = T.tracks[i], dt = Math.max(t - tr.t, 1e-3), p = trackAt(tr, t), rx = dets[j].x - p.x, ry = dets[j].y - p.y;
    tr.x = p.x + T.alpha * rx; tr.y = p.y + T.alpha * ry;
    tr.vx += (T.beta * rx) / dt; tr.vy += (T.beta * ry) / dt;
    const sp = Math.hypot(tr.vx, tr.vy);
    if (sp > T.vmax) { tr.vx *= T.vmax / sp; tr.vy *= T.vmax / sp; }
    if (sp > 1.5) tr.head = Math.atan2(tr.vy, tr.vx);   // remember which way it was going, even after it stops
    tr.t = t; tr.seen = t; tr.hits++;
  }
  dets.forEach((d, j) => { if (!usedD.has(j)) T.tracks.push({ id: T.nextId++, x: d.x, y: d.y, vx: 0, vy: 0, t, seen: t, born: t, hits: 1, head: null }); });
  T.tracks = T.tracks.filter((tr) => {
    if (t - tr.seen <= T.maxAge) return true;
    if (tr.hits >= T.confirm) T.ended.push(tr);
    return false;
  });
}
const trackOk = (T, tr) => tr.hits >= T.confirm;

// ---------- road snapping ----------
// nearest directed edge within maxD. With a heading, the edge must point within 60 deg of it; without one,
// pick the direction whose right-hand side the point is on (drive on the right; flip `right` for left-hand countries).
function snapToRoad(net, x, y, head, maxD = 12, right = !net.lht) {
  let best = null;
  for (const e of net.list) {
    for (let i = 0; i + 1 < e.pts.length; i++) {
      const [ax, ay] = e.pts[i], [bx, by] = e.pts[i + 1], dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy || 1;
      const f = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L2));
      const d = Math.hypot(x - ax - f * dx, y - ay - f * dy);
      if (d > maxD) continue;
      const th = Math.atan2(dy, dx);
      let pen = 0;
      if (head !== null && head !== undefined) {
        const diff = Math.abs(((head - th + 3 * Math.PI) % (2 * Math.PI)) - Math.PI);
        if (diff > Math.PI / 3) continue;
        pen = diff * 2;
      } else {
        const side = dx * (y - ay) - dy * (x - ax);   // > 0: point is left of travel direction
        if ((side > 0) === right && Math.abs(side) / Math.sqrt(L2) > 0.5) pen = 6;
      }
      const sc = d + pen;
      // lat = signed offset right of the drawn line (picks the lane the camera sees the car in)
      if (!best || sc < best.sc) best = { sc, edge: e.id, s: e.cum[i] + f * Math.sqrt(L2), dist: d, th, lat: -(dx * (y - ay) - dy * (x - ax)) / Math.sqrt(L2) };
    }
  }
  return best;
}

// ---------- twin ----------
// view = { Hi, W, H, cut } : ground->image homography, image size and top cut row (rows above are not trusted)
function inView(view, x, y, margin = 0) {
  const p = applyH(view.Hi, x, y);
  return p.w > 0 && p.x >= margin && p.x <= view.W - margin && p.y >= view.cut + margin && p.y <= view.H - margin;
}
function createTwin(S, view, o = {}) {
  return { S, view, tracker: createTracker(o), cars: {}, rng: nRng(4242), stats: { made: 0, released: 0, dropped: 0, absorbed: 0 },
    right: o.right !== false };
}
// call once per sim step (after the tracker got its latest detections). t = tracker clock in seconds.
function twinSync(W, t) {
  const S = W.S, net = S.net, T = W.tracker, view = W.view;
  let dirty = false;
  const drop = (c) => { S.cars = S.cars.filter((k) => k !== c); dirty = true; };
  // 1. tracks that ended (no detection for a while): released if they were leaving the view, else dropped
  for (const tr of T.ended.splice(0)) {
    const c = W.cars[tr.id];
    if (!c) continue;
    delete W.cars[tr.id];
    const p = trackAt(tr, tr.seen), ahead = { x: p.x + tr.vx * 1.5, y: p.y + tr.vy * 1.5 };
    // last seen near the frame edge = it left (a queue can crawl out at any speed); deep inside the view = false track
    const leaving = !inView(view, p.x, p.y, 40) || (Math.hypot(tr.vx, tr.vy) > 1.5 && !inView(view, ahead.x, ahead.y));
    if (leaving && S.cars.includes(c)) { release(W, c); dirty = true; } else if (S.cars.includes(c)) { drop(c); W.stats.dropped++; }
  }
  // 2. live tracks: create or move their sim car; a track outside the view releases its car
  for (const tr of T.tracks) {
    if (!trackOk(T, tr)) continue;
    const p = trackAt(tr, t);
    let c = W.cars[tr.id];
    if (tr.gone) continue;   // handed off once: never re-created (a car parked on the frame edge would flicker)
    if (c && !S.cars.includes(c)) { delete W.cars[tr.id]; c = null; }   // its car finished its trip
    // hysteresis: created only well inside the frame, handed off only once it is past the frame edge
    if (!c && !inView(view, p.x, p.y, 10)) continue;
    if (!inView(view, p.x, p.y, -10)) { if (c) { tr.gone = true; release(W, c); delete W.cars[tr.id]; } continue; }
    const sn = snapToRoad(net, p.x, p.y, tr.head, 12, W.right);
    if (!sn) continue;
    const v = Math.max(0, tr.vx * Math.cos(sn.th) + tr.vy * Math.sin(sn.th));
    const sFront = Math.min(sn.s + S.p.len / 2, net.edges[sn.edge].len);
    if (!c) {
      const route = osmRoute(net, sn.edge, W.rng) || [sn.edge];
      c = addCar(S, route, 0, sFront, v, false);
      c.ext = true; c.track = tr.id; c.hv.fill(v); c.lane = laneAt(net, sn.edge, sn.lat);
      W.cars[tr.id] = c; W.stats.made++; dirty = true;
    } else {
      const k = c.route.indexOf(sn.edge, c.ri);
      if (k >= 0) c.ri = k;
      else { c.route = osmRoute(net, sn.edge, W.rng) || [sn.edge]; c.ri = 0; }
      c.s = sFront; c.v = v; c.lane = laneAt(net, sn.edge, sn.lat); dirty = true;
    }
  }
  // 3. simulated cars driving into the camera's view are absorbed: the camera now says what is there
  for (const c of [...S.cars]) {
    if (c.ext || (c.freedAt !== undefined && S.t - c.freedAt < 5)) continue;
    const pt = edgePoint(net.edges[c.route[c.ri]], Math.max(0, c.s - c.len / 2));
    if (inView(view, pt.x, pt.y, 25)) { drop(c); W.stats.absorbed++; }
  }
  if (dirty) sortEdges(S);
}
function release(W, c) {
  const S = W.S;
  c.ext = false; c.track = undefined; c.freedAt = S.t;
  // the sim's own queue just outside the view may not match the camera exactly: slot in behind the car ahead
  sortEdges(S);
  const LD = netLeaderOf(S, c);
  if (LD && LD.gap < 0.5) {
    if (c.idx > 0 && LD.L.s - LD.L.len - 0.5 > 0) { c.s = LD.L.s - LD.L.len - 0.5; c.v = Math.min(c.v, LD.L.v); }
    else c.v = Math.min(c.v, LD.L.v);
    sortEdges(S);
  }
  const back = S.on[laneKey(c.route[c.ri], c.lane)][c.idx + 1];
  if (back && c.s - c.len - back.s < 0.3 && !back.ext) {   // no room: the camera car wins, the sim car behind goes
    S.cars = S.cars.filter((k) => k !== back); sortEdges(S); W.stats.absorbed++;
  }
  c.hv.fill(c.v); c.ho.fill(c.odo);   // the driver model starts from "I've been doing this speed"
  W.stats.released++;
}
// end the twin: every tracked car becomes a normal sim car where it is
function twinStop(W) { for (const id in W.cars) if (W.S.cars.includes(W.cars[id])) release(W, W.cars[id]); W.cars = {}; }

if (typeof module !== 'undefined') {
  const N = require('./net.js'), O = require('./osm.js');
  Object.assign(globalThis, { nRng: N.nRng, addCar: N.addCar, sortEdges: N.sortEdges, netLeaderOf: N.netLeaderOf, edgePoint: N.edgePoint, osmRoute: O.osmRoute, laneKey: N.laneKey, laneAt: N.laneAt });
  module.exports = { fitHomography, applyH, twInv, createTracker, trackerUpdate, trackAt, snapToRoad, inView, createTwin, twinSync, twinStop };
}
