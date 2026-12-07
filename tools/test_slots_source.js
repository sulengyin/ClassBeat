/* 时段定义同源性回归（2026-12-07 架构改造）。
   node tools/test_slots_source.js

   防止「改大屏时段，实验室不跟着变」类 bug 复发：
   1. 公共模块只有一个别名表/匹配逻辑，大屏与实验室都转调它；
   2. 下拉选项从大屏作息派生，老师改名/自定义时段能出现在下拉；
   3. 别名归一统一（中午→午间），午间 override 标题不影响 slot:"午间"；
   4. 改名迁移 tipRules[].match.slot（静态断言 edit.js 改名分支）；
   5. AI prompt 的词表由 Slots 拼出，不再手写第四份；
   6. normalizeRule 拒绝非法时段，接受作息派生的自定义时段。 */
const fs = require("fs");
const path = require("path");
const ROOT = path.resolve(__dirname, "..");
let pass = 0, fail = 0;
function check(ok, title, detail) {
  console.log((ok ? "PASS  " : "FAIL  ") + title + (detail ? "  · " + detail : ""));
  ok ? pass++ : fail++;
}
function read(f) { return fs.readFileSync(path.join(ROOT, f), "utf8"); }

global.window = global;
function load(f) {
  const code = fs.readFileSync(path.join(ROOT, f), "utf8");
  new Function("module", "exports", "require", "self", code)(undefined, undefined, undefined, global);
}
["app/slots.js", "app/data.js", "app/engine/schedule.js", "app/rhythm.js", "app/runtime.js",
 "app/class-rules/data.js", "app/class-rules/tips.js", "app/class-rules/ai.js"].forEach(load);

const S = global.window.ClassBeatSlots;
const Tips = global.window.ClassRulesTips;
const R = global.window.Rhythm;
const RT = global.window.Runtime;
const D = global.window.RHYTHM_DATA;
check(!!S && !!Tips, "公共时段模块与实验室逻辑都加载成功");

/* ---------- 1. 真源唯一 ---------- */
check(S.canon("中午") === "午间" && S.canon("早读") === "晨间自主管理", "别名归一统一到公共模块");
check(S.matchRule({ match: { type: "each-break" } }, { type: "break", name: "课间" }) === true,
  "each-break 公共实现命中 break");
check(S.matchRule({ match: { type: "each-break" } }, { type: "ritual", name: "大课间" }) === true,
  "each-break 命中名字含课间的 ritual");
check(S.matchRule({ match: { type: "each-break" } }, { type: "class", name: "第一节" }) === false,
  "each-break 上课不命中");
/* 午间 override 标题变化后，slot:"午间" 仍命中 */
check(S.slotHit({ type: "noon", name: "自主作业" }, "午间") === true,
  "午间标题改成自主作业，slot 午间仍命中（断点 E）");
check(S.slotHit({ type: "noon", name: "大扫除" }, "午间") === true,
  "午间标题改成大扫除，slot 午间仍命中");
/* 时段别名归一后再匹配 */
check(S.slotHit({ type: "noon", name: "午间休息" }, "中午") === true,
  "别名中午经归一后命中午间块");

/* ---------- 2. 下拉选项来自大屏作息 ---------- */
const opts = S.options(D);
const blockNames = D.timetable.blocks.filter(function (b) { return b.name && b.type !== "class"; })
  .map(function (b) { return b.name; });
check(blockNames.every(function (n) { return opts.indexOf(n) >= 0; }),
  "下拉选项覆盖大屏所有非上课时段（改名/自定义都会进下拉）",
  blockNames.join("/"));
["晨间自主管理", "放学以后", "休息日"].forEach(function (n) {
  check(opts.indexOf(n) >= 0, "固定栏目仍在下拉：" + n);
});
/* 老师自定义的新时段：改一份作息数据，选项立刻出现（无需改 SLOT_META） */
const custom = JSON.parse(JSON.stringify(D));
custom.timetable.blocks.push({ seq: "99", start: "17:30", end: "17:40", type: "break", name: "晚托前小憩" });
check(S.options(custom).indexOf("晚托前小憩") >= 0,
  "作息里新增自定义时段 → 下拉自动出现（断点 B）");

