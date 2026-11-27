"""给已绑骨的鱼重算顶点分组与蒙皮权重（就地改写，不重新绑骨）。

fish_rig_classify.py 的分组规则改过之后，已有成品不必从源文件重跑管线——
每条鱼的 TAIL_U / 烘焙参数只有个别鱼留了记录，整体重跑有悄悄改变尾巴行为的风险。
这里只动三处：
  ① JOINTS_0 / WEIGHTS_0：长度不变，原地覆盖；
  ② 背鳍骨 / 臀鳍骨的转轴（鳍组变了，转轴跟着挪）：节点平移、逆绑定矩阵的平移分量、父节点；
  ③ 随之变化的鳍权重渐变（在 ① 里）。
几何、法线、UV、贴图、脊椎骨、尾鳍骨、Swim / Turn 动画曲线原样不动——脊椎没动，
所以摆尾幅度、尾尖位移与重算前完全一致。

用法: python tools/reclass_fins.py <in.glb> <out.glb>     写到新文件
      python tools/reclass_fins.py <in.glb> --check       只报告新旧分组的差异，不写文件
"""
import json
import os
import struct
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from fish_rig_classify import classify, skin_weights, lerp_profile, G_DORSAL, G_ANAL, G_CAUDAL  # noqa: E402

FIN_NAME = {G_DORSAL: "fin_dorsal", G_ANAL: "fin_anal", G_CAUDAL: "fin_caudal"}
CT_SIZE = {5126: 4, 5123: 2, 5125: 4, 5121: 1}
CT_FMT = {5126: "f", 5123: "H", 5125: "I", 5121: "B"}
NCOMP = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


def read_glb(path):
    raw = open(path, "rb").read()
    magic, _ver, _len = struct.unpack("<III", raw[:12])
    assert magic == 0x46546C67, "不是 GLB: " + path
    off, gltf, blob = 12, None, None
    while off < len(raw):
        clen, ctype = struct.unpack("<II", raw[off:off + 8])
        if ctype == 0x4E4F534A:
            gltf = json.loads(raw[off + 8:off + 8 + clen].decode("utf-8"))
        elif ctype == 0x004E4942:
            blob = bytearray(raw[off + 8:off + 8 + clen])
        off += 8 + clen
    assert gltf is not None and blob is not None, "GLB 缺 JSON 或 BIN 块"
    return gltf, blob


