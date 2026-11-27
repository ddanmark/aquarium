#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把「一丛」形态的贴地水草压成草毯 / 苔垫。

AI 文生 3D 给矮珍珠、三角莫斯这类前景草时，产出的是「一丛」：
高度约为铺开宽度的 1/2.6~1/2.8，放进缸里就是一座圆丘，凸起得很突兀。
真实的矮珍珠草毯 / 莫斯苔垫，高度只有铺开的 1/6~1/8，叶片几乎是贴着砂面铺开的。

做法：沿模型自身的竖直轴压扁顶点（--ky），可选把底部向外铺开一点（--skirt，
让边缘像匍匐茎一样搭在砂面上），然后按三角形重新累加法线。

只改 POSITION / NORMAL 两个 bufferView 里的字节，并同步 POSITION accessor 的
min/max；UV、贴图、材质、节点自带旋转（Z-up → Y-up 的四元数）、动画全部不动。

用法:
  python3 tools/flatten_plant.py models/glosso.glb models/glosso.glb \
      --ky 0.40 --skirt 0.12
  python3 tools/flatten_plant.py models/moss.glb models/moss.glb --ky 0.55

参数:
  --ky     竖直方向缩放系数（0.4 = 压到原来的四成高）
  --kxz    水平方向整体缩放（默认 1.0）
  --skirt  底部外扩比例（默认 0，0.12 = 最底一圈向外铺 12%）
  --curve  高度曲线指数（默认 1 = 等比压扁；<1 会把团块之间的沟壑垫高，
           苔藓这类「几个大包」的模型用 0.7~0.8 更像连成一片的苔垫）
  --up     模型自身的竖直轴，默认 -z（AI 摆件朝 -Z 生长，根节点再转成 Y-up）
  --dry    只报告不写文件
