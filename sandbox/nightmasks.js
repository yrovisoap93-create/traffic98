// Visualize night video feature masks from the dumped frame: paint candidates + sobel edges.
const fs = require('fs');
const zlib = require('zlib');
const d = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const rgba = new Uint8ClampedArray(Buffer.from(d.rgba, 'base64'));
const { W, H, top } = d;
const n = W * H;
const g = new Float32Array(n);
for (let i = 0; i < n; i++) g[i] = 0.3 * rgba[4 * i] + 0.59 * rgba[4 * i + 1] + 0.11 * rgba[4 * i + 2];
// sobel
const G = new Float32Array(n);
for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
  const i = y * W + x;
  const gx = -g[i - W - 1] - 2 * g[i - 1] - g[i + W - 1] + g[i - W + 1] + 2 * g[i + 1] + g[i + W + 1];
  const gy = -g[i - W - 1] - 2 * g[i - W] - g[i - W + 1] + g[i + W - 1] + 2 * g[i + W] + g[i + W + 1];
  G[i] = Math.hypot(gx, gy);
}
// local mean
const r = 4, S = new Float64Array((W + 1) * (H + 1));
for (let y = 0; y < H; y++) { let row = 0; for (let x = 0; x < W; x++) { row += g[y * W + x]; S[(y + 1) * (W + 1) + x + 1] = S[y * (W + 1) + x + 1] + row; } }
const m = new Float32Array(n);
for (let y = 0; y < H; y++) { const y0 = Math.max(0, y - r), y1 = Math.min(H, y + r + 1); for (let x = 0; x < W; x++) { const x0 = Math.max(0, x - r), x1 = Math.min(W, x + r + 1); m[y * W + x] = (S[y1 * (W + 1) + x1] - S[y0 * (W + 1) + x1] - S[y1 * (W + 1) + x0] + S[y0 * (W + 1) + x0]) / ((x1 - x0) * (y1 - y0)); } }

let T = null;
function crc32(buf) { if (!T) { T = new Int32Array(256); for (let k = 0; k < 256; k++) { let c = k; for (let j = 0; j < 8; j++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; T[k] = c; } } let c = -1; for (let i = 0; i < buf.length; i++) c = T[(c ^ buf[i]) & 255] ^ (c >>> 8); return c ^ -1; }
function png(W, H, rgb) {
  const raw = Buffer.alloc(H * (W * 3 + 1));
  for (let y = 0; y < H; y++) for (let x = 0; x < W * 3; x++) raw[y * (W * 3 + 1) + 1 + x] = rgb[y * W * 3 + x];
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0); return Buffer.concat([len, td, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// four panels side by side: 0=luma, 1=paint(g-m>14&g>150)=red + (g-m>8&g>110)=yellow, 2=edges q88 lime, 3=edges q97 red
const PW = W * 4;
const out = Buffer.alloc(PW * H * 3);
const put = (x, y, R, Gc, B) => { const i = (y * PW + x) * 3; out[i] = R; out[i + 1] = Gc; out[i + 2] = B; };
const qArr = []; for (let k = 0; k < n; k += 7) qArr.push(G[k]); qArr.sort((u, v) => u - v);
const q = (p) => qArr[Math.floor(p * (qArr.length - 1))];
console.log('q88', q(0.88).toFixed(1), 'q97', q(0.97).toFixed(1));
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const i = y * W + x; const d0 = g[i] - m[i];
  let lum = g[i] / 255 * 255;
  put(x, y, lum, lum, lum);
  let R = 20, Gc = 20, B = 20;
  if (d0 > 14 && g[i] > 150) { R = 255; Gc = 0; B = 0; } else if (d0 > 8 && g[i] > 110) { R = 255; Gc = 255; B = 0; }
  put(W + x, y, R, Gc, B);
  put(2 * W + x, y, G[i] >= q(0.88) ? 0 : 20, G[i] >= q(0.88) ? 255 : 20, 20);
  put(3 * W + x, y, G[i] >= q(0.97) ? 255 : 20, G[i] >= q(0.97) ? 0 : 20, G[i] >= q(0.97) ? 0 : 20);
}
fs.writeFileSync('masks.png', png(PW, H, out));
console.log('masks.png written', PW, 'x', H, 'top=', top);