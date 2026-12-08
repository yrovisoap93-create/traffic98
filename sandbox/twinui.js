// Traffic98 camera twin, browser side (engine pieces live in twin.js).
// 1. Calibrate. Auto (one click, runs by itself when an uncalibrated camera opens over the simulated area): watch
//    the traffic ~45-90 s, then work out the camera (autocal.js, in a Web Worker). Then the map's road lines are drawn
//    on the video with grab dots: drag a dot onto the real paint and the whole camera refits so every line follows.
//    Manual fallback: click a spot in the picture, then the same spot on the map; 4+ pairs (6 is better).
// 2. The picture is warped onto the ground in its true place (WebGL, drawn under the roads and cars).
// 3. Start twin: a car detector runs on the live picture in this browser (COCO-SSD, TensorFlow.js, nothing
//    leaves the machine, no frame is stored). Detected cars are tracked, become sim cars inside the view, and
//    carry on as normal sim cars with the same speed and direction when they leave it.
// Uses the page's globals: map, A, S, L (live data), $, esc, toXYp, osmLonLat, FC, simSpeed.

// fixed markup constants below (no data in them), so insertAdjacentHTML is safe here
document.querySelector('#cam .window-body').insertAdjacentHTML('beforeend', `
  <div class="btns" style="margin-top:4px">
    <button id="twAuto" title="Watch the traffic for about a minute and work out where the camera is looking">Auto calibrate</button>
    <button id="twAlign" disabled title="Show the map's road lines on the video; drag a dot onto the real paint to line them up">Line up...</button>
    <button id="twCal" title="Match spots in the picture to the map by hand (fallback)">Points...</button>
    <button id="twGo" disabled title="Track the cars in the video and put them in the simulation">Start twin</button>
  </div>
  <p class="note" id="twAutoMsg" hidden></p>
  <div id="twAlignBox" hidden>
    <p class="note">Drag a dot until its lines sit on the road paint in the video (lane lines, curbs, stop bars). Green = pinned; right-click a green dot to free it.</p>
    <div class="btns"><button id="twPinClr">Reset dots</button><button id="twAlignDone">Done</button></div>
  </div>
  <div id="twCalBox" hidden>
    <p class="note" id="twMsg"></p>
    <div class="btns"><button id="twUndo">Undo point</button><button id="twClear">Clear all</button><button id="twDone">Done</button></div>
  </div>
  <div class="row" style="margin-top:4px"><label for="twOp">Video on map</label>
    <input type="range" id="twOp" min="0" max="100" value="75" style="flex:1"></div>`);
$('camV').insertAdjacentHTML('afterend', '<canvas id="twOv" style="position:absolute;pointer-events:none"></canvas>');
$('camV').parentElement.style.position = 'relative';

let TW = null;            // running twin (twin.js state)
const tw = { cam: null, pairs: [], pend: null, fit: null, view: null, calib: false, gl: null, model: null, dets: [], busy: false,
  camP: null, autoP: null, pins: [], align: false, lines: [], dots: [], drag: null, run: 0 };

// ---------- picture <-> video pixels ----------
function vidRect() {   // where the picture is drawn inside the <video> box (object-fit: contain)
  const v = $('camV'), W = v.videoWidth || 640, H = v.videoHeight || 480, bw = v.clientWidth, bh = v.clientHeight;
  const k = Math.min(bw / W, bh / H);
  return { W, H, k, ox: (bw - W * k) / 2, oy: (bh - H * k) / 2 };
}
$('camV').addEventListener('click', (e) => {
  if (!tw.calib) return;
  const r = vidRect(), u = (e.offsetX - r.ox) / r.k, v = (e.offsetY - r.oy) / r.k;
  if (u < 0 || v < 0 || u > r.W || v > r.H) return;
  tw.pend = [u, v];
  calMsg();
});
map.on('click', (e) => {
  if (!tw.calib || !tw.pend) return;
  const g = toXYp(e.lngLat.lng, e.lngLat.lat);
  tw.pairs.push({ img: tw.pend, gnd: [g.x, g.y], ll: [e.lngLat.lng, e.lngLat.lat] });
  tw.pend = null;
  refit();
});

