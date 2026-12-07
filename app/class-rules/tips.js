/* 时段提示语的纯数据逻辑（2026-12-03）。
   不碰 DOM、不碰网络，便于 node 单测；app.js 只做 UI 与写入时机。 */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ClassRulesTips = api;
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  /* 时段定义统一走公共模块 app/slots.js（唯一真源）。
     2026-12-07 同源改造前，这里硬编码 SLOT_META/别名/匹配逻辑，
     与大屏 rhythm.js、AI prompt 各存一份；老师改时段名或自定义时段就失效。
     现在导出保持兼容（测试与 app.js 仍读 Tips.deriveSlots / Tips.SLOT_META），
     实现全部转调 Slots，本文件只保留提示语文本相关逻辑。 */
  var Slots = globalThis.ClassBeatSlots;
  function deriveSlots(rhythmData) {
    return Slots ? Slots.deriveSlots(rhythmData) : [];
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

  /* ---------- 时段的规范性表达 ----------
     英文 key / 改写侧重 / 别名统一来自公共模块 app/slots.js（唯一真源）。
     这里保留同名导出，供 app.js 下拉、AI prompt、既有测试读取。 */
  var SLOT_META = Slots ? Slots.SLOT_META : {};
  function describeSlot(name) {
    return Slots ? Slots.describeSlot(name) : { key: "slot_" + String(name || ""), hint: "", known: false };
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
  var RULE_TYPES = Slots ? Slots.RULE_TYPES : [];
  var WEEKDAYS = Slots ? Slots.WEEKDAYS : [];
  /* 禁用词与 AI 输出共用一份（app/slots.js），避免两处人工对齐漂移 */
  var BANNED = Slots ? Slots.BANNED : [];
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
    return Slots ? Slots.canon(slot) : String(slot == null ? "" : slot).trim();
  }

  function weekdayText(days) {
    return Slots ? Slots.weekdayText(days) : (days || []).map(function (d) { return WEEKDAYS[d - 1] || ""; }).filter(Boolean).join("、");
  }
  function describeRule(match) {
    return Slots ? Slots.describeRule(match) : "";
  }

  /* 校验并归一化一条规则。无效返回 null，不抛错。
     rhythmData 可选：传入后，老师自定义的时段名（大屏作息里的）也算合法；
     不传时只认 SLOT_META 与别名，避免 AI 返回的错误时段被静默写盘。 */
  function normalizeRule(raw, rhythmData) {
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
    /* 2026-12-07 同源改造：时段名必须能被大屏认出，否则拒绝——
       以前 AI 返回任意字符串也会写盘，界面显示正常、大屏永远不命中。 */
    if (slot && Slots && !Slots.isKnownSlot(slot, rhythmData)) return null;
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

  /* 一次解析多条：去重（同条件只留一条）、限长、保留合法项。
     rhythmData 可选，透传给 normalizeRule 做时段合法性校验。 */
  function normalizeRules(rawItems, rhythmData) {
    var out = [], seen = {};
    (Array.isArray(rawItems) ? rawItems : []).forEach(function (it) {
      var r = normalizeRule(it, rhythmData);
      if (!r) return;
      var sig = JSON.stringify(r.match);
      if (seen[sig]) return;
      seen[sig] = true;
      out.push(r);
    });
    return out;
  }

  /* 一条规则是否命中当前卡片。ctx: { type, name, weekday, nextSubject }。
     2026-12-07 同源改造：影子实现删除，统一转调公共模块 app/slots.js 的
     matchRule——与大屏 rhythm.js 用同一份逻辑，不再各存一份。 */
  function ruleMatches(rule, ctx) {
    return Slots ? Slots.matchRule(rule, ctx) : false;
  }

  /* 本地兜底解析：教师写一句话，没配实时 AI 时用正则认条件。
     认不出条件就返回 null（不编造），UI 会提示改成手动选条件。
     2026-12-07：词表由公共模块生成（含大屏自定义时段），不再手写。 */
  var SLOT_WORD = new RegExp("(" + (Slots ? Slots.slotWords().join("|") :
    "午间|中午|午休|午餐|大课间|课间|晨间自主管理|早读|放学以后|放学|眼保健操") + ")");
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
