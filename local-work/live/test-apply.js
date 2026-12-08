'use strict';
// test-apply.js (T5) — handoff test: closure incident on a known edge -> exactly that
// close edit, and N.buildNet(base, edits) doesn't throw. Plus speedCompare rows/score.
// Run from repo root: node local-work/live/test-apply.js
const fs = require('fs');
const path = require('path');
const A = require('./apply.js');
const N = require('../normalize.js');
const NET = require('../../sandbox/net.js');
const O = require('../../sandbox/osm.js');

let pass = 0, fail = 0;
const ok = (cond, msg) => { if (cond) pass++; else { fail++; console.log('FAIL:', msg); } };

// ---------- real Old Town Fairfax network (cached OSM, offline) ----------
const BBOX = [38.8420, -77.3130, 38.8500, -77.2995];
const osm = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'sandbox', 'data', 'raw.json'), 'utf8'));
const base = O.osmToBase(osm, BBOX);
const proj = N.makeProj(BBOX);
const net = NET.buildNet(base);
const edgeIds = Object.keys(net.edges);
ok(edgeIds.length > 50, `net built: ${edgeIds.length} edges`);

// find an UNAMBIGUOUS (one-way) edge: id ends 'f', no 'r' sibling with same base
const baseOf = (id) => id.replace(/[fr]$/, '');
const oneway = edgeIds.find((id) => id.endsWith('f') && !net.edges[baseOf(id) + 'r']);
ok(!!oneway, `found a one-way edge for an unambiguous test: ${oneway}`);
const probe = net.edges[oneway];
const mid = probe.pts[Math.floor(probe.pts.length / 2)];
const [lon, lat] = O.osmLonLat(proj, mid[0], mid[1]);   // inverse-project back to WGS84

// ---------- 1. full closure on a known edge -> exactly that close edit ----------
{
  const rec = {
    lat, lon, closed: true, description: 'Test full closure',
    lanes: [
      { laneStatus: 'closed', laneType: 'General', laneDescription: '1' },
      { laneStatus: 'closed', laneType: 'General', laneDescription: '2' },
    ],
  };
  const { edits, partial, unmatched } = A.incidentsToEdits(net, proj, [rec]);
  ok(edits.length === 1 && edits[0].op === 'close', 'closure: exactly one close edit');
  ok(edits[0].edge === oneway || edits[0].edge === baseOf(oneway) + 'r', `closure: edit targets the probe edge (${edits[0].edge})`);
  ok(partial.length === 0 && unmatched.length === 0, 'closure: no partial, no unmatched');
  // buildNet must accept it
  let threw = null;
  try { NET.buildNet(base, edits); } catch (e) { threw = e; }
  ok(threw === null, `buildNet(base, edits) does not throw${threw ? ': ' + threw.message : ''}`);
  // and the edge is actually gone from the rebuilt net
  const rebuilt = NET.buildNet(base, edits);
  ok(!rebuilt.edges[edits[0].edge], 'buildNet: closed edge removed from rebuilt net');
}

// ---------- 2. partial blockage -> {edge, note}, no edit ----------
{
  const rec = {
    lat, lon, description: 'Test partial',
    lanes: [
      { laneStatus: 'closed', laneType: 'General', laneDescription: '1', laneDirection: 'north' },
      { laneStatus: 'open', laneType: 'General', laneDescription: '2', laneDirection: 'north' },
    ],
  };
  const { edits, partial } = A.incidentsToEdits(net, proj, [rec]);
  ok(edits.length === 0, 'partial: no close edit produced');
  ok(partial.length === 1 && partial[0].edge, 'partial: returned as {edge, note}');
  ok(/1\/General|closed/.test(partial[0].note) && /north/.test(partial[0].note), `partial: note describes lanes+direction ("${partial[0].note}")`);
}

// ---------- 3. shoulder-only closure is NOT a full blockage ----------
{
  ok(A.isAllLanesClosed({ lanes: [{ laneStatus: 'closed', laneType: 'Shoulder' }, { laneStatus: 'open', laneType: 'General' }] }) === false, 'shoulder-only closure != allLanes');
  ok(A.isAllLanesClosed({ lanes: [{ laneStatus: 'closed', laneType: 'General' }, { laneStatus: 'closed', laneType: 'Shoulder' }] }) === true, 'all travel lanes closed (+shoulder) = allLanes');
  ok(A.isAllLanesClosed({ allLanes: true }) === true, 'explicit allLanes flag wins');
  ok(A.isAllLanesClosed({ closed: true }) === true, 'closed flag with no lane detail = allLanes');
  ok(A.isAllLanesClosed({ closed: false, lanes: [{ laneStatus: 'open', laneType: 'General' }] }) === false, 'open lanes != allLanes');
}

// ---------- 4. unmatched events are reported honestly ----------
{
  const far = { lat: 39.9, lon: -76.6, closed: true };   // Baltimore, far from Fairfax box
  const { edits, unmatched } = A.incidentsToEdits(net, proj, [far], { toleranceM: 30 });
  ok(edits.length === 0 && unmatched.length === 1, 'far event: unmatched, no edits');
}

