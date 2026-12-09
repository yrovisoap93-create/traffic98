// camcal2.js — camera-calibration re-think, Stages 0+1 (geometric, no ML).
// See local-work/proposals/camcal-rethink.md. Node-only, no DOM.
// Stage 0: structured per-frame signals — oriented paint segments (white/yellow
//          families), motion blobs with screen velocity vectors, lane families.
// Stage 1: vanishing-point pose search over (yaw mod 180, pitch, focal) with a
//          DIRECTED VP cost against map lane families, plus a HARD motion
//          constraint: observed car flow must agree with the screen flow a
//          vehicle on those map lanes would show under the candidate pose.
//          Kills symmetric-intersection wrong basins by construction.
'use strict';
const zlib = require('zlib');

function mulberry(a) { return function () { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; }; }

// --- PNG (data URL, 8-bit RGB/RGBA/gray) -> {w,h,rgb} ---
function pngDecode(dataUrl) {
  const b = Buffer.from(dataUrl.split(',')[1], 'base64');
  let off = 8, w = 0, h = 0, ct = 0, bd = 0; const idat = [];
  while (off + 8 <= b.length) {
    const len = b.readUInt32BE(off), type = b.toString('ascii', off + 4, off + 8);
    if (type === 'IHDR') { w = b.readUInt32BE(off + 8); h = b.readUInt32BE(off + 12); bd = b[off + 16]; ct = b[off + 17]; }
    else if (type === 'IDAT') idat.push(b.subarray(off + 8, off + 8 + len));
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  if (bd !== 8) throw new Error('png bitdepth ' + bd);
  const ch = ct === 6 ? 4 : ct === 2 ? 3 : ct === 0 ? 1 : 0;
  if (!ch) throw new Error('png colortype ' + ct);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * ch, out = Buffer.alloc(h * stride);
  let p = 0;
  for (let y = 0; y < h; y++) {
    const f = raw[p++]; const line = raw.subarray(p, p + stride); p += stride;
    const cur = out.subarray(y * stride, (y + 1) * stride), prev = y ? out.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? cur[x - ch] : 0, bb = prev ? prev[x] : 0, c = prev && x >= ch ? prev[x - ch] : 0;
      let v = line[x];
      if (f === 1) v += a; else if (f === 2) v += bb; else if (f === 3) v += (a + bb) >> 1;
      else if (f === 4) { const pa = Math.abs(bb - c), pb = Math.abs(a - c), pc = Math.abs(a + bb - 2 * c); v += pa <= pb && pa <= pc ? a : pb <= pc ? bb : c; }
      cur[x] = v & 255;
    }
  }
  const rgb = Buffer.alloc(w * h * 3);
  for (let i = 0; i < w * h; i++) { rgb[i * 3] = out[i * ch]; rgb[i * 3 + 1] = out[i * ch + (ch > 2 ? 1 : 0)]; rgb[i * 3 + 2] = out[i * ch + (ch > 2 ? 2 : 0)]; }
  return { w, h, rgb };
}

