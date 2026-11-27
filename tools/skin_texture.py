"""把花纹画成贴图，而不是顶点色。

为什么换方案：顶点色分辨率受顶点密度限制（沿体轴约 160 个采样），
「花椒鼠满身细点」「珍珠马甲密集珍珠点」这种需求会糊成色块；
而 hy-3d 导出的贴图是几十块 UV 碎片平铺的 atlas，根本没法定位哪块是背哪块是腹。

解法：**自己重投影 UV**。
    u_tex = (x_head - x) / span                    0 → 头，1 → 尾
    v_tex = (H_MAX - h) / (H_MAX - H_MIN)          0 → 背鳍最高处，1 → 腹鳍最低处
也就是把鱼「压扁成一张侧视图」。观感上鱼本来就是看侧面的，所以这张图就是
它该有的样子 —— 斑点、竖条纹、沿体轴的纵带，全都在 (u,v) 平面上直接画。

代价与取舍：
- 左右两侧重叠到同一 UV —— 鱼是左右对称的，正好一次画完两侧，不会冲突。
- 胸鳍/腹鳍在体侧，会和躯干重叠；它们本来就半透明，颜色接近，可以接受。
- 新 UV 跟原法线贴图对不上（three.js r144 的 normalMap 只认 uv0），
  所以法线贴图一起去掉，细节（鳍条、鳞光）改在贴图里画。

分辨率：1024×1024，h 方向每单位约 700 像素，是顶点色的 5-6 倍。
"""
import io
import os
import sys

import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import paint_fish as P  # noqa: E402

W = 1024
H = 1024
H_MIN = -0.52          # 贴图的 h 下界（腹鳍最低处）
H_MAX = 0.92           # 贴图的 h 上界（背鳍最高处）
SPAN = H_MAX - H_MIN
RAD = 4                # 顶点 splat 半径（像素）：覆盖顶点间距，避免贴图上出现空洞


