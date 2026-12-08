// Local server for map.html: serves this folder + a pass-through for live traffic feeds.
// Why: the MDOT CHART feeds send no CORS header, so a page can't fetch them directly.
// Only the fixed list below is fetched (public, no signup, no key); results cached 60 s; nothing stored on disk.
// Run:  node serve.js   then open http://localhost:8098/map.html
const http = require('http'), fs = require('fs'), path = require('path');
const NZ = require('../local-work/normalize.js');

const PORT = +process.env.PORT || 8098, ROOT = __dirname;
const CHART = 'https://chartexp1.sha.maryland.gov/CHARTExportClientService/';
const FEEDS = {
  events: CHART + 'getEventMapDataJSON.do',
  closures: CHART + 'getActiveClosureMapDataJSON.do',
  cameras: CHART + 'getCameraMapDataJSON.do',
  speeds: CHART + 'getTSSMapDataJSON.do',
  wzdx: 'https://filter.ritis.org/wzdx_v4.1/mdot.geojson',
};
const TTL = 60e3, cache = {};
async function feed(name) {
  const c = cache[name];
  if (c && Date.now() - c.t < TTL) return c.data;
  const r = await fetch(FEEDS[name], { signal: AbortSignal.timeout(20e3) });
  if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
  const data = await r.json();
  cache[name] = { t: Date.now(), data };
  return data;
}

// GET /live?bbox=s,w,n,e  ->  { events, cameras, speeds, errors, fetched }
// events/speeds: inside the bbox (+300 m); cameras: the 6 nearest within 5 km (there are rarely any inside a small area)
async function live(bbox) {
  const raw = {}, errors = [];
  await Promise.all(Object.keys(FEEDS).map(async (k) => {
    try { raw[k] = await feed(k); } catch (e) { errors.push(String(e.message || e)); raw[k] = null; }
  }));
  const o = NZ.normalizeAll({ wzdx: raw.wzdx, events: raw.events, closures: raw.closures, cameras: raw.cameras, speeds: raw.speeds, dcCameras: null },
    { bbox, now: Date.now() });
  const [s, w, n, e] = bbox, pad = 0.003, lat0 = (s + n) / 2;
  const near = (r) => r.lat >= s - pad && r.lat <= n + pad && r.lon >= w - pad && r.lon <= e + pad;
  const km = (r) => Math.hypot((r.lon - (w + e) / 2) * 111.32 * Math.cos((lat0 * Math.PI) / 180), (r.lat - lat0) * 110.574);
  const cameras = o.cameras.filter((c) => c.streamUrl && km(c) < 5).sort((a, b) => km(a) - km(b)).slice(0, 6)
    .map((c) => ({ ...c, km: +km(c).toFixed(2) }));
  return { events: o.events.filter(near), speeds: o.speedObs.filter(near), cameras, errors, fetched: new Date().toISOString(),
    source: 'Maryland DOT SHA - CHART / MDOT WZDx' };
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png' };
http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  try {
    if (u.pathname === '/live') {
      const bbox = (u.searchParams.get('bbox') || '').split(',').map(Number);
      if (bbox.length !== 4 || bbox.some(isNaN)) { res.writeHead(400); return res.end('bbox=s,w,n,e'); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(await live(bbox)));
    }
    const f = path.join(ROOT, path.normalize(decodeURIComponent(u.pathname)).replace(/^([\\/]\.\.)+/, ''));
    if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  } catch (e) { res.writeHead(500); res.end(String(e.message || e)); }
}).listen(PORT, '127.0.0.1', () => console.log(`Traffic98: http://localhost:${PORT}/map.html`));
