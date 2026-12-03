/* 按条件触发的时段提示语 · 回归测试（2026-12-03）
   node tools/test_tip_rules.js

   覆盖：三类条件（每个课间 / 某科课前 / 每周几某时段）的归一化、描述、
   本地解析、AI 解析与兜底，以及 rhythm.js 卡片生成处的实际命中；
   同时回归「课间自定义提示语被默认文案覆盖」这个历史缺陷。 */
const fs = require("fs");
const path = require("path");
const ROOT = path.resolve(__dirname, "..");

global.window = global;
function load(f) {
  const code = fs.readFileSync(path.join(ROOT, f), "utf8");
  new Function("module", "exports", "require", "self", code)(undefined, undefined, undefined, global);
}
["app/data.js", "app/engine/schedule.js", "app/rhythm.js", "app/runtime.js",
 "app/class-rules/data.js", "app/class-rules/tips.js", "app/class-rules/ai.js"].forEach(load);

const Tips = global.window.ClassRulesTips;
const AI = global.window.ClassRulesAI;
const RT = global.window.Runtime;
const R = global.window.Rhythm;

let pass = 0, fail = 0;
function check(ok, title, detail) {
  console.log((ok ? "PASS  " : "FAIL  ") + title + (detail ? "  · " + detail : ""));
  ok ? pass++ : fail++;
}
function at(date, hhmm, opts) {
  const day = RT.day(date);
  const p = hhmm.split(":").map(Number);
  return R.stateAt(day, p[0] * 60 + p[1], opts);
}

/* ---------- 1. 条件归一化与描述 ---------- */
const brk = Tips.normalizeRule({ match: { type: "each-break" }, text: "不追跑，慢慢走" });
check(!!brk && brk.match.type === "each-break", "每个课间条件合法");
check(Tips.describeRule(brk.match) === "每个课间", "每个课间有中文描述");

const math = Tips.normalizeRule({ match: { type: "before-subject", subject: "数学" }, text: "拿出草稿本" });
check(!!math && math.match.subject === "数学", "某科课前条件合法");
check(Tips.describeRule(math.match) === "每次数学课前", "某科课前有中文描述");

const tue = Tips.normalizeRule({ match: { type: "weekday-slot", days: [2], slot: "中午" }, text: "带跳绳" });
check(!!tue && tue.match.days[0] === 2 && tue.match.slot === "午间", "星期条件合法且「中午」归一为「午间」");
check(Tips.describeRule(tue.match).indexOf("周二") >= 0, "星期条件有中文描述");

check(Tips.normalizeRule({ match: { type: "before-subject" }, text: "x" }) === null,
  "某科课前缺科目 → 拒绝");
check(Tips.normalizeRule({ match: { type: "weekday-slot", days: [2] }, text: "x" }) === null,
  "星期条件缺时段 → 拒绝");
check(Tips.normalizeRule({ match: { type: "each-break" }, text: "笨蛋" }) === null,
  "含禁用词 → 拒绝");
check(Tips.normalizeRule({ match: { type: "unknown" }, text: "x" }) === null,
  "未知条件类型 → 拒绝");

const dup = Tips.normalizeRules([
  { match: { type: "each-break" }, text: "第一句" },
  { match: { type: "each-break" }, text: "第二句" }
]);
check(dup.length === 1 && dup[0].text === "第一句", "同条件只留第一条");

/* ---------- 2. 本地解析（没配实时 AI 时） ---------- */
const p1 = Tips.localParseRule("每周二中午提醒大家带跳绳");
check(!!p1 && p1.match.type === "weekday-slot" && p1.match.days[0] === 2 && p1.match.slot === "午间",
  "本地认出「每周二中午」", JSON.stringify(p1 && p1.match));
const p2 = Tips.localParseRule("每次数学课前先拿出草稿本");
check(!!p2 && p2.match.type === "before-subject" && p2.match.subject === "数学",
  "本地认出「每次数学课前」", JSON.stringify(p2 && p2.match));
const p3 = Tips.localParseRule("每个课间不追跑");
check(!!p3 && p3.match.type === "each-break", "本地认出「每个课间」");
check(Tips.localParseRule("今天天气不错") === null, "认不出条件时不编造");