function calMsg() {
  const n = tw.pairs.length;
  let m = tw.pend ? `Point ${n + 1}: now click the SAME spot on the map.`
    : `Point ${n + 1}: click a spot on the ground in the picture (lane-line end, stop bar corner, curb corner).`;
  if (n < 4) m += ` ${4 - n} more needed.`;
  else if (tw.fit) m += ` Fit error ${tw.fit.rms.toFixed(1)} m (worst ${Math.max(...tw.fit.err).toFixed(1)} m)` +
    (tw.fit.rms > 3 ? ' - too loose, check or undo the worst points.' : n < 6 ? ' - 6+ points spread out is better.' : ' - good.');
  $('twMsg').textContent = m;
}

function refit() {
  tw.camP = tw.autoP = null; tw.pins = []; showAlign(false);   // hand-clicked points replace the auto camera
  tw.fit = tw.pairs.length >= 4 ? fitHomography(tw.pairs) : null;
  if (tw.fit) {
    const r = vidRect();
    tw.view = { Hi: tw.fit.Hi, W: r.W, H: r.H, cut: horizonCut(tw.fit, r.W, r.H) };
    localStorage.setItem('twin:' + tw.cam.name, JSON.stringify({ pairs: tw.pairs.map((p) => ({ img: p.img, ll: p.ll })), W: r.W, H: r.H }));
  } else tw.view = null;
  $('twGo').disabled = !tw.view || !!TW;
  drawCalPts(); buildProj(); calMsg();
}
// rows near the horizon map to huge, wrong ground distances: only trust the picture up to ~150 m from its bottom
function horizonCut(fit, W, H) {
  const base = applyH(fit.H, W / 2, H - 1);
  for (let v = 0; v < H; v += 2) {
    const g = applyH(fit.H, W / 2, v);
    if (g.w > 0 && Math.hypot(g.x - base.x, g.y - base.y) < 150) return v;
  }
  return H;
}
function drawCalPts() {
  map.getSource('twPts').setData(FC(tw.pairs.map((p, i) => ({ type: 'Feature', properties: { i },
    geometry: { type: 'Point', coordinates: p.ll } }))));
}

// ---------- overlay on the video: calibration points, detections ----------
function drawOverlay() {
  const ov = $('twOv'), v = $('camV'), r = vidRect();
  ov.style.left = v.offsetLeft + 'px'; ov.style.top = v.offsetTop + 'px';
  if (ov.width !== v.clientWidth) ov.width = v.clientWidth;
  if (ov.height !== v.clientHeight) ov.height = v.clientHeight;
  const c = ov.getContext('2d');
  c.clearRect(0, 0, ov.width, ov.height);
  const P = (u, w) => [r.ox + u * r.k, r.oy + w * r.k];
  c.font = 'bold 11px sans-serif'; c.lineWidth = 2;
  if (tw.calib || !TW) {
    tw.pairs.forEach((p, i) => {
      const [x, y] = P(...p.img);
      c.strokeStyle = '#ff0'; c.beginPath(); c.arc(x, y, 5, 0, 7); c.stroke();
      c.fillStyle = '#ff0'; c.fillText(String(i + 1), x + 6, y - 6);
      if (tw.fit) {   // where the fit puts the map point: should sit on the yellow circle
        const q = applyH(tw.fit.Hi, p.gnd[0], p.gnd[1]), [qx, qy] = P(q.x, q.y);
        c.strokeStyle = '#0ff'; c.beginPath(); c.moveTo(qx - 4, qy); c.lineTo(qx + 4, qy); c.moveTo(qx, qy - 4); c.lineTo(qx, qy + 4); c.stroke();
      }
    });
    if (tw.pend) { const [x, y] = P(...tw.pend); c.strokeStyle = '#f0f'; c.beginPath(); c.arc(x, y, 6, 0, 7); c.stroke(); }
  }
  if (tw.camP && tw.align) drawLines(c, P);
  if (tw.view && tw.view.cut > 0) { c.fillStyle = 'rgba(0,0,0,0.35)'; c.fillRect(0, 0, ov.width, r.oy + tw.view.cut * r.k); }
  for (const d of tw.dets) {
    const [x, y] = P(d.bx, d.by);
    c.strokeStyle = d.ok ? '#00e5ff' : '#888'; c.strokeRect(x, y, d.bw * r.k, d.bh * r.k);
  }
}