"""
import json
import math
import os
import struct
import sys

NC = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}
FMT = {5126: 'f', 5123: 'H', 5125: 'I', 5121: 'B'}
SZ = {5126: 4, 5123: 2, 5125: 4, 5121: 1}


def read_acc(g, bin_data, i):
    a = g['accessors'][i]
    bv = g['bufferViews'][a['bufferView']]
    st = bv.get('byteOffset', 0) + a.get('byteOffset', 0)
    n, t, c = a['count'], a['type'], a['componentType']
    nc = NC[t]
    fmt, sz = FMT[c], SZ[c]
    stride = bv.get('byteStride') or nc * sz
    out = []
    for k in range(n):
        base = st + k * stride
        out.append(struct.unpack_from('<%d%s' % (nc, fmt), bin_data, base))
    return out, fmt, sz


def write_glb(path, g, segs, views):
    """按 bufferView 重新拼 BIN，顺带修正 offsets / 长度（同 trim_plant_base.py）。"""
    out = bytearray()
    nv = []
    for i, seg in enumerate(segs):
        while len(out) % 4:
            out.append(0)
        v = dict(views[i])
        v['byteOffset'] = len(out)
        v['byteLength'] = len(seg)
        nv.append(v)
        out.extend(seg)
    g['bufferViews'] = nv
    g['buffers'][0]['byteLength'] = len(out) + (4 - len(out) % 4) % 4
    js = json.dumps(g, separators=(',', ':')).encode('utf-8')
    js += b' ' * ((4 - len(js) % 4) % 4)
    bn = bytes(out) + b'\0' * ((4 - len(out) % 4) % 4)
    with open(path, 'wb') as fp:
        fp.write(struct.pack('<4sII', b'glTF', 2, 12 + 8 + len(js) + 8 + len(bn)))
        fp.write(struct.pack('<I4s', len(js), b'JSON'))
        fp.write(js)
        fp.write(struct.pack('<I4s', len(bn), b'BIN\0'))
        fp.write(bn)


def arg(name, default=None, cast=float):
    if name in sys.argv:
        i = sys.argv.index(name)
        if i + 1 < len(sys.argv):
            return cast(sys.argv[i + 1])
    return default


def main():
    pos = [a for a in sys.argv[1:] if not a.startswith('-')]
    if len(pos) < 1:
        print(__doc__)
        raise SystemExit(1)
    src = pos[0]
    dst = pos[1] if len(pos) > 1 else src
    ky = arg('--ky', 0.5)
    kxz = arg('--kxz', 1.0)
    skirt = arg('--skirt', 0.0)
    curve = arg('--curve', 1.0)
    up = '-z'
    if '--up' in sys.argv:
        up = sys.argv[sys.argv.index('--up') + 1]
    dry = '--dry' in sys.argv

    d = open(src, 'rb').read()
    jl = struct.unpack('<I', d[12:16])[0]
    g = json.loads(d[20:20 + jl])
    off = 20 + jl
    blen = struct.unpack('<I', d[off:off + 4])[0]
    bin_data = bytearray(d[off + 8:off + 8 + blen])
    views = g['bufferViews']
    segs = [bytes(bin_data[v.get('byteOffset', 0):v.get('byteOffset', 0) + v['byteLength']])
            for v in views]

    prim = g['meshes'][0]['primitives'][0]
    at = prim['attributes']
    if 'POSITION' not in at or 'indices' not in prim:
        print('! 该模型没有 POSITION / indices，跳过')
        raise SystemExit(2)

    P, pf, psz = read_acc(g, bin_data, at['POSITION'])
    IDX, _, _ = read_acc(g, bin_data, prim['indices'])
    P = [[float(c) for c in p] for p in P]
    I = [int(v[0]) for v in IDX]

    ai = {'x': 0, 'y': 1, 'z': 2}[up[-1].lower()]
    s = 1.0 if not up.startswith('-') else -1.0
    coords = [p[ai] for p in P]
    base = max(coords) if s < 0 else min(coords)
    H = max(abs(c - base) for c in coords)
    if H <= 0:
        print('! 竖直方向高度为 0，跳过')
        raise SystemExit(2)
    h1, h2 = (ai + 1) % 3, (ai + 2) % 3     # 两个水平轴
    c1 = (min(p[h1] for p in P) + max(p[h1] for p in P)) / 2
    c2 = (min(p[h2] for p in P) + max(p[h2] for p in P)) / 2

    def before(p):
        return (p[0], p[1], p[2])

    for p in P:
        h = (p[ai] - base) * s                 # 距底面高度
        t = max(0.0, min(1.0, h / H))          # 0 = 底面，1 = 顶
        p[ai] = base + s * (H * ky * (t ** curve))
        # 底部外扩：越靠下铺得越开，边缘像匍匐茎搭在砂面上
        spread = kxz * (1.0 + skirt * (1.0 - t) ** 2)
        p[h1] = c1 + (p[h1] - c1) * spread
        p[h2] = c2 + (p[h2] - c2) * spread

    # 非等比缩放后法线必须重算：累加面法线（面积加权）再归一化
    acc = [[0.0, 0.0, 0.0] for _ in P]
    for k in range(0, len(I) - 2, 3):
        ia, ib, ic = I[k], I[k + 1], I[k + 2]
        if ia >= len(P) or ib >= len(P) or ic >= len(P):
            continue
        ax, ay, az = P[ia][:3]
        bx, by, bz = P[ib][:3]
        cx, cy, cz = P[ic][:3]
        e1 = (bx - ax, by - ay, bz - az)
        e2 = (cx - ax, cy - ay, cz - az)
        nx = e1[1] * e2[2] - e1[2] * e2[1]
        ny = e1[2] * e2[0] - e1[0] * e2[2]
        nz = e1[0] * e2[1] - e1[1] * e2[0]
        nl = math.sqrt(nx * nx + ny * ny + nz * nz)
        if nl < 1e-12:
            continue
        nx, ny, nz = nx / nl, ny / nl, nz / nl
        for v in (ia, ib, ic):
            acc[v][0] += nx
            acc[v][1] += ny
            acc[v][2] += nz

    with_n = 'NORMAL' in at
    if with_n:
        Nf, nf_fmt, _ = read_acc(g, bin_data, at['NORMAL'])
        Nloc = [[float(c) for c in n] for n in Nf]
        nacc = g['accessors'][at['NORMAL']]
        nbv = g['bufferViews'][nacc['bufferView']]
        nst = nbv.get('byteOffset', 0) + nacc.get('byteOffset', 0)
        nstride = nbv.get('byteStride') or 12
        for v in range(len(P)):
            x, y, z = acc[v]
            l = math.sqrt(x * x + y * y + z * z)
            if l < 1e-8:
                x, y, z = Nloc[v] if v < len(Nloc) else (0.0, 0.0, 1.0)
                l = math.sqrt(x * x + y * y + z * z) or 1.0
            bin_data[nst + v * nstride:nst + v * nstride + 12] = struct.pack(
                '<fff', x / l, y / l, z / l)

    pacc = g['accessors'][at['POSITION']]
    pbv = g['bufferViews'][pacc['bufferView']]
    pst = pbv.get('byteOffset', 0) + pacc.get('byteOffset', 0)
    pstride = pbv.get('byteStride') or 12
    for v, p in enumerate(P):
        bin_data[pst + v * pstride:pst + v * pstride + 12] = struct.pack('<fff', p[0], p[1], p[2])
    pacc['min'] = [min(p[i] for p in P) for i in range(3)]
    pacc['max'] = [max(p[i] for p in P) for i in range(3)]

    b = os.path.basename(src)
    sx = pacc['max'][0] - pacc['min'][0]
    sy = pacc['max'][1] - pacc['min'][1]
    sz = pacc['max'][2] - pacc['min'][2]
    # 世界高度：本工具的模型都靠 node[0] 的 +90°X 把局部 -Z 转成世界 +Y
    th = pacc['max'][ai] - pacc['min'][ai]
    print('%s: 局部包围盒 %.3f × %.3f × %.3f  竖直高 %.3f（压扁后 %.3f，x%.2f）'
          % (b, sx, sy, sz, H, th, ky))
    print('   铺开 / 高度 = %.2f : 1%s'
          % (max(sx, sy, sz) / max(th, 1e-6), '，底部外扩 %.0f%%' % (skirt * 100) if skirt else ''))
    if dry:
        return

    segs = [bytes(bin_data[v.get('byteOffset', 0):v.get('byteOffset', 0) + v['byteLength']])
            for v in views]
    # 注意：上面是重新从改过的 bin_data 切片，偏移量仍按原视图
    write_glb(dst, g, segs, views)
    print('   已写入 %s（%.2f MB）' % (dst, os.path.getsize(dst) / 1048576.0))


if __name__ == '__main__':
    main()
