"""把 7x4 的 3D 图标总表切成 28 个独立透明 PNG（主页图标用）。

源图：assets/icons/_src/*.png（ImageGen 生成，1536x1024，浅灰白底、右下角带 AI 水印）
产物：assets/icons/<key>.png（112x112 RGBA）

为什么不用「均分格子直接裁」：生成图里物件不是严格居中的，鱼尾、奖杯把手、
铅笔这些会压到等分的格线上，硬裁会切掉一截、还会把邻居的碎片带进图标。
所以走连通域：整张图去背 → run-length 连通域 → 按包围盒就近合并（同一图标的
多件：笔+本子、药丸+十字、三个气泡）→ 用质心判定它属于第几行第几列 → 对号入座。

用法：python tools/slice_icon_sheet.py [源图] [输出目录]
"""
import os
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = sys.argv[1] if len(sys.argv) > 1 else None
OUT = sys.argv[2] if len(sys.argv) > 2 else os.path.join(ROOT, 'assets', 'icons')
COLS, ROWS = 7, 4
SIZE = 112
MERGE_GAP = 18          # 包围盒间距小于此值的连通域视为同一个图标
WIPE = (1395, 945, 1536, 1024)   # 「AI 生成 / WORKBUDDY」水印

# 行优先，与生成提示词里的顺序一一对应（总表固定 28 格，多出来的是备用件）
KEYS = [
    'overview', 'shop', 'residents', 'log', 'ach', 'setup', 'display',
    'coin', 'calendar', 'fish', 'thermometer', 'water', 'oxygen', 'ammonia',
    'load', 'toolbox', 'clock', 'ruler', 'bulb', 'heart', 'food',
    'money', 'book', 'cure', 'refresh', 'scissors', 'shield', 'hook',
]
# 不落盘的格子：位置必须留在 KEYS 里（总表是行优先对位的），只是不写出 png，
# 免得门禁报「多余图（未引用）」。
#   hook    —— 第 28 格「捞网」，备用件
#   ammonia —— 概览已下线氨氮卡（2026-11-26），图标不再被引用
#   bulb    —— 概览已下线鱼缸亮度卡（同日，「显示」页还有滑杆但不带图标）
SKIP = {'hook', 'ammonia', 'bulb'}


def find_src():
    if SRC:
        return SRC
    d = os.path.join(ROOT, 'assets', 'icons', '_src')
    cands = [f for f in os.listdir(d) if f.lower().endswith('.png')]
    if not cands:
        raise SystemExit('没有找到源图：' + d)
    cands.sort(key=lambda f: os.path.getmtime(os.path.join(d, f)), reverse=True)
    return os.path.join(d, cands[0])


class Runs:
    """run-length 连通域：比逐像素 BFS 快两个数量级。"""

    def __init__(self):
        self.parent = []

    def find(self, i):
        while self.parent[i] != i:
            self.parent[i] = self.parent[self.parent[i]]
            i = self.parent[i]
        return i

    def union(self, a, b):
        a, b = self.find(a), self.find(b)
        if a != b:
            self.parent[max(a, b)] = min(a, b)

    def add(self):
        self.parent.append(len(self.parent))
        return len(self.parent) - 1


def label_mask(mask):
    """返回每个前景像素的连通域编号（-1 = 背景）。"""
    runs = Runs()
    h, w = mask.shape
    prev = []                       # [(x0, x1, id)]
    out = np.full((h, w), -1, dtype=np.int32)
    for y in range(h):
        row = mask[y]
        if not row.any():
            prev = []
            continue
        idx = np.flatnonzero(np.diff(np.r_[False, row, False]))
        starts, ends = idx[0::2], idx[1::2]
        cur = []
        j = 0
        for x0, x1 in zip(starts, ends):
            rid = runs.add()
            while j < len(prev) and prev[j][1] < x0:
                j += 1
            k = j
            while k < len(prev) and prev[k][0] <= x1:
                runs.union(rid, prev[k][2])
                k += 1
            out[y, x0:x1] = rid
            cur.append((x0, x1, rid))
        prev = cur
    # 把 run 编号压成连续 id（用查找表整体映射，别逐像素做）
    remap = np.full(len(runs.parent), -1, dtype=np.int32)
    roots = {}
    for i in range(len(runs.parent)):
        root = runs.find(i)
        if root not in roots:
            roots[root] = len(roots)
        remap[i] = roots[root]
    out = np.where(out >= 0, remap[np.maximum(out, 0)], -1)
    return out


def boxes_of(labels, n):
    out = []
    for i in range(n):
        ys, xs = np.nonzero(labels == i)
        if len(xs) == 0:
            continue
        out.append([xs.min(), ys.min(), xs.max(), ys.max()])
    return out


def merge_boxes(boxes, gap):
    n = len(boxes)
    parent = list(range(n))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for i in range(n):
        for j in range(i + 1, n):
            a, b = boxes[i], boxes[j]
            dx = max(0, max(a[0] - b[2], b[0] - a[2]))
            dy = max(0, max(a[1] - b[3], b[1] - a[3]))
            if max(dx, dy) <= gap:
                pi, pj = find(i), find(j)
                if pi != pj:
                    parent[max(pi, pj)] = min(pi, pj)
    groups = {}
    for i in range(n):
        groups.setdefault(find(i), []).append(i)
    out = []
    for idxs in groups.values():
        xs0 = min(boxes[i][0] for i in idxs); ys0 = min(boxes[i][1] for i in idxs)
        xs1 = max(boxes[i][2] for i in idxs); ys1 = max(boxes[i][3] for i in idxs)
        out.append([xs0, ys0, xs1, ys1, idxs])
    return out