// ---------- auto calibration (one click) ----------
const autoMsg = (m) => { $('twAutoMsg').hidden = !m; $('twAutoMsg').textContent = m || ''; };
function camInArea(c) {
  const b = A && A.base && A.base.bbox;
  return !!(b && S && c && isFinite(c.lat) && isFinite(c.lon) && c.lat > b[0] && c.lat < b[2] && c.lon > b[1] && c.lon < b[3]);
}
async function autoCal() {
  const c = tw.cam;
  if (!c) return;
  if (!camInArea(c)) return autoMsg('Auto calibrate needs this camera inside the simulated area: move the map over it, press "Simulate this view", then press Auto calibrate.');
  const run = ++tw.run, alive = () => tw.run === run && tw.cam === c, v = $('camV');
  stopTwin(); tw.calib = false; $('twCalBox').hidden = true; showAlign(false);
  tw.autoBusy = true; $('twAuto').textContent = 'Cancel';
  try {
    for (let i = 0; i < 100 && v.readyState < 2; i++) { autoMsg('Waiting for the video...'); await new Promise((ok) => setTimeout(ok, 200)); if (!alive()) return; }
    if (v.readyState < 2) return autoMsg("The video isn't playing, so there's nothing to calibrate from.");
    await getModel();
    if (!alive()) return;
    // watch: at least 45 s, then until 25 cars have been followed, at most 90 s
    const frames = [], t0 = performance.now() / 1000, W = v.videoWidth, H = v.videoHeight;
    let n = 0;
    for (;;) {
      const t = performance.now() / 1000 - t0, f0 = performance.now();
      if (t >= 90 || (t >= 45 && n >= 25)) break;
      let preds = [];
      if (!v.paused) try { preds = await tw.model.detect(v, 40, 0.3); } catch (err) { console.error(err); }
      if (!alive()) { tw.dets = []; return; }
      const dets = []; tw.dets = [];
      for (const q of preds) {
        if (!VEH.has(q.class)) continue;
        const [bx, by, bw, bh] = q.bbox;
        tw.dets.push({ bx, by, bw, bh, ok: true });
        if (bh > H * 0.6) continue;
        dets.push({ u: bx + bw / 2, v: by + bh * 0.85, bu: bx + bw / 2, vb: by + bh, bw, bh, cls: q.class === 'car' ? 'car' : q.class });
      }
      frames.push({ t, dets });
      if (frames.length % 6 === 0) n = linkTracks(frames, W).length;
      autoMsg(`Auto calibrate: watching the traffic, ${Math.round(t)} s - ${n} cars followed so far (about 45-90 s).`);
      await new Promise((ok) => setTimeout(ok, Math.max(0, 160 - (performance.now() - f0))));
    }
    tw.dets = [];
    const obs = linkTracks(frames, W), g = toXYp(c.lon, c.lat);
    autoMsg(`Auto calibrate: ${obs.length} cars followed. Working out the camera angle (up to ~1 min)...`);
    const ids = {};
    for (const e of A.net.list) ids[e.id] = 1;
    const net = { edges: ids, list: A.net.list.filter((e) => e.pts.some(([x, y]) => Math.hypot(x - g.x, y - g.y) < 320)).map((e) => ({ id: e.id, pts: e.pts, nl: e.nl })) };
    const res = await new Promise((ok) => {
      const wk = new Worker('autocalw.js');
      wk.onmessage = (m) => { wk.terminate(); ok(m.data); };
      wk.onerror = (err) => { wk.terminate(); ok({ ok: false, error: err.message || 'worker failed' }); };
      tw.worker = wk;
      wk.postMessage({ net, cam: { x: g.x, y: g.y }, obs, W, H });
    });
    tw.worker = null;
    if (!alive()) return;
    if (!res.ok) return autoMsg('Auto calibrate failed: ' + res.error);
    if (!res.r) { autoMsg('Not enough moving traffic was seen to work out the camera. Try again when the road is busier, or use Points... to calibrate by hand.'); return; }
    tw.pairs = []; tw.autoP = res.r.p; tw.pins = [];
    setCamModel(res.r.p, W, H);
    pickDots();
    showAlign(true);
    autoMsg(res.r.ambiguous || res.r.onLane < 0.8
      ? `Not sure about this one (${Math.round(res.r.onLane * 100)}% of cars landed in a lane${res.r.ambiguous ? ', and another camera angle fits almost as well' : ''}). Check the lines against the road paint and drag dots to fix.`
      : `Done: ${Math.round(res.r.onLane * 100)}% of ${res.r.cars} cars landed in a lane. If a line is off the paint, drag its dot onto it.`);
  } catch (err) { if (alive()) autoMsg('Auto calibrate failed: ' + err.message); }
  finally { if (tw.run === run) { tw.autoBusy = false; $('twAuto').textContent = 'Auto calibrate'; } }
}
function cancelAuto() { tw.run++; tw.autoBusy = false; if (tw.worker) { tw.worker.terminate(); tw.worker = null; } tw.dets = []; $('twAuto').textContent = 'Auto calibrate'; }

