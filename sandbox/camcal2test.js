// camcal2test.js — bench for camcal2.js Stages 0+1 on a captured camera burst.
// node camcal2test.js [path/to/bench-*.json]   (default data/bench-bridge-day.json)
// Bench json meta: {cam, lat, lon, bbox:[s,w,n,e], w, h, dt_ms, frames:[dataURL...]}
// OSM roads come from data/osmcache (pre-warm: curl "http://localhost:8098/osm?bbox=s,w,n,e")
// Gates: data quality (segments/tracks), top-1 basin passes the motion hard gate,
// and the motion score separates the top basin from the best failing basin.
// Writes SVG overlays for the top-3 basins to local-work/bench/ for eyeballing.
'use strict';
const fs = require('fs'), crypto = require('crypto');
const C2 = require('./camcal2.js');
const N = require('./net.js'), O = require('./osm.js');
const benchPath = process.argv[2] || __dirname + '/data/bench-bridge-day.json';
const bench = JSON.parse(fs.readFileSync(benchPath, 'utf8'));
const BBOX = bench.bbox;
const W = bench.w, H = bench.h;
const frames = bench.frames.map(C2.pngDecode);

// OSM for the capture box: warm cache only
const cf = __dirname + '/data/osmcache/' + crypto.createHash('sha1').update(O.osmQuery(BBOX)).digest('hex').slice(0, 16) + '.json';
if (!fs.existsSync(cf)) throw new Error('no cached OSM for ' + benchPath + ' — run: curl "http://localhost:8098/osm?bbox=' + BBOX.join(',') + '"');
const net = N.buildNet(O.osmToBase(JSON.parse(fs.readFileSync(cf, 'utf8')), BBOX));

// camera ground position in net base coords
const LAT = bench.lat, LON = bench.lon;
let camXY = null;
if (typeof O.osmLonLat === 'function') camXY = O.osmLonLat(LAT, LON);
if (!camXY || !isFinite(camXY[0])) { // fallback: same centered meter projection osmToBase uses
  const lat0 = (BBOX[0] + BBOX[2]) / 2, lon0 = (BBOX[1] + BBOX[3]) / 2;
  camXY = [(LON - lon0) * 111320 * Math.cos(lat0 * Math.PI / 180), (LAT - lat0) * 110574];
}
const cam = { x: camXY[0], y: camXY[1], z: 10 };
console.log('cam base xy:', camXY.map(v => v.toFixed(1)).join(','), ' net extent check:',
  JSON.stringify([Math.min(...net.list.flatMap(e => e.pts.map(p => p[0]))).toFixed(0), Math.max(...net.list.flatMap(e => e.pts.map(p => p[0]))).toFixed(0)]));

// ---- Stage 0 ----
// OSD exclusion: banner text/logo + corner label are white paint-colored and poison RANSAC
const osdBan = m => {
  for (let y = 0; y < (m.h * 0.24) | 0; y++) for (let x = 0; x < m.w; x++) m.m[y * m.w + x] = 0;
  for (let y = (m.h * 0.85) | 0; y < m.h; y++) for (let x = 0; x < (m.w * 0.13) | 0; x++) m.m[y * m.w + x] = 0;
  m.n = 0; for (let i = 0; i < m.m.length; i++) if (m.m[i]) m.n++;
};
let best = null;
for (const f of frames) { const m = C2.paintMask(f); osdBan(m); if (!best || m.n > best.m.n) best = { f, m }; }
const allSegs = C2.ransacSegs(best.m, 90, 40, { raw: true });
const vpHint = C2.motionVP(frames, bench.dt_ms);
console.log('motion vp hint:', vpHint ? `(${vpHint[0].toFixed(0)},${vpHint[1].toFixed(0)})` : 'none');
const fam = C2.parallelFamilies(allSegs, { w: W, h: H, vpHint });
const segs = fam.kept;
const tracks = C2.motionTracks(frames, bench.dt_ms);
console.log('stage0: paint px', best.m.n, ' ransac', allSegs.length, '-> parallel-family kept', segs.length, ' families', fam.families.length, ' motion tracks', tracks.length);
fam.families.forEach((f, i) => console.log(`  fam${i}: vp=(${f.vp[0].toFixed(0)},${f.vp[1].toFixed(0)}) members=${f.members.length} len=${f.len.toFixed(0)}`));
console.log('  segs:', segs.map(s => `${s.fam === 1 ? 'W' : 'Y'}@${(s.ang * 180 / Math.PI).toFixed(0)}deg L${s.len.toFixed(0)}`).join(' '));
console.log('  track dirs:', tracks.map(t => `(${(Math.atan2(t.dir[1], t.dir[0]) * 180 / Math.PI).toFixed(0)}deg,${t.speed.toFixed(0)}px/s)`).join(' '));

