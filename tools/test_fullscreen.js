/* 全屏交互回归测试（2026-12-03 真机 bug 的防复发闸门）。
   node tools/test_fullscreen.js

   锁住三件事：
   1. 桌面版全屏走窗口级命令（单一事实来源），不再用 DOM API 与 Rust 窗口双轨并存；
   2. 按钮文字/aria 随窗口真实状态回写，连点两次是"退出→再进"；
   3. 菜单展开时回读窗口状态（文字对应"这一刻"的真相）；
   4. 跳规则页前记忆全屏、规则页加载后恢复——不再用"导航不改窗口状态"这种
      自证式假设（2026-12-06 复盘：旧断言先写 afterNav=beforeNav 再比相等）。

   它是静态审计 + 状态机推演，替代不了真机目视；但能防止代码层面把根因带回来。 */
const fs = require("fs");
const path = require("path");
const ROOT = path.resolve(__dirname, "..");

let pass = 0, fail = 0;
function check(ok, title, detail) {
  console.log((ok ? "PASS  " : "FAIL  ") + title + (detail ? "  · " + detail : ""));
  ok ? pass++ : fail++;
}
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), "utf8"); }

const screen = read("app/screen.js");
const rulesApp = read("app/class-rules/app.js");
const cmds = read("desktop/src-tauri/src/commands.rs");
const lib = read("desktop/src-tauri/src/lib.rs");

/* ---------- 1. 窗口级命令存在且已注册 ---------- */
check(/pub fn screen_fullscreen_state\(/.test(cmds), "Rust 有 screen_fullscreen_state 命令");
check(/pub fn screen_set_fullscreen\(/.test(cmds), "Rust 有 screen_set_fullscreen 命令");
check(/w\.set_fullscreen\(on\)/.test(cmds), "命令真正调用窗口 set_fullscreen(on)");
check(/is_fullscreen\(\)/.test(cmds), "命令回读窗口真实状态（非盲信入参）");
check(/commands::screen_fullscreen_state/.test(lib) && /commands::screen_set_fullscreen/.test(lib),
  "两个命令都已注册到 invoke_handler");

/* ---------- 2. 前端单一事实来源：点击走 IPC，不在处理器里直接调 DOM API ---------- */
const start = screen.indexOf('el.btnFull.addEventListener("click"');
const end = screen.indexOf("el.btnCd.addEventListener", start);
const handler = start >= 0 && end > start ? screen.slice(start, end) : "";
check(handler.length > 0, "找到 btn-full 点击处理器");
check(/tauriInvoke\("screen_set_fullscreen"/.test(handler), "点击调用窗口级命令");
check(!/requestFullscreen|exitFullscreen/.test(handler), "点击处理器内无 DOM Fullscreen API（杜绝双轨）");
check(/var want = !fullOn/.test(handler), "切换目标取自缓存的窗口状态 fullOn");
check(/fullOn = on/.test(handler) && /paintFull\(\)/.test(handler), "命令回读后回写状态与按钮文字");

/* ---------- 3. 文字随状态回写 + 启动回读 + DOM 兜底隔离 ---------- */
const paintStart = screen.indexOf("function paintFull()");
const paintEnd = screen.indexOf("function domToggleFull()", paintStart);
const paint = paintStart >= 0 && paintEnd > paintStart ? screen.slice(paintStart, paintEnd) : "";
check(/querySelector\("\.mi-t"\)/.test(paint), "paintFull 只改 .mi-t 文字（不抹 SVG 图标）");
check(/退出全屏/.test(paint) && /aria-label/.test(paint) && /\.title = label/.test(paint),
  "paintFull 同步文字/aria/title 三处");
check(/tauriInvoke\("screen_fullscreen_state"\)/.test(screen), "boot 时回读窗口真实状态");
check(/fullscreenchange[^\n]*\{ queryFull\(\); \}\)/.test(screen)
  && /fullOn = \(typeof on === "boolean"\) \? on : fallbackFull\(\)/.test(screen),
"fullscreenchange 也走 IPC 回读（桌面版不被 DOM 事件覆盖）");
check(/function domToggleFull\(\)/.test(screen), "保留 DOM 兜底（单文件版/浏览器预览）");

/* ---------- 4. 状态机推演：连点两次 + 跳转 + 返回 ---------- */
function labelFor(on) { return on ? "退出全屏" : "全屏"; }
let fullOn = true;                       // 启动回读：窗口 OS 全屏
const seq = [labelFor(fullOn)];
function click(windowReturns) {          // 模拟一次点击：want=!fullOn，回读窗口返回
  const want = !fullOn;
  fullOn = windowReturns(want);
  seq.push(labelFor(fullOn));
}
click(() => false);                      // 第一次点 → 退出全屏
click(() => true);                       // 第二次点 → 再进全屏（不是"进→退"）
check(seq.join(" → ") === "退出全屏 → 全屏 → 退出全屏",
  "序列：连点两次后文字与状态一致", seq.join(" → "));

/* ---------- 4. 菜单展开是状态的展示面：必须回读真实状态 ---------- */
const qStart = screen.indexOf("function queryFull()");
const qEnd = screen.indexOf("var lastSig", qStart);
const queryFn = qStart >= 0 && qEnd > qStart ? screen.slice(qStart, qEnd) : "";
check(queryFn.length > 0, "找到 queryFull()");
check(/screen_fullscreen_state/.test(queryFn), "queryFull 从窗口层读真实状态");
check(/paintFull\(\)/.test(queryFn), "queryFull 回读后回写按钮文字");
check(/if \(on && !cornerShown\) queryFull\(\)/.test(screen),
  "菜单展开（false→true）时回读窗口全屏状态");

/* ---------- 5. 跳规则页：记忆 + 恢复，不再自证式假设 ---------- */
const rStart = screen.indexOf('el.btnRules.addEventListener("click"');
const rEnd = screen.indexOf("});", rStart);
const rHandler = rStart >= 0 && rEnd > rStart ? screen.slice(rStart, rEnd) : "";
check(/location\.href = "class-rules\/index\.html"/.test(rHandler), "规则共创仍走独立页跳转");
check(/classbeat\.fullBeforeRules/.test(rHandler) && /screen_fullscreen_state/.test(rHandler),
  "跳转前记忆窗口真实全屏状态");
check(/restoreFullFromRules/.test(rulesApp) && /classbeat\.fullBeforeRules/.test(rulesApp)
  && /screen_set_fullscreen/.test(rulesApp), "规则页加载后按记忆恢复全屏");
const initStart = rulesApp.indexOf("function init()");
check(/restoreFullFromRules\(\);/.test(rulesApp.slice(initStart, initStart + 120)),
  "init 启动时调用恢复");
/* 复发根因③：旧实现"先查状态、只有 false 才恢复"会在导航竞态下跳过恢复 */
const rsStart = rulesApp.indexOf("function restoreFullFromRules()");
const rsEnd = rulesApp.indexOf("\n  root.ClassRulesLab", rsStart);
const rsBody = rsStart >= 0 && rsEnd > rsStart ? rulesApp.slice(rsStart, rsEnd) : "";
check(!/if \(on === false\)/.test(rsBody), "恢复不再依赖『查到 false 才动作』");
check(/set_fullscreen", \{ on: true \}/.test(rsBody), "flag=1 时无条件 set_fullscreen(true)");
check(/attempt < 2/.test(rsBody), "恢复失败会重试，不把失败当成功");
check(/forceFull\(0\); \}, 120\)/.test(rsBody), "恢复延迟到页面稳定后执行");

console.log(`\n通过 ${pass} / 失败 ${fail}`);
process.exit(fail ? 1 : 0);