// camera parameters -> the picture/ground mapping everything else uses (same shape as a fitted homography)
function setCamModel(p, W, H, save = true) {
  tw.camP = p;
  const Hi = camHi(p, W, H), Hm = twInv(Hi);
  tw.fit = { H: Hm, Hi, rms: 0, err: [0], model: true };
  tw.view = { Hi, W, H, cut: horizonCut(tw.fit, W, H) };
  if (save && tw.cam) {
    const LL = (q) => { const [lon, lat] = osmLonLat(A.proj, q.x, q.y); return { ...q, x: undefined, y: undefined, lon, lat }; };
    localStorage.setItem('twin:' + tw.cam.name, JSON.stringify({ cam: LL(p), auto: tw.autoP ? LL(tw.autoP) : null,
      pins: tw.pins.map((q) => ({ img: q.img, ll: osmLonLat(A.proj, q.gnd[0], q.gnd[1]) })), W, H }));
  }
  $('twGo').disabled = !!TW;
  $('twAlign').disabled = false;
  buildLines(); buildProj();
}
function loadCamModel(saved) {
  const XY = (q) => { if (!q) return null; const g = toXYp(q.lon, q.lat); return { x: g.x, y: g.y, h: q.h, yaw: q.yaw, pitch: q.pitch, f: q.f, roll: q.roll || 0 }; };
  tw.autoP = XY(saved.auto);
  tw.pins = (saved.pins || []).map((q) => { const g = toXYp(q.ll[0], q.ll[1]); return { img: q.img, gnd: [g.x, g.y] }; });
  setCamModel(XY(saved.cam), saved.W, saved.H, false);
  pickDots();
}

