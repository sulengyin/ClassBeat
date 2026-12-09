/* 教室环境音量提醒：本机麦克风 → Web Audio RMS → 相对分贝。
 *   不录音、不上传、不保存音频；默认关闭。浏览器测到的是 dBFS，需由老师用校准值
 *   换算成接近现场声压级的读数。本模块只做课堂提醒，不作为专业计量或评价依据。 */
(function (root, factory) {
  var api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ClassBeatVolume = api;
})(typeof window !== "undefined" ? window : globalThis, function (root) {
  "use strict";

  function rmsToDb(rms, offset) {
    var value = Number(rms);
    if (!isFinite(value) || value <= 0) return 0;
    var db = 20 * Math.log10(value) + Number(offset || 0);
    return Math.max(0, Math.min(120, Math.round(db * 10) / 10));
  }

  function createDetector(config, nowFn) {
    var cfg = config || {};
    var aboveSince = null;
    var nextWarningAt = 0;
    var clock = nowFn || function () { return Date.now(); };
    return {
      push: function (db, now) {
        var t = now == null ? clock() : now;
        if (Number(cfg.mutedUntil || 0) > t) {
          aboveSince = null;
          return false;
        }
        if (Number(db) < Number(cfg.threshold || 75)) {
          aboveSince = null;
          return false;
        }
        if (aboveSince == null) aboveSince = t;
        if (t - aboveSince < Number(cfg.durationMs || 3000)) return false;
        if (t < nextWarningAt) return false;
        aboveSince = null;
        nextWarningAt = t + Number(cfg.cooldownMs || 60000);
        return true;
      },
      reset: function () { aboveSince = null; }
    };
  }

  function createMonitor(options) {
    var opt = options || {};
    var cfg = Object.assign({ enabled: false, threshold: 75, durationMs: 3000,
      cooldownMs: 60000, offset: 90, mutedUntil: 0 }, opt.config || {});
    var stream = null;
    var context = null;
    var source = null;
    var timer = null;
    var detector = createDetector(cfg);
    var running = false;
    var status = "off";
    var statusMessage = "未开启";

    function setStatus(value, message) {
      status = value;
      statusMessage = message || "";
      if (opt.onStatus) opt.onStatus({ state: value, message: statusMessage });
    }

    function stop() {
      running = false;
      if (timer) { clearInterval(timer); timer = null; }
      try { if (source) source.disconnect(); } catch (e) { /* 已断开 */ }
      try { if (stream) stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) { /* 已停止 */ }
      try { if (context && context.close) context.close(); } catch (e) { /* 已关闭 */ }
      stream = null; context = null; source = null;
      setStatus("off", "未开启");
    }

    function tick() {
      if (!running || !analyser) return;
      if (opt.canMonitor && !opt.canMonitor()) return;
      var buffer = new Float32Array(analyser.fftSize);
      analyser.getFloatTimeDomainData(buffer);
      var sum = 0;
      for (var i = 0; i < buffer.length; i++) sum += buffer[i] * buffer[i];
      var rms = Math.sqrt(sum / buffer.length);
      var db = rmsToDb(rms, cfg.offset);
      if (opt.onLevel) opt.onLevel(db);
      if (detector.push(db)) {
        if (opt.onWarning) opt.onWarning({ db: db, threshold: cfg.threshold, at: Date.now() });
      }
    }

    var analyser = null;
    function start(nextConfig) {
      if (nextConfig) cfg = Object.assign({}, cfg, nextConfig);
      if (running) return Promise.resolve({ ok: true, state: "running" });
      if (!cfg.enabled) return Promise.resolve({ ok: false, state: "off", message: "音量监测未开启" });
      if (!root.navigator || !root.navigator.mediaDevices || !root.navigator.mediaDevices.getUserMedia) {
        setStatus("error", "当前环境不支持麦克风，请使用桌面版并检查系统权限");
        return Promise.resolve({ ok: false, state: "error", message: "当前环境不支持麦克风" });
      }
      setStatus("starting", "正在连接麦克风");
      return root.navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: 1
        },
        video: false
      }).then(function (mediaStream) {
        stream = mediaStream;
        var AudioCtx = root.AudioContext || root.webkitAudioContext;
        if (!AudioCtx) throw new Error("当前环境不支持音频分析");
        context = new AudioCtx();
        source = context.createMediaStreamSource(stream);
        analyser = context.createAnalyser();
        analyser.fftSize = 2048;
        analyser.smoothingTimeConstant = 0;
        source.connect(analyser);
        detector = createDetector(cfg);
        running = true;
        setStatus("running", "正在本机监测，不录音、不上传");
        timer = setInterval(tick, 250);
        if (context.resume) context.resume();
        return { ok: true, state: "running" };
      }).catch(function (err) {
        stop();
        var name = err && err.name;
        var message = name === "NotAllowedError" || name === "SecurityError"
          ? "麦克风权限被拒绝，请在系统设置中允许 ClassBeat 使用麦克风"
          : "未找到可用麦克风，请检查设备连接";
        setStatus("error", message);
        return { ok: false, state: "error", message: message };
      });
    }

    function update(nextConfig) {
      cfg = Object.assign({}, cfg, nextConfig || {});
      detector = createDetector(cfg);
      if (!cfg.enabled && running) stop();
    }

    function mute(minutes) {
      cfg.mutedUntil = Date.now() + Math.max(1, Number(minutes || 10)) * 60000;
      detector = createDetector(cfg);
      return cfg.mutedUntil;
    }

    return {
      start: start,
      stop: stop,
      update: update,
      mute: mute,
      status: function () { return { state: status, message: statusMessage, config: Object.assign({}, cfg) }; }
    };
  }

  return {
    rmsToDb: rmsToDb,
    createDetector: createDetector,
    createMonitor: createMonitor
  };
});
