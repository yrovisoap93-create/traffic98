// benchlights.js - Dec 18 (Justin: "Go ahead"): aim from moving traffic, by night and with a longer watch.
// Snap rarely locks at night (night video vs a daytime aerial photo), so this tests the other signal: where things
// move in the clip (benchimg.js actMap: headlights at night, cars by day) lined up with the map's travel lanes as an
// aim would see them (benchactivity.js score). From the panel's pick at his pole mark with the road-type height,
// tilt and zoom (benchhwy.js 'split', leave-one-camera-out), two fits:
//   act4  heading, tilt, zoom and height together (benchactivity.js fit)
//   yaw   heading only; tilt, zoom and height stay at the road-type values
// For every clip of a camera: the whole clip, and for a long clip also its first 16 s (same night, shorter watch),
// so length and time of day can be told apart. Scored against his hand views (not "moved", not PTZ): median px at
// 320x240 over ground 15-120 m, as the other benches.
// Clips: data/handbench/index.json (grabhand.js --clip: ~16 s; grabhand.js --long 60: 60 s, tagged s: 60).
// Day or night is judged by the sun at the clip's time (below -4 deg = night), as the app does.
// Usage: NODE_PATH=... node benchlights.js [camera name] [--grp int|hwy]   -> results/lights-fit.txt, lights-fit.json
'use strict';
process.chdir(__dirname);
const fs = require('fs');
const BA = require('./benchactivity.js'), BI = require('./benchimg.js');
const { prepAct, score, fit, pixErr, marks, verdict, PTZ, C } = BA;
const { shared, handViews, areaFor, toXY, comp, diff, CP } = C;
const idx = require('./data/handbench/index.json');
const W = 320, H = 240, D = Math.PI / 180, argv = process.argv.slice(2);
const opt = (k, d) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : d);
const GRP = opt('--grp', 'all'), only = argv.find((a, i) => !a.startsWith('-') && !(i > 0 && argv[i - 1].startsWith('--')));
const med = (a) => { a = a.filter((x) => x != null && isFinite(x)).sort((x, y) => x - y); return a.length ? a[a.length >> 1] : NaN; };
const pct = (a, f) => `${Math.round((100 * a.filter(f).length) / Math.max(1, a.length))}%`;
const fOf = (fov) => W / 2 / Math.tan((fov * D) / 2), fovOf = (f) => (2 * Math.atan(W / 2 / f)) / D;
const kindOf = (name) => (/^\s*I-?\s*\d/i.test(name) ? 'interstate' : /\bMM\b/i.test(name) ? 'otherMM' : 'int');
function sunAlt(lon, lat, ms) {   // twinui.js sunAlt (NOAA short form)
  const d = ms / 864e5 - 10957.5, g = (357.529 + 0.98560028 * d) * D, q = 280.459 + 0.98564736 * d;
  const L = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * D, e = (23.439 - 3.6e-7 * d) * D;
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)), dec = Math.asin(Math.sin(e) * Math.sin(L));
  const Ha = ((280.46061837 + 360.98564736629 * d + lon) * D) - ra;
  return Math.asin(Math.sin(lat * D) * Math.sin(dec) + Math.cos(lat * D) * Math.cos(dec) * Math.cos(Ha)) / D;
}
// road-type height / tilt / zoom from his OTHER hand views (benchhwy.js looPrior by kind)
const hand = []; let row0 = 0;
for (const name of Object.keys(shared)) {
  const c = shared[name], hv = handViews(c), first = row0; row0 += hv.length;
  if (!hv.length || PTZ.has(name)) continue;
  hv.forEach((v, vi) => { if (/moved/.test(verdict[first + vi] || '')) return; hand.push({ name, h: v.cam.h, pitch: v.cam.pitch / D, fov: fovOf(v.cam.f * (W / (v.W || W))), kind: kindOf(name) }); });
}
function looPrior(name, kind) {
  const s = hand.filter((r) => r.name !== name && r.kind === kind);
  return { h: med(s.map((r) => r.h)), pitch: med(s.map((r) => r.pitch)), fov: med(s.map((r) => r.fov)) };
}
function fitYaw(p0, AP, RR) {
  let best = null;
  for (let dy = -25; dy <= 25; dy += 1) { const q = { ...p0, yaw: p0.yaw + dy * D }, s = score(q, AP, RR); if (!best || s > best.s) best = { p: q, s }; }
  for (let dy = -1; dy <= 1; dy += 0.25) { const q = { ...best.p, yaw: best.p.yaw + dy * D }, s = score(q, AP, RR); if (s > best.s) best = { p: q, s }; }
  return best;
}
const rows = []; let row = 0, done = 0;
for (const name of Object.keys(shared)) {
  const c = shared[name], hv = handViews(c); if (!hv.length) continue;
  const first = row; row += hv.length;
  if (!marks[name] || PTZ.has(name) || (only && name !== only)) continue;
  const e = idx[name]; if (!e || !e.clips || !e.clips.length) continue;
  const at = c.at || [hv[0].cam.lon, hv[0].cam.lat], a = areaFor(name, at[0], at[1]); if (!a) continue;
  const g = toXY(a, marks[name][0], marks[name][1]), cam = { name }, L4 = CP.camPriors(cam, a.net, g).slice(0, 4);
  const grp = C.group(name, c, a, g); if (grp === 'ptz' || (GRP !== 'all' && grp !== GRP)) continue;
  const views = [];
  hv.forEach((v, vi) => {
    const st = verdict[first + vi] || '?'; if (/moved/.test(st)) return;
    const k = W / (v.W || W), hg = toXY(a, v.cam.lon, v.cam.lat);
    const hp = { x: hg.x, y: hg.y, h: v.cam.h, yaw: v.cam.yaw, pitch: v.cam.pitch, f: v.cam.f * k, roll: v.cam.roll || 0 };
    let p0 = null; L4.forEach((_, i) => { const p = CP.camPriorPose(cam, a.net, g, W, H, i, L4); if (p && (!p0 || diff(comp(p.yaw), comp(hp.yaw)) < diff(comp(p0.yaw), comp(hp.yaw)))) p0 = p; });
    if (!p0) return;
    const ps = looPrior(name, kindOf(name)), start = { ...p0, h: ps.h, f: fOf(ps.fov), pitch: ps.pitch * D };
    views.push({ vi, hp, start, ceil: pixErr(hp, { ...hp, x: g.x, y: g.y }) });
  });
  if (!views.length) continue;
  const RR = BI.roadRaster(a.net, g);
  const jobs = [];
  for (const x of e.clips) {
    const s = x.s || 16, slot = sunAlt(at[0], at[1], x.t) < -4 ? 'night' : 'day', long = s >= 40;
    jobs.push({ f: x.f, label: `${slot} ${long ? s + ' s' : '16 s'}`, slot, secs: long ? s : 16 });
    if (long) jobs.push({ f: x.f, label: `${slot} first 16 s of ${s} s`, slot, secs: 16, maxSec: 16 });
  }
  for (const j of jobs) {
    let am; try { am = BI.actMap(j.f, j.maxSec ? { maxSec: j.maxSec } : {}); } catch (err) { process.stderr.write(`\n${name}: clip did not read (${err.message.split('\n')[0]})\n`); continue; }
    if (!am.n || am.n < 30) continue;
    const AP = prepAct(am);
    for (const v of views) {
      const r = { name, vi: v.vi, grp, kind: kindOf(name), label: j.label, slot: j.slot, secs: j.secs, frames: am.n, ceil: v.ceil };
      r.start = pixErr(v.hp, v.start);
      const f4 = fit(v.start, AP, RR); r.act4 = pixErr(v.hp, f4.p); r.y4 = diff(comp(f4.p.yaw), comp(v.hp.yaw));
      const fy = fitYaw(v.start, AP, RR); r.yaw = pixErr(v.hp, fy.p); r.yY = diff(comp(fy.p.yaw), comp(v.hp.yaw));
      r.yStart = diff(comp(v.start.yaw), comp(v.hp.yaw));
      r.sTrue = score({ ...v.hp, x: g.x, y: g.y }, AP, RR); r.sFit = f4.s;
      rows.push(r);
    }
    process.stderr.write('.');
  }
  done++;
}
process.stderr.write('\n');
const out = [`benchlights.js ${new Date().toISOString()}: ${done} cameras, ${rows.length} view x clip rows`];
function report(label, s) {
  if (!s.length) return;
  out.push(`[${label}] ${s.length} views`);
  for (const k of ['ceil', 'start', 'yaw', 'act4']) { const a = s.map((r) => r[k]); out.push(`  ${k.padEnd(5)} median ${med(a).toFixed(0).padStart(4)} px; within 20 px ${pct(a, (x) => x <= 20)}; within 40 px ${pct(a, (x) => x <= 40)}`); }
  out.push(`  heading off: start ${med(s.map((r) => r.yStart)).toFixed(1)}, yaw fit ${med(s.map((r) => r.yY)).toFixed(1)}, act4 ${med(s.map((r) => r.y4)).toFixed(1)} deg; yaw beats start ${pct(s, (r) => r.yaw < r.start)}; act4 beats start ${pct(s, (r) => r.act4 < r.start)}; his aim scores at least the fit ${pct(s, (r) => r.sTrue >= r.sFit - 0.005)}`);
}
const labels = [...new Set(rows.map((r) => r.label))].sort();
for (const L of labels) { const s = rows.filter((r) => r.label === L); report(L, s); report(L + ', int', s.filter((r) => r.grp === 'int')); report(L + ', hwy', s.filter((r) => r.grp === 'hwy')); }
// same views, two clips: does the longer watch / the night help on exactly the same views?
const key = (r) => r.name + '#' + r.vi;
function pair(A, B, k) {
  const a = new Map(rows.filter((r) => r.label === A).map((r) => [key(r), r])), b = rows.filter((r) => r.label === B && a.has(key(r)));
  if (!b.length) return;
  const x = b.map((r) => a.get(key(r))[k]), y = b.map((r) => r[k]), better = b.filter((r) => a.get(key(r))[k] < r[k] - 2).length, worse = b.filter((r) => a.get(key(r))[k] > r[k] + 2).length;
  out.push(`  ${k}: "${A}" ${med(x).toFixed(0)} px vs "${B}" ${med(y).toFixed(0)} px on the same ${b.length} views; better on ${better}, worse on ${worse}`);
}
out.push('[same views]');
for (const [A, B] of [['night 60 s', 'night first 16 s of 60 s'], ['night 60 s', 'day 16 s'], ['night first 16 s of 60 s', 'day 16 s'], ['day 60 s', 'day first 16 s of 60 s'], ['day 60 s', 'day 16 s']]) for (const k of ['yaw', 'act4']) pair(A, B, k);
console.log(out.join('\n'));
fs.writeFileSync('data/handbench/results/lights-fit.txt', out.join('\n') + '\n');
fs.writeFileSync('data/handbench/results/lights-fit.json', JSON.stringify({ note: 'benchlights.js rows: per hand view x clip', rows }));
