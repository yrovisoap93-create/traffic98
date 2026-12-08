const D = 'C:/Users/godis/projects/traffic98/sandbox/';
const N = require(D + 'net.js'), O = require(D + 'osm.js');
const [b, ...ids] = [process.argv[2].split(',').map(Number), ...process.argv.slice(3)];
(async () => {
  const osm = b.length<4 ? JSON.parse(require('fs').readFileSync(D+'data/big.json','utf8')) : await (await fetch(`http://localhost:8098/osm?bbox=${b.join(',')}&bld=0`)).json(); if(b.length<4) b.splice(0,9,38.835,-77.330,38.865,-77.280);
  const net = N.buildNet(O.osmToBase({ elements: osm.elements.filter((e) => e.type === 'node' || (e.tags && e.tags.highway)) }, b));
  for (const id of ids) {
    console.log('node', id, 'sig', !!net.signals[id], 'box', net.nodes[id].box);
    for (const i of net.ins[id]) for (const o of net.outs[id]) { const e = net.edges[i], f = net.edges[o];
      console.log(`  ${i}(${e.cls}/${e.nl} ${e.name||''}) -> ${o}(${f.cls}/${f.nl} ${f.name||''}) ang ${(N.turnAngle(net,i,o)*57.3).toFixed(0)} range ${N.laneRange(net,i,o)}`); }
  }
})();
