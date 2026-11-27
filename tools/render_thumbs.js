#!/usr/bin/env node
/* 离线重渲所有生物缩略图（models/thumbs/*.png）。
 *
 * 为什么不继续用 quick_render.py：那是纯 Python 软件光栅化，只有单一 Lambert 着色，
 * 没有 PBR、没有法线贴图、没有高光，出图和桌面弹层里的实时渲染差得远
 * （用户反馈「和 3D 模型有差别」）。
 * 这里改成用「页面里那套 three.js + render.js 展示台」离屏渲一遍：
 * 同一个 prepareModel、同一套灯光和材质、连培育品种的染色 shader 都走同一条路径，
 * 出图就是弹层里看到的样子。用 headless Chrome 跑，不需要任何 npm 依赖。
 *
 * 用法: node tools/render_thumbs.js [--only=<逗号分隔的模型文件名>]
 */
'use strict';

const { execFile, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const http = require('http');

const ROOT = path.join(__dirname, '..');
const PORT = 8908;
const TIMEOUT_MS = 15 * 60 * 1000;
const THUMB_DIR = path.join(ROOT, 'models', 'thumbs');

const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
];

function findBrowser() {
  for (const p of CHROME_CANDIDATES) if (fs.existsSync(p)) return p;
  return null;
}
function get(url) {
  return new Promise((resolve, reject) => {
    http.get(url, r => {
      let b = '';
      r.on('data', c => (b += c));
      r.on('end', () => resolve(b));
    }).on('error', reject);
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async function main() {
  const browser = findBrowser();
  if (!browser) { console.error('找不到 Chrome / Edge'); process.exit(1); }

  /* --only 用来迭代调色：只重渲指定几个模型，几秒钟出图 */
  const onlyArg = (process.argv.find(a => a.startsWith('--only=')) || '').slice(7);

  const before = new Set(fs.readdirSync(THUMB_DIR).filter(f => f.endsWith('.png')));
  console.log('现有缩略图 ' + before.size + ' 张，开始渲染…' + (onlyArg ? '（只渲 ' + onlyArg + '）' : ''));

  const srv = spawn(process.execPath, [path.join(__dirname, 'serve.js'), String(PORT)], {
    cwd: ROOT, stdio: 'ignore'
  });

  /* 每次跑都换一个干净的 profile：复用旧 profile 时 Chrome 的 disk cache 会
   * 把改过的 js/*.js 又喂回来，改了半天颜色没变，白排查一轮。 */
  const tmpProfile = path.join(ROOT, '_tmp_thumbs', 'profile-' + Date.now());
  fs.mkdirSync(tmpProfile, { recursive: true });

  let chrome = null;
  try {
    await sleep(600);
    await get('http://127.0.0.1:' + PORT + '/__status');   // 等服务起来

    const args = [
      '--headless=new',
      '--use-gl=angle',
      '--use-angle=d3d11',
      '--window-size=600,700',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-features=CalculateNativeWinOcclusion',
      '--user-data-dir=' + tmpProfile,
      'http://127.0.0.1:' + PORT + '/tools/thumbs.html' + (onlyArg ? '?only=' + encodeURIComponent(onlyArg) : '')
    ];
    chrome = spawn(browser, args, { stdio: 'ignore' });

    const t0 = Date.now();
    let last = -1;
    for (;;) {
      if (Date.now() - t0 > TIMEOUT_MS) throw new Error('渲染超时');
      await sleep(1000);
      let st;
      try { st = JSON.parse(await get('http://127.0.0.1:' + PORT + '/__status')); }
      catch (e) { continue; }
      if (st.count !== last) {
        last = st.count;
        process.stdout.write('\r已写入 ' + st.count + ' 张');
      }
      if (st.done) { console.log('\n页面报告完成，共写入 ' + st.count + ' 张'); break; }
      if (chrome.exitCode !== null && chrome.exitCode !== 0) throw new Error('浏览器提前退出');
    }
    await sleep(800);
  } catch (e) {
    console.error('\n失败: ' + e.message);
  } finally {
    if (chrome) { try { chrome.kill(); } catch (e) { } }
    try { srv.kill(); } catch (e) { }
    /* 临时 profile 用完就删：里面是几十 MB 的缓存 + 旧版 js，留着既占地方又坑下一轮 */
    try { fs.rmSync(tmpProfile, { recursive: true, force: true }); } catch (e) { }
  }

  const after = fs.readdirSync(THUMB_DIR).filter(f => f.endsWith('.png'));
  let total = 0;
  after.forEach(f => { total += fs.statSync(path.join(THUMB_DIR, f)).size; });
  console.log('目录现有 ' + after.length + ' 张，合计 ' + (total / 1024 / 1024).toFixed(2) + ' MB');
})();
