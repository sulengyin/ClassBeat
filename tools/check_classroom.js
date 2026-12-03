#!/usr/bin/env node
/* 教室大屏环境检查：在真的 Windows + Edge 里，把发布的那份单文件跑一遍。

   为什么单独有这一支：一体机与开发机的差别不在"能不能打开"，而在这几件事上——
   系统动画被关掉、存储写不进去（还不报错）、触摸屏点击、老机的 1366×768。
   这三样在 Linux headless 上都复现不出来：0.5.20（说明书不动）和 0.5.22
   （点开关没反应）两次都是靠老师拍照才发现的。

   用法：
     node tools/check_classroom.js <单文件.html>
   场景用环境变量选：CB_SCENARIO = normal | sysmotion-off | storage-quota |
                    storage-silent | touch | small-screen
   截图目录用 CB_SHOTS 指定（默认 classroom-shots/）。

   ⚠ 说明书的书角在最后一页点下去是"合书"，不是"下一页"。所以翻页只点
   SPREADS-1 次，最后一页用底部「开始使用」收起——这是脚本早先踩过的坑。
*/

const fs = require("fs");
const path = require("path");
const { chromium } = require("@playwright/test");

const SCENARIOS = {
  "normal":         { name: "常规一体机：系统动画开",        viewport: [1920, 1080] },
  "sysmotion-off":  { name: "系统动画已关（教室最常见）",    viewport: [1920, 1080], reducedMotion: "reduce" },
  "storage-quota":  { name: "存储满：setItem 直接抛错",      viewport: [1920, 1080], storage: "quota" },
  "storage-silent": { name: "存储不报错但不真存（真机那种）", viewport: [1920, 1080], storage: "silent" },
  "touch":          { name: "触摸屏：只有 touch 事件",       viewport: [1920, 1080], touch: true },
  "small-screen":   { name: "老一体机 1366×768",             viewport: [1366, 768] }
};

/* 存储假体：一体机上"存不住"有两种，报错的和不报错的 */
const STORAGE_SHIM = {
  quota: `(function(){
    Storage.prototype.setItem = function(){ var e = new Error("quota"); e.name = "QuotaExceededError"; throw e; };
    Storage.prototype.getItem = function(){ return null; };
  })();`,
  silent: `(function(){
    /* 不抛错、也不存——程序会以为存好了。0.5.22 之前就是栽在这里：
       写进去回读是旧值，开关点完立刻回滚。 */
    Storage.prototype.setItem = function(){};
    Storage.prototype.getItem = function(){ return null; };
  })();`
};

/* 逐帧记录器：动画只有一百多毫秒一帧，靠 Playwright 往返采样必然漏。
   放在页面里跑，事后只取统计值回去。另外记 animationstart 事件——机器忙、
   掉帧的时候，动画事件仍然会到，比采样可靠。 */
const RECORDER = `(function(){
  var rec = { cover: [], leaf: [], dust: 0, anims: [] };
  window.__cbRec = rec;
  document.addEventListener("animationstart", function(e){
    try { if (rec.anims.length < 200) rec.anims.push(e.animationName); } catch (err) {}
  }, true);
  function tick(){
    try {
      var cv = document.querySelector(".cb-cover");
      var lf = document.querySelector("#cbLeaf");
      if (cv && rec.cover.length < 5000) rec.cover.push(getComputedStyle(cv).transform);
      if (lf && rec.leaf.length < 5000) rec.leaf.push(getComputedStyle(lf).transform);
      var d = document.querySelectorAll(".cb-dust i").length;   /* 纸屑颗粒，不是那个容器 */
      if (d > rec.dust) rec.dust = d;
    } catch (e) {}
  }
  setInterval(tick, 16);
  /* 纸屑只存在几百毫秒，定时器在忙的机器上可能整段错过；
     DOM 一变就数一次，能精确抓到插入的那一帧。 */
  try {
    new MutationObserver(function(){ tick(); }).observe(document.documentElement, { childList: true, subtree: true });
  } catch (e) {}
})();`;

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  · " + detail : ""}`);
}
const squash = (s) => String(s || "").replace(/\s+/g, " ").trim();
const rotations = (arr) => arr.filter((t) => /matrix3d/.test(t)).length;

