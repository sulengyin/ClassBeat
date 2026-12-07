/* 节律计算：只依赖「某一天」的对象（运行时由 Runtime.day 现算），不碰 DOM。
   stateAt(day, 分钟) → 屏上该显示什么；dutiesAt(day, 分钟) → 值日条。

   两层：
   coreStateAt  只算"这是什么时段、说什么"
   stateAt      在 core 之上补视觉焦点（tone / focus / hints / timer）
   —— 拆两层是因为测试断言的是 core 的文案，视觉调整不该动文案。 */
(function (root) {
  "use strict";

  var CD = {
    class:  { mode: "off" },
    ritual: { mode: "off" },
    reading: { mode: "off" },
    break:  { mode: "untilNext", showFrom: 10 },
    meal:   { mode: "untilEnd",  showFrom: 5 },
    noon:   { mode: "untilEnd",  showFrom: 10 },
    after:  { mode: "off" },
    action: { mode: "untilEnd",  showFrom: 5 },
    before: { mode: "untilEnd",  showFrom: 30 }
  };

  /* 四色语义：绿=可以动，蓝=专注，琥珀=准备，红=立刻停。
     红不在这里产生——红色只由老师手动发出的紧急通知触发，见 PLAN 2.20。 */
  var TONE = {
    class: "blue", ritual: "blue", reading: "blue",
    break: "green", meal: "green", noon: "green", after: "green",
    before: "green", closed: "green",
    action: "amber", holiday: "neutral"
  };

  /* 收尾阈值：进入这段倒计时，焦点从"现在是什么"切到"还剩多久"。
     眼保健操不在此列——闭着眼做操，屏上跳数字只会让人偷看。 */
  var CLOSING = { break: 2, ritual: 3, noon: 3, meal: 5, action: 5 };

  /* 课前准备提前量：距下一节正式上课还有这么多分钟，就把下一节和要带的东西
     放上屏。普通课间、大课间、眼保健操、大扫除都适用；
     午餐/午间/放学不提示（见 PREVIEW_KINDS）。 */
  var PREP_LEAD = 10;
  var PREVIEW_KINDS = { break: 1, ritual: 1, action: 1 };

  /* 动作提示只在刚下课的头 2 分钟出现。挂一整天等于没有提示。
     课间例外：整段都留着"喝水 / 上厕所"，因为这两件事贯穿整个课间。 */
  var HINTS = {
    meal:  ["排队打饭", "安静吃饭"],
    noon:  ["闭眼休息", "不说话"],
    closed: ["整理书包", "排队", "路上注意安全"]
  };

  var DEFAULT_BREAK_ACTIONS = ["喝水", "上厕所"];

  function t2m(s) {
    var p = s.split(":");
    return parseInt(p[0], 10) * 60 + parseInt(p[1], 10);
  }

  function m2t(m) {
    var h = Math.floor(m / 60), mm = Math.floor(m % 60);
    return (h < 10 ? "0" : "") + h + ":" + (mm < 10 ? "0" : "") + mm;
  }

  function mmss(min) {
    var s = Math.max(0, Math.ceil(min * 60));
    var m = Math.floor(s / 60), ss = s % 60;
    return m + ":" + (ss < 10 ? "0" : "") + ss;
  }

  function human(minutes) {
    var m = Math.ceil(minutes);
    if (m <= 0) return "马上";
    if (m < 60) return m + " 分钟";
    var h = Math.floor(m / 60), r = m % 60;
    return h + " 小时" + (r ? " " + r + " 分" : "");
  }

  function blockIndexAt(day, m) {
    var t = day.timeline;
    for (var i = 0; i < t.length; i++) {
      if (m >= t2m(t[i].start) && m < t2m(t[i].end)) return i;
    }
    return -1;
  }

  function nextOfType(day, from, type) {
    for (var i = from + 1; i < day.timeline.length; i++) {
      if (day.timeline[i].type === type) return day.timeline[i];
    }
    return null;
  }

  /* 提前量可配：opts.prepLead 来自本机偏好，没给就用默认 10 分钟。
     小于 0 视为不启用。 */
  function prepLeadOf(opts) {
    var v = opts && opts.prepLead;
    v = (v == null || v === "") ? NaN : Number(v);
    return isFinite(v) && v >= 0 ? v : PREP_LEAD;
  }

  /* 界面输入的归一处：空 = 恢复默认；0、负数、非数字都不接受（返回 null，
     由调用方保持原值并提示）；超过 30 夹到 30；小数取整。 */
  function normalizePrepLead(v) {
    if (v == null || (typeof v === "string" && v.trim() === "")) return PREP_LEAD;
    var n = Number(v);
    if (!isFinite(n) || n < 1) return null;
    return Math.min(30, Math.round(n));
  }

  /* 距下一节正课开始 lead 分钟内，这段休息/活动要把下一节露出来；
     没有后续课程、或还早，就返回 null。
     午餐、午间不在此列：那两段要留给吃饭和休息，不挂"下一节"。 */
  function previewClass(day, i, minutes, lead) {
    var b = day.timeline[i];
    if (!PREVIEW_KINDS[b.type]) return null;
    var nc = nextOfType(day, i, "class");
    if (!nc) return null;
    return (t2m(nc.start) - minutes) <= lead ? nc : null;
  }

  function prepNext(nc) {
    return { subject: nc.subject, teacher: nc.teacher, periodNo: nc.periodNo };
  }

  /* 晨间不出准备清单——课前那点时间，列书单没用。
     大字留给老师自己写，提醒事项单独做黄色贴纸。
     准备清单只在紧邻上课的课间出现，见下面 break 分支。 */

  /* 「提醒事项」按星期配；没配这一天就用「每天」那条。
     它比晨间建议更重要，所以单独一块、单独上色，不和普通清单混在一起。 */
  /* 比较两句话是不是同一句：标点和空白不算区别。
     晨间第二行和提醒事项默认就是同一句，别在屏上贴两遍。 */
  function bare(t) {
    return String(t == null ? "" : t)
      .replace(/\s+/g, "")
      .replace(/[。！？!?，,；;、.]+$/, "");
  }

  function reminderFor(opts, day) {
    var R = opts && opts.texts && opts.texts.reminders;
    if (!R) return "";
    /* 老师选了「每周几」就只在那几天显示（0.3.14）；没选（缺 days）
       等于每天。旧的按星期单独填的条目照旧生效。 */
    var days = R.days;
    if (days && days.length && days.indexOf(day.weekday) < 0) return "";
    var v = R[String(day.weekday)];
    if (v == null || String(v).trim() === "") v = R["default"];
    return (v == null ? "" : String(v)).trim();
  }

  /* 晨间贴纸的文字只有一个来源：提示语编辑里「晨间自主管理」那一格
     （真机反馈 2026-11-20：老师和旧贴纸看成同一个东西，就让它真的是）。
     条目形状和 reminders 一致：字符串 = 每天这句；对象 = {default, days?,
     [星期几]: 覆盖}。旧配置没写过这一格时，回退 reminders（老机器不变）。
     旧配置块名可能还是「早读」，两个键都认。 */
  function tipEntryText(e, weekday) {
    if (e == null) return null;
    if (typeof e === "string") return e.trim() ? e.trim() : "";
    var days = e.days;
    if (days && days.length && days.indexOf(weekday) < 0) return "";
    var v = e[String(weekday)];
    if (v == null || String(v).trim() === "") v = e["default"];
    return (v == null ? "" : String(v)).trim();
  }

  /* 条件规则匹配（与 class-rules/tips.js:ruleMatches 同逻辑）。
     主屏 index.html 不加载 class-rules 子模块脚本，故这里独立实现一份，
     避免大屏依赖规则页模块。ctx 需要今天周几与下一节科目，只有卡片生成处有。 */
  var SLOT_ALIAS = { "中午": "午间", "午休": "午间", "早读": "晨间自主管理", "放学": "放学以后" };
  function canonSlot(s) {
    s = String(s == null ? "" : s).trim();
    return SLOT_ALIAS[s] || s;
  }
  function slotHit(ctx, want) {
    if (!want) return true;
    /* 时段名可能被运行时改成「午间休息」，用前缀匹配兼容；
       类型名（noon/break）也认，便于老师写规范名。 */
    return ctx.type === want || canonSlot(ctx.name).indexOf(want) === 0;
  }
  function matchTipRule(rule, ctx) {
    if (!rule || !rule.match || ctx == null) return false;
    var m = rule.match;
    if (m.type === "each-break") {
      return ctx.type === "break" || (ctx.type === "ritual" && /课间/.test(ctx.name || ""));
    }
    if (m.type === "before-subject") {
      return !!(ctx.nextSubject && ctx.nextSubject === m.subject);
    }
    if (m.type === "daily") {
      return slotHit(ctx, canonSlot(m.slot));
    }
    if (m.type === "weekday") {
      var wdOk = (m.days || []).indexOf(Number(ctx.weekday)) >= 0;
      return wdOk && slotHit(ctx, canonSlot(m.slot));
    }
    if (m.type === "weekday-slot") {
      var days = m.days || [];
      var dayOk = !days.length || days.indexOf(Number(ctx.weekday)) >= 0;
      return dayOk && slotHit(ctx, canonSlot(m.slot));
    }
    if (m.type === "task") {
      return !!ctx.isCleanDay && /大扫除|打扫/.test(String(m.task || ""));
    }
    return false;
  }
  /* 同时命中的规则可能不止一条，全部收回来交给便利贴轮播。
     不再只取第一条——老师写了「每个课间」和「每次数学课前」时，
     两条都该被看见，但不能堆在一屏里，所以由屏幕端逐条放。 */
  function tipRuleTexts(opts, day, b, card) {
    var rules = opts && opts.texts && opts.texts.tipRules;
    if (!Array.isArray(rules) || !rules.length) return [];
    var next = (card._next && card._next.subject) ||
      (card._ctx && card._ctx.next && card._ctx.next.subject) || "";
    /* 大扫除日：午间预设为 clean（午间规则 weekRule 的「2:clean」）。
       task 类型规则据此命中，不需要老师额外维护一张「特殊日」表。 */
    var isCleanDay = !!(day.noon && day.noon.preset === "clean");
    var ctx = { type: b.type, name: b.name || "", weekday: day.weekday,
                nextSubject: next, isCleanDay: isCleanDay };
    var out = [];
    for (var i = 0; i < rules.length; i++) {
      var r = rules[i];
      if (!r || r.enabled === false) continue;
      if (matchTipRule(r, ctx)) {
        var t = String(r.text || "").trim();
        if (t) out.push(t);
      }
    }
    return out;
  }

  function morningReminder(opts, day) {
    var tips = opts && opts.texts && opts.texts.tips;
    if (tips) {
      var e = tips["晨间自主管理"] != null ? tips["晨间自主管理"] : tips["早读"];
      if (e != null) {
        var v = tipEntryText(e, day.weekday);
        if (v != null) return v;
      }
    }
    return reminderFor(opts, day);
  }

  /* picks：老师逐段勾选（prefs.cdPicks，null = 跟随推荐/旧的三档模式）。
     勾选优先级高于 mode：勾了就显示、去勾就隐藏；勾选一个推荐里没有的段
     （如上课）时给它 untilEnd/10 分钟的默认窗口，别让数字一闪而过。 */
  function countdownFor(kind, remainMin, mode, picks) {
    var conf = CD[kind] || { mode: "off" };
    var has = picks && Object.prototype.hasOwnProperty.call(picks, kind);
    if (has) {
      if (!picks[kind]) return { visible: false };
      if (conf.mode === "off") conf = { mode: "untilEnd", showFrom: 10 };
    } else {
      if (mode === "off") return { visible: false };
      if (mode === "all") conf = { mode: conf.mode === "off" ? "untilEnd" : conf.mode, showFrom: Infinity };
    }
    if (conf.mode === "off") return { visible: false };
    var visible = remainMin <= (conf.showFrom || 0) && remainMin > -0.5;
    return {
      visible: visible,
      mode: conf.mode,
      showFrom: conf.showFrom || 0,
      remainMin: remainMin,
      text: conf.mode === "untilNext" ? "还有 " + human(remainMin) : "还剩 " + human(remainMin)
    };
  }

  /* 「晨间自主管理 / 放学后 / 休息日」不是作息表里的块，是两头。
     它们的话也只由老师定，所以同样要能被 texts 覆盖。 */
  function stageText(opts, kind, field, fallback) {
    var st = opts && opts.texts && opts.texts.stage;
    var v = st && st[kind] ? st[kind][field] : null;
    return (v != null && v !== "") ? v : fallback;
  }

  /* 「早读」自 0.2.1 起改叫「晨间自主管理」。旧配置里块名存的还是「早读」，
     只在读取时换成新名显示；老师本地的数据一个字都不动，导出仍是原样。 */
  var READING_NAME = "晨间自主管理";
  function blockName(b) {
    if (!b) return "";
    if (b.type === "reading" && (!b.name || b.name === "早读")) return READING_NAME;
    return b.name || "";
  }

  function coreStateAt(day, minutes, opts) {
    opts = opts || {};
    var mode = opts.countdownMode || "auto";
    var picks = opts.cdPicks || null;

    if (!day || day.inSchool === false) {
      return {
        kind: "holiday",
        title: stageText(opts, "holiday", "title", "今天不上学"),
        sub: "",
        /* 这是阶段问候语（第二行），不是规则共创提示语：只回主区大字下方，
           不占右侧便利贴，见 screen.js 的 stickyTip / afterText。 */
        noteKind: "greeting",
        note: stageText(opts, "holiday", "note", "好好休息，明天见"),
        meta: [], items: [], countdown: { visible: false }, clock: m2t(minutes)
      };
    }

    var t = day.timeline;
    var first = t2m(t[0].start), last = t2m(t[t.length - 1].end);
    var i = blockIndexAt(day, minutes);

    if (i < 0) {
      if (minutes < first) {
        /* 到校到第一节课打铃前整段都是晨间自主管理：
           作息第一块（晨间）之前的时间也并进来，不再单独有「到校前」。
           大字和第二行仍取 stage.before 的两个字段，空着就回退「晨间自主管理」。 */
        var remEarly = morningReminder(opts, day);
        var noteEarly = stageText(opts, "before", "note", "");
        var bigEarly = stageText(opts, "before", "title", "");
        /* 这一段从「到校」算起；没有到校时刻就按第一块前 40 分钟兜底。
           结束点始终是作息第一块的开始，不写死 8:10。 */
        var arriveMin = null;
        (day.marks || []).forEach(function (m) {
          if (arriveMin == null && m.kind === "arrive") arriveMin = t2m(m.at);
        });
        var earlyStart = (arriveMin != null && arriveMin < first) ? arriveMin : first - 40;
        return {
          kind: "reading",
          title: String(bigEarly == null ? "" : bigEarly).trim() || READING_NAME,
          sub: "",
          note: remEarly && bare(remEarly) === bare(noteEarly) ? "" : noteEarly,
          reading: true,
          meta: [],
          items: [],
          lines: remEarly
            ? [{ kind: "reminder", label: "提醒事项", items: [remEarly] }]
            : [],
          countdown: countdownFor("reading", first - minutes, mode, picks),
          clock: m2t(minutes),
          _ctx: { type: "reading", remain: first - minutes, dur: Math.max(first - earlyStart, 1) }
        };
      }
      if (minutes < last) {
        /* 两块之间的空档：作息没排到的时间，中午也可能是空档
           （午间与第一节之间）。不能显示「放学了」——那会把全班吓到，
           按课间对待，指向下一块（真机 2026-11-20）。 */
        var nb = null;
        for (var k = 0; k < t.length; k += 1) {
          if (t2m(t[k].start) > minutes) { nb = t[k]; break; }
        }
        var gapRemain = nb ? t2m(nb.start) - minutes : 0;
        return {
          kind: "break",
          title: (opts.texts && opts.texts.breakTitle) || "课间",
          sub: nb && nb.type === "class" ? "下一节 " + (nb.subject || "")
                 : (nb ? "下一节 " + (blockName(nb) || "") : ""),
          note: "喝水、如厕，回来准备下节课",
          meta: [], items: [],
          countdown: countdownFor("break", gapRemain, mode, picks),
          clock: m2t(minutes),
          _next: nb ? prepNext(nb) : null,
          _ctx: { type: "break", remain: gapRemain,
                  dur: Math.max(gapRemain, 1),
                  next: nb ? { type: nb.type, name: nb.name, subject: nb.subject } : null }
        };
      }
      return {
        kind: "closed",
        title: stageText(opts, "closed", "title", "放学了"),
        sub: "",
        /* 同休息日：放学这句是阶段问候语，只回大字下方，不进便利贴。 */
        noteKind: "greeting",
        note: stageText(opts, "closed", "note", "整理好书包，路上注意安全"),
        meta: [], items: [], countdown: { visible: false }, clock: m2t(minutes),
        _ctx: { type: "closed", remain: 0, dur: 0 }
      };
    }

    var b = t[i];
    var remain = t2m(b.end) - minutes;
    var lead = prepLeadOf(opts);
    var card = { kind: b.type, title: blockName(b), sub: "", note: b.tip || "",
                 meta: [], items: b.items || [], countdown: countdownFor(b.type, remain, mode, picks),
                 clock: m2t(minutes), range: b.start + "–" + b.end,
                 _ctx: { type: b.type, remain: remain, dur: t2m(b.end) - t2m(b.start),
                         start: b.start, end: b.end, index: i,
                         next: t[i + 1] ? { type: t[i + 1].type, name: t[i + 1].name,
                                            subject: t[i + 1].subject } : null } };

    if (b.type === "reading") {
      var firstClass = t.filter(function (x) { return x.type === "class"; })[0];
      var rem = morningReminder(opts, day);
      /* 晨间大字用设置里「晨间自主管理 · 大字」那个框；
         没填或只有空白就回退块名（默认就是「晨间自主管理」）。
         学习建议仍不上屏，旧数据原样留在存储里。 */
      var big = stageText(opts, "before", "title", "");
      card.title = String(big == null ? "" : big).trim() || blockName(b);
      card.sub = firstClass && firstClass.subject ? "第 1 节 " + firstClass.subject : "";
      /* 第二行用「晨间自主管理 · 第二行」，整段晨间都跟着显示 */
      card.note = stageText(opts, "before", "note", "");
      card.items = [];
      card.reading = true;
      card.lines = [];
      /* 提醒事项是这一段唯一要贴出来的东西；
         这句话和晨间第二行一样时，仍然要贴黄色便签——纯文字不够醒目，
         重复的那行正文就不再显示，避免同一句出现两次。 */
      if (rem) {
        card.lines.push({ kind: "reminder", label: "提醒事项", items: [rem] });
        if (bare(rem) === bare(card.note)) card.note = "";
      }
    }

    if (b.type === "class") {
      card.title = "第 " + b.periodNo + " 节 · " + (b.subject || "—");
      card.sub = b.teacher || "";
      card.note = "";
      if (b.place) card.meta.push({ label: "地点", value: b.place });
    }

    if (b.type === "break") {
      var nc = previewClass(day, i, minutes, lead);
      card.title = (opts.texts && opts.texts.breakTitle) || "课间";
      card.sub = nc ? "下一节 " + (nc.subject || "") : "";
      /* 2026-12-03：这里原先无条件覆盖 card.note，导致老师写给「课间」的
         提示语永远不显示。改为：有自定义提示语就保留，没有才走默认文案；
         准备用品的提示仍要盖过默认文案（它更具体、更及时）。 */
      var customNote = card.note;
      if (!customNote) card.note = "喝水、如厕，回来准备下节课";
      if (nc) {
        if (nc.teacher) card.meta.push({ label: "任课", value: nc.teacher });
        if (nc.place) card.meta.push({ label: "地点", value: nc.place });
        /* 距上课 10 分钟内才把用品提上来：够拿东西，又不至于整个长课间都在搬家。 */
        if (nc.prep && nc.prep.items && nc.prep.items.length) {
          card.items = nc.prep.items;
          if (!customNote) card.note = "下节课要用，现在就摆好";
        }
      }
      card._next = nc ? prepNext(nc) : null;
    }

    /* 大课间、眼保健操、大扫除：先保留活动本身（标题、安全提示、任务），
       最后 10 分钟再把下一节和要带的东西接在下面，互不覆盖。 */
    if (b.type === "ritual" || b.type === "action") {
      var na = previewClass(day, i, minutes, lead);
      if (na) {
        card.sub = "下一节 " + (na.subject || "");
        card._next = prepNext(na);
        if (na.prep && na.prep.items && na.prep.items.length) card.prepItems = na.prep.items;
      }
    }

    if (b.type === "noon") {
      var ncNoon = nextOfType(day, i, "class");
      card.title = b.name || "午间";
      card.note = b.tip || "";
      if (ncNoon && ncNoon.prep && ncNoon.prep.level >= 2 && ncNoon.prep.items.length) {
        card.meta.push({ label: "下午第一节", value: ncNoon.subject + " · " + ncNoon.prep.items.join("、") });
      }
    }

    if (b.type === "action") {
      card.note = b.tip || "";
    }

    /* 条件规则优先级最高：教师明确设的「每个课间 / 某科课前 / 每周几某时段」
       覆盖固定时段提示语与系统默认文案，准备窗口（有下一节）时也不再让位。
       命中的全部规则交给便利贴轮播；card.ruleTip 留作首条，兼容既有断言。 */
    var ruleTips = tipRuleTexts(opts, day, b, card);
    if (ruleTips.length) {
      card.ruleTips = ruleTips;
      card.ruleTip = ruleTips[0];
      card.note = ruleTips[0];
    }

    /* 规则共创定稿条款（teacher 点「确认定稿」写入 texts.rulesDigest）也是提示语，
       走便利贴自动轮播。优先于 b.tip 时段默认文案，不及条件规则；
       准备窗口（_next）让位逻辑交给 stickyTip 统一判断。

       2026-12-07 修复：定稿条款不再无条件全程显示。一旦教师配置了任何
       生效条件规则（如「每个课间」，写进 texts.tipRules），便利贴就完全
       由条件规则驱动——否则非课间时段 ruleTips 为空，便利贴回落到
       digestTips，表现为「设了只在课间出现，却一直显示」。
       只有当没有任何生效条件规则时，定稿条款才作为兜底全程展示。 */
    var hasActiveRule = false;
    var allRules = opts && opts.texts && opts.texts.tipRules;
    if (Array.isArray(allRules)) {
      for (var ri = 0; ri < allRules.length; ri++) {
        if (allRules[ri] && allRules[ri].enabled !== false) { hasActiveRule = true; break; }
      }
    }
    if (!hasActiveRule && !(card.ruleTips && card.ruleTips.length)) {
      var digest = opts && opts.texts && opts.texts.rulesDigest;
      if (Array.isArray(digest) && digest.length) card.digestTips = digest.slice();
    }

    return card;
  }

  /* 倒计时后面接的是什么，文案要说对：
     "还有 3 分钟" 后面可能是上课，也可能是课间（午间之后就是课间）。
     正课要带课名（真机 2026-11-20：午间收尾只剩「0:48 后上课」，
     老师不知道下一节是什么课），别的块有名字就带名字。 */
  function nextLabelOf(n) {
    if (!n) return "";
    if (n.type === "class") return n.subject ? "后上" + n.subject + "课" : "后上课";
    if (n.type === "break") return "后课间";
    if (n.type === "meal") return "后午餐";
    if (n.type === "after") return "后课后服务";
    return "后" + (n.name || "");
  }

  function isEyeExercise(card) {
    return card.kind === "ritual" && /眼保健操/.test(card.title || "");
  }

  /* 视觉焦点：同一段内容，随时间推移换主角。
     课间前段主角是"现在是什么"，最后 2 分钟主角变成"还剩多久"。 */
  function stateAt(day, minutes, opts) {
    var card = coreStateAt(day, minutes, opts);
    var ctx = card._ctx;
    var kind = card.kind;
    var mode = (opts && opts.countdownMode) || "auto";

    card.tone = TONE[kind] || "green";
    card.focus = "status";
    card.hints = [];
    card.timer = "";
    card.nextLabel = "";

    if (!ctx || kind === "holiday") {
      delete card._ctx;
      return card;
    }

    var remain = ctx.remain || 0;
    var picks = (opts && opts.cdPicks) || null;
    var hasPick = !!(picks && Object.prototype.hasOwnProperty.call(picks, kind));
    var closing = isEyeExercise(card) ? 0 : (CLOSING[kind] || 0);

    /* 三档全局开关：关掉就一律不切；全开就从进入这一段就开始倒计时。
       有逐段勾选时三档让位（勾选优先级更高，见 countdownFor）。 */
    if (mode === "off" && !hasPick) closing = 0;
    if (mode === "all" && closing) closing = ctx.dur;

    /* 老师逐段勾选（0.3.14 弹窗）：勾了就按 CD 窗口出倒计时，去勾就
       连收尾倒计时一起静音。此前 card.countdown 算完没有消费方，
       弹窗一直是「落盘不生效」——真机反馈 2026-11-20 才发现。 */
    if (hasPick) {
      if (card.countdown && card.countdown.visible) {
        card.focus = "countdown";
        card.timer = mmss(remain);
        card.nextLabel = nextLabelOf(ctx.next);
        /* 收尾只用琥珀，不用红——红留给老师手动发的紧急通知 */
        if (card.tone === "green") card.tone = "amber";
        card.hints = [];
      }
    } else if (closing && remain <= closing) {
      card.focus = "countdown";
      card.timer = mmss(remain);
      card.nextLabel = nextLabelOf(ctx.next);
      /* 收尾只用琥珀，不用红——红留给老师手动发的紧急通知 */
      if (card.tone === "green") card.tone = "amber";
      card.hints = [];
    } else if (kind === "break") {
      /* 课间整段都留这两件事，不闪 */
      card.hints = (opts && opts.texts && opts.texts.breakActions) || DEFAULT_BREAK_ACTIONS;
    } else if (kind === "meal") {
      var elapsed = (ctx.dur || 0) - remain;
      if (elapsed <= 2) card.hints = HINTS[kind] || [];
    } else if (kind === "closed") {
      card.hints = HINTS.closed;
    }

    card.lines = linesFor(card, kind, opts);
    delete card._ctx;
    return card;
  }

  /* 两行：先"现在去做什么"，再"带什么"。
     任务类（大扫除、午间作业）的条目本身是动作，不要套"准备好："。 */
  var TASK_KIND = { noon: 1, action: 1, meal: 1 };

  function linesFor(card, kind, opts) {
    /* 早读的行是 coreStateAt 里直接给的（建议 + 提醒），别再拼一遍 */
    if (card.reading) return card.lines || [];
    var T = (opts && opts.texts) || {};
    var label = T.prepLabel || "准备好";
    var out = [];
    var items = card.items || [];

    if (items.length) {
      if (TASK_KIND[kind]) out.push({ kind: "action", items: items });
      else out.push({ kind: "prep", label: label, items: items });
    }

    /* 活动类（大课间/大扫除）自己的任务不动，下一节的用品单独起一行 */
    var prep = card.prepItems || [];
    if (prep.length) out.push({ kind: "prep", label: label, items: prep });

    if (card.hints && card.hints.length) out.unshift({ kind: "action", items: card.hints });
    return out;
  }

  /* 值日条：同组合并 → 按 order → 最多 3 条；有临时任务时日常岗位让位 */
  function dutiesAt(day, minutes) {
    if (!day || day.inSchool === false) return { items: [], overflow: 0 };

    var active = day.duties.filter(function (d) {
      return minutes >= t2m(d.at) && minutes < t2m(d.end);
    });

    var merged = [], byKey = {}, each = [];

    active.forEach(function (d) {
      if (d.grp) {
        if (!byKey[d.grp]) {
          byKey[d.grp] = { key: d.grp, name: d.grp, tasks: [], people: [], order: d.order,
                           assign: d.assign, unknown: false, pending: [] };
          merged.push(byKey[d.grp]);
        }
        var g = byKey[d.grp];
        if (g.tasks.indexOf(d.name) < 0) g.tasks.push(d.name);
        (d.people || []).forEach(function (p) {
          if (g.people.indexOf(p) < 0) g.people.push(p);
        });
        /* 以前这里是一票否决：组里任一岗位没排人，整组就显示「待定」。
           于是老师给扫地指定了人，屏上照样只有一个「待定」——他选的
           那个人一个都看不见。改成先记下「哪几项还没排」，
           整组一个人都没有时才算未知（见下面的收口）。 */
        if (d.status !== "ok" && g.pending.indexOf(d.name) < 0) g.pending.push(d.name);
        g.order = Math.min(g.order, d.order);
        g.assign = d.assign === "self-organize" ? "self-organize" : g.assign;
        return;
      }
      if (d.freqKind === "each" || d.freqKind === "present") {
        /* 时段常驻（present）是老师特意在三个时段里勾的岗位，必须看得见：
           用普通卡片样式（有边框、有底），不再和「每节课」(each) 一样当灰字。
           （2026-11-26 真机反馈：勾了常驻却像没出现） */
        each.push({ key: d.roleId, name: d.name, tasks: [], people: d.people || [],
                    order: d.order, assign: d.assign, unknown: d.status !== "ok",
                    quiet: d.freqKind === "each",
                    pending: [] });
        return;
      }
      merged.push({ key: d.roleId, name: d.name, tasks: [], people: d.people || [],
                    order: d.order, assign: d.assign, unknown: d.status !== "ok", pending: [] });
    });

    /* 有人的组就不是未知：pending 只用来在详情里提示还差哪几项 */
    merged.forEach(function (g) {
      g.unknown = !g.people.length;
    });

    /* 2026-11-27 修复：以前是 `merged.length ? merged : each`，只要本段有
       任意日常岗位，常驻（present）就被整段丢弃——老师专门勾了「时段常驻」
       却看不见，和 0.5.13 修的「常驻像没出现」是同一个坑的残留（那次只修了
       降权样式，没修共显）。现在把常驻从 each 里拆出来单独并进去：
         · 日常 merged + 常驻 present 一起显示；
         · 「每节课」each 仍然只在没有常驻/日常时兜底（它才是让位对象）；
         · quiet 只在只剩降权的 each 时为真。 */
    var steady = each.filter(function (x) { return x.quiet === false; });
    var filler = each.filter(function (x) { return x.quiet === true; });
    var items = merged.concat(steady);
    if (!items.length) items = filler;
    items.sort(function (a, b) { return a.order - b.order; });

    /* 0.3.23 起不截断：全部渲染，屏面写不下时整行从右往左循环滚动
       （编辑面板按时段多选后岗位可能不止 3 个）。overflow 保留 0 兼容旧签名。 */
    return { items: items, overflow: 0, quiet: !merged.length && !steady.length };
  }

  var api = { t2m: t2m, m2t: m2t, mmss: mmss, human: human,
              stateAt: stateAt, dutiesAt: dutiesAt, CD: CD, TONE: TONE, HINTS: HINTS,
              PREP_LEAD: PREP_LEAD, normalizePrepLead: normalizePrepLead,
              READING_NAME: READING_NAME, blockName: blockName };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.Rhythm = api;
})(typeof window !== "undefined" ? window : globalThis);
