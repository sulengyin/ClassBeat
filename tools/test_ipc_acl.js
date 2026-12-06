/* Tauri IPC 授权闸门（2026-12-06 全屏文字 bug 的根因防复发）。
   node tools/test_ipc_acl.js

   根因：Tauri 2 默认拒绝一切 IPC。自定义命令虽然进了 generate_handler!，
   还必须在 capability 的 permissions 里逐条写 allow-kebab-case，否则
   invoke() 直接 reject。旧代码 catch 里是空的，于是按钮文字永远停在
   静态 HTML 的「全屏」，规则页也恢复不了全屏——三版都没修到点上。

   这里用静态审计把「注册了命令却没授权」变成每次 push 都会红的闸门。 */
const fs = require("fs");
const path = require("path");
const ROOT = path.resolve(__dirname, "..");

let pass = 0, fail = 0;
function check(ok, title, detail) {
  console.log((ok ? "PASS  " : "FAIL  ") + title + (detail ? "  · " + detail : ""));
  ok ? pass++ : fail++;
}
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), "utf8"); }
function kebab(s) { return s.replace(/_/g, "-").toLowerCase(); }

/* ---------- 1. 收集 generate_handler! 里注册的自定义命令 ---------- */
const lib = read("desktop/src-tauri/src/lib.rs");
const handlerMatch = lib.match(/generate_handler!\s*\[([\s\S]*?)\]/);
check(!!handlerMatch, "找到 generate_handler! 命令清单");
const registered = handlerMatch
  ? handlerMatch[1].split(",").map(s => s.trim().split("::").pop()).filter(Boolean)
  : [];
check(registered.length > 0, "至少注册一个自定义命令", registered.join(", "));

/* ---------- 2. 收集 capability 授权 ---------- */
const capDir = path.join(ROOT, "desktop/src-tauri/capabilities");
const capFiles = fs.readdirSync(capDir).filter(f => /\.json$/.test(f));
let caps = [];
for (const f of capFiles) {
  try { caps.push({ file: f, json: JSON.parse(fs.readFileSync(path.join(capDir, f), "utf8")) }); }
  catch (e) { check(false, `capability ${f} 是合法 JSON`, e.message); }
}
const permissions = new Set();
for (const c of caps) for (const p of (c.json.permissions || [])) {
  if (typeof p === "string") permissions.add(p);
  else if (p && p.identifier) permissions.add(p.identifier);
}
check(permissions.size > 0, "capability 里声明了权限", `${permissions.size} 项`);

/* ---------- 3. 每条注册命令都必须有 allow-* 权限 ---------- */
for (const cmd of registered) {
  const perm = "allow-" + kebab(cmd);
  check(permissions.has(perm), `${cmd} 已授权 ${perm}`);
}

/* ---------- 4. 前端真正 invoke 的命令也必须授权 ---------- */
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
  const perm = "allow-" + kebab(cmd);
  check(permissions.has(perm), `前端 invoke("${cmd}") 有对应授权 ${perm}`);
  check(registered.includes(cmd), `前端 invoke("${cmd}") 确实已注册`);
}

/* ---------- 5. 本地 HTTP 大屏必须被 capability 的 remote 覆盖 ----------
   大屏窗口走 WebviewUrl::External(http://127.0.0.1:port/screen)，
   对 Tauri 属于远程来源；default.json 的 local:true 只覆盖 tauri:// 应用页。
   没有 remote.urls 时，连 core:default 都不会挂到这个窗口。 */
const allRemote = caps.some(c =>
  (c.json.windows || []).includes("screen") &&
  (c.json.remote && c.json.remote.urls || []).some(u => /127\.0\.0\.1/.test(u))
);
check(allRemote, "capability 的 remote.urls 覆盖 http://127.0.0.1（大屏窗口来源）");

const hasScreen = caps.some(c => (c.json.windows || []).includes("screen"));
check(hasScreen, "capability 的 windows 包含 screen");

/* ---------- 6. IPC 失败不能静默：catch 里必须回写状态 ---------- */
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
