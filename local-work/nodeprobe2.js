// Static probe: geometry + boxClash matrix at given nodes.
// usage: node nodeprobe2.js [bbox] node1 node2 ...
const D = 'C:/Users/godis/projects/traffic98/sandbox/';
const N = require(D + 'net.js'), O = require(D + 'osm.js');
const args = process.argv.slice(2);
const bbox = args[0] && args[0].split(',').length === 4 ? args[0].split(',').map(Number) : [33.930, -118.375, 33.945, -118.360];
const ids = args.filter((a) => /^\d+$/.test(a));
const ptOn = (e, s) => { const p = e.pts, c = e.cum; let i = 1; while (i < c.length - 1 && c[i] < s) i++;
  const f = Math.max(0, Math.min(1, (s - c[i - 1]) / Math.max(c[i] - c[i - 1], 1e-9)));
  return [p[i - 1][0] + f * (p[i][0] - p[i - 1][0]), p[i - 1][1] + f * (p[i][1] - p[i - 1][1])]; };
const laneTo = (net, l, sh, o) => Math.max(0, Math.min((net.edges[o].nl || 1) - 1, l + sh));
(async () => {
  const osm = await (await fetch(`http://localhost:8098/osm?bbox=${bbox.join(',')}&bld=0`)).json();
  const net = N.buildNet(O.osmToBase({ elements: osm.elements.filter((e) => e.type === 'node' || (e.tags && e.tags.highway)) }, bbox));
  for (const id of ids) {
    const node = net.nodes[id];
    console.log(`\n=== node ${id}  sig=${!!net.signals[id]}  junction=${net.junctions.has(id)}  box=${node.box && node.box.toFixed(1)}  xy=(${node.x.toFixed(1)},${node.y.toFixed(1)})`);
    const ins = net.ins[id] || [], outs = net.outs[id] || [];
    for (const i of ins) {
      const e = net.edges[i], arr = N.edgeDir(e, true) + Math.PI;   // heading of travel ARRIVING
      const q = ptOn(e, Math.max(0, e.len - 40));                   // where the car comes from
      const lat = Math.cos(arr) * (q[1] - node.y) - Math.sin(arr) * (q[0] - node.x);
      console.log(`  IN  ${i}  ${e.cls}/${e.nl}L "${e.name || ''}" rank ${e.rank || 1}  arrives hdg ${((arr * 57.3 + 360) % 360).toFixed(0)}deg  from-lateral ${lat.toFixed(1)}m (+ = left of travel)`);
    }
    for (const o of outs) {
      const e = net.edges[o], dep = N.edgeDir(e, false);            // heading of travel LEAVING
      const q = ptOn(e, Math.min(40, e.len));
      const lat = Math.cos(dep) * (q[1] - node.y) - Math.sin(dep) * (q[0] - node.x);
      console.log(`  OUT ${o}  ${e.cls}/${e.nl}L "${e.name || ''}" rank ${e.rank || 1}  leaves hdg ${((dep * 57.3 + 360) % 360).toFixed(0)}deg  lateral ${lat.toFixed(1)}m (0 = straight, + = left of leaving hdg)`);
    }
    const movs = [];
    for (const i of ins) for (const o of outs) {
      const [lo, hi, sh] = N.laneRange(net, i, o);
      const lanes = [];
      for (let l = 0; l < (net.edges[i].nl || 1); l++) if (l >= lo && l <= hi) lanes.push(`${l}->${laneTo(net, l, sh, o)}`);
      console.log(`  MOV ${i} -> ${o}  turn ${(N.turnAngle(net, i, o) * 57.3).toFixed(0)}deg  in-lanes [${lo},${hi}] shift ${sh}  ${lanes.join(' ') || '(NONE - no lane can make this move)'}`);
      movs.push({ i, o, lo, hi, sh });
    }
    console.log('  boxClash matrix (X = clash for some lane pair; same-exit uses resolved lanes):');
    console.log('        ' + movs.map((m, k) => `${k}:${m.i.slice(-6)}>${m.o.slice(-6)}`.padStart(16)).join(''));
    movs.forEach((a, x) => {
      let row = `  ${x}       `;
      movs.forEach((b, y) => {
        if (x === y) { row += '       .   '; return; }
        let clash = false;
        if (a.o === b.o) {
          for (let la = a.lo; la <= a.hi && !clash; la++) for (let lb = b.lo; lb <= b.hi && !clash; lb++) {
            if (laneTo(net, la, a.sh, a.o) === laneTo(net, lb, b.sh, b.o) && !(a.i === b.i && la === lb)) clash = true;
          }
        } else clash = N.movesConflict(net, id, a.i, a.o, b.i, b.o);
        row += clash ? '       X   ' : '       .   ';
      });
      console.log(row);
    });
  }
})();