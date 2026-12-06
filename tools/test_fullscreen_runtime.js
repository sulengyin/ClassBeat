/* 全屏按钮文字的运行时测试（不是静态审计）。
   node tools/test_fullscreen_runtime.js

   直接从 app/screen.js 抽出真实的 fullOn / tauriInvoke / paintFull / queryFull
   代码，在可控的 DOM + IPC 桩里执行，覆盖三种真相来源：
   1. IPC 正常返回 true  → 退出全屏
   2. IPC 被 ACL 拒绝    → 兜底按"窗口铺满屏幕"判为全屏 → 退出全屏
   3. IPC 超时不回       → 兜底同样落到确定值 → 退出全屏
   4. IPC 返回 false 且窗口不是全屏 → 全屏
   旧的空 catch 实现会在第 2、3 种情况下把文字停在静态「全屏」，本测试能抓到。 */
const fs = require("fs");
const path = require("path");
const ROOT = path.resolve(__dirname, "..");

let pass = 0, fail = 0;
function check(ok, title, detail) {
  console.log((ok ? "PASS  " : "FAIL  ") + title + (detail ? "  · " + detail : ""));
  ok ? pass++ : fail++;
}

const src = fs.readFileSync(path.join(ROOT, "app/screen.js"), "utf8");
const start = src.indexOf("var fullOn = null;");
const end = src.indexOf('var lastSig = "";', start);
if (start < 0 || end < 0) {
  console.error("FAIL  无法从 screen.js 抽出全屏逻辑代码块");
  process.exit(1);
}
const block = src.slice(start, end);

function makeCtx(opts) {
  const span = { textContent: "全屏" };
  const btn = {
    querySelector: () => span,
    setAttribute: (k, v) => { btn["attr_" + k] = v; },
    title: ""
  };
  let timers = [], timerId = 0;
  const root = {
    __TAURI_INTERNALS__: opts.noInternals ? undefined : { invoke: opts.invoke },
    screen: opts.screen || { width: 1920, height: 1080 },
    outerWidth: opts.outerWidth == null ? 1920 : opts.outerWidth,
    outerHeight: opts.outerHeight == null ? 1080 : opts.outerHeight,
    setTimeout: (fn, ms) => { const id = ++timerId; timers.push({ id, fn }); return id; },
    clearTimeout: (id) => { timers = timers.filter(t => t.id !== id); }
  };
  const document = { fullscreenElement: opts.domFull ? {} : null };
  const factory = new Function("root", "document", "el", block +
    "\nreturn { queryFull: queryFull, paintFull: paintFull, state: function(){ return fullOn; } };");
  const api = factory(root, document, { btnFull: btn });
  return {
    api, span, btn,
    fireTimeouts: () => { const list = timers; timers = []; list.forEach(t => t.fn()); }
  };
}
function flush() { return new Promise(r => setImmediate(r)); }

(async () => {
  /* 1. IPC 正常 */
  let c = makeCtx({ invoke: () => Promise.resolve(true) });
  c.api.queryFull(); await flush();
  check(c.span.textContent === "退出全屏", "IPC 返回 true → 文字为退出全屏", c.span.textContent);
  check(c.btn["attr_aria-label"] === "退出全屏", "aria-label 同步为退出全屏");

  /* 2. IPC 被 ACL 拒绝（本机真实故障） */
  c = makeCtx({ invoke: () => Promise.reject(new Error("command not allowed by ACL")) });
  c.api.queryFull(); await flush();
  check(c.span.textContent === "退出全屏", "IPC 被 ACL 拒绝 → 尺寸兜底仍显示退出全屏", c.span.textContent);

  /* 3. IPC 超时 */
  c = makeCtx({ invoke: () => new Promise(() => {}) });
  c.api.queryFull(); c.fireTimeouts();
  check(c.span.textContent === "退出全屏", "IPC 超时 → 兜底仍显示退出全屏", c.span.textContent);

  /* 4. IPC 明确 false + 小窗（真的退出了全屏） */
  c = makeCtx({ invoke: () => Promise.resolve(false), outerWidth: 1280, outerHeight: 720 });
  c.api.queryFull(); await flush();
  check(c.span.textContent === "全屏", "IPC 返回 false 且窗口未铺满 → 文字为全屏", c.span.textContent);

  /* 5. 根本没有 __TAURI_INTERNALS__（单文件预览） */
  c = makeCtx({ noInternals: true, domFull: true });
  c.api.queryFull();
  check(c.span.textContent === "退出全屏", "无 IPC 且 DOM 全屏 → 退出全屏", c.span.textContent);

  /* 6. 回读后状态与文字一致 */
  c = makeCtx({ invoke: () => Promise.resolve(true) });
  c.api.queryFull(); await flush();
  check(c.api.state() === true && c.span.textContent === "退出全屏", "fullOn 与按钮文字一致");

  console.log(`\n通过 ${pass} / 失败 ${fail}`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
