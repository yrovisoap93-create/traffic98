'use strict';
// matching.test.js (T4) — synthetic geometry checks + real Old Town Fairfax network.
// Run from repo root: node local-work/matching.test.js
const fs = require('fs');
const path = require('path');
const M = require('./matching.js');
const N = require('./normalize.js');

let pass = 0, fail = 0;
const ok = (cond, msg) => { if (cond) pass++; else { fail++; console.log('FAIL:', msg); } };

// ---------- 0. distToSeg units ----------
{
  const r = M.distToSeg(50, 5, 0, 0, 100, 0);          // perpendicular to horizontal segment
  ok(Math.abs(r.d - 5) < 1e-12 && r.t === 0.5, 'distToSeg: perpendicular distance + t');
  const e = M.distToSeg(-10, 0, 0, 0, 100, 0);          // beyond endpoint -> clamps to a
  ok(Math.abs(e.d - 10) < 1e-12 && e.t === 0, 'distToSeg: clamps before start (t=0)');
  const e2 = M.distToSeg(150, 3, 0, 0, 100, 0);
  ok(Math.abs(e2.d - Math.hypot(50, 3)) < 1e-9 && e2.t === 1, 'distToSeg: clamps past end (t=1)');
  const z = M.distToSeg(5, 5, 5, 5, 5, 5);              // degenerate zero-length segment
  ok(z.d === 0 && z.t === 0, 'distToSeg: zero-length segment -> d=0, t=0');
}

// ---------- 1. synthetic crossing network ----------
const synth = {
  nodes: { a: { x: 0, y: 0 }, b: { x: 200, y: 0 }, c: { x: 100, y: -100 }, d: { x: 100, y: 100 } },
  edges: [
    { id: 'h1', from: 'a', to: 'b', pts: [[0, 0], [100, 0], [200, 0]], vmax: 13.9 },
    { id: 'v1', from: 'c', to: 'd', pts: [[100, -100], [100, 0], [100, 100]], vmax: 13.9 },
  ],
};
{
  const m1 = M.nearestEdge(synth, 50, 5, 30);
  ok(m1 && m1.edge.id === 'h1' && Math.abs(m1.d - 5) < 1e-12, 'nearestEdge: 5m off h1 -> h1, d=5');
  ok(m1 && Math.abs(m1.t - 0.25) < 1e-12, 'nearestEdge: t is arc fraction (mid of first half)');
  const m2 = M.nearestEdge(synth, 105, 50, 30);
  ok(m2 && m2.edge.id === 'v1' && Math.abs(m2.d - 5) < 1e-12, 'nearestEdge: 5m off v1 -> v1');
  ok(M.nearestEdge(synth, 500, 500, 30) === null, 'nearestEdge: far point -> null');
  ok(M.nearestEdge(synth, 50, 15, 10) === null, 'nearestEdge: 15m off, tol=10 -> null');
  ok(M.nearestEdge(synth, 50, 15, 20) !== null, 'nearestEdge: 15m off, tol=20 -> hit');
  // polyline with a bend: nearest point on the SECOND segment
  const m3 = M.nearestEdge(synth, 150, -5, 30);
  ok(m3 && m3.edge.id === 'h1', 'nearestEdge: multi-segment polyline');
}

