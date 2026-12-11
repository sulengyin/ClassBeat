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

  /* 音量状态机：0 无提示 → 1 轻声提醒 → 2 紧急提醒 → 安静足够久自动收起。
   *   一级：连续大声达到 durationMs
   *   二级：从"开始大声"算起连续达到 escalateMs（默认15秒），比一级更早于冷却
   *   收起：降到阈值以下（留 3 分贝回差防抖动）连续达到 quietMs
   * push 返回事件对象或 null：
   *   {type:"show"|"escalate"|"hide"|"level", level, db, threshold} */
  function createDetector(config, nowFn) {
    var cfg = config || {};
    var clock = nowFn || function () { return Date.now(); };
    var HYS = 3;                 // 回差：阈值附近抖动不清零计时
    var loudSince = null;        // 连续大声起点
    var quietSince = null;       // 连续安静起点
    var level = 0;
    var closedAt = null;         // 上次收起时刻，用于冷却

    function num(key, fallback, min) {
      var v = Number(cfg[key]);
      if (!isFinite(v) || v <= 0) v = fallback;
      return Math.max(min || 0, v);
    }
    return {
      push: function (db, now) {
        var t = now == null ? clock() : now;
        var value = Number(db) || 0;
        var threshold = num("threshold", 75, 1);
        var durationMs = num("durationMs", 3000, 500);
        var escalateMs = Math.max(durationMs, num("escalateMs", 15000, 1000));
        var quietMs = num("quietMs", 10000, 1000);
        var cooldownMs = num("cooldownMs", 0, 0);

        if (Number(cfg.mutedUntil || 0) > t) {
          loudSince = null; quietSince = null;
          if (level) { level = 0; closedAt = t; return { type: "hide", level: 0, db: value, reason: "muted" }; }
          return null;
        }

        if (value >= threshold) {
          quietSince = null;
          if (loudSince == null) loudSince = t;
          var held = t - loudSince;
          if (level === 0) {
            if (held >= durationMs && (closedAt == null || t >= closedAt + cooldownMs)) {
              level = 1;
              return { type: "show", level: 1, db: value, threshold: threshold };
            }
          } else if (level === 1 && held >= escalateMs) {
            level = 2;
            return { type: "escalate", level: 2, db: value, threshold: threshold };
          }
          return null;
        }

        // 回差带：既不算大声也不算安静，保持现状，避免"滴滴答答"反复计时
        if (value >= threshold - HYS) return null;

        loudSince = null;
        if (level === 0) return null;
        if (quietSince == null) quietSince = t;
        if (t - quietSince >= quietMs) {
          var from = level;
          level = 0; quietSince = null; closedAt = t;
          return { type: "hide", level: 0, from: from, db: value };
        }
        return null;
      },
      level: function () { return level; },
      reset: function () { loudSince = null; quietSince = null; level = 0; }
    };
  }

  function createMonitor(options) {
    var opt = options || {};
    var cfg = Object.assign({ enabled: false, threshold: 75, durationMs: 3000,
      escalateMs: 15000, quietMs: 10000, cooldownMs: 0, offset: 90, mutedUntil: 0 },
      opt.config || {});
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
      var event = detector.push(db);
      if (opt.onLevel) opt.onLevel(db);
      if (event) {
        event.at = Date.now();
        event.threshold = Number(cfg.threshold || 75);
        if (opt.onAlert) opt.onAlert(event);
        if (event.type === "show" && opt.onWarning) {
          opt.onWarning({ db: db, threshold: cfg.threshold, at: event.at });
        }
      }
    }

    var analyser = null;
    function start(nextConfig) {
      if (nextConfig) Object.assign(cfg, nextConfig);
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

    /* 就地改配置：检测器持有同一个 cfg 对象，状态不会被设置保存打断 */
    function update(nextConfig) {
      Object.assign(cfg, nextConfig || {});
      if (!cfg.enabled && running) stop();
    }

    function mute(minutes) {
      cfg.mutedUntil = Date.now() + Math.max(1, Number(minutes || 10)) * 60000;
      return cfg.mutedUntil;
    }

    function reset() { detector.reset(); }

    return {
      start: start,
      stop: stop,
      update: update,
      mute: mute,
      reset: reset,
      status: function () { return { state: status, message: statusMessage, config: Object.assign({}, cfg) }; }
    };
  }

  return {
    rmsToDb: rmsToDb,
    createDetector: createDetector,
    createMonitor: createMonitor
  };
});
