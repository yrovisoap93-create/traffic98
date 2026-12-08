'use strict';
// matching.js (T4) — map normalized real-world events onto sim network edges.
//
// Network shape = sandbox/osm.js osmToBase() output:
//   { nodes: {id:{x,y}}, edges: [{id, from, to, pts:[[x,y],...], vmax, name, ...}], ... }
// Events = normalize.js output: {kind, x, y, ...} — same local-meter frame.
//
// Matching = nearest point on any edge polyline, kept only within `toleranceM`
// (default 30 m: feed GPS error + work-zone centroids sit off the carriageway).
// Deterministic: input order preserved, no RNG, no clock.

// Distance from point (px,py) to segment a->b, plus parameter t in [0,1] along it.
function distToSeg(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const L2 = dx * dx + dy * dy;
  let t = L2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / L2 : 0;
  t = Math.max(0, Math.min(1, t));
  const cx = ax + t * dx, cy = ay + t * dy;
  return { d: Math.hypot(px - cx, py - cy), t, cx, cy };
}

// Nearest edge within tol meters -> {edge, d, t (arc-length fraction 0..1), snap:{x,y}} | null
// `net.edges` may be an array (osmToBase output) or an id->edge map (buildNet output).
function nearestEdge(net, x, y, tol = 30) {
  const edges = Array.isArray(net.edges) ? net.edges : Object.values(net.edges || {});
  let best = null;
  for (const e of edges) {
    const pts = e.pts;
    if (!pts || pts.length < 2) continue;
    // cumulative arc lengths for an honest t along the whole polyline
    const segLen = [], cum = [0];
    let total = 0;
    for (let i = 0; i + 1 < pts.length; i++) {
      const L = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
      segLen.push(L); total += L; cum.push(total);
    }
    if (total <= 0) continue;
    for (let i = 0; i + 1 < pts.length; i++) {
      const r = distToSeg(x, y, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
      if (!best || r.d < best.d) {
        best = { edge: e, d: r.d, t: (cum[i] + r.t * segLen[i]) / total, snap: { x: r.cx, y: r.cy } };
      }
    }
  }
  return best && best.d <= tol ? best : null;
}

// Match a list of normalized events. Returns a new array, same order, each event
// extended with {matched, edgeId, distM, t, snap} (edgeId/distM/t/snap null when unmatched).
function matchEvents(net, events, opts = {}) {
  const tol = opts.toleranceM != null ? opts.toleranceM : 30;
  return events.map((ev) => {
    const m = nearestEdge(net, ev.x, ev.y, tol);
    if (!m) return Object.assign({}, ev, { matched: false, edgeId: null, distM: null, t: null, snap: null });
    return Object.assign({}, ev, { matched: true, edgeId: m.edge.id, distM: m.d, t: m.t, snap: m.snap });
  });
}

module.exports = { distToSeg, nearestEdge, matchEvents };