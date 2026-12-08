'use strict';
// apply.js (T5) — live feed -> sim edits + speed comparison. Pure functions, no UI.
//
// Pipeline: normalize.js (raw -> events, local meters) -> matching.js (event -> edge)
//           -> apply.js (matched events -> buildNet edit ops / comparison rows).
//
// Edit ops are sandbox/net.js buildNet()'s native language:
//   {op:'close', edge}          remove an edge (full road closure)
//   {op:'set', edge, key, value} change an edge property (e.g. vmax for work zones)
// Partial lane blockages have NO engine support yet (no lane-level blocking in net.js),
// so they are returned separately as {edge, note} for a human/engine follow-up.

const { nearestEdge } = require('../matching.js');

const MPH_TO_KMH = 1.609344;

// Is this closure/incident record a full (all travel lanes) blockage?
// Rules, in order:
//  1. explicit allLanes/closed flag on the record wins;
//  2. structured lanes[]: allLanes iff every TRAVEL lane (shoulder excluded) is closed
//     and at least one travel lane exists;
//  3. no lane detail: fall back to the record's `closed` boolean.
function isAllLanesClosed(rec) {
  if (rec.allLanes === true) return true;
  if (rec.allLanes === false) return false;
  const lanes = Array.isArray(rec.lanes) ? rec.lanes : null;
  if (lanes && lanes.length) {
    const isShoulder = (l) => /shoulder/i.test(String(l.laneType || ''));
    const travel = lanes.filter((l) => !isShoulder(l));
    const closedTravel = travel.filter((l) => String(l.laneStatus).toLowerCase() === 'closed');
    return travel.length > 0 && closedTravel.length === travel.length;
  }
  return rec.closed === true;
}

// Human-readable note for a partial blockage (which lanes, which direction).
function laneNote(rec) {
  const lanes = Array.isArray(rec.lanes) ? rec.lanes : [];
  const closed = lanes.filter((l) => String(l.laneStatus).toLowerCase() === 'closed')
    .map((l) => [l.laneDescription, l.laneType].filter(Boolean).join('/'));
  const dirs = [...new Set(lanes.map((l) => l.laneDirection).filter(Boolean))];
  const what = closed.length ? closed.join(', ') : (rec.lanesStatus || 'lanes');
  return `${what}${dirs.length ? ' (' + dirs.join('/') + ')' : ''}${rec.description ? ' — ' + rec.description : ''}`;
}

// incidentsToEdits(net, proj, incidents, opts)
//   incidents: normalized events (normalize.js output — must carry x,y) OR raw feed
//              records with lat/lon + proj to project them.
//   opts: { toleranceM = 30, now } — `now` enables time-window filtering for raw records.
//   returns { edits, partial, unmatched, skipped }
//     edits:   [{op:'close', edge}]  — full blockages on a matched edge
//     partial: [{edge, note}]        — partial blockages (no engine support yet)
//     unmatched: [event...]          — no edge within tolerance (honest miss list)
//     skipped: [event...]            — filtered out by time window / no coords
function incidentsToEdits(net, proj, incidents, opts = {}) {
  const tol = opts.toleranceM != null ? opts.toleranceM : 30;
  const edits = [], partial = [], unmatched = [], skipped = [];
  for (const rec of incidents) {
    // raw record -> project if needed
    let ev = rec;
    if (typeof rec.x !== 'number' || typeof rec.y !== 'number') {
      if (typeof rec.lat !== 'number' || typeof rec.lon !== 'number' || !proj) { skipped.push(rec); continue; }
      const { toXY } = require('../normalize.js');
      const p = toXY(proj, rec.lon, rec.lat);
      ev = Object.assign({}, rec, { x: p.x, y: p.y });
    }
    const m = nearestEdge(net, ev.x, ev.y, tol);
    if (!m) { unmatched.push(ev); continue; }
    if (isAllLanesClosed(ev)) {
      edits.push({ op: 'close', edge: m.edge.id });
    } else if (hasLaneDetail(ev) || ev.closed === true) {
      partial.push({ edge: m.edge.id, note: laneNote(ev) });
    }
    // events with no closure information at all (e.g. plain incidents) produce nothing
  }
  return { edits, partial, unmatched, skipped };
}

function hasLaneDetail(rec) {
  return Array.isArray(rec.lanes) && rec.lanes.length > 0;
}

// Edge compass bearing (0=N, 90=E, clockwise) from its polyline geometry.
function edgeBearing(edge) {
  const pts = edge.pts;
  if (!pts || pts.length < 2) return null;
  const dx = pts[pts.length - 1][0] - pts[0][0];
  const dy = pts[pts.length - 1][1] - pts[0][1];
  if (dx === 0 && dy === 0) return null;
  const theta = Math.atan2(dy, dx) * 180 / Math.PI;      // math angle, CCW from east
  return ((90 - theta) % 360 + 360) % 360;               // compass bearing
}

