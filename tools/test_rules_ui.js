/* 班级规则共创实验室 · 交互与呈现回归测试（2026-12-03）
   node tools/test_rules_ui.js

   覆盖本轮四项改动：
   ① 翻页按钮改为「上一页/下一页」箭头符号，不再是卷角三角形；
   ② 03 选方案自动跳 04、04 保存修订稿自动跳 05；
   ③ 时段规范性表达（稳定 key）+ AI 批量改写各时段不同短句；
   ④ 大段话压成 ≤24 字短句，避免大屏一次铺满。 */
const fs = require("fs");
const path = require("path");
const ROOT = path.resolve(__dirname, "..");

let pass = 0, fail = 0;
function check(ok, title, detail) {
  console.log((ok ? "PASS  " : "FAIL  ") + title + (detail ? "  · " + detail : ""));
  ok ? pass++ : fail++;
}
function read(f) { return fs.readFileSync(path.join(ROOT, f), "utf8"); }

/* ---------- 1. 翻页按钮：箭头 + 文字，不再是卷角三角形 ---------- */
const html = read("app/class-rules/index.html");
const prevBtn = (html.match(/<button[^>]*id="btn-prev"[\s\S]*?<\/button>/) || [""])[0];
const nextBtn = (html.match(/<button[^>]*id="btn-next"[\s\S]*?<\/button>/) || [""])[0];
check(/上一页/.test(prevBtn) && /nav-arrow/.test(prevBtn), "左下角为「上一页」箭头符号");
check(/下一页/.test(nextBtn) && /nav-arrow/.test(nextBtn), "右下角为「下一页」箭头符号");
check(!/curlPaper|curl-svg|C88 36/.test(html), "卷角三角形 SVG 已移除");
check(/class="page-nav/.test(html), "按钮改用 page-nav 样式类");

const appJs = read("app/class-rules/app.js");

/* 按条件出示：输入框、解析按钮、草稿/已生效列表都要在位且接上事件 */
["rule-input", "btn-rule-parse", "rule-source", "rule-draft-list", "rule-saved-list", "rule-feedback"]
  .forEach(function (id) {
    check(html.indexOf('id="' + id + '"') >= 0, "条件面板有 #" + id);
  });
check(/\$\("btn-rule-parse"\)\.addEventListener\("click", parseRules\)/.test(appJs),
  "「AI 解析条件」按钮已绑定 parseRules");
check(/\$\("btn-tip-generate-all"\)\.addEventListener\("click", generateAllTips\)/.test(appJs),
  "「按约定生成不同时段」按钮已绑定 generateAllTips");
check(/AI\.generateRuleSet\(tipRules\(\), state\.ai\)/.test(appJs),
  "批量按钮走 generateRuleSet（按频率生成，不是固定时段短句）");
check(!/id="tip-batch-list"|id="tip-feedback"|class="tip-note"/.test(html),
  "固定时段短句区与长说明已移除");

/* 星期按钮显示汉字一~五，不用数字 1~5（老师读起来更直观） */
check(/var glyph = label\.replace\(\/\^周\/, ""\)/.test(appJs),
  "星期按钮标签由「周一…周五」去前缀得到汉字");
check(!/el\("button", "rule-day"[^;]*String\(day\)/.test(appJs),
  "星期按钮不再渲染数字 1~5");

/* 第 6/7 页合并：同一页完成提醒时间与提醒内容，复制改作同页右侧兜底 */
const page6 = (html.match(/<section class="page" data-page="6"[\s\S]*?<\/section>/) || [""])[0];
check((html.match(/<section class="page"/g) || []).length === 6, "页面由 7 页合并为 6 页");
check(html.indexOf('data-page="7"') < 0, "原第 7 页已移除");
check(page6.indexOf('id="rule-input"') >= 0 && page6.indexOf('id="rule-draft-list"') >= 0,
  "第 6 页含提醒时间/内容填写");
check(page6.indexOf('id="copy-preview"') >= 0 && page6.indexOf('id="btn-copy"') >= 0 &&
  page6.indexOf('id="btn-back-cover"') >= 0, "第 6 页含提醒栏预览、复制与回到封面");
check(!/class="guide-list"/.test(html), "旧第 7 页的手动指引已删");

/* ---------- 2. 关联页自动跳转 ---------- */
const selectPlanFn = (appJs.match(/function selectPlan\(id\)[\s\S]*?\n  }/) || [""])[0];
const applyDraftBind = (appJs.match(/\$\("btn-apply-draft"\)\.addEventListener\([\s\S]*?\n    }\);/) || [""])[0];
check(/goTo\(4\)/.test(selectPlanFn), "03 选讨论基础后自动跳 04（goTo(4)）");
check(/state\.page !== 4/.test(selectPlanFn), "已在 04 页点芯片不重播翻页动画");
check(/goTo\(5\)/.test(applyDraftBind) && /state\.page === 4/.test(applyDraftBind), "04 保存修订稿后自动跳 05（goTo(5)）");

