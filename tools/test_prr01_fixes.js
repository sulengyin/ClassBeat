/* PRR-01 第二轮整改的回归守卫（静态源码断言 + 纯逻辑测试）。
   node tools/test_prr01_fixes.js

   说明：这些断言防止已修的 P0 被改回去，属于白盒回归守卫；
   运行时/真机行为仍以 tools/test_restore.js、Actions 构建和现场验收为准。 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
let pass = 0, fail = 0;
function check(ok, title, detail) {
  console.log((ok ? "PASS  " : "FAIL  ") + title + (detail ? "  · " + detail : ""));
  ok ? pass++ : fail++;
}
function read(f) { return fs.readFileSync(path.join(ROOT, f), "utf8"); }
function has(f, re, title) { check(re.test(read(f)), title); }

/* ---------- SEC-01/02：监听范围与 CORS ---------- */
check(!/CORS_ORIGIN:\s*&str\s*=\s*"\*"/.test(read("desktop/server-rs/src/resp.rs")),
  "CORS 不再向所有来源开放");
check(!/ACCESS_CONTROL_ALLOW_ORIGIN/.test(read("desktop/server-rs/src/resp.rs")),
  "响应不再发送 Access-Control-Allow-Origin 头");

/* ---------- SEC-03：令牌认证 ---------- */
has("desktop/server-rs/src/state.rs", /load_or_create_token/, "服务端生成并持久化访问令牌");
has("desktop/server-rs/src/state.rs", /token_file:\s*pick\("access-token\.txt"\)/, "令牌落在数据目录");
has("desktop/server-rs/src/routes.rs", /x-classbeat-token/, "服务端读取令牌请求头");
has("desktop/server-rs/src/routes.rs", /\/api\/access-token/, "同源令牌接口存在");
has("desktop/server-rs/src/routes.rs", /deny_if_no_token/, "写/敏感读接口统一令牌校验");
has("desktop/server-rs/src/routes.rs", /Sec-Fetch-Site|sec_fetch_site/, "令牌接口校验 Sec-Fetch-Site");

/* 前端所有会触发写/敏感读的调用点都要带令牌 */
["app/remote.js", "app/store.js", "app/backup.js", "app/screen.js",
 "app/update.js", "app/class-rules/app.js", "server/phone.html"].forEach(function (f) {
  check(/X-ClassBeat-Token/.test(read(f)), f + " 的请求携带令牌");
});
has("app/remote.js", /api\/access-token/, "大屏从同源接口取令牌");
has("app/phoneui.js", /\?t=\s*"\s*\+\s*encodeURIComponent\(tok\)/, "二维码 URL 带访问令牌");

/* ---------- SEC-04：名册不暴露 ---------- */
const liveGet = read("desktop/server-rs/src/routes.rs").split("if path == \"/api/config/live\"")[1] || "";
check(/!loopback/.test(liveGet), "config/live GET 仅限本机");
const livePost = read("desktop/server-rs/src/routes.rs").split("if route == \"/api/config/live\"")[1] || "";
check(/!loopback/.test(livePost), "config/live POST 仅限本机");

/* ---------- BIZ-01：校时静默错误 ---------- */
has("app/clock.js", /syncState/, "校时记录采纳/拒绝状态");
has("app/clock.js", /rejected-skew/, "偏差过大被记为拒绝");
has("app/clock.js", /status:\s*function/, "校时状态对外可读");
has("app/screen.js", /clock-warn/, "大屏显示校时异常红条");

/* 纯逻辑：校时拒绝状态机（与 clock.js 同口径） */
function syncState(n, now, MAX) {
  if (!isFinite(n) || n <= 0) return "rejected-invalid";
  if (n < 1e12) n *= 1000;
  return Math.abs(n - now) > MAX ? "rejected-skew" : "ok";
}
const MAX = 12 * 60 * 60 * 1000;
check(syncState(0, 1e12, MAX) === "rejected-invalid", "无效时间被拒绝");
check(syncState(1e12 + MAX + 1, 1e12, MAX) === "rejected-skew", "超过 12 小时偏差被拒绝");
check(syncState(1e12 + 60000, 1e12, MAX) === "ok", "正常偏差被采纳");

/* ---------- DESK-01：服务重启状态机 ---------- */
has("desktop/src-tauri/src/server.rs", /starting:\s*AtomicBool/, "并发 boot 有启动锁");
has("desktop/src-tauri/src/server.rs", /compare_exchange\(\s*false,\s*true/, "启动锁用原子比较交换");
has("desktop/src-tauri/src/server.rs", /stopping\.store\(false/, "新一轮启动复位 stopping");
has("desktop/src-tauri/src/server.rs", /update-health\.json/, "更新后健康检查留痕");

/* ---------- REL-01/02：发布守卫与回滚 ---------- */
has(".github/workflows/release.yml", /生产 tag 分支守卫/, "v* tag 有分支守卫");
has(".github/workflows/release.yml", /merge-base --is-ancestor/, "守卫比对提交与 main/stable 祖先");
has(".github/workflows/release.yml", /比赛版请用 c-v\* 前缀/, "比赛版有独立通道说明");
check(fs.existsSync(path.join(ROOT, "tools/rollback.ps1")), "回滚脚本存在");
check(fs.existsSync(path.join(ROOT, "docs/production-readiness/ROLLBACK.md")), "回滚操作卡存在");

/* ---------- DATA-01：备份范围 ---------- */
has("app/store.js", /labDraft:\s*read\("classbeat\.lab\.draft\.v1"/, "草稿进备份");
has("app/store.js", /labHistory:\s*read\("classbeat\.lab\.draft\.history\.v1"/, "历史进备份");
check(!/AI 密钥.*导出|导出.*AI 密钥/.test(read("app/store.js")) ||
      /故意不进备份/.test(read("app/store.js")), "AI 密钥不进备份有明确说明");

console.log(`\nRESULT: pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);
