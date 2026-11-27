"""在 Blender 里给 GLB 的网格减面，把结果存成 .npz，交给 tools/make_lod.py 写回 GLB。
由 make_lod.py 调用：
  blender -b --python tools/blender/decimate_glb.py -- <in.glb> <out.npz> <ratio>

只处理网格本体。做法：先挂 Weld 修改器按位置合并重合顶点（AI 模型的顶点在贴图接缝 / 法线断开处是
重复的，不合并的话网格是上千个互不相连的小片，没法减面），再挂 Decimate（二次误差边折叠）。
骨骼、动画、材质、贴图不碰，留在原 GLB 里。

两个坑：
① 并不是位置重合的顶点都该合并。鳍根贴着鱼背这种地方是两层各自独立的皮，顶点位置完全一样、
   蒙皮权重不同（鳍那层跟鳍骨、背脊那层跟脊椎，摆动时沿鳍根线互相错动）。并成一个顶点后权重被平均，
   背脊会被鳍骨带着走。所以先把权重不同的几层皮挪开一点点（见 separate_sheets），再合并。
② 模型自带的自定义法线在 Blender 里是相对「自动法线空间」存的，拓扑一变就失效（实测减面后
   平均偏 10°、最大偏 160°，明暗会花）。所以导入后先把原始法线原样复制成一个普通的面角属性 nrm0 ——
   这类属性会跟着减面被正常插值（贴图坐标就是这么保住的），导出时取它当法线。
   nrm0 是逐面角的，同一个顶点在各面上的值略有出入，由 make_lod.py 按顶点归并。"""
import sys
import time

import bpy
import numpy as np

argv = sys.argv[sys.argv.index('--') + 1:]
src, dst, ratio = argv[0], argv[1], float(argv[2])

t0 = time.time()
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src)
# 导入骨架模型时 Blender 还会建一个给骨骼当显示形状的小球，取面数最多的那个网格才是模型本体
ob = max((o for o in bpy.data.objects if o.type == 'MESH'), key=lambda o: len(o.data.polygons))
me = ob.data
n_in = sum(len(p.vertices) - 2 for p in me.polygons)
assert all(len(p.vertices) == 3 for p in me.polygons), '输入不是纯三角面'
assert len(me.materials) <= 1, '多材质模型没处理过，先别用'
# 导入进来的骨架修改器先摘掉：要减的是绑定姿势的网格，不是摆到某一帧的姿势
for m in list(ob.modifiers):
    ob.modifiers.remove(m)
# 原始法线（此刻与文件里的逐角一致）复制成普通面角属性
n0 = np.empty(len(me.loops) * 3, np.float32)
me.corner_normals.foreach_get('vector', n0)
attr = me.attributes.new('nrm0', 'FLOAT_VECTOR', 'CORNER')
attr.data.foreach_set('vector', n0)

span = max(ob.dimensions)
names = [g.name for g in ob.vertex_groups]


def vertex_weights(mesh):
    w = np.zeros((len(mesh.vertices), len(names)), np.float32)
    for i, v in enumerate(mesh.vertices):
        for g in v.groups:
            w[i, g.group] = g.weight
    return w


def separate_sheets(mesh):
    """把同一位置上权重不同的几层皮分开：第二层起沿 Z 各挪开一点（每层 4e-5 体长 —— 比下面的合并阈值大，
       肉眼和减面都看不出来），Weld 就只会并掉真正重复的顶点（贴图接缝造成的，权重一样）。"""
    if not names:
        return 0
    nv = len(mesh.vertices)
    co = np.empty(nv * 3, np.float32)
    mesh.vertices.foreach_get('co', co)
    co = co.reshape(-1, 3)
    w = vertex_weights(mesh)
    cell = {}
    for i in range(nv):
        cell.setdefault(tuple(np.round(co[i] / span, 4)), []).append(i)
    moved = 0
    for ids in cell.values():
        layers = []                                   # 这一格里的几层皮：[(代表顶点, 权重, 挪了几档)]
        for i in ids:
            same = [lay for lay in layers if np.linalg.norm(co[i] - co[lay[0]]) < span * 1e-5]
            hit = next((lay for lay in same if np.abs(w[i] - lay[1]).sum() <= 0.03), None)
            if hit is not None:
                # 属于已有的某一层（只是贴图接缝拆开的重复顶点）：这一层挪过的话它也得跟着挪，
                # 不然会留在原位、跟另一层并成一个顶点
                if hit[2]:
                    mesh.vertices[i].co.z += hit[2] * 4e-5 * span
                    moved += 1
                continue
            layers.append((i, w[i], len(same)))
            if same:                                  # 位置上叠着别的皮、但权重不同：挪开，别被合并
                mesh.vertices[i].co.z += len(same) * 4e-5 * span
                moved += 1
    return moved