// ---------- line-up: the map's road lines drawn on the video, with grab dots ----------
function showAlign(on) {
  tw.align = !!(on && tw.camP); $('twAlignBox').hidden = !tw.align;
  $('twOv').style.pointerEvents = tw.align ? 'auto' : 'none'; $('twOv').style.cursor = tw.align ? 'grab' : '';
  if (tw.align) { tw.calib = false; $('twCalBox').hidden = true; $('cam').style.width = '660px'; fitOnScreen($('cam')); }
  else if (!tw.calib) $('cam').style.width = '372px';
}
// curb lines (solid white), lane lines (dashed), center lines of two-way roads (yellow), in ground meters
function buildLines() {
  tw.lines = [];
  const p = tw.camP; if (!p || !A || !A.net) return;
  const LANE = AC.LANE, net = A.net;
  const offLine = (pts, off) => pts.map((q, i) => {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)], dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1;
    return [q[0] + (dy / L) * off, q[1] - (dx / L) * off];   // + = right of travel
  });
  for (const e of net.list) {
    if (!e.pts.some(([x, y]) => Math.hypot(x - p.x, y - p.y) < 170)) continue;
    const two = /[fr]$/.test(e.id) && net.edges[e.id.slice(0, -1) + (e.id.endsWith('f') ? 'r' : 'f')], nl = e.nl || 1;
    if (two) {
      if (e.id.endsWith('f')) tw.lines.push({ k: 'c', pts: e.pts });
      tw.lines.push({ k: 'e', pts: offLine(e.pts, nl * LANE) });
      for (let i = 1; i < nl; i++) tw.lines.push({ k: 'l', pts: offLine(e.pts, i * LANE) });
    } else {
      tw.lines.push({ k: 'e', pts: offLine(e.pts, (-nl * LANE) / 2) }, { k: 'e', pts: offLine(e.pts, (nl * LANE) / 2) });
      for (let i = 1; i < nl; i++) tw.lines.push({ k: 'l', pts: offLine(e.pts, (-nl * LANE) / 2 + i * LANE) });
    }
  }
  // densify (2 m) so lines clip cleanly at the picture edge / behind the camera
  for (const ln of tw.lines) {
    const out = [];
    for (let i = 0; i + 1 < ln.pts.length; i++) {
      const [ax, ay] = ln.pts[i], [bx, by] = ln.pts[i + 1], n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 2));
      for (let k = 0; k < n; k++) out.push([ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n]);
    }
    out.push(ln.pts[ln.pts.length - 1]); ln.pts = out;
  }
}
// grab dots: junction centers and curb points near corners, spread over the picture (max 8), plus every pinned dot
function pickDots() {
  const p = tw.camP; tw.dots = tw.pins.map((q) => q.gnd);
  if (!p || !tw.view) return;
  const V = tw.view, cand = [];
  for (const j of A.net.junctions || []) { const n = A.net.nodes[j]; if (n) cand.push([n.x, n.y]); }
  for (const ln of tw.lines) if (ln.k === 'e') for (const i of [6, 15]) { if (ln.pts.length > 2 * i) cand.push(ln.pts[i], ln.pts[ln.pts.length - 1 - i]); }
  const vis = cand.map((g) => ({ g, m: camProj(p, V.W, V.H, g[0], g[1], 0) }))
    .filter(({ g, m }) => m && m.u > 15 && m.u < V.W - 15 && m.v > V.cut + 10 && m.v < V.H - 8 && Math.hypot(g[0] - p.x, g[1] - p.y) < 160);
  const pick = tw.dots.map((g) => camProj(p, V.W, V.H, g[0], g[1], 0)).filter(Boolean);
  while (tw.dots.length < 8 && vis.length) {
    let bi = -1, bd = -1;
    vis.forEach((c, i) => { const d = pick.length ? Math.min(...pick.map((q) => Math.hypot(q.u - c.m.u, q.v - c.m.v))) : c.m.v; if (d > bd) { bd = d; bi = i; } });
    if (bd < 35) break;
    const c = vis.splice(bi, 1)[0]; tw.dots.push(c.g); pick.push(c.m);
  }
}
function drawLines(c, P) {
  const p = tw.camP, V = tw.view; if (!p || !V) return;
  const sty = { e: ['#fff', []], l: ['rgba(255,255,255,0.8)', [6, 6]], c: ['#ffd400', []] };
  c.lineWidth = 1.5;
  for (const ln of tw.lines) {
    c.strokeStyle = sty[ln.k][0]; c.setLineDash(sty[ln.k][1]); c.beginPath();
    let on = false;
    for (const g of ln.pts) {
      const m = Math.hypot(g[0] - p.x, g[1] - p.y) < 170 && camProj(p, V.W, V.H, g[0], g[1], 0);
      if (!m || m.v < V.cut) { on = false; continue; }
      const [x, y] = P(m.u, m.v);
      if (on) c.lineTo(x, y); else c.moveTo(x, y);
      on = true;
    }
    c.stroke();
  }
  c.setLineDash([]); c.lineWidth = 2;
  for (const g of tw.dots) {
    const m = camProj(p, V.W, V.H, g[0], g[1], 0); if (!m) continue;
    const [x, y] = P(m.u, m.v), pinned = tw.pins.some((q) => q.gnd === g);
    c.fillStyle = pinned ? '#2f2' : 'rgba(255,230,0,0.35)'; c.strokeStyle = pinned ? '#060' : '#000';
    c.beginPath(); c.arc(x, y, 7, 0, 7); c.fill(); c.stroke();
    c.strokeStyle = pinned ? '#2f2' : '#ff0'; c.beginPath(); c.arc(x, y, 9, 0, 7); c.stroke();
  }
}
const ovPx = (e) => { const r = vidRect(); return [(e.offsetX - r.ox) / r.k, (e.offsetY - r.oy) / r.k]; };
function dotAt(e) {
  const r = vidRect(), [u, v] = ovPx(e), p = tw.camP, V = tw.view;
  let best = null, bd = 14 / r.k;
  for (const g of tw.dots) { const m = camProj(p, V.W, V.H, g[0], g[1], 0); const d = m ? Math.hypot(m.u - u, m.v - v) : 1e9; if (d < bd) { bd = d; best = g; } }
  return best;
}
function refitPins() {   // every fit starts from the auto camera, so the order the dots were dragged in doesn't matter
  const base = tw.autoP || tw.camP;
  return pinFit(base, tw.pins, tw.view.W, tw.view.H);
}
$('twOv').addEventListener('pointerdown', (e) => {
  if (!tw.align || e.button !== 0) return;
  const g = dotAt(e); if (!g) return;
  e.preventDefault(); $('twOv').setPointerCapture(e.pointerId); $('twOv').style.cursor = 'grabbing';
  tw.pins = tw.pins.filter((q) => q.gnd !== g);
  tw.drag = { g, pin: { gnd: g, img: ovPx(e) } };
  tw.pins.push(tw.drag.pin);
});
$('twOv').addEventListener('pointermove', (e) => {
  if (tw.drag) { tw.drag.pin.img = ovPx(e); tw.camP = refitPins(); }   // ~2 ms: the lines follow the mouse
  else if (tw.align) $('twOv').style.cursor = dotAt(e) ? 'grab' : 'default';
});
$('twOv').addEventListener('pointerup', () => {
  if (!tw.drag) return;
  tw.drag = null; $('twOv').style.cursor = 'grab';
  setCamModel(tw.camP, tw.view.W, tw.view.H);   // rebuild the ground picture + save
  autoMsg(`Lined up with ${tw.pins.length} pinned dot${tw.pins.length === 1 ? '' : 's'}. Saved for this camera.`);
});
$('twOv').addEventListener('contextmenu', (e) => {
  if (!tw.align) return;
  e.preventDefault();
  const g = dotAt(e); if (!g || !tw.pins.some((q) => q.gnd === g)) return;
  tw.pins = tw.pins.filter((q) => q.gnd !== g);
  setCamModel(refitPins(), tw.view.W, tw.view.H);
});
$('twAuto').onclick = () => (tw.autoBusy ? (cancelAuto(), autoMsg('Auto calibrate cancelled.')) : autoCal());
$('twAlign').onclick = () => showAlign(!tw.align);
$('twAlignDone').onclick = () => showAlign(false);
$('twPinClr').onclick = () => { if (!tw.autoP) return; tw.pins = []; setCamModel(tw.autoP, tw.view.W, tw.view.H); pickDots(); autoMsg('Back to the auto calibration.'); };

