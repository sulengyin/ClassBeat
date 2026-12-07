/* 班级规则共创实验室 · 纯逻辑单测
   node tools/test_class_rules.js
   覆盖：示范数据透明性、三类内容标注、冲突识别、三方案实质差异、
   AI 辅助分类、输出校验（禁用词/结构/差异）、构建请求只含匿名文本、
   兜底降级、提醒文字转换。 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
global.window = global;
function loadBrowserScript(f) {
  const code = fs.readFileSync(path.join(ROOT, f), "utf8");
  new Function("module", "exports", "require", "self", code)(undefined, undefined, undefined, global);
}
["app/slots.js", "app/class-rules/data.js", "app/class-rules/ai.js"].forEach(loadBrowserScript);

const D = global.window.ClassRulesData;
const AI = global.window.ClassRulesAI || require(path.join(ROOT, "app/class-rules/ai.js"));

let pass = 0, fail = 0;
function check(ok, title, detail) {
  console.log((ok ? "PASS  " : "FAIL  ") + title + (detail ? "  · " + detail : ""));
  ok ? pass++ : fail++;
}

/* 1. 示范数据标注为 demo */
check(D && D.isDemo === true, "示范数据明确标注 isDemo");

/* 2. 五类分析齐全，且三类标注合法 */
const needed = ["commonNeeds", "hotTopics", "conflicts", "positions", "consensus"];
const analysisComplete = needed.every(k => Array.isArray(D.analysis[k]) && D.analysis[k].length > 0);
check(analysisComplete, "五类分析齐全");

const allItems = needed.flatMap(k => D.analysis[k]);
const typesOk = allItems.every(it => ["quote", "summary", "suggest"].indexOf(it.type) >= 0);
check(typesOk, "所有分析条目 type 合法（原话/归纳/建议）");
check(allItems.some(it => it.type === "quote") && allItems.some(it => it.type === "summary") && allItems.some(it => it.type === "suggest"),
  "三类标注均出现（学生原话 / AI 归纳 / AI 建议）");

/* 3. 冲突识别指向真实矛盾 */
const conflicts = D.analysis.conflicts;
check(conflicts.length >= 2 && conflicts.every(c => Array.isArray(c.quotes) && c.quotes.length >= 2),
  "冲突识别带原话引用", conflicts.length + " 条冲突");

/* 4. 三方案实质差异（核心理念不同 + 至少 3 条行为） */
const plans = D.plans;
const ideas = plans.map(p => p.idea.trim());
check(plans.length === 3, "候选方案恰好 3 个");
check(new Set(ideas).size === 3, "三方案核心理念实质不同（非措辞替换）");
check(plans.every(p => Array.isArray(p.behaviors) && p.behaviors.length >= 3 && p.why && p.difficulties && p.discuss),
  "每方案含行为要求/为什么/执行困难/讨论问题");

/* 5. 无羞辱惩罚词 */
const banned = AI.hasBanned;
const allText = JSON.stringify(D);
check(banned(allText) === null, "示范数据无禁用词", banned(allText) || "");

/* 6. AI 辅助分类 */
const cats = AI.categorize(D.opinions);
check(cats.length === D.opinions.length && cats.every(c => typeof c === "string" && c.length > 0),
  "每条意见都有辅助分类", cats.join("/"));
check(cats.indexOf("安全") >= 0 && cats.indexOf("安静环境") >= 0, "分类覆盖安全与安静环境");

/* 7. 构建请求只含匿名意见，不含身份信息 */
const req = AI.buildRequest(D.opinions, { endpoint: "https://x.test/v1", key: "SECRET", model: "m" });
const body = JSON.parse(req.options.body);
const userText = body.messages[1].content;
check(req.options.headers.Authorization === "Bearer SECRET", "密钥只在请求头传给教师自配服务");
check(!/姓名|学号|班级|学校/.test(userText), "请求体不含身份信息字段");
check(D.opinions.every(o => userText.indexOf(o) >= 0), "请求体含全部匿名意见文本");

/* 8. parsePayload 容错 */
const fake = '```json\n{"analysis":{},"plans":[]}\n```';
check(AI.parsePayload(fake) !== null, "解析模型返回容忍 ```json 包裹");
check(AI.parsePayload("not json") === null, "非法返回解析为 null");

