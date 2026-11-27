"""给 models/ 里的生物模型生成低细节版本（LOD）：鱼缸里用低细节的，图鉴 / 商店近景仍用原版。

用法:
  python tools/make_lod.py                               # 给全部生物模型生成 models/lod/<同名>.glb（面数目标见 target_tris）
  python tools/make_lod.py --ratio 0.12 shrimp.glb       # 只做指定的，临时用别的比例
  python tools/make_lod.py --verify shrimp.glb           # 不减面走一遍流程，和原文件逐项比对（自检）

需要 Blender（环境变量 BLENDER 指向 blender.exe，否则找常见安装位置）和 node（读 js/species.js 里的
种类与体长）。减面本身在 Blender 里做（tools/blender/decimate_glb.py），这里负责把减面后的网格写回
原 GLB：骨骼、动画、材质、贴图原样保留，只换顶点 / 三角形数据，并清掉不再引用的旧数据（文件随之变小）。
"""
import glob
import json
import math
import os
import struct
import subprocess
import sys
import tempfile

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, '..')
MODELS = os.path.join(ROOT, 'models')
LOD_DIR = os.path.join(MODELS, 'lod')


def target_tris(kind, cm, tris_in):
    """低细节版留多少个三角形。鱼在缸里一般 100~300 像素长、虾 / 螺只有几十像素，
       这个面数下每个三角形只占几个像素，轮廓和明暗看不出区别（图鉴近景用的仍是原版）。"""
    if kind == 'invert':
        return 7000            # 虾 6 万面、螺 5 万面
    if kind == 'plant':
        return tris_in // 2    # 水草只减一半：草叶、垂根这些细长结构减狠了会被削短，摆动时叶片也会变成一节一节的折线
    return 6000 if cm < 5 else 9000 if cm < 10 else 14000      # 小鱼 / 中型鱼 / 大鱼（神仙、七彩、金鱼、锦鲤）


def species_table():
    """{模型文件名: (种类, 典型体长厘米)}，取自 js/species.js。"""
    js = ("global.window=global;global.location={search:'',protocol:'http:'};require('./js/species.js');"
          "var m={};AW_DATA.creatures.forEach(function(s){if(s.model&&s.model.file)"
          "m[s.model.file]={kind:s.kind,cm:(s.size||[0,0])[1]}});console.log(JSON.stringify(m))")
    r = subprocess.run(['node', '-e', js], cwd=ROOT, capture_output=True, text=True, encoding='utf-8')
    assert r.returncode == 0, '读 js/species.js 失败：' + r.stderr[-800:]
    return {k: (v['kind'], v['cm']) for k, v in json.loads(r.stdout).items()}


def tri_count(path):
    g, _ = read_glb(path)
    return g['accessors'][g['meshes'][0]['primitives'][0]['indices']]['count'] // 3


F32, U16, U32, U8 = 5126, 5123, 5125, 5121
NCOMP = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}


def find_blender():
    cands = []
    if os.environ.get('BLENDER'):
        cands.append(os.environ['BLENDER'])
    for pat in ('D:/runtime/blender-*/blender.exe', 'C:/Program Files/Blender Foundation/Blender*/blender.exe'):
        cands += sorted(glob.glob(pat), reverse=True)
    for c in cands:
        if os.path.isfile(c):
            return c
    sys.exit('找不到 blender.exe：装了 Blender 的话设环境变量 BLENDER 指向它')


def read_glb(path):
    d = open(path, 'rb').read()
    magic, ver, _ = struct.unpack_from('<III', d, 0)
    assert magic == 0x46546C67 and ver == 2, path + ' 不是 GLB 2.0'
    jl, jt = struct.unpack_from('<II', d, 12)
    assert jt == 0x4E4F534A
    g = json.loads(d[20:20 + jl])
    o = 20 + jl
    bl, bt = struct.unpack_from('<II', d, o)
    assert bt == 0x004E4942
    return g, d[o + 8:o + 8 + bl]


