/* Tauri IPC 可达性闸门（2026-12-06 全屏文字 bug 的根因防复发）。
   node tools/test_ipc_acl.js

   真根因：大屏窗口走 WebviewUrl::External(http://127.0.0.1:{port}/screen)，
   对 Tauri 属于 Remote origin；capability 只配了 local（默认 true），
   于是一个权限都挂不到这个窗口，invoke 全部被拒。前端空 catch 吞掉错误，
   按钮文字永远停在静态「全屏」，规则页恢复也失效。

   注意：本项目的 build.rs 没有 AppManifest::commands(...)，按 Tauri 源码
   （tauri-macros/command/handler.rs）"All application commands are allowed
   if we don't have an application ACL"——自定义命令天然放行。给 capability
   写 allow-xxx 反而会引用不存在的权限，直接让 tauri build 失败。
   本闸门同时锁住这两点，防止「修 bug 修到构建炸掉」。 */
const fs = require("fs");
const path = require("path");
const ROOT = path.resolve(__dirname, "..");

let pass = 0, fail = 0;
function check(ok, title, detail) {
  console.log((ok ? "PASS  " : "FAIL  ") + title + (detail ? "  · " + detail : ""));
  ok ? pass++ : fail++;
}
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), "utf8"); }

/* ---------- 1. 注册的自定义命令 ---------- */
const lib = read("desktop/src-tauri/src/lib.rs");
const handlerMatch = lib.match(/generate_handler!\s*\[([\s\S]*?)\]/);
check(!!handlerMatch, "找到 generate_handler! 命令清单");
const registered = handlerMatch
  ? handlerMatch[1].split(",").map(s => s.trim().split("::").pop()).filter(Boolean)
  : [];
check(registered.length > 0, "至少注册一个自定义命令", registered.join(", "));

/* ---------- 2. capability 基础 ---------- */
const capDir = path.join(ROOT, "desktop/src-tauri/capabilities");
const capFiles = fs.readdirSync(capDir).filter(f => /\.json$/.test(f));
const caps = [];
for (const f of capFiles) {
  try { caps.push({ file: f, json: JSON.parse(fs.readFileSync(path.join(capDir, f), "utf8")) }); }
  catch (e) { check(false, `capability ${f} 是合法 JSON`, e.message); }
}
const screenCaps = caps.filter(c => (c.json.windows || []).includes("screen"));
check(screenCaps.length > 0, "存在覆盖 screen 窗口的 capability");
check(screenCaps.some(c => (c.json.permissions || []).includes("core:default")),
  "screen 的 capability 含 core:default");

/* ---------- 3. 关键：本地 HTTP 来源必须在 remote 里 ---------- */
const localPatterns = screenCaps.flatMap(c =>
  (c.json.remote && c.json.remote.urls || []).filter(u => /127\.0\.0\.1|localhost/.test(u))
);
check(localPatterns.some(u => /127\.0\.0\.1/.test(u)),
  "screen 的 remote.urls 覆盖 http://127.0.0.1（大屏真实来源）", localPatterns.join(", "));
check(localPatterns.some(u => /localhost/.test(u)),
  "screen 的 remote.urls 覆盖 http://localhost", localPatterns.join(", "));

/* ---------- 4. 不能引用不存在的 allow-* 权限 ---------- */
const buildRs = read("desktop/src-tauri/build.rs");
const hasAppManifest = /AppManifest::new\(\)\.commands/.test(buildRs);
const referencedAllow = caps.flatMap(c => (c.json.permissions || []))
  .filter(p => typeof p === "string" && /^allow-/.test(p));
if (hasAppManifest) {
  check(referencedAllow.length > 0, "有 AppManifest.commands 时必须显式授权 allow-*");
} else {
  check(referencedAllow.length === 0,
    "无 AppManifest.commands 时不得写 allow-*（否则 tauri build 因权限不存在而失败）",
    referencedAllow.join(", "));
}

/* ---------- 5. 前端 invoke 的命令必须已注册 ---------- */
const jsFiles = ["app/screen.js", "app/class-rules/app.js", "app/update.js", "app/edit.js", "app/setup.js"];
const invoked = new Set();
for (const rel of jsFiles) {
  const p = path.join(ROOT, rel);
  if (!fs.existsSync(p)) continue;
  const src = fs.readFileSync(p, "utf8");
  const re = /invoke\(\s*["']([a-z0-9_]+)["']/g;
  let m;
  while ((m = re.exec(src))) invoked.add(m[1]);
}
for (const cmd of invoked) {
  check(registered.includes(cmd), `前端 invoke("${cmd}") 确实已注册`);
}

/* ---------- 6. IPC 失败不能静默 ---------- */
const screen = read("app/screen.js");
const qStart = screen.indexOf("function queryFull()");
const qEnd = screen.indexOf("/* 没有 IPC 时", qStart);
const qBody = qStart >= 0 && qEnd > qStart ? screen.slice(qStart, qEnd) : "";
check(/function fallbackFull\(\)/.test(screen), "存在 IPC 失败兜底 fallbackFull()");
check(/catch\(function \(\) \{[\s\S]*paintFull\(\)/.test(qBody),
  "queryFull 的 catch 里回写按钮文字（不是空 catch）");
check(/root\.setTimeout/.test(qBody), "queryFull 有 IPC 超时兜底");
check(!/\.catch\(function \(\) \{ \}\)/.test(qBody), "queryFull 内没有空 catch");

console.log(`\n通过 ${pass} / 失败 ${fail}`);
process.exit(fail ? 1 : 0);
