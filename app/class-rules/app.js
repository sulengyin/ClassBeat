/* 班级规则共创实验室 · 交互控制（阶段 C 业务逻辑 + BYOK AI）
   AI 调用与兜底由 ai.js 负责；本文件管流程、录入、修订、确认、复制。
   透明性硬要求：学生原话 / AI 归纳 / AI 建议三分；实时 / 示范明确标注。 */
(function (root) {
  "use strict";

  var D = root.ClassRulesData;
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
    /* 第 6 页：时段提示语改写（2026-12-03）。写入只发生在教师点「确定修改」时。 */
    tipSlots: [],
    tipSlot: "",
    tipDraft: "",
    tipMeta: null,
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
      list.appendChild(el("div", "opinion-empty", "还没有意见。先填入示例，或逐条粘贴同学的想法。"));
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
      st.textContent = m.source || "示范数据"; st.className = "analysis-status demo";
    } else {
      st.textContent = "尚未分析"; st.className = "analysis-status";
    }
    var chip = $("data-source-chip");
    chip.textContent = m && !m.isDemo ? "实时 AI" : (m && m.isDemo ? "示范数据" : "示范数据");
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
      AI.analyze(state.opinions, state.ai).then(finish, function (err) {
        // 兜底层已捕获绝大多数异常；这里是最后防线，保证不丢数据
        finish(AI.fallback());
      });
    } else {
      finish(AI ? AI.fallback() : { analysis: {}, plans: [], categories: [], meta: { isDemo: true, source: "示范数据" } });
    }
  }

  /* ---------- 第 3 页：三方案 ---------- */
  function renderPlans() {
    var grid = $("plans-grid");
    grid.innerHTML = "";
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
    var items = state.draft.length ? state.draft : (D && D.final ? D.final.items : []);
    items.forEach(function (t) { ol.appendChild(el("li", null, t)); });
    var seal = $("final-seal");
    seal.textContent = state.confirmed ? "已确认" : "待教师确认";
    seal.classList.toggle("done", state.confirmed);
    $("confirm-check").checked = state.confirmed;
    $("btn-confirm").textContent = state.confirmed ? "已定稿" : "确认定稿";
    $("btn-confirm").disabled = state.confirmed;
  }

  /* ---------- 第 6 页：AI 改时段提示语 ----------
     2026-12-03 规格变更：教师确认后可用 AI 改写并写入选中时段的提示语。
     边界：只读时段列表；写入经 Store.patchTexts({tips})，只改选中时段，
     保留其他时段与 days/星期覆盖；「取消修改」绝不写存储。 */
  var Tips = root.ClassRulesTips;
  function deriveSlots() { return Tips ? Tips.deriveSlots(root.RHYTHM_DATA) : []; }
  function tipEntryText(name) { return Tips ? Tips.tipEntryText(root.Store, name) : ""; }

  function tipFeedback(msg, warn) {
    var f = $("tip-feedback");
    if (!f) return;
    f.textContent = msg || "";
    f.classList.toggle("warn", !!warn);
  }

  function refreshTipSource() {
    var tag = $("tip-source");
    if (!tag) return;
    var m = state.tipMeta;
    tag.textContent = m ? (m.source + (m.reason ? " · " + m.reason : "")) : "";
    tag.classList.toggle("live", !!(m && !m.isDemo));
  }

  function refreshTipButtons() {
    var btn = $("btn-tip-confirm");
    if (!btn) return;
    var text = $("tip-draft").value.trim();
    var max = AI && AI.TIP_MAX ? AI.TIP_MAX : 40;
    btn.disabled = !(state.confirmed && state.tipSlot && text && text.length <= max);
  }

  function renderTipPage(keepDraft) {
    var sel = $("tip-slot");
    if (!sel) return;
    if (!state.tipSlots.length) state.tipSlots = deriveSlots();
    if (!sel.options.length) {
      state.tipSlots.forEach(function (n) {
        var o = el("option", null, n);
        o.value = n;
        sel.appendChild(o);
      });
    }
    if (!state.tipSlot && state.tipSlots.length) state.tipSlot = state.tipSlots[0];
    sel.value = state.tipSlot || "";
    $("tip-current").textContent = tipEntryText(state.tipSlot) || "（这个时段还没有提示语）";
    if (!keepDraft) {
      $("tip-draft").value = "";
      state.tipDraft = "";
      state.tipMeta = null;
      tipFeedback("", false);
    }
    refreshTipSource();
    refreshTipButtons();
  }

  function generateTip() {
    if (!state.confirmed) { tipFeedback("请先在第 5 页勾选并确认定稿。", true); return; }
    if (!state.tipSlot) { tipFeedback("请先选一个时段。", true); return; }
    if (!AI || !AI.rewriteTip) { tipFeedback("当前版本不支持 AI 改写。", true); return; }
    tipFeedback("正在改写…", false);
    var rules = state.draft.length ? state.draft : (D && D.final ? D.final.items : []);
    AI.rewriteTip(rules, state.tipSlot, tipEntryText(state.tipSlot), state.ai).then(function (r) {
      state.tipDraft = r.text;
      state.tipMeta = r.meta;
      $("tip-draft").value = r.text;
      refreshTipSource();
      refreshTipButtons();
      tipFeedback(r.meta.isDemo ? "已用本地整理生成草稿，请核对后确定。" : "已用实时 AI 生成草稿，请核对后确定。", !!r.meta.isDemo);
    });
  }

  function applyTip() {
    var text = $("tip-draft").value.trim();
    var slot = state.tipSlot;
    if (!slot || !text || !state.confirmed) return;
    if (!root.Store) { tipFeedback("读不到本地存储，请用下一页的复制通道。", true); return; }
    if (AI && AI.validateTipText) {
      var v = AI.validateTipText(text);
      if (!v.ok) { tipFeedback("提示语不合规：" + v.errors.join(" / "), true); return; }
    }
    var tips = Tips.mergeTipTexts((root.Store.texts() || {}).tips, slot, text);
    root.Store.patchTexts({ tips: tips });
    state.tipMeta = null;
    refreshTipSource();
    renderTipPage(true);
    tipFeedback("已写入「" + slot + "」的提示语，回到大屏即可看到。", false);
  }

  function cancelTip() {
    $("tip-draft").value = "";
    state.tipDraft = "";
    state.tipMeta = null;
    refreshTipSource();
    refreshTipButtons();
    tipFeedback("已取消，没有写入任何数据。", false);
  }

  /* ---------- 第 7 页：复制到 ClassBeat（兜底通道，不写 patchTexts） ---------- */
  function toReminderText(items) {
    var text = (items || []).join("；");
    return text.length > 90 ? text.slice(0, 88) + "…" : text;
  }
  function renderCopy() {
    var items = state.draft.length ? state.draft : (D && D.final ? D.final.items : []);
    $("copy-preview").textContent = toReminderText(items);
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
      tag.textContent = "示范模式";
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
    $("btn-load-demo").addEventListener("click", function () {
      state.opinions = (D && D.opinions || []).map(function (t) { return { id: uid(), text: t }; });
      state.categories = AI ? AI.categorize(state.opinions) : state.opinions.map(function () { return "其他"; });
      renderOpinions();
    });

    $("btn-analyze").addEventListener("click", runAnalysis);
    $("btn-apply-draft").addEventListener("click", function () { syncDraft(); });

    $("confirm-check").addEventListener("change", function () {
      if (!this.checked) { state.confirmed = false; renderFinal(); renderCopy(); refreshTipButtons(); }
    });
    $("btn-confirm").addEventListener("click", function () {
      if (!$("confirm-check").checked) {
        $("confirm-hint").textContent = "请先勾选「我已逐条核对」。";
        return;
      }
      state.confirmed = true;
      $("confirm-hint").textContent = "已定稿：下一页可用 AI 改写时段提示语，也可继续复制文字。";
      renderFinal();
      renderCopy();
      refreshTipButtons();
    });

    $("tip-slot").addEventListener("change", function () {
      state.tipSlot = this.value;
      $("tip-current").textContent = tipEntryText(state.tipSlot) || "（这个时段还没有提示语）";
      cancelTip();
    });
    $("tip-draft").addEventListener("input", function () {
      state.tipDraft = this.value;
      refreshTipButtons();
    });
    $("btn-tip-generate").addEventListener("click", generateTip);
    $("btn-tip-confirm").addEventListener("click", applyTip);
    $("btn-tip-cancel").addEventListener("click", cancelTip);

    $("btn-copy").addEventListener("click", function () {
      var text = $("copy-preview").textContent;
      var fb = $("copy-feedback");
      var done = function () { fb.textContent = "已复制 ✓ 请到 ClassBeat 编辑页粘贴"; };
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
  }

  /* ---------- 启动 ---------- */
  function init() {
    loadAiConfig();
    buildDots();
    state.categories = state.opinions.map(function () { return "其他"; });
    renderOpinions();
    // 初始用兜底数据填充展示（明确标注示范），点「开始分析」再按配置走实时或兜底
    if (AI) {
      var fb = AI.fallback();
      state.analysis = fb.analysis;
      state.plans = fb.plans;
      state.meta = fb.meta;
    }
    renderAnalysis();
    renderPlans();
    renderEditPage();
    renderFinal();
    renderCopy();
    renderTipPage();
    syncAiUI();
    bind();
    pages[0].classList.add("active");
    updateNav();
  }

  root.ClassRulesLab = { init: init, state: state, goTo: goTo, runAnalysis: runAnalysis };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})(window);
