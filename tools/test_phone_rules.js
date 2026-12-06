/* 手机端只读查看「班级约定」的闸门：服务端专用 API + 桌面推送 + 手机只读 UI。
   node tools/test_phone_rules.js

   权威数据在大屏 WebView 的 localStorage，手机浏览器读不到；
   走独立的 class-rules-view.json 视图文件，不碰 config/live 的 rev 与合并语义。 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const ROOT = path.resolve(__dirname, "..");

let pass = 0, fail = 0;
function check(ok, title, detail) {
  console.log((ok ? "PASS  " : "FAIL  ") + title + (detail ? "  · " + detail : ""));
  ok ? pass++ : fail++;
}

const routes = fs.readFileSync(path.join(ROOT, "desktop/server-rs/src/routes.rs"), "utf8");
const appSrc = fs.readFileSync(path.join(ROOT, "app/class-rules/app.js"), "utf8");
const phone = fs.readFileSync(path.join(ROOT, "server/phone.html"), "utf8");

/* 1. 服务端：专用路由，GET 手机可读 / POST 仅本机写 */
check(/path == "\/api\/class-rules"/.test(routes), "服务端有 GET /api/class-rules");
check(/route == "\/api\/class-rules"/.test(routes), "服务端有 POST /api/class-rules");
check(/route == "\/api\/class-rules"[\s\S]{0,160}if !loopback/.test(routes),
  "POST 仅本机可写，局域网手机不能篡改");
check(/class-rules-view\.json/.test(routes), "视图落独立文件，不混进 config.json");
check(/up_to|rulesDigest/.test(routes) && /tipRules/.test(routes), "响应含定稿与条件两块");

/* 2. 桌面推送：定稿 / 条件增删 / 启动都会发布 */
const pubStart = appSrc.indexOf("function publishClassRules()");
const pubEnd = appSrc.indexOf("\n  /* ---------- AI 配置", pubStart);
if (pubStart < 0 || pubEnd < 0) {
  console.error("FAIL  找不到 publishClassRules");
  process.exit(1);
}
const pubBlock = appSrc.slice(pubStart, pubEnd);
check(/fetch\("\/api\/class-rules"/.test(pubBlock), "推送到专用 API");
check(/rulesDigest/.test(pubBlock) && /tipRules/.test(pubBlock), "推送内容与大屏同源");
const pubCount = (appSrc.match(/publishClassRules\(\)/g) || []).length;
check(pubCount >= 5, "定稿、条件增删、启动都触发推送", "共 " + pubCount + " 处");

/* 3. 运行时：用可控 fetch 桩验证真实请求体 */
{
  const calls = [];
  const ctx = {
    root: {
      location: { protocol: "http:" },
      fetch: (url, opts) => { calls.push({ url, opts }); return Promise.resolve({ ok: true }); },
      Store: {
        texts: () => ({
          rulesDigest: ["课间先喝水"],
          tipRules: [{ match: { type: "daily" }, text: "安静休息" }]
        })
      }
    },
    JSON, console
  };
  vm.createContext(ctx);
  vm.runInContext(pubBlock + "\n;globalThis.__pub=publishClassRules;", ctx);
  ctx.__pub();
  check(calls.length === 1 && calls[0].url === "/api/class-rules", "实际发出请求到专用 API");
  check(calls[0].opts.method === "POST", "方法为 POST");
  const body = JSON.parse(calls[0].opts.body);
  check(body.rulesDigest[0] === "课间先喝水", "请求体含定稿条款");
  check(body.tipRules[0].text === "安静休息", "请求体含已生效条件");

  ctx.root.location.protocol = "file:";
  ctx.__pub();
  check(calls.length === 1, "单文件版（file://）跳过推送，不报错");
}

/* 4. 手机页：只读入口，不写 */
check(/id="rulesCard"/.test(phone) && /id="rulesLoad"/.test(phone), "手机页有「班级约定」入口");
check(/fetch\(API \+ "\/api\/class-rules"/.test(phone), "手机页读取专用 API");
check(/renderRulesBlock/.test(phone), "有只读渲染函数");
const rulesJs = phone.slice(phone.indexOf("rulesLoad.addEventListener"));
check(!/method:\s*"POST"/.test(rulesJs.slice(0, 900)), "手机端只读，不提供写入");

console.log("\n通过 " + pass + " / 失败 " + fail);
process.exit(fail ? 1 : 0);
