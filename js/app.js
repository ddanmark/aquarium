/* 澄屿 · 3D 生态水族箱 —— 界面与交互 */
(function () {
  'use strict';
  var D = window.AW_DATA, SIM = window.AW_SIM, R = window.AW_RENDER;
  var $ = function (id) { return document.getElementById(id); };
  var state, shopTab = 'fish', shopQuery = '', dexQuery = '', iconCache = {}, searchCache = {}, lastSig = '', lastLogKey = '', lastTopKey = null;
  var lastFrame = performance.now(), uiClock = 0, saveClock = 0, toastTimer = null, lastView = '', lastDetailKey = '';
  var rafSeq = 1;                 // rAF 链序号（看门狗重启时自增，作废旧回调）

  /* 事件落盘：桌面壳里追加到安装目录 logs/<类型>.log（Rust 侧分文件）。
   * 网页版没有 AW_DESKTOP，静默跳过。 */
  function logToFile(ev) {
    if (!ev || !window.AW_DESKTOP || !AW_DESKTOP.desk) return;
    try {
      AW_DESKTOP.invoke('log_append', {
        entry: {
          t: Date.now(), day: ev.day, time: ev.time,
          type: ev.type || 'info', text: ev.text
        }
      }).catch(function () { });
    } catch (e) { }
  }

  var TABS = {
    fish: D.fish.filter(function (s) { return !s.hideInShop && s.model; }),
    plant: D.plants,
    invert: D.inverts.filter(function (s) { return s.model; }),
    gear: D.gear.filter(function (g) { return !g.decor; }),   // 沉木 / 青龙石搬去造景 tab
    decor: D.decor
  };
  var shopPick = {};   // 每个品种当前选中的色型/鳍型索引
  var shopCarpet = {}; // 可铺满缸底的前景草：每个品种是否勾了「铺满缸底」
  var HINTS = {
    fish: '分层是关键：浮料给上层鱼，沉料给底层鱼。斗鱼有强领域性，别和另一只斗鱼同缸。',
    plant: '阴性草（水榕、莫斯）低光也能活，速生草（金鱼藻、浮萍）几天就长满，但会抢光。矮珍珠可以勾「铺满缸底」一次铺成草毯。',
    invert: '黑壳虾清理残饵，斑马螺啃食藻片，都是缸里的保洁员。',
    gear: '过滤建立硝化系统，加热棒稳定水温，灯强了水草长得快，气泵给高密度缸补氧。',
    decor: '沉木和青龙石按当前缸大小随机生成，每件的尺寸与形状都不同；切到「布景摆位」可逐件拖动。'
  };

  /* ---------- 搜索：中文 / 英文 / 全拼 / 拼音首字母 ---------- */
  /* 索引按 id 缓存：品种数据是静态的，没必要每次 render 都重拼一遍字符串。 */
  function searchOf(sp) {
    if (searchCache[sp.id]) return searchCache[sp.id];
    var parts = [sp.name, sp.latin || '', sp.en || '', sp.id,
      (sp.tags || []).join(' '), sp.tag || '', sp.desc || ''];
    return (searchCache[sp.id] = window.AW_PY.index(parts.join(' ')));
  }
  function filterList(list, q) {
    if (!q) return list;
    return list.filter(function (sp) { return window.AW_PY.match(searchOf(sp), q); });
  }
  function emptyHint(q) {
    return '<div class="empty-log">没有找到「' + esc(q) + '」相关的条目' +
      '<br><small>可试试中文名、英文名、全拼（chenmu）或首字母（cm）</small></div>';
  }

  function toast(msg) {
    var el = $('toast');
    el.textContent = msg; el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, 2100);
    /* 主页窗可见性更好，操作结果同步一份过去显示（home-sync 携带） */
    if (state) state._lastToast = { text: msg, at: Date.now() };
  }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (m) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]; }); }
  /* 大额数字加千位分隔：贝壳币不封顶后，六位以上不分隔很难读 */
  function fmtNum(n) { return String(Math.floor(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  function barColor(v, reverse) { var good = reverse ? 100 - v : v; return good > 65 ? '#48c79a' : good > 38 ? '#e8b34c' : '#ef7b6c'; }
  function result(r) { if (r && r.msg) toast(r.msg); return r; }
  /* 水草高度在模拟层是「占缸高的比例」，换算成厘米要按当前缸的实际高度：
   * 1 个 3D 单位 = cm / w 厘米，缸高 h 个单位即 cm * h / w 厘米。
   * 旧版写死 45（默认缸宽），换到 90cm 缸后株高数字就完全对不上了。 */
  function tankCmH() {
    var t = D.tank(state);
    return t.cm ? t.cm * t.h / t.w : 45;
  }
  /* 贴地型水草（矮珍珠 / 三角莫斯）的 GLB 被 tools/flatten_plant.py 压扁过，
   * model.hMul 是成熟视觉高度系数。图鉴 / 居民面板的 cm 数必须一起乘，
   * 否则会出现「图鉴写着成熟高度 6cm、缸里只有 2cm」的自相矛盾。 */
  function plantCm(sp, h) {
    return (h || 0) * tankCmH() * ((sp && sp.model && sp.model.hMul) || 1);
  }

  /* ---------- 3D 缩略图 ---------- */
  function iconURL(spec, w, h) {
    // 有外置模型的品种：缩略图直接用预渲染 PNG 的文件路径。
    // file:// 下把本地 PNG 画进 canvas 会污染画布，toDataURL 抛错导致图标空白，
    // 直路径的 <img> 在 http 与 file 下都可靠，也不再依赖 toDataURL。
    if (spec.model) {
      /* 共用基础品种 GLB 的培育品种（斗鱼·烈焰红 / 月光白）在展示台靠 shader
       * 双色重映射区分，列表静态图标则用 make_thumbs.py 派生的染色 PNG。
       * 独立 GLB 的品种（黑摩尔 / 大正三色 / 孔雀鱼礼服等）贴图自带正确颜色，不走这里。 */
      var baseId = spec.variantOf || spec.breedGroup;
      var bsp = baseId ? D.get(baseId) : null;
      if (spec.breedGroup && bsp && bsp.model && bsp.model.file === spec.model.file) {
        return 'models/thumbs/' + spec.model.file + '__' + spec.id + '.png' +
          (window.AW_MODEL_VER ? '?v=' + window.AW_MODEL_VER : '');
      }
      return 'models/thumbs/' + spec.model.file + '.png' +
        (window.AW_MODEL_VER ? '?v=' + window.AW_MODEL_VER : '');
    }
    // 有预渲染静态图的品种直接走图片，不必触发 WebGL 离屏渲染
    var hasStatic = spec.model && R && R.hasIcon && R.hasIcon(spec.model.file);
    // 缩略图缺失时先补画一张，否则会拿到占位空图并永久缓存
    if (!hasStatic && R && R.thumbState) {
      var st = R.thumbState(spec.id);
      if ((st === 'undefined' || st === 'null') && R.redrawThumb) R.redrawThumb(spec);
    }
    var key = spec.id + '_' + w + 'x' + h + '_' + (window.__thumbVer || 0);
    if (iconCache[key]) return iconCache[key];
    var cv = document.createElement('canvas');
    R.drawIcon(cv, spec, w, h);
    try { iconCache[key] = cv.toDataURL('image/png'); }
    catch (e) { iconCache[key] = ''; }
    return iconCache[key];
  }

  /* 色型/鳍型选择 → 变体品种 id；默认组合就是原品种 */
  function variantIdOf(sp, pick) {
    if (!sp.vColors && !sp.vFins) return sp.id;
    var ci = pick.color || 0, fi = pick.fin || 0;
    if (!ci && !fi) return sp.id;
    /* 与 species.js 的 buildVariants 保持一致：非默认组合一律带上色型段，
     * 即 base + '__' + 色型key + （非默认鳍时）'_' + 鳍key。
     * 之前漏了色型段，算成 zebra_lf，而实际 id 是 zebra__wild_lf，点击完全查不到。 */
    var cKey = sp.vColors ? (sp.vColors[ci] || sp.vColors[0]).key : 'std';
    var id = sp.id + '__' + cKey;
    if (sp.vFins && fi > 0) id += '_' + sp.vFins[fi].key;
    return id;
  }
  function chipRow(label, list, pick, axis, baseId) {
    if (!list || list.length < 2) return '';
    var html = '<div class="chip-row"><span class="chip-lab">' + label + '</span>';
    list.forEach(function (o, i) {
      html += '<button class="chip' + (i === (pick[axis] || 0) ? ' on' : '') + '" data-pick="' + baseId +
        '" data-axis="' + axis + '" data-i="' + i + '">' + esc(o.name) + '</button>';
    });
    return html + '</div>';
  }

  /* ---------- 商店 ---------- */
  function decorCount(sp) {
    return SIM.decorList(state, sp.id === 'driftwood' ? 'wood' : 'rock').length;
  }
  function renderShop() {
    // 有外置 3D 模型的品种排前面（sort 是稳定排序，同组内维持原顺序）
    var all = (TABS[shopTab] || []).slice().sort(function (x, y) {
      return (x.model ? 0 : 1) - (y.model ? 0 : 1);
    });
    var list = filterList(all, shopQuery);
    if (!list.length) {
      $('shopList').innerHTML = emptyHint(shopQuery);
      $('shopHint').textContent = HINTS[shopTab] || '';
      return;
    }
    $('shopList').innerHTML = list.map(function (sp) {
      var isDecor = !!sp.decor;
      var n = isDecor ? decorCount(sp) : 0;
      var owned = sp.kind === 'gear' && !isDecor && state.equipment[sp.id];
      var tags = (sp.tags || [sp.tag]).slice(0, 4).map(function (t, i) {
        return '<span class="tag' + (t.indexOf('强') >= 0 || t.indexOf('领域') >= 0 || t.indexOf('爆') >= 0 ? ' warn' : i > 2 ? ' plain' : '') + '">' + esc(t) + '</span>';
      }).join('');
      /* 适温不合的品种购物车里就打黄标：以前要买回来、看着健康条掉光才知道 */
      if (sp.temp && sp.kind !== 'plant') {
        var tfShop = tempFit(sp);
        if (tfShop && !tfShop.ok) {
          tags = '<span class="tag warn">适温 ' + sp.temp[0] + '–' + sp.temp[1] + '℃ · 缸内 ' +
            tfShop.t.toFixed(1) + '℃ ' + tfShop.dir + '</span>' + tags;
        }
      }
      if (sp.kind === 'gear') {
        if (isDecor) {
          tags += '<span class="tag' + (n ? '' : ' plain') + '">已摆 ' + n + ' / ' + SIM.decorMax + ' 件</span>';
        } else {
          var gOn = sp.id === 'filter' ? state.filterOn : sp.id === 'light' ? state.lightOn :
            sp.id === 'heater' ? state.heaterOn : sp.id === 'air' ? state.airOn :
              !!(state.decorOn && state.decorOn[sp.id]);
          tags += '<span class="tag' + (owned && gOn ? '' : ' plain') + '">' +
            (owned ? (gOn ? '运行中' : '已关闭') : '未安装') + '</span>';
        }
      }
      var chips = '';
      var buyId = sp.id, price = sp.price;
      if (sp.kind === 'fish' && (sp.vColors || sp.vFins)) {
        var pick = shopPick[sp.id] || (shopPick[sp.id] = { color: 0, fin: 0 });
        chips = chipRow('色型', sp.vColors, pick, 'color', sp.id) + chipRow('鳍型', sp.vFins, pick, 'fin', sp.id);
        buyId = variantIdOf(sp, pick);
        var vs = D.get(buyId);
        if (vs) price = vs.price;
      }
      var afford = state.coins >= price;
      /* 前景草「铺满缸底」：勾上后按整片草毯下单（丛数按缸体算，价格打折） */
      var carpetNote = '', carpetOn = false;
      if (sp.kind === 'plant' && sp.carpetable) {
        var cp = SIM.carpetPlan(state), cprice = SIM.carpetPrice(sp, cp);
        carpetOn = !!shopCarpet[sp.id];
        if (carpetOn) price = cprice;
        afford = state.coins >= price;
        carpetNote = '<label class="shop-carpet"><input type="checkbox" data-carpet="' + sp.id + '"' +
          (carpetOn ? ' checked' : '') + '> 铺满缸底（' + cp.n + ' 丛 · ' + cprice + ' 币）</label>';
      }
      var btn;
      if (isDecor) {
        /* 造景件可以反复购买：每次都由 addDecor 生成一件随机大小/形状的个体 */
        btn = '<button class="buy-btn" data-buy="' + buyId + '"' +
          (afford && n < SIM.decorMax ? '' : ' disabled') + '>' +
          (n ? '再添一件' : '添加一件') + '</button>';
      } else {
        btn = owned
          ? '<button class="buy-btn owned-btn" disabled>已安装</button>'
          : '<button class="buy-btn" data-buy="' + buyId + '"' + (afford ? '' : ' disabled') + '>' +
            (carpetOn ? '铺满缸底' : sp.kind === 'gear' ? '安装' : '入缸') + '</button>';
      }
      var sizeNote = '';
      if (isDecor && n) {
        var last = SIM.decorList(state, sp.id === 'driftwood' ? 'wood' : 'rock')[n - 1];
        sizeNote = '<div class="shop-size">最近一件约 ' + last.cm + ' cm · 随机造型</div>';
      }
      return '<div class="shop-card' + (owned ? ' owned' : '') + '">' +
        '<img class="shop-thumb" src="' + iconURL(sp, 66, 52) + '" alt="">' +
        '<div class="shop-info"><div class="shop-title"><b>' + esc(sp.name) + '</b>' +
        (sp.latin ? '<i>' + esc(sp.latin) + '</i>' : (sp.en ? '<i>' + esc(sp.en) + '</i>' : '')) + '</div>' +
        '<div class="tag-row">' + tags + '</div>' + chips +
        '<div class="shop-desc">' + esc(sp.desc) + '</div>' + sizeNote + carpetNote +
        '<div class="shop-buy"><span class="price">' + price + ' 币</span>' + btn + '</div></div></div>';
    }).join('');
    $('shopHint').textContent = HINTS[shopTab] || '';
  }

  /* ---------- 设备 / 指标 ---------- */
  var GEAR_LABELS = { light: '水草灯', filter: '过滤器', heater: '加热棒', air: '气泵', driftwood: '沉木', rocks: '石景' };
  function gearOn(k) {
    if (k === 'light') return !!state.lightOn;
    if (k === 'filter') return !!state.filterOn;
    if (k === 'heater') return !!state.heaterOn;
    if (k === 'air') return !!state.airOn;
    return !!(state.decorOn && state.decorOn[k]);
  }
  function renderGearBar() {
    var keys = ['light', 'filter', 'heater', 'air', 'driftwood', 'rocks'];
    var html = '<span class="gear-label">设备</span>';
    keys.forEach(function (k) {
      /* 沉木 / 青龙石在分类上已从设备独立成「造景」，工具条也用分隔标出来 */
      if (k === 'driftwood') html += '<span class="gear-sep"></span><span class="gear-label">造景</span>';
      var has = !!state.equipment[k], on = gearOn(k);
      html += '<button class="gear-btn ' + (has ? (on ? 'on' : '') : 'locked') + '" data-gear="' + k + '">' +
        '<span class="dot"></span>' + GEAR_LABELS[k] + (has ? (on ? ' 开' : ' 关') : ' +') + '</button>';
    });
    html += '<span class="gear-sep"></span><span class="gear-label">光强</span>' +
      '<select class="mini-select" id="lightLevel">' +
      '<option value="0.18">微光</option><option value="0.35">弱</option>' +
      '<option value="0.62">中</option><option value="1">强</option>' +
      '<option value="1.25">极强</option></select>' +
      '<span class="gear-label">水温</span>' +
      '<select class="mini-select" id="targetTemp" title="开着「恒温」时，管家会按缸内品种的适温覆盖这里的设定">' +
      '<option value="20">20℃</option><option value="22">22℃</option><option value="24">24℃</option>' +
      '<option value="26">26℃</option><option value="28">28℃</option><option value="30">30℃</option></select>';
    $('gearBar').innerHTML = html;
    $('lightLevel').value = String(state.lightLevel);
    syncTempSelect();
  }

  /* 把 targetTemp 回写到下拉框。恒温会在运行中改设定，档位表里没有的整数
   * （27℃ 这种）动态补一项，否则面板上显示的还是旧档位。 */
  function syncTempSelect() {
    var tsel = $('targetTemp');
    if (!tsel) return;
    var v = String(state.targetTemp), has = false;
    for (var i = 0; i < tsel.options.length; i++) if (tsel.options[i].value === v) has = true;
    if (!has) {
      var o = document.createElement('option');
      o.value = v; o.textContent = Math.round(state.targetTemp) + '℃';
      tsel.appendChild(o);
    }
    tsel.value = v;
  }

  function syncGearBar() {
    Array.prototype.forEach.call($('gearBar').querySelectorAll('[data-gear]'), function (b) {
      var k = b.getAttribute('data-gear'), has = !!state.equipment[k], on = gearOn(k);
      b.className = 'gear-btn ' + (has ? (on ? 'on' : '') : 'locked');
      b.innerHTML = '<span class="dot"></span>' + GEAR_LABELS[k] + (has ? (on ? ' 开' : ' 关') : ' +');
    });
    syncTempSelect();
  }

  /* 单只生物的适温对照：详情页与商店共用，文案只在这里生成一次。
   * 之前详情页只有「健康 %」，玩家看着健康从 90 掉到 0 也找不到原因。 */
  function tempFit(sp) {
    if (!sp || !sp.temp) return null;
    var t = state.temp || 0;
    var ok = t >= sp.temp[0] && t <= sp.temp[1];
    var dir = t < sp.temp[0] ? '偏低' : t > sp.temp[1] ? '偏高' : '';
    return { t: t, lo: sp.temp[0], hi: sp.temp[1], ok: ok, dir: dir,
      text: t.toFixed(1) + '℃ / ' + sp.temp[0] + '–' + sp.temp[1] + '℃' + (ok ? '' : ' · ' + dir) };
  }
  /* 图鉴里的适温直接和当前缸温对照，买之前就能看出这鱼养不养得 */
  function fitHint(sp) {
    var tf = tempFit(sp);
    if (!tf) return '';
    return tf.ok ? '（缸内 ' + tf.t.toFixed(1) + '℃ 合适）' : '（缸内 ' + tf.t.toFixed(1) + '℃ ' + tf.dir + '）';
  }
  /* 缸内的「共同适温」取自模拟层 tempPlan，避免 UI 和管家各算一套：
   * 冷热鱼混养时管家会保最娇贵的一种，环境卡也按那一只的区间显示。 */
  function tankTempRange() {
    var p = null;
    try { p = SIM.tempPlan(state); } catch (e) { }
    if (!p) return { lo: 22, hi: 28, note: '' };
    if (p.conflict) return { lo: p.keeper.temp[0], hi: p.keeper.temp[1], note: '（冷热混养，按' + p.keeper.name + '）' };
    return { lo: p.lo, hi: p.hi, note: '' };
  }

  function renderEnvGrid() {    var defs = [
      { k: 'water', n: '综合水质', note: '氨氮 / 硝酸盐 / 浑浊' },
      { k: 'oxygen', n: '溶氧', note: '水草光合与气泵供氧' },
      { k: 'temp', n: '水温', note: '各品种适温不同' },
      { k: 'load', n: '生物负载', note: '过滤 / 增氧 / 水草扩容' }
    ];
    $('envGrid').innerHTML = defs.map(function (d) {
      return '<div class="env-card" data-env="' + d.k + '"><div class="env-top"><span>' + d.n + '</span><b>--</b></div>' +
        '<div class="env-bar"><i style="width:0%"></i></div><div class="env-note">' + d.note + '</div></div>';
    }).join('');
  }

  function syncEnv(env) {
    /* 水温条按「缸内共同适温」打分：旧版写死以 24℃ 为满分基准，
     * 25℃ 养七彩照样满格绿色，等于告诉玩家一切正常。 */
    var tr = tankTempRange();
    var tempGap = env.temp < tr.lo ? tr.lo - env.temp : env.temp > tr.hi ? env.temp - tr.hi : 0;
    var tempScore = tempGap ? Math.max(8, 100 - tempGap * 24) : 100;
    var vals = {
      water: { v: env.water, txt: env.water + ' 分', w: env.water, c: barColor(env.water), note: '氨 ' + env.ammonia + ' · 硝酸盐 ' + env.nitrate },
      oxygen: { v: env.oxygen, txt: env.oxygen + '%', w: env.oxygen, c: barColor(env.oxygen), note: env.oxygen < 40 ? '偏低：鱼会浮头' : '水面交换 + 光合产氧' },
      temp: { v: env.temp, txt: env.temp.toFixed(1) + '℃', w: tempScore, c: barColor(tempScore), warn: tempGap > 0,
        /* 卡片只有一行（9.5px + ellipsis），先说结论再给区间；冷热混养的取舍放 title */
        note: (tempGap ? (env.temp < tr.lo ? '偏低' : '偏高') + ' · 应 ' : '适温 ') +
          tr.lo + '–' + tr.hi + '℃' + (state.heaterOn ? ' · 加热 ' + state.targetTemp + '℃' : ' · 随室温'),
        full: '当前 ' + env.temp.toFixed(1) + '℃，缸内适温 ' + tr.lo + '–' + tr.hi + '℃' +
          (state.heaterOn ? '，加热棒设定 ' + state.targetTemp + '℃' : '，加热棒未开') + tr.note },
      load: { v: env.load, txt: env.load.toFixed(1) + '/' + env.capacity.toFixed(0), w: env.load / env.capacity * 100, c: barColor(100 - env.load / env.capacity * 90), note: env.load > env.capacity ? '超载！先扩容或减密' : '过滤 / 水草决定容量' }
    };
    Array.prototype.forEach.call($('envGrid').children, function (card) {
      var k = card.getAttribute('data-env'), o = vals[k];
      card.querySelector('b').textContent = o.txt;
      var i = card.querySelector('.env-bar i');
      i.style.width = Math.max(2, Math.min(100, o.w)) + '%'; i.style.background = o.c;
      var note = card.querySelector('.env-note');
      note.textContent = o.note;
      note.title = o.full || '';
      note.style.color = (k === 'load' && o.v > env.capacity) ||
        (k === 'oxygen' && o.v < 40) || (k === 'temp' && o.warn) ? '#ffc98c' : '';
    });
  }

  /* ---------- 居民 / 详情 / 日志 ---------- */
  function residentSig() {
    return state.creatures.map(function (c) {
      return c.id + ':' + D.stageOf(c) + ':' + (c.name || '') + ':' + (c.disease || 0);
    }).join('|') + '#' + state.selected;
  }

  function renderResidents() {
    $('residentList').innerHTML = state.creatures.map(function (c) {
      var sp = D.get(c.specId), stage = D.stageOf(c);
      var sub = c.kind === 'plant' ? '株高 ' + Math.round(plantCm(sp, c.h)) + 'cm · 第 ' + Math.floor(c.ageDays) + ' 天'
        : c.sizeCm.toFixed(1) + 'cm · 第 ' + Math.floor(c.ageDays) + ' 天';
      var hp = Math.round(c.health * 100);
      var display = c.name ? esc(c.name) : esc(sp.name);
      var species = c.name ? esc(sp.name) + ' · ' : '';
      var flags = (c.disease ? '<span class="sick-tag">' + (c.disease >= 2 ? '重症' : '患病') + '</span>' : '') +
        (stage === '老年' ? '<span class="age-tag">老年</span>' : '');
      return '<div class="resident' + (state.selected === c.id ? ' sel' : '') + '" data-id="' + c.id + '">' +
        '<img src="' + iconURL(sp, 44, 31) + '" alt="" width="44" height="31">' +
        '<div class="res-info"><div class="res-name">' + display + '<em>' + stage + '</em>' + flags + '</div>' +
        '<div class="res-sub">' + species + sub + ' · ' + esc(c.behavior || '安顿中') + '</div></div>' +
        '<div class="res-hp"><small>' + hp + '%</small><i><b style="width:' + hp + '%;background:' + barColor(hp) + '"></b></i></div></div>';
    }).join('') || '<div class="empty-log">缸里空空的，去左边挑几位成员吧。</div>';
    $('residentCount').textContent = state.creatures.length + ' 位';
  }

  function syncResidentText() {
    Array.prototype.forEach.call($('residentList').children, function (row) {
      var id = row.getAttribute('data-id');
      if (!id) return;
      var c = SIM.find(state, id), sp = c && D.get(c.specId);
      if (!c || !sp) return;
      var sub = c.kind === 'plant' ? '株高 ' + Math.round(plantCm(sp, c.h)) + 'cm · 第 ' + Math.floor(c.ageDays) + ' 天'
        : c.sizeCm.toFixed(1) + 'cm · 第 ' + Math.floor(c.ageDays) + ' 天';
      var e = row.querySelector('.res-sub');
      if (e) e.textContent = sub + ' · ' + (c.behavior || '安顿中');
      var small = row.querySelector('.res-hp small'), b = row.querySelector('.res-hp b');
      var hp = Math.round(c.health * 100);
      if (small) small.textContent = hp + '%';
      if (b) { b.style.width = hp + '%'; b.style.background = barColor(hp); }
      var st = row.querySelector('.res-name em');
      if (st) st.textContent = D.stageOf(c);
    });
  }

  function row(k, v, key) { return '<div' + (key ? ' data-k="' + key + '"' : '') + '><span>' + k + '</span><b>' + esc(v) + '</b></div>'; }

  /* ---------- 图鉴 ---------- */
  var dexFilter = 'all', dexSel = null, dexPick = {};

  function dexPool() {
    /* 只收录基础品种：色型/鳍型变体不再单独占一行，
     * 改成选中后由展示台下方的芯片切换（否则同一条鱼会在列表里重复出现五六次）。 */
    var all = D.creatures.filter(function (sp) {
      return !sp.variantOf && (sp.kind === 'plant' || sp.model);
    });
    var list = dexFilter === 'all' ? all.slice() : all.filter(function (sp) { return sp.kind === dexFilter; });
    list = filterList(list, dexQuery);
    // 有外置 3D 模型的排前面（稳定排序，同组内维持原顺序）
    return list.sort(function (x, y) { return (x.model ? 0 : 1) - (y.model ? 0 : 1); });
  }
  function layerName(sp) {
    var m = (sp.layer[0] + sp.layer[1]) / 2;
    return m < .22 ? '上层' : m < .42 ? '中上层' : m < .62 ? '中层' : m < .82 ? '中下层' : '底层';
  }
  function dietNames(sp) {
    return (sp.diet || []).map(function (d) {
      var f = D.foods.filter(function (o) { return o.diet === d; })[0];
      return f ? f.name.replace(/饲料|颗粒|片/g, '') : d;
    }).join('、');
  }
  /* 不繁殖品种的原因（按 variantOf / breedGroup / id 归并，色型自动继承）。
   * 玩家最常问"为什么这条不能生"，与其说"没有设定"，不如把原因写出来。 */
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
    /* 把触发条件写出来：繁殖是「每日判定一次」，很多玩家以为买了就会生，
     * 其实还卡成体、同种条数、健康和水的分数。 */
    var need = b.mode === 'self' ? '' : ' · 同种 ≥2 条';
    return how + '（成体' + need + ' · 健康 >70% · 水质 >55 · 有富余负载）';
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
  function dexInfoHTML(sp) {
    var rows = '';
    if (sp.kind === 'fish') {
      rows += row('体型族', (D.bodyShapes[D.shapeOf(sp)] || {}).name || '—');
      rows += row('成体尺寸', sp.size[1] + ' – ' + sp.size[2] + ' cm');
      rows += row('寿命', '约 ' + Math.round(sp.lifespan / 28) + ' 个月（' + sp.lifespan + ' 模拟天）');
      rows += row('适温', sp.temp[0] + ' – ' + sp.temp[1] + ' ℃' + fitHint(sp));
      rows += row('活动水层', layerName(sp));
      rows += row('食性', dietNames(sp));
      rows += row('群游性', sp.schooling > .75 ? '强，成群才安心' : sp.schooling > .4 ? '中等' : sp.schooling > 0 ? '弱' : '独来独往');
      rows += row('繁殖', breedName(sp));
      rows += row('含氧需求', sp.oxygenNeed > .7 ? '高，需要好过滤或气泵' : sp.oxygenNeed > .45 ? '中等' : '低，耐低氧');
      rows += row('生物负载', sp.bioload >= 2 ? '大，需要大水体' : sp.bioload >= .8 ? '中等' : '小');
    } else if (sp.kind === 'plant') {
      rows += row('生长速度', sp.growth > .035 ? '速生，几天就见长' : sp.growth < .01 ? '极慢，一周动一点' : '中等');
      rows += row('成熟高度', Math.round(plantCm(sp, sp.maxH)) + ' cm');
      rows += row('需光', sp.lightNeed > .65 ? '强光（阳性草）' : sp.lightNeed > .35 ? '中光' : '低光可活（阴性草）');
      rows += row('需肥', sp.nutrientNeed > .7 ? '重肥，建议水草泥' : sp.nutrientNeed > .4 ? '中等' : '要求不高');
      rows += row('种法', sp.floating ? '漂浮水面，无需底砂' : sp.root ? '扎根底砂' : '绑在沉木/石上或随意放置');
      rows += row('功能', (sp.oxygen > .6 ? '产氧强 · ' : '') + (sp.uptake > .6 ? '吸硝酸盐强 · ' : '') + (sp.shade > .5 ? '会遮光' : '不遮光'));
    } else {
      rows += row('藻片', sp.algae > .6 ? '主食' : sp.algae > .25 ? '爱吃' : '偶尔吃');
      rows += row('清残饵', sp.leftover > .5 ? '在行' : sp.leftover > .15 ? '会顺手吃一点' : '基本不吃');
      rows += row('繁殖', breedName(sp));
      rows += row('寿命', '约 ' + Math.round(sp.lifespan / 28) + ' 个月');
      rows += row('适温', sp.temp[0] + ' – ' + sp.temp[1] + ' ℃' + fitHint(sp));
    }
    var skills = skillList(sp);
    var html = '<div class="dex-head"><b>' + esc(sp.name) + '</b>' +
      (sp.latin ? '<i>' + esc(sp.latin) + '</i>' : '') +
      (state.dex && state.dex[sp.id] ? '<span class="tag">已收录</span>' : '<span class="tag plain">未收录</span>') + '</div>' +
      '<div class="tag-row">' + (sp.tags || []).map(function (t) { return '<span class="tag">' + esc(t) + '</span>'; }).join('') + '</div>' +
      '<p class="dex-desc">' + esc(sp.desc || '') + '</p>' +
      '<div class="dex-rows">' + rows + '</div>' +
      (skills.length ? '<div class="dex-skills">' + skills.map(function (s) { return '<span>' + esc(s) + '</span>'; }).join('') + '</div>' : '') +
      '<div class="dex-price">参考价 <b>' + sp.price + '</b> 贝壳币</div>';
    return html;
  }
  /* 桌面壳的图鉴只弹「pvWrap」这个小窗（3D + 一行说明），完整资料卡（dexInfoHTML）
   * 走不到，所以繁殖与否必须单独写一条放在这里，否则玩家永远看不到这个信息。 */
  function pvInfoHTML(sp) {
    var bits = [];
    if (sp.kind === 'fish') {
      bits.push(layerName(sp));
      if (sp.size) bits.push('成体 ' + sp.size[1] + '–' + sp.size[2] + ' cm');
      if (sp.lifespan) bits.push('寿命约 ' + Math.round(sp.lifespan / 28) + ' 个月');
      if (sp.temp) bits.push(sp.temp[0] + '–' + sp.temp[1] + '℃');
    } else if (sp.kind === 'plant') {
      bits.push(sp.lightNeed > .65 ? '强光（阳性草）' : sp.lightNeed > .35 ? '中光' : '低光可活（阴性草）');
      if (sp.maxH) bits.push('成熟高 ' + Math.round(plantCm(sp, sp.maxH)) + ' cm');
      bits.push(sp.floating ? '漂浮水面' : sp.root ? '扎根底砂' : '绑沉木 / 石上');
    } else {
      bits.push(sp.algae > .6 ? '主食藻片' : sp.algae > .25 ? '爱吃藻片' : '偶尔吃藻片');
      if (sp.lifespan) bits.push('寿命约 ' + Math.round(sp.lifespan / 28) + ' 个月');
    }
    var line = '';
    if (sp.kind === 'fish' || sp.kind === 'invert') {
      var can = !!(sp.breed && sp.breed.mode && sp.breed.mode !== 'none');
      line = '<span class="pv-breed' + (can ? '' : ' no') + '">' + (can ? '可繁殖' : '不繁殖') + '</span>' +
        esc(can ? breedName(sp) : breedWhy(sp)) + '<br>';
    }
    return line + '<b>' + esc(sp.name) + '</b> · ' + bits.map(esc).join(' · ');
  }

  function dexVariantChips(sp) {
    if (sp.kind !== 'fish' || (!sp.vColors && !sp.vFins)) { $('dexVarChips').innerHTML = ''; return; }
    var pick = dexPick[sp.variantOf || sp.id] || (dexPick[sp.variantOf || sp.id] = { color: 0, fin: 0 });
    var base = sp.variantOf ? D.get(sp.variantOf) : sp;
    var html = '';
    if (base.vColors) {
      html += '<span class="chip-lab">色型</span>';
      base.vColors.forEach(function (c, i) {
        html += '<button class="chip' + (i === pick.color ? ' on' : '') + '" data-dexvar="color" data-i="' + i + '">' + esc(c.name) + '</button>';
      });
    }
    if (base.vFins) {
      html += '<span class="chip-lab">鳍型</span>';
      base.vFins.forEach(function (f, i) {
        html += '<button class="chip' + (i === pick.fin ? ' on' : '') + '" data-dexvar="fin" data-i="' + i + '">' + esc(f.name) + '</button>';
      });
    }
    $('dexVarChips').innerHTML = html;
  }
  /* 从某个变体反查它对应的色型/鳍型下标，这样从商店、居民卡跳进图鉴也能对上芯片 */
  function pickOfVariant(base, sp) {
    if (!sp || !sp.variantOf || !base || !base.vColors) return null;
    var fins = base.vFins || [];
    for (var ci = 0; ci < base.vColors.length; ci++) {
      for (var fi = 0; fi < Math.max(1, fins.length); fi++) {
        if (variantIdOf(base, { color: ci, fin: fi }) === sp.id) return { color: ci, fin: fi };
      }
    }
    return null;
  }
  function selectDex(id) {
    var sp0 = D.get(id);
    if (!sp0) return;
    var baseId = sp0.variantOf || sp0.id;
    var base = D.get(baseId) || sp0;
    dexSel = baseId;                       // 列表选中态永远落在基础品种上
    var pick = dexPick[baseId] || (dexPick[baseId] = { color: 0, fin: 0 });
    var pv = pickOfVariant(base, sp0);
    if (pv) { pick.color = pv.color; pick.fin = pv.fin; }
    var view = D.get(variantIdOf(base, pick)) || base;
    renderDexList();
    dexVariantChips(base);
    $('dexInfo').innerHTML = dexInfoHTML(view);
    R.viewerShow(view.id);
  }
  function renderDexList() {
    $('dexList').innerHTML = dexPool().map(function (sp) {
      var owned = state.dex && state.dex[sp.id];
      return '<div class="dex-item' + (dexSel === sp.id ? ' sel' : '') + '" data-dexid="' + sp.id + '">' +
        '<img src="' + iconURL(sp, 56, 42) + '" alt="" width="56" height="42">' +
        '<span>' + esc(sp.name) + (owned ? '<em class="own-dot" title="已收录"></em>' : '') +
        (sp.model ? '<i class="mdl-badge" title="外置 3D 模型">3D</i>' : '') + '</span></div>';
    }).join('') || emptyHint(dexQuery || '这个分类');
    var pool = dexPool();
    var owned = pool.filter(function (sp) { return state.dex && state.dex[sp.id]; }).length;
    $('dexCount').textContent = '已收录 ' + owned + ' / ' + pool.length + ' 种' +
      (dexQuery ? '（搜索结果）' : '');
  }
  function openDex() {
    R.viewerAttach($('dexCanvas'));
    if (!dexSel || !D.get(dexSel)) dexSel = D.fish[0].id;
    renderDexList();
    selectDex(dexSel);
    $('dexModal').hidden = false;
    R.viewerShow(dexSel);   // 弹窗展开后再刷新一次尺寸
  }

  /* 体重来自体长-体重关系 W = a·L^b；体型族决定截面轮廓 */
  function weightText(c) {
    var g = SIM.weight(c);
    if (!g) return '—';
    return g < 10 ? g.toFixed(1) + ' g' : Math.round(g) + ' g';
  }
  function shapeName(c) {
    var key = SIM.shapeOf(c), bs = D.bodyShapes && D.bodyShapes[key];
    return bs ? bs.name : '—';
  }

  function renderDetail() {
    var c = state.selected && SIM.find(state, state.selected);
    if (!c) {
      $('detailCard').innerHTML = '<div class="detail-empty">切到「观察点选」再点缸里的鱼，或在上面列表选一位成员，<br>就能看到它的习性、生长阶段、当前估价，还能给它取名。</div>';
      lastDetailKey = '';
      return;
    }
    var sp = D.get(c.specId), stage = D.stageOf(c);
    var key = c.id + '|' + stage + '|' + (c.disease || 0) + '|' + (c.name || '') + '|' + c.kind;
    if (key === lastDetailKey) { updateDetailValues(c, sp); return; }
    lastDetailKey = key;

    var tags = (sp.tags || [sp.tag] || []).map(function (t) { return '<span class="tag">' + esc(t) + '</span>'; }).join('');
    var rows = '';
    if (c.kind === 'plant') {
      rows += row('株高', Math.round(plantCm(sp, c.h)) + ' cm / ' + Math.round(plantCm(sp, sp.maxH)) + ' cm', 'size');
      rows += row('生长速度', sp.growth > .035 ? '速生' : sp.growth < .01 ? '极慢' : '中等');
      rows += row('需光', sp.lightNeed > .65 ? '强光' : sp.lightNeed > .35 ? '中光' : '低光可活');
      rows += row('黄化程度', Math.round(c.yellow * 100) + '%', 'yellow');
    } else {
      rows += row('体长', c.sizeCm.toFixed(1) + ' cm', 'size');
      rows += row('体重', weightText(c), 'weight');
      rows += row('体型', shapeName(c), 'shape');
      rows += row('年龄 / 寿命', Math.floor(c.ageDays) + ' / ' + Math.round(sp.lifespan) + ' 天', 'age');
      rows += row('饱食度', Math.round(c.hunger * 100) + '%', 'hunger');
      rows += row('健康', Math.round(c.health * 100) + '%', 'health');
      rows += row('状态', c.disease ? (c.disease >= 2 ? '重症' : '轻症') : '健康', 'disease');
      var tfD = tempFit(sp);
      if (tfD) rows += row('水温', tfD.text, 'temp');
    }
    var q = SIM.appraise(state, c);
    var nameVal = c.name ? esc(c.name) : '';
    $('detailCard').innerHTML =
      '<div class="detail-head"><b>' + (c.name ? esc(c.name) : esc(sp.name)) + '</b>' +
      '<span>' + esc(sp.name) + ' · ' + stage + '</span>' +
      (c.disease ? '<span class="sick-tag">' + (c.disease >= 2 ? '重症' : '患病') + '</span>' : '') +
      (stage === '老年' ? '<span class="age-tag">老年</span>' : '') + '</div>' +
      '<div class="detail-tags">' + tags + '</div><div class="detail-grid">' + rows + '</div>' +
      '<div class="detail-behavior">此刻：' + esc(c.behavior || '正在安顿') + '</div>' +
      '<div class="name-row"><input id="nameInput" maxlength="12" placeholder="给它取个名字" value="' + nameVal + '">' +
      '<button data-act="rename">命名</button></div>' +
      '<div class="sell-box"><div class="sell-info"><span>当前估价 · ' + q.season + '季</span>' +
      '<b>' + q.price + ' 币</b><small>' + q.stage + ' · 健康 ' + Math.round(c.health * 100) + '% · 行情 ' + Math.round(q.seasonF * 100) + '%</small></div>' +
      '<button data-act="sell">卖出</button></div>' +
      '<div class="detail-actions">' + (c.kind === 'plant' ? '<button data-act="trim">修剪（+4 币）</button>' : '') +
      '<button data-act="focus">切到点选模式</button></div>';
  }

  function updateDetailValues(c, sp) {
    var card = $('detailCard');
    var bh = card.querySelector('.detail-behavior');
    if (bh) bh.textContent = '此刻：' + (c.behavior || '正在安顿');
    Array.prototype.forEach.call(card.querySelectorAll('[data-k]'), function (r) {
      var k = r.getAttribute('data-k'), v = '';
      if (k === 'size') v = c.kind === 'plant' ? Math.round(plantCm(sp, c.h)) + ' cm / ' + Math.round(plantCm(sp, sp.maxH)) + ' cm' : c.sizeCm.toFixed(1) + ' cm';
      else if (k === 'weight') v = weightText(c);
      else if (k === 'shape') v = shapeName(c);
      else if (k === 'age') v = Math.floor(c.ageDays) + ' / ' + Math.round(sp.lifespan) + ' 天';
      else if (k === 'hunger') v = Math.round(c.hunger * 100) + '%';
      else if (k === 'health') v = Math.round(c.health * 100) + '%';
      else if (k === 'disease') v = c.disease ? (c.disease >= 2 ? '重症' : '轻症') : '健康';
      else if (k === 'temp') { var tfU = tempFit(sp); if (tfU) v = tfU.text; }
      else if (k === 'yellow') v = Math.round((c.yellow || 0) * 100) + '%';
      var b = r.querySelector('b');
      if (b) b.textContent = v;
    });
    var q = SIM.appraise(state, c);
    var price = card.querySelector('.sell-info b');
    var note = card.querySelector('.sell-info small');
    if (price) price.textContent = q.price + ' 币';
    if (note) note.textContent = q.stage + ' · 健康 ' + Math.round(c.health * 100) + '% · 行情 ' + Math.round(q.seasonF * 100) + '%';
  }

  /* 托盘菜单全量状态（v3：数据源供主页窗口消费） */
  function trayState() {
    var a = (state && state.auto) || {};
    function on(k) { return !!(a[k] && a[k].on); }
    var residents = ((state && state.creatures) || []).map(function (c) {
      var sp = D.get(c.specId) || {};
      var q = null;
      try { q = SIM.appraise(state, c); } catch (e) { }
      /* 水草没有体长/寿命概念：sizeCm 回报株高（占缸高的比例 × 缸高 cm），
       * life 置 0 让主页不渲染寿命条（此前水草寿命直接套鱼类数值，看着不对）。 */
      var tk = D.tank(state);
      var cmH = tk && tk.cm ? tk.cm * tk.h / tk.w : 45;
      return {
        id: c.id, name: D.displayName(c), spec: sp.name || '未知', kind: sp.kind, specId: c.specId,
        latin: sp.latin || '', stage: D.stageOf(c), hp: Math.round((c.health || 0) * 100),
        price: q ? q.price : null,
        ageDays: Math.round(c.ageDays || 0), life: sp.kind === 'plant' ? 0 : (sp.lifespan || 0),
        sizeCm: c.kind === 'plant' ? Math.round((c.h || 0) * cmH * ((sp.model && sp.model.hMul) || 1) * 10) / 10 : Math.round((c.sizeCm || 0) * 10) / 10,
        thumb: sp.model && sp.model.file ? 'models/thumbs/' + sp.model.file + '.png' : null,
        /* 品相 / 代数 / 性格：主页居民卡与详情浮窗展示，也决定售价（见 sim.appraise） */
        quality: q ? q.quality : null, qTier: q ? q.qualityTier : '',
        gen: c.gen || 1, temper: c.temper || 'calm'
      };
    });
    return {
      paused: !!(state && state.paused),
      speed: (state && state.speed) || 1,
      lightOn: !!(state && state.lightOn),
      filterOn: !!(state && state.filterOn),
      airOn: !!(state && state.airOn),
      heaterOn: !!(state && state.heaterOn),
      /* 设备是否已安装：管家页据此禁用未购设备的开关。
       * 之前只回传"开/关"状态，未安装的行点了没反应，看着像开关坏了。 */
      equip: {
        light: !!(state && state.equipment && state.equipment.light),
        filter: !!(state && state.equipment && state.equipment.filter),
        heater: !!(state && state.equipment && state.equipment.heater),
        air: !!(state && state.equipment && state.equipment.air)
      },
      auto: { feed: on('feed'), water: on('water'), light: on('light'), air: on('air'), treat: on('treat'), sell: on('sell'), trim: on('trim'), temp: on('temp') },
      tank: (state && state.tankSize) || 'huge',
      dims: (state && state.tankDims) || { l: 90, w: 30, h: 37 },
      eco: (state && state.eco) || 0,
      residents: residents
    };
  }

  /* 主页窗口同步载荷：模拟状态 + 环境指标 + 壳设置 */
  function homePayload() {
    var env = SIM.getEnv(state);
    var p = trayState();
    p.env = {
      day: state.day, time: env.time, coins: state.coins, season: env.season && env.season.name,
      water: env.water, ammonia: env.ammonia, nitrate: env.nitrate, oxygen: env.oxygen,
      temp: env.temp, light: env.light, isDay: env.isDay,
      load: state.loadNow != null ? Math.round(state.loadNow * 10) / 10 : null,
      capacity: state.capacityNow != null ? Math.round(state.capacityNow * 10) / 10 : null
    };
    p.stats = state.stats || {};
    p.dexCount = Object.keys(state.dex || {}).length;
    p.dex = Object.keys(state.dex || {});   /* 图鉴详情浮窗的「已收录」角标用 */
    /* 繁殖模式 + 状态行：主页据此渲染三档按钮和"为什么不生" */
    p.breedMode = state.breedMode || 'natural';
    p.breedFree = !!state.breedFree;        /* 派发字段：老主页还在读 */
    p.breed = SIM.breedStatus(state);
    p.eco = state.eco || 0;
    p.week = SIM.weekStats(state);
    p.toast = state._lastToast || null;
    p.events = (state.events || []).slice(0, 500).map(function (e) {
      return { n: e.n, day: e.day, time: e.time, text: e.text, type: e.type || 'info' };
    });
    p.brightness = state.deskBrightness || 15;
    p.nodim = !!state.deskNoDim;
    p.coverFreeze = state.deskCoverFreeze !== false;
    p.display = state.deskDisplay || 'both';
    p.perf = state.deskPerf || 30;
    p.scheme = state.deskScheme || 'standard';
    return p;
  }
  function broadcastHome() {
    /* 主页窗口不可见时零广播（壳层 home-vis 事件控制，省每 0.35s 全量序列化 IPC） */
    if (AW_DESKTOP.desk && AW_DESKTOP.homeVisible) AW_DESKTOP.emit('home-sync', homePayload());
  }

  function renderLog() {
    var key = state.events.length + ':' + (state.events[0] ? (state.events[0].n || 0) + '|' + state.events[0].text : '');
    if (key === lastLogKey) return;
    lastLogKey = key;
    /* v4：Windows 系统通知已移除，事件统一在主页「日志」tab 查看（home-sync 每 0.35s 推送） */
    $('logList').innerHTML = state.events.slice(0, 14).map(function (e) {
      return '<div class="log-item ' + (e.type || '') + '"><time>D' + e.day + ' ' + e.time + '</time><span>' + esc(e.text) + '</span></div>';
    }).join('') || '<div class="empty-log">还没有故事发生。</div>';
  }

  function syncTop(env) {
    $('dayLabel').textContent = '第 ' + state.day + ' 天';
    $('seasonLabel').textContent = env.season.name;
    $('seasonLabel').title = env.season.desc + ' 活体行情 ' + Math.round(env.season.sell * 100) + '%';
    $('timeLabel').textContent = env.time;
    $('lightLabel').textContent = (env.isDay ? '白昼' : '夜间') + ' · 灯光' + (state.lightOn ? '开启' : '关闭') + ' · 光照 ' + Math.round(env.light * 100) + '%';
    $('coinValue').textContent = fmtNum(state.coins);
    $('pauseBtn').textContent = state.paused ? '继续' : '暂停';
    $('pauseBtn').classList.toggle('on', state.paused);
    Array.prototype.forEach.call($('speedGroup').children, function (b) {
      b.classList.toggle('active', Number(b.getAttribute('data-speed')) === state.speed);
    });
    var warn = env.oxygen < 40 ? '溶氧不足 · 鱼在浮头' : env.ammonia > 32 ? '氨氮偏高 · 需要换水' : '';
    $('tankBadge').textContent = warn || ('第 ' + state.day + ' 天 · ' + env.time + ' · ' + env.temp.toFixed(1) + '℃ · ' + state.creatures.length + ' 位居民');
    $('tankBadge').style.color = warn ? '#ffd9a0' : '';
  }

  function updateUI(force) {
    var env = SIM.getEnv(state);
    syncTop(env); syncEnv(env); syncGearBar();
    var sig = residentSig();
    if (force || sig !== lastSig) { lastSig = sig; renderResidents(); renderShop(); }
    else syncResidentText();
    renderDetail(); renderLog();
  }

  /* ---------- 设置面板 ---------- */
  function renderSettings() {
    var env = SIM.getEnv(state);
    var curTank = D.tank(state);
    /* 三个滑块：值来自 state.tankDims（厘米），实时显示体积与负载容量 */
    var dims = state.tankDims || { l: 90, w: 30, h: 37 };
    [['tankL', 'l'], ['tankW', 'w'], ['tankH', 'h']].forEach(function (p) {
      var el = $(p[0]); if (!el) return;
      el.value = dims[p[1]];
      var out = $(p[0] + 'v'); if (out) out.textContent = dims[p[1]];
    });
    var litres = Math.round(curTank.cm * curTank.cmw * curTank.cmh / 1000);
    if ($('tankInfo')) {
      $('tankInfo').textContent = '当前 ' + curTank.name + ' · 约 ' + litres + ' 升 · 负载容量 '
        + Math.round(curTank.cap * 100) + '%';
    }
    var ownedSubs = state.subOwned || ['sand'];
    $('subOptions').innerHTML = D.substrates.map(function (sub) {
      var cur = state.substrate === sub.id;
      var owned = ownedSubs.indexOf(sub.id) >= 0;
      var priceTxt = cur ? '' : (owned ? '已拥有' : sub.price + ' 币');
      return '<button class="option-card' + (cur ? ' on' : '') + '" data-sub="' + sub.id + '">' +
        '<b>' + sub.name + (cur ? '<em>使用中</em>' : '') + '<i>' + priceTxt + '</i></b>' +
        '<span>' + sub.desc + '</span></button>';
    }).join('');
    Array.prototype.forEach.call($('viewOptions').children, function (b) {
      b.classList.toggle('on', b.getAttribute('data-view') === (state.viewMode || '3d'));
    });
    /* 布景：底砂地形 / 石头 / 自动化管家 */
    var aq = state.aqua || { slope: 'flat', rock: {} };
    var slopeDefs = [['flat', '平坦床面'], ['riseL', '左高右低'], ['riseR', '右高左低'], ['mound', '中央沙丘'], ['valley', '两高夹谷']];
    $('slopeOptions').innerHTML = slopeDefs.map(function (d) {
      return '<button class="option-card slim' + (aq.slope === d[0] ? ' on' : '') + '" data-slope="' + d[0] + '"><b>' + d[1] + '</b></button>';
    }).join('');
    $('scapeOptions').innerHTML = (SIM.scapes || []).map(function (sc) {
      return '<button class="chip" data-scape="' + sc.id + '">' + sc.name + '</button>';
    }).join('') + '<button class="chip" data-scape="random">随机</button>';
    var rk = aq.rock || {};
    var styleDefs = [['pebble', '鹅卵石'], ['angular', '棱角碎石'], ['slate', '板岩叠层']];
    $('rockStyles').innerHTML = styleDefs.map(function (d) {
      return '<button class="chip' + (rk.style === d[0] ? ' on' : '') + '" data-rockstyle="' + d[0] + '">' + d[1] + '</button>';
    }).join('');
    var colorDefs = [['#46595c', '灰青'], ['#6b5645', '暖褐'], ['#2e3336', '墨黑'], ['#7a4a3d', '赤红'], ['#b9b6ab', '白玉']];
    $('rockColors').innerHTML = colorDefs.map(function (d) {
      return '<button class="swatch' + (rk.color === d[0] ? ' on' : '') + '" data-rockcolor="' + d[0] + '" style="background:' + d[0] + '" title="' + d[1] + '"></button>';
    }).join('');
    $('rockSize').value = String(rk.size || 1);
    $('rockCount').value = String(rk.count || 4);
    var au = state.auto || {};
    function onOf(k) { return au[k] && au[k].on ? ' checked' : ''; }
    var feedSel = au.feed || {}, waterSel = au.water || {};
    var feedIds = feedSel.foodIds && feedSel.foodIds.length ? feedSel.foodIds : [feedSel.foodId || 'flake'];
    var foodChips = D.foods.map(function (f) {
      var on = feedIds.indexOf(f.id) >= 0;
      return '<button class="chip' + (on ? ' on' : '') + '" data-feedfood="' + f.id + '" title="' + f.desc + '">' + f.name + '</button>';
    }).join('');
    $('autoOptions').innerHTML =
      '<div class="auto-row"><label><input type="checkbox" data-auto="feed"' + onOf('feed') + '> 自动喂食</label>' +
      '<span class="auto-opts"><select class="mini-select" data-feedevery>' +
      '<option value="480"' + (feedSel.every === 480 ? ' selected' : '') + '>每 8 小时</option>' +
      '<option value="720"' + (!feedSel.every || feedSel.every === 720 ? ' selected' : '') + '>每 12 小时</option>' +
      '<option value="1440"' + (feedSel.every === 1440 ? ' selected' : '') + '>每天一次</option>' +
      '</select></span></div>' +
      '<div class="auto-foods"><span class="auto-note">饲料（可多选）</span>' + foodChips + '</div>' +
      '<div class="auto-row"><label><input type="checkbox" data-auto="water"' + onOf('water') + '> 自动换水</label>' +
      '<span class="auto-opts"><select class="mini-select" data-waterevery>' +
      '<option value="3"' + (waterSel.everyDays === 3 ? ' selected' : '') + '>每 3 天</option>' +
      '<option value="5"' + (!waterSel.everyDays || waterSel.everyDays === 5 ? ' selected' : '') + '>每 5 天</option>' +
      '<option value="7"' + (waterSel.everyDays === 7 ? ' selected' : '') + '>每 7 天</option>' +
      '</select></span></div>' +
      '<div class="auto-row"><label><input type="checkbox" data-auto="light"' + onOf('light') + '> 日照灯光</label><span class="auto-note">6:00–19:00 自动开关水草灯</span></div>' +
      '<div class="auto-row"><label><input type="checkbox" data-auto="air"' + onOf('air') + '> 智能增氧</label><span class="auto-note">溶氧偏低自动开气泵，需先安装气泵</span></div>' +
      '<div class="auto-row"><label><input type="checkbox" data-auto="temp"' + onOf('temp') + '> 恒温</label><span class="auto-note">按缸里最难伺候的适温自动调加热棒（6 小时校准一次）</span></div>' +
      '<div class="auto-row"><label><input type="checkbox" data-auto="treat"' + onOf('treat') + '> 自动下药</label><span class="auto-note">发现病鱼且贝壳币够时自动治疗</span></div>';
    $('seasonInfo').textContent = '第 ' + state.day + ' 天 · ' + env.season.name + '季：' + env.season.desc +
      ' 活体行情 ' + Math.round(env.season.sell * 100) + '%。当前 ' + D.tank(state).name +
      ' / ' + D.substrate(state.substrate).name + '。';
  }

  /* ---------- 侧栏（缸体两侧，不遮挡画面） ---------- */
  function scheduleResize() {
    R.resize();                       // 立即按当前尺寸重算
    setTimeout(function () { R.resize(); }, 330);   // 过渡结束后再校准一次
  }
  function closeDrawers() {
    $('shopDrawer').classList.remove('open');
    $('infoDrawer').classList.remove('open');
    $('shopBtn').classList.remove('on');
    $('residentBtn').classList.remove('on');
    scheduleResize();
  }
  function toggleDrawer(which) {
    var panel = which === 'shop' ? $('shopDrawer') : $('infoDrawer');
    var btn = which === 'shop' ? $('shopBtn') : $('residentBtn');
    var otherPanel = which === 'shop' ? $('infoDrawer') : $('shopDrawer');
    var otherBtn = which === 'shop' ? $('residentBtn') : $('shopBtn');
    if (panel.classList.contains('open')) { closeDrawers(); return; }
    otherPanel.classList.remove('open');
    otherBtn.classList.remove('on');
    panel.classList.add('open');
    btn.classList.add('on');
    scheduleResize();
  }

  /* ---------- 存档 ---------- */
  function save() {
    try {
      var data = SIM.serialize(state);
      localStorage.setItem(SIM.SAVE_KEY, data);
      if (window.AW_DESKTOP && AW_DESKTOP.desk) AW_DESKTOP.saveFile(data);   // 桌面壳：镜像一份到文件
      $('saveState').textContent = '已保存 ' + new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    } catch (e) { $('saveState').textContent = '本机存储不可用，进度暂未保存'; }
  }

  function confirmBox(title, text, fn) {
    $('confirmTitle').textContent = title; $('confirmText').textContent = text;
    $('confirmModal').hidden = false;
    $('confirmOk').onclick = function () { $('confirmModal').hidden = true; fn(); };
  }

  /* ---------- 启动 ---------- */
  function boot() {
    /* 主页窗只跑自己的渲染器，不跑模拟 */
    if (window.AW_DESKTOP && AW_DESKTOP.home) return;
    var raw = null;
    try { raw = localStorage.getItem(SIM.SAVE_KEY); } catch (e) { }
    var loaded = SIM.load(raw);

    /* 桌面壳：localStorage 为空但文件存档在（例如 WebView 配置被清）→ 回灌后重载一次 */
    if (!loaded && window.AW_DESKTOP && AW_DESKTOP.desk && !sessionStorage.getItem('aw_file_restored')) {
      AW_DESKTOP.invoke('desktop_load', {}).then(function (json) {
        if (json) {
          try { localStorage.setItem(SIM.SAVE_KEY, json); } catch (e) { return; }
          sessionStorage.setItem('aw_file_restored', '1');
          location.reload();
        }
      }).catch(function () { });
    }
    state = loaded || SIM.create();
    /* 事件日志落盘（桌面壳）：每条事件追加到安装目录 logs/<类型>.log，
     * 由 Rust 侧按类型分文件、永久保留。网页版没有 AW_DESKTOP，钩子不挂，
     * 事件仍走内存环，不影响浏览器玩法。
     * 新档开局的两条「新缸开好了」发生在挂钩子之前，这里补写一次；旧档不补，
     * 避免把存档里已有的历史事件重复写进文件（用户要求重新开始记）。 */
    if (window.AW_DESKTOP && AW_DESKTOP.desk) {
      SIM.setEventSink(logToFile);
      if (!loaded) state.events.slice().reverse().forEach(logToFile);
    }
    if (loaded && state.lastReal) {
      var gap = (Date.now() - state.lastReal) / 1000;
      if (gap > 60) {
        /* 离线也按「现实倍速」补：现实秒 × speed / 60 = 游戏分钟。
         * 最多补 2 个游戏天（2880 分钟），避免久别回来一口气结算几十天。 */
        var mins = Math.min(2880, gap * (state.speed || 1) / 60);
        var wasPaused = state.paused; state.paused = false;
        SIM.fastForward(state, mins / (state.speed || 1));
        state.paused = wasPaused;
        SIM.pushEvent(state, '你离开的这段时间里，缸里自己过了 ' + Math.max(1, Math.round(mins / 1440)) + ' 天。');
        toast('欢迎回来，水族箱自己过了 ' + Math.max(1, Math.round(mins / 1440)) + ' 天');
      }
    }
    if (!state.pointer) state.pointer = { x: .5, y: .5, active: false };
    if (!state.mode) state.mode = 'feed';

    $('foodSelect').innerHTML = D.foods.map(function (f) { return '<option value="' + f.id + '">' + f.name + '</option>'; }).join('');
    function syncFoodDesc() { var f = D.food($('foodSelect').value); $('foodDesc').textContent = f ? f.desc : ''; }
    $('foodSelect').addEventListener('change', syncFoodDesc); syncFoodDesc();

    R.attach($('tank'), state);
    R.on({
      feed: function (nx) {
        var r = SIM.feed(state, $('foodSelect').value, nx);
        if (!r.ok) toast(r.msg);
        save();
      },
      select: function (id) { state.selected = id || null; updateUI(true); save(); },
      layout: function (id, nx, nz, final) {
        SIM.setCreaturePos(state, id, nx, nz);
        if (final) save();
      },
      layoutRock: function (idx, nx, nz, final) {
        SIM.setRockPos(state, idx, nx, nz);
        if (final) save();
      },
      /* 商店造景 tab 买到的独立个体：落点写回 decorItems，不占用设置面板那组石头的槽位 */
      layoutDecor: function (kind, idx, nx, nz, final) {
        SIM.setDecorPos(state, kind, idx, nx, nz);
        if (final) save();
      },
      modelsLoaded: function () {
        try { if (window.__perf) __perf.marks.modelsReady = Math.round(performance.now() - __perf.t0); } catch (e) { }
        iconCache = {};          // GLB 加载完成：清掉程序化兜底缩略图缓存并重绘
        updateUI(true);
        if (dexSel && !$('dexModal').hidden) { renderDexList(); selectDex(dexSel); }
      },
      /* 模型加载完、缸里的个体换装之后：静帧方案补画一帧，否则屏幕上一直停在开局那帧的占位模型上 */
      modelsSwapped: function () { if (AW_DESKTOP.desk) AW_DESKTOP._stillDrawn = false; },
      view: function (az, el, zoom) {
        var key = az + '/' + el + '/' + zoom.toFixed(2);
        if (key === lastView) return;
        lastView = key;
        $('viewTip').textContent = '方位 ' + az + '° · 俯仰 ' + el + '° · ' + zoom.toFixed(2) + '×';
      }
    });

    renderEnvGrid(); renderGearBar(); renderShop(); updateUI(true);

    /* 侧栏开关（工具条按钮） */
    $('shopBtn').addEventListener('click', function () { toggleDrawer('shop'); });
    $('residentBtn').addEventListener('click', function () { toggleDrawer('info'); });
    Array.prototype.forEach.call(document.querySelectorAll('[data-drawer-close]'), function (b) {
      b.addEventListener('click', closeDrawers);
    });

    /* 图鉴 */
    $('dexBtn').addEventListener('click', openDex);
    $('dexModal').addEventListener('click', function (e) {
      if (e.target === this || e.target.closest('[data-close]')) { this.hidden = true; return; }
      var t = e.target.closest('[data-dex]');
      if (t) {
        dexFilter = t.getAttribute('data-dex');
        Array.prototype.forEach.call($('dexTabs').children, function (x) { x.classList.toggle('active', x === t); });
        renderDexList();
        return;
      }
      var item = e.target.closest('[data-dexid]');
      if (item) { selectDex(item.getAttribute('data-dexid')); return; }
      var chip = e.target.closest('[data-dexvar]');
      if (chip) {
        var sp = D.get(dexSel);
        var baseId = (sp && (sp.variantOf || sp.id)) || dexSel;
        var pick = dexPick[baseId] || (dexPick[baseId] = { color: 0, fin: 0 });
        pick[chip.getAttribute('data-dexvar')] = Number(chip.getAttribute('data-i')) || 0;
        var base = D.get(baseId);
        var vid = variantIdOf(base, pick);
        if (D.get(vid)) selectDex(vid);
      }
    });
    /* 搜索框作用于「当前 tab」，切换 tab 时保留关键词，方便跨类目比对 */
    $('shopSearch').addEventListener('input', function () { shopQuery = this.value; renderShop(); });
    $('dexSearch').addEventListener('input', function () { dexQuery = this.value; renderDexList(); });
    $('shopTabs').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-tab]'); if (!b) return;
      shopTab = b.getAttribute('data-tab');
      Array.prototype.forEach.call(this.children, function (x) { x.classList.toggle('active', x === b); });
      renderShop();
    });
    $('shopList').addEventListener('click', function (e) {      var chip = e.target.closest('[data-pick]');
      if (chip) {
        var baseId = chip.getAttribute('data-pick');
        var pick = shopPick[baseId] || (shopPick[baseId] = { color: 0, fin: 0 });
        pick[chip.getAttribute('data-axis')] = Number(chip.getAttribute('data-i')) || 0;
        renderShop();
        return;
      }
      var b = e.target.closest('[data-buy]'); if (!b) return;
      var card = b.closest('.shop-card');
      var cb = card && card.querySelector('[data-carpet]');
      var spec = D.get(b.getAttribute('data-buy'));
      var r = SIM.addCreature(state, b.getAttribute('data-buy'),
        { carpet: !!(cb && cb.checked && spec && spec.carpetable) });
      result(r);
      /* 造景件是新增几何，addDecor 返回 rebuild:true，必须重建静态组才会立刻出现在缸里 */
      if (r.ok) { if (r.rebuild) R.rebuild(state); updateUI(true); save(); } else renderShop();
    });
    /* 「铺满缸底」勾选：记住状态并重画（价格与按钮文案要跟着变） */
    $('shopList').addEventListener('change', function (e) {
      var cb = e.target.closest && e.target.closest('[data-carpet]');
      if (!cb) return;
      shopCarpet[cb.getAttribute('data-carpet')] = cb.checked;
      renderShop();
    });
    $('residentList').addEventListener('click', function (e) {
      var row = e.target.closest('[data-id]'); if (!row) return;
      state.selected = row.getAttribute('data-id'); updateUI(true); save();
    });
    $('detailCard').addEventListener('click', function (e) {
      var b = e.target.closest('[data-act]'); if (!b) return;
      var act = b.getAttribute('data-act');
      if (act === 'trim') { result(SIM.trimPlant(state, state.selected)); updateUI(true); save(); return; }
      if (act === 'rename') {
        var inp = $('nameInput');
        result(SIM.rename(state, state.selected, inp ? inp.value : ''));
        updateUI(true); save(); return;
      }
      if (act === 'focus') {
        setMode('inspect'); closeDrawers(); toast('已切到点选模式，点缸里的成员即可查看'); return;
      }
      if (act === 'sell') {
        var c = SIM.find(state, state.selected), sp = c && D.get(c.specId);
        if (!c) return;
        var q = SIM.appraise(state, c);
        confirmBox('卖出成员', '「' + (c.name || sp.name) + '」当前估价 ' + q.price + ' 币：' +
          q.season + '季行情 ' + Math.round(q.seasonF * 100) + '%、' + q.stage + '、健康 ' + Math.round(c.health * 100) + '%。卖出后不可撤销。',
          function () {
            result(SIM.sellCreature(state, state.selected));
            lastDetailKey = '';
            updateUI(true); save();
          });
        return;
      }
    });
    $('detailCard').addEventListener('keydown', function (e) {
      if (e.target.id === 'nameInput' && e.key === 'Enter') {
        result(SIM.rename(state, state.selected, e.target.value));
        updateUI(true); save();
      }
    });

    /* 投喂 / 模式 */
    $('feedBtn').addEventListener('click', function () {
      var r = SIM.feed(state, $('foodSelect').value, .5);
      if (!r.ok) toast(r.msg);
      save();
    });
    function setMode(m) {
      state.mode = m;
      $('modeFeed').classList.toggle('active', m === 'feed');
      $('modeInspect').classList.toggle('active', m === 'inspect');
      $('modeLayout').classList.toggle('active', m === 'layout');
      $('stage').classList.toggle('inspect', m === 'inspect');
      $('stage').classList.toggle('layout', m === 'layout');
      $('tankHint').textContent = m === 'feed'
        ? '单击水面投喂 · 按住拖动旋转视角 · 滚轮缩放 · 双击复位'
        : m === 'layout'
          ? '按住水草或石头拖到心仪的位置 · 双击复位视角'
          : '单击成员查看习性 · 按住拖动旋转视角 · 滚轮缩放 · 双击复位';
    }
    $('modeFeed').addEventListener('click', function () { setMode('feed'); });
    $('modeInspect').addEventListener('click', function () { setMode('inspect'); });
    $('modeLayout').addEventListener('click', function () { setMode('layout'); });
    setMode(state.mode || 'feed');
    $('stage').classList.toggle('flat-view', state.viewMode === 'flat');

    /* 设备 / 维护 */
    $('gearBar').addEventListener('click', function (e) {
      var b = e.target.closest('[data-gear]'); if (!b) return;
      var k = b.getAttribute('data-gear');
      var r = state.equipment[k] ? SIM.toggle(state, k) : SIM.buyGear(state, k);
      if (!r.ok) toast(r.msg); else if (r.msg) toast(r.msg);
      if (r.rebuild) R.rebuild(state);
      renderGearBar(); updateUI(true); save();
    });
    $('gearBar').addEventListener('change', function (e) {
      if (e.target.id === 'lightLevel') {
        if (!state.equipment.light) { toast('先安装水草灯'); return; }
        SIM.setLightLevel(state, Number(e.target.value)); toast('光强已调整');
      }
      if (e.target.id === 'targetTemp') {
        if (!state.equipment.heater) { toast('先安装加热棒'); renderGearBar(); return; }
        SIM.setTargetTemp(state, Number(e.target.value)); toast('目标水温 ' + e.target.value + '℃');
      }
      save();
    });
    $('waterBtn').addEventListener('click', function () { result(SIM.waterChange(state)); updateUI(true); save(); });
    $('treatBtn').addEventListener('click', function () { result(SIM.treatTank(state)); updateUI(true); save(); });
    $('resetViewBtn').addEventListener('click', function () { R.resetView(); toast('视角已复位'); });

    /* 设置：缸体尺寸 / 底砂 / 观看方式 */
    $('settingsBtn').addEventListener('click', function () { renderSettings(); $('settingsModal').hidden = false; });
    $('settingsModal').addEventListener('click', function (e) {
      if (e.target === this || e.target.closest('[data-close]')) { this.hidden = true; return; }
      var ff = e.target.closest('[data-feedfood]');
      if (ff) {
        var fid = ff.getAttribute('data-feedfood');
        var cur = ((state.auto.feed && state.auto.feed.foodIds) || []).slice();
        var at = cur.indexOf(fid);
        if (at >= 0) { if (cur.length > 1) cur.splice(at, 1); }   // 至少留一种，否则管家没得喂
        else cur.push(fid);
        SIM.setAuto(state, 'feed', { foodIds: cur });
        renderSettings(); save(); return;
      }
      // 布景选项：地形 / 石头风格与颜色（改完立即重建缸体）
      var b = e.target.closest('[data-slope]');
      if (b) { SIM.setAqua(state, { slope: b.getAttribute('data-slope') }); R.rebuild(state); renderSettings(); save(); return; }
      var scB = e.target.closest('[data-scape]');
      if (scB) {
        var scR = SIM.applyScape(state, scB.getAttribute('data-scape'));
        if (!scR.ok) { toast(scR.msg); return; }
        R.rebuild(state); renderSettings(); updateUI(true); save(); toast(scR.msg); return;
      }
      b = e.target.closest('[data-rockstyle]');
      if (b) { SIM.setAqua(state, { rock: { style: b.getAttribute('data-rockstyle') } }); R.rebuild(state); renderSettings(); save(); return; }
      b = e.target.closest('[data-rockcolor]');
      if (b) { SIM.setAqua(state, { rock: { color: b.getAttribute('data-rockcolor') } }); R.rebuild(state); renderSettings(); save(); return; }
    });
    $('settingsModal').addEventListener('change', function (e) {
      if (e.target.id === 'rockSize') { SIM.setAqua(state, { rock: { size: Number(e.target.value) } }); R.rebuild(state); save(); return; }
      if (e.target.id === 'rockCount') { SIM.setAqua(state, { rock: { count: Number(e.target.value) } }); R.rebuild(state); save(); return; }
      var cb = e.target.closest('[data-auto]');
      if (cb) { SIM.setAuto(state, cb.getAttribute('data-auto'), { on: cb.checked }); save(); return; }
      if (e.target.hasAttribute && e.target.hasAttribute('data-feedevery')) { SIM.setAuto(state, 'feed', { every: Number(e.target.value) }); save(); return; }
      if (e.target.hasAttribute && e.target.hasAttribute('data-waterevery')) { SIM.setAuto(state, 'water', { everyDays: Number(e.target.value) }); save(); return; }
    });
    /* 自定义缸体：滑块拖动只更新数字，松手（change）才真正换缸，
     * 否则每拖一格都 rebuild 一次场景会卡。 */
    function applyTankDims() {
      var dims = {
        l: Number($('tankL').value),
        w: Number($('tankW').value),
        h: Number($('tankH').value)
      };
      var r = SIM.setTankDims(state, dims);
      if (!r.ok) { toast(r.msg); renderSettings(); return; }
      R.rebuild(state); renderSettings(); updateUI(true); save(); toast(r.msg);
    }
    ['tankL', 'tankW', 'tankH'].forEach(function (id) {
      var el = $(id); if (!el) return;
      el.addEventListener('input', function () {
        var out = $(id + 'v'); if (out) out.textContent = this.value;
      });
      el.addEventListener('change', applyTankDims);
    });
    $('subOptions').addEventListener('click', function (e) {
      var b = e.target.closest('[data-sub]'); if (!b) return;
      var r = SIM.setSubstrate(state, b.getAttribute('data-sub'));
      if (!r.ok) { toast(r.msg); return; }
      R.rebuild(state); renderSettings(); updateUI(true); save(); toast(r.msg);
    });
    $('viewOptions').addEventListener('click', function (e) {
      var b = e.target.closest('[data-view]'); if (!b) return;
      var r = SIM.setViewMode(state, b.getAttribute('data-view'));
      R.applyViewMode(state.viewMode); R.resetView();
      $('stage').classList.toggle('flat-view', state.viewMode === 'flat');
      renderSettings(); updateUI(true); save(); toast(r.msg);
    });

    /* 顶栏 */
    $('speedGroup').addEventListener('click', function (e) {
      var b = e.target.closest('[data-speed]'); if (!b) return;
      SIM.setSpeed(state, Number(b.getAttribute('data-speed'))); updateUI(true); save();
    });
    $('pauseBtn').addEventListener('click', function () { SIM.setPaused(state, !state.paused); updateUI(true); });
    function toggleFull() {
      var el = $('stage');
      if (!document.fullscreenElement) { if (el.requestFullscreen) el.requestFullscreen(); }
      else if (document.exitFullscreen) document.exitFullscreen();
    }
    $('fullBtn').addEventListener('click', toggleFull);
    document.addEventListener('fullscreenchange', function () { setTimeout(function () { R.resize(); }, 80); });
    $('helpBtn').addEventListener('click', function () { $('helpModal').hidden = false; });
    $('helpModal').addEventListener('click', function (e) { if (e.target === this || e.target.closest('[data-close]')) this.hidden = true; });
    $('confirmModal').addEventListener('click', function (e) { if (e.target === this || e.target.closest('[data-close]')) this.hidden = true; });
    $('resetBtn').addEventListener('click', function () {
      confirmBox('重置水族箱', '会清空当前所有成员、设备与进度，从新缸重新开始。此操作无法撤销。', function () {
        state = SIM.create(); iconCache = {}; lastSig = ''; lastLogKey = '';
        /* 新缸开局的「新缸开好了」不经过 pushEvent 钩子，补写进日志 */
        if (window.AW_DESKTOP && AW_DESKTOP.desk) state.events.slice().reverse().forEach(logToFile);
        renderGearBar(); updateUI(true); save(); toast('新缸已经布置好了');
      });
    });
    $('exportBtn').addEventListener('click', function () {
      var blob = new Blob([SIM.serialize(state)], { type: 'application/json' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'chengyu-aquarium-3d-day' + state.day + '.json';
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
      toast('存档已导出');
    });
    document.addEventListener('keydown', function (e) {
      if (e.target.tagName === 'SELECT' || e.target.tagName === 'INPUT') return;
      if (e.code === 'Space') { e.preventDefault(); SIM.setPaused(state, !state.paused); updateUI(true); }
      if (e.key === '1' || e.key === '2' || e.key === '3') { SIM.setSpeed(state, [1, 100, 1000][Number(e.key) - 1]); updateUI(true); }
      if (e.key === 'f' || e.key === 'F') toggleFull();
      if (e.key === 'Escape') { closeDrawers(); $('helpModal').hidden = true; $('confirmModal').hidden = true; $('dexModal').hidden = true; }
    });
    window.addEventListener('beforeunload', save);
    window.addEventListener('resize', function () { R.resize(); });

    /* 桌面壳（托盘/热键）命令分发：纯壁纸形态下托盘是唯一管理入口。
     * toggle/auto/tank/buy 的 key 复用 emit_cmd 的 food 参数位。 */
    if (window.AW_DESKTOP && AW_DESKTOP.desk) {
      AW_DESKTOP.hook(function (c) {
        var r = null;
        if (c.cmd === 'feed') {
          r = SIM.feed(state, c.food, AW_DESKTOP.cursor.nx);
        } else if (c.cmd === 'speed') {
          SIM.setSpeed(state, c.v);
        } else if (c.cmd === 'pause') {
          SIM.setPaused(state, !state.paused);
        } else if (c.cmd === 'toggle') {
          r = SIM.toggle(state, c.food);
        } else if (c.cmd === 'auto') {
          SIM.setAuto(state, c.food, { on: !!c.v });
        } else if (c.cmd === 'water') {
          r = SIM.waterChange(state);
        } else if (c.cmd === 'treat') {
          r = SIM.treatTank(state);
        } else if (c.cmd === 'tank') {
          r = SIM.setTankSize(state, c.food);
          if (r && r.ok && r.rebuild) R.rebuild(state);
        } else if (c.cmd === 'tankdims') {
          /* 主页自定义长宽高："l,w,h" */
          var dm = String(c.food || '').split(',');
          if (dm.length === 3) {
            r = SIM.setTankDims(state, { l: Number(dm[0]), w: Number(dm[1]), h: Number(dm[2]) });
            if (r && r.ok && r.rebuild) R.rebuild(state);
          }
        } else if (c.cmd === 'buy') {
          /* v=1：主页商店勾了「铺满缸底」 */
          r = SIM.addCreature(state, c.food, { carpet: !!c.v });
        } else if (c.cmd === 'sell') {
          r = SIM.sellCreature(state, c.food);
        } else if (c.cmd === 'trim') {
          r = SIM.trimPlant(state, c.food);
        } else if (c.cmd === 'move') {
          /* 主页「挪一挪」：随机换个位置落草/安家 */
          r = SIM.setCreaturePos(state, c.food, 0.15 + Math.random() * 0.7, 0.15 + Math.random() * 0.7);
          if (r && r.ok !== false) r = { ok: true, msg: '挪了个新位置' };
        } else if (c.cmd === 'scheme') {
          /* 展示方案：fancy/standard/eco/still（still = 静帧水族箱，零渲染）。
           * 必须落到 state 上：homePayload 读的是 state.deskScheme，
           * 早先只改了 AW_DESKTOP.scheme，于是主页永远回报 standard——
           * 点哪一项都不高亮（"选中不跟随点击"）。 */
          state.deskScheme = SCHEMES[c.food] ? c.food : 'standard';
          AW_DESKTOP.scheme = state.deskScheme;
          applyScheme(state.deskScheme);
          AW_DESKTOP._stillDrawn = false;   // 切换后重画一帧
        } else if (c.cmd === 'nodim') {
          state.deskNoDim = !!c.v;
        } else if (c.cmd === 'clearevents') {
          /* 主页「清空日志」：只清事件缓存，统计与存档不受影响 */
          state.events = [];
          r = { ok: true, msg: '日志已清空' };
        } else if (c.cmd === 'breedmode') {
          /* 四档繁殖模式：0 自然 / 1 自由 / 2 锁定 / 3 选育（见 sim.js BREED_MODES） */
          var bm = ['natural', 'free', 'off', 'select'][c.v || 0] || 'natural';
          r = SIM.setBreedMode(state, bm);
        } else if (c.cmd === 'breedfree') {
          /* 老主页的勾选框：true/false 直接映射到 free / natural */
          r = SIM.setBreedMode(state, c.v ? 'free' : 'natural');
        } else if (c.cmd === 'release') {
          r = SIM.releaseCreature(state, c.food);
        } else if (c.cmd === 'brightness') {
          state.deskBrightness = Math.max(10, Math.min(32, c.v || 15));
        } else if (c.cmd === 'display') {
          state.deskDisplay = c.food;
          AW_DESKTOP.invoke('set_display', { mode: c.food }).catch(function () { });
        } else if (c.cmd === 'perf') {
          state.deskPerf = [15, 30, 60].indexOf(c.v) >= 0 ? c.v : 30;
          AW_DESKTOP.perf = { fps: state.deskPerf, dpr: 1.0 };
        } else if (c.cmd === 'cover') {
          /* 「被其他窗口盖住时自动静帧」：关掉后缸被盖住也照常渲染（锁屏仍然停） */
          state.deskCoverFreeze = !!c.v;
        } else if (c.cmd === 'gpuidle') {
          /* 主页占用 GPU 时让壁纸渲染让路（WebView2 多窗口合成死锁，实测踩坑） */
          AW_DESKTOP.forceIdle = !!c.v;
        } else if (c.cmd === 'present') {
          /* 图鉴模态：主窗已临时前台化，恢复渲染；收回时清标志 */
          AW_DESKTOP.presenting = !!c.v;
          if (!c.v) AW_DESKTOP.forceIdle = false;
        } else if (c.cmd === 'dex') {
          /* --dex=<id> 调试深链专用：主窗临时前台化，弹出该物种的最小 3D 展示。
           * 主页图鉴的点击已改为主页窗口内的静态详情弹层，不再走这条链路
           * （旧链路会把壁纸主窗拖走，桌面上的缸整个消失）。 */
          var spv = c.food && D.get(c.food) ? D.get(c.food) : null;
          if (spv) {
            AW_DESKTOP.presenting = true;
            R.viewerAttach($('pvCanvas'));
            R.viewerShow(spv.id);
            $('pvCaption').textContent = spv.name + (spv.latin ? ' · ' + spv.latin : '');
            $('pvInfo').innerHTML = pvInfoHTML(spv);
            $('pvWrap').hidden = false;
            AW_DESKTOP.invoke('desktop_log', { msg: 'species view open: ' + spv.id }).catch(function () { });
          }
        } else if (c.cmd === 'dexstream') {
          /* 图鉴实时 3D 流：主页窗建不了 WebGL（多窗口冻结坑），由主窗把展示台
           * 渲到屏外画布再推 JPEG 帧给主页；壁纸窗不脱离 WorkerW，桌面鱼缸不受影响。 */
          var scv = document.getElementById('pvStream');
          /* food 可能是 'specId|r,g,b,sizeK,dull,gloss'：竖线后面是个体外观参数
           * （品相/健康不同 → 同种鱼长得不一样）。没有竖线就是纯品种。 */
          var rawFood = String(c.food || ''), barAt = rawFood.indexOf('|');
          var sid = barAt >= 0 ? rawFood.slice(0, barAt) : rawFood;
          var fvary = barAt >= 0 ? R.parseVary(rawFood.slice(barAt + 1)) : null;
          if (!c.v || !sid || !D.get(sid)) {
            AW_DESKTOP.dexStreaming = false;
          } else if (R.viewerStream(scv, 384, 288)) {
            R.viewerShow(sid, fvary);
            AW_DESKTOP.dexStreaming = true;
            AW_DESKTOP._streamAcc = 0;
            AW_DESKTOP._hotT = 0;             // 开流先按静置档（清晰），一拖就转成拖动态
          }
        } else if (c.cmd === 'dexrot') {
          /* 主页展示台 240px 宽：0.026/px 让「拖满整个台子」大约转一圈，
           * 原来 0.012 要拖两次才看到背面，手感太钝 */
          if (AW_DESKTOP.dexStreaming) {
            R.viewerOrbit((c.v || 0) * 0.026, 0);
            AW_DESKTOP._hotT = 0.55;          // 0.55s 内按「拖动态」推流（高帧率、低质量）
          }
        } else if (c.cmd === 'dextilt') {
          /* 垂直同理：0.0145/px，拖满 180px 高正好走完 -1.3…1.3 的俯仰区间 */
          if (AW_DESKTOP.dexStreaming) {
            R.viewerOrbit(0, (c.v || 0) * 0.0145);
            AW_DESKTOP._hotT = 0.55;
          }
        } else if (c.cmd === 'dexzoom') {
          if (AW_DESKTOP.dexStreaming) {
            R.viewerZoom((c.v || 0) * 0.55);
            AW_DESKTOP._hotT = 0.55;
          }
        }
        if (r) toast(r.msg);           // 壁纸模式下 toast 是托盘操作的唯一反馈
        /* 图鉴/商店 3D 流的控制命令（开停流/拖转/缩放）不落存档不广播——
         * 拖转每 60ms 一条，走存档 + 全量广播会把主窗拖成幻灯片 */
        if (c.cmd !== 'dexrot' && c.cmd !== 'dextilt' && c.cmd !== 'dexzoom' && c.cmd !== 'dexstream') {
          updateUI(true);
          save();
          broadcastHome();
        }
      });
    }

    /* 帧流编码（实测数据见 docs 6.28）：
     * 336×252 的 `toDataURL('image/jpeg')` 平均 2.3ms、最慢 4ms；
     * 而 OffscreenCanvas.convertToBlob 平均 19–28ms（跨线程 readback 的固定开销）——
     * 异步反而慢 8 倍，还会额外加一帧延迟。所以老老实实用同步编码。 */
    function pushFrame(hot) {
      var cv = $('pvStream');
      if (!cv || !cv.width) return;
      try {
        AW_DESKTOP.emit('dex-frame', cv.toDataURL('image/jpeg', hot ? 0.60 : 0.75));
      } catch (e) { AW_DESKTOP.dexStreaming = false; }
    }

    /* 图鉴模态收尾：dexModal / pvWrap 关闭 → 主窗收回壁纸层（present off） */
    function closePresentIfDone() {
      if (AW_DESKTOP.presenting && $('dexModal').hidden && $('pvWrap').hidden) {
        AW_DESKTOP.presenting = false;
        AW_DESKTOP.forceIdle = false;
        AW_DESKTOP.invoke('present_window', { on: false }).catch(function () { });
      }
    }
    function closeSpeciesView() {
      if ($('pvWrap').hidden) return;
      $('pvWrap').hidden = true;
      closePresentIfDone();
    }
    $('pvClose').addEventListener('click', closeSpeciesView);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeSpeciesView();
    });
    new MutationObserver(closePresentIfDone).observe($('dexModal'), { attributes: true, attributeFilter: ['hidden'] });

    /* 主页可见性：开主页立即推一帧全量，关主页停 0.35s 广播 */
    AW_DESKTOP.listen('home-vis', function (e) {
      AW_DESKTOP.homeVisible = !!(e.payload);
      if (!AW_DESKTOP.homeVisible) AW_DESKTOP.dexStreaming = false;   // 主页藏起来就停流
      if (AW_DESKTOP.homeVisible) broadcastHome();
    });

    /* 壳层主动提示（显示模式切换失败等）——直接走主窗 toast */
    AW_DESKTOP.listen('desk-toast', function (e) {
      var t = e.payload && e.payload.text;
      if (t) toast(t);
    });

    /* 告诉壳：前端已完全就绪（hook 注册、渲染层挂好），--dex 等启动动作此刻才安全 */
    if (AW_DESKTOP.desk) {
      /* 壁纸性能默认档：30fps + 内部分辨率 1.0×（可经主页调 60/15），并压夜幕亮度 */
      AW_DESKTOP.perf = { fps: state.deskPerf || 30, dpr: 1.0 };
      R.setDprMax(1.0);
      AW_DESKTOP.invoke('desk_ready', {}).catch(function () { });
      broadcastHome();
    }

    /* 选中成员的 3D 投影标签 */
    function syncSelLabel() {
      var el = $('selLabel'), p = state.selected ? R.projectSelected(state) : null;
      if (!p || !p.visible) { el.hidden = true; return; }
      var c = SIM.find(state, state.selected);
      if (!c) { el.hidden = true; return; }
      var sp = D.get(c.specId);
      el.hidden = false;
      el.textContent = D.displayName(c) + ' · ' + D.stageOf(c);
      el.style.left = p.x + 'px'; el.style.top = p.y + 'px';
    }

    /* 主循环 */
    var lastDrawEnd = 0, drawFps = 60, qLevel = 0, qChangedAt = 0, lastDrawAt = 0;
    var simAcc = 0, SIM_HZ = AW_DESKTOP.desk ? 15 : 60;   /* 壁纸模式模拟降频 15Hz：游速慢，肉眼无差，行为计算省一半以上 */
    /* 展示方案：fancy=高清 DPR1.25 · standard=均衡 DPR1.0 · eco=省电 DPR0.75+关光柱 · still=静帧零渲染。
     * fps 在这里只区分「静帧（0）」和「动态」；动态时的具体帧率由主页「性能」档决定（见 deskFps）。 */
    var SCHEMES = {
      fancy:    { fps: 30, dpr: 1.25, tier: 0 },
      standard: { fps: 30, dpr: 1.0,  tier: 0 },
      eco:      { fps: 30, dpr: 0.75, tier: 1 },
      still:    { fps: 0,  dpr: 1.0,  tier: 2 }
    };
    function applyScheme(id) {
      var cfg = SCHEMES[id] || SCHEMES.standard;
      AW_DESKTOP.schemeCfg = cfg;
      R.setDprMax(cfg.dpr);
      R.setQuality(cfg.tier);
    }
    if (AW_DESKTOP.desk) applyScheme(state.deskScheme || 'standard');
    /* 壁纸帧率：主页「性能」档（60 / 30 / 15，默认 30）；静帧方案不画；电池供电下不超过 30fps。
     * 早先这里只读方案自带的 fps，主页的 60 / 30 / 15 档存了、也显示了，却从没接到主循环上。 */
    function deskFps() {
      var cfg = AW_DESKTOP.schemeCfg || SCHEMES.standard;
      if (!cfg.fps) return 0;
      var fps = (AW_DESKTOP.perf && AW_DESKTOP.perf.fps) || 30;
      return AW_DESKTOP.power.battery ? Math.min(fps, 30) : fps;
    }
    /* 缸被别的窗口盖住了吗：锁屏一律算；被窗口盖住要看主页的「被其他窗口盖住时自动静帧」开没开（默认开） */
    function coverHidden() {
      var v = AW_DESKTOP.visibility;
      return !!v.hidden && (v.reason !== 'cover' || state.deskCoverFreeze !== false);
    }
    function frame(now, seq) {
      /* 序号守卫：看门狗重启循环后，旧 rAF 回调若又醒过来会直接作废，
       * 避免两条链并行把模拟跑成双倍速。 */
      if (seq != null && seq !== rafSeq) return;
      var dt = Math.min(.1, (now - lastFrame) / 1000);
      lastFrame = now;
      /* 桌面壳：光标跟随——鱼对屏幕指针的反应走 sim 现成的 pointer 通道 */
      if (AW_DESKTOP.desk) {
        state.pointer = { x: AW_DESKTOP.cursor.nx, y: AW_DESKTOP.cursor.ny, active: AW_DESKTOP.cursor.desk };
      }
      simAcc += dt;
      /* 60fps 档把模拟也提到 30Hz：不然位置每 4 帧才更新一次，画面再快也是一顿一顿的 */
      var simStep = 1 / (AW_DESKTOP.desk && deskFps() >= 60 ? 30 : SIM_HZ);
      if (simAcc >= simStep) {
        SIM.update(state, simAcc);
        simAcc = 0;
      }
      /* 桌面壳：锁屏、或缸被别的窗口整个盖住时停渲染、留模拟（鱼照样长大）；
       * 性能档限帧（默认 30fps，主页可调 60/15），电池供电时上限 30fps */
      var deskVisual = document.documentElement.classList.contains('desk');
      /* 商店详情的实时 3D 帧流也豁免停渲染：主页开着时主窗即使被判遮挡，
       * 也要继续渲展示台小画布并推帧（否则主页里模型卡死不动、拖转无反应） */
      var suspended = AW_DESKTOP.desk && (coverHidden() || AW_DESKTOP.forceIdle) && deskVisual && !AW_DESKTOP.presenting && !AW_DESKTOP.dexStreaming;
      var drawDue = true, capFps = 0, still = false;
      if (AW_DESKTOP.desk && deskVisual) {
        var cfg = AW_DESKTOP.schemeCfg || SCHEMES.standard;
        var fps = deskFps();
        capFps = fps;
        if (!fps) {
          /* still 静帧：只在进入静帧 / 切方案 / 模型换装后画一次，之后画面自然保持。
           * 「画过了」的标记要等真的画了才置上（见下）：锁屏、被盖住挂起期间请求的那一帧并没画出来，
           * 早先一进循环就置上，模型加载完请求的补画被挂起吞掉，屏幕就一直停在开局那帧的占位模型上 */
          still = true;
          drawDue = !AW_DESKTOP._stillDrawn;
        } else {
          AW_DESKTOP._stillDrawn = false;
          drawDue = now - lastDrawAt >= (1000 / fps - 2);
        }
      }
      if (drawDue) lastDrawAt = now;
      var env;
      /* 主页弹层推流期间，壁纸已被主页窗口整个盖住：这遍鱼缸渲染用户看不见，
       * 却和展示台抢同一块 GPU（拖起来就掉帧）。直接跳过，只留展示台那一遍。 */
      var sceneHidden = AW_DESKTOP.desk && deskVisual && AW_DESKTOP.dexStreaming && coverHidden();
      if (suspended || !drawDue || sceneHidden) {
        env = SIM.getEnv(state);
      } else {
        if (still) AW_DESKTOP._stillDrawn = true;
        env = R.draw(state, dt) || SIM.getEnv(state);
        if (AW_DESKTOP.desk && lastDrawEnd && now - lastDrawEnd < 500) {
          drawFps = drawFps * .92 + (1000 / Math.max(1, now - lastDrawEnd)) * .08;
        }
        if (AW_DESKTOP.desk) lastDrawEnd = now;
      }
      /* 桌面壳：FPS 三级自动降级——只关特效，不动分辨率（鱼和水草不能糊）；
       * 档位间至少隔 6s，绘制帧率回到限帧上限的 6 成以上就一档档回落。
       * 阈值按当前限帧上限算：壁纸默认限 30fps，原先写死的 20/30/45 是 60fps 时代的数——
       * 限帧后绘制帧率最高就是 30，第 1 档必进；回落又要 >55fps，限帧下永远不满足。 */
      if (AW_DESKTOP.desk && !AW_DESKTOP.power.battery && !suspended && !sceneHidden && capFps > 0 && now - qChangedAt > 6000) {
        var want = qLevel;
        if (drawFps < capFps * .3) want = 3;
        else if (drawFps < capFps * .45) want = Math.max(want, 2);
        else if (drawFps < capFps * .6) want = Math.max(want, 1);
        else if (qLevel > 0) want = qLevel - 1;
        if (want !== qLevel) {
          qLevel = want;
          qChangedAt = now;
          /* 展示方案自带的档位是下限（eco = 关光柱）：回落不能把它关掉的特效又打开 */
          R.setQuality(Math.max(qLevel, (cfg && cfg.tier) | 0));
          console.log('[desktop] quality tier -> ' + qLevel + ' (fps ~' + Math.round(drawFps) + ')');
        }
      }
      if (!$('dexModal').hidden || !$('pvWrap').hidden || AW_DESKTOP.dexStreaming) R.viewerFrame(dt);   // 图鉴 / 最小 3D 弹层 / 实时流跟随主循环渲染
      if (AW_DESKTOP.dexStreaming) {
        /* 推流两档：拖动态每帧都推 + 低质量（延迟优先），静置 18fps + 高质量（清晰优先）。
         * 画布 384×288 覆盖 320×240（居民）/ 360×270（商店）两个展示台，留 1.07–1.2× 余量。 */
        var hot = (AW_DESKTOP._hotT || 0) > 0;
        if (hot) AW_DESKTOP._hotT -= dt;
        AW_DESKTOP._streamAcc = (AW_DESKTOP._streamAcc || 0) + dt;
        /* 拖动态「每帧都推」——用时间间隔卡会退化成 2 帧一次（主循环 16.7ms/帧，
         * 20ms 的闸门要等 33ms 才开，实际只有 30fps）。静置 55ms 一帧（≈18fps）省 IPC。 */
        if (hot || AW_DESKTOP._streamAcc >= 0.055) {
          AW_DESKTOP._streamAcc = 0;
          pushFrame(hot);
        }
      }
      /* 夜幕遮罩：桌面亮度（默认 1.5×）压制夜间变暗；「夜间不变暗」开关直接归零。
       * 变化缓慢，0.35s 节流刷新（省每帧 DOM 写） */
      var slowTick = uiClock >= .35;
      if (slowTick) {
        var veil = (AW_DESKTOP.desk && state.deskNoDim) ? 0
          : Math.min(.85, ((1 - env.light) * 0.72) / (AW_DESKTOP.desk ? ((state.deskBrightness || 15) / 10) : 1));
        $('nightVeil').style.opacity = veil.toFixed(3);
        syncSelLabel();
      }
      uiClock += dt; saveClock += dt;
      if (uiClock > .35) { uiClock = 0; updateUI(false); broadcastHome(); }
      if (saveClock > 6) { saveClock = 0; save(); }
      requestAnimationFrame(function (t) { frame(t, rafSeq); });
    }

    /* rAF 看门狗：Chromium 在"窗口被判成被遮挡"时会暂停 rAF，
     * 壁纸层又天生一直被盖着——副屏最小化/还原别的程序就可能踩到。
     * 壳层已经用 --disable-features=CalculateNativeWinOcclusion 关掉遮挡检测，
     * 这里再兜一层：1.5s 没出帧就作废旧链重启，仍不行就记日志。 */
    if (AW_DESKTOP.desk) {
      var lastWarn = 0;
      setInterval(function () {
        var gap = performance.now() - lastFrame;
        if (gap < 1500) return;
        rafSeq++;
        var t = rafSeq;
        if (gap > 4000) {
          /* 连 rAF 都被掐了：从定时器直接补一帧（低帧率保活，别整缸定住） */
          frame(performance.now(), t);
        } else {
          requestAnimationFrame(function (ts) { frame(ts, t); });
        }
        if (performance.now() - lastWarn > 20000) {
          lastWarn = performance.now();
          try {
            AW_DESKTOP.invoke('desktop_log', { msg: 'frame stalled ' + Math.round(gap) + 'ms, loop restarted' }).catch(function () { });
          } catch (e) { }
        }
      }, 1500);
    }
    requestAnimationFrame(function (t) { frame(t, rafSeq); });
    save();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
