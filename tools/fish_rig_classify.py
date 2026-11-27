"""鱼体顶点分组与蒙皮权重：rig_fish.py（新绑骨）与 reclass_fins.py（成品重算）共用。

分组规则（2026-11-23 改，起因是珍珠马甲正面看头顶随游动扭曲）：
  顶点按自身离中线的距离 |z| 分三类（不厚的顶点还要在镜像位置 −z 上找得到另一个顶点，
  否则是胸鳍、腹丝这类成对鳍，归躯干）：
  - 厚顶点 core      |z| ≥ 全模型最大半宽 × 0.35（旧口径，没动）。注意这个阈值会被撑开的
                     胸鳍抬高，有的鱼整个躯干都没它宽，所以不能指望它描出身体轮廓。
  - 窄脊 ridge       不厚、|z| > 鳍膜厚度，镜像位置上有顶点，且能沿间距很小的 z 值连回中线——
                     头背 / 腹部 / 吻部窄脊的肩部。
  - 薄膜 sheet       |z| ≤ 鳍膜厚度 —— 鳍膜，也包括窄脊最薄的顶尖、鳍根。
  薄膜顶点是鳍还是躯干，看它离躯干有多远：在它正上 / 正下（体长方向 ±WIN_X）找最近的
  厚顶点或窄脊顶点，中间隔着多厚的薄膜 d（躯干在下方 → 背鳍，在上方 → 臀鳍）。
       d ≤ FIN_MIN_D   窄脊顶尖、鳍根 → 躯干
       d ≥ FIN_FULL_D  鳍
       中间连续过渡
  鳍权重 = 0.88 × 薄膜程度 × 伸展度(d) × d / 这片鳍最大的 d（离鳍根越远越跟着鳍骨动）。
  另外四条：
  - BODY_R 见方范围内最近的躯干在前 / 后方而不是上 / 下方的，是横向伸出去的结构
    （吻尖、唇、须），不是鳍。
  - 候选鳍顶点沿网格边连不到 FIN_MIN_VERTS 个的一片不算鳍（下颌上的一根须、模型里
    细碎的薄片）。
  - 背鳍 / 臀鳍伸到尾鳍起点时，权重在最后 FIN_FADE 一段体长内归零，和尾鳍骨交接不撕。
  - 最后沿网格边平滑 SMOOTH_ITERS 轮（厚顶点固定为 0，尾鳍组不动）。
  旧规则把"薄且高出躯干轮廓"一律当鳍，而轮廓又只剩身体最宽的一圈，结果整个后半身
  上下两侧都挂到了鳍骨上，游动时被拉出大片折叠面。

实测依据（26 个成品模型）：真鳍膜厚度 ≤ 1.34% 体长，头部窄脊最窄 ≥ 1.65% 体长。"""
import bisect
import math

K = 9
U_CUTS = [0.0, 0.13, 0.27, 0.41, 0.55, 0.68, 0.79, 0.89, 1.0]
NB = 32
THICK_R = 0.35      # 厚：|z| ≥ 最大半宽 × 0.35
MEMBRANE = 0.015    # 鳍膜厚度上限（占体长）；超过它就不算薄膜
MIRROR_D = 0.0035   # 镜像容差：另一个顶点离 −z 多近算对上
APEX_D = 0.005      # 贴着中线（|z| 不超过它）的薄片不用找镜像，直接算中线上的结构
CHAIN = 0.010       # 从中线往外，相邻两个 z 的间距不超过它才算连着中线
WIN_X = 0.0156      # 邻域半长（体长方向）；也是「正上 / 正下找躯干」的半宽
BODY_R = 0.06       # 在这个边长的见方范围里找最近的躯干顶点：它在前 / 后方的，薄膜不算鳍
WIN_Y = 0.012       # 邻域半高
FIN_MIN_D = 0.030   # 薄膜离躯干不超过这个距离（占体长）→ 窄脊顶尖、鳍根，算躯干
FIN_FULL_D = 0.045  # 不小于这个距离才算鳍；两者之间连续过渡
FIN_MAX_W = 0.88
FIN_FADE = 0.05     # 背鳍 / 臀鳍在尾鳍起点之前这段体长内权重归零
FIN_MIN_VERTS = 24  # 一片鳍至少要有这么多顶点沿网格边连在一起
SMOOTH_ITERS = 3    # 沿网格边平滑鳍权重的轮数 / 步长
SMOOTH_ALPHA = 0.6

G_BODY, G_DORSAL, G_ANAL, G_CAUDAL = 0, 1, 2, 3


def station(u):
    return min(NB - 1, max(0, int(u * NB)))


