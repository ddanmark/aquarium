"""为「共用基础品种 GLB」的色型 / 培育品种派生染色缩略图。

背景：species.js 里大量变体（孔雀鱼·蓝草尾、斑马鱼·金色、斗鱼·大理石……）共用同一个
GLB，3D 里靠 render.js:glbLookOf() 的双色重映射区分，但商店/图鉴列表用的是
make_thumbs.py 预渲染的静态 PNG，不会走 shader —— 结果所有变体的缩略图一模一样。
这里离线复刻同一套公式（含 soft / 强重映射两种权重），生成
    models/thumbs/<glb>__<specId>.png
前端按 '<glb>__<id>.png' 找不到时回落到基础图，所以多生成不会出问题。

权重必须和 render.js:applyGlbLook 对齐：
    variantOf 变体（图鉴合并的色型/鳍型） → 0.88 强重映射
    breedGroup 独立出售的培育品种          → 0.45 soft（保留鳞片纹理）

用法: python tools/mk_variant_thumbs.py [--force]
"""
import json
import os
import subprocess
import sys

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'models', 'thumbs')
BG = (13, 60, 76)          # QR_BG，与 make_thumbs.py 同一套深青底色
FORCE = '--force' in sys.argv

# 从 species.js 导出「共用 GLB 且配色与基础种不同」的品种清单
DUMP = r"""
global.window = {};
require('./js/species.js');
const D = window.AW_DATA, out = [];
for (const s of D.creatures) {
  if (!s.model || !s.model.file) continue;
  const baseId = s.variantOf || s.breedGroup;
  if (!baseId) continue;
  const b = D.get(baseId);
  if (!b || !b.model || b.model.file !== s.model.file) continue;   // 有独立 GLB：贴图自带颜色
  const L = s.look || {}, B = b.look || {};
  const same = L.c1 === B.c1 && (L.c2 || '') === (B.c2 || '') &&
               (L.c3 || '') === (B.c3 || '') && (L.fin || '') === (B.fin || '');
  if (same) continue;                                             // 只有 finMul 差异，静态图无从体现
  out.push({ id: s.id, file: s.model.file, c1: L.c1, c2: L.c2 || L.c1,
             weight: s.variantOf ? 0.88 : 0.45 });
}
console.log(JSON.stringify(out));
"""


def rgb(h):
    h = h.lstrip('#')
    return [int(h[i:i + 2], 16) / 255.0 for i in (0, 2, 4)]


def smoothstep(a, b, x):
    t = max(0.0, min(1.0, (x - a) / (b - a)))
    return t * t * (3.0 - 2.0 * t)


def tint(src_png, dst_png, c1, c2, weight):
    ca, cb = rgb(c1), rgb(c2)
    im = Image.open(src_png).convert('RGB')
    px = im.load()
    for y in range(im.height):
        for x in range(im.width):
            r, g, bl = px[x, y]
            dist = abs(r - BG[0]) + abs(g - BG[1]) + abs(bl - BG[2])
            if dist < 12:                       # 纯背景不动
                continue
            lum = (0.299 * r + 0.587 * g + 0.114 * bl) / 255.0
            mask = smoothstep(0.10, 0.60, lum)
            scale = 0.70 + 0.55 * lum
            fg = smoothstep(12, 60, float(dist))    # 抗锯齿边缘渐变，避免硬边
            w = weight * fg
            out = []
            for i, orig in enumerate((r, g, bl)):
                target = (cb[i] + (ca[i] - cb[i]) * mask) * scale * 255.0
                out.append(int(max(0, min(255, orig + (target - orig) * w))))
            px[x, y] = tuple(out)
    im.save(dst_png)


def main():
    r = subprocess.run(['node', '-e', DUMP], cwd=ROOT, capture_output=True, text=True)
    if r.returncode != 0:
        print('node dump failed:', (r.stderr or r.stdout).strip()[:400])
        return 1
    items = json.loads(r.stdout.strip())
    made = skipped = missing = 0
    for it in items:
        src = os.path.join(OUT, it['file'] + '.png')
        dst = os.path.join(OUT, it['file'] + '__' + it['id'] + '.png')
        if not os.path.exists(src):
            print('MISS base', it['file'], '->', it['id'])
            missing += 1
            continue
        if os.path.exists(dst) and not FORCE:
            skipped += 1
            continue
        tint(src, dst, it['c1'], it['c2'], it['weight'])
        made += 1
        print('OK  %-34s %5.1f KB  w=%.2f' % (os.path.basename(dst), os.path.getsize(dst) / 1024, it['weight']))
    print('\n派生缩略图：生成 %d，跳过 %d，基础图缺失 %d（共 %d 个变体）'
          % (made, skipped, missing, len(items)))
    return 0 if missing == 0 else 2


if __name__ == '__main__':
    sys.exit(main())