// ---- Stage 1 ----
const t0 = Date.now();
const { fams, vps, basins } = C2.searchPoses({ net, cam, W, H, segs, tracks });
console.log('stage1: fams', fams.map(f => (f.ang * 180 / Math.PI).toFixed(0)).join(','), ' vp clusters', vps.length, ` (${Date.now() - t0}ms)`);
for (const b of basins) console.log(`  basin yaw=${b.yawDeg.toFixed(0).padStart(3)} pitch=${b.pitchDeg.toFixed(0).padStart(2)} cost=${b.cost.toFixed(0).padStart(5)} vpMatch=${b.matched} motion=${b.motion.toFixed(2)} mapMed=${(b.mapMed === undefined ? -1 : b.mapMed).toFixed(1)} mapRes=${(b.mapRes === undefined ? -1 : b.mapRes).toFixed(1)} ${b.pass ? 'PASS' : 'fail'}`);

let fail = 0;
const check = (ok, msg) => { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) fail++; };
check(segs.length >= 4, 'stage0 lane-family paint segments >= 4');
check(tracks.length >= 3, 'stage0 motion tracks >= 3');
check(basins.length > 0 && basins[0].pass, 'top-1 basin passes motion hard gate');
const passing = basins.filter(b => b.pass), failing = basins.filter(b => !b.pass);
if (passing.length && failing.length) check(passing[0].motion - Math.max(...failing.map(b => b.motion)) > 0.15, 'motion margin top vs best failing > 0.15');
else console.log('note: all basins ' + (passing.length ? 'pass' : 'fail') + ' motion gate — margin check n/a');

