/* 规则页全屏恢复的运行时测试（真跑代码，不是静态审计）。
   node tools/test_rules_fullscreen.js

   复发根因③：旧实现先查 screen_fullscreen_state，只有返回 false 才恢复；
   导航刚落地时窗口可能仍报告全屏（或 Rust unwrap_or(true) 在拿不到窗口时
   回 true），于是跳过恢复，紧接着导航把窗口打回小窗，再没人管。
   本测试在可控 IPC 桩里执行真实的 restoreFullFromRules，覆盖：
   1. 查询先返回 true（竞态）→ 仍必须无条件调 set_fullscreen(true)
   2. set_fullscreen 首次失败 → 重试
   3. 回读发现没回去 → 重试
   4. flag=0 / 无 IPC → 不动窗口
   5. flag 用完即删、恢复延迟到页面稳定后
   6. Rust 查询失败默认回 false，不误导前端 */
const fs = require("fs");
const path = require("path");
const ROOT = path.resolve(__dirname, "..");

let pass = 0, fail = 0;
function check(ok, title, detail) {
  console.log((ok ? "PASS  " : "FAIL  ") + title + (detail ? "  · " + detail : ""));
  ok ? pass++ : fail++;
}

const src = fs.readFileSync(path.join(ROOT, "app/class-rules/app.js"), "utf8");
const start = src.indexOf("function restoreFullFromRules()");
const end = src.indexOf("\n  root.ClassRulesLab", start);
if (start < 0 || end < 0) {
  console.error("FAIL  无法从 app.js 抽出 restoreFullFromRules");
  process.exit(1);
}
const block = src.slice(start, end);

function makeCtx(opts) {
  opts = opts || {};
  const calls = [];
  const store = {};
  if (opts.flag != null) store["classbeat.fullBeforeRules"] = opts.flag;
  let timers = [], timerId = 0;
  const root = {
    __TAURI_INTERNALS__: opts.noInternals ? undefined : {
      invoke: (cmd, args) => {
        calls.push({ cmd: cmd, args: args });
        return opts.invoke
          ? opts.invoke(cmd, args, calls.length)
          : Promise.resolve(true);
      }
    },
    sessionStorage: {
      getItem: (k) => Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null,
      removeItem: (k) => { delete store[k]; }
    },
    setTimeout: (fn, ms) => { const id = ++timerId; timers.push({ id, fn, ms }); return id; },
    clearTimeout: (id) => { timers = timers.filter(t => t.id !== id); }
  };
  const factory = new Function("root", block + "\nreturn restoreFullFromRules;");
  return {
    calls, store, api: factory(root),
    fireTimeouts: () => { const list = timers; timers = []; list.forEach(t => t.fn()); }
  };
}
function flush() { return new Promise(r => setImmediate(r)); }
async function settle(c) {
  for (let i = 0; i < 8; i++) { c.fireTimeouts(); await flush(); }
}

(async () => {
  /* 1. 竞态：查询先报告"已经全屏"，仍必须无条件设回全屏 */
  let c = makeCtx({ flag: "1", invoke: (cmd) => {
    if (cmd === "screen_fullscreen_state") return Promise.resolve(true);
    return Promise.resolve(true);
  }});
  c.api();
  check(c.calls.length === 0, "恢复延迟到页面稳定后，不在 init 同步阶段抢跑");
  await settle(c);
  check(c.calls.some(x => x.cmd === "screen_set_fullscreen" && x.args && x.args.on === true),
    "查询返回 true 时仍无条件调用 set_fullscreen({on:true})（根治竞态）");

  /* 2. 首次 set_fullscreen 失败 → 重试 */
  c = makeCtx({ flag: "1", invoke: (cmd, args, n) => {
    if (cmd === "screen_set_fullscreen") {
      return n === 1 ? Promise.reject(new Error("暂时不可用")) : Promise.resolve(true);
    }
    return Promise.resolve(true);
  }});
  c.api(); await settle(c);
  check(c.calls.filter(x => x.cmd === "screen_set_fullscreen").length >= 2,
    "set_fullscreen 首次失败会重试");

  /* 3. 回读发现没真正恢复 → 重试 */
  c = makeCtx({ flag: "1", invoke: (cmd) => {
    if (cmd === "screen_set_fullscreen") return Promise.resolve(true);
    if (cmd === "screen_fullscreen_state") return Promise.resolve(false);
    return Promise.resolve(true);
  }});
  c.api(); await settle(c);
  check(c.calls.filter(x => x.cmd === "screen_set_fullscreen").length >= 2,
    "回读未恢复会再试一次，不把失败当成功");

  /* 4. flag=0 不动窗口 */
  c = makeCtx({ flag: "0" });
  c.api(); await settle(c);
  check(c.calls.length === 0, "flag=0（原本非全屏）不调用任何 IPC");

  /* 5. 无 Tauri IPC 的单文件版不崩溃 */
  c = makeCtx({ flag: "1", noInternals: true });
  c.api(); await settle(c);
  check(c.calls.length === 0, "无 __TAURI_INTERNALS__ 时静默跳过，不崩溃");

  /* 6. flag 用完即删，返回大屏再进入不会重复恢复 */
  c = makeCtx({ flag: "1" });
  c.api(); await settle(c);
  check(!Object.prototype.hasOwnProperty.call(c.store, "classbeat.fullBeforeRules"),
    "flag 读完即删，不残留");

  /* 7. Rust 端误导性默认值已消除 */
  const rust = fs.readFileSync(path.join(ROOT, "desktop/src-tauri/src/commands.rs"), "utf8");
  const fnStart = rust.indexOf("pub fn screen_fullscreen_state");
  const fnEnd = rust.indexOf("pub fn screen_set_fullscreen", fnStart);
  const fnBody = fnStart >= 0 && fnEnd > fnStart ? rust.slice(fnStart, fnEnd) : "";
  check(/unwrap_or\(false\)/.test(fnBody),
    "Rust 查询失败回 false，不误导前端跳过恢复");
  check(!/unwrap_or\(true\)/.test(fnBody),
    "Rust 查询失败不再回 true");

  console.log(`\n通过 ${pass} / 失败 ${fail}`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
