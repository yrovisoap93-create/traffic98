// Traffic98: runs the one-click camera calibration (autocal.js) off the page's thread, so the map keeps moving.
importScripts('twin.js', 'autocal.js');
onmessage = (e) => {
  const { net, cam, obs, W, H } = e.data;
  try { postMessage({ ok: true, r: autoCalibrate(net, cam, obs, W, H) }); }
  catch (err) { postMessage({ ok: false, error: String(err && err.message || err) }); }
};
