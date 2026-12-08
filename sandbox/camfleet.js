// camfleet.js - street cameras worked on in the background (design 11m)
// Zoomed in on a small area (zoom >= 14), every live-video camera in view is started on a hidden video: its details
// fetched, its stream buffering, its saved calibration loaded, the aerial-photo paint it re-aims from prepared, and its
// PTZ watch running. Opening one is then instant. A camera with no calibration waits for the user (Help calibrate in
// the camera window): background traffic-watching calibration was slow, unsure and heavy, so it's gone.
// "Project all cams in view" lays every calibrated one on the map at once. Uses twinui.js (camera state functions)
// and map.html's globals (map, CAMS, CAMV, A, $).
const FLEET = {
  ZOOM: 14,           // closer than this = "a small area"
  MAX: 24,            // cameras kept running (nearest the middle of the screen first)
  KEEP: 30e3,         // a camera that leaves the view is kept this long (panning back and forth)
  cams: new Map(),    // camera index -> state
  info: new Map(),    // camera index -> details from /cam (cached for the session)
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
  box.appendChild(v); s.v = v;
  const url = s.cam.streamUrl;
  if (/\.m3u8/.test(url) && window.Hls && Hls.isSupported()) {
    s.hls = new Hls({ maxBufferLength: 6, backBufferLength: 0 });
    s.hls.on(Hls.Events.ERROR, (_, d) => { if (d.fatal) { s.broken = d.details; fleetDrop(s.i); } });
    s.hls.loadSource(url); s.hls.attachMedia(v);
  } else v.src = url;
  v.play().catch(() => {});
}
function fleetLoad(s) {   // saved calibration -> ground picture (if shown) + prepared paint; none -> wait for the user
  const saved = JSON.parse(localStorage.getItem('twin:' + s.cam.name) || 'null');
  s.savedAt = localStorage.getItem('twin:' + s.cam.name);
  if (saved && saved.cam) {
    const go = () => { if (!FLEET.cams.has(s.i)) return; s.ptz = newPtz(); loadCamModel(saved, s); groundFor(s.cam, s.camP).catch(() => {}); };
    if (s.v.videoWidth) go(); else s.v.addEventListener('loadedmetadata', go, { once: true });
    return;
  }
}
function fleetDrop(i) {
  const s = FLEET.cams.get(i); if (!s) return;
  FLEET.cams.delete(i);
  s.show = false; buildProj(s);
  if (s.hls) s.hls.destroy();
  if (s.v) { s.v.removeAttribute('src'); s.v.load(); s.v.remove(); }
}
function fleetPick() {   // which cameras should be running now
  if (!CAMS || map.getZoom() < FLEET.ZOOM || !$('vCams').checked) return [];
  const b = map.getBounds(), c = map.getCenter(), k = Math.cos((c.lat * Math.PI) / 180), out = [];
  CAMS.forEach(([lo, la, kind], i) => {
    if (kind === 2 && lo >= b.getWest() && lo <= b.getEast() && la >= b.getSouth() && la <= b.getNorth()) out.push([((lo - c.lng) * k) ** 2 + (la - c.lat) ** 2, i]);
  });
  return out.sort((a, b2) => a[0] - b2[0]).slice(0, FLEET.MAX).map((x) => x[1]);
}
async function fleetUpdate() {
  const want = fleetPick(), now = Date.now();
  for (const i of want) {
    const s = FLEET.cams.get(i);
    if (s) { s.seen = now; continue; }
    const st = { i, seen: now, views: [], vi: -1, ptz: newPtz(), pins: [], layer: 'fleet' + i, show: false, msg: '' };
    FLEET.cams.set(i, st);
    try { st.cam = await fleetInfo(i); } catch (err) { FLEET.cams.delete(i); continue; }
    if (FLEET.cams.get(i) !== st || !st.cam.streamUrl) { FLEET.cams.delete(i); continue; }
    fleetVideo(st);
    if (A) fleetLoad(st); else st.needLoad = true;
  }
  for (const [i, s] of FLEET.cams) if (!want.includes(i) && now - s.seen > FLEET.KEEP) fleetDrop(i);
  fleetStat();
}
let fleetPtzK = 0;
function fleetTick() {   // once a second: queue work, keep shown/hidden right, follow PTZ moves
  if (!FLEET.cams.size) return;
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
  // PTZ watch: every camera once a second, spread over the second so the frame grabs don't land together
  const list = [...FLEET.cams.values()].filter((s) => s.camP && !s.inWin), n = list.length;
  list.forEach((s, j) => setTimeout(() => { if (FLEET.cams.get(s.i) === s) ptzTick(s).catch((err) => console.error(err)); }, (1000 * j) / Math.max(1, n)));
  fleetStat();
}
function fleetDraw() {   // every animation frame (twinui.js loop): new video frames onto the shown ground pictures
  if (!fleetAll()) return;
  for (const s of FLEET.cams.values()) if (s.show && s.proj) drawProj(s, s.v);
}
function fleetStat() {
  const el = $('fleetStat'); if (!el) return;
  const all = [...FLEET.cams.values()].filter((s) => s.cam), cal = all.filter((s) => s.camP).length, shown = all.filter((s) => s.show).length;
  el.textContent = !all.length ? (map.getZoom() < FLEET.ZOOM ? '    Zoom in to start the cameras in view.' : '    No live cameras in view.')
    : `    ${all.length} running, ${cal} calibrated` + (cal < all.length ? ' (open one to help calibrate it)' : '') + (fleetAll() ? `, ${shown} on the map` : '');
}
let fleetT = null;
mapReady.then(() => {
  map.on('moveend', () => { clearTimeout(fleetT); fleetT = setTimeout(() => fleetUpdate().catch((err) => console.error(err)), 400); });
  $('vProjAll').onchange = fleetTick;   // (the View menu toggles through onchange)
  setInterval(fleetTick, 1000);
});
