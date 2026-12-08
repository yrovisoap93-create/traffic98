// Traffic98 single-lane engine: IDM + per-driver profiles + reaction delay + accel noise.
// Tracks: 'ring' (Sugiyama loop) and 'signal' (straight approach to a fixed-time signal).
// Classic script (works from file://) that also exports for node tests.

const DEFAULTS = {
  track: 'ring',
  n: 22, length: 230,                        // ring
  roadLen: 600, stopX: 400, demand: 1500,    // signal track (demand veh/h at entry)
  cycle: 90, green: 40, yellow: 4,           // fixed-time signal, red = rest
  vmax: 50 / 3.6,
  T: 1.0, s0: 1.5, a: 2.0, b: 2.0,           // IDM means (calibrated: sat flow ~1840 veh/h, lost ~2 s)
  tau: 0.5, noise: 0.3, spread: 0.15,        // human factors
  len: 4.5, dt: 0.1, seed: 1,
};
const TAU_MAX = 2.0;      // s, history kept for reaction delay
const B_EMERG = 9.0;      // m/s², physical braking limit
const H = Math.ceil(TAU_MAX / 0.1) + 1;  // shortcut: history sized for dt = 0.1, derive from dt if it ever changes

function mulberry32(seed) {
  let t = seed >>> 0;
  return () => {
    t += 0x6D2B79F5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}
function gauss(r) { return Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r()); }
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

function idm(v, dv, s, v0, T, s0, a, b) {
  const ss = s0 + Math.max(0, v * T + (v * dv) / (2 * Math.sqrt(a * b)));
  return a * (1 - Math.pow(v / v0, 4) - Math.pow(ss / Math.max(s, 0.1), 2));
}

// Fixed-time signal: red first, then green, then yellow.
function phase(p, t) {
  const red = p.cycle - p.green - p.yellow;
  const tc = ((t % p.cycle) + p.cycle) % p.cycle;
  return tc < red ? 'R' : tc < red + p.green ? 'G' : 'Y';
}

// Driver = fixed z-scores; effective params recomputed from current means so sliders apply live.
function drv(S, c) {
  const p = S.p, m = (j) => clamp(1 + p.spread * c.z[j], 0.5, 1.5);
  return {
    v0: p.vmax * m(0), T: p.T * m(1), s0: p.s0 * m(2), a: p.a * m(3), b: p.b * m(4),
    tau: clamp(p.tau * m(5), 0, TAU_MAX), aggr: clamp(c.z[6] * 0.5, -1, 1),
  };
}

function newCar(S, x, v) {
  const c = { id: S.nextId++, x, v, acc: 0, len: S.p.len, z: [], hx: new Float64Array(H), hv: new Float64Array(H),
    brakeUntil: -1, yd: null, tIn: S.t };
  for (let j = 0; j < 7; j++) c.z.push(gauss(S.r));
  c.hx.fill(x); c.hv.fill(v);
  return c;
}

function createSim(params) {
  const p = { ...DEFAULTS, ...params };
  const S = { p, r: mulberry32(p.seed), t: 0, k: 0, nextId: 0, cars: [], collisions: 0, crossings: [],
    redRunners: 0, exits: [], nextArrival: 0, waiting: 0, cycles: [], cur: null };
  if (p.track === 'ring') {
    for (let i = 0; i < p.n; i++) S.cars.push(newCar(S, ((p.n - 1 - i) * p.length) / p.n, 0)); // index 0 = front
  }
  return S;
}
const createRing = (params) => createSim({ ...params, track: 'ring' });

// leader of car i (or null), with ring wrap
function leaderOf(S, i) {
  const cars = S.cars;
  if (i > 0) return { c: cars[i - 1], wrap: 0 };
  return S.p.track === 'ring' && cars.length > 1 ? { c: cars[cars.length - 1], wrap: S.p.length } : null;
}

