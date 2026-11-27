"""把 models/thumbs 里的缩略图拼成几张检查图（调色用），输出到 _tmp_thumbs/。"""
import glob
import os
from PIL import Image, ImageDraw

THUMBS = 'models/thumbs'
OUT = '_tmp_thumbs'
CELL_W, CELL_H = 264, 180
COLS, ROWS = 6, 5
LABEL_H = 16

files = sorted(f for f in glob.glob(os.path.join(THUMBS, '*.png'))
               if os.path.basename(f).startswith('rock_') is False)
os.makedirs(OUT, exist_ok=True)

per = COLS * ROWS
for si in range(0, len(files), per):
    chunk = files[si:si + per]
    sheet = Image.new('RGB', (COLS * CELL_W, ROWS * (CELL_H + LABEL_H)), (12, 20, 26))
    d = ImageDraw.Draw(sheet)
    for i, p in enumerate(chunk):
        c, r = i % COLS, i // COLS
        im = Image.open(p).convert('RGB').resize((CELL_W, CELL_H), Image.LANCZOS)
        x, y = c * CELL_W, r * (CELL_H + LABEL_H)
        sheet.paste(im, (x, y))
        name = os.path.basename(p).replace('_rigged.glb', '').replace('.glb', '').replace('.png', '')
        d.text((x + 4, y + CELL_H + 3), name[:44], fill=(210, 235, 240))
    out = os.path.join(OUT, 'sheet_%d.png' % (si // per + 1))
    sheet.save(out)
    print(out, len(chunk))