// --- Stage 0a: paint mask (white / yellow families) ---
function paintMask(img) {
  const { w, h, rgb } = img; const m = new Uint8Array(w * h); let n = 0;
  for (let i = 0; i < w * h; i++) {
    const r = rgb[i * 3], g = rgb[i * 3 + 1], b = rgb[i * 3 + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    const white = g > 140 && r > 120 && mx - mn < 45;
    const yellow = r > 130 && g > 100 && r - b > 45 && g - b > 25;
    if (white || yellow) { m[i] = white ? 1 : 2; n++; }
  }
  return { m, w, h, n };
}

// --- Stage 0b: oriented paint segments (RANSAC over mask pixels) ---
function ransacSegs(mask, iters = 90, maxSegs = 40, opts = {}) {
  const { m, w, h } = mask;
  const pts = [];
  for (let i = 0; i < m.length; i++) if (m[i]) pts.push([i % w, (i / w) | 0, m[i]]);
  const used = new Uint8Array(pts.length); const segs = []; const rng = mulberry(7);
  for (let it = 0; it < iters && segs.length < maxSegs; it++) {
    let A = null, B = null;
    for (let t = 0; t < 40 && !A; t++) {
      const i = (rng() * pts.length) | 0, j = (rng() * pts.length) | 0;
      if (used[i] || used[j]) continue;
      const dx = pts[i][0] - pts[j][0], dy = pts[i][1] - pts[j][1];
      if (dx * dx + dy * dy > 900) { A = pts[i]; B = pts[j]; }
    }
    if (!A) break;
    const dx = B[0] - A[0], dy = B[1] - A[1], L = Math.hypot(dx, dy) || 1e-9, ux = dx / L, uy = dy / L;
    const inl = [];
    for (let k = 0; k < pts.length; k++) {
      if (used[k] || pts[k][2] !== A[2]) continue;
      const px = pts[k][0] - A[0], py = pts[k][1] - A[1];
      const s = px * ux + py * uy, lat = Math.abs(-(ux * py - uy * px));
      if (lat < 2.2 && s > -8 && s < L + 8) inl.push(k);
    }
    const len = inl.reduce((a, k) => { const px = pts[k][0] - A[0], py = pts[k][1] - A[1]; const s = px * ux + py * uy; return Math.max(a, s); }, 0);
    if (inl.length >= 20 && len >= 35) {
      segs.push({ x1: A[0], y1: A[1], x2: A[0] + ux * len, y2: A[1] + uy * len, ang: Math.atan2(uy, ux), len, fam: A[2], n: inl.length });
      for (const k of inl) used[k] = 1;
    }
  }
  return (opts.raw || process.env.CAMCAL_NOFILTER) ? segs : thinLineFilter(mask, segs);
}

// Lane paint is a narrow bright ridge; water glare / sunlit concrete are thick blobs.
// A segment survives only if its perpendicular mask run-length stays thin along its length.
function thinLineFilter(mask, segs, maxRun = 6, perp = 8) {
  const { m, w, h } = mask;
  return segs.filter(sg => {
    const ux = Math.cos(sg.ang), uy = Math.sin(sg.ang);
    const runs = [];
    for (let t = 3; t < sg.len - 3; t += 4) {
      const x = sg.x1 + ux * t, y = sg.y1 + uy * t;
      let n = 1;
      for (const sgn of [1, -1]) for (let s = 1; s <= perp; s++) {
        const X = Math.round(x - uy * s * sgn), Y = Math.round(y + ux * s * sgn);
        if (X < 0 || Y < 0 || X >= w || Y >= h || !m[Y * w + X]) break;
        n++;
      }
      runs.push(n);
    }
    if (!runs.length) return false;
    runs.sort((a, b) => a - b);
    // reject only segments sitting on THICK blobs (water, sunlit concrete): a real
    // lane line is a 1-5px ridge everywhere along itself, a blob edge is thick where
    // it is on the blob. Off-mask / thin samples are fine and must not veto.
    const thick = runs.filter(r => r >= 7).length;
    return thick <= 0.15 * runs.length;
  });
}

// Lines that are parallel in 3D meet at one vanishing point in the image. Real lane
// markings (both decks, solid + dashed) form one such family; deck-surface and water
// segments do not. Group segments by VP-consistency and keep only supported families.
function parallelFamilies(segs, opts = {}) {
  const vpTol = opts.vpTol || 6, minSupport = opts.minSupport || 4, clustR = opts.clustR || 10;
  const W = opts.w || 320, H = opts.h || 240;
  const lines = segs.map(s => ({ p: [s.x1, s.y1], d: [Math.cos(s.ang), Math.sin(s.ang)] }));
  const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
  if (opts.vpHint) {
    // Motion-derived road VP: traffic runs parallel to the lane markings in 3D, so
    // track direction lines meet at the same VP while being immune to paint-mask
    // glare. A segment joins the lane family when its undirected direction points at
    // the VP and its line passes near it (loose: 1px paint lines have lever-arm error).
    const [vx, vy] = opts.vpHint;
    const angTol = opts.hintAngTol || 0.175, lineTol = opts.hintLineTol || 15;
    const norm = a => { a = ((a % Math.PI) + Math.PI) % Math.PI; return a > Math.PI / 2 ? a - Math.PI : a; };
    const members = [];
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i], L = lines[i];
      const mx = (s.x1 + s.x2) / 2, my = (s.y1 + s.y2) / 2;
      if (Math.abs(cross([vx - mx, vy - my], L.d)) > lineTol) continue;
      if (Math.abs(norm(Math.atan2(vy - my, vx - mx)) - norm(s.ang)) > angTol) continue;
      members.push(i);
    }
    if (members.length >= 3) {
      const len = members.reduce((a, i) => a + segs[i].len, 0);
      return { families: [{ vp: [vx, vy], members, len, from: 'motion' }], kept: members.map(i => segs[i]), dominant: true };
    }
    // weak hint support: fall through to vote clustering
  }
  const cands = [];
  for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) {
    const A = lines[i], B = lines[j];
    const den = cross(A.d, B.d);
    if (Math.abs(den) < 0.02) continue; // near-parallel: intersection too ill-conditioned
    const t = cross([B.p[0] - A.p[0], B.p[1] - A.p[1]], B.d) / den;
    if (t < -2000 || t > 2000) continue;
    const v = [A.p[0] + A.d[0] * t, A.p[1] + A.d[1] * t];
    if (v[0] < -W || v[0] > 2 * W || v[1] < -H || v[1] > 2 * H) continue;
    cands.push(v);
  }
  // greedy clustering of intersection votes
  const clusters = [];
  for (const v of cands) {
    let c = null;
    for (const k of clusters) if (Math.hypot(k.x - v[0], k.y - v[1]) < clustR) { c = k; break; }
    if (!c) { c = { x: v[0], y: v[1], votes: 0 }; clusters.push(c); }
    c.x = (c.x * c.votes + v[0]) / (c.votes + 1); c.y = (c.y * c.votes + v[1]) / (c.votes + 1); c.votes++;
  }
  const normA = a => { a = ((a % Math.PI) + Math.PI) % Math.PI; return a > Math.PI / 2 ? a - Math.PI : a; };
  const angTol = opts.clustAngTol || 0.2;
  const families = [];
  for (const c of clusters) {
    const members = [];
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i], mx = (s.x1 + s.x2) / 2, my = (s.y1 + s.y2) / 2;
      // Scale-free membership: the segment direction must POINT AT the cluster VP.
      // A pure line-distance test is lever-arm sensitive - a 5 px midpoint error at
      // 300 px range becomes a 60 px miss - which is why real lane families vanished
      // on low-contrast day frames while intersection strokes still clustered.
      if (Math.abs(normA(Math.atan2(c.y - my, c.x - mx)) - normA(s.ang)) > angTol) continue;
      members.push(i);
    }
    if (members.length >= minSupport) families.push({ vp: [c.x, c.y], members, len: members.reduce((a, i) => a + segs[i].len, 0) });
  }
  families.sort((a, b) => b.len - a.len);
  // Dominance gate: a real lane family spans the image depth and dwarfs stray-stroke
  // families; an intersection's crosswalk/stop-bar strokes produce many comparable
  // families and no dominant one. Without dominance the paint carries no lane
  // evidence, so return empty rather than overfitting every stroke into a family.
  let dominant = true;
  if (families.length > 2) {
    const lens = families.map(f => f.len).sort((a, b) => a - b);
    if (families[0].len < 3 * lens[lens.length >> 1]) dominant = false;
  }
  if (!dominant) return { families: [], kept: [], dominant: false };
  const keepIdx = new Set();
  for (const f of families) for (const i of f.members) keepIdx.add(i);
  return { families, kept: segs.filter((_, i) => keepIdx.has(i)), dominant: true };
}

