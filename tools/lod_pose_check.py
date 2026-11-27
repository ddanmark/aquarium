"""量低细节模型（models/lod/）摆动时和原版的偏差：同一动画时刻下，
低细节模型的每个顶点蒙皮后的位置，对比「原版表面同一点」蒙皮后的位置。

edge_stretch.py 量的是每条边的伸长比，边越长数字天然越大，粗网格上不能直接拿来判断好坏；
这里直接量「偏了多少个体长」，再折算成缸里尺寸下的像素数，才是肉眼看到的差别。

做法：低细节的顶点都落在原版表面上，先找出各自落在原版的哪个三角形里（重心坐标），
原版在该点的姿态位置 = 三个角蒙皮后的位置按重心坐标插值。

用法: python tools/lod_pose_check.py <a_rigged.glb> [b_rigged.glb ...]     （给原版，自动找 models/lod/ 里的低细节版）
      PX=200 指定按多长的体长（像素）折算，默认 200
量的是动画片段原始幅度；运行时 discus / angelfish / bronzecory 还会把前半身压软，实际偏差更小。
"""
import os
import struct
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import make_lod as M                                          # noqa: E402

PX = float(os.environ.get('PX', '200'))
NCOMP = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}
CT_FMT = {5126: 'f', 5123: 'H', 5125: 'I', 5121: 'B'}
CT_SIZE = {5126: 4, 5123: 2, 5125: 4, 5121: 1}


def mat_mul(a, b):
    return [sum(a[r + 4 * k] * b[k + 4 * c] for k in range(4)) for c in range(4) for r in range(4)]


def quat_mat(x, y, z, w):
    xx, yy, zz = x * x, y * y, z * z
    xy, xz, yz = x * y, x * z, y * z
    wx, wy, wz = w * x, w * y, w * z
    return [1 - 2 * (yy + zz), 2 * (xy + wz), 2 * (xz - wy),
            2 * (xy - wz), 1 - 2 * (xx + zz), 2 * (yz + wx),
            2 * (xz + wy), 2 * (yz - wx), 1 - 2 * (xx + yy)]


def load(path):
    g, bin_ = M.read_glb(path)

    def acc(i):
        a = g['accessors'][i]
        bv = g['bufferViews'][a['bufferView']]
        s = bv.get('byteOffset', 0) + a.get('byteOffset', 0)
        n = a['count'] * NCOMP[a['type']]
        return list(struct.unpack_from('<%d%s' % (n, CT_FMT[a['componentType']]), bin_, s))
    prim = g['meshes'][0]['primitives'][0]
    A = prim['attributes']
    P = np.array(acc(A['POSITION'])).reshape(-1, 3)
    J = np.array(acc(A['JOINTS_0'])).reshape(-1, 4)
    W = np.array(acc(A['WEIGHTS_0'])).reshape(-1, 4).astype(np.float64) / 255.0
    joints = g['skins'][0]['joints']
    Wd = np.zeros((len(P), len(joints)))
    live = W > 0
    rows = np.repeat(np.arange(len(P)), 4).reshape(-1, 4)[live]
    Wd[rows, J[live]] = W[live]
    parent = {}
    for ni, n in enumerate(g['nodes']):
        for c in n.get('children', []):
            parent[c] = ni
    clips = []
    for an in g.get('animations', []):
        rot = {}
        for ch in an['channels']:
            if ch['target']['path'] == 'rotation':
                rot[ch['target']['node']] = np.array(acc(an['samplers'][ch['sampler']]['output'])).reshape(-1, 4)
        if rot:
            clips.append((an.get('name', '?'), rot))
    return dict(g=g, P=P, Wd=Wd, joints=joints, parent=parent, clips=clips,
                N=np.array(acc(A['NORMAL'])).reshape(-1, 3),
                IBM=np.array(acc(g['skins'][0]['inverseBindMatrices'])).reshape(-1, 4, 4).transpose(0, 2, 1),
                idx=np.array(acc(prim['indices'])).reshape(-1, 3))


def poses(m, stride_samples=10):
    """每个动画片段取若干时刻，返回 [(片段名, 时刻序号, 各骨骼的 3×4 蒙皮矩阵 (nb,3,4))]"""
    out = []
    for name, rot in m['clips']:
        nk = len(next(iter(rot.values())))
        for k in np.linspace(0, nk - 1, stride_samples).round().astype(int):
            local = {}
            for jn in m['joints']:
                q = rot[jn][k] if jn in rot else np.array(m['g']['nodes'][jn].get('rotation', [0, 0, 0, 1]))
                t = m['g']['nodes'][jn].get('translation', [0, 0, 0])
                r = quat_mat(*q)
                local[jn] = [r[0], r[1], r[2], 0, r[3], r[4], r[5], 0, r[6], r[7], r[8], 0] + list(t) + [1]
            world = {}

            def wm(jn):
                if jn not in world:
                    p = m['parent'].get(jn)
                    world[jn] = local[jn] if p is None else mat_mul(wm(p), local[jn])      # 父 × 局部
                return world[jn]
            mats = np.array([np.array(mat_mul(wm(jn), list(m['IBM'][bi].ravel()))).reshape(4, 4)[:3] for bi, jn in enumerate(m['joints'])])
            out.append((name, k, mats))
    return out


