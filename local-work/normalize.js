'use strict';
// normalize.js (T3) — real traffic-feed records -> sim events.
//
// Pure functions, no deps, deterministic: no RNG, no clock inside the transforms.
// Callers pass `now` (ms epoch) for time-window filtering; omit it to keep everything.
//
// Coordinate transform is IDENTICAL to sandbox/osm.js (lines 26-32):
//   x = (lon - lon0) * kx,  y = (lat - lat0) * ky      [local meters]
//   kx = 111320 * cos(lat0 * pi/180),  ky = 110574
// so normalized events land on the same map the sim draws.
//
// Event kinds: 'work-zone' | 'closed-lane' | 'incident'
// Separate outputs (not events): cameras (T6 window), speedObs (speedCompare).
//
// Feed quirks handled here (all observed in the 2026-12-08 fixtures):
//  - CHART speeds are mph; top-level `speed` reads 0 at night; zone speeds carry
//    65535 (0xFFFF uint16) as a no-data sentinel -> cleanSpeed() filters both.
//  - CHART closure dates use -1 as "no date" sentinel; incidents use epoch ms.
//  - WZDx geometry is Point/MultiPoint/LineString -> centroid as the event position.
//  - DC camera layer can be empty -> normalizeDcCameras returns [] honestly.

// ---------- projection (same constants as osm.js) ----------
function makeProj(bbox) {
  const [s, w, n, e] = bbox;
  const lat0 = (s + n) / 2, lon0 = (w + e) / 2;
  const kx = 111320 * Math.cos((lat0 * Math.PI) / 180), ky = 110574;
  return { lat0, lon0, kx, ky, bbox };
}
function toXY(proj, lon, lat) {
  return { x: (lon - proj.lon0) * proj.kx, y: (lat - proj.lat0) * proj.ky };
}
function inBbox(bbox, lat, lon) {
  const [s, w, n, e] = bbox;
  return lat >= s && lat <= n && lon >= w && lon <= e;
}

// CHART mph sanity: 0 = no-vehicle/night reading, 65535 = uint16 no-data sentinel.
function cleanSpeed(v) {
  if (typeof v !== 'number' || !isFinite(v)) return null;
  if (v <= 0 || v >= 1000) return null;
  return v;
}

// WZDx geometry -> representative [lon, lat] (centroid of all coordinate pairs).
function geomCentroid(geom) {
  if (!geom || !geom.coordinates) return null;
  const pts = [];
  const collect = (c) => {
    if (typeof c[0] === 'number') { pts.push(c); return; }
    c.forEach(collect);
  };
  collect(geom.coordinates);
  if (!pts.length) return null;
  let lon = 0, lat = 0;
  for (const p of pts) { lon += p[0]; lat += p[1]; }
  return [lon / pts.length, lat / pts.length];
}

// time-window filter; returns false only when BOTH bounds parse and `now` is outside.
function inWindow(startMs, endMs, now) {
  if (now == null) return true;
  if (startMs != null && isFinite(startMs) && startMs > 0 && now < startMs) return false;
  if (endMs != null && isFinite(endMs) && endMs > 0 && now > endMs) return false;
  return true;
}
function parseMs(v) {
  if (v == null) return null;
  if (typeof v === 'number') return v > 0 ? v : null;      // -1 = "no date" sentinel
  const t = Date.parse(v);
  return isFinite(t) ? t : null;
}

// ---------- MDOT WZDx work zones ----------
function normalizeWzdx(json, proj, opts = {}) {
  const events = [];
  const stats = { kept: 0, skippedNoGeom: 0, skippedWindow: 0 };
  if (!json || !Array.isArray(json.features)) return { events, stats };
  for (const f of json.features) {
    const c = geomCentroid(f.geometry);
    if (!c) { stats.skippedNoGeom++; continue; }
    const p = f.properties || {};
    const startMs = parseMs(p.start_date), endMs = parseMs(p.end_date);
    if (!inWindow(startMs, endMs, opts.now)) { stats.skippedWindow++; continue; }
    const { x, y } = toXY(proj, c[0], c[1]);
    const base = {
      kind: 'work-zone', source: 'mdot-wzdx',
      x, y, lon: c[0], lat: c[1], inBbox: inBbox(proj.bbox, c[1], c[0]),
      startDate: p.start_date || null, endDate: p.end_date || null,
      vehicleImpact: p.vehicle_impact || null,
      details: p.core_details || p.description || null,
    };
    events.push(base);
    // one closed-lane event per closed general/shoulder lane in the zone
    const lanes = Array.isArray(p.lanes) ? p.lanes : [];
    for (const ln of lanes) {
      if (!ln || String(ln.status).toLowerCase() !== 'closed') continue;
      events.push(Object.assign({}, base, {
        kind: 'closed-lane',
        laneOrder: ln.order != null ? ln.order : null,
        laneType: ln.type || null,
      }));
    }
    stats.kept++;
  }
  return { events, stats };
}

