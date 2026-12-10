/* 智能环境回归：音量阈值、免密钥天气规则、缓存与网络边界。 */
const fs = require("fs");
const path = require("path");
const ROOT = path.resolve(__dirname, "..");
global.window = global;
const store = new Map();
global.localStorage = {
  getItem: k => store.has(k) ? store.get(k) : null,
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: k => store.delete(k)
};
function load(f) {
  const code = fs.readFileSync(path.join(ROOT, f), "utf8");
  new Function("module", "exports", "require", "self", code)(undefined, undefined, undefined, global);
}
["app/smart-config.js", "app/volume.js", "app/pinyin.js", "app/weather.js"].forEach(load);
const V = global.ClassBeatVolume;
let W = global.ClassBeatWeather;
const C = global.SmartConfig;
let pass = 0, fail = 0;
function check(ok, title, detail) {
  console.log((ok ? "PASS  " : "FAIL  ") + title + (detail ? " · " + detail : ""));
  ok ? pass++ : fail++;
}
function cache(daily, age) {
  store.set("classbeat.smart.weather.cache.v2", JSON.stringify({
    locationId: "31.8000,119.9000", locationName: "常州", fetchedAt: Date.now() - (age || 0), daily
  }));
  load("app/weather.js");
  W = global.ClassBeatWeather;
}

