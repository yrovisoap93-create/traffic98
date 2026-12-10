# "Snap" refine: start from a rough pose (hand cal + slider-sized error), repeat
#   render aerial through pose -> match video<->render (learned matcher) -> video px <-> ground XY -> solve pose
# and score with the bench's metric (median <= 4 px, p90 <= 12 px on the 320-px picture vs the hand cal).
# python snap.py [matcher=splg|aliked|disk] [camfilter]
import json, os, sys, time
import numpy as np, onnxruntime as ort
from PIL import Image
R = os.path.dirname(os.path.abspath(__file__))
MATCHER = sys.argv[1] if len(sys.argv) > 1 else 'splg'
ort.set_default_logger_severity(3)
sess = ort.InferenceSession(f'{R}/../models/{MATCHER}.onnx', providers=['CPUExecutionProvider'])
S = 2  # work at 640x480
COARSE = os.environ.get('COARSE', '1') == '1'
D = np.pi / 180

def basis(p):
    cy, sy, cp, sp = np.cos(p['yaw']), np.sin(p['yaw']), np.cos(p['pitch']), np.sin(p['pitch'])
    return np.array([cp * cy, cp * sy, -sp]), np.array([sy, -cy, 0.]), np.array([sp * cy, sp * sy, cp])

def proj(p, W, H, X, Y):
    d, r0, u0 = basis(p); cr, sr = np.cos(p.get('roll', 0)), np.sin(p.get('roll', 0))
    q = np.stack([X - p['x'], Y - p['y'], np.full_like(X, -p['h'])], -1)
    z, a, b = q @ d, q @ r0, q @ u0
    zz = np.where(z < 0.5, np.nan, z)
    return W / 2 + p['f'] * (cr * a + sr * b) / zz, H / 2 - p['f'] * (-sr * a + cr * b) / zz

def ray(p, W, H, u, v):
    cy, sy, cp, sp = np.cos(p['yaw']), np.sin(p['yaw']), np.cos(p['pitch']), np.sin(p['pitch'])
    cr, sr = np.cos(p.get('roll', 0)), np.sin(p.get('roll', 0))
    A, B = (u - W / 2) / p['f'], -(v - H / 2) / p['f']
    a, b = cr * A - sr * B, sr * A + cr * B
    dx, dy, dz = cp * cy + a * sy + b * sp * cy, cp * sy - a * cy + b * sp * sy, -sp + b * cp
    ok = dz < -1e-3
    t = np.where(ok, -p['h'] / np.where(ok, dz, -1), np.nan)
    rng = t * np.sqrt(dx * dx + dy * dy + dz * dz)
    return p['x'] + t * dx, p['y'] + t * dy, ok & (rng < 150)

def load(b):
    m = json.load(open(f'{R}/raw/{b}.json'))
    t = m['truth']['cam']; k = m['W'] / (m['truth'].get('W') or m['vw'])
    m['T'] = {**t, 'f': t['f'] * k, 'roll': t.get('roll', 0)}
    am = json.load(open(f'{R}/raw/{b}.aer.json'))
    m['aer'] = np.fromfile(f'{R}/raw/{b}.aer.rgba', np.uint8).reshape(am['h'], am['w'], 4)[..., :3].astype(np.float32)
    fr = [np.fromfile(f'{R}/raw/{b}.f{k}.rgba', np.uint8).reshape(m['H'], m['W'], 4)[..., :3] for k in range(m['n'])]
    vid = np.median(np.stack(fr), 0).astype(np.uint8)
    m['vid'] = np.asarray(Image.fromarray(vid).resize((m['W'] * S, m['H'] * S), Image.BICUBIC), np.float32) / 255
    return m

def render(m, p):
    W, H = m['W'] * S, m['H'] * S; ps = {**p, 'f': p['f'] * S}
    v, u = np.mgrid[0:H, 0:W] + 0.5
    X, Y, ok = ray(ps, W, H, u, v)
    ok &= v >= m['top'] * S
    a, _, c, _, e, f = m['aff']
    px, py = (X - c) / a, (Y - f) / e
    A = m['aer']; h, w = A.shape[:2]
    ok &= (px >= 0) & (py >= 0) & (px < w - 1) & (py < h - 1)
    px, py = np.where(ok, px, 0), np.where(ok, py, 0)
    x0, y0 = px.astype(int), py.astype(int); fx, fy = (px - x0)[..., None], (py - y0)[..., None]
    img = A[y0, x0] * (1 - fx) * (1 - fy) + A[y0, x0 + 1] * fx * (1 - fy) + A[y0 + 1, x0] * (1 - fx) * fy + A[y0 + 1, x0 + 1] * fx * fy
    img = img / 255
    # match video brightness/contrast per channel on the valid area so the matcher sees similar images
    V = m['vid']; vm = ok & (np.arange(H)[:, None] >= m['top'] * S)
    if ok.sum() > 100:
        for ch in range(3):
            a_, v_ = img[..., ch][ok], V[..., ch][vm]
            img[..., ch] = (img[..., ch] - a_.mean()) / (a_.std() + 1e-6) * v_.std() + v_.mean()
    img[~ok] = V[~ok] * 0 + V[vm].mean(0)
    return np.clip(img, 0, 1).astype(np.float32), X, Y, ok