// ---------- CHART incidents/events ----------
function normalizeChartEvents(json, proj, opts = {}) {
  const events = [];
  const stats = { kept: 0, skippedNoCoord: 0 };
  if (!json || !Array.isArray(json.data)) return { events, stats };
  for (const rec of json.data) {
    const lat = rec.lat, lon = rec.lon;
    if (typeof lat !== 'number' || typeof lon !== 'number' || !isFinite(lat) || !isFinite(lon)) { stats.skippedNoCoord++; continue; }
    const { x, y } = toXY(proj, lon, lat);
    events.push({
      kind: 'incident', source: 'chart-events',
      x, y, lon, lat, inBbox: inBbox(proj.bbox, lat, lon),
      description: rec.description || rec.name || null,
      incidentType: rec.incidentType || rec.type || null,
      direction: rec.direction || null,
      closed: rec.closed === true,
      lanesStatus: rec.lanesStatus || null,
      createTime: parseMs(rec.createTime),
    });
    stats.kept++;
  }
  return { events, stats };
}

// ---------- CHART active closures ----------
function normalizeChartClosures(json, proj, opts = {}) {
  const events = [];
  const stats = { kept: 0, skippedNoCoord: 0, skippedWindow: 0 };
  if (!json || !Array.isArray(json.data)) return { events, stats };
  for (const rec of json.data) {
    const lat = rec.lat, lon = rec.lon;
    if (typeof lat !== 'number' || typeof lon !== 'number' || !isFinite(lat) || !isFinite(lon)) { stats.skippedNoCoord++; continue; }
    const startMs = parseMs(rec.closureStartDate), endMs = parseMs(rec.closureEndDate);
    if (!inWindow(startMs, endMs, opts.now)) { stats.skippedWindow++; continue; }
    const { x, y } = toXY(proj, lon, lat);
    const base = {
      kind: 'closed-lane', source: 'chart-closures',
      x, y, lon, lat, inBbox: inBbox(proj.bbox, lat, lon),
      description: rec.description || rec.name || null,
      closureId: rec.id || rec.trackingNumber || null,
      endDate: endMs,
    };
    const lanes = Array.isArray(rec.lanes) ? rec.lanes : [];
    const closedLanes = lanes.filter(l => l && String(l.laneStatus).toLowerCase() === 'closed');
    if (closedLanes.length) {
      for (const ln of closedLanes) {
        events.push(Object.assign({}, base, {
          laneDescription: ln.laneDescription || null,
          laneDirection: ln.laneDirection || null,
          laneType: ln.laneType || null,
        }));
      }
    } else {
      // no lane detail: one event carrying the summary string
      events.push(Object.assign({}, base, {
        laneDescription: rec.lanesStatus || null,
        laneDirection: rec.direction || null,
        laneType: null,
      }));
    }
    stats.kept++;
  }
  return { events, stats };
}

// ---------- CHART cameras (T6) ----------
function normalizeChartCameras(json, proj) {
  const cameras = [];
  if (!json || !Array.isArray(json.data)) return { cameras };
  for (const rec of json.data) {
    const lat = rec.lat, lon = rec.lon;
    if (typeof lat !== 'number' || typeof lon !== 'number' || !isFinite(lat) || !isFinite(lon)) continue;
    const { x, y } = toXY(proj, lon, lat);
    const streamUrl = (rec.cctvIp && rec.id)
      ? `https://${rec.cctvIp}/rtplive/${rec.id}/playlist.m3u8`
      : (rec.publicVideoURL || null);
    cameras.push({
      id: rec.id || null, name: rec.name || rec.description || null,
      x, y, lon, lat, inBbox: inBbox(proj.bbox, lat, lon),
      streamUrl, opStatus: rec.opStatus || null,
      route: [rec.routePrefix, rec.routeNumber, rec.routeSuffix].filter(Boolean).join(' ') || null,
      milePost: rec.milePost != null ? rec.milePost : null,
      categories: Array.isArray(rec.cameraCategories) ? rec.cameraCategories : [],
    });
  }
  return { cameras };
}

