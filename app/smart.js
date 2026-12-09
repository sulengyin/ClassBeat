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

  function volumeArt(kind) {
    if (kind === "sun") {
      return '<svg viewBox="0 0 120 120"><circle cx="60" cy="60" r="22" fill="#FFD64F" stroke="#3A2A1E" stroke-width="4"/>'
        + '<g stroke="#F2703A" stroke-width="5" stroke-linecap="round"><path d="M60 10v12M60 98v12M10 60h12M98 60h12M25 25l9 9M86 86l9 9M95 25l-9 9M34 86l-9 9"/></g></svg>';
    }
    if (kind === "rain" || kind === "storm") {
      return '<svg viewBox="0 0 120 120"><path d="M28 62a20 20 0 0 1 4-39 25 25 0 0 1 47-4 21 21 0 0 1 13 43z" fill="#FFF8E7" stroke="#3A2A1E" stroke-width="4"/>'
        + '<g stroke="#3FB6D8" stroke-width="5" stroke-linecap="round"><path d="M35 78l-6 13M60 78l-6 13M85 78l-6 13"/></g>'
        + (kind === "storm" ? '<path d="M63 67l-12 18h11l-5 15 18-22H63l5-11z" fill="#FFD64F" stroke="#3A2A1E" stroke-width="3"/>' : '') + '</svg>';
    }
    if (kind === "snow") {
      return '<svg viewBox="0 0 120 120"><path d="M28 58a20 20 0 0 1 4-39 25 25 0 0 1 47-4 21 21 0 0 1 13 43z" fill="#FFF8E7" stroke="#3A2A1E" stroke-width="4"/>'
        + '<g stroke="#3FB6D8" stroke-width="4" stroke-linecap="round"><path d="M35 76v18M27 81h16M28 78l14 14M42 78L28 92M85 76v18M77 81h16M78 78l14 14M92 78L78 92"/></g></svg>';
    }
    if (kind === "fog") {
      return '<svg viewBox="0 0 120 120"><path d="M28 52a20 20 0 0 1 4-39 25 25 0 0 1 47-4 21 21 0 0 1 13 43z" fill="#FFF8E7" stroke="#3A2A1E" stroke-width="4"/>'
        + '<g stroke="#9B8672" stroke-width="5" stroke-linecap="round"><path d="M18 72h84M28 86h64M18 100h84"/></g></svg>';
    }
    return '<svg viewBox="0 0 120 120"><path d="M28 62a20 20 0 0 1 4-39 25 25 0 0 1 47-4 21 21 0 0 1 13 43z" fill="#FFF8E7" stroke="#3A2A1E" stroke-width="4"/>'
      + '<path d="M42 76a18 18 0 0 1 4-35 22 22 0 0 1 41-3 18 18 0 0 1 10 38z" fill="#F8EFDF" stroke="#3A2A1E" stroke-width="4"/></svg>';
  }

  function renderWeather(dateStr) {
    var art = document.getElementById("weatherArt");
    if (!art) return;
    var cfg = root.SmartConfig.weather();
    var visual = cfg.enabled ? root.ClassBeatWeather.visualForDate(dateStr) : null;
    if (!visual) {
      art.classList.remove("show");
      artSig = "";
      return;
    }
    var sig = visual.kind + "|" + visual.text;
    if (sig !== artSig) {
      artSig = sig;
      art.dataset.weather = visual.kind;
      art.innerHTML = volumeArt(visual.kind);
      var label = el("span", "weather-art-label", visual.text + (visual.tempMax ? "　" + visual.tempMin + "~" + visual.tempMax + "℃" : ""));
      art.appendChild(label);
    }
    art.classList.add("show");
  }

  function refreshWeather() {
    var cfg = root.SmartConfig.weather();
    if (!cfg.enabled) {
      renderWeather(root.ClassBeatWeather.todayKey());
      return Promise.resolve(root.ClassBeatWeather.state());
    }
    return root.ClassBeatWeather.refresh(cfg).then(function (state) {
      renderWeather(root.ClassBeatWeather.todayKey());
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
