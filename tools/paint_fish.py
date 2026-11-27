"""按「鱼的侧视平面坐标」给 GLB 顶点上色，把花纹烘焙成 COLOR_0 顶点色。

为什么不用贴图：hy-3d / Meshy 导出的 GLB，贴图是几十块 UV 碎片平铺的 atlas
（见 models/thumbs/tex_*.png），根本没法定位「哪一块是背、哪一块是腹」，
手工重绘等于闭着眼睛画。顶点色没有 UV 接缝问题，且 27k 顶点的密度
（沿体轴约 160 个采样）足够画条纹、斑点和色带。

坐标约定（rig_fish.py 烘焙后）：x 沿体轴（头 +x）、y 上下、z 左右。
  u = (x_head - x) / span          0 = 吻端，1 = 尾鳍末端
  h = (y - spine(u)) / span        -0.5..0.5，正 = 背侧，负 = 腹侧
u 与 h 都以体长归一化，所以 (u, h) 就是等比例的侧视平面：
圆斑写 circle(u, h, r) 出来就是圆，竖条纹写 stripe(u0, u1) 出来就是竖的。

输出：写入 COLOR_0（VEC4 ushort normalized），并去掉 baseColorTexture
（保留 normalTexture）。材质变成纯顶点色，运行时 glbLookOf 的双色重映射
仍按亮度工作，所以色型变体照旧能染。

用法（被 retouch_fish.py 调用）：
    import paint_fish
    m = paint_fish.load('models/cory_rigged.glb')
    m.fill('#e9e6df')
    m.blob(0.06, 0.10, 0.075, '#23222a')
    m.save('models/cory_rigged.glb')
"""
import io
import json
import math
import struct

import numpy as np


# ---------------------------------------------------------------- GLB 读写

def _parse(path):
    d = open(path, 'rb').read()
    magic, ver, total = struct.unpack('<4sII', d[:12])
    assert magic == b'glTF', '不是 GLB'
    off = 12
    js, binb = None, b''
    while off < len(d):
        clen, ctype = struct.unpack('<II', d[off:off + 8])
        body = d[off + 8:off + 8 + clen]
        if ctype == 0x4E4F534A:
            js = json.loads(body)
        elif ctype == 0x004E4942:
            binb = body
        off += 8 + clen
    return js, bytearray(binb)


def _write(path, gltf, binb):
    while len(binb) % 4:
        binb.append(0)
    gltf['buffers'] = [{'byteLength': len(binb)}]
    js = json.dumps(gltf, separators=(',', ':')).encode('utf-8')
    while len(js) % 4:
        js += b' '
    out = bytearray()
    out += struct.pack('<III', 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(binb))
    out += struct.pack('<II', len(js), 0x4E4F534A) + js
    out += struct.pack('<II', len(binb), 0x004E4942) + bytes(binb)
    open(path, 'wb').write(out)


def srgb2lin(c):
    """sRGB 0..1 → 线性。glTF 的 COLOR_0 是线性值，不转换会整体偏亮发白。"""
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def hexc(s):
    s = s.lstrip('#')
    return np.array([int(s[i:i + 2], 16) / 255.0 for i in (0, 2, 4)])


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0 + 1e-12), 0.0, 1.0)
    return t * t * (3 - 2 * t)


