// pullbench.js — capture a burst of VDOT snapshot frames into a camcal2 bench json.
// node pullbench.js --cam va:3642 --n 50 --dt 2 --out data/bench-fairfax-day.json
// Pulls the live snapshot thumbnail every --dt seconds, skips duplicate snapshots
// (thumbnail refresh slower than dt), stores --n unique frames. dt_ms in the output is
// the MEASURED span so motionTracks speeds stay correct when duplicates were skipped.
// OSM cache must be warmed for the bbox before camcal2test.js runs.
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const argv = {};
for (let i = 2; i < process.argv.length; i += 2) argv[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
const CAM = argv.cam || 'va:3642', N = +(argv.n || 50), DT = +(argv.dt || 2);
const OUT = argv.out || `data/bench-${CAM.replace(':', '-')}-burst.json`;
const cc = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'camcache.json'), 'utf8'));
const cams = cc.cams || cc.t || [];
const cam = cams.find(c => c.id === CAM);
if (!cam || !cam.im) throw new Error('no snapshot url for ' + CAM);
const LAT = cam.la, LON = cam.lo;
const BBOX = argv.bbox ? argv.bbox.split(',').map(Number) : [LAT - 0.006, LON - 0.008, LAT + 0.006, LON + 0.008];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ihdr = buf => ({ w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) });
async function grab() {
  for (let a = 0; a < 4; a++) {
    try {
      const r = await fetch(cam.im, { cache: 'no-store' });
      if (r.ok) { const b = Buffer.from(await r.arrayBuffer()); if (b.length > 2000) return b; }
    } catch (e) { /* retry */ }
    await sleep(700);
  }
  return null;
}
(async () => {
  const frames = [], times = [], seen = new Set();
  const t0 = Date.now();
  let attempts = 0;
  while (frames.length < N && attempts < N * 4) {
    attempts++;
    const b = await grab();
    if (b) {
      const h = crypto.createHash('sha1').update(b).digest('hex');
      if (!seen.has(h)) {
        seen.add(h);
        frames.push('data:image/png;base64,' + b.toString('base64'));
        times.push(Date.now() - t0);
        if (frames.length === 1) console.log('frame size:', JSON.stringify(ihdr(b)));
        const meta = { cam: CAM, lat: LAT, lon: LON, bbox: BBOX, w: ihdr(b).w, h: ihdr(b).h, dt_ms: 0, frames, times };
        fs.writeFileSync(OUT + '.tmp', JSON.stringify(meta));
        fs.renameSync(OUT + '.tmp', OUT); // incremental: partial burst survives a kill
      }
    }
    await sleep(DT * 1000);
  }
  if (!frames.length) throw new Error('no snapshots captured');
  const span = times[times.length - 1] - times[0];
  const meta = JSON.parse(fs.readFileSync(OUT, 'utf8'));
  meta.dt_ms = Math.round(span / Math.max(1, frames.length - 1));
  fs.writeFileSync(OUT, JSON.stringify(meta));
  console.log(`pulled ${frames.length} unique frames in ${(span / 1000).toFixed(0)}s (dt_eff ${meta.dt_ms}ms, ${attempts} grabs) -> ${OUT}`);
})().catch(e => { console.error('pullbench:', e.message); process.exit(1); });