// ---- SVG overlays for top-3 basins ----
const dir = __dirname + '/../local-work/bench';
fs.mkdirSync(dir, { recursive: true });
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
basins.slice(0, 3).forEach((b, i) => {
  const pose = { yaw: b.pose.yaw, pitch: b.pose.pitch, f: b.pose.f };
  const P = (X, Y) => C2.project(pose, cam, W, H, X, Y, 0);
  let s = `<svg xmlns="http://www.w3.org/2000/svg" width="${W * 2}" height="${H * 2}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="#111"/>`;
  for (const e of net.list) {
    let d = '';
    for (let k = 0; k < e.pts.length; k += 1) { const p = P(e.pts[k][0], e.pts[k][1]); if (!p) { d += ' '; continue; } if (p[0] < -60 || p[0] > W + 60 || p[1] < -60 || p[1] > H + 60) { d += ' '; continue; } d += (d.endsWith(' ') ? 'M' : 'L') + p[0].toFixed(1) + ' ' + p[1].toFixed(1) + ' '; }
    if (d.trim()) s += `<path d="${d}" stroke="#2a2" stroke-width="1" fill="none"/>`;
  }
  for (const sg of segs) s += `<line x1="${sg.x1}" y1="${sg.y1}" x2="${sg.x2.toFixed(1)}" y2="${sg.y2.toFixed(1)}" stroke="#0ff" stroke-width="1.5"/>`;
  for (const t of tracks) s += `<line x1="${t.pts[0][0].toFixed(1)}" y1="${t.pts[0][1].toFixed(1)}" x2="${(t.pts[0][0] + t.dir[0] * 18).toFixed(1)}" y2="${(t.pts[0][1] + t.dir[1] * 18).toFixed(1)}" stroke="#ff0" stroke-width="1.5"/>`;
  for (const v of vps) s += `<circle cx="${v.x.toFixed(1)}" cy="${v.y.toFixed(1)}" r="3" fill="none" stroke="#f0f"/>`;
  s += `<text x="6" y="14" fill="#fff" font-size="11">top${i + 1} yaw=${b.yawDeg.toFixed(0)} pitch=${b.pitchDeg.toFixed(0)} cost=${b.cost.toFixed(0)} motion=${b.motion.toFixed(2)} ${b.pass ? 'PASS' : 'fail'}</text></svg>`;
  fs.writeFileSync(`${dir}/camcal2-top${i + 1}.svg`, s);
});
// ---- Pixel overlay PNG for top-1 (browser-free eyeball) ----
const zlib = require('zlib');
const top = basins[0], S = 3;
const pose = { yaw: top.pose.yaw, pitch: top.pose.pitch, f: top.pose.f };
const OW = W * S, OH = H * S;
const pix = Buffer.alloc(OW * OH * 3);
for (let y = 0; y < OH; y++) for (let x = 0; x < OW; x++) {
  const s = ((y / S | 0) * W + (x / S | 0)) * 3, d = (y * OW + x) * 3;
  pix[d] = best.f.rgb[s]; pix[d + 1] = best.f.rgb[s + 1]; pix[d + 2] = best.f.rgb[s + 2];
}
const put = (x, y, c) => { x |= 0; y |= 0; if (x < 0 || y < 0 || x >= OW || y >= OH) return; const d = (y * OW + x) * 3; pix[d] = c[0]; pix[d + 1] = c[1]; pix[d + 2] = c[2]; };
const line = (x1, y1, x2, y2, c) => {
  x1 *= S; y1 *= S; x2 *= S; y2 *= S;
  const n = Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1)) | 0;
  for (let i = 0; i <= n; i++) { const px = x1 + (x2 - x1) * i / n, py = y1 + (y2 - y1) * i / n; put(px, py, c); put(px + 1, py, c); put(px, py + 1, c); }
};
for (const e of net.list) { let prev = null; for (const p of e.pts) { const q = C2.project(pose, cam, W, H, p[0], p[1], 0); if (!q) { prev = null; continue; } if (prev) line(prev[0], prev[1], q[0], q[1], [0, 220, 0]); prev = q; } }
const keptSet = new Set(segs);
for (const sg of allSegs) line(sg.x1, sg.y1, sg.x2, sg.y2, keptSet.has(sg) ? [0, 255, 255] : [90, 90, 90]);
for (const t of tracks) line(t.pts[0][0], t.pts[0][1], t.pts[0][0] + t.dir[0] * 18, t.pts[0][1] + t.dir[1] * 18, [255, 255, 0]);
for (const v of vps) { const x = v.x * S, y = v.y * S; for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) put(x + dx, y + dy, [255, 0, 255]); }
const crcT = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
const crc32 = b => { let c = -1; for (let i = 0; i < b.length; i++) c = crcT[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const cc = Buffer.alloc(4); cc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, cc]); };
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(OW, 0); ihdr.writeUInt32BE(OH, 4); ihdr[8] = 8; ihdr[9] = 2;
const stride = OW * 3 + 1, raw = Buffer.alloc(OH * stride);
for (let y = 0; y < OH; y++) pix.copy(raw, y * stride + 1, y * OW * 3, (y + 1) * OW * 3);
fs.writeFileSync(dir + '/camcal2-top1.png', Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
console.log('overlay png:', dir + '/camcal2-top1.png');
console.log(fail ? `${fail} FAIL` : 'ALL PASS', '— svgs in local-work/bench/');
process.exit(fail ? 1 : 0);