# 生成桌面图标母图 assets/icon-1024.png
# 「更简单」版：平涂底色 + 一条两色小鱼（鱼身/尾鳍同色、一个眼睛点），
# 不再画渐变、水波、气泡、高光、微笑和描边——16px 托盘尺寸下也能一眼认出。
# 母图满幅 1024（无留白），圆角与 ICO 打包交给 gen_desktop_icon.py（CROP=1.0）。
# 用法: python tools/gen_desktop_icon_simple.py

import os

from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'assets', 'icon-1024.png')
S = 1024

BG = (20, 145, 157)        # 品牌青（平涂）
FISH = (246, 239, 227)     # 暖白鱼身
EYE = (11, 74, 82)         # 深青眼睛


def main():
    im = Image.new('RGB', (S, S), BG)
    d = ImageDraw.Draw(im)

    # 尾鳍先画，被鱼身压住接缝
    d.polygon([(630, 430), (884, 360), (884, 664), (630, 590)], fill=FISH)
    # 背鳍
    d.polygon([(360, 380), (580, 370), (470, 222)], fill=FISH)
    # 鱼身
    d.ellipse([196, 330, 700, 700], fill=FISH)
    # 眼睛
    d.ellipse([306, 432, 386, 512], fill=EYE)

    im.save(OUT)
    print('written', OUT)


if __name__ == '__main__':
    main()
