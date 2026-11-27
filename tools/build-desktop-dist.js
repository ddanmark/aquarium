/* 生成桌面壳的 frontendDist 暂存目录 desktop-dist/。
 * tauri 会把 frontendDist 整个嵌入二进制，不能直接指向仓库根
 * （那里有 1.4GB 的 models/_bak 等工作目录和 src-tauri/target）。
 * 增量拷贝：mtime + size 一致的文件跳过，日常重跑只花几百毫秒。
 * 用法：node tools/build-desktop-dist.js */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'desktop-dist');

/* 进桌面壳的文件清单：页面骨架、样式、脚本（不含 js/models 内嵌包——
 * 桌面壳走本地 http 分支加载 GLB）、生产模型与缩略图、three.js 三件套 */
const PLAN = [
  ['index.html', 'index.html'],
  /* 独立详情小窗（商店/居民点卡片时开到主页窗右侧外面）：一个轻量页 + 一段脚本 */
  ['float.html', 'float.html'],
  ['style.css', 'style.css'],
  ['js/app.js', 'js/app.js'],
  ['js/desktop.js', 'js/desktop.js'],
  ['js/float.js', 'js/float.js'],
  ['js/home.js', 'js/home.js'],
  ['js/models.js', 'js/models.js'],
  ['js/pinyin.js', 'js/pinyin.js'],
  ['js/render.js', 'js/render.js'],
  ['js/sim.js', 'js/sim.js'],
  ['js/species.js', 'js/species.js'],
  ['vendor/three.min.js', 'vendor/three.min.js'],
  ['vendor/GLTFLoader.js', 'vendor/GLTFLoader.js'],
  ['vendor/SkeletonUtils.js', 'vendor/SkeletonUtils.js'],
];

function sameFile(src, dst) {
  try {
    const a = fs.statSync(src), b = fs.statSync(dst);
    return a.size === b.size && Math.abs(a.mtimeMs - b.mtimeMs) < 2000;
  } catch (e) { return false; }
}

let copied = 0, skipped = 0;

function copy(src, dst) {
  if (sameFile(src, dst)) { skipped++; return; }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
  copied++;
}

/* 固定文件清单 */
for (const [from, to] of PLAN) copy(path.join(ROOT, from), path.join(DIST, to));

/* 模型目录：models/*.glb（不含 _bak/_raw/_test/_tmp 子目录）、models/lod 低细节版与 models/thumbs */
const modelsDir = path.join(ROOT, 'models');
for (const f of fs.readdirSync(modelsDir)) {
  if (f.endsWith('.glb')) copy(path.join(modelsDir, f), path.join(DIST, 'models', f));
}
/* 低细节版：鱼缸里的个体用它（tools/make_lod.py 生成），少了会自动退回原版，只是 GPU 开销回去 */
const lodDir = path.join(modelsDir, 'lod');
if (fs.existsSync(lodDir)) {
  for (const f of fs.readdirSync(lodDir)) {
    if (f.endsWith('.glb')) copy(path.join(lodDir, f), path.join(DIST, 'models', 'lod', f));
  }
}
const thumbsDir = path.join(modelsDir, 'thumbs');
for (const f of fs.readdirSync(thumbsDir)) {
  if (f.endsWith('.png')) copy(path.join(thumbsDir, f), path.join(DIST, 'models', 'thumbs', f));
}

/* 主页 3D 图标（assets/icons/*.png）：桌面壳里图标是贴图，必须一起打包 */
const iconDir = path.join(ROOT, 'assets', 'icons');
for (const f of fs.readdirSync(iconDir)) {
  if (f.endsWith('.png')) copy(path.join(iconDir, f), path.join(DIST, 'assets', 'icons', f));
}

/* 暂存目录里不再存在的旧文件清掉（例如改名的模型） */
function prune(dir, refDir) {
  if (!fs.existsSync(dir)) return;
  for (const f of fs.readdirSync(dir)) {
    const d = path.join(dir, f), r = path.join(refDir, f);
    let stat = fs.statSync(d);
    if (stat.isDirectory()) prune(d, r);
    else if (!fs.existsSync(r)) { fs.rmSync(d); skipped++; }
  }
}
prune(path.join(DIST, 'models'), modelsDir);
prune(path.join(DIST, 'js'), path.join(ROOT, 'js'));
prune(path.join(DIST, 'assets'), path.join(ROOT, 'assets'));

console.log(`desktop-dist 就绪：新增/更新 ${copied} 个文件，跳过 ${skipped} 个未变化`);