function angleDiff(a, b) {
  const d = Math.abs(((a - b) % 360 + 360) % 360);
  return d > 180 ? 360 - d : d;
}

// Pick the TSS zone whose bearing matches the edge direction (edge is bidirectional:
// compare against bearing and bearing+180). Falls back to top-level speed, then to
// the mean of valid zone speeds. Returns mph or null.
function sensorSpeedMph(sensor, bearing) {
  const zones = Array.isArray(sensor.zones) ? sensor.zones : [];
  if (bearing != null && zones.length) {
    let best = null, bestD = 46;                          // +/-45 deg + slack
    for (const z of zones) {
      if (typeof z.speed !== 'number' || z.speed <= 0 || z.speed >= 1000) continue;
      const d = Math.min(angleDiff(z.bearing, bearing), angleDiff(z.bearing, (bearing + 180) % 360));
      if (d < bestD) { bestD = d; best = z; }
    }
    if (best) return best.speed;
  }
  if (typeof sensor.speed === 'number' && sensor.speed > 0 && sensor.speed < 1000) return sensor.speed;
  const valid = zones.map((z) => z.speed).filter((v) => typeof v === 'number' && v > 0 && v < 1000);
  return valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : null;
}

// GEH statistic adapted from flow to speed (documented adaptation — speeds are not
// volumes, but GEH^2 = 2(Q1-Q2)^2/(Q1+Q2) still gives a scale-free discrepancy):
//   geh < 5 good, 5-10 marginal, > 10 poor (same bands as traffic engineering).
function gehLike(realKmh, simKmh) {
  if (!(realKmh > 0) || !(simKmh > 0)) return null;
  return Math.sqrt((2 * (realKmh - simKmh) * (realKmh - simKmh)) / (realKmh + simKmh));
}

// speedCompare(net, proj, speeds, simEdgeSpeeds, opts)
//   speeds: normalized speedObs (normalize.js — carry x,y + zones) OR raw TSS records.
//   simEdgeSpeeds: plain {edgeId: kmh} map (hand-made for the test; later: from a sim run).
//   returns { rows, score }
//     rows:  [{edge, name, realKmh, simKmh, diff, geh, matched}] — one per sensor
//     score: { n, good, marginal, poor, unmatched, meanAbsDiffKmh, gehPass }
//       gehPass = fraction of matched rows with geh < 5 (null when nothing matched)
function speedCompare(net, proj, speeds, simEdgeSpeeds = {}, opts = {}) {
  const tol = opts.toleranceM != null ? opts.toleranceM : 30;
  const { cleanSpeed } = require('../normalize.js');
  const rows = [];
  for (const rec of speeds) {
    let ev = rec;
    if (typeof ev.x !== 'number' || typeof ev.y !== 'number') {
      if (typeof ev.lat !== 'number' || typeof ev.lon !== 'number' || !proj) continue;
      const { toXY } = require('../normalize.js');
      const p = toXY(proj, ev.lon, ev.lat);
      ev = Object.assign({}, ev, { x: p.x, y: p.y });
    }
    const m = nearestEdge(net, ev.x, ev.y, tol);
    const name = ev.name || ev.description || null;
    if (!m) { rows.push({ edge: null, name, realKmh: null, simKmh: null, diff: null, geh: null, matched: false }); continue; }
    const bearing = edgeBearing(m.edge);
    const mph = sensorSpeedMph(ev, bearing);
    const realKmh = mph != null ? mph * MPH_TO_KMH : null;
    const simKmh = simEdgeSpeeds[m.edge.id] != null ? simEdgeSpeeds[m.edge.id] : null;
    const diff = realKmh != null && simKmh != null ? +(realKmh - simKmh).toFixed(2) : null;
    rows.push({ edge: m.edge.id, name, realKmh: realKmh != null ? +realKmh.toFixed(2) : null, simKmh, diff, geh: gehLike(realKmh, simKmh), matched: true, distM: +m.d.toFixed(1) });
  }
  const matched = rows.filter((r) => r.matched && r.diff != null);
  const ge = matched.map((r) => r.geh).filter((g) => g != null);
  const score = {
    n: rows.length,
    matched: matched.length,
    unmatched: rows.length - matched.length,
    good: ge.filter((g) => g < 5).length,
    marginal: ge.filter((g) => g >= 5 && g <= 10).length,
    poor: ge.filter((g) => g > 10).length,
    meanAbsDiffKmh: matched.length ? +(matched.reduce((s, r) => s + Math.abs(r.diff), 0) / matched.length).toFixed(2) : null,
    gehPass: ge.length ? +(ge.filter((g) => g < 5).length / ge.length).toFixed(3) : null,
  };
  return { rows, score };
}

module.exports = { incidentsToEdits, speedCompare, isAllLanesClosed, laneNote, edgeBearing, sensorSpeedMph, gehLike, MPH_TO_KMH };