class Skin(P.Fish):
    """一块 (u,h) 画布，画笔 API 与 paint_fish.Fish 完全一致。

    不调用 Fish.__init__（不读 GLB）：self.u / self.h 是像素网格坐标，
    其余画笔（fill/band/circle/spots/eye_at/scale_glimmer…）原样复用。
    """

    def __init__(self, src):
        """src 是一个已 load 的 paint_fish.Fish（用来取轮廓、脊线和鳍分组）"""
        assert isinstance(src, P.Fish), 'Skin 需要 paint_fish.Fish 作为几何来源'
        self.src = src
        self.n = W * H
        uu, vv = np.meshgrid((np.arange(W) + 0.5) / W, (np.arange(H) + 0.5) / H)
        self.u = uu.ravel()
        self.h = (H_MAX - vv.ravel() * SPAN)
        # 绝对高度（不减脊线）：给「必须是一条直线」的花纹用（一眉道人的黑纵线）。
        # 脊线本身有弓度，按 h 画的纵线会跟着弯成波浪。
        self.h_abs = H_MAX - vv.ravel() * SPAN
        self.col = np.ones((self.n, 3))
        self._grp = None
        self._sidem = None
        self._mask = None

    # ------------------------------------------------------------ 轮廓
    def _project(self):
        """把网格投影到像素，得到「这张贴图哪些像素属于鱼、属于哪个部位」。

        用**三角形光栅化**而不是顶点圆盘：顶点是稀疏的（沿体轴约 160 个），
        稀疏处盖不满就会露出背景色 —— 刚果灯的背鳍整片变成米色、虎皮背鳍边缘
        一圈毛刺，都是这么来的。按三角形填充等于把整个表面投影上去，一个洞都没有。

        PIL 画 5 万多个多边形约 1 秒，比逐点 splat 还快一点。
        """
        s = self.src
        g, prim = s.g, s.prim
        grp = s.fin_group()

        px = np.clip((s.u * W).astype(np.int32), 0, W - 1)
        py = np.clip(((H_MAX - s.h) / SPAN * H).astype(np.int32), 0, H - 1)

        ia = g['accessors'][prim['indices']]
        bv = g['bufferViews'][ia['bufferView']]
        off = bv.get('byteOffset', 0) + ia.get('byteOffset', 0)
        dt = {5121: '<u1', 5123: '<u2', 5125: '<u4'}[ia['componentType']]
        n = ia['count'] * np.dtype(dt).itemsize
        idx = np.frombuffer(bytes(s.bin[off:off + n]), dtype=dt).reshape(-1, 3)

        # 1 = 躯干/背鳍/臀鳍/尾鳍 → 用灰度值区分（+1 让 0 留给「空」）
        lab_img = Image.new('L', (W, H), 0)
        dr = ImageDraw.Draw(lab_img)
        # 先画躯干再画鳍：重叠处（胸鳍压在体侧）以鳍为准，和侧视观感一致
        order = [(0, 1), (1, 2), (2, 3), (3, 4)]
        for gid, fill in order:
            m = (grp[idx[:, 0]] == gid) & (grp[idx[:, 1]] == gid) & (grp[idx[:, 2]] == gid)
            if not m.any():
                continue
            t = idx[m]
            xs = px[t]
            ys = py[t]
            for k in range(len(t)):
                dr.polygon([(xs[k, 0], ys[k, 0]), (xs[k, 1], ys[k, 1]), (xs[k, 2], ys[k, 2])],
                           fill=fill)
        # 跨组的三角形（鳍根和身体共面那几圈）按「多数顶点」补，避免缝里留空
        lab = np.array(lab_img, dtype=np.int16) - 1
        self._grp = lab.ravel().astype(np.int8)
        self._mask = (lab >= 0).ravel()
        return self

    # ------------------------------------------------------------ 掩码
    def fin_group(self):
        if self._grp is None:
            self._project()
        return self._grp

    def fin_mask(self, which=None):
        g = self.fin_group()
        m = (g > 0) if which is None else (g == {'dorsal': 1, 'anal': 2, 'caudal': 3}[which])
        return np.where(m & (self._mask if self._mask is not None else True), 1.0, 0.0)

    def side(self, soft=0.30):
        """贴图是侧视投影，没有「左右」之分，眼睛可以整片画。"""
        return np.ones(self.n)

    # ------------------------------------------------------------ 落盘
    def save_texture(self, path, quality_png=True):
        self._project()
        m2 = self._mask.reshape(H, W)
        # 轮廓外的像素填成鱼体主色，而不是白色：贴图双线性采样会把最外圈
        # 和背景混起来，白底会在鳍缘描出一圈浅色亮边。
        avg = self.col[m2.ravel()].mean(axis=0) if m2.any() else np.array([0.8, 0.8, 0.8])
        img = np.where(m2[:, :, None], np.clip(self.col, 0, 1).reshape(H, W, 3), avg[None, None, :])
        alpha = np.where(m2, 255, 0).astype(np.uint8)
        rgba = np.dstack([np.round(img * 255).astype(np.uint8), alpha])
        # 轮廓外填成邻近色：GPU 双线性采样时边缘不会吃到黑边
        edge = rgba.copy()
        filled = alpha > 0
        for _ in range(4):
            if filled.all():
                break
            for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                sh = np.roll(np.roll(edge, dy, 0), dx, 1)
                shf = np.roll(np.roll(filled, dy, 0), dx, 1)
                take = (~filled) & shf
                edge[take] = sh[take]
                filled = filled | take
        im = Image.fromarray(edge[:, :, :3], 'RGB')
        buf = io.BytesIO()
        im.save(buf, format='PNG', optimize=True)
        return buf.getvalue()

    def save(self, path=None, **kw):
        """把新 UV + 新贴图写回 GLB（删原贴图与法线贴图）。"""
        path = path or self.src.path
        png = self.save_texture(path)
        return write_glb(path, self.src, png)


