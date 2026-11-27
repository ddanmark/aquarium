#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 GLB 绕自身 Z 轴旋转一个角度（只动几何，不动贴图/材质/节点）。

用途：AI 文生 3D 偶尔把鱼的长轴放在 Y 上（而不是惯例的 X），`rig_fish.py` 只按
X 轴找脊线，直接绑会算歪脊柱、鳍骨也拆不开。先用本工具把长轴转回 X 再 ingest。

    python3 tools/rot_glb_z.py models/_raw/xxx_ai.glb models/_raw/xxx_rot.glb 90

角度按 glTF 右手系、绕 +Z 逆时针。只重写 POSITION / NORMAL 两个 accessor
（连同 POSITION 的 min/max），UV、索引、贴图与节点自带的 +90°X 旋转一律保持原样。
"""
import json
import math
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
        out.append(struct.unpack_from('<%d%s' % (nc, fmt), bin_data, st + k * stride))
    return out, fmt, sz, nc, stride, bv, a


def write_acc(segs, views, bin_data, acc_i, rows, fmt, nc, bv, a):
    """把 rows 写回它自己那块 bufferView（同长度覆盖，不重排 BIN）。"""
    vi = a['bufferView']
    base = views[vi].get('byteOffset', 0) + a.get('byteOffset', 0)
    buf = bytearray(segs[vi])
    local = base - views[vi].get('byteOffset', 0)
    stride = bv.get('byteStride') or nc * SZ[{"f": 5126, "H": 5123, "I": 5125, "B": 5121}[fmt]]
    for k, row in enumerate(rows):
        struct.pack_into('<%d%s' % (nc, fmt), buf, local + k * stride, *row)
    segs[vi] = bytes(buf)


def write_glb(path, g, segs):
    out = bytearray()
    nv = []
    for i, seg in enumerate(segs):
        while len(out) % 4:
            out.append(0)
        v = dict(g['bufferViews'][i])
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


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        raise SystemExit(1)
    src, dst = sys.argv[1], sys.argv[2]
    ang = math.radians(float(sys.argv[3]) if len(sys.argv) > 3 else 90.0)
    ca, sa = math.cos(ang), math.sin(ang)

    d = open(src, 'rb').read()
    jl = struct.unpack('<I', d[12:16])[0]
    g = json.loads(d[20:20 + jl])
    off = 20 + jl
    blen = struct.unpack('<I', d[off:off + 4])[0]
    bin_data = d[off + 8:off + 8 + blen]
    views = g['bufferViews']
    segs = [bytes(bin_data[v.get('byteOffset', 0):v.get('byteOffset', 0) + v['byteLength']])
            for v in views]

    prim = g['meshes'][0]['primitives'][0]
    at = prim['attributes']
    P, pf, psz, pnc, pstride, pbv, pacc = read_acc(g, bin_data, at['POSITION'])
    rows = [(x * ca - y * sa, x * sa + y * ca, z) for (x, y, z) in P]
    write_acc(segs, views, bin_data, at['POSITION'], rows, pf, pnc, pbv, pacc)

    mn = [min(r[i] for r in rows) for i in range(3)]
    mx = [max(r[i] for r in rows) for i in range(3)]
    pacc['min'] = [round(v, 6) for v in mn]
    pacc['max'] = [round(v, 6) for v in mx]

    if 'NORMAL' in at:
        N, nf, nsz, nnc, nstride, nbv, nacc = read_acc(g, bin_data, at['NORMAL'])
        nrows = [(x * ca - y * sa, x * sa + y * ca, z) for (x, y, z) in N]
        write_acc(segs, views, bin_data, at['NORMAL'], nrows, nf, nnc, nbv, nacc)

    write_glb(dst, g, segs)
    print('绕 Z 旋转 %+.0f°  →  %s' % (math.degrees(ang), dst))
    print('  新 bbox x[%.3f,%.3f] y[%.3f,%.3f] z[%.3f,%.3f]  尺寸 %.3f/%.3f/%.3f' % (
        pacc['min'][0], pacc['max'][0], pacc['min'][1], pacc['max'][1],
        pacc['min'][2], pacc['max'][2],
        pacc['max'][0] - pacc['min'][0], pacc['max'][1] - pacc['min'][1],
        pacc['max'][2] - pacc['min'][2]))


if __name__ == '__main__':
    main()
