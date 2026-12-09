// Coarse-to-fine pose search with paint-hit metric: does ANY pose align aerial G with video paint?
const fs = require('fs');
require('./linecal.js');
const camProj = globalThis.camProj;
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
const F = new Uint8Array(n);
for (let y = top; y < H; y++) for (let x = 0; x < W; x++) { const i = y * W + x; if (g[i] - m[i] > 14 && g[i] > 150) F[i] = 1; }
const dt = require('./linecal.js').distT(F, W, H);

// G points near the camera position (the intersection the video sees)
const cx = d.camP.x, cy = d.camP.y;
const near = d.G.filter((q) => Math.hypot(q[0] - cx, q[1] - cy) < 60);
console.log('near G', near.length, 'of', d.G.length);

const hit = (p, tol) => {
  let hit = 0, tot = 0;
  for (const q of near) {
    const pr = camProj(p, W, H, q[0], q[1], 0);
    if (!pr || !pr.ok || pr.u < 0 || pr.v < 0 || pr.u >= W || pr.v >= H) continue;
    tot++;
    if (dt[(pr.v | 0) * W + (pr.u | 0)] <= tol) hit++;
  }
  return tot ? hit / tot : 0;
};
const res = [];
for (let dy = -180; dy <= 180; dy += 10) for (let pt = 5; pt <= 60; pt += 5) for (const h of [7, 9, 10, 12, 14]) {
  const p = { ...d.camP, yaw: d.camP.yaw + dy * D, pitch: pt * D, h };
  res.push({ dy, pt, h, hr: hit(p, 4) });
}
res.sort((a, b) => b.hr - a.hr);
console.log('top:', JSON.stringify(res.slice(0, 20)));
const atCam = hit({ ...d.camP }, 4);
console.log('camP hit@4px', atCam.toFixed(3));