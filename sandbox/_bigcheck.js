const fs = require('fs'), N = require('./net.js'), O = require('./osm.js');
const BBOX = [38.835, -77.330, 38.865, -77.280];
const net = N.buildNet(O.osmToBase(JSON.parse(fs.readFileSync('data/big.json', 'utf8')), BBOX));
const S = N.createNetSim(net, { seed: 3 }); O.fillRoads(S, 41000, 8292); let bs = 0, cs = 0; const byNode = {}, kinds = {};
while (S.t < 600) { O.spawnTick(S, 41000, 8292, 0.5); N.stepNet(S);
  if (S.collisions > cs) { cs = S.collisions; const h = S.lastHit; const e = net.edges[h.edge]; console.log('COLL t', S.t.toFixed(0), h.edge, 's', h.s.toFixed(1), 'gap', h.gap.toFixed(1), 'v', h.v.toFixed(1), 'leader edge', h.ledge, 'ls', h.ls.toFixed(1), 'from J', net.junctions.has(e.from), 'len', e.len.toFixed(0)); }
  if (S.boxConflicts > bs) { bs = S.boxConflicts; const n = S.lastBox.node; byNode[n] = (byNode[n] || 0) + 1;
    if (byNode[n] === 1) { console.log('BOX t', S.t.toFixed(0), n, 'box', net.nodes[n].box.toFixed(1), 'sig', !!net.signals[n], 'merged', !!net.nodes[n].merged, S.lastBox.L.map(o => { const c = S.cars.find(x => x.id === o.id); return 'age' + (S.t - c.born).toFixed(0) + ' ' + o.inEdge + '>' + o.outEdge + (o.past ? ' past' : '') + ' s' + c.s.toFixed(1) + '/' + net.edges[c.route[c.ri]].len.toFixed(0) + ' v' + c.v.toFixed(1) + ' go' + (c.claim ? c.claim.go + ' in' + c.claim.inside + (c.claim.ran ? ' RAN' : '') + ' claimNode=' + c.claim.node : ' noclaim'); }).join(' | ')); } } }
console.log(byNode);
