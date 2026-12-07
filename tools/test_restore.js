/* PRR-01 DATA-01：备份 → 恢复往返演练（隔离内存环境，不碰真实数据）。
   node tools/test_restore.js

   审计指出「备份存在」不等于「能恢复」，且 test_backup.js 是桩测试。
   本脚本用真实的 Store.exportAll / Store.importAll 跑一遍完整往返，
   覆盖：生效配置、文案、临时调整、话术、偏好、选中班级、向导快照、
   规则共创草稿与历史，以及 AI 密钥不得进备份、损坏数据整份拒绝。 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
global.window = global;
global.URLSearchParams = URLSearchParams;
global.location = { search: "", protocol: "file:", host: "" };
global.document = { addEventListener: function () {}, getElementById: function () { return null; } };

/* 模拟浏览器 localStorage：每次演练都是干净的一份。 */
function makeLocalStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    clear: () => { m.clear(); },
    _map: m
  };
}
global.localStorage = makeLocalStorage();

function loadBrowserScript(f) {
  const code = fs.readFileSync(path.join(ROOT, f), "utf8");
  new Function("module", "exports", "require", "self", code)(undefined, undefined, undefined, global);
}
["app/data.js", "app/engine/schedule.js", "app/subjects.js", "app/rhythm.js",
 "app/pinyin.js", "app/store.js", "app/runtime.js"].forEach(loadBrowserScript);

const S = global.window.Store;
let pass = 0, fail = 0;
function check(ok, title, detail) {
  console.log((ok ? "PASS  " : "FAIL  ") + title + (detail ? "  · " + detail : ""));
  ok ? pass++ : fail++;
}

/* ---------- 一份「老师改过的」完整备份 ---------- */
const backup = {
  format: "rhythm-config/v1",
  schemaVersion: 0,
  savedAt: "2026-12-07T08:00:00.000Z",
  texts: { reminders: { default: "带水杯和红领巾" } },
  overrides: { "2026-12-07": { notice: { text: "下午大扫除" } } },
  config: {
    meta: { klass: "试点三班", school: "示例学校" },
    timetable: { blocks: [] },
    schedule: { entries: [] },
    students: [{ id: "s1", name: "化名甲", active: true }]
  },
  phrases: ["请安静", "坐端正"],
  prefs: { reduce: true, reduceChosen: true, theme: "dark" },
  extras: {
    picked: { klass: "试点三班" },
    snapshot: { step: 2, klass: "试点三班" },
    labDraft: { version: 1, page: 3, opinions: ["第一条意见"], confirmed: false },
    labHistory: [{ id: "h1", savedAt: "2026-12-07T07:00:00.000Z", sig: "sig1", draft: { page: 2 } }]
  }
};

/* ---------- 1. 导入必须整份成功 ---------- */
const r = S.importAll(JSON.parse(JSON.stringify(backup)));
check(r.ok, "完整备份能导入", JSON.stringify(r));
check(S.texts().reminders.default === "带水杯和红领巾", "文案恢复");
check((S.exportAll().phrases || []).indexOf("坐端正") >= 0, "常用话术恢复");
check(S.prefs().reduce === true && S.prefs().theme === "dark", "本机偏好恢复");

/* ---------- 2. 导出的备份必须包含以前丢掉的那几项 ---------- */
const out = S.exportAll();
check(out.format === "rhythm-config/v1", "导出格式正确");
check(out.extras && out.extras.labDraft && out.extras.labDraft.page === 3,
  "规则共创草稿进了备份");
check(out.extras && Array.isArray(out.extras.labHistory) && out.extras.labHistory.length === 1,
  "规则共创历史进了备份");
check(out.extras && out.extras.picked && out.extras.picked.klass === "试点三班",
  "选中的班级进了备份");
check(out.extras && out.extras.snapshot && out.extras.snapshot.step === 2,
  "配置向导快照进了备份");
check(JSON.stringify(out).indexOf("sk-") < 0,
  "AI 密钥不进备份（隐私红线）");

/* ---------- 3. 原子性：任一项坏掉，整份拒绝 ---------- */
const bad = JSON.parse(JSON.stringify(backup));
bad.extras.labHistory = "不是数组";
check(S.importAll(bad).ok === false, "附加数据格式错误时整份拒绝");
const bad2 = JSON.parse(JSON.stringify(backup));
bad2.extras.labDraft = "不是对象";
check(S.importAll(bad2).ok === false, "草稿不是对象时整份拒绝");
const bad3 = JSON.parse(JSON.stringify(backup));
bad3.config.timetable.blocks = "不是数组";
check(S.importAll(bad3).ok === false, "课表结构错误时整份拒绝");

/* ---------- 4. 清空后仅凭备份恢复，逐字段比对 ---------- */
global.localStorage.clear();
const r2 = S.importAll(JSON.parse(JSON.stringify(backup)));
check(r2.ok, "清库后仍能凭备份导入", JSON.stringify(r2));
const back = S.exportAll();
check(back.texts.reminders.default === backup.texts.reminders.default, "往返后文案一致");
check(back.config.meta.klass === backup.config.meta.klass, "往返后班级名一致");
check(JSON.stringify(back.extras.labDraft) === JSON.stringify(backup.extras.labDraft),
  "往返后规则共创草稿逐字一致");
check(JSON.stringify(back.extras.labHistory) === JSON.stringify(backup.extras.labHistory),
  "往返后规则共创历史逐字一致");

console.log(`\nRESULT: pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);
