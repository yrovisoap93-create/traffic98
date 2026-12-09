// Render ground features (G) through candidate poses onto the night frame -> PNGs for visual check.
const fs = require('fs');
const zlib = require('zlib');
const path = require('path');
const SB = 'C:/Users/godis/projects/traffic98/sandbox';
const LCmod = require(path.join(SB, 'linecal.js'));
const { camProj } = globalThis;

const D = Math.PI / 180;
const d = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const rgba = new Uint8ClampedArray(Buffer.from(d.rgba, 'base64'));
const { W, H } = d;
const G = d.G;
const camP = d.camP;

function png(W, H, rgb) {
  const raw = Buffer.alloc(H * (W * 3 + 1));
  for (let y = 0; y < H; y++) { raw[y * (W * 3 + 1)] = 0; rgb.copy ? null : 0; for (let x = 0; x < W * 3; x++) raw[y * (W * 3 + 1) + 1 + x] = rgb[x + y * W * 3]; }
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0); return Buffer.concat([len, td, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
let T = null;
function crc32(buf) { if (!T) { T = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; T[n] = c; } } let c = -1; for (let i = 0; i < buf.length; i++) c = T[(c ^ buf[i]) & 255] ^ (c >>> 8); return c ^ -1; }

const cands = {
  A_camP: { ...camP },
  B_pitch10: { ...camP, pitch: camP.pitch - 10 * D },
  C_yaw120: { ...camP, yaw: camP.yaw + 120 * D, pitch: camP.pitch + 5 * D },
  D_yawm95: { ...camP, yaw: camP.yaw - 95 * D, pitch: camP.pitch - 5 * D },
};
for (const [name, p] of Object.entries(cands)) {
  const rgb = Buffer.from(rgba.buffer, rgba.byteOffset, W * H * 4).slice(0, W * H * 3 * 1); // wrong slice; rebuild below
  const out = Buffer.alloc(W * H * 3);
  for (let i = 0; i < W * H; i++) { out[3 * i] = rgba[4 * i] * 0.5; out[3 * i + 1] = rgba[4 * i + 1] * 0.5; out[3 * i + 2] = rgba[4 * i + 2] * 0.5; }
  let drawn = 0;
  for (const g of G) {
    const m = camProj(p, W, H, g[0], g[1], 0);
    if (!m || m.u < 0 || m.v < 0 || m.u >= W || m.v >= H) continue;
    drawn++;
    const i = (m.v | 0) * W + (m.u | 0);
    out[3 * i] = 255; out[3 * i + 1] = 40; out[3 * i + 2] = 40;
  }
  fs.writeFileSync(path.join(process.argv[3] || '.', `ov_${name}.png`), png(W, H, out));
  console.log(name, 'drawn', drawn, 'of', G.length);
}