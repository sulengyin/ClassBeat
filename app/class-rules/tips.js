/* 时段提示语的纯数据逻辑（2026-12-03）。
   不碰 DOM、不碰网络，便于 node 单测；app.js 只做 UI 与写入时机。 */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ClassRulesTips = api;
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  /* 从主程序作息表派生可改的时段名：跳过上课块与无名块，按首次出现去重，
     再补上主程序 edit.js 里那三个固定栏目。 */
  function deriveSlots(rhythmData) {
    var seen = {}, out = [];
    var tt = rhythmData && rhythmData.timetable;
    var blocks = (tt && tt.blocks) || [];
    blocks.forEach(function (b) {
      var name = b && b.name ? String(b.name) : "";
      if (!name || b.type === "class" || seen[name]) return;
      seen[name] = 1;
      out.push(name);
    });
    ["晨间自主管理", "放学以后", "休息日"].forEach(function (n) {
      if (!seen[n]) { seen[n] = 1; out.push(n); }
    });
    return out;
  }

  /* 读一个时段当前生效的提示语：兼容旧字符串、{default,days,周几} 与旧键「早读」。 */
  function tipEntryText(store, name) {
    if (!store || typeof store.texts !== "function") return "";
    var tips = (store.texts() || {}).tips || {};
    var v = tips[name];
    if (typeof v === "string") return v;
    if (v && typeof v === "object") return String(v.default || "");
    if (name === "晨间自主管理") {
      var old = tips["早读"];
      if (typeof old === "string") return old;
      if (old && typeof old === "object") return String(old.default || "");
    }
    return "";
  }

  /* 只改选中时段的默认句，保留其他时段与 days / 星期覆盖。
     返回新的 tips 对象，不修改入参。 */
  function mergeTipTexts(tips, slot, text) {
    var out = Object.assign({}, tips || {});
    var old = out[slot];
    if (old && typeof old === "object" && !Array.isArray(old)) {
      var next = Object.assign({}, old);
      next.default = text;
      out[slot] = next;
    } else {
      out[slot] = text;
    }
    return out;
  }

  /* ---------- 时段的规范性表达（2026-12-03，需求 3）----------
     每个时段给一个稳定的英文 key + 短标签 + 改写侧重，便于两类使用：
     ① 后期在代码里直接用 tips[key] 定位修改某个时段；
     ② AI 据此为不同时段写不同的提示语（课间讲安全、午餐讲排队…）。
     注意：存储 key 仍是中文时段名（兼容已有数据），英文 key 只用于
     规范标注与后续代码引用，不写进 Store，避免破坏旧数据。 */
  var SLOT_META = {
    "晨间自主管理":     { key: "morning",      hint: "交作业、整理书包、安静入座" },
    "课间":             { key: "break",        hint: "先喝水如厕、不追跑、轻声休息" },
    "大课间":           { key: "bigBreak",     hint: "有序进场、活动安全、按时归位" },
    "眼保健操":         { key: "eyeCare",      hint: "闭眼按穴、坐姿端正、认真做操" },
    "午餐":             { key: "lunch",        hint: "排队取餐、安静用餐、餐后整理" },
    "午间":             { key: "noon",         hint: "安静休息、不打扰同学、准备下午" },
    "课后服务 · 第一时段": { key: "afterschool1", hint: "专注完成作业、有问题先记录" },
    "课后服务 · 第二时段": { key: "afterschool2", hint: "整理书包、核对物品、有序离校" },
    "放学以后":         { key: "afterSchool",  hint: "整理书包、路上注意安全、按时回家" },
    "休息日":           { key: "holiday",      hint: "好好休息、合理安排、明天见" }
  };

  /* 返回某时段的规范信息；未登记的时段给一个由中文名派生的稳定 fallback key */
  function describeSlot(name) {
    var meta = SLOT_META[name];
    if (meta) return { key: meta.key, hint: meta.hint, known: true };
    var slug = String(name || "slot").replace(/[^\u4e00-\u9fa5A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "");
    return { key: "slot_" + slug, hint: "", known: false };
  }

  /* 把可能很长的一段话拆成适合大屏的一条短句：取第一句、去空行、限长。
     大屏时段卡只占一行，长段会挤掉「下一节」等信息，故强制压短。 */
  function shortenTip(text, max) {
    var limit = max || 24;
    var s = String(text || "").trim();
    if (!s) return "";
    var first = s.split(/[。！？；;\n]/)[0].trim();
    if (first.length > limit) first = first.slice(0, limit - 1) + "…";
    return first;
  }

  /* ---------- 按条件触发的提示语（2026-12-03，用户新需求）----------
     固定时段名表达不了「每个课间」「每周二」「每天」「大扫除日」。
     新增独立的 texts.tipRules 数组，与旧 texts.tips 并存、互不破坏：
       { id, match: {type, subject?, days?, slot?, task?}, text, description }
     六类 match，灵感来自小岗位的打扫频率（每次/每天/每周/任务）：
       each-break      每个课间（普通课间实例，含大课间）
       daily           每天（可带时段，不带就是全天）
       weekday         每周几整天（修复「每周二出示提醒」认不出）
       weekday-slot    每周几的某个时段
       before-subject  每次某科课前（下一节是该科目时）
       task            特定日子（目前支持大扫除日）
     优先级：条件规则 > 固定时段提示语 > 系统默认文案。 */
  var RULE_TYPES = [
    { type: "each-break",     label: "每个课间" },
    { type: "daily",          label: "每天" },
    { type: "weekday",        label: "每周几" },
    { type: "weekday-slot",   label: "每周几某时段" },
    { type: "before-subject", label: "某科课前" },
    { type: "task",           label: "大扫除日" }
  ];
  var WEEKDAYS = ["周一", "周二", "周三", "周四", "周五"];
  var SLOT_ALIASES = { "中午": "午间", "午休": "午间", "早读": "晨间自主管理", "放学": "放学以后" };
  /* 与 ai.js 的 BANNED 对齐：规则提示语也要过一遍禁用词，AI 输出和手写草稿都拦 */
  var BANNED = ["笨蛋", "蠢", "差生", "罚站", "惩罚", "羞辱", "滚出去", "废物", "没救", "拖后腿"];
  function hasBanned(text) {
    var s = String(text || "");
    for (var i = 0; i < BANNED.length; i++) if (s.indexOf(BANNED[i]) >= 0) return true;
    return false;
  }

  function ruleType(type) {
    for (var i = 0; i < RULE_TYPES.length; i++) if (RULE_TYPES[i].type === type) return RULE_TYPES[i];
    return null;
  }

  function canonicalSlot(slot) {
    var s = String(slot == null ? "" : slot).trim();
    return SLOT_ALIASES[s] || s;
  }

  function weekdayText(days) {
    return (days || []).map(function (d) { return WEEKDAYS[d - 1] || ""; })
      .filter(Boolean).join("、");
  }
  function describeRule(match) {
    if (!match) return "";
    if (match.type === "each-break") return "每个课间";
    if (match.type === "before-subject") return "每次" + (match.subject || "某科") + "课前";
    var ds = weekdayText(match.days);
    if (match.type === "daily") return "每天" + (match.slot ? " · " + match.slot : "");
    if (match.type === "weekday") return "每" + (ds || "某天") + (match.slot ? " · " + match.slot : "");
    if (match.type === "weekday-slot") return "每" + (ds || "某天") + " · " + (match.slot || "某时段");
    if (match.type === "task") return match.task || "大扫除日";
    return "";
  }

  /* 校验并归一化一条规则。无效返回 null，不抛错。 */
  function normalizeRule(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    var m = raw.match;
    if (!m || typeof m !== "object") return null;
    var type = String(m.type || "");
    if (!ruleType(type)) return null;
    var match = { type: type };
    var days = (Array.isArray(m.days) ? m.days : [])
      .map(function (d) { return Number(d); })
      .filter(function (d) { return d >= 1 && d <= 5; });
    /* 去重、升序，保证「周二、周二」不会存两条 */
    days = days.filter(function (d, i) { return days.indexOf(d) === i; }).sort();
    var slot = canonicalSlot(m.slot);
    if (type === "before-subject") {
      var subject = String(m.subject || "").trim();
      if (!subject) return null;
      match.subject = subject;
    } else if (type === "daily") {
      if (slot) match.slot = slot;
    } else if (type === "weekday") {
      if (!days.length) return null;
      match.days = days;
      if (slot) match.slot = slot;
    } else if (type === "weekday-slot") {
      if (!days.length || !slot) return null;
      match.days = days;
      match.slot = slot;
    } else if (type === "task") {
      var task = String(m.task || "").trim();
      if (!task) return null;
      match.task = task;
    }
    var text = shortenTip(raw.text);
    if (!text || hasBanned(text)) return null;
    return {
      id: String(raw.id || ("r_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7))),
      match: match,
      text: text,
      description: String(raw.description || "").trim() || describeRule(match)
    };
  }

  /* 一次解析多条：去重（同条件只留一条）、限长、保留合法项。 */
  function normalizeRules(rawItems) {
    var out = [], seen = {};
    (Array.isArray(rawItems) ? rawItems : []).forEach(function (it) {
      var r = normalizeRule(it);
      if (!r) return;
      var sig = JSON.stringify(r.match);
      if (seen[sig]) return;
      seen[sig] = true;
      out.push(r);
    });
    return out;
  }

  /* 一条规则是否命中当前卡片。ctx: { type, name, weekday, nextSubject }。
     只在 rhythm.js 生成卡片时调用，那里才有下一节科目和今天周几。 */
  function slotHit(ctx, want) {
    if (!want) return true;
    /* 时段名可能被运行时改成「午间休息」，用前缀匹配兼容 */
    return ctx.type === want || canonicalSlot(ctx.name).indexOf(want) === 0;
  }
  function ruleMatches(rule, ctx) {
    if (!rule || !rule.match || !ctx) return false;
    var m = rule.match;
    if (m.type === "each-break") {
      return ctx.type === "break" || (ctx.type === "ritual" && /课间/.test(ctx.name || ""));
    }
    if (m.type === "before-subject") {
      return !!(ctx.nextSubject && ctx.nextSubject === m.subject);
    }
    if (m.type === "daily") {
      return slotHit(ctx, canonicalSlot(m.slot));
    }
    if (m.type === "weekday") {
      var wdOk = (m.days || []).indexOf(Number(ctx.weekday)) >= 0;
      return wdOk && slotHit(ctx, canonicalSlot(m.slot));
    }
    if (m.type === "weekday-slot") {
      var days = m.days || [];
      var dayOk = !days.length || days.indexOf(Number(ctx.weekday)) >= 0;
      return dayOk && slotHit(ctx, canonicalSlot(m.slot));
    }
    if (m.type === "task") {
      return !!ctx.isCleanDay && /大扫除|打扫/.test(String(m.task || ""));
    }
    return false;
  }

  /* 本地兜底解析：教师写一句话，没配实时 AI 时用正则认条件。
     认不出条件就返回 null（不编造），UI 会提示改成手动选条件。 */
  var SLOT_WORD = /(午间|中午|午休|午餐|大课间|课间|晨间自主管理|早读|放学以后|放学|眼保健操)/;
  function localParseRule(input) {
    var s = String(input || "").trim();
    if (!s) return null;
    var m = null, rest = s;
    var hit = s.match(/每次(.{1,8}?)课前/);
    if (hit) {
      m = { type: "before-subject", subject: hit[1].trim() };
      rest = s.replace(hit[0], "");
    } else if (/大扫除|打扫卫生|扫除/.test(s)) {
      m = { type: "task", task: "大扫除" };
      rest = s.replace(/大扫除|打扫卫生|扫除/g, "");
    } else if (/每个?课间/.test(s)) {
      m = { type: "each-break" };
      rest = s.replace(/每个?课间/g, "");
    } else {
      /* 教师口语常省略「每」：「周二」「星期二」「每星期三」「周4」都按每周重复处理，
         不必写全「每周二」才认得出。匹配整段前缀，避免把「每」留在提示语里。 */
      var wd = s.match(/(每星期|每周|星期|周)([一二三四五1-5])/);
      if (wd) {
        var map = { "一": 1, "二": 2, "三": 3, "四": 4, "五": 5 };
        var d = map[wd[2]] || Number(wd[2]);
        var sm = s.match(SLOT_WORD);
        if (sm) {
          m = { type: "weekday-slot", days: [d], slot: canonicalSlot(sm[1]) };
          rest = s.replace(wd[0], "").replace(sm[0], "");
        } else {
          /* 只说星期、没说时段：整天都出示，不再判为认不出 */
          m = { type: "weekday", days: [d] };
          rest = s.replace(wd[0], "");
        }
      } else if (/每天|每日/.test(s)) {
        var sm2 = s.match(SLOT_WORD);
        if (sm2) {
          m = { type: "daily", slot: canonicalSlot(sm2[1]) };
          rest = s.replace(/每天|每日/g, "").replace(sm2[0], "");
        } else {
          m = { type: "daily" };
          rest = s.replace(/每天|每日/g, "");
        }
      }
    }
    if (!m) return null;
    rest = rest.replace(/^[的，,。、\s]+/, "").replace(/^(提醒|请大家|大家|要|记得|出示|显示)+/, "")
      .replace(/^[的，,。、\s]+/, "").trim();
    var text = shortenTip(rest || s);
    if (!text) return null;
    return { match: m, text: text, description: describeRule(m) };
  }

  /* 一次改写所有时段的返回结构：校验每条按时段名归属、去重、限长。
     items 里每项 { slot, key, text }，便于 UI 逐条展示与单独确定。 */
  function normalizeTipItems(rawItems, slotNames) {
    var valid = {}, out = [], seen = {};
    (slotNames || []).forEach(function (n) { valid[n] = true; });
    (rawItems || []).forEach(function (it) {
      if (!it || typeof it !== "object") return;
      var slot = String(it.slot || "");
      if (!valid[slot] || seen[slot]) return;
      var text = shortenTip(it.text);
      if (!text) return;
      seen[slot] = true;
      out.push({ slot: slot, key: describeSlot(slot).key, text: text });
    });
    return out;
  }

  return {
    deriveSlots: deriveSlots,
    tipEntryText: tipEntryText,
    mergeTipTexts: mergeTipTexts,
    describeSlot: describeSlot,
    shortenTip: shortenTip,
    normalizeTipItems: normalizeTipItems,
    RULE_TYPES: RULE_TYPES,
    WEEKDAYS: WEEKDAYS,
    describeRule: describeRule,
    normalizeRule: normalizeRule,
    normalizeRules: normalizeRules,
    ruleMatches: ruleMatches,
    localParseRule: localParseRule,
    SLOT_META: SLOT_META
  };
});