def skin_all(m, samples):
    """所有采样时刻的顶点姿态位置：(T, nv, 3)"""
    P = m['P']
    res = []
    for _, _, mats in samples:
        # (nv,3) @ (nb,3,3)^T + t → (nb,nv,3)，再按权重 (nv,nb) 求和
        X = np.einsum('vk,jik->jvi', P, mats[:, :, :3]) + mats[:, :, 3][:, None, :]
        res.append(np.einsum('vj,jvi->vi', m['Wd'], X))
    return np.array(res)


def locate(points, normals, wts, P, idx, W):
    """每个点落在原版的哪个三角形上：返回 (三角形号, 重心坐标 (n,3), 到原版表面的距离)。用均匀网格哈希找候选三角形。"""
    a, b, c = P[idx[:, 0]], P[idx[:, 1]], P[idx[:, 2]]
    e = np.concatenate([b - a, c - b, a - c])
    h = 4.0 * float(np.median(np.sqrt((e ** 2).sum(1))))
    lo = P.min(0) - h
    cmin = np.floor((np.minimum(np.minimum(a, b), c) - lo) / h).astype(np.int64)
    cmax = np.floor((np.maximum(np.maximum(a, b), c) - lo) / h).astype(np.int64)
    table = {}
    for t in range(len(idx)):
        for x in range(cmin[t, 0], cmax[t, 0] + 1):
            for y in range(cmin[t, 1], cmax[t, 1] + 1):
                for z in range(cmin[t, 2], cmax[t, 2] + 1):
                    table.setdefault((x, y, z), []).append(t)
    qcell = np.floor((points - lo) / h).astype(np.int64)
    qidx, cand = [], []
    for i in range(len(points)):
        seen = set()
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for dz in (-1, 0, 1):
                    for t in table.get(tuple(qcell[i] + [dx, dy, dz]), ()):
                        if t not in seen:
                            seen.add(t)
                            qidx.append(i)
                            cand.append(t)
    qidx, cand = np.array(qidx), np.array(cand)
    p, ta, tb, tc = points[qidx], a[cand], b[cand], c[cand]
    ab, ac, ap = tb - ta, tc - ta, p - ta
    d1 = (ab * ap).sum(1); d2 = (ac * ap).sum(1)
    bp = p - tb
    d3 = (ab * bp).sum(1); d4 = (ac * bp).sum(1)
    cp = p - tc
    d5 = (ab * cp).sum(1); d6 = (ac * cp).sum(1)
    va = d3 * d6 - d5 * d4
    vb = d5 * d2 - d1 * d6
    vc = d1 * d4 - d3 * d2
    with np.errstate(divide='ignore', invalid='ignore'):
        bary = np.where(((vb + vc) != 0)[:, None], np.stack([va / (va + vb + vc), vb / (va + vb + vc), vc / (va + vb + vc)], 1), 0.5)
        edge_ab = np.stack([1 - d1 / (d1 - d3), d1 / (d1 - d3), np.zeros_like(d1)], 1)
        edge_ac = np.stack([1 - d2 / (d2 - d6), np.zeros_like(d2), d2 / (d2 - d6)], 1)
        w_bc = (d4 - d3) / ((d4 - d3) + (d5 - d6))
        edge_bc = np.stack([np.zeros_like(w_bc), 1 - w_bc, w_bc], 1)
    reg_a = (d1 <= 0) & (d2 <= 0)
    reg_b = (d3 >= 0) & (d4 <= d3)
    reg_c = (d6 >= 0) & (d5 <= d6)
    e_ab = (vc <= 0) & (d1 >= 0) & (d3 <= 0)
    e_ac = (vb <= 0) & (d2 >= 0) & (d6 <= 0)
    e_bc = (va <= 0) & ((d4 - d3) >= 0) & ((d5 - d6) >= 0)
    bary = np.where(e_bc[:, None], edge_bc, bary)
    bary = np.where(e_ac[:, None], edge_ac, bary)
    bary = np.where(e_ab[:, None], edge_ab, bary)
    bary = np.where(reg_c[:, None], [0, 0, 1], bary)
    bary = np.where(reg_b[:, None], [0, 1, 0], bary)
    bary = np.where(reg_a[:, None], [1, 0, 0], bary)
    cp_ = bary[:, :1] * ta + bary[:, 1:2] * tb + bary[:, 2:3] * tc
    dist = np.sqrt(((p - cp_) ** 2).sum(1))
    # 先按距离取最近的；距离打平时要分情况 —— 点正好落在原版的顶点 / 棱上，或者两张皮贴在一起
    # （鳍根贴着身体）：取面法线、蒙皮权重都与这个点更一致的那个面，不然会拿隔壁那张皮当参照
    tn = np.cross(tb - ta, tc - ta)
    tn /= np.maximum(np.sqrt((tn ** 2).sum(1)), 1e-20)[:, None]
    agree = np.abs((normals[qidx] * tn).sum(1))
    wref = bary[:, :1] * W[idx[cand, 0]] + bary[:, 1:2] * W[idx[cand, 1]] + bary[:, 2:3] * W[idx[cand, 2]]
    wdiff = np.abs(wref - wts[qidx]).sum(1)
    nearest = np.full(len(points), np.inf)
    far_to_near = np.argsort(dist)[::-1]
    nearest[qidx[far_to_near]] = dist[far_to_near]
    span = float(np.ptp(P[:, 0]))
    # 几何上足够近的面都算候选（减面后的顶点会偏离原版表面一点点，不能只看最近的那个面），
    # 再按「该点的权重、法线与这个点有多一致」挑：鳍根附近鳍那层皮和鱼背那层皮是贴在一起的，
    # 只按距离挑会拿隔壁那张皮当参照。低细节顶点的权重就是从原版插值来的，对得上权重的那层才是它自己的皮
    near = dist <= np.maximum(nearest[qidx], 4e-3 * span)
    # 权重差占主导（鳍那层皮和鱼背那层皮的权重差动辄 0.3 以上），法线、距离只用来在同一层皮里挑更近的面
    score = np.where(near, 10 * wdiff + 0.5 * (1 - agree) + 50 * dist / span, np.inf)
    best = np.full(len(points), np.inf)
    best_t = np.zeros(len(points), np.int64)
    best_b = np.zeros((len(points), 3))
    order = np.argsort(score)[::-1]                       # 从差到好覆盖，最后留下的是最好的
    best[qidx[order]] = dist[order]
    best_t[qidx[order]] = cand[order]
    best_b[qidx[order]] = bary[order]
    # 哪一层皮都对不上权重（差得超过 0.15）：说不清该拿哪层当参照，标出来、不计入统计
    mismatch = np.where(near, wdiff, np.inf)
    worst_first = np.argsort(mismatch)[::-1]
    best_wdiff = np.full(len(points), np.inf)
    best_wdiff[qidx[worst_first]] = mismatch[worst_first]
    return best_t, best_b, best, best_wdiff > 0.15