def write_glb(path, gltf, blob):
    while len(blob) % 4:
        blob.append(0)
    js = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    while len(js) % 4:
        js += b" "
    out = bytearray()
    out += struct.pack("<III", 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(blob))
    out += struct.pack("<II", len(js), 0x4E4F534A) + js
    out += struct.pack("<II", len(blob), 0x004E4942) + bytes(blob)
    open(path, "wb").write(out)


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if not args:
        print(__doc__)
        raise SystemExit(1)
    src = args[0]
    dst = args[1] if len(args) > 1 and not args[1].startswith("--") else None
    if dst is None and "--check" not in sys.argv:
        print("要么给出输出文件，要么加 --check")
        raise SystemExit(1)
    base = os.path.basename(src)

    gltf, blob = read_glb(src)
    views, acc = gltf["bufferViews"], gltf["accessors"]

    def vs(a):
        bv = views[a["bufferView"]]
        assert "byteStride" not in bv, "交错布局的 bufferView 不支持原地改写"
        return bv.get("byteOffset", 0) + a.get("byteOffset", 0)

    prim = gltf["meshes"][0]["primitives"][0]
    pa = acc[prim["attributes"]["POSITION"]]
    nverts = pa["count"]
    xs, ys, zs = [], [], []
    pos = struct.unpack_from("<%df" % (nverts * 3), blob, vs(pa))
    xs, ys, zs = pos[0::3], pos[1::3], pos[2::3]

    # 被三角形引用的顶点（裁过索引的模型会留有不渲染的孤儿顶点，不让它们参与轮廓与分组）
    live = [False] * nverts
    edges = set()
    for m in gltf["meshes"]:
        for p in m["primitives"]:
            if "indices" not in p:
                continue
            a = acc[p["indices"]]
            tri = struct.unpack_from("<%d%s" % (a["count"], CT_FMT[a["componentType"]]), blob, vs(a))
            for v in tri:
                live[v] = True
            for t in range(0, len(tri), 3):
                x, y, z = tri[t], tri[t + 1], tri[t + 2]
                edges.add((x, y) if x < y else (y, x))
                edges.add((y, z) if y < z else (z, y))
                edges.add((x, z) if x < z else (z, x))

    skin = gltf["skins"][0]
    joints = skin["joints"]
    nodes = gltf["nodes"]
    names = [nodes[n].get("name", "") for n in joints]
    parent_of = {}
    for ni, n in enumerate(nodes):
        for c in n.get("children", []):
            parent_of[c] = ni
    # 静止位转轴：沿节点层级累加平移（骨骼静止位没有旋转，rig_fish 只写了 translation）。
    # 用 double 的节点平移而不是 float32 的逆绑定矩阵，结果与从头绑骨逐位一致。
    pivots = []
    for n in joints:
        p, cur = [0.0, 0.0, 0.0], n
        while True:
            node = nodes[cur]
            assert "rotation" not in node and "scale" not in node, "骨骼静止位带旋转/缩放，无法按平移累加"
            t = node.get("translation", [0, 0, 0])
            p = [p[0] + t[0], p[1] + t[1], p[2] + t[2]]
            cur = parent_of.get(cur)
            if cur is None:
                break
        pivots.append(tuple(p))
    ibm_a = acc[skin["inverseBindMatrices"]]
    ibm_off = vs(ibm_a)
    spine_x = [pivots[b][0] for b in range(len(joints)) if names[b].startswith("spine_")]
    assert len(spine_x) >= 2, "没找到脊椎骨"

    # TAIL_U 从尾鳍骨转轴反推：px = x_head − (TAIL_U + 1) / 2 · span
    x_head = max(xs)
    span = max(x_head - min(xs), 1e-9)
    tail_u = 0.93
    if "fin_caudal" in names:
        tail_u = round(2 * (x_head - pivots[names.index("fin_caudal")][0]) / span - 1, 2)

    cls = classify(xs, ys, zs, tail_u, live, edges)
    grp, base_top, base_bot = cls["grp"], cls["base_top"], cls["base_bot"]

    def u_of(i):
        return min(max((x_head - xs[i]) / span, 0.0), 1.0)

    # 旧分组：按现有权重里有没有鳍骨来数
    ja, wa = acc[prim["attributes"]["JOINTS_0"]], acc[prim["attributes"]["WEIGHTS_0"]]
    jo, wo = vs(ja), vs(wa)
    old_fin = [False] * nverts
    for i in range(nverts):
        old_fin[i] = blob[jo + i * 4 + 2] != 0 and blob[wo + i * 4 + 2] > 12
    print("== %s  顶点 %d（其中被引用 %d）  TAIL_U≈%.2f" % (base, nverts, sum(live), tail_u))

    fin_idx, fin_ramp, new_pivot, new_parent = {}, {}, {}, {}
    for g in (G_DORSAL, G_ANAL, G_CAUDAL):
        nm = FIN_NAME[g]
        idx = [i for i in range(nverts) if grp[i] == g]
        if nm not in names:
            continue
        bi = names.index(nm)
        if not idx:
            print("   %s：新规则下没有顶点，骨骼保留、不再带权重" % nm)
            continue
        fin_idx[g] = bi
        if g == G_CAUDAL:
            continue          # 尾鳍组没变（仍按 u > TAIL_U 且薄），转轴与父节点不动
        px = sum(xs[i] for i in idx) / len(idx)
        up = min(max((x_head - px) / span, 0), 1)
        new_pivot[bi] = (px, lerp_profile(base_top if g == G_DORSAL else base_bot, up), 0.0)
        new_parent[bi] = names.index("spine_%02d" % min(range(len(spine_x)), key=lambda k: abs(spine_x[k] - px)))

    joints_b, weights_b = skin_weights(nverts, u_of, grp, fin_idx, cls["finw"])

    changed = sum(1 for i in range(nverts) if old_fin[i] != (grp[i] != 0))
    print("   带鳍骨权重的顶点: %d → %d（%d 个顶点换了归属）  背鳍 %d  臀鳍 %d  尾鳍 %d" % (
        sum(old_fin), sum(1 for g in grp if g), changed,
        sum(1 for g in grp if g == G_DORSAL), sum(1 for g in grp if g == G_ANAL), sum(1 for g in grp if g == G_CAUDAL)))
    for bi, p in new_pivot.items():
        old = pivots[bi]
        old_pn = parent_of.get(joints[bi])
        print("   %s 转轴 (%.3f, %.3f) → (%.3f, %.3f)  父 %s → %s" % (
            names[bi], old[0], old[1], p[0], p[1],
            nodes[old_pn].get("name", "?") if old_pn is not None else "-", names[new_parent[bi]]))

    if dst is None:
        return

    # ① 权重原地覆盖 ② 鳍骨转轴：逆绑定矩阵的平移分量
    blob[jo:jo + len(joints_b)] = joints_b
    blob[wo:wo + len(weights_b)] = weights_b
    for bi, p in new_pivot.items():
        struct.pack_into("<3f", blob, ibm_off + (bi * 16 + 12) * 4, -p[0], -p[1], -p[2])
        node = nodes[joints[bi]]
        pp = pivots[new_parent[bi]]
        node["translation"] = [p[0] - pp[0], p[1] - pp[1], p[2] - pp[2]]
        old_pn = parent_of.get(joints[bi])
        if old_pn is not None and old_pn != joints[new_parent[bi]]:
            nodes[old_pn]["children"].remove(joints[bi])
            nodes[joints[new_parent[bi]]].setdefault("children", []).append(joints[bi])
    write_glb(dst, gltf, blob)
    print("   写出 %s  %.2f MB" % (dst, os.path.getsize(dst) / 1048576))


main()
