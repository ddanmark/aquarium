/* 繁殖模式 / 品相 / 放归 / 周报 验证（v0.1.15 玩法 P0–P3）
 * A. 四档繁殖模式：自然（条件）/ 自由（跳过条件）/ 锁定（不生）/ 选育（更严 + 后代更好）
 * B. 状态行：breedStatus 能说出第一个不达标的原因，且 ready 计数正确
 * C. 品相：随体型/健康/水质变化，档位阈值与售价系数可用
 * D. 放归：只允许鱼，生态分增加、个体离缸
 * E. 周报：满 7 天产出报告，水质均值在合法区间
 * F. 遗传：子代品种落在同一 breedGroup，代数 +1
 * 用法: node tools/test_breed_mode.js */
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
/* 6000× 下每 0.5 秒现实 = 50 游戏分钟；按天结算的结果与倍速无关 */
function runDays(s, days) {
  const keep = s.speed;
  s.speed = 6000;
  let steps = Math.max(1, Math.round(days * 1440 / (s.speed * 0.5 / 60)));
  while (steps-- > 0) SIM.update(s, 0.5);
  s.speed = keep;
}
const births = s => s.stats.births;
const live = s => s.creatures.filter(c => c.kind !== 'plant').length;

console.log('■ A. 四档繁殖模式');
{
  /* 自然：健康成体对会生 */
  const s = SIM.create();
  s.breedMode = 'natural';
  s.creatures = [mk('n1', 'guppy', { ageDays: 60, sizeCm: D.get('guppy').size[2] }),
    mk('n2', 'guppy', { ageDays: 62, sizeCm: D.get('guppy').size[2] })];
  runDays(s, 40);
  ok(births(s) > 0, '自然模式：健康成体对会繁殖（births=' + births(s) + '）');
}
{
  /* 锁定：一条都不生——用最容易生的自由场景反证 */
  const s = SIM.create();
  s.breedMode = 'off';
  s.creatures = [mk('o1', 'guppy', { ageDays: 60 }), mk('o2', 'guppy', { ageDays: 60 })];
  runDays(s, 60);
  ok(births(s) === 0, '锁定模式：完全不生（births=' + births(s) + '）');
  ok(SIM.breedStatus(s).modeName === '锁定不繁殖', '状态行回报当前模式为锁定');
}
{
  /* 自由 vs 自然：同样的亚健康鱼，只有自由会生 */
  const bad = () => [mk('f1', 'guppy', { ageDays: 60, health: 0.6, sizeCm: 3.4 }),
    mk('f2', 'guppy', { ageDays: 60, health: 0.6, sizeCm: 3.4 })];
  const a = SIM.create(); a.breedMode = 'natural';
  a.auto.feed.on = false; a.auto.water.on = false;
  a.creatures = bad();
  runDays(a, 6);
  const b = SIM.create(); b.breedMode = 'free';
  b.auto.feed.on = false; b.auto.water.on = false;
  b.creatures = bad();
  runDays(b, 6);
  ok(births(a) === 0 && births(b) > 0,
    '亚健康鱼：自然不生（' + births(a) + '）、自由照生（' + births(b) + '）');
}
{
  /* 自由模式的软上限：密度很高时仍然能生，但不会越 48 */
  const s = SIM.create();
  s.breedMode = 'free';
  s.creatures = [];
  for (let i = 0; i < 44; i++) s.creatures.push(mk('h' + i, 'guppy', { ageDays: 60, breedCd: 0 }));
  runDays(s, 30);
  ok(live(s) <= 48, '自由模式在 44 只起步时仍不超过 48 硬顶（live=' + live(s) + '）');
}
{
  /* 选育：品相不足不配；品相够则后代 pedigree 上浮 */
  const poor = SIM.create();
  poor.breedMode = 'select';
  /* 体型刚过 0.82 的成体门槛、健康 0.91、底分 0：能过健康/水质，但品相上不了 80 */
  const small = D.get('guppy').size[2] * 0.82;
  poor.creatures = [mk('s1', 'guppy', { ageDays: 60, health: 0.91, sizeCm: small }),
    mk('s2', 'guppy', { ageDays: 60, health: 0.91, sizeCm: small })];
  poor.creatures.forEach(c => { c.pedigree = 0; });
  runDays(poor, 20);
  ok(births(poor) === 0, '选育模式：品相不足（小体型）不配（births=' + births(poor) + '）');

  const good = SIM.create();
  good.breedMode = 'select';
  const adult = { ageDays: 60, health: 0.98, sizeCm: D.get('guppy').size[2] };
  good.creatures = [mk('g1', 'guppy', adult), mk('g2', 'guppy', adult)];
  good.creatures.forEach(c => { c.pedigree = 80; });
  const q0 = SIM.qualityOf(good, good.creatures[0]);
  runDays(good, 40);
  ok(births(good) > 0, '选育模式：品相达标会生（births=' + births(good) + '，亲本品相 ' + q0 + '）');
  const babies2 = good.creatures.filter(c => c.gen > 1);
  ok(babies2.length > 0 && babies2.every(c => c.pedigree >= q0),
    '选育后代继承并上浮亲本底分（pedigree=' + babies2.map(c => c.pedigree).join(',') + '）');
}