/* ---------- 3. 实验室与公共模块统一 ---------- */
check(Tips.describeRule({ type: "each-break" }) === "每个课间", "实验室描述仍兼容（转调 Slots）");
check(Tips.deriveSlots(D).join("|") === S.deriveSlots(D).join("|"), "Tips.deriveSlots 与 Slots 一致");
check(Tips.WEEKDAYS.join("") === S.WEEKDAYS.join(""), "星期表统一");
check(Tips.SLOT_META === S.SLOT_META, "SLOT_META 直接引用公共模块（同一对象）");

/* ---------- 4. 改名迁移 tipRules（静态断言） ---------- */
const editJs = read("app/edit.js");
check(/tipRules[\s\S]{0,200}match[\s\S]{0,60}slot/.test(editJs),
  "edit.js 改名分支含迁移 tipRules[].match.slot 的逻辑（断点 A）");
check(/ClassBeatSlots[\s\S]{0,60}canon/.test(editJs), "改名迁移用公共 canon 归一比对");

/* ---------- 5. AI prompt 词表由 Slots 拼出 ---------- */
const aiJs = read("app/class-rules/ai.js");
check(/RULE_TYPE_TEXT/.test(aiJs) && !/type 只能取：each-break（每个课间）/.test(aiJs),
  "AI prompt 的 type 列表不再手写（断点 F）");
check(/SLOT_NAME_TEXT/.test(aiJs) && !/时段名用这些规范写法：晨间自主管理/.test(aiJs),
  "AI prompt 的时段名不再手写");
check(/root\.ClassBeatSlots/.test(aiJs) && !/var BANNED = \["笨蛋"/.test(aiJs),
  "禁用词与公共模块共用一份");

/* ---------- 6. normalizeRule 校验 slot ---------- */
check(Tips.normalizeRule({ match: { type: "weekday-slot", days: [2], slot: "午间" }, text: "带跳绳" }, D),
  "合法时段照常通过");
check(Tips.normalizeRule({ match: { type: "weekday-slot", days: [2], slot: "火星" }, text: "带跳绳" }, D) === null,
  "非法时段被拒绝（不再静默写盘）");
check(Tips.normalizeRule({ match: { type: "weekday-slot", days: [2], slot: "晚托前小憩" }, text: "带水" }, custom),
  "作息派生的自定义时段被接受");

/* ---------- 7. 两个页面都加载 slots.js ---------- */
check(/slots\.js[\s\S]{0,200}rhythm\.js/.test(read("app/index.html")), "大屏在 rhythm.js 前加载 slots.js");
check(/slots\.js[\s\S]{0,120}tips\.js/.test(read("app/class-rules/index.html")),
  "实验室在 tips.js 前加载 slots.js");
/* 单文件版有独立的硬编码内联列表，漏了 slots.js 会让条件规则在单文件版全失效 */
check(/"slots\.js"[\s\S]{0,80}"rhythm\.js"/.test(read("desktop/tools-rs/src/single.rs")),
  "单文件构建在 rhythm.js 前内联 slots.js");

/* ---------- 8. 大屏实际命中（端到端） ---------- */
function at(hhmm, texts) {
  const day = RT.day("2026-11-05");
  const p = hhmm.split(":").map(Number);
  return R.stateAt(day, p[0] * 60 + p[1], { texts: texts });
}
const brk = at("10:20", { tipRules: [{ id: "x", match: { type: "each-break" }, text: "课间不追跑" }] });
check((brk.ruleTips || []).indexOf("课间不追跑") >= 0, "大屏课间命中公共匹配结果");
const cls = at("09:45", { tipRules: [{ id: "x", match: { type: "each-break" }, text: "课间不追跑" }] });
check(!(cls.ruleTips || []).length, "大屏上课不命中 each-break");

console.log("\n== slots-source: " + pass + " pass, " + fail + " fail ==");
process.exit(fail ? 1 : 0);