def match(a, b):
    if MATCHER == 'splg':
        g = lambda x: (x @ np.float32([0.299, 0.587, 0.114]))[None]
        inp = np.stack([g(a), g(b)])
    else:
        inp = np.stack([a.transpose(2, 0, 1), b.transpose(2, 0, 1)])
    k, mm, s = sess.run(None, {'images': inp.astype(np.float32)})
    sel = mm[:, 0] == 0; mm = mm[sel]
    return k[0][mm[:, 1]], k[1][mm[:, 2]]

def unpack(x, p0):
    return {**p0, 'yaw': x[0], 'pitch': x[1], 'roll': x[2], 'f': np.exp(x[3]), 'x': x[4], 'y': x[5], 'h': x[6]}

def solve(p0, G, uv, W, H, prior_sig, iters=15):
    # robust LM over yaw,pitch,roll,log f,x,y,h with a soft prior pulling position/height to the start
    x = np.array([p0['yaw'], p0['pitch'], p0.get('roll', 0), np.log(p0['f']), p0['x'], p0['y'], p0['h']])
    x0 = x.copy(); w_pr = np.array([0, 0, 0, 0, 1 / prior_sig[0], 1 / prior_sig[0], 1 / prior_sig[1]])
    def res(x):
        pu, pv = proj(unpack(x, p0), W, H, G[:, 0], G[:, 1])
        r = np.concatenate([pu - uv[:, 0], pv - uv[:, 1]])
        return np.nan_to_num(r, nan=200.)
    lam = 1e-2
    for _ in range(iters):
        r = res(x); s = np.median(np.abs(r)) * 1.5 + 2
        wt = np.minimum(1, s / (np.abs(r) + 1e-9))  # Huber
        J = np.empty((len(r), 7))
        for i in range(7):
            dx = np.zeros(7); dx[i] = 1e-5 if i < 4 else 1e-3
            J[:, i] = (res(x + dx) - r) / dx[i]
        rp = w_pr * (x - x0); Jp = np.diag(w_pr)
        A = (J * wt[:, None]).T @ J + Jp.T @ Jp; g = (J * wt[:, None]).T @ r + Jp.T @ rp
        step = np.linalg.solve(A + lam * np.diag(np.diag(A) + 1e-9), -g)
        xn = x + step
        c0 = np.sum(wt * r * r) + rp @ rp; rn = res(xn); rpn = w_pr * (xn - x0)
        if np.sum(np.minimum(1, s / (np.abs(rn) + 1e-9)) * rn * rn) + rpn @ rpn < c0: x, lam = xn, lam * 0.3
        else: lam *= 10
        if np.abs(step).max() < 1e-6: break
    return unpack(x, p0)

def ransac_pose(p, G, uv, W, H, th):
    # cheap inlier selection: ground->image homography RANSAC (ground is planar)
    n = len(G)
    if n < 8: return np.zeros(n, bool)
    rng = np.random.default_rng(0); Gh = np.c_[G, np.ones(n)]; best = np.zeros(n, bool)
    for _ in range(600):
        i = rng.choice(n, 4, replace=False); A = []
        for (x, y), (u, v) in zip(G[i], uv[i]):
            A += [[-x, -y, -1, 0, 0, 0, u * x, u * y, u], [0, 0, 0, -x, -y, -1, v * x, v * y, v]]
        Hm = np.linalg.svd(np.array(A))[2][-1].reshape(3, 3); q = Gh @ Hm.T
        with np.errstate(all='ignore'): e = np.hypot(q[:, 0] / q[:, 2] - uv[:, 0], q[:, 1] / q[:, 2] - uv[:, 1])
        inl = e < th
        if inl.sum() > best.sum(): best = inl
    return best

def snap(m, p, rounds=4, log=None):
    W, H = m['W'] * S, m['H'] * S
    for k in range(rounds):
        img, X, Y, ok = render(m, p)
        kv, ka = match(m['vid'], img)
        if len(kv) == 0: break
        ia = np.clip(ka.round().astype(int), [0, 0], [W - 1, H - 1])
        good = ok[ia[:, 1], ia[:, 0]] & (kv[:, 1] >= m['top'] * S)
        G = np.c_[X[ia[:, 1], ia[:, 0]], Y[ia[:, 1], ia[:, 0]]][good]; uv = kv[good]
        inl = ransac_pose(p, G, uv, W, H, th=8 if k == 0 else 5)
        if log is not None: log.append(int(inl.sum()))
        if inl.sum() < 12: break
        ps = solve({**p, 'f': p['f'] * S}, G[inl], uv[inl], W, H, prior_sig=(6, 2))
        pn = {**ps, 'f': ps['f'] / S}
        if abs(pn['yaw'] - p['yaw']) < 0.05 * D and abs(pn['pitch'] - p['pitch']) < 0.05 * D:
            p = pn; break
        p = pn
    return p

