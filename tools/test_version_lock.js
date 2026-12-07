/* 版本号误改守卫（2026-12-07 v0.5.41 打包失败复盘）。
   node tools/test_version_lock.js

   根因：发版时把 0.5.40 → 0.5.41 用 replace_all 全量替换，
   连 Cargo.lock 里第三方依赖 winnow 0.5.40 的 package 定义也改成了 0.5.41，
   而依赖引用行仍是 "winnow 0.5.40"，lock 自相矛盾 → cargo build 失败 → 打包挂。

   守卫：
   1. 三个 Cargo.lock 里，项目发布版本只能出现在 classbeat* 自身的 package 块。
   2. 第三方 package 的 version 若与某条依赖引用 "name X.Y.Z" 不一致 → 失败。
   3. 所有生产版本文件（version.js / Cargo.toml / package.json / tauri.conf）版本一致。 */
const fs = require("fs");
const path = require("path");
const ROOT = path.resolve(__dirname, "..");
let pass = 0, fail = 0;
function check(ok, title, detail) {
  console.log((ok ? "PASS  " : "FAIL  ") + title + (detail ? "  · " + detail : ""));
  ok ? pass++ : fail++;
}
function read(f) { return fs.readFileSync(path.join(ROOT, f), "utf8"); }

const appVersion = (read("app/version.js").match(/VERSION\s*=\s*"([^"]+)"/) || [])[1];
check(!!appVersion, "能读到界面版本 app/version.js", appVersion);

/* 三个 Cargo.lock：按 [[package]] 切片，检查版本归属 */
["desktop/src-tauri/Cargo.lock", "desktop/server-rs/Cargo.lock", "desktop/tools-rs/Cargo.lock"].forEach(function (f) {
  const src = read(f);
  const blocks = src.split("[[package]]").slice(1);
  blocks.forEach(function (b) {
    const name = (b.match(/name\s*=\s*"([^"]+)"/) || [])[1];
    const ver = (b.match(/version\s*=\s*"([^"]+)"/) || [])[1];
    if (!name || !ver) return;
    if (ver === appVersion) {
      check(/^classbeat/.test(name), f + "：版本 " + appVersion + " 只属于 classbeat* 自身（" + name + "）");
    }
  });
  /* 依赖引用 "name X.Y.Z" 必须能在 package 定义里找到同版本 */
  const pkgVersions = {};
  blocks.forEach(function (b) {
    const name = (b.match(/name\s*=\s*"([^"]+)"/) || [])[1];
    const ver = (b.match(/version\s*=\s*"([^"]+)"/) || [])[1];
    if (name && ver) (pkgVersions[name] = pkgVersions[name] || {})[ver] = true;
  });
  const refRe = /"([a-zA-Z0-9_-]+)\s+(\d+\.\d+\.\d+[^"]*)"/g;
  let m, bad = [];
  while ((m = refRe.exec(src))) {
    const n = m[1], v = m[2];
    if (pkgVersions[n] && !pkgVersions[n][v]) bad.push(n + " " + v);
  }
  check(bad.length === 0, f + "：依赖引用版本与 package 定义一致", bad.join(", "));
});

/* 生产版本文件一致 */
["desktop/package.json", "desktop/package-lock.json", "desktop/src-tauri/Cargo.toml",
 "desktop/server-rs/Cargo.toml", "desktop/tools-rs/Cargo.toml", "desktop/src-tauri/tauri.conf.json"
].forEach(function (f) {
  check(read(f).indexOf(appVersion) >= 0, f + " 含当前版本 " + appVersion);
});

console.log("\n== version-lock: " + pass + " pass, " + fail + " fail ==");
process.exit(fail ? 1 : 0);