// ---------- 2. matchEvents ----------
{
  const events = [
    { kind: 'incident', x: 50, y: 5 },        // hits h1
    { kind: 'closed-lane', x: 105, y: 50 },   // hits v1
    { kind: 'work-zone', x: 500, y: 500 },    // misses
  ];
  const out = M.matchEvents(synth, events);
  ok(out.length === 3, 'matchEvents: one output per input event');
  ok(out[0].matched && out[0].edgeId === 'h1' && Math.abs(out[0].distM - 5) < 1e-12, 'matchEvents: event 0 -> h1');
  ok(out[1].matched && out[1].edgeId === 'v1', 'matchEvents: event 1 -> v1');
  ok(!out[2].matched && out[2].edgeId === null && out[2].distM === null, 'matchEvents: far event unmatched, nulls');
  ok(out[0].kind === 'incident' && out[0].x === 50, 'matchEvents: original event fields preserved');
  ok(out !== events && out[0] !== events[0], 'matchEvents: returns copies, input untouched');
  const tol10 = M.matchEvents(synth, [{ kind: 'x', x: 50, y: 15 }], { toleranceM: 10 });
  ok(!tol10[0].matched, 'matchEvents: toleranceM option honored');
  // determinism
  ok(JSON.stringify(M.matchEvents(synth, events)) === JSON.stringify(M.matchEvents(synth, events)), 'matchEvents: deterministic');
}

// buildNet-style edge map container
{
  const mapNet = { edges: {} };
  synth.edges.forEach(e => mapNet.edges[e.id] = e);
  const m = M.nearestEdge(mapNet, 50, 5, 30);
  ok(m && m.edge.id === 'h1', 'nearestEdge: accepts id->edge map (buildNet shape)');
}

// ---------- 3. real Old Town Fairfax network (cached OSM, offline) ----------
{
  const osm = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'sandbox', 'data', 'raw.json'), 'utf8'));
  const O = require('../sandbox/osm.js');
  const NET = require('../sandbox/net.js');
  const BBOX = [38.8420, -77.3130, 38.8500, -77.2995];
  const base = O.osmToBase(osm, BBOX);
  const net = NET.buildNet(base);
  ok(Object.keys(net.edges).length > 50, `real net: ${Object.keys(net.edges).length} edges built`);

  // synthetic events placed ON real edge geometry must snap back to that edge
  const realEdges = Object.values(net.edges).filter(e => e.pts && e.pts.length >= 2);
  const probe = realEdges[0];
  const mid = probe.pts[Math.floor(probe.pts.length / 2)];
  const hits = M.matchEvents(net, [{ kind: 'incident', x: mid[0], y: mid[1] }], { toleranceM: 30 });
  ok(hits[0].matched && hits[0].distM < 1e-6, 'real net: event on edge geometry snaps with d~0');
  // its reverse/parallel edge shares geometry, so edgeId must be one of the same base way
  ok(hits[0].edgeId && (hits[0].edgeId === probe.id || hits[0].edgeId.startsWith(probe.id.replace(/[fr]$/, ''))),
    `real net: snapped edge ${hits[0].edgeId} belongs to way ${probe.id}`);
  // t is in [0,1]
  ok(hits[0].t >= 0 && hits[0].t <= 1, 'real net: t within [0,1]');

  // run the REAL fixture events through the real network (honest matching, no fudging)
  const F = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', n), 'utf8'));
  const feeds = {
    wzdx: F('mdot_wzdx.json'), events: F('chart_incidents.json'), closures: F('chart_closures.json'),
    cameras: F('chart_cameras.json'), speeds: F('chart_speeds.json'), dcCameras: F('dc_camera_locations.json'),
  };
  const norm = N.normalizeAll(feeds, { bbox: BBOX });
  const matched = M.matchEvents(net, norm.events, { toleranceM: 50 });
  ok(matched.length === norm.events.length, `real net: all ${norm.events.length} normalized events processed`);
  ok(matched.every(m => typeof m.matched === 'boolean'), 'real net: every event has a matched boolean');
  const nMatched = matched.filter(m => m.matched).length;
  console.log(`real net: ${nMatched}/${norm.events.length} MD-statewide events within 50 m of Old Town Fairfax (expected: few or zero)`);
  // every matched event's distM must be <= tolerance
  ok(matched.filter(m => m.matched).every(m => m.distM <= 50), 'real net: matched events within tolerance');
}

console.log(`\n${fail === 0 ? 'ALL PASS' : fail + ' FAILURES'} (${pass} checks)`);
process.exit(fail === 0 ? 0 : 1);