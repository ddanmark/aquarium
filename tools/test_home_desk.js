/* jsdom 验证：主页窗口（?mode=home）—— 图鉴已并入商店后的完整回归
 * 1. 商店网格：卡片可点（data-shopg），无色型下拉
 * 2. 商店详情弹层：实时 3D 流请求（dexstream）、dex-frame 换海报、色型芯片切换、直接购买、关闭停流
 * 3. 日志：清空按钮（clearevents）
 * 4. 管家页：夜间熄灯提示、勾选回弹
 * 5. 导航：图鉴 tab 已移除；页脚版本号占位
 * 6. 概览：今日委托 / 明信片卡片已下线，不残留空按钮
 * 用法: node tools/test_home_desk.js */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require(path.resolve('node_modules', 'jsdom'));

const ROOT = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

const dom = new JSDOM(html, { url: 'http://localhost/index.html?mode=home', pretendToBeVisual: true, runScripts: 'outside-only' });
const w = dom.window;
w.requestAnimationFrame = function (fn) { return setTimeout(fn, 16); };
w.confirm = function () { return true; };   // 清空日志的确认框

const invocations = [];
w.AW_DESKTOP = {
  desk: true, home: true,
  invoke: function (cmd, args) { invocations.push({ cmd: cmd, args: args }); return Promise.resolve(null); },
  listen: function (ev, fn) { (w.__listeners = w.__listeners || []).push({ ev: ev, fn: fn }); return Promise.resolve(function () { }); },
  emit: function () { },
};
w.__listeners = [];
w.AW_MODEL_VER = 'test';

function load(f) { w.eval(fs.readFileSync(path.join(ROOT, f), 'utf8')); }
load('js/species.js');
load('js/sim.js');
load('js/pinyin.js');
load('js/home.js');

function emitHomeSync(p) {
  w.__listeners.filter(function (l) { return l.ev === 'home-sync'; }).forEach(function (l) { l.fn({ payload: p }); });
}
const $ = function (id) { return w.document.getElementById(id); };
let pass = 0, fail = 0;
function ok(cond, msg) {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; console.log('  ✗ FAIL: ' + msg); }
}

/* ---------- 1. 管家页 ---------- */
console.log('■ 管家页（renderSetup）');
function syncState(over) {
  emitHomeSync(Object.assign({
    paused: false, speed: 1, lightOn: false, filterOn: true, airOn: false, heaterOn: true,
    equip: { light: true, filter: true, heater: true, air: true },
    auto: { feed: true, water: true, light: true, air: true, treat: true, sell: true },
    residents: [{ id: 'p1', name: '老莫斯', spec: '莫斯', kind: 'plant', specId: 'moss', latin: '', stage: '成熟', hp: 95, price: 12, ageDays: 80, life: 0, sizeCm: 14.6, thumb: null }], events: [], env: { isDay: false }, stats: {}, dex: ['guppy'], dexCount: 1,
    brightness: 15, display: 'both', perf: 30, scheme: 'standard', breedFree: false,
    breedMode: 'natural',
    breed: { mode: 'natural', modeName: '自然繁殖', live: 18, hard: 48, soft: 28, pairs: 4, ready: 2, reason: '', season: '夏', seasonF: 1.2 },
    week: { startDay: 127, span: 2, births: 5, deaths: 0, sold: 2, coins: 860, water: 88, last: null },
    eco: 26
  }, over || {}));
  invocations.length = 0;
}
syncState({ lightOn: false });
const lightCb = w.document.querySelector('#homeEquip [data-eq="light"]');
const lightNote = w.document.querySelector('#homeEquip [data-eqnote="light"]');
ok(lightCb && !lightCb.disabled && lightCb.checked === false, '水草灯已安装且夜间为未勾选');
ok(lightNote && /夜间/.test(lightNote.textContent), '夜间提示出现');
syncState({ lightOn: true, env: { isDay: true } });
ok(lightCb.checked === true, '白天 sync 后水草灯勾选为开');
ok(lightNote.textContent.trim() === '', '白天提示消失');
const trimCb = w.document.querySelector('#homeAuto [data-au="trim"]');
ok(!!trimCb, '管家出现「自动修剪成熟水草」开关');
lightCb.checked = false;
lightCb.dispatchEvent(new w.Event('change', { bubbles: true }));
ok(invocations.some(function (c) { return c.cmd === 'home_cmd' && c.args.cmd === 'toggle'; }), '勾选动作走 home_cmd toggle');
syncState({ lightOn: true, env: { isDay: true } });
ok(lightCb.checked === true, '被拒绝时勾选回弹到真实状态');

