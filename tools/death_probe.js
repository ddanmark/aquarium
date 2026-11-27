/* 死亡体检：固定随机种子，量化「某品种在默认设置下能活几天、死因是什么」。
 * 用法: node tools/death_probe.js [品种,逗号分隔=discus,ram] [水温=25] [天数=60] [seed=7]
 * 只用于平衡性排查：管家全开（默认）、90cm 缸、默认水草配置。
 */
const path = require('path');

/* 固定种子，保证每次跑出来的存活天数可复现 */
function seedRandom(seed) {
  let s = seed >>> 0;
  Math.random = function () {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
seedRandom(Number(process.argv[5] || 7));

global.window = {};
require(path.resolve('js/species.js'));
require(path.resolve('js/sim.js'));
const SIM = window.AW_SIM;

const IDS = (process.argv[2] || 'discus,ram').split(',').map(x => x.trim()).filter(Boolean);
const TEMP = Number(process.argv[3] || 25);
const DAYS = Number(process.argv[4] || 60);

const s = SIM.create();
s.speed = Number(process.env.PROBE_SPEED || 100);
s.targetTemp = TEMP;
s.temp = TEMP;
/* PROBE_AUTO=0 关掉「恒温」，复现旧版固定水温下的死期；默认让管家自己调 */
if (process.env.PROBE_AUTO === '0') s.auto.temp.on = false;
/* 清掉开局鱼，只留水草：把变量收敛到「温度 + 品种体质」 */
s.creatures = [];
s.foods = [];
s.coins = 100000;
['anubias', 'anubias', 'hornwort', 'elodea', 'moss'].forEach(id => SIM.addCreature(s, id));

const born = {};
IDS.forEach(id => {
  for (let i = 0; i < 3; i++) {
    const r = SIM.addCreature(s, id);
    if (!r || r.ok === false) { console.log('加鱼失败', id, r && r.msg); process.exit(1); }
    const c = s.creatures[s.creatures.length - 1];
    born[c.id] = { specId: id, day0: s.day, health0: c.health };
  }
});

console.log('水温设定 ' + TEMP + '℃   品种 ' + IDS.join('/') + '   各 3 条');
console.log('管家:', Object.keys(s.auto).filter(k => s.auto[k].on).join(','),
  ' 喂食间隔', s.auto.feed.every, '分  饲料', (s.auto.feed.foodIds || []).join('+'));

const t0 = Date.now();
let lastDay = s.day, shown = -1;
while (s.day <= DAYS && Date.now() - t0 < 300000) {
  SIM.update(s, 0.5);
  if (s.day !== lastDay) { lastDay = s.day; }
  if (s.day % 5 === 0 && s.day !== shown) {
    shown = s.day;
    const env = SIM.getEnv(s);
    const rows = s.creatures.filter(c => c.kind === 'fish').map(c => {
      return c.specId + ' ' + c.health.toFixed(2) + 'h ' + c.hunger.toFixed(2) + 'g' +
        (c.disease ? ' 病' + c.disease : '');
    });
    console.log('day' + String(s.day).padStart(3), '温', s.temp.toFixed(1),
      '氨', Math.round(s.ammonia), '硝', Math.round(s.nitrate), '氧', Math.round(s.oxygen),
      '|', rows.join('  ') || '（全灭）');
  }
}

console.log('\n--- 死亡记录（事件日志里的原文） ---');
s.events.filter(e => /衰竭|寿终|病重|溶氧|氨氮/.test(e.text)).slice(0, 40).forEach(e => {
  console.log('day' + e.day, e.text);
});

const alive = s.creatures.filter(c => c.kind === 'fish');
console.log('\n存活 ' + alive.length + '/' + IDS.length * 3 + '，当前天数 ' + s.day);
