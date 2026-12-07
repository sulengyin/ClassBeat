/* 时段提示语 AI 改写 · 回归测试（2026-12-03）
   node tools/test_tip_rewrite.js

   覆盖：时段派生、旧键兼容、确定修改的合并语义（只改选中时段、保留 days/星期）、
   AI 请求不泄露密钥、输出校验、以及全部兜底路径（未配置/无 fetch/失败/非法/超时）。 */
const fs = require("fs");
const path = require("path");
const ROOT = path.resolve(__dirname, "..");

global.window = global;
function load(f) {
  const code = fs.readFileSync(path.join(ROOT, f), "utf8");
  new Function("module", "exports", "require", "self", code)(undefined, undefined, undefined, global);
}
["app/slots.js", "app/class-rules/data.js", "app/class-rules/tips.js", "app/class-rules/ai.js"].forEach(load);

const Tips = global.window.ClassRulesTips;
const AI = global.window.ClassRulesAI;
const D = global.window.ClassRulesData;

let pass = 0, fail = 0;
function check(ok, title, detail) {
  console.log((ok ? "PASS  " : "FAIL  ") + title + (detail ? "  · " + detail : ""));
  ok ? pass++ : fail++;
}

/* ---------- 1. 时段派生 ---------- */
/* app/data.js 把 RHYTHM_DATA 挂到 window 上；必须先加载再取，不能写 a || require(a) */
require(path.join(ROOT, "app/data.js"));
const slots = Tips.deriveSlots(global.window.RHYTHM_DATA);
check(slots.indexOf("晨间自主管理") >= 0, "派生含晨间自主管理");
check(slots.indexOf("课间") >= 0 && slots.indexOf("大课间") >= 0, "派生含课间/大课间");
check(slots.indexOf("放学以后") >= 0 && slots.indexOf("休息日") >= 0, "补齐 edit.js 的三个固定栏目");
check(slots.filter(function (s) { return s === "课间"; }).length === 1, "按名字去重");
check(slots.indexOf("") < 0 && slots.every(function (s) { return typeof s === "string"; }), "无空时段名");

/* ---------- 2. 当前提示语读取（含旧键兼容） ---------- */
function storeWith(tips) { return { texts: function () { return { tips: tips }; } }; }
check(Tips.tipEntryText(storeWith({ "课间": "慢慢走" }), "课间") === "慢慢走", "读字符串形态");
check(Tips.tipEntryText(storeWith({ "课间": { default: "靠右行", days: [1] } }), "课间") === "靠右行", "读对象形态的 default");
check(Tips.tipEntryText(storeWith({ "早读": "交作业" }), "晨间自主管理") === "交作业", "兼容旧键「早读」");
check(Tips.tipEntryText(storeWith({}), "不存在的时段") === "", "无提示语返回空串");

/* ---------- 3. 确定修改的合并语义 ---------- */
const before = {
  "晨间自主管理": { default: "带齐作业", days: [5], "4": "今天交回执" },
  "课间": "走廊慢慢走",
  "午餐": { default: "排队取餐", "3": "今日素食" }
};
const after = Tips.mergeTipTexts(before, "课间", "不奔跑不追逐");
check(after["课间"] === "不奔跑不追逐", "只改选中时段");
check(after["午餐"].default === "排队取餐" && after["午餐"]["3"] === "今日素食", "其他时段与星期覆盖不丢");
check(after["晨间自主管理"].days[0] === 5 && after["晨间自主管理"]["4"] === "今天交回执", "被改时段的 days/星期覆盖也保留");
check(before["课间"] === "走廊慢慢走", "不修改入参");
const objSlot = Tips.mergeTipTexts(before, "晨间自主管理", "新句子");
check(objSlot["晨间自主管理"].default === "新句子" && objSlot["晨间自主管理"]["4"] === "今天交回执", "对象形态只改 default");

/* ---------- 4. AI 请求：只含规则文字与时段名，密钥只在 header ---------- */
const cfg = { enabled: true, key: "sk-secret", endpoint: "https://api.example/v1/chat/completions", model: "deepseek-flash" };
const rules = ["课间走廊慢慢走，不奔跑", "玩游戏控制声音，不影响别人"];
const req = AI.buildTipRequest(rules, "课间", "靠右行走", cfg);
const body = JSON.parse(req.options.body);
check(req.url === cfg.endpoint, "请求打到配置的 endpoint");
check(req.options.headers.Authorization === "Bearer sk-secret", "密钥只在 Authorization 头");
check(JSON.stringify(body).indexOf("sk-secret") < 0, "请求体不含密钥");
check(body.messages[1].content.indexOf("课间") >= 0 && body.messages[1].content.indexOf("靠右行走") >= 0,
  "请求含时段名与当前提示语");