// Road VP from traffic flow: vehicles drive parallel to the lanes in 3D, so the
// screen direction lines of linked motion tracks intersect at the road VP. Immune
// to paint-mask glare; requires a clear winner (>=4 votes and 2x the runner-up).
function motionVP(frames, dtMs) {
  const tracks = motionTracks(frames, dtMs);
  const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
  const lines = [];
  for (const t of tracks) {
    const p = t.pts, n = p.length;
    const dx = p[n - 1][0] - p[0][0], dy = p[n - 1][1] - p[0][1];
    const L = Math.hypot(dx, dy);
    if (L < 6) continue;
    lines.push({ p: [(p[0][0] + p[n - 1][0]) / 2, (p[0][1] + p[n - 1][1]) / 2], d: [dx / L, dy / L] });
  }
  const clusters = [];
  for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length; j++) {
    const A = lines[i], B = lines[j];
    const den = cross(A.d, B.d);
    if (Math.abs(den) < 0.05) continue;
    const t = cross([B.p[0] - A.p[0], B.p[1] - A.p[1]], B.d) / den;
    if (t < -1000 || t > 1000) continue;
    const v = [A.p[0] + A.d[0] * t, A.p[1] + A.d[1] * t];
    let c = null;
    for (const q of clusters) if (Math.hypot(q.x - v[0], q.y - v[1]) < 8) { c = q; break; }
    if (!c) { c = { x: v[0], y: v[1], votes: 0 }; clusters.push(c); }
    c.x = (c.x * c.votes + v[0]) / (c.votes + 1); c.y = (c.y * c.votes + v[1]) / (c.votes + 1); c.votes++;
  }
  clusters.sort((a, b) => b.votes - a.votes);
  const top = clusters[0], second = clusters[1];
  if (!top || top.votes < 4) return null;
  if (second && top.votes < 2 * second.votes) return null;
  return [top.x, top.y];
}

