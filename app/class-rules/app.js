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
    tipDrafts: {},
    tipMeta: null,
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

  /* ---------- 第 6 页：AI 批量改时段提示语（2026-12-03 需求 3/4）----------
     教师确认后，AI 一次为每个时段各生成一条 ≤24 字短提示语；每条可编辑、
     可单独确定/取消。写入经 Store.patchTexts({tips})，只改选中时段，
     保留其他时段与 days/星期覆盖；「取消」绝不写存储。
     时段带稳定英文 key（Tips.describeSlot），后期可直接按 key 定位修改。 */
  var Tips = root.ClassRulesTips;
  function deriveSlots() { return Tips ? Tips.deriveSlots(root.RHYTHM_DATA) : []; }
  function tipEntryText(name) { return Tips ? Tips.tipEntryText(root.Store, name) : ""; }
  function tipRules() {
    return state.draft.length ? state.draft : (D && D.final ? D.final.items : []);
  }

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
        renderSavedRules();
        ruleFeedback("已删除这条条件，不再出示。", false);
      });
      row.appendChild(del);
      box.appendChild(row);
    });
  }

  function fillSlotOptions(select, current) {
    if (!Tips || !Tips.SLOT_META) return;
    Object.keys(Tips.SLOT_META).forEach(function (name) {
      var o = el("option", null, name);
      o.value = name;
      if (name === current) o.selected = true;
      select.appendChild(o);
    });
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
        if (type === "weekday-slot") { draft.match.days = []; draft.match.slot = "课间"; }
        renderRuleDrafts();
      });
      fields.appendChild(selType);

      if (draft.match.type === "before-subject") {
        var subj = el("input");
        subj.type = "text";
        subj.value = draft.match.subject || "";
        subj.placeholder = "科目，如 数学";
        subj.addEventListener("input", function () { draft.match.subject = subj.value.trim(); });
        fields.appendChild(subj);
      } else if (draft.match.type === "weekday-slot") {
        var daysBox = el("div", "rule-days");
        (Tips ? Tips.WEEKDAYS : []).forEach(function (label, i) {
          var day = i + 1;
          var b = el("button", "rule-day" + ((draft.match.days || []).indexOf(day) >= 0 ? " on" : ""), String(day));
          b.type = "button";
          b.addEventListener("click", function () {
            var arr = draft.match.days || (draft.match.days = []);
            var p = arr.indexOf(day);
            if (p >= 0) arr.splice(p, 1); else arr.push(day);
            b.classList.toggle("on", p < 0);
          });
          daysBox.appendChild(b);
        });
        fields.appendChild(daysBox);
        var slotSel = el("select");
        fillSlotOptions(slotSel, draft.match.slot);
        slotSel.addEventListener("change", function () { draft.match.slot = slotSel.value; });
        fields.appendChild(slotSel);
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

  function applyRuleDraft(idx) {
    var d = state.ruleDrafts[idx];
    if (!d || !Tips || !Tips.normalizeRule) return;
    var rule = Tips.normalizeRule(d);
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
    state.ruleDrafts.splice(idx, 1);
    renderRuleDrafts();
    renderSavedRules();
    ruleFeedback("已生效：" + Tips.describeRule(rule.match) + "，回到大屏即可看到。", false);
  }

  /* 每个时段渲染一张小卡：key 徽标 + 时段名 + 侧重 + 当前句 + 可编辑草稿 + 确定/取消 */
  function renderTipList() {
    var box = $("tip-batch-list");
    if (!box) return;
    if (!state.tipSlots.length) state.tipSlots = deriveSlots();
    box.innerHTML = "";
    state.tipSlots.forEach(function (name) {
      var meta = Tips && Tips.describeSlot ? Tips.describeSlot(name) : { key: "", hint: "", known: false };
      var row = el("div", "tip-item");
      row.setAttribute("data-slot", name);

      var head = el("div", "tip-item-head");
      head.appendChild(el("span", "tip-key", meta.key));
      head.appendChild(el("b", null, name));
      if (meta.hint) head.appendChild(el("span", "tip-hint", "侧重：" + meta.hint));
      row.appendChild(head);

      var cur = el("div", "tip-item-current");
      cur.textContent = "当前：" + (tipEntryText(name) || "（还没有提示语）");
      row.appendChild(cur);

      var ta = el("textarea", "tip-item-draft");
      ta.rows = 2;
      ta.maxLength = AI && AI.BATCH_TIP_MAX ? AI.BATCH_TIP_MAX : 24;
      ta.value = state.tipDrafts[name] || "";
      ta.placeholder = "点上方按钮生成，或自己写一句（≤24 字）";
      ta.addEventListener("input", function () { state.tipDrafts[name] = ta.value; });
      row.appendChild(ta);

      var acts = el("div", "tip-item-actions");
      var ok = el("button", "btn tiny primary", "确定修改");
      ok.type = "button";
      ok.disabled = !state.confirmed;
      ok.addEventListener("click", function () { applyOneTip(name, ta.value); });
      var cancel = el("button", "btn tiny ghost", "取消");
      cancel.type = "button";
      cancel.addEventListener("click", function () {
        state.tipDrafts[name] = "";
        ta.value = "";
        tipFeedback("已取消「" + name + "」，没有写入任何数据。", false);
      });
      acts.appendChild(ok);
      acts.appendChild(cancel);
      row.appendChild(acts);
      box.appendChild(row);
    });
  }

  function generateAllTips() {
    if (!state.confirmed) { tipFeedback("请先在第 5 页勾选并确认定稿。", true); return; }
    if (!AI || !AI.rewriteAllTips) { tipFeedback("当前版本不支持批量改写。", true); return; }
    tipFeedback("AI 正在分析各时段…", false);
    var slots = (state.tipSlots.length ? state.tipSlots : (state.tipSlots = deriveSlots())).map(function (n) {
      var meta = Tips && Tips.describeSlot ? Tips.describeSlot(n) : {};
      return { name: n, hint: meta.hint || "" };
    });
    AI.rewriteAllTips(tipRules(), slots, state.ai).then(function (r) {
      state.tipMeta = r.meta;
      refreshTipSource();
      var items = Tips && Tips.normalizeTipItems
        ? Tips.normalizeTipItems(r.items, state.tipSlots) : r.items;
      items.forEach(function (it) { state.tipDrafts[it.slot] = it.text; });
      renderTipList();
      tipFeedback(r.meta.isDemo
        ? "已用本地整理生成各时段草稿，请核对后确定。"
        : "已用实时 AI 生成各时段草稿，请核对后确定。", !!r.meta.isDemo);
    });
  }

  function applyOneTip(slot, raw) {
    var text = String(raw || "").trim();
    if (!slot || !text || !state.confirmed) { tipFeedback("请先确认定稿，并写出提示语。", true); return; }
    if (!root.Store) { tipFeedback("读不到本地存储，请用下一页的复制通道。", true); return; }
    if (AI && AI.validateBatchTipText) {
      var v = AI.validateBatchTipText(text);
      if (!v.ok) { tipFeedback("提示语不合规：" + v.errors.join(" / "), true); return; }
    }
    var tips = Tips.mergeTipTexts((root.Store.texts() || {}).tips, slot, text);
    root.Store.patchTexts({ tips: tips });
    state.tipDrafts[slot] = "";
    renderTipList();
    tipFeedback("已写入「" + slot + "」的提示语，回到大屏即可看到。", false);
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
    $("btn-apply-draft").addEventListener("click", function () {
      syncDraft();
      /* 保存修订稿后自动翻到 05「我们的最终约定」，让思路顺着走。 */
      if (state.page === 4) goTo(5);
    });

    $("confirm-check").addEventListener("change", function () {
      if (!this.checked) { state.confirmed = false; renderFinal(); renderCopy(); renderTipList(); }
    });
    $("btn-confirm").addEventListener("click", function () {
      if (!$("confirm-check").checked) {
        $("confirm-hint").textContent = "请先勾选「我已逐条核对」。";
        return;
      }
      state.confirmed = true;
      $("confirm-hint").textContent = "已定稿：下一页可为各时段生成短提示语，也可继续复制文字。";
      renderFinal();
      renderCopy();
      renderTipList();
    });

    $("btn-tip-generate-all").addEventListener("click", generateAllTips);
    if ($("btn-rule-parse")) $("btn-rule-parse").addEventListener("click", parseRules);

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
    renderTipList();
    renderSavedRules();
    renderRuleDrafts();
    syncAiUI();
    bind();
    pages[0].classList.add("active");
    updateNav();
  }

  root.ClassRulesLab = { init: init, state: state, goTo: goTo, runAnalysis: runAnalysis };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})(window);
