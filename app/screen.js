/* 大屏渲染。只做一件事：把 stateAt 的结果变成屏上的字。
   任何"一个时段说什么"的判断都在 rhythm.js，这里不重复。
   视觉层对应 PLAN 2.20 / 2.21：一屏一件事、四色语义、边缘流光只给紧急。 */
(function (root) {
  "use strict";

  var RT = root.Runtime;
  var R = root.Rhythm;
  var S = root.Store;

  var params = new URLSearchParams(root.location ? root.location.search : "");
  var fixedTime = params.get("t");

  var el = {};
  function $(id) { return document.getElementById(id); }

  /* 全屏状态：以窗口层为准（Rust set_fullscreen），DOM fullscreenElement 是另一套状态，
     两者在 WebView2 里互不同步——2026-12-03 真机 bug 的根因。null=未知，等 boot 时回读。 */
  var fullOn = null;

  /* PRR-01 SEC-03：本机写接口也要令牌（loopback 挡不住本机恶意网页）。 */
  function apiHeaders(extra) {
    var h = extra || {};
    var t = root.Remote && root.Remote.token;
    if (t) h["X-ClassBeat-Token"] = t;
    return h;
  }

  function tauriInvoke(cmd, args) {
    var it = root.__TAURI_INTERNALS__;
    if (!it || typeof it.invoke !== "function") return null;
    try {
      var p = it.invoke(cmd, args || {});
      return (p && typeof p.then === "function") ? p : null;
    } catch (e) { return null; }
  }

  /* 按钮文字/无障碍标签跟着窗口真实状态走，照 applyTheme 里主题按钮的范式：
     只改 .mi-t 的字，别动 innerHTML（按钮里还有 SVG 图标）。 */
  function paintFull() {
    if (!el.btnFull) return;
    var label = fullOn ? "退出全屏" : "全屏";
    var span = el.btnFull.querySelector ? el.btnFull.querySelector(".mi-t") : null;
    if (span) span.textContent = label;
    else el.btnFull.textContent = label;
    el.btnFull.setAttribute("aria-label", label);
    el.btnFull.title = label;
  }

  /* IPC 不可用时的兜底：窗口铺满屏幕就当全屏。
     2026-12-06 复盘：Tauri 2 的自定义命令必须在 capability 里逐条授权，
     漏配时 invoke 直接 reject；旧代码 catch 里什么都不做，fullOn 停在 null，
     按钮文字永远停在 HTML 里的静态「全屏」。这里保证任何分支都落到确定值。 */
  function fillsScreen() {
    try {
      var sw = root.screen ? root.screen.width : 0;
      var sh = root.screen ? root.screen.height : 0;
      return sw > 0 && sh > 0 &&
        root.outerWidth >= sw - 4 && root.outerHeight >= sh - 4;
    } catch (e) { return false; }
  }
  function fallbackFull() {
    return !!document.fullscreenElement || fillsScreen();
  }

  /* 读一次窗口真实全屏状态并回写按钮。菜单展开时必调——按钮文字是状态的
     展示面，不能只在"点按钮"这个写入时点更新（2026-12-06 复发根因①）。 */
  function queryFull() {
    var p = tauriInvoke("screen_fullscreen_state");
    if (!p) {
      fullOn = fallbackFull();
      paintFull();
      return;
    }
    var settled = false;
    var timer = root.setTimeout(function () {
      if (settled) return;
      settled = true;
      fullOn = fallbackFull();
      paintFull();
    }, 600);
    p.then(function (on) {
      if (settled) return;
      settled = true;
      root.clearTimeout(timer);
      fullOn = (typeof on === "boolean") ? on : fallbackFull();
      paintFull();
    }).catch(function () {
      if (settled) return;
      settled = true;
      root.clearTimeout(timer);
      fullOn = fallbackFull();
      paintFull();
    });
  }

  /* 没有 IPC 时（单文件版 / 浏览器预览）才走 DOM API，且吞掉失败 Promise 的 rejection。 */
  function domToggleFull() {
    try {
      var q;
      if (document.fullscreenElement) q = document.exitFullscreen();
      else if (document.documentElement.requestFullscreen) q = document.documentElement.requestFullscreen();
      if (q && typeof q.catch === "function") q.catch(function () { });
    } catch (e) { }
  }

  var lastSig = "";
  var lastDutySig = "";
  var detailTimer = 0;

  /* 一日脊柱 */
  var spineKey = "", spineSegs = [], spineFrom = 0, spineSpan = 1;

  /* 倒计时滚轮 */
  var tickerLen = -1, tickerCols = [];

  function pad(n) { return (n < 10 ? "0" : "") + n; }
  function setText(node, v) { if (node && node.textContent !== v) node.textContent = v; }

  function todayKey() {
    /* 日期一律走 Clock：北京时间，不看设备时区。
       测试与演练的注入点仍在 Clock 里（__rhythmDate / ?date=）。 */
    if (root.Clock) return root.Clock.dayKey();
    var d = new Date();
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  }

  function nowMinutes() {
    /* 测试与调试用的注入点：__rhythmTime / ?t= 都由 Clock 统一处理 */
    if (root.Clock) return root.Clock.minutes();
    if (root.__rhythmTime != null) return root.__rhythmTime;
    if (fixedTime) {
      var p = fixedTime.split(":");
      return (+p[0]) * 60 + (+p[1]) + (+(p[2] || 0)) / 60;
    }
    var d = new Date();
    return d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60;
  }

  function dateLabel(key) {
    var d = new Date(key + "T00:00:00");
    return (d.getMonth() + 1) + "月" + d.getDate() + "日　周" + "日一二三四五六"[d.getDay()];
  }

  /* 中英混排的视觉宽度：一个汉字算 1，数字字母算 0.58，空格算 0.3 */
  function weight(text) {
    var w = 0;
    for (var i = 0; i < text.length; i++) {
      var c = text.charCodeAt(i);
      if (c > 255) w += 1;
      else if (c === 32) w += 0.3;
      else w += 0.58;
    }
    return w;
  }

  /* ---------- 天光 ----------
     底色不再按"这节课是什么"换，而是按"现在几点"走：清晨偏暖、正午最亮、
     傍晚转橘、天暗转深。一天只朝一个方向变，学生不会被背景色打断。
     语义（可动 / 专注 / 准备）留给小面积的标签和数字。 */
  var LIGHT = [
    { at: 6 * 60 + 30,  paper: [243, 236, 226], card: [250, 236, 214] }, /* 晨雾 */
    { at: 7 * 60 + 40,  paper: [248, 239, 223], card: [255, 237, 206] }, /* 到校 */
    { at: 9 * 60 + 30,  paper: [251, 243, 223], card: [255, 231, 182] }, /* 上午金光 */
    { at: 11 * 60 + 40, paper: [253, 250, 241], card: [255, 248, 223] }, /* 正午最亮 */
    { at: 13 * 60 + 30, paper: [251, 244, 224], card: [255, 237, 196] }, /* 午后 */
    { at: 15 * 60 + 40, paper: [249, 238, 214], card: [252, 226, 178] }, /* 偏金 */
    { at: 16 * 60 + 40, paper: [244, 228, 201], card: [247, 213, 162] }, /* 傍晚 */
    { at: 17 * 60 + 20, paper: [235, 217, 189], card: [239, 200, 148] }, /* 暮光 */
    { at: 18 * 60 + 30, paper: [221, 203, 177], card: [226, 188, 141] }  /* 天暗 */
  ];

  var lastLight = "", lightOn = false;

  function rgb(c) { return "rgb(" + c[0] + "," + c[1] + "," + c[2] + ")"; }
  function blend(a, b, t) {
    return [Math.round(a[0] + (b[0] - a[0]) * t),
            Math.round(a[1] + (b[1] - a[1]) * t),
            Math.round(a[2] + (b[2] - a[2]) * t)];
  }

  function applyDaylight(minutes) {
    var body = document.body;
    /* 黑板模式有自己的纸色，天光不参与，否则深色会被冲淡 */
    if (body.dataset.theme === "dark") {
      if (lightOn) {
        body.style.removeProperty("--day-paper");
        body.style.removeProperty("--day-card");
        body.style.removeProperty("--day-cream");
        lightOn = false;
        lastLight = "";
      }
      return;
    }

    var m = Math.max(LIGHT[0].at, Math.min(LIGHT[LIGHT.length - 1].at, minutes));
    var i = 0;
    while (i < LIGHT.length - 2 && m >= LIGHT[i + 1].at) i++;
    var a = LIGHT[i], b = LIGHT[i + 1];
    var t = b.at === a.at ? 0 : (m - a.at) / (b.at - a.at);

    var paper = rgb(blend(a.paper, b.paper, t));
    var card = rgb(blend(a.card, b.card, t));
    /* 便签永远比卡亮一档，否则贴纸和卡底糊在一起 */
    var cream = rgb(blend(blend(a.card, b.card, t), [255, 252, 244], .72));

    var sig = paper + card + cream;
    if (sig === lastLight) return;
    lastLight = sig;
    lightOn = true;
    body.style.setProperty("--day-paper", paper);
    body.style.setProperty("--day-card", card);
    body.style.setProperty("--day-cream", cream);
  }


  /* 字号不写死：同一句话 2 个字和 12 个字要占同样的视觉面积。
     CARD_W 是贴纸卡里真正能写字的宽度（vmin），不是整个屏宽——
     以前按 148 算，长标题会顶出卡片；进了卡片就必须按卡片算。
     单行反算和按面积反算取大的那个：能一行写完就一行，写不完就换行放大。 */
  var CARD_W = 70;
  function textSize(text, cap, maxH) {
    var w = Math.max(weight(text), 1);
    var one = CARD_W / w;
    var area = Math.sqrt((CARD_W * (maxH || 22)) / (1.15 * w));
    return Math.max(4.6, Math.min(cap || 16, Math.max(one, area)));
  }

  /* 标题 + 建议两行同字号。字号上限由标题自己定，再往下收，
     直到两行加起来塞得进主区——建议写得长时先是折行，还不够就整块缩，
     绝不让提醒贴纸被顶出卡片。 */
  var ADVICE_H = 41;   /* 标题 + 建议可用的高度，vmin */
  function adviceSize(title, advice, cap, maxH) {
    var wt = Math.max(weight(title), 1), wa = Math.max(weight(advice), 1);
    var room = maxH || ADVICE_H;
    var s = cap;
    for (; s > 4.6; s -= 0.12) {
      var lt = Math.max(1, Math.ceil((wt * s - .5) / CARD_W));
      var la = Math.max(1, Math.ceil((wa * s - .5) / CARD_W));
      if ((lt + la) * s * 1.13 <= room) break;
    }
    return Math.max(4.6, s);
  }

  /* 晨间大字：短句单行（沿用以前 70/6 的压行），一行会被压到 10vmin
     以下才允许折行。标题自己最多占 30vmin —— 从 adviceSize 的 41vmin
     里扣掉第二行 #after（4.2vmin × 1.4 + 1.8 外边距 ≈ 8），
     剩下的位置留给黄色贴纸，免得长句把它顶出卡片。 */
  var READING_H = 30, READING_ONE = 10;
  function readingSize(text, cap, maxH) {
    var w = Math.max(weight(text), 1);
    var one = CARD_W / w;
    if (Math.min(cap, one) >= READING_ONE) return Math.min(cap, one);
    var room = maxH || READING_H;
    var s = cap;
    for (; s > 4.6; s -= 0.12) {
      var lines = Math.max(1, Math.ceil((w * s - .5) / CARD_W));
      if (lines * s * 1.13 <= room) break;
    }
    return Math.max(4.6, s);
  }

  /* 课间 / 大课间最后几分钟的「准备好」不再是底部小字：
     它和主视觉同一行级、同字号。从 lines 里取出来交给 #heroTask，chips 只留其余行。 */
  function prepLine(s) {
    if (!s || !s._next) return null;
    var lines = s.lines || [];
    for (var i = 0; i < lines.length; i++) if (lines[i].kind === "prep") return lines[i];
    return null;
  }
  function prepText(line) {
    return dot((line.label || "准备好") + "：" + (line.items || []).join("、"));
  }

  var BAND = {
    class: "上课", break: "课间", meal: "午餐", noon: "午间",
    action: "大扫除", after: "课后服务", before: "晨间自主管理",
    closed: "放学", holiday: "今天休息"
  };

  function bandText(s) {
    /* 「到校前」已经并入晨间自主管理，这里只留一条兜底映射 */
    if (s.kind === "before" || s.kind === "reading") return R.READING_NAME;
    if (s.kind === "ritual") return s.title || "固定安排";
    if (s.kind === "noon") return s.title || "午间";
    return BAND[s.kind] || "";
  }

  function afterText(s) {
    if (s.kind === "class") {
      var parts = [];
      if (s.sub) parts.push(s.sub);
      if (s.range) parts.push(durText(s.range));
      return parts.join("　·　");
    }
    if (s._next) {
      var nx = "下一节 " + s._next.subject + (s._next.teacher ? "　" + s._next.teacher : "");
      /* 上课前十分钟起（准备/倒计时窗口），时段自己的提示语让位：
         「三清一对齐」这种活动提示挤在「下一节」后面，真机反馈既挡
         信息又过时——要做的事早就做了，这里只留「下一节」。 */
      return nx;
    }
    /* 阶段问候语（休息日 / 放学以后）属于大字下方的第二行，不是规则共创提示语；
       便利贴不收它（见 stickyTip），这里让它回到原位。 */
    if (s.noteKind === "greeting" && s.note) return s.note;
    /* 时段提示语已移到右侧独立便利贴；下方这行只放「下一节」等别的信息，
       不再重复贴纸上的话。早读的「第 1 节」不是提示语，也不顶上来冒充一句话。 */
    if (s.reading) return "";
    return s.sub || "";
  }

  /* 时段提示语（含规则共创写入的 tips）只在右侧便利贴出现一次。
     准备窗口里「下一节」优先、紧急通知接管整块主区时，便利贴都让位。 */
  function stickyTip(s, urgent) {
    if (urgent) return [];
    /* 条件规则（如「每次数学课前」）本来就该在准备窗口出现，不让位。
       可能同时命中多条，整组交给便利贴逐条轮播，而不是只摆第一条。 */
    var rules = s.ruleTips;
    if (rules && rules.length) {
      return s.weatherTip ? rules.concat([s.weatherTip]) : rules;
    }
    /* 规则共创定稿条款：自动上便利贴（无需手动复制）。命中条件规则时不重复贴；
       同条件规则一样在准备窗口也显示，紧急通知仍由最上面接管。 */
    var digest = s.digestTips;
    if (digest && digest.length) {
      return s.weatherTip ? digest.concat([s.weatherTip]) : digest;
    }
    /* 天气提醒来自真实预报和固定安全规则，排在教师规则之后，不覆盖人工内容。 */
    if (s.weatherTip) return [s.weatherTip];
    if (s._next) return [];
    /* 休息日 / 放学以后的 note 是阶段问候语（第二行），不是规则共创提示语；
       它回主区大字下方显示（见 afterText），不占右侧便利贴。 */
    if (s.noteKind === "greeting") return [];
    var t = String(s.note || "").trim();
    return t ? [t] : [];
  }

  /* 便利贴标题固定「规则共创」，正文只放纯提示：不标来源，字号全部让给正文。
     多条规则逐条轮播；屏幕每秒重绘会走到这里，用内容签名挡掉无变化的
     重建，否则轮播每隔一秒就被重置，老师永远只读到第一条。 */
  var stickyRotate = { sig: null, lines: [], idx: 0, timer: null, node: null };
  function renderSticky(lines) {
    if (!el.stageSticky) return;
    var list = (Array.isArray(lines) ? lines : []).map(function (x) {
      return String(x == null ? "" : x).trim();
    }).filter(Boolean);
    var sig = list.join("\u0001");
    if (stickyRotate.sig === sig) return;
    stickyRotate.sig = sig;
    if (stickyRotate.timer) { clearInterval(stickyRotate.timer); stickyRotate.timer = null; }
    var host = el.stageStickyText;
    host.textContent = "";
    stickyRotate.node = null;
    if (!list.length) { el.stageSticky.classList.remove("show"); return; }

    var line = document.createElement("div");
    line.className = "sticky-line";
    line.textContent = list[0];
    host.appendChild(line);
    stickyRotate.node = line;
    stickyRotate.lines = list;
    stickyRotate.idx = 0;
    el.stageSticky.classList.add("show");

    if (list.length > 1) {
      stickyRotate.timer = setInterval(function () {
        var n = stickyRotate.node;
        if (!n) return;
        stickyRotate.idx = (stickyRotate.idx + 1) % stickyRotate.lines.length;
        n.textContent = stickyRotate.lines[stickyRotate.idx];
        n.classList.remove("sticky-line");
        void n.offsetWidth;
        n.classList.add("sticky-line");
      }, 5200);
    }
  }

  function durText(range) {
    var p = String(range).split("–");
    if (p.length !== 2) return "";
    var m = R.t2m(p[1]) - R.t2m(p[0]);
    return m + " 分钟";
  }

  /* ---------- 一日脊柱：今天走到哪儿 ---------- */
  function buildSpine(day) {
    if (!el.spine) return;
    /* 周末 / 节假日没有时间线，脊柱留空；不能拿 undefined 去读 length，
       否则当天每一次重绘都会抛错，连配置向导的「应用」都会被当成写入失败。 */
    var t = day.timeline || [];
    var key = day.date + "|" + t.length;
    if (key === spineKey) return;
    spineKey = key;

    el.spine.innerHTML = "";
    spineSegs = [];
    el.mark = null;
    if (!t.length) return;

    spineFrom = R.t2m(t[0].start);
    var end = R.t2m(t[t.length - 1].end);
    spineSpan = Math.max(1, end - spineFrom);

    t.forEach(function (b) {
      var s = R.t2m(b.start), e = R.t2m(b.end);
      var d = document.createElement("div");
      d.className = "seg " + (b.type || "class");
      d.style.top = ((s - spineFrom) / spineSpan * 100) + "%";
      d.style.height = Math.max(1.4, (e - s) / spineSpan * 100) + "%";
      el.spine.appendChild(d);
      spineSegs.push({ node: d, s: s, e: e });
    });

    var m = document.createElement("div");
    m.className = "mark";
    el.spine.appendChild(m);
    el.mark = m;
  }

  function paintSpine(minutes) {
    if (!el.mark) return;
    var pct = (minutes - spineFrom) / spineSpan;
    pct = Math.max(0, Math.min(1, pct));
    el.mark.style.top = (pct * 100) + "%";
    for (var i = 0; i < spineSegs.length; i++) {
      var g = spineSegs[i];
      var on = minutes >= g.s && minutes < g.e;
      if (on !== (g.on === true)) {
        g.on = on;
        g.node.classList.toggle("now", on);
      }
    }
  }

  /* ---------- 倒计时滚轮（collector number-ticker） ---------- */
  function buildTicker(text) {
    var host = el.heroMain;
    host.classList.add("ticker");
    host.dataset.text = text;

    if (tickerLen !== text.length) {
      host.innerHTML = "";
      tickerCols = [];
      for (var i = 0; i < text.length; i++) {
        var ch = text.charAt(i);
        if (ch >= "0" && ch <= "9") {
          var col = document.createElement("span");
          col.className = "tk-col";
          var strip = document.createElement("span");
          strip.className = "tk-strip";
          for (var d = 0; d < 10; d++) {
            var b = document.createElement("b");
            b.textContent = String(d);
            strip.appendChild(b);
          }
          col.appendChild(strip);
          host.appendChild(col);
          tickerCols.push({ strip: strip, digit: -1 });
        } else {
          var sep = document.createElement("span");
          sep.className = "tk-sep";
          sep.textContent = ch;
          host.appendChild(sep);
          tickerCols.push({ strip: null, digit: ch });
        }
      }
      tickerLen = text.length;
    }

    for (var k = 0; k < text.length; k++) {
      var c = tickerCols[k];
      var ch2 = text.charAt(k);
      if (!c || !c.strip) continue;
      var want = +ch2;
      if (c.digit !== want) {
        c.digit = want;
        c.strip.style.transform = "translateY(" + (-want) + "em)";
      }
    }
  }

  function clearTicker() {
    if (tickerLen < 0) return;
    el.heroMain.classList.remove("ticker");
    el.heroMain.innerHTML = "";
    tickerLen = -1;
    tickerCols = [];
  }

  function setHeroText(v) {
    clearTicker();
    setText(el.heroMain, v);
    el.heroMain.dataset.text = v;
  }

  /* ---------- 值日条 ---------- */
  /* 岗位成员里若存的是学生 id（导入模板/手工配置可能直接带学号），
     上屏前用名册解析成人名；解析不出就原样保留。
     名册缓存一次，签名不变不重建（真机反馈 2026-11-20：
     人名里混着英文字母串） */
  var nameMap = null, nameMapKey = "";
  function personName(n) {
    var students = (S && S.config && S.config().students) || [];
    var key = students.length + ":" + students.map(function (s) { return s && s.id; }).join(",");
    if (nameMap === null || nameMapKey !== key) {
      nameMap = {};
      nameMapKey = key;
      students.forEach(function (s) {
        if (s && s.id) nameMap[String(s.id)] = s.name;
      });
    }
    /* 对象（手工改过的配置里混进来的）先取名字；"[object Object]" 是
       已经丢了信息的残留，宁可不显示，也不要让这一行字上大屏。 */
    if (n && typeof n === "object") {
      var nm = (S && S.personNameOf) ? S.personNameOf(n) : "";
      return (nm && nm !== "[object Object]") ? nm : "";
    }
    var s = String(n == null ? "" : n);
    var out = nameMap[s];
    if (out && out !== "[object Object]") return out;
    return s === "[object Object]" ? "" : s;
  }

  /* 本班名单，只用来回答一件事：这个名字是不是本班的学生。
     包里的岗位带着来源班的人名（孙星野、孔子墨…），老师换了自己的名单后，
     那些名字就成了别班同学的名字，照原样上大屏是最不能接受的
     （2026-11-25 反馈③：值日人不是上传名单里的人）。
     名单还没配（students 为空）时不拦：那时候连本班是谁都不知道，
     拦下去只会让屏上一条值日都没有。 */
  var rosterSet = null, rosterSetKey = "";
  function classRoster() {
    var students = (S && S.config && S.config().students) || [];
    var key = students.length + ":" + students.map(function (s) {
      return s && (s.active === false ? "-" : "") + (s.name || "");
    }).join(",");
    if (rosterSet === null || rosterSetKey !== key) {
      rosterSetKey = key;
      var set = null;
      students.forEach(function (s) {
        if (!s || !s.name || s.active === false) return;
        if (!set) set = {};
        set[s.name] = 1;
      });
      rosterSet = set;
    }
    return rosterSet;
  }

  /* 值日条上一次显示几个人：空名字（上面被兜成 ""）不能留成空档。
     不在本班名单里的名字不上屏——岗位里留着旧人名时，屏上显示「待定」，
     老师去编辑模式点一下就能选人。 */
  function peopleText(list) {
    var roster = classRoster();
    var out = [];
    (list || []).forEach(function (x) {
      var n = personName(x);
      if (!n) return;
      if (roster && !roster[n]) return;
      if (out.indexOf(n) < 0) out.push(n);
    });
    return out.join("、");
  }

  function renderDuty(day, minutes) {
    var res = R.dutiesAt(day, minutes);
    var sig = JSON.stringify(res.items.map(function (d) {
      return [d.name, d.people, d.unknown, d.quiet, d.tasks, d.pending, d.assign];
    }));

    if (sig === lastDutySig) return;
    lastDutySig = sig;

    el.duty.innerHTML = "";
    hideDetail();

    if (!res.items.length) {
      var none = document.createElement("div");
      none.className = "none";
      none.textContent = "现在没有值日任务";
      el.duty.appendChild(none);
      return;
    }

    /* 0.3.23：岗位多到一行写不下时，整行从右往左循环滚动（不截断、
       不突然消失）。内容复制两份接在后面，translateX(-50%) 才能无缝
       绕回；每项用 margin-right 而不是容器 gap，两份宽度才严格相等。 */
    function buildItem(d) {
      var item = document.createElement("div");
      item.className = "duty" + (d.quiet ? " quiet" : "");

      var task = document.createElement("span");
      task.className = "task";
      /* 组岗位合并后 name 是组名（如「值日组」）：把具体任务带上，
         否则屏面只剩「值日组 自己商量」，老师看不出岗位还在不在
         （真机反馈 2026-11-20）。 */
      var label = d.name;
      if (d.tasks && d.tasks.length && d.tasks.indexOf(d.name) < 0) {
        label = d.name + "·" + d.tasks.join("、");
      }
      task.textContent = label;
      item.appendChild(task);

      var who = document.createElement("span");
      who.className = "who";
      /* 先看有没有人：老师亲手指定的人必须能看见。
         以前「自己商量」排在人员前面，指定了人却只显示「自己商量」；
         「待定」也一并挪到最后——只有一个人都没有时才说待定。
         names 为空但岗位本来有人，说明那些人不在本班名单里，
         同样按「待定」处理，不把别班的名字写上屏。 */
      var names = peopleText(d.people);
      if (names) {
        who.textContent = names;
      } else if (d.assign === "self-organize") {
        who.textContent = "自己商量";
        who.classList.add("none");
      } else if (d.unknown || (d.people && d.people.length)) {
        who.textContent = "待定";
        who.classList.add("none");
      }
      if (who.textContent) item.appendChild(who);

      /* 组员可以点开看，只读（PLAN 2.18）。学生能点，但点了只能看。 */
      if (names) {
        item.dataset.people = names;
        item.dataset.task = d.tasks && d.tasks.length ? d.tasks.join("、") : d.name;
        /* 组里还有没排人的项：屏面只显示已排的人（否则老师选的人看不见），
           点开才说还差哪几项。 */
        item.dataset.pending = (d.pending && d.pending.length) ? d.pending.join("、") : "";
        item.addEventListener("click", function () { showDetail(item); });
      }
      return item;
    }

    var track = document.createElement("div");
    track.className = "duty-track";
    function appendPass() {
      res.items.forEach(function (d, i) {
        if (i) {
          var sep = document.createElement("span");
          sep.className = "dot-sep";
          track.appendChild(sep);
        }
        track.appendChild(buildItem(d));
      });
    }
    appendPass();

    /* 必须先入 DOM 再量宽度：脱离文档的 div 没有布局，scrollWidth 恒为 0，
       旧代码在这里先量再挂，判断永远为假——岗位多时滚动从未真正触发过，
       屏幕就只显示前几个岗位（真机 2026-11-26 反馈）。
       小岗位很多时让整行从右往左循环滚，岗位少时不滚，其余完全不变。 */
    el.duty.appendChild(track);

    if (track.scrollWidth > el.duty.clientWidth + 4) {
      /* 此刻 track 里只有一份内容，scrollWidth 就是这一份的真实宽度。
         再复制一份接在后面，translateX(-50%) 才能无缝绕回。 */
      var onePass = track.scrollWidth;
      appendPass();
      track.classList.add("scroll");
      /* 一圈走的是「一份内容」的宽度（约每秒 60px，最少 10 秒）。
         appendPass 之后 scrollWidth 变成两份，这里要用复制前量到的值。 */
      track.style.setProperty("--dur",
        Math.max(10, Math.round(onePass / 60)) + "s");
    }
  }

  function showDetail(item) {
    var text = item.dataset.task + "：" + item.dataset.people;
    if (item.dataset.pending) text += "（" + item.dataset.pending + " 还没排人）";
    el.dutyDetail.textContent = text;
    el.dutyDetail.classList.add("show");
    clearTimeout(detailTimer);
    detailTimer = setTimeout(hideDetail, 10000);
  }

  function hideDetail() {
    if (el.dutyDetail) el.dutyDetail.classList.remove("show");
  }

  /* ---------- 主题 ---------- */
  function applyTheme(explicit) {
    /* explicit：刚从开关上算出来的值。不传就按存着的来（启动、导入时）。 */
    var t = (explicit || S.prefs().theme) === "dark" ? "dark" : "light";
    document.body.dataset.theme = t;
    applyDaylight(nowMinutes());
    /* 只改文字与提示，别动整块 innerHTML/textContent：
       按钮里除了字还有月亮/太阳两个图标（哪个显示由 CSS 按主题选），
       写 textContent 会把图标一起抹掉——0.5.1 真机反馈"深色前面没图案"。*/
    if (el.btnTheme) {
      var label = t === "dark" ? "浅色" : "深色";
      var span = el.btnTheme.querySelector ? el.btnTheme.querySelector(".mi-t") : null;
      if (span) span.textContent = label;
      else el.btnTheme.textContent = label;   /* 老构建副本没有 .mi-t 时兜底 */
      el.btnTheme.setAttribute("aria-label", "切换成" + label);
      el.btnTheme.title = "切换成" + label;
    }
  }

  /* ---------- 老师改过的文字 ----------
     只改"说什么"，不动"什么时候说"：提示语按时段名替换，
     准备清单按科目的 key 替换，其余规则仍由 rhythm.js 决定。
     传进来的 day 必须是可以就地改的副本（render 里保证）。
     提示语条目（真机反馈 2026-11-20）：字符串 = 每天这句；
     对象 = { default, days?: 哪几天显示, [星期几]: 覆盖文字 }，
     按今天解析出一句字符串再写进 b.tip，引擎不用知道这些。 */
  function tipTextFor(entry, weekday) {
    if (entry == null) return null;
    if (typeof entry === "string") return entry;
    var days = entry.days;
    if (days && days.length && days.indexOf(weekday) < 0) return "";
    var v = entry[String(weekday)];
    if (v == null || String(v).trim() === "") v = entry["default"];
    return v == null ? "" : String(v);
  }

  function applyTexts(day) {
    var T = S.texts ? S.texts() : null;
    if (!T) return;
    var tips = T.tips || {};
    var prep = T.prep || {};
    var weekday = day.weekday;
    if (!Object.keys(tips).length && !Object.keys(prep).length) return;

    (day.timeline || []).forEach(function (b) {
      if (b.name && tips[b.name] != null) {
        var t = tipTextFor(tips[b.name], weekday);
        if (t != null && t !== "") b.tip = t;
      }
      if (b.prep && b.prep.key && prep[b.prep.key] && prep[b.prep.key].length) {
        b.prep = { key: b.prep.key, level: b.prep.level, items: prep[b.prep.key].slice() };
      }
    });
  }

  /* PRR-01 BIZ-01：校时被拒必须在屏上留痕，不能让错误的时间/教师/课程
     静默显示一整天。不挡屏、不抢焦点，只是一行固定红条。 */
  function showClockWarn(msg) {
    if (typeof document === "undefined") return;
    var w = document.getElementById("clock-warn");
    if (!w) {
      w = document.createElement("div");
      w.id = "clock-warn";
      w.setAttribute("role", "status");
      w.style.cssText = "position:fixed;left:0;right:0;top:0;z-index:99999;"
        + "padding:1vmin 2vmin;background:#DE3B34;color:#fff;text-align:center;"
        + "font-size:2.4vmin;line-height:1.4;box-shadow:0 .3vmin 1.2vmin rgba(0,0,0,.35)";
      (document.body || document.documentElement).appendChild(w);
    }
    w.textContent = msg;
    w.hidden = !msg;
  }

  /* ---------- 主渲染 ---------- */
  function render() {
    if (!el.main) return;

    var cs = root.Clock && root.Clock.status ? root.Clock.status() : null;
    showClockWarn(cs && cs.rejected
      ? "时间异常：已使用本机时间，请核对电脑日期/时间后重启大屏（屏幕内容可能不准）"
      : "");

    /* 班名也会被配置向导 / 导入当场改掉，不能只在 boot 时写一次 */
    setText(el.cls, CFG.klass());

    var key = todayKey();
    /* 现算，不再从预生成的 days 里查：改作息、跨午夜都不需要重新打包 */
    var raw = RT ? RT.day(key) : null;
    var ov = S.getDayOverride(key);
    /* 传 content：调课改科目后按新科目重算准备清单，带的书跟着变 */
    var day = raw ? S.applyOverrides(raw, ov, RT ? RT.config().content : null) : null;
    /* applyOverrides 在没有覆盖时返回的是运行时缓存本身，不能就地改 */
    if (day && day === raw) day = S.clone(raw);
    if (day) applyTexts(day);
    var minutes = nowMinutes();

    applyDaylight(minutes);

    setText(el.clock, R.m2t(Math.floor(minutes)));
    if (el.sec) setText(el.sec, ":" + pad(Math.floor((minutes % 1) * 60)));
    setText(el.date, dateLabel(key));

    if (!day) {
      el.warn.classList.add("show");
      setText(el.warnTitle, RT && RT.ready() ? "今天算不出来（" + key + "）" : "还没有配置班级");
      el.warnText.innerHTML = RT && RT.ready()
        ? "配置里有读不通的地方，重新配置一遍试试。"
        : "还没有作息和课表。<br>点右下角「⋯ → 配置班级」。";
      setText(el.bandText, ""); setHeroText("");
      setText(el.heroSub, ""); setText(el.after, ""); el.chips.innerHTML = ""; el.duty.innerHTML = "";
      if (el.heroTask) el.heroTask.textContent = "";
      renderSticky("");
      return;
    }
    el.warn.classList.remove("show");

    var p = S.prefs();
    var mode = p.cdMode || "auto";
    var texts = S.texts ? S.texts() : {};
    var s = R.stateAt(day, minutes, { countdownMode: mode, texts: texts, prepLead: p.prepLead, cdPicks: cdPicks() });
    if (root.ClassBeatWeather && root.SmartConfig &&
        (root.SmartConfig.weather().enabled || root.ClassBeatWeather.isPreviewing())) {
      s.weatherTip = root.ClassBeatWeather.tipFor(day, s);
    }
    if (root.SmartEnv) root.SmartEnv.render(s);

    /* 老师发的临时通知分两级：普通提示只占一条，紧急占整个主区 */
    var notice = activeNotice(ov);
    var urgent = notice && notice.level === "urgent";

    var tone = s.tone;
    if (urgent) tone = "red";

    document.body.dataset.kind = s.kind;
    document.body.dataset.tone = tone;
    document.body.dataset.focus = urgent ? "alert" : s.focus;
    document.body.dataset.alert = urgent ? "1" : "0";
    document.body.dataset.settled = urgent && settled(notice) ? "1" : "0";

    var isTicker = !urgent && s.focus === "countdown" && !!s.timer;
    /* 倒计时用滚轮，数字自己动；sig 里不放秒数，否则每秒重播一次入场动画 */
    var sig = [s.kind, s.title, s.focus, isTicker ? "cd" : "", urgent ? 1 : 0,
               urgent ? notice.text : "", s.items.length, s.hints.length,
               s.note, (s.ruleTips || []).join("~"), s.weatherTip || "", s.range].join("|");

    /* 顶栏状态词 */
    var band = urgent ? "紧急通知" : bandText(s);
    setText(el.bandText, band);
    el.band.style.letterSpacing = urgent ? ".3em" : ".2em";

    /* 时段提示语贴右侧独立便利贴，和主视觉并排；不再垫在数字下方或上方。 */
    var stickyLines = stickyTip(s, urgent);
    var previewWeather = !!(root.ClassBeatWeather && root.ClassBeatWeather.isPreviewing() && s.weatherTip);
    if (previewWeather) {
      stickyLines = [s.weatherTip].concat(stickyLines.filter(function (line) { return line !== s.weatherTip; }));
    }
    if (el.stageStickyHead) {
      var onlyWeather = !!s.weatherTip && stickyLines.length === 1 && stickyLines[0] === s.weatherTip;
      setText(el.stageStickyHead, onlyWeather ? "天气提醒" : (previewWeather ? "课堂提醒" : "规则共创"));
    }
    renderSticky(stickyLines);

    /* 主视觉 */
    var main, sub, after, size, task = "", promoted = null;
    if (urgent) {
      main = notice.text;
      sub = "";
      after = "老师发出　" + (notice.at || "");
      size = textSize(main, 14, 40);
    } else if (isTicker) {
      main = s.timer;
      sub = s.nextLabel || "后上课";
      after = afterText(s);
      size = 20;
      /* 倒计时也把清单留在「还有几分钟」下面，别掉回底部小字 */
      promoted = prepLine(s);
      if (promoted) task = prepText(promoted);
    } else {
      main = s.title;
      sub = "";
      after = afterText(s);
      /* 便签占了一条，主视觉就让一点位置，别把卡片撑破 */
      size = notice ? textSize(main, 13, 17) : textSize(main, 16, 22);
      if (s.reading) {
        /* 晨间大字由老师填：短句一行，长句才折行，整体高度封顶 */
        size = readingSize(main, size, notice ? 17 : READING_H);
      } else {
        /* 课前准备：「准备好」跟标题同字号、紧贴下一行 */
        promoted = prepLine(s);
        if (promoted) {
          task = prepText(promoted);
          size = notice ? Math.min(size, 13) : adviceSize(main, task, size, 52);
        }
      }
    }

    if (isTicker) buildTicker(main);
    else setHeroText(main);

    setText(el.heroSub, sub);
    el.heroMain.style.fontSize = size + "vmin";
    if (el.heroTask) {
      el.heroTask.textContent = task;
      el.heroTask.style.fontSize = (isTicker && task ? 8 : size) + "vmin";
    }
    setText(el.after, after);

    /* 普通通知：贴在主区上方一条，不改主视觉 */
    renderNotice(notice && !urgent ? notice : null);

    /* 动作 / 用品：两行——先去做什么，再带什么。
       课间那行「准备好」已经提上去当第二主行，这里不再重复。 */
    renderChips(urgent ? [] : (s.lines || []).filter(function (l) {
      return l !== promoted;
    }));

    document.title = CFG.title({ urgent: urgent, title: s.title });

    buildSpine(day);
    paintSpine(minutes);

    /* 只有状态真的变了才播入场动画。每秒重播会让人分心 */
    if (sig !== lastSig) {
      lastSig = sig;
      if (!reduced()) {
        el.heroMain.classList.remove("enter");
        void el.heroMain.offsetWidth;
        el.heroMain.classList.add("enter");
        el.after.classList.remove("enter-d");
        void el.after.offsetWidth;
        el.after.classList.add("enter-d");
      }
    }

    renderDuty(day, minutes);
  }

  /* 清单项统一以一个句号收尾。老师录入时有人写有人不写，
     屏上混着两种会很毛躁；这里补齐，不去改原数据。 */
  function dot(t) {
    t = String(t == null ? "" : t).trim();
    if (!t) return t;
    return /[。！？.!?]$/.test(t) ? t : t + "。";
  }

  function renderChips(lines) {
    var sig = JSON.stringify(lines);
    if (el.chips.dataset.sig === sig) return;
    el.chips.dataset.sig = sig;
    el.chips.innerHTML = "";
    var k = 0;

    /* 「准备好」永远排在最后一行：课间先说喝水/上厕所，再列要带的东西。
       稳定排序，其余行（提醒、动作）保持原有先后。 */
    var ordered = (lines || []).slice().sort(function (a, b) {
      return (a.kind === "prep" ? 1 : 0) - (b.kind === "prep" ? 1 : 0);
    });

    ordered.forEach(function (line) {
      var row = document.createElement("div");
      row.className = line.kind === "prep" ? "prep-line"
        : (line.kind === "reminder" ? "reminder-line" : "chip-row");

      if (line.kind === "reminder") {
        var rl = document.createElement("span");
        rl.className = "rlabel";
        rl.textContent = line.label || "提醒事项";
        row.appendChild(rl);
        (line.items || []).forEach(function (text) {
          var r = document.createElement("span");
          r.className = "ritem";
          r.textContent = dot(text);
          row.appendChild(r);
        });
      } else if (line.kind === "prep") {
        var lb = document.createElement("span");
        lb.className = "plabel";
        lb.textContent = line.label || "准备好";
        row.appendChild(lb);
        (line.items || []).forEach(function (text) {
          var s = document.createElement("span");
          s.className = "pitem";
          s.style.setProperty("--d", (k++ * 55) + "ms");
          s.textContent = dot(text);
          row.appendChild(s);
        });
      } else {
        (line.items || []).forEach(function (text) {
          var n = document.createElement("span");
          n.className = "chip prep";
          n.style.setProperty("--d", (k++ * 55) + "ms");
          n.textContent = text;
          row.appendChild(n);
        });
      }

      el.chips.appendChild(row);
    });
  }

  /* 关闭当前通知：本地清掉，同时告诉服务端撤回，否则刷新又回来 */
  function dismissNotice() {
    try {
      S.patchDayOverride(todayKey(), { notice: null });
    } catch (e) {}
    if (root.Remote && root.Remote.retract) root.Remote.retract();
    lastSig = "";
    render();
  }

  /* 按住 0.9 秒才生效：单击无效，避免学生路过点掉老师的话 */
  function bindHold(node, fn) {
    var timer = 0;
    function stop() {
      if (timer) { clearTimeout(timer); timer = 0; }
      node.classList.remove("holding");
    }
    function down(e) {
      if (e && e.preventDefault) e.preventDefault();
      stop();
      node.classList.add("holding");
      timer = setTimeout(function () {
        timer = 0;
        node.classList.remove("holding");
        fn();
      }, 900);
    }
    node.addEventListener("pointerdown", down);
    node.addEventListener("pointerup", stop);
    node.addEventListener("pointerleave", stop);
    node.addEventListener("pointercancel", stop);
  }

  function renderNotice(notice) {
    var n = el.noticeBar;
    if (!notice) {
      if (n) n.remove();
      el.noticeBar = null;
      el.noticeText = null;
      return;
    }
    if (!n) {
      n = document.createElement("div");
      n.className = "notice-bar";

      var t = document.createElement("span");
      t.className = "notice-text";
      n.appendChild(t);
      el.noticeText = t;

      var x = document.createElement("button");
      x.type = "button";
      x.className = "notice-x";
      x.textContent = "×";
      x.setAttribute("aria-label", "按住关闭通知");
      bindHold(x, dismissNotice);
      n.appendChild(x);

      el.main.insertBefore(n, el.band.nextSibling);
      el.noticeBar = n;
    }
    var txt = "老师：" + notice.text;
    if (el.noticeText.textContent !== txt) el.noticeText.textContent = txt;
  }

  /* ---------- 手机消息弹窗 ----------
     只在"新消息刚到时"弹。刷新页面恢复的那条不弹——老师早上发的通知，
     中午开机不该再吓一次全班。 */
  var msgCloseTimer = 0;

  /* 字数越多，字号降一档。底宽 124vmin 大约一行放得下 14~26 个字，
     按视觉宽度算而不是按字符数，中英混排才不会估歪。 */
  function msgFont(text) {
    var w = weight(text);
    if (w <= 16) return 8;
    if (w <= 30) return 7;
    if (w <= 52) return 5.8;
    if (w <= 84) return 4.9;
    return 4.2;
  }

  function showMessage(notice) {
    if (!el.msgModal || !el.msgCard || !notice) return;
    var urgent = notice.level === "urgent";
    var wasOpen = el.msgModal.classList.contains("open");

    el.msgModal.dataset.level = urgent ? "urgent" : "normal";
    el.msgTitle.textContent = urgent ? "紧急通知" : "老师通知";
    el.msgTime.textContent = notice.at ? "老师发出 " + notice.at : "";
    el.msgBody.textContent = notice.text;
    el.msgBody.style.fontSize = msgFont(notice.text) + "vmin";

    clearTimeout(msgCloseTimer);
    el.msgModal.classList.add("open");
    el.msgModal.setAttribute("aria-hidden", "false");
    el.msgCard.dataset.expanded = "false";
    el.msgCard.style.height = "";

    /* 量出展开后的自然高度。宽高都要过渡，就不能写死高度：
       老师发的句子从四个字到四行都有，写死要么空一大片，要么把字裁掉。 */
    var h = 0;
    el.msgCard.classList.add("measure");
    if (el.msgContent && el.msgContent.getBoundingClientRect) {
      h = el.msgContent.getBoundingClientRect().height;
    }
    el.msgCard.classList.remove("measure");

    var vh = root.innerHeight || 800;
    if (!h) h = vh * .52;
    /* 卡片是 border-box，高度要连上下描边一起算，否则底部会被圆角裁掉一条 */
    var vmin = Math.min(root.innerWidth || 1280, vh) / 100;
    h = Math.min(h + 1.1 * vmin, vh * .8);

    /* 卡片已经在屏上（老师连发两条）：只换字和高度，不要从卡片再长一遍 */
    if (wasOpen) {
      el.msgCard.dataset.expanded = "true";
      el.msgCard.style.height = h + "px";
      return;
    }

    /* 量完立刻把宽度收回小卡状态，中间不能有过渡帧，否则会闪一下大卡 */
    el.msgCard.classList.add("pre");
    void el.msgCard.offsetWidth;
    el.msgCard.classList.remove("pre");

    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        if (!el.msgModal.classList.contains("open")) return;
        el.msgModal.classList.add("shown");
        el.msgCard.dataset.expanded = "true";
        el.msgCard.style.height = h + "px";
        try { el.msgClose.focus({ preventScroll: true }); } catch (e) {}
      });
    });
  }

  /* dismiss=true 表示老师主动关掉：连顶部便签一起撤，并告诉服务端，
     否则刷新一次又回来。服务撤回（clear）时只收卡片，不重复发请求。 */
  function hideMessage(dismiss) {
    if (!el.msgModal || !el.msgModal.classList.contains("open")) return;
    el.msgCard.dataset.expanded = "false";
    el.msgCard.style.height = "";
    el.msgModal.classList.remove("shown");
    clearTimeout(msgCloseTimer);
    msgCloseTimer = setTimeout(function () {
      el.msgModal.classList.remove("open");
      el.msgModal.setAttribute("aria-hidden", "true");
    }, 480);
    if (dismiss) dismissNotice();
  }

  /* ---------- 通知有效期 ---------- */
  function activeNotice(ov) {
    if (!ov || !ov.notice || !ov.notice.text) return null;
    var until = ov.notice.until;
    if (!until) return ov.notice;
    var now = R.m2t(Math.floor(nowMinutes()));
    if (until >= "00:00" && until < "06:00") return ov.notice;
    return now < until ? ov.notice : null;
  }

  function settled(notice) {
    if (!notice || !notice.createdAt) return false;
    var now = root.Clock ? root.Clock.nowMs() : Date.now();
    return now - notice.createdAt > 60000;
  }

  function reduced() {
    /* 只看老师自己按的开关，不问系统的 prefers-reduced-motion：一体机上
       Windows 动画常被省电策略或统一下发关着，跟着它走，屏上就一点动效
       都没有（0.5.20 在真机上就是这个结果）。 */
    return !!S.prefs().reduce;
  }

  /* ---------- 控制 ---------- */
  var MODES = ["auto", "all", "off"];
  var MODE_LABEL = { auto: "按推荐", all: "全部显示", off: "全部关闭" };

  /* 倒计时逐段选择：真机反馈 2026-11-20 ①——老师不懂「按推荐/全部显示/
     全部关闭」三档是什么意思，改成点图标弹窗：解释 + 直接勾选。 */
  var CD_KINDS = [
    { kind: "break",   label: "课间",           rec: true },
    { kind: "meal",    label: "午餐",           rec: true },
    { kind: "noon",    label: "午间",           rec: true },
    { kind: "action",  label: "活动",           rec: true },
    { kind: "reading", label: "晨间自主管理",   rec: false },
    { kind: "class",   label: "上课",           rec: false },
    { kind: "ritual",  label: "集会 / 眼保健操", rec: false },
    { kind: "after",   label: "课后服务",       rec: false }
  ];

  function cdPicks() {
    var p = S.prefs().cdPicks;
    return (p && typeof p === "object") ? p : null;
  }

  function openCdDialog() {
    if (!el.cdModal || !el.cdList) return;
    var picks = cdPicks();
    el.cdList.innerHTML = "";
    CD_KINDS.forEach(function (k) {
      var lab = document.createElement("label");
      if (k.rec) lab.className = "rec";
      var box = document.createElement("input");
      box.type = "checkbox";
      box.checked = picks ? !!picks[k.kind] : k.rec;
      box.addEventListener("change", function () {
        var next = Object.assign({}, cdPicks() || {});
        next[k.kind] = box.checked;
        S.setPref("cdPicks", next);
        paintControls();
        lastSig = "";
        render();
      });
      lab.appendChild(box);
      lab.appendChild(document.createTextNode(k.label));
      el.cdList.appendChild(lab);
    });
    el.cdModal.hidden = false;
  }
  function closeCdDialog() { if (el.cdModal) el.cdModal.hidden = true; }

  /* 动效开关这一格只画它自己，文案跟状态成对：关着的时候写「开启动效」，
     开着的时候写「关闭动效」，老师点之前就知道会变成什么。
     点的时候直接调它，不等整块 paintControls：整块里还有倒计时、主题这些
     控件，任何一个出错都会把这一格卡在旧字上，看起来像按钮坏了（真机反馈：
     点「关闭动效」那块字不动）。只改标签文字——按钮里还有图标，整块
     textContent 会把 svg 一起抹掉。 */
  function paintReduce(off) {
    if (!el.btnReduce) return;
    var label = el.btnReduce.querySelector(".mi-t");
    if (!label) return;
    label.textContent = off ? "开启动效" : "关闭动效";
    el.btnReduce.classList.toggle("on", !off);
  }

  function paintControls() {
    var p = S.prefs();
    /* 2026-11-20 图标化：倒计时按钮不再占文字，状态写进悬停提示 */
    /* 2026-11-20：倒计时改弹窗选择，不再三档循环；旧 cdMode 保留兼容 */
    var picks = cdPicks();
    var cdTip = picks ? "倒计时 · 已自定义" : "倒计时 · " + MODE_LABEL[p.cdMode || "auto"];
    el.btnCd.dataset.tip = cdTip;
    el.btnCd.setAttribute("aria-label", cdTip);
    el.btnCd.classList.toggle("on", !!picks || (p.cdMode || "auto") !== "auto");
    paintReduce(!!p.reduce);
    document.body.dataset.reduce = p.reduce ? "1" : "0";
    applyTheme();
  }

  function boot() {
    el = {
      cls: $("cls"), date: $("date"), clock: $("clock"), sec: $("sec"),
      main: $("main"), band: $("band"), bandText: $("bandText"),
      stageSticky: $("stageSticky"), stageStickyText: $("stageStickyText"),
      stageStickyHead: $("stageStickyHead"),
      spine: $("spine"), mark: null,
      heroMain: $("heroMain"), heroSub: $("heroSub"), heroTask: $("heroTask"),
      after: $("after"), chips: $("chips"), duty: $("duty"),
      dutyDetail: $("dutyDetail"),
      warn: $("warn"), warnTitle: $("warn-title"), warnText: $("warn-text"),
      corner: $("corner"), menu: $("menu"), btnCd: $("btn-cd"), btnFull: $("btn-full"),
      btnReduce: $("btn-reduce"), btnEdit: $("btn-edit"), btnGear: $("btn-gear"),
      btnRules: $("btn-rules"),
      btnTheme: $("btn-theme"), btnMin: $("btn-min"), btnExit: $("btn-exit"),
      exitModal: $("exitModal"), exitCancel: $("exitCancel"), exitGo: $("exitGo"),
      exitText: $("exitText"),
      guideModal: $("guideModal"),
      cbBook: $("cbBook"), cbLeft: $("cbLeft"), cbRight: $("cbRight"),
      cbLeaf: $("cbLeaf"), cbLeafFront: $("cbLeafFront"), cbLeafBack: $("cbLeafBack"),
      cbCorner: $("cbCorner"), cbCornerPrev: $("cbCornerPrev"),
      guideDots: $("guideDots"), guideSkip: $("guideSkip"),
      guideNext: $("guideNext"), guidePrev: $("guidePrev"),
      cdModal: $("cdModal"), cdList: $("cdList"), cdAuto: $("cdAuto"), cdDone: $("cdDone"),
      btnHelp: $("btn-help"),
      msgModal: $("msgModal"), msgCard: $("msgCard"), msgContent: $("msgContent"),
      msgBody: $("msgBody"), msgTitle: $("msgTitle"), msgTime: $("msgTime"),
      msgClose: $("msgClose"),
      noticeBar: null
    };

    /* 班级名来自数据，不在页面里写死 */
    if (el.cls) el.cls.textContent = CFG.klass();

    /* ?theme=dark 只是调试用，不写入偏好，免得把教室屏改花 */
    var pt = params.get("theme");
    if (pt === "dark" || pt === "light") document.body.dataset.theme = pt;

    /* ---------- 右下角：悬停展开，点击钉住 ----------
       · 鼠标停在⋯上 90ms 展开；离开后 200ms 收起（留出从⋯走到按钮的时间）
       · 点一下⋯固定展开，再点一下收起（触屏没有 hover，全靠这一路）
       · 视觉展开态只有一个 .show 类；.open 只表示"钉住不随鼠标收起"
       见 index.html 的「角落控制」段。 */
    var hot = false;          /* 鼠标是否还在这个角落 */
    var hotTimer = null;      /* 展开前的短暂延迟，划过去不会闪 */
    var leaveTimer = null;    /* 收起前的宽限 */
    var quietUntil = 0;       /* 这个时刻之前不再自动展开（刚点完按钮，鼠标还压在上面） */

    function menuIsOpen() { return el.corner.classList.contains("open"); }

    var cornerShown = false;
    function syncCorner() {
      var on = menuIsOpen() || hot;
      el.corner.classList.toggle("show", on);
      /* 菜单一露出来就回读窗口状态：全屏按钮的文字必须对应"这一刻"的真相，
         不能用 boot 时那次旧值（2026-12-06 复发根因①）。hover / 点击都覆盖，
         且只在 false→true 时读一次，鼠标划过不会反复打 IPC。 */
      if (on && !cornerShown) queryFull();
      cornerShown = on;
      if (el.btnGear) el.btnGear.setAttribute("aria-expanded", on ? "true" : "false");
    }

    function setHot(v) {
      if (hotTimer) { clearTimeout(hotTimer); hotTimer = null; }
      if (leaveTimer) { clearTimeout(leaveTimer); leaveTimer = null; }
      if (v) {
        if (Date.now() < quietUntil) return;
        hotTimer = setTimeout(function () {
          hotTimer = null;
          hot = true;
          syncCorner();
        }, 90);
      } else {
        hot = false;
        syncCorner();
      }
    }

    /* 从⋯走到浮层要跨过一点空隙，直接收起会闪，所以给 200ms 宽限 */
    function scheduleLeave() {
      if (leaveTimer) clearTimeout(leaveTimer);
      leaveTimer = setTimeout(function () { leaveTimer = null; setHot(false); }, 200);
    }

    function closeMenu() {
      el.corner.classList.remove("open");
      setHot(false);
    }

    if (el.btnGear) {
      el.btnGear.addEventListener("mouseenter", function () { setHot(true); });
      el.btnGear.addEventListener("mouseleave", function () { if (!menuIsOpen()) scheduleLeave(); });
      el.btnGear.addEventListener("click", function () {
        var willOpen = !menuIsOpen();
        el.corner.classList.toggle("open", willOpen);
        hot = willOpen;
        syncCorner();
      });
    }
    if (el.corner) {
      var toolsBox = el.corner.querySelector(".tools");
      [el.menu, toolsBox].forEach(function (box) {
        if (!box) return;
        box.addEventListener("mouseenter", function () { setHot(true); });
        box.addEventListener("mouseleave", function () { if (!menuIsOpen()) scheduleLeave(); });
      });
    }

    /* 菜单项点完就收起；点菜单外也收起（大屏上不留一堆敞开的控件） */
    if (el.menu) el.menu.addEventListener("click", function (e) {
      if (e.target && e.target.closest && e.target.closest("button")) {
        /* 鼠标还停在原处，别让 hover 立刻又把它弹开 */
        quietUntil = Date.now() + 420;
        closeMenu();
      }
    });
    document.addEventListener("click", function (e) {
      if (menuIsOpen() && !el.corner.contains(e.target)) closeMenu();
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && menuIsOpen()) closeMenu();
    });
    syncCorner();

    /* ---------- 最小化 / 退出：网页关不掉 kiosk 窗口，由本地服务出面 ---------- */
    function hasServer() {
      var loc = root.location || {};
      return loc.protocol === "http:" || loc.protocol === "https:";
    }

    if (el.btnMin) el.btnMin.addEventListener("click", function () {
      if (!hasServer() || !root.fetch) return;
      try { root.fetch("/api/screen/minimize", { method: "POST", headers: apiHeaders() }).catch(function () { }); } catch (e) { }
    });

    function openExit() {
      el.exitModal.hidden = false;
      el.exitGo.disabled = false;
      el.exitGo.textContent = "退出";
      el.exitText.innerHTML = "退出后大屏会关，手机也发不了消息。<br>要再打开，双击桌面上的 ClassBeat 图标就行。";
    }
    function closeExit() { if (el.exitModal) el.exitModal.hidden = true; }

    if (el.btnExit) el.btnExit.addEventListener("click", openExit);
    if (el.exitCancel) el.exitCancel.addEventListener("click", closeExit);
    if (el.exitModal) el.exitModal.addEventListener("click", function (e) {
      if (e.target === el.exitModal) closeExit();
    });

    if (el.exitGo) el.exitGo.addEventListener("click", function () {
      function fail(msg) {
        el.exitGo.disabled = false;
        el.exitGo.textContent = "退出";
        el.exitText.textContent = msg;
      }
      if (!hasServer() || !root.fetch) {
        fail("这个版本没有后台服务，直接关掉窗口就行。");
        return;
      }
      el.exitGo.disabled = true;
      el.exitGo.textContent = "正在退出…";
      try {
        root.fetch("/api/screen/exit", { method: "POST", headers: apiHeaders() })
          .then(function (res) { return res.json(); })
          .then(function (data) {
            if (data && data.ok) {
              /* 服务已认下退出请求：它会停掉自己，壳子收到退出标记后关窗、退进程 */
              el.exitText.textContent = "正在退出：窗口马上会自己关闭。";
            } else {
              fail("没退成功。右键托盘里的 ClassBeat 图标，选「退出 ClassBeat」。");
            }
          })
          .catch(function () { fail("没退成功。右键托盘里的 ClassBeat 图标，选「退出 ClassBeat」。"); });
      } catch (e) { fail("没退成功。右键托盘里的 ClassBeat 图标，选「退出 ClassBeat」。"); }
    });

    el.btnFull.addEventListener("click", function () {
      /* 单一事实来源：调用窗口级命令切换，回读真实状态后再回写按钮文字。
         连点两次是"退出→再进"，不再是"进→退"——因为起点状态取自窗口而非 DOM。
         跳转规则页只卸载 document，不动窗口全屏，因此不会再变小窗。 */
      var want = !fullOn;
      var p = tauriInvoke("screen_set_fullscreen", { on: want });
      if (p) {
        p.then(function (on) {
          if (typeof on !== "boolean") throw new Error("全屏状态无效");
          fullOn = on;
        }).catch(function () {
          domToggleFull();
          fullOn = !fullOn;
        }).then(function () { paintFull(); });
        return;
      }
      domToggleFull();
      fullOn = !fullOn;
      paintFull();
    });

    el.btnCd.addEventListener("click", function () {
      openCdDialog();
    });

    if (el.cdAuto) el.cdAuto.addEventListener("click", function () {
      S.setPref("cdPicks", null);
      paintControls();
      closeCdDialog();
      lastSig = "";
      render();
    });
    if (el.cdDone) el.cdDone.addEventListener("click", closeCdDialog);
    if (el.cdModal) el.cdModal.addEventListener("click", function (e) {
      if (e.target === el.cdModal) closeCdDialog();
    });

    el.btnReduce.addEventListener("click", function () {
      var off = !S.prefs().reduce;
      S.setPref("reduce", off);
      /* 先后顺序有讲究：paintControls 会按设置把整排重画一遍，它要是读到
         旧值就会把这一格盖回去。所以它画完，最后再按"这一下点了什么"咬一口，
         保证眼睛看到的跟手指点的一致。 */
      try {
        paintControls();
      } catch (e) {
        if (root.console && root.console.error) root.console.error(e);
      }
      paintReduce(off);
      document.body.dataset.reduce = off ? "1" : "0";
    });

    if (el.btnTheme) el.btnTheme.addEventListener("click", function () {
      var next = S.prefs().theme === "dark" ? "light" : "dark";
      S.setPref("theme", next);
      /* 按刚算出来的值上色，不等回读：回读要是旧值，点了就跟没点一样 */
      applyTheme(next);
      try { paintControls(); } catch (e) {
        if (root.console && root.console.error) root.console.error(e);
      }
      applyTheme(next);
    });

    el.btnEdit.addEventListener("click", function () {
      /* 编辑时先停下演练，否则屏上时间还在自己走，改完看不出改的是哪一刻 */
      if (root.Demo) root.Demo.pause();
      if (root.Edit) root.Edit.open();
    });

    /* 班级规则共创实验室：独立功能页，不加载大屏脚本。教师点开时暂停演练。
       2026-12-06 复发根因②：整页导航会退 DOM 全屏、把宿主窗口打回建窗尺寸。
       跳转前记住窗口真实全屏状态，规则页加载后据此恢复——不再只靠注释声称
       "跳转不动窗口全屏"。 */
    if (el.btnRules) el.btnRules.addEventListener("click", function () {
      if (root.Demo) root.Demo.pause();
      var go = function () { root.location.href = "class-rules/index.html"; };
      var remember = function (on) {
        try {
          if (root.sessionStorage) root.sessionStorage.setItem("classbeat.fullBeforeRules", on ? "1" : "0");
        } catch (e) { }
        go();
      };
      var p = tauriInvoke("screen_fullscreen_state");
      if (p && typeof p.then === "function") p.then(remember).catch(function () { remember(fullOn === true); });
      else remember(fullOn === true);
    });

    /* 弹窗关闭：同样按住才生效，学生乱点关不掉 */
    if (el.msgClose) bindHold(el.msgClose, function () { hideMessage(true); });
    document.addEventListener("keydown", function (e) {
      if (e.key !== "Escape") return;
      if (el.exitModal && !el.exitModal.hidden) { closeExit(); return; }
      if (el.guideModal && !el.guideModal.hidden) { closeGuide(true); return; }
      if (el.cdModal && !el.cdModal.hidden) { closeCdDialog(); return; }
      if (menuIsOpen()) { closeMenu(); return; }
      if (el.msgModal && el.msgModal.classList.contains("open")) hideMessage(true);
    });

    /* ---------- 首次引导：一本左右摊开的说明书 ----------
       翻开后左右两页同时摊开；翻页只有一张叶子绕中缝旋转，
       正反面交替可见。所有翻页共用进度变量 p ∈ [0,1] 与同一个
       renderFlip()，点击、拖动、书角走的是同一条渲染路径。 */
    var GUIDE_KEY = "cb-guide-v1";
    var ICONS = {
      clock: '<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="32" cy="32" r="23"/><path d="M32 17v16l11 7"/></svg>',
      grid: '<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linejoin="round"><rect x="9" y="9" width="20" height="20" rx="5"/><rect x="35" y="9" width="20" height="20" rx="5"/><rect x="9" y="35" width="20" height="20" rx="5"/><rect x="35" y="35" width="20" height="20" rx="5"/></svg>',
      more: '<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linejoin="round"><rect x="7" y="18" width="50" height="28" rx="11"/><circle cx="22" cy="32" r="2.8" fill="currentColor" stroke="none"/><circle cx="32" cy="32" r="2.8" fill="currentColor" stroke="none"/><circle cx="42" cy="32" r="2.8" fill="currentColor" stroke="none"/></svg>',
      phone: '<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"><rect x="19" y="5" width="26" height="54" rx="6"/><path d="M27 12h10"/><rect x="25" y="24" width="6" height="6"/><rect x="34" y="24" width="5" height="5"/><rect x="25" y="33" width="5" height="5"/><path d="M34 43h5"/></svg>'
    };
    var PAGES = [
      { kind: "front" },
      { no: 1, tag: "它会自己走", icon: "clock",
        title: "这块屏自己会走",
        desc: "上课、课间、眼保健操、值日都按班里的作息表自动切换，平时不用管它。",
        note: "只有要改课表、值日或名单时，才需要打开编辑。" },
      { no: 2, tag: "右下角", icon: "grid",
        title: "右下角四个图标",
        desc: "深色、全屏、倒计时、编辑。把鼠标停在图标上会显示名字。",
        note: "触屏直接点；倒计时按需勾选。" },
      { no: 3, tag: "更多菜单", icon: "more",
        title: "「⋯」菜单收着别的",
        desc: "手机、演练、更新、配置班级、帮助，还有最小化和退出。",
        note: "找不到功能先看这里；最小化会收到任务栏。" },
      { no: 4, tag: "手机", icon: "phone",
        title: "手机也能发消息上屏",
        desc: "「⋯」菜单 →「手机」，用手机扫二维码就行。想再看一遍，点「使用帮助」。",
        note: "临时通知、表扬和提醒，都可以这样发上来。" },
      { kind: "back" }
    ];
    /* 双页摊开：每个跨页同时显示 PAGES 里的两页 */
    var SPREADS = [[0, 1], [2, 3], [4, 5]];
    var spreadIdx = 0;
    var guideReady = !!(el.guideModal && el.cbBook && el.cbLeft
      && el.cbRight && el.cbLeaf && el.guideNext && el.guidePrev && el.guideSkip);

    var coverStage = null, cover = null, coverTimer = null;
    var flipState = null, flipRaf = 0, flipWatch = 0, dragStart = null;
    var closing = false, closeDone = false;
    var dustEl = null, shutTimer2 = 0, shutTimer3 = 0, dustTimer = 0;

    /* 说明书动不动，只看老师自己按过「⋯ → 动效」那个开关。
       系统级的 prefers-reduced-motion 不能用来判断：教室里的一体机为省电、被组策略
       管着、或者走远程桌面，Windows 动画往往是关的，媒体查询一直是 reduce——
       0.5.20 在真机上就是这个结果：书直接摊成两页，封面、翻页、化屑全没有。
       没按过开关的机器一律当作要动。 */
    function gmMotionOff() {
      var p = (S && S.prefs && S.prefs()) || {};
      return !!(p.reduce && p.reduceChosen);
    }

    function frontHTML() {
      return '<div class="cb-inner cb-inner-front">'
        + '<div class="cb-kicker">CLASSBEAT · 使用说明</div>'
        + '<div class="cb-big">这块屏，<br>讲给你听</div>'
        + '<div class="cb-rule"></div>'
        + '<p class="cb-desc">从右页开始，一页一页往后翻。左右两页摊开慢慢看，看完合上就能上课。</p>'
        + '<ol class="cb-toc"><li>它会自己走</li><li>右下角四个图标</li>'
        + '<li>「⋯」菜单里还有什么</li><li>手机发消息上屏</li></ol>'
        + '<div class="cb-foot">翻开下一页 →</div></div>';
    }
    function backHTML() {
      return '<div class="cb-inner cb-inner-back">'
        + '<div class="cb-kicker">最后一页</div>'
        + '<div class="cb-big">可以上课了</div>'
        + '<div class="cb-rule"></div>'
        + '<p class="cb-desc">四条都记住了吗？忘了也没关系，随时点右下角「⋯」→「使用帮助」再看一遍。</p>'
        + '<div class="cb-note">合上说明书，大屏就接着按作息表自己走。</div>'
        + '<div class="cb-foot">ClassBeat · 班级节律屏</div></div>';
    }
    function stepHTML(pg) {
      return '<div class="cb-inner">'
        + '<div class="cb-head"><span>' + pg.tag + '</span>'
        + '<span class="cb-folio">' + ("0" + pg.no) + '</span></div>'
        + '<div class="cb-art">' + ICONS[pg.icon] + '</div>'
        + '<h3 class="cb-title">' + pg.title + '</h3>'
        + '<p class="cb-desc">' + pg.desc + '</p>'
        + '<div class="cb-note">' + pg.note + '</div>'
        + '<div class="cb-foot">ClassBeat · 使用说明</div></div>';
    }
    function pageHTML(idx) {
      var pg = PAGES[idx];
      if (pg.kind === "front") return frontHTML();
      if (pg.kind === "back") return backHTML();
      return stepHTML(pg);
    }

    function paintSpread() {
      if (!guideReady) return;
      var sp = SPREADS[spreadIdx];
      el.cbLeft.innerHTML = pageHTML(sp[0]);
      el.cbRight.innerHTML = pageHTML(sp[1]);
      var dots = "";
      for (var i = 0; i < SPREADS.length; i++) {
        dots += '<i class="' + (i === spreadIdx ? "on" : "") + '" data-spread="' + i + '"></i>';
      }
      el.guideDots.innerHTML = dots;
      Array.prototype.forEach.call(el.guideDots.querySelectorAll("i"), function (d) {
        d.addEventListener("click", function () {
          goSpread(parseInt(d.getAttribute("data-spread"), 10));
        });
      });
      el.guidePrev.disabled = spreadIdx === 0;
      /* 第一页没有上一页，左角收起；最后一页的右角仍在（点了是“合上说明书”） */
      if (el.cbCornerPrev) el.cbCornerPrev.classList.toggle("off", spreadIdx === 0);
      el.guideNext.textContent = spreadIdx === SPREADS.length - 1 ? "开始使用" : "下一页";
    }

    /* 统一进度变量：p=0 未翻，p=1 翻完；弯曲与阴影都按 sin(πp) 变化 */
    function ease(p) { return p < .5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2; }
    function renderFlip(p) {
      if (!flipState) return;
      flipState.p = p;
      var e = ease(p), bend = Math.sin(Math.PI * p);
      var ang = flipState.dir > 0 ? -180 * e : 180 * e;
      el.cbLeaf.style.transform = "rotateY(" + ang.toFixed(2) + "deg) rotateX("
        + (bend * 2.4).toFixed(2) + "deg) scaleX(" + (1 - bend * .035).toFixed(3) + ")";
      el.cbLeaf.style.setProperty("--bend", bend.toFixed(3));
      el.cbBook.style.setProperty("--bend", bend.toFixed(3));
    }
    function setupFlip(target) {
      var dir = target > spreadIdx ? 1 : -1;
      var cur = SPREADS[spreadIdx], nxt = SPREADS[target];
      var frontIdx = dir > 0 ? cur[1] : cur[0];
      var backIdx = dir > 0 ? nxt[0] : nxt[1];
      /* 翻页途中就先把被揭开的底层页换成新内容，避免翻完闪烁 */
      if (dir > 0) el.cbRight.innerHTML = pageHTML(nxt[1]);
      else el.cbLeft.innerHTML = pageHTML(nxt[0]);
      el.cbLeafFront.innerHTML = pageHTML(frontIdx);
      el.cbLeafBack.innerHTML = pageHTML(backIdx);
      el.cbLeaf.style.left = dir > 0 ? "50%" : "0";
      el.cbLeaf.style.display = "block";
      el.cbLeaf.style.transformOrigin = dir > 0 ? "left center" : "right center";
      el.cbLeafFront.style.borderRadius = dir > 0 ? "0 1.4vmin 1.4vmin 0" : "1.4vmin 0 0 1.4vmin";
      el.cbLeafBack.style.borderRadius = dir > 0 ? "1.4vmin 0 0 1.4vmin" : "0 1.4vmin 1.4vmin 0";
      /* 正面总是右页版式、背面总是左页版式（往前翻时互换） */
      el.cbLeafFront.style.padding = dir > 0 ? "4.2vmin 4.4vmin 4.2vmin 6.4vmin" : "4.2vmin 6.4vmin 4.2vmin 4.4vmin";
      el.cbLeafBack.style.padding = dir > 0 ? "4.2vmin 6.4vmin 4.2vmin 4.4vmin" : "4.2vmin 4.4vmin 4.2vmin 6.4vmin";
      flipState = { dir: dir, from: spreadIdx, to: target, p: 0, dragging: false };
      renderFlip(0);
    }
    function animateFlip(goal, done, speed) {
      cancelAnimationFrame(flipRaf);
      clearTimeout(flipWatch);
      var from = flipState.p, t0 = null
        , dur = speed || Math.max(240, 820 * Math.abs(goal - from));
      var finished = false;
      function finish() {
        if (finished) return;
        finished = true;
        clearTimeout(flipWatch);
        done();
      }
      function step(ts) {
        if (finished) return;
        if (t0 === null) t0 = ts;
        var k = Math.min(1, (ts - t0) / dur);
        renderFlip(from + (goal - from) * k);
        if (k < 1) flipRaf = requestAnimationFrame(step);
        else finish();
      }
      /* 动画帧被节流时兜底收尾，避免翻页卡在半路 */
      flipWatch = setTimeout(function () {
        if (!finished) { renderFlip(goal); finish(); }
      }, dur + 500);
      flipRaf = requestAnimationFrame(step);
    }
    function resetLeaf() {
      el.cbLeaf.style.display = "none";
      el.cbLeaf.style.transform = "none";
      el.cbLeaf.style.setProperty("--bend", "0");
      el.cbBook.style.setProperty("--bend", "0");
    }
    function commitFlip() {
      if (!flipState) return;
      spreadIdx = flipState.to;
      flipState = null;
      resetLeaf();
      paintSpread();
    }
    function cancelFlip() {
      cancelAnimationFrame(flipRaf);
      clearTimeout(flipWatch);
      flipState = null;
      dragStart = null;
      resetLeaf();
      paintSpread();
    }
    function goSpread(target) {
      if (closing || flipState || target === spreadIdx || target < 0 || target >= SPREADS.length) return;
      if (gmMotionOff()) { spreadIdx = target; paintSpread(); return; }
      setupFlip(target);
      animateFlip(1, commitFlip);
    }

    /* ---------- 合上：最后一页翻过去 → 纸页化成细屑 → 封面落下 ----------
     * 直接隐藏页面会“啪”一下消失，所以拆成三步：
     * 1) 把当前右页当最后一页，绕书脊翻到左页上，底下是空白纸；
     * 2) 翻到一半时纸页开始淡出，同时从纸面撒出细屑往上飘；
     * 3) 纸页散尽露出书壳，封面再合上并轻轻回弹，最后整层淡出。 */
    function blankHTML() {
      return '<div class="cb-inner cb-inner-blank"></div>';
    }
    function setupShut() {
      var cur = SPREADS[spreadIdx];
      el.cbRight.innerHTML = blankHTML();
      el.cbLeafFront.innerHTML = pageHTML(cur[1]);
      el.cbLeafBack.innerHTML = blankHTML();
      el.cbLeaf.style.left = "50%";
      el.cbLeaf.style.display = "block";
      el.cbLeaf.style.transformOrigin = "left center";
      el.cbLeafFront.style.borderRadius = "0 1.4vmin 1.4vmin 0";
      el.cbLeafBack.style.borderRadius = "1.4vmin 0 0 1.4vmin";
      el.cbLeafFront.style.padding = "4.2vmin 4.4vmin 4.2vmin 6.4vmin";
      el.cbLeafBack.style.padding = "4.2vmin 6.4vmin 4.2vmin 4.4vmin";
      flipState = { dir: 1, from: spreadIdx, to: spreadIdx, p: 0, dragging: false, shut: true };
      renderFlip(0);
    }
    /* 纸屑：位置、大小、颜色、飘向都随机，只动 transform/opacity */
    function spawnDust() {
      if (dustEl) return;
      dustEl = document.createElement("div");
      dustEl.className = "cb-dust";
      var palette = ["#FFF8E7", "#FBF3DF", "#F1E3C6", "#E7D5B0", "#FFD64F"];
      var html = '<div class="cb-dust-cloud"></div>';
      for (var i = 0; i < 88; i++) {
        /* 三成是明显的纸片，其余是细屑，大小拉开才有层次 */
        var w = Math.random() < .3 ? (.85 + Math.random() * .95) : (.3 + Math.random() * .55);
        var h = w * (.6 + Math.random() * .7);
        html += '<i style="--x:' + (3 + Math.random() * 94).toFixed(1)
          + '%;--y:' + (4 + Math.random() * 92).toFixed(1)
          + '%;--w:' + w.toFixed(2) + 'vmin;--h:' + h.toFixed(2) + 'vmin;--dx:'
          + ((Math.random() - .5) * 34).toFixed(1) + 'vmin;--dy:'
          + (-6 - Math.random() * 26).toFixed(1) + 'vmin;--rz:'
          + ((Math.random() - .5) * 280).toFixed(0) + 'deg;--sc:'
          + (.28 + Math.random() * .82).toFixed(2) + ';--d:'
          + (Math.random() * .34).toFixed(2) + 's;--dur:'
          + (.72 + Math.random() * .72).toFixed(2) + 's;--c:'
          + palette[(Math.random() * palette.length) | 0] + '"></i>';
      }
      dustEl.innerHTML = html;
      el.cbBook.appendChild(dustEl);
      dustTimer = setTimeout(function () {
        if (dustEl && dustEl.parentNode) dustEl.parentNode.removeChild(dustEl);
        dustEl = null;
      }, 2400);
    }
    function playShut(quick) {
      clearTimeout(coverTimer);
      el.guideModal.classList.add("book-closing");
      setupShut();
      var flipMs = quick ? 360 : 480;
      /* 最后一页落定的一刻：抽掉叶子、两侧换成空白纸，纸面接着散成细屑，
         细屑飘完书壳直接淡出——不再把封面翻回来 */
      animateFlip(1, function () {
        flipState = null;
        resetLeaf();
        el.cbLeft.innerHTML = blankHTML();
        el.cbRight.innerHTML = blankHTML();
        el.guideModal.classList.add("book-dusting");
        spawnDust();
        shutTimer2 = setTimeout(shutOut, quick ? 400 : 470);
      }, flipMs);
    }

    /* 拖动翻页与点击翻页共用 renderFlip，只是进度来源不同 */
    function onDown(e) {
      if (closing || flipState || el.guideModal.hidden) return;
      /* 书角按钮有自己的点击翻页，不进入拖动流程 */
      if (e.target === el.cbCorner || e.target === el.cbCornerPrev) return;
      var r = el.cbBook.getBoundingClientRect();
      var x = e.clientX - r.left, y = e.clientY - r.top;
      if (y < 0 || y > r.height || x < 0 || x > r.width) return;
      var dir = x > r.width / 2 ? 1 : -1;
      var target = spreadIdx + dir;
      if (target < 0 || target >= SPREADS.length) return;
      setupFlip(target);
      flipState.dragging = true;
      dragStart = { x: e.clientX, w: r.width / 2 };
      if (el.cbBook.setPointerCapture) {
        try { el.cbBook.setPointerCapture(e.pointerId); } catch (err) { }
      }
      e.preventDefault();
    }
    /* 鼠标靠近书角时先翘一下，告诉老师“这里能翻”，点下去才开始翻 */
    function curlAt(e) {
      var r = el.cbBook.getBoundingClientRect();
      var x = e.clientX - r.left, y = e.clientY - r.top;
      var inBand = x >= 0 && x <= r.width && y >= r.height * .76 && y <= r.height;
      var edge = r.width * .16;
      if (el.cbCorner) el.cbCorner.classList.toggle("curl", inBand && r.width - x < edge);
      if (el.cbCornerPrev) {
        el.cbCornerPrev.classList.toggle("curl", inBand && x < edge && spreadIdx > 0);
      }
    }
    function onMove(e) {
      if (flipState && flipState.dragging && dragStart) {
        var dx = e.clientX - dragStart.x;
        var p = flipState.dir > 0 ? -dx / dragStart.w : dx / dragStart.w;
        renderFlip(Math.max(0, Math.min(1, p)));
        return;
      }
      if (el.guideModal.hidden || flipState || !el.cbCorner) return;
      curlAt(e);
    }
    function onUp() {
      if (!flipState || !flipState.dragging) return;
      flipState.dragging = false;
      dragStart = null;
      if (flipState.p >= .4) animateFlip(1, commitFlip);
      else animateFlip(0, cancelFlip);
    }

    function ensureCover() {
      if (coverStage) return coverStage;
      coverStage = document.createElement("div");
      coverStage.className = "cb-cover-stage";
      cover = document.createElement("div");
      cover.className = "cb-cover";
      var face = document.createElement("div");
      face.className = "cb-cover-face";
      face.innerHTML = '<div class="cb-cover-tag">说明书</div>'
        + '<div class="cb-cover-kicker">班级节律屏</div>'
        + '<div class="cb-cover-title">使用说明</div>'
        + '<div class="cb-cover-sub">两页摊开，慢慢看；合上，就回到大屏。</div>';
      var back = document.createElement("div");
      back.className = "cb-cover-back";
      back.innerHTML = frontHTML();
      cover.appendChild(face);
      cover.appendChild(back);
      coverStage.appendChild(cover);
      el.guideModal.appendChild(coverStage);
      return coverStage;
    }
    /* 开场：合着的书淡入落定 → 封面绕书脊掀开 → 收起封面层，露出真正的双页。
       封面背面印的就是扉页，所以收起的一瞬间与左页完全重合，不会闪。 */
    function playCoverOpen() {
      clearTimeout(coverTimer);
      var st = ensureCover();
      var r = el.cbBook.getBoundingClientRect();
      cover.style.left = (r.left + r.width / 2) + "px";
      cover.style.top = r.top + "px";
      cover.style.width = (r.width / 2) + "px";
      cover.style.height = r.height + "px";
      st.classList.remove("opening");
      void st.offsetWidth;
      st.style.display = "block";
      el.guideModal.classList.add("book-opening");
      st.classList.add("opening");
      coverTimer = setTimeout(function () {
        st.style.display = "none";
        st.classList.remove("opening");
        el.guideModal.classList.remove("book-opening");
      }, 1450);
    }
    /* 封面落定后整层淡出，避免硬切回大屏 */
    function shutOut() {
      el.guideModal.classList.add("book-out");
      shutTimer3 = setTimeout(function () { finishClose(closeDone); }, 250);
    }
    function finishClose(done) {
      clearTimeout(coverTimer);
      clearTimeout(shutTimer2);
      clearTimeout(shutTimer3);
      clearTimeout(dustTimer);
      cancelAnimationFrame(flipRaf);
      clearTimeout(flipWatch);
      if (dustEl && dustEl.parentNode) dustEl.parentNode.removeChild(dustEl);
      dustEl = null;
      flipState = null;
      dragStart = null;
      resetLeaf();
      if (coverStage) {
        coverStage.style.display = "none";
        coverStage.classList.remove("opening");
      }
      el.guideModal.hidden = true;
      el.guideModal.classList.remove("book-opening", "book-closing", "book-dusting", "book-out");
      closing = false;
      if (done) { try { root.localStorage.setItem(GUIDE_KEY, "1"); } catch (e) { } }
    }
    function openGuide() {
      /* 上一次合书的定时器还没走完就又被叫出来：先清掉，否则它会把刚摊开的书合上 */
      clearTimeout(shutTimer2);
      clearTimeout(shutTimer3);
      clearTimeout(coverTimer);
      spreadIdx = 0;
      closing = false;
      closeDone = false;
      el.guideModal.classList.remove("book-opening", "book-closing", "book-dusting", "book-out");
      /* 上次开场的封面动画如果被打断（定时器清掉了），这一层会留在屏幕上并遮住左页 */
      if (coverStage) { coverStage.style.display = "none"; coverStage.classList.remove("opening"); }
      cancelFlip();
      paintSpread();
      el.guideModal.hidden = false;
      /* 老师主动关了动效才挂 no-motion，让 CSS 收起封面层和纸屑 */
      el.guideModal.classList.toggle("no-motion", gmMotionOff());
      if (!gmMotionOff()) playCoverOpen();
    }
    function closeGuide(done, quick) {
      if (closing) return;
      if (gmMotionOff()) { finishClose(done); return; }
      closing = true;
      closeDone = !!done;
      playShut(!!quick);
    }

    if (guideReady) {
      el.cbBook.addEventListener("pointerdown", onDown);
      root.addEventListener("pointermove", onMove);
      root.addEventListener("pointerup", onUp);
      root.addEventListener("pointercancel", onUp);
      if (el.cbCorner) el.cbCorner.addEventListener("click", function () {
        if (spreadIdx < SPREADS.length - 1) goSpread(spreadIdx + 1);
        else closeGuide(true);
      });
      if (el.cbCornerPrev) el.cbCornerPrev.addEventListener("click", function () {
        if (spreadIdx > 0) goSpread(spreadIdx - 1);
      });
      el.guideNext.addEventListener("click", function () {
        if (spreadIdx < SPREADS.length - 1) goSpread(spreadIdx + 1);
        else closeGuide(true);
      });
      el.guidePrev.addEventListener("click", function () { goSpread(spreadIdx - 1); });
      el.guideSkip.addEventListener("click", function () { closeGuide(true, true); });
      document.addEventListener("keydown", function (e) {
        if (el.guideModal.hidden || closing) return;
        if (e.key === "ArrowRight" || e.key === "PageDown") goSpread(spreadIdx + 1);
        else if (e.key === "ArrowLeft" || e.key === "PageUp") goSpread(spreadIdx - 1);
      });
    }

    var needGuide = guideReady;
    try { needGuide = guideReady && !root.localStorage.getItem(GUIDE_KEY); } catch (e) { }
    if (needGuide) openGuide();

    /* ---------- 使用帮助 ----------
       「⋯」→「使用帮助」翻开的就是刚进程序时那本说明书：封面重新掀开，
       一页页可以再看一遍。不再单独维护一份文字说明，免得两处说法渐渐对不上。 */
    function openHelp() {
      if (!guideReady) return;
      closeMenu();
      openGuide();
    }
    if (el.btnHelp) el.btnHelp.addEventListener("click", openHelp);

    paintControls();
    if (pt) document.body.dataset.theme = pt;

    /* 启动回读全屏真实状态：优先问窗口层（Tauri），拿不到/被拒/超时才退回 DOM。
       fullscreenchange 也走同一条回读链：桌面版先问窗口层，不会被 DOM 事件带偏；
       单文件版没有 IPC，则靠 DOM 事件更新。 */
    queryFull();
    document.addEventListener("fullscreenchange", function () { queryFull(); });

    render();
    setInterval(render, 1000);
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) { lastSig = ""; render(); }
    });
  }

  root.Screen = {
    render: render, todayKey: todayKey, nowMinutes: nowMinutes,
    boot: boot, applyTheme: applyTheme,
    showMessage: showMessage, hideMessage: hideMessage
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})(window);