// --- Stage 0c: motion blobs + screen velocity vectors (median background) ---
function motionTracks(frames, dtMs) {
  const { w, h } = frames[0]; const nf = frames.length;
  const bg = new Uint8Array(w * h);
  const tmp = new Uint8Array(nf);
  for (let i = 0; i < w * h; i++) { for (let f = 0; f < nf; f++) tmp[f] = frames[f].rgb[i * 3]; tmp.sort(); bg[i] = tmp[nf >> 1]; }
  const cell = 2, gw = (w / cell) | 0, gh = (h / cell) | 0;
  const perFrame = [];
  for (let f = 0; f < nf; f++) {
    const dm = new Uint8Array(gw * gh);
    for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) {
      let hit = 0;
      for (let dy = 0; dy < cell && !hit; dy++) for (let dx = 0; dx < cell && !hit; dx++) {
        const px = i * cell + dx, py = j * cell + dy;
        if (Math.abs(frames[f].rgb[(py * w + px) * 3] - bg[py * w + px]) > 28) hit = 1;
      }
      dm[j * gw + i] = hit;
    }
    // connected components (4-conn BFS), size >= 3 cells
    const lab = new Int32Array(gw * gh).fill(-1); const blobs = [];
    for (let s = 0; s < gw * gh; s++) {
      if (!dm[s] || lab[s] >= 0) continue;
      const q = [s]; lab[s] = blobs.length; let cx = 0, cy = 0, n = 0;
      while (q.length) {
        const c = q.pop(); const ci = c % gw, cj = (c / gw) | 0; cx += ci; cy += cj; n++;
        for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const ni = ci + di, nj = cj + dj;
          if (ni < 0 || nj < 0 || ni >= gw || nj >= gh) continue;
          const nc = nj * gw + ni;
          if (dm[nc] && lab[nc] < 0) { lab[nc] = blobs.length; q.push(nc); }
        }
      }
      if (n >= 3) blobs.push({ x: (cx / n + 0.5) * cell, y: (cy / n + 0.5) * cell, n });
    }
    perFrame.push(blobs);
  }
  // link consecutive frames by nearest centroid. Gate scales with frame gap: a fixed
  // px budget per pair only allows that many px/s, so a 1 fps capture would reject
  // every real vehicle (crossing cars move 50-150 px/s). 100 px/s ceiling, 24 px floor.
  const gate = Math.max(24, 100 * (dtMs / 1000));
  // Global nearest assignment (sort all track-blob pairs by distance, greedily
  // accept) instead of per-track nearest: with several vehicles in frame, per-track
  // nearest swaps identities when two cars cross and both swapped tracks then die
  // at the length gate. Coasting: a track that misses one frame keeps its identity
  // and links on the next (detection dropouts on dark/silver cars at 1 fps are the
  // norm, and retiring on the first miss throws away the only good evidence).
  let prev = perFrame[0].map((b, i) => ({ id: i, pts: [[b.x, b.y, 0]], missed: 0 }));
  for (let f = 1; f < nf; f++) {
    const pairs = [];
    prev.forEach((t, ti) => {
      const last = t.pts[t.pts.length - 1];
      const gap = f - last[2];
      const g2 = gate * gate * gap * gap;   // allowance grows with the coast gap
      perFrame[f].forEach((b, bi) => {
        const dx = b.x - last[0], dy = b.y - last[1], d = dx * dx + dy * dy;
        if (d < g2) pairs.push({ ti, bi, d });
      });
    });
    pairs.sort((a, b) => a.d - b.d);
    const usedT = new Set(), usedB = new Set(), next = [];
    for (const p of pairs) {
      if (usedT.has(p.ti) || usedB.has(p.bi)) continue;
      usedT.add(p.ti); usedB.add(p.bi);
      const t = prev[p.ti];
      const bl = perFrame[f][p.bi];
      t.pts.push([bl.x, bl.y, f]); t.missed = 0;
      next.push(t);
    }
    for (let ti = 0; ti < prev.length; ti++) {
      if (usedT.has(ti)) continue;
      const t = prev[ti];
      if (t.missed >= 1) continue;          // two consecutive misses: retire
      t.missed++; next.push(t);             // coast: keep identity, add no point
    }
    prev = next;
  }
  const dt = dtMs / 1000;
  const out = [];
  for (const t of prev) {
    if (t.pts.length < 3) continue;
    const v = [];
    for (let i = 1; i < t.pts.length; i++) v.push([(t.pts[i][0] - t.pts[i - 1][0]) / dt, (t.pts[i][1] - t.pts[i - 1][1]) / dt]);
    const mv = v.reduce((a, p) => [a[0] + p[0], a[1] + p[1]], [0, 0]);
    const sp = Math.hypot(mv[0], mv[1]) / v.length;
    const mm = Math.hypot(mv[0], mv[1]) || 1e-9;
    if (sp > 6) out.push({ pts: t.pts, dir: [mv[0] / mm, mv[1] / mm], speed: sp });
  }
  return out;
}

// --- pose model (self-contained pinhole, matches the app's ground projection) ---
// pose = {yaw, pitch, f}; cam = {x, y, z}; world: X,Y ground metres, Z up.
function basis(pose, cam) {
  const cy = Math.cos(pose.yaw), sy = Math.sin(pose.yaw), cp = Math.cos(pose.pitch), sp = Math.sin(pose.pitch);
  const fw = [cy * cp, sy * cp, -sp];                       // forward, pitch down positive
  const rt = [sy, -cy, 0];                                  // right = fwd x up (normalised for roll=0)
  const up = [rt[1] * fw[2] - rt[2] * fw[1], rt[2] * fw[0] - rt[0] * fw[2], rt[0] * fw[1] - rt[1] * fw[0]];
  return { fw, rt, up };
}
function project(pose, cam, W, H, X, Y, Z) {
  const b = basis(pose, cam);
  const dx = X - cam.x, dy = Y - cam.y, dz = Z - cam.z;
  const a = dx * b.rt[0] + dy * b.rt[1] + dz * b.rt[2];
  const bb = dx * b.up[0] + dy * b.up[1] + dz * b.up[2];
  const c = dx * b.fw[0] + dy * b.fw[1] + dz * b.fw[2];
  if (c <= 0.05) return null;
  return [W / 2 + pose.f * a / c, H / 2 - pose.f * bb / c];
}
function unprojectGround(pose, cam, W, H, u, v) {
  const b = basis(pose, cam);
  const a = (u - W / 2) / pose.f, bb = -(v - H / 2) / pose.f, c = 1;
  const d = [a * b.rt[0] + bb * b.up[0] + c * b.fw[0], a * b.rt[1] + bb * b.up[1] + c * b.fw[1], a * b.rt[2] + bb * b.up[2] + c * b.fw[2]];
  if (Math.abs(d[2]) < 1e-6) return null;
  const t = -cam.z / d[2];
  if (t <= 0) return null;
  return [cam.x + t * d[0], cam.y + t * d[1]];
}
function vpOf(pose, cam, W, H, ang) {  // vanishing point of ground direction `ang` (mod pi)
  const dx = Math.cos(ang), dy = Math.sin(ang);
  const p = project(pose, cam, W, H, cam.x + dx * 1e5, cam.y + dy * 1e5, 0);
  return p || [NaN, NaN];
}