n_moved = separate_sheets(me)
me.update()


def evaluated_mesh():
    """取 ob 在当前修改器栈下的求值结果，做成独立网格（属性、顶点组、贴图坐标都带上）"""
    dg = bpy.context.evaluated_depsgraph_get()
    return bpy.data.meshes.new_from_object(ob.evaluated_get(dg), preserve_all_data_layers=True, depsgraph=dg)


weld = ob.modifiers.new('Weld', 'WELD')
weld.mode = 'ALL'
weld.merge_threshold = span * 2e-5
source = None
if names:
    # 留一份只经过 Weld 的原版，减面后拿它给蒙皮权重重新采样
    source = ob.copy()
    source.data = evaluated_mesh()
    source.modifiers.clear()
    bpy.context.scene.collection.objects.link(source)
mod = ob.modifiers.new('Dec', 'DECIMATE')
mod.decimate_type = 'COLLAPSE'
mod.ratio = ratio
mod.use_collapse_triangulate = True
decimated = evaluated_mesh()
assert all(len(p.vertices) == 3 for p in decimated.polygons), '减面结果不是纯三角面'
old = ob.data
ob.data = decimated
ob.modifiers.clear()
if old.users == 0:
    bpy.data.meshes.remove(old)
if source:
    # 蒙皮权重不沿用「沿合并路径插值」出来的，而是按每个顶点的最终位置回到原版表面上重新采样
    # （最近的面，按重心坐标插值）。鳍根一带权重变化很快，插值来的权重在个别顶点上能偏出
    # 体长的 3%（200 像素的鱼上就是六七个像素的跳动）；重采样之后只剩网格变粗本身带来的误差。
    xfer = ob.modifiers.new('Xfer', 'DATA_TRANSFER')
    xfer.object = source
    xfer.use_vert_data = True
    xfer.data_types_verts = {'VGROUP_WEIGHTS'}
    xfer.vert_mapping = 'POLYINTERP_NEAREST'
    xfer.layers_vgroup_select_src = 'ALL'
    xfer.layers_vgroup_select_dst = 'NAME'
    xfer.mix_mode = 'REPLACE'
em = evaluated_mesh()

nv, nl = len(em.vertices), len(em.loops)
co = np.empty(nv * 3, np.float32)
em.vertices.foreach_get('co', co)
loop_v = np.empty(nl, np.int32)
em.loops.foreach_get('vertex_index', loop_v)
nrm = np.empty(nl * 3, np.float32)
em.attributes['nrm0'].data.foreach_get('vector', nrm)
if em.uv_layers.active is not None:
    uv = np.empty(nl * 2, np.float32)
    em.uv_layers.active.data.foreach_get('uv', uv)
else:
    uv = np.zeros(0, np.float32)

jidx = np.zeros((nv, 4), np.int16)
jw = np.zeros((nv, 4), np.float32)
for i, v in enumerate(em.vertices):
    gs = sorted(v.groups, key=lambda g: -g.weight)[:4]
    s = sum(g.weight for g in gs)
    for k, g in enumerate(gs):
        jidx[i, k] = g.group
        jw[i, k] = g.weight / s if s > 0 else 0.0
if names:
    assert all(r.sum() > 0 for r in jw), '有顶点没挂到任何骨骼上'
for m in (em, decimated):
    if m.users == 0:
        bpy.data.meshes.remove(m)

np.savez(dst, co=co.reshape(-1, 3), loop_v=loop_v, nrm=nrm.reshape(-1, 3), uv=uv.reshape(-1, 2) if uv.size else uv,
         jidx=jidx, jw=jw, gnames=np.array('|'.join(names)), has_uv=np.array(uv.size > 0))
n_out = nl // 3
print('RESULT tris %d -> %d (%.3f) verts %d groups %d sheets %d in %.1fs' % (
    n_in, n_out, n_out / max(1, n_in), nv, len(names), n_moved, time.time() - t0))
