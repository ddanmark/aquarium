"""量蒙皮撕裂：按真实网格的每条边，在整个动画周期里取最大伸长 / 压缩比。

check_skin.py 看的是包围盒（抓塌缩 / 爆炸），skin_tear.py 抽样附近点对看权重硬边；
这个工具直接过一遍索引缓冲里的边：相邻两个顶点如果挂在不同骨骼上（比如头侧跟脊椎、
头顶跟背鳍骨），动起来之间的边就会被拉长或压扁。

指标（边长比 = 姿态边长 / 绑定边长，1.0 = 不变形）：
  p99 / p99.9 / max   整个周期里每条边最大伸长比的分位数
  >1.25              被拉长 25% 以上的边数
  头部               两端都在头部（u < 0.2）的边，同口径——头顶 / 下颚最显眼的位置

用法: python tools/edge_stretch.py <a.glb> [b.glb ...]
      CLIP=0|1 选择动画片段（默认 0 = Swim）
"""
import json
import math
import os
import struct
import sys

CLIP = int(os.environ.get('CLIP', '0'))
CT_FMT = {5126: 'f', 5123: 'H', 5125: 'I', 5121: 'B'}
CT_SIZE = {5126: 4, 5123: 2, 5125: 4, 5121: 1}
NCOMP = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


def mat_mul(a, b):
    return [sum(a[r + 4 * k] * b[k + 4 * c] for k in range(4)) for c in range(4) for r in range(4)]


def quat_mat(x, y, z, w):
    xx, yy, zz = x * x, y * y, z * z
    xy, xz, yz = x * y, x * z, y * z
    wx, wy, wz = w * x, w * y, w * z
    # 只留 3×3 旋转 + 平移列（按列主序，乘向量用 m0 x + m4 y + m8 z + m12）
    return [1 - 2 * (yy + zz), 2 * (xy + wz), 2 * (xz - wy), 0,
            2 * (xy - wz), 1 - 2 * (xx + zz), 2 * (yz + wx), 0,
            2 * (xz + wy), 2 * (yz - wx), 1 - 2 * (xx + yy), 0,
            0, 0, 0, 1]


def pct(sorted_v, q):
    return sorted_v[min(len(sorted_v) - 1, int(q * len(sorted_v)))]