// --- map lane families from the road graph ---
function laneFamilies(net, minLen = 25) {
  const bins = new Array(12).fill(0); const vec = new Array(12).fill(0);
  for (const e of net.list) {
    for (let i = 0; i + 1 < e.pts.length; i++) {
      const dx = e.pts[i + 1][0] - e.pts[i][0], dy = e.pts[i + 1][1] - e.pts[i][1];
      const L = Math.hypot(dx, dy); if (L < minLen) continue;
      let th = Math.atan2(dy, dx) % Math.PI; if (th < 0) th += Math.PI;
      const k = Math.round((th / Math.PI) * 12) % 12;
      bins[k] += L; vec[k] += th * L;
    }
  }
  const fams = [];
  for (let k = 0; k < 12; k++) if (bins[k] > 60) {
    let a = vec[k] / bins[k] % Math.PI; if (a < 0) a += Math.PI;
    fams.push({ ang: a, w: bins[k] });
  }
  return fams.sort((a, b) => b.w - a.w).slice(0, 6);
}

// --- Stage 0d: vanishing-point clusters from detected segments ---
function vpClusters(segs, W, H) {
  const cand = [];
  for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) {
    let da = Math.abs(segs[i].ang - segs[j].ang) % Math.PI; if (da > Math.PI / 2) da = Math.PI - da;
    if (da > 0.26) continue;                                  // near-parallel in 3D
    const x1 = segs[i].x1, y1 = segs[i].y1, x2 = segs[i].x2, y2 = segs[i].y2;
    const x3 = segs[j].x1, y3 = segs[j].y1, x4 = segs[j].x2, y4 = segs[j].y2;
    const d = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
    if (Math.abs(d) < 1e-6) continue;
    const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / d;
    const vx = x1 + t * (x2 - x1), vy = y1 + t * (y2 - y1);
    if (!isFinite(vx) || !isFinite(vy)) continue;
    if (vx < -2 * W || vx > 3 * W || vy < -2 * H || vy > 3 * H) continue;
    cand.push([vx, vy, Math.min(segs[i].len, segs[j].len) / 40]);
  }
  const out = [];
  for (const c of cand) {
    let hit = null;
    for (const o of out) if (Math.hypot(o.x - c[0], o.y - c[1]) < 30) { hit = o; break; }
    if (hit) { hit.x = (hit.x * hit.n + c[0]) / (hit.n + 1); hit.y = (hit.y * hit.n + c[1]) / (hit.n + 1); hit.n++; }
    else out.push({ x: c[0], y: c[1], n: 1, w: c[2] });
  }
  return out.filter(o => o.n >= 1).map(o => ({ ...o, w: o.n }));
}

