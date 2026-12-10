# Feasibility: does SuperPoint+LightGlue find correct matches between the video frame and the aerial rendered into
# the camera (at the hand pose, and at poses perturbed off it)? Correct = video point lands within 6 px (640-wide)
# of where the hand calibration says that rendered ground point appears.
import json, os, subprocess, sys, time
import numpy as np, onnxruntime as ort
from PIL import Image
R = os.path.dirname(os.path.abspath(__file__)); TMP = os.environ.get('TMPDIR', R)
sess = ort.InferenceSession(R + '/../models/splg.onnx', providers=['CPUExecutionProvider'])
def vid(b):
    fr = [np.fromfile(f'{R}/raw/{b}.f{k}.rgba', np.uint8).reshape(240, 320, 4)[..., :3].astype(np.float32) for k in range(5)]
    g = np.median(np.stack(fr), 0) @ [0.3, 0.59, 0.11]
    return np.asarray(Image.fromarray(g.astype(np.uint8)).resize((640, 480), Image.BICUBIC), np.float32) / 255
def match(a, b):
    k, m, s = sess.run(None, {'images': np.stack([a, b])[:, None]})
    m = m[m[:, 0] == 0]
    return k[0][m[:, 1]], k[1][m[:, 2]], s[: len(m)]
def H_dlt(a, b):
    A = []
    for (x, y), (u, v) in zip(a, b):
        A.append([-x, -y, -1, 0, 0, 0, u * x, u * y, u]); A.append([0, 0, 0, -x, -y, -1, v * x, v * y, v])
    return np.linalg.svd(np.array(A))[2][-1].reshape(3, 3)
def ransac(a, b, it=800, th=4.0):
    best = np.zeros(len(a), bool)
    if len(a) < 6: return best, None
    rng = np.random.default_rng(0); ah = np.c_[a, np.ones(len(a))]
    for _ in range(it):
        i = rng.choice(len(a), 4, replace=False); H = H_dlt(a[i], b[i]); q = ah @ H.T
        with np.errstate(all='ignore'): e = np.hypot(q[:, 0] / q[:, 2] - b[:, 0], q[:, 1] / q[:, 2] - b[:, 1])
        inl = e < th
        if inl.sum() > best.sum(): best = inl
    return best, (H_dlt(a[best], b[best]) if best.sum() >= 4 else None)
perts = [(0, 0, 1, 0, 0), (8, 0, 1, 0, 0), (20, 0, 1, 0, 0), (0, 6, 1, 0, 0), (0, 0, 1.3, 0, 0), (0, 0, 1, 15, 10), (10, 4, 1.2, 10, -10)]
cams = json.load(open(R + '/trusted.json'))
if len(sys.argv) > 1: cams = [c for c in cams if sys.argv[1] in c]
for b in cams:
    V = vid(b); row = []
    for P in perts:
        pre = f'{TMP}/rend'
        subprocess.run(['node', R + '/rend.js', b, pre] + [str(x) for x in P], check=True)
        meta = json.load(open(pre + '.json')); A = np.fromfile(pre + '.f32', np.float32).reshape(meta['H'], meta['W'])
        valid = A >= 0; A = np.where(valid, A, A[valid].mean() if valid.any() else 0) / 255
        Image.fromarray((A * 255).astype(np.uint8)).save(f'{R}/results/rend_{b[:20]}_{P[0]}_{P[1]}.png') if P == perts[0] else None
        t = time.time(); kv, ka, s = match(V, A.astype(np.float32)); dt = time.time() - t
        # ground truth check: rendered point (through perturbed pose) -> ground -> image via truth (done in node)
        np.save(pre + '_ka.npy', ka)
        out = subprocess.run(['node', '-e', f"""
const {{load,LCm,AC}}=require('{R.replace(os.sep,'/')}/bench.js');const fs=require('fs');const m=load('{b}');
const meta=JSON.parse(fs.readFileSync('{pre.replace(os.sep,'/')}.json'));const p={{...meta.p,f:meta.p.f*2}},T={{...m.T,f:m.T.f*2}};
const ka={json.dumps(ka.tolist())};const r=ka.map(([u,v])=>{{const g=LCm.camRay(p,640,480,u,v);if(!g)return null;const q=AC.camProj(T,640,480,g.x,g.y,0);return q?[q.u,q.v]:null}});
console.log(JSON.stringify(r))"""], capture_output=True, text=True).stdout
        tru = json.loads(out)
        inl, H = ransac(ka.astype(float), kv.astype(float))
        # are the inliers right? hand-cal says where the rendered points belong; median distance of inlier video pts
        d = [np.hypot(kv[i][0] - tru[i][0], kv[i][1] - tru[i][1]) for i in np.where(inl)[0] if tru[i]]
        row.append(f'{inl.sum():3d}/{len(kv):3d} {np.median(d) if d else 999:4.0f}px')
    print(b[:30].ljust(31), '  '.join(row), f'{dt:.2f}s', flush=True)
