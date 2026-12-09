// For candidate poses, fraction of aerial ground points projecting within tol px of a video PAINT pixel
// (g-m>14 & g>150, the metric's paint mask). The true pose maximizes this. Also edge-only hit rate.
const fs = require('fs');
const path = require('path');
const SB = 'C:/Users/godis/projects/traffic98/sandbox';
const LCmod = require(path.join(SB, 'linecal.js'));
const { camProj } = globalThis;
const D = Math.PI / 180;
const d = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const rgba = new Uint8ClampedArray(Buffer.from(d.rgba, 'base64'));
const { W, H, top } = d;
const n = W * H;
const g = new Float32Array(n);
for (let i = 0; i < n; i++) g[i] = 0.3 * rgba[4 * i] + 0.59 * rgba[4 * i + 1] + 0.11 * rgba[4 * i + 2];
const r = 4, S = new Float64Array((W + 1) * (H + 1));
for (let y = 0; y < H; y++) { let row = 0; for (let x = 0; x < W; x++) { row += g[y * W + x]; S[(y + 1) * (W + 1) + x + 1] = S[y * (W + 1) + x + 1] + row; } }
const m = new Float32Array(n);
for (let y = 0; y < H; y++) { const y0 = Math.max(0, y - r), y1 = Math.min(H, y + r + 1); for (let x = 0; x < W; x++) { const x0 = Math.max(0, x - r), x1 = Math.min(W, x + r + 1); m[y * W + x] = (S[y1 * (W + 1) + x1] - S[y0 * (W + 1) + x1] - S[y1 * (W + 1) + x0] + S[y0 * (W + 1) + x0]) / ((x1 - x0) * (y1 - y0)); } }
// paint mask + distance transform (to nearest paint pixel)
const F = new Uint8Array(n);
for (let y = top; y < H; y++) for (let x = 0; x < W; x++) { const i = y * W + x; if (g[i] - m[i] > 14 && g[i] > 150) F[i] = 1; }
const dt = LCmod.distT(F, W, H);
let npaint = 0; for (let i = 0; i < n; i++) if (F[i]) npaint++;
console.log('paint px', npaint);

const hit = (p, tol) => {
  let hit = 0, tot = 0;
  for (const q of d.G) {
    const pr = camProj(p, W, H, q[0], q[1], 0);
    if (!pr || !pr.ok || pr.u < 0 || pr.v < 0 || pr.u >= W || pr.v >= H) continue;
    tot++;
    if (dt[(pr.v | 0) * W + (pr.u | 0)] <= tol) hit++;
  }
  return tot ? +(hit / tot).toFixed(3) : 0;
};
const cands = {
  camP: { ...d.camP },
  B_pitch10: { ...d.camP, pitch: d.camP.pitch - 10 * D },
  C_yaw120: { ...d.camP, yaw: d.camP.yaw + 120 * D, pitch: d.camP.pitch + 5 * D },
  D_yawm95: { ...d.camP, yaw: d.camP.yaw - 95 * D, pitch: d.camP.pitch - 5 * D },
};
for (const [k, p] of Object.entries(cands)) console.log(k, 'paintHit@3px', hit(p, 3), ' @6px', hit(p, 6));

// coarse yaw sweep with paint-hit metric
let best = [];
for (let dy = -180; dy <= 180; dy += 5) for (const dp of [-10, -5, 0, 5]) {
  const p = { ...d.camP, yaw: d.camP.yaw + dy * D, pitch: d.camP.pitch + dp * D };
  best.push({ dy, dp, h: hit(p, 3) });
}
best.sort((a, b) => b.h - a.h);
console.log('top paint-hit poses:', JSON.stringify(best.slice(0, 15)));