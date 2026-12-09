// Night-metric discrimination test for traffic98 autodetect (camera 22163, Main St & University Dr).
// Loads a dumped frame + ground features, sweeps yaw/pitch/zoom, prints where each metric variant's cost
// is lowest, so we can see whether the current metric's minimum is the true aim or a clutter-locked fake.
const fs = require('fs');
const path = require('path');
const SB = 'C:/Users/godis/projects/traffic98/sandbox';
const LCmod = require(path.join(SB, 'linecal.js'));
const { videoFeatures, features, prepVideo, lineSetup, lineCost, lineFit, sobel, distT } = LCmod;
const gray = (rgba, n) => { const g = new Float32Array(n); for (let i = 0; i < n; i++) g[i] = 0.3 * rgba[4 * i] + 0.59 * rgba[4 * i + 1] + 0.11 * rgba[4 * i + 2]; return g; };
const boxMean = (g, W, H, r) => { const S = new Float64Array((W + 1) * (H + 1)), out = new Float32Array(W * H); for (let y = 0; y < H; y++) { let row = 0; for (let x = 0; x < W; x++) { row += g[y * W + x]; S[(y + 1) * (W + 1) + x + 1] = S[y * (W + 1) + x + 1] + row; } } for (let y = 0; y < H; y++) { const y0 = Math.max(0, y - r), y1 = Math.min(H, y + r + 1); for (let x = 0; x < W; x++) { const x0 = Math.max(0, x - r), x1 = Math.min(W, x + r + 1); out[y * W + x] = (S[y1 * (W + 1) + x1] - S[y0 * (W + 1) + x1] - S[y1 * (W + 1) + x0] + S[y0 * (W + 1) + x0]) / ((x1 - x0) * (y1 - y0)); } } return out; };

const D = Math.PI / 180;
const d = JSON.parse(fs.readFileSync(process.argv[2] || 'night22163.json', 'utf8'));
const rgba = new Uint8ClampedArray(Buffer.from(d.rgba, 'base64'));
const { W, H, top } = d;
const G = d.G.map((p) => [p[0], p[1]]);
const camP = d.camP;

// --- feature variants ---
const g = gray(rgba, W * H);
const m = boxMean(g, W, H, 4), Gs = sobel(g, W, H);
const gs = []; for (let i = 0; i < Gs.length; i += 7) gs.push(Gs[i]); gs.sort((a, b) => a - b);
const q = (p) => gs[Math.floor(p * (gs.length - 1))];
let mean = 0; for (let i = 0; i < g.length; i++) mean += g[i]; mean /= g.length;
console.log(`frame ${W}x${H} mean=${mean.toFixed(1)} q88=${q(0.88).toFixed(1)} q97=${q(0.97).toFixed(1)} q99=${q(0.99).toFixed(1)} top=${top}`);

const mkF = (o) => {
  const tg = Math.max(o.minEdge || 0, q(o.edgeQ != null ? o.edgeQ : 0.88));
  const F = new Uint8Array(W * H);
  for (let y = top; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    F[i] = (g[i] - m[i] > (o.paint || 14) && g[i] > 150) ? 1 : (Gs[i] >= tg ? 2 : 0);
  }
  return F;
};
const Vcur = prepVideo(mkF({}), W, H);
const Vnight = prepVideo(mkF({ edgeQ: 0.97, minEdge: 30 }), W, H);
const Vpaint = prepVideo(mkF({ edgeQ: 1.1, paint: 10 }), W, H);   // edges effectively off
const cnt = (V) => { let a = 0, b = 0; for (let i = 0; i < V.F.length; i++) { if (V.F[i] === 1) a++; if (V.F[i]) b++; } return { paint: a, all: b, pts: V.pts.length }; };
console.log('cur', cnt(Vcur), 'night', cnt(Vnight), 'paint', cnt(Vpaint));

const Scur = lineSetup(G, Vcur, camP.x, camP.y);
const Snight = lineSetup(G, Vnight, camP.x, camP.y);
const Spaint = lineSetup(G, Vpaint, camP.x, camP.y);
const full = (S) => ({ ...S, ...S.full });

const score = (S, p, cap = 6) => { const parts = {}; const c = lineCost(p, full(S), cap, parts); return { c: +c.toFixed(3), fit: +lineFit(p, S).toFixed(2), ...parts }; };

console.log('camP score cur', score(Scur, camP), 'night', score(Snight, camP), 'paint', score(Spaint, camP));

// --- coarse sweep: yaw x pitch at camP zoom ---
const sweep = (S) => {
  const res = [];
  for (let dy = -180; dy <= 180; dy += 5) for (let dp = -10; dp <= 15; dp += 5) {
    const p = { ...camP, yaw: camP.yaw + dy * D, pitch: Math.max(0.02, camP.pitch + dp * D) };
    const parts = {}; const c = lineCost(p, full(S), 12);
    res.push({ dy, dp, c });
  }
  res.sort((a, b) => a.c - b.c);
  return res.slice(0, 12);
};
console.log('cur best:', JSON.stringify(sweep(Scur)));
console.log('night best:', JSON.stringify(sweep(Snight)));
console.log('paint best:', JSON.stringify(sweep(Spaint)));