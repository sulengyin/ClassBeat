/* hasLocalConfig 单元测试（2026-12-16）。
   这个方法决定开机自动恢复是否放行：
     · 空壳 origin（换浏览器/端口后本机没配置）→ false，允许静默恢复
     · 本机改过或导入过（哪怕班名和旧备份不同）→ true，绝不回灌旧数据
   用全新环境加载 store.js，避免污染 test_store.js 的共享状态。
   node tools/test_has_local_config.js */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
let pass = 0, fail = 0;
function check(ok, title, detail) {
  console.log((ok ? "PASS  " : "FAIL  ") + title + (detail ? "  · " + detail : ""));
  ok ? pass++ : fail++;
}

/* 造一个隔离的 window：可控 localStorage（可切换成写不进去），可控 clock。 */
function freshStore(opts) {
  opts = opts || {};
  const store = {};
  const win = {
    localStorage: {
      getItem(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
      setItem(k, v) { store[k] = String(v); },
      removeItem(k) { delete store[k]; },
    },
    location: { protocol: "file:" }, // liveOn=false，避免触发网络轮询
    setTimeout() { return 0; },
    setInterval() { return 0; },
    addEventListener() {},
    Clock: { dayKey: () => "2026-12-16" },
  };
  const code = fs.readFileSync(path.join(ROOT, "app", "store.js"), "utf8");
  /* store.js 末尾用 window 挂载；显式把 window/self 都指向我们的桩 */
  new Function("module", "exports", "require", "self", "window",
    code)(undefined, undefined, undefined, win, win);
  return { S: win.Store, store };
}

/* 1. 全新、空的 localStorage → 空壳 */
{
  const { S } = freshStore();
  check(S.hasLocalConfig() === false, "空壳 origin：没有配置痕迹 → false");
}

/* 2. localStorage 里有 config → 配置过 */
{
  const { S, store } = freshStore();
  store["rhythm.config.v1"] = JSON.stringify({ meta: { klass: "四2班" } });
  check(S.hasLocalConfig() === true, "存储里有配置 → true（班名和备份不同也不回灌）");
}

/* 3. 存储写不进去，配置只在内存里 → 配置过（0.5.22 真机内存兜底） */
{
  const { S } = freshStore();
  S.patchConfig({ meta: { klass: "四2班" } });
  check(S.hasLocalConfig() === true, "配置只在内存兜底里 → true");
}

/* 4. 空对象不算配置过（清缓存后向导写入过 {}） */
{
  const { S, store } = freshStore();
  store["rhythm.config.v1"] = "{}";
  check(S.hasLocalConfig() === false, "存储里只有空对象 → 不算配置过（false）");
}

/* 5. texts 也算配置痕迹（只改过文字的班） */
{
  const { S, store } = freshStore();
  store["rhythm.texts.v1"] = JSON.stringify({ reminders: { default: "带跳绳" } });
  check(S.hasLocalConfig() === true, "只改过文字也算配置过 → true");
}

console.log("\n" + pass + "/" + (pass + fail) + " 通过");
process.exit(fail ? 1 : 0);
