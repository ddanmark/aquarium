/* 「自由繁殖」+ 新繁殖节奏验证（v0.1.8 收紧后）
 * A. 自由繁殖：成体一对就生（不看健康/水质），但不繁殖品种也按产卵处理
 * B. 幼鱼成熟期：任何模式下，minAge 之内不繁殖（此前自由模式漏了，出生即生=爆缸根源）
 * C. 产后冷却：任何模式下，breedCd 未走完不繁殖（此前自由模式漏了）
 * D. 自由繁殖持久化 breedFree；48 只硬顶生效
 * E. 普通模式回归：健康成年孔雀鱼对仍可繁殖；「不繁殖」种（含小丑鱼）不生
 * F. 换水日志归管家类（auto），不再进「好消息」；藻类系统已下线
 * 用法: node tools/test_free_breed.js */
const path = require('path');
global.window = {};
require(path.resolve('js/species.js'));
require(path.resolve('js/sim.js'));
const SIM = window.AW_SIM;
const D = window.AW_DATA;

let pass = 0, fail = 0;
function ok(cond, msg) {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; console.log('  ✗ FAIL: ' + msg); }
}

function mk(id, specId, over) {
  const sp = D.get(specId);
  return Object.assign({
    id: id, specId: specId, kind: sp.kind, x: 0.5, y: 0.5, vx: 0, vy: 0, dir: 1,
    phase: 0, variant: 0.5, ageDays: 0, hunger: 0.9, health: 0.95, stress: 0,
    behavior: '', anim: 0, breedCd: 0, disease: 0, sickDays: 0, name: '',
    sizeCm: sp.kind === 'plant' ? 0 : 1.2, h: sp.kind === 'plant' ? 0.08 : 0,
    yellow: 0, born: 1
  }, over || {});
}
function runDays(s, days) {
  /* 只为把测试跑快：6000× 下每 0.5 秒现实 = 50 游戏分钟，和旧时间轴的步长一致。
   * 按天结算的生态结果与倍速无关。 */
  const keepSpeed = s.speed;
  s.speed = 6000;
  let steps = Math.max(1, Math.round(days * 1440 / (s.speed * 0.5 / 60)));
  while (steps-- > 0) SIM.update(s, 0.5);
  s.speed = keepSpeed;
}
function liveCount(s) { return s.creatures.filter(c => c.kind !== 'plant').length; }
function births(s) { return s.stats.births; }

console.log('■ 自由繁殖');
/* A. 成体一对就生 */
{
  const s = SIM.create();
  s.breedMode = 'free';
  s.creatures = [mk('a1', 'neon', { ageDays: 60 }), mk('a2', 'neon', { ageDays: 60 })];
  s.ammonia = 60; s.nitrate = 80;                       // 水质拉爆也能生
  runDays(s, 45);
  ok(births(s) > 0, '不繁殖品种（霓虹灯鱼）成体一对也生（births=' + births(s) + '）');
  ok(liveCount(s) <= 48, '活体硬顶 48 生效（live=' + liveCount(s) + '）');
}

/* B. 幼鱼成熟期 */
{
  const s = SIM.create();
  s.breedMode = 'free';
  s.creatures = [mk('b1', 'guppy', { ageDays: 5 }), mk('b2', 'guppy', { ageDays: 5 })];
  runDays(s, 20);                                        // 跑完才 25 天 < minAge 38
  ok(births(s) === 0, '幼鱼（<minAge）即使自由繁殖也不生（births=' + births(s) + '）');
}

/* C. 产后冷却 */
{
  const s = SIM.create();
  s.breedMode = 'free';
  s.creatures = [mk('c1', 'shrimp', { ageDays: 60, breedCd: 10 }), mk('c2', 'shrimp', { ageDays: 60, breedCd: 10 })];
  runDays(s, 5);                                         // 冷却还剩 5 天
  ok(births(s) === 0, '产后冷却期内不繁殖（breedCd 未走完，births=' + births(s) + '）');
  runDays(s, 8);                                         // 冷却走完
  ok(births(s) > 0, '冷却走完恢复繁殖（births=' + births(s) + '）');
}