/* ---------- 2. 商店网格 ---------- */
console.log('■ 商店网格');
syncState({ env: { isDay: true } });
const cards = w.document.querySelectorAll('#homeShopList [data-shopg]');
ok(cards.length > 10, '商店网格已渲染（' + cards.length + ' 张卡）');
ok(w.document.querySelectorAll('#homeShopList select').length === 0, '色型下拉已移除（合并进详情弹层）');
const guppyCard = w.document.querySelector('#homeShopList [data-shopg="guppy"]');
ok(!!guppyCard, '孔雀鱼卡片存在');

/* ---------- 3. 商店详情弹层（3D 流 + 资料 + 购买） ---------- */
console.log('■ 商店详情弹层');
invocations.length = 0;
guppyCard.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
ok(!$('shopDetail').hidden, '点击卡片后详情弹层打开');
ok(invocations.some(function (c) { return c.args && c.args.cmd === 'dexstream' && c.args.key === 'guppy' && c.args.v === 1; }), '打开弹层即请求实时 3D 流（dexstream guppy v=1）');
ok($('sfBody').textContent.indexOf('孔雀鱼') >= 0, '弹层标题含品种名');
ok($('sfBody').querySelectorAll('.dex-rows > div').length >= 8, '鱼类资料行完整（≥8 行，原图鉴内容）');
ok($('sfBody').textContent.indexOf('已收录') >= 0, '已收录角标（dex payload 生效）');
ok($('sfBody').textContent.indexOf('可繁殖') >= 0 || $('sfBody').textContent.indexOf('不繁殖') >= 0, '可繁殖/不繁殖角标存在');

/* 帧流换海报 */
(function () {
  const ls = w.__listeners.filter(function (l) { return l.ev === 'dex-frame'; });
  ok(ls.length === 1, 'dex-frame 监听已注册');
  ls[0].fn({ payload: 'data:image/jpeg;base64,FAKEFRAME1' });
  const img = $('sfThumb').querySelector('img');
  ok(img && img.getAttribute('src') === 'data:image/jpeg;base64,FAKEFRAME1', '帧到达后展示台换帧');
}());

/* 色型芯片切换 → 重启流 */
const chip = $('sfBody').querySelector('[data-sfvar="guppy__snake"]');
ok(!!chip, '孔雀鱼色型芯片存在');
if (chip) {
  invocations.length = 0;
  chip.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  ok(invocations.some(function (c) { return c.args && c.args.cmd === 'dexstream' && c.args.key === 'guppy__snake' && c.args.v === 1; }), '点芯片重启 3D 流展示新色型');
  ok($('sfBody').querySelector('.dex-head b').textContent.indexOf('蛇纹黄') >= 0, '资料卡切换到蛇纹黄');
}

/* 购买按钮 */
invocations.length = 0;
$('sfBuy').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
const buyCall = invocations.find(function (c) { return c.args && c.args.cmd === 'buy'; });
ok(!!buyCall && buyCall.args.key === 'guppy__snake', '弹层内直接购买所选色型（buy guppy__snake）');

/* 关闭停流 */
invocations.length = 0;
$('shopDetailClose').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
ok($('shopDetail').hidden, '✕ 关闭弹层');
ok(invocations.some(function (c) { return c.args && c.args.cmd === 'dexstream' && c.args.v === 0; }), '关闭弹层即停流（dexstream v=0）');

/* Esc 关闭 */
w.document.querySelector('#homeShopList [data-shopg="guppy"]').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
ok(!$('shopDetail').hidden, '重新打开');
w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
ok($('shopDetail').hidden, 'Esc 关闭弹层');