class Fish(object):
    def __init__(self, path):
        self.path = path
        g, B = _parse(path)
        self.g, self.bin = g, B
        prim = self.prim = g['meshes'][0]['primitives'][0]
        self.n = n = g['accessors'][prim['attributes']['POSITION']]['count']

        a = g['accessors'][prim['attributes']['POSITION']]
        bv = g['bufferViews'][a['bufferView']]
        s = bv.get('byteOffset', 0) + a.get('byteOffset', 0)
        pos = np.frombuffer(bytes(B[s:s + n * 12]), dtype='<f4').reshape(n, 3).astype(np.float64)
        self.pos = pos
        self.x, self.y, self.z = pos[:, 0], pos[:, 1], pos[:, 2]

        self.x_head, self.x_tail = self.x.max(), self.x.min()
        self.span = max(1e-9, self.x_head - self.x_tail)
        self.u = (self.x_head - self.x) / self.span          # 0 头 → 1 尾

        # 脊线：按 u 分箱，取「最厚处」（|z| 最大的 5% 顶点）的 y 中位数。
        # 不能直接用 (ymax+ymin)/2 —— 背鳍/臀鳍会把中线拽偏。
        self.spine = self._fit_spine()
        self.h = (self.y - self._spine_at(self.u)) / self.span

        self.col = np.ones((n, 3))

    def _fit_spine(self):
        NB = 40
        bins = np.clip((self.u * NB).astype(int), 0, NB - 1)
        thick = np.abs(self.z)
        out = np.zeros(NB)
        for k in range(NB):
            m = bins == k
            if m.sum() < 12:
                out[k] = np.nan
                continue
            t = thick[m]
            cut = np.quantile(t, 0.95)
            ys = self.y[m][t >= cut]
            out[k] = np.median(ys)
        # 空箱用邻近插值补，再跑两轮 3 点中值滤波。
        # 不做平滑时，背鳍起点 / 臀鳍起点会让「最厚处」突然跳一下，脊线跟着折，
        # 于是「沿体轴的纵带」在鱼身上渲出来是波浪形（一眉道人的黑线最明显）。
        idx = np.arange(NB)
        good = ~np.isnan(out)
        if good.sum() < 2:
            return np.full(NB, (self.y.min() + self.y.max()) / 2)
        v = np.interp(idx, idx[good], out[good])
        for _ in range(6):
            v = np.convolve(np.pad(v, 1, mode='edge'), np.array([0.25, 0.5, 0.25]), 'valid')
        return v

    def _spine_at(self, u):
        NB = len(self.spine)
        x = np.clip(u, 0, 1) * NB - 0.5
        k = np.floor(x).astype(int)
        k = np.clip(k, 0, NB - 2)
        t = np.clip(x - k, 0, 1)
        return self.spine[k] * (1 - t) + self.spine[k + 1] * t

    # ------------------------------------------------------------ 画笔
    # 所有画法都是「就地混合」：mask=1 处覆盖为 color，mask 在 0..1 之间时线性插值。
    # 底层统一走 _mix，保证叠加顺序 = 调用顺序。

    def _mix(self, mask, color, alpha=1.0, only=None):
        """mask 里 mask=1 的顶点换成 color。
        only：额外的区域限制（另一个 0..1 掩码），两者相乘 —— 用来把花纹锁在
        「背部」「腹部」「鳍上」这类局部，避免画完再去「恢复底色」把花纹糊掉。"""
        m = np.clip(mask, 0, 1)
        if only is not None:
            m = m * np.clip(only, 0, 1)
        c = hexc(color) if isinstance(color, str) else np.asarray(color, float)
        k = (m * alpha)[:, None]
        self.col = self.col * (1 - k) + c[None, :] * k
        return self

    # ---- 区域掩码 ----
    def h_range(self, h0, h1, soft=0.012):
        """高度掩码：h0..h1 之内为 1。h 正 = 背侧。"""
        lo, hi = min(h0, h1), max(h0, h1)
        return smoothstep(lo - soft, lo + soft, self.h) * (1 - smoothstep(hi - soft, hi + soft, self.h))

    def u_range(self, u0, u1, soft=0.012):
        lo, hi = min(u0, u1), max(u0, u1)
        return smoothstep(lo - soft, lo + soft, self.u) * (1 - smoothstep(hi - soft, hi + soft, self.u))

    def dorsal(self, soft=0.02):
        """背部（脊线以上）：0→腹 1→背"""
        return smoothstep(-soft, soft, self.h)

    def belly(self, soft=0.02):
        return 1 - smoothstep(-soft, soft, self.h)

    def side(self, soft=0.30):
        """体侧掩码：|z| 接近本段最大半宽处为 1，中线为 0。
        画眼睛、鳃盖、体侧斑这类「只在左右两侧」的细节时必须带上，
        否则会画成贯穿全身的圆筒（正面看是一条黑横带）。
        z 按「同 u 分箱内的最大 |z|」归一化，所以头尾粗细不同也成立。"""
        if getattr(self, '_sidem', None) is None:
            NB = 24
            bins = np.clip((self.u * NB).astype(int), 0, NB - 1)
            halfw = np.ones(self.n)
            az = np.abs(self.z)
            for k in range(NB):
                m = bins == k
                if m.sum() < 8:
                    continue
                halfw[m] = max(1e-6, np.quantile(az[m], 0.98))
            self._halfw = halfw
            self._sidem = np.clip(az / halfw, 0, 1)
        return smoothstep(0.30, 0.85, self._sidem + (1 - soft) * 0)

    def flank(self, soft=0.10):
        """侧腹（脊线附近的一条带），用来画纵线/纵带而不糊到背脊与腹底"""
        return 1 - smoothstep(0.35, 0.55, np.abs(self.h)) if soft else 1.0

    def eye_hint(self):
        """从几何找眼睛位置：头部（u<0.16）里 |z| 最大的那 0.5% 顶点中位数。

        为什么必须自动找：侧视投影在头部会被球面压扁，u 差 0.02 就可能把眼睛
        画到鳃盖上 —— 而鳃盖那片 UV 被压得极窄，一个圆点会被拉成一条竖线。
        鱼的眼睛恰好是头部最向外凸的结构，用 |z| 找比按比例硬编码稳得多。"""
        if getattr(self, '_eyeh', None) is not None:
            return self._eyeh
        s = getattr(self, 'src', self)
        # 只在吻端到鳃盖这一小段里找：胸鳍（u 0.12-0.16）往外凸得比眼球更远，
        # 放到 0.16 会一路找到鳃盖后缘去，灯鱼的眼睛就被画到鳍根上了。
        head = s.u < 0.092
        if head.sum() < 40:
            self._eyeh = (0.050, 0.010)
            return self._eyeh
        z = np.abs(s.z)
        thr = np.quantile(z[head], 0.995)
        m = head & (z >= thr)
        hu = float(np.median(s.u[m]))
        hh = float(np.median(s.h[m]))
        # 几何只用来「往小里修正」：鼠鱼头短，眼球确实在 u=0.04，信它；
        # 灯鱼/卵胎生的胸鳍根比眼球更凸，中位数会飘到 0.09，那种情况截到 0.058。
        self._eyeh = (min(hu, 0.058), hh)
        return self._eyeh

    # ---- 眼睛 ----
    def eye_at(self, cu, ch, r=0.013, iris='#c9b46a', pupil='#0e0e12',
               ring=None, ring_w=0.0035, gloss=True):
        """画一对眼睛（左右各一，只在体侧）。r 为虹膜半径（体长归一化）。
        ring：眼圈颜色（很多鱼有一圈银/金边）。gloss：加一个小高光点，
        否则黑眼珠压在黑斑上完全看不见。"""
        sd = self.side()
        d = np.sqrt((self.u - cu) ** 2 + (self.h - ch) ** 2)
        # 只用「实心虹膜 + 稍小的瞳孔 + 一点高光」三层。
        # 早先还画了一圈眼圈，但眼球是嵌在头壳里的凸球，贴图在那一小块会被球面
        # 拉伸，细环会被拉成奇怪的折线（渲染出来像个白「Z」）。越简单的图案越稳。
        self._mix(1 - smoothstep(r * 0.92, r * 1.06, d), iris, only=sd)
        self._mix(1 - smoothstep(r * 0.60, r * 0.76, d), pupil, only=sd)
        if gloss:
            gd = np.sqrt((self.u - (cu - r * 0.30)) ** 2 + (self.h - (ch + r * 0.32)) ** 2)
            self._mix(1 - smoothstep(r * 0.10, r * 0.20, gd), '#eef4f6', only=sd, alpha=0.8)
        return self

    def shade(self, dark=0.26, light=0.20, mid=0.02, span=0.13):
        """统一的立体明暗：背侧压暗、腹侧提亮，模拟从正上方打下来的光。

        贴图重画之后只剩一层平色，缸里看不出体积（像剪纸）。这一步按 h 做一条
        「背暗 → 体侧中亮 → 腹更亮」的连续渐变，所有品种通用，放在花纹之后。"""
        k = (1.0
             - dark * smoothstep(mid, mid + span, self.h)
             + light * smoothstep(-mid, -mid - span, self.h))
        self.col = np.clip(self.col * k[:, None], 0, 1)
        return self

    def grain(self, amp=0.055, fu=150.0, fh=210.0, seed=3):
        """表面颗粒：叠一层小尺度明暗噪声，模拟鳞片的细碎反光。

        删掉原贴图之后，模型只剩一层平色，在 PBR 光照下像塑料。加一点高频噪声
        就能把「色块感」压下去 —— 鳞片尺度约 1/150 体长，缸里看着刚好是细砂感。"""
        rng = np.random.default_rng(seed)
        u = self.u * fu
        h = self.h * fh
        # 三个不同频率的正弦叠加，比纯随机更像鳞片（有方向性、不结块）
        n = (np.sin(u * 2.1 + np.sin(h * 1.7) * 1.4) * 0.5
             + np.sin(h * 2.7 + np.sin(u * 1.3) * 1.1) * 0.3
             + rng.normal(0, 0.35, self.n))
        n = n / 1.15
        k = (1.0 + n * amp)[:, None]
        self.col = np.clip(self.col * k, 0, 1)
        return self

    def scale_glimmer(self, u0=0.15, u1=0.86, step=0.055, color='#ffffff', alpha=0.22,
                      h0=-0.05, h1=0.07, w=0.0045):
        """鳞片斜光：一排短斜线，让平面色不至于像塑料。
        只作用于躯干，不会挂到鳍上。"""
        b = 1 - self.fin_mask()
        u = np.arange(u0, u1, step)
        for i, uu in enumerate(u):
            self.seg(uu, h0, uu + 0.026, h1, w, color, soft=0.006, alpha=alpha, only=b)
        return self

    def fill(self, color):
        self.col = np.tile(hexc(color) if isinstance(color, str) else np.asarray(color, float),
                           (self.n, 1))
        return self

    def grad_u(self, c0, c1, u0=0.0, u1=1.0, power=1.0):
        """沿体轴从 c0 渐变到 c1（u0..u1 之间过渡，两端保持）"""
        a = hexc(c0) if isinstance(c0, str) else np.asarray(c0, float)
        b = hexc(c1) if isinstance(c1, str) else np.asarray(c1, float)
        t = smoothstep(u0, u1, self.u) ** power
        self.col = a[None, :] * (1 - t)[:, None] + b[None, :] * t[:, None]
        return self

    def band(self, u0, u1, color, soft=0.012, alpha=1.0, h0=None, h1=None, soft_h=0.012, only=None):
        """沿体轴的色带（竖条纹）。给了 h0/h1 就只在那个高度范围内生效。"""
        m = self.u_range(u0, u1, soft)
        if h0 is not None or h1 is not None:
            m = m * self.h_range(-1 if h0 is None else h0, 1 if h1 is None else h1, soft_h)
        return self._mix(m, color, alpha, only)

    def band_h(self, h0, h1, color, soft=0.012, alpha=1.0, u0=None, u1=None, only=None):
        """沿高度方向的带（横贯全身的水平纵带）。h 正=背。"""
        m = self.h_range(h0, h1, soft)
        if u0 is not None or u1 is not None:
            m = m * self.u_range(0 if u0 is None else u0, 1 if u1 is None else u1, soft)
        return self._mix(m, color, alpha, only)

    def circle(self, cu, ch, r, color, soft=0.010, alpha=1.0, only=None):
        """(u,h) 平面上的圆斑。soft 是边缘羽化宽度。"""
        d = np.sqrt((self.u - cu) ** 2 + (self.h - ch) ** 2)
        m = 1 - smoothstep(r - soft, r + soft, d)
        return self._mix(m, color, alpha, only)

    def ellipse(self, cu, ch, ru, rh, color, soft=0.010, alpha=1.0, rot=0.0, only=None):
        du, dh = self.u - cu, self.h - ch
        if rot:
            c, s = math.cos(rot), math.sin(rot)
            du, dh = du * c + dh * s, -du * s + dh * c
        d = np.sqrt((du / max(ru, 1e-6)) ** 2 + (dh / max(rh, 1e-6)) ** 2)
        # 羽化宽度按「平均半径」换算成归一化距离。早先写成 soft/ru，
        # 半径小的点（鼠鱼的细麻点）过渡区占了 70% 半径，点被抹成一团雾，
        # 渲出来是「灰底上撒白点」—— 点本身反而看不见了。
        eps = soft / max(0.5 * (ru + rh), 1e-6)
        m = 1 - smoothstep(1 - eps, 1 + eps, d)
        return self._mix(m, color, alpha, only)

    def seg(self, u0, h0, u1, h1, w, color, soft=0.008, alpha=1.0, only=None):
        """(u,h) 平面上的线段，w 为半宽。用来画斜纹 / 眉线 / 纵线。"""
        du, dh = u1 - u0, h1 - h0
        L2 = max(du * du + dh * dh, 1e-12)
        t = np.clip(((self.u - u0) * du + (self.h - h0) * dh) / L2, 0, 1)
        d = np.sqrt((self.u - (u0 + t * du)) ** 2 + (self.h - (h0 + t * dh)) ** 2)
        m = 1 - smoothstep(w - soft, w + soft, d)
        return self._mix(m, color, alpha, only)

    def spots(self, n, r, color, seed=7, ru=None, rh=None, soft=0.008,
              u0=0.0, u1=1.0, h0=-1.0, h1=1.0, alpha=1.0, jitter=0.5):
        """均匀撒点：泊松感的抖动网格，不会像纯随机那样结块。"""
        rng = np.random.default_rng(seed)
        r = float(r)
        cnt = 0
        cols = max(1, int(math.sqrt(n * (u1 - u0) / max(1e-6, (h1 - h0))) * 1.6))
        rows = max(1, int(n / cols + 0.5))
        for i in range(cols):
            for j in range(rows):
                if cnt >= n:
                    break
                cu = u0 + (i + 0.5 + (rng.random() - 0.5) * jitter) / cols * (u1 - u0)
                ch = h0 + (j + 0.5 + (rng.random() - 0.5) * jitter) / rows * (h1 - h0)
                self.ellipse(cu, ch, ru or r, rh or r, color, soft=soft, alpha=alpha)
                cnt += 1
        return self

    # ------------------------------------------------------------ 结构掩码
    def fin_group(self):
        """复用 rig 分组：0 躯干 / 1 背鳍 / 2 臀鳍 / 3 尾鳍。
        需要 mesh 边来判定鳍膜连通性，这里只在需要时算一次并缓存。"""
        if getattr(self, '_grp', None) is not None:
            return self._grp
        import os
        import sys
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        from fish_rig_classify import classify
        g = self.g
        prim = self.prim
        ia = g['accessors'][prim['indices']]
        bv = g['bufferViews'][ia['bufferView']]
        s = bv.get('byteOffset', 0) + ia.get('byteOffset', 0)
        dt = {5121: '<u1', 5123: '<u2', 5125: '<u4'}[ia['componentType']]
        idx = np.frombuffer(bytes(self.bin[s:s + ia['count'] * np.dtype(dt).itemsize]), dtype=dt)
        edges = set()
        for t in range(0, len(idx), 3):
            a, b, c = int(idx[t]), int(idx[t + 1]), int(idx[t + 2])
            edges.add((a, b) if a < b else (b, a))
            edges.add((b, c) if b < c else (c, b))
            edges.add((a, c) if a < c else (c, a))
        self._cls = classify(self.x, self.y, self.z, 0.93, None, edges)
        self._grp = np.array(self._cls['grp'])
        return self._grp

    def on_fin(self, which=None):
        grp = self.fin_group()
        if which is None:
            return grp > 0
        return grp == {'dorsal': 1, 'anal': 2, 'caudal': 3}[which]

    def fin_mask(self, which=None):
        """0/1 掩码：which 缺省=任意鳍，否则 'dorsal'/'anal'/'caudal'"""
        return np.where(self.on_fin(which), 1.0, 0.0)

    def peak(self, color, u0=0.0, u1=1.0, power=1.4, alpha=1.0):
        """背脊高光（很多鱼背上一道更亮的反光）"""
        top = np.zeros(self.n)
        NB = len(self.spine)
        bins = np.clip((self.u * NB).astype(int), 0, NB - 1)
        for k in range(NB):
            m = bins == k
            if not m.any():
                continue
            top[m] = np.quantile(self.y[m], 0.97)
        d = (top - self.y) / self.span
        m = (1 - smoothstep(0.0, 0.10, d)) * smoothstep(u0, u0 + 0.05, self.u) * (
            1 - smoothstep(u1 - 0.05, u1, self.u))
        return self._mix(m * power, color, alpha)

    # ------------------------------------------------------------ 落盘
    def save(self, path=None, drop_map=True, color_bits=16):
        path = path or self.path
        g = self.g
        n = self.n
        prim = self.prim

        lin = srgb2lin(np.clip(self.col, 0, 1))
        if color_bits == 16:
            ct, dt, norm = 5123, '<u2', True
            q = np.round(lin * 65535).astype(np.uint16)
            alpha = np.full((n, 1), 65535, dtype=np.uint16)
        else:
            ct, dt, norm = 5121, '<u1', True
            q = np.round(lin * 255).astype(np.uint8)
            alpha = np.full((n, 1), 255, dtype=np.uint8)
        payload = np.concatenate([q, alpha], axis=1).astype(dt).tobytes()

        # 已经有 COLOR_0（重复跑 / 源文件被上一轮改过）时复用原 accessor：
        # 直接覆盖数据，不再追加第二份 —— 否则 BIN 越滚越大，还留一个永不生效的旧色。
        old = prim['attributes'].get('COLOR_0')
        reused = False
        if old is not None:
            a0 = g['accessors'][old]
            if (a0.get('count') == n and a0.get('componentType') == ct
                    and a0.get('type') == 'VEC4'):
                bv0 = g['bufferViews'][a0['bufferView']]
                s0 = bv0.get('byteOffset', 0) + a0.get('byteOffset', 0)
                if len(payload) == bv0['byteLength']:
                    self.bin[s0:s0 + len(payload)] = payload
                    a0['normalized'] = norm
                    reused = True
        if not reused:
            # 追加 bufferView + accessor（和 rig_fish 的 add_acc 同一套做法）
            while len(self.bin) % 4:
                self.bin.append(0)
            base = len(self.bin)
            g['bufferViews'].append({'buffer': 0, 'byteOffset': base, 'byteLength': len(payload),
                                     'target': 34962})
            g['accessors'].append({'bufferView': len(g['bufferViews']) - 1,
                                   'componentType': ct, 'count': n, 'type': 'VEC4',
                                   'normalized': norm})
            prim['attributes']['COLOR_0'] = len(g['accessors']) - 1
            self.bin.extend(payload)

        if drop_map:
            for m in g.get('materials', []):
                pbr = m.get('pbrMetallicRoughness')
                if not pbr:
                    continue
                pbr.pop('baseColorTexture', None)
                pbr['baseColorFactor'] = [1, 1, 1, 1]
        _write(path, g, self.bin)
        return path


def load(path):
    return Fish(path)


# ---------------------------------------------------------------- 常用色
WHITE = '#efece4'
BLACK = '#22222a'
SILVER = '#d8dde0'
