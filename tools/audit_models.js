/* 资产写实度盘点：把 species.js 的品种和实际 GLB 的面数/贴图对齐，
 * 区分「AI 写实模型 / 程序化精修 / 程序化低模」三档。
 *
 * 用法: node tools/audit_models.js [--verbose]
 *
 * 判定口径（写死在这里，避免每次凭感觉）：
 *   AI 写实   ：贴图 >= 2 张且最大贴图 >= 1024 —— 以「贴图分辨率」为主判据
 *   程序化精修：贴图 >= 2 张且最大贴图 >= 512
 *   程序化低模：其余
 *
 * 为什么不再只看面数：浮萍重生成后被裁掉 70% 的根块，面数 18587 掉到 30000 以下，
 * 但它明明是 AI 产物（1024 基础色 + 1024 法线）。面数是「精度」指标、不是「来源」指标，
 * 两者混用会把裁剪过的 AI 模型误判成程序化件。面数仍然照常输出，供看精度用。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const P = (...a) => path.join(ROOT, ...a);
global.window = global;
global.location = { search: '', protocol: 'http:' };
require(P('js', 'species.js'));
const D = global.AW_DATA;

const AI_MIN_TEXEDGE = 1024;
const FINE_MIN_TEXEDGE = 512;

function imgDims(buf, mime) {
  const fmt = (mime || '').replace('image/', '');
  if (fmt === 'png' && buf.length > 24) return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
  if (fmt === 'jpeg') {
    for (let i = 2; i < buf.length - 9; i++) {
      if (buf[i] === 0xFF && (buf[i + 1] === 0xC0 || buf[i + 1] === 0xC1 || buf[i + 1] === 0xC2)) {
        return [buf.readUInt16BE(i + 7), buf.readUInt16BE(i + 5)];
      }
    }
  }
  return [0, 0];
}

function glbInfo(rel) {
  const p = P('models', rel);
  if (!fs.existsSync(p)) return { missing: true };
  const d = fs.readFileSync(p);
  const jl = d.readUInt32LE(12);
  const g = JSON.parse(d.slice(20, 20 + jl).toString());
  let tris = 0;
  for (const m of (g.meshes || [])) {
    for (const pr of (m.primitives || [])) {
      if (pr.indices != null) tris += g.accessors[pr.indices].count / 3;
    }
  }
  const off = 20 + jl;
  const bin = d.slice(off + 8);
  let maxTex = 0;
  for (const im of (g.images || [])) {
    if (im.bufferView == null) continue;
    const bv = g.bufferViews[im.bufferView];
    const st = bv.byteOffset || 0;
    const dims = imgDims(bin.slice(st, st + bv.byteLength), im.mimeType);
    maxTex = Math.max(maxTex, dims[0], dims[1]);
  }
  const nv = g.meshes && g.meshes[0]
    ? g.accessors[g.meshes[0].primitives[0].attributes.POSITION].count : 0;
  return {
    tris: Math.round(tris), verts: nv, maxTex: maxTex,
    tex: (g.images || []).length,
    ext: Object.keys((g.materials && g.materials[0] && g.materials[0].extensions) || {}),
    mb: d.length / 1048576
  };
}

function tierOf(info) {
  if (info.missing) return 'low';
  /* 以贴图分辨率为「来源」判据：AI 文生 3D 固定出 1024/2048 的 PBR 双贴图，
   * 程序化件要么只有一张基础色、要么分辨率停在 256。 */
  if (info.tex >= 2 && info.maxTex >= AI_MIN_TEXEDGE) return 'ai';
  if (info.tex >= 2 && info.maxTex >= FINE_MIN_TEXEDGE) return 'fine';
  return 'low';
}

const empty = () => ({ ai: [], fine: [], low: [] });
const groups = { fish: empty(), plant: empty(), invert: empty() };

D.creatures.forEach(sp => {
  const g = groups[sp.kind];
  if (!g) return;
  if (!sp.model || !sp.model.file) {
    g.low.push({ sp, info: { missing: true, tris: 0, verts: 0, tex: 0, mb: 0, ext: [] } });
    return;
  }
  const info = glbInfo(sp.model.file);
  g[tierOf(info)].push({ sp, info });
});

const KIND_NAME = { fish: '鱼', plant: '水草', invert: '螺虾' };
const TIER_NAME = { ai: 'AI 写实', fine: '程序化精修', low: '程序化低模' };
const verbose = process.argv.includes('--verbose');

/* 按「模型文件」去重，因为变体是共用同一个 GLB、只靠 shader 染色 */
function byFile(rows) {
  const m = new Map();
  rows.forEach(r => {
    const f = (r.sp.model && r.sp.model.file) || ('(无模型) ' + r.sp.id);
    if (!m.has(f)) m.set(f, { file: f, info: r.info, ids: [] });
    m.get(f).ids.push(r.sp.name);
  });
  return [...m.values()].sort((a, b) => b.ids.length - a.ids.length || a.info.tris - b.info.tris);
}

let totals = { ai: 0, fine: 0, low: 0 };
const lowFiles = [];

for (const k of ['fish', 'plant', 'invert']) {
  const g = groups[k];
  totals.ai += g.ai.length; totals.fine += g.fine.length; totals.low += g.low.length;
  console.log('\n===== ' + KIND_NAME[k] + ' =====');
  console.log('  ' + TIER_NAME.ai + ' ' + g.ai.length + ' 个品种 · '
    + TIER_NAME.fine + ' ' + g.fine.length + ' · '
    + TIER_NAME.low + ' ' + g.low.length);
  if (verbose) {
    ['ai', 'fine', 'low'].forEach(t => {
      if (!g[t].length) return;
      console.log('  [' + TIER_NAME[t] + ']');
      byFile(g[t]).forEach(f => {
        console.log('    ' + String(f.info.tris).padStart(6) + ' 面  ' + f.info.tex + ' 图  '
          + String(f.info.mb).padStart(5) + 'MB  ' + f.file);
        console.log('      → ' + f.ids.join('、'));
      });
    });
  }
  if (g.low.length) lowFiles.push(...byFile(g.low).map(f => ({ kind: k, ...f })));
}

console.log('\n===== 汇总（按品种） =====');
console.log('  ' + TIER_NAME.ai + '   : ' + totals.ai);
console.log('  ' + TIER_NAME.fine + ' : ' + totals.fine);
console.log('  ' + TIER_NAME.low + '   : ' + totals.low);
console.log('  非写实合计 : ' + (totals.fine + totals.low));

console.log('\n===== 待升级的低模文件（按影响品种数排序） =====');
lowFiles.sort((a, b) => b.ids.length - a.ids.length || a.info.tris - b.info.tris)
  .forEach(f => {
    console.log('  ' + KIND_NAME[f.kind] + ' ' + f.file.padEnd(24)
      + String(f.info.tris).padStart(5) + ' 面  ' + f.info.tex + ' 图  '
      + '影响 ' + f.ids.length + ' 个：' + f.ids.join('、'));
  });