// ---------- the picture laid on the ground (WebGL warp into a MapLibre canvas source) ----------
const VS = 'attribute vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }';
const FSH = `precision highp float;
uniform sampler2D tex; uniform mat3 Hi; uniform vec4 box; uniform vec2 cs; uniform vec3 img; uniform float op;
void main(){
  vec2 f = gl_FragCoord.xy / cs;
  vec3 g = vec3(box.x + f.x * (box.z - box.x), box.y + f.y * (box.w - box.y), 1.0);
  vec3 q = Hi * g;
  if (q.z <= 0.0) discard;
  vec2 uv = q.xy / q.z;
  if (uv.x < 0.0 || uv.y < img.z || uv.x > img.x || uv.y > img.y) discard;
  gl_FragColor = vec4(texture2D(tex, uv / img.xy).rgb, 1.0) * op;
}`;
function buildProj() {
  if (map.getLayer('twProj')) map.removeLayer('twProj');
  if (map.getSource('twProj')) map.removeSource('twProj');
  if (!tw.view) return;
  const V = tw.view, H = tw.fit.H;
  // ground footprint of the trusted part of the picture, as an axis-aligned box in local meters
  const pts = [[0, V.cut], [V.W, V.cut], [V.W, V.H], [0, V.H], [V.W / 2, V.cut]].map(([u, v]) => applyH(H, u, v)).filter((g) => g.w > 0);
  const xs = pts.map((g) => g.x), ys = pts.map((g) => g.y);
  const box = [Math.min(...xs) - 2, Math.min(...ys) - 2, Math.max(...xs) + 2, Math.max(...ys) + 2];
  const cv = document.createElement('canvas'), sz = 1024, ar = (box[2] - box[0]) / (box[3] - box[1]);
  cv.width = ar >= 1 ? sz : Math.round(sz * ar); cv.height = ar >= 1 ? Math.round(sz / ar) : sz;
  const gl = cv.getContext('webgl', { premultipliedAlpha: true, preserveDrawingBuffer: true });
  const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o; };
  const pr = gl.createProgram();
  gl.attachShader(pr, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FSH)); gl.linkProgram(pr); gl.useProgram(pr);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const ap = gl.getAttribLocation(pr, 'p'); gl.enableVertexAttribArray(ap); gl.vertexAttribPointer(ap, 2, gl.FLOAT, false, 0, 0);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
  const Hi = V.Hi;   // row-major 3x3 -> GLSL column-major
  gl.uniformMatrix3fv(gl.getUniformLocation(pr, 'Hi'), false, [Hi[0], Hi[3], Hi[6], Hi[1], Hi[4], Hi[7], Hi[2], Hi[5], Hi[8]]);
  gl.uniform4fv(gl.getUniformLocation(pr, 'box'), box);
  gl.uniform2fv(gl.getUniformLocation(pr, 'cs'), [cv.width, cv.height]);
  gl.uniform3fv(gl.getUniformLocation(pr, 'img'), [V.W, V.H, V.cut]);
  tw.gl = { gl, cv, uOp: gl.getUniformLocation(pr, 'op') };
  const ll = (x, y) => osmLonLat(A.proj, x, y);
  map.addSource('twProj', { type: 'canvas', canvas: cv, animate: true,
    coordinates: [ll(box[0], box[3]), ll(box[2], box[3]), ll(box[2], box[1]), ll(box[0], box[1])] });
  map.addLayer({ id: 'twProj', type: 'raster', source: 'twProj', paint: { 'raster-fade-duration': 0 } }, 'roads');
}
function drawProj() {
  const G = tw.gl, v = $('camV');
  if (!G || v.readyState < 2) return;
  const gl = G.gl;
  try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, v); }
  catch (err) { $('camS').textContent = 'Cannot lay this video on the map: ' + err.message; tw.gl = null; return; }
  gl.viewport(0, 0, G.cv.width, G.cv.height);
  gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
  gl.uniform1f(G.uOp, $('twOp').value / 100);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}

