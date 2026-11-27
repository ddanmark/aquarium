/* 软件主页（?mode=home）：托盘单击打开的独立管理窗口。
 * 只做展示与命令面板——模拟状态的真实来源在壁纸主窗：
 *   - 数据：监听主窗 0.35s 广播的 home-sync（指标 / 开关 / 居民 / 壳设置）
 *   - 操作：invoke('home_cmd') → Rust 转发 desk-cmd → 主窗执行（与托盘同一协议）
 * 商店与图鉴已合并：卡片点开详情弹层（实时 3D 帧流 + 完整资料 + 直接购买），
 * 不建 WebGL——多窗口下会冻结主线程；也不让主窗脱离壁纸层前台化。 */
(function () {
  if (!window.AW_DESKTOP || !AW_DESKTOP.home) return;
  var D = window.AW_DATA, T = window.THREE;
  document.documentElement.classList.add('home');

  var S = { paused: false, speed: 1, lightOn: false, filterOn: false, airOn: false, heaterOn: false,
    auto: {}, equip: {}, tank: 'huge', dims: { l: 90, w: 30, h: 37 }, residents: [], events: [], env: {}, stats: {}, dex: [], dexCount: 0, brightness: 15, display: 'both', perf: 30, scheme: 'standard', coverFreeze: true, breedFree: false,
    breedMode: 'natural', breed: null, week: null, eco: 0 };

  function invoke(cmd, key, v) {
    AW_DESKTOP.invoke('home_cmd', { cmd: cmd, key: key == null ? null : String(key), v: v == null ? null : v }).catch(function (e) {
      AW_DESKTOP.invoke('desktop_log', { msg: 'home_cmd fail: ' + e }).catch(function () { });
    });
  }
  function dlog(msg) {
    try { AW_DESKTOP.invoke('desktop_log', { msg: 'home: ' + msg }).catch(function () { }); } catch (e) { }
  }
  function $(id) { return document.getElementById(id); }

  /* ---------- 个体外观：品相 / 健康 / 年龄 → 一点色差 + 大小差 ----------
   * 模型是按品种复用的，所以「同种不同品相」以前在弹层里长得完全一样。
   * 这里按个体算一份极轻的偏差：品相高 → 更亮更暖、体型略大、更有光泽；
   * 病弱 / 老年 → 发灰发暗。幅度 ±10%，属于「同一窝里挑出来的差别」，不是换了品种。 */
  function hashStr(s) {
    var h = 2166136261, str = String(s || '');
    for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = (h * 16777619) >>> 0; }
    return (h % 1000) / 1000;
  }
  function varyKey(v) {
    if (!v) return '';
    return [v.r.toFixed(3), v.g.toFixed(3), v.b.toFixed(3), v.sizeK.toFixed(3),
      (v.dull || 0).toFixed(2), (v.gloss || 1).toFixed(2)].join(',');
  }
  function individualVary(r) {
    if (!r) return null;
    var q = r.quality == null ? 50 : Math.max(0, Math.min(100, r.quality));
    var t = q / 50 - 1;                                   // -1 .. 1
    var hp = r.hp == null ? 100 : r.hp;
    var old = !!(r.life && r.ageDays > r.life * .82);
    return {
      r: 1 + t * .075 + (hashStr(r.id + 'r') - .5) * .05,
      g: 1 + t * .020 + (hashStr(r.id + 'g') - .5) * .05,
      b: 1 - t * .045 + (hashStr(r.id + 'b') - .5) * .05,
      sizeK: .95 + (q / 100) * .10,
      dull: Math.max(0, (100 - hp) / 100) * .40 + (old ? .16 : 0),
      gloss: .92 + (q / 100) * .34,
      /* 列表小图用的 CSS 版本（filter + 轻微缩放），与 3D 同一份 q / dull */
      sat: .90 + (q / 100) * .26,
      bri: .95 + (q / 100) * .10 - (Math.max(0, (100 - hp) / 100) * .40 + (old ? .16 : 0)) * .22
    };
  }

  /* 主页统一图标：3D 渲染小物件（assets/icons/<key>.png，112px 透明底）。
   * 由 tools/slice_icon_sheet.py 从一张 7x4 的生成总表切出：统一棚拍光、哑光塑料 +
   * 玻璃材质，跟主场景的 3D 缸同一套视觉语言。旧版是单色线性 SVG，15px 下太淡，
   * 和写实模型摆在一起像两套 UI。key 即文件名，加图标只要往 assets/icons 丢图。 */
  function ico(name, size) {
    if (!name) return '';
    var s = size || 20;
    return '<img class="ico" src="assets/icons/' + name + '.png" width="' + s + '" height="' + s +
      '" alt="" draggable="false" decoding="async">';
  }
  /* index.html 里的静态图标占位：<span class="ico-slot" data-ico="shop"></span>
   * 脚本在 body 末尾，DOM 已就绪，启动时统一填一次。 */
  function paintStaticIcons() {
    Array.prototype.forEach.call(document.querySelectorAll('.ico-slot[data-ico]'), function (n) {
      if (n.firstChild) return;
      n.innerHTML = ico(n.getAttribute('data-ico'));
    });
  }
  paintStaticIcons();
  /* 图鉴/商店的静态缩略图：共用基础种 GLB 的色型（蓝草尾 / 大理石 / 金斑马…）
   * 3D 里靠 look 双色重映射区分，列表图则用 tools/mk_variant_thumbs.py 预染好的
   * <glb>__<specId>.png；有独立 GLB 的品种贴图自带颜色，直接走基础图。 */
  function lookDiffers(a, b) {
    var A = a.look || {}, B = b.look || {};
    return A.c1 !== B.c1 || (A.c2 || '') !== (B.c2 || '') ||
      (A.c3 || '') !== (B.c3 || '') || (A.fin || '') !== (B.fin || '');
  }
  function thumbOf(sp) {
    if (!sp || !sp.model || !sp.model.file) return null;
    var ver = window.AW_MODEL_VER ? '?v=' + window.AW_MODEL_VER : '';
    var baseId = sp.variantOf || sp.breedGroup;
    var base = baseId ? D.get(baseId) : null;
    if (base && base.model && base.model.file === sp.model.file && lookDiffers(sp, base)) {
      return 'models/thumbs/' + sp.model.file + '__' + sp.id + '.png' + ver;
    }
    return 'models/thumbs/' + sp.model.file + '.png' + ver;
  }
  /* 卡片缩略图就地替换（不重建卡片——下拉正开着，重建会把弹层拆掉） */
  function setCardThumb(card, sp) {
    var box = card && card.querySelector('.res-thumb');
    if (!box || !sp) return;
    var th = thumbOf(sp);
    var emoji = sp.kind === 'plant' ? '🌿' : sp.kind === 'invert' ? '🐌' : '🐟';
    if (!th) { box.textContent = emoji; return; }
    var img = box.querySelector('img');
    if (img) {
      if (img.getAttribute('src') !== th) img.src = th;
      return;
    }
    box.innerHTML = '<img src="' + th + '" loading="lazy" onerror="this.remove()">';
  }
  function matchSearch(sp, q, parts) {
    if (!q) return true;
    var hay = parts || (sp.name + ' ' + (sp.latin || '') + ' ' + sp.id).toLowerCase();
    return hay.indexOf(q) >= 0;
  }
  function pyIndex(sp) {
    try {
      return window.AW_PY ? AW_PY.index(sp.name + ' ' + (sp.latin || '') + ' ' + sp.id) : '';
    } catch (e) { return ''; }
  }

  /* ---------- tab 切换 ---------- */
  var tab = 'overview';
  $('homeNav').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-tab]');
    if (!b) return;
    tab = b.getAttribute('data-tab');
    Array.prototype.forEach.call($('homeNav').children, function (n) { n.classList.toggle('active', n === b); });
    Array.prototype.forEach.call(document.querySelectorAll('.home-tab'), function (n) {
      n.classList.toggle('active', n.id === 'ht-' + tab);
    });
    /* 各 tab 在非激活状态下是不渲染的（省 DOM），切过去要立刻补一帧：
     * 清掉签名再画，避免「签名早被上一帧消费过」导致空白。 */
    if (tab === 'log') {
      /* 每次进日志页都重新读文件（外部可能追加了新事件） */
      logSig = ''; logData = null; logMore = 0;
      loadLogs();
    }
    if (tab === 'residents') { resSig = ''; renderResidents(); }
    /* 离开带 3D 展示台的 tab 就把帧流停掉：主窗那一路流会一直占着渲染循环
     * （停流后壁纸才允许按「被遮挡即静帧」降载）。 */
    if (tab !== 'shop') closeShopDetail();
    if (tab !== 'residents') {
      selRes = null;
      $('homeFloat').hidden = true;
      pv3dClose($('hfStage'));
      if (detailWin) closeDetailWin(false);
    }
  });

  /* ---------- 概览 ---------- */
  (function () {
    var sel = $('homeFood');
    if (D.foods) sel.innerHTML = D.foods.map(function (f) {
      return '<option value="' + f.id + '">' + f.name + '</option>';
    }).join('');
    $('homeFeedBtn').addEventListener('click', function () { invoke('feed', sel.value); });
    /* 投喂 / 维护已移到「管家」tab，别只扫概览那一屏 */
    document.querySelectorAll('.home-shell [data-cmd]').forEach(function (b) {
      b.addEventListener('click', function () { invoke(b.getAttribute('data-cmd')); });
    });
    /* 时间流速 = 现实时间倍速：1 = 与现实完全同步，100 = 现实的 100 倍（默认）。
     * 滑杆覆盖 1–1000 任意整数（2/3/4/5…都能选），档位按钮一键直达；
     * 下方实时换算「现实多久 ≈ 游戏内 1 天」。拖动即生效（300ms 防抖）。 */
    var speedDebounce = 0;
    function applySpeed(v, opts) {
      v = Math.max(1, Math.min(6000, Math.round(Number(v) || 100)));
      S.speed = v;                                   // 乐观反显，命令被拒会被 sync 纠正
      renderSpeed();
      if (opts && opts.silent) return;
      clearTimeout(speedDebounce);
      speedDebounce = setTimeout(function () { invoke('speed', null, v); }, 300);
    }
    $('homeSpeedSlider').addEventListener('input', function (e) { applySpeed(e.target.value, { silent: true }); });
    $('homeSpeedSlider').addEventListener('change', function (e) { applySpeed(e.target.value); });
    $('homeSpeedChips').addEventListener('click', function (e) {
      var c = e.target.closest('.hc-chip');
      if (c) applySpeed(c.getAttribute('data-v'));
    });
    $('homePauseBtn').addEventListener('click', function () { invoke('pause'); });
    /* 繁殖模式：四档按钮的索引就是 desk-cmd 的 v（0 自然 / 1 自由 / 2 锁定 / 3 选育） */
    var BREED_ORDER = ['natural', 'free', 'off', 'select'];
    $('homeBreedSeg').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-k]');
      if (!b) return;
      var k = b.getAttribute('data-k'), idx = BREED_ORDER.indexOf(k);
      if (idx < 0) return;
      /* 先就地反显，命令被拒时由下一次 sync 回弹 */
      S.breedMode = k;
      renderBreed();
      invoke('breedmode', null, idx);
    });
  })();

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }
  /* 与主窗 HUD 一致：贝壳币不封顶，六位以上加千位分隔 */
  function fmtNum(n) { return String(Math.floor(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }

  /* 概览指标卡进度条：绿=越好，红=超标 */
  function bar(pct, color) {
    var w = Math.max(0, Math.min(100, pct));
    return '<div class="hm-bar"><i style="width:' + w + '%;background:' + color + '"></i></div>';
  }
  /* 缸内共同适温：与模拟层 tempPlan 同口径——所有品种适温区间的交集，
   * 冷热混养（交集为空）时按最娇贵的那一种显示。主页只做展示，不参与结算。 */
  function tankTempRange() {
    var lo = -Infinity, hi = Infinity, soft = null;
    (S.residents || []).forEach(function (r) {
      var sp = D.get(r.specId);
      if (!sp || sp.kind === 'plant' || !sp.temp) return;
      lo = Math.max(lo, sp.temp[0]); hi = Math.min(hi, sp.temp[1]);
      var h = sp.hardiness == null ? 0.5 : sp.hardiness;
      if (!soft || h < soft.h) soft = { sp: sp, h: h };
    });
    if (!soft) return null;
    if (lo <= hi) return { lo: lo, hi: hi };
    return { lo: soft.sp.temp[0], hi: soft.sp.temp[1] };
  }
  /* 概览指标：上排「缸况速览」横条（币/时间/居民/水温），下排「环境健康」
   * 三张带进度条的卡（水质/溶氧/负载）。氨氮卡已下线——它和综合水质高度重复，
   * 玩家看水质一项就够判断要不要换水。 */
  function renderOverview() {
    var env = S.env || {};
    var n = (S.residents || []).length;
    var load = env.load, cap = env.capacity;
    var loadPct = (load != null && cap) ? Math.min(100, load / cap * 100) : null;
    var loadColor = loadPct == null ? '#7fb3bc' : loadPct > 90 ? '#b8452e' : loadPct > 70 ? '#c28a2b' : '#3f9d58';
    var tr = tankTempRange();
    var tempSub = '';
    if (tr && env.temp != null) {
      tempSub = (env.temp < tr.lo || env.temp > tr.hi)
        ? '应 ' + tr.lo + '–' + tr.hi + '℃ · ' + (env.temp < tr.lo ? '偏低' : '偏高')
        : '适温 ' + tr.lo + '–' + tr.hi + '℃';
    }
    var quick = [
      { ico: 'coin', label: '贝壳币', val: fmtNum(env.coins) },
      { ico: 'calendar', label: '时间', val: '第 ' + (env.day || 1) + ' 天 ' + (env.time || ''), sub: env.season || '' },
      { ico: 'fish', label: '居民', val: n + ' 位' },
      { ico: 'thermometer', label: '水温', val: (env.temp != null ? env.temp.toFixed(1) + '℃' : '—'), sub: tempSub }
    ];
    var envCells = [
      { ico: 'water', label: '综合水质', val: (env.water != null ? env.water : '—'), bar: env.water != null ? bar(env.water, env.water >= 70 ? '#3f9d58' : env.water >= 45 ? '#c28a2b' : '#b8452e') : '' },
      { ico: 'oxygen', label: '溶氧', val: (env.oxygen != null ? env.oxygen + '%' : '—'), bar: env.oxygen != null ? bar(env.oxygen, env.oxygen >= 60 ? '#3f9d58' : env.oxygen >= 40 ? '#c28a2b' : '#b8452e') : '' },
      { ico: 'load', label: '生物负载', val: (load != null && cap ? load + ' / ' + cap : '—'), bar: loadPct != null ? bar(loadPct, loadColor) : '' }
    ];
    $('homeMetrics').innerHTML =
      '<div class="hm-strip">' + quick.map(function (c) {
        return '<div class="hm-stat"><span class="hm-ico">' + ico(c.ico, 24) + '</span><div><small>' + c.label + '</small><b>' + c.val + '</b></div>' +
          (c.sub ? '<small class="hm-stat-sub">' + c.sub + '</small>' : '') + '</div>';
      }).join('') + '</div>' +
      '<div class="hm-grid">' + envCells.map(function (c) {
        return '<div class="hm-cell"><div class="hm-head"><span class="hm-ico">' + ico(c.ico, 22) + '</span><small>' + c.label + '</small></div>' +
          '<b>' + c.val + '</b>' + (c.bar || '') + '</div>';
      }).join('') + '</div>';
    renderBreed();
    renderWeek();
    $('homePauseBtn').textContent = S.paused ? '继续' : '暂停';
    renderSpeed();
  }
  /* ---------- 繁殖模式 / 周报 ---------- */
  var BREED_HINT = {
    natural: '健康、水质、成体、密度、负载都达标才生',
    free: '凑够一对就生，密度越高概率越低',
    off: '完全不生，鱼群数量稳住',
    select: '健康 ≥90%、水质 ≥75%、品相 ≥80 才配，后代更好'
  };
  function renderBreed() {
    var mode = S.breedMode || 'natural';
    Array.prototype.forEach.call($('homeBreedSeg').children, function (n) {
      n.classList.toggle('active', n.getAttribute('data-k') === mode);
    });
    var b = S.breed || {};
    var live = b.live != null ? b.live : (S.residents || []).length;
    var hard = b.hard || 48;
    var note = '', why = '';
    if (mode === 'off') {
      note = '锁定中 · 活体 ' + live + ' / ' + hard;
      why = '不会添丁，图鉴暂时停更。想恢复点「自然」。';
    } else if (mode === 'free') {
      note = '自由繁殖 · 活体 ' + live + ' / ' + hard;
      why = live >= 42 ? '已经很挤了，再添就要爆氨氮，建议切到「锁定」。'
        : '健康 / 水质 / 密度都不看，只保留冷却、成熟与配对。';
    } else {
      var head = (mode === 'select' ? '择优选育' : '自然繁殖') + ' · ' +
        (b.season || '') + '季 ×' + Number(b.seasonF || 1).toFixed(1) + ' · 活体 ' + live + ' / ' + hard;
      note = head;
      why = b.ready > 0
        ? (b.ready + ' 位达标，最近就可能生')
        : ('暂不繁殖：' + (b.reason || '条件不足'));
    }
    $('homeBreedNote').textContent = note;
    $('homeBreedWhy').textContent = why;
    if (b.modeName) $('homeBreedSeg').title = BREED_HINT[mode] || '';
  }
  function renderWeek() {
    var w = S.week;
    if (!w) { $('homeWeekText').textContent = '—'; $('homeWeekLast').textContent = ''; return; }
    $('homeWeekText').textContent = '本周第 ' + (w.span + 1) + ' 天：新生 ' + w.births +
      ' · 死亡 ' + w.deaths + ' · 转出 ' + w.sold + ' · 水质均值 ' + w.water;
    var l = w.last;
    $('homeWeekLast').textContent = l
      ? ('上周（D' + l.startDay + '–D' + l.endDay + '）：新生 ' + l.births + ' · 死亡 ' + l.deaths +
        ' · 转出 ' + l.sold + ' · 水质 ' + l.water)
      : '满 7 天会生成第一份周报。';
  }

  /* 倍速显示：滑杆/大数字就地回填（拖动中不打扰），换算「现实多久 ≈ 游戏 1 天」 */
  function renderSpeed() {
    var slider = $('homeSpeedSlider');
    if (document.activeElement !== slider && String(slider.value) !== String(S.speed)) slider.value = S.speed;
    $('homeSpeedVal').textContent = S.speed;
    Array.prototype.forEach.call($('homeSpeedChips').children, function (c) {
      if (c.classList.contains('hc-chip')) c.classList.toggle('active', Number(c.getAttribute('data-v')) === S.speed);
    });
    /* 游戏 1 天 = 1440 游戏分钟 = 86400 游戏秒；speed 是现实倍速，
     * 所以现实耗时 = 86400 / speed 秒。1× → 24 小时，100× → 14.4 分钟。
     * 两行分开：主行只讲「现实多久 = 游戏 1 天」，次行才是 1× 的口径说明，
     * 一行塞进小卡片会挤成三行糊成一团。 */
    var daySec = 86400 / Math.max(1, S.speed);
    $('homeSpeedNote').innerHTML =
      '<span class="sn-main">现实 <b>' + fmtDur(daySec) + '</b> ≈ 游戏内 1 天' + (S.paused ? '（已暂停）' : '') + '</span>' +
      '<span class="sn-sub">· 1× = 与现实完全同步</span>';
  }
  /* 换算时长：>=1 小时按小时、>=90 秒按分钟、其余按秒 */
  function fmtDur(sec) {
    function tidy(v) { return Math.abs(v - Math.round(v)) < 0.05 ? String(Math.round(v)) : v.toFixed(1); }
    if (sec >= 3600) return tidy(sec / 3600) + ' 小时';
    if (sec >= 90) return tidy(sec / 60) + ' 分钟';
    return Math.round(sec) + ' 秒';
  }

  /* ---------- 商店与图鉴（合并） ----------
   * 网格卡片点击 → 详情弹层：实时 3D（主窗帧流，壁纸不受影响）+ 完整资料
   * （原图鉴内容）+ 色型/鳍型芯片 + 直接购买。色型不再用下拉选——
   * 下拉弹层曾被 0.35s 同步重建打断（闪退坑），改芯片后整套防御都可删。 */
  var shopKind = 'fish', shopQ = '', shopPy = {};
  var shopSig = '';
  function shopList() {
    return (D.creatures || []).filter(function (sp) { return sp.kind === shopKind; });
  }
  function kindCounts() {
    var c = { fish: 0, plant: 0, invert: 0, bySpec: {} };
    (S.residents || []).forEach(function (r) {
      if (c[r.kind] != null) c[r.kind]++;
      if (r.specId) c.bySpec[r.specId] = (c.bySpec[r.specId] || 0) + 1;
    });
    return c;
  }
  function shopGroups() {
    var groups = {}, order = [];
    shopList().forEach(function (sp) {
      var g = sp.variantOf || sp.breedGroup || sp.id;
      if (!groups[g]) { groups[g] = []; order.push(g); }
      groups[g].push(sp);
    });
    return { groups: groups, order: order };
  }
  function groupOf(id) {
    var sp = D.get(id);
    return sp ? (sp.variantOf || sp.breedGroup || sp.id) : id;
  }
  function shopRep(members, g) {
    return members.find(function (sp) { return sp.id === g && !sp.hideInShop; }) ||
      members.find(function (sp) { return !sp.hideInShop; }) || members[0];
  }
  function renderShop() {
    var kc = kindCounts();
    $('homeShopCount').textContent = '缸内：鱼 ' + kc.fish + ' · 水草 ' + kc.plant + ' · 螺虾 ' + kc.invert;
    /* 弹层开着时只刷缸内数（文本就地改——重建弹层会重置 3D 帧流的画布） */
    if (shopSelG != null) refreshShopDetailCounts();
    var q = shopQ.toLowerCase();
    /* 结构签名：分类 + 搜索词 + 缸内各品种数量（角标变化时重建网格）。
     * 指标/时间这些每帧都在变，但跟这张网格无关，不该触发重建。 */
    var sig = shopKind + '|' + q + '|' + Object.keys(kc.bySpec).sort().map(function (k) {
      return k + ':' + kc.bySpec[k];
    }).join(',');
    if (sig === shopSig) return;
    shopSig = sig;

    var gs = shopGroups();
    var html = '';
    gs.order.forEach(function (g) {
      var members = gs.groups[g].filter(function (sp) {
        return !q || matchSearch(sp, q) || (q && window.AW_PY && AW_PY.match(shopPy[sp.id] || (shopPy[sp.id] = pyIndex(sp)), q));
      });
      if (!members.length) return;
      var rep = shopRep(gs.groups[g], g);
      var multi = gs.groups[g].length > 1;
      var minPrice = Math.min.apply(null, gs.groups[g].map(function (sp) { return sp.price; }));
      var owned = gs.groups[g].reduce(function (a, sp) { return a + (kc.bySpec[sp.id] || 0); }, 0);
      var th = thumbOf(rep);
      var emoji = rep.kind === 'fish' ? '🐟' : rep.kind === 'plant' ? '🌿' : '🐌';
      html += '<div class="shop-card" data-shopg="' + g + '">' +
        '<div class="res-thumb">' + (th ? '<img src="' + th + '" loading="lazy" onerror="this.remove()">' : emoji) + '</div>' +
        '<b class="res-name">' + rep.name.replace('·', ' · ') + '</b>' +
        '<small class="shop-latin">' + (rep.latin || '') + '</small>' +
        '<div class="shop-tags">' + (rep.tags || []).slice(0, 2).join(' · ') + '</div>' +
        '<div class="res-foot"><span class="res-price">' + (multi ? minPrice + ' 币起' : rep.price + ' 币') + '</span>' +
        (owned ? '<span class="shop-owned">缸内 ×' + owned + '</span>' : '') + '</div>' +
        '</div>';
    });
    $('homeShopList').innerHTML = html || '<div class="home-note">没有匹配的品种。</div>';
  }
  $('shopSeg').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-k]');
    if (!b) return;
    shopKind = b.getAttribute('data-k');
    Array.prototype.forEach.call($('shopSeg').children, function (n) { n.classList.toggle('active', n === b); });
    renderShop();
  });
  $('homeShopSearch').addEventListener('input', function (e) { shopQ = e.target.value.trim(); shopSig = ''; renderShop(); });
  $('homeShopList').addEventListener('click', function (e) {
    var card = e.target.closest('[data-shopg]');
    if (card) openShopDetail(card.getAttribute('data-shopg'));
  });

  /* --- 商店详情弹层（原图鉴能力并入） --- */
  var BREED_WHY = {
    neon: '卵散在水草间、幼鱼极难带',
    cardinal: '散射卵、幼鱼极难带',
    blacktetra: '散射卵、幼鱼极难带',
    rummynose: '散射卵、幼鱼极难带',
    tigerbarb: '产卵要隔离，成鱼会吃卵',
    betta: '要泡巢 + 单独配对，缸里打起来',
    goldfish: '体型大、寿命长，缸内容易爆缸',
    koi: '体型过大、寿命极长（7 年模拟）',
    cory: '要降温 + 水流刺激才产卵',
    julii: '要降温 + 水流刺激才产卵',
    oto: '要洞穴与特定水质，人工繁殖极难',
    discus: '要亲鱼护卵 + 极稳定水质',
    clownloach: '长寿命，需河流洄游条件',
    denison: '要流水刺激才产卵',
    nerite: '汽水螺，淡水里孵不出幼体',
    clownfish: '海水鱼，淡水缸无法繁殖'
  };
  function breedWhy(sp) {
    var b = sp.breed;
    if (b && b.mode && b.mode !== 'none') return '';
    return BREED_WHY[sp.variantOf || sp.breedGroup || sp.id] || '这个品种没有繁殖设定';
  }
  function breedName(sp) {
    var b = sp.breed;
    if (!b || b.mode === 'none') return '缸内不繁殖：' + breedWhy(sp);
    var how = { livebearer: '卵胎生，直接生小鱼', egg: '产卵繁殖', self: '雌雄同体，一条就能繁殖', pair: '需要配偶，繁殖较慢' }[b.mode] || '可繁殖';
    var need = b.mode === 'self' ? '' : ' · 同种 ≥2 条';
    return how + '（成体' + need + ' · 健康 >75% · 水质 >60 · 有富余负载）';
  }
  function layerName(sp) {
    var m = (sp.layer[0] + sp.layer[1]) / 2;
    return m < .22 ? '上层' : m < .42 ? '中上层' : m < .62 ? '中层' : m < .82 ? '中下层' : '底层';
  }
  function dietNames(sp) {
    return (sp.diet || []).map(function (d) {
      var f = (D.foods || []).filter(function (o) { return o.diet === d; })[0];
      return f ? f.name.replace(/饲料|颗粒|片/g, '') : d;
    }).join('、');
  }
  function skillList(sp) {
    var arr = [];
    if (sp.labyrinth || sp.oxygenNeed < .3) arr.push('迷宫鳃：能到水面直接换气');
    if (sp.algaeEat > .5) arr.push('啃食螺旋藻片');
    if (sp.leftover > .5) arr.push('清理沉底残饵');
    if (sp.plantBite > .3) arr.push('会啃食水草嫩叶');
    if (sp.finRisk > .6) arr.push('鳍漂亮但容易被咬');
    if (sp.territory) arr.push('强领域性，不可同种混养');
    if (sp.hardiness > .85) arr.push('皮实好养');
    if (sp.hardiness < .3) arr.push('娇贵，对水质敏感');
    return arr;
  }
  /* 水草株高换算：与 app.js 的 tankCmH 同一公式（按当前缸体实际高度） */
  function dexCmH() {
    var t = D.tank({ tankSize: S.tank, tankDims: S.dims });
    return t.cm ? t.cm * t.h / t.w : 45;
  }
  function dexRow(k, v) { return '<div><span>' + k + '</span><b>' + esc(v) + '</b></div>'; }
  /* 图鉴里的适温直接和当前缸温对照：买之前就能看出这鱼养不养得 */
  function tempHint(sp) {
    var t = S.env && S.env.temp;
    if (t == null || !sp.temp) return '';
    if (t < sp.temp[0]) return '（缸内 ' + t.toFixed(1) + '℃ 偏低）';
    if (t > sp.temp[1]) return '（缸内 ' + t.toFixed(1) + '℃ 偏高）';
    return '（缸内 ' + t.toFixed(1) + '℃ 合适）';
  }
  function dexRowsHTML(sp) {
    var cmH = dexCmH();
    var rows = '';
    if (sp.kind === 'fish') {
      rows += dexRow('体型族', (D.bodyShapes[D.shapeOf(sp)] || {}).name || '—');
      rows += dexRow('成体尺寸', sp.size[1] + ' – ' + sp.size[2] + ' cm');
      rows += dexRow('寿命', '约 ' + Math.round(sp.lifespan / 28) + ' 个月（' + sp.lifespan + ' 模拟天）');
      rows += dexRow('适温', sp.temp[0] + ' – ' + sp.temp[1] + ' ℃' + tempHint(sp));
      rows += dexRow('活动水层', layerName(sp));
      rows += dexRow('食性', dietNames(sp) || '—');
      rows += dexRow('群游性', sp.schooling > .75 ? '强，成群才安心' : sp.schooling > .4 ? '中等' : sp.schooling > 0 ? '弱' : '独来独往');
      rows += dexRow('繁殖', breedName(sp));
      rows += dexRow('含氧需求', sp.oxygenNeed > .7 ? '高，需要好过滤或气泵' : sp.oxygenNeed > .45 ? '中等' : '低，耐低氧');
      rows += dexRow('生物负载', sp.bioload >= 2 ? '大，需要大水体' : sp.bioload >= .8 ? '中等' : '小');
    } else if (sp.kind === 'plant') {
      rows += dexRow('生长速度', sp.growth > .035 ? '速生，几天就见长' : sp.growth < .01 ? '极慢，一周动一点' : '中等');
      rows += dexRow('成熟高度', Math.round(sp.maxH * cmH * ((sp.model && sp.model.hMul) || 1)) + ' cm');
      rows += dexRow('需光', sp.lightNeed > .65 ? '强光（阳性草）' : sp.lightNeed > .35 ? '中光' : '低光可活（阴性草）');
      rows += dexRow('需肥', sp.nutrientNeed > .7 ? '重肥，建议水草泥' : sp.nutrientNeed > .4 ? '中等' : '要求不高');
      rows += dexRow('种法', sp.floating ? '漂浮水面，无需底砂' : sp.root ? '扎根底砂' : '绑在沉木/石上或随意放置');
      rows += dexRow('功能', (sp.oxygen > .6 ? '产氧强 · ' : '') + (sp.uptake > .6 ? '吸硝酸盐强 · ' : '') + (sp.shade > .5 ? '会遮光' : '不遮光'));
    } else {
      rows += dexRow('藻片', sp.algae > .6 ? '主食' : sp.algae > .25 ? '爱吃' : '偶尔吃');
      rows += dexRow('清残饵', sp.leftover > .5 ? '在行' : sp.leftover > .15 ? '会顺手吃一点' : '基本不吃');
      rows += dexRow('繁殖', breedName(sp));
      rows += dexRow('寿命', '约 ' + Math.round(sp.lifespan / 28) + ' 个月');
      rows += dexRow('适温', sp.temp[0] + ' – ' + sp.temp[1] + ' ℃' + tempHint(sp));
    }
    return rows;
  }

  var shopSelG = null, shopSelId = null, shopCarpetOn = false;
  function shopMembers() {
    var gs = shopGroups();
    return gs.groups[shopSelG] || [];
  }
  function openShopDetail(g) {
    var gs = shopGroups();
    var members = gs.groups[g];
    if (!members || !members.length) return;
    shopSelG = g;
    shopSelId = shopRep(members, g).id;
    shopCarpetOn = false;
    detailBlocked = false;                 // 用户新的一次打开：重新试一次独立小窗
    renderShopDetail(true);
    $('shopDetail').hidden = false;
  }
  function closeShopDetail() {
    if (shopSelG == null) return;
    shopSelG = null; shopSelId = null;
    $('shopDetail').hidden = true;
    pv3dClose($('sfStage'));                 // 停掉主窗推流
    if (detailWin) closeDetailWin(false);
  }

  /* ---------- 共享的「实时 3D 展示台」 ----------
   * 两条路：
   *   ① 本地 WebGL（首选）：主页窗自己建 renderer 渲这个模型，拖动零延迟，和图鉴一模一样。
   *      风险是 WebView2 多窗口下第二个 WebGL 上下文可能同步阻塞（桌面化方案 3.7），
   *      阻塞无超时可用，所以用 localStorage 做崩溃闸：建之前写 'probing'，成功才改 'ok'；
   *      下次启动读到 'probing' 说明上次卡死了，永久降级到 ②。
   *   ② 帧流（兜底）：主窗把展示台渲到屏外画布推 JPEG，手势回传增量。
   * 同一时刻只服务一个台子，打开新的会先把旧的停掉。 */
  var PV_GL_KEY = 'aw.dex.gl';
  function pvGlState() {
    try { return localStorage.getItem(PV_GL_KEY) || ''; } catch (e) { return 'fail'; }
  }
  function pvGlSet(v) { try { localStorage.setItem(PV_GL_KEY, v); } catch (e) { } }

  var pv3d = { owner: null, spec: null, vkey: '', on: false, mode: 'stream', canvas: null, raf: 0, last: 0 };

  /* ---------- 独立详情小窗（Tauri `detail` 窗口） ----------
   * 主页窗是普通窗口，WebView 画不到窗口外面，所以「浮在软件外面右侧」只能是第二个窗口。
   * 中文：点开卡片先问壳层能不能开窗（detail_open）：能就把资料 HTML 推过去、
   * 帧流转发过去、窗内浮层整个隐藏；不能（最大化 / 屏幕右侧放不下）就回退窗内浮层。
   * 注意画面必须走帧流：本地 GL 不会产生 JPEG，小窗那边就没画面了。 */
  var detailWin = false;      // 详情正显示在独立小窗里
  var detailPending = false;  // 正在开窗（这期间先别让本地 GL 抢台子）
  var detailBlocked = false;  // 本次打开已确认开不了（同一份详情不再反复重试）
  var detailLocal = true;     // 小窗自己用 WebGL 渲染（主页窗就不用再推帧了）
  var detailSig = '';         // 最近一次推给小窗的内容签名
  function pv3dBox(stage) { return stage && stage.querySelector('.dex-stage-thumb'); }

  function pvGlTick() {
    if (pv3d.mode !== 'gl') return;
    var now = performance.now();
    var dt = Math.min(.1, (now - pv3d.last) / 1000);
    pv3d.last = now;
    AW_RENDER.viewerFrame(dt);
    pv3d.raf = requestAnimationFrame(pvGlTick);
  }

  /* 试着在本窗建 WebGL。返回 false 就说明这条路走不通，调用方继续用帧流。
   * 注意先把 renderer 建在游离 canvas 上再挂进 DOM：失败时不动 DOM，帧流的 img 还在。 */
  function pvGlOpen(stage, specId, vary) {
    var box = pv3dBox(stage);
    if (!box || !window.AW_RENDER || !AW_RENDER.viewerAttach) return false;
    var cv = pv3d.canvas;
    if (!cv) { cv = document.createElement('canvas'); cv.className = 'pv-gl'; pv3d.canvas = cv; }
    try { AW_RENDER.viewerAttach(cv); } catch (e) { dlog('local gl fail: ' + e); return false; }
    if (!AW_RENDER.viewerReady()) return false;
    box.innerHTML = '';
    box.appendChild(cv);
    AW_RENDER.viewerShow(specId, vary);
    pv3d.mode = 'gl';
    pv3d.last = performance.now();
    pv3d.raf = requestAnimationFrame(pvGlTick);
    return true;
  }

  function pv3dOpen(stage, specId, poster, fallback, vary) {
    if (!stage || !specId) return;
    /* 小窗自己用 WebGL 渲染时，主页窗这边什么都不用做（连帧流都不起） */
    if (detailWin && detailLocal) return;
    /* 详情显示在独立小窗里时只能走帧流：本地 GL 渲在主页窗里，小窗那边拿不到画面。
     * 这一个变量把下面三条「快路 + 本地 GL」全挡掉：同台同品种的已就绪快路、
     * 同台换品种的换模型快路、以及后面那个 GL 探测。 */
    var forceStream = detailWin || detailPending;
    var vkey = varyKey(vary);
    /* 同种不同个体（品相/健康不同）长得不一样，所以「同一个品种」不再等于「不用重建」 */
    if (pv3d.on && pv3d.owner === stage && pv3d.spec === specId &&
      (pv3d.vkey || '') === vkey && !forceStream) return;
    /* 同一个台子换品种/换个个体、本地渲染又已就绪：直接换模型，不必重建 */
    if (pv3d.on && pv3d.owner === stage && pv3d.mode === 'gl' && !forceStream) {
      pv3d.spec = specId; pv3d.vkey = vkey;
      AW_RENDER.viewerShow(specId, vary);
      return;
    }
    pv3dClose(pv3d.owner);                    // 换台子先把上一个停掉
    var box = pv3dBox(stage);
    if (box) {
      /* decoding=async：帧流每 30ms 换一次 src，同步解码会把主页主线程拖住 */
      box.innerHTML = poster
        ? '<img src="' + poster + '" decoding="async" onerror="this.remove()">'
        : '<span class="pv-emoji">' + (fallback || '') + '</span>';
    }
    pv3d.owner = stage; pv3d.spec = specId; pv3d.vkey = vkey; pv3d.on = true;
    sendStream(specId, vary);                 // 先起帧流：弹层立刻有画面，不等探测

    if (forceStream) return;               // 见函数开头：小窗要帧流，别去建 GL
    /* 上次试本地 GL 时卡死过 → 永久走帧流 */
    if (pvGlState() === 'probing') { pvGlSet('fail'); dlog('local gl: 上次尝试未完成，已降级为帧流'); }
    if (pvGlState() === 'fail') return;
    var known = pvGlState() === 'ok';         // 之前成功过：不用再等探测窗口
    pvGlSet('probing');
    pv3d.probeTimer = setTimeout(function () {
      pv3d.probeTimer = 0;
      if (!pv3d.on || pv3d.spec !== specId || pv3d.mode !== 'stream') return;
      /* 本地渲染接管：停掉主窗推流，把 GPU 收回来 */
      if (pvGlOpen(stage, specId, vary)) {
        pvGlSet('ok');
        invoke('dexstream', null, 0);
        dlog('local gl: 启用（' + specId + '）');
      } else {
        pvGlSet('fail');
        dlog('local gl: 建不起来，继续用帧流');
      }
    }, known ? 16 : 200);
  }
  /* 帧流方向是「主页 → 壳层 → 主窗」，命令只能带字符串，
   * 所以把个体外观参数编码成 'specId|r,g,b,sizeK,dull,gloss' 一起发过去 */
  function sendStream(specId, vary) {
    pv3d.mode = 'stream';
    invoke('dexstream', specId + (varyKey(vary) ? '|' + varyKey(vary) : ''), 1);
  }
  function pv3dClose(stage) {
    if (stage && pv3d.owner !== stage) return;
    if (!pv3d.on) return;
    pv3d.on = false; pv3d.owner = null; pv3d.spec = null; pv3d.vkey = '';
    if (pv3d.probeTimer) { clearTimeout(pv3d.probeTimer); pv3d.probeTimer = 0; }
    if (pv3d.mode === 'gl') {
      if (pv3d.raf) { cancelAnimationFrame(pv3d.raf); pv3d.raf = 0; }
      /* canvas 不销毁：renderer 绑着它，下次直接挂回去复用 */
      if (pv3d.canvas && pv3d.canvas.parentNode) pv3d.canvas.parentNode.removeChild(pv3d.canvas);
      pv3d.mode = 'stream';
    }
    invoke('dexstream', null, 0);
  }
  /* 主窗推来的 JPEG 帧：只写当前展示台，海报缩略图被首帧覆盖 */
  var detailFrameAt = 0;
  AW_DESKTOP.listen('dex-frame', function (e) {
    /* 同一帧顺手转给独立小窗（它自己不会渲染 3D）。二级转发要过一道 IPC，
     * 按 ~22fps 限流：面板才 400px 宽，再多帧也只是白烧 CPU 和带宽。 */
    if (detailWin && e.payload) {
      var nowF = performance.now();
      if (nowF - detailFrameAt > 45) {
        detailFrameAt = nowF;
        AW_DESKTOP.invoke('detail_frame', { url: e.payload });
      }
    }
    if (!pv3d.on || !pv3d.owner || pv3d.mode !== 'stream') return;
    var box = pv3dBox(pv3d.owner);
    var img = box && box.querySelector('img');
    if (!img) return;
    if (img.getAttribute('src') !== e.payload) img.src = e.payload;
  });  /* ---------- 独立详情小窗：内容同步 / 手势转发 / 回退 ---------- */

  /* 当前该推什么给独立小窗：商店选中的品种，或居民选中的个体。
   * 没选中、或者当前不在那个 tab 上，就返回 null（小窗应该收起）。 */
  function detailPayload() {
    if (tab === 'residents' && selRes) {
      var r = (S.residents || []).find(function (o) { return o.id === selRes; });
      if (!r) return null;
      var rsp = D.get(r.specId);
      return {
        kind: 'res', specId: r.specId, title: r.name,
        html: $('hfBody').innerHTML,
        thumb: thumbOf(rsp) || r.thumb || '',
        emoji: r.kind === 'plant' ? '🌿' : r.kind === 'invert' ? '🐌' : '🐟',
        vary: individualVary(r)          // 小窗自己渲 3D 时要按个体上色
      };
    }
    if (tab === 'shop' && shopSelG != null && shopSelId) {
      var sp = D.get(shopSelId);
      if (!sp) return null;
      return {
        kind: 'shop', specId: shopSelId, title: sp.name,
        html: $('sfBody').innerHTML,
        thumb: thumbOf(sp) || '',
        emoji: sp.kind === 'plant' ? '🌿' : sp.kind === 'invert' ? '🐌' : '🐟',
        vary: null                       // 商店是品种级，不分个体
      };
    }
    return null;
  }

  /* 窗内浮层重画一次（独立小窗开不成时用，这时允许重新尝试本地 GL） */
  function rerenderActiveFloat() {
    if (tab === 'residents' && selRes) { resSig = ''; renderResidents(); renderFloat(); }
    else if (tab === 'shop' && shopSelG != null) renderShopDetail(true);
  }

  function openDetailWin(p, sig) {
    detailPending = true;
    detailSig = sig;            // 立刻记住：同一次渲染里再调 syncDetail 不会重复开窗
    document.documentElement.classList.add('detail-pending');
    AW_DESKTOP.invoke('detail_open', { payload: p }).then(function (r) {
      detailPending = false;
      document.documentElement.classList.remove('detail-pending');
      if (r && r.ok) {
        detailWin = true;
        document.documentElement.classList.add('detail-out');
        dlog('detail window: 已开在窗口右侧');
      } else {
        /* 最大化 / 屏幕右边放不下：回退窗内浮层。这一次允许本地 GL，画质更好 */
        detailWin = false;
        detailBlocked = true;
        document.documentElement.classList.remove('detail-out');
        dlog('detail window: 开不了（' + ((r && r.why) || '?') + '），回退窗内浮层');
        rerenderActiveFloat();
      }
    }).catch(function () {
      detailPending = false;
      detailBlocked = true;
      document.documentElement.classList.remove('detail-pending', 'detail-out');
    });
  }

  function closeDetailWin(clearSel) {
    if (detailWin) AW_DESKTOP.invoke('detail_close');
    detailWin = false; detailPending = false; detailSig = '';
    detailBlocked = false; detailLocal = true;   // 下次开窗重新问一遍
    document.documentElement.classList.remove('detail-out', 'detail-pending');
    if (clearSel) {
      if (selRes) { selRes = null; renderFloat(); }
      if (shopSelG != null) closeShopDetail();
      renderResidents();
    }
  }

  /* renderFloat / renderShopDetail 收尾都会调它：内容变了就推一份过去 */
  function syncDetail() {
    var p = detailPayload();
    if (!p) { if (detailWin || detailPending) closeDetailWin(false); return; }
    if (detailBlocked) return;
    var sig = p.kind + '|' + p.specId + '|' + p.html.length;
    if ((detailWin || detailPending) && sig === detailSig) return;
    openDetailWin(p, sig);
  }

  /* 小窗里的手势与按钮：全部回主页窗执行，小窗自己只是块显示面板 */
  AW_DESKTOP.listen('detail-act', function (e) {
    var p = e.payload || {}, a = p.act, d = p.data || {};
    if (a === 'orbit') {
      AW_DESKTOP._hotT = 0.55;                 // 拖动态 → 主窗每帧推流
      if (d.dx) invoke('dexrot', null, Math.round(d.dx));
      if (d.dy) invoke('dextilt', null, Math.round(d.dy));
      return;
    }
    if (a === 'zoom') { AW_DESKTOP._hotT = 0.55; invoke('dexzoom', null, d.d || 0); return; }
    if (a === 'close' || a === 'closed') { closeDetailWin(true); return; }
    /* 小窗报上来的 3D 通道：本地 GL 成功就别再推流，失败才走帧流 */
    if (a === 'gl') {
      detailLocal = true;
      pv3dClose(pv3d.owner);
      dlog('detail window: 本地 3D 接管，停掉推流');
      return;
    }
    if (a === 'need-frames') {
      detailLocal = false;
      dlog('detail window: 本地 3D 建不起来，改用帧流');
      rerenderActiveFloat();
      return;
    }
    if (a !== 'cmd') return;
    if (d.cmd === 'sell') { sellResident(d.id); return; }
    if (d.cmd === 'trim' || d.cmd === 'move') { invoke(d.cmd, d.id); return; }
    if (d.cmd === 'buy') { invoke('buy', shopSelId, shopCarpetOn ? 1 : 0); return; }
    if (d.cmd === 'var') {
      if (d.id !== shopSelId) { shopSelId = d.id; shopCarpetOn = false; renderShopDetail(true); }
      return;
    }
    if (d.cmd === 'carpet') { shopCarpetOn = !!d.v; renderShopDetail(false); return; }
  });

  /* 主页窗被最大化 → 壳层把详情窗收起来了，这边改回窗内浮层 */
  AW_DESKTOP.listen('detail-host-hidden', function () {
    if (!detailWin) return;
    detailWin = false; detailSig = '';
    document.documentElement.classList.remove('detail-out');
    rerenderActiveFloat();
  });

  /* 展示台手势：水平拖动 → 偏航，垂直拖动 → 俯仰，滚轮 → 缩放。
   * 位移积到整数像素、滚轮积满一格才回传，避免每帧一条 IPC。
   * 节流 14ms（≈70 条/秒）：主页这边要尽量贴着 pointermove 发，
   * 让主窗早一帧拿到角度——端到端延迟里命令排队占的比重最大。 */
  function bindStage(stage) {
    if (!stage || stage.__pvBound) return;
    stage.__pvBound = 1;
    var drag = null, accX = 0, accY = 0, accZ = 0, last = 0;
    /* 本地 WebGL 模式：render.js 的 viewerAttach 已经给画布绑了拖动/滚轮监听，
     * 这里必须完全让路，否则同一个手势会被处理两遍（角度翻倍）。
     * 也不能 setPointerCapture，那会把 pointermove 从画布手里抢过来。 */
    function glMode() { return pv3d.mode === 'gl'; }
    function flush() {
      var now = Date.now();
      if (now - last < 14) return;
      last = now;
      if (accX) { invoke('dexrot', null, Math.round(accX)); accX = 0; }
      if (accY) { invoke('dextilt', null, Math.round(accY)); accY = 0; }
    }
    stage.addEventListener('pointerdown', function (e) {
      if (glMode()) return;
      drag = { x: e.clientX, y: e.clientY };
      stage.classList.add('dragging');
      try { stage.setPointerCapture(e.pointerId); } catch (err) { }
    });
    stage.addEventListener('pointermove', function (e) {
      if (glMode() || !drag) return;
      accX += e.clientX - drag.x;
      accY += e.clientY - drag.y;
      drag.x = e.clientX; drag.y = e.clientY;
      flush();
    });
    function end() {
      if (glMode() || !drag) return;
      drag = null;
      stage.classList.remove('dragging');
      last = 0;
      flush();                            // 收尾把残余量一次发掉
    }
    stage.addEventListener('pointerup', end);
    stage.addEventListener('pointercancel', end);
    stage.addEventListener('wheel', function (e) {
      if (glMode()) return;                // 同上：交给画布自己的 wheel
      e.preventDefault();
      accZ += e.deltaY;
      while (Math.abs(accZ) >= 90) {       // 一格滚轮（100/120）≈ 一档缩放
        invoke('dexzoom', null, accZ > 0 ? 1 : -1);
        accZ -= accZ > 0 ? 90 : -90;
      }
    }, { passive: false });
  }
  function renderShopDetail(startStream) {
    var sp = shopSelId && D.get(shopSelId);
    if (!sp) { closeShopDetail(); return; }
    var members = shopMembers();
    var owned = kindCounts().bySpec[sp.id] || 0;
    var th = thumbOf(sp);
    var emoji = sp.kind === 'plant' ? '🌿' : sp.kind === 'invert' ? '🐌' : '🐟';
    var ownedTag = S.dex && S.dex.indexOf(sp.id) >= 0 ? '<span class="tag">已收录</span>' : '<span class="tag plain">未收录</span>';
    var can = !!(sp.breed && sp.breed.mode && sp.breed.mode !== 'none');
    var chips = '';
    if (members.length > 1) {
      chips += '<span class="chip-lab">品种</span>';
      members.forEach(function (m) {
        chips += '<button class="chip' + (m.id === shopSelId ? ' on' : '') + '" data-sfvar="' + m.id + '">' +
          esc(m.name.split('·').pop()) + '（' + m.price + ' 币）</button>';
      });
    }
    var carpetCtl = '';
    if (sp.carpetable && window.AW_SIM) {
      var cp = AW_SIM.carpetPlan({ tankDims: S.dims, tankSize: S.tank });
      carpetCtl = '<label class="shop-carpet"><input type="checkbox" id="sfCarpet"' + (shopCarpetOn ? ' checked' : '') + '> 铺满缸底 · ' + cp.n + ' 丛 / ' + AW_SIM.carpetPrice(sp, cp) + ' 币</label>';
    }
    var skills = skillList(sp);
    $('sfBody').innerHTML =
      '<div class="dex-head"><b>' + esc(sp.name) + '</b>' +
      (sp.latin ? '<i>' + esc(sp.latin) + '</i>' : '') + ownedTag +
      '<span class="dex-breed' + (can ? '' : ' no') + '">' + (can ? '可繁殖' : '不繁殖') + '</span></div>' +
      '<div class="tag-row">' + (sp.tags || []).map(function (t) { return '<span class="tag">' + esc(t) + '</span>'; }).join('') + '</div>' +
      '<p class="dex-desc">' + esc(sp.desc || '') + '</p>' +
      /* 品种选择 + 购买提到表格之前：商店的表格有十来行，按钮压在最下面要滚半天才能点 */
      (chips ? '<div class="chip-row hdf-chips hdf-chips-top">' + chips + '</div>' : '') +
      carpetCtl +
      '<div class="sf-foot"><span class="dex-price">参考价 <b>' + sp.price + '</b> 贝壳币 · <span id="sfOwned">' + (owned ? '缸内 ×' + owned : '缸内还没有') + '</span></span>' +
      '<button class="hc-btn sf-buy" id="sfBuy">购买' + (shopCarpetOn ? '（铺满缸底）' : '') + '</button></div>' +
      '<div class="dex-rows">' + dexRowsHTML(sp) + '</div>' +
      (skills.length ? '<div class="dex-skills">' + skills.map(function (s) { return '<span>' + esc(s) + '</span>'; }).join('') + '</div>' : '');
    /* 实时 3D：海报先顶一帧，主窗首帧到达后覆盖；换色型/鳍型会重启这一路流 */
    bindStage($('sfStage'));
    syncDetail();                          // 同上：先定形态，再开台子
    if (startStream) pv3dOpen($('sfStage'), sp.id, th, emoji);
  }
  /* 同步帧里只刷缸内数，不重建弹层（重建会闪海报、断帧流） */
  function refreshShopDetailCounts() {
    if ($('shopDetail').hidden || !shopSelId) return;
    var sp = D.get(shopSelId);
    if (!sp) return;
    var owned = kindCounts().bySpec[sp.id] || 0;
    var own = document.getElementById('sfOwned');
    if (own) own.textContent = owned ? '缸内 ×' + owned : '缸内还没有';
    syncDetail();                       // 独立小窗里的「缸内 ×N」跟着更新
  }
  $('sfBody').addEventListener('click', function (e) {
    var chip = e.target.closest('[data-sfvar]');
    if (chip) {
      var id = chip.getAttribute('data-sfvar');
      if (id !== shopSelId) {          // 换色型/鳍型：重启 3D 流展示新成员
        shopSelId = id;
        shopCarpetOn = false;
        renderShopDetail(true);
      }
      return;
    }
    if (e.target.closest('#sfBuy')) invoke('buy', shopSelId, shopCarpetOn ? 1 : 0);
  });
  $('sfBody').addEventListener('change', function (e) {
    if (e.target.id !== 'sfCarpet') return;
    shopCarpetOn = e.target.checked;
    var b = document.getElementById('sfBuy');
    if (b) b.textContent = shopCarpetOn ? '购买（铺满缸底）' : '购买';
  });
  /* 拖转 / 缩放由 bindStage($('sfStage')) 统一接管（见上方共享展示台） */
  $('shopDetailClose').addEventListener('click', closeShopDetail);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !$('shopDetail').hidden) closeShopDetail();
  });

  /* ---------- 居民（卡片网格：健康 + 寿命双进度条；点击弹详情浮窗） ---------- */
  var resKind = 'fish', selRes = null, resSig = '', pendingSell = {};
  function lifeColor(pct) {
    return pct >= 66 ? '#3f9d58' : pct >= 33 ? '#c28a2b' : '#b8452e';
  }
  /* 水草没有寿命概念：用「株高 / 成熟高度」进度条替代（鱼类仍显示寿命） */
  function plantMeter(r, lifePct) {
    if (r.kind !== 'plant') {
      return '<div class="res-meter"><small>寿命 ' + (r.ageDays || 0) + '/' + (r.life || '—') + ' 天</small>' +
        '<div class="res-bar"><i style="width:' + lifePct + '%;background:' + lifeColor(lifePct) + '"></i></div></div>';
    }
    var sp = D.get(r.specId);
    /* sizeCm 已经乘过 model.hMul（贴地型水草被压矮），成熟高度也要乘，否则进度条永远只有三成 */
    var mature = sp && sp.maxH ? sp.maxH * dexCmH() * ((sp.model && sp.model.hMul) || 1) : 0;
    var pct = mature ? Math.min(100, (r.sizeCm || 0) / mature * 100) : 0;
    return '<div class="res-meter"><small>株高 ' + (r.sizeCm || 0) + ' cm</small>' +
      '<div class="res-bar"><i style="width:' + pct.toFixed(0) + '%;background:#3f9d58"></i></div></div>';
  }
  /* 品相徽章：普通 / 优良 / 极品（阈值与 sim.qualityTier 一致，只做展示） */
  function qualityChip(r) {
    if (r.quality == null || !r.qTier) return '';
    var cls = r.quality >= 80 ? 'qt-top' : r.quality >= 55 ? 'qt-good' : 'qt-plain';
    return ' · <i class="res-q ' + cls + '" title="品相 ' + r.quality + ' / 100">' + r.qTier + ' ' + r.quality + '</i>';
  }
  var TEMPER_NAME = { bold: '胆大', timid: '胆小', calm: '温和' };

  function renderResidents() {
    var all = S.residents || [];
    /* 签名守卫（结构级：id+阶段）——hp/价格/年龄每 0.35s 都在变，
     * 之前的签名导致每次 sync 都重建 38 张卡（切换/滚动卡顿的根源）。
     * 另：tab 未激活时不重建 DOM。 */
    if (!document.querySelector('#ht-residents').classList.contains('active')) { renderFloat(); return; }
    var sig = all.map(function (r) { return r.id + ':' + r.stage; }).join('|') + '#' + resKind;
    if (sig === resSig) { renderFloat(); return; }
    resSig = sig;
    var list = all.filter(function (r) { return r.kind === resKind; });
    $('homeResCount').textContent = '共 ' + all.length + ' 位 · 当前 ' + list.length + ' 位';
    $('homeResList').innerHTML = list.map(function (r) {
      var emoji = r.kind === 'plant' ? '🌿' : r.kind === 'invert' ? '🐌' : '🐟';
      var th = thumbOf(D.get(r.specId)) || r.thumb;   // 色型从主窗传来的 thumb 是基础图，这里按 specId 覆写
      var iv = individualVary(r);
      /* 小图是品种级的共用 png，用 filter 把它压成「这一只」的样子：
       * 品相高更艳更亮，病弱/老年发灰，体长差用一点点缩放表示 */
      var imgStyle = iv ? (' style="filter:saturate(' + iv.sat.toFixed(2) + ') brightness(' + iv.bri.toFixed(2) +
        ');transform:scale(' + (0.97 + (iv.sizeK - 0.95) * 1.1).toFixed(3) + ')"') : '';
      var hp = Math.round(r.hp || 0);
      var lifePct = r.life ? Math.min(100, (r.ageDays || 0) / r.life * 100) : 0;
      return '<div class="res-card' + (selRes === r.id ? ' sel' : '') + '" data-res="' + r.id + '">' +
        '<div class="res-thumb">' + (th ? '<img src="' + th + '" loading="lazy"' + imgStyle + ' onerror="this.remove()">' : emoji) +
        '<span class="res-stage">' + r.stage + '</span></div>' +
        '<b class="res-name">' + r.name + (r.gen > 1 ? '<i class="res-gen">F' + r.gen + '</i>' : '') + '</b>' +
        '<small class="res-spec">' + r.spec + qualityChip(r) + '</small>' +
        '<div class="res-meter"><small>健康 ' + hp + '%</small>' +
        '<div class="res-bar"><i style="width:' + hp + '%;background:' + (hp >= 80 ? '#3f9d58' : hp >= 55 ? '#c28a2b' : '#b8452e') + '"></i></div></div>' +
        plantMeter(r, lifePct) +
        '<div class="res-foot"><span class="res-price">' + (r.price != null ? r.price + ' 币' : '—') + '</span>' +
        '<button class="hc-btn" data-sell="' + r.id + '">卖出</button></div>' +
        '</div>';
    }).join('') || '<div class="home-note">这个分类下暂时没有居民。</div>';
  }
  $('resSeg').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-k]');
    if (!b) return;
    resKind = b.getAttribute('data-k');
    selRes = null; renderFloat();
    Array.prototype.forEach.call($('resSeg').children, function (n) { n.classList.toggle('active', n === b); });
    renderResidents();
  });
  /* 卖出一条：列表按钮、窗内浮层、独立小窗三处共用同一份逻辑 */
  function sellResident(id) {
    if (!id || pendingSell[id]) return;
    /* 乐观移除 + 防重：同一条鱼只发一次卖出命令，立刻从列表拿掉卡片
     * （否则 sync 回填前的重复点击会打到已卖掉的 id，表现成「卖不出去」） */
    pendingSell[id] = 1;
    S.residents = S.residents.filter(function (o) { return o.id !== id; });
    if (selRes === id) selRes = null;
    resSig = ''; renderResidents(); renderFloat();
    invoke('sell', id);
  }
  $('homeResList').addEventListener('click', function (e) {
    var sell = e.target.closest('[data-sell]');
    if (sell) { sellResident(sell.getAttribute('data-sell')); return; }
    var card = e.target.closest('[data-res]');
    if (card) {
      detailBlocked = false;              // 用户新的一次打开：重新试一次独立小窗
      selRes = selRes === card.getAttribute('data-res') ? null : card.getAttribute('data-res');
      renderResidents(); renderFloat();
    }
  });
  $('homeFloatClose').addEventListener('click', function () { selRes = null; renderResidents(); renderFloat(); });
  $('homeFloat').addEventListener('click', function (e) {
    /* 放归已下线（生态分不再产出），这里只剩水草的修剪 / 挪一挪 */
    var t = e.target.closest('[data-trim],[data-move]');
    if (!t) return;
    invoke(t.hasAttribute('data-trim') ? 'trim' : 'move', t.getAttribute('data-trim') || t.getAttribute('data-move'));
  });

  /* 详情浮窗：主页窗口顶部居中悬浮
   * 鱼 / 螺虾 / 水草都用实时 3D 展示台（拖动旋转、滚轮缩放），不再贴静态图。 */
  function renderFloat() {
    var box = $('homeFloat');
    var r = selRes && (S.residents || []).find(function (o) { return o.id === selRes; });
    if (!r) { box.hidden = true; pv3dClose($('hfStage')); if (selRes) { selRes = null; renderResidents(); } return; }
    var sp = D.get(r.specId);
    var emoji = r.kind === 'plant' ? '🌿' : r.kind === 'invert' ? '🐌' : '🐟';
    var hp = Math.round(r.hp || 0);
    var lifePct = r.life ? Math.min(100, (r.ageDays || 0) / r.life * 100) : 0;
    var hfTh = thumbOf(sp) || r.thumb;
    $('hfBody').innerHTML =
      '<div class="hf-title"><b>' + esc(r.name) + '</b>' +
      '<small>' + esc(r.spec) + ' · <i>' + esc(r.latin) + '</i></small>' +
      '<span class="res-stage">' + r.stage + '</span></div>' +
      '<div class="hf-rows">' +
      /* 水草没有品相 / 性格，这一行只对鱼和螺虾出 */
      (r.kind === 'plant' ? '' :
        '<div>品相 <b>' + (r.quality != null ? r.quality : '—') + '</b>（' + (r.qTier || '—') + '） · 第 <b>' +
        (r.gen || 1) + '</b> 代 · 性格 <b>' + (TEMPER_NAME[r.temper] || '温和') + '</b></div>') +
      '<div>年龄 <b>' + (r.ageDays || 0) + '</b> 天' + (r.life ? '（寿命约 ' + r.life + ' 天）' : '') +
      ' · ' + (r.kind === 'plant' ? '株高' : '体长') + ' <b>' + (r.sizeCm != null ? r.sizeCm : '—') + '</b> cm · 估价 <b class="res-price">' + (r.price != null ? r.price + ' 币' : '—') + '</b></div>' +
      '<div class="hf-meter"><small>健康 ' + hp + '%</small>' +
      '<div class="res-bar"><i style="width:' + hp + '%;background:' + (hp >= 80 ? '#3f9d58' : hp >= 55 ? '#c28a2b' : '#b8452e') + '"></i></div></div>' +
      (r.kind !== 'plant' && r.life ? '<div class="hf-meter"><small>寿命进程 ' + lifePct.toFixed(0) + '%</small>' +
        '<div class="res-bar"><i style="width:' + lifePct + '%;background:' + lifeColor(lifePct) + '"></i></div></div>' : '') +
      '</div>' +
      '<div class="hf-actions">' +
      /* 水草保留修剪 / 挪一挪（摆位是造景动作）；鱼和螺虾只留卖出：
       * 挪一挪对会自己游的活体没意义，放归已整体下线（生态分不再产出）。 */
      (r.kind === 'plant' ? '<button class="hc-btn" data-trim="' + r.id + '">✂️ 修剪（+4 币）</button>' : '') +
      (r.kind === 'plant' ? '<button class="hc-btn" data-move="' + r.id + '">📍 挪一挪</button>' : '') +
      '<button class="hc-btn" data-sell="' + r.id + '">卖出这只</button></div>';
    box.hidden = false;
    bindStage($('hfStage'));
    /* 先决定「这一份详情用小窗还是窗内浮层」，再开展示台：
     * 小窗要的是帧流，先开本地 GL 再拆等于白建一个上下文。 */
    syncDetail();
    /* 个体外观：同一只鱼每次打开都一样（由 id 哈希 + 品相决定），不同个体不同 */
    if (sp) pv3dOpen($('hfStage'), r.specId, hfTh, emoji, individualVary(r));
  }


  /* ---------- 日志（磁盘文件，按类型分文件永久保存） ----------
   * 数据源不是 home-sync 的内存环，而是 Rust 的 log_read：
   *   logs/管家.log / 好消息.log / 警告.log / 坏消息.log / 信息.log
   * home-sync 只用来当「有新事件」的信号，600ms 防抖后重读文件。 */
  var logKind = 'all', logLimit = 30, logMore = 0;
  var logData = null;              // 文件里读出来的全部日志；null = 还没读过
  var logDir = '', logSig = '', logReloadTimer = 0, logLoading = false;

  function logActive() { return !!document.querySelector('#ht-log.active'); }

  function loadLogs() {
    if (!logActive()) return;
    /* 先用内存里最近 500 条垫一帧，避免读文件期间空白 */
    if (logData == null) { logData = (S.events || []).slice(); renderLogList(); }
    if (logLoading) return;
    logLoading = true;
    AW_DESKTOP.invoke('log_read', {}).then(function (res) {
      logLoading = false;
      if (res && Array.isArray(res.entries)) {
        logData = res.entries;
        logDir = res.dir || '';
        logMore = 0;
        renderLogList();
      } else {
        /* 旧壳没有 log_read：退回内存环，至少能看到最近的 */
        logDir = '';
        logData = (S.events || []).slice();
        renderLogList();
      }
    }).catch(function (e) {
      logLoading = false;
      dlog('log_read fail: ' + e);
      logData = (S.events || []).slice();
      renderLogList();
    });
  }

  function renderLog() {
    if (!logActive()) return;
    var ev = S.events || [];
    var sig = ev.length + ':' + (ev[0] ? (ev[0].n || 0) + '|' + ev[0].text : '');
    if (logData == null) { logData = ev.slice(); renderLogList(); }
    if (sig === logSig) return;
    logSig = sig;
    /* 新事件先并进当前列表，保证 0.6 秒内能看到；随后以文件为准重读 */
    if (logData) {
      var seen = {};
      logData.forEach(function (e) { seen[logKeyOf(e)] = 1; });
      var fresh = ev.filter(function (e) { return !seen[logKeyOf(e)]; });
      if (fresh.length) { logData = fresh.concat(logData); renderLogList(); }
    }
    clearTimeout(logReloadTimer);
    logReloadTimer = setTimeout(loadLogs, 600);
  }

  function logKeyOf(e) {
    return (e.day == null ? '' : e.day) + '|' + (e.time || '') + '|' + (e.text || '') + '|' + (e.type || '');
  }

  function renderLogList() {
    if (!logActive()) return;
    var all = logData || [];
    var list = all.filter(function (e) { return logKind === 'all' || e.type === logKind; });
    /* 「全部」按 200 条一批渐进渲染：文件里可能攒了几千条，一次全塞 DOM 会卡 */
    var shown = logLimit > 0 ? Math.min(logLimit, list.length) : Math.min(list.length, Math.max(200, logMore));
    var rows = list.slice(0, shown);
    $('homeLogCount').textContent = '命中 ' + list.length + ' / 共 ' + all.length + ' 条' +
      (shown < list.length ? ' · 已显示 ' + shown + ' 条' : '') +
      (logDir ? ' · 文件永久保存' : ' · 内存缓存');
    var html = rows.map(function (e) {
      return '<div class="hlog ' + (e.type || 'info') + '"><time>D' + (e.day != null ? e.day : '?') + ' ' +
        esc(e.time || '') + '</time><span>' + esc(e.text) + '</span></div>';
    }).join('');
    if (!html) html = '<div class="home-note">这个筛选下还没有日志。</div>';
    else if (shown < list.length) {
      html += '<div class="home-log-more"><button class="hc-btn" id="homeLogMore">再加载 200 条（已显示 ' +
        shown + ' / ' + list.length + '）</button></div>';
    }
    $('homeLogList').innerHTML = html;
    if ($('homeLogPath')) $('homeLogPath').textContent = logDir ? '日志目录：' + logDir + '（按类型分文件，永久保留）' : '';
  }

  $('logSeg').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-k]');
    if (!b) return;
    logKind = b.getAttribute('data-k');
    logMore = 0;
    Array.prototype.forEach.call($('logSeg').children, function (n) { n.classList.toggle('active', n === b); });
    renderLogList();
  });
  $('homeLogLimit').addEventListener('change', function (e) {
    logLimit = Number(e.target.value);
    logMore = 0;
    renderLogList();
  });
  $('homeLogList').addEventListener('click', function (e) {
    if (e.target && e.target.id === 'homeLogMore') {
      logMore = Math.max(200, logMore) + 200;
      renderLogList();
    }
  });
  /* 清空：删除全部日志文件 + 清主窗内存环。只有这个按钮会动文件。 */
  $('homeLogClear').addEventListener('click', function () {
    if (!window.confirm('清空全部日志文件？清空后无法恢复。')) return;
    logData = []; logMore = 0; S.events = []; logSig = '';
    renderLogList();
    invoke('clearevents');
    AW_DESKTOP.invoke('log_clear', {}).catch(function (e) {
      dlog('log_clear fail: ' + e);
      $('homeLogCount').textContent = '清空文件失败：' + (e && e.message ? e.message : e);
      loadLogs();
    });
  });

  /* ---------- 设备与管家 ---------- */
  var EQUIP = [['light', '水草灯'], ['filter', '过滤器'], ['heater', '加热棒'], ['air', '气泵']];
  var AUTOS = [['feed', '自动喂食'], ['water', '自动换水'], ['light', '日照自动开关灯'], ['air', '智能增氧'], ['temp', '恒温'], ['treat', '病鱼自动下药'], ['sell', '自动卖鱼（成体自动转出）'], ['trim', '自动修剪成熟水草']];
  var EQUIP_KEY = { light: 'lightOn', filter: 'filterOn', heater: 'heaterOn', air: 'airOn' };
  var setupSig = '';
  /* 结构签名只跟「装了哪些设备」有关：勾选状态在 sync 里就地刷，
   * 这样命令被拒（没装设备 / 被自动化接管）时勾选会在 0.35s 内回弹，
   * 而不是永远停在用户点出来的那个假状态上。 */
  function equipSig() {
    var e = S.equip || {};
    return EQUIP.map(function (x) { return e[x[0]] ? 1 : 0; }).join('');
  }
  function renderSetup() {
    var sig = equipSig();
    if (sig !== setupSig) {
      setupSig = sig;
      var eq = S.equip || {};
      $('homeEquip').innerHTML = EQUIP.map(function (e) {
        var installed = !!eq[e[0]];
        return '<div class="home-toggle-row"><label' + (installed ? '' : ' class="off"') + '>' +
          '<input type="checkbox" data-eq="' + e[0] + '"' + (installed ? '' : ' disabled') + '> ' + e[1] +
          '<small class="home-note" data-eqnote="' + e[0] + '">' + (installed ? '' : ' 未安装 · 去商店购买') + '</small>' +
          '</label></div>';
      }).join('');
      $('homeAuto').innerHTML = AUTOS.map(function (a) {
        return '<div class="home-toggle-row"><label><input type="checkbox" data-au="' + a[0] + '"> ' + a[1] + '</label></div>';
      }).join('');
    }
    var eq2 = S.equip || {};
    $('homeEquip').querySelectorAll('[data-eq]').forEach(function (cb) {
      var k = cb.getAttribute('data-eq');
      var installed = !!eq2[k];
      cb.disabled = !installed;
      cb.checked = installed && !!S[EQUIP_KEY[k]];
      /* 未安装文案 / 夜间熄灯提示就地刷新（每帧 0.35s 一次，变化慢，不必重建行）。
       * 日照自动化开着、灯灭、且当前是夜里时解释一句——否则看起来像「水草灯不会自动启用」。 */
      var note = cb.parentNode.querySelector('[data-eqnote]');
      if (note) {
        note.textContent = !installed ? ' 未安装 · 去商店购买'
          : (k === 'light' && !cb.checked && S.auto && S.auto.light && S.env && S.env.isDay === false
            ? ' 夜间 · 日照自动化熄灯中，清晨 6 点自动亮起'
            : '');
      }
    });
    $('homeAuto').querySelectorAll('[data-au]').forEach(function (cb) {
      cb.checked = !!(S.auto && S.auto[cb.getAttribute('data-au')]);
    });
  }
  $('homeEquip').addEventListener('change', function (e) {
    var t = e.target.closest('[data-eq]');
    if (t) invoke('toggle', t.getAttribute('data-eq'), t.checked ? 1 : 0);
  });
  $('homeAuto').addEventListener('change', function (e) {
    var t = e.target.closest('[data-au]');
    if (t) invoke('auto', t.getAttribute('data-au'), t.checked ? 1 : 0);
  });

  /* 自定义长宽高（与网页端设置一致：长 30–200 / 宽高 20–80），change 时应用 */
  var dimsEditing = false;
  ['homeDimL', 'homeDimW', 'homeDimH'].forEach(function (id, i) {
    var el = $(id);
    if (!el) return;
    el.addEventListener('input', function () {
      dimsEditing = true;
      $(['homeDimLv', 'homeDimWv', 'homeDimHv'][i]).textContent = el.value;
    });
    el.addEventListener('change', function () {
      dimsEditing = false;
      invoke('tankdims', [$('homeDimL').value, $('homeDimW').value, $('homeDimH').value].join(','));
    });
  });
  function renderDims() {
    if (dimsEditing || !S.dims) return;
    $('homeDimL').value = S.dims.l; $('homeDimLv').textContent = S.dims.l;
    $('homeDimW').value = S.dims.w; $('homeDimWv').textContent = S.dims.w;
    $('homeDimH').value = S.dims.h; $('homeDimHv').textContent = S.dims.h;
  }

  /* ---------- 成就 ---------- */
  var ACHS = [
    { ico: 'fish', name: '人丁兴旺', desc: '同时拥有的居民数量', tiers: [20, 45, 80], unit: '位',
      get: function () { return (S.residents || []).length; } },
    { ico: 'coin', name: '家财万贯', desc: '贝壳币存量', tiers: [20000, 100000, 500000], unit: '币',
      get: function () { return Math.floor(S.env.coins || 0); } },
    { ico: 'calendar', name: '细水长流', desc: '持续饲养天数', tiers: [100, 365, 1000], unit: '天',
      get: function () { return S.env.day || 0; } },
    { ico: 'food', name: '喂养达人', desc: '累计投喂次数', tiers: [200, 1000, 5000], unit: '次',
      get: function () { return S.stats.fed || 0; } },
    { ico: 'heart', name: '繁殖能手', desc: '累计繁殖出生', tiers: [50, 200, 1000], unit: '只',
      get: function () { return S.stats.births || 0; } },
    { ico: 'money', name: '贸易繁荣', desc: '累计卖出', tiers: [50, 200, 1000], unit: '只',
      get: function () { return S.stats.sold || 0; } },
    { ico: 'book', name: '博物学家', desc: '图鉴收录品种', tiers: [15, 30, 50], unit: '种',
      get: function () { return S.dexCount || 0; } },
    { ico: 'cure', name: '妙手回春', desc: '累计治愈病鱼', tiers: [20, 80, 250], unit: '次',
      get: function () { return S.stats.cured || 0; } },
    { ico: 'refresh', name: '勤于打理', desc: '累计换水次数', tiers: [40, 150, 500], unit: '次',
      get: function () { return S.stats.changes || 0; } },
    { ico: 'scissors', name: '园艺师傅', desc: '累计修剪水草', tiers: [40, 150, 500], unit: '次',
      get: function () { return S.stats.trims || 0; } },
    { ico: 'shield', name: '生命守护', desc: '累计死亡数（越少越好，≤ 阈值达成）', tiers: [0, 1, 2], unit: '只以内', lower: true,
      get: function () { return S.stats.deaths || 0; } },
    { ico: 'water', name: '万物归流', desc: '累计放归自然的鱼', tiers: [10, 50, 200], unit: '条',
      get: function () { return S.stats.released || 0; } }
  ];
  function renderAch() {
    var done = 0, stars = 0;
    var html = ACHS.map(function (a) {
      var v = a.get() || 0;
      var lv = 0;
      for (var i = 0; i < a.tiers.length; i++) {
        if (a.lower ? v <= a.tiers[i] : v >= a.tiers[i]) lv = i + 1;
      }
      done += lv > 0 ? 1 : 0;
      stars += lv;
      var next = a.tiers[Math.min(lv, a.tiers.length - 1)];
      var prev = lv > 0 ? a.tiers[lv - 1] : 0;
      var pct = lv >= a.tiers.length ? 100 : Math.max(0, Math.min(100, (v - prev) / Math.max(1, next - prev) * 100));
      var tierTxt = lv >= a.tiers.length
        ? '全档达成 ★★★'
        : (lv > 0 ? '★'.repeat(lv) + '☆'.repeat(a.tiers.length - lv) + '  下一档 ' + next : '下一档 ' + next) + ' ' + a.unit;
      var barColor = lv >= a.tiers.length ? '#d9a72c' : (a.lower ? '#5fb3bd' : '#3f9d58');
      return '<div class="ach-card' + (lv > 0 ? ' done' : '') + '">' +
        '<div class="ach-ico">' + ico(a.ico, 36) + '</div>' +
        '<div class="ach-body"><b>' + a.name + '</b>' +
        '<small>' + a.desc + '</small>' +
        '<div class="ach-stars">' + (lv > 0 ? '★'.repeat(lv) + '<span>' + '☆'.repeat(a.tiers.length - lv) + '</span>' : '<span>' + '☆'.repeat(a.tiers.length) + '</span>') + '</div>' +
        '<div class="ach-prog"><b>' + v + '</b><span>/ ' + (a.lower ? '≤ ' + next : next + ' ' + a.unit) + '</span>' +
        '<div class="hm-bar"><i style="width:' + pct + '%;background:' + barColor + '"></i></div></div>' +
        '<small class="ach-tier">' + tierTxt + '</small></div></div>';
    }).join('');
    $('homeAchList').innerHTML = html;
    $('homeAchCount').textContent = '已点亮 ' + done + ' / ' + ACHS.length + ' 项成就 · 共 ' + stars + ' / ' + (ACHS.length * 3) + ' 星';
  }

  /* ---------- 主页 toast：托盘/主页操作结果（主窗同步过来） ---------- */
  var lastToastAt = 0, toastTimer2 = 0;
  function toastHome(text) {
    var el = $('homeToast');
    if (!el || !text) return;
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(toastTimer2);
    toastTimer2 = setTimeout(function () { el.classList.remove('show'); }, 2600);
  }
  function showHomeToast() {
    var t = S.toast;
    if (!t || t.at === lastToastAt) return;
    lastToastAt = t.at;
    toastHome(t.text);
  }

  /* ---------- 显示 ---------- */
  /* 显示器动态识别：壳层枚举后按数量生成选项（1 屏只有它自己，2+ 屏多「全部屏幕」） */
  var displays = [];
  function normDisplay(mode) {
    if (mode === 'left') return displays.length ? 'm0' : 'both';
    if (mode === 'right') return displays.length ? 'm' + (displays.length - 1) : 'both';
    return mode || 'both';
  }
  function renderDisplays() {
    var cur = normDisplay(S.display);
    var html = displays.length > 1
      ? '<button data-k="both"' + (cur === 'both' ? ' class="active"' : '') + '>全部屏幕</button>'
      : '';
    displays.forEach(function (d) {
      var key = 'm' + d.index;
      html += '<button data-k="' + key + '"' + (cur === key ? ' class="active"' : '') + '>屏幕 ' + (d.index + 1) +
        ' <small>' + d.w + '×' + d.h + '</small></button>';
    });
    $('homeDisplaySeg').innerHTML = html || '<span class="home-note">未识别到显示器</span>';
  }
  AW_DESKTOP.invoke('list_displays', {}).then(function (list) {
    displays = list || [];
    renderDisplays();
  }).catch(function () { });
  $('homeDisplaySeg').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-k]');
    if (!b) return;
    S.display = b.getAttribute('data-k');    // 与展示方案一致：先反显再下发
    renderDisplay();
    invoke('display', S.display);
  });
  $('homeBright').addEventListener('input', function (e) {
    var v = Number(e.target.value);
    $('homeBrightVal').textContent = (v / 10).toFixed(1) + '×';
    invoke('brightness', null, v);
  });
  $('homeSchemeSeg').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-k]');
    if (!b) return;
    /* 先就地反显，再发命令：主窗要转一圈（desk-cmd → 应用 → home-sync）才回来，
     * 只靠回报的话点击后有明显延迟，看着像没点中。 */
    S.scheme = b.getAttribute('data-k');
    renderScheme();
    invoke('scheme', S.scheme);
  });
  function renderScheme() {
    Array.prototype.forEach.call($('homeSchemeSeg').children, function (n) {
      n.classList.toggle('active', n.getAttribute('data-k') === S.scheme);
    });
  }
  $('homeNoDim').addEventListener('change', function (e) {
    invoke('nodim', null, e.target.checked ? 1 : 0);
  });
  $('homePerfSeg').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-k]');
    if (!b) return;
    S.perf = Number(b.getAttribute('data-k'));
    Array.prototype.forEach.call($('homePerfSeg').children, function (n) { n.classList.toggle('active', n === b); });
    invoke('perf', null, S.perf);
  });
  $('homeCoverFreeze').addEventListener('change', function (e) {
    invoke('cover', null, e.target.checked ? 1 : 0);
  });
  /* 弹层 3D 走本窗渲染还是主窗推流：结果存在 localStorage，这里只做显示和重置 */
  /* 详情 3D 现在有两个渲染者：独立小窗（aw.float.gl）和窗内回退浮层（aw.dex.gl）。
   * 状态行两个都报，别让人以为「本窗 3D 已启用」而实际走的是小窗。 */
  function floatGlState() {
    try { return localStorage.getItem('aw.float.gl') || ''; } catch (e) { return 'fail'; }
  }
  function renderDexGlState() {
    var el = $('homeDexGlState');
    if (!el) return;
    var st = pvGlState(), ft = floatGlState();
    var txt = function (v, where) {
      return v === 'ok' ? where + '：已启用（拖动跟手）'
        : v === 'fail' ? where + '：已回退为主窗推流'
          : v === 'probing' ? where + '：上次尝试中断，已回退'
            : where + '：下次打开时自动尝试';
    };
    el.textContent = txt(ft, '小窗 3D') + ' · ' + txt(st, '窗内 3D');
  }
  if ($('homeDexGlReset')) $('homeDexGlReset').addEventListener('click', function () {
    pvGlSet('');                       // 清掉 ok/fail/probing，下次打开弹层重新试
    try { localStorage.removeItem('aw.float.gl'); } catch (e) { }
    if (pv3d.mode === 'gl') pv3dClose(pv3d.owner);
    renderDexGlState();
    toastHome('已重置，重开弹层时会再试一次 3D');
  });
  function renderDisplay() {
    var cur = normDisplay(S.display);
    Array.prototype.forEach.call($('homeDisplaySeg').children, function (n) {
      n.classList.toggle('active', n.getAttribute('data-k') === cur);
    });
    Array.prototype.forEach.call($('homePerfSeg').children, function (n) {
      n.classList.toggle('active', Number(n.getAttribute('data-k')) === S.perf);
    });
    if (String($('homeBright').value) !== String(S.brightness)) {
      $('homeBright').value = S.brightness;
      $('homeBrightVal').textContent = (S.brightness / 10).toFixed(1) + '×';
    }
    if ($('homeNoDim')) $('homeNoDim').checked = !!S.nodim;
    if ($('homeCoverFreeze')) $('homeCoverFreeze').checked = S.coverFreeze !== false;
    renderScheme();
    renderDexGlState();
  }

  /* ---------- 主窗状态同步 ---------- */
  AW_DESKTOP.listen('home-sync', function (e) {
    var p = e.payload || {};
    S.paused = !!p.paused; S.speed = p.speed || 1;
    S.lightOn = !!p.lightOn; S.filterOn = !!p.filterOn; S.airOn = !!p.airOn; S.heaterOn = !!p.heaterOn;
    /* 老壳（没回传 equip）按"都装了"处理，别把开关全禁掉 */
    S.equip = p.equip || { light: true, filter: true, heater: true, air: true };
    S.auto = p.auto || {}; S.tank = p.tank || 'huge';
    if (p.dims) S.dims = p.dims;
    S.residents = p.residents || []; S.events = p.events || []; S.env = p.env || {};
    S.stats = p.stats || {}; S.dexCount = p.dexCount || 0;
    S.dex = p.dex || [];          /* 已收录的品种 id 列表：图鉴详情的「已收录」角标 */
    S.brightness = p.brightness || 15; S.display = p.display || 'both'; S.perf = p.perf || 30;
    S.nodim = !!p.nodim; S.scheme = p.scheme || 'standard'; S.toast = p.toast || null;
    S.coverFreeze = p.coverFreeze !== false;   // 老主窗不回传这项：按默认（开）显示
    S.breedFree = !!p.breedFree;
    S.breedMode = p.breedMode || (p.breedFree ? 'free' : 'natural');
    S.breed = p.breed || null;
    S.week = p.week || null;
    S.eco = p.eco || 0;
    renderOverview(); renderShop(); renderResidents(); renderDims(); renderLog(); renderAch(); renderDisplay(); renderSetup();
    showHomeToast();
  });

  renderOverview(); renderShop(); renderResidents(); renderSetup(); renderDims(); renderDisplay();
  dlog('home ui ready');

  /* 页脚版本号：与壳（tauri.conf.json / Cargo.toml）同源；拿不到就留空 */
  AW_DESKTOP.invoke('app_version', {}).then(function (v) {
    if (v) $('homeVersion').textContent = '澄屿 v' + v + ' · ';
  }).catch(function () { });

  /* ?dex=<id>：打开即展示某品种的详情浮窗（调试与深链入口） */
  var m = /[?&]dex=([\w-]+)/.exec(location.search);
  if (m && D.get(m[1])) {
    document.querySelector('#homeNav button[data-tab="shop"]').click();
    openShopDetail(groupOf(m[1]));
  }
})();
