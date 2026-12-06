/* 规则共创实验室「流程草稿保存」运行时测试（真跑代码，不是静态审计）。
   node tools/test_lab_save.js

   覆盖老师被叫走 / 直接关窗后，下次打开能从离开的那一页接着填：
   1. 保存字段完整（含未提交的输入框半句话）
   2. 恢复到离开时的页码与全部流程状态
   3. 坏草稿 / 版本不符不拖垮启动
   4. localStorage 写不进去时内存兜底
   5. 打字防抖自动保存只留一个定时器
   6. 六个环节都有保存按钮、顶栏有保存状态 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const ROOT = path.resolve(__dirname, "..");

let pass = 0, fail = 0;
function check(ok, title, detail) {
  console.log((ok ? "PASS  " : "FAIL  ") + title + (detail ? "  · " + detail : ""));
  ok ? pass++ : fail++;
}

const src = fs.readFileSync(path.join(ROOT, "app/class-rules/app.js"), "utf8");
const start = src.indexOf("  var LAB_DRAFT_KEY");
const end = src.indexOf("  /* ---------- AI 配置", start);
if (start < 0 || end < 0) {
  console.error("FAIL  无法从 app.js 抽出草稿保存代码块");
  process.exit(1);
}
const block = src.slice(start, end);

function makeCtx(opts) {
  opts = opts || {};
  const storage = opts.storage || {};
  const root = {
    localStorage: opts.noStorage ? null : {
      getItem: k => (Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : null),
      setItem: (k, v) => { storage[k] = String(v); }
    }
  };
  const els = {
    "opinion-input": { value: "" },
    "rule-input": { value: "" },
    "lab-save-chip": { textContent: "" }
  };
  const buttons = [1, 2, 3, 4, 5, 6].map(() => ({ textContent: "保存", title: "", _saveTimer: null }));
  const document = {
    getElementById: id => els[id] || null,
    querySelectorAll: sel => (sel === ".save-page" ? buttons : [])
  };
  const state = {
    page: 0, opinions: [], categories: [], analysis: null, plans: [], meta: null,
    selectedPlan: null, clauses: [], draft: [], confirmed: false,
    ruleDrafts: [], ruleMeta: null, analyzing: false
  };
  const pages = [0, 1, 2, 3, 4, 5, 6].map(() => ({}));
  const timers = [];
  let uidSeq = 0;
  const ctx = {
    root, document, state, pages,
    $: id => document.getElementById(id),
    uid: () => "h" + (++uidSeq),
    setTimeout: fn => { timers.push(fn); return timers.length; },
    clearTimeout: id => { if (timers[id - 1]) timers[id - 1] = null; }
  };
  vm.createContext(ctx);
  vm.runInContext(block + "\n;globalThis.__draftApi={saveLabDraft,restoreLabDraft,readDraft,scheduleAutoSave,readHistory,appendHistory,applyDraft};", ctx);
  return { ctx, storage, els, buttons, state, timers, api: ctx.__draftApi };
}

/* 1. 保存字段完整 */
{
  const c = makeCtx();
  c.state.page = 2;
  c.state.opinions = [{ id: "o1", text: "课间想出去玩" }];
  c.state.categories = ["活动"];
  c.state.analysis = { consensus: [{ type: "summary", text: "大家都想活动" }] };
  c.state.plans = [{ id: "A", behaviors: ["先喝水"] }];
  c.state.meta = { isDemo: false, source: "实时 AI" };
  c.state.selectedPlan = "A";
  c.state.clauses = [{ id: "c1", text: "先喝水", keep: true }];
  c.state.draft = ["先喝水"];
  c.state.confirmed = true;
  c.state.ruleDrafts = [{ match: { type: "weekday", days: [2] }, text: "带跳绳" }];
  c.state.ruleMeta = { isDemo: true };
  c.els["opinion-input"].value = "还没贴上的半句话";
  c.els["rule-input"].value = "每周二提醒带跳绳";
  const d = c.api.saveLabDraft();
  check(d.version === 1, "草稿版本号为 1");
  check(d.page === 2, "保存当前页码");
  check(d.opinions.length === 1 && d.opinions[0].text === "课间想出去玩", "保存已录入意见");
  check(d.analysis && d.analysis.consensus[0].text === "大家都想活动", "保存 AI 分析结果");
  check(d.plans.length === 1 && d.selectedPlan === "A", "保存方案与选中项");
  check(d.clauses.length === 1 && d.draft[0] === "先喝水", "保存逐条修订与草稿");
  check(d.confirmed === true, "保存教师确认状态");
  check(d.ruleDrafts.length === 1 && d.ruleDrafts[0].text === "带跳绳", "保存未确认的条件草稿");
  check(d.pending.opinion === "还没贴上的半句话" && d.pending.rule === "每周二提醒带跳绳",
    "保存未提交的输入框半句话");
  check(!!c.storage["classbeat.lab.draft.v1"], "落到 localStorage 独立键");
}

