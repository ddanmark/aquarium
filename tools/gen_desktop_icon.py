# 生成桌面壳图标 src-tauri/icons/icon.ico
# 母图：assets/icon-1024.png（tools/gen_desktop_icon_simple.py 程序化绘制的简笔小鱼）
# 用法: python tools/gen_desktop_icon.py
import os

from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MASTER = os.path.join(ROOT, 'assets', 'icon-1024.png')
OUT = os.path.join(ROOT, 'src-tauri', 'icons', 'icon.ico')
SIZES = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]
RADIUS = 196          # 母图是 1024 圆角方块，半径约 19%
CROP = 1.0            # 母图满幅无留白，不再四周裁切


def rounded(img, k=1.0):
    """按母图圆角做透明遮罩：小尺寸下 Windows 才不会露出一圈白底。"""
    w, h = img.size
    mask = Image.new('L', (w, h), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, w - 1, h - 1],
                                           radius=max(1, int(RADIUS * k)), fill=255)
    out = img.copy()
    out.putalpha(mask)
    return out


def main():
    im = Image.open(MASTER).convert('RGBA')
    side = int(im.size[0] * CROP)
    off = (im.size[0] - side) // 2
    im = im.crop((off, off, off + side, off + side)).resize((1024, 1024), Image.LANCZOS)
    im = rounded(im, CROP)
    # 256 作为 ICO 基准帧：托盘/任务栏实际用到 16~48，先压一档再锐化一次
    base = im.resize((256, 256), Image.LANCZOS).filter(
        ImageFilter.UnsharpMask(radius=1.1, percent=55, threshold=2))
    base.save(OUT, format='ICO', sizes=[(s, s) for s in SIZES])
    base.save(os.path.join(ROOT, 'src-tauri', 'icons', 'icon-256.png'))
    print('written', OUT)


if __name__ == '__main__':
    main()
