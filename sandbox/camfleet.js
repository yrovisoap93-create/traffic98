// camfleet.js - street cameras worked on in the background (design 11m), with a stream governor
// Zoomed in on a small area (zoom >= 14), every live-video camera in view gets a hidden video: details fetched, stream
// attached, saved calibration loaded, aerial-photo paint prepared. Opening one is then instant. A camera with no
// calibration waits for the user (Help calibrate in the camera window).
// "Project all cams in view" lays every calibrated one on the map at once.
//
// Governor: decoding video is the expensive part, so only cameras the user can SEE are allowed to stream.
//   live    - projected on the map, on screen, nearest the middle first; at most FLEET.live of them. That number
//             adapts: it drops while the page runs under ~25 fps and climbs back while it has headroom.
//   peek    - projected and on screen but past the live limit: streams a few seconds every FLEET.PEEK so its
//             picture stays fresh (a slow slideshow instead of a frozen frame).
//   paused  - everything else (off screen, not projected, open in the camera window, tab hidden): download and
//             decode stopped, last frame kept, its map texture no longer re-uploaded each frame.
// New streams are attached a few per second so a big area doesn't open 40 connections at once.
// Uses twinui.js (camera state functions) and map.html's globals (map, CAMS, CAMV, A, $).
const FLEET = {
  ZOOM: 14,           // closer than this = "a small area"
  MAX: 48,            // cameras attached at most (Chrome caps media players per page around 75)
  LIVE_MIN: 2, LIVE_MAX: 40,
  live: 10,           // current live limit (adaptive)
  PEEKS: 2,           // live slots kept for peeking
  PEEK: 15e3,         // a paused on-screen camera gets fresh video this often...
  PEEK_LEN: 4e3,      // ...for this long
  FPS: 12,            // map pictures of fleet cameras refresh at most this often
  DRAW_MS: 6,         // time per animation frame spent warping fleet pictures
  ATTACH: 3,          // new streams started per second
  KEEP: 30e3,         // a camera that leaves the view is kept this long (panning back and forth)
  cams: new Map(),    // camera index -> state
  info: new Map(),    // camera index -> details from /cam (cached for the session)
  perf: { ema: 16, last: 0, adjT: 0, rr: 0 },
};
const fleetAll = () => $('vProjAll').checked;
const sameCam = (s) => tw.cam && tw.cam.name === s.cam.name;