def read_acc(g, bin_, i):
    """读一个 accessor，展开成 (count, 分量数) 的 float 数组（normalized 的按 0~1 还原）。"""
    a = g['accessors'][i]
    bv = g['bufferViews'][a['bufferView']]
    start = bv.get('byteOffset', 0) + a.get('byteOffset', 0)
    ct, nc = a['componentType'], NCOMP[a['type']]
    arr = np.frombuffer(bin_, dtype={F32: '<f4', U16: '<u2', U32: '<u4', U8: 'u1'}[ct],
                        count=a['count'] * nc, offset=start).reshape(a['count'], nc)
    if a.get('normalized'):
        arr = arr.astype(np.float64) / {U8: 255, U16: 65535, U32: 4294967295}[ct]
    return np.array(arr, dtype=np.float64)


def merge_normals(lv, ln, limit=30.0):
    """按顶点把面角上的法线归组：方向相近（夹角 < limit 度）的归一组、取平均，每组一个法线。
       减面时原始法线场在同一个顶点的各个面上各采样了一次，略有出入，得先归并再当顶点法线用，
       不然每个面各拿一套法线、面与面之间会看出棱。原本就是硬边的地方两侧差得远，自然分成两组。"""
    cos_lim = math.cos(math.radians(limit))
    order = np.argsort(lv, kind='stable')
    sv = lv[order]
    out = np.empty_like(ln)
    for a, b in zip(np.r_[0, np.flatnonzero(sv[1:] != sv[:-1]) + 1], np.r_[np.flatnonzero(sv[1:] != sv[:-1]) + 1, len(sv)]):
        sums, ids = [], []
        for k in order[a:b]:
            n = ln[k]
            for ci, s in enumerate(sums):
                if float(n @ (s / np.linalg.norm(s))) >= cos_lim:
                    s += n
                    break
            else:
                sums.append(n.copy())
                ci = len(sums) - 1
            ids.append(ci)
        for k, ci in zip(order[a:b], ids):
            out[k] = sums[ci] / np.linalg.norm(sums[ci])
    return out


def build_vertices(d, joint_of):
    """把 Blender 导出的面角数据（每个三角形的三个角：顶点号 / 法线 / 贴图坐标）整理成 glTF 顶点表。
       glTF 的一个顶点 = 位置 + 法线 + 贴图坐标（+ 蒙皮），同一位置在接缝处要拆成多个顶点。
       Blender 是 Z 轴朝上，glTF 是 Y 轴朝上：(x, y, z) → (x, z, -y)，贴图坐标的 V 轴也反过来。"""
    co, lv, nrm, uv = d['co'], d['loop_v'], d['nrm'], d['uv']
    has_uv = bool(d['has_uv'])
    pos = np.stack([co[:, 0], co[:, 2], -co[:, 1]], 1)
    ln = merge_normals(lv, np.stack([nrm[:, 0], nrm[:, 2], -nrm[:, 1]], 1))
    luv = np.stack([uv[:, 0], 1.0 - uv[:, 1]], 1) if has_uv else None
    skin = joint_of is not None
    if skin:
        jn, jw = pack_skin(np.array([[joint_of[g] for g in row] for row in d['jidx']], np.int64), np.array(d['jw'], np.float64))
    table, vpos, vnrm, vuv, vj, vw, idx = {}, [], [], [], [], [], []
    for l in range(len(lv)):
        v = int(lv[l])
        key = (v, ln[l].tobytes(), luv[l].tobytes() if has_uv else b'')
        i = table.get(key)
        if i is None:
            i = len(vpos)
            table[key] = i
            vpos.append(pos[v])
            vnrm.append(ln[l])
            vuv.append(luv[l])
            if skin:
                vj.append(jn[v])
                vw.append(jw[v])
        idx.append(i)
    return (np.array(vpos), np.array(vnrm), np.array(vuv) if has_uv else None,
            np.array(vj, np.uint8) if skin else None, np.array(vw, np.uint8) if skin else None, np.array(idx, np.uint32))


def pack_skin(jn, jw):
    """蒙皮权重：每个顶点留最大的 4 个，量化到 0~255（四个加起来凑成 255，差的那一点补在最大的那个上），
       骨骼号从小到大排、空位放最后 —— 和原文件的排法一致。
       权重就是减面时从原版插值出来的，不再做二次平滑：试过在低细节网格上再抹匀几轮（想压低鳍根处的边伸长），
       但用 tools/lod_pose_check.py 一量，90% 顶点的摆动偏差从 1 像素涨到了 6 像素（按 200 像素体长折算），
       等于把整条鱼的摆动方式改了；边伸长比偏高只是因为边变长了，位置本身并没有偏。"""
    top = np.argsort(-jw, axis=1)[:, :4]
    q = np.round(np.take_along_axis(jw, top, 1) * 255)
    q[:, 0] += 255 - q.sum(1)
    jt = np.take_along_axis(jn, top, 1)
    order = np.lexsort((jt, q == 0), axis=1)
    return np.take_along_axis(jt, order, 1).astype(np.uint8), np.take_along_axis(q, order, 1).astype(np.uint8)


