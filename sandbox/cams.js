// Traffic cameras from public DOT / city feeds, merged into one list for the map's camera layer.
// Every source below answered anonymously (no key, no signup) when this was written; each is fetched by serve.js
// on its own, so a dead or changed feed just drops out (its error is reported) and the rest still load.
// Camera positions change rarely: the merged list is kept 6 h in memory and in data/camcache.json.
// Video/images are never stored: the page shows them live, straight from the agency.
// Compact record: { id, n: name, la, lo, src, v: HLS/MP4 url | null, im: still image url | null }
// '511' sites only list positions; name + image come from /camdetail when a camera is clicked.
// Also loads in a browser (static.js, no-PC mode): there it only defines SOURCES and sends no custom headers,
// because those would force a CORS preflight that most of these feeds refuse.
const NODE = typeof window === 'undefined';
const fs = NODE ? require('fs') : null, path = NODE ? require('path') : null;
const UA = { 'User-Agent': 'traffic98/0.1 (personal hobby traffic simulator)', Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' };
const get = async (u, as = 'json') => {
  const r = await fetch(u, { headers: !NODE ? {} : as === 'json' ? UA : { ...UA, Accept: '*/*' }, signal: AbortSignal.timeout(45e3) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return as === 'json' ? r.json() : r.text();
};
const num = (x) => (x == null || x === '' ? NaN : +x);
const ok = (c) => isFinite(c.la) && isFinite(c.lo) && Math.abs(c.la) <= 90 && Math.abs(c.lo) <= 180 && !(c.la === 0 && c.lo === 0);

// sites built on the same '511' platform: /map/mapIcons/Cameras lists positions, /tooltip/Cameras/<id> has the rest.
// Their video needs a login token, so these show the still image (refreshes every minute or so).
const SITES511 = {
  '511ga.org': 'Georgia 511', 'fl511.com': 'Florida 511', '511wi.gov': 'Wisconsin 511', 'www.511pa.com': '511PA',
  'az511.gov': 'Arizona 511', 'www.udottraffic.utah.gov': 'UDOT Traffic', 'www.nvroads.com': 'Nevada Roads',
  'ctroads.org': 'CTroads', 'www.511la.org': 'Louisiana 511', '511.idaho.gov': 'Idaho 511', '511.alaska.gov': 'Alaska 511',
  'newengland511.org': 'New England 511', 'drivenc.gov': 'DriveNC', '511on.ca': 'Ontario 511', '511.alberta.ca': 'Alberta 511',
  '511.gnb.ca': 'New Brunswick 511', '511.novascotia.ca': 'Nova Scotia 511', 'www.511nl.ca': 'Newfoundland 511', '511yukon.ca': 'Yukon 511',
};
// state DOTs on the 'CARS' platform (Iteris): one JSON with names, HLS video and preview images
const CARS = { mn: 'MnDOT', co: 'CDOT', ia: 'Iowa DOT', in: 'INDOT', ks: 'KDOT', ne: 'Nebraska DOT', ma: 'MassDOT' };

const SOURCES = {
  ...Object.fromEntries(Object.entries(SITES511).map(([h, label]) => [h, async () => {
    const j = await get(`https://${h}/map/mapIcons/Cameras`);
    return j.item2.map((c) => ({ id: `511:${h}:${c.itemId}`, n: null, la: c.location[0], lo: c.location[1], src: label, v: null, im: null }));
  }])),
  ...Object.fromEntries(Object.entries(CARS).map(([s, label]) => [`cars-${s}`, async () => {
    const j = await get(`https://${s}tg.carsprogram.org/cameras_v1/api/cameras`);
    // skip views served via TrafficLand (MassDOT): that's a metered vendor API on the agency's own key, not ours to use
    return j.filter((c) => c.public !== false && c.active !== false && c.views?.length && !/trafficland\.com/.test(c.views[0].url)).map((c) => {
      const w = c.views[0], vid = w.type === 'WMP' && /\.m3u8/.test(w.url);
      return { id: `cars-${s}:${c.id}`, n: c.name, la: c.location.latitude, lo: c.location.longitude, src: label,
        v: vid ? w.url : null, im: vid ? w.videoPreviewUrl || null : w.url };
    });
  }])),
  virginia: async () => (await get('https://511.vdot.virginia.gov/services/511/map/layers/map/cams')).features
    .filter((f) => f.properties.active !== false).map(({ geometry: g, properties: p }) => ({ id: `va:${p.id}`, n: p.description || p.name,
      la: g.coordinates[1], lo: g.coordinates[0], src: 'VDOT 511 Virginia' + (p.jurisdiction ? ' / ' + p.jurisdiction : ''),
      v: p.problem_stream ? null : p.https_url || null, im: p.image_url || null })),
  maryland: async () => {
    const j = await get('https://chartexp1.sha.maryland.gov/CHARTExportClientService/getCameraMapDataJSON.do');
    return j.data.map((c) => ({ id: `md:${c.id}`, n: c.name || c.description, la: c.lat, lo: c.lon, src: 'MDOT SHA CHART',
      v: c.cctvIp && c.id ? `https://${c.cctvIp}/rtplive/${c.id}/playlist.m3u8` : c.publicVideoURL || null, im: null }));
  },
  caltrans: async () => {
    const all = await Promise.all([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((d) =>
      get(`https://cwwp2.dot.ca.gov/data/d${d}/cctv/cctvStatusD${String(d).padStart(2, '0')}.json`).then((j) => j.data).catch(() => [])));
    return all.flat().map(({ cctv: c }) => c.inService === 'false' ? null : ({ id: `ca:${c.location.district}-${c.index}`,
      n: c.location.locationName, la: num(c.location.latitude), lo: num(c.location.longitude), src: 'Caltrans',
      v: c.imageData?.streamingVideoURL || null, im: c.imageData?.static?.currentImageURL || null })).filter(Boolean);
  },
  nyc: async () => (await get('https://webcams.nyctmc.org/api/cameras')).filter((c) => c.isOnline !== 'false' && c.isOnline !== false)
    .map((c) => ({ id: `nyc:${c.id}`, n: c.name, la: c.latitude, lo: c.longitude, src: 'NYC DOT', v: null,
      im: `https://webcams.nyctmc.org/api/cameras/${c.id}/image` })),
  ohio: async () => (await get('https://api.ohgo.com/roadmarkers/cameras')).map((c) => ({ id: `oh:${c.Id}`, n: c.Description || c.Location,
    la: c.Latitude, lo: c.Longitude, src: 'OHGO (Ohio DOT)', v: null, im: c.Cameras?.[0]?.LargeURL || c.Cameras?.[0]?.SmallURL || null })),
  oregon: async () => JSON.parse(await get('https://tripcheck.com/Scripts/map/data/cctvinventory.js', 'text')).features.map(({ attributes: a }) => ({
    id: `or:${a.cameraId}`, n: a.title, la: a.latitude, lo: a.longitude, src: 'ODOT TripCheck', v: null,
    im: `https://tripcheck.com/RoadCams/cams/${a.filename}` })),
  drivebc: async () => (await get('https://www.drivebc.ca/api/webcams/')).map((c) => ({ id: `bc:${c.id}`, n: c.name,
    la: c.location.coordinates[1], lo: c.location.coordinates[0], src: 'DriveBC', v: null, im: `https://www.drivebc.ca/images/${c.id}.jpg` })),
  london: async () => (await get('https://api.tfl.gov.uk/Place/Type/JamCam')).map((c) => {
    const p = Object.fromEntries(c.additionalProperties.map((x) => [x.key, x.value]));
    return p.available === 'false' ? null : { id: `tfl:${c.id}`, n: c.commonName, la: c.lat, lo: c.lon, src: 'TfL JamCams', v: p.videoUrl || null, im: p.imageUrl || null };
  }).filter(Boolean),
  finland: async () => (await get('https://tie.digitraffic.fi/api/weathercam/v1/stations')).features
    .filter((f) => f.properties.collectionStatus === 'GATHERING' && f.properties.presets?.length).map((f) => ({
      id: `fi:${f.id}`, n: f.properties.name.replace(/_/g, ' '), la: f.geometry.coordinates[1], lo: f.geometry.coordinates[0],
      src: 'Fintraffic Digitraffic', v: null, im: `https://weathercam.digitraffic.fi/${f.properties.presets[0].id}.jpg` })),
  newzealand: async () => (await get('https://trafficnz.info/service/traffic/rest/4/cameras/all')).response.camera
    .filter((c) => !c.offline && !c.underMaintenance).map((c) => ({ id: `nz:${c.id}`, n: c.name.trim(), la: c.latitude, lo: c.longitude,
      src: 'NZTA', v: null, im: 'https://trafficnz.info' + c.imageUrl })),
  hongkong: async () => [...(await get('https://static.data.gov.hk/td/traffic-snapshot-images/code/Traffic_Camera_Locations_En.xml', 'text'))
    .matchAll(/<image>([\s\S]*?)<\/image>/g)].map(([, b]) => {
    const t = (k) => (b.match(new RegExp(`<${k}>([^<]*)</${k}>`)) || [])[1];
    return { id: `hk:${t('key')}`, n: t('description'), la: num(t('latitude')), lo: num(t('longitude')), src: 'HK Transport Dept', v: null, im: t('url') };
  }),
  singapore: async () => (await get('https://api.data.gov.sg/v1/transport/traffic-images')).items[0].cameras.map((c) => ({
    id: `sg:${c.camera_id}`, n: `Camera ${c.camera_id}`, la: c.location.latitude, lo: c.location.longitude, src: 'LTA Singapore', v: null, im: c.image })),
};

const FILE = NODE && path.join(__dirname, 'data', 'camcache.json'), TTL = 6 * 3600e3;
let mem = null, pending = null;
async function allCams() {
  if (!mem && fs.existsSync(FILE)) mem = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  if (mem && Date.now() - mem.t < TTL) return mem;
  if (!pending) pending = (async () => {
    const t0 = Date.now(), counts = {}, errors = {}, cams = [];
    await Promise.all(Object.entries(SOURCES).map(async ([k, f]) => {
      try { const a = (await f()).filter(ok).map((c) => ({ ...c, from: k })); counts[k] = a.length; cams.push(...a); }
      catch (e) { errors[k] = String(e.message || e).slice(0, 120); }
    }));
    // a source that failed this time keeps its previous cameras rather than vanishing from the map
    if (mem) for (const k of Object.keys(errors)) { const old = mem.cams.filter((c) => c.from === k); if (old.length) { cams.push(...old); counts[k] = old.length; } }
    mem = { t: Date.now(), ms: Date.now() - t0, counts, errors, cams };
    fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(mem));
    return mem;
  })().finally(() => { pending = null; });
  return mem && mem.cams.length ? mem : pending;   // stale list now, fresh one next time, rather than making the user wait
}
// name + still image for one '511' camera (only fetched when the user clicks it)
async function camDetail(id) {
  const [, host, item] = id.split(':');
  if (!SITES511[host] || !/^\d+$/.test(item)) throw new Error('unknown camera');
  const t = (await get(`https://${host}/tooltip/Cameras/${item}?lang=en`, 'text')).replace(/\s+/g, ' ');
  const g = (k) => (t.match(new RegExp(k + '="([^"]*)"')) || [])[1];
  const img = g('data-lazy') || g('src') && /\/map\/Cctv\//.test(g('src')) && g('src');
  const name = (g('data-fs-title') || '').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"');
  return { n: name || SITES511[host] + ' camera', im: img ? `https://${host}${img}` : null, v: null, src: SITES511[host] };
}

if (NODE) module.exports = { allCams, camDetail, SOURCES, SITES511 };
else window.T98Cams = { SOURCES, SITES511 };
