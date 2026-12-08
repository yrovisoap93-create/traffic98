// Traffic98 camera twin, browser side (engine pieces live in twin.js).
// 1. Calibrate: click a spot in the camera picture, then the same spot on the map; 4+ pairs (6 is better).
// 2. The picture is warped onto the ground in its true place (WebGL, drawn under the roads and cars).
// 3. Start twin: a car detector runs on the live picture in this browser (COCO-SSD, TensorFlow.js, nothing
//    leaves the machine, no frame is stored). Detected cars are tracked, become sim cars inside the view, and
//    carry on as normal sim cars with the same speed and direction when they leave it.
// Uses the page's globals: map, A, S, L (live data), $, esc, toXYp, osmLonLat, FC, simSpeed.

// fixed markup constants below (no data in them), so insertAdjacentHTML is safe here
document.querySelector('#cam .window-body').insertAdjacentHTML('beforeend', `
  <div class="btns" style="margin-top:4px">
    <button id="twCal" title="Match spots in the picture to the map so the video can be laid on the ground">Calibrate...</button>
    <button id="twGo" disabled title="Track the cars in the video and put them in the simulation">Start twin</button>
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
const tw = { cam: null, pairs: [], pend: null, fit: null, view: null, calib: false, gl: null, model: null, dets: [], busy: false };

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
  if (tw.view && tw.view.cut > 0) { c.fillStyle = 'rgba(0,0,0,0.35)'; c.fillRect(0, 0, ov.width, r.oy + tw.view.cut * r.k); }
  for (const d of tw.dets) {
    const [x, y] = P(d.bx, d.by);
    c.strokeStyle = d.ok ? '#00e5ff' : '#888'; c.strokeRect(x, y, d.bw * r.k, d.bh * r.k);
  }
}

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
function twinOpenCam(c) {   // called by openCam: load this camera's saved calibration
  stopTwin(); tw.cam = c; tw.pairs = []; tw.pend = null; tw.fit = null; tw.view = null; tw.calib = false;
  $('twCalBox').hidden = true;
  const saved = JSON.parse(localStorage.getItem('twin:' + c.name) || 'null');
  if (saved && A) tw.pairs = saved.pairs.map((p) => { const g = toXYp(p.ll[0], p.ll[1]); return { img: p.img, ll: p.ll, gnd: [g.x, g.y] }; });
  const v = $('camV');
  if (tw.pairs.length >= 4) { if (v.videoWidth) refit(); else v.addEventListener('loadedmetadata', refit, { once: true }); }
  else { drawCalPts(); buildProj(); $('twGo').disabled = true; }
}
function twinCloseCam() { stopTwin(); tw.cam = null; tw.view = null; tw.gl = null; buildProj(); map.getSource('twPts').setData(FC([])); }
$('twCal').onclick = () => {
  tw.calib = !tw.calib; $('twCalBox').hidden = !tw.calib;
  if (tw.calib) { $('cam').style.width = '660px'; fitOnScreen($('cam')); stopTwin(); calMsg(); }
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