async function fleetInfo(i) {
  if (FLEET.info.has(i)) return FLEET.info.get(i);
  const r = await fetch(`cam?v=${CAMV}&i=${i}`);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const c = await r.json(), o = { name: c.n || c.src + ' camera', streamUrl: c.v, lon: c.lo, lat: c.la };
  FLEET.info.set(i, o);
  return o;
}
function fleetVideo(s) {   // hidden, muted, on-screen (Chrome stops decoding video that is display:none)
  let box = $('fleetBox');
  if (!box) { box = document.createElement('div'); box.id = 'fleetBox'; box.style.cssText = 'position:fixed;left:0;bottom:0;width:2px;height:2px;overflow:hidden;opacity:0.01;pointer-events:none;z-index:-1'; document.body.appendChild(box); }
  const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.autoplay = true; v.width = v.height = 2;
  box.appendChild(v); s.v = v; s.live = true; s.attachT = Date.now();
  const url = s.cam.streamUrl;
  if (/\.m3u8/.test(url) && window.Hls && Hls.isSupported()) {
    // small buffers (a map picture needs no more than a few seconds), catch up to the live edge after a pause
    s.hls = new Hls({ maxBufferLength: 4, maxMaxBufferLength: 8, backBufferLength: 0, liveSyncDurationCount: 2,
      liveMaxLatencyDurationCount: 6, enableWorker: true });
    let tries = 0;
    s.hls.on(Hls.Events.ERROR, (_, d) => {
      if (!d.fatal) return;
      if (d.type === Hls.ErrorTypes.MEDIA_ERROR && tries++ < 1) return s.hls.recoverMediaError();
      s.broken = d.details; fleetDrop(s.i);
    });
    s.hls.loadSource(url); s.hls.attachMedia(v);
  } else v.src = url;
  v.play().catch(() => {});
}
function fleetSetLive(s, on) {   // start / stop one camera's download + decode (keeps the last frame)
  if (!s.v || s.live === on) return;
  s.live = on;
  if (on) {
    if (s.hls) s.hls.startLoad(-1);
    s.v.play().catch(() => {});
    s.resumeT = Date.now();   // the PTZ watch waits a moment: the jump back to the live edge is not a camera move
    if (s.ptz) s.ptz.first = null;
    const src = map.getSource(s.layer); if (src && src.play) src.play();
  } else {
    if (s.hls) s.hls.stopLoad();
    s.v.pause();
    s.pausedT = Date.now();   // its map texture is frozen once the last frame has been drawn (fleetGovern)
  }
}
function fleetLoad(s) {   // saved calibration -> ground picture (if shown) + prepared paint; none -> wait for the user
  const saved = JSON.parse(localStorage.getItem('twin:' + s.cam.name) || 'null');
  s.savedAt = localStorage.getItem('twin:' + s.cam.name);
  if (saved && saved.cam) {
    const go = () => { if (!FLEET.cams.has(s.i)) return; s.ptz = newPtz(); loadCamModel(saved, s); groundFor(s.cam, s.camP).catch(() => {}); };
    if (s.v.videoWidth) go(); else s.v.addEventListener('loadedmetadata', go, { once: true });
  }
}
function fleetDrop(i) {
  const s = FLEET.cams.get(i); if (!s) return;
  FLEET.cams.delete(i);
  s.show = false; buildProj(s);
  if (s.hls) s.hls.destroy();
  if (s.v) { s.v.removeAttribute('src'); s.v.load(); s.v.remove(); }
}
function fleetPick() {   // which cameras should be attached now (nearest the middle of the screen first)
  if (!CAMS || map.getZoom() < FLEET.ZOOM || !$('vCams').checked) return [];
  const b = map.getBounds(), c = map.getCenter(), k = Math.cos((c.lat * Math.PI) / 180), out = [];
  CAMS.forEach(([lo, la, kind], i) => {
    if (kind === 2 && lo >= b.getWest() && lo <= b.getEast() && la >= b.getSouth() && la <= b.getNorth()) out.push([((lo - c.lng) * k) ** 2 + (la - c.lat) ** 2, i]);
  });
  return out.sort((a, b2) => a[0] - b2[0]).slice(0, FLEET.MAX).map((x) => x[1]);
}
async function fleetUpdate() {   // after a pan/zoom: register new cameras (attached later, a few per second), age out old
  const want = fleetPick(), now = Date.now();
  want.forEach((i, rank) => {
    const s = FLEET.cams.get(i);
    if (s) { s.seen = now; s.rank = rank; return; }
    FLEET.cams.set(i, { i, rank, seen: now, views: [], vi: -1, ptz: newPtz(), pins: [], layer: 'fleet' + i, show: false, msg: '', pending: true });
  });
  for (const [i, s] of FLEET.cams) if (!want.includes(i) && now - s.seen > FLEET.KEEP) fleetDrop(i);
  fleetStat();
}
async function fleetAttach(s) {
  s.pending = false;
  try { s.cam = await fleetInfo(s.i); } catch (err) { FLEET.cams.delete(s.i); return; }
  if (FLEET.cams.get(s.i) !== s || !s.cam.streamUrl) { FLEET.cams.delete(s.i); return; }
  fleetVideo(s);
  if (A) fleetLoad(s); else s.needLoad = true;
}
function fleetOnScreen(s) {   // is any of the camera's ground picture (or the camera itself) inside the view?
  const b = map.getBounds(), src = s.proj && map.getSource(s.layer);
  const pts = src && src.coordinates ? src.coordinates : [[s.cam.lon, s.cam.lat]];
  const x0 = Math.min(...pts.map((p) => p[0])), x1 = Math.max(...pts.map((p) => p[0]));
  const y0 = Math.min(...pts.map((p) => p[1])), y1 = Math.max(...pts.map((p) => p[1]));
  return x1 >= b.getWest() && x0 <= b.getEast() && y1 >= b.getSouth() && y0 <= b.getNorth();
}
function fleetGovern() {   // decide live / peek / paused for every attached camera
  const now = Date.now(), c = map.project(map.getCenter());
  const all = [...FLEET.cams.values()].filter((s) => s.v && s.cam);
  const hidden = document.hidden;
  // candidates: projected (or held off the map while a PTZ move is re-aimed - it needs video to find its view
  // again), on screen, not the window's camera
  const cand = hidden ? [] : all.filter((s) => (s.show || (fleetAll() && s.camP && s.ptz.held)) && !s.inWin && fleetOnScreen(s));
  cand.forEach((s) => { const p = map.project([s.cam.lon, s.cam.lat]); s.dist = Math.hypot(p.x - c.x, p.y - c.y); });
  cand.sort((a, b) => a.dist - b.dist);
  const fixed = cand.length > FLEET.live ? FLEET.live - FLEET.PEEKS : cand.length;
  const want = new Set(cand.slice(0, Math.max(1, fixed)));
  // peeks: the rest take turns, oldest picture first
  const rest = cand.slice(want.size);
  rest.forEach((s) => { if (s.peekUntil && now > s.peekUntil) { s.peekUntil = 0; s.peekAt = now; } });
  const peeking = rest.filter((s) => s.peekUntil > now);
  rest.filter((s) => !(s.peekUntil > now) && now - (s.peekAt || 0) > FLEET.PEEK).sort((a, b) => (a.peekAt || 0) - (b.peekAt || 0))
    .slice(0, Math.max(0, FLEET.PEEKS - peeking.length)).forEach((s) => { s.peekUntil = now + FLEET.PEEK_LEN; peeking.push(s); });
  peeking.forEach((s) => want.add(s));
  for (const s of all) {
    // a just-attached camera streams until it has a first frame (and its size, for the calibration), then obeys
    const warming = s.v.readyState < 2 && now - s.attachT < 20e3;
    const on = !hidden && (want.has(s) || warming);
    fleetSetLive(s, on);
    s.state = want.has(s) ? (peeking.includes(s) ? 'peek' : 'live') : warming && !hidden ? 'warm' : 'paused';
    if (on && s.hls && s.hls.liveSyncPosition && s.hls.liveSyncPosition - s.v.currentTime > 10) s.v.currentTime = s.hls.liveSyncPosition;   // back to now after a pause
    // freeze the map texture of a paused camera once its last frame is up (saves a texture upload per frame)
    const src = s.proj && map.getSource(s.layer);
    if (src && src.pause && !on && s.proj.t !== -1 && now - (s.pausedT || 0) > 500 && performance.now() - (s.proj.drawT || 0) > 300) src.pause();
  }
}
function fleetAdapt() {   // grow / shrink the live limit from the measured frame time
  const P = FLEET.perf, now = performance.now();
  if (now - P.adjT < 2000 || document.hidden) return;
  P.adjT = now;
  const fps = 1000 / P.ema, liveNow = [...FLEET.cams.values()].filter((s) => s.state === 'live' || s.state === 'peek').length;
  const mem = performance.memory, heavy = mem && mem.usedJSHeapSize > 0.7 * mem.jsHeapSizeLimit;
  if (heavy) FLEET.live = Math.max(FLEET.LIVE_MIN, Math.floor(FLEET.live / 2));
  else if (fps < 25) FLEET.live = Math.max(FLEET.LIVE_MIN, FLEET.live - 2);
  else if (fps > 45 && liveNow >= FLEET.live) FLEET.live = Math.min(FLEET.LIVE_MAX, FLEET.live + 1);
}
function fleetTick() {   // once a second: attach a few, govern, keep shown/hidden right, follow PTZ moves
  if (!FLEET.cams.size) return;
  [...FLEET.cams.values()].filter((s) => s.pending).sort((a, b) => a.rank - b.rank).slice(0, FLEET.ATTACH).forEach((s) => fleetAttach(s));
  for (const s of FLEET.cams.values()) {
    if (!s.cam || !s.v) continue;
    if (s.needLoad && A) { s.needLoad = false; fleetLoad(s); }
    if (sameCam(s)) { s.inWin = true; if (s.show) { s.show = false; buildProj(s); } continue; }   // the window has it
    if (s.inWin) {   // the window just let go: pick up whatever it saved (new calibration, new views)
      s.inWin = false;
      if (localStorage.getItem('twin:' + s.cam.name) !== s.savedAt) { s.view = null; s.camP = null; fleetLoad(s); }
    }
    const show = fleetAll() && !!s.view && !s.ptz.held;
    if (show !== s.show || (show && !s.proj)) { s.show = show; buildProj(s); }
  }
  fleetGovern();
  fleetAdapt();
  // PTZ watch: live cameras only (a paused picture can't move), spread over the second
  const list = [...FLEET.cams.values()].filter((s) => s.camP && !s.inWin && s.state === 'live' && !(Date.now() - (s.resumeT || 0) < 4000)), n = list.length;
  list.forEach((s, j) => setTimeout(() => { if (FLEET.cams.get(s.i) === s) ptzTick(s).catch((err) => console.error(err)); }, (1000 * j) / Math.max(1, n)));
  fleetStat();
}
function fleetDraw() {   // every animation frame (twinui.js loop): new video frames onto the shown ground pictures
  const P = FLEET.perf, t0 = performance.now();
  if (P.last) P.ema = P.ema * 0.95 + Math.min(250, t0 - P.last) * 0.05;
  P.last = t0;
  if (!fleetAll()) return;
  const list = [...FLEET.cams.values()].filter((s) => s.show && s.proj);
  if (!list.length) return;
  // round robin from where the last frame stopped, within the time budget; each camera at most FPS times a second
  const n = list.length, start = P.rr % n;
  for (let k = 0; k < n; k++) {
    const s = list[(start + k) % n];
    if (s.proj.t !== -1 && t0 - (s.proj.drawT || 0) < 1000 / FLEET.FPS) continue;
    const before = s.proj.t;
    drawProj(s, s.v);
    if (s.proj && s.proj.t !== before) s.proj.drawT = t0;
    if (performance.now() - t0 > FLEET.DRAW_MS) { P.rr = start + k + 1; return; }
  }
  P.rr = start + n;
}
function fleetStat() {
  const el = $('fleetStat'); if (!el) return;
  const all = [...FLEET.cams.values()].filter((s) => s.cam), cal = all.filter((s) => s.camP).length, shown = all.filter((s) => s.show).length;
  const cnt = (k) => all.filter((s) => s.state === k).length, wait = [...FLEET.cams.values()].filter((s) => s.pending).length;
  el.textContent = !all.length && !wait ? (map.getZoom() < FLEET.ZOOM ? '    Zoom in to start the cameras in view.' : '    No live cameras in view.')
    : `    ${all.length} cameras: ${cnt('live')} live, ${cnt('peek')} refreshing, ${cnt('paused')} paused` + (wait ? `, ${wait} starting` : '') +
      ` (limit ${FLEET.live}, ${Math.round(1000 / FLEET.perf.ema)} fps). ${cal} calibrated` + (cal < all.length ? ' (open one to help calibrate it)' : '') +
      (fleetAll() ? `, ${shown} on the map` : '');
}
let fleetT = null;
mapReady.then(() => {
  map.on('moveend', () => { clearTimeout(fleetT); fleetT = setTimeout(() => fleetUpdate().catch((err) => console.error(err)), 400); });
  $('vProjAll').onchange = fleetTick;   // (the View menu toggles through onchange)
  document.addEventListener('visibilitychange', fleetTick);   // tab hidden: everything pauses at once
  setInterval(fleetTick, 1000);
});