def drop_unused_views(g, bin_):
    """旧网格的数据已经被替换掉、没人引用了，把它们从缓冲区里拿掉，其余数据首尾相接。"""
    views = g['bufferViews']
    used = sorted({a['bufferView'] for a in g['accessors']} |
                  {im['bufferView'] for im in g.get('images', []) if 'bufferView' in im})
    out, offset = bytearray(), {}
    for v in used:
        while len(out) % 4:
            out.append(0)
        bv = views[v]
        s = bv.get('byteOffset', 0)
        offset[v] = len(out)
        out += bin_[s:s + bv['byteLength']]
    for a in g['accessors']:
        a['bufferView'] = used.index(a['bufferView'])
    for im in g.get('images', []):
        if 'bufferView' in im:
            im['bufferView'] = used.index(im['bufferView'])
    g['bufferViews'] = [dict(views[v], byteOffset=offset[v], buffer=0) for v in used]
    g['buffers'] = [{'byteLength': len(out)}]
    return bytes(out)


def put(g, bin_, slot, payload, ct, atype, count, target, normalized=False):
    """新数据接在缓冲区末尾，并覆盖写回原来的 accessor 编号 ——
       骨骼、动画等的编号原样不动，别的工具按老编号读数据不受影响。"""
    while len(bin_) % 4:
        bin_ += b'\0'
    g['bufferViews'].append({'buffer': 0, 'byteOffset': len(bin_), 'byteLength': len(payload), 'target': target})
    a = {'bufferView': len(g['bufferViews']) - 1, 'componentType': ct, 'count': count, 'type': atype}
    if normalized:
        a['normalized'] = True
    g['accessors'][slot] = a
    return bin_ + payload


