/* 自启动路径校正 + 桌面旧图标清理 回归守卫。
   node tools/test_autostart_repair.js

   根因（2026-12-09）：
   1. ensure_enabled() 只查 Run 值"在不在"（is_enabled()）、不查"对不对"，
      程序从 U 盘/旧路径挪到新位置后 Run 值仍指向旧路径 → 下次开机起不来，
      且因为程序没启动，连自愈都没有机会（死角）。
   2. 安装器不清理 0.3.x 留在桌面的「班级节律屏.lnk」（指向已删除的
      大屏全屏.bat），卸载器也不删 → "多个带小箭头图标 + 双击没反应"。
*/
const fs = require("fs");
const path = require("path");
const ROOT = path.resolve(__dirname, "..");
let pass = 0, fail = 0;
function check(ok, title, detail) {
  console.log((ok ? "PASS  " : "FAIL  ") + title + (detail ? "  · " + detail : ""));
  ok ? pass++ : fail++;
}
function read(f) { return fs.readFileSync(path.join(ROOT, f), "utf8"); }

const auto = read("desktop/src-tauri/src/autostart.rs");
const lib = read("desktop/src-tauri/src/lib.rs");
const nsh = read("desktop/src-tauri/installer/hooks.nsh");

/* --- 1. get() 能读回 Run 值内容 --- */
check(/pub fn get\(\)/.test(auto), "autostart.rs 有 get() 读取 Run 当前值");
check(/RegQueryValueExW\(/.test(auto) && /buf\.as_mut_ptr\(\)/.test(auto),
  "get() 真正读到值内容（不是只查存在）");

/* --- 2. ensure_enabled 比较目标值与当前值 --- */
const ensureAt = auto.indexOf("pub fn ensure_enabled()");
const ensure = auto.slice(ensureAt, auto.indexOf("#[cfg(test)]", ensureAt));
check(!/is_enabled\(\)/.test(ensure),
  "ensure_enabled() 不再用 is_enabled() 短路（旧值存在就不修的死角）");
check(/imp::get\(\)/.test(ensure) && /want\.as_str\(\)/.test(ensure),
  "ensure_enabled() 用当前 exe 路径与 Run 值精确比对");
check(/imp::set\(&want\)/.test(ensure), "路径不一致时重写 Run 值");

/* --- 3. lib.rs 每次启动都校正（含自启那次） --- */
check(!/if\s*!\s*autostart_launch\s*\{[\s\S]{0,160}?autostart::ensure_enabled\(\)/.test(lib),
  "ensure_enabled 调用不被 !autostart_launch 包裹");
check(/autostart::ensure_enabled\(\);/.test(lib), "lib.rs 每次启动调用 ensure_enabled");

/* --- 4. 安装器无条件清理桌面旧图标 --- */
const postAt = nsh.indexOf("!macro NSIS_HOOK_POSTINSTALL");
const post = nsh.slice(postAt, nsh.indexOf("!macroend", postAt));
check(/\$DESKTOP\\\*节律\*\.lnk/.test(post), "安装器扫描桌面 *节律*.lnk 旧图标");
check(/\$DESKTOP\\\*ClassBeat\*\.lnk/.test(post), "安装器扫描桌面 *ClassBeat*.lnk 旧图标");
check(post.indexOf("*节律*") < post.indexOf("CreateShortCut"),
  "旧图标清理在重建 ClassBeat.lnk 之前（不会让桌面空着）");

/* --- 5. 卸载器补删桌面旧图标 --- */
const pre = nsh.slice(nsh.indexOf("!macro NSIS_HOOK_PREUNINSTALL"));
check(/\$DESKTOP\\班级节律屏\.lnk/.test(pre), "卸载器删除桌面 班级节律屏.lnk");

/* --- 6. 逻辑模型：旧路径必须被改写，正确路径不动 --- */
function decide(runValue, exePath) {
  const want = '"' + exePath + '" --autostart';
  return runValue === want ? { write: false } : { write: true, value: want };
}
const r1 = decide('"E:\\旧U盘\\classbeat.exe" --autostart', "C:\\新路径\\classbeat.exe");
check(r1.write && r1.value.indexOf('"C:\\新路径\\classbeat.exe" --autostart') === 0,
  "逻辑模型：Run 值指向旧路径 → 重写为新路径");
const r2 = decide('"C:\\新路径\\classbeat.exe" --autostart', "C:\\新路径\\classbeat.exe");
check(!r2.write, "逻辑模型：Run 值已正确 → 不写注册表（幂等）");
const r3 = decide(null, "C:\\新路径\\classbeat.exe");
check(r3.write, "逻辑模型：Run 值缺失 → 补写");

console.log("\n== autostart-repair: " + pass + " pass, " + fail + " fail ==");
process.exit(fail ? 1 : 0);
