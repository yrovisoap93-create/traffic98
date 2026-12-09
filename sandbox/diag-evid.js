// per-evidence e distribution: true-ish pose vs degenerate pose
const fs = require('fs'), crypto = require('crypto');
const C2 = require('../sandbox/camcal2.js'), N = require('../sandbox/net.js'), O = require('../sandbox/osm.js');
const bench = JSON.parse(fs.readFileSync(__dirname + '/../sandbox/data/bench-fairfax-day.json', 'utf8'));
const W = bench.w, H = bench.h;
const frames = bench.frames.map(C2.pngDecode);
const segm = C2.staticSegment(frames);
const sf = frames.slice(segm.start, segm.end + 1);
const cf = __dirname + '/../sandbox/data/osmcache/' + crypto.createHash('sha1').update(O.osmQuery(bench.bbox)).digest('hex').slice(0, 16) + '.json';
const net = N.buildNet(O.osmToBase(JSON.parse(fs.readFileSync(cf, 'utf8')), bench.bbox));
const cam = { x: 0, y: 0, z: 10 };
const osdBan = m => {
  for (let y = 0; y < (m.h * 0.24) | 0; y++) for (let x = 0; x < m.w; x++) m.m[y * m.w + x] = 0;
  for (let y = (m.h * 0.85) | 0; y < m.h; y++) for (let x = 0; x < (m.w * 0.13) | 0; x++) m.m[y * m.w + x] = 0;
  m.n = 0; for (let i = 0; i < m.m.length; i++) if (m.m[i]) m.n++;
};
let best = null;
for (const f of sf) { const m = C2.paintMask(f); osdBan(m); if (!best || m.n > best.m.n) best = { f, m }; }
const segs = C2.ransacSegs(best.m, 90, 40, { raw: true }).filter(s => s.len >= 25);

function perEvidence(pose) {
  const out = [];
  for (const s of segs) {
    const mx = (s.x1 + s.x2) / 2, my = (s.y1 + s.y2) / 2;
    const g = C2.unprojectGround(pose, cam, W, H, mx, my); if (!g) { out.push({ L: s.len, e: 999, a: -1, p: -1, g: null }); continue; }
    const ei = C2.nearestEdgeInfo(net, g[0], g[1]);
    const pa = C2.project(pose, cam, W, H, g[0], g[1], 0);
    const pb = C2.project(pose, cam, W, H, g[0] + ei.tx * 2, g[1] + ei.ty * 2, 0);
    if (!pa || !pb || !ei.e) { out.push({ L: s.len, e: 999, a: -1, p: -1, g }); continue; }
    const mapAng = Math.atan2(pb[1] - pa[1], pb[0] - pa[0]);
    const a = Math.abs((( (s.ang - mapAng) % Math.PI + Math.PI) % Math.PI)); const an = a > Math.PI / 2 ? a - Math.PI : a;
    const p = Math.max(0, ei.d - C2.edgeHalfWidth(ei.e) - 4);
    out.push({ L: s.len, a: Math.abs(an) * 180 / Math.PI, p, e: Math.abs(an) * 180 / Math.PI + 8 * p, g, d: ei.d });
  }
  return out.sort((x, y) => x.e - y.e);
}
const D = Math.PI / 180;
const cands = [
  { name: 'true-ish yaw90 p8 f1.0', pose: { x: 0, y: 0, z: 10, yaw: 90 * D, pitch: 8 * D, f: 1.2 * H } },
  { name: 'true-ish yaw90 p12 f1.0', pose: { x: 0, y: 0, z: 10, yaw: 90 * D, pitch: 12 * D, f: 1.2 * H } },
  { name: 'true-ish yaw270 p8', pose: { x: 0, y: 0, z: 10, yaw: 270 * D, pitch: 8 * D, f: 1.2 * H } },
  { name: 'degen yaw135 p32', pose: { x: 0, y: 0, z: 10, yaw: 135 * D, pitch: 32 * D, f: 1.2 * H } },
  { name: 'degen yaw45 p4', pose: { x: 0, y: 0, z: 10, yaw: 45 * D, pitch: 4 * D, f: 1.2 * H } },
];
for (const c of cands) {
  const ev = perEvidence(c.pose);
  const e = ev.map(x => x.e);
  const q = f => e[Math.min(e.length - 1, Math.floor(e.length * f))].toFixed(1);
  console.log(c.name, 'n=' + ev.length, 'p10', q(0.1), 'p25', q(0.25), 'p35', q(0.35), 'p50', q(0.5), 'p75', q(0.75));
  console.log('   best8 e:', ev.slice(0, 8).map(x => `e${x.e.toFixed(0)}(a${x.a.toFixed(0)},p${x.p.toFixed(0)},L${x.L.toFixed(0)})`).join(' '));
}