/* 拖转节流回传（window 级监听） */
(function () {
  invocations.length = 0;
  w.document.querySelector('#homeShopList [data-shopg="guppy"]').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  const stage = $('sfStage');
  stage.dispatchEvent(new w.PointerEvent('pointerdown', { clientX: 100, bubbles: true }));
  stage.dispatchEvent(new w.PointerEvent('pointermove', { clientX: 140, bubbles: true }));
  ok(invocations.some(function (c) { return c.args && c.args.cmd === 'dexrot' && c.args.v === 40; }), '拖转经节流回传 dexrot');
  stage.dispatchEvent(new w.PointerEvent('pointerup', { bubbles: true }));
  $('shopDetailClose').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
}());

/* 水草卡：植物资料行；非前景草无铺满缸底选项 */
const plantCard = w.document.querySelector('#homeShopList [data-shopg="anubias"]');
if (plantCard) {
  plantCard.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  ok($('sfBody').textContent.indexOf('需光') >= 0, '水草资料行（需光/需肥/种法）');
  ok($('sfCarpet') === null, '非前景草无铺满缸底选项');
  $('shopDetailClose').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
}

/* ---------- 3.5 居民：水草株高/寿命 ---------- */
console.log('■ 居民页（水草）');
(function () {
  syncState({ env: { isDay: true } });
  w.document.querySelector('#homeNav button[data-tab="residents"]').click();
  w.document.querySelector('#resSeg button[data-k="plant"]').click();
  const card = w.document.querySelector('#homeResList [data-res="p1"]');
  ok(!!card, '水草居民卡渲染');
  ok(card.textContent.indexOf('株高') >= 0, '水草卡片显示株高（替代寿命条）');
  ok(card.textContent.indexOf('寿命') < 0, '水草卡片不显示寿命');
  card.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  ok($('homeFloat').textContent.indexOf('株高') >= 0, '详情浮窗株高 label');
  ok($('homeFloat').textContent.indexOf('寿命进程') < 0, '详情浮窗无寿命进程条');
  $('homeFloatClose').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
}());