async function main() {
  check(C.volume().enabled === false && C.volume().threshold === 75, "音量默认关闭且阈值为75");
  check(C.weather().enabled === false && !("credential" in C.weather()), "天气默认关闭且无凭据字段");
  check(V.rmsToDb(0.1, 90) === 70, "RMS换算相对分贝正确");

  let now = 0;
  let d = V.createDetector({ threshold: 75, durationMs: 3000, cooldownMs: 60000, mutedUntil: 0 }, () => now);
  check(!d.push(80, 0) && !d.push(80, 2999) && d.push(80, 3000), "持续3秒才触发警告");
  check(!d.push(80, 3001) && !d.push(80, 59999) && d.push(80, 63000), "冷却60秒内不重复触发");
  d = V.createDetector({ threshold: 75, durationMs: 3000, cooldownMs: 60000, mutedUntil: 10000 }, () => now);
  check(!d.push(90, 5000) && !d.push(90, 10000) && d.push(90, 13000), "安静10分钟期间不触发，结束后重新累计");
  d = V.createDetector({ threshold: 75, durationMs: 3000, cooldownMs: 60000, mutedUntil: 0 }, () => now);
  check(!d.push(90, 0) && !d.push(90, 1000) && !d.push(70, 2000) && !d.push(90, 2500) && d.push(90, 5500), "降到阈值以下会重新累计持续时间");

  check(W.addDays("2026-12-31", 1) === "2027-01-01", "跨年日期计算正确");
  check(W.kindOfCode(0) === "sun", "WMO晴天识别");
  check(W.kindOfCode(2) === "cloud", "WMO多云识别");
  check(W.kindOfCode(61) === "rain", "WMO雨天识别");
  check(W.kindOfCode(71) === "snow", "WMO雪天识别");

  cache([
    { fxDate: "2026-12-09", textDay: "晴", iconDay: "100", tempMin: "3", tempMax: "12" },
    { fxDate: "2026-12-10", textDay: "大雨", iconDay: "301", tempMin: "4", tempMax: "10" }
  ]);
  check(W.visualForDate("2026-12-09").kind === "sun", "当天天气图案读取缓存");
  const bigBreak = { kind: "ritual", title: "大课间", _ctx: { type: "ritual" } };
  check(W.tipFor({ date: "2026-12-09" }, bigBreak) === "", "晴天大课间不乱提示");
  cache([
    { fxDate: "2026-12-09", textDay: "晴", iconDay: "100" },
    { fxDate: "2026-12-10", textDay: "大雨", iconDay: "301" }
  ]);
  check(W.tipFor({ date: "2026-12-09" }, { kind: "closed" }) === "明天有雨，放学记得带伞", "雨天放学提醒带伞");
  check(W.tipFor({ date: "2026-12-09" }, bigBreak) === "", "明天降雨不误报成今天大课间湿滑");
  cache([{ fxDate: "2026-12-09", textDay: "大雨", iconDay: "301" }]);
  check(W.tipFor({ date: "2026-12-09" }, bigBreak) === "操场可能湿滑，注意倾听广播，慢行不追跑", "降雨当天大课间提醒防滑");
  check(W.tipFor({ date: "2026-12-09" }, { kind: "class", title: "第1节" }) === "", "普通课堂不插入天气提醒");

  const beforePreview = store.size;
  const today = W.todayKey();
  check(W.setPreview("rain") && W.isPreviewing(), "演练可开启内存天气预览");
  check(W.visualForDate(today).kind === "rain", "演练雨天背景取值正确");
  check(W.tipFor({ date: today }, bigBreak) === "操场可能湿滑，注意倾听广播，慢行不追跑", "演练中可直接看到大课间天气提醒");
  check(W.tipFor({ date: today }, { kind: "closed" }) === "明天有雨，放学记得带伞", "演练中可直接看到放学天气提醒");
  check(store.size === beforePreview, "天气演练不写入真实缓存");
  W.clearPreview();
  check(!W.isPreviewing() && W.visualForDate(today) === null, "关闭演练后恢复真实天气来源");

  cache([{ fxDate: "2026-12-09", textDay: "晴", iconDay: "100" }], 49 * 3600000);
  check(W.visualForDate("2026-12-09") === null, "超过48小时缓存不再冒充实时天气");

  let called = 0;
  global.fetch = () => { called++; return Promise.resolve({ ok: true, json: () => Promise.resolve({ daily: { time: ["2026-12-09"] } }) }); };
  let result = await W.refresh({ enabled: false });
  check(result.state === "off" && called === 0, "关闭天气时不发网络请求");

  let seenUrl = "", seenOpts = {};
  global.fetch = (url, opts) => {
    seenUrl = url; seenOpts = opts || {};
    return Promise.resolve({ ok: true, json: () => Promise.resolve({
      daily: {
        time: ["2026-12-09", "2026-12-10", "2026-12-11"],
        weather_code: [0, 61, 71],
        temperature_2m_max: [12, 10, 4],
        temperature_2m_min: [3, 4, -1],
        precipitation_sum: [0, 5.2, 1.1]
      }
    }) });
  };
  result = await W.refresh({ enabled: true, latitude: "31.8", longitude: "119.9", locationName: "常州" });
  check(result.state === "ok", "免密钥天气请求成功");
  check(seenUrl.includes("api.open-meteo.com/v1/forecast") && seenUrl.includes("latitude=31.8") && seenUrl.includes("longitude=119.9"), "请求地址包含城市坐标");
  check(seenUrl.includes("forecast_days=3") && seenUrl.includes("timezone=Asia%2FShanghai"), "请求三天预报并使用中国时区");
  check(!seenUrl.includes("key=") && !seenUrl.includes("token=") && !("headers" in seenOpts), "请求不带任何密钥");
  check(W.visualForDate("2026-12-10").kind === "rain", "天气码映射为雨天图案");

  global.fetch = () => Promise.reject(new Error("offline"));
  result = await W.refresh({ enabled: true, locationId: "31.8000,119.9000" });
  check(result.state === "cached", "请求失败时沿用本机缓存");

  let cityUrl = "";
  global.fetch = url => {
    cityUrl = url;
    return Promise.resolve({ ok: true, json: () => Promise.resolve({
      results: [{ name: "常州", latitude: 31.81, longitude: 119.97, admin1: "江苏省", country: "中国" }]
    }) });
  };
  const city = await W.searchCity(null, "常州");
  check(city.ok && city.locations[0].name === "常州", "城市查询返回结果");
  check(cityUrl.includes("geocoding-api.open-meteo.com/v1/search") && cityUrl.includes("countryCode=CN") && cityUrl.includes("language=zh"), "城市查询限定中国并请求中文名称");
  check(cityUrl.includes("name=changzhou"), "中文城市名自动转拼音查询");
  check(!cityUrl.includes("key="), "城市查询不需要密钥");

  const storeSrc = fs.readFileSync(path.join(ROOT, "app/store.js"), "utf8");
  check(!/SmartConfig|classbeat\.smart\.weather/.test(storeSrc), "班级备份不包含智能环境设置");
  const indexSrc = fs.readFileSync(path.join(ROOT, "app/index.html"), "utf8");
  check(indexSrc.includes('id="d-weather"') && indexSrc.includes('id="d-bigbreak"'), "演练条提供天气选择和大课间快捷预览");
  const weatherPieces = [
    "wx-sunbeam.png", "wx-sun-icon.png", "wx-cloud-band.png",
    "wx-clouds-icon.png", "wx-wind-clouds.png", "wx-mist-band.png",
    "wx-raindrops.png", "wx-frost-corners.png", "wx-snowflakes.png",
    "wx-snow-flowers.png", "wx-icicle-band.png"
  ];
  for (const name of weatherPieces) {
    check(fs.existsSync(path.join(ROOT, `app/assets/${name}`)), `天气装饰素材存在：${name}`);
    check(indexSrc.includes(`url("assets/${name}")`), `天气装饰素材已接入页面：${name}`);
  }
  const singleSrc = fs.readFileSync(path.join(ROOT, "desktop/tools-rs/src/single.rs"), "utf8");
  for (const name of weatherPieces) {
    check(singleSrc.includes(`"${name}"`), `单文件版内联天气素材：${name}`);
  }
  check(indexSrc.includes('document.body.dataset.weather') || fs.readFileSync(path.join(ROOT, "app/smart.js"), "utf8").includes('document.body.dataset.weather'), "大屏按天气切换背景");
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
}
main().catch(err => { console.error(err); process.exitCode = 1; });