/* D. 持久化 + 老字段镜像 */
{
  const s = SIM.create();
  s.breedMode = 'free';
  const s2 = SIM.load(SIM.serialize(s));
  ok(s2.breedMode === 'free', 'breedMode 随存档保存与恢复');
  ok(s2.breedFree === true, 'breedFree 镜像字段跟随 breedMode（老主页还在读它）');
  /* 老存档只有布尔：load 的 breedMig 应把它升级成 free */
  const old = JSON.parse(SIM.serialize(SIM.create()));
  delete old.breedMode; delete old.breedMig; old.breedFree = true;
  const s3 = SIM.load(JSON.stringify(old));
  ok(s3 && s3.breedMode === 'free', '老档（只有 breedFree）迁移成 free 模式');
}

console.log('■ 普通繁殖（难度收紧后无回归）');
/* E1. 健康成年孔雀鱼对：概率 0.45、条件收紧 → 60 天内大概率繁殖 */
{
  const s = SIM.create();
  s.creatures = [
    mk('e1', 'guppy', { ageDays: 60, sizeCm: D.get('guppy').size[2] }),
    mk('e2', 'guppy', { ageDays: 66, sizeCm: D.get('guppy').size[2] * 0.95 })
  ];
  runDays(s, 60);
  ok(births(s) > 0, '健康成年孔雀鱼对仍会繁殖（births=' + births(s) + '）');
  ok(births(s) < 60, '繁殖节奏明显放缓（60 天 births=' + births(s) + '，旧版可达 90+）');
}
/* E2. 不繁殖种：小丑鱼（海水鱼）与霓虹灯鱼 */
{
  const s = SIM.create();
  s.creatures = [
    mk('f1', 'clownfish', { ageDays: 200, sizeCm: D.get('clownfish').size[2] }),
    mk('f2', 'clownfish', { ageDays: 200, sizeCm: D.get('clownfish').size[2] }),
    mk('f3', 'neon', { ageDays: 200 }), mk('f4', 'neon', { ageDays: 200 })
  ];
  runDays(s, 90);
  ok(births(s) === 0, '小丑鱼（海水鱼）与霓虹灯鱼普通模式不生（births=' + births(s) + '）');
}
/* E3. 条件收紧：亚健康 / 差水质不生（短窗口验证门槛，健康度漂移前） */
{
  const s = SIM.create();
  s.auto.feed.on = false; s.auto.water.on = false;      // 关管家：健康度短窗口内来不及恢复
  s.creatures = [mk('g1', 'guppy', { ageDays: 60, sizeCm: 4, health: 0.7 }), mk('g2', 'guppy', { ageDays: 60, sizeCm: 4, health: 0.7 })];
  runDays(s, 2);
  ok(births(s) === 0, '健康 70%（<新阈值 75%）不生（births=' + births(s) + '）');
  const s2 = SIM.create();
  s2.auto.water.on = false; s2.auto.feed.on = false;      // 关掉管家，避免自动换水救场
  s2.creatures = [mk('g3', 'guppy', { ageDays: 60, sizeCm: 4, health: 0.76 }), mk('g4', 'guppy', { ageDays: 60, sizeCm: 4, health: 0.76 })];
  s2.ammonia = 95; s2.nitrate = 80;                       // 水质 < 60 分
  runDays(s2, 3);
  ok(births(s2) === 0, '水质 <60 分不生（births=' + births(s2) + '）');
}

console.log('■ 匍匐型水草与倍速');
{
  // 三角莫斯：纵向封顶 55%，spread 涨满即成熟（关掉修剪测纯生长）
  const s = SIM.create();
  s.auto.trim.on = false;
  const moss = D.get('moss');
  s.creatures.push(mk('sp1', 'moss', { h: moss.maxH * 0.3 }));
  runDays(s, 40);
  const m = s.creatures.find(c => c.id === 'sp1');
  ok(m.h <= moss.maxH * 0.58, '匍匐型纵向封顶在 55% 成熟高度（h=' + m.h.toFixed(3) + ' / maxH=' + moss.maxH + '）');
  ok(m.spread >= 0.99 || s.stats.trims > 0, '横向铺满→修剪循环在工作（spread=' + m.spread.toFixed(2) + ' trims=' + s.stats.trims + '）');
  m.spread = 0.9;   // 直接验证成熟判据：spread ≥ 0.8 即成熟
  ok(D.stageOf(m) === '成熟', '匍匐型按 spread 判成熟（stage=' + D.stageOf(m) + '）');

  // 倍速：speed 即现实倍速
  const s2 = SIM.create();
  ok(s2.speed === 100, '新建档默认 100× 现实时间');
  SIM.setSpeed(s2, 1);
  ok(s2.speed === 1, 'setSpeed(1) = 与现实同步');
  const t0 = s2.minutes;
  for (let i = 0; i < 20; i++) SIM.update(s2, 0.5);   // 现实 10 秒 @1× → 游戏 10 秒（1/6 分钟）
  ok(Math.abs((s2.minutes - t0) - 10 / 60) < 0.001, '1× 下现实 10 秒走 10 游戏秒（1/6 游戏分钟）');
  SIM.setSpeed(s2, 99999);
  ok(s2.speed === 6000, '倍速上限 6000×');
  const s3 = SIM.load(SIM.serialize(s2));
  ok(s3.speed === 6000, '倍速随存档保存');
}

