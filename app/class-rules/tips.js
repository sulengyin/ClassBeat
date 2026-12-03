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

  return {
    deriveSlots: deriveSlots,
    tipEntryText: tipEntryText,
    mergeTipTexts: mergeTipTexts
  };
});