// --- Stage 1 costs ---
function vpCost(pose, cam, W, H, fams, vps) {
  let cost = 0, matched = 0;
  for (const vp of vps) {
    let best = 1e9;
    for (const f of fams) { const pv = vpOf(pose, cam, W, H, f.ang); const d = Math.hypot(pv[0] - vp.x, pv[1] - vp.y); if (d < best) best = d; }
    cost += vp.w * Math.min(best, 80);
    if (best < 25) matched += vp.w;
  }
  for (const f of fams) {
    let near = false;
    for (const vp of vps) { const pv = vpOf(pose, cam, W, H, f.ang); if (Math.hypot(pv[0] - vp.x, pv[1] - vp.y) < 40) { near = true; break; } }
    if (!near) cost += 30 * Math.min(f.w / 100, 2);
  }
  return { cost, matched };
}
// Distance from a ground point to the nearest map edge (point-to-polyline).
function distToNet(net, x, y) {
  let best = 1e9;
  for (const e of net.list) {
    const pts = e.pts;
    for (let i = 0; i + 1 < pts.length; i++) {
      const ax = pts[i][0], ay = pts[i][1], dx = pts[i + 1][0] - ax, dy = pts[i + 1][1] - ay;
      const L2 = dx * dx + dy * dy || 1e-9;
      let t = ((x - ax) * dx + (y - ay) * dy) / L2; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const d = Math.hypot(x - ax - dx * t, y - ay - dy * t);
      if (d < best) best = d;
    }
  }
  return best;
}
// Nearest map edge, with the edge itself: the width prior needs to know WHICH
// roadbed the evidence landed on, not just how far away the nearest one is.
function nearestEdge(net, x, y) {
  let best = 1e9, be = null;
  for (const e of net.list) {
    const pts = e.pts;
    for (let i = 0; i + 1 < pts.length; i++) {
      const ax = pts[i][0], ay = pts[i][1], dx = pts[i + 1][0] - ax, dy = pts[i + 1][1] - ay;
      const L2 = dx * dx + dy * dy || 1e-9;
      let t = ((x - ax) * dx + (y - ay) * dy) / L2; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const d = Math.hypot(x - ax - dx * t, y - ay - dy * t);
      if (d < best) { best = d; be = e; }
    }
  }
  return { d: best, e: be };
}
// --- map lane-width prior ---
// OSM lane counts say how WIDE the roadbed the evidence must sit on is. Paint and car
// tracks live ON a roadbed, so an unprojected evidence point further than half-width +
// margin from the nearest edge's centerline belongs to some OTHER roadbed (parallel
// service road, opposite deck, adjacent street). Plain distance-to-net can't see that:
// a 12 m offset still "lands on" a map edge and passes the median gate.
// Total lanes: the `lanes` tag (total or per-direction, inconsistent across feeds) or
// nl per direction doubled; untagged edges fall back to a 2-lane guess.
const LANE_W = 3.65;
function edgeHalfWidth(e) {
  const lanes = Math.max(e.lanes || 0, (e.nl || 1) * 2);
  return Math.min(Math.max(lanes * LANE_W / 2, LANE_W / 2), 30);
}
// Evidence-on-map cost. VP-direction and motion-flow costs are symmetric across
// road families: a 90-degree-off yaw can "match" the image VP via a different
// map family (e.g. north-south streets beside an east-west deck). The decisive
// term is WHERE the evidence is: paint midpoints and car track starts unproject
// to ground positions that must lie ON the map edges being matched - on the RIGHT
// roadbed, sized by the lane-width prior (residual medRes), not merely within
// 15 m of any edge (med). Median over paint+tracks is robust to a few
// glare blobs / stray blobs.
function mapCost(pose, cam, net, segs, tracks, W, H, tol = 15) {
  const ds = [], rs = [];
  const push = (x, y) => {
    const g = unprojectGround(pose, cam, W, H, x, y); if (!g) return;
    const ne = nearestEdge(net, g[0], g[1]); if (!ne.e) return;
    ds.push(ne.d);
    rs.push(Math.max(0, ne.d - (edgeHalfWidth(ne.e) + 3)));
  };
  for (const s of segs || []) push((s.x1 + s.x2) / 2, (s.y1 + s.y2) / 2);
  for (const t of tracks || []) push(t.pts[0][0], t.pts[0][1]);
  if (ds.length < 4) return { cost: 300, med: 1e9, medRes: 1e9 };
  ds.sort((a, b) => a - b); rs.sort((a, b) => a - b);
  const med = ds[ds.length >> 1], medRes = rs[rs.length >> 1];
  // position gate as before, plus the width prior as a soft cost: evidence off the
  // roadbed it landed on means the pose put the camera somewhere else entirely.
  const cost = (med <= tol ? 0 : (med - tol) * 8) + (medRes > 1 ? (medRes - 1) * 4 : 0);
  return { cost, med, medRes };
}
function motionScore(pose, cam, W, H, fams, tracks) {
  if (!tracks.length) return 0;
  const cos = [];
  for (const t of tracks) {
    const g = unprojectGround(pose, cam, W, H, t.pts[0][0], t.pts[0][1]);
    if (!g) continue;
    const p0 = project(pose, cam, W, H, g[0], g[1], 0);
    if (!p0) continue;
    let best = -2;
    for (const f of fams) for (const s of [1, -1]) {
      const p1 = project(pose, cam, W, H, g[0] + Math.cos(f.ang) * s * 3, g[1] + Math.sin(f.ang) * s * 3, 0);
      if (!p1) continue;
      const vx = p1[0] - p0[0], vy = p1[1] - p0[1], m = Math.hypot(vx, vy) || 1e-9;
      const c = (vx / m) * t.dir[0] + (vy / m) * t.dir[1];
      if (c > best) best = c;
    }
    if (best > -1.5) cos.push(best);
  }
  if (!cos.length) return 0;
  cos.sort((a, b) => a - b);
  return cos[cos.length >> 1];
}