function step(S) {
  const p = S.p, dt = p.dt, cars = S.cars, sig = p.track === 'signal';
  for (let i = 0; i < cars.length; i++) {
    const c = cars[i], d = drv(S, c);
    const lag = Math.min(Math.round(d.tau / dt), H - 1, S.k);
    const h = (S.k - lag) % H, ox = c.hx[h], ov = c.hv[h];   // what the driver "knows" (tau ago)
    let acc = d.a * (1 - Math.pow(ov / d.v0, 4));
    const L = leaderOf(S, i);
    if (L) {
      const lx = L.c.hx[h] + L.wrap, lv = L.c.hv[h];
      acc = idm(ov, ov - lv, lx - L.c.len - ox, d.v0, d.T, d.s0, d.a, d.b);
      // reflex: if actually critically close, react now
      const sNow = L.c.x + L.wrap - L.c.len - c.x;
      if (sNow < d.s0) acc = Math.min(acc, idm(c.v, c.v - L.c.v, sNow, d.v0, d.T, d.s0, d.a, d.b));
      // looming: closing fast on a slower car (e.g. queue tail) -> brake as hard as needed, no delay
      if (c.v > L.c.v) {
        const need = (c.v * c.v - L.c.v * L.c.v) / (2 * Math.max(sNow - 0.5, 0.05));
        if (need > d.b) acc = Math.min(acc, -need);
      }
    }
    if (sig && c.x < p.stopX) {
      const seen = phase(p, S.t - lag * dt), dist = p.stopX - ox;
      if (seen === 'G') c.yd = null;
      else if (c.yd === null) {
        // dilemma zone: stop if it can stop with (aggression-adjusted) comfortable braking, else go
        const bY = d.b * (1.3 - 0.4 * d.aggr);
        c.yd = seen === 'Y' && dist < (ov * ov) / (2 * bY) ? 'go' : 'stop';
      }
      if (c.yd === 'stop') acc = Math.min(acc, idm(ov, ov, dist, d.v0, d.T, 0.5, d.a, d.b));
    }
    acc += p.noise * gauss(S.r);
    if (S.t < c.brakeUntil) acc = Math.min(acc, -3);
    c.acc = clamp(acc, -B_EMERG, d.a * 1.5);
  }
  for (const c of cars) {
    const x0 = c.x, v1 = c.v + c.acc * dt;
    if (v1 < 0) { c.x += c.v > 0 ? -(c.v * c.v) / (2 * c.acc) : 0; c.v = 0; }
    else { c.x += c.v * dt + 0.5 * c.acc * dt * dt; c.v = v1; }
    if (sig) {
      if (x0 < p.stopX && c.x >= p.stopX && phase(p, S.t) === 'R' && c.yd !== 'go') S.redRunners++;
      // headways are counted when the rear bumper clears the stop line (HCM uses rear axle)
      if (x0 - c.len < p.stopX && c.x - c.len >= p.stopX) {
        S.crossings.push(S.t);
        if (S.cur && S.cur.queued.has(c.id)) S.cur.times.push(S.t);
      }
    } else if (Math.floor(c.x / p.length) > Math.floor(x0 / p.length)) S.crossings.push(S.t);
  }
  // hard non-overlap guard; any hit here is a model bug, counted and shown
  for (let i = cars.length - 1; i >= 0; i--) {
    const L = leaderOf(S, i);
    if (!L) continue;
    const lim = L.c.x + L.wrap - L.c.len - 0.05;
    if (cars[i].x > lim) { S.collisions++; cars[i].x = lim; cars[i].v = Math.min(cars[i].v, L.c.v); }
  }
  if (sig) signalBookkeeping(S);
  S.k++; S.t += dt;
  const h = S.k % H;
  for (const c of cars) { c.hx[h] = c.x; c.hv[h] = c.v; }
  while (S.crossings.length && S.crossings[0] < S.t - 300) S.crossings.shift();
}

function signalBookkeeping(S) {
  const p = S.p, cars = S.cars, red = p.cycle - p.green - p.yellow;
  const tc = ((S.t % p.cycle) + p.cycle) % p.cycle;
  // green onset: snapshot the standing queue for saturation-headway measurement
  if (Math.abs(tc - red) < p.dt / 2) {
    if (S.cur) S.cycles.push(S.cur);
    if (S.cycles.length > 50) S.cycles.shift();
    const queued = new Set();
    for (const c of cars) if (c.x < p.stopX && c.v < 1 && c.yd === 'stop') queued.add(c.id);
    S.cur = { start: S.t, queued, n: queued.size, times: [] };
  }
  while (cars.length && cars[0].x > p.roadLen) {
    const c = cars.shift();
    S.exits.push({ t: S.t, delay: S.t - c.tIn - p.roadLen / drv(S, c).v0 });
    if (S.exits.length > 200) S.exits.shift();
  }
  // arrivals: Poisson at `demand` veh/h, held in an entry queue if there's no room
  while (S.t >= S.nextArrival) {
    S.waiting++;
    S.nextArrival += -Math.log(1 - S.r()) * 3600 / Math.max(p.demand, 1);
  }
  if (S.waiting) {
    const last = cars[cars.length - 1];
    let v = p.vmax;
    if (last) {
      const gap = last.x - last.len;
      if (gap < p.s0 + 1) return;
      v = Math.min(p.vmax, Math.max(last.v, (gap - p.s0) / p.T));
    }
    cars.push(newCar(S, 0, v)); S.waiting--;
  }
}

// Saturation headway (mean of queue headways 5+) and start-up lost time (sum of excess over first 4).
function saturation(S, minQueue = 10) {
  const hs = [], first4 = [[], [], [], []];
  const all = S.cur ? [...S.cycles, S.cur] : S.cycles;
  for (const cy of all) {
    if (cy.n < minQueue) continue;
    const t = cy.times;
    for (let i = 0; i < t.length; i++) {
      const hw = i === 0 ? t[0] - cy.start : t[i] - t[i - 1];
      if (i < 4) first4[i].push(hw); else hs.push(hw);
    }
  }
  if (hs.length < 10) return null;
  const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  const hsat = mean(hs);
  return { hsat, satFlow: 3600 / hsat, lost: first4.reduce((s, a) => s + (a.length ? mean(a) - hsat : 0), 0),
    first: first4.map(mean) };
}

function stats(S) {
  const cars = S.cars, n = cars.length;
  let sum = 0, min = Infinity, sq = 0;
  for (const c of cars) { sum += c.v; min = Math.min(min, c.v); sq += c.v * c.v; }
  const mean = n ? sum / n : 0, window = Math.min(S.t, 300), ex = S.exits;
  return {
    n, mean, min: n ? min : 0, std: n ? Math.sqrt(Math.max(0, sq / n - mean * mean)) : 0,
    flow: window > 30 ? (S.crossings.length * 3600) / window : 0,
    delay: ex.length ? ex.reduce((s, e) => s + e.delay, 0) / ex.length : 0,
  };
}

function tapBrakes(S, i = 0, secs = 2) { if (S.cars[i]) S.cars[i].brakeUntil = S.t + secs; }

if (typeof module !== 'undefined') module.exports = { DEFAULTS, createSim, createRing, step, stats, saturation, phase, tapBrakes, drv };
