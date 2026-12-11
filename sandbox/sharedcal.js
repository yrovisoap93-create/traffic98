// Shared camera calibrations: data/shared-calib.json ships with the site, so every copy of the map (PC, phone,
// anyone's) starts with the cameras already lined up. Each entry is the same object saveViews keeps in
// localStorage 'twin:<camera name>' (all lon/lat, so it works on any device), plus sharedT = when it was shared.
//   load : a camera this browser has no calibration for gets the shared one; a shared copy is replaced when a
//          newer share arrives. A calibration made on this device (no sharedT) always wins - it is never touched.
//   share: File > Share my calibrations. On the PC (serve.js) it writes data/shared-calib.json into the project,
//          ready to publish; on the phone / GitHub Pages it downloads the file instead.
(() => {
  const URL_ = 'data/shared-calib.json';
  const read = (k) => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } };
  const hasCal = (o) => o && ((o.views && o.views.some((v) => v && v.cam)) || o.cam || o.trim);

  window.sharedCalLoad = async () => {
    let S;
    try { const r = await fetch(URL_, { cache: 'no-cache' }); if (!r.ok) return 0; S = await r.json(); } catch (e) { return 0; }
    let n = 0;
    for (const [name, o] of Object.entries(S.cams || {})) {
      const k = 'twin:' + name, cur = read(k);
      if (cur && !(cur.sharedT && cur.sharedT < (o.sharedT || 0))) continue;   // own calibration, or already up to date
      try { localStorage.setItem(k, JSON.stringify(o)); n++; } catch (e) { break; }   // storage full: stop quietly
    }
    if (n && typeof camMarks === 'function') camMarks();   // recolour the map icons
    return n;
  };

  window.sharedCalExport = async () => {
    const t = Date.now(), cams = {};
    for (const k of Object.keys(localStorage)) {
      if (!k.startsWith('twin:')) continue;
      const o = read(k); if (!hasCal(o)) continue;
      cams[k.slice(5)] = { ...o, sharedT: o.sharedT || t };
    }
    const n = Object.keys(cams).length;
    if (!n) return alert('No camera calibrations saved in this browser yet.');
    const body = JSON.stringify({ t, cams });
    if (!window.T98_STATIC) {
      try {
        const r = await fetch('/sharedcal', { method: 'POST', body });
        if (r.ok) return alert(`Shared ${n} camera calibrations: saved to the project as ${URL_}. Ask for it to be published and everyone's map gets them.`);
      } catch (e) { /* fall through to a download */ }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([body], { type: 'application/json' }));
    a.download = 'shared-calib.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    alert(`Downloaded ${n} camera calibrations as shared-calib.json. Send that file over to get it published for everyone.`);
  };

  sharedCalLoad();
})();