// ---------- detector + twin ----------
function loadScript(src) {
  return new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => no(new Error('could not load ' + src)); document.head.appendChild(s); });
}
async function getModel() {
  if (tw.model) return tw.model;
  $('camS').textContent = 'Loading the car detector (~6 MB, first time only)...';
  if (!window.tf) await loadScript('https://unpkg.com/@tensorflow/tfjs@4.22.0/dist/tf.min.js');
  if (!window.cocoSsd) await loadScript('https://unpkg.com/@tensorflow-models/coco-ssd@2.2.3/dist/coco-ssd.min.js');
  tw.model = await cocoSsd.load({ base: 'lite_mobilenet_v2' });
  return tw.model;
}
const VEH = new Set(['car', 'truck', 'bus', 'motorcycle']);
async function detectLoop(W) {
  const v = $('camV');
  while (TW === W) {
    const t0 = performance.now();
    if (v.readyState >= 2 && !v.paused && S) {
      const t = S.t, r = vidRect();
      let preds = [];
      try { preds = await tw.model.detect(v, 40, 0.25); } catch (err) { console.error(err); }
      if (TW !== W) break;
      tw.dets = []; const dets = [];
      for (const p of preds) {
        if (!VEH.has(p.class)) continue;
        const [bx, by, bw, bh] = p.bbox;
        // ground point = a bit above the box bottom (the bottom edge is the near bumper, not the middle of the car)
        const u = bx + bw / 2, w = by + bh * 0.85, ok = w > W.view.cut + 4 && bh < r.H * 0.6;
        tw.dets.push({ bx, by, bw, bh, ok });
        if (!ok) continue;
        const g = applyH(tw.fit.H, u, w);
        if (g.w > 0) dets.push({ x: g.x, y: g.y });
      }
      trackerUpdate(W.tracker, dets, t);
    }
    await new Promise((ok) => setTimeout(ok, Math.max(0, 150 - (performance.now() - t0))));
    tw.fps = 0.8 * (tw.fps || 0) + 0.2 * (1000 / (performance.now() - t0));   // real frames checked per second
  }
}
async function startTwin() {
  if (!tw.view || TW) return;
  // the camera's patch of ground has to be inside the simulated area
  const c = applyH(tw.fit.H, tw.view.W / 2, (tw.view.H + tw.view.cut) / 2), b = A.base.bbox;
  const [lon, lat] = osmLonLat(A.proj, c.x, c.y);
  if (lat < b[0] || lat > b[2] || lon < b[1] || lon > b[3]) {
    $('camS').textContent = 'This camera looks at roads outside the simulated area. Press "Simulate this view" over the camera first.';
    return;
  }
  try { await getModel(); } catch (err) { $('camS').textContent = 'Car detector failed to load: ' + err.message; return; }
  simSpeed = 1; $('speed').value = '1'; running = true; $('run').textContent = 'Pause';   // real time
  TW = createTwin(S, tw.view);
  tw.calib = false; $('twCalBox').hidden = true;
  $('twGo').textContent = 'Stop twin'; $('twGo').disabled = false;
  detectLoop(TW);
}
function stopTwin(keep = true) {
  if (!TW) return;
  if (keep && S && TW.S === S) twinStop(TW);   // tracked cars carry on as sim cars
  TW = null; tw.dets = [];
  $('twGo').textContent = 'Start twin'; $('twGo').disabled = !tw.view;
}
// called by the page's sim loop after every step
function twinStep() { if (TW && TW.S === S) twinSync(TW, S.t); }
function twinReset() { stopTwin(false); }
function twinStatus() {
  if (!TW) return;
  const live = Object.keys(TW.cars).length, st = TW.stats;
  $('camS').textContent = `Twin: ${live} real cars in view, ${st.released} handed to the sim, ${st.absorbed} sim cars replaced by the camera. ` +
    `Detector ${(tw.fps || 0).toFixed(1)} fps. Live view only - nothing is recorded.`;
}

