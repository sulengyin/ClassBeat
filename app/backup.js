/* 配置自动备份：老师不用点任何按钮。
 *
 * 教室的实际用法是双击桌面 ClassBeat 图标 → 壳子把窗口指到
 * 127.0.0.1:<端口>/screen，所以主力路径是：页面每十秒比一次配置签名，变了就把整份导出 JSON
 * POST 给本机服务，服务按天落 backups/config/rhythm-日期.json，留最近 14 天。
 *
 * file:// 打开时写不进磁盘，退化成浏览器里一格副本（rhythm.autobak.v1），
 * 只保最近一次，面板里能恢复；不报错、不弹窗、不拖慢大屏。
 *
 * 一切失败都吞掉：备份坏了是小事，打断课堂是大事。
 */
(function (root) {
  "use strict";

  var KEY = "rhythm.autobak.v1";     // file:// 用的单格副本
  var EXPORT_KEY = "rhythm.export.v1"; // 上次手动导出设置的时间
  var STALE = 30 * 24 * 3600 * 1000; // 一个月没导出，就算「很久没导」
  var TICK = 10 * 1000;              // 十秒比一次：改完最多十秒落盘（手机编辑器取底稿，快比慢好）
  var FIRST = 3 * 1000;              // 启动 3 秒后再备份，别和首屏抢时间
  var SLOW = 5 * 60 * 1000;          // file:// 没有写盘压力，五分钟一次就够
  var MAX_BYTES = 400 * 1024;        // localStorage 一格别撑爆，超了就只留服务端

  var mode = "";
  var lastSig = "";
  var lastDay = "";
  var timer = 0;

  function loopbackHttp() {
    var l = root.location || {};
    if (!/^https?:$/.test(l.protocol || "")) return false;
    var host = l.hostname || "";
    return host === "127.0.0.1" || host === "localhost"
      || host === "::1" || host === "[::1]";
  }

  /* 空壳页面也会导出一份配置，格式合法但没班名；这种快照盖掉真备份最坏事。 */
  function usable(obj) {
    var meta = (obj && obj.config && obj.config.meta) || {};
    return !!(meta.klass || meta.school);
  }

  function snapshotText() {
    var cfg = null;
    try { cfg = root.Store.exportAll(); } catch (e) { return ""; }
    if (!usable(cfg)) return "";
    /* savedAt 每次都变，去掉它才能比对「配置有没有真的动过」 */
    delete cfg.savedAt;
    try { return JSON.stringify(cfg); } catch (e) { return ""; }
  }

  function signature(text) {
    var h = 0;
    for (var i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
    return text.length + ":" + h;
  }

  function post(text) {
    if (!root.fetch) return;
    try {
      /* PRR-01 SEC-03：写接口要求令牌。取不到就安静跳过，下一次 tick 再试，
         自动备份失败不能挡住大屏。 */
      var tok = root.Remote && root.Remote.token;
      var headers = { "Content-Type": "application/json" };
      if (tok) headers["X-ClassBeat-Token"] = tok;
      root.fetch("/api/config/snapshot", {
        method: "POST",
        headers: headers,
        body: text,
        keepalive: true,
        cache: "no-store"
      }).then(function (r) {
        return r && r.ok ? r.json() : null;
      }).then(function (d) {
        if (d && d.ok && d.day) lastDay = d.day;
      }).catch(function () { /* 服务没起或断网：下次再试 */ });
    } catch (e) { /* 老浏览器没有 fetch：放弃，导出按钮还在 */ }
  }

  function saveLocal(text) {
    try {
      if (text.length > MAX_BYTES) return false;
      root.localStorage.setItem(KEY, JSON.stringify({
        savedAt: new Date().toISOString(),
        data: JSON.parse(text)
      }));
      return true;
    } catch (e) { return false; }
  }

  function tick() {
    var text = snapshotText();
    if (!text) return;
    var sig = signature(text);
    if (sig === lastSig) return;
    lastSig = sig;
    if (mode === "http") post(text);
    else if (saveLocal(text)) lastDay = "浏览器本地";
  }

  function start() {
    mode = loopbackHttp() ? "http" : "local";
    if (mode === "http") {
      root.setTimeout(tick, FIRST);
      timer = root.setInterval(tick, TICK);
    } else {
      root.setTimeout(tick, FIRST + 7000);
      timer = root.setInterval(tick, SLOW);
    }
    try {
      document.addEventListener("visibilitychange", function () {
        if (document.visibilityState === "hidden") tick();
      });
    } catch (e) { /* 没有 document：测试环境，忽略 */ }
    if (mode === "http" && !skipRestore()) bootRestore();
  }

  /* 本地班名（当前 origin 里生效的配置；空壳/样例包也有班名） */
  function currentKlass() {
    try {
      var full = root.Store.exportAll();
      var meta = (full && full.config && full.config.meta) || {};
      return meta.klass || meta.school || "";
    } catch (e) { return ""; }
  }

  /* 开机自动恢复（2026-11-19 真机反馈：换浏览器/端口漂移后配置"没了"）。
     localStorage 按 origin 隔离：导入数据时的浏览器或端口与开机自启
     打开的不一致时，新 origin 里是样例空壳，老师看到的就是"数据没了"。
     其实配置一直躺在服务端 backups/config/ 里（每 10 秒同步落盘）——
     这里把"提示手动恢复"升级为"自动恢复"：
       本机有快照 且 本机从没配置过（空壳 origin）
         → 说明这个 origin 不是老师配过的那份 → 静默恢复最新快照 → 刷新。
       本机配置过（导入/改过，哪怕班名和旧备份不同）→ 一个字都不动。
     恢复后 backup 循环会把配置写进新 origin，以后再漂移也照样能回来。

     【2026-12-16 修复】判据从「快照班名 ≠ 当前班名」改成「本机是否配置过」。
     旧判据把「老师在同一台机器导入了另一个班的数据」误判成 origin 漂移：
     导入后 700ms 刷新，5 秒后 bootRestore 看到新班名 ≠ 旧备份班名，
     就把刚导入的正确数据覆盖回旧数据——老师看到的就是「对的只显示几秒」。
     空壳 origin 的可靠特征是本机没有任何配置痕迹，不是班名不同。
     ?nosync=1（测试把浏览器时钟钉死时）豁免：e2e 的页面都是全新
     origin，服务端快照是上一轮测试留下的别的班名——不豁免的话，
     开机 2 秒后页面会被静默恢复 + 刷新，打断正在跑的用例。 */
  function skipRestore() {
    try { return new URLSearchParams(root.location.search).get("nosync") === "1"; }
    catch (e) { return false; }
  }

  function bootRestore() {
    root.setTimeout(function () {
      /* 先判「本机配置过没有」：配置过就绝不静默恢复。
         这条必须在发请求之前——导入后 5 秒正是这个判断在挡旧备份回灌。 */
      if (root.Store.hasLocalConfig && root.Store.hasLocalConfig()) return;
      list(function (items) {
        if (!items || !items.length) return;          // 服务端没有备份：首次安装，正常
        var day = items[0].day;
        try {
          root.fetch("/api/config/backup/" + encodeURIComponent(day),
                     { cache: "no-store" })
            .then(function (r) { return r && r.ok ? r.json() : null; })
            .then(function (d) {
              if (!d) return showRestoreHint(items);
              var klass = ((d.config || {}).meta || {}).klass
                          || ((d.config || {}).meta || {}).school || "";
              if (!klass) return showRestoreHint(items);
              /* 班名一致仍保留快路径：本机没配置过、快照班名恰好等于样例班名
                 时不必白恢复一次；真正的门槛是上面的 hasLocalConfig。 */
              if (klass === currentKlass()) return;
              apply(d, function (r) {
                if (r && r.ok) {
                  try { root.location.reload(); } catch (e) { /* 测试环境 */ }
                } else {
                  showRestoreHint(items);
                }
              });
            })
            .catch(function () { /* 连不上服务：当没有备份 */ });
        } catch (e) { /* 老浏览器：退化为提示 */ }
      });
    }, FIRST + 2000);
  }

  /* 自动恢复不可用时的原提示（手动恢复入口在「⋯」菜单） */
  function showRestoreHint(items) {
    var box = document.getElementById("tip");
    var txt = document.getElementById("tipText");
    if (!box || !txt) return;
    txt.textContent = "这台电脑上有 " + items[0].day + " 的备份，"
      + "「⋯ → 编辑 → 带走这些修改」里可以恢复。";
    box.hidden = false;
  }

  /* ---- 面板用的接口 ---- */

  function list(cb) {
    if (mode !== "http" || !root.fetch) return cb([]);
    try {
      root.fetch("/api/config/backup", { cache: "no-store" })
        .then(function (r) { return r && r.ok ? r.json() : null; })
        .then(function (d) { cb((d && d.ok && d.items) || []); })
        .catch(function () { cb([]); });
    } catch (e) { cb([]); }
  }

  function local() {
    try {
      var raw = root.localStorage.getItem(KEY);
      if (!raw) return null;
      var obj = JSON.parse(raw);
      return obj && obj.data ? obj : null;
    } catch (e) { return null; }
  }

  function lastExport() {
    try { return Number(root.localStorage.getItem(EXPORT_KEY)) || 0; }
    catch (e) { return 0; }
  }

  function noteExport() {
    try { root.localStorage.setItem(EXPORT_KEY, String(Date.now())); }
    catch (e) { /* 存不了也不耽误导出本身 */ }
  }

  /* 只有 file:// 需要催导出：8765 有服务端每天落盘，再提醒就是噪音。
     没导出过算「很久」；超过 30 天也算。空配置没东西可导，不提醒。 */
  function staleExport(now) {
    if (mode === "http") return false;
    if (!snapshotText()) return false;
    var t = lastExport();
    return !t || (now || Date.now()) - t > STALE;
  }

  function apply(obj, cb) {
    var r = null;
    try { r = root.Store.importAll(obj); } catch (e) { r = null; }
    cb(r || { ok: false, why: "这份备份打不开" });
  }

  function restore(day, cb) {
    if (mode !== "http" || !root.fetch) {
      return cb({ ok: false, why: "当前不是 8765 打开，读不到磁盘备份" });
    }
    try {
      root.fetch("/api/config/backup/" + encodeURIComponent(day), { cache: "no-store" })
        .then(function (r) { return r && r.ok ? r.json() : null; })
        .then(function (d) {
          if (!d) return cb({ ok: false, why: "这份备份读不出来" });
          apply(d, cb);
        })
        .catch(function () { cb({ ok: false, why: "连不上本机服务" }); });
    } catch (e) { cb({ ok: false, why: "连不上本机服务" }); }
  }

  function restoreLocal(cb) {
    var obj = local();
    if (!obj) return cb({ ok: false, why: "浏览器里没有本地副本" });
    apply(obj.data, cb);
  }

  root.Backup = {
    start: start,
    tick: tick,
    mode: function () { return mode; },
    day: function () { return lastDay; },
    list: list,
    local: local,
    lastExport: lastExport,
    noteExport: noteExport,
    staleExport: staleExport,
    restore: restore,
    restoreLocal: restoreLocal
  };

  if (root.Store) start();
})(window);