def report(orig_path, lod_path):
    o, l = load(orig_path), load(lod_path)
    tri, bary, dist, amb = locate(l['P'], l['N'], l['Wd'], o['P'], o['idx'], o['Wd'])
    samples = poses(o)
    assert [s[:2] for s in poses(l)] == [s[:2] for s in samples], '两个文件的动画不一致'
    Xo, Xl = skin_all(o, samples), skin_all(l, samples)
    ref = bary[:, 0][None, :, None] * Xo[:, o['idx'][tri, 0]] + bary[:, 1][None, :, None] * Xo[:, o['idx'][tri, 1]] + \
        bary[:, 2][None, :, None] * Xo[:, o['idx'][tri, 2]]
    dev = np.sqrt(((Xl - ref) ** 2).sum(-1)).max(0)          # 每个低细节顶点在整个周期里的最大偏差
    span = float(o['P'][:, 0].max() - o['P'][:, 0].min())
    u = (o['P'][:, 0].max() - l['P'][:, 0]) / span
    dev, u = dev[~amb], u[~amb]
    head = u < 0.2
    off = float(dist[~amb].max()) / span
    pc = lambda x, q: float(np.percentile(x, q)) / span * PX   # noqa: E731  偏差折算成像素
    name = os.path.basename(orig_path).replace('_rigged.glb', '')
    print('%-13s 顶点 %5d（另有 %3d 个落在鳍根这类两层皮相贴处，不计）偏离原版表面 <= %.2f%% 体长 | 偏差(像素@%dpx体长) 全身 p90 %.2f p99 %.2f p99.9 %.2f max %.2f | 头部 p99 %.2f max %.2f' % (
        name, len(dev), int(amb.sum()), off * 100, PX, pc(dev, 90), pc(dev, 99), pc(dev, 99.9), pc(dev, 100), pc(dev[head], 99), pc(dev[head], 100)))
    return dev / span


if __name__ == '__main__':
    for p in sys.argv[1:]:
        # 参数写成「原版=低细节」可以指定任意一对文件（调参时用）
        p, lod = p.split('=') if '=' in p else (p, os.path.join(os.path.dirname(os.path.abspath(p)), 'lod', os.path.basename(p)))
        report(p, lod)
