// Traffic98 OSM loader + simple demand. Classic script (load after net.js) that also exports for node tests.
// OpenStreetMap (Overpass JSON) -> net.js base map in local meters. Works for any place OSM covers (design 11e).
// Topology only from shared OSM nodes (design 5b); bridge/tunnel/layer tags set the road's level.

const OSM_CLASS = {   // highway tag -> [rank, default speed mph] (US defaults; a posted maxspeed tag wins)
  motorway: [5, 55], trunk: [5, 45], primary: [4, 35], secondary: [3, 35], tertiary: [2, 30],
  unclassified: [1, 25], residential: [1, 25], living_street: [1, 15],
  motorway_link: [4, 35], trunk_link: [4, 30], primary_link: [3, 25], secondary_link: [3, 25], tertiary_link: [2, 25],
};
const OSM_HIGHWAY_RE = '^(' + Object.keys(OSM_CLASS).join('|') + ')$';
const MPH = 0.44704;

function osmSpeed(tag, cls) {
  const m = /^(\d+(?:\.\d+)?)\s*(mph)?/.exec(tag || '');
  if (m) return m[2] ? +m[1] * MPH : +m[1] / 3.6;
  return OSM_CLASS[cls][1] * MPH;
}

// Overpass query for the roads in a [south, west, north, east] box
function osmQuery(bbox) {
  return `[out:json][timeout:25];way["highway"~"${OSM_HIGHWAY_RE}"](${bbox.join(',')});(._;>;);out body;`;
}

// osm = Overpass JSON, bbox = [s, w, n, e]: roads are cut where they leave the box (cut ends = map edge)
function osmToBase(osm, bbox) {
  const [s, w, n, e] = bbox, lat0 = (s + n) / 2, lon0 = (w + e) / 2;
  const kx = 111320 * Math.cos((lat0 * Math.PI) / 180), ky = 110574;
  const proj = { lat0, lon0, kx, ky };
  const pt = {}, sigs = [];
  for (const el of osm.elements) {
    if (el.type !== 'node') continue;
    pt[el.id] = [(el.lon - lon0) * kx, (el.lat - lat0) * ky, el.lat >= s && el.lat <= n && el.lon >= w && el.lon <= e];
    if (el.tags && el.tags.highway === 'traffic_signals' && pt[el.id][2]) sigs.push({ id: String(el.id), x: pt[el.id][0], y: pt[el.id][1] });
  }
  // stretches of each way that are inside the box
  const runs = [];
  for (const el of osm.elements) {
    if (el.type !== 'way' || !OSM_CLASS[el.tags && el.tags.highway]) continue;
    let cur = [];
    for (const id of el.nodes) {
      if (pt[id] && pt[id][2]) cur.push(id);
      else { if (cur.length > 1) runs.push({ way: el, ids: cur }); cur = []; }
    }
    if (cur.length > 1) runs.push({ way: el, ids: cur });
  }
  // a road splits wherever it meets another road (shared node) or ends
  const use = {};
  for (const r of runs) r.ids.forEach((id, i) => { use[id] = (use[id] || 0) + (i === 0 || i === r.ids.length - 1 ? 2 : 1); });
  const nodes = {}, edges = [];
  for (const r of runs) {
    const t = r.way.tags, cls = t.highway, ow = t.oneway;
    const fwd = ow !== '-1', back = !(ow === 'yes' || ow === 'true' || ow === '1' || ow === '-1' || t.junction === 'roundabout' || cls === 'motorway');
    const level = t.layer ? parseInt(t.layer, 10) || 0 : t.bridge && t.bridge !== 'no' ? 1 : t.tunnel && t.tunnel !== 'no' ? -1 : 0;
    const props = { rank: OSM_CLASS[cls][0], vmax: osmSpeed(t.maxspeed, cls), name: t.name || t.ref || cls, cls, level,
      lanes: +t.lanes || null, way: r.way.id };
    let start = 0;
    for (let i = 1; i < r.ids.length; i++) {
      if (i < r.ids.length - 1 && use[r.ids[i]] < 2) continue;
      const ids = r.ids.slice(start, i + 1), pts = [];
      for (const id of ids) { const q = pt[id]; if (!pts.length || Math.hypot(q[0] - pts[pts.length - 1][0], q[1] - pts[pts.length - 1][1]) > 0.05) pts.push([q[0], q[1]]); }
      const a = String(ids[0]), b = String(ids[ids.length - 1]);
      if (pts.length > 1 && a !== b) {
        nodes[a] = { x: pt[ids[0]][0], y: pt[ids[0]][1] }; nodes[b] = { x: pt[ids[ids.length - 1]][0], y: pt[ids[ids.length - 1]][1] };
        const id = `${r.way.id}.${start}`;
        if (fwd) edges.push({ id: id + 'f', from: a, to: b, pts, ...props });
        if (back) edges.push({ id: id + 'r', from: b, to: a, pts: pts.slice().reverse(), ...props });
      }
      start = i;
    }
  }
  const merged = mergeClusters(nodes, edges);
  junctionBoxes(nodes, merged);
  return { nodes, edges: merged, signals: sigs, proj, bbox };
}