def transplant(src, npz, dst):
    """把 npz 里的减面结果写进 src 的副本，存到 dst。"""
    g, bin_ = read_glb(src)
    assert len(g['meshes']) == 1 and len(g['meshes'][0]['primitives']) == 1, src + '：只处理单网格单材质模型'
    prim = g['meshes'][0]['primitives'][0]
    attrs = prim['attributes']
    assert set(attrs) <= {'POSITION', 'NORMAL', 'TEXCOORD_0', 'JOINTS_0', 'WEIGHTS_0'}, src + '：有没处理过的顶点属性 ' + str(sorted(attrs))
    with np.load(npz, allow_pickle=False) as z:
        d = {k: z[k] for k in z.files}
    joint_of = None
    if 'JOINTS_0' in attrs:
        by_name = {g['nodes'][j].get('name'): k for k, j in enumerate(g['skins'][0]['joints'])}
        joint_of = {}
        for k, n in enumerate(str(d['gnames']).split('|')):
            assert n in by_name, src + '：顶点组 ' + n + ' 不是骨骼'
            joint_of[k] = by_name[n]
    pos, nrm, uv, jn, jw, idx = build_vertices(d, joint_of)
    bin_ = put(g, bin_, attrs['POSITION'], pos.astype('<f4').tobytes(), F32, 'VEC3', len(pos), 34962)
    g['accessors'][attrs['POSITION']]['min'] = [float(x) for x in pos.min(0)]
    g['accessors'][attrs['POSITION']]['max'] = [float(x) for x in pos.max(0)]
    bin_ = put(g, bin_, attrs['NORMAL'], nrm.astype('<f4').tobytes(), F32, 'VEC3', len(nrm), 34962)
    if uv is not None:
        assert 'TEXCOORD_0' in attrs, src + '：原文件没有贴图坐标'
        bin_ = put(g, bin_, attrs['TEXCOORD_0'], uv.astype('<f4').tobytes(), F32, 'VEC2', len(uv), 34962)
    if joint_of is not None:
        bin_ = put(g, bin_, attrs['JOINTS_0'], jn.tobytes(), U8, 'VEC4', len(jn), 34962)
        bin_ = put(g, bin_, attrs['WEIGHTS_0'], jw.tobytes(), U8, 'VEC4', len(jw), 34962, normalized=True)
    it, fmt = (U32, '<u4') if len(pos) > 65535 else (U16, '<u2')
    bin_ = put(g, bin_, prim['indices'], idx.astype(fmt).tobytes(), it, 'SCALAR', len(idx), 34963)
    bin_ = drop_unused_views(g, bin_)
    js = json.dumps(g, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    js += b' ' * (-len(js) % 4)
    bin_ += b'\0' * (-len(bin_) % 4)
    with open(dst, 'wb') as f:
        f.write(struct.pack('<III', 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(bin_)))
        f.write(struct.pack('<II', len(js), 0x4E4F534A) + js)
        f.write(struct.pack('<II', len(bin_), 0x004E4942) + bin_)
    return len(idx) // 3, len(pos)


def compare(src, dst):
    """按 (位置, 贴图坐标) 把两个网格的顶点对上，返回 (原顶点数, 对上几个, 法线夹角误差（度，数组))。"""
    def keyed(path):
        g, bin_ = read_glb(path)
        A = g['meshes'][0]['primitives'][0]['attributes']
        pos, nrm, uv = (read_acc(g, bin_, A[k]) for k in ('POSITION', 'NORMAL', 'TEXCOORD_0'))
        return {tuple(np.round(p, 5)) + tuple(np.round(u, 5)): n for p, n, u in zip(pos, nrm, uv)}
    a, b = keyed(src), keyed(dst)
    common = [k for k in a if k in b]
    err = np.degrees(np.arccos(np.clip([float(a[k] @ b[k]) for k in common], -1, 1))) if common else np.zeros(0)
    return len(a), len(b), len(common), err


def make(src, dst, ratio):
    blender = find_blender()
    os.makedirs(os.path.dirname(os.path.abspath(dst)), exist_ok=True)
    fd, npz = tempfile.mkstemp(suffix='.npz')
    os.close(fd)
    try:
        r = subprocess.run([blender, '-b', '--python', os.path.join(HERE, 'blender', 'decimate_glb.py'), '--', src, npz, str(ratio)],
                           capture_output=True, text=True, encoding='utf-8', errors='replace')
        line = [l for l in r.stdout.splitlines() if l.startswith('RESULT')]
        if r.returncode != 0 or not line:
            sys.exit('Blender 减面失败：' + src + '\n' + (r.stdout or '')[-1500:] + (r.stderr or '')[-1500:])
        tris, verts = transplant(src, npz, dst)
    finally:
        os.remove(npz)
    print('%-28s %s  ->  %6d 面 %6d 顶点  %6.0f KB' % (
        os.path.basename(src), line[0][7:], tris, verts, os.path.getsize(dst) / 1024))
    return tris


def main():
    args, verify, ratio = sys.argv[1:], False, None
    while args and args[0].startswith('--'):
        if args[0] == '--verify':
            verify, args = True, args[1:]
        elif args[0] == '--ratio':
            ratio, args = float(args[1]), args[2:]
        else:
            sys.exit('不认识的参数 ' + args[0])
    table = species_table()
    for n in (args or sorted(table)):
        src = os.path.join(MODELS, n)
        tris_in = tri_count(src)
        if verify:
            r = 1.0
        elif ratio:
            r = ratio
        else:
            target = target_tris(table[n][0], table[n][1], tris_in)
            if tris_in <= target:
                print('%-28s %6d 面，本来就不多，不用减' % (n, tris_in))
                continue
            r = target / tris_in
        make(src, os.path.join(LOD_DIR, n), r)
        if verify:
            na, nb, common, err = compare(src, os.path.join(LOD_DIR, n))
            print('   自检：不减面走一遍流程，与原文件比对  顶点 原 %d / 新 %d，对上 %d  法线夹角误差：平均 %.4f° 99%% %.3f° 最大 %.2f°' % (
                na, nb, common, err.mean() if len(err) else 0, np.percentile(err, 99) if len(err) else 0, err.max() if len(err) else 0))


if __name__ == '__main__':
    main()
