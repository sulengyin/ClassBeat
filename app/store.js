/* P3 数据层：覆盖、话术、名单检索、验证码。
   纯函数（applyOverrides / rankStudents / challenge）不碰 DOM，可 node 测。
   存储坏掉时：备份坏数据 → 回退默认 → 大屏继续能跑（PLAN P3 失败处理）。 */
(function (root) {
  "use strict";

  var KEY = {
    overrides: "rhythm.overrides.v1",
    history:   "rhythm.history.v1",
    phrases:   "rhythm.phrases.v1",
    prefs:     "rhythm.prefs.v1",
    picked:    "rhythm.picked.v1",
    lock:      "rhythm.lock.v1",
    texts:     "rhythm.texts.v1",
    config:    "rhythm.config.v1",
    schema:    "rhythm.schema.v1",
    snapshot:  "rhythm.setup.snapshot.v1"
  };

  var mem = {};

  function clone(v) { return v == null ? v : JSON.parse(JSON.stringify(v)); }

  function ls() {
    try {
      var s = root.localStorage;
      if (!s) return null;
      s.setItem("__probe", "1");
      s.removeItem("__probe");
      return s;
    } catch (e) { return null; }
  }

  function read(k, def) {
    /* 本次运行里改过的键，以内存那份为准。存储写不进去时（配额满、只读环境、
       存储被策略清空）write() 只能把值留在 mem 里；这里要是只认 localStorage，
       老师刚点的开关下一次读就变回旧值——看起来就是"点了没反应"。
       ls() 的探测只写 1 个字节，配额将满时它能过、真正的设置在写入时被拒，
       所以"探测成功"不等于"能存住"（0.5.22 真机反馈）。 */
    if (Object.prototype.hasOwnProperty.call(mem, k)) return clone(mem[k]);
    var s = ls();
    if (!s) return clone(def);
    var raw = null;
    try { raw = s.getItem(k); } catch (e) { return clone(def); }
    if (!raw) return clone(def);
    try {
      var v = JSON.parse(raw);
      return v == null ? clone(def) : v;
    } catch (e) {
      /* 坏数据不当垃圾扔掉：留一份现场，再回退 */
      try { s.setItem(k + ".broken." + Date.now(), raw); } catch (_) {}
      return clone(def);
    }
  }

  function write(k, v) {
    var s = ls();
    if (s) {
      try {
        s.setItem(k, JSON.stringify(v));
        /* 真机上有机器 setItem 不报错、却根本没存住（配额将满、只读、被策略
           接管）。写之前那一句"存储能不能用"的探测只写 1 个字节，探得通不代表
           存得下。所以写完当场回读一遍：读回来对得上就以存储为准；对不上就把
           值留在内存里顶着用，让"这一次点下去"立刻生效。 */
        if (s.getItem(k) != null) { delete mem[k]; return true; }
      } catch (e) { /* 落到下面留在内存里 */ }
    }
    mem[k] = clone(v);
    return false;
  }

  /* 别的窗口（另一台显示器、编辑器页）改了设置：把内存那份作废，
     下一次读走存储。注意只在别处写过时清，本窗口自己的写不会被冲掉。 */
  try {
    if (root.addEventListener) root.addEventListener("storage", function (e) {
      if (!e || typeof e.key !== "string") return;
      if (Object.prototype.hasOwnProperty.call(mem, e.key)) delete mem[e.key];
    });
  } catch (e) {}

  /* ---------- 日期 ---------- */
  function dayKey(d) {
    /* 不传日期时以北京时间为准：设备时区不对，覆盖层不能写到昨天去 */
    if (!d && root.Clock && root.Clock.dayKey) return root.Clock.dayKey();
    d = d || new Date();
    var p = function (n) { return (n < 10 ? "0" : "") + n; };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
  }

  /* ---------- 覆盖层 ---------- */
  function allOverrides() { return read(KEY.overrides, {}); }

  function getDayOverride(key) {
    var all = allOverrides();
    return all[key] || null;
  }

  function pushHistory(key, snapshot) {
    var h = read(KEY.history, {});
    h[key] = (h[key] || []).concat([clone(snapshot)]).slice(-10);
    write(KEY.history, h);
  }

  /* 合并式修改：只传要改的字段，不动其他 */
  function patchDayOverride(key, patch) {
    var all = allOverrides();
    var cur = all[key] || {};
    pushHistory(key, cur);
    /* 合完再整条过闸门：存人的地方（roles[].people / lessons[].teacher）
       不许带着对象进来。这一步就是「腌毒链」的第④步，必须断在这里。 */
    var next = cleanOverride(Object.assign({}, cur, patch)) || {};
    next.updatedAt = new Date().toISOString();
    all[key] = next;
    write(KEY.overrides, all);
    return all[key];
  }

  function clearDayOverride(key) {
    var all = allOverrides();
    if (!all[key]) return;
    pushHistory(key, all[key]);
    delete all[key];
    write(KEY.overrides, all);
  }

  function undo(key) {
    var h = read(KEY.history, {});
    var stack = h[key] || [];
    if (!stack.length) return false;
    var prev = stack.pop();
    h[key] = stack;
    write(KEY.history, h);

    var all = allOverrides();
    if (prev && Object.keys(prev).length) all[key] = prev;
    else delete all[key];
    write(KEY.overrides, all);
    return true;
  }

  function canUndo(key) {
    var h = read(KEY.history, {});
    return (h[key] || []).length > 0;
  }

  /* 把覆盖套到当天数据上，返回新对象，不改原始数据 */
  /* content 是科目→准备清单的配置（RT.config().content）。调课改了 subject 后，
     必须按新科目重算 prep——否则「科目变了、带的书没变」，老师每次都要手改。
     派生只用 Schedule.contentFor 这一个来源，和引擎算原发性课表同一套规则。 */
  function applyOverrides(day, ov, content) {
    if (!day || !ov) return day;
    var out = clone(day);

    if (ov.lessons) {
      (out.timeline || []).forEach(function (b) {
        if (b.type !== "class") return;
        var L = ov.lessons[b.periodNo];
        if (!L) return;
        if (L.subject) {
          b.subject = L.subject;
          var Sch = root.Schedule;
          if (Sch && Sch.contentFor) b.prep = Sch.contentFor(content, L.subject);
        }
        /* 老师名也走同一个归一：历史覆盖里可能存着对象，
           以前原样赋给 b.teacher，屏上就是 [object Object]。 */
        if (L.teacher !== undefined) b.teacher = personNameOf(L.teacher) || null;
        if (L.place !== undefined) b.place = L.place;
        b.overridden = true;
      });
    }

    if (ov.noon) {
      (out.timeline || []).forEach(function (b) {
        if (b.type !== "noon") return;
        if (ov.noon.title) b.name = ov.noon.title;
        if (ov.noon.tip !== undefined) b.tip = ov.noon.tip;
        if (ov.noon.items) b.items = ov.noon.items;
        b.overridden = true;
      });
    }

    if (ov.roles) {
      (out.duties || []).forEach(function (d) {
        var r = ov.roles[d.roleId];
        if (!r) return;
        /* 用 peopleList 而不是 slice()：
           · 对象元素会被还原成人名，而不是原样带上屏；
           · 历史覆盖里 people 是字符串时（"张三"），slice() 得到的是字符
             串本身，后面 peopleText 调 .map 会直接抛错，整块值日条白掉。 */
        if ("people" in r) {
          var names = peopleList(r.people);
          d.people = names;
          d.status = names.length ? "ok" : "unknown";
          d.reason = d.status === "ok" ? null : "no-people";
          d.peopleFrom = names.length ? "override" : "none";
        }
        if (r.at) d.at = r.at;
        d.overridden = true;
      });
    }

    return out;
  }

  /* ---------- 名单归一化 ---------- */
  /* 名单在仓库里本来只有一种形状：`[{id, name, active}]`。但实际机器上见过
     另外两种，都来自「别人做的设置文件」与「手工改过的班级数据」：
       · 纯字符串数组 ["张三", "李四"]；
       · name 本身是对象 {name: {name: "张三"}}。
     不归一化，第一种会让 rankStudents 在 `s.name.indexOf` 上直接抛错
     （换人面板整块空掉，看起来就是「打一个字不出人」）；第二种会一路
     走到界面上显示成 [object Object]。所以在数据层收口一次。

     ★ 这是全项目唯一的人名归一化实现。edit / screen / setup 都调它。
       引擎（engine/schedule.js）另有一份极小兜底，因为它要脱离 UI 独立
       运行、并与 Python 版逐字段对拍；那份只在引擎内部整理输入用，
       不参与写路径，永远不会把脏数据带回存储。别把它当第二套规格。 */
  function personNameOf(v, depth) {
    var d = depth || 0;
    if (v == null) return "";
    if (typeof v === "string") return v.trim();
    if (typeof v === "number") return String(v);
    if (typeof v === "object" && d < 3) {
      var inner = v.name != null ? v.name : (v.label != null ? v.label : "");
      return personNameOf(inner, d + 1);
    }
    return "";
  }

  /* 一个「人的集合」→ 干净的人名数组：去空、去 [object Object]、去重，
     顺手按分隔符拆开（配置里常见 people: ["张三、李四"]）。
     人名里不会出现这些符号；不拆的话上屏碰巧没错，但按姓名核对时对不上。 */
  var NAME_SEP = /[、\/／,，;；|｜]+/;
  function peopleList(v) {
    if (v == null) return [];
    var arr = Array.isArray(v) ? v : [v];
    var out = [];
    arr.forEach(function (x) {
      var n = personNameOf(x);
      if (!n || n === "[object Object]") return;
      n.split(NAME_SEP).forEach(function (part) {
        var p = part.trim();
        if (p && p !== "[object Object]" && out.indexOf(p) < 0) out.push(p);
      });
    });
    return out;
  }

  function normStudents(list) {
    var src = list;
    if (isPlain(src) && Array.isArray(src.students)) src = src.students;
    if (!Array.isArray(src)) return [];
    var out = [];
    src.forEach(function (s) {
      if (s == null) return;
      if (typeof s === "string" || typeof s === "number") {
        var raw = String(s).trim();
        if (raw) out.push({ name: raw, active: true });
        return;
      }
      if (typeof s !== "object") return;
      var name = personNameOf(s.name);
      /* "[object Object]" 是没有信息量的残留，不收 */
      if (!name || name === "[object Object]") return;
      var o = { name: name, active: s.active !== false };
      if (s.id != null && String(s.id) !== "") o.id = String(s.id);
      var alias = personNameOf(s.alias);
      if (alias && alias !== "[object Object]") o.alias = alias;
      out.push(o);
    });
    return out;
  }

  /* 把一个姓名加进本班名单。换人面板搜不到人时用它就地补——
     为了加一个人要走完整个向导（还得先找到名单在哪一步），成本高到
     老师会直接放弃，然后这个人的名字就永远进不了名单。
     同名视为同一个人：姓名是这套系统里人的唯一键（分组、岗位人员、
     调课、大屏全按姓名索引），存两条同名，后半段全链路都分不清谁是谁。 */
  function addStudent(name) {
    var n = personNameOf(name);
    if (!n || n === "[object Object]") return { ok: false, why: "这个名字不能用。" };
    var own = config().students;
    /* 2026-11-27 审查：本机还没存过名单时，config().students 是 undefined，
       以前直接从空数组起步——老师在这儿补一个人就写回 1 人的名单，把包里
       出厂的整份名单抹掉（换人候选从此只剩这一个人）。和 setup 的 rosterAll
       用同一口径：只有「本机明确存过名单」（含老师主动清空的空数组）才以
       本机为准，否则拿班级数据里的出厂名单打底。 */
    var source = Array.isArray(own) ? own
      : ((root.RHYTHM_DATA && root.RHYTHM_DATA.students) || own);
    var list = normStudents(source).slice();
    for (var i = 0; i < list.length; i++) {
      if (list[i].name === n) return { ok: true, existed: true, n: list.length };
    }
    list.push({ name: n, active: true });
    patchConfig({ students: list });
    return { ok: true, existed: false, n: list.length };
  }

  /* 把几个姓名从「排班」里彻底拿掉：岗位人员、岗位分组、人群组、当天临时调整。
     向导里删名单是默认不做这一步的——删名单本身可撤销（名字加回来，
     组就自动对上了），清掉分组不可撤销。所以只由老师勾选后才调用。 */
  function prunePeople(names) {
    var hit = {};
    (Array.isArray(names) ? names : []).forEach(function (n) {
      var nm = personNameOf(n);
      if (nm && nm !== "[object Object]") hit[nm] = 1;
    });
    var res = { roles: 0, groups: 0, days: 0 };
    if (!Object.keys(hit).length) return res;
    function keep(arr) {
      return peopleList(arr).filter(function (n) { return !hit[n]; });
    }

    var doc = config().roles;
    if (isPlain(doc) && Array.isArray(doc.roles)) {
      var next = clone(doc);
      next.roles = doc.roles.map(function (r) {
        if (!isPlain(r)) return r;
        var o = clone(r);
        if ("people" in o) {
          var before = peopleList(o.people);
          o.people = keep(before);
          if (o.people.length !== before.length) res.roles++;
        }
        if (isPlain(o.peopleMap)) {
          Object.keys(o.peopleMap).forEach(function (k) {
            var v = personNameOf(o.peopleMap[k]);
            if (hit[v]) { delete o.peopleMap[k]; res.roles++; }
          });
        }
        if (isPlain(o.groups)) {
          Object.keys(o.groups).forEach(function (k) {
            var b = peopleList(o.groups[k]);
            var a = keep(b);
            if (a.length !== b.length) res.roles++;
            if (a.length) o.groups[k] = a;
            else delete o.groups[k];
          });
        }
        if (Array.isArray(o.substitute)) {
          var s0 = o.substitute.length;
          o.substitute = o.substitute.filter(function (x) {
            var nm = isPlain(x) ? personNameOf(x.name) : personNameOf(x);
            return !hit[nm];
          });
          if (o.substitute.length !== s0) res.roles++;
        }
        return o;
      });
      patchConfig({ roles: next });
    }

    var gl = config().peopleGroups;
    if (Array.isArray(gl)) {
      var nextG = gl.map(function (g) {
        if (!isPlain(g)) return g;
        var o = clone(g);
        var b = peopleList(o.names);
        var a = keep(b);
        if (a.length !== b.length) res.groups++;
        o.names = a;
        return o;
      });
      patchConfig({ peopleGroups: nextG });
    }

    /* 某一天的临时调整：patchDayOverride 是浅合并（roles 整块替换），
       所以必须把这一天完整的 roles 交回去，不能只交被改到的那一个。 */
    var all = allOverrides();
    Object.keys(all).forEach(function (k) {
      var o = all[k] || {};
      if (!isPlain(o.roles)) return;
      var nextRoles = null;
      Object.keys(o.roles).forEach(function (id) {
        var r = o.roles[id];
        if (!isPlain(r) || !Array.isArray(r.people)) return;
        var b = peopleList(r.people);
        var a = keep(b);
        if (a.length === b.length) return;
        nextRoles = nextRoles || clone(o.roles);
        nextRoles[id] = a.length ? { people: a } : null;
      });
      if (nextRoles) {
        patchDayOverride(k, { roles: nextRoles });
        res.days++;
      }
    });

    return res;
  }

  /* ---------- 名单检索 ---------- */
  /* 姓氏的拼音首字母。只覆盖姓氏——老师打的就是「姓」；这不是拼音输入法，
     而是「打一个字就出人」的省事版：不会打字/打字慢的老师打 z 也能找到
     张、赵、周。表外的字照样走「名字里含这个字」的匹配，不会更差。
     按首字母分组，加一个姓只改一行。多音姓按作姓时的读法归类
     （单 Shàn→s、仇 Qiú→q、解 Xiè→x、曾 Zēng→z、翟 Zhái→z、缪 Miào→m）。 */
  var SURNAME_GROUPS = {
    a: "艾安敖",
    b: "巴白包鲍贝毕边卞别薄卜步班",
    c: "蔡曹岑柴昌常车陈成程池褚楚崔从",
    d: "戴党邓狄刁丁董都杜段端",
    e: "鄂",
    f: "樊范方房费封冯凤伏扶符傅富",
    g: "甘高郜戈葛耿弓公龚巩贡勾古谷顾关管桂郭国",
    h: "韩杭郝何和贺衡洪侯后胡花华怀桓黄惠霍",
    j: "姬吉纪季贾简江姜蒋焦金靳荆井景居鞠",
    k: "阚康柯孔寇匡邝",
    l: "赖蓝郎雷冷黎李厉利连廉梁廖林蔺凌刘柳龙娄楼卢鲁陆路吕栾罗骆",
    m: "麻马满毛茅梅蒙孟米苗闵明缪莫牟穆",
    n: "那倪聂宁牛农钮",
    o: "欧",
    p: "潘庞裴彭皮平蒲濮浦",
    q: "戚齐祁钱强乔秦邱秋仇屈曲瞿全权阙",
    r: "冉饶任荣茹阮芮",
    s: "桑沙山单商尚邵佘申沈慎盛施石时史舒束双水司松宋苏宿孙索",
    t: "谈谭汤唐陶滕田通童涂屠",
    w: "万汪王危韦卫魏温文闻翁邬巫乌吴伍武",
    x: "奚习席夏咸相向项萧谢辛邢幸熊徐许宣薛荀解",
    y: "严言颜晏燕杨羊阳姚叶易殷尹应尤游于余俞虞禹郁喻元袁岳云恽乐",
    z: "臧曾翟詹湛张章赵甄郑支钟周朱诸祝庄卓宗邹祖左查"
  };

  var SURNAME_PY = (function () {
    var map = {};
    Object.keys(SURNAME_GROUPS).forEach(function (k) {
      var s = SURNAME_GROUPS[k];
      for (var i = 0; i < s.length; i++) map[s.charAt(i)] = k;
    });
    return map;
  })();

  function surnameInitial(name) {
    if (!name) return "";
    return SURNAME_PY[String(name).charAt(0)] || "";
  }

  /* ---------- 拼音匹配 ----------
     以前只认「姓氏首字母」：打 zhou 也按 z 找，赵、郑、朱一起出来；
     打 yu 想找「予宁」，出来的却是姓杨的。因为 SURNAME_GROUPS 里只有首字母。
     app/pinyin.js 是构建期生成的完整拼音表（姓用姓氏读音，常用字收全读音），
     这里分四档拿人，越靠前越准：
       0 姓的拼音以输入开头          zhou → 周
       1 名的拼音以输入开头          yu   → 予宁、予安
       2 姓的首字母等于输入（单字母） z    → 张、赵、周
       3 名的首字母等于输入（单字母）
     表没加载时退回老的首字母规则，不会反而变差。 */
  var Py = (function () {
    function table() { return root.Pinyin || null; }
    function syls(s) { return String(s || "").split("|").filter(Boolean); }
    function surname(name) {
      if (!name) return [];
      var p = table();
      if (!p) { var one = surnameInitial(name); return one ? [one] : []; }
      var first = String(name).charAt(0);
      return syls(p.surname(String(name)) || p.char(first));
    }
    /* 名（第二字起）每个字的读音，摊平成一串音节 */
    function given(name) {
      var p = table();
      var s = String(name || "");
      if (!p || s.length < 2) return [];
      var out = [];
      for (var i = 1; i < s.length; i++) out = out.concat(syls(p.char(s.charAt(i))));
      return out;
    }
    return { surname: surname, given: given };
  })();

  /* 音节以 q 开头；lv 与 lu 互认（打 lu 也要能找到吕）。
     姓氏表没加载（兜底）时音节只有一个字母，多打的字母按首字母算命中——
     那是老规则，不能因为换了实现就让人找不到人。 */
  function sylHit(syl, q) {
    if (!syl || !q) return false;
    if (syl.indexOf(q) === 0) return true;
    if (syl.length === 1) return q.charAt(0) === syl;
    if (syl.indexOf("v") >= 0) return syl.replace(/v/g, "u").indexOf(q) === 0;
    return false;
  }

  /* 拼音命中档位，越小越准；一个都不中返回 -1 */
  function pyRank(name, q) {
    var sur = Py.surname(name);
    var giv = Py.given(name);
    var i;
    if (!sur.length && !giv.length) return -1;
    for (i = 0; i < sur.length; i++) if (sylHit(sur[i], q)) return 0;
    for (i = 0; i < giv.length; i++) if (sylHit(giv[i], q)) return 1;
    if (q.length === 1) {
      for (i = 0; i < sur.length; i++) if (sur[i].charAt(0) === q) return 2;
      for (i = 0; i < giv.length; i++) if (giv[i].charAt(0) === q) return 3;
    }
    return -1;
  }

  /* 汉字的档位：姓最准，名开头次之，名中间最次 */
  function hanRank(name, q) {
    var at = String(name).indexOf(q);
    if (at < 0) return -1;
    if (at === 0) return 0;
    return at === 1 ? 1 : 2;
  }

  /* 排序：命中档位 → 本场景相关的人 → 最近点过 → 名单顺序。
     档位放最前，这就是「按姓快速呈现」：打 zhou，姓周的全在最上面，
     接着才是名字里带 zhou 音的人。 */
  function rankStudents(list, q, related, limit) {
    q = String(q == null ? "" : q).trim().toLowerCase();
    limit = limit || 8;
    if (!limit || limit < 1) return [];

    var all = normStudents(list);
    if (!all.length) return [];

    /* 相关人（这个岗位原来是谁）也可能带对象，一并取名字 */
    var rel = [];
    (Array.isArray(related) ? related : []).forEach(function (n) {
      var v = personNameOf(n);
      if (v && v !== "[object Object]") rel.push(v);
    });

    var byPy = /^[a-z]+$/.test(q);
    var scored = [];
    all.forEach(function (s, i) {
      if (s.active === false) return;
      var tier = 0;
      if (q) {
        if (byPy) {
          tier = pyRank(s.name, q);
          if (tier < 0 && s.alias) {
            /* 备注名（小名、曾用名）也认，排在正名后面 */
            var an = personNameOf(s.alias) || s.alias;
            var a = an ? pyRank(String(an), q) : -1;
            if (a >= 0) tier = a + 4;
          }
        } else {
          tier = hanRank(s.name, q);
          if (tier < 0 && s.alias) {
            var ah = hanRank(String(personNameOf(s.alias) || s.alias), q);
            if (ah >= 0) tier = ah + 3;
          }
        }
        if (tier < 0) return;
      }
      scored.push({ s: s, i: i, tier: tier });
    });

    var picked = read(KEY.picked, {});
    scored.sort(function (a, b) {
      if (a.tier !== b.tier) return a.tier - b.tier;
      var ra = rel.indexOf(a.s.name) >= 0 ? 0 : 1;
      var rb = rel.indexOf(b.s.name) >= 0 ? 0 : 1;
      if (ra !== rb) return ra - rb;
      var ta = picked[a.s.name] || 0, tb = picked[b.s.name] || 0;
      if (ta !== tb) return tb - ta;
      return a.i - b.i;
    });

    return scored.slice(0, limit).map(function (x) { return x.s; });
  }

  function markPicked(name) {
    name = personNameOf(name);
    if (!name || name === "[object Object]") return;
    var p = read(KEY.picked, {});
    p[name] = Date.now();
    var keys = Object.keys(p);
    if (keys.length > 60) {
      keys.sort(function (a, b) { return p[a] - p[b]; })
          .slice(0, keys.length - 60)
          .forEach(function (k) { delete p[k]; });
    }
    write(KEY.picked, p);
  }

  /* ---------- 话术 ---------- */
  var PINNED_MAX = 12, RECENT_MAX = 5;

  function allPhrases() { return read(KEY.phrases, []); }

  /* 召回：记住的排前面，最近用过的补在后面。两层都要有，
     因为"刚才那条改一下"和"我常说的那句"是两种需求。 */
  function recall(scope) {
    var list = allPhrases().filter(function (p) { return p.scope === scope && p.text; });
    var pinned = list.filter(function (p) { return p.pinned; })
      .sort(function (a, b) { return (b.useCount || 0) - (a.useCount || 0); })
      .slice(0, PINNED_MAX);
    var pinnedText = {};
    pinned.forEach(function (p) { pinnedText[p.text] = 1; });
    var recent = list.filter(function (p) { return !p.pinned && !pinnedText[p.text]; })
      .sort(function (a, b) { return (b.lastUsedAt || 0) - (a.lastUsedAt || 0); })
      .slice(0, RECENT_MAX);
    return pinned.concat(recent);
  }

  function remember(scope, text, pinned) {
    text = (text || "").trim();
    if (!text) return allPhrases();
    var list = allPhrases();
    var hit = null;
    list.forEach(function (p) { if (p.scope === scope && p.text === text) hit = p; });

    if (hit) {
      hit.useCount = (hit.useCount || 0) + 1;
      hit.lastUsedAt = Date.now();
      if (pinned) hit.pinned = true;
    } else {
      list.push({
        id: "p" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
        scope: scope, text: text, pinned: !!pinned,
        useCount: 1, lastUsedAt: Date.now(), createdAt: Date.now()
      });
    }
    write(KEY.phrases, trimPhrases(list));
    return list;
  }

  function removePhrase(id) {
    var list = allPhrases().filter(function (p) { return p.id !== id; });
    write(KEY.phrases, list);
    return list;
  }

  function trimPhrases(list) {    var byScope = {};
    list.forEach(function (p) { (byScope[p.scope] = byScope[p.scope] || []).push(p); });
    var keep = [];
    Object.keys(byScope).forEach(function (sc) {
      var arr = byScope[sc];
      var pin = arr.filter(function (p) { return p.pinned; })
        .sort(function (a, b) { return (b.useCount || 0) - (a.useCount || 0); })
        .slice(0, PINNED_MAX);
      var pinText = {};
      pin.forEach(function (p) { pinText[p.text] = 1; });
      var rec = arr.filter(function (p) { return !pinText[p.text]; })
        .sort(function (a, b) { return (b.lastUsedAt || 0) - (a.lastUsedAt || 0); })
        .slice(0, RECENT_MAX);
      keep = keep.concat(pin, rec);
    });
    return keep;
  }

  /* ---------- 时间词检测 ---------- */
  /* 话术复用最大的坑：上周写"今天 12:50"，这周直接填进去就是错的。
     不做自动替换（猜不准），只标出来要求确认一次。 */
  var TIME_WORD = /今天|明天|后天|昨天|周一|周二|周三|周四|周五|周六|周日|上午|下午|中午|晚上|\d{1,2}[:：]\d{2}/g;

  function findTimeWords(text) {
    if (!text) return [];
    var m = String(text).match(TIME_WORD) || [];
    return m.filter(function (v, i) { return m.indexOf(v) === i; });
  }

  /* ---------- 验证码 ---------- */
  /* 小数 ÷ 整数，除得尽，五年级口算能出：
       · 一位小数：9.6 ÷ 8 = 1.2
       · 两位小数：1.48 ÷ 4 = 0.37
     先取「以 0.1 / 0.01 为单位的整数」n，再取除数 b，只从 b 的倍数里挑 n——
     这样天然没有余数，也不用碰浮点除法。 */
  function makeChallenge() {
    for (var i = 0; i < 60; i++) {
      var b = 2 + Math.floor(Math.random() * 8);      /* 除数 2-9 */
      var two = Math.random() < 0.5;                   /* 被除数是两位小数 */
      var scale = two ? 100 : 10;
      var lo = two ? 11 : 5, hi = two ? 499 : 99;      /* 0.11-4.99 / 0.5-9.9 */
      var first = Math.ceil(lo / b) * b;
      var last = Math.floor(hi / b) * b;
      if (last < first) continue;
      var n = first + b * Math.floor(Math.random() * ((last - first) / b + 1));
      /* 末位是 0 的话，实际只有一位小数（或干脆是整数），题目就名不副实了 */
      if (n % 10 === 0) continue;
      var answer = n / b / scale;
      if (answer < 0.05) continue;                     /* 0.02 这种不像口算题 */
      return {
        a: n / scale,
        b: b,
        answer: answer,
        text: (n / scale).toFixed(two ? 2 : 1) + " ÷ " + b
      };
    }
    /* 理论上到不了；真到了也给一道成立的题，不能把老师锁在门外 */
    return { a: 9.6, b: 8, answer: 1.2, text: "9.6 ÷ 8" };
  }

  /* 连错 3 次锁 60 秒。学生乱试的成本要提高，但不至于把老师也锁死。 */
  function lockState() {
    var l = read(KEY.lock, { fails: 0, until: 0 });
    if (l.until && Date.now() > l.until) {
      l = { fails: 0, until: 0 };
      write(KEY.lock, l);
    }
    return l;
  }

  function recordFail() {
    var l = lockState();
    l.fails = (l.fails || 0) + 1;
    if (l.fails >= 3) { l.until = Date.now() + 60000; l.fails = 0; }
    write(KEY.lock, l);
    return l;
  }

  function resetFail() { write(KEY.lock, { fails: 0, until: 0 }); }

  /* ---------- 屏上文字 ---------- */
  /* 只存"老师改过的"，没改的沿用系统默认。
     这样以后改了默认文案，老师没动过的地方会自动跟上。 */
  /* 打包时可以把某位老师改好的文字烤成本包的默认值（RHYTHM_DATA.texts）。
     本机没改过就吃包里的默认，改过就吃本机的——换机器不会丢。
     注意是 RHYTHM_DATA：早先这里写成了 root.DATA，那个全局从来不存在，
     烤进去的文案一直是死的，只有本机 localStorage 在起作用。 */
  function isPlain(v) {
    return !!v && typeof v === "object" && !Array.isArray(v);
  }

  /* 本机改过的文案只盖住改到的那一层，没改到的继续吃包里的默认。
     不这么并：老师早先改过任何一条，localStorage 里就存了半份文案，
     后来包里新加的「提醒事项」会被整份挡住，屏上再也不出现。
     数组和字符串当叶子，"" 也算有效值，能用来清空某一句。 */
  function mergeTexts(base, over) {
    if (!isPlain(base) || !isPlain(over)) return over;
    var out = {};
    Object.keys(base).forEach(function (k) { out[k] = base[k]; });
    Object.keys(over).forEach(function (k) {
      out[k] = (isPlain(base[k]) && isPlain(over[k]))
        ? mergeTexts(base[k], over[k])
        : over[k];
    });
    return out;
  }

  function texts() {
    var local = read(KEY.texts, null);
    var baked = root.RHYTHM_DATA && root.RHYTHM_DATA.texts;
    var hasLocal = !!local && Object.keys(local).length > 0;
    if (!hasLocal) return isPlain(baked) ? baked : (local || {});
    if (!isPlain(baked)) return local;
    return mergeTexts(baked, local);
  }

  function patchTexts(patch) {
    /* 从当前生效的文案起步，而不是从空对象起步：
       包里烤了 data/texts.json 时，第一次改任意一项不能把其余默认值抹掉。 */
    var cur = clone(texts()) || {};
    Object.keys(patch).forEach(function (k) {
      if (patch[k] == null) delete cur[k];
      else cur[k] = patch[k];
    });
    write(KEY.texts, cur);
    return cur;
  }

  function resetTexts() {
    write(KEY.texts, {});
    return {};
  }

  /* 配置向导要用「本机原文案」而不是 texts()：texts() 会把包内默认并进来，
     拿它做快照，恢复时会把别人的默认写成自己的改动。 */
  function textsLocal() {
    var v = read(KEY.texts, null);
    return (v && Object.keys(v).length) ? v : null;
  }

  function setTextsLocal(obj) {
    return write(KEY.texts, (obj && typeof obj === "object") ? obj : {});
  }

  /* 向导保存前的快照：只放岗位和文案，够还原这两块就行。
     不带撤销栈、不带班级作息课表——那些有各自的导入导出。 */
  function setupSnapshot(v) {
    if (arguments.length) { write(KEY.snapshot, v || null); return v; }
    return read(KEY.snapshot, null);
  }

  /* ---------- 本机配置：作息 / 课表 / 班级信息 ---------- */
  /* data.js 里的配置是出厂值，老师在设置里改的存这里，读时盖在出厂值上。
     整块替换而不是逐字段深合并：一张作息表改一条边界，本来就是整表重写，
     深合并只会留下「删掉的那一段又冒回来」这种怪事。 */
  var CONFIG_BLOCKS = ["meta", "timetable", "schedule", "roles",
                       "content", "noon", "calendar", "students", "peopleGroups",
                       "dutyPresents"];

  function config() {
    var c = read(KEY.config, null);
    if (!c || typeof c !== "object") return {};
    var out = {};
    CONFIG_BLOCKS.forEach(function (k) {
      if (c[k] !== undefined && c[k] !== null) out[k] = c[k];
    });
    return out;
  }

  /* 每块各自的清洗。新增「存人」的块时只在这里登记一处。 */
  function cleanBlock(k, v) {
    if (k === "students") {
      var st = normStudents(v);
      /* 空数组要留住：「名单是空的」和「还没有名单」是两件事——
         前者是老师把人都删了（屏上就该没人），后者才回落到班级数据。
         以前一律折成 null，于是老师全选删除再保存，48 个人又回来了。 */
      if (Array.isArray(v) || (isPlain(v) && Array.isArray(v.students))) return st;
      return st.length ? st : null;
    }
    if (k === "peopleGroups") return cleanGroups(v);
    /* roles 必须是对象：写成别的东西会让引擎 buildDay 直接抛错，
       整块大屏白掉。宁可当成「没配置」，让 roleDoc 回退到出厂岗位。 */
    if (k === "roles") return isPlain(v) ? cleanRolesDoc(v) : null;
    return v;                             /* 其余块不含人，原样放行 */
  }

  function patchConfig(patch) {
    var cur = config();
    /* 记下这次动了哪几块：撞车时只让这几块以本机为准（见 mergeBlocks） */
    var touched = [];
    Object.keys(patch || {}).forEach(function (k) {
      if (CONFIG_BLOCKS.indexOf(k) < 0) return;
      if (patch[k] === null) { delete cur[k]; touched.push(k); return; }
      if (patch[k] === undefined) return;
      var v = cleanBlock(k, patch[k]);
      if (v === null || v === undefined) delete cur[k];
      else cur[k] = v;
      touched.push(k);
    });
    write(KEY.config, cur);
    /* 大屏每秒重绘，但改完设置最好立刻看到，所以这里主动通知一次 */
    if (root.Runtime && root.Runtime.reload) root.Runtime.reload();
    if (root.Screen && root.Screen.render) root.Screen.render();
    /* 同时推给本机服务：换成别的浏览器 / 手机打开同一地址时读的是那一份 */
    noteDirty(touched);
    schedulePush();
    return cur;
  }

  /* ---------- 配置的唯一权威副本（本机服务） ----------

     以前配置只写当前浏览器的 localStorage，而 localStorage 按「协议 + 主机 +
     端口」隔离：大屏是 Tauri 的 WebView2，老师用 Edge / Chrome / 手机打开同一个
     地址时是另外几份存储，在浏览器里配完，向导看着全对，大屏却一直读自己那份
     （2026-11-25 真机反馈②）。现在服务端存一份 config.json，用 rev 判断谁新：
       · 启动 / 每 5 秒问一次版本号，服务端更新就拉下来；
       · 本地改动写完后推上去，带着自己读到的 rev；
       · 撞车（别人先写过）时按块合并，本机改过的那几块为准，其余听服务端的。
     没有服务（单文件演示版 file://）时整块自动停用，退回纯 localStorage。 */
  var LIVE_REV = "rhythm.live.rev.v1";
  var liveBusy = false, livePending = false, liveTimer = null, livePoll = null;
  /* liveReady：已经和服务端对过一次版本号，知道「我这份是第几版」。
     没对过就往后写会被服务端当成过期修改挡回来
     （页面刚打开、手机刚从休眠里醒、WiFi 断了半秒，都会走到这条路）。 */
  var liveReady = false;
  /* liveDirty / liveDirtyBlocks：还没推上去的本地改动，以及改的是哪几块。
     有这笔债在，服务端那份就不能整份盖过来——刚在屏上改完又跳回旧样子，
     正是这次要修的毛病。["*"] 表示整份（重置、导入、升级迁移）。 */
  var liveDirty = false, liveDirtyBlocks = null;
  /* 两端互相顶着时最多连续合并两次，之后以服务端为准，避免来回拉锯。 */
  var liveMergeLeft = 2;

  function liveOn() {
    var loc = root.location || {};
    return (loc.protocol === "http:" || loc.protocol === "https:") && !!root.fetch;
  }

  function liveRev() { return read(LIVE_REV, 0) || 0; }
  function setLiveRev(n) { write(LIVE_REV, (n | 0)); }

  function liveNotify() {
    if (root.Runtime && root.Runtime.reload) root.Runtime.reload();
    if (root.Screen && root.Screen.render) root.Screen.render();
  }

  function noteDirty(keys) {
    if (!liveOn()) return;
    if (keys === "*") { liveDirty = true; liveDirtyBlocks = ["*"]; return; }
    if (!keys || !keys.length) return;
    liveDirty = true;
    if (liveDirtyBlocks && liveDirtyBlocks[0] === "*") return;
    var cur = liveDirtyBlocks || [];
    keys.forEach(function (k) { if (cur.indexOf(k) < 0) cur.push(k); });
    liveDirtyBlocks = cur;
  }

  function clearDirty() { liveDirty = false; liveDirtyBlocks = null; liveMergeLeft = 2; }

  /* 以服务端那份作底，把本机还没推上去的块盖上去。
     只有本机真改过的那几块算「老师的意图」；其余块用服务端的，
     免得把别的设备刚改的课表又推回旧版本。 */
  function mergeBlocks(srvCfg) {
    var mine = config();
    if (!liveDirtyBlocks || liveDirtyBlocks[0] === "*") return mine;
    var out = {};
    Object.keys(srvCfg || {}).forEach(function (k) { out[k] = srvCfg[k]; });
    liveDirtyBlocks.forEach(function (k) {
      if (mine[k] === undefined) delete out[k];
      else out[k] = mine[k];
    });
    return out;
  }

  function adoptLive(rev, cfg) {
    var local = liveRev();
    if (!cfg) {
      /* 服务端还没有：把这台机器上已有的配置推上去，别让它空着 */
      if (Object.keys(config()).length) schedulePush();
      else setLiveRev(rev || 0);
      return;
    }
    if (rev > local) {
      write(KEY.config, liveDirty ? mergeBlocks(cfg) : cfg);
      setLiveRev(rev);
      liveNotify();
      return;
    }
    if (rev < local) { schedulePush(); return; }
    /* rev 相等：服务端和本地同版本，什么都不用做 */
  }

  /* PRR-01 SEC-03：配置同步写接口同样要带令牌。令牌由 remote.js 从同源
     的 /api/access-token 取回；取不到时这几次请求会 403，本地配置不受影响，
     下一次 5 秒轮询会重新拉取再补推。 */
  function liveHeaders(extra) {
    var h = extra || {};
    var t = root.Remote && root.Remote.token;
    if (t) h["X-ClassBeat-Token"] = t;
    return h;
  }

  function pullLive(cb) {
    if (!liveOn()) return;
    try {
      root.fetch("/api/config/live", { cache: "no-store", headers: liveHeaders() })
        .then(function (r) { return r.json(); })
        .then(function (d) {
          if (d && d.ok === true) {
            liveReady = true;
            adoptLive(d.rev | 0, d.config || null);
            if (liveDirty) pushLive();       /* 基线拿到了，把欠的那笔补上 */
          }
          if (cb) cb();
        })
        .catch(function () { /* 服务没起、或离线：保持本地那份，下次再对 */ });
    } catch (e) { /* 同上 */ }
  }

  function schedulePush() {
    if (!liveOn()) return;
    if (liveTimer) clearTimeout(liveTimer);
    liveTimer = setTimeout(pushLive, 400);
  }

  /* 撞车：别人在这几百毫秒里写过。服务端那份作底 + 本机改过的块，
     用新的版本号再写一次。老师刚点完保存就悄悄回滚，比什么都糟。 */
  function mergeStale(rev, srvCfg) {
    if (liveMergeLeft <= 0) {
      /* 两端在互相顶：这一轮认服务端的，别把屏刷成抖动 */
      clearDirty();
      if (srvCfg) { write(KEY.config, srvCfg); liveNotify(); }
      setLiveRev(rev);
      return;
    }
    liveMergeLeft--;
    write(KEY.config, mergeBlocks(srvCfg));
    setLiveRev(rev);
    liveNotify();
    liveDirty = true;
    pushLive();
  }

  function pushLive() {
    if (!liveOn()) return;
    if (!liveReady) {
      /* 还不知道服务端是第几版：先拉基线，拉到了再推。
         直接带着 rev=0 去写，会被判过期、改动当场丢掉。 */
      liveDirty = true;
      pullLive();
      return;
    }
    if (liveBusy) { livePending = true; return; }
    liveBusy = true;
    var body = JSON.stringify({ config: config(), baseRev: liveRev() });
    try {
      root.fetch("/api/config/live", {
        method: "POST",
        headers: liveHeaders({ "Content-Type": "application/json" }),
        body: body
      }).then(function (r) { return r.json(); })
        .then(function (d) {
          liveBusy = false;
          if (d && d.ok === true) {
            setLiveRev(d.rev | 0);
            /* 还有一笔排在后面：等它也写完再算「都推完了」，
               否则 liveDirtyBlocks 一清，撞车时就不知道本机改过哪几块了。 */
            if (livePending) { livePending = false; schedulePush(); }
            else clearDirty();
            return;
          }
          if (d && d.stale) { mergeStale(d.rev | 0, d.config || null); return; }
          /* 服务端不认（比如格式被改坏）：留在本机，等下一轮再说 */
          liveDirty = true;
        })
        .catch(function () { liveBusy = false; liveDirty = true; });
    } catch (e) { liveBusy = false; liveDirty = true; }
  }

  function startPoll() {
    if (!liveOn() || livePoll) return;
    livePoll = setInterval(function () {
      try {
        root.fetch("/api/config/live?rev=1", { cache: "no-store", headers: liveHeaders() })
          .then(function (r) { return r.json(); })
          .then(function (d) {
            /* 没对上基线、或还欠着一笔没推的，版本号没变也得拉一次 */
            if (d && d.ok === true &&
                (!liveReady || liveDirty || (d.rev | 0) > liveRev())) pullLive();
          })
          .catch(function () { });
      } catch (e) { /* 忽略 */ }
    }, 5000);
  }

  function resetConfig() {
    write(KEY.config, {});
    if (root.Runtime && root.Runtime.reload) root.Runtime.reload();
    if (root.Screen && root.Screen.render) root.Screen.render();
    /* 重置也要告诉服务端：不然别的设备还拿着旧那份，
       下次它一推（rev 变大），这台机器刚清空的配置又会被拉回来。 */
    noteDirty("*");
    schedulePush();
    return {};
  }

  /* ---------- 岗位顺序 ---------- */
  /* 值日条按 order 从小到大排（PLAN 2.14），这个先后由班主任定（2.4）。
     老数据里多条岗位并列同一个 order（比如三个 0），只交换两个数字看不出变化；
     所以按当前位置换完人，再统一重排成 5、10、15…，相对顺序唯一且可预期。 */
  /* ---------- 岗位的出人方式 ----------
     以前没有这个概念：引擎按 people → groups → peopleMap 的固定优先级取人，
     「固定人员」只是 people 有值。于是老师把固定岗位改成轮流时没有入口，
     反向的「改为固定人员」却是有的——单向通道。
     现在给岗位一个显式 mode：
       fixed    每天同样的人
       ab       按 A/B 组轮流
       weekday  按星期轮流
     老数据没有 mode 时按解析优先级推断（people 有人就是 fixed），行为不变。 */
  var ROLE_MODES = ["fixed", "ab", "weekday"];

  function roleModeOf(role) {
    if (!role) return "fixed";
    if (ROLE_MODES.indexOf(role.mode) >= 0) return role.mode;
    if (peopleList(role.people).length) return "fixed";
    if (role.groups) return "ab";
    if (role.peopleMap || (role.rotation && role.rotation.kind === "weekday-map")) return "weekday";
    return "fixed";
  }

  /* 某一种方式下的全部人（去重保序），切到固定时取并集用 */
  function namesOfMode(role, mode) {
    var out = [], seen = {};
    function add(v) {
      peopleList(v).forEach(function (n) {
        if (n && !seen[n]) { seen[n] = 1; out.push(n); }
      });
    }
    if (mode === "ab") {
      if (role.groups) Object.keys(role.groups).forEach(function (k) { add(role.groups[k]); });
    } else if (mode === "weekday") {
      if (role.peopleMap) Object.keys(role.peopleMap).forEach(function (k) { add(role.peopleMap[k]); });
    } else {
      add(role.people);
    }
    return out;
  }

  /* 切出人方式：返回新 role（不改入参）。changed=false 表示本来就是这种。
     搬运规则（老师确认过的口径）：
       · 切到轮流 → 原来那批人放进第一个槽（A 组 / 周一），其余槽留空；
       · 切到固定 → 各槽的人合成一份（去重保序）；
     轮换数据一律不删，切回去还在。opts.seed 可指定「以今天生效的人为种子」。 */
  function setRoleMode(role, mode, opts) {
    if (!role) return { role: role, changed: false, why: "没有这个岗位" };
    if (ROLE_MODES.indexOf(mode) < 0) return { role: role, changed: false, why: "未知的出人方式" };
    var cur = roleModeOf(role);
    if (cur === mode) return { role: role, changed: false };

    var next = clone(role);
    var seed = (opts && Array.isArray(opts.seed)) ? peopleList(opts.seed) : namesOfMode(role, cur);
    next.mode = mode;

    if (mode === "ab") {
      next.groups = next.groups || {};
      /* A 组已经排过人就尊重原样，不覆盖老师的布置 */
      if (!peopleList(next.groups.A).length && seed.length) next.groups.A = seed.slice();
      next.cycle = Object.assign(
        { kind: "date-range", current: null, status: "unconfirmed" },
        next.cycle || {});
    } else if (mode === "weekday") {
      next.peopleMap = next.peopleMap || {};
      var hasAny = Object.keys(next.peopleMap).some(function (k) {
        return peopleList(next.peopleMap[k]).length > 0;
      });
      if (!hasAny && seed.length) next.peopleMap["1"] = seed.slice();
      next.rotation = Object.assign({ kind: "weekday-map", status: "confirmed" }, next.rotation || {});
    } else {
      var union = namesOfMode(role, "ab").concat(namesOfMode(role, "weekday"));
      var seen = {}, out = [];
      union.forEach(function (n) { if (!seen[n]) { seen[n] = 1; out.push(n); } });
      next.people = out.length ? out : seed.slice();
    }
    return { role: next, changed: true, moved: seed.slice() };
  }

  function reorderRoles(roles, roleId, delta) {
    var list = (roles || []).map(function (r, i) {
      return { role: r, at: i, order: (typeof r.order === "number" ? r.order : i) };
    }).sort(function (a, b) { return a.order - b.order || a.at - b.at; });

    var from = -1;
    list.forEach(function (x, i) { if (x.role.id === roleId) from = i; });
    if (from < 0) return { changed: false, roles: (roles || []).slice() };

    var to = from + (delta < 0 ? -1 : 1);
    if (to < 0 || to >= list.length) return { changed: false, roles: (roles || []).slice() };

    var tmp = list[from]; list[from] = list[to]; list[to] = tmp;
    return {
      changed: true,
      roles: list.map(function (x, i) {
        var c = clone(x.role);
        c.order = (i + 1) * 5;
        return c;
      })
    };
  }

  /* ---------- 人群组（PLAN 2.18） ----------
     只落库老师显式「存成组」的点名组；排班组（source:role）的成员
     每次都从岗位实时取，不存快照。临时勾选走弹窗内存，不写这里。 */
  /* 组员 id 只认字符串。历史上见过两种脏数据，都会一路显示成 [object Object]：
       · 存进来的是对象 {id, name}——旧代码直接 String(m) 就成了 "[object Object]"；
       · 已经写坏的 "[object Object]" 字面量。
     对象能救就救（有 id 用 id，没有就用 name 走 `name:` 兜底）；
     字面量没有信息量，只能丢——但组本身和其它成员留着，别整组消失。 */
  /* 组员的键：姓名优先，id 只作别名。
     原因（2026-11-23 复盘）：学生 id 是人在 students.json 里手写的
     （s01、s02…），系统不生成、也不保证跨文件稳定——换一份名单就全变，
     老师「修正名单」时新加的人干脆没有 id。把它当主键，组就会「丢人」。
     姓名才是老师实际认的身份，也是 people / groups / peopleMap 一直在用的键。
     编码保持三种不变，老数据照样读得出来：
       · "name:张三"  —— 现在的写入形式（换名单不丢）
       · "s01"        —— 更早的写入形式（rosterNameIndex 反查姓名）
       · "张三"       —— 手工写的纯姓名 */
  function memberIdOf(m) {
    if (m == null) return "";
    if (typeof m === "object") {
      var n = personNameOf(m.name != null ? m.name : "");
      if (n && n !== "[object Object]") return "name:" + n;
      var id = m.id != null ? String(m.id).trim() : "";
      return (id && id !== "[object Object]") ? id : "";
    }
    var v = String(m).trim();
    if (!v || v === "[object Object]" || v === "name:[object Object]") return "";
    return v;
  }

  function normGroup(g) {
    if (!isPlain(g)) return null;
    /* 排班组（source:role）的成员每次都从岗位实时取，存成快照第二天就过期。
       这是「老师显式存组」这条路径上的有意拒绝——清洗旧数据走的是
       cleanGroupOne，那条路会把放错地方的 role 组按手动组救回来。 */
    if (g.source !== undefined && g.source !== "manual") return null;
    var name = personNameOf(g.name);
    if (!name || name === "[object Object]") return null;
    var ids = [];
    (Array.isArray(g.memberIds) ? g.memberIds : []).forEach(function (m) {
      var v = memberIdOf(m);
      if (v && ids.indexOf(v) < 0) ids.push(v);
    });
    /* 老师新建/修改组时必须真有成员；清洗旧数据不走这里，走 cleanGroupOne
       ——那边允许空组，因为「留个空组」比「组凭空消失」更容易解释。 */
    if (!ids.length) return null;
    return {
      id: String(g.id == null ? "" : g.id).trim(),
      name: name,
      source: "manual",
      memberIds: ids,
      order: typeof g.order === "number" ? g.order : 0
    };
  }

  /* 同一 id 再存就是改名/换成员，不新增一条 */
  function upsertGroup(list, g) {
    var out = (Array.isArray(list) ? list : []).slice();
    var n = normGroup(g);
    if (!n || !n.id) return out;
    var hit = -1;
    out.forEach(function (x, i) { if (x && x.id === n.id) hit = i; });
    if (hit >= 0) out[hit] = n; else out.push(n);
    return out;
  }

  function removeGroup(list, id) {
    return (Array.isArray(list) ? list : []).filter(function (g) {
      return g && g.id !== id;
    });
  }

  function peopleGroups() {
    var list = config().peopleGroups;
    return Array.isArray(list) ? clone(list) : [];
  }

  function saveGroup(g) {
    /* 拒绝的理由要说得准：以前这里和「没名字/没成员」共用一句
       「组名和成员都要有」，传了排班组的人看到这句会以为是自己漏填了。 */
    if (isPlain(g) && g.source !== undefined && g.source !== "manual") {
      return { ok: false, why: "排班组的成员每次都从岗位实时取，不需要存成组。" };
    }
    var n = normGroup(g);
    if (!n || !n.id) return { ok: false, why: "组名和成员都要有。" };
    var next = upsertGroup(peopleGroups(), n);
    patchConfig({ peopleGroups: next });
    return { ok: true, groups: next };
  }

  function deleteGroup(id) {
    var next = removeGroup(peopleGroups(), id);
    patchConfig({ peopleGroups: next });
    return next;
  }

  /* ---------- 数据体检 ----------
     写闸门负责把「形状坏的」改回来（对象→姓名、字面量→丢掉）。
     但还有一类它管不了：形状没问题、只是「这个人不在名单里了」。
     这类最容易被老师当成「功能丢了」——组还在、点开却是空的。
     不静默修（自动认领可能认错同名学生），集中列出来给老师看。 */

  /* 老编码 "s01" → 稳定的 "name:张三"。名单可用时做一次，
     以后换名单也不会整片对不上。返回转换条数。 */
  function fixGroupKeys() {
    var cfg = config();
    var stu = normStudents(cfg.students);
    if (!stu.length || !Array.isArray(cfg.peopleGroups)) return { fixed: 0 };
    var byId = {};
    stu.forEach(function (s) { if (s.id) byId[String(s.id)] = s.name; });
    var n = 0;
    var next = cfg.peopleGroups.map(function (g) {
      if (!isPlain(g) || !Array.isArray(g.memberIds)) return g;
      var ids = [];
      g.memberIds.forEach(function (m) {
        var k = memberIdOf(m);
        if (!k) return;
        if (k.indexOf("name:") !== 0 && byId[k]) { k = "name:" + byId[k]; n++; }
        if (ids.indexOf(k) < 0) ids.push(k);
      });
      var o = clone(g);
      o.memberIds = ids;
      return o;
    });
    if (n) patchConfig({ peopleGroups: next });
    return { fixed: n };
  }

  /* 纯读体检。名单没录入时不判「对不上」——那不是错误，是还没填。 */
  function auditPeople() {
    var cfg = config();
    var stu = normStudents(cfg.students);
    var names = {}, ids = {};
    stu.forEach(function (s) { names[s.name] = 1; if (s.id) ids[String(s.id)] = 1; });
    var hasRoster = stu.length > 0;
    var items = [];

    function missingOf(v) {
      var k = memberIdOf(v);
      if (!k) return null;
      if (k.indexOf("name:") === 0) {
        var nm = k.slice(5);
        return names[nm] ? null : nm;
      }
      return ids[k] ? null : k;
    }

    if (hasRoster) {
      (cfg.peopleGroups || []).forEach(function (g) {
        var bad = [];
        (g.memberIds || []).forEach(function (m) {
          var miss = missingOf(m);
          if (miss && bad.indexOf(miss) < 0) bad.push(miss);
        });
        if (bad.length) {
          items.push({ kind: "group", name: g.name, detail: bad.join("、") + " 不在当前名单里" });
        }
      });

      ((cfg.roles || {}).roles || []).forEach(function (r) {
        var raw = peopleList(r.people);
        if (r.peopleMap) Object.keys(r.peopleMap).forEach(function (k) {
          raw = raw.concat(peopleList(r.peopleMap[k]));
        });
        if (r.groups) Object.keys(r.groups).forEach(function (k) {
          raw = raw.concat(peopleList(r.groups[k]));
        });
        var bad = [];
        raw.forEach(function (n) { if (!names[n] && bad.indexOf(n) < 0) bad.push(n); });
        if (bad.length) {
          items.push({ kind: "role", name: r.name, detail: bad.join("、") + " 不在当前名单里" });
        }
      });
    }

    return { ok: items.length === 0, hasRoster: hasRoster, items: items };
  }

  /* ---------- 偏好 ---------- */
  /* 动效默认开（2026-11-29 真机反馈：一进来就该看得见动效，不要老师先去找开关）。
     reduceChosen 记录老师是否主动按过开关：没按过的机器一律按"动效开"，
     按过之后才按自己的选择来；以前存下的 reduce=true 也跟着改成开，
     只有在开关上明确关过动效的机器才保持安静。其余键（theme、prepLead…）
     原样保留。 */
  function prefs() {
    var p = read(KEY.prefs, {}) || {};
    var chosen = p.reduceChosen === true;
    var out = clone(p);
    if (!out || typeof out !== "object") out = {};
    out.cdMode = p.cdMode || "auto";
    out.reduce = chosen ? p.reduce !== false : false;
    out.reduceChosen = chosen;
    return out;
  }
  function setPref(k, v) {
    var p = read(KEY.prefs, {}) || {};
    p[k] = v;
    if (k === "reduce") p.reduceChosen = true;
    write(KEY.prefs, p);
    return prefs();
  }

  /* ---------- 备份 / 迁移 ---------- */
  /* 老师改的东西全在这台机器的 localStorage 里：换机器、清缓存、
     或者要人帮着打包，都得能整车搬走。撤销栈不搬——那是过程不是结果。 */
  var EXPORT_FORMAT = "rhythm-config/v1";

  /* 当前 origin 到底有没有「老师配置过」的痕迹——按本机改过的那些键判断，
     不看合并后的 config()：后者永远带着出厂 data.js 的样例班名，
     用班名判断会把「刚导入了别的班」误当成空壳。
     供 backup.js 的开机自动恢复区分两种情况：
       · 本机从没配过（换浏览器/端口漂移后的新 origin，只有样例）→ 允许静默恢复
       · 本机明确改过或导入过（哪怕班名和旧备份不同）→ 绝不自动覆盖 */
  function hasLocalConfig() {
    var keys = [KEY.config, KEY.texts, KEY.overrides, KEY.picked, KEY.schema];
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i], v = null;
      /* 先看本次运行的内存兜底（存储写不进去时配置只留在 mem 里），
         再看存储。漏掉 mem 会把「刚导入、存储没存住」误判成空壳。 */
      if (Object.prototype.hasOwnProperty.call(mem, k)) v = mem[k];
      else {
        var raw = null;
        try {
          var s = root.localStorage;
          if (s) raw = s.getItem(k);
        } catch (e) { continue; }
        if (raw == null || raw === "") continue;
        try { v = JSON.parse(raw); } catch (e) { continue; }
      }
      /* 空对象不算配置过：清缓存后向导可能写入过 {} */
      if (v && typeof v === "object" && Object.keys(v).length) return true;
    }
    return false;
  }

  function exportAll() {
    /* 导出整份生效配置，不是只导本机改动：对方可能拿的是另一个包，
       少了这份，班级作息课表就接不上。 */
    var full = (root.Runtime && root.Runtime.config) ? root.Runtime.config() : null;
    var out = Object.assign({}, full || config());
    /* 名单与人群组只取「本机修正过的」那份：Runtime.config 按 LOCAL_ONLY
       故意不含它们（出厂包里的名单是样例，写进备份就等于把它冻结了，
       以后换新包再也不更新）。 */
    var local = read(KEY.config, {});
    if (local && local.students) out.students = local.students;
    if (local && local.peopleGroups) out.peopleGroups = local.peopleGroups;
    return {
      format: EXPORT_FORMAT,
      schemaVersion: configVersion(),
      savedAt: new Date().toISOString(),
      texts: read(KEY.texts, {}) || {},
      overrides: read(KEY.overrides, {}) || {},
      config: out,
      phrases: allPhrases(),
      prefs: prefs(),
      /* PRR-01 DATA-01：以前只导出生效配置，本机选中的班级、配置向导快照、
         规则共创草稿与历史都不在备份里——「有备份」却恢复不出老师正在做的事。
         撤销栈(history)与编辑锁(lock)是过程状态，按原设计仍不导出。 */
      extras: {
        picked: read(KEY.picked, null),
        snapshot: read(KEY.snapshot, null),
        labDraft: read("classbeat.lab.draft.v1", null),
        labHistory: read("classbeat.lab.draft.history.v1", null)
      }
    };
  }

  /* ---------- 写闸门 ----------
     为什么要有这一层（2026-11-23 复盘）：

     「人」这个实体以前在系统里有五种写法同时在流转——"张三"、{name}、
     {id,name}、id 串、"name:张三"——于是每个读它的人都得自己猜一遍，
     全项目猜出了五份 nameOf。更糟的是写入路径毫无约束：patchConfig /
     patchDayOverride / importAll 谁拿到什么就存什么，脏数据进得去；
     exportAll 又原样吐出来，把脏数据固化进备份；importAll 反过来用
     元素级条件整份拒绝，能救的也救不回来。四条路拼成一个死锁。

     修法不是给每条路各加一个兜底，而是：凡是落进存储的「存人字段」，
     一律先过这里。清洗是写入口的固有属性，不再靠 schema 版本号触发——
     版本号只能洗一次，写闸门每次写都生效。

     清洗（宽）与校验（严）分工：
       · 清洗发生在写之前，尽量把旧数据救回来，救不回的也不静默删；
       · 校验只查骨架（是不是数组、是不是对象），不查元素类型——
         元素长什么样是清洗的责任，校验越权就会把能救的文件判死。 */

  /* 岗位文档：people / peopleMap / groups / substitute 四处都存人 */
  function cleanRoleOne(r) {
    if (!isPlain(r)) return null;
    var o = clone(r);
    /* 出人方式只认这三种；写坏了就当没写，让引擎按老优先级推 */
    if ("mode" in o && ["fixed", "ab", "weekday"].indexOf(o.mode) < 0) delete o.mode;
    if ("people" in o) o.people = peopleList(o.people);
    if (o.peopleMap !== undefined) {
      if (!isPlain(o.peopleMap)) delete o.peopleMap;
      else Object.keys(o.peopleMap).forEach(function (k) {
        var names = peopleList(o.peopleMap[k]);
        /* 一天一个人时存字符串（老格式），一天多人时存数组：编辑面板允许
           「周二两个人一起干」，这里不能把它截成一个人。 */
        if (names.length === 1) o.peopleMap[k] = names[0];
        else if (names.length > 1) o.peopleMap[k] = names;
        else delete o.peopleMap[k];
      });
    }
    if (o.groups !== undefined) {
      if (!isPlain(o.groups)) delete o.groups;
      else Object.keys(o.groups).forEach(function (k) {
        var names = peopleList(o.groups[k]);
        if (names.length) o.groups[k] = names;
        else delete o.groups[k];
      });
    }
    if (o.substitute !== undefined) {
      /* 替补不是「人名列表」，是「人 + 备注」的记录（data.js 里 r11 的
         {"name":"陈静姝","note":"特殊情况帮忙擦黑板"}），tools/check_p1.py
         也按 s["name"] 读。所以只清洗 name，不能拍平成字符串数组。 */
      o.substitute = (Array.isArray(o.substitute) ? o.substitute : [o.substitute])
        .map(function (x) {
          if (isPlain(x)) {
            var y = clone(x);
            y.name = personNameOf(y.name);
            return y.name ? y : null;
          }
          var n = personNameOf(x);
          return n ? { name: n } : null;
        })
        .filter(function (x) { return !!x; });
    }
    return o;
  }

  function cleanRolesDoc(doc) {
    if (!isPlain(doc)) return doc;
    var out = clone(doc);
    if (Array.isArray(out.roles)) {
      out.roles = out.roles.map(cleanRoleOne).filter(function (r) { return !!r; });
    }
    return out;
  }

  /* 人群组：组名与成员都可能被写坏。能救的救，救不回的保留空组，
     由 P4 的确认清单报给老师，不在这里静默丢弃。 */
  function cleanGroupOne(g) {
    if (!isPlain(g)) return null;
    var o = clone(g);
    var nm = personNameOf(o.name);
    o.name = (nm && nm !== "[object Object]") ? nm : "未命名组";
    var ids = [];
    /* memberIds 偶尔被写成单个值而不是数组（"s01"）。当单值救回来，
       比当成空数组丢掉整组好。 */
    var raw = Array.isArray(o.memberIds) ? o.memberIds
            : (o.memberIds == null ? [] : [o.memberIds]);
    raw.forEach(function (m) {
      var v = memberIdOf(m);
      if (v && ids.indexOf(v) < 0) ids.push(v);
    });
    o.memberIds = ids;
    /* peopleGroups 里装的就是手动组；历史脏数据里的 source:"role"
       属于放错了地方，按手动组救回来，别让整组消失。 */
    o.source = "manual";
    return o;
  }

  function cleanGroups(list) {
    if (!Array.isArray(list)) return [];
    return list.map(cleanGroupOne).filter(function (g) { return !!g; });
  }

  /* 某一天的临时调整：roles[id].people 与 lessons[periodNo].teacher */
  function cleanOverride(o) {
    if (!isPlain(o)) return null;
    var out = clone(o);
    if (isPlain(out.roles)) {
      Object.keys(out.roles).forEach(function (id) {
        var r = out.roles[id];
        if (!isPlain(r)) { delete out.roles[id]; return; }
        if ("people" in r) r.people = peopleList(r.people);
      });
    }
    if (isPlain(out.lessons)) {
      Object.keys(out.lessons).forEach(function (p) {
        var L = out.lessons[p];
        if (!isPlain(L)) { delete out.lessons[p]; return; }
        if (L.teacher !== undefined) {
          /* 已经被腌进去的字面量 "[object Object]" 顺手清成空：
             它是显示故障留下的残渣，不是老师输入的老师名。 */
          var tn = personNameOf(L.teacher);
          L.teacher = tn === "[object Object]" ? "" : tn;
        }
      });
    }
    return out;
  }

  function cleanOverrides(all) {
    if (!isPlain(all)) return {};
    var out = {};
    Object.keys(all).forEach(function (k) {
      var o = cleanOverride(all[k]);
      if (isPlain(o) && Object.keys(o).length) out[k] = o;
    });
    return out;
  }

  /* 整份班级配置 */
  function cleanConfig(c) {
    if (!isPlain(c)) return c;
    var out = clone(c);

    if (out.students !== undefined) {
      var st = normStudents(out.students);
      /* 同上：空数组是「空名单」，不是「没有名单」 */
      if (st.length || Array.isArray(out.students)) out.students = st;
      else delete out.students;
    }

    if (Array.isArray(out.peopleGroups)) {
      out.peopleGroups = cleanGroups(out.peopleGroups);
    }

    if (isPlain(out.roles)) {
      out.roles = cleanRolesDoc(out.roles);
    }

    return out;
  }

  /* 老名字：迁移与导入都在用，行为与 cleanConfig 完全一致 */
  function sanitizeConfig(c) {
    return cleanConfig(c);
  }

  /* ---------- 配置版本与迁移 ----------
     老师的配置只活在这台机器上；格式一改，老 localStorage 必须能原地升级。
     每加一版就往 MIGRATIONS 末尾追加一个函数，输入是上一版的配置对象。 */
  var SCHEMA_VERSION = 2;
  var MIGRATIONS = [
    /* 0 → 1：早期配置没有版本号，但结构兼容，补上标记即可。 */
    function (c) { return c; },
    /* 1 → 2：修掉已经写坏的组员与姓名（[object Object]），名单统一成对象。
       已污染的老机器升级后会在这里被清洗一次，不需要老师重新分组。 */
    function (c) { return sanitizeConfig(c); }
  ];

  function configVersion() {
    var v = read(KEY.schema, 0);
    return (typeof v === "number" && v >= 0 && v === Math.floor(v)) ? v : 0;
  }

  function migrateConfig(raw, from) {
    var out = isPlain(raw) ? clone(raw) : {};
    for (var v = from; v < SCHEMA_VERSION; v++) {
      if (typeof MIGRATIONS[v] === "function") out = MIGRATIONS[v](out) || out;
    }
    return out;
  }

  function upgrade() {
    var from = configVersion();
    if (from >= SCHEMA_VERSION) return from;
    var raw = read(KEY.config, null);
    /* 坏成非对象的配置不覆盖，留着现场；版本号照样补上。 */
    if (isPlain(raw)) write(KEY.config, migrateConfig(raw, from));
    write(KEY.schema, SCHEMA_VERSION);
    return SCHEMA_VERSION;
  }

  /* 导入要么整份成功，要么一个字都不写。
     文件从别的电脑拷过来，可能只对了一半；写进去一半，
     屏上会变成谁都不是的班，比直接拒绝更难收拾。 */
  function importAll(obj) {
    if (!isPlain(obj)) return { ok: false, why: "文件不是有效的设置" };
    if (obj.format !== EXPORT_FORMAT) return { ok: false, why: "不是本程序导出的设置文件" };

    var importedVersion = 0;
    if ("schemaVersion" in obj) {
      importedVersion = obj.schemaVersion;
      if (typeof importedVersion !== "number" || importedVersion < 0
          || importedVersion !== Math.floor(importedVersion)) {
        return { ok: false, why: "设置里的「版本号」格式不对" };
      }
      if (importedVersion > SCHEMA_VERSION) {
        return { ok: false, why: "设置来自更新的版本（v" + importedVersion + "），请先升级本机再导入" };
      }
    }

    var plan = [];
    if ("texts" in obj) {
      if (!isPlain(obj.texts)) return { ok: false, why: "设置里的「文字」格式不对" };
      plan.push([KEY.texts, obj.texts]);
    }
    if ("overrides" in obj) {
      if (!isPlain(obj.overrides)) return { ok: false, why: "设置里的「临时调整」格式不对" };
      /* 临时调整里也存人（roles[].people / lessons[].teacher）。
         以前这里一句校验都没有：对象原样落库、原样套到当天数据上，
         靠大屏 personName 兜底才没露字——但那只是把症状推迟到显示层。 */
      plan.push([KEY.overrides, cleanOverrides(obj.overrides)]);
    }
    if ("config" in obj) {
      /* 先按版本迁一次，拿到的仍是「结构可能不完整」的对象。 */
      var c = migrateConfig(obj.config, importedVersion);
      if (!isPlain(c)) return { ok: false, why: "设置里的「班级配置」格式不对" };
      /* 顺序很重要：先清洗，再只查骨架。
         反过来的话，「组名是对象」这种 cleanGroupOne 明明能救的情况，
         会被 `typeof g.name !== "string"` 整份拒绝——程序自己导出的
         文件自己导不回来，就是这么来的。 */
      c = cleanConfig(c);
      if ("timetable" in c && (!isPlain(c.timetable) || !Array.isArray(c.timetable.blocks))) {
        return { ok: false, why: "设置里的「作息表」格式不对" };
      }
      if ("schedule" in c && (!isPlain(c.schedule) || !Array.isArray(c.schedule.entries))) {
        return { ok: false, why: "设置里的「课表」格式不对" };
      }
      /* 人群组只查骨架：元素长什么样已经由 cleanGroups 处理完了。 */
      if ("peopleGroups" in c && !Array.isArray(c.peopleGroups)) {
        return { ok: false, why: "设置里的「人群组」格式不对" };
      }
      plan.push([KEY.config, c]);
      plan.push([KEY.schema, SCHEMA_VERSION]);
    }
    if ("phrases" in obj) {
      if (!Array.isArray(obj.phrases)) return { ok: false, why: "设置里的「常用话术」格式不对" };
      plan.push([KEY.phrases, trimPhrases(obj.phrases)]);
    }
    if ("prefs" in obj) {
      if (!isPlain(obj.prefs)) return { ok: false, why: "设置里的「本机偏好」格式不对" };
      plan.push([KEY.prefs, obj.prefs]);
    }
    /* PRR-01 DATA-01：恢复备份时把「老师正在做的事」也带回来。
       每项都按各自形状校验，任一项坏了整份仍拒绝，保持原子性。 */
    if ("extras" in obj) {
      if (!isPlain(obj.extras)) return { ok: false, why: "设置里的「附加数据」格式不对" };
      var ex = obj.extras;
      if ("picked" in ex && ex.picked != null && !isPlain(ex.picked)) {
        return { ok: false, why: "设置里的「选中班级」格式不对" };
      }
      if ("snapshot" in ex && ex.snapshot != null && !isPlain(ex.snapshot)) {
        return { ok: false, why: "设置里的「配置快照」格式不对" };
      }
      if ("labDraft" in ex && ex.labDraft != null && !isPlain(ex.labDraft)) {
        return { ok: false, why: "设置里的「规则共创草稿」格式不对" };
      }
      if ("labHistory" in ex && ex.labHistory != null && !Array.isArray(ex.labHistory)) {
        return { ok: false, why: "设置里的「规则共创历史」格式不对" };
      }
      if ("picked" in ex && ex.picked != null) plan.push([KEY.picked, ex.picked]);
      if ("snapshot" in ex && ex.snapshot != null) plan.push([KEY.snapshot, ex.snapshot]);
      /* AI 密钥只在 classbeat.ai.key 里，故意不进备份——隐私红线。 */
      if ("labDraft" in ex && ex.labDraft != null) plan.push(["classbeat.lab.draft.v1", ex.labDraft]);
      if ("labHistory" in ex && ex.labHistory != null) {
        plan.push(["classbeat.lab.draft.history.v1", ex.labHistory]);
      }
    }
    if (!plan.length) return { ok: false, why: "文件里没有可导入的内容" };

    /* 校验全过才落盘。写入失败（配额满）时 write 只在内存里兜底，
       这里不逐项报错，回读一次班级名足以判断是否真的进去了。 */
    plan.forEach(function (kv) { write(kv[0], kv[1]); });
    write(KEY.history, {});          // 撤销栈是旧配置下的快照，不能留

    if (root.Runtime && root.Runtime.reload) root.Runtime.reload();
    if (root.Screen && root.Screen.render) root.Screen.render();
    /* 导进来的是一整份班级配置，也要成为服务端那份 */
    noteDirty("*");
    schedulePush();

    var meta = (obj.config && obj.config.meta) || {};
    var sch = (obj.config && obj.config.schedule) || {};
    return { ok: true, n: plan.length, klass: meta.klass || sch.class || "" };
  }

  /* 启动时洗一次盘上的存量。
     写闸门只管「这次要写的东西」，而老机器上那些 [object Object] 是躺在盘上
     的——读出来被显示层挡住了，从来没有被写回去，所以写闸门永远轮不到它们。
     只在「洗完确实变了」时写盘，不制造无意义的写入；清洗是幂等的，
     从第二次启动起就稳定不写。 */
  function cleanStoredOnce() {
    var raw = read(KEY.config, null);
    if (isPlain(raw)) {
      var fixed = cleanConfig(raw);
      if (JSON.stringify(fixed) !== JSON.stringify(raw)) write(KEY.config, fixed);
    }
    var ov = read(KEY.overrides, null);
    if (isPlain(ov)) {
      var ovFixed = cleanOverrides(ov);
      if (JSON.stringify(ovFixed) !== JSON.stringify(ov)) write(KEY.overrides, ovFixed);
    }
  }

  upgrade();
  /* 先把形状洗对，再把组员的旧 id 编码（"s01"）换成本姓名编码（"name:张三"）。
     两步都幂等，所以不靠版本号触发——这台机器可能早就是 v2 了，
     升级迁移早就跑过，洗不到现在这些。 */
  cleanStoredOnce();
  fixGroupKeys();

  var api = {
    KEY: KEY, dayKey: dayKey, clone: clone,
    allOverrides: allOverrides, getDayOverride: getDayOverride,
    patchDayOverride: patchDayOverride, clearDayOverride: clearDayOverride,
    applyOverrides: applyOverrides, undo: undo, canUndo: canUndo,
    rankStudents: rankStudents, markPicked: markPicked,
    addStudent: addStudent, prunePeople: prunePeople,
    normStudents: normStudents, personNameOf: personNameOf, peopleList: peopleList,
    memberIdOf: memberIdOf, sanitizeConfig: sanitizeConfig,
    cleanConfig: cleanConfig, cleanOverrides: cleanOverrides,
    cleanRolesDoc: cleanRolesDoc, cleanGroups: cleanGroups,
    recall: recall, remember: remember, allPhrases: allPhrases, removePhrase: removePhrase,
    findTimeWords: findTimeWords,
    texts: texts, patchTexts: patchTexts, resetTexts: resetTexts,
    textsLocal: textsLocal, setTextsLocal: setTextsLocal, setupSnapshot: setupSnapshot,
    config: config, patchConfig: patchConfig, resetConfig: resetConfig,
    /* 配置的服务端副本：启动时拉一次、改完推上去、每 5 秒问一次版本号 */
    livePull: pullLive, livePush: pushLive, liveStart: startPoll, liveRev: liveRev,
    reorderRoles: reorderRoles,
    roleModeOf: roleModeOf, setRoleMode: setRoleMode, namesOfMode: namesOfMode,
    ROLE_MODES: ROLE_MODES,
    peopleGroups: peopleGroups, saveGroup: saveGroup, deleteGroup: deleteGroup,
    upsertGroup: upsertGroup, removeGroup: removeGroup,
    fixGroupKeys: fixGroupKeys, auditPeople: auditPeople,
    schemaVersion: configVersion,
    exportAll: exportAll, importAll: importAll,
    hasLocalConfig: hasLocalConfig,
    makeChallenge: makeChallenge, lockState: lockState,
    recordFail: recordFail, resetFail: resetFail,
    prefs: prefs, setPref: setPref
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.Store = api;

  /* 等其它脚本（Runtime / Screen）挂好再拉：这一步决定「这台设备看到的是不是
     服务端那份」。file:// 或没有 fetch 时 liveOn() 直接 false，什么都不做。 */
  if (typeof setTimeout === "function") {
    setTimeout(function () {
      pullLive();
      startPoll();
    }, 300);
  }
})(typeof window !== "undefined" ? window : globalThis);
