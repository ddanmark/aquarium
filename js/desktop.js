/* 桌面壳桥接层（Tauri）
 * 仅在桌面壳环境生效：检测 __TAURI__ 全局 + ?mode=desk。
 * 职责收敛为三件事：提供 invoke/event 的统一入口、标记 desk 模式、
 * 把壳发来的 desk-cmd 分发给 app.js 注册的处理器。
 * 游戏本体逻辑不写在这里，app.js 通过 AW_DESKTOP.hook 挂回调。 */
(function () {
  var T = window.__TAURI__ || null;
  var desk = !!T && /mode=desk/.test(location.search);
  var home = !!T && /mode=home/.test(location.search);

  var handlers = [];
  var cursor = { nx: .5, ny: .5, desk: true };   // 壳层 15Hz 上报的光标位置（供投喂落点等使用）
  var visibility = { hidden: false, reason: '' };   // 锁屏 / 缸被别的窗口盖住时壳层通知暂停渲染；reason = 'lock' | 'cover'
  var power = { battery: false };        // 壳层 ~10s 上报电源状态（电池→渲染 30fps）

  var api = {
    desk: desk,
    home: home,
    invoke: function (cmd, args) {
      if (T && T.core && T.core.invoke) return T.core.invoke(cmd, args || {});
      return Promise.resolve(null);
    },
    listen: function (ev, fn) {
      if (T && T.event && T.event.listen) return T.event.listen(ev, fn);
      return Promise.resolve(function () { });
    },
    /* 广播事件（主窗 → 壳层/其它窗口） */
    emit: function (ev, payload) {
      try {
        if (T && T.event && T.event.emit) return T.event.emit(ev, payload);
      } catch (e) { }
    },
    /* app.js 启动时挂接命令处理器；壳事件到达后逐个调用 */
    hook: function (fn) { handlers.push(fn); },
    cursor: cursor,
    visibility: visibility,
    power: power,

    /* 存档镜像到壳层文件（%APPDATA%），localStorage 仍是运行时主存 */
    saveFile: function (json) {
      try { api.invoke('desktop_save', { json: json }).catch(function () { }); } catch (e) { }
    },

    /* Windows 系统通知（繁殖 / 死亡 / 生病提醒） */
    notify: function (body, title) {
      try { api.invoke('notify', { title: title || '澄屿水族箱', body: String(body) }).catch(function () { }); } catch (e) { }
    }
  };
  window.AW_DESKTOP = api;

  if (!desk) return;

  /* desk 模式标记要尽早落 DOM：inline 脚本已处理首帧，这里兜底再设一次 */
  document.documentElement.classList.add('desk');

  api.listen('desk-cmd', function (e) {
    var p = e.payload || {};
    handlers.forEach(function (fn) { fn(p); });
  });
  api.listen('desk-cursor', function (e) {
    var p = e.payload || {};
    if (typeof p.nx === 'number') cursor.nx = p.nx;
    if (typeof p.ny === 'number') cursor.ny = p.ny;
    cursor.desk = !!p.desk;
    cursor.x = p.x; cursor.y = p.y;
  });
  api.listen('desk-visibility', function (e) {
    var p = e.payload || {};
    visibility.hidden = !!p.hidden;
    visibility.reason = p.reason || '';   // 'cover' 受主页「被其他窗口盖住时自动静帧」开关控制，'lock' 不受
  });
  api.listen('desk-power', function (e) {
    power.battery = !!(e.payload && e.payload.battery);
  });
  /* JS 错误回传壳层日志（桌面壳排障） */
  window.addEventListener('error', function (e) {
    try { api.invoke('desktop_log', { msg: 'error: ' + e.message + ' @' + (e.filename || '?') + ':' + e.lineno }); } catch (err) { }
  });
  window.addEventListener('unhandledrejection', function (e) {
    try { api.invoke('desktop_log', { msg: 'rejection: ' + (e.reason && e.reason.message || e.reason) }); } catch (err) { }
  });
})();