def flood_bg(mask):
    """mask: True=前景。从四边把 False 里跟边界连通的部分标成背景（补洞用）。

    不用 ImageDraw.floodfill：当前 Pillow 版本上它对 'L' 图不生效（返回原图）。
    """
    h, w = mask.shape
    bg = ~mask
    seen = np.zeros_like(bg, dtype=bool)
    stack = []
    for x in range(w):
        for y in (0, h - 1):
            if bg[y, x] and not seen[y, x]:
                stack.append((y, x))
    for y in range(h):
        for x in (0, w - 1):
            if bg[y, x] and not seen[y, x]:
                stack.append((y, x))
    while stack:
        y, x = stack.pop()
        if seen[y, x]:
            continue
        seen[y, x] = True
        if y > 0 and bg[y - 1, x] and not seen[y - 1, x]:
            stack.append((y - 1, x))
        if y + 1 < h and bg[y + 1, x] and not seen[y + 1, x]:
            stack.append((y + 1, x))
        if x > 0 and bg[y, x - 1] and not seen[y, x - 1]:
            stack.append((y, x - 1))
        if x + 1 < w and bg[y, x + 1] and not seen[y, x + 1]:
            stack.append((y, x + 1))
    return seen          # True = 连通到边框的背景（影子里外都算）


def main():
    src = find_src()
    img = Image.open(src).convert('RGB')
    W, H = img.size
    px = np.asarray(img).astype(np.float32)

    edge = np.concatenate([px[0:3].reshape(-1, 3), px[-3:].reshape(-1, 3),
                           px[:, 0:3].reshape(-1, 3), px[:, -3:].reshape(-1, 3)])
    bg = np.median(edge, axis=0)
    px[WIPE[1]:WIPE[3], WIPE[0]:WIPE[2]] = bg            # 抹水印

    dist = np.sqrt(((px - bg) ** 2).sum(axis=2))
    mask = dist > 24
    labels = label_mask(mask)
    n = int(labels.max()) + 1
    boxes = boxes_of(labels, n)
    groups = merge_boxes(boxes, MERGE_GAP)
    groups.sort(key=lambda g: (g[1] // (H // ROWS // 2), g[0]))
    print('源图 %s  %dx%d  连通域 %d → 图标 %d' % (os.path.basename(src), W, H, n, len(groups)))
    if len(groups) != len(KEYS):
        raise SystemExit('图标数量不对：期望 %d，实际 %d（调 MERGE_GAP 再试）' % (len(KEYS), len(groups)))

    # 质心落到 7x4 网格的哪一格，就取哪个 key
    assigned = {}
    for g in groups:
        cx, cy = (g[0] + g[2]) / 2, (g[1] + g[3]) / 2
        c = min(COLS - 1, max(0, int(cx / (W / COLS))))
        r = min(ROWS - 1, max(0, int(cy / (H / ROWS))))
        if (r, c) in assigned:
            raise SystemExit('两个图标落进同一格：行%d 列%d' % (r + 1, c + 1))
        assigned[(r, c)] = g

    os.makedirs(OUT, exist_ok=True)
    for i, key in enumerate(KEYS):
        if key in SKIP:
            continue
        r, c = divmod(i, COLS)
        g = assigned.get((r, c))
        if not g:
            raise SystemExit('第 %d 行第 %d 列没有图标（%s）' % (r + 1, c + 1, key))
        x0, y0, x1, y1 = g[0], g[1], g[2], g[3]
        pad = 3
        x0, y0 = max(0, x0 - pad), max(0, y0 - pad)
        x1, y1 = min(W, x1 + pad + 1), min(H, y1 + pad + 1)

        sub = px[y0:y1, x0:x1]
        submask = mask[y0:y1, x0:x1].copy()
        subdist = dist[y0:y1, x0:x1]

        # 剪影 = 前景 mask 补齐内部空洞（白高光、亮金属面都在物件里，不能被当背景）
        # 补洞 = 从矩形四边灌背景，灌不进去的封闭区域就是物件内部
        outside = flood_bg(submask)
        filled = ~outside
        inner = np.asarray(Image.fromarray((filled * 255).astype(np.uint8), 'L')
                           .filter(ImageFilter.MinFilter(3))) >= 128   # 内缩 1px

        # alpha：剪影外全透明（不保留投影，深色侧栏上会发脏），内缩 1px 以内全不透明，
        # 中间 1px 环带按「与背景色的距离」做抗锯齿
        alpha = np.clip((subdist - 6.0) / 20.0, 0.0, 1.0)
        alpha[inner] = 1.0
        alpha[~filled] = 0.0

        # 反预乘：把边缘像素里混进去的背景色减掉，深色底上不起白边
        a = np.clip(alpha, 0.35, 1.0)[..., None]
        rgb = np.clip(bg + (sub - bg) / a, 0, 255)
        rgb = np.where((alpha > 0.02)[..., None], rgb, bg)
        rgba = np.dstack([rgb, alpha * 255.0]).astype(np.uint8)

        im = Image.fromarray(rgba, 'RGBA')
        bb = im.getbbox()
        im = im.crop(bb)

        side = int(max(im.size) * 1.1)
        canvas = Image.new('RGBA', (side, side), (0, 0, 0, 0))
        canvas.paste(im, ((side - im.width) // 2, (side - im.height) // 2), im)
        canvas.resize((SIZE, SIZE), Image.LANCZOS).save(os.path.join(OUT, key + '.png'))
        print('  %-12s %-22s %4d B' % (key, '行%d 列%d' % (r + 1, c + 1),
                                       os.path.getsize(os.path.join(OUT, key + '.png'))))


if __name__ == '__main__':
    main()