def clamp(v, lo, hi):
    return min(max(v, lo), hi)


def lerp_profile(vals, u):
    """每站一个值的轮廓 → 任意体长位置处的值（站点中心之间线性插值）"""
    x = u * NB - 0.5
    k = int(math.floor(x))
    if k < 0:
        return vals[0]
    if k >= NB - 1:
        return vals[NB - 1]
    t = x - k
    return vals[k] * (1.0 - t) + vals[k + 1] * t


def classify(xs, ys, zs, tail_u, live=None, edges=None):
    """按上面的规则给每个顶点分组并算出鳍骨权重。
    live：被三角形引用的顶点掩码（裁过索引的模型会留有不渲染的孤儿顶点，不参与统计）。
    edges：网格边 (a, b) 列表；给了的话最后沿边平滑鳍权重。
    返回 dict：grp（0 躯干 1 背鳍 2 臀鳍 3 尾鳍）、finw（鳍骨权重 0~0.88）、
    base_top / base_bot（厚顶点 + 窄脊的上下缘，每站；只用来放鳍骨转轴）、
    ridge、thick、half_w、span、x_head。"""
    n = len(xs)
    if live is None:
        live = [True] * n
    x_head, x_tail = max(xs), min(xs)
    span = max(x_head - x_tail, 1e-9)
    half_w = max(max(zs), -min(zs))
    thick = half_w * THICK_R
    mem_full = span * MEMBRANE
    mem_half = mem_full / 2
    d_mir, d_apex = span * MIRROR_D, span * APEX_D
    gap = span * CHAIN
    wx, wy = span * WIN_X, span * WIN_Y
    d_min, d_full = span * FIN_MIN_D, span * FIN_FULL_D

    def u_of(i):
        return clamp((x_head - xs[i]) / span, 0.0, 1.0)

    # ---------- 1. 邻域特征：方框（体长方向 ±wx、高度 ±wy）里有没有镜像顶点、是否连着中线 ----------
    order = sorted((i for i in range(n) if live[i]), key=lambda i: xs[i])
    mirror = [False] * n
    chain = [False] * n
    lo = hi = 0
    for a, i in enumerate(order):
        x, y, z = xs[i], ys[i], zs[i]
        while xs[order[lo]] < x - wx:
            lo += 1
        if hi < a:
            hi = a
        while hi + 1 < len(order) and xs[order[hi + 1]] <= x + wx:
            hi += 1
        mi = ch = False
        zw = []
        for b in range(lo, hi + 1):
            j = order[b]
            if abs(ys[j] - y) > wy:
                continue
            zw.append(zs[j])
            if abs(zs[j] + z) <= d_mir:
                mi = True
        if zw:
            # 从中线出发，沿「相邻两个 z 的间距 ≤ gap」的链向两侧延伸；
            # 顶点自己的 z 落在这条带上，才算连着中线（体表可以，鳍上孤立的厚条不行）
            zw.sort()
            k0 = bisect.bisect_left(zw, -gap)
            if k0 < len(zw) and zw[k0] <= gap:
                b0 = k0
                while b0 > 0 and zw[b0 - 1] >= zw[b0] - gap:
                    b0 -= 1
                b1 = k0
                while b1 + 1 < len(zw) and zw[b1 + 1] <= zw[b1] + gap:
                    b1 += 1
                ch = b0 <= bisect.bisect_left(zw, z) <= b1
        mirror[i], chain[i] = mi, ch

    # ---------- 2. 三类顶点 ----------
    core = [abs(z) >= thick for z in zs]
    ridge = [False] * n
    tfac = [0.0] * n          # 薄膜程度：1 = 标准鳍膜，0 = 已经有窄脊那么厚
    for i in range(n):
        own = abs(zs[i])
        if not live[i] or core[i]:
            continue
        if own <= mem_full:
            if mirror[i] or own <= d_apex:
                tfac[i] = 1.0 if own <= mem_half else (mem_full - own) / (mem_full - mem_half)
        else:
            ridge[i] = mirror[i] and chain[i]
    body = [core[i] or ridge[i] for i in range(n)]

    # ---------- 3. 厚顶点 + 窄脊的上下缘（只用来放鳍骨转轴） ----------
    base_top = [None] * NB
    base_bot = [None] * NB
    hw = [0.0] * NB
    for i in range(n):
        if not live[i]:
            continue
        k = station(u_of(i))
        if core[i]:
            base_top[k] = ys[i] if base_top[k] is None else max(base_top[k], ys[i])
            base_bot[k] = ys[i] if base_bot[k] is None else min(base_bot[k], ys[i])
            hw[k] = max(hw[k], abs(zs[i]))
        elif ridge[i]:
            base_top[k] = ys[i] if base_top[k] is None else max(base_top[k], ys[i])
            base_bot[k] = ys[i] if base_bot[k] is None else min(base_bot[k], ys[i])
    for k in range(NB):
        if base_top[k] is None:
            nk = next((j for j in range(k + 1, NB) if base_top[j] is not None), None)
            pk = next((j for j in range(k - 1, -1, -1) if base_top[j] is not None), None)
            if nk is not None:
                base_top[k], base_bot[k], hw[k] = base_top[nk], base_bot[nk], hw[nk]
            elif pk is not None:
                base_top[k], base_bot[k], hw[k] = base_top[pk], base_bot[pk], hw[pk]
            else:
                base_top[k], base_bot[k] = max(ys), min(ys)

    # ---------- 4. 薄膜顶点：离躯干多远 ----------
    # 躯干顶点（厚顶点或窄脊）按 BODY_R 见方分格，方便查「附近有没有躯干」。
    cell = span * BODY_R
    grid = {}
    for i in order:
        if body[i]:
            grid.setdefault((int(xs[i] // cell), int(ys[i] // cell)), []).append(i)

    dist = [0.0] * n
    side = [G_BODY] * n
    for a, i in enumerate(order):
        if tfac[i] <= 0:
            continue
        x, y = xs[i], ys[i]
        # 附近最近的躯干在前 / 后方而不是上 / 下方的，是横向伸出去的结构（吻尖、唇、须），不是鳍
        gx, gy = int(x // cell), int(y // cell)
        best = None
        for cx in (gx - 1, gx, gx + 1):
            for cy in (gy - 1, gy, gy + 1):
                for j in grid.get((cx, cy), ()):
                    dx, dy = xs[j] - x, ys[j] - y
                    if abs(dx) > cell or abs(dy) > cell:
                        continue
                    d2 = dx * dx + dy * dy
                    if best is None or d2 < best[0]:
                        best = (d2, dx, dy)
        if best is not None and abs(best[2]) < abs(best[1]):
            continue
        # 在正上 / 正下（体长方向 ±wx）找最近的躯干顶点，量中间隔着多厚的薄膜
        lo2 = a
        while lo2 > 0 and xs[order[lo2 - 1]] >= x - wx:
            lo2 -= 1
        hi2 = a
        while hi2 + 1 < len(order) and xs[order[hi2 + 1]] <= x + wx:
            hi2 += 1
        below, above = None, None
        for b in range(lo2, hi2 + 1):
            j = order[b]
            if not body[j]:
                continue
            if ys[j] <= y:
                below = ys[j] if below is None else max(below, ys[j])
            else:
                above = ys[j] if above is None else min(above, ys[j])
        if below is None and above is None:
            continue                       # 上下都找不到躯干，不当作鳍
        d_dn = y - below if below is not None else float("inf")
        d_up = above - y if above is not None else float("inf")
        if d_dn <= d_up:
            dist[i], side[i] = d_dn, G_DORSAL
        else:
            dist[i], side[i] = d_up, G_ANAL

    grp = [G_BODY] * n
    finw = [0.0] * n
    for g in (G_DORSAL, G_ANAL):
        cand = [i for i in range(n) if side[i] == g and dist[i] >= d_min]
        if not cand:
            continue
        d_ref = max(dist[i] for i in cand)
        for i in cand:
            grp[i] = g
            reach = clamp((dist[i] - d_min) / (d_full - d_min), 0.0, 1.0)
            finw[i] = FIN_MAX_W * tfac[i] * reach * clamp(dist[i] / max(d_ref, 1e-6), 0.0, 1.0)

    # 下巴上的一根须、模型自带的细碎薄片：几个到十几个顶点凑成的「膜」，离躯干再远也不是鳍。
    # 真正的鳍都有成百上千个顶点、沿网格边连成一整片；连不到这么大一片的，不算鳍。
    if edges:
        cand = set(i for i in range(n) if grp[i] in (G_DORSAL, G_ANAL))
        nbr = {}
        for a, b in edges:
            if a in cand and b in cand and grp[a] == grp[b]:
                nbr.setdefault(a, []).append(b)
                nbr.setdefault(b, []).append(a)
        seen = set()
        for i in cand:
            if i in seen:
                continue
            comp, stack = [], [i]
            seen.add(i)
            while stack:
                v = stack.pop()
                comp.append(v)
                for w in nbr.get(v, ()):
                    if w not in seen:
                        seen.add(w)
                        stack.append(w)
            if len(comp) < FIN_MIN_VERTS:
                for v in comp:
                    grp[v], finw[v] = G_BODY, 0.0
    caudal = []
    for i in range(n):
        u = u_of(i)
        if u > tail_u and abs(zs[i]) <= max(hw[station(u)] * 0.55, thick * 1.15):
            grp[i] = G_CAUDAL                          # 尾鳍判定优先，口径与改规则前一致
            finw[i] = -1.0                             # 占位：尾鳍按体长渐变，下面统一算
            caudal.append(i)
    if caudal:
        lo, hi = min(u_of(i) for i in caudal), max(u_of(i) for i in caudal)
        for i in caudal:
            finw[i] = FIN_MAX_W * clamp((u_of(i) - lo) / max(hi - lo, 1e-6), 0.0, 1.0)
    for i in range(n):
        if grp[i] in (G_DORSAL, G_ANAL):
            # 背鳍 / 臀鳍的后端伸到尾鳍起点时，权重在最后 FIN_FADE 一段里归零：
            # 尾鳍那一侧从 0 起算，两根骨骼在这里交接才不会撕开
            finw[i] *= clamp((tail_u - u_of(i)) / FIN_FADE, 0.0, 1.0)

    # ---------- 5. 沿网格边平滑鳍权重 ----------
    # 分类的边界上难免有毛刺（比如鳍上一段偏厚的根部被判成了躯干）：沿着网格边让相邻顶点的
    # 鳍权重互相靠拢，几轮之后权重在网格上连续过渡。厚顶点（真正的躯干）固定为 0；
    # 尾鳍那组不动（它按体长渐变，口径与改规则前一致）；一个顶点只挂一根鳍骨，
    # 所以只和「同一片鳍」或还没有鳍权重的邻居平均。
    if edges:
        adj = [[] for _ in range(n)]
        for a, b in edges:
            if live[a] and live[b]:
                adj[a].append(b)
                adj[b].append(a)
        movable = [live[i] and not core[i] for i in range(n)]
        for _ in range(SMOOTH_ITERS):
            new_w, new_g = list(finw), list(grp)
            for i in range(n):
                if not movable[i] or grp[i] == G_CAUDAL:
                    continue
                g = grp[i]
                if g == G_BODY:
                    # 还没有鳍权重的顶点：跟着邻居里权重最大的那片鳍
                    for j in adj[i]:
                        if grp[j] in (G_DORSAL, G_ANAL) and finw[j] > finw[i]:
                            g = grp[j]
                    if g == G_BODY:
                        continue
                s, c = 0.0, 0
                for j in adj[i]:
                    if movable[j] and grp[j] in (g, G_BODY):
                        s += finw[j]
                        c += 1
                if c:
                    new_w[i] = clamp(finw[i] + SMOOTH_ALPHA * (s / c - finw[i]), 0.0, FIN_MAX_W)
                    new_g[i] = g
            grp, finw = new_g, new_w
        for i in range(n):
            if grp[i] in (G_DORSAL, G_ANAL) and finw[i] < 0.02:
                grp[i], finw[i] = G_BODY, 0.0

    return {"grp": grp, "finw": finw, "base_top": base_top, "base_bot": base_bot, "hw": hw,
            "ridge": ridge, "thick": thick, "half_w": half_w, "span": span, "x_head": x_head}


def skin_weights(nverts, u_of, grp, fin_idx, finw):
    """相邻两节脊椎 + 一根鳍骨。fin_idx：组号 → 骨骼下标；finw：每个顶点的鳍骨权重（classify 给出）。
    返回 (JOINTS_0, WEIGHTS_0) 两段字节，长度都是 nverts × 4。"""
    joints, weights = bytearray(), bytearray()
    for i in range(nverts):
        u = u_of(i)
        seg = K - 2
        for k in range(K - 1):
            if u <= U_CUTS[k + 1] or k == K - 2:
                seg = k
                break
        t = clamp((u - U_CUTS[seg]) / max(U_CUTS[seg + 1] - U_CUTS[seg], 1e-6), 0.0, 1.0)

        wf, fi = 0.0, 0
        g = grp[i]
        if g:
            fi = fin_idx[g]
            wf = clamp(finw[i], 0.0, FIN_MAX_W)

        a = int(round((1.0 - t) * (1.0 - wf) * 255))
        b2 = int(round(t * (1.0 - wf) * 255))
        c2 = 255 - a - b2
        if c2 < 0:
            a = max(0, a + c2)
            b2 = 255 - a
            c2 = 0
        joints += bytes((seg, seg + 1, fi, 0))
        weights += bytes((a, b2, c2, 0))
    return joints, weights