// Where cars stop. The OSM node is the CENTER of the intersection; the stop bar sits behind the cross street's
// curb plus a crosswalk. So the conflict box (= stop bar to stop bar) is sized from the widest road meeting there:
// half its paved width + ~2.5 m setback, plus the spread of merged junction points. Width comes from the lanes tag,
// else a per-class default (3.3 m/lane). Capped so short blocks between junctions still leave room to queue.
const LANE_W = 3.3, STOP_SETBACK = 2.5, DEF_LANES = { 1: 2, 2: 2, 3: 4, 4: 4, 5: 6 };   // total, both directions
function junctionBoxes(nodes, edges) {
  const key = (e) => e.id.slice(0, -1), twoWay = new Set(), byKey = {};
  for (const e of edges) { if (byKey[key(e)]) twoWay.add(key(e)); byKey[key(e)] = e; }
  const width = (e) => (e.lanes || Math.max(1, (DEF_LANES[e.rank] || 2) / (twoWay.has(key(e)) ? 1 : 2))) * LANE_W;
  const len = (e) => { let s = 0; for (let i = 1; i < e.pts.length; i++) s += Math.hypot(e.pts[i][0] - e.pts[i - 1][0], e.pts[i][1] - e.pts[i - 1][1]); return s; };
  const at = {};
  for (const e of edges) for (const n of [e.from, e.to]) (at[n] ||= new Map()).set(key(e), e);
  for (const id in at) {
    if (at[id].size < 3) continue;   // not a junction
    const roads = [...at[id].values()];
    const ext = nodes[id].merged ? nodes[id].box / 2 - 5 : 0;   // spread of merged points (see mergeClusters)
    let half = Math.max(...roads.map(width)) / 2 + STOP_SETBACK + ext;
    half = Math.min(half, 0.4 * Math.min(...roads.map(len)), 25);
    nodes[id].box = 2 * Math.max(half, 4);
  }
}

// OSM draws a divided road meeting another road as 2-4 junction points a few meters apart. To drivers that's ONE
// intersection (one signal controller, one conflict area), so junction points joined by a short road are merged
// into one node at their center. Without this, cars get trapped on the stub between two separately-run signals.
const CLUSTER_M = 25;
function mergeClusters(nodes, edges) {
  const nb = {};
  for (const e of edges) { (nb[e.from] ||= new Set()).add(e.to); (nb[e.to] ||= new Set()).add(e.from); }
  const isJ = (id) => nb[id] && nb[id].size > 2;
  const len = (e) => { let s = 0; for (let i = 1; i < e.pts.length; i++) s += Math.hypot(e.pts[i][0] - e.pts[i - 1][0], e.pts[i][1] - e.pts[i - 1][1]); return s; };
  const par = {};
  const find = (x) => (par[x] === undefined || par[x] === x ? x : (par[x] = find(par[x])));
  for (const e of edges) if (isJ(e.from) && isJ(e.to) && len(e) < CLUSTER_M) { const a = find(e.from), b = find(e.to); if (a !== b) { par[a] = a; par[b] = a; } }
  const groups = {};
  for (const id in nodes) { const r = find(id); if (r !== id || par[id] !== undefined) (groups[r] ||= new Set()).add(id); }
  const to = {};
  for (const r in groups) {
    const ids = [...groups[r]];
    if (ids.length < 2) continue;
    const cx = ids.reduce((s, i) => s + nodes[i].x, 0) / ids.length, cy = ids.reduce((s, i) => s + nodes[i].y, 0) / ids.length;
    const ext = Math.max(...ids.map((i) => Math.hypot(nodes[i].x - cx, nodes[i].y - cy)));
    for (const i of ids) { to[i] = r; if (i !== r) delete nodes[i]; }
    nodes[r] = { x: cx, y: cy, box: Math.min(40, 2 * ext + 10), merged: ids };
  }
  const out = [];
  for (const e of edges) {
    const f = to[e.from] || e.from, t = to[e.to] || e.to;
    if (f === t) continue;   // the stub inside the intersection: gone
    const pts = e.pts.map((p) => p.slice());
    if (f !== e.from) pts[0] = [nodes[f].x, nodes[f].y];
    if (t !== e.to) pts[pts.length - 1] = [nodes[t].x, nodes[t].y];
    out.push({ ...e, from: f, to: t, pts });
  }
  return out;
}

