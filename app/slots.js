/* 时段定义唯一真源（2026-12-07 同源改造）。
   不碰 DOM、不碰存储、不碰网络，便于 node 单测与两个页面共用。

   背景：此前大屏用 timetable.blocks[]，规则实验室用硬编码 SLOT_META，
   别名表与匹配逻辑各复制两份，AI prompt 又抄一份——老师改时段名或自定义
   时段时，实验室 droplist 不认、规则失效，只能「发现一个修一个」。
   本模块把时段名、别名、规则类型、禁用词、匹配逻辑收口到一处：
     - 大屏 index.html 与实验室 class-rules/index.html 都加载它；
     - rhythm.js、class-rules/tips.js、ai.js、app.js 都从这里取；
     - 时段列表从 RHYTHM_DATA.timetable.blocks[] 派生，老师改了就跟着变。

   UMD：浏览器挂 window.ClassBeatSlots；node 下 module.exports 供单测。 */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ClassBeatSlots = api;
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  /* 规范别名：老师口语/旧数据名 → 大屏规范时段名。
     这是唯一一份，写侧归一化和读侧匹配都用它。 */
  var ALIASES = {
    "中午": "午间", "午休": "午间", "早读": "晨间自主管理", "放学": "放学以后"
  };
  function canon(s) {
    var v = String(s == null ? "" : s).trim();
    return ALIASES[v] || v;
  }

  /* 时段的稳定英文 key 与提示侧重，供 AI 生成提示语、代码引用。
     key 是规范标注，不写进 Store；存储仍用中文时段名（兼容旧数据）。 */
  var SLOT_META = {
    "晨间自主管理":       { key: "morning",      hint: "交作业、整理书包、安静入座" },
    "课间":               { key: "break",        hint: "先喝水如厕、不追跑、轻声休息" },
    "大课间":             { key: "bigBreak",     hint: "有序进场、活动安全、按时归位" },
    "眼保健操":           { key: "eyeCare",      hint: "闭眼按穴、坐姿端正、认真做操" },
    "午餐":               { key: "lunch",        hint: "排队取餐、安静用餐、餐后整理" },
    "午间":               { key: "noon",         hint: "安静休息、不打扰同学、准备下午" },
    "课后服务 · 第一时段": { key: "afterschool1", hint: "专注完成作业、有问题先记录" },
    "课后服务 · 第二时段": { key: "afterschool2", hint: "整理书包、核对物品、有序离校" },
    "放学以后":           { key: "afterSchool",  hint: "整理书包、路上注意安全、按时回家" },
    "休息日":             { key: "holiday",      hint: "好好休息、合理安排、明天见" }
  };
  function describeSlot(name) {
    var meta = SLOT_META[name];
    if (meta) return { key: meta.key, hint: meta.hint, known: true };
    var slug = String(name || "slot").replace(/[^\u4e00-\u9fa5A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "");
    return { key: "slot_" + slug, hint: "", known: false };
  }

  var RULE_TYPES = [
    { type: "each-break",     label: "每个课间" },
    { type: "daily",          label: "每天" },
    { type: "weekday",        label: "每周几" },
    { type: "weekday-slot",   label: "每周几某时段" },
    { type: "before-subject", label: "某科课前" },
    { type: "task",           label: "大扫除日" }
  ];
  var WEEKDAYS = ["周一", "周二", "周三", "周四", "周五"];
  var BANNED = ["笨蛋", "蠢", "差生", "罚站", "惩罚", "羞辱", "滚出去", "废物", "没救", "拖后腿"];

  /* 三条固定栏目：大屏作息里没有，但实验室一直需要（放学后、休息日；
     晨间自主管理通常有，缺则补上）。 */
  var FIXED_SLOTS = ["晨间自主管理", "放学以后", "休息日"];

  /* 从大屏作息派生可选时段：跳过上课块与无名块，按首次出现去重，补固定栏目。
     这是「实验室时段与大屏同源」的关键——老师改了时段名、加了新时段，这里
     立刻跟着变，不再靠人工抄 SLOT_META。 */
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
    FIXED_SLOTS.forEach(function (n) {
      if (!seen[n]) { seen[n] = 1; out.push(n); }
    });
    return out;
  }

  /* 下拉选项：优先用大屏作息派生的时段；取不到作息（独立打开实验室页、
     数据还没装配）时退回 SLOT_META 的键，保证界面不空。 */
  function options(rhythmData) {
    var derived = deriveSlots(rhythmData);
    return derived.length ? derived : Object.keys(SLOT_META);
  }

  /* 时段名是否合法：规范名、别名、或从作息派生出来的名字都算。
     normalizeRule 用它拦截 AI 返回的错误时段，避免静默写盘。 */
  function isKnownSlot(name, rhythmData) {
    var v = canon(name);
    if (!v) return false;
    if (SLOT_META[v] || ALIASES[v]) return true;
    return deriveSlots(rhythmData).indexOf(v) >= 0;
  }

  /* 一个时段的匹配词表：规范名 + 别名 + 方言口语，按长度降序排，
     保证「大课间」先于「课间」、「放学以后」先于「放学」被正则命中。 */
  function slotWords(rhythmData) {
    var seen = {};
    var words = [];
    function add(w) { w = String(w || "").trim(); if (w && !seen[w]) { seen[w] = 1; words.push(w); } }
    Object.keys(SLOT_META).forEach(add);
    Object.keys(ALIASES).forEach(add);
    deriveSlots(rhythmData).forEach(add);
    words.sort(function (a, b) { return b.length - a.length; });
    return words;
  }

  /* 匹配：ctx = { type, name, weekday, nextSubject, isCleanDay }。
     这是唯一一份实现——大屏 rhythm.js 与实验室 tips.js 都调它，
     不再各存一份「影子实现」。 */
  function slotHit(ctx, want) {
    if (!want) return true;
    want = canon(want);
    /* 时段名可能被运行时改成「午间休息」，用前缀匹配兼容；
       类型名（noon/break）也认，便于老师写规范名。 */
    if (ctx.type === want || canon(ctx.name).indexOf(want) === 0) return true;
    /* 午间块的 name 来自当天 override 标题（午间休息/大扫除/自主作业），
       老师改标题时 slot:"午间" 不能失效——对 noon 类型始终认规范名「午间」。 */
    if (ctx.type === "noon" && want === "午间") return true;
    return false;
  }
  function eachBreak(ctx) {
    return ctx.type === "break" || (ctx.type === "ritual" && /课间/.test(ctx.name || ""));
  }
  function matchRule(rule, ctx) {
    if (!rule || !rule.match || ctx == null) return false;
    var m = rule.match;
    if (m.type === "each-break") return eachBreak(ctx);
    if (m.type === "before-subject") return !!(ctx.nextSubject && ctx.nextSubject === m.subject);
    if (m.type === "daily") return slotHit(ctx, canon(m.slot));
    if (m.type === "weekday") {
      return (m.days || []).indexOf(Number(ctx.weekday)) >= 0 && slotHit(ctx, canon(m.slot));
    }
    if (m.type === "weekday-slot") {
      var days = m.days || [];
      var dayOk = !days.length || days.indexOf(Number(ctx.weekday)) >= 0;
      return dayOk && slotHit(ctx, canon(m.slot));
    }
    if (m.type === "task") return !!ctx.isCleanDay && /大扫除|打扫/.test(String(m.task || ""));
    return false;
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

  return {
    ALIASES: ALIASES, canon: canon,
    SLOT_META: SLOT_META, describeSlot: describeSlot, FIXED_SLOTS: FIXED_SLOTS,
    RULE_TYPES: RULE_TYPES, WEEKDAYS: WEEKDAYS, BANNED: BANNED,
    deriveSlots: deriveSlots, options: options, isKnownSlot: isKnownSlot, slotWords: slotWords,
    slotHit: slotHit, eachBreak: eachBreak, matchRule: matchRule,
    describeRule: describeRule, weekdayText: weekdayText
  };
});