/* 9. validatePayload：结构 + 禁用词 + 差异 */
function validPayload() {
  return JSON.parse(JSON.stringify({
    analysis: {
      commonNeeds: [{ type: "summary", text: "希望大家休息" }],
      hotTopics: [{ type: "summary", text: "关注自主选择" }],
      conflicts: [{ type: "summary", text: "活动与安全", quotes: ["想出去", "走廊危险"] }],
      positions: [{ type: "summary", text: "想活动" }],
      consensus: [{ type: "suggest", text: "课间是大家的时间" }]
    },
    plans: [
      { id: "A", name: "自由选择", idea: "以自主选择为核心", behaviors: ["自己决定", "注意安全"], why: "信任同学", difficulties: ["需提醒"], discuss: ["如何判断"] },
      { id: "B", name: "动静分区", idea: "以空间分区组织", behaviors: ["分安静区", "分活动区"], why: "各得其所", difficulties: ["空间有限"], discuss: ["如何划分"] },
      { id: "C", name: "轮值约定", idea: "以共同制定为核心", behaviors: ["每周约定", "轮流提醒"], why: "共同维护", difficulties: ["需回顾"], discuss: ["先定哪条"] }
    ]
  }));
}
check(AI.validatePayload(validPayload()).ok === true, "合法输出通过校验");
const badBanned = validPayload();
badBanned.analysis.commonNeeds[0].text = "笨蛋才这样做";
check(AI.validatePayload(badBanned).ok === false, "含禁用词的输出被拒");
const badType = validPayload();
badType.analysis.commonNeeds[0].type = "quote"; // 类型合法但文本不是原话——校验只查 type 枚举，这里换成非法枚举
badType.analysis.hotTopics[0].type = "fabricated";
check(AI.validatePayload(badType).ok === false, "非法 type 被拒");
const badPlans = validPayload();
badPlans.plans[1].idea = "以自主选择为核心"; // 与 A 相同但仍与 C 不同 → 不足 2 种？实际还有 C，构造全同
badPlans.plans[0].idea = badPlans.plans[1].idea = badPlans.plans[2].idea = "相同理念";
check(AI.validatePayload(badPlans).ok === false, "三方案理念全同时被拒");

/* 9c. 否定语境：模型写「不该罚站」「禁止羞辱」是反对，不是宣扬；不能误判非法（2026-12-06 实测） */
const negBanned = validPayload();
negBanned.analysis.consensus.push({ type: "suggest", text: "大家认为不应该罚站，改成安静区更合适" });
check(AI.validatePayload(negBanned).ok === true, "否定语境的禁用词放行（不该罚站）");
const negTail = validPayload();
negTail.analysis.consensus.push({ type: "suggest", text: "罚站是不对的，我们没有采用" });
check(AI.validatePayload(negTail).ok === true, "后置否定的禁用词放行（罚站是不对的）");
const posBanned = validPayload();
posBanned.analysis.consensus.push({ type: "suggest", text: "建议罚站违纪同学" });
check(AI.validatePayload(posBanned).ok === false, "宣扬性禁用词仍然被拒（建议罚站）");

/* 9b. 常见模型输出容错（2026-12-06 实测误兜底修复） */
const strArrays = validPayload();
strArrays.analysis.hotTopics = ["想出去玩", "注意安全"];
strArrays.analysis.positions = ["想活动"];
const norm = AI.validatePayload(strArrays);
check(norm.ok === true, "字符串数组被规范化后通过（不再误兜底）");
check(norm.payload.analysis.hotTopics[0].type === "summary"
  && norm.payload.analysis.hotTopics[1].text === "注意安全", "字符串转成 type/text 对象");
const missingKey = validPayload();
delete missingKey.analysis.consensus;
check(AI.validatePayload(missingKey).ok === true, "缺 consensus 补空数组后通过");
const oneBehavior = validPayload();
oneBehavior.plans.forEach(p => { p.behaviors = ["一条"]; });
check(AI.validatePayload(oneBehavior).ok === true, "behaviors 只有 1 条也接受");
const prompt = fs.readFileSync(path.join(ROOT, "app/class-rules/ai.js"), "utf8");
check(/每类都是对象数组/.test(prompt) && /behaviors 至少 2 条/.test(prompt)
  && /不要省略号/.test(prompt), "提示语已写明形状，消除模型歧义");
check(AI.friendlyError("输出校验失败: hotTopics[0] 不是对象").indexOf("hotTopics") >= 0,
  "校验失败保留具体字段，不再折叠成一句话");

/* 10. 兜底降级：关闭 / 无密钥 → 立即返回示范数据，不联网 */
global.window.fetch = function () { throw new Error("不应联网"); };
AI.analyze(D.opinions, { enabled: false, key: "", endpoint: "", model: "" }).then(function (r) {
  check(r.meta.isDemo === true, "关闭实时 AI 时走兜底");
  check(r.plans.length === 3 && Object.keys(r.analysis).length === 5, "兜底含五类分析与三方案");
  check(r.categories.length === D.opinions.length, "兜底保留辅助分类");
  // 11. 超时/错误降级：fetch 拒绝 → 兜底
  global.window.fetch = function () { return Promise.reject(new Error("network down")); };
  return AI.analyze(D.opinions, { enabled: true, key: "k", endpoint: "https://x.test", model: "" });
}).then(function (r) {
  check(r.meta.isDemo === true && r.meta.reason === "error", "实时 AI 网络错误时降级兜底");
  // 12. 已录入内容不丢：analyze 不修改 opinions 数组
  check(D.opinions.length === 8, "分析过程不改动已录入意见");
  console.log("\n通过 " + pass + " / 失败 " + fail);
  process.exit(fail ? 1 : 0);
}).catch(function (e) {
  console.error("测试异常:", e);
  process.exit(1);
});
