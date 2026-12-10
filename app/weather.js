/* Open-Meteo 免密钥天气：本机缓存 + 规则提醒。
 *   天气数据需要教师显式开启并选择城市；不需要申请或填写密钥。
 *   请求失败时沿用缓存，缓存超过 48 小时则停止展示，避免把旧天气当成实时天气。 */
(function (root, factory) {
  var api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ClassBeatWeather = api;
})(typeof window !== "undefined" ? window : globalThis, function (root) {
  "use strict";

  var CACHE_KEY = "classbeat.smart.weather.cache.v2";
  var CACHE_TTL = 3 * 60 * 60 * 1000;
  var STALE_AFTER = 48 * 60 * 60 * 1000;
  var GEO_URL = "https://geocoding-api.open-meteo.com/v1/search";
  var FORECAST_URL = "https://api.open-meteo.com/v1/forecast";
  var cache = null;
  var preview = null;
  var lastState = { state: "off", message: "未开启" };

  function todayKey() {
    return new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  }
  function addDays(dateStr, n) {
    var p = String(dateStr).split("-");
    var d = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2]));
    d.setUTCDate(d.getUTCDate() + Number(n || 0));
    return d.toISOString().slice(0, 10);
  }
  function readCache() {
    if (cache) return cache;
    try {
      var raw = root.localStorage ? root.localStorage.getItem(CACHE_KEY) : null;
      cache = raw ? JSON.parse(raw) : null;
    } catch (e) { cache = null; }
    return cache;
  }
  function writeCache(value) {
    cache = value;
    try {
      if (root.localStorage) root.localStorage.setItem(CACHE_KEY, JSON.stringify(value));
    } catch (e) { /* 磁盘满时仅保留内存缓存 */ }
  }
  function buildUrl(base, params) {
    var url = new URL(base);
    Object.keys(params || {}).forEach(function (k) {
      if (params[k] !== "" && params[k] != null) url.searchParams.set(k, String(params[k]));
    });
    return url.toString();
  }
  function request(url) {
    var controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { controller.abort(); }, 12000) : null;
    var opts = controller ? { signal: controller.signal } : {};
    return fetch(url, opts).then(function (resp) {
      if (!resp.ok) throw new Error("HTTP " + resp.status);
      return resp.json();
    }).then(function (json) {
      if (timer) clearTimeout(timer);
      if (!json || json.error) throw new Error((json && json.reason) || "天气服务返回错误");
      return json;
    }, function (err) {
      if (timer) clearTimeout(timer);
      throw err;
    });
  }
  function locationOf(config) {
    if (config && config.latitude != null && config.longitude != null) {
      return { lat: Number(config.latitude), lon: Number(config.longitude) };
    }
    var id = String((config && config.locationId) || "");
    var parts = id.split(",");
    if (parts.length === 2 && isFinite(Number(parts[0])) && isFinite(Number(parts[1]))) {
      return { lat: Number(parts[0]), lon: Number(parts[1]) };
    }
    return null;
  }
  function locationKey(loc) {
    return Number(loc.lat).toFixed(4) + "," + Number(loc.lon).toFixed(4);
  }

  /* WMO weather code：只保留课堂提醒需要的分类，避免向老师展示专业代码。 */
  function kindOfCode(code) {
    var n = Number(code);
    if (!isFinite(n)) return "cloud";
    if (n === 95 || n === 96 || n === 97 || n === 99) return "storm";
    if (n >= 71 && n <= 77 || n === 85 || n === 86) return "snow";
    if (n >= 51 && n <= 67 || n >= 80 && n <= 82) return "rain";
    if (n === 45 || n === 48) return "fog";
    if (n === 1 || n === 2 || n === 3) return "cloud";
    if (n === 0) return "sun";
    return "cloud";
  }
  function textOfCode(code) {
    var n = Number(code);
    if (n === 0) return "晴";
    if (n === 1) return "多云";
    if (n === 2) return "多云";
    if (n === 3) return "阴";
    if (n === 45 || n === 48) return "雾";
    if (n >= 51 && n <= 57) return "小雨";
    if (n >= 61 && n <= 67) return "雨";
    if (n >= 71 && n <= 77) return "雪";
    if (n >= 80 && n <= 82) return "阵雨";
    if (n === 85 || n === 86) return "阵雪";
    if (n >= 95) return "雷雨";
    return "多云";
  }
  function kindOf(day) {
    if (!day) return "unknown";
    if (day.kind) return day.kind;
    if (day.weatherCode != null) return kindOfCode(day.weatherCode);
    var text = String(day.textDay || day.textNight || "");
    var icon = Number(day.iconDay || day.iconNight || 0);
    if (/雷/.test(text) || (icon >= 301 && icon <= 303)) return "storm";
    if (/雪/.test(text) || (icon >= 400 && icon < 500)) return "snow";
    if (/雨/.test(text) || (icon >= 300 && icon < 500) || Number(day.precip || 0) > 0.1) return "rain";
    if (/雾|霾|沙|尘/.test(text) || (icon >= 500 && icon < 600)) return "fog";
    if (/阴|多云/.test(text) || (icon >= 101 && icon < 300)) return "cloud";
    if (/晴/.test(text) || (icon >= 100 && icon < 200)) return "sun";
    return "cloud";
  }

  function forDate(dateStr) {
    if (preview && Array.isArray(preview.daily)) {
      for (var p = 0; p < preview.daily.length; p++) {
        if (preview.daily[p] && preview.daily[p].fxDate === dateStr) return preview.daily[p];
      }
      return null;
    }
    var c = readCache();
    if (!c || !Array.isArray(c.daily) || !c.fetchedAt) return null;
    if (Date.now() - Number(c.fetchedAt) > STALE_AFTER) return null;
    for (var i = 0; i < c.daily.length; i++) {
      if (c.daily[i] && c.daily[i].fxDate === dateStr) return c.daily[i];
    }
    return null;
  }

  function visualForDate(dateStr) {
    var day = forDate(dateStr || todayKey());
    if (!day) return null;
    return {
      kind: kindOf(day),
      text: day.textDay || day.textNight || textOfCode(day.weatherCode),
      tempMin: day.tempMin || "",
      tempMax: day.tempMax || "",
      date: day.fxDate
    };
  }

  function isBigBreak(card) {
    return !!(card && card._ctx && card._ctx.type === "ritual" && /大课间/.test(card.title || ""));
  }

  function tipFor(day, card) {
    if (!day || !day.date || !card) return "";
    var current = forDate(day.date);
    var currentKind = kindOf(current);
    if (isBigBreak(card)) {
      if (currentKind === "rain" || currentKind === "storm") return "操场可能湿滑，注意倾听广播，慢行不追跑";
      if (currentKind === "snow") return "操场可能湿滑，注意保暖，慢行不追跑";
      if (currentKind === "fog") return "能见度较低，户外活动请听从老师安排";
    }
    if (card.kind === "closed") {
      var tomorrow = forDate(addDays(day.date, 1));
      var tomorrowKind = kindOf(tomorrow);
      if (tomorrowKind === "rain" || tomorrowKind === "storm") return "明天有雨，放学记得带伞";
      if (tomorrowKind === "snow") return "明天有雪，注意防滑保暖";
      if (tomorrowKind === "fog") return "明天有雾，上学路上注意交通安全";
    }
    return "";
  }

  function state() { return Object.assign({}, lastState); }

  function refresh(cfg) {
    var config = cfg || (root.SmartConfig && root.SmartConfig.weather()) || {};
    if (!config.enabled) {
      lastState = { state: "off", message: "未开启" };
      return Promise.resolve(lastState);
    }
    var loc = locationOf(config);
    if (!loc) {
      lastState = { state: "error", message: "请先选择城市" };
      return Promise.resolve(lastState);
    }
    var id = locationKey(loc);
    var old = readCache();
    if (old && old.locationId === id && Date.now() - Number(old.fetchedAt || 0) < CACHE_TTL) {
      lastState = { state: "cached", message: "使用本机天气缓存" };
      return Promise.resolve(lastState);
    }
    lastState = { state: "loading", message: "正在获取天气" };
    var url = buildUrl(FORECAST_URL, {
      latitude: loc.lat,
      longitude: loc.lon,
      daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum",
      timezone: "Asia/Shanghai",
      forecast_days: 3
    });
    return request(url).then(function (json) {
      if (!json.daily || !Array.isArray(json.daily.time) || !json.daily.time.length) throw new Error("天气数据为空");
      var daily = json.daily.time.slice(0, 3).map(function (date, i) {
        var code = json.daily.weather_code && json.daily.weather_code[i];
        return {
          fxDate: date,
          weatherCode: code,
          textDay: textOfCode(code),
          iconDay: "",
          tempMin: json.daily.temperature_2m_min && String(json.daily.temperature_2m_min[i] ?? "") || "",
          tempMax: json.daily.temperature_2m_max && String(json.daily.temperature_2m_max[i] ?? "") || "",
          precip: json.daily.precipitation_sum && json.daily.precipitation_sum[i] || 0
        };
      });
      writeCache({
        locationId: id,
        locationName: config.locationName || "",
        updateTime: new Date().toISOString(),
        fetchedAt: Date.now(),
        daily: daily
      });
      lastState = { state: "ok", message: "天气已更新" };
      return lastState;
    }).catch(function () {
      var fallback = readCache();
      if (fallback && fallback.locationId === id && Date.now() - Number(fallback.fetchedAt || 0) <= STALE_AFTER) {
        lastState = { state: "cached", message: "网络不可用，使用本机缓存" };
      } else {
        lastState = { state: "error", message: "天气获取失败，请检查城市和网络" };
      }
      return lastState;
    });
  }

  function searchKeyword(name) {
    var keyword = String(name || "").trim().replace(/[市区县]+$/, "");
    if (!/[\u4e00-\u9fa5]/.test(keyword) || !root.Pinyin || !root.Pinyin.char) return keyword;
    return Array.prototype.map.call(keyword, function (ch) {
      var py = String(root.Pinyin.char(ch) || "").split("|")[0];
      return /[a-z]/i.test(py) ? py : ch;
    }).join("");
  }
  function searchCity(cfg, name) {
    var keyword = searchKeyword(name);
    if (!keyword) return Promise.resolve({ ok: false, locations: [], message: "请输入城市或区县名称" });
    var url = buildUrl(GEO_URL, {
      name: keyword,
      count: 8,
      language: "zh",
      countryCode: "CN"
    });
    return request(url).then(function (json) {
      var list = (json.results || []).map(function (x) {
        var lat = Number(x.latitude);
        var lon = Number(x.longitude);
        return {
          id: locationKey({ lat: lat, lon: lon }),
          name: x.name || "",
          admin: x.admin1 || "",
          city: x.admin2 || x.admin3 || "",
          country: x.country || ""
        };
      });
      return { ok: list.length > 0, locations: list, message: list.length ? "" : "没有找到这个城市" };
    }).catch(function () {
      return { ok: false, locations: [], message: "城市查询失败，请检查网络" };
    });
  }

  /* 演练专用：只改内存中的三天天气，不写 localStorage，也不伪装成真实预报。 */
  function setPreview(kind) {
    var k = String(kind || "");
    if (["sun", "cloud", "rain", "snow"].indexOf(k) < 0) {
      preview = null;
      return false;
    }
    var base = root.Clock && root.Clock.dayKey ? root.Clock.dayKey() : todayKey();
    var code = k === "sun" ? 0 : k === "cloud" ? 2 : k === "rain" ? 61 : 71;
    preview = {
      daily: [0, 1, 2].map(function (n) {
        return { fxDate: addDays(base, n), weatherCode: code, textDay: textOfCode(code) };
      })
    };
    return true;
  }

  return {
    todayKey: todayKey,
    addDays: addDays,
    kindOf: kindOf,
    kindOfCode: kindOfCode,
    textOfCode: textOfCode,
    forDate: forDate,
    visualForDate: visualForDate,
    tipFor: tipFor,
    refresh: refresh,
    searchCity: searchCity,
    state: state,
    setPreview: setPreview,
    clearPreview: function () { preview = null; },
    isPreviewing: function () { return !!preview; },
    clearCache: function () { cache = null; try { if (root.localStorage) root.localStorage.removeItem(CACHE_KEY); } catch (e) {} }
  };
});
