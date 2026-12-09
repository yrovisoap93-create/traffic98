// pullstream.js — capture a true burst from a VDOT RTPLIVE (HLS) stream into a bench json.
// node pullstream.js --cam va:3642 --seconds 90 --fps 1 --out data/bench-fairfax-day.json
// Snapshot thumbnails refresh ~60s, far too slow for motion tracks (a car crosses the
// frame in seconds). The live m3u8 gives real consecutive frames at any rate.
// Frames are downscaled to 320x240 PNGs and stored as dataURLs, like the snapshot puller.
'use strict';
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const argv = {};
for (let i = 2; i < process.argv.length; i += 2) argv[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
const CAM = argv.cam || 'va:3642', SEC = +(argv.seconds || 90), FPS = +(argv.fps || 1);
const OUT = argv.out || `data/bench-${CAM.replace(':', '-')}-burst.json`;
const FF = path.join(process.env.LOCALAPPDATA || '', 'hermes', 'tools', 'ffmpeg-9.0.1-win32-x64', 'bin', 'ffmpeg.exe');
const cc = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'camcache.json'), 'utf8'));
const cam = (cc.cams || cc.t || []).find(c => c.id === CAM);
if (!cam || !cam.v) throw new Error('no stream url for ' + CAM);
const LAT = cam.la, LON = cam.lo;
const BBOX = argv.bbox ? argv.bbox.split(',').map(Number) : [LAT - 0.006, LON - 0.008, LAT + 0.006, LON + 0.008];
const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'pullstream-'));
console.log('capturing', SEC + 's @', FPS + 'fps from', cam.v.slice(0, 60) + '...');
execFileSync(FF, ['-loglevel', 'error', '-i', cam.v, '-t', String(SEC), '-vf', `fps=${FPS},scale=320:240`, path.join(tmp, '%04d.png')], { stdio: 'inherit', timeout: (SEC + 60) * 1000 });
const files = fs.readdirSync(tmp).filter(f => f.endsWith('.png')).sort();
if (!files.length) throw new Error('ffmpeg produced no frames');
const frames = files.map(f => 'data:image/png;base64,' + fs.readFileSync(path.join(tmp, f)).toString('base64'));
const meta = { cam: CAM, lat: LAT, lon: LON, bbox: BBOX, w: 320, h: 240, dt_ms: Math.round(1000 / FPS), frames };
fs.writeFileSync(OUT, JSON.stringify(meta));
for (const f of files) fs.unlinkSync(path.join(tmp, f));
fs.rmdirSync(tmp);
console.log(`captured ${frames.length} frames @ dt ${meta.dt_ms}ms -> ${OUT} (${(fs.statSync(OUT).size / 1e6).toFixed(1)}MB)`);