# data/<cam>.json (capture.js output) -> raw/<cam>.json meta + .f<k>.rgba frames + .u.rgba (per-pixel max) + aerial
import json, glob, os, base64, io, sys
from PIL import Image
import numpy as np
R = os.path.dirname(os.path.abspath(__file__))
os.makedirs(R + '/raw', exist_ok=True)
dec = lambda u: Image.open(io.BytesIO(base64.b64decode(u.split(',')[1])))
n = 0
for f in sorted(glob.glob(R + '/data/*.json')):
    b = os.path.basename(f)[:-5]
    if os.path.exists(f'{R}/raw/{b}.json') and '-f' not in sys.argv: continue
    d = json.load(open(f))
    fr = [np.array(dec(u).convert('RGBA')) for u in d['frames']]
    for k, a in enumerate(fr): a.tofile(f'{R}/raw/{b}.f{k}.rgba')
    np.max(np.stack(fr), 0).tofile(f'{R}/raw/{b}.u.rgba')
    Image.fromarray(fr[0]).save(f'{R}/raw/{b}.f0.png')
    im = dec(d['aerial']).convert('RGBA'); np.array(im).tofile(f'{R}/raw/{b}.aer.rgba')
    json.dump({'w': im.width, 'h': im.height}, open(f'{R}/raw/{b}.aer.json', 'w'))
    meta = {k: d[k] for k in ['name', 'W', 'H', 'k', 'top', 'vw', 'vh', 'lon', 'lat', 'truth', 'aff', 'G', 'roads', 't']}
    meta['n'] = len(fr)
    json.dump(meta, open(f'{R}/raw/{b}.json', 'w')); n += 1
print('unpacked', n)