def coarse(m, p, yaws=range(-40, 41, 10), pitches=(-6, 0, 6), widen=0.7):
    # fan of wide-angle renders around the rough pose; one homography-RANSAC per candidate, keep the most inliers,
    # then solve the pose from that candidate's matches (the homography absorbs moderate pitch/zoom error)
    W, H = m['W'] * S, m['H'] * S; best = (0, p)
    for dy in yaws:
        for dp in pitches:
            q = {**p, 'yaw': p['yaw'] + dy * D, 'pitch': p['pitch'] + dp * D, 'f': p['f'] * widen}
            img, X, Y, ok = render(m, q)
            if ok.sum() < 2000: continue
            kv, ka = match(m['vid'], img)
            if len(kv) < 12: continue
            ia = np.clip(ka.round().astype(int), [0, 0], [W - 1, H - 1])
            good = ok[ia[:, 1], ia[:, 0]] & (kv[:, 1] >= m['top'] * S)
            G = np.c_[X[ia[:, 1], ia[:, 0]], Y[ia[:, 1], ia[:, 0]]][good]; uv = kv[good]
            inl = ransac_pose(q, G, uv, W, H, th=8)
            if inl.sum() > best[0]:
                ps = solve({**q, 'f': q['f'] * S}, G[inl], uv[inl], W, H, prior_sig=(10, 3)) if inl.sum() >= 12 else None
                if ps is not None: best = (int(inl.sum()), {**ps, 'f': ps['f'] / S})
    return best

def pose_err(m, T, P):
    W, H = m['W'], m['H']
    v, u = np.mgrid[max(m['top'] + 4, 0):H:8, 4:W:8].astype(float)
    X, Y, ok = ray(T, W, H, u, v)
    # bench uses r <= 110
    cy, sy = 0, 0
    X, Y, u, v = X[ok], Y[ok], u[ok], v[ok]
    r = np.hypot(X - T['x'], Y - T['y']); keep = np.hypot(r, T['h']) <= 110
    X, Y, u, v = X[keep], Y[keep], u[keep], v[keep]
    pu, pv = proj(P, W, H, X, Y)
    e = np.nan_to_num(np.minimum(200, np.hypot(pu - u, pv - v)), nan=200)
    if len(e) < 10: return np.nan, np.nan
    e.sort(); return e[len(e) // 2], e[int(len(e) * 0.9)]

def overlay(m, p):
    img, X, Y, ok = render(m, p); V = (m['vid'] * 255).astype(np.uint8)
    g = img @ np.float32([.3, .59, .11]); gx = np.abs(np.diff(g, axis=1, prepend=0)) + np.abs(np.diff(g, axis=0, prepend=0))
    e = (gx > np.percentile(gx[ok], 90)) & ok if ok.any() else ok
    o = V.copy(); o[e] = [255, 0, 255]; return o

if __name__ == '__main__':
    cams = json.load(open(f'{R}/trusted.json'))
    if len(sys.argv) > 2: cams = [c for c in cams if sys.argv[2] in c]
    rng = np.random.default_rng(42); summ = []
    for b in cams:
        m = load(b); T = m['T']; res = []; t = time.time()
        for trial in range(3):
            j = rng.uniform(-1, 1, 7)
            p0 = {**T, 'yaw': T['yaw'] + 25 * D * j[0], 'pitch': T['pitch'] + 6 * D * j[1], 'roll': T['roll'] + 2 * D * j[2],
                  'f': T['f'] * 1.4 ** j[3], 'x': T['x'] + 10 * j[4], 'y': T['y'] + 10 * j[5], 'h': max(3, T['h'] + 2 * j[6])}
            n0, pc = coarse(m, p0) if COARSE else (0, p0)
            lg = [n0]; p1 = snap(m, pc, log=lg); res.append((p0, p1, lg))
        # agreement: worst pairwise pose difference between the 3 snapped results (320-px picture)
        spread = max(pose_err(m, a[1], b_[1])[0] for a, b_ in [(res[0], res[1]), (res[0], res[2]), (res[1], res[2])])
        start = np.mean([pose_err(m, r[1], r[0])[0] for r in res])
        inl = [r[2][-1] if r[2] else 0 for r in res]
        vsT = pose_err(m, T, res[0][1])[0]
        verdict = 'LOCKED' if spread <= 3 and min(inl) >= 25 else ('weak' if min(inl) >= 12 else 'no-lock')
        summ.append((b, verdict))
        print(f'{b[:28]:29} {verdict:8} spread {spread:5.1f}px  start-off {start:5.1f}px  inliers {inl}  vs-hand {vsT:5.1f}px  {time.time()-t:.0f}s', flush=True)
        Image.fromarray(np.concatenate([overlay(m, T), overlay(m, res[0][1])], 1)).save(f'{R}/results/snap_{b[:24]}.png')
    print(MATCHER, 'LOCKED', sum(v == 'LOCKED' for _, v in summ), '/', len(summ))
