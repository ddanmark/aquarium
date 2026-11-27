"""一次性分析：把每个模型的躯干轮廓、鳍分组统计成 json，供调花纹时定位用。
缓存到 _tmp_thumbs/geom.json，重跑只补新模型（classify 单模型约 13s，26 个要五分钟）。

用法: python tools/probe_geom.py [--force] [id ...]
"""
import json
import os
import sys
import time

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import paint_fish as P  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.path.join(ROOT, '_tmp_thumbs', 'geom.json')

DEFAULT = ['guppy', 'cardinal', 'neon', 'whitecloud', 'blacktetra', 'tigerbarb', 'molly',
           'swordtail', 'clownloach', 'denison', 'pearlgourami', 'rummynose', 'platy',
           'redtail', 'congo', 'kuhli', 'kribensis', 'chili', 'blueeye', 'glasscat',
           'julii', 'bronzecory', 'cory', 'harlequin', 'serpae', 'blacktetra', 'zebra',
           'harlequin', 'bristlenose', 'praecox', 'ram', 'betta', 'angelfish', 'discus',
           'goldfish', 'koi', 'oto', 'kisser', 'bgourami', 'oranda', 'parrot', 'glasscat']


def main():
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    force = '--force' in sys.argv
    ids = args or sorted(set(DEFAULT))
    cache = {}
    if os.path.exists(CACHE) and not force:
        try:
            cache = json.load(open(CACHE))
        except Exception:
            cache = {}
    for name in ids:
        path = os.path.join(ROOT, 'models', name + '_rigged.glb')
        if not os.path.exists(path):
            print('跳过 %s（没有模型）' % name)
            continue
        if name in cache and not force:
            continue
        t0 = time.time()
        f = P.load(path)
        grp = f.fin_group()
        body = grp == 0
        NB = 20
        bins = np.clip((f.u * NB).astype(int), 0, NB - 1)
        prof = []
        for k in range(NB):
            m = bins == k
            hb = f.h[m & body] if m.any() else np.array([])
            if len(hb) < 5:
                prof.append(None)
                continue
            prof.append([round(float(np.quantile(hb, 0.02)), 3),
                         round(float(np.quantile(hb, 0.98)), 3)])
        # 鳍在体轴上的覆盖范围 + 高度范围
        fininfo = {}
        for gi, nm in ((1, 'dorsal'), (2, 'anal'), (3, 'caudal')):
            m = grp == gi
            if not m.any():
                fininfo[nm] = None
                continue
            fininfo[nm] = dict(u=[round(float(f.u[m].min()), 3), round(float(f.u[m].max()), 3)],
                               h=[round(float(f.h[m].min()), 3), round(float(f.h[m].max()), 3)],
                               n=int(m.sum()))
        cache[name] = dict(n=int(f.n), span=round(float(f.span), 4),
                           u=[round(float(f.u.min()), 3), round(float(f.u.max()), 3)],
                           h=[round(float(f.h.min()), 3), round(float(f.h.max()), 3)],
                           spine=[round(float(v), 4) for v in f.spine[::4]],
                           prof=prof, fins=fininfo,
                           groups=[int((grp == i).sum()) for i in range(4)])
        print('%-13s %5.1fs  h=[%+.3f,%+.3f] 鳍 %s' % (
            name, time.time() - t0, f.h.min(), f.h.max(),
            {k: (v['u'] if v else None) for k, v in fininfo.items()}))
        json.dump(cache, open(CACHE, 'w'), indent=1)
    print('缓存 %d 个 → %s' % (len(cache), CACHE))


main()