/* ---------- 3/4. 时段规范表达与短句（纯逻辑） ---------- */
global.window = global;
function load(f) {
  const code = fs.readFileSync(path.join(ROOT, f), "utf8");
  new Function("module", "exports", "require", "self", code)(undefined, undefined, undefined, global);
}
["app/slots.js", "app/class-rules/data.js", "app/class-rules/tips.js", "app/class-rules/ai.js"].forEach(load);
const Tips = global.window.ClassRulesTips;
const AI = global.window.ClassRulesAI;

check(Tips.describeSlot("课间").key === "break", "课间稳定 key=break");
check(Tips.describeSlot("晨间自主管理").key === "morning", "晨间稳定 key=morning");
check(Tips.describeSlot("午餐").key === "lunch" && Tips.describeSlot("眼保健操").key === "eyeCare",
  "不同时段有不同稳定 key");
check(Tips.describeSlot("自定义时段").key.indexOf("slot_") === 0, "未登记时段有 fallback key");
check(Object.keys(Tips.SLOT_META).length >= 10, "至少 10 个时段有规范表达（不是只有 3 个）");
check(Tips.WEEKDAYS.map(function (w) { return w.replace(/^周/, ""); }).join("") === "一二三四五",
  "星期按钮汉字映射为一二三四五");

const long = Tips.shortenTip("请大家排队取餐不要拥挤不要说话不要奔跑注意保持安静和整洁，这是一句很长的话");
check(long.length <= 24, "长段话压到 ≤24 字（大屏不铺满）");
check(Tips.shortenTip("先喝水。再去操场上课。") === "先喝水", "只取第一句，避免多句叠加");

const items = Tips.normalizeTipItems([
  { slot: "课间", text: "慢慢走不追逐" },
  { slot: "课间", text: "重复时段应丢弃" },
  { slot: "午餐", text: "排队取餐保持安静" },
  { slot: "不存在的时段", text: "无效时段应丢弃" }
], ["课间", "午餐", "午间"]);
check(items.length === 2 && items[0].slot === "课间" && items[1].slot === "午餐", "批量结果按时段归属、去重、丢弃无效");
check(items[0].key === "break" && items[1].key === "lunch", "批量结果带稳定 key");

/* ---------- 3. AI 批量改写：请求、隐私、校验、兜底 ---------- */
const rules = ["走廊慢慢走", "排队取餐", "午间安静休息"];
const slots = [{ name: "课间", hint: "先喝水如厕、不追跑" }, { name: "午餐", hint: "排队取餐" }];
const cfg = { enabled: true, key: "sk-secret", endpoint: "https://api.example.com/v1/chat/completions", model: "m" };

const req = AI.buildBatchTipRequest(rules, slots, cfg);
const body = JSON.parse(req.options.body);
check(req.url === cfg.endpoint, "批量请求打到配置 endpoint");
check(req.options.headers.Authorization === "Bearer sk-secret", "密钥只在 Authorization 头");
check(JSON.stringify(body).indexOf("sk-secret") < 0, "请求体不含密钥");
check(body.messages[1].content.indexOf("课间") >= 0 && body.messages[1].content.indexOf("午餐") >= 0,
  "请求含全部时段（不是只 3 个）");
