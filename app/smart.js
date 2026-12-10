/* 智能环境功能入口：把音量监测、天气缓存和大屏视觉/提醒接起来。 */
(function (root) {
  "use strict";
  var monitor = null;
  var weatherTimer = null;
  var alertTimer = null;
  var artSig = "";
  var ready = false;

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function ensureDom() {
    if (document.getElementById("weatherArt")) return;
    var bg = el("div", "weather-bg");
    bg.id = "weatherBg";
    bg.setAttribute("aria-hidden", "true");
    document.body.appendChild(bg);

    var art = el("div", "weather-art");
    art.id = "weatherArt";
    art.setAttribute("aria-hidden", "true");
    document.body.appendChild(art);

    var alert = el("div", "volume-alert");
    alert.id = "volumeAlert";
    alert.setAttribute("role", "alert");
    alert.hidden = true;
    var icon = el("div", "volume-alert-icon", "♪");
    var box = el("div", "volume-alert-box");
    box.appendChild(el("strong", null, "声音有点大了"));
    box.appendChild(el("span", null, "请轻声交流，给彼此一个安静的空间"));
    var actions = el("div", "volume-alert-actions");
    var mute = el("button", "volume-mute", "安静10分钟");
    mute.type = "button";
    mute.addEventListener("click", function () {
      var until = Date.now() + 10 * 60000;
      root.SmartConfig.saveVolume({ mutedUntil: until });
      if (monitor) monitor.update(root.SmartConfig.volume());
      hideAlert();
    });
    var dismiss = el("button", "volume-dismiss", "知道了");
    dismiss.type = "button";
    dismiss.addEventListener("click", hideAlert);
    actions.appendChild(mute); actions.appendChild(dismiss);
    box.appendChild(actions);
    alert.appendChild(icon); alert.appendChild(box);
    document.body.appendChild(alert);
  }

  function hideAlert() {
    var n = document.getElementById("volumeAlert");
    if (n) n.hidden = true;
    if (alertTimer) { clearTimeout(alertTimer); alertTimer = null; }
  }

  function showAlert(info) {
    if (!ready || document.body.classList.contains("editing")) return;
    if (document.body.dataset.alert === "1") return;
    var cfg = root.SmartConfig.volume();
    if (Number(cfg.mutedUntil || 0) > Date.now()) return;
    var n = document.getElementById("volumeAlert");
    if (!n) return;
    var text = n.querySelector(".volume-alert-box span");
    if (text) text.textContent = "当前约 " + Math.round(info.db) + " 分贝，请轻声交流";
    n.hidden = false;
    if (alertTimer) clearTimeout(alertTimer);
    alertTimer = setTimeout(hideAlert, 8000);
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
        onLevel: function () {},
        onWarning: showAlert,
        canMonitor: function () {
          return !document.hidden && !document.body.classList.contains("editing")
            && document.body.dataset.alert !== "1";
        },
        onStatus: function () {}
      });
    } else {
      monitor.update(cfg);
    }
    if (cfg.enabled) {
      if (monitor.status().state !== "running") monitor.start(cfg);
    } else if (monitor.status().state === "running") {
      monitor.stop();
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
  }

  root.SmartEnv = {
    init: init,
    render: render,
    refreshWeather: refreshWeather,
    applyVolumeConfig: applyVolumeConfig,
    volumeStatus: function () { return monitor ? monitor.status() : { state: "off" }; }
  };

  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
    else init();
  }
})(typeof window !== "undefined" ? window : globalThis);