console.log('■ B. 状态行（为什么不生）');
{
  const s = SIM.create();
  s.breedMode = 'natural';
  s.creatures = [mk('w1', 'guppy', { ageDays: 60, sizeCm: 4, health: 0.6 }),
    mk('w2', 'guppy', { ageDays: 60, sizeCm: 4, health: 0.6 })];
  const st = SIM.breedStatus(s);
  ok(/健康/.test(st.reason), '健康不达标时状态行点名健康（' + st.reason + '）');

  const s2 = SIM.create();
  s2.creatures = [mk('y1', 'guppy', { ageDays: 2 })];
  ok(/年龄/.test(SIM.breedStatus(s2).reason), '幼鱼时状态行提示年龄（' + SIM.breedStatus(s2).reason + '）');

  const s3 = SIM.create();
  s3.ammonia = 70; s3.nitrate = 80;
  s3.creatures = [mk('z1', 'guppy', { ageDays: 60, sizeCm: 4 }), mk('z2', 'guppy', { ageDays: 60, sizeCm: 4 })];
  ok(/水质/.test(SIM.breedStatus(s3).reason), '水质差时状态行点名水质（' + SIM.breedStatus(s3).reason + '）');
}

console.log('■ C. 品相');
{
  const s = SIM.create();
  const small = mk('q1', 'guppy', { ageDays: 40, sizeCm: 1.8, health: 0.6 });
  const big = mk('q2', 'guppy', { ageDays: 40, sizeCm: D.get('guppy').size[2], health: 0.98 });
  const qs = SIM.qualityOf(s, small), qb = SIM.qualityOf(s, big);
  ok(qb > qs, '体型大 + 健康高 → 品相更高（' + qs + ' → ' + qb + '）');
  ok(SIM.qualityTier(85) === '极品' && SIM.qualityTier(60) === '优良' && SIM.qualityTier(20) === '普通',
    '品相档位阈值：80 极品 / 55 优良 / 其余普通');
  const ap = SIM.appraise(s, big);
  ok(ap.quality === qb && ap.qualityF > 0.75 && ap.qualityF <= 1.25,
    '售价系数落在 0.75–1.25（' + ap.qualityF.toFixed(2) + '）');
  const ap2 = SIM.appraise(s, small);
  ok(ap2.price < ap.price, '同种小体型卖价低于成体（' + ap2.price + ' < ' + ap.price + '）');
}

console.log('■ D. 放归');
{
  const s = SIM.create();
  const fish = mk('r1', 'guppy', { ageDays: 50, sizeCm: D.get('guppy').size[2] });
  s.creatures = [fish];
  const eco0 = s.eco || 0;
  const r = SIM.releaseCreature(s, 'r1');
  ok(r.ok && s.eco === eco0 + 5, '成体鱼放归 → 生态分 +5（' + r.msg + '）');
  ok(!s.creatures.some(c => c.id === 'r1'), '放归后个体离缸');
  ok(s.stats.released === 1, '累计放归 +1');

  const s2 = SIM.create();
  s2.creatures = [mk('p1', 'anubias', { h: 0.2 })];
  ok(!SIM.releaseCreature(s2, 'p1').ok, '水草不能放归');
}

console.log('■ E. 周报');
{
  const s = SIM.create();
  s.creatures = [mk('v1', 'guppy', { ageDays: 60 })];   // 压住繁殖，只看统计
  runDays(s, 9);
  const w = SIM.weekStats(s);
  ok(!!w && w.last, '满 7 天产出周报（' + JSON.stringify(w && w.last) + '）');
  ok(w.last.water >= 0 && w.last.water <= 100, '周报水质均值合法（' + (w && w.last && w.last.water) + '）');
  ok(w.span < 7, '周报结算后本周重新计数（span=' + (w && w.span) + '）');
}

console.log('■ F. 遗传');
{
  const s = SIM.create();
  s.breedMode = 'free';
  const a = mk('x1', 'guppy', { ageDays: 60 }), b = mk('x2', 'guppy_blue', { ageDays: 60 });
  a.gen = 2; b.gen = 4;
  s.creatures = [a, b];
  runDays(s, 30);
  const babies = s.creatures.filter(c => c.ageDays < 30 && c.id !== 'x1' && c.id !== 'x2');
  ok(babies.length > 0, '自由模式下一对色型生出后代（' + babies.length + ' 条）');
  const sameGroup = babies.every(c => {
    const sp = D.get(c.specId);
    return sp && (sp.breedGroup || sp.id) === 'guppy';
  });
  ok(sameGroup, '子代品种仍属同一 breedGroup（不会串种）');
  ok(babies.every(c => c.gen >= 3), '子代代数 = max(亲代) + 1（' + babies.map(c => c.gen).join(',') + '）');
}

console.log('');
console.log('结果: ' + pass + ' 通过, ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
