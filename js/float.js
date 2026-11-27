/* 独立详情小窗（Tauri `detail` 窗口）的前端逻辑。
 *
 * 3D 走两条路，优先第一条：
 *   ① 本地 WebGL：本窗自己建 renderer 渲模型，拖动零延迟——和网页端图鉴一个手感。
 *      风险是 WebView2 多窗口下第二个 WebGL 上下文可能同步阻塞（桌面化方案 3.7），
 *      阻塞没有超时可用，所以用 localStorage 做崩溃闸：建之前写 'probing'，成功才改 'ok'；
 *      下次启动读到 'probing' 就说明上次卡死过，永久降到 ②。
 *   ② 帧流兜底：主页窗把主窗推来的 JPEG 转过来，本窗只显示 <img>、手势回传主页窗。
 *
 * 两条路的手势来源不同：① 由 render.js 的 viewerAttach 直接绑在画布上；
 * ② 才用本文件的 pointer/wheel 监听。**不能同时生效**，否则角度翻倍。
 */
(function () {
  'use strict';
  var T = window.__TAURI__ || null;
  function invoke(cmd, args) {
    if (T && T.core && T.core.invoke) return T.core.invoke(cmd, args || {});
    return Promise.resolve(null);
  }
  function listen(ev, fn) {
    if (T && T.event && T.event.listen) T.event.listen(ev, fn);
  }
  function act(name, data) {
    invoke('detail_action', { act: name, data: data || null });
  }

  var stage = document.getElementById('fwStage');
  var img = document.getElementById('fwImg');
  var canvas = document.getElementById('fwCanvas');
  var poster = document.getElementById('fwPoster');
  var body = document.getElementById('fwBody');

  var curSpec = null, curVaryKey = '', curVary = null;
  var glOK = false, glRaf = 0, glLast = 0;

  /* ---------- 本地 WebGL（带崩溃闸） ---------- */
  var GL_KEY = 'aw.float.gl';
  function glFlag(v) {
    try { if (v === undefined) return localStorage.getItem(GL_KEY) || ''; localStorage.setItem(GL_KEY, v); }
    catch (e) { }
    return '';
  }
  function tryLocalGl() {
    if (!window.AW_RENDER || !AW_RENDER.viewerAttach) return false;
    /* 上次尝试没走到 'ok'：说明卡死过，别再试第二次 */
    if (glFlag() === 'probing') { glFlag('fail'); return false; }
    if (glFlag() === 'fail') return false;
    glFlag('probing');
    var ok = false;
    try {
      AW_RENDER.viewerAttach(canvas);
      ok = !!AW_RENDER.viewerReady();
    } catch (e) { ok = false; }
    glFlag(ok ? 'ok' : 'fail');
    if (ok) showLayer(canvas, true);
    return ok;
  }

  /* 显隐统一走这里：既设 hidden 属性（语义），也设内联 display（防 CSS 覆盖） */
  function showLayer(el, on) {
    el.hidden = !on;
    el.style.display = on ? 'block' : 'none';
  }

  function glTick() {
    var now = performance.now();
    var dt = Math.min(.1, (now - glLast) / 1000);
    glLast = now;
    try { AW_RENDER.viewerFrame(dt); } catch (e) { glRaf = 0; return; }
    glRaf = requestAnimationFrame(glTick);
  }

  function showGl(specId, vary) {
    AW_RENDER.viewerPreload(specId, function () {
      if (specId !== curSpec) return;
      AW_RENDER.viewerShow(specId, vary);
      poster.innerHTML = '';
      showLayer(img, false);
      showLayer(canvas, true);
      if (!glRaf) { glLast = performance.now(); glTick(); }
    });
  }

  /* ---------- 渲染一份详情 ---------- */
  function varyKey(v) {
    return v ? [v.r, v.g, v.b, v.sizeK, v.dull, v.gloss].join(',') : '';
  }
  function render(p) {
    if (!p) return;
    var vk = varyKey(p.vary);
    if (p.specId !== curSpec || vk !== curVaryKey) {
      curSpec = p.specId; curVaryKey = vk; curVary = p.vary || null;
      img.hidden = true;
      img.removeAttribute('src');
      /* 每换一次内容都报一次通道：窗口是复用的，隐藏再打开不会重新跑启动流程，
       * 主页窗那边就不知道这一份详情该推帧还是不用推 */
      act(glOK ? 'gl' : 'need-frames');
      if (glOK) {
        showGl(curSpec, curVary);
      } else {
        canvas.hidden = true;
        poster.innerHTML = p.thumb
          ? '<img src="' + p.thumb + '" decoding="async" onerror="this.parentNode.innerHTML=\'\'">'
          : '<span style="font-size:44px">' + (p.emoji || '') + '</span>';
      }
    }
    body.innerHTML = p.html || '';
    body.scrollTop = 0;
  }

  listen('detail-show', function (e) { render(e.payload); });
  listen('detail-frame', function (e) {
    if (glOK) return;                       // 本地渲染时不需要帧
    var url = e.payload;
    if (!url) return;
    if (img.hidden) { img.src = url; showLayer(img, true); }
    else if (img.getAttribute('src') !== url) img.src = url;
  });

  /* ---------- 手势（只在帧流模式生效；GL 模式 viewerAttach 自己绑了） ---------- */
  var drag = null, accX = 0, accY = 0, accZ = 0, last = 0;
  function flush() {
    if (glOK) return;
    var now = Date.now();
    if (now - last < 14) return;
    last = now;
    if (accX || accY) {
      act('orbit', { dx: Math.round(accX), dy: Math.round(accY) });
      accX = 0; accY = 0;
    }
  }
  stage.addEventListener('pointerdown', function (e) {
    if (glOK || e.target.closest('#fwClose')) return;
    drag = { x: e.clientX, y: e.clientY };
    try { stage.setPointerCapture(e.pointerId); } catch (err) { }
  });
  stage.addEventListener('pointermove', function (e) {
    if (glOK || !drag) return;
    accX += e.clientX - drag.x;
    accY += e.clientY - drag.y;
    drag.x = e.clientX; drag.y = e.clientY;
    flush();
  });
  function endDrag() { if (glOK || !drag) return; drag = null; last = 0; flush(); }
  stage.addEventListener('pointerup', endDrag);
  stage.addEventListener('pointercancel', endDrag);
  stage.addEventListener('wheel', function (e) {
    if (glOK) return;
    e.preventDefault();
    accZ += e.deltaY;
    while (Math.abs(accZ) >= 90) {
      act('zoom', { d: accZ > 0 ? 1 : -1 });
      accZ -= accZ > 0 ? 90 : -90;
    }
  }, { passive: false });

  /* ---------- 按钮：一律回传主页窗执行，这边不碰游戏状态 ---------- */
  body.addEventListener('click', function (e) {
    var t = e.target.closest('[data-sell],[data-trim],[data-move],[data-sfvar],#sfBuy');
    if (!t) return;
    if (t.id === 'sfBuy') return act('cmd', { cmd: 'buy' });
    if (t.hasAttribute('data-sfvar')) return act('cmd', { cmd: 'var', id: t.getAttribute('data-sfvar') });
    if (t.hasAttribute('data-sell')) return act('cmd', { cmd: 'sell', id: t.getAttribute('data-sell') });
    if (t.hasAttribute('data-trim')) return act('cmd', { cmd: 'trim', id: t.getAttribute('data-trim') });
    if (t.hasAttribute('data-move')) return act('cmd', { cmd: 'move', id: t.getAttribute('data-move') });
  });
  body.addEventListener('change', function (e) {
    if (e.target.id !== 'sfCarpet') return;
    act('cmd', { cmd: 'carpet', v: e.target.checked ? 1 : 0 });
  });

  document.getElementById('fwClose').addEventListener('click', function () { act('close'); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') act('close');
  });

  /* ---------- 启动 ---------- */
  glOK = tryLocalGl();
  /* 告诉主页窗：这条路要不要它推帧。
   * 本地渲染成功就让它把主窗那路流停掉（省一半 GPU + 一次编码）。 */
  act(glOK ? 'gl' : 'need-frames');

  /* 新建窗口时 detail-show 可能早于监听注册 —— 主动取一次 */
  invoke('detail_take').then(function (p) {
    if (p) render(p);
    else if (glOK) { /* 没有内容：等 detail-show */ }
  });
})();