/* 2. 恢复页码与全部状态 */
{
  const c = makeCtx();
  c.state.page = 5;
  c.state.opinions = [{ id: "o1", text: "意见一" }];
  c.state.draft = ["条款一"];
  c.state.confirmed = true;
  c.els["opinion-input"].value = "半句话";
  c.els["rule-input"].value = "每周二带跳绳";
  c.api.saveLabDraft();

  const c2 = makeCtx({ storage: c.storage });
  check(c2.api.restoreLabDraft() === true, "有草稿时返回已恢复");
  check(c2.state.page === 5, "恢复到离开时的第 6 页");
  check(c2.state.opinions.length === 1 && c2.state.opinions[0].text === "意见一", "恢复意见列表");
  check(c2.state.draft[0] === "条款一" && c2.state.confirmed === true, "恢复草稿与确认状态");
  check(c2.els["opinion-input"].value === "半句话", "恢复未提交的意见输入");
  check(c2.els["rule-input"].value === "每周二带跳绳", "恢复未提交的条件输入");
}

/* 3. 坏草稿 / 版本不符不拖垮启动 */
{
  const c = makeCtx({ storage: { "classbeat.lab.draft.v1": "{坏掉的 JSON" } });
  let threw = false;
  let resumed;
  try { resumed = c.api.restoreLabDraft(); } catch (e) { threw = true; }
  check(!threw && resumed === false, "坏 JSON 不抛异常，按无草稿处理");

  const c2 = makeCtx({ storage: { "classbeat.lab.draft.v1": JSON.stringify({ version: 99, page: 3 }) } });
  check(c2.api.restoreLabDraft() === false && c2.state.page === 0,
    "未来版本草稿忽略，不把页码跳走");
}

/* 4. localStorage 写不进去时内存兜底 */
{
  const c = makeCtx({ noStorage: true });
  c.state.page = 4;
  c.api.saveLabDraft(true);
  check(Object.keys(c.storage).length === 0, "无存储时没写磁盘");
  check(c.api.readDraft() && c.api.readDraft().page === 4, "内存兜底仍可读回草稿");
}

/* 5. 打字防抖自动保存只留一个定时器 */
{
  const c = makeCtx();
  c.api.scheduleAutoSave();
  c.api.scheduleAutoSave();
  c.api.scheduleAutoSave();
  const live = c.timers.filter(Boolean);
  check(live.length === 1, "连续输入只保留最后一个自动保存定时器");
  live[0]();
  check(!!c.storage["classbeat.lab.draft.v1"], "定时器触发后确实写入草稿");
  check(c.els["lab-save-chip"].textContent.indexOf("已保存") === 0, "自动保存更新顶栏状态");
}

/* 6. 历史快照：内容变化才留、独立存储、最多 10 份、可恢复 */
{
  const c = makeCtx();
  c.state.page = 1;
  c.state.opinions = [{ id: "o1", text: "意见一" }];
  c.api.saveLabDraft(true);
  c.api.saveLabDraft(true);
  check(c.api.readHistory().length === 1, "内容没变不重复留快照");

  c.state.page = 2;
  c.state.opinions.push({ id: "o2", text: "意见二" });
  c.api.saveLabDraft(true);
  let hist = c.api.readHistory();
  check(hist.length === 2 && hist[0].draft.page === 2, "内容变化追加新快照，最新的排最前");
  check(!!c.storage["classbeat.lab.draft.history.v1"], "历史写到独立键，不覆盖主草稿");

  const old = hist[1];
  c.state.page = 5;
  c.state.opinions = [];
  c.api.applyDraft(old.draft);
  check(c.state.page === 1 && c.state.opinions.length === 1 && c.state.opinions[0].text === "意见一",
    "恢复旧快照还原页码与意见");

  for (let i = 0; i < 15; i++) {
    c.state.page = (i % 6) + 1;
    c.api.saveLabDraft(true);
  }
  check(c.api.readHistory().length === 10, "历史最多保留 10 份");
}

/* 7. 静态闸门：六个环节都有按钮，init 会恢复 */
{
  const html = fs.readFileSync(path.join(ROOT, "app/class-rules/index.html"), "utf8");
  const btnCount = (html.match(/class="btn tiny save-page"/g) || []).length;
  check(btnCount === 6, "第 1-6 页各有保存按钮", "实际 " + btnCount + " 个");
  check(/id="lab-save-chip"/.test(html), "顶栏有保存状态提示");
  const initStart = src.indexOf("function init()");
  const initBody = src.slice(initStart, src.indexOf("\n  /* 从大屏跳过来", initStart));
  check(/restoreLabDraft\(\)/.test(initBody), "启动时自动恢复草稿");
  check(/pages\[state\.page\]\.classList\.add\("active"\)/.test(initBody), "恢复到离开的那一页而非封面");

  const bindStart = src.indexOf("function bind()");
  const bindBody = src.slice(bindStart, src.indexOf("\n  /* ---------- 启动", bindStart));
  check(/addEventListener\("pagehide", flushDraftOnLeave\)/.test(bindBody),
    "pagehide 离开前同步保存（误触退出 / 关窗兜底）");
  check(/addEventListener\("beforeunload", flushDraftOnLeave\)/.test(bindBody),
    "beforeunload 离开前同步保存");
  check(/function flushDraftOnLeave\(\)\s*\{\s*saveLabDraft\(true\);?\s*\}/.test(bindBody),
    "离开保存走同步写，不等防抖定时器");
  check(/id="btn-history"/.test(html) && /id="history-modal"/.test(html) && /id="history-list"/.test(html),
    "顶栏历史按钮与弹窗齐全");
  check(/HISTORY_MAX = 10/.test(src) && /appendHistory\(d\)/.test(src),
    "历史上限 10 份且保存时自动留快照");
}

console.log("\n通过 " + pass + " / 失败 " + fail);
process.exit(fail ? 1 : 0);