// ---------- CHART travel-time-source spot speeds (speedCompare) ----------
function normalizeChartSpeeds(json, proj) {
  const speedObs = [];
  if (!json || !Array.isArray(json.data)) return { speedObs };
  for (const rec of json.data) {
    const lat = rec.lat, lon = rec.lon;
    if (typeof lat !== 'number' || typeof lon !== 'number' || !isFinite(lat) || !isFinite(lon)) continue;
    const { x, y } = toXY(proj, lon, lat);
    speedObs.push({
      id: rec.id || null, name: rec.name || null,
      x, y, lon, lat, inBbox: inBbox(proj.bbox, lat, lon),
      speedTop: cleanSpeed(rec.speed),                 // mph or null
      opStatus: rec.opStatus || null,
      lastUpdateTime: rec.lastUpdateTime != null ? rec.lastUpdateTime : null,
      zones: (Array.isArray(rec.zones) ? rec.zones : []).map(z => ({
        bearing: z.bearing != null ? z.bearing : null,
        direction: z.direction || null,
        speed: cleanSpeed(z.speed),                    // mph or null (65535 sentinel filtered)
      })),
    });
  }
  return { speedObs };
}

// ---------- DC open-data camera layer (ArcGIS; may be empty) ----------
function normalizeDcCameras(json, proj) {
  const cameras = [];
  const features = (json && Array.isArray(json.features)) ? json.features : [];
  for (const f of features) {
    const a = f.attributes || {};
    // layer schema not yet observed (0 features at fetch time) - probe common key shapes
    const lat = [a.Latitude, a.latitude, a.LAT, a.Y].find(v => typeof v === 'number');
    const lon = [a.Longitude, a.longitude, a.LON, a.X].find(v => typeof v === 'number');
    if (lat == null || lon == null) continue;
    const { x, y } = toXY(proj, lon, lat);
    cameras.push({
      id: a.OBJECTID != null ? String(a.OBJECTID) : null,
      name: a.Name || a.name || a.DESCRIPTION || null,
      x, y, lon, lat, inBbox: inBbox(proj.bbox, lat, lon),
      streamUrl: a.VideoURL || a.video_url || null,
      opStatus: null, route: a.Route || a.ROUTE || null, milePost: null, categories: ['dc-open-data'],
    });
  }
  return { cameras };
}

// ---------- all-in-one ----------
function normalizeAll(feeds, opts = {}) {
  const bbox = opts.bbox || [38.8420, -77.3130, 38.8500, -77.2995];  // osmtest.js bbox default
  const proj = opts.proj || makeProj(bbox);
  const out = { events: [], cameras: [], speedObs: [], stats: {} };
  const wz = normalizeWzdx(feeds.wzdx, proj, opts);
  const ev = normalizeChartEvents(feeds.events, proj, opts);
  const cl = normalizeChartClosures(feeds.closures, proj, opts);
  const cm = normalizeChartCameras(feeds.cameras, proj);
  const dcm = normalizeDcCameras(feeds.dcCameras, proj);
  const sp = normalizeChartSpeeds(feeds.speeds, proj);
  out.events.push(...wz.events, ...ev.events, ...cl.events);
  out.cameras.push(...cm.cameras, ...dcm.cameras);
  out.speedObs = sp.speedObs;
  out.stats = {
    wzdx: wz.stats, chartEvents: ev.stats, chartClosures: cl.stats,
    cameras: { mdot: cm.cameras.length, dc: dcm.cameras.length },
    speeds: { sensors: sp.speedObs.length },
    inBbox: out.events.filter(e => e.inBbox).length,
  };
  return out;
}

module.exports = {
  makeProj, toXY, inBbox, cleanSpeed, geomCentroid, inWindow, parseMs,
  normalizeWzdx, normalizeChartEvents, normalizeChartClosures,
  normalizeChartCameras, normalizeChartSpeeds, normalizeDcCameras, normalizeAll,
};