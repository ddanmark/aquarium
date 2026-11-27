"""动画姿态并排渲染（CPU 光栅化 + 线性混合蒙皮）。
用于肉眼确认摆尾时条纹是否错位/撕裂；STIFF=系数表 可模拟脊椎刚度衰减。

用法: python3 tools/pose_render.py <rigged.glb> <out.png> [phase,phase,...] [W] [H]
      STIFF=0.15,0.15,0.2,0.25,0.3,0.4,0.6,0.8,0.95 python3 tools/pose_render.py ...
      VIEW=side|front|角度（绕竖轴，0 = 侧面，90 = 正面） PITCH=角度（抬视角，90 = 俯视）
"""
import io, json, math, os, struct, sys
from PIL import Image

SRC, DST = sys.argv[1], sys.argv[2]
PHASES = [float(v) for v in (sys.argv[3] if len(sys.argv) > 3 else '0.25').split(',')]
W = int(sys.argv[4]) if len(sys.argv) > 4 else 520
H = int(sys.argv[5]) if len(sys.argv) > 5 else 420

_view = os.environ.get('VIEW', 'side')
YAW = math.radians(float({'side': 0, 'front': 90}.get(_view, _view)))
PITCH = math.radians(float(os.environ.get('PITCH', '0')))


def proj(p):
    """世界坐标 → (屏幕 x, 屏幕 y, 深度；越大越靠近镜头)"""
    x, y, z = p
    xr = x * math.cos(YAW) - z * math.sin(YAW)
    zr = x * math.sin(YAW) + z * math.cos(YAW)
    return (xr, y * math.cos(PITCH) - zr * math.sin(PITCH), y * math.sin(PITCH) + zr * math.cos(PITCH))


raw = open(SRC, 'rb').read()
jl = struct.unpack('<I', raw[12:16])[0]
g = json.loads(raw[20:20 + jl])
o = 20 + jl
blen = struct.unpack('<I', raw[o:o + 4])[0]
BIN = raw[o + 8:o + 8 + blen]


def read_acc(i):
    a = g['accessors'][i]
    bv = g['bufferViews'][a['bufferView']]
    start = bv.get('byteOffset', 0) + a.get('byteOffset', 0)
    nc = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}[a['type']]
    fmt = {5126: 'f', 5123: 'H', 5125: 'I', 5121: 'B'}[a['componentType']]
    size = {5126: 4, 5123: 2, 5125: 4, 5121: 1}[a['componentType']]
    data = struct.unpack('<%d%s' % (a['count'] * nc, fmt), BIN[start:start + a['count'] * nc * size])
    return [data[k * nc:(k + 1) * nc] for k in range(a['count'])]


def mat_mul(a, b):
    return [sum(a[r + 4 * k] * b[k + 4 * c] for k in range(4)) for c in range(4) for r in range(4)]


def trs(t, q):
    x, y, z, w = q
    xx, yy, zz = x * x, y * y, z * z
    xy, xz, yz = x * y, x * z, y * z
    wx, wy, wz = w * x, w * y, w * z
    return [1 - 2 * (yy + zz), 2 * (xy + wz), 2 * (xz - wy), 0,
            2 * (xy - wz), 1 - 2 * (xx + zz), 2 * (yz + wx), 0,
            2 * (xz + wy), 2 * (yz - wx), 1 - 2 * (xx + yy), 0,
            t[0], t[1], t[2], 1]


prim = g['meshes'][0]['primitives'][0]
P = read_acc(prim['attributes']['POSITION'])
N = read_acc(prim['attributes']['NORMAL'])
UV = read_acc(prim['attributes']['TEXCOORD_0'])
IDX = [int(v[0]) for v in read_acc(prim['indices'])]
J = read_acc(prim['attributes']['JOINTS_0'])
Wt = read_acc(prim['attributes']['WEIGHTS_0'])
IBM = read_acc(g['skins'][0]['inverseBindMatrices'])
joints = g['skins'][0]['joints']
parent = {}
for ni, n in enumerate(g['nodes']):
    for c in n.get('children', []):
        parent[c] = ni
nodes = g['nodes']

tex = None
mat = g['materials'][prim.get('material', 0)]
bct = mat.get('pbrMetallicRoughness', {}).get('baseColorTexture')
if bct:
    src = g['textures'][bct['index']]['source']
    im = g['images'][src]
    bv = g['bufferViews'][im['bufferView']]
    s0 = bv.get('byteOffset', 0)
    tex = Image.open(io.BytesIO(BIN[s0:s0 + bv['byteLength']])).convert('RGB')