check(body.messages[1].content.indexOf("先喝水如厕") >= 0, "请求含时段侧重，便于写不同提示语");
check(body.messages[0].content.indexOf("不同时段内容必须不同") >= 0, "system prompt 要求各时段不同");

check(AI.validateBatchTipText("走廊慢慢走").ok, "合法短句通过");
check(!AI.validateBatchTipText("").ok, "空句拒绝");
check(!AI.validateBatchTipText("一".repeat(AI.BATCH_TIP_MAX + 1)).ok, "超长拒绝");
check(!AI.validateBatchTipText("笨蛋快走开").ok, "禁用词拒绝");

const local = AI.localBatchTips(rules, slots);
check(local.length === 2 && local[0].text !== local[1].text, "本地兜底为每个时段生成不同短句");
check(local.every(function (x) { return x.text.length <= AI.BATCH_TIP_MAX; }), "本地兜底也限长 24 字");

(async function () {
  const off = await AI.rewriteAllTips(rules, slots, { enabled: false, key: "", endpoint: "" });
  check(off.meta.isDemo && off.meta.reason === "not-configured", "未配置 → 本地整理且不联网");

  global.window.fetch = undefined;
  const noFetch = await AI.rewriteAllTips(rules, slots, cfg);
  check(noFetch.meta.isDemo && noFetch.meta.reason === "no-fetch", "环境无 fetch → 本地整理");

  global.window.fetch = function () { return Promise.reject(new Error("network down")); };
  const err = await AI.rewriteAllTips(rules, slots, cfg);
  check(err.meta.isDemo && err.meta.reason === "error", "网络失败 → 本地整理并记原因");

  global.window.fetch = function () { return Promise.reject(new Error("AbortError")); };
  const to = await AI.rewriteAllTips(rules, slots, cfg);
  check(to.meta.reason === "timeout", "超时 → reason=timeout");

  global.window.fetch = function () {
    return Promise.resolve({
      ok: true,
      json: function () {
        return { choices: [{ message: { content: JSON.stringify({ items: [
          { slot: "课间", text: "走廊慢慢走，不追逐" },
          { slot: "午餐", text: "排队慢慢走，互相体谅" }
        ] }) } }] };
      }
    });
  };
  const ok = await AI.rewriteAllTips(rules, slots, cfg);
  check(!ok.meta.isDemo && ok.meta.source === "实时 AI", "实时 AI 成功 → 标注实时");
  check(ok.items.length === 2 && ok.items[0].text === "走廊慢慢走，不追逐", "实时 AI 两条按时段返回");

  global.window.fetch = function () {
    return Promise.resolve({
      ok: true,
      json: function () {
        return { choices: [{ message: { content: JSON.stringify({ items: [
          { slot: "课间", text: "笨蛋快走开" },
          { slot: "午餐", text: "蠢货去排队" }
        ] }) } }] };
      }
    });
  };
  const bad = await AI.rewriteAllTips(rules, slots, cfg);
  check(bad.meta.isDemo && bad.meta.reason === "error", "AI 输出全含禁用词 → 拒绝并兜底");

  global.window.fetch = function () {
    return Promise.resolve({
      ok: true,
      json: function () {
        return { choices: [{ message: { content: JSON.stringify({ items: [
          { slot: "课间", text: "笨蛋快走开" },
          { slot: "午餐", text: "排队取餐保持安静" }
        ] }) } }] };
      }
    });
  };
  const partial = await AI.rewriteAllTips(rules, slots, cfg);
  check(partial.items.length === 1 && partial.items[0].slot === "午餐", "部分非法 → 丢弃非法条、保留合法条");

  console.log("\n通过 " + pass + " / 失败 " + fail);
  process.exit(fail ? 1 : 0);
})();