check(body.messages[1].content.indexOf("走廊慢慢走") >= 0, "请求含共同约定原文");
check(body.messages[0].content.indexOf("只输出一句话纯文本") >= 0, "system prompt 要求纯文本短句");

/* 兜底原因必须能被老师看懂：之前界面只显示来源，填了密钥失败也无从判断 */
check(AI.friendlyError("HTTP 401") === "密钥无效或已过期", "401 译为密钥无效");
check(AI.friendlyError("HTTP 402 insufficient balance") === "账户余额不足", "402 译为余额不足");
check(AI.friendlyError("abort") === "AI 响应较慢，请稍后再试", "超时译为响应较慢，不误导为网络问题");
check(AI.friendlyError("retry-timeout: AbortError") === "AI 响应较慢，已自动重试仍超时", "重试仍超时译为已自动重试");
check(AI.friendlyError("fetch failed") === "连不上服务，请检查网络或地址", "断网译为检查网络或地址");
check(AI.friendlyError("输出校验失败: plans 必须恰好 3 个").indexOf("AI 返回内容不合要求") === 0, "格式不符译为返回内容不合要求");
check(AI.endpointUrl({ endpoint: "https://api.deepseek.com" }) === "https://api.deepseek.com/chat/completions",
  "base 地址自动补对话路径");

/* ---------- 5. 输出校验与本地兜底 ---------- */
check(AI.validateTipText("走廊慢慢走，不追逐").ok, "合法短句通过");
check(!AI.validateTipText("").ok, "空文本拒绝");
check(!AI.validateTipText("一".repeat(AI.TIP_MAX + 1)).ok, "超长拒绝");
check(!AI.validateTipText("笨蛋，快走开").ok, "禁用词拒绝");
check(!AI.validateTipText("第一行\n第二行").ok, "换行拒绝");
const local = AI.localTipDraft(rules, "课间");
check(local.indexOf("走廊慢慢走") >= 0 && local.length <= AI.TIP_MAX, "本地兜底取自约定原文且限长");

/* ---------- 6. rewriteTip 全部路径（异步） ---------- */
(async function () {
  const savedFetch = global.window.fetch;
  let called = 0;
  global.window.fetch = function () { called++; return Promise.reject(new Error("不该联网")); };

  const off = await AI.rewriteTip(rules, "课间", "", { enabled: false, key: "", endpoint: "" });
  check(off.meta.isDemo && off.meta.reason === "not-configured" && called === 0, "未配置实时 AI → 本地整理且不联网");

  global.window.fetch = undefined;
  const noFetch = await AI.rewriteTip(rules, "课间", "", cfg);
  check(noFetch.meta.isDemo && noFetch.meta.reason === "no-fetch", "环境无 fetch → 本地整理");

  global.window.fetch = function () { called++; return Promise.reject(new Error("network down")); };
  const err = await AI.rewriteTip(rules, "课间", "", cfg);
  check(err.meta.isDemo && err.meta.reason === "error" && /network down/.test(err.meta.error), "网络失败 → 本地整理并记原因");

  global.window.fetch = function () { called++; return Promise.reject(new Error("AbortError")); };
  const to = await AI.rewriteTip(rules, "课间", "", cfg);
  check(to.meta.reason === "timeout", "超时 → reason=timeout");

  global.window.fetch = function () {
    called++;
    return Promise.resolve({ ok: true, json: function () {
      return Promise.resolve({ choices: [{ message: { content: "  排队慢慢走，互相体谅  " } }] });
    } });
  };
  const ok = await AI.rewriteTip(rules, "午餐", "排队取餐", cfg);
  check(!ok.meta.isDemo && ok.meta.source === "实时 AI" && ok.text === "排队慢慢走，互相体谅", "实时 AI 成功 → 标注实时且去空格");

  global.window.fetch = function () {
    called++;
    return Promise.resolve({ ok: true, json: function () {
      return Promise.resolve({ choices: [{ message: { content: "笨蛋，滚出去" } }] });
    } });
  };
  const bad = await AI.rewriteTip(rules, "课间", "", cfg);
  check(bad.meta.isDemo && bad.meta.reason === "error", "AI 输出含禁用词 → 拒绝并兜底");

  global.window.fetch = savedFetch;
  console.log(`\n通过 ${pass} / 失败 ${fail}`);
  process.exit(fail ? 1 : 0);
})();
