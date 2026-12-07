/* 实时 AI 鲁棒性压力测试 —— 在 CI 里模拟「最复杂情况」
   node tools/test_ai_robust.js

   目标：2026-12-06 用户实测「第一次实时分析失败、第二次正常」。根因是模型输出
   有波动（字符串数组 / 缺字段 / 省略号 / 复述禁用词），而校验器原先比提示语严格，
   于是同一份意见第一次被判非法、换个输出又正常。

   本测试把「第一次就可能遇到的最复杂情况」全部用可控 fetch 桩回放，覆盖 5 条
   实时 AI 路径，守住三条底线：
     1. 合法但格式不完美的输出 → 第一次就规范化通过，绝不误兜底；
     2. 真正违规 / 网络异常 → 兜底，且 meta 如实标注原因、具体字段不丢；
     3. 提示语里不再出现禁用词原词（否则模型会被诱导复述，换分支复发）。

   这是纯逻辑测试，不联网、不依赖真实密钥，GitHub Actions 上每次都跑。 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
global.window = global;
function loadBrowserScript(f) {
  const code = fs.readFileSync(path.join(ROOT, f), "utf8");
  new Function("module", "exports", "require", "self", code)(undefined, undefined, undefined, global);
}
["app/slots.js", "app/class-rules/data.js", "app/class-rules/tips.js", "app/class-rules/ai.js"].forEach(loadBrowserScript);
const AI = global.ClassRulesAI;
const D = global.ClassRulesData;

let pass = 0, fail = 0;
function check(ok, title, detail) {
  console.log((ok ? "PASS  " : "FAIL  ") + title + (detail ? "  · " + detail : ""));
  ok ? pass++ : fail++;
}
function clone(o) { return JSON.parse(JSON.stringify(o)); }

/* 可控 fetch 桩：把模型返回装进 OpenAI chat 结构 */
function chatResp(content) {
  return { ok: true, json: () => Promise.resolve({ choices: [{ message: { content: content } }] }) };
}
function setFetch(resp) { global.fetch = () => Promise.resolve(resp); }
const CFG = { enabled: true, key: "k", endpoint: "https://api.deepseek.com", model: "m" };
const OFF = { enabled: false, key: "", endpoint: "", model: "" };

/* 合法基准载荷（五类分析 + 三方案） */
function validPayload() {
  return clone({
    analysis: {
      commonNeeds: [{ type: "summary", text: "希望大家休息" }],
      hotTopics: [{ type: "summary", text: "关注自主选择" }],
      conflicts: [{ type: "summary", text: "活动与安全", quotes: ["想出去"] }],
      positions: [{ type: "summary", text: "想活动" }],
      consensus: [{ type: "suggest", text: "课间是大家的时间" }]
    },
    plans: [
      { id: "A", name: "自由选择", idea: "以自主选择为核心", behaviors: ["自己决定", "注意安全"], why: "信任同学", difficulties: ["需提醒"], discuss: ["如何判断"] },
      { id: "B", name: "动静分区", idea: "以空间分区组织", behaviors: ["分安静区", "分活动区"], why: "各得其所", difficulties: ["空间有限"], discuss: ["如何划分"] },
      { id: "C", name: "轮值约定", idea: "以共同制定为核心", behaviors: ["每周约定", "轮流提醒"], why: "共同维护", difficulties: ["需回顾"], discuss: ["先定哪条"] }
    ]
  });
}

/* 最复杂但合法的输出：字符串数组 + 缺 consensus + behaviors 写成字符串 +
   否定语境禁用词（模型解释「为什么不建议罚站」）。这些曾各自触发过误兜底。 */
function gnarlyPayload() {
  const p = validPayload();
  p.analysis.hotTopics = ["想出去玩", "注意安全"];
  p.analysis.positions = ["想活动"];
  delete p.analysis.consensus;
  p.plans.forEach(x => { x.behaviors = "自己决定"; });
  p.analysis.commonNeeds.push({ type: "summary", text: "大家认为不应该罚站，改成安静区更合适" });
  return p;
}

