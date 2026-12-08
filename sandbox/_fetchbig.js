const O = require('./osm.js'), fs = require('fs');
const bbox = [38.835, -77.330, 38.865, -77.280];
(async () => {
  const q = O.osmQuery(bbox);
  for (const h of ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://overpass.kumi.systems/api/interpreter']) {
    try { const t = Date.now(); const r = await fetch(h, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'traffic98-hobby/0.1' } }); console.log(h, r.status, Date.now() - t, 'ms');
      const txt = await r.text(); if (!txt.startsWith('{')) { console.log(txt.slice(0, 300)); continue; } if (r.ok) { const j0 = JSON.parse(txt); const j = j0; fs.writeFileSync('data/big.json', JSON.stringify(j)); console.log(j.elements.length, 'elements'); return; } } catch (e) { console.log(h, e.message); }
  }
})();