def pose_matrices(phase):
    anim = g['animations'][0]
    times = read_acc(anim['samplers'][0]['input'])
    k = min(len(times) - 1, max(0, int(phase * (len(times) - 1))))
    rot = {}
    for ch in anim['channels']:
        out = read_acc(anim['samplers'][ch['sampler']]['output'])
        q = out[k]
        nm = nodes[ch['target']['node']].get('name', '')
        stiff = os.environ.get('STIFF')
        if stiff and nm.startswith('spine_'):
            w = [float(v) for v in stiff.split(',')]
            idx = int(nm.split('_')[1])
            if idx < len(w):
                kk = w[idx]
                ang = 2 * math.atan2(q[1], q[3]) * kk
                q = [0.0, math.sin(ang / 2), 0.0, math.cos(ang / 2)]
        rot[ch['target']['node']] = q
    cache = {}

    def nw(ni):
        if ni in cache:
            return cache[ni]
        n = nodes[ni]
        m = trs(n.get('translation', [0, 0, 0]), rot.get(ni, n.get('rotation', [0, 0, 0, 1])))
        p = parent.get(ni)
        if p is not None:
            m = mat_mul(nw(p), m)   # 父 × 局部（写成 局部 × 父 会让尾部转轴绕原点摆放，尾摆被放大好几倍）
        cache[ni] = m
        return m

    return [mat_mul(nw(ni), IBM[ji]) for ji, ni in enumerate(joints)]


def skin_vertices(mats):
    out = []
    for i in range(len(P)):
        x, y, z = P[i]
        ox = oy = oz = 0.0
        for c in range(4):
            w = Wt[i][c] / 255.0
            if w <= 0:
                continue
            m = mats[J[i][c]]
            ox += w * (m[0] * x + m[4] * y + m[8] * z + m[12])
            oy += w * (m[1] * x + m[5] * y + m[9] * z + m[13])
            oz += w * (m[2] * x + m[6] * y + m[10] * z + m[14])
        out.append((ox, oy, oz))
    return out


def render(V, img, ox0, fit=None):
    px = img.load()
    pr = [proj(p) for p in V]
    xs = [q[0] for q in pr]
    ys = [q[1] for q in pr]
    if fit:
        cx, cy, k = fit
    else:
        cx, cy = (min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2
        span = max(max(xs) - min(xs), max(ys) - min(ys), 1e-6)
        k = min(W, H) * 0.88 / span
    zbuf = [[-1e18] * W for _ in range(H)]
    L = (0.42, 0.62, 0.66)
    ln = math.sqrt(sum(c * c for c in L))
    L = tuple(c / ln for c in L)
    def scr(p):
        q = proj(p)
        return (W * 0.5 + (q[0] - cx) * k, H * 0.5 - (q[1] - cy) * k, q[2])
    for t in range(0, len(IDX), 3):
        ia, ib, ic = IDX[t], IDX[t + 1], IDX[t + 2]
        a, b, c = scr(V[ia]), scr(V[ib]), scr(V[ic])
        minx = max(0, int(min(a[0], b[0], c[0])))
        maxx = min(W - 1, int(max(a[0], b[0], c[0])) + 1)
        miny = max(0, int(min(a[1], b[1], c[1])))
        maxy = min(H - 1, int(max(a[1], b[1], c[1])) + 1)
        if minx > maxx or miny > maxy:
            continue
        d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1])
        if abs(d) < 1e-9:
            continue
        nrm = N[ia]
        shade = 0.34 + 0.78 * abs(nrm[0] * L[0] + nrm[1] * L[1] + nrm[2] * L[2])
        if shade != shade:
            shade = 0.72
        for y in range(miny, maxy + 1):
            for x in range(minx, maxx + 1):
                w0 = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (y - c[1])) / d
                w1 = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (y - c[1])) / d
                w2 = 1 - w0 - w1
                if w0 < 0 or w1 < 0 or w2 < 0:
                    continue
                z = w0 * a[2] + w1 * b[2] + w2 * c[2]
                if z <= zbuf[y][x]:
                    continue
                zbuf[y][x] = z
                if HEAT:
                    dm = (DM[ia] + DM[ib] + DM[ic]) / 3.0
                    tt = min(1.0, dm / DMMAX)
                    r = int(40 + 215 * tt); gg = int(90 * (1 - abs(tt - .5) * 2) + 30); bb = int(220 * (1 - tt))
                elif tex and UV:
                    u = w0 * UV[ia][0] + w1 * UV[ib][0] + w2 * UV[ic][0]
                    v = w0 * UV[ia][1] + w1 * UV[ib][1] + w2 * UV[ic][1]
                    tu = int((u % 1.0) * (tex.width - 1))
                    tv = int((v % 1.0) * (tex.height - 1))
                    r, gg, bb = tex.getpixel((tu, tv))[:3]
                else:
                    r = gg = bb = 190
                px[x + ox0, y] = (min(255, int(r * shade)), min(255, int(gg * shade)), min(255, int(bb * shade)))


HEAT = os.environ.get('HEAT') == '1'
out = Image.new('RGB', (W * len(PHASES) + 8 * (len(PHASES) - 1), H), (236, 239, 243))
bindV = [P[i] for i in range(len(P))]
DM = [0.0] * len(bindV)
DMMAX = 1.0
_bp = [proj(p) for p in bindV]
_xs = [q[0] for q in _bp]; _ys = [q[1] for q in _bp]
_cx, _cy = (min(_xs) + max(_xs)) / 2, (min(_ys) + max(_ys)) / 2
_span = max(max(_xs) - min(_xs), max(_ys) - min(_ys), 1e-6)
_fit = (_cx, _cy, min(W, H) * 0.88 / _span)
for _pi, _ph in enumerate(PHASES):
    render(skin_vertices(pose_matrices(_ph)), out, _pi * (W + 8), _fit)
out.save(DST)
print('渲染完成 ->', DST)
