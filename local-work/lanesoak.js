// lane-connection soak: per area, 600 s at 50% rush; trips, lane changes, stuck cars, delay, worst nodes
const D = 'C:/Users/godis/projects/traffic98/sandbox/', fs = require('fs');
const N = require(D + 'net.js'), O = require(D + 'osm.js');
const share = 0.5, INSIDE = 0.5, T = +(process.argv[2] || 600), only = process.argv[3];
(async () => {
  const areas = { houston_katy: [29.780, -95.565, 29.792, -95.545], la_405: [33.930, -118.375, 33.945, -118.360] };
  const list = [];
  for (const [n, b] of Object.entries(areas)) if (!only || only === n)
    list.push([n, await (await fetch(`http://localhost:8098/osm?bbox=${b.join(',')}&bld=0`)).json(), b]);
  if (!only || only === 'fairfax_big') list.push(['fairfax_big', JSON.parse(fs.readFileSync(D + 'data/big.json', 'utf8')), [38.835, -77.330, 38.865, -77.280]]);
  for (const [name, osm, b] of list) {
    const net = N.buildNet(O.osmToBase({ elements: osm.elements.filter((e) => e.type === 'node' || (e.tags && e.tags.highway)) }, b));
    const laneKm = net.list.reduce((s, e) => s + e.len * (e.nl || 1), 0) / 1000;
    const vph = Math.round(share * O.osmDemand(net) / (1 - INSIDE)), maxCars = Math.max(600, Math.min(8000, Math.round(25 * laneKm)));
    const S = N.createNetSim(net, { seed: 1 }); O.fillRoads(S, vph, maxCars);
    const t0 = Date.now(), still = new Map();
    while (S.t < T) {
      O.spawnTick(S, vph, maxCars, INSIDE); N.stepNet(S);
      if (S.k % 10 === 0) for (const c of S.cars) { if (c.v < 0.5) { if (!still.has(c)) still.set(c, S.t); } else still.delete(c); }
    }
    const stuck = [...still.entries()].filter(([c, t]) => S.cars.includes(c) && S.t - t > 120);
    const at = {};
    for (const [c] of stuck) { const k = c.root + ' @ ' + c.at; at[k] = (at[k] || 0) + 1; }
    const fast = net.list.filter((e) => (e.rank || 0) >= 4);
    const vFast = S.cars.filter((c) => (net.edges[c.route[c.ri]].rank || 0) >= 4);
    console.log(name, `cars ${S.cars.length} done ${S.done} lc ${S.laneChanges} wrong ${S.wrongLane} coll ${S.collisions} box ${S.boxConflicts} stuck>2m ${stuck.length} lost ${(S.lost / 3600).toFixed(1)} veh-h  fastroads mean v ${(vFast.reduce((s, c) => s + c.v, 0) / Math.max(1, vFast.length) * 3.6).toFixed(0)} km/h  (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
    console.log('  top blame', N.topBlame(S, 5).map((x) => `${x.why} ${(x.share * 100).toFixed(0)}%`).join(' | '));
    console.log('  stuck at', Object.entries(at).sort((a, b) => b[1] - a[1]).slice(0, 4));
  }
})();
