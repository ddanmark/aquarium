/* 临时诊断脚本：重装后水草灯为何不自动启用？
 * 场景矩阵：新档 / 夜间存档重启 / 白天手动关灯后重启 / 日照自动化关掉后重启 */
const path = require('path');
global.window = {};
require(path.resolve('js/species.js'));
require(path.resolve('js/sim.js'));
const SIM = window.AW_SIM;

function hm(s) { const h = Math.floor(s.minutes / 60), m = Math.floor(s.minutes % 60); return 'D' + s.day + ' ' + String(h).padStart(2, '0') + ':' + String(Math.floor(m)).padStart(2, '0'); }

function run(s, realSeconds, step) {
  s.speed = 1200;                          // 旧 20 游戏分/现实秒 的等价现实倍速，保持断言时间轴不变
  step = step || 0.25;
  let t = 0;
  while (t < realSeconds) { SIM.update(s, Math.min(step, realSeconds - t)); t += step; }
}

function report(tag, s) {
  console.log(tag.padEnd(46), hm(s), 'lightOn=' + (s.lightOn ? 1 : 0),
    'auto.light=' + (s.auto.light && s.auto.light.on ? 1 : 0),
    '_want=' + (s._lightAutoWant === undefined ? 'undef' : s._lightAutoWant ? 1 : 0),
    'manual=' + (s.lightManual === undefined || s.lightManual === null ? 'null' : s.lightManual),
    'equip.light=' + (s.equipment.light ? 1 : 0));
}

/* A. 全新安装 */
{
  const s = SIM.create();
  report('A0 fresh create', s);
  run(s, 40);            // 40 实秒 = 800 模拟分 → 13:20
  report('A1 after 40s (day)', s);
  run(s, 60);            // → 21:20 夜
  report('A2 after +60s (night)', s);
  run(s, 45);            // → 次日 06:20
  report('A3 after +45s (next morning)', s);
}

/* B. 夜间退出 → 重装（save 恢复 + 离线快进） */
{
  const s = SIM.create();
  run(s, 40);                       // 白天跑一段
  s.minutes = 21 * 60;              // 强制到 21:00（模拟夜间退出）
  s.lightOn = false; s._lightAutoWant = false; s.lightManual = null;
  const save = SIM.serialize(s);
  const s2 = SIM.load(save);
  s2.lastReal = Date.now() - 3600 * 1000;   // 一小时前退出 → 离线快进
  const gap = (Date.now() - s2.lastReal) / 1000;
  const mins = Math.min(2880, gap * s2.speed / 60);
  SIM.fastForward(s2, mins / s2.speed);
  report('B1 reinstall, offline catch-up arrival', s2);
  run(s2, 40);   // 再跑 40 实秒
  report('B2 after 40s live', s2);
}

/* C. 白天手动关灯后退出 → 重装 */
{
  const s = SIM.create();
  run(s, 30);                       // 10:00 左右
  SIM.toggle(s, 'light');           // 手动关灯（lightManual=true）
  report('C0 manual off during day', s);
  const save = SIM.serialize(s);
  const s2 = SIM.load(save);
  report('C1 reloaded (same clock)', s2);
  run(s2, 70);                      // 跨过 19:00 与次日 06:00
  report('C2 after a day cycle', s2);
}

/* D. 日照自动化被关掉 + 灯关着 → 重装（最小复现怀疑场景） */
{
  const s = SIM.create();
  s.auto.light.on = false;
  s.minutes = 21 * 60; s.lightOn = false;
  const save = SIM.serialize(s);
  const s2 = SIM.load(save);
  report('D0 reload, auto-light OFF, light OFF', s2);
  run(s2, 200);   // 跑过两个昼夜
  report('D1 after ~3 sim days', s2);
}

/* E. 离线快进本身：挂起时长覆盖整夜，落地是白天还是黑夜 */
{
  const s = SIM.create();
  s.minutes = 23 * 60; s.lightOn = false; s._lightAutoWant = false;
  s.lastReal = Date.now() - 8 * 3600 * 1000;    // 8 小时前退出
  const gap = (Date.now() - s.lastReal) / 1000;
  const mins = Math.min(2880, gap * s.speed / 60);        // 2880 封顶 = 2 个模拟天
  SIM.fastForward(s, mins / s.speed);
  report('E1 8h away, capped catch-up arrival', s);
}

/* ===== 修复验证 ===== */

/* F. 卡死场景：autoV=3 存档，日照自动化被关 + 灯灭（旧版本 bug 遗留）→ autoV4 迁移恢复 */
{
  const s = SIM.create();
  s.autoV = 3;                       // 模拟 0.1.2 时代存档
  s.auto.light.on = false;
  s.minutes = 21 * 60; s.lightOn = false; s.lightManual = true;
  const save = SIM.serialize(s);
  const s2 = SIM.load(save);
  report('F0 reinstall, auto-light stuck OFF', s2);
  run(s2, 1);                        // 第一帧
  report('F1 first tick (night, aligned)', s2);
  run(s2, 35);                       // 跨到次日白天
  report('F2 next morning (auto ON)', s2);
  console.log('  events:', s2.events.slice(0, 2).map(e => e.text.slice(0, 30)).join(' | '));
}

/* G. 夜间手动开灯退出 → 重启后回归日照对齐（夜间灭，白天亮） */
{
  const s = SIM.create();
  s.minutes = 22 * 60; s.lightOn = true; s.lightManual = true; s._lightAutoWant = false;
  const save = SIM.serialize(s);
  const s2 = SIM.load(save);
  report('G0 reloaded (manual ON from last session)', s2);
  run(s2, 1);
  report('G1 first tick (back to schedule)', s2);
  run(s2, 40);
  report('G2 daytime (auto ON)', s2);
}

/* H. 全新安装回归：不受影响 */
{
  const s = SIM.create();
  report('H0 fresh create', s);
  run(s, 1);
  report('H1 first tick (8:00, ON)', s);
  console.log('  autoV =', s.autoV);
}
