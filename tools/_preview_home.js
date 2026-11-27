/* 临时预览工具：把 index.html 复制成 _preview_home.html，
 * 注入 __TAURI__ 桩 + 一份假 home-sync 数据，用于在浏览器里看软件主页。
 * 仅开发时用，不参与桌面壳打包。用法：node tools/_preview_home.js */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');

let html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

const STUB = `
<script>
window.__TAURI__ = {
  core: { invoke: function () { return Promise.resolve(null); } },
  event: { listen: function (ev, fn) { (window.__L = window.__L || []).push({ ev: ev, fn: fn }); return Promise.resolve(function () {}); },
           emit: function () {} }
};
</script>`;

html = html.replace('</head>', STUB + '\n</head>');

const FEED = `
<script>
(function () {
  function feed() {
    var p = {
      paused: false, speed: 100, lightOn: true, filterOn: true, airOn: true, heaterOn: true,
      auto: { feed: true, water: true, light: true, air: true, temp: true, treat: true, sell: true, trim: true },
      equip: { light: true, filter: true, heater: true, air: true },
      tank: 'huge', dims: { l: 90, w: 30, h: 37 },
      residents: [
        { id: 'r1', name: '老莫斯', spec: '莫斯', kind: 'plant', specId: 'moss', latin: 'Taxiphyllum', stage: '成熟', hp: 96, price: 12, ageDays: 80, life: 0, sizeCm: 14.6, thumb: null, quality: 71, qTier: '优良', gen: 1, temper: 'calm' },
        { id: 'r2', name: '小蓝', spec: '孔雀鱼·蓝草尾', kind: 'fish', specId: 'guppy_blue', latin: 'Poecilia reticulata', stage: '成体', hp: 92, price: 96, ageDays: 62, life: 420, sizeCm: 4.4, thumb: null, quality: 88, qTier: '极品', gen: 3, temper: 'bold' },
        { id: 'r3', name: '阿橙', spec: '孔雀鱼', kind: 'fish', specId: 'guppy', latin: 'Poecilia reticulata', stage: '亚成体', hp: 74, price: 31, ageDays: 21, life: 420, sizeCm: 2.6, thumb: null, quality: 52, qTier: '普通', gen: 2, temper: 'timid' }
      ],
      events: [
        { day: 128, time: '14:20', text: '孔雀鱼 繁殖出 2 只小家伙。', type: 'good' },
        { day: 128, time: '13:02', text: '管家换掉了约三分之一的水，硝酸盐明显下降。', type: 'auto' },
        { day: 128, time: '09:40', text: '蓝宝石 状态不佳，已隔离观察。', type: 'warn' }
      ],
      env: { coins: 128460, day: 128, time: '14:20', season: '夏', temp: 25.4, water: 78, oxygen: 72,
             ammonia: 6, load: 34, capacity: 52, isDay: true },
      stats: { births: 236, sold: 148, fed: 1240, cured: 42, changes: 96, trims: 58, deaths: 1, released: 12 },
      breedMode: 'natural',
      breed: { mode: 'natural', modeName: '自然繁殖', live: 18, hard: 48, soft: 28, pairs: 4, ready: 2,
               reason: '', season: '夏', seasonF: 1.2 },
      order: { specId: 'guppy', name: '孔雀鱼', need: 2, reward: 180, have: 3, ready: true, expired: false },
      week: { startDay: 127, span: 2, births: 5, deaths: 0, sold: 2, coins: 860, water: 88,
              last: { startDay: 120, endDay: 127, births: 11, deaths: 0, sold: 4, coins: 2100, water: 86 } },
      eco: 26,
      dex: ['guppy'], dexCount: 37,
      brightness: 22, display: 'both', perf: 30, scheme: 'standard', breedFree: true
    };
    (window.__L || []).filter(function (l) { return l.ev === 'home-sync'; })
      .forEach(function (l) { l.fn({ payload: p }); });
  }
  setTimeout(feed, 120);
  setTimeout(feed, 900);
  setTimeout(function () {
    var t = (location.hash || '').replace('#', '');
    if (t) { var b = document.querySelector('#homeNav button[data-tab="' + t + '"]'); if (b) b.click(); }
  }, 1100);
}());
</script>`;
html = html.replace('</body>', FEED + '\n</body>');

fs.writeFileSync(path.join(ROOT, '_preview_home.html'), html);
console.log('written _preview_home.html');
