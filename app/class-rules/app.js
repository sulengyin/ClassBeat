/* 班级规则共创实验室 · 交互控制（阶段 C 业务逻辑 + BYOK AI）
   AI 调用与兜底由 ai.js 负责；本文件管流程、录入、修订、确认、复制。
   透明性硬要求：学生原话 / AI 归纳 / AI 建议三分；实时 AI / 预置结果明确标注。 */
(function (root) {
  "use strict";

  var AI = root.ClassRulesAI;
  var $ = function (id) { return document.getElementById(id); };
  var pages = [].slice.call(document.querySelectorAll(".page"));
  var titles = pages.map(function (p) { return p.getAttribute("data-title") || ""; });

  var state = {
    page: 0,
    animating: false,
    opinions: [],
    categories: [],
    analysis: null,
    plans: [],
    meta: null,
    analyzing: false,
    selectedPlan: null,
    clauses: [],
    draft: [],
    confirmed: false,
    /* 第 6 页「按条件出示」：AI 解析出的草稿，确认前不写任何数据 */
    ruleDrafts: [],
    ruleMeta: null,
    ai: { endpoint: "", key: "", enabled: false, model: "" }
  };

  /* ---------- 工具 ---------- */
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function uid() { return "o" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

  /* ---------- 流程草稿：每个环节都能存，中途关掉下次接着填 ----------
     独立 localStorage 键，不碰 Store 的 texts/config，避免覆盖大屏文案。
     存储写不进去时（配额满 / 只读）留内存兜底，保证本次会话仍能恢复。 */
  var LAB_DRAFT_KEY = "classbeat.lab.draft.v1";
  var HISTORY_KEY = "classbeat.lab.draft.history.v1";
  var HISTORY_MAX = 10;
  var draftMem = null;
  var draftHist = null;
  var autoSaveTimer = null;

  function readHistory() {
    if (draftHist) return draftHist;
    try {
      var raw = root.localStorage && root.localStorage.getItem(HISTORY_KEY);
      var v = raw ? JSON.parse(raw) : [];
      return Array.isArray(v) ? v : [];
    } catch (e) { return []; }
  }
  function writeHistory(list) {
    draftHist = list;
    try {
      if (root.localStorage) root.localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
    } catch (e) { /* 内存兜底 */ }
  }
  /* 内容签名：内容没变就不重复留快照，避免每次防抖都堆一条 */
  function draftSig(d) {
    try {
      return JSON.stringify({
        page: d.page, opinions: d.opinions, analysis: d.analysis, plans: d.plans,
        meta: d.meta, selectedPlan: d.selectedPlan, clauses: d.clauses,
        draft: d.draft, confirmed: d.confirmed, ruleDrafts: d.ruleDrafts,
        ruleMeta: d.ruleMeta, pending: d.pending
      });
    } catch (e) { return String(d.savedAt); }
  }
  function appendHistory(d) {
    var list = readHistory().slice();
    var sig = draftSig(d);
    if (list.length && list[0].sig === sig) return;
    list.unshift({ id: uid(), savedAt: d.savedAt, sig: sig, draft: d });
    writeHistory(list.slice(0, HISTORY_MAX));
  }

  function readDraft() {
    if (draftMem) return draftMem;
    try {
      var raw = root.localStorage && root.localStorage.getItem(LAB_DRAFT_KEY);
      if (!raw) return null;
      var v = JSON.parse(raw);
      return (v && v.version === 1 && typeof v === "object") ? v : null;
    } catch (e) { return null; }
  }
  function writeDraft(v) {
    draftMem = v;
    try {
      if (root.localStorage) root.localStorage.setItem(LAB_DRAFT_KEY, JSON.stringify(v));
    } catch (e) { /* 存不进去也留在内存里，本次会话内仍可恢复 */ }
  }
  function pendingInputs() {
    return {
      opinion: ($("opinion-input") && $("opinion-input").value) || "",
      rule: ($("rule-input") && $("rule-input").value) || ""
    };
  }
  function saveLabDraft(quiet) {
    /* 整份深拷贝：直接存 state 引用会被后续编辑改写，旧快照/内存兜底都会
       跟着变，恢复出来就不是当时那份了。 */
    var d = JSON.parse(JSON.stringify({
      version: 1,
      savedAt: new Date().toISOString(),
      page: state.page,
      opinions: state.opinions,
      categories: state.categories,
      analysis: state.analysis,
      plans: state.plans,
      meta: state.meta,
      selectedPlan: state.selectedPlan,
      clauses: state.clauses,
      draft: state.draft,
      confirmed: state.confirmed,
      ruleDrafts: state.ruleDrafts,
      ruleMeta: state.ruleMeta,
      pending: pendingInputs()
    }));
    writeDraft(d);
    appendHistory(d);
    var when = new Date(d.savedAt);
    var hh = (when.getHours() < 10 ? "0" : "") + when.getHours();
    var mm = (when.getMinutes() < 10 ? "0" : "") + when.getMinutes();
    var chip = $("lab-save-chip");
    if (chip) chip.textContent = "已保存 " + hh + ":" + mm;
    if (!quiet) {
      [].slice.call(document.querySelectorAll(".save-page")).forEach(function (b) {
        b.textContent = "已保存 ✓";
        b.title = d.savedAt;
        if (b._saveTimer) clearTimeout(b._saveTimer);
        b._saveTimer = setTimeout(function () { b.textContent = "保存"; }, 1600);
      });
    }
    /* 改了意见原文（列表里的输入框）再保存，手机端要跟着变 */
    if (typeof publishClassRules === "function") publishClassRules();
    return d;
  }
  /* 打字过程中防抖自动存一份：真机上老师可能被叫走或直接关窗，
     没机会点按钮——显式按钮是主路径，自动保存是兜底。 */
  function scheduleAutoSave() {
    if (autoSaveTimer) clearTimeout(autoSaveTimer);
    autoSaveTimer = setTimeout(function () { saveLabDraft(true); }, 1200);
  }
  function applyDraft(d) {
    ["opinions", "categories", "analysis", "plans", "meta", "selectedPlan",
      "clauses", "draft", "confirmed", "ruleDrafts", "ruleMeta"].forEach(function (k) {
        if (d[k] != null) state[k] = d[k];
      });
    state.analyzing = false;
    if (d.pending) {
      if ($("opinion-input")) $("opinion-input").value = d.pending.opinion || "";
      if ($("rule-input")) $("rule-input").value = d.pending.rule || "";
    }
    if (typeof d.page === "number" && d.page >= 0 && d.page < pages.length) state.page = d.page;
  }
  function restoreLabDraft() {
    var d = readDraft();
    if (!d) return false;
    applyDraft(d);
    return true;
  }
  /* 历史列表：时间 + 所在页 + 内容摘要，点「恢复」覆盖当前草稿并跳回那一页 */
  function renderHistory() {
    var box = $("history-list");
    if (!box) return;
    box.innerHTML = "";
    var list = readHistory();
    if (!list.length) {
      box.appendChild(el("div", "history-empty", "还没有历史记录。点「保存」后会留下一份。"));
      return;
    }
    list.forEach(function (h) {
      var row = el("div", "history-row");
      var when = new Date(h.savedAt);
      var hh = (when.getHours() < 10 ? "0" : "") + when.getHours();
      var mm = (when.getMinutes() < 10 ? "0" : "") + when.getMinutes();
      var d = h.draft || {};
      var info = el("div", "history-info");
      info.appendChild(el("b", null, (when.getMonth() + 1) + "/" + when.getDate() + " " + hh + ":" + mm));
      info.appendChild(el("span", null, "第 " + ((d.page || 0) + 1) + " 页 · " +
        ((d.opinions && d.opinions.length) || 0) + " 条意见 · " +
        ((d.draft && d.draft.length) || 0) + " 条约定"));
      row.appendChild(info);
      var btn = el("button", "btn tiny", "恢复");
      btn.type = "button";
      btn.addEventListener("click", function () {
        applyDraft(d);
        renderAll();
        pages.forEach(function (p) { p.classList.remove("active"); });
        pages[state.page].classList.add("active");
        updateNav();
        $("history-modal").classList.remove("show");
        saveLabDraft(true);
      });
      row.appendChild(btn);
      box.appendChild(row);
    });
  }

  /* 只读视图的请求体：定稿条款 + 已生效条件 + 已纳入的「听听大家怎么说」。
     意见只取真正进过列表的条目（「贴上这条」或保存过的那份），
     输入框里还没提交的字不上去——手机看到的必须是老师确认过的内容。
     空白行丢掉，单条限 500 字、最多 200 条，和手机页的阅读量匹配。 */
  function buildClassRulesView(texts, opinions, categories) {
    texts = texts || {};
    var digest = Array.isArray(texts.rulesDigest) ? texts.rulesDigest : [];
    var tips = Array.isArray(texts.tipRules) ? texts.tipRules : [];
    var ops = [];
    var list = Array.isArray(opinions) ? opinions : [];
    /* 按字符（不是 UTF-16 码元）截断：中文和 emoji 都不会被切成半个 */
    function clip(str, max) {
      var chars = Array.from(str);
      return chars.length > max ? chars.slice(0, max).join("") + "…" : str;
    }
    for (var i = 0; i < list.length && ops.length < 200; i++) {
      var op = list[i];
      var raw = op && op.text != null ? op.text : op;
      var text = String(raw == null ? "" : raw).replace(/\s+/g, " ").trim();
      if (!text) continue;
      text = clip(text, 500);
      var cat = String((categories && categories[i]) || "").replace(/\s+/g, " ").trim();
      cat = clip(cat, 20);
      ops.push(cat ? { text: text, category: cat } : { text: text });
    }
    return { rulesDigest: digest, tipRules: tips, opinions: ops };
  }

  /* 写接口一律要令牌（服务端 POST 先查 token，再查 loopback）。
     规则共创页是独立页面，没有引 remote.js，root.Remote.token 一直是空的，
     于是每次推送都被 403 挡掉，而 fetch 的 catch 只接网络错误，403 被当成成功，
     签名记下后就再也不重试——这就是「手机看不到已纳入意见」的真正原因。
     这里自己向同源的 /api/access-token 取一次（服务端只放行本机同源请求）。 */
  var tokenCache = "";
  var tokenWaiters = [];
  var tokenPending = false;
  function flushTokenWaiters(tok) {
    var list = tokenWaiters;
    tokenWaiters = [];
    list.forEach(function (fn) { try { fn(tok); } catch (e) { } });
  }
  /* 取到令牌后回调；并发调用合并成一次请求，不会重复打接口 */
  function warmToken(done) {
    if (!root.location || !/^https?:$/.test(root.location.protocol)) return "";
    if (done) tokenWaiters.push(done);
    var cached = (root.Remote && root.Remote.token) || tokenCache;
    if (cached) {
      tokenCache = cached;
      flushTokenWaiters(cached);
      return cached;
    }
    if (tokenPending || !root.fetch) return "";
    tokenPending = true;
    root.fetch("/api/access-token", { cache: "no-store" })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        tokenPending = false;
        if (d && d.ok && d.token) {
          tokenCache = d.token;
          if (root.Remote) root.Remote.token = tokenCache;
          flushTokenWaiters(tokenCache);
        } else {
          tokenWaiters = [];
        }
      })
      .catch(function () {
        /* 取不到就下次再取，不影响本地编辑 */
        tokenPending = false;
        tokenWaiters = [];
      });
    return "";
  }

  /* 把定稿条款、已生效条件与已纳入意见推到本地服务，手机端只读查看。
     权威数据仍是大屏 localStorage；这里只发布一份视图副本。
     单文件版（file://）没有服务端，直接跳过。
     内容没变就不重复 POST：保存、翻页、恢复历史都会走到这里。 */
  function publishClassRules(force) {
    if (!root.fetch || !root.location || !/^https?:$/.test(root.location.protocol)) return;
    var texts = (root.Store && root.Store.texts && root.Store.texts()) || {};
    var body = buildClassRulesView(texts, state.opinions, state.categories);
    var sig = JSON.stringify(body);
    /* force：服务端刚升级、页面没重载时签名会挡住重推，这时必须硬发一次。
       旧服务端收到 opinions 后会静默丢掉，但返回 200，签名照样记下——
       单看签名根本发现不了「推了但没存」，所以切回前台就重发。 */
    if (!force && sig === publishClassRules._sig) return;
    /* 先记签名再发：同一份内容连点几次保存只发一次；
       发失败就把签名清掉，下次保存自动重试 */
    var tok = (root.Remote && root.Remote.token) || tokenCache;
    if (!tok) {
      /* 令牌还没取到：这次不发，取到后再补发；不记签名，免得挡住下一次。
         并发调用只排一个回调，避免一次保存连发好几遍。 */
      if (!publishClassRules._waiting) {
        publishClassRules._waiting = true;
        warmToken(function () {
          publishClassRules._waiting = false;
          publishClassRules(true);
        });
      }
      return;
    }
    publishClassRules._sig = sig;
    try {
      var headers = { "Content-Type": "application/json", "X-ClassBeat-Token": tok };
      root.fetch("/api/class-rules", {
        method: "POST",
        headers: headers,
        body: sig
      }).then(function (r) {
        /* 403/500 也算没推成功：清签名，下次保存自动重试 */
        if (!r || r.ok === false) {
          if (publishClassRules._sig === sig) publishClassRules._sig = "";
          /* 服务重装/换令牌后缓存会失效：403 时丢掉，下次重新取 */
          if (r && r.status === 403) {
            tokenCache = "";
            if (root.Remote) root.Remote.token = "";
          }
        }
      }).catch(function () {
        if (publishClassRules._sig === sig) publishClassRules._sig = "";
      });
    } catch (e) { publishClassRules._sig = ""; }
  }
  publishClassRules._sig = "";

  /* ---------- AI 配置（委托 ai.js，与 rhythm.* 隔离） ---------- */
  function loadAiConfig() {
    var cfg = AI ? AI.loadConfig() : { key: "", endpoint: "", enabled: false, model: "" };
    state.ai = { endpoint: cfg.endpoint || "", key: cfg.key || "", enabled: !!cfg.enabled, model: cfg.model || "" };
  }
  function saveAiConfig() { if (AI) AI.saveConfig(state.ai); }

  /* ---------- 翻页 ---------- */
  function buildDots() {
    var box = $("page-dots");
    box.innerHTML = "";
    pages.forEach(function (_, i) {
      var dot = el("button", "page-dot" + (i === state.page ? " on" : ""));
      dot.type = "button";
      dot.setAttribute("aria-label", "第 " + (i + 1) + " 页");
      dot.addEventListener("click", function () { goTo(i); });
      box.appendChild(dot);
    });
  }
  function updateNav() {
    $("page-chip").textContent = titles[state.page] || "";
    $("btn-prev").disabled = state.page === 0;
    $("btn-next").disabled = state.page === pages.length - 1;
    [].slice.call(document.querySelectorAll(".page-dot")).forEach(function (d, i) {
      d.classList.toggle("on", i === state.page);
    });
  }
  function goTo(next) {
    if (state.animating || next < 0 || next >= pages.length || next === state.page) return;
    var dir = next > state.page ? "next" : "prev";
    var cur = pages[state.page];
    var tgt = pages[next];
    state.animating = true;
    /* 触发翻页扫过阴影：重置后强制回流，保证连续翻页每次都能重新播放动画 */
    var shade = $("flip-shade");
    if (shade) {
      shade.className = "flip-shade";
      void shade.offsetWidth;
      shade.classList.add("run-" + dir);
    }
    cur.classList.add("flip-out-" + dir);
    tgt.classList.add("flip-in-" + dir);
    var done = function () {
      cur.classList.remove("active", "flip-out-" + dir);
      tgt.classList.remove("flip-in-" + dir);
      tgt.classList.add("active");
      state.page = next;
      state.animating = false;
      updateNav();
    };
    setTimeout(done, 520);
  }

  /* ---------- 第 1 页：意见录入 ---------- */
  function renderOpinions() {
    var list = $("opinion-list");
    list.innerHTML = "";
    $("opinion-count").textContent = state.opinions.length + " 条";
    if (!state.opinions.length) {
      list.appendChild(el("div", "opinion-empty", "还没有意见。把同学的原话逐条贴进来。"));
      return;
    }
    state.opinions.forEach(function (op, i) {
      var item = el("div", "opinion-item");
      var wrap = el("div");
      wrap.style.flex = "1";
      wrap.style.minWidth = "0";
      wrap.appendChild(el("span", "idx", String(i + 1) + "."));
      var ta = el("textarea");
      ta.value = op.text;
      ta.rows = 2;
      ta.style.width = "calc(100% - 4vmin)";
      ta.addEventListener("input", function () {
        op.text = ta.value;
        // 输入变化后重算分类（本地辅助，不联网）
        if (AI) state.categories[i] = AI.categorizeOne(op.text);
      });
      wrap.appendChild(ta);
      if (state.categories[i]) wrap.appendChild(el("div", "opinion-cat", "分类：" + state.categories[i]));
      item.appendChild(wrap);
      var del = el("button", "opinion-del", "×");
      del.type = "button";
      del.title = "删除这条";
      del.addEventListener("click", function () {
        state.opinions.splice(i, 1);
        state.categories.splice(i, 1);
        renderOpinions();
        publishClassRules();
        scheduleAutoSave();
      });
      item.appendChild(del);
      list.appendChild(item);
    });
  }
  function addOpinion(text) {
    text = (text || "").trim();
    if (!text) return;
    state.opinions.push({ id: uid(), text: text });
    state.categories.push(AI ? AI.categorizeOne(text) : "其他");
    renderOpinions();
    $("opinion-input").value = "";
    /* 纳入即同步：手机「班级约定」里马上能看到这一条 */
    publishClassRules();
    scheduleAutoSave();
  }

  /* ---------- 第 2 页：分析 ---------- */
  var ANALYSIS_SECTIONS = [
    { key: "commonNeeds", title: "共同诉求", wide: false },
    { key: "hotTopics", title: "高频问题", wide: false },
    { key: "conflicts", title: "意见冲突", wide: true },
    { key: "positions", title: "不同立场", wide: false },
    { key: "consensus", title: "共识基础", wide: false }
  ];
  function labelOf(t) { return t === "quote" ? "学生原话" : t === "summary" ? "AI 归纳" : "AI 建议"; }
  function renderAnalysis() {
    var grid = $("analysis-grid");
    grid.innerHTML = "";
    var a = state.analysis || {};
    ANALYSIS_SECTIONS.forEach(function (sec) {
      var card = el("div", "analysis-card" + (sec.wide ? " wide" : ""));
      card.appendChild(el("h3", null, sec.title));
      var items = a[sec.key] || [];
      if (!items.length) card.appendChild(el("div", "analysis-line", "（暂无内容）"));
      items.forEach(function (item) {
        var t = item.type === "summmary" ? "summary" : item.type;
        var line = el("div", "analysis-line " + t);
        line.appendChild(el("span", "tag " + t, labelOf(t)));
        line.appendChild(el("span", "txt", item.text || ""));
        card.appendChild(line);
        if (item.quotes && item.quotes.length) {
          card.appendChild(el("div", "quote-ref", "原话：" + item.quotes.join(" ／ ")));
        }
      });
      grid.appendChild(card);
    });
    // 状态标注
    var st = $("analysis-status");
    var m = state.meta;
    if (state.analyzing) {
      st.textContent = "分析中…"; st.className = "analysis-status working";
    } else if (m && !m.isDemo) {
      st.textContent = "实时 AI"; st.className = "analysis-status live";
    } else if (m && m.isDemo) {
      st.textContent = m.source || "预置结果";
      /* 兜底原因必须让老师看见：之前只显示来源，填了密钥仍失败时无从判断是
         密钥、余额、网络还是 AI 返回格式，只能反复试。error 原文放 title 备查。 */
      if (m.error) {
        st.textContent += " · " + (AI && AI.friendlyError ? AI.friendlyError(m.error) : String(m.error).slice(0, 30));
        st.title = String(m.error);
      } else {
        st.removeAttribute("title");
      }
      st.className = "analysis-status demo";
    } else {
      st.textContent = "尚未分析"; st.className = "analysis-status";
    }
    var chip = $("data-source-chip");
    chip.textContent = m && !m.isDemo ? "实时 AI" : (m ? "预置结果" : "尚未分析");
  }

  function runAnalysis() {
    if (state.analyzing) return;
    if (!state.opinions.length) {
      $("analysis-status").textContent = "请先录入意见";
      $("analysis-status").className = "analysis-status demo";
      return;
    }
    state.analyzing = true;
    renderAnalysis(); // 显示"分析中"，此时不清空已录入意见
    var btn = $("btn-analyze");
    btn.disabled = true;
    btn.textContent = "分析中…";

    var finish = function (result) {
      state.analysis = result.analysis;
      state.plans = result.plans || [];
      state.categories = result.categories || state.categories;
      state.meta = result.meta;
      state.selectedPlan = null;
      state.clauses = [];
      state.draft = [];
      state.confirmed = false;
      state.analyzing = false;
      btn.disabled = false;
      btn.textContent = "重新分析";
      // 已录入意见原样保留：不覆盖 state.opinions
      renderOpinions();
      renderAnalysis();
      renderPlans();
      renderEditPage();
      renderFinal();
      renderCopy();
    };

    if (AI && AI.analyze) {
      /* 超时会自动重试一次；把重试进度显示到状态行，避免老师以为卡住 */
      var aiCfg = Object.assign({}, state.ai, {
        onRetry: function () {
          var st = $("analysis-status");
          if (st) st.textContent = "正在深度思考，请稍等…";
        }
      });
      AI.analyze(state.opinions, aiCfg).then(finish, function (err) {
        // 兜底层已捕获绝大多数异常；这里是最后防线，保证不丢数据
        finish(AI.fallback());
      });
    } else {
      finish(AI ? AI.fallback() : { analysis: {}, plans: [], categories: [], meta: { isDemo: true, source: "预置结果" } });
    }
  }

  /* ---------- 第 3 页：三方案 ---------- */
  function renderPlans() {
    var grid = $("plans-grid");
    grid.innerHTML = "";
    if (!(state.plans || []).length) {
      grid.appendChild(el("div", "opinion-empty",
        "还没有方案。先在「意见整理与 AI 发现」录入意见，再点「开始分析」。"));
      return;
    }
    (state.plans || []).forEach(function (plan) {
      var card = el("div", "plan-card" + (state.selectedPlan === plan.id ? " picked" : ""));
      card.appendChild(el("span", "plan-badge", plan.id || "?"));
      card.appendChild(el("h3", null, String(plan.name || "").replace(/^方案 [A-C] · /, "")));
      card.appendChild(el("div", "plan-idea", plan.idea || ""));
      var s1 = el("div", "plan-sec");
      s1.appendChild(el("h4", null, "具体行为要求"));
      var ul = el("ul");
      (plan.behaviors || []).forEach(function (b) { ul.appendChild(el("li", null, b)); });
      s1.appendChild(ul);
      card.appendChild(s1);
      var s2 = el("div", "plan-sec");
      s2.appendChild(el("h4", null, "为什么这样制定"));
      s2.appendChild(el("div", null, plan.why || ""));
      card.appendChild(s2);
      var s3 = el("div", "plan-sec");
      s3.appendChild(el("h4", null, "可能的执行困难"));
      s3.appendChild(el("div", null, (plan.difficulties || []).join(" ")));
      card.appendChild(s3);
      var s4 = el("div", "plan-sec");
      s4.appendChild(el("h4", null, "需要进一步讨论"));
      s4.appendChild(el("div", null, (plan.discuss || []).join(" ")));
      card.appendChild(s4);
      var pick = el("button", "plan-pick", state.selectedPlan === plan.id ? "已选为讨论基础" : "选为讨论基础");
      pick.type = "button";
      pick.addEventListener("click", function () { selectPlan(plan.id); });
      card.appendChild(pick);
      grid.appendChild(card);
    });
  }
  function selectPlan(id) {
    state.selectedPlan = id;
    var p = planById(id);
    state.clauses = (p && p.behaviors || []).map(function (b) {
      return { id: uid(), text: b, keep: true };
    });
    state.draft = [];
    state.confirmed = false;
    renderPlans();
    renderEditPage();
    renderFinal();
    renderCopy();
    renderTipList();
    /* 选完讨论基础自动翻到 04「一起讨论和修改」；
       若已在 04 页点方案芯片，只重渲染、不重播翻页动画。 */
    if (state.page !== 4) goTo(4);
  }
  function planById(id) {
    var list = state.plans || [];
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return list[0] || { behaviors: [] };
  }

  /* ---------- 第 4 页：讨论与修订 ---------- */
  function renderEditPage() {
    var row = $("pick-row");
    row.innerHTML = "";
    (state.plans || []).forEach(function (p) {
      var chip = el("button", "pick-chip" + (state.selectedPlan === p.id ? " on" : ""),
        (p.id || "?") + " · " + String(p.name || "").replace(/^方案 [A-C] · /, ""));
      chip.type = "button";
      chip.addEventListener("click", function () { selectPlan(p.id); });
      row.appendChild(chip);
    });
    var list = $("clause-list");
    list.innerHTML = "";
    if (!state.clauses.length) {
      list.appendChild(el("div", "opinion-empty", "先在上一页选一个方案作为讨论基础。"));
    } else {
      state.clauses.forEach(function (c) {
        var item = el("div", "clause-item" + (c.keep ? "" : " removed"));
        var cb = el("input");
        cb.type = "checkbox";
        cb.checked = c.keep;
        cb.addEventListener("change", function () {
          c.keep = cb.checked;
          item.classList.toggle("removed", !c.keep);
          syncDraft();
        });
        item.appendChild(cb);
        var ta = el("textarea");
        ta.value = c.text;
        ta.rows = 2;
        ta.addEventListener("input", function () { c.text = ta.value; syncDraft(); });
        item.appendChild(ta);
        list.appendChild(item);
      });
    }
    var box = $("merge-box");
    box.innerHTML = "";
    var others = (state.plans || []).filter(function (p) { return p.id !== state.selectedPlan; });
    others.forEach(function (p) {
      (p.behaviors || []).slice(0, 3).forEach(function (b) {
        var item = el("div", "merge-item");
        item.appendChild(el("span", "from", p.id || "?"));
        item.appendChild(el("span", null, b));
        var btn = el("button", "btn tiny ghost", "合并");
        btn.type = "button";
        btn.addEventListener("click", function () {
          state.clauses.push({ id: uid(), text: b, keep: true });
          renderEditPage();
          syncDraft();
        });
        item.appendChild(btn);
        box.appendChild(item);
      });
    });
    syncDraft();
  }
  function syncDraft() {
    state.draft = state.clauses.filter(function (c) { return c.keep; })
      .map(function (c) { return (c.text || "").trim(); }).filter(Boolean);
    renderDraftPreview();
    renderFinal();
    renderCopy();
  }
  /* 2026-12-07 修复：定稿后老师改了条款文字、点「保存」，要立刻写回大屏便利贴。
     之前只有「确认定稿」才写 rulesDigest，而确认后按钮禁用、保存按钮只存草稿，
     导致改完内容大屏不变。这里只在已定稿时写回（未定稿内容不上屏，守住安全约束），
     并把保存状态 chip 更新为「已同步」，让老师看得见是否生效。 */
  function syncDigestToScreen() {
    if (!state.confirmed) return false;
    if (!root.Store || typeof root.Store.patchTexts !== "function") return false;
    root.Store.patchTexts({ rulesDigest: state.draft.slice() });
    if (typeof publishClassRules === "function") publishClassRules(true);
    var chip = $("lab-save-chip");
    if (chip) chip.textContent = "已同步大屏";
    return true;
  }
  function renderDraftPreview() {
    var box = $("draft-preview");
    box.innerHTML = "";
    box.appendChild(el("div", "d-title", "我们的课间约定（草稿）"));
    var ol = el("ol");
    if (!state.draft.length) ol.appendChild(el("li", null, "（还没有保留的条款）"));
    else state.draft.forEach(function (t) { ol.appendChild(el("li", null, t)); });
    box.appendChild(ol);
  }

  /* ---------- 第 5 页：最终约定与教师确认 ---------- */
  function renderFinal() {
    var ol = $("final-items");
    ol.innerHTML = "";
    /* 只显示这一轮改出来的修订稿；没走完流程就空着，不拿预置条款充数 */
    var items = state.draft || [];
    if (!items.length) {
      ol.appendChild(el("li", "final-empty", "还没有约定。先在上一页讨论、修订，再点「保存修订稿」。"));
    }
    items.forEach(function (t) { ol.appendChild(el("li", null, t)); });
    var seal = $("final-seal");
    seal.textContent = state.confirmed ? "已确认" : "待教师确认";
    seal.classList.toggle("done", state.confirmed);
    $("confirm-check").checked = state.confirmed;
    $("btn-confirm").textContent = state.confirmed ? "已定稿" : "确认定稿";
    $("btn-confirm").disabled = state.confirmed;
  }

  /* ---------- 第 6 页：按条件出示提示语 ---------- */
  var Tips = root.ClassRulesTips;
  function tipRules() {
    return state.draft || [];
  }

  /* ---------- 按条件出示：教师一句话 → AI 解析 → 逐条确认 ---------- */
  function ruleFeedback(msg, warn) {
    var f = $("rule-feedback");
    if (!f) return;
    f.textContent = msg || "";
    f.classList.toggle("warn", !!warn);
  }

  function savedRules() {
    if (!root.Store || typeof root.Store.texts !== "function") return [];
    var v = (root.Store.texts() || {}).tipRules;
    return Array.isArray(v) ? v : [];
  }

  function renderSavedRules() {
    var box = $("rule-saved-list");
    if (!box) return;
    box.innerHTML = "";
    var list = savedRules();
    if (!list.length) {
      box.appendChild(el("div", "rule-hint", "还没有生效的条件。"));
      return;
    }
    list.forEach(function (r) {
      var row = el("div", "rule-saved");
      row.appendChild(el("span", "rule-desc",
        Tips && Tips.describeRule ? Tips.describeRule(r.match) : (r.description || "")));
      row.appendChild(el("span", null, r.text || ""));
      var del = el("button", "btn tiny ghost", "删除");
      del.type = "button";
      del.addEventListener("click", function () {
        var next = savedRules().filter(function (x) { return x.id !== r.id; });
        root.Store.patchTexts({ tipRules: next });
        publishClassRules();
        renderSavedRules();
        ruleFeedback("已删除这条条件，不再出示。", false);
      });
      row.appendChild(del);
      box.appendChild(row);
    });
  }

  function fillSlotOptions(select, current) {
    /* 2026-12-07 同源改造：时段选项从大屏作息派生，老师改了时段名或
       自定义了新时段，这里立刻跟着变；不再读硬编码 SLOT_META。
       取不到作息（独立打开实验室页）时公共模块自动退回 SLOT_META。 */
    var names = (root.ClassBeatSlots && root.ClassBeatSlots.options(root.RHYTHM_DATA)) ||
      (Tips && Tips.SLOT_META ? Object.keys(Tips.SLOT_META) : []);
    names.forEach(function (name) {
      var o = el("option", null, name);
      o.value = name;
      if (name === current) o.selected = true;
      select.appendChild(o);
    });
    /* 有「全天」占位时，空值必须选中它，不能让浏览器默认挑第一个时段 */
    var any = select.querySelector('option[value=""]');
    if (any && !current) { any.selected = true; select.value = ""; }
  }

  function renderRuleDrafts() {
    var box = $("rule-draft-list");
    if (!box) return;
    box.innerHTML = "";
    state.ruleDrafts.forEach(function (draft, idx) {
      var card = el("div", "rule-draft");
      var head = el("div", "rule-draft-head");
      head.appendChild(el("b", null, "条件 " + (idx + 1)));
      if (Tips && Tips.describeRule) head.appendChild(el("span", "rule-desc", Tips.describeRule(draft.match)));
      card.appendChild(head);

      var fields = el("div", "rule-fields");
      var selType = el("select");
      (Tips ? Tips.RULE_TYPES : []).forEach(function (t) {
        var o = el("option", null, t.label);
        o.value = t.type;
        if (t.type === draft.match.type) o.selected = true;
        selType.appendChild(o);
      });
      selType.addEventListener("change", function () {
        var type = selType.value;
        draft.match = { type: type };
        if (type === "before-subject") draft.match.subject = "";
        if (type === "weekday" || type === "weekday-slot") draft.match.days = [];
        if (type === "weekday-slot") draft.match.slot = "课间";
        if (type === "task") draft.match.task = "大扫除";
        renderRuleDrafts();
      });
      fields.appendChild(selType);

      function daysField() {
        var daysBox = el("div", "rule-days");
        (Tips ? Tips.WEEKDAYS : []).forEach(function (label, i) {
          var day = i + 1;
          /* 星期按钮显示汉字一~五，不用数字 1~5（老师读起来更直观）。
             Tips.WEEKDAYS 是「周一…周五」，去掉前缀即得「一…五」。 */
          var glyph = label.replace(/^周/, "");
          var b = el("button", "rule-day" + ((draft.match.days || []).indexOf(day) >= 0 ? " on" : ""), glyph);
          b.type = "button";
          b.addEventListener("click", function () {
            var arr = draft.match.days || (draft.match.days = []);
            var p = arr.indexOf(day);
            if (p >= 0) arr.splice(p, 1); else arr.push(day);
            b.classList.toggle("on", p < 0);
          });
          daysBox.appendChild(b);
        });
        return daysBox;
      }
      function slotField(current) {
        var slotSel = el("select");
        if (current) {
          var any = el("option", null, "全天");
          any.value = "";
          if (!current) any.selected = true;
          slotSel.appendChild(any);
        }
        fillSlotOptions(slotSel, current);
        slotSel.addEventListener("change", function () { draft.match.slot = slotSel.value; });
        return slotSel;
      }
      if (draft.match.type === "before-subject") {
        var subj = el("input");
        subj.type = "text";
        subj.value = draft.match.subject || "";
        subj.placeholder = "科目，如 数学";
        subj.addEventListener("input", function () { draft.match.subject = subj.value.trim(); });
        fields.appendChild(subj);
      } else if (draft.match.type === "daily") {
        fields.appendChild(slotField(true));
      } else if (draft.match.type === "weekday") {
        fields.appendChild(daysField());
        fields.appendChild(slotField(true));
      } else if (draft.match.type === "weekday-slot") {
        fields.appendChild(daysField());
        fields.appendChild(slotField(false));
      } else if (draft.match.type === "task") {
        var task = el("input");
        task.type = "text";
        task.value = draft.match.task || "大扫除";
        task.placeholder = "大扫除";
        task.addEventListener("input", function () { draft.match.task = task.value.trim(); });
        fields.appendChild(task);
      }
      card.appendChild(fields);

      var text = el("textarea", "rule-text");
      text.rows = 2;
      text.maxLength = AI ? AI.BATCH_TIP_MAX : 24;
      text.value = draft.text || "";
      text.placeholder = "不超过 24 字的提示语";
      text.addEventListener("input", function () { draft.text = text.value; });
      card.appendChild(text);

      var acts = el("div", "tip-item-actions");
      var ok = el("button", "btn tiny primary", "确定修改");
      ok.type = "button";
      ok.addEventListener("click", function () { applyRuleDraft(idx); });
      var cancel = el("button", "btn tiny ghost", "取消");
      cancel.type = "button";
      cancel.addEventListener("click", function () {
        state.ruleDrafts.splice(idx, 1);
        renderRuleDrafts();
        ruleFeedback("已取消这条，没有写入任何数据。", false);
      });
      acts.appendChild(ok);
      acts.appendChild(cancel);
      card.appendChild(acts);
      box.appendChild(card);
    });
  }

  function parseRules() {
    var input = $("rule-input");
    var text = input ? input.value.trim() : "";
    if (!text) { ruleFeedback("请先写一句话，说明什么时候出示什么。", true); return; }
    if (!AI || !AI.parseTipRules) { ruleFeedback("当前版本不支持条件解析。", true); return; }
    ruleFeedback("AI 正在解析条件…", false);
    AI.parseTipRules(text, state.ai).then(function (r) {
      state.ruleMeta = r.meta;
      var tag = $("rule-source");
      if (tag) {
        tag.textContent = r.meta.source + (r.meta.reason ? " · " + r.meta.reason : "");
        tag.classList.toggle("live", !r.meta.isDemo);
      }
      state.ruleDrafts = (r.items || []).slice();
      renderRuleDrafts();
      var n = state.ruleDrafts.length;
      ruleFeedback(n
        ? (r.meta.isDemo ? "已本地解析出条件，请核对后确定。" : "已用实时 AI 解析出条件，请核对后确定。")
        : "没能认出触发条件，请写得更具体，或手动选条件。", !n);
    });
  }

  function renderAll() {
    renderOpinions();
    renderAnalysis();
    renderPlans();
    renderEditPage();
    renderFinal();
    renderCopy();
    renderSavedRules();
    renderRuleDrafts();
  }

  function applyRuleDraft(idx) {
    var d = state.ruleDrafts[idx];
    if (!d || !Tips || !Tips.normalizeRule) return;
    /* 传作息数据：老师自定义的时段名也要能通过合法性校验。 */
    var rule = Tips.normalizeRule(d, root.RHYTHM_DATA);
    if (!rule) { ruleFeedback("条件不完整：请选星期、填科目或时段，并写提示语。", true); return; }
    if (!root.Store || typeof root.Store.patchTexts !== "function") {
      ruleFeedback("读不到本地存储，请到编辑页手动设置。", true);
      return;
    }
    var next = savedRules().filter(function (x) {
      return JSON.stringify(x.match) !== JSON.stringify(rule.match);
    });
    next.push(rule);
    root.Store.patchTexts({ tipRules: next });
    publishClassRules();
    state.ruleDrafts.splice(idx, 1);
    renderRuleDrafts();
    renderSavedRules();
    ruleFeedback("已生效：" + Tips.describeRule(rule.match) + "，回到大屏即可看到。", false);
  }

  /* 按定稿约定生成一组不同频率的条件草稿（每个课间 / 每天 / 每周 / 课前 / 大扫除日），
     填进同一份条件草稿列表，逐条核对确定后才写入。 */
  function generateAllTips() {
    if (!state.confirmed) { ruleFeedback("请先在第 5 页确认定稿。", true); return; }
    if (!AI || !AI.generateRuleSet) { ruleFeedback("当前版本不支持按约定生成。", true); return; }
    ruleFeedback("正在按约定生成条件…", false);
    AI.generateRuleSet(tipRules(), state.ai).then(function (r) {
      var tag = $("rule-source");
      if (tag) {
        tag.textContent = r.meta.source + (r.meta.reason ? " · " + r.meta.reason : "");
        tag.classList.toggle("live", !r.meta.isDemo);
      }
      state.ruleDrafts = (r.items || []).slice();
      renderRuleDrafts();
      var n = state.ruleDrafts.length;
      ruleFeedback(n
        ? (r.meta.isDemo ? "已按约定生成不同频率的条件，请核对后确定。" : "已用实时 AI 生成条件，请核对后确定。")
        : "约定内容不足，没能生成条件。", !n);
    });
  }

  /* ---------- 第 6 页右侧：提醒栏文字预览与复制（兜底通道，不写 patchTexts） ---------- */
  function toReminderText(items) {
    var text = (items || []).join("；");
    return text.length > 90 ? text.slice(0, 88) + "…" : text;
  }
  function renderCopy() {
    var items = state.draft || [];
    $("copy-preview").textContent = items.length ? toReminderText(items) : "还没有定稿内容。";
    $("copy-preview").classList.toggle("is-empty", !items.length);
    var btn = $("btn-copy");
    btn.disabled = !state.confirmed;
    if (!state.confirmed) $("copy-feedback").textContent = "";
  }

  /* ---------- AI 连接设置 UI ---------- */
  function syncAiUI() {
    $("ai-endpoint").value = state.ai.endpoint;
    $("ai-key").value = state.ai.key;
    $("ai-model").value = state.ai.model || "";
    $("ai-enable").checked = state.ai.enabled;
    var tag = $("ai-mode-tag");
    if (state.ai.enabled && state.ai.key && state.ai.endpoint) {
      tag.textContent = "实时 AI 已配置";
      tag.classList.add("live");
    } else {
      tag.textContent = "未连接";
      tag.classList.remove("live");
    }
  }

  /* ---------- 事件绑定 ---------- */
  function bind() {
    $("btn-prev").addEventListener("click", function () { goTo(state.page - 1); });
    $("btn-next").addEventListener("click", function () { goTo(state.page + 1); });
    document.addEventListener("keydown", function (e) {
      if (["INPUT", "TEXTAREA"].indexOf(e.target.tagName) >= 0) return;
      if (e.key === "ArrowRight") goTo(state.page + 1);
      if (e.key === "ArrowLeft") goTo(state.page - 1);
    });
    var sx = 0, sy = 0;
    var stage = document.querySelector(".book-stage");
    stage.addEventListener("touchstart", function (e) {
      sx = e.touches[0].clientX; sy = e.touches[0].clientY;
    }, { passive: true });
    stage.addEventListener("touchend", function (e) {
      var dx = e.changedTouches[0].clientX - sx;
      var dy = e.changedTouches[0].clientY - sy;
      if (Math.abs(dx) > 8 * Math.abs(dy) && Math.abs(dx) > 60) {
        goTo(state.page + (dx < 0 ? 1 : -1));
      }
    }, { passive: true });

    $("btn-add-opinion").addEventListener("click", function () { addOpinion($("opinion-input").value); });
    $("opinion-input").addEventListener("keydown", function (e) {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); addOpinion(this.value); }
    });

    $("btn-analyze").addEventListener("click", runAnalysis);
    $("btn-apply-draft").addEventListener("click", function () {
      syncDraft();
      /* 保存修订稿后自动翻到 05「我们的最终约定」，让思路顺着走。 */
      if (state.page === 4) goTo(5);
    });

    $("confirm-check").addEventListener("change", function () {
      if (!this.checked) { state.confirmed = false; renderFinal(); renderCopy(); }
    });
    $("btn-confirm").addEventListener("click", function () {
      if (!$("confirm-check").checked) {
        $("confirm-hint").textContent = "请先勾选「我已逐条核对」。";
        return;
      }
      state.confirmed = true;
      $("confirm-hint").textContent = "已定稿。";
      /* 定稿条款写入 Store，作为大屏便利贴的自动内容——老师不用再手动复制粘贴。
         patchTexts 从当前生效文案起步逐字段合并，不覆盖其他文案；存储 key 不变，
         版本升级后数据仍在（2026-12-06 用户要求）。左侧条件规则 tipRules 是另一份数据，不受影响。 */
      if (root.Store && root.Store.patchTexts) {
        root.Store.patchTexts({ rulesDigest: state.draft.slice() });
        publishClassRules();
      }
      renderFinal();
      renderCopy();
    });

    $("btn-tip-generate-all").addEventListener("click", generateAllTips);
    if ($("btn-rule-parse")) $("btn-rule-parse").addEventListener("click", parseRules);

    $("btn-copy").addEventListener("click", function () {
      var text = $("copy-preview").textContent;
      var fb = $("copy-feedback");
      var done = function () { fb.textContent = "已复制 ✓ 定稿条款已自动上便利贴，这里只是备用"; };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text, done); });
      } else fallbackCopy(text, done);
    });
    function fallbackCopy(text, done) {
      var ta = el("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand("copy"); done(); } catch (e) {}
      document.body.removeChild(ta);
    }

    $("ai-endpoint").addEventListener("input", function () { state.ai.endpoint = this.value.trim(); saveAiConfig(); syncAiUI(); });
    $("ai-key").addEventListener("input", function () { state.ai.key = this.value.trim(); saveAiConfig(); syncAiUI(); });
    $("ai-model").addEventListener("input", function () { state.ai.model = this.value.trim(); saveAiConfig(); syncAiUI(); });
    $("ai-enable").addEventListener("change", function () { state.ai.enabled = this.checked; saveAiConfig(); syncAiUI(); });
    $("btn-clear-key").addEventListener("click", function () {
      state.ai.key = "";
      if (AI) AI.clearKey();
      syncAiUI();
    });

    // 返回大屏：回到来源页（主 index.html）。若直接打开本页则回封面。
    function backToScreen() {
      if (root.history && root.history.length > 1) root.history.back();
      else goTo(0);
    }
    $("btn-exit").addEventListener("click", backToScreen);
    $("btn-back-cover").addEventListener("click", backToScreen);

    /* 每个环节的「保存」按钮：显式存一份完整草稿，下次打开接着填。
       已定稿时再把条款写回大屏便利贴，保证「改内容→保存→大屏同步」。 */
    [].slice.call(document.querySelectorAll(".save-page")).forEach(function (btn) {
      btn.addEventListener("click", function () {
        saveLabDraft(false);
        syncDigestToScreen();
        publishClassRules(true);
      });
    });
    $("btn-history").addEventListener("click", function () {
      renderHistory();
      $("history-modal").classList.add("show");
    });
    $("btn-history-close").addEventListener("click", function () {
      $("history-modal").classList.remove("show");
    });
    /* 打字过程中防抖自动存：老师被叫走或直接关窗，没点按钮也不至于从零开始 */
    document.addEventListener("input", function (e) {
      var t = e.target;
      if (!t || t.tagName !== "TEXTAREA") return;
      if (t.id === "opinion-input" || t.id === "rule-input" ||
          (t.closest && (t.closest(".opinion-item") || t.closest(".clause-item") || t.closest(".rule-draft")))) {
        scheduleAutoSave();
      }
    });
    /* 离开前同步存一份：防抖有 1.2 秒窗口，输入后立刻误触「返回大屏」、
       关窗或切后台会来不及。pagehide 在 WebView/移动端比 beforeunload
       可靠，两个都挂；保存是同步写 localStorage，不依赖异步回调。 */
    /* 页面重新可见（从大屏切回来、刚升级完切回）时硬推一次：
       签名相同也发，保证服务端那份与眼前内容一致 */
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) publishClassRules(true);
    });
    function flushDraftOnLeave() { saveLabDraft(true); }
    root.addEventListener("pagehide", flushDraftOnLeave);
    root.addEventListener("beforeunload", flushDraftOnLeave);
  }

  /* ---------- 启动 ---------- */
  function init() {
    restoreFullFromRules();
    loadAiConfig();
    var resumed = restoreLabDraft();
    buildDots();
    if (!resumed) {
      state.categories = state.opinions.map(function () { return "其他"; });
    }
    renderOpinions();
    /* 默认什么都不预填：分析和方案只能由老师点「开始分析」产生。
       以前这里塞了一份 fallback，打开就是别人的示例内容，容易被当成自己班的结论。 */
    renderAnalysis();
    renderPlans();
    renderEditPage();
    renderFinal();
    renderCopy();
    renderSavedRules();
    renderRuleDrafts();
    syncAiUI();
    bind();
    pages.forEach(function (p) { p.classList.remove("active"); });
    pages[state.page].classList.add("active");
    updateNav();
    var chip = $("lab-save-chip");
    if (chip) chip.textContent = resumed ? "已恢复上次进度" : "草稿未保存";
    /* 打开时先取令牌，取到再同步：手机端看到的始终是最近一次内容 */
    warmToken(function () { publishClassRules(true); });
  }

  /* 从大屏跳过来时恢复窗口全屏：整页导航会退 DOM 全屏并把窗口打回 1280×720
     （2026-12-06 复发根因②）。大屏跳转前写入 classbeat.fullBeforeRules，
     这里读一次、用完即删；没有 Tauri IPC 的单文件版/浏览器预览直接跳过。

     复发根因③（2026-12-06）：旧实现先查 screen_fullscreen_state，只有返回
     false 才 set_fullscreen(true)。导航刚落地时窗口可能仍报告全屏（或 Rust
     unwrap_or(true) 在拿不到窗口时回 true），于是跳过恢复；紧接着导航把窗口
     打回小窗，再没人管。改为：flag 为 1 就无条件设回全屏，延迟等页面稳定，
     设完回读，没回去就重试（最多 3 次）。 */
  function restoreFullFromRules() {
    var it = root.__TAURI_INTERNALS__;
    if (!it || typeof it.invoke !== "function") return;
    var flag = null;
    try { flag = root.sessionStorage ? root.sessionStorage.getItem("classbeat.fullBeforeRules") : null; } catch (e) { }
    try { if (root.sessionStorage) root.sessionStorage.removeItem("classbeat.fullBeforeRules"); } catch (e) { }
    if (flag !== "1") return;

    function later(fn, ms) {
      if (root.setTimeout) root.setTimeout(fn, ms);
      else fn();
    }
    function forceFull(attempt) {
      var retry = function () {
        if (attempt < 2) later(function () { forceFull(attempt + 1); }, 150);
      };
      try {
        /* 不先查状态：查到 true 就跳过正是上一版失效的原因 */
        var p = it.invoke("screen_set_fullscreen", { on: true });
        var verify = function () {
          try {
            var q = it.invoke("screen_fullscreen_state", {});
            if (!q || typeof q.then !== "function") { retry(); return; }
            q.then(function (on) { if (on !== true) retry(); }).catch(retry);
          } catch (e) { retry(); }
        };
        if (p && typeof p.then === "function") p.then(verify).catch(retry);
        else if (p === false) retry();
        else verify();
      } catch (e) { retry(); }
    }
    /* 导航刚落地时窗口尺寸还在变，过早设置会被页面布局覆盖 */
    later(function () { forceFull(0); }, 120);
  }

  root.ClassRulesLab = { init: init, state: state, goTo: goTo, runAnalysis: runAnalysis };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})(window);