// Headless run for "Test fix" (design 11k): same demand, same seeds, warm-up then measure. Returns averages over
// seeds plus the seed-to-seed spread so a difference smaller than the noise isn't sold as an improvement.
// node = optional junction to report local delay for. Generator: yields after each chunk so the UI stays live.
function* runScenario(net, { vph, minutes = 15, warm = 5, seeds = [1, 2, 3], node = null }) {
  const out = [];
  for (const seed of seeds) {
    const S = createNetSim(net, { seed });
    let d0 = 0, l0 = 0, n0 = 0, w0 = 0;
    const T = (warm + minutes) * 60;
    while (S.t < T) {
      for (let i = 0; i < 300 && S.t < T; i++) {
        spawnTick(S, vph); stepNet(S);
        if (S.k === warm * 600) { d0 = S.done; l0 = S.lost; n0 = S.tripSum; w0 = nodeLost(S, node); }
      }
      yield (out.length + S.t / T) / seeds.length;
    }
    const trips = S.done - d0;
    out.push({ trips, trip: (S.tripSum - n0) / Math.max(1, trips), lost: (S.lost - l0) / 3600, local: (nodeLost(S, node) - w0) / 3600,
      onRoad: S.cars.length, bad: S.collisions + S.boxConflicts });
  }
  const avg = (k) => out.reduce((s, r) => s + r[k], 0) / out.length;
  const spread = (k) => Math.max(...out.map((r) => r[k])) - Math.min(...out.map((r) => r[k]));
  return { runs: out, trips: avg('trips'), trip: avg('trip'), lost: avg('lost'), local: avg('local'), onRoad: avg('onRoad'),
    bad: out.reduce((s, r) => s + r.bad, 0), noise: { trip: spread('trip'), lost: spread('lost') } };
}
function nodeLost(S, node) {   // seconds lost blamed on one junction so far
  if (!node) return 0;
  let s = 0;
  for (const k in S.blame) if (k.endsWith(' @ ' + node)) s += S.blame[k];
  return s;
}

// local meters -> [lon, lat]
const osmLonLat = (proj, x, y) => [proj.lon0 + x / proj.kx, proj.lat0 + y / proj.ky];

// A trip: enter at a map edge, wander the streets (mostly straight on, sometimes turning, no U-turns),
// leave at another edge. shortcut: random-walk trips stand in for real origin-destination demand (design 11i).
function osmRoute(net, first, rnd, maxN = 120) {
  const route = [first];
  let cur = first;
  while (route.length < maxN) {
    const e = net.edges[cur];
    if (net.deg[e.to] <= 1) return route;   // reached a map edge / dead end: trip over
    let opts = net.outs[e.to].filter((o) => net.edges[o].to !== e.from && Math.abs(turnAngle(net, cur, o)) < 2.6);   // no U-turns
    if (!opts.length) opts = net.outs[e.to];
    if (!opts.length) return route;
    const wts = opts.map((o) => {
      const ta = Math.abs(turnAngle(net, cur, o));
      return (ta < 0.5 ? 4 : 1) * (net.edges[o].rank >= e.rank ? 2 : 1);   // prefer straight, prefer staying on big roads
    });
    let x = rnd() * wts.reduce((a, b) => a + b, 0), k = 0;
    while ((x -= wts[k]) > 0) k++;
    cur = opts[k];
    route.push(cur);
  }
  return null;   // wandered too long: don't use this trip
}

// entry roads = roads leaving a map-edge node; bigger roads bring more cars
function osmEntries(net) {
  // a car must appear with room to see and negotiate the first junction, never inside its box
  const room = (e) => !net.junctions.has(e.to) || e.len > (net.nodes[e.to].box || 8) / 2 + 25;
  // a dead end made by a road closure is not a map edge: no cars appear there
  return net.list.filter((e) => net.deg[e.from] <= 1 && !net.closedAt.has(e.from) && room(e)).map((e) => ({ id: e.id, w: e.rank * e.rank }));
}

// spawn cars at `vph` vehicles/hour spread over the entries (Poisson-ish, deterministic per seed)
function spawnTick(S, vph, maxCars = 600) {
  if (!S.entries) { S.entries = osmEntries(S.net); S.drng = nRng(S.p.seed * 7 + 3); }
  if (!S.entries.length) return;
  S.spawnAcc += (vph / 3600) * S.p.dt;
  while (S.spawnAcc >= 1) {
    S.spawnAcc -= 1;
    if (S.cars.length >= maxCars) continue;
    let x = S.drng() * S.entries.reduce((a, b) => a + b.w, 0), k = 0;
    while ((x -= S.entries[k].w) > 0) k++;
    const route = osmRoute(S.net, S.entries[k].id, S.drng);
    if (!route) continue;
    const c = addCar(S, route, 0, 0, 0, false);
    sortEdges(S);
    const LD = netLeaderOf(S, c);
    if (LD && LD.gap < 20) { S.cars.pop(); sortEdges(S); continue; }   // entry backed up: this car never shows up
    c.v = (LD && LD.gap < 60 ? 0.3 : 0.8) * (S.net.edges[route[0]].vmax || S.p.vmax);
    c.hv.fill(c.v);
  }
}

if (typeof module !== 'undefined') {
  // node: pull net.js helpers into scope
  const N = require('./net.js');
  Object.assign(globalThis, { createNetSim: N.createNetSim, stepNet: N.stepNet, turnAngle: N.turnAngle, nRng: N.nRng, addCar: N.addCar, sortEdges: N.sortEdges, netLeaderOf: N.netLeaderOf });
  module.exports = { runScenario, OSM_CLASS, osmQuery, osmToBase, osmLonLat, osmRoute, osmEntries, spawnTick };
}
