// Trim raw fetched feeds into representative fixtures. Preserves ORIGINAL field names.
// Run: node local-work/tools/make_fixtures.js  (from repo root)
const fs = require('fs');
const path = require('path');
const C = p => path.join(__dirname, '..', 'cache', p);
const F = p => path.join(__dirname, '..', 'fixtures', p);

function readJson(p) { return JSON.parse(fs.readFileSync(p, 'utf8')); }
function write(p, obj) { fs.writeFileSync(p, JSON.stringify(obj, null, 1)); console.log('wrote', path.basename(p), fs.statSync(p).size, 'bytes'); }

// ---------- 1. MDOT WZDx work zones (CC0 1.0) ----------
const wzdx = readJson(C('mdot_wzdx_raw.json'));
// keep feed_info verbatim + a representative subset of features (varied lanes/impact)
const featCount = {};
const kept = [];
for (const f of wzdx.features) {
  const p = f.properties || {};
  const key = 'lanes' + (p.lanes || '?') + '_impact' + (p.vehicle_impact || '?');
  featCount[key] = featCount[key] || 0;
  if (featCount[key] < 3 && kept.length < 16) { featCount[key]++; kept.push(f); }
}
const wzdxOut = { feed_info: wzdx.feed_info, type: 'FeatureCollection', features: kept,
  _trim_note: `trimmed from ${wzdx.features.length} features to ${kept.length} for the fixture; full feed: https://filter.ritis.org/wzdx_v4.1/mdot.geojson` };
write(F('mdot_wzdx.json'), wzdxOut);

// ---------- 2. CHART incidents/events ----------
const ev = readJson(C('chart_getEventMapDataJSON.json'));
// take a spread across the feed (types are mostly "Other" at fetch time)
const evKept = [];
const step = Math.max(1, Math.floor(ev.data.length / 8));
for (let i = 0; i < ev.data.length && evKept.length < 8; i += step) evKept.push(ev.data[i]);
write(F('chart_incidents.json'), { data: evKept, success: ev.success, totalCount: ev.totalCount,
  _trim_note: `trimmed from ${ev.data.length} to ${evKept.length}; full feed: https://chartexp1.sha.maryland.gov/CHARTExportClientService/getEventMapDataJSON.do` });

// ---------- 3. CHART active closures ----------
const cl = readJson(C('chart_getActiveClosureMapDataJSON.json'));
const clKept = [];
// prefer closures that carry lane detail, then fill with variety
const withLanes = cl.data.filter(c => c.lanes && c.lanes.length);
const noLanes = cl.data.filter(c => !c.lanes || !c.lanes.length);
clKept.push(...withLanes.slice(0, 6), ...noLanes.slice(0, 4));
write(F('chart_closures.json'), { data: clKept, success: cl.success, totalCount: cl.totalCount,
  _trim_note: `trimmed from ${cl.data.length} to ${clKept.length} (lane-detail preferred); full feed: https://chartexp1.sha.maryland.gov/CHARTExportClientService/getActiveClosureMapDataJSON.do` });

// ---------- 4. CHART cameras (DC-area preferred) ----------
const cam = readJson(C('chart_getCameraMapDataJSON.json'));
const dcArea = cam.data.filter(c => (c.cameraCategories || []).some(x => /wash|dc/i.test(x)) && c.opStatus === 'OK');
// spread across corridors + keep 2 non-DC-area for contrast
const seen = new Set(); const camKept = [];
for (const c of dcArea) {
  const route = c.routePrefix + (c.routeNumber || '');
  if (!seen.has(route) && camKept.length < 10) { seen.add(route); camKept.push(c); }
}
camKept.push(...cam.data.filter(c => c.opStatus === 'OK' && !(c.cameraCategories || []).some(x => /wash|dc/i.test(x))).slice(0, 2));
write(F('chart_cameras.json'), { data: camKept, success: cam.success, totalCount: cam.totalCount,
  _trim_note: `trimmed from ${cam.data.length} to ${camKept.length} (DC-area routes preferred); full feed: https://chartexp1.sha.maryland.gov/CHARTExportClientService/getCameraMapDataJSON.do` });

// ---------- 5. CHART travel-time-source spot speeds ----------
const tss = readJson(C('chart_getTSSMapDataJSON.json'));
// note: at fetch time (2026-12-08 ~02:50 ET) every speed field read 0; keep the mix of statuses + zones verbatim
const tssKept = [];
const okOnes = tss.data.filter(d => d.opStatus === 'OK').slice(0, 8);
const cfOnes = tss.data.filter(d => d.opStatus === 'COMM_FAILURE').slice(0, 4);
tssKept.push(...okOnes, ...cfOnes);
write(F('chart_speeds.json'), { data: tssKept, success: tss.success, totalCount: tss.totalCount,
  _units: 'mph (confirmed on https://chart.maryland.gov/TrafficSpeedData/GetSpeedData: "57 mph", "over 65 mph")',
  _trim_note: `trimmed from ${tss.data.length} to ${tssKept.length}; ALL speed fields were 0 at fetch time (~02:50 ET Sun) - evening web table shows 53-65+ mph, so 0 = no-vehicle/night reading, not a dead feed; full feed: https://chartexp1.sha.maryland.gov/CHARTExportClientService/getTSSMapDataJSON.do` });

// ---------- 6. DC open-data traffic camera layer (empty - honest fixture) ----------
const dc = readJson(C('dc_cameras_test.json'));
write(F('dc_camera_locations.json'), { ...dc,
  _trim_note: 'DC open-data "Traffic Camera" asset layer (maps2.dcgis.dc.gov .../MapServer/93) returned 0 features at fetch time 2026-12-08; kept field metadata as proof. License per opendata.dc.gov: CC BY 4.0' });

console.log('DONE');