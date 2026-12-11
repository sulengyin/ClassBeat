/* 智能环境设置：音量监测与免密钥天气。
 *   两个功能都默认关闭；旧版本没有这些键时自动使用安全默认值。
 *   天气只保存城市和坐标，不保存任何账号或密钥。 */
(function (root) {
  "use strict";

  var KEY = {
    volume: "classbeat.smart.volume.v1",
    weather: "classbeat.smart.weather.v1"
  };

  var DEFAULT_VOLUME = {
    enabled: false,
    threshold: 75,        // 超过这个分贝算"大声"
    durationMs: 3000,     // 大声连续多少毫秒弹出轻声提醒
    escalateMs: 15000,    // 从开始大声算起连续多少毫秒升级为紧急提醒
    quietMs: 10000,       // 降到阈值以下连续多少毫秒自动收起弹窗
    cooldownMs: 0,        // 收起后多少毫秒内不再弹（默认不冷却）
    offset: 90,
    mutedUntil: 0
  };
  var DEFAULT_WEATHER = {
    enabled: false,
    locationId: "",
    locationName: "",
    latitude: "",
    longitude: ""
  };

  function read(key) {
    try {
      var raw = root.localStorage ? root.localStorage.getItem(key) : null;
      var value = raw ? JSON.parse(raw) : {};
      return value && typeof value === "object" ? value : {};
    } catch (e) {
      return {};
    }
  }

  function write(key, value) {
    try {
      if (root.localStorage) root.localStorage.setItem(key, JSON.stringify(value));
    } catch (e) { /* 隐私模式或磁盘满：本次运行仍可使用内存值 */ }
  }

  function num(value, fallback, min, max) {
    var n = Number(value);
    if (!isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
  }

  function volume() {
    var p = read(KEY.volume);
    return {
      enabled: p.enabled === true,
      threshold: num(p.threshold, DEFAULT_VOLUME.threshold, 50, 100),
      durationMs: num(p.durationMs, DEFAULT_VOLUME.durationMs, 1000, 10000),
      escalateMs: num(p.escalateMs, DEFAULT_VOLUME.escalateMs, 1000, 300000),
      quietMs: num(p.quietMs, DEFAULT_VOLUME.quietMs, 1000, 300000),
      cooldownMs: num(p.cooldownMs, DEFAULT_VOLUME.cooldownMs, 0, 300000),
      offset: num(p.offset, DEFAULT_VOLUME.offset, 0, 120),
      mutedUntil: num(p.mutedUntil, 0, 0, Date.now() + 86400000 * 365)
    };
  }

  function weather() {
    var p = read(KEY.weather);
    return {
      enabled: p.enabled === true,
      locationId: String(p.locationId || "").trim(),
      locationName: String(p.locationName || "").trim(),
      latitude: String(p.latitude || "").trim(),
      longitude: String(p.longitude || "").trim()
    };
  }

  function saveVolume(patch) {
    var next = Object.assign(volume(), patch || {});
    next.enabled = next.enabled === true;
    next.threshold = num(next.threshold, 75, 50, 100);
    next.durationMs = num(next.durationMs, 3000, 1000, 10000);
    next.escalateMs = Math.max(next.durationMs, num(next.escalateMs, 15000, 1000, 300000));
    next.quietMs = num(next.quietMs, 10000, 1000, 300000);
    next.cooldownMs = num(next.cooldownMs, 0, 0, 300000);
    next.offset = num(next.offset, 90, 0, 120);
    next.mutedUntil = num(next.mutedUntil, 0, 0, Date.now() + 86400000 * 365);
    write(KEY.volume, next);
    return next;
  }

  function saveWeather(patch) {
    var next = Object.assign(weather(), patch || {});
    next.enabled = next.enabled === true;
    next.locationId = String(next.locationId || "").trim();
    next.locationName = String(next.locationName || "").trim();
    next.latitude = String(next.latitude || "").trim();
    next.longitude = String(next.longitude || "").trim();
    write(KEY.weather, next);
    return next;
  }

  function disableWeather() {
    var next = weather();
    next.enabled = false;
    write(KEY.weather, next);
    return next;
  }

  root.SmartConfig = {
    volume: volume,
    weather: weather,
    saveVolume: saveVolume,
    saveWeather: saveWeather,
    disableWeather: disableWeather
  };
})(typeof window !== "undefined" ? window : globalThis);
