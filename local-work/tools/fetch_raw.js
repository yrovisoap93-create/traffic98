// Re-fetch the raw feeds into local-work/cache/ (run from repo root: node local-work/tools/fetch_raw.js)
// NOTE: this machine's DNS sometimes fails on gov hosts; the curl commands in sources.md used
// `--doh-url https://8.8.8.8/dns-query`. Node's fetch uses system DNS; if a host fails,
// re-run that URL with curl + DoH (see local-work/sources.md).
const fs = require('fs');
const path = require('path');
const https = require('https');

const CACHE = path.join(__dirname, '..', 'cache');
fs.mkdirSync(CACHE, { recursive: true });

const FEEDS = [
  ['mdot_wzdx_raw.json', 'https://filter.ritis.org/wzdx_v4.1/mdot.geojson'],
  ['chart_getEventMapDataJSON.json', 'https://chartexp1.sha.maryland.gov/CHARTExportClientService/getEventMapDataJSON.do'],
  ['chart_getActiveClosureMapDataJSON.json', 'https://chartexp1.sha.maryland.gov/CHARTExportClientService/getActiveClosureMapDataJSON.do'],
  ['chart_getCameraMapDataJSON.json', 'https://chartexp1.sha.maryland.gov/CHARTExportClientService/getCameraMapDataJSON.do'],
  ['chart_getTSSMapDataJSON.json', 'https://chartexp1.sha.maryland.gov/CHARTExportClientService/getTSSMapDataJSON.do'],
  ['dc_cameras_test.json', 'https://maps2.dcgis.dc.gov/dcgis/rest/services/DCGIS_DATA/Transportation_Sensors_WebMercator/MapServer/93/query?where=1%3D1&outFields=*&f=json&resultRecordCount=500'],
];

function fetchUrl(url, dest, depth = 0) {
  return new Promise((resolve) => {
    if (depth > 3) return resolve({ url, ok: false, err: 'too many redirects' });
    https.get(url, { headers: { 'User-Agent': 'traffic98-research/1.0' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return resolve(fetchUrl(res.headers.location, dest, depth + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return resolve({ url, ok: false, err: 'HTTP ' + res.statusCode }); }
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        fs.writeFileSync(path.join(CACHE, dest), buf);
        resolve({ url, ok: true, bytes: buf.length });
      });
    }).on('error', (e) => resolve({ url, ok: false, err: e.message }));
  });
}

(async () => {
  for (const [dest, url] of FEEDS) {
    const r = await fetchUrl(url, dest);
    console.log(r.ok ? `OK   ${dest} (${r.bytes} bytes)` : `FAIL ${dest}: ${r.err}  <- retry with curl --doh-url https://8.8.8.8/dns-query`);
  }
  console.log('then run: node local-work/tools/make_fixtures.js');
})();