// --- Stage 1 search: coarse grid, directed VP cost, motion hard gate, top-K basins ---
function searchPoses(o) {
  const { net, cam, W, H, segs, tracks } = o;
  const fams = o.fams || laneFamilies(net);
  const vps = vpClusters(segs, W, H);
  const f0 = W / (2 * Math.tan((o.hfov || 62) * Math.PI / 360));
  const res = [];
  for (let yi = 0; yi < 60; yi++) for (let pi = 0; pi < 10; pi++) for (const fk of [0.85, 0.95, 1.05, 1.15]) {
    const pose = { yaw: yi * Math.PI / 60, pitch: (2 + pi * 2) * Math.PI / 180, f: f0 * fk };
    const { cost, matched } = vpCost(pose, cam, W, H, fams, vps);
    const map = mapCost(pose, cam, net, segs, tracks, W, H);
    res.push({ pose, cost: cost + map.cost, matched, mapMed: map.med, mapRes: map.medRes });
  }
  res.sort((a, b) => a.cost - b.cost);
  // basin clustering on (yaw 8 deg, pitch 4 deg)
  const basins = [];
  for (const r of res) {
    const yk = Math.floor((r.pose.yaw * 180 / Math.PI) / 8), pk = Math.floor(r.pose.pitch * 180 / Math.PI / 4);
    let hit = null;
    for (const b of basins) if (b.yk === yk && b.pk === pk) { hit = b; break; }
    if (!hit) { hit = { yk, pk, best: r, n: 1 }; basins.push(hit); } else { hit.n++; if (r.cost < hit.best.cost) hit.best = r; }
    if (basins.length > 400) break;
  }
  basins.sort((a, b) => a.best.cost - b.best.cost);
  const out = [];
  for (const b of basins.slice(0, 8)) {
    const pose = b.best.pose;
    const mc = motionScore(pose, cam, W, H, fams, tracks);
    out.push({ ...b.best, yawDeg: pose.yaw * 180 / Math.PI, pitchDeg: pose.pitch * 180 / Math.PI, motion: mc, pass: mc > 0.45 && b.best.mapMed <= 15 });
  }
  return { fams, vps, basins: out };
}

// --- burst segmentation: PTZ cams pan mid-burst, which poisons both the median
// background (motionTracks) and the best-paint-frame pick. Mean abs luma diff
// between consecutive frames separates "camera moved" (pan: scene churns) from
// "cars moved" (few % of px differ). Longest run of static pairs = one view.
function frameDiff(a, b) {
  let s = 0, n = 0;
  for (let i = 0; i < a.rgb.length; i += 4 * 3) { s += Math.abs(a.rgb[i] - b.rgb[i]); n++; }
  return s / n;
}
function staticSegment(frames, thresh = 4) {
  const d = [];
  for (let i = 0; i + 1 < frames.length; i++) d.push(frameDiff(frames[i], frames[i + 1]));
  let bestS = 0, bestE = 0, s = 0;
  for (let i = 0; i < d.length; i++) {
    if (d[i] < thresh) { if (i - s > bestE - bestS) { bestS = s; bestE = i; } }
    else s = i + 1;
  }
  return { start: bestS, end: bestE + 1, diffs: d };   // inclusive frame range
}

// ---- v2 stage 1: directed per-evidence cost ----------------------------------
// v1 matched paint VP CLUSTERS to map lane families behind a dominance gate; at
// intersections / water glare the clusters collapse and every basin ties (the
// Fairfax + bridge benches). v2 ties EACH oriented evidence (paint segment, car
// track) to the map road it lies ON: unproject its midpoint, find the nearest map
// edge, require (a) the evidence's image direction matches that edge's PROJECTED
// direction at the same ground spot (kills 90-deg / symmetric-cross errors by
// construction) and (b) it sits on that roadbed (residual beyond lane half-width,
// which is what separates parallel decks / service roads). Per-evidence error,
// taken as a MEDIAN so a few glare blobs can't drag the fit. No VP clustering,
// no dominance gate, no family bookkeeping.
const nrm = a => { a = ((a % Math.PI) + Math.PI) % Math.PI; return a > Math.PI / 2 ? a - Math.PI : a; };
const undirDeg = (a, b) => Math.abs(nrm(a - b)) * 180 / Math.PI;

// nearest map edge point + unit tangent (net.list local meters)
function nearestEdgeInfo(net, x, y) {
  let best = null;
  for (const e of net.list) {
    const pts = e.pts;
    for (let i = 0; i + 1 < pts.length; i++) {
      const ax = pts[i][0], ay = pts[i][1], dx = pts[i + 1][0] - ax, dy = pts[i + 1][1] - ay;
      const L2 = dx * dx + dy * dy || 1e-9;
      let t = ((x - ax) * dx + (y - ay) * dy) / L2; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const d = Math.hypot(x - ax - dx * t, y - ay - dy * t);
      if (!best || d < best.d) { const L = Math.sqrt(L2); best = { d, e, tx: dx / L, ty: dy / L }; }
    }
  }
  return best || { d: 1e9, e: null, tx: 0, ty: 0 };
}