(async () => {
  const fileArg = process.argv[2];
  if (!fileArg) { console.error("用法：node tools/check_classroom.js <单文件.html>"); process.exit(2); }
  const file = path.resolve(fileArg);
  if (!fs.existsSync(file)) { console.error("找不到单文件：" + file); process.exit(2); }

  const key = process.env.CB_SCENARIO || "normal";
  const sc = SCENARIOS[key];
  if (!sc) { console.error("未知场景：" + key); process.exit(2); }

  const OUT = process.env.CB_SHOTS || "classroom-shots";
  fs.mkdirSync(OUT, { recursive: true });
  const shot = (page, tag) => page.screenshot({ path: path.join(OUT, `${key}-${tag}.png`) }).catch(() => {});

  console.log(`场景：${sc.name}（${key}）  视口 ${sc.viewport.join("×")}`);
  console.log("被测文件：" + file + "  " + Math.round(fs.statSync(file).size / 1024) + " KB");

  /* Edge 是 Windows 运行器自带的；万一没有就退回 Chrome，再退回 Chromium */
  let browser = null, engine = "";
  for (const opt of [{ channel: "msedge" }, { channel: "chrome" }, {}]) {
    try { browser = await chromium.launch({ headless: true, ...opt }); engine = opt.channel || "chromium"; break; }
    catch (e) { console.log("启动失败（" + (opt.channel || "chromium") + "）：" + String(e.message).split("\n")[0]); }
  }
  if (!browser) { console.error("没有可用的浏览器"); process.exit(2); }
  console.log("浏览器：" + engine + " / " + browser.version());

  const ctx = await browser.newContext({
    viewport: { width: sc.viewport[0], height: sc.viewport[1] },
    reducedMotion: sc.reducedMotion || "no-preference",
    hasTouch: !!sc.touch,
    locale: "zh-CN",
    timezoneId: "Asia/Shanghai"
  });
  if (sc.storage) await ctx.addInitScript({ content: STORAGE_SHIM[sc.storage] });
  await ctx.addInitScript({ content: RECORDER });

  const errors = [];
  const page = await ctx.newPage();
  /* 双击打开（file://）时本来就没有本机服务，程序会去敲 127.0.0.1:8765 找它，
     被拒绝是预期行为，不是错误——把它滤掉，只留真正的脚本报错。 */
  const netNoise = (s) => /Failed to load resource|ERR_CONNECTION_REFUSED|net::ERR|ERR_NAME_NOT_RESOLVED/i.test(s);
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const t = m.text();
    if (netNoise(t)) return;
    errors.push(t + " @ " + ((m.location() && m.location().url) || ""));
  });
  page.on("pageerror", (e) => errors.push(String((e && e.message) || e)));

  /* 菜单是从右下角「长出来」的：弹簧 0.36s + 错峰延迟，还在动的时候点，
     触点会落在半路上。鼠标那边靠 hover 的三百多毫秒把这段等过去了，触摸屏
     没有 hover，必须显式等按钮停稳（Windows 触摸屏真机上就是这个原因翻车）。 */
  const waitStable = async (sel, timeout) => {
    const t0 = Date.now();
    let prev = null;
    while (Date.now() - t0 < (timeout || 4000)) {
      const b = await page.locator(sel).boundingBox().catch(() => null);
      if (b && prev && Math.abs(b.x - prev.x) < 0.5 && Math.abs(b.y - prev.y) < 0.5 &&
          Math.abs(b.width - prev.width) < 0.5 && Math.abs(b.height - prev.height) < 0.5) return true;
      prev = b;
      await page.waitForTimeout(60);
    }
    return false;
  };

  const act = async (sel) => {
    await waitStable(sel);
    if (sc.touch) await page.tap(sel, { force: true }).catch(() => page.click(sel, { force: true }));
    else await page.click(sel, { force: true });
  };
  const label = async (sel) => squash(await page.textContent(sel).catch(() => ""));
  const bodyAttr = (n) => page.getAttribute("body", n);

  await page.goto("file:///" + file.replace(/\\/g, "/"), { waitUntil: "load" });
  await page.waitForTimeout(300);
  check("单文件双击就能跑起来（file:// 下无外链）",
    await page.evaluate(() => !!window.Store && !!window.Screen));

  /* ---------- 一、说明书：封面掀开 → 逐页翻 → 化屑合书 ---------- */
  const opened = await page.waitForSelector("#guideModal:not([hidden])", { timeout: 15000 }).then(() => true).catch(() => false);
  check("说明书自己开起来", opened);

  /* 封面那一页大约 1.5 秒转完，等它落定再算数 */
  await page.waitForTimeout(2200);
  const rec1 = await page.evaluate(() => ({
    anims: window.__cbRec.anims.slice(),
    cover: window.__cbRec.cover.length,
    coverRot: window.__cbRec.cover.filter((t) => /matrix3d/.test(t)).length,
    coverKinds: new Set(window.__cbRec.cover).size
  }));
  check("封面是「掀开」的，不是直接摊平",
    rec1.anims.indexOf("cbCoverOpen") >= 0 || rec1.coverRot >= 3,
    `动画事件 [${[...new Set(rec1.anims)].join(",")}]，带旋转 ${rec1.coverRot} 帧 / ${rec1.coverKinds} 种姿态`);
  await shot(page, "1-cover");

  const leftText = async () => squash(await page.textContent("#cbLeft").catch(() => ""));
  const spreadOn = () => page.evaluate(() =>
    [...document.querySelectorAll("#guideDots i")].findIndex((d) => d.classList.contains("on")));
  const contents = [await leftText()];
  /* SPREADS 是三跨页：点两次到末页。第三次点书角是"合书"，不能点。
     翻页有动画，翻的过程中再点会被 guard 丢掉，所以等圆点跳过去再继续。 */
  for (let i = 1; i <= 2; i++) {
    await act("#cbCorner").catch(() => {});
    const ok = await page.waitForFunction((t) =>
      [...document.querySelectorAll("#guideDots i")].findIndex((d) => d.classList.contains("on")) === t,
      i, { timeout: 6000 }).then(() => true).catch(() => false);
    check(`第 ${i} 次点书角，翻到第 ${i + 1} 跨页`, ok, "当前跨页 " + (await spreadOn()));
    await page.waitForTimeout(260);
    contents.push(await leftText());
  }
  const rec2 = await page.evaluate(() => ({
    rot: window.__cbRec.leaf.filter((t) => /matrix3d/.test(t)).length,
    kinds: new Set(window.__cbRec.leaf).size
  }));
  check("翻页有一整片纸在转（不是直接换字）", rec2.rot >= 4 && rec2.kinds >= 4,
    `叶子姿态 ${rec2.kinds} 种，其中带旋转 ${rec2.rot} 帧`);
  const distinct = new Set(contents.filter(Boolean)).size;
  check("一页一页真的翻过去了", distinct >= 3, `左页出现 ${distinct} 种不同内容`);
  check("末页按钮写「开始使用」", (await label("#guideNext")) === "开始使用", await label("#guideNext"));
  await shot(page, "2-pages");

  await act("#guideNext");
  await page.waitForTimeout(430);
  await shot(page, "3-dust");
  /* 合书是"翻完最后一片 → 化屑 → 书壳淡出"，收起来的时候纸屑一定已经出现过。
     所以等它收起来再读峰值，比按固定时间点读稳。 */
  const closed = await page.waitForSelector("#guideModal", { state: "hidden", timeout: 12000 }).then(() => true).catch(() => false);
  const dust = await page.evaluate(() => window.__cbRec.dust);
  check("合书时纸页化屑（粒子）", dust >= 80, `峰值 ${dust} 粒`);
  check("说明书画完自己收起", closed);

  /* ---------- 二、右下角开关：动效 与 深色 ---------- */
  /* 菜单是靠 hover 展开的（大屏上不点也能看见），点完一项会收起并冷却 420ms。
     这里每一步都等"真的开了"再点，不靠固定睡眠——菜单展开是 0.36s 弹簧，
     还没落定就点，坐标会落在走过的位置上。 */
  const openMenu = async (assertOpen) => {
    await page.waitForTimeout(560);
    if (sc.touch) { await act("#btn-gear"); }
    else {
      await page.hover("#btn-gear", { force: true });
      await page.waitForTimeout(360);
      await page.click("#btn-gear", { force: true });
    }
    const ready = await page.waitForFunction(() => {
      const c = document.querySelector(".corner");
      const b = document.querySelector("#btn-reduce");
      return !!(c && c.classList.contains("open") && b && getComputedStyle(b).pointerEvents !== "none");
    }, null, { timeout: 5000 }).then(() => true).catch(() => false);
    if (assertOpen) check("右下角菜单能打开，菜单项能接住点击", ready);
    await page.waitForTimeout(140);
    return ready;
  };
  const waitBody = (attr, val, ms) => page.waitForFunction(
    ([a, v]) => document.body.dataset[a] === v, [attr, val], { timeout: ms || 4000 }
  ).then(() => true).catch(() => false);

  await openMenu(true);
  const l0 = await label("#btn-reduce .mi-t");
  check("第一次进来那一格写「关闭动效」（默认动效开）", l0 === "关闭动效", l0);
  check("默认 data-reduce=0", (await bodyAttr("data-reduce")) === "0", await bodyAttr("data-reduce"));
  await shot(page, "4-menu");

  await act("#btn-reduce");
  const off1 = await waitBody("reduce", "1");
  check("点一下「关闭动效」，动效真的关掉（data-reduce=1）", off1, await bodyAttr("data-reduce"));
  check("那一格同时改成「开启动效」", (await label("#btn-reduce .mi-t")) === "开启动效",
    await label("#btn-reduce .mi-t"));

  await openMenu(false);
  await act("#btn-reduce");
  const off0 = await waitBody("reduce", "0");
  check("再点一下，动效真的开回来（data-reduce=0）", off0, await bodyAttr("data-reduce"));
  check("那一格变回「关闭动效」", (await label("#btn-reduce .mi-t")) === "关闭动效",
    await label("#btn-reduce .mi-t"));

  await openMenu(false);
  await act("#btn-theme");
  const dark = await waitBody("theme", "dark", 6000);
  check("点「深色」，屏幕真的变深（data-theme=dark）", dark, await bodyAttr("data-theme"));
  check("主题那一格改成「浅色」", (await label("#btn-theme .mi-t")) === "浅色", await label("#btn-theme .mi-t"));
  await shot(page, "5-dark");

  /* ---------- 三、关掉再打开还记不记得（存储真能用的机器才查） ---------- */
  if (!sc.storage) {
    await page.reload({ waitUntil: "load" });
    await page.waitForTimeout(2600);
    check("关掉再打开，主题还是深色", (await bodyAttr("data-theme")) === "dark", await bodyAttr("data-theme"));
  } else {
    console.log("（这台机器存不住设置，跳过重启检查——重启回默认是已知行为）");
  }

  check("全程控制台没有报错", errors.length === 0, errors.slice(0, 3).join(" | "));
  await shot(page, "6-final");

  const bad = results.filter((r) => !r.ok);
  console.log(`\n场景 ${key}：${results.length - bad.length}/${results.length} 通过`);
  if (bad.length) {
    bad.forEach((r) => console.log("  未通过：" + r.name + (r.detail ? "  · " + r.detail : "")));
    /* 日志要登录才能下载，annotation 不用——把失败项推到 Actions 页面上，
       一条一条点得开。 */
    console.log("::error::[" + key + "] " + bad.length + " 项未通过：" +
      bad.map((r) => r.name + (r.detail ? "（" + r.detail + "）" : "")).join("；"));
  } else {
    console.log("::notice::[" + key + "] 全部 " + results.length + " 项通过");
  }

  await browser.close();
  process.exit(bad.length ? 1 : 0);
})().catch((e) => { console.error("检查过程本身出错了：", e); process.exit(3); });
