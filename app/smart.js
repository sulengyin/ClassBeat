/* 智能环境功能入口：把音量监测、天气缓存和大屏视觉/提醒接起来。 */
(function (root) {
  "use strict";
  var monitor = null;
  var weatherTimer = null;
  var artSig = "";
  var ready = false;

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  /* 音量卡片文案：一级轻声提醒，二级紧急提醒。
     二级不用纯红——红只留给老师手勾的"紧急"——改用更深的橙加一次抖动。 */
  var VOLUME_COPY = {
    1: { pill: "轻声提醒", title: "声音有点大了", icon: "♪" },
    2: { pill: "还没静下来", title: "请安静一下", icon: "♪" }
  };
  var alertLevel = 0;
  var alertCfg = null;
  var demoShowing = false;      // 演练卡片：老师从设置里看效果，不走麦克风

  function buildAlert() {
    var alert = el("div", "volume-alert");
    alert.id = "volumeAlert";
    alert.dataset.level = "1";
    alert.hidden = true;
    alert.setAttribute("role", "alert");
    alert.setAttribute("aria-live", "assertive");

    var card = el("div", "volume-alert-card");
    var pill = el("div", "volume-alert-pill");
    pill.appendChild(el("i", "volume-alert-dot"));
    pill.appendChild(el("span", "volume-alert-pill-text", VOLUME_COPY[1].pill));
    card.appendChild(pill);

    var main = el("div", "volume-alert-main");
    var icon = el("div", "volume-alert-icon", VOLUME_COPY[1].icon);
    icon.setAttribute("aria-hidden", "true");
    main.appendChild(icon);
    main.appendChild(el("strong", "volume-alert-title", VOLUME_COPY[1].title));
    card.appendChild(main);

    var meter = el("div", "volume-alert-meter");
    meter.setAttribute("aria-hidden", "true");
    meter.appendChild(el("i"));
    card.appendChild(meter);

    var note = el("div", "volume-alert-note");
    note.appendChild(el("span", "volume-alert-db", "现在约 80 分贝"));
    note.appendChild(el("span", "volume-alert-hint", "安静下来会自动收起"));
    card.appendChild(note);

    alert.appendChild(card);
    return alert;
  }

  function ensureDom() {
    if (document.getElementById("volumeAlert")) return;
    var bg = el("div", "weather-bg");
    bg.id = "weatherBg";
    bg.setAttribute("aria-hidden", "true");
    document.body.appendChild(bg);

    var art = el("div", "weather-art");
    art.id = "weatherArt";
    art.setAttribute("aria-hidden", "true");
    document.body.appendChild(art);

    document.body.appendChild(buildAlert());
  }

  /* 收起卡片只改视觉；状态机自己的 level 由 audio 那边维护 */
  function hideAlert() {
    var n = document.getElementById("volumeAlert");
    alertLevel = 0;
    demoShowing = false;
    if (!n) return;
    n.hidden = true;
    n.dataset.level = "1";
    var card = n.querySelector(".volume-alert-card");
    if (card) card.classList.remove("escalating");
  }

  function paintAlert(level, info) {
    var n = document.getElementById("volumeAlert");
    if (!n) return;
    var copy = VOLUME_COPY[level] || VOLUME_COPY[1];
    var cfg = alertCfg || root.SmartConfig.volume();
    n.dataset.level = String(level);
    n.querySelector(".volume-alert-pill-text").textContent = copy.pill;
    n.querySelector(".volume-alert-title").textContent = copy.title;
    n.querySelector(".volume-alert-icon").textContent = copy.icon;
    var hint = n.querySelector(".volume-alert-hint");
    if (hint) {
      hint.textContent = "安静 " + Math.round(Number(cfg.quietMs || 10000) / 1000) + " 秒后自动收起";
    }
    // 分贝条按 0~120 画，阈值画一根刻度线，学生能看见自己压没压下去
    var pct = Math.min(100, Math.max(0, Number(cfg.threshold || 75) / 120 * 100));
    n.style.setProperty("--vol-th", pct.toFixed(1) + "%");
    updateMeter(info && info.db);
  }

  function updateMeter(db) {
    var n = document.getElementById("volumeAlert");
    if (!n || n.hidden) return;
    var value = Number(db);
    if (!isFinite(value)) return;
    var bar = n.querySelector(".volume-alert-meter i");
    if (bar) bar.style.width = Math.max(1.5, Math.min(100, value / 120 * 100)).toFixed(1) + "%";
    var text = n.querySelector(".volume-alert-db");
    if (text) text.textContent = "现在约 " + Math.round(value) + " 分贝";
  }

  function showVolumeAlert(info, force) {
    if (!ready) return;
    var n = document.getElementById("volumeAlert");
    if (!n) return;
    if (!force) {
      if (document.body.classList.contains("editing")) return;
      if (document.body.dataset.alert === "1") return;
    }
    var cfg = root.SmartConfig.volume();
    if (!force && Number(cfg.mutedUntil || 0) > Date.now()) return;
    alertCfg = cfg;
    var next = Number(info && info.level) || 1;
    var upgraded = next > alertLevel && alertLevel > 0;
    paintAlert(next, info);
    alertLevel = next;
    n.hidden = false;
    var card = n.querySelector(".volume-alert-card");
    if (card) {
      card.classList.remove("escalating");
      if (upgraded) {
        void card.offsetWidth;          // 强制回流，抖动才能重播
        card.classList.add("escalating");
      }
    }
  }

  /* 演练：按 1/2 直接摆出对应级别的卡片，0 收起。不读麦克风，不改任何设置。
     地址加 ?volpreview=1|2 时启动后立刻摆一张，方便一眼看效果。 */
  function previewVolume(level) {
    var lv = Number(level) || 0;
    if (lv !== 1 && lv !== 2) { hideAlert(); return 0; }
    var cfg = root.SmartConfig.volume();
    alertCfg = cfg;
    showVolumeAlert({ level: lv, db: lv === 2 ? 86 : 81, threshold: cfg.threshold }, true);
    demoShowing = lv > 0;
    return lv;
  }

  function onVolumeAlert(event) {
    if (!event) return;
    if (event.type === "hide") { hideAlert(); return; }
    showVolumeAlert(event);
  }

  function renderWeather(dateStr) {
    var bg = document.getElementById("weatherBg");
    if (!bg) return;
    var cfg = root.SmartConfig.weather();
    var visual = root.ClassBeatWeather.visualForDate(dateStr);
    if (!cfg.enabled && !root.ClassBeatWeather.isPreviewing()) visual = null;
    if (!visual) {
      bg.classList.remove("show");
      delete document.body.dataset.weather;
      artSig = "";
      return;
    }
    var sig = visual.kind + "|" + visual.text;
    if (sig !== artSig) {
      artSig = sig;
      bg.dataset.weather = visual.kind;
      document.body.dataset.weather = visual.kind;
      bg.classList.remove("show");
      requestAnimationFrame(function () { bg.classList.add("show"); });
    } else {
      bg.classList.add("show");
    }
  }

  function currentDate() {
    return root.Clock && root.Clock.dayKey ? root.Clock.dayKey() : root.ClassBeatWeather.todayKey();
  }

  function refreshWeather() {
    var cfg = root.SmartConfig.weather();
    if (!cfg.enabled || root.ClassBeatWeather.isPreviewing()) {
      renderWeather(currentDate());
      return Promise.resolve(root.ClassBeatWeather.state());
    }
    return root.ClassBeatWeather.refresh(cfg).then(function (state) {
      renderWeather(currentDate());
      return state;
    });
  }

  function applyVolumeConfig() {
    var cfg = root.SmartConfig.volume();
    if (!monitor) {
      monitor = root.ClassBeatVolume.createMonitor({
        config: cfg,
        onLevel: updateMeter,
        onAlert: onVolumeAlert,
        canMonitor: function () {
          var ok = !document.hidden && !document.body.classList.contains("editing")
            && document.body.dataset.alert !== "1";
          // 进编辑、老师拉紧急、切到后台：卡片先收起，状态机清零，回来重新判断
          if (!ok && alertLevel && !demoShowing) { hideAlert(); if (monitor) monitor.reset(); }
          return ok;
        },
        onStatus: function () {}
      });
    } else {
      monitor.update(cfg);
    }
    if (cfg.enabled) {
      if (monitor.status().state !== "running") monitor.start(cfg);
    } else {
      hideAlert();
      if (monitor.status().state === "running") monitor.stop();
    }
    return monitor.status();
  }

  function render(state) {
    if (!ready) return;
    var date = state && state.date ? state.date
      : (root.Store && root.Store.dayKey ? root.Store.dayKey() : root.ClassBeatWeather.todayKey());
    renderWeather(date);
  }

  function init() {
    if (ready) return;
    ready = true;
    ensureDom();
    applyVolumeConfig();
    refreshWeather();
    weatherTimer = setInterval(refreshWeather, 3 * 60 * 60 * 1000);
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) refreshWeather();
    });
    var lv = Number((root.location && new URLSearchParams(root.location.search || "").get("volpreview")) || 0);
    if (lv === 1 || lv === 2) previewVolume(lv);
  }

  root.SmartEnv = {
    init: init,
    render: render,
    refreshWeather: refreshWeather,
    applyVolumeConfig: applyVolumeConfig,
    previewVolume: previewVolume,
    volumeStatus: function () { return monitor ? monitor.status() : { state: "off" }; }
  };

  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
    else init();
  }
})(typeof window !== "undefined" ? window : globalThis);