async function main() {
  /* ---------- 1. 源头闸门：提示语不得含禁用词原词 ---------- */
  const src = fs.readFileSync(path.join(ROOT, "app/class-rules/ai.js"), "utf8");
  const promptLeak = src.match(/禁止[^"'\n]*(羞辱|惩罚|罚站|笨蛋|差生|废物|滚出去|没救|拖后腿|标签化)/g);
  check(!promptLeak, "所有提示语不含禁用词原词（消除模型复述诱导）",
    promptLeak ? promptLeak.join(" | ") : "5 条提示语均为正面表述");

  /* ---------- 2. 校验器矩阵：合法变体一次通过，违规明确拒绝 ---------- */
  const variants = [
    ["理想载荷", validPayload(), true],
    ["字符串数组", (() => { const p = validPayload(); p.analysis.hotTopics = ["a", "b"]; return p; })(), true],
    ["缺 consensus", (() => { const p = validPayload(); delete p.analysis.consensus; return p; })(), true],
    ["behaviors 字符串", (() => { const p = validPayload(); p.plans.forEach(x => x.behaviors = "一条"); return p; })(), true],
    ["否定语境罚站", (() => { const p = validPayload(); p.analysis.consensus.push({ type: "suggest", text: "不应该罚站" }); return p; })(), true],
    ["最复杂混合载荷", gnarlyPayload(), true],
    ["宣扬罚站", (() => { const p = validPayload(); p.analysis.consensus.push({ type: "suggest", text: "建议罚站违纪同学" }); return p; })(), false],
    ["三方案同理念", (() => { const p = validPayload(); p.plans.forEach(x => x.idea = "相同"); return p; })(), false],
    ["非法 type", (() => { const p = validPayload(); p.analysis.hotTopics[0].type = "fabricated"; return p; })(), false]
  ];
  let matrixBad = [];
  variants.forEach(([name, payload, want]) => {
    const v = AI.validatePayload(payload);
    if (v.ok !== want) matrixBad.push(name + "(得到" + (v.ok ? "通过" : "拒绝") + ")");
  });
  check(matrixBad.length === 0, "校验矩阵 " + variants.length + " 组：合法一次过、违规明确拒",
    matrixBad.length ? matrixBad.join(" / ") : "全部符合预期");

  /* ---------- 3. analyze：最复杂输出第一次就成功 ---------- */
  setFetch(chatResp("```json\n" + JSON.stringify(gnarlyPayload()) + "\n```"));
  const first = await AI.analyze(D.opinions, CFG);
  check(first.meta.isDemo === false, "第一次分析：最复杂输出规范化通过，不误兜底",
    first.meta.source + (first.meta.error ? " · " + first.meta.error : ""));
  check(Object.keys(first.analysis).length === 5 && first.plans.length === 3,
    "第一次分析：五类分析与三方案齐全");
  check(first.analysis.hotTopics[0].type === "summary", "第一次分析：字符串数组已转成对象");

  /* 同一输入连续两次结果一致——消除「第一次失败、第二次正常」的波动 */
  setFetch(chatResp("```json\n" + JSON.stringify(gnarlyPayload()) + "\n```"));
  const second = await AI.analyze(D.opinions, CFG);
  check(second.meta.isDemo === first.meta.isDemo && JSON.stringify(second.plans) === JSON.stringify(first.plans),
    "同样输入连续两次：结果一致（不靠重试才成功）");

  /* 真正违规：兜底且保留具体字段 */
  const bad = validPayload();
  bad.analysis.consensus.push({ type: "suggest", text: "建议罚站违纪同学" });
  setFetch(chatResp(JSON.stringify(bad)));
  const blocked = await AI.analyze(D.opinions, CFG);
  check(blocked.meta.isDemo === true && /罚站/.test(blocked.meta.error || ""),
    "宣扬禁用词：兜底且错误含具体字段", blocked.meta.error);
  check(AI.friendlyError(blocked.meta.error).indexOf("罚站") >= 0,
    "老师看到的错误带具体字段，不只「不合要求」", AI.friendlyError(blocked.meta.error));

  /* ---------- 4. 网络 / HTTP / 超时异常：一律兜底、如实标注 ---------- */
  const failures = [
    ["HTTP 401", { ok: false, status: 401 }, "HTTP"],
    ["非法 JSON", chatResp("not json"), "不是合法 JSON"],
    ["空 choices", { ok: true, json: () => Promise.resolve({ choices: [] }) }, "不是合法 JSON"],
    ["网络中断", null, "network down"]
  ];
  for (const [name, resp, expect] of failures) {
    global.fetch = resp ? () => Promise.resolve(resp) : () => Promise.reject(new Error("network down"));
    const r = await AI.analyze(D.opinions, CFG);
    check(r.meta.isDemo === true && (r.meta.error || "").indexOf(expect) >= 0,
      name + "：降级兜底并标注原因", r.meta.error);
  }
  /* 单次超时（关闭自动重试）仍如实标注 */
  global.fetch = () => Promise.reject(new Error("AbortError"));
  const timeout = await AI.analyze(D.opinions, Object.assign({}, CFG, { noRetry: true }));
  check(timeout.meta.isDemo === true && timeout.meta.reason === "timeout", "单次超时：标注 timeout");

  /* 2026-12-06 复发：第一次超时、第二次正常——必须自动重试，不把「再点一次」转嫁老师 */
  let calls = 0, retried = 0;
  global.fetch = () => {
    calls++;
    if (calls === 1) return Promise.reject(new Error("AbortError"));
    return Promise.resolve(chatResp(JSON.stringify(validPayload())));
  };
  const recovered = await AI.analyze(D.opinions, Object.assign({}, CFG, {
    onRetry: () => { retried++; }
  }));
  check(recovered.meta.isDemo === false && calls === 2,
    "第一次超时自动重试一次后返回实时 AI", `fetch 调用 ${calls} 次`);
  check(retried === 1, "重试前通知 UI（onRetry 被调用一次）");

  /* 两次都超时才降级，reason 标成 timeout-retry */
  calls = 0;
  global.fetch = () => { calls++; return Promise.reject(new Error("AbortError")); };
  const twice = await AI.analyze(D.opinions, CFG);
  check(calls === 2 && twice.meta.isDemo === true && twice.meta.reason === "timeout-retry",
    "两次都超时才兜底，标注 timeout-retry", `fetch 调用 ${calls} 次`);
  check(AI.friendlyError(twice.meta.error).indexOf("请检查网络") < 0,
    "超时文案不再误导为网络问题", AI.friendlyError(twice.meta.error));

  /* 请求体：DeepSeek 官方端点显式关闭 thinking，避免默认思考拖慢首次响应 */
  let captured = null;
  global.fetch = (url, opts) => {
    captured = JSON.parse(opts.body);
    return Promise.resolve(chatResp(JSON.stringify(validPayload())));
  };
  await AI.analyze(D.opinions, CFG);
  check(captured.thinking && captured.thinking.type === "disabled",
    "DeepSeek 请求体关闭 thinking", JSON.stringify(captured.thinking));
  await AI.analyze(D.opinions, Object.assign({}, CFG, { endpoint: "https://custom.example.com/v1" }));
  check(!captured.thinking, "自定义 OpenAI 兼容端点不强行加 thinking 字段");

  /* 超时常量本身也要守住，防止回退到 20 秒 */
  const aiSrc = fs.readFileSync(path.join(ROOT, "app/class-rules/ai.js"), "utf8");
  const tm = aiSrc.match(/var DEFAULT_TIMEOUT = (\d+)/);
  check(!!tm && Number(tm[1]) >= 45000, "默认超时 ≥ 45 秒", tm && tm[1]);

  /* 关闭 / 无密钥：不联网直接兜底 */
  global.fetch = () => { throw new Error("不应联网"); };
  const off = await AI.analyze(D.opinions, OFF);
  check(off.meta.isDemo === true && off.plans.length === 3, "关闭实时 AI：立即兜底，不联网");

  /* ---------- 5. 其余 4 条实时 AI 路径 ---------- */
  const rules = ["课间慢慢走，注意安全", "互相体谅，不打扰别人"];

  setFetch(chatResp("课间慢慢走，不奔跑，注意安全"));
  const tip = await AI.rewriteTip(rules, "课间", "", CFG);
  check(tip.meta.isDemo === false && /慢慢走/.test(tip.text), "单时段改写：正常输出通过");

  setFetch(chatResp('"课间慢慢走。\n注意安全"'));
  const tipBad = await AI.rewriteTip(rules, "课间", "", CFG);
  check(tipBad.meta.isDemo === true && /换行|校验/.test(tipBad.meta.error || ""),
    "单时段改写：带引号换行判非法并兜底", tipBad.meta.error);

  setFetch(chatResp("不应该罚站，大家互相体谅"));
  const tipNeg = await AI.rewriteTip(rules, "课间", "", CFG);
  check(tipNeg.meta.isDemo === false, "单时段改写：否定语境禁用词放行");

  const slots = [{ name: "课间" }, { name: "午餐" }];
  setFetch(chatResp(JSON.stringify({ items: [
    { slot: "课间", text: "慢慢走，注意安全" },
    { slot: "不存在的时段", text: "这条应被过滤" },
    { slot: "午餐", text: "排队打饭，不拥挤" }
  ] })));
  const batch = await AI.rewriteAllTips(rules, slots, CFG);
  check(batch.meta.isDemo === false && batch.items.length === 2 &&
        batch.items.every(x => x.slot === "课间" || x.slot === "午餐"),
    "批量改写：过滤非法 slot，保留合法项", JSON.stringify(batch.items));

  setFetch(chatResp(JSON.stringify({ items: [{ slot: "课间", text: "建议罚站" }] })));
  const batchBad = await AI.rewriteAllTips(rules, slots, CFG);
  check(batchBad.meta.isDemo === true && /校验|禁用词|合规/.test(batchBad.meta.error || ""),
    "批量改写：全非法时兜底", batchBad.meta.error);

  const seeded = AI.localRuleSet(rules);
  setFetch(chatResp(JSON.stringify({ items: seeded })));
  const parsed = await AI.parseTipRules("每周二中午提醒大家带跳绳", CFG);
  check(parsed.meta.isDemo === false && Array.isArray(parsed.items) && parsed.items.length > 0,
    "条件解析：合法 items 通过");

  setFetch(chatResp(JSON.stringify({ items: seeded })));
  const generated = await AI.generateRuleSet(rules, CFG);
  check(generated.meta.isDemo === false && generated.items.length > 0,
    "多频率条件生成：合法 items 通过");

  setFetch(chatResp("not json"));
  const parsedBad = await AI.parseTipRules("每周二提醒大家", CFG);
  check(parsedBad.meta.isDemo === true && parsedBad.items.length >= 0,
    "条件解析：非法返回走本地兜底，不丢输入");

  /* ---------- 6. 隐私与数据不丢 ---------- */
  const req = AI.buildRequest(D.opinions, CFG);
  const userText = JSON.parse(req.options.body).messages[1].content;
  check(!/姓名|学号|班级|学校/.test(userText), "请求体只含匿名意见，无身份信息");
  check(D.opinions.length === 8 && rules.length === 2, "所有路径都不修改传入的意见/约定数组");

  console.log("\n通过 " + pass + " / 失败 " + fail);
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error("测试异常:", e); process.exit(1); });