for path in sys.argv[1:]:
    d = open(path, 'rb').read()
    jl = struct.unpack('<I', d[12:16])[0]
    g = json.loads(d[20:20 + jl])
    o = 20 + jl
    blen = struct.unpack('<I', d[o:o + 4])[0]
    BIN = d[o + 8:o + 8 + blen]

    def acc(i):
        a = g['accessors'][i]
        bv = g['bufferViews'][a['bufferView']]
        s = bv.get('byteOffset', 0) + a.get('byteOffset', 0)
        n = a['count'] * NCOMP[a['type']]
        return list(struct.unpack_from('<%d%s' % (n, CT_FMT[a['componentType']]), BIN, s)), a

    prim = g['meshes'][0]['primitives'][0]
    P, _ = acc(prim['attributes']['POSITION'])
    J, _ = acc(prim['attributes']['JOINTS_0'])
    W, wa = acc(prim['attributes']['WEIGHTS_0'])
    IBM, _ = acc(g['skins'][0]['inverseBindMatrices'])
    joints = g['skins'][0]['joints']
    wscale = 255.0 if wa.get('normalized') else 1.0
    nv = len(P) // 3

    # 索引缓冲里的边（去重、无向）
    edges = set()
    for m in g['meshes']:
        for p in m['primitives']:
            if 'indices' not in p:
                continue
            idx, _ = acc(p['indices'])
            for t in range(0, len(idx), 3):
                a, b, c = idx[t], idx[t + 1], idx[t + 2]
                edges.add((a, b) if a < b else (b, a))
                edges.add((b, c) if b < c else (c, b))
                edges.add((a, c) if a < c else (c, a))
    edges = sorted(edges)
    span = max(P[0::3]) - max(-1e9, min(P[0::3]))
    x_head = max(P[0::3])
    u = [min(max((x_head - P[i * 3]) / span, 0.0), 1.0) for i in range(nv)]
    l0 = [math.dist(P[a * 3:a * 3 + 3], P[b * 3:b * 3 + 3]) for a, b in edges]
    live_e = [k for k, l in enumerate(l0) if l > 1e-6]
    head_e = [k for k in live_e if u[edges[k][0]] < 0.2 and u[edges[k][1]] < 0.2]

    # 每个顶点的影响列表（骨骼在 skin.joints 里的下标 + 权重）
    infl = []
    for i in range(nv):
        lst = []
        for c in range(4):
            w = W[i * 4 + c] / wscale
            if w > 0:
                lst.append((J[i * 4 + c], w))
        infl.append(lst)

    parent = {}
    for ni, n in enumerate(g['nodes']):
        for c in n.get('children', []):
            parent[c] = ni
    an = g['animations'][CLIP]
    times, _ = acc(an['samplers'][0]['input'])
    nk = len(times)
    rot = {}
    for ch in an['channels']:
        if ch['target']['path'] != 'rotation':
            continue
        rot[ch['target']['node']] = acc(an['samplers'][ch['sampler']]['output'])[0]

    smax = [1.0] * len(edges)      # 最大伸长比
    smin = [1.0] * len(edges)      # 最小压缩比
    stride = max(1, nk // 16)
    for k in range(0, nk, stride):
        local = {}
        for ji, jn in enumerate(joints):
            q = rot.get(jn)
            q = q[k * 4:k * 4 + 4] if q else g['nodes'][jn].get('rotation', [0, 0, 0, 1])
            t = g['nodes'][jn].get('translation', [0, 0, 0])
            m = quat_mat(*q)
            m[12], m[13], m[14] = t
            local[jn] = m
        world = {}

        def wm(jn):
            if jn not in world:
                p = parent.get(jn)
                world[jn] = local[jn] if p is None else mat_mul(wm(p), local[jn])   # 父 × 局部
            return world[jn]

        skin = []
        for bi, jn in enumerate(joints):
            m = mat_mul(wm(jn), IBM[bi * 16:bi * 16 + 16])
            skin.append([m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10], m[12], m[13], m[14]])
        X = [0.0] * nv
        Y = [0.0] * nv
        Z = [0.0] * nv
        for i in range(nv):
            x, y, z = P[i * 3], P[i * 3 + 1], P[i * 3 + 2]
            ox = oy = oz = 0.0
            for b, w in infl[i]:
                m = skin[b]
                ox += w * (m[0] * x + m[3] * y + m[6] * z + m[9])
                oy += w * (m[1] * x + m[4] * y + m[7] * z + m[10])
                oz += w * (m[2] * x + m[5] * y + m[8] * z + m[11])
            X[i], Y[i], Z[i] = ox, oy, oz
        for e in live_e:
            a, b = edges[e]
            r = math.dist((X[a], Y[a], Z[a]), (X[b], Y[b], Z[b])) / l0[e]
            if r > smax[e]:
                smax[e] = r
            if r < smin[e]:
                smin[e] = r

    def report(ks, label):
        s = sorted(smax[e] for e in ks)
        bad = sum(1 for e in ks if smax[e] > 1.25)
        c = sorted(smin[e] for e in ks)
        return '%s p99 %.3f p99.9 %.3f max %.2f >1.25: %d(%d/%d) 最短 %.2f' % (
            label, pct(s, .99), pct(s, .999), s[-1], bad, len(ks), len(live_e), c[0])

    name = path.replace('\\', '/').split('/')[-1]
    print('%-26s 边 %d  | 全身 %s | 头部 %s' % (name, len(live_e), report(live_e, ''), report(head_e, '')))
