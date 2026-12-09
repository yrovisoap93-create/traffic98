// pullmulti.js — capture short bursts from several cams in parallel, count motion tracks.
// node pullmulti.js --cams va:3640,va:3252,va:3379,va:3484 --seconds 60 --fps 1
// Prints a tracks-per-cam table so the busiest view can become a calibration bench.
'use strict';
const fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const argv = {};
for (let i = 2; i < process.argv.length; i += 2) argv[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
const CAMS = (argv.cams || '').split(',').filter(Boolean);
const SEC = +(argv.seconds || 60), FPS = +(argv.fps || 1);
const FF = path.join(process.env.LOCALAPPDATA || '', 'hermes', 'tools', 'ffmpeg-9.0.1-win32-x64', 'bin', 'ffmpeg.exe');
const cc = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'camcache.json'), 'utf8'));
const all = cc.cams || cc.t || [];
const C2 = require('./camcal2.js');
const jobs = CAMS.map(camId => {
  const cam = all.find(c => c.id === camId);
  if (!cam || !cam.v) { console.log(camId, 'NO STREAM'); return null; }
  const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'pm-'));
  const out = path.join(__dirname, 'data', `tmp-${camId.replace(':', '-')}.json`);
  const args = ['-loglevel', 'error', '-i', cam.v, '-t', String(SEC), '-vf', `fps=${FPS},scale=320:240`, path.join(tmp, '%04d.png')];
  console.log('pulling', camId, '...');
  const child = spawn(FF, args, { stdio: 'ignore' });
  return new Promise(res => child.on('close', () => {
    const files = fs.readdirSync(tmp).filter(f => f.endsWith('.png')).sort();
    const frames = files.map(f => C2.pngDecode('data:image/png;base64,' + fs.readFileSync(path.join(tmp, f)).toString('base64')));
    let tracks = 0;
    try { tracks = C2.motionTracks(frames, Math.round(1000 / FPS)).length; } catch (e) { tracks = -1; }
    for (const f of files) fs.unlinkSync(path.join(tmp, f));
    fs.rmdirSync(tmp);
    res({ camId, n: frames.length, tracks });
  }));
}).filter(Boolean);
Promise.all(jobs).then(rs => {
  rs.sort((a, b) => b.tracks - a.tracks);
  console.log('\ncam          frames  tracks');
  for (const r of rs) console.log(r.camId.padEnd(12), String(r.n).padEnd(7), r.tracks);
});