/* ---------- 3.6 居民详情：鱼 / 螺虾改用实时 3D 展示台 ---------- */
console.log('■ 居民详情（实时 3D）');
(function () {
  syncState({
    env: { isDay: true }, residents: [
      { id: 'f1', name: '小蓝', spec: '蓝曼龙', kind: 'fish', specId: 'bgourami', latin: 'Trichogaster trichopterus', stage: '成体', hp: 90, price: 30, ageDays: 40, life: 900, sizeCm: 8.2, quality: 72, qTier: '优良', gen: 1, temper: 'calm', thumb: null },
      { id: 'p1', name: '老莫斯', spec: '莫斯', kind: 'plant', specId: 'moss', latin: '', stage: '成熟', hp: 95, price: 12, ageDays: 80, life: 0, sizeCm: 14.6, thumb: null }
    ]
  });
  w.document.querySelector('#homeNav button[data-tab="residents"]').click();
  w.document.querySelector('#resSeg button[data-k="fish"]').click();
  const card = w.document.querySelector('#homeResList [data-res="f1"]');
  ok(!!card, '鱼居民卡渲染');
  invocations.length = 0;
  card.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  ok(!$('homeFloat').hidden, '点击鱼打开详情浮窗');
  /* key 允许带个体外观参数：'bgourami|r,g,b,sizeK,dull,gloss'（同种不同品相长得不一样） */
  ok(invocations.some(function (c) {
    return c.args && c.args.cmd === 'dexstream' && String(c.args.key || '').indexOf('bgourami') === 0 && c.args.v === 1;
  }), '鱼详情请求实时 3D（dexstream bgourami v=1，可带个体外观参数）');
  var dv = invocations.filter(function (c) { return c.args && c.args.cmd === 'dexstream' && c.args.v === 1; })[0];
  ok(dv && String(dv.args.key).split('|').length === 2 && String(dv.args.key).split('|')[1].split(',').length === 6,
    '实时 3D 请求带上个体外观参数（6 段：r,g,b,sizeK,dull,gloss）');
  ok(!!$('hfStage') && !!$('hfStage').querySelector('.dex-stage-thumb'), '浮窗内是 3D 展示台（不是静态图）');
  ok($('homeFloat').textContent.indexOf('挪一挪') < 0, '鱼详情不再有「挪一挪」');
  ok($('homeFloat').textContent.indexOf('放归') < 0, '鱼详情不再有「放归」');
  ok($('homeFloat').textContent.indexOf('卖出这只') >= 0, '鱼详情保留「卖出这只」');

  /* 滚轮缩放 / 垂直拖动俯仰 */
  invocations.length = 0;
  $('hfStage').dispatchEvent(new w.WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true }));
  ok(invocations.some(function (c) { return c.args && c.args.cmd === 'dexzoom' && c.args.v === 1; }), '滚轮下滚 → dexzoom +1');
  invocations.length = 0;
  $('hfStage').dispatchEvent(new w.PointerEvent('pointerdown', { clientX: 10, clientY: 10, bubbles: true }));
  $('hfStage').dispatchEvent(new w.PointerEvent('pointermove', { clientX: 10, clientY: 26, bubbles: true }));
  ok(invocations.some(function (c) { return c.args && c.args.cmd === 'dextilt' && c.args.v === 16; }), '垂直拖动 → dextilt（俯仰）');
  $('hfStage').dispatchEvent(new w.PointerEvent('pointerup', { bubbles: true }));

  invocations.length = 0;
  $('homeFloatClose').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  ok($('homeFloat').hidden, '✕ 关闭浮窗');
  ok(invocations.some(function (c) { return c.args && c.args.cmd === 'dexstream' && c.args.v === 0; }), '关闭浮窗即停流（dexstream v=0）');

  /* 水草详情：保留修剪 / 挪一挪 */
  w.document.querySelector('#resSeg button[data-k="plant"]').click();
  w.document.querySelector('#homeResList [data-res="p1"]').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  ok($('homeFloat').textContent.indexOf('修剪') >= 0, '水草详情保留「修剪」');
  ok($('homeFloat').textContent.indexOf('挪一挪') >= 0, '水草详情保留「挪一挪」');
  $('homeFloatClose').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
}());

/* ---------- 4. 日志：清空按钮 ---------- */
console.log('■ 日志');
(function () {
  w.document.querySelector('#homeNav button[data-tab="log"]').click();
  syncState({ events: [
    { day: 3, time: '14:20', text: '孔雀鱼 繁殖出 2 只小家伙。', type: 'good' },
    { day: 3, time: '09:00', text: '换掉了约三分之一的水，硝酸盐明显下降。', type: 'auto' }
  ] });
  invocations.length = 0;
  ok($('homeLogList').children.length === 2, '日志列表有 2 条');
  $('homeLogClear').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  ok(invocations.some(function (c) { return c.args && c.args.cmd === 'clearevents'; }), '清空按钮发出 clearevents 命令');
  ok(w.document.querySelectorAll('#homeLogList .hlog').length === 0, '本地列表立即清空');
  ok($('homeLogList').textContent.indexOf('换掉了约三分之一') < 0, '换水日志已从列表移除');
}());

/* ---------- 5. 导航与页脚 ---------- */
console.log('■ 导航与页脚');
ok(!$('homeNav').querySelector('[data-tab="dex"]'), '图鉴 tab 已从导航移除');
ok($('homeNav').querySelector('[data-tab="shop"]'), '商店 tab 仍在');
ok($('homeVersion') && $('homeVersion').textContent === '', '页脚版本号占位存在（stub 无 app_version，留空）');
ok(w.document.querySelector('.home-foot').textContent.indexOf('托盘') < 0, '页脚不再显示托盘/热键提示');

