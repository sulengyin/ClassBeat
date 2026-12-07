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
["app/slots.js", "app/data.js", "app/engine/schedule.js", "app/rhythm.js", "app/runtime.js",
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

/* ---------- 2b. 新频率类型（参考岗位打扫频率）与「每周二」修复 ---------- */
const daily = Tips.normalizeRule({ match: { type: "daily" }, text: "每天整理好书包" });
check(!!daily && daily.match.type === "daily", "每天条件合法");
check(Tips.describeRule(daily.match) === "每天", "每天有中文描述");
const dailySlot = Tips.normalizeRule({ match: { type: "daily", slot: "午间" }, text: "午间安静" });
check(!!dailySlot && dailySlot.match.slot === "午间", "每天可带时段");

const weekdayOnly = Tips.normalizeRule({ match: { type: "weekday", days: [2] }, text: "带跳绳" });
check(!!weekdayOnly && weekdayOnly.match.days[0] === 2, "每周几整天条件合法");
check(Tips.describeRule(weekdayOnly.match).indexOf("周二") >= 0, "每周几有中文描述");

const clean = Tips.normalizeRule({ match: { type: "task", task: "大扫除" }, text: "先打扫座位" });
check(!!clean && clean.match.task === "大扫除", "大扫除日条件合法");
check(Tips.normalizeRule({ match: { type: "weekday" }, text: "x" }) === null,
  "每周几缺星期 → 拒绝");

/* 用户报错的那句：只说星期、没说时段，现在必须认得出 */
const tueOnly = Tips.localParseRule("每周二出示提醒");
check(!!tueOnly && tueOnly.match.type === "weekday" && tueOnly.match.days[0] === 2,
  "本地认出「每周二出示提醒」→ 每周几整天（不再提示手动选）", JSON.stringify(tueOnly && tueOnly.match));

/* 用户反馈「周二」认不出、「每周二」才认得出太死板：省略「每」的口语写法都要认得出 */
const bareTue = Tips.localParseRule("周二出示提醒");
check(!!bareTue && bareTue.match.type === "weekday" && bareTue.match.days[0] === 2,
  "本地认出「周二出示提醒」（省略「每」）", JSON.stringify(bareTue && bareTue.match));
const bareTueSlot = Tips.localParseRule("周二中午带跳绳");
check(!!bareTueSlot && bareTueSlot.match.type === "weekday-slot" && bareTueSlot.match.days[0] === 2 && bareTueSlot.match.slot === "午间",
  "本地认出「周二中午带跳绳」（省略「每」）", JSON.stringify(bareTueSlot && bareTueSlot.match));
const xingqi = Tips.localParseRule("星期四课间队列整齐");
check(!!xingqi && xingqi.match.type === "weekday-slot" && xingqi.match.days[0] === 4 && xingqi.match.slot === "课间",
  "本地认出「星期四课间」", JSON.stringify(xingqi && xingqi.match));
const everyXingqi = Tips.localParseRule("每星期三提醒大家带水杯");
check(!!everyXingqi && everyXingqi.match.type === "weekday" && everyXingqi.match.days[0] === 3,
  "本地认出「每星期三」", JSON.stringify(everyXingqi && everyXingqi.match));
const numDay = Tips.localParseRule("周4放学以后排队");
check(!!numDay && numDay.match.type === "weekday-slot" && numDay.match.days[0] === 4 && numDay.match.slot === "放学以后",
  "本地认出数字写法「周4」", JSON.stringify(numDay && numDay.match));
const everyDay = Tips.localParseRule("每天午间安静休息");
check(!!everyDay && everyDay.match.type === "daily" && everyDay.match.slot === "午间",
  "本地认出「每天午间」→ 每天+时段", JSON.stringify(everyDay && everyDay.match));
const cleanDay = Tips.localParseRule("大扫除日先打扫自己的座位");
check(!!cleanDay && cleanDay.match.type === "task", "本地认出「大扫除日」→ 特定日",
  JSON.stringify(cleanDay && cleanDay.match));

/* ---------- 3. AI 解析接口与兜底 ---------- */
/* 默认 AI 服务必须是国内 DeepSeek：界面与请求里不再出现国外服务信息 */
const defCfg = AI.loadConfig();
check(defCfg.endpoint.indexOf("api.deepseek.com") >= 0 && defCfg.model.indexOf("deepseek") === 0,
  "默认 AI 服务/模型为国内 DeepSeek", JSON.stringify(defCfg));
const baseReq = AI.buildTipRequest(["课间慢慢走"], "课间", "", { key: "k", endpoint: "https://api.deepseek.com" });
check(baseReq.url === "https://api.deepseek.com/chat/completions",
  "base 地址自动补 /chat/completions", baseReq.url);
const fullReq = AI.buildTipRequest(["课间慢慢走"], "课间", "", { key: "k", endpoint: "https://api.example/v1/chat/completions" });
check(fullReq.url === "https://api.example/v1/chat/completions",
  "完整 chat 地址保持原样", fullReq.url);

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
}).then(async function (r) {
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

  /* 新频率类型在卡片生成处的真实命中 */
  const everyDayHit = at("2026-11-05", "10:20", { texts: {
    tipRules: [{ id: "d", match: { type: "daily" }, text: "每天数一数人数", enabled: true }]
  } });
  check(everyDayHit.ruleTip === "每天数一数人数", "每天：任意时段都命中", everyDayHit.note);
  const tueWholeDay = at("2026-11-05", "10:20", { texts: {
    tipRules: [{ id: "w", match: { type: "weekday", days: [4] }, text: "周四带跳绳", enabled: true }]
  } });
  check(tueWholeDay.ruleTip === "周四带跳绳", "每周几整天：当天任意时段命中", tueWholeDay.note);
  const tueWholeDayMiss = at("2026-11-06", "10:20", { texts: {
    tipRules: [{ id: "w", match: { type: "weekday", days: [4] }, text: "周四带跳绳", enabled: true }]
  } });
  check(!tueWholeDayMiss.ruleTip, "每周几整天：不是那天不命中");
  /* 大扫除日：2026-11-05 是周四，noon.weekRule 的 2=clean，故不是大扫除日；
     另取周二验证命中（用带 clean 预设的 day 直接构造） */
  const tueDay = RT.day("2026-11-03");
  const cleanHit = R.stateAt(tueDay, 12 * 60 + 30, { texts: {
    tipRules: [{ id: "t", match: { type: "task", task: "大扫除" }, text: "先打扫座位", enabled: true }]
  } });
  check(cleanHit.ruleTip === "先打扫座位", "大扫除日（周二）：午间命中",
    "preset=" + (tueDay.noon && tueDay.noon.preset));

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

  /* ---------- 6. 按约定批量生成不同频率（本地兜底 + AI 成功/失败） ---------- */
  const agreements = ["走廊慢慢走，不追跑", "排队取餐保持安静", "午间安静休息", "按老师安排准备用品"];
  const genLocal = await AI.generateRuleSet(agreements, { enabled: false, key: "", endpoint: "" });
  check(genLocal.meta.isDemo && genLocal.meta.reason === "not-configured",
    "批量生成：未配置 → 本地整理不联网");
  const kinds = {};
  genLocal.items.forEach(function (it) { kinds[it.match.type] = true; });
  check(genLocal.items.length >= 4 && Object.keys(kinds).length >= 4,
    "批量生成：本地兜底覆盖多种频率（不是只有三个时段）",
    Object.keys(kinds).join("/"));
  check(genLocal.items.every(function (it) { return it.text.length <= 24; }),
    "批量生成：每条短句 ≤24 字");

  const genReq = AI.buildRuleSetRequest(agreements, { key: "k", endpoint: "https://x.test" });
  const genBody = JSON.parse(genReq.options.body);
  check(genBody.messages[0].content.indexOf("不同频率") >= 0 &&
    genBody.messages[1].content.indexOf("走廊慢慢走") >= 0,
    "批量生成请求：system 要求不同频率、user 带定稿约定");

  global.window.fetch = function () {
    return Promise.resolve({ ok: true, json: function () { return Promise.resolve({
      choices: [{ message: { content: JSON.stringify({ items: [
        { description: "每周三", match: { type: "weekday", days: [3] }, text: "周三带跳绳" },
        { description: "每天", match: { type: "daily" }, text: "排队安静" }
      ] }) } }]
    }); } });
  };
  const genLive = await AI.generateRuleSet(agreements,
    { enabled: true, key: "k", endpoint: "https://x.test", model: "" });
  check(!genLive.meta.isDemo && genLive.items.length === 2 &&
    genLive.items[0].match.type === "weekday" && genLive.items[1].match.type === "daily",
    "批量生成：实时 AI 返回多种频率并标注实时");

  global.window.fetch = function () { return Promise.reject(new Error("network down")); };
  const genErr = await AI.generateRuleSet(agreements,
    { enabled: true, key: "k", endpoint: "https://x.test", model: "" });
  check(genErr.meta.isDemo && genErr.meta.reason === "error" && genErr.items.length >= 4,
    "批量生成：网络错误 → 本地多频率兜底");
  global.fetch = realFetch;

  console.log("\n通过 " + pass + " / 失败 " + fail);
  process.exitCode = fail ? 1 : 0;
}).catch(function (e) {
  console.error("测试异常：", e);
  process.exitCode = 1;
});
