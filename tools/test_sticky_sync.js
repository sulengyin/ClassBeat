/* 便利贴条件时段 + 保存同步 · 回归测试（2026-12-07 试点反馈）
   node tools/test_sticky_sync.js

   覆盖两个 bug：
   1. 选了「每个课间」但便利贴一直显示 —— 根因是定稿条款 rulesDigest
      无条件兜底，非课间时段回落到它。修复后：有生效条件规则时，
      便利贴完全由条件规则驱动，定稿条款不再全程显示；无条件规则时仍兜底。
   2. 改了便利贴内容点保存大屏不变 —— 根因是「保存」只存草稿不写 Store。
      修复后：已定稿时点保存会把条款写回 texts.rulesDigest。 */
const fs = require("fs");
const path = require("path");
const ROOT = path.resolve(__dirname, "..");

global.window = global;
function load(f) {
  const code = fs.readFileSync(path.join(ROOT, f), "utf8");
  new Function("module", "exports", "require", "self", code)(undefined, undefined, undefined, global);
}
["app/slots.js", "app/data.js", "app/engine/schedule.js", "app/rhythm.js", "app/runtime.js"].forEach(load);
const RT = global.window.Runtime;
const R = global.window.Rhythm;

let pass = 0, fail = 0;
function check(ok, title, detail) {
  console.log((ok ? "PASS  " : "FAIL  ") + title + (detail ? "  · " + detail : ""));
  ok ? pass++ : fail++;
}
function at(hhmm, texts) {
  const day = RT.day("2026-11-05"); // 周四
  const p = hhmm.split(":").map(Number);
  return R.stateAt(day, p[0] * 60 + p[1], { texts: texts });
}

/* ---------- Bug 1：条件规则生效时定稿条款不全程显示 ---------- */
const eachRule = { id: "a", match: { type: "each-break" }, text: "课间不追跑", enabled: true };
const digest = ["课间不追跑 · 定稿条款"];

const inBreak = at("10:20", { tipRules: [eachRule], rulesDigest: digest });
check((inBreak.ruleTips || []).indexOf("课间不追跑") >= 0,
  "课间：条件规则命中", JSON.stringify(inBreak.ruleTips));
check(!inBreak.digestTips || !inBreak.digestTips.length,
  "课间：命中条件时不重复贴定稿条款", JSON.stringify(inBreak.digestTips));

const inClass = at("09:45", { tipRules: [eachRule], rulesDigest: digest });
check(!(inClass.ruleTips || []).length, "上课：每个课间规则不命中", JSON.stringify(inClass.ruleTips));
check(!inClass.digestTips || !inClass.digestTips.length,
  "上课：有生效条件规则时定稿条款不再兜底全程显示（Bug1 核心）",
  JSON.stringify(inClass.digestTips));

/* 无生效条件规则时，定稿条款仍要兜底全程显示（不破坏原有「定稿约定自动上便利贴」） */
const digestOnlyClass = at("09:45", { rulesDigest: digest });
check((digestOnlyClass.digestTips || []).length === 1,
  "无条件规则时定稿条款仍兜底显示（不回归）", JSON.stringify(digestOnlyClass.digestTips));

/* 条件规则被禁用时视为无生效规则，定稿条款恢复兜底 */
const disabledRule = { id: "a", match: { type: "each-break" }, text: "课间不追跑", enabled: false };
const disabledClass = at("09:45", { tipRules: [disabledRule], rulesDigest: digest });
check((disabledClass.digestTips || []).length === 1,
  "条件被禁用时定稿条款恢复兜底", JSON.stringify(disabledClass.digestTips));

/* ---------- Bug 2：保存按钮把定稿内容写回大屏 ---------- */
const appSrc = fs.readFileSync(path.join(ROOT, "app/class-rules/app.js"), "utf8");
const fnStart = appSrc.indexOf("  function syncDigestToScreen()");
const fnEnd = fnStart < 0 ? -1 : appSrc.indexOf("\n  }", fnStart);
check(fnStart >= 0 && fnEnd > fnStart, "syncDigestToScreen 同步函数存在");
if (fnStart >= 0 && fnEnd > fnStart) {
  const fnBlock = appSrc.slice(fnStart, fnEnd + 4);
  let patched = null;
  const state = { confirmed: true, draft: ["老师改过的新条款"] };
  const root = { Store: { patchTexts: o => { patched = o; return true; } } };
  const fn = new Function("state", "root", "publishClassRules", "$",
    fnBlock + "\nreturn syncDigestToScreen;")(state, root, function () {}, function () { return null; });
  check(fn() === true, "已定稿时同步函数返回成功");
  check(patched && Array.isArray(patched.rulesDigest) && patched.rulesDigest[0] === "老师改过的新条款",
    "已定稿时点保存 → 写回 texts.rulesDigest（Bug2 核心）", JSON.stringify(patched));

  patched = null;
  state.confirmed = false;
  check(fn() === false && patched === null,
    "未定稿时不写 Store（守住「未确认不上屏」）");
}

/* 保存按钮确实调用了同步函数 */
const saveBlock = appSrc.slice(appSrc.indexOf(".save-page"), appSrc.indexOf('$("btn-history")'));
check(/\.save-page[\s\S]{0,300}syncDigestToScreen\(\)/.test(saveBlock),
  "每个环节的「保存」按钮都调用同步函数");

console.log("\n== sticky sync: " + pass + " pass, " + fail + " fail ==");
process.exit(fail ? 1 : 0);
