"""几何微调：在已绑骨的 GLB 上做「体型 / 鳍形」变形，不重绑骨。

所有变形都以脊线为轴、以体长归一化，所以和 paint_fish 的 (u, h) 坐标完全对齐：
  u = 0 吻端 … 1 尾鳍末端
  h = 0 脊线，正 = 背侧

用法：
    import shape_fish as S
    m = S.load('models/molly_rigged.glb')
    m.slim(0.80)              # 体高压到 80%（更修长）
    m.fin_stretch('caudal', 1.6)   # 尾鳍上下张开 1.6 倍
    m.save()

注意：改变 POSITION 后必须重算 NORMAL（按非均匀缩放的逆转置），否则高光会歪；
改完要靠 make_lod.py 重新生成低细节版，否则缸里还是旧模型。
"""
import math
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import paint_fish as P  # noqa: E402


class Shaper(P.Fish):
    def __init__(self, path):
        P.Fish.__init__(self, path)
        self.pos0 = self.pos.copy()

    # ---- 基础变形 ----

    def _apply(self, newpos):
        self.pos = newpos
        self.x, self.y, self.z = newpos[:, 0], newpos[:, 1], newpos[:, 2]
        # 坐标一变，按 u/h 缓存的东西全部作废，必须重算
        self._grp = None
        self._sidem = None
        self._halfw = None
        return self

    def recompute(self):
        """几何改完之后重算 u / spine / h。上色前必须调一次。"""
        self.x_head, self.x_tail = self.x.max(), self.x.min()
        self.span = max(1e-9, self.x_head - self.x_tail)
        self.u = (self.x_head - self.x) / self.span
        self.spine = self._fit_spine()
        self.h = (self.y - self._spine_at(self.u)) / self.span
        return self

    def slim(self, ky, u0=0.0, u1=1.0, soft=0.05, spine_u=None):
        """体高（相对脊线）缩放。ky<1 更修长，>1 更圆胖。
        u0..u1 之外按 soft 渐变回 1，避免头部/尾柄突变。"""
        if spine_u is None:
            spine_u = self._spine_at(self.u)
        k = 1 + (ky - 1) * (P.smoothstep(u0 - soft, u0 + soft, self.u) *
                            (1 - P.smoothstep(u1 - soft, u1 + soft, self.u)))
        ny = spine_u + (self.pos[:, 1] - spine_u) * k
        p = self.pos.copy()
        p[:, 1] = ny
        self._apply(p)
        return self

    def thicken(self, kz):
        """体宽（左右）缩放。"""
        p = self.pos.copy()
        p[:, 2] *= kz
        self._apply(p)
        return self

    def stretch_u(self, kx, u0=0.55, u1=1.0):
        """把 u0..u1 这段沿体轴拉长 kx 倍（尾巴/头部比例调整）。
        只在 u0 之后生效，头部不动，总长会变 —— 归一化交给渲染层（scale=1/len）。"""
        m = P.smoothstep(u0, u1, self.u)
        p = self.pos.copy()
        p[:, 0] = p[:, 0] - (self.x_head - self.pos[:, 0]) * (kx - 1) * 0
        # 沿 -x 方向按比例外推：越靠尾，位移越大
        ext = self.pos[:, 0] - (self.x_head - self.span * u1)
        p[:, 0] = np.where(m > 0.001, p[:, 0] + np.minimum(ext, 0) * (kx - 1) * m, p[:, 0])
        self._apply(p)
        return self

    def fin_stretch(self, which, ky, u0=None, kx=1.0):
        """把某一组鳍沿「生长方向」拉伸。
        which = 'dorsal'（沿 +y）/ 'anal'（沿 -y）/ 'caudal'（沿 +y 与 -y 分别张开）。
        只作用于该组顶点，且以鳍根为原点伸缩，所以鳍膜不会被拉成平板。"""
        grp = self.fin_group()
        gi = {'dorsal': 1, 'anal': 2, 'caudal': 3}[which]
        m = grp == gi
        if not m.any():
            return self
        spine = self._spine_at(self.u)
        p = self.pos.copy()
        if which in ('dorsal', 'anal'):
            base = spine  # 鳍根近似在脊线
            p[m, 1] = base[m] + (self.y[m] - base[m]) * ky
        else:
            # 尾鳍：以上下叶分别张开，中线（h≈0）不动
            dy = self.y[m] - spine[m]
            p[m, 1] = spine[m] + dy * ky
            # 顺带沿体轴延长尾鳍
            if kx != 1.0:
                p[m, 0] = self.x_head - self.span * 1.0 + (p[m, 0] - (self.x_head - self.span)) * kx
        self._apply(p)
        return self

    # ---- 按体轴阈值变形（比按鳍分组稳：AI 模型的鳍分类偶尔会把鳍根算进躯干） ----

    def tail_flare(self, u0=0.84, k=1.35, soft=0.03):
        """尾鳍**等比**放大：以尾柄中心为原点整体缩放 k 倍。

        早先按「x 方向外推 kx、y 方向张开 ky」分轴拉，方向不同的两个分量会把
        扇形搅成两根尖刺（上叶往上跑、下叶往下跑，中间空掉）。等比缩放才保形。
        u0 之外不缩放，尾柄处按 soft 渐变，避免台阶。"""
        # 缩放权重必须「尾柄 0 → 尾鳍尖 1」。早先用 smoothstep(u0-soft,u0+soft,u)，
        # 那是 u>u0 一律等于 1 —— 尾柄被拽动、鳍尖反而不动，扇形被搅成尖刺。
        m = np.clip((self.u - u0) / max(1e-6, 1.0 - u0), 0, 1)
        m = m * m * (3 - 2 * m)
        ax = self.x_head - self.span * u0
        ay = float(self._spine_at(np.array([u0]))[0])
        p = self.pos.copy()
        s = 1 + (k - 1) * m
        p[:, 0] = ax + (p[:, 0] - ax) * s
        p[:, 1] = ay + (p[:, 1] - ay) * s
        self._apply(p)
        return self

    def sword(self, ky=2.2, h_cut=-0.010, u0=0.86, soft=0.02):
        """剑尾：只把尾鳍「下半叶」往下拉长（红箭鱼、剑尾鱼的标志）。
        上半叶不动，否则整条尾巴变成长方形。"""
        m = P.smoothstep(u0 - soft, u0 + soft, self.u) * P.smoothstep(h_cut + soft, h_cut - soft, self.h)
        spine = self._spine_at(self.u)
        p = self.pos.copy()
        p[:, 1] = spine + (p[:, 1] - spine) * (1 + (ky - 1) * m)
        self._apply(p)
        return self

    def fin_trim(self, which, ky, keep_tip=0.0):
        """把鳍「压短」（虎皮鱼的背鳍该是三角形而不是长条）。ky<1 缩短。"""
        grp = self.fin_group()
        gi = {'dorsal': 1, 'anal': 2, 'caudal': 3}[which]
        m = grp == gi
        if not m.any():
            return self
        spine = self._spine_at(self.u)
        p = self.pos.copy()
        dy = self.y[m] - spine[m]
        p[m, 1] = spine[m] + dy * ky
        self._apply(p)
        return self

    def fin_trail(self, which, u_from, k=1.5, h_min=0.02):
        """鳍的后缘拖丝：u>u_from 的该鳍顶点沿 +u 方向外推（刚果灯背鳍）。
        只动鳍尖附近，鳍根不动，所以不会把鳍拉成布片。"""
        grp = self.fin_group()
        gi = {'dorsal': 1, 'anal': 2, 'caudal': 3}[which]
        m = (grp == gi) & (self.u > u_from) & (self.h > h_min)
        if not m.any():
            return self
        p = self.pos.copy()
        w = P.smoothstep(u_from, self.u[m].max(), self.u[m])
        p[m, 0] = p[m, 0] - self.span * 0.16 * (k - 1) * w
        p[m, 1] = p[m, 1] + self.span * 0.05 * (k - 1) * w
        self._apply(p)
        return self

    def fin_reshape(self, which, k, u_center=None):
        """鳍的「展开度」：把鳍顶点按到鳍根的距离做幂次重映射。
        k>1 → 外缘更远（鳍变大）；k<1 → 收拢。比线性拉伸更像换了个鳍型。"""
        grp = self.fin_group()
        gi = {'dorsal': 1, 'anal': 2, 'caudal': 3}[which]
        m = grp == gi
        if not m.any():
            return self
        spine = self._spine_at(self.u)
        p = self.pos.copy()
        dy = self.y[m] - spine[m]
        dmax = np.abs(dy).max() or 1.0
        r = np.abs(dy) / dmax
        p[m, 1] = spine[m] + np.sign(dy) * dmax * (r ** (1.0 / max(k, 1e-6)))
        self._apply(p)
        return self

    def head_taper(self, k, u0=0.0, u1=0.16):
        """头部收窄（吻部更尖）。用户提过「鱼嘴大了一点」。"""
        m = (1 - P.smoothstep(u0, u1, self.u)) ** 1.5
        spine = self._spine_at(self.u)
        p = self.pos.copy()
        p[:, 1] = spine + (self.pos[:, 1] - spine) * (1 - (1 - k) * m)
        p[:, 2] = self.pos[:, 2] * (1 - (1 - k) * m)
        self._apply(p)
        return self

    def arc(self, k, h0=-0.2, h1=0.2):
        """把背/腹轮廓往中线压（更扁）或往外拱（更鼓），只作用于 h0..h1 区间。"""
        m = P.smoothstep(h0, h0 + 0.05, self.h) * (1 - P.smoothstep(h1 - 0.05, h1, self.h))
        spine = self._spine_at(self.u)
        p = self.pos.copy()
        p[:, 1] = spine + (self.pos[:, 1] - spine) * (1 + (k - 1) * m)
        self._apply(p)
        return self

    # ---- 法线重算（非均匀缩放的逆转置 + 按面积加权） ----

    def rescale_normals(self):
        g, prim = self.g, self.prim
        key = prim['attributes'].get('NORMAL')
        if key is None:
            return self
        a = g['accessors'][key]
        bv = g['bufferViews'][a['bufferView']]
        s = bv.get('byteOffset', 0) + a.get('byteOffset', 0)
        n = a['count']
        nrm = np.frombuffer(bytes(self.bin[s:s + n * 12]), dtype='<f4').reshape(n, 3).astype(np.float64)

        # 用「原位置 → 新位置」的局部尺度估计每个顶点的缩放因子，避免全局近似把
        # 只在某一小段做的变形 smear 到整条鱼。
        d = self.pos - self.pos0
        span0 = self.span
        kx = 1 + (np.abs(d[:, 0]).max() / span0 if span0 else 0)
        sy = np.ones(n)
        sz = np.ones(n)
        # 体高比：同 u 分箱内 new/orig 的 y 跨度比
        NB = 24
        bins = np.clip((self.u * NB).astype(int), 0, NB - 1)
        for k in range(NB):
            m = bins == k
            if m.sum() < 8:
                continue
            o = self.pos0[m, 1]
            nn = self.pos[m, 1]
            so = (o.max() - o.min()) or 1
            sn = (nn.max() - nn.min()) or 1
            sy[m] = sn / so
            oz = self.pos0[m, 2]
            nz = self.pos[m, 2]
            sz[m] = ((nz.max() - nz.min()) or 1) / ((oz.max() - oz.min()) or 1)
        sy = np.where(np.abs(sy - 1) < 0.02, 1.0, sy)
        sz = np.where(np.abs(sz - 1) < 0.02, 1.0, sz)
        # 变形不大（<12%）就别动法线。按分箱估的 sy 在「一箱里全是背鳍顶点」时
        # 会严重失真，把法线掰歪 —— 表现就是背鳍边缘一圈发绿的毛刺（虎皮鱼最明显）。
        # 轻微缩放下法线误差本来就很小，硬掰反而更糟。
        sy = np.where(np.abs(sy - 1) < 0.12, 1.0, sy)
        sz = np.where(np.abs(sz - 1) < 0.12, 1.0, sz)
        nrm[:, 0] /= kx
        nrm[:, 1] /= sy
        nrm[:, 2] /= sz
        ln = np.linalg.norm(nrm, axis=1)
        ln[ln < 1e-9] = 1
        nrm /= ln[:, None]
        self.bin[s:s + n * 12] = nrm.astype('<f4').tobytes()
        return self

    def write_positions(self):
        """把变形后的顶点写回 BIN（含 accessor min/max）。**必须在落盘/投影前调用**，
        否则 GLB 里还是旧位置，而贴图和分组是按新位置算的，两者会错位。"""
        a = self.g['accessors'][self.prim['attributes']['POSITION']]
        bv = self.g['bufferViews'][a['bufferView']]
        s = bv.get('byteOffset', 0) + a.get('byteOffset', 0)
        n = a['count']
        self.bin[s:s + n * 12] = self.pos.astype('<f4').tobytes()
        a['min'] = [float(self.pos[:, i].min()) for i in range(3)]
        a['max'] = [float(self.pos[:, i].max()) for i in range(3)]
        return self

    def save(self, path=None, **kw):
        self.rescale_normals()
        self.write_positions()
        return P.Fish.save(self, path, **kw)


def load(path):
    return Shaper(path)


def main():
    print(__doc__)


if __name__ == '__main__':
    main()