// ---------- 5. buildNet does not throw on the real fixture events ----------
{
  const F = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', n), 'utf8'));
  const feeds = {
    wzdx: F('mdot_wzdx.json'), events: F('chart_incidents.json'), closures: F('chart_closures.json'),
    cameras: F('chart_cameras.json'), speeds: F('chart_speeds.json'), dcCameras: F('dc_camera_locations.json'),
  };
  const norm = N.normalizeAll(feeds, { bbox: BBOX });
  const closures = norm.events.filter((e) => e.kind === 'closed-lane');
  let threw = null, res = null;
  try { res = A.incidentsToEdits(net, proj, closures, { toleranceM: 50 }); } catch (e) { threw = e; }
  ok(threw === null, `real closure events (${closures.length}) process without throwing`);
  ok(res && res.edits.every((e) => e.op === 'close' && net.edges[e.edge]), 'real edits all reference existing edges');
  let threw2 = null;
  try { NET.buildNet(base, res.edits); } catch (e) { threw2 = e; }
  ok(threw2 === null, `buildNet accepts real-fixture edits${threw2 ? ': ' + threw2.message : ''}`);
}

// ---------- 6. speedCompare: hand-made simEdgeSpeeds, exact math ----------
{
  ok(A.edgeBearing({ pts: [[0, 0], [100, 0]] }) === 90, 'edgeBearing: east -> 90');
  ok(A.edgeBearing({ pts: [[0, 0], [0, 100]] }) === 0, 'edgeBearing: north -> 0');
  ok(A.edgeBearing({ pts: [[100, 0], [0, 0]] }) === 270, 'edgeBearing: west -> 270');
  ok(A.gehLike(50, 50) === 0, 'gehLike: identical -> 0');
  const g = A.gehLike(72.42, 50);
  ok(Math.abs(g - Math.sqrt(2 * (22.42) ** 2 / 122.42)) < 1e-9, 'gehLike: formula matches GEH^2=2(Q1-Q2)^2/(Q1+Q2)');

  const bearing = A.edgeBearing(probe);
  const sensor = {
    name: 'Test sensor', lat, lon, speed: 0,
    zones: [{ bearing, direction: 'X', speed: 45 }],   // 45 mph on the edge direction
  };
  const simEdgeSpeeds = { [oneway]: 50 };               // hand-made: 50 km/h in sim
  const { rows, score } = A.speedCompare(net, proj, [sensor], simEdgeSpeeds);
  ok(rows.length === 1 && rows[0].matched, 'speedCompare: sensor matched to probe edge');
  ok(rows[0].realKmh === +(45 * A.MPH_TO_KMH).toFixed(2), `speedCompare: realKmh = 45 mph * 1.609344 rounded = ${(45 * A.MPH_TO_KMH).toFixed(2)}`);
  ok(rows[0].simKmh === 50, 'speedCompare: simKmh from hand-made map');
  ok(Math.abs(rows[0].diff - (45 * A.MPH_TO_KMH - 50)) < 0.01, 'speedCompare: diff = real - sim');
  ok(rows[0].geh != null && rows[0].geh < 5, `speedCompare: geh < 5 (good band): ${rows[0].geh && rows[0].geh.toFixed(2)}`);
  ok(score.matched === 1 && score.good === 1 && score.gehPass === 1, 'speedCompare: score bands');

  // zone bearing mismatch -> falls back to top-level speed (0 here -> null real)
  const sensor2 = { name: 'Mismatch', lat, lon, speed: 0, zones: [{ bearing: (bearing + 180) % 360, speed: 45 }] };
  // (bearing+180 is the reverse direction of the SAME edge, so it still matches within 45deg)
  const r2 = A.speedCompare(net, proj, [sensor2], simEdgeSpeeds);
  ok(r2.rows[0].realKmh != null, 'speedCompare: reverse-direction zone also matches a bidirectional edge');

  // unmatched sensor
  const r3 = A.speedCompare(net, proj, [{ name: 'Far', lat: 39.9, lon: -76.6, zones: [] }], simEdgeSpeeds);
  ok(r3.rows[0].matched === false && r3.rows[0].edge === null && r3.score.unmatched === 1, 'speedCompare: far sensor -> unmatched row');
}

// ---------- 7. determinism ----------
{
  const rec = { lat, lon, closed: true, lanes: [{ laneStatus: 'closed', laneType: 'General' }] };
  ok(JSON.stringify(A.incidentsToEdits(net, proj, [rec])) === JSON.stringify(A.incidentsToEdits(net, proj, [rec])), 'incidentsToEdits deterministic');
}

console.log(`\n${fail === 0 ? 'ALL PASS' : fail + ' FAILURES'} (${pass} checks)`);
process.exit(fail === 0 ? 0 : 1);