/* ---------- 3. AI 解析接口与兜底 ---------- */
const realFetch = global.fetch;
function withFetch(fn, cfg) {
  global.fetch = fn;
  return AI.parseTipRules("每周二中午带跳绳", cfg);
}
withFetch(function () {
  return Promise.resolve({
    ok: true,
    json: function () {
      return Promise.resolve({ choices: [{ message: { content: JSON.stringify({
        items: [{ description: "每周二午间", match: { type: "weekday-slot", days: [2], slot: "午间" }, text: "带跳绳" }]
      }) } }] });
    }
  });
}, { enabled: true, key: "k", endpoint: "https://x.test", model: "" }).then(function (r) {
  check(!r.meta.isDemo && r.items.length === 1 && r.items[0].match.days[0] === 2,
    "实时 AI 解析成功 → 标注实时且条件结构化");
  return withFetch(function () { return Promise.reject(new Error("network down")); },
    { enabled: true, key: "k", endpoint: "https://x.test", model: "" });
}).then(function (r) {
  check(r.meta.isDemo && r.meta.reason === "error", "网络错误 → 本地解析兜底");
  return AI.parseTipRules("每周二中午带跳绳", { enabled: false, key: "", endpoint: "" });
}).then(function (r) {
  check(r.meta.isDemo && r.meta.reason === "not-configured" && r.items.length === 1,
    "未配置实时 AI → 本地解析且不联网");
  global.fetch = realFetch;

  /* ---------- 4. rhythm.js 卡片生成处真实命中 ---------- */
  const weekday = RT.day("2026-11-05").weekday;
  check(weekday === 4, "测试日是周四", String(weekday));

  const each = at("2026-11-05", "10:20", { texts: {
    tipRules: [{ id: "a", match: { type: "each-break" }, text: "课间不追跑", enabled: true }]
  } });
  check(each.kind === "break" && each.note === "课间不追跑" && each.ruleTip === "课间不追跑",
    "每个课间：提示语出现在卡片上", each.kind + " / " + each.note);

  /* 周四第 2 节是数学（09:30–10:10），09:25 处在其前的准备窗口 */
  const before = at("2026-11-05", "09:25", { texts: {
    tipRules: [{ id: "b", match: { type: "before-subject", subject: "数学" }, text: "拿出草稿本", enabled: true }]
  } });
  check(before.ruleTip === "拿出草稿本", "每次数学课前：下一节是数学时命中", before.note);
  const beforeMiss = at("2026-11-05", "09:25", { texts: {
    tipRules: [{ id: "b", match: { type: "before-subject", subject: "语文" }, text: "不该出现", enabled: true }]
  } });
  check(!beforeMiss.ruleTip, "每次语文课前：下一节不是语文时不命中");

  const noon = at("2026-11-05", "12:30", { texts: {
    tipRules: [{ id: "c", match: { type: "weekday-slot", days: [weekday], slot: "午间" }, text: "午间安静休息", enabled: true }]
  } });
  check(noon.ruleTip === "午间安静休息", "每周四午间：命中当天时段", noon.note);
  const noonOtherDay = at("2026-11-06", "12:30", { texts: {
    tipRules: [{ id: "c", match: { type: "weekday-slot", days: [weekday], slot: "午间" }, text: "午间安静休息", enabled: true }]
  } });
  check(!noonOtherDay.ruleTip, " Friday 不命中周四规则");

  /* ---------- 5. 历史缺陷回归：课间自定义提示语不再被覆盖 ---------- */
  const day = RT.day("2026-11-05");
  const bk = day.timeline.filter(function (b) { return b.type === "break"; })[1];
  bk.tip = "自定义课间句";
  const fixed = R.stateAt(day, 10 * 60 + 20, { texts: {} });
  check(fixed.note === "自定义课间句", "课间自定义提示语不再被默认文案覆盖", fixed.note);
  delete bk.tip;
  const fallbackBreak = R.stateAt(day, 10 * 60 + 20, { texts: {} });
  check(fallbackBreak.note.indexOf("现在就摆好") >= 0,
    "没写自定义时仍走原来的准备用品文案（默认文案被更具体的提示覆盖）", fallbackBreak.note);

  console.log("\n通过 " + pass + " / 失败 " + fail);
  process.exitCode = fail ? 1 : 0;
}).catch(function (e) {
  console.error("测试异常：", e);
  process.exitCode = 1;
});