function directedCost(pose, cam, net, segs, tracks, W, H) {
  const ev = [];
  const add = (mx, my, imgAng, w) => {
    const g = unprojectGround(pose, cam, W, H, mx, my); if (!g) return;
    const ei = nearestEdgeInfo(net, g[0], g[1]); if (!ei.e) return;
    const pa = project(pose, cam, W, H, g[0], g[1], 0);
    const pb = project(pose, cam, W, H, g[0] + ei.tx * 2, g[1] + ei.ty * 2, 0);
    if (!pa || !pb) return;
    const mapAng = Math.atan2(pb[1] - pa[1], pb[0] - pa[0]);
    const a = undirDeg(imgAng, mapAng);
    const p = Math.max(0, ei.d - edgeHalfWidth(ei.e) - 4);
    ev.push({ a, p, e: a + 8 * p, w: w || 1 });
  };
  for (const s of segs) add((s.x1 + s.x2) / 2, (s.y1 + s.y2) / 2, s.ang, s.len);
  for (const t of tracks) { const p0 = t.pts[0], p1 = t.pts[t.pts.length - 1]; add(p0[0], p0[1], Math.atan2(p1[1] - p0[1], p1[0] - p0[0]), t.pathLen || 40); }
  if (ev.length < 4) return { cost: 300, angMed: 90, posMed: 99, inl: 0, n: ev.length };
  // Median over ALL evidence prefers degenerate poses: at an intersection centre
  // every direction lands on an edge, so garbage evidence "aligns" there too.
  // Real paint is LONG and consistent: score = length-weighted inlier mass under
  // the alignment threshold, with the all-evidence median as a tie-breaker only.
  const T = 22;
  let inl = 0; const inlA = [];
  for (const x of ev) if (x.e < T) { inl += x.w; inlA.push(x.a); }
  const es = ev.map(x => x.e).sort((x, y) => x - y);
  const med = es[es.length >> 1];
  const as = ev.map(x => x.a).sort((x, y) => x - y), ps = ev.map(x => x.p).sort((x, y) => x - y);
  return { cost: -inl / 10 + 0.01 * med, angMed: inlA.length ? inlA.sort((x, y) => x - y)[inlA.length >> 1] : as[as.length >> 1], posMed: ps[ps.length >> 1], inl, n: ev.length };
}

// design-goal metric: fraction of paint pixels (lower image half) whose unprojected
// ground point lands on a map roadbed (within lane half-width + margin)
function paintAlignGround(pose, cam, net, m, W, H) {
  let hit = 0, tot = 0;
  for (let y = (H * 0.5) | 0; y < H; y += 2) for (let x = 0; x < W; x += 2) {
    const v = m[y * W + x]; if (v !== 1 && v !== 2) continue; tot++;
    const g = unprojectGround(pose, cam, W, H, x, y); if (!g) continue;
    const ne = nearestEdge(net, g[0], g[1]);
    if (ne.e && ne.d <= edgeHalfWidth(ne.e) + 5) hit++;
  }
  return tot ? hit / tot : 0;
}

function searchPoses2({ net, cam, W, H, segs, tracks }) {
  const fams = laneFamilies(net);
  const f0 = 1.2 * H;
  const poses = [];
  for (let yaw = 0; yaw < 180; yaw += 3) for (let pitch = 2; pitch <= 20; pitch += 2) for (const fs of [0.85, 0.95, 1.05, 1.15]) {
    const pose = { x: cam.x, y: cam.y, z: cam.z, yaw: yaw * Math.PI / 180, pitch: pitch * Math.PI / 180, f: f0 * fs };
    poses.push({ pose, ...directedCost(pose, cam, net, segs, tracks, W, H) });
  }
  poses.sort((a, b) => a.cost - b.cost);
  const keep = [];
  for (const p of poses) { if (keep.length >= 6) break; if (keep.every(k => Math.abs(nrm(k.pose.yaw - p.pose.yaw)) > 0.15 || Math.abs(k.pose.pitch - p.pose.pitch) > 0.08)) keep.push(p); }
  const out = [];
  for (const b of keep) {   // local refine: yaw / pitch / focal / height
    let best = b;
    for (let pass = 0; pass < 2; pass++)
      for (const dy of [-3, 0, 3]) for (const dp of [-1.5, 0, 1.5]) for (const fs of [-0.06, 0, 0.06]) for (const dz of [-2, 0, 2]) {
        if (!dy && !dp && !fs && !dz) continue;
        const pose = { ...best.pose, yaw: best.pose.yaw + dy * Math.PI / 180, pitch: best.pose.pitch + dp * Math.PI / 180, f: best.pose.f * (1 + fs), z: best.pose.z + dz };
        if (pose.pitch < 0.5 || pose.pitch > 1.2 || pose.z < 3) continue;
        const c = directedCost(pose, cam, net, segs, tracks, W, H);
        if (c.cost < best.cost) best = { pose, ...c };
      }
    out.push(best);
  }
  out.sort((a, b) => a.cost - b.cost);
  const basins = out.map(b => ({
    ...b, yawDeg: ((b.pose.yaw * 180 / Math.PI) % 360 + 360) % 360, pitchDeg: b.pose.pitch * 180 / Math.PI,
    motion: motionScore(b.pose, cam, W, H, fams, tracks), matched: 0, mapMed: -1, mapRes: -1,
  }));
  for (const b of basins) b.pass = b.motion >= 0.5;
  return { fams, vps: [], basins };
}

module.exports = { pngDecode, paintMask, ransacSegs, thinLineFilter, parallelFamilies, motionVP, motionTracks, laneFamilies, vpClusters, vpCost, motionScore, mapCost, distToNet, nearestEdge, edgeHalfWidth, searchPoses, project, unprojectGround, vpOf, basis,
  directedCost, nearestEdgeInfo, paintAlignGround, searchPoses2, staticSegment, frameDiff };