// ---------- wiring ----------
function twinOpenCam(c) {   // called by openCam: load this camera's saved calibration, or work one out
  cancelAuto(); autoMsg('');
  stopTwin(); tw.cam = c; tw.pairs = []; tw.pend = null; tw.fit = null; tw.view = null; tw.calib = false;
  tw.camP = tw.autoP = null; tw.pins = []; tw.dots = []; tw.lines = []; showAlign(false); $('twAlign').disabled = true;
  $('twCalBox').hidden = true;
  const saved = JSON.parse(localStorage.getItem('twin:' + c.name) || 'null');
  if (saved && saved.cam && A) {
    const v = $('camV');
    if (v.videoWidth) loadCamModel(saved); else v.addEventListener('loadedmetadata', () => { if (tw.cam === c) loadCamModel(saved); }, { once: true });
    return;
  }
  if (!saved && camInArea(c)) { autoCal(); return; }   // first time this camera is opened over the sim: calibrate itself
  if (!saved) autoMsg('Not calibrated yet. To line it up automatically, press "Simulate this view" with the camera in it, then Auto calibrate.');
  if (saved && A) tw.pairs = saved.pairs.map((p) => { const g = toXYp(p.ll[0], p.ll[1]); return { img: p.img, ll: p.ll, gnd: [g.x, g.y] }; });
  const v = $('camV');
  if (tw.pairs.length >= 4) { if (v.videoWidth) refit(); else v.addEventListener('loadedmetadata', refit, { once: true }); }
  else { drawCalPts(); buildProj(); $('twGo').disabled = true; }
}
function twinCloseCam() { cancelAuto(); showAlign(false); tw.camP = null; stopTwin(); tw.cam = null; tw.view = null; tw.gl = null; buildProj(); map.getSource('twPts').setData(FC([])); }
$('twCal').onclick = () => {
  tw.calib = !tw.calib; $('twCalBox').hidden = !tw.calib;
  if (tw.calib) { showAlign(false); $('cam').style.width = '660px'; fitOnScreen($('cam')); stopTwin(); calMsg(); }
  else $('cam').style.width = '372px';
};
$('twDone').onclick = () => { tw.calib = false; $('twCalBox').hidden = true; $('cam').style.width = '372px'; };
$('twUndo').onclick = () => { if (tw.pend) tw.pend = null; else tw.pairs.pop(); refit(); };
$('twClear').onclick = () => { tw.pairs = []; tw.pend = null; refit(); };
$('twGo').onclick = () => (TW ? stopTwin() : startTwin());
const twLayers = () => {
  map.addSource('twPts', { type: 'geojson', data: FC([]) });
  map.addLayer({ id: 'twPts', type: 'circle', source: 'twPts',
    paint: { 'circle-radius': 6, 'circle-color': '#ffff00', 'circle-stroke-color': '#000', 'circle-stroke-width': 2, 'circle-pitch-alignment': 'map' } });
};
mapReady.then(twLayers);   // same moment map.html adds its own layers (not 'load', which waits for every aerial tile)
setInterval(twinStatus, 1000);
(function loop() { if (tw.cam) { drawProj(); drawOverlay(); } requestAnimationFrame(loop); })();
