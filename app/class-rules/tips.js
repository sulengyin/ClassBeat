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
    SLOT_META: SLOT_META
  };
});
