// sweep diagnostic: is there a low-cost, high-align pose region at all?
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
const tracks = C2.motionTracks(sf, bench.dt_ms);
console.log('segs', segs.length, 'tracks', tracks.length, 'paint', best.m.n);
const f0 = 1.2 * H;
const rows = [];
for (let yaw = 0; yaw < 180; yaw += 5) for (let pitch = 2; pitch <= 34; pitch += 2) for (const fs of [0.85, 1.0, 1.15]) {
  const pose = { x: 0, y: 0, z: 10, yaw: yaw * Math.PI / 180, pitch: pitch * Math.PI / 180, f: f0 * fs };
  const c = C2.directedCost(pose, cam, net, segs, tracks, W, H);
  rows.push({ yaw, pitch, fs, cost: c.cost, ang: c.angMed, pos: c.posMed });
}
rows.sort((a, b) => a.cost - b.cost);
for (const r of rows.slice(0, 12)) console.log('yaw', r.yaw, 'pitch', r.pitch, 'f*' + r.fs, 'cost', r.cost.toFixed(1), 'ang', r.ang.toFixed(1), 'pos', r.pos.toFixed(1));
for (const r of rows.slice(0, 6)) {
  const pose = { x: 0, y: 0, z: 10, yaw: r.yaw * Math.PI / 180, pitch: r.pitch * Math.PI / 180, f: f0 * r.fs };
  console.log('align@yaw' + r.yaw + ' p' + r.pitch + ' f*' + r.fs, (C2.paintAlignGround(pose, cam, net, best.m, W, H) * 100).toFixed(0) + '%');
}
// where do the long segs actually sit in the image? print endpoints of top-8 by length
const top = segs.slice().sort((a, b) => b.len - a.len).slice(0, 8);
for (const s of top) console.log('seg L' + s.len.toFixed(0), 'ang', (s.ang * 180 / Math.PI).toFixed(0), s.pts.map(p => `(${p[0].toFixed(0)},${p[1].toFixed(0)})`).join('->'));