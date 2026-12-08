'use strict';
// normalize.test.js (T3) — runs the normalizer against the real fixtures.
// Run from repo root: node local-work/normalize.test.js
const fs = require('fs');
const path = require('path');
const N = require('./normalize.js');
const { osmLonLat } = require('../sandbox/osm.js');   // prove coord systems match

const F = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', n), 'utf8'));
const feeds = {
  wzdx: F('mdot_wzdx.json'),
  events: F('chart_incidents.json'),
  closures: F('chart_closures.json'),
  cameras: F('chart_cameras.json'),
  speeds: F('chart_speeds.json'),
  dcCameras: F('dc_camera_locations.json'),
};

let pass = 0, fail = 0;
const ok = (cond, msg) => { if (cond) { pass++; } else { fail++; console.log('FAIL:', msg); } };
const finite = (v) => typeof v === 'number' && isFinite(v);

// --- bboxes: the sim's osmtest box + a DC-metro box ---
const BBOX_SMALL = [38.8420, -77.3130, 38.8500, -77.2995];           // osmtest.js
const BBOX_DC = [38.70, -77.55, 39.40, -76.90];                       // DC metro incl. MD cameras
const projS = N.makeProj(BBOX_SMALL), projD = N.makeProj(BBOX_DC);

// ---------- 0. unit checks ----------
ok(N.cleanSpeed(0) === null, 'cleanSpeed: 0 -> null (night/no-vehicle)');
ok(N.cleanSpeed(65535) === null, 'cleanSpeed: 65535 -> null (uint16 sentinel)');
ok(N.cleanSpeed(-1) === null, 'cleanSpeed: -1 -> null');
ok(N.cleanSpeed(66) === 66, 'cleanSpeed: 66 -> 66');
ok(N.cleanSpeed('abc') === null && N.cleanSpeed(NaN) === null, 'cleanSpeed: garbage -> null');
ok(N.geomCentroid({ type: 'Point', coordinates: [-77.1, 38.9] })[0] === -77.1, 'centroid: Point');
const mc = N.geomCentroid({ type: 'MultiPoint', coordinates: [[0, 0], [2, 4]] });
ok(mc[0] === 1 && mc[1] === 2, 'centroid: MultiPoint average');
const lc = N.geomCentroid({ type: 'LineString', coordinates: [[-77.2, 38.8], [-77.1, 38.9]] });
ok(finite(lc[0]) && finite(lc[1]), 'centroid: LineString');
ok(N.geomCentroid(null) === null, 'centroid: null geometry -> null');

// projection matches sandbox/osm.js exactly
{
  const lon = -77.31, lat = 38.845;
  const { x, y } = N.toXY(projS, lon, lat);
  const back = osmLonLat(projS, x, y);
  ok(Math.abs(back[0] - lon) < 1e-9 && Math.abs(back[1] - lat) < 1e-9, 'toXY round-trips through osm.js osmLonLat');
}

// ---------- 1. WZDx ----------
{
  const { events, stats } = N.normalizeWzdx(feeds.wzdx, projD, {});
  const wzs = events.filter(e => e.kind === 'work-zone');
  const cls = events.filter(e => e.kind === 'closed-lane');
  ok(wzs.length === feeds.wzdx.features.length, `wzdx: ${wzs.length} work-zone events = ${feeds.wzdx.features.length} features`);
  ok(cls.length > 0, 'wzdx: produced closed-lane events');
  // count closed lanes in fixture independently
  let expectClosed = 0;
  feeds.wzdx.features.forEach(f => (f.properties.lanes || []).forEach(l => { if (String(l.status).toLowerCase() === 'closed') expectClosed++; }));
  ok(cls.length === expectClosed, `wzdx: closed-lane count ${cls.length} == fixture closed lanes ${expectClosed}`);
  ok(events.every(e => finite(e.x) && finite(e.y)), 'wzdx: all events have finite x,y');
  ok(events.every(e => finite(e.lon) && finite(e.lat)), 'wzdx: original lon/lat preserved');
  ok(cls.every(e => e.laneType === 'general' || e.laneType === 'shoulder' || e.laneType == null), 'wzdx: laneType passed through');
  // time window: a `now` past every endDate drops everything (max end_date in fixture: 2027-12-31)
  const past = Date.parse('2028-01-01T00:00:00Z');
  const { events: none, stats: st2 } = N.normalizeWzdx(feeds.wzdx, projD, { now: past });
  ok(none.length === 0 && st2.skippedWindow === feeds.wzdx.features.length, 'wzdx: now past end_date -> all skipped');
  // a `now` inside the window keeps everything
  const inside = Date.parse('2026-12-08T08:00:00Z');
  ok(N.normalizeWzdx(feeds.wzdx, projD, { now: inside }).events.length === events.length, 'wzdx: now inside window -> kept');
  // bbox flag: MD statewide fixture is OUT of the small Fairfax box, IN the DC-metro box
  const small = N.normalizeWzdx(feeds.wzdx, projS, {});
  ok(small.events.every(e => !e.inBbox), 'wzdx: nothing inBbox the small Fairfax box (statewide MD feed)');
  ok(events.some(e => e.inBbox), 'wzdx: some events inBbox the DC-metro box');
  ok(stats.kept === feeds.wzdx.features.length, 'wzdx: stats.kept counts features');
}

