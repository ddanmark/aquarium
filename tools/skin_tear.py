"""定位蒙皮撕裂（轻量版）：只看两个量
 1) 相邻顶点（绑定姿态 < r）的鳍权重差 |dWfin|，差值大 = 权重硬边，动起来必撕
 2) 单个动画相位下的间距拉伸比
输出最坏的若干对，带位置/UV/权重。
"""
import json, math, struct, sys, os

def load(path):
    d = open(path, 'rb').read()
    jl = struct.unpack('<I', d[12:16])[0]
    g = json.loads(d[20:20 + jl])
    o = 20 + jl
    blen = struct.unpack('<I', d[o:o + 4])[0]
    return g, d[o + 8:o + 8 + blen]

def acc(g, BIN, i):
    a = g['accessors'][i]
    bv = g['bufferViews'][a['bufferView']]
    s = bv.get('byteOffset', 0) + a.get('byteOffset', 0)
    nc = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}[a['type']]
    f = {5126: 'f', 5123: 'H', 5125: 'I', 5121: 'B'}[a['componentType']]
    sz = {5126: 4, 5123: 2, 5125: 4, 5121: 1}[a['componentType']]
    n = a['count'] * nc
    return list(struct.unpack('<%d%s' % (n, f), BIN[s:s + n * sz]))

def mat_mul(a, b):
    return [sum(a[r + 4 * k] * b[k + 4 * c] for k in range(4)) for c in range(4) for r in range(4)]

def trs(t, q):
    x, y, z, w = q
    xx, yy, zz = x*x, y*y, z*z
    xy, xz, yz = x*y, x*z, y*z
    wx, wy, wz = w*x, w*y, w*z
    return [1-2*(yy+zz), 2*(xy+wz), 2*(xz-wy), 0,
            2*(xy-wz), 1-2*(xx+zz), 2*(yz+wx), 0,
            2*(xz+wy), 2*(yz-wx), 1-2*(xx+yy), 0,
            t[0], t[1], t[2], 1]

MAXPAIR = 400000

for path in sys.argv[1:]:
    g, BIN = load(path)
    prim = g['meshes'][0]['primitives'][0]
    attr = prim['attributes']
    P = acc(g, BIN, attr['POSITION'])
    J = acc(g, BIN, attr['JOINTS_0'])
    W = acc(g, BIN, attr['WEIGHTS_0'])
    UV = acc(g, BIN, attr['TEXCOORD_0'])
    IBM = acc(g, BIN, g['skins'][0]['inverseBindMatrices'])
    joints = g['skins'][0]['joints']
    nv = len(P)//3
    wmax = max(W)
    norm = 255.0 if wmax > 1.5 else 1.0
    xs, ys, zs = P[0::3], P[1::3], P[2::3]
    span = max(xs)-min(xs)
    r = span * 0.005
    order = sorted(range(nv), key=lambda i: xs[i])

    print('==', os.path.basename(path), 'verts', nv)
    # 鳍权重分布：按 y 分 10 档看非零鳍权重占比
    hist = [[0, 0] for _ in range(10)]
    ymin, ymax = min(ys), max(ys)
    for i in range(nv):
        b = min(9, int((ys[i]-ymin)/max(1e-9, ymax-ymin)*10))
        hist[b][0] += 1
        if W[i*4+2]/norm > 0.05:
            hist[b][1] += 1
    print('  鳍权重>0.05 按高度分布(下→上):', ' '.join('%d/%d' % (h[1], h[0]) for h in hist))

    pairs = []
    for a in range(nv):
        i = order[a]
        for b in range(a+1, nv):
            j = order[b]
            if xs[j]-xs[i] > r:
                break
            dx, dy, dz = xs[i]-xs[j], ys[i]-ys[j], zs[i]-zs[j]
            d2 = dx*dx+dy*dy+dz*dz
            if d2 < r*r and d2 > 0:
                pairs.append((i, j, math.sqrt(d2)))
                if len(pairs) >= MAXPAIR:
                    break
        if len(pairs) >= MAXPAIR:
            break
    print('  pairs', len(pairs))

    dw = []
    for (i, j, d) in pairs:
        diff = max(abs(W[i*4+c]/norm - W[j*4+c]/norm) for c in range(4))
        dw.append((diff, i, j, d))
    dw.sort(key=lambda t: -t[0])
    print('  最大相邻权重差:')
    for diff, i, j, d in dw[:8]:
        print('    dW=%.2f pos(%.3f,%.3f,%.3f) uv(%.3f,%.3f) finW %.2f/%.2f' % (
            diff, xs[i], ys[i], zs[i], UV[i*2], UV[i*2+1], W[i*4+2]/norm, W[j*4+2]/norm))

    # 动画形变
    parent = {}
    for ni, n in enumerate(g['nodes']):
        for c in n.get('children', []):
            parent[c] = ni
    nodes = g['nodes']
    anim = g['animations'][0]
    times = acc(g, BIN, anim['samplers'][0]['input'])
    ph = len(times)//4
    rot = {}
    for ch in anim['channels']:
        out = acc(g, BIN, anim['samplers'][ch['sampler']]['output'])
        rot[ch['target']['node']] = out[ph*4:ph*4+4]

    def nw(ni, cache):
        if ni in cache: return cache[ni]
        n = nodes[ni]
        m = trs(n.get('translation', [0,0,0]), rot.get(ni, n.get('rotation', [0,0,0,1])))
        p = parent.get(ni)
        if p is not None:
            m = mat_mul(nw(p, cache), m)   # 父 × 局部（与 check_skin.py 一致）
        cache[ni] = m
        return m

    cache = {}
    mats = [mat_mul(nw(ni, cache), [IBM[ji*16+c] for c in range(16)]) for ji, ni in enumerate(joints)]
    DP = [None]*nv
    for i in range(nv):
        x, y, z = xs[i], ys[i], zs[i]
        ox = oy = oz = 0.0
        for c in range(4):
            w = W[i*4+c]/norm
            if w <= 0: continue
            m = mats[J[i*4+c]]
            ox += w*(m[0]*x+m[4]*y+m[8]*z+m[12])
            oy += w*(m[1]*x+m[5]*y+m[9]*z+m[13])
            oz += w*(m[2]*x+m[6]*y+m[10]*z+m[14])
        DP[i] = (ox, oy, oz)
    st = []
    for (i, j, d) in pairs:
        dd = math.dist(DP[i], DP[j])
        st.append((dd/max(d, 1e-9), i, j, d, dd))
    st.sort(key=lambda t: -abs(math.log(max(t[0], 1e-6))))
    print('  最大拉伸比 (1/4 周期):')
    for ratio, i, j, d, dd in st[:8]:
        print('    x%.2f pos(%.3f,%.3f,%.3f) %.4f->%.4f finW %.2f/%.2f uv %.3f/%.3f' % (
            ratio, xs[i], ys[i], zs[i], d, dd, W[i*4+2]/norm, W[j*4+2]/norm, UV[i*2], UV[j*2]))