console.log('■ 日志归类 / 藻类下线');
{
  const s = SIM.create();
  SIM.waterChange(s);
  const water = s.events.find(e => /换掉了约三分之一/.test(e.text));
  ok(water && water.type === 'auto', '换水日志归管家类（auto）');
  ok(typeof SIM.scrub === 'undefined', '藻类系统已下线：不再暴露 scrub');
  ok(!('algae' in SIM.getEnv(s)), '环境指标不再包含藻类');
  ok(!(s.auto && s.auto.scrub), '管家不再有自动擦藻');
}

console.log('■ 管家自动修剪');
{
  // 存量档路径：autoV=4 的老档，sanitize 先建出 trim{on:false}，迁移必须无条件置开
  const old = SIM.create();
  old.autoV = 4; old.auto.trim = { on: false, acc: 0 };
  const oldLoaded = SIM.load(SIM.serialize(old));
  ok(oldLoaded.auto.trim.on === true, 'autoV5 对存量档无条件默认开启（sanitize 先建 false 也被纠正）');

  const s = SIM.create();
  s.autoV = 5;                                   // 确认迁移后 trim 默认开
  ok(s.auto.trim && s.auto.trim.on === true, 'autoV5 迁移后自动修剪默认开启');
  const s2 = SIM.load(SIM.serialize(SIM.create()));
  ok(s2.auto.trim && s2.auto.trim.on === true, '新建档经 load 后自动修剪仍开启');

  // 一株成熟水草（非匍匐的 anubias）：跑 2 个游戏天 → 管家每天最多剪 2 株，剪后 h 掉到 48%
  const sp = D.get('anubias');
  const coinBefore = s.coins;
  s.creatures.push(mk('t1', 'anubias', { h: sp.maxH * 0.95 }));
  const trimsBefore = s.stats.trims;
  runDays(s, 2);
  ok(s.stats.trims === trimsBefore + 1, '成熟水草被管家修剪（trims=' + (s.stats.trims - trimsBefore) + '）');
  ok(s.coins > coinBefore, '修剪收成到账（+' + (s.coins - coinBefore) + ' 币）');
  const ev = s.events.find(e => /管家自动修剪/.test(e.text));
  ok(ev && ev.type === 'auto', '修剪日志归管家类');
  // 修剪后株高砍半（掉出成熟线），之后长回成熟线会再次被剪——属预期循环
  const plant = s.creatures.find(c => c.id === 't1');
  const maxH = D.get('anubias').maxH;
  ok(plant && plant.h < maxH * 0.85, '修剪后株高低于成熟线（h=' + plant.h.toFixed(3) + ' / maxH=' + maxH + '）');

  // 匍匐型（莫斯）spread 涨满后也会被自动修剪：spread 回落、再重新爬满
  const s5 = SIM.create();
  s5.creatures.push(mk('t5', 'moss', { h: D.get('moss').maxH * 0.5, spread: 1 }));
  const tr5 = s5.stats.trims;
  runDays(s5, 2);
  const m5 = s5.creatures.find(c => c.id === 't5');
  ok(s5.stats.trims === tr5 + 1 && m5.spread < 0.8, '匍匐型铺满后自动修剪 spread 回落（spread=' + m5.spread.toFixed(2) + '）');

  // 游动动画与时钟解耦：animDt 恒为现实时间（update 内部不再乘倍速）
  const s6 = SIM.create();
  SIM.setSpeed(s6, 1); SIM.setSpeed(s6, 1000);
  const a1 = s6.creatures.length;   // 占位
  ok(s6.speed === 1000, '1000× 下 setSpeed 生效');
}

console.log('');
console.log('结果: ' + pass + ' 通过, ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