// ---------- 2. CHART incidents ----------
{
  const { events, stats } = N.normalizeChartEvents(feeds.events, projD, {});
  ok(events.length === feeds.events.data.length, `incidents: ${events.length} events = ${feeds.events.data.length} records`);
  ok(events.every(e => e.kind === 'incident' && finite(e.x) && finite(e.y)), 'incidents: kind + finite coords');
  ok(events.every(e => typeof e.createTime === 'number' || e.createTime === null), 'incidents: createTime parsed to ms or null');
  ok(stats.skippedNoCoord === 0, 'incidents: no coord skips in fixture');
}

// ---------- 3. CHART closures ----------
{
  const { events } = N.normalizeChartClosures(feeds.closures, projD, {});
  ok(events.length >= feeds.closures.data.length, `closures: ${events.length} events >= ${feeds.closures.data.length} records (lane expansion)`);
  ok(events.every(e => e.kind === 'closed-lane' && finite(e.x)), 'closures: kind + finite coords');
  ok(events.every(e => e.laneDescription || e.laneDirection || e.description), 'closures: lane detail or description present');
  // -1 date sentinel must not drop records when no `now` is given
  const withNow = N.normalizeChartClosures(feeds.closures, projD, { now: Date.parse('2026-12-08T08:00:00Z') });
  ok(withNow.events.length === events.length, 'closures: -1 sentinel dates survive window filter');
}

// ---------- 4. CHART cameras ----------
{
  const { cameras } = N.normalizeChartCameras(feeds.cameras, projD);
  ok(cameras.length === feeds.cameras.data.length, `cameras: ${cameras.length} = ${feeds.cameras.data.length}`);
  ok(cameras.every(c => /^https:\/\/[^/]+\/rtplive\/[^/]+\/playlist\.m3u8$/.test(c.streamUrl || '')), 'cameras: HLS stream URL built from cctvIp+id');
  ok(cameras.some(c => c.inBbox), 'cameras: DC-metro box contains some cameras');
  ok(cameras.every(c => finite(c.x) && finite(c.y)), 'cameras: finite coords');
}

// ---------- 5. CHART speeds ----------
{
  const { speedObs } = N.normalizeChartSpeeds(feeds.speeds, projD);
  ok(speedObs.length === feeds.speeds.data.length, `speeds: ${speedObs.length} sensors`);
  const zoneSpeeds = speedObs.flatMap(s => s.zones.map(z => z.speed)).filter(v => v != null);
  ok(zoneSpeeds.length > 0, 'speeds: zones carry live mph readings after sentinel filter');
  ok(zoneSpeeds.every(v => v > 0 && v < 1000), 'speeds: no 0/65535/garbage passes cleanSpeed');
  ok(speedObs.every(s => s.speedTop === null || (s.speedTop > 0 && s.speedTop < 1000)), 'speeds: top-level speed cleaned');
}

// ---------- 6. DC camera layer (empty) ----------
{
  const { cameras } = N.normalizeDcCameras(feeds.dcCameras, projD);
  ok(cameras.length === 0, 'dcCameras: empty layer -> 0 cameras (honest)');
}

// ---------- 7. normalizeAll + determinism ----------
{
  const a = N.normalizeAll(feeds, { bbox: BBOX_DC });
  const b = N.normalizeAll(feeds, { bbox: BBOX_DC });
  ok(JSON.stringify(a) === JSON.stringify(b), 'normalizeAll: deterministic (identical JSON across runs)');
  ok(a.events.length > 0 && a.cameras.length > 0 && a.speedObs.length > 0, 'normalizeAll: all three outputs populated');
  ok(a.events.every(e => ['work-zone', 'closed-lane', 'incident'].includes(e.kind)), 'normalizeAll: every event has a valid kind');
  ok(a.stats.inBbox > 0, 'normalizeAll: stats.inBbox > 0 for DC-metro box');
  const kinds = {};
  a.events.forEach(e => kinds[e.kind] = (kinds[e.kind] || 0) + 1);
  console.log('event kinds:', JSON.stringify(kinds), '| cameras:', a.cameras.length, '| speed sensors:', a.speedObs.length);
}

console.log(`\n${fail === 0 ? 'ALL PASS' : fail + ' FAILURES'} (${pass} checks)`);
process.exit(fail === 0 ? 0 : 1);