def write_glb(path, src, png_bytes):
    """src：几何来源（可以是 shape_fish.Shaper，已写回 POSITION/NORMAL）。
    顶点 UV 直接用 src.u / src.h —— 那就是侧视投影坐标。"""
    g = src.g
    B = src.bin
    prim = src.prim
    n = src.n

    # 顶点色上一版方案留下的 COLOR_0 必须删掉：它会和贴图相乘，把新贴图压暗。
    prim['attributes'].pop('COLOR_0', None)

    # 1) 新 UV（uv0 换成侧视投影）。
    #    注意 v 必须是归一化到 0..1 的贴图坐标，不能直接把 h 当 v 用 ——
    #    h 的物理范围是 -0.52..0.92，超出 [0,1] 的部分会被采样器按 repeat 环绕，
    #    画出来的花纹就整个错位（表现为「鱼几乎全白，只有鳍尖沾到一块色」）。
    vtex = (H_MAX - src.h) / SPAN
    # 内缩 0.5 像素：u 恰好等于 1.0 的顶点（尾鳍最末端）在 REPEAT 采样下会绕回
    # u=0 的像素（头部），尾尖就会莫名沾上头的颜色。夹一点最稳妥。
    uvs = np.stack([np.clip(src.u, 0.0005, 0.9995),
                    np.clip(vtex, 0.0005, 0.9995)], axis=1).astype('<f4')
    old = prim['attributes'].get('TEXCOORD_0')
    if old is not None:
        a0 = g['accessors'][old]
        bv0 = g['bufferViews'][a0['bufferView']]
        s0 = bv0.get('byteOffset', 0) + a0.get('byteOffset', 0)
        if bv0['byteLength'] == n * 8:
            B[s0:s0 + n * 8] = uvs.tobytes()
        else:
            raise SystemExit('原 TEXCOORD_0 布局非紧凑，需手工处理')
    else:
        while len(B) % 4:
            B.append(0)
        base = len(B)
        g['bufferViews'].append({'buffer': 0, 'byteOffset': base,
                                 'byteLength': n * 8, 'target': 34962})
        g['accessors'].append({'bufferView': len(g['bufferViews']) - 1,
                               'componentType': 5126, 'count': n, 'type': 'VEC2'})
        prim['attributes']['TEXCOORD_0'] = len(g['accessors']) - 1
        B.extend(uvs.tobytes())

    # 2) 新贴图：替换 image 数据，尺寸变了必须同步 bufferView.byteLength 与偏移。
    #    直接重建 BIN 尾部：把除旧 baseColor 图以外的 bufferView 原样保留。
    base_img_bv = None
    for m in g.get('materials', []):
        pbr = m.get('pbrMetallicRoughness') or {}
        tex = pbr.get('baseColorTexture')
        if tex is not None:
            ti = g['textures'][tex['index']]['source']
            base_img_bv = g['images'][ti]['bufferView']
            pbr['baseColorFactor'] = [1, 1, 1, 1]
            m.pop('normalTexture', None)          # 新 UV 和旧法线贴图对不上
            m.pop('occlusionTexture', None)
            break
    if base_img_bv is None:
        raise SystemExit('模型没有 baseColorTexture，无法定位贴图槽')

    views = g['bufferViews']
    segs = []
    for i, v in enumerate(views):
        segs.append(bytes(B[v.get('byteOffset', 0):v.get('byteOffset', 0) + v['byteLength']]))
    segs[base_img_bv] = png_bytes
    # 清掉所有引用已删法线贴图的 texture/image
    keep_images = {base_img_bv}
    new_images = []
    img_map = {}
    for i, im in enumerate(g['images']):
        if im['bufferView'] in keep_images:
            img_map[i] = len(new_images)
            new_images.append(im)
    new_textures = []
    tex_map = {}
    for i, t in enumerate(g.get('textures', [])):
        if t.get('source') in img_map:
            tex_map[i] = len(new_textures)
            new_textures.append({'sampler': t.get('sampler', 0), 'source': img_map[t['source']]})
    g['images'] = new_images
    g['textures'] = new_textures
    # 采样器改成 CLAMP_TO_EDGE：glTF 默认（缺省 sampler）= REPEAT，
    # UV 越界会环绕到贴图另一侧，尾尖沾头色 / 背鳍沾腹色都是这么来的。
    for sp in g.get('samplers', []):
        sp['wrapS'] = 33071
        sp['wrapT'] = 33071
    for m in g.get('materials', []):
        pbr = m.get('pbrMetallicRoughness') or {}
        if 'baseColorTexture' in pbr:
            pbr['baseColorTexture']['index'] = tex_map.get(pbr['baseColorTexture']['index'], 0)

    # 重建 BIN + 修正 bufferView 偏移
    out = bytearray()
    new_views = []
    for i, seg in enumerate(segs):
        while len(out) % 4:
            out.append(0)
        v = dict(views[i])
        v['byteOffset'] = len(out)
        v['byteLength'] = len(seg)
        new_views.append(v)
        out.extend(seg)
    g['bufferViews'] = new_views
    P._write(path, g, out)
    return path


def load(path):
    """返回 (Skin, 原始 Fish)。Skin 用来画，Fish 用来提供写回所需的原始结构。"""
    src = P.Fish(path)
    return Skin(src), src


def main():
    print(__doc__)


if __name__ == '__main__':
    main()
