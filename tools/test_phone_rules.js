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
check(/clean_rule_opinions/.test(routes) && /"opinions"/.test(routes), "响应含已纳入的意见");
check(/opinions 必须是数组/.test(routes), "写入时校验 opinions 是数组");
check(/MAX_ITEMS[\s\S]{0,200}MAX_CHARS|MAX_CHARS/.test(routes), "意见有条数与长度上限，防大文件");

/* 2. 桌面推送：定稿 / 条件增删 / 启动都会发布 */
/* 从 buildClassRulesView 起截：推送体怎么组装也在这一段里 */
const pubStart = appSrc.indexOf("function buildClassRulesView(");
const pubEnd = appSrc.indexOf("\n  /* ---------- AI 配置", pubStart);
if (pubStart < 0 || pubEnd < 0) {
  console.error("FAIL  找不到 publishClassRules");
  process.exit(1);
}
const pubBlock = appSrc.slice(pubStart, pubEnd);
check(/fetch\("\/api\/class-rules"/.test(pubBlock), "推送到专用 API");
/* 2026-12-11 真机问题：写接口要令牌，页面却从来没取过，403 被 catch 当成功吞掉 */
check(/X-ClassBeat-Token/.test(pubBlock), "推送带令牌头");
check(/\/api\/access-token/.test(appSrc) && /function warmToken/.test(appSrc),
  "页面自己取同源令牌（规则共创页没引 remote.js）");
check(/r\.ok === false[\s\S]{0,120}_sig = ""/.test(pubBlock),
  "403/500 清签名，下次保存会重试");
check(/rulesDigest/.test(pubBlock) && /tipRules/.test(pubBlock), "推送内容与大屏同源");
check(/buildClassRulesView\(texts, state\.opinions, state\.categories\)/.test(pubBlock),
  "推送带上已纳入的意见");
const pubCount = (appSrc.match(/publishClassRules\(\)/g) || []).length;
check(pubCount >= 5, "定稿、条件增删、启动都触发推送", "共 " + pubCount + " 处");

/* 3. 运行时：用可控 fetch 桩验证真实请求体 */
{
  const calls = [];
  const ctx = {
    state: {
      opinions: [{ id: "a", text: "  我想课间出去活动，不想一直坐着。 " }, { id: "b", text: "   " }],
      categories: ["活动", "其他"]
    },
    root: {
      location: { protocol: "http:" },
      Remote: { token: "t0k3n" },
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
  check(body.opinions.length === 1, "请求体含已纳入意见，空白行不上报", "共 " + body.opinions.length + " 条");
  check(body.opinions[0].text === "我想课间出去活动，不想一直坐着。", "意见保留原话并压掉首尾空白");
  check(body.opinions[0].category === "活动", "意见带上分类，手机端可选读");
  check(calls[0].opts.headers["X-ClassBeat-Token"] === "t0k3n", "真实请求头里有令牌");

  ctx.__pub();
  check(calls.length === 1, "内容没变不重复推送，保存连点也只发一次");

  ctx.state.opinions.push({ id: "c", text: "希望午休时能看一会儿书。" });
  ctx.state.categories.push("活动");
  ctx.__pub();
  check(calls.length === 2, "新纳入一条意见后立刻同步到手机");
  const body2 = JSON.parse(calls[1].opts.body);
  check(body2.opinions.length === 2 && body2.opinions[1].text === "希望午休时能看一会儿书。",
    "新意见排在已有意见之后");

  ctx.root.location.protocol = "file:";
  ctx.__pub();
  check(calls.length === 2, "单文件版（file://）跳过推送，不报错");
}

/* 4. 手机页：只读入口，不写 */
check(/id="rulesCard"/.test(phone) && /id="rulesLoad"/.test(phone), "手机页有「班级约定」入口");
check(/fetch\(API \+ "\/api\/class-rules"/.test(phone), "手机页读取专用 API");
check(/renderRulesBlock/.test(phone), "有只读渲染函数");
check(/id="rulesOpinions"/.test(phone) && /renderOpinions\(/.test(phone),
  "手机页有「听听大家怎么说」只读区块");
check(/loadRules\(true\)/.test(phone), "扫码进页面先静默读一次，不用手点");
check(/d\.opinions/.test(phone), "手机页渲染的是服务端回来的 opinions");
const rulesJs = phone.slice(phone.indexOf("rulesLoad.addEventListener"));
check(!/method:\s*"POST"/.test(rulesJs.slice(0, 900)), "手机端只读，不提供写入");

/* 5. 页面不预填：分析和方案只能由老师点「开始分析」产生 */
check(!/if \(!resumed && AI\)/.test(appSrc), "打开页面不预置分析结果");
check(!/D && D\.final/.test(appSrc), "定稿/提醒/复制不再退回预置条款");
check(/还没有方案/.test(appSrc) && /还没有约定/.test(appSrc), "空页给的是下一步引导，不是示例内容");
check(/hasOwnProperty\.call\(d, "opinions"\)/.test(phone), "手机端能区分「教室端太旧」与「还没纳入」");
check(/同步于/.test(phone), "手机端显示同步时间");

/* 6. 令牌解析：钉钉往带 ?t= 的链接后追加 ?page_id= 时，t 值会被污染成
      "64位hex?page_id=407"。脏令牌必须截掉杂质，且绝不写回 localStorage，
      否则会把之前存好的正确令牌冲掉，干净链接也跟着失效。2026-12-11 真机问题。 */
check(/function cleanToken\(raw\)/.test(phone), "手机页有 cleanToken 令牌清洗函数");
check(/\^\[0-9a-fA-F\]\{32,64\}/.test(phone), "只接受 32–64 位十六进制前缀");
/* 从手机页里抽出真实函数，用 vm 跑污染样例，验证行为而非只看正则 */
{
  const m = /function cleanToken\(raw\) \{[\s\S]*?\n  \}/.exec(phone);
  if (!m) {
    check(false, "能抽出 cleanToken 函数体做行为测试");
  } else {
    const ctx = { console };
    vm.createContext(ctx);
    vm.runInContext(m[0] + ";globalThis.__clean = cleanToken;", ctx);
    const T = "a1b2c3d4".repeat(8); // 64 位合法令牌
    check(ctx.__clean(T) === T, "干净令牌原样通过");
    check(ctx.__clean(T + "?page_id=407") === T, "问号追加的 page_id 被截掉");
    check(ctx.__clean(T + "&page_id=407") === T, "& 追加的参数被截掉");
    check(ctx.__clean("") === "", "空值返回空");
    check(ctx.__clean("short?page_id=407") === "", "非 32 位以上的脏值整段丢弃");
    check(ctx.__clean(T.toUpperCase() + "?x") === T, "大写令牌归一为小写，与服务端比对一致");
  }
}
/* 落盘守卫：URL 脏 t 不能冲掉 localStorage 里的正确令牌 */
check(/urlToken\)[\s\S]{0,120}localStorage\.setItem\("classbeat-token", token\)/.test(phone)
      && /else[\s\S]{0,200}localStorage\.getItem\("classbeat-token"\)/.test(phone),
  "URL 无合法 t 才回退本地，脏值不写入 localStorage");
check(/cleanToken\(saved\)/.test(phone), "本地历史脏值也被过滤后回写");

console.log("\n通过 " + pass + " / 失败 " + fail);
process.exit(fail ? 1 : 0);