/* ---------- 6. 时间流速（自由倍速） ---------- */
console.log('■ 时间流速');
(async function () {
  syncState({ speed: 100 });
  ok($('homeSpeedVal').textContent === '100', '当前倍速大数字显示 100');
  ok($('homeSpeedNote').textContent.indexOf('14.4 分钟') >= 0, '换算显示：现实 14.4 分钟 ≈ 游戏 1 天（100×）');
  ok($('homeSpeedNote').textContent.indexOf('1× = 与现实完全同步') >= 0, '说明含「1× = 与现实完全同步」');
  syncState({ speed: 1 });
  ok($('homeSpeedNote').textContent.indexOf('24 小时') >= 0, '1× 换算显示 24 小时/天（真实同步）');
  invocations.length = 0;
  $('homeSpeedChips').querySelector('[data-v="2"]').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  $('homeSpeedChips').querySelector('[data-v="10"]').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  ok($('homeSpeedNote').textContent.indexOf('2.4 小时') >= 0, '10× 换算显示 2.4 小时/天');
  const slider = $('homeSpeedSlider');
  slider.value = 5;
  slider.dispatchEvent(new w.Event('change', { bubbles: true }));
  ok($('homeSpeedVal').textContent === '5', '滑杆拖动后大数字跟随 5（5× 任意整数可选）');
  syncState({ speed: 7 });
  ok(slider.value === '7' && $('homeSpeedVal').textContent === '7', 'sync 回报 speed 7 → 滑杆/数字跟随（任意值持久）');
  await new Promise(r => setTimeout(r, 450));      // 等防抖发出
  /* 防抖合并：连续操作只下发最后一次（5×），不刷爆 IPC */
  ok(!invocations.some(function (c) { return c.args && c.args.cmd === 'speed' && (c.args.v === 2 || c.args.v === 10); }), '连续操作被防抖合并（2/10× 未逐条下发）');
  ok(invocations.some(function (c) { return c.args && c.args.cmd === 'speed' && c.args.v === 5; }), '滑杆 5× 下发 speed 5（任意整数）');
  const trimCb2 = w.document.querySelector('#homeAuto [data-au="trim"]');
  syncState({ auto: { feed: true, water: true, light: true, air: true, treat: true, sell: true, trim: true } });
  ok(trimCb2.checked === true, 'trayState 回报 trim → 开关显示已启用');

  /* ---------- 7. 繁殖模式 ---------- */
  console.log('■ 繁殖模式与目标卡');
  syncState({ breedMode: 'natural' });
  ok(!!$('homeBreedSeg'), '繁殖模式四档按钮存在');
  ok($('homeBreedSeg').querySelectorAll('button[data-k]').length === 4, '四档：自然 / 自由 / 锁定 / 选育');
  ok($('homeBreedSeg').querySelector('[data-k="natural"]').classList.contains('active'), '当前模式高亮在「自然」');
  ok(/2 位达标/.test($('homeBreedWhy').textContent), '状态行显示达标数量（' + $('homeBreedWhy').textContent + '）');
  syncState({ breedMode: 'natural', breed: { mode: 'natural', live: 31, hard: 48, season: '夏', seasonF: 1.2, ready: 0, reason: '水质 52（需 ≥ 60）', modeName: '自然繁殖' } });
  ok(/水质 52/.test($('homeBreedWhy').textContent), '不达标时状态行点名原因（' + $('homeBreedWhy').textContent + '）');

  invocations.length = 0;
  $('homeBreedSeg').querySelector('[data-k="free"]').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  ok(invocations.some(function (c) { return c.args && c.args.cmd === 'breedmode' && c.args.v === 1; }), '点「自由」下发 breedmode v=1');
  ok($('homeBreedSeg').querySelector('[data-k="free"]').classList.contains('active'), '点击后立即反显');

  /* 委托与明信片已下线：主页不再有对应卡片/按钮 */
  ok(!$('homeOrderBtn') && !$('homePostcardBtn'), '今日委托 / 明信片卡片已移除');
  finish();
}()).catch(function (e) { console.log('  ✗ FAIL: 异常 ' + e); process.exit(1); });
function finish() {
  console.log('');
  console.log('结果: ' + pass + ' 通过, ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
}
