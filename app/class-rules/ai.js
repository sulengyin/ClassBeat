/* 班级规则共创实验室 · AI 分析层（BYOK 前端直连 + 预生成兜底）
   硬规则（见 docs/CLASS_RULES_P0.md 第五节）：
   1. 不新增 Python、不碰原有服务端；浏览器原生 fetch 直连，默认使用国内 DeepSeek 服务（教师可改地址/模型）。
   2. 密钥教师界面输入、仅存本机 localStorage 独立键，不写死代码/仓库/安装包。
   3. 默认关闭；教师显式开启才发请求；关闭/无密钥/失败一律走兜底。
   4. 请求体只含匿名意见文本，不含任何身份信息。
   5. 输出做结构 + 内容校验；超时/错误/非法返回都降级兜底，不丢已录入内容。
   6. 界面明确区分「实时 AI」与「示范数据」。
   UMD：浏览器挂 window.ClassRulesAI；node 下 module.exports 供单测。 */
(function (root, factory) {
  "use strict";
  var api = factory(root);
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.ClassRulesAI = api;
})(typeof window !== "undefined" ? window : globalThis, function (root) {
  "use strict";

  var LS = {
    key: "classrules.ai.key",
    endpoint: "classrules.ai.endpoint",
    enabled: "classrules.ai.enabled",
    model: "classrules.ai.model"
  };
  /* 45s：DeepSeek V4.x 冷连接 + 关闭思考后仍给足余量；旧值 20s 第一次常被 abort。 */
  var DEFAULT_TIMEOUT = 45000;
  /* 默认国内服务：DeepSeek。密钥仍由教师输入、仅存本机，默认关闭；教师可自行改地址与模型。 */
  var DEFAULT_ENDPOINT = "https://api.deepseek.com";
  /* 官方当前模型名；旧名 deepseek-v4-flash 仍可调用但对应模型已下线，统一用新名。 */
  var DEFAULT_MODEL = "deepseek-flash";
  var VALID_TYPES = ["quote", "summary", "suggest"];
  /* 禁用词与时段词表统一来自公共模块 app/slots.js（唯一真源），
     不再与 tips.js 各存一份人工对齐。 */
  var Slots = root.ClassBeatSlots;
  var BANNED = Slots ? Slots.BANNED :
    ["笨蛋", "蠢", "差生", "罚站", "惩罚", "羞辱", "滚出去", "废物", "没救", "拖后腿"];
  /* 规范时段名/规则类型由 Slots 拼出，AI prompt 不再手写第四份词表 */
  var RULE_TYPE_TEXT = Slots ? Slots.RULE_TYPES.map(function (t) {
    return t.type + "（" + t.label + "）";
  }).join("、") : "each-break、daily、weekday、weekday-slot、before-subject、task";
  var SLOT_NAME_TEXT = Slots ? Object.keys(Slots.SLOT_META).join("、") :
    "晨间自主管理、课间、大课间、眼保健操、午餐、午间、课后服务 · 第一时段、课后服务 · 第二时段、放学以后、休息日";

  /* ---------- 本地存储（仅 AI 连接配置，与 rhythm.* 隔离） ---------- */
  function lsGet(k) {
    try { return root.localStorage ? root.localStorage.getItem(k) : null; } catch (e) { return null; }
  }
  function lsSet(k, v) {
    try {
      if (!root.localStorage) return;
      if (v) root.localStorage.setItem(k, v); else root.localStorage.removeItem(k);
    } catch (e) { /* 隐私模式写入失败：仅内存生效 */ }
  }
  function loadConfig() {
    return {
      key: lsGet(LS.key) || "",
      endpoint: lsGet(LS.endpoint) || DEFAULT_ENDPOINT,
      enabled: lsGet(LS.enabled) === "1",
      model: lsGet(LS.model) || DEFAULT_MODEL
    };
  }
  function saveConfig(cfg) {
    lsSet(LS.key, cfg.key || "");
    lsSet(LS.endpoint, cfg.endpoint || "");
    lsSet(LS.model, cfg.model || "");
    lsSet(LS.enabled, cfg.enabled ? "1" : "0");
  }
  function clearKey() { lsSet(LS.key, ""); }

  /* 把兜底原始错误翻成老师能看懂的一句话：HTTP 401/402/403、超时、断网、
     返回格式不符是最常见的几类，避免界面只写「不可用」让人反复试却不知原因。 */
  function friendlyError(err) {
    var s = String(err || "");
    if (/401|unauthorized|invalid.*key|authentication/i.test(s)) return "密钥无效或已过期";
    if (/402|insufficient|balance|余额/i.test(s)) return "账户余额不足";
    if (/403|forbidden/i.test(s)) return "无权限访问该服务";
    if (/429|rate.?limit|too many/i.test(s)) return "请求太频繁，稍后再试";
    /* abort 来自我们自己的计时器，不是用户网络断了；旧文案一律说「检查网络」
       把老师引向错误方向（2026-12-06 复盘）。 */
    if (/retry-timeout/i.test(s)) return "AI 响应较慢，已自动重试仍超时";
    if (/abort|timeout|超时/i.test(s)) return "AI 响应较慢，请稍后再试";
    if (/fetch failed|failed to fetch|networkerror|enotfound|econn/i.test(s)) return "连不上服务，请检查网络或地址";
    /* 校验失败也要说清是哪一条不合要求：之前整句折叠，老师只看到"不合要求"
       却无从判断是格式、缺字段还是禁用词，原文只在 hover 里（2026-12-06 复盘）。 */
    if (/输出校验失败|返回内容不是合法/i.test(s)) {
      var detail = String(s).replace(/^输出校验失败:\s*/, "").trim();
      return "AI 返回内容不合要求：" + (detail ? detail.slice(0, 26) : "格式不符");
    }
    return s.length > 30 ? s.slice(0, 30) + "…" : s;
  }

  /* 服务地址既可以是 base 地址（界面占位符 https://api.deepseek.com），也可以是
     完整的 chat 地址；统一补成 /chat/completions，避免老师照占位符填了却请求失败。 */
  function endpointUrl(cfg) {
    var s = String((cfg && cfg.endpoint) || "").trim().replace(/\/+$/, "");
    if (!s) return "";
    return /\/chat\/completions$/.test(s) ? s : s + "/chat/completions";
  }

  /* ---------- 兜底数据 ---------- */
  function fallback() {
    var D = root.ClassRulesData;
    if (D && D.analysis && D.plans) {
      return {
        analysis: D.analysis,
        plans: D.plans,
        categories: categorize(D.opinions || []),
        meta: { isDemo: true, source: "示范数据" }
      };
    }
    return { analysis: {}, plans: [], categories: [], meta: { isDemo: true, source: "示范数据（无数据文件）" } };
  }

  /* ---------- 纯逻辑：匿名辅助分类（不依赖 AI，也用于兜底） ---------- */
  var CATEGORY_RULES = [
    { name: "活动与休息", re: /出去|活动|放松|休息|坐|任务/ },
    { name: "安全", re: /危险|跑|追逐|安全|走廊/ },
    { name: "安静环境", re: /安静|看书|声音|影响|读书/ },
    { name: "自主选择", re: /自由|自己|选择|希望/ },
    { name: "时间安排", re: /时间短|来不及|排队|厕所/ },
    { name: "同伴交往", re: /聊天|同学|游戏/ }
  ];
  function categorizeOne(text) {
    for (var i = 0; i < CATEGORY_RULES.length; i++) {
      if (CATEGORY_RULES[i].re.test(text)) return CATEGORY_RULES[i].name;
    }
    return "其他";
  }
  function categorize(opinions) {
    return opinions.map(function (o) {
      var t = typeof o === "string" ? o : (o && o.text) || "";
      return categorizeOne(t);
    });
  }

  /* ---------- 纯逻辑：构建请求（只含匿名意见文本） ---------- */
  var SYSTEM_PROMPT = [
    "你是小学班级规则共创助手。请把同学的意见整理成可讨论、可执行的课间约定。",
    "严格只输出 JSON，不要输出任何其他文字。JSON 结构固定为：",
    '{"analysis":{"commonNeeds":[{"type":"summary","text":""}],"hotTopics":[{"type":"summary","text":""}],"conflicts":[{"type":"summary","text":"","quotes":[]}],"positions":[{"type":"summary","text":""}],"consensus":[{"type":"suggest","text":""}]},',
    '"plans":[{"id":"A","name":"","idea":"","behaviors":["",""],"why":"","difficulties":[""],"discuss":[""]},',
    '{"id":"B","name":"","idea":"","behaviors":["",""],"why":"","difficulties":[""],"discuss":[""]},',
    '{"id":"C","name":"","idea":"","behaviors":["",""],"why":"","difficulties":[""],"discuss":[""]}]}',
    "analysis 五类都必须原样输出，没有内容就写 []；每类都是对象数组，元素必须含 type 和 text，不能写成字符串数组。",
    "plans 必须恰好 3 个（A/B/C 逐个写全，不要省略号），每个 behaviors 至少 2 条。",
    "analysis 每类的 type 只能是 quote（同学原话）、summary（你的归纳）、suggest（你的建议）。",
    "每条 type=suggest 必须是建议，不得伪装成同学原话；引用同学原话时type=quote且必须来自输入。",
    "生成三个方案：组织方式或执行侧重必须实质不同，不能只换措辞。",
    "条款要具体可执行、适合小学生理解；用正面、尊重同学的表述，不针对个人做负面评价；不以牺牲休息或正常活动为代价。",
    "注意：即使在解释「为什么不建议某种做法」时，也不要写出那种做法的具体名称，只说正面的做法。"
  ].join("\n");

  function buildRequest(opinions, cfg) {
    var texts = (opinions || []).map(function (o, i) {
      return (i + 1) + ". " + (typeof o === "string" ? o : (o && o.text) || "");
    }).filter(function (s) { return s.length > 2; });
    var user = "以下是同学的匿名意见，请按系统要求输出 JSON：\n" + texts.join("\n");
    var body = {
      model: cfg.model || DEFAULT_MODEL,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: user }
      ],
      temperature: 0.4
    };
    /* DeepSeek V4.x 默认开启 thinking 思考模式，班级意见归纳这类任务不需要
       深度推理；不显式关掉就会多跑一段内部推理，首次响应常超过客户端超时。
       只对官方端点关闭，避免影响老师改成其他 OpenAI 兼容服务（未知字段）。 */
    if (/api\.deepseek\.com/i.test(String((cfg && cfg.endpoint) || ""))) {
      body.thinking = { type: "disabled" };
    }
    return {
      url: endpointUrl(cfg),
      options: {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": "Bearer " + cfg.key
        },
        body: JSON.stringify(body)
      }
    };
  }

  /* ---------- 纯逻辑：输出校验 ---------- */
  /* 否定语境：模型常在 consensus 里写「不应该罚站」「不要给同学贴标签」这类
     反对某种做法的话，本意是正面的。禁用词若在否定/否定建议语境里出现，放行；
     只有把禁用词当成推荐做法才拦。2026-12-06 实测：老师没输入「罚站」，
     首次分析却报 consensus[1] 含禁用词罚站、第二次又正常——模型输出波动 +
     校验器只看子串不辨语境所致。 */
  var NEGATE = /(不应|不该|不可|不能|不要|不用|不许|不准|不得|避免|严禁|禁止|杜绝|反对|拒绝|别|勿|莫|不)/;
  function negatedContext(s, start, len) {
    var head = s.slice(Math.max(0, start - 12), start);
    var tail = s.slice(start + len, start + len + 8);
    /* 前面 12 字内有否定词（「不应该罚站」），或紧跟否定评价（「罚站是不对的」） */
    if (NEGATE.test(head)) return true;
    if (/^(是不对|是不好|不可取|要不得|不行|不对|不好|不妥)/.test(tail)) return true;
    return false;
  }
  function hasBanned(text) {
    var s = String(text || "");
    for (var i = 0; i < BANNED.length; i++) {
      var w = BANNED[i];
      var at = s.indexOf(w);
      while (at >= 0) {
        if (!negatedContext(s, at, w.length)) return w;
        at = s.indexOf(w, at + w.length);
      }
    }
    return null;
  }
  function isObject(v) { return v && typeof v === "object" && !Array.isArray(v); }
  function validatePayload(input) {
    var errors = [];
    if (!isObject(input)) return { ok: false, errors: ["顶层不是对象"] };
    /* 兼容模型常见写法（2026-12-06 实测导致误兜底）：五类缺键补 []，
       字符串数组转 {type:"summary",text}，behaviors 写成字符串转单元素数组。
       提示语已写清标准形状，这里只做容错规范化，不再因此判非法。 */
    var payload;
    try { payload = JSON.parse(JSON.stringify(input)); } catch (e) { return { ok: false, errors: ["输出无法规范化"] }; }
    var a = payload.analysis;
    if (!isObject(a)) return { ok: false, errors: ["缺少 analysis"] };
    ["commonNeeds", "hotTopics", "conflicts", "positions", "consensus"].forEach(function (k) {
      if (a[k] == null) { a[k] = []; return; }
      if (!Array.isArray(a[k])) { errors.push("analysis." + k + " 不是数组"); return; }
      a[k] = a[k].map(function (item) {
        return typeof item === "string" ? { type: "summary", text: item } : item;
      });
      a[k].forEach(function (item, idx) {
        if (!isObject(item)) { errors.push(k + "[" + idx + "] 不是对象"); return; }
        if (typeof item.text !== "string" || !item.text.trim()) errors.push(k + "[" + idx + "].text 为空");
        if (VALID_TYPES.indexOf(item.type) < 0) errors.push(k + "[" + idx + "].type 非法: " + item.type);
        var bad = hasBanned(item.text);
        if (bad) errors.push(k + "[" + idx + "] 含禁用词: " + bad);
        if (Array.isArray(item.quotes)) item.quotes.forEach(function (q, qi) {
          var qb = hasBanned(q);
          if (qb) errors.push(k + "[" + idx + "].quotes[" + qi + "] 含禁用词: " + qb);
        });
      });
    });
    if (!Array.isArray(payload.plans) || payload.plans.length !== 3) {
      errors.push("plans 必须恰好 3 个");
    } else {
      payload.plans.forEach(function (p, i) {
        if (!isObject(p)) { errors.push("plans[" + i + "] 不是对象"); return; }
        ["name", "idea", "why"].forEach(function (f) {
          if (typeof p[f] !== "string" || !p[f].trim()) errors.push("plans[" + i + "]." + f + " 为空");
        });
        if (typeof p.behaviors === "string") p.behaviors = [p.behaviors];
        if (!Array.isArray(p.behaviors) || p.behaviors.length < 1) errors.push("plans[" + i + "].behaviors 为空");
        ["behaviors", "difficulties", "discuss"].forEach(function (f) {
          if (Array.isArray(p[f])) p[f].forEach(function (b, bi) {
            var bad = hasBanned(b);
            if (bad) errors.push("plans[" + i + "]." + f + "[" + bi + "] 含禁用词: " + bad);
          });
        });
      });
      // 三方案实质差异：核心理念不得完全相同
      var ideas = payload.plans.map(function (p) { return (p.idea || "").trim(); });
      if (new Set(ideas).size < 2) errors.push("三个方案核心理念完全相同，缺少实质差异");
    }
    return { ok: errors.length === 0, errors: errors, payload: payload };
  }

  /* ---------- 解析模型返回（容错：剥掉 ```json 包裹） ---------- */
  function parsePayload(text) {
    if (typeof text !== "string") return null;
    var s = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
    var first = s.indexOf("{"), last = s.lastIndexOf("}");
    if (first < 0 || last <= first) return null;
    try { return JSON.parse(s.slice(first, last + 1)); } catch (e) { return null; }
  }

  /* ---------- 主流程 ---------- */
  function analyze(opinions, cfgOverride) {
    var cfg = cfgOverride || loadConfig();
    var opinionsArr = (opinions || []).map(function (o) {
      return typeof o === "string" ? { text: o } : o;
    }).filter(function (o) { return o && o.text; });
    var categories = categorize(opinionsArr);

    // 关闭 / 无密钥 / 无地址 → 直接兜底
    if (!cfg.enabled || !cfg.key || !cfg.endpoint) {
      return Promise.resolve(Object.assign(fallback(), { categories: categories }));
    }
    if (typeof root.fetch !== "function") {
      return Promise.resolve(Object.assign(fallback(), {
        categories: categories,
        meta: { isDemo: true, source: "示范数据（环境不支持 fetch）", reason: "no-fetch" }
      }));
    }

    var req = buildRequest(opinionsArr, cfg);
    var timeout = cfg.timeout || DEFAULT_TIMEOUT;

    /* 单次请求：解析与校验成功即返回；任何失败都把原始错误抛给外层，由外层
       决定「重试」还是「兜底」。计时器无论成功失败都清理，不残留 abort。 */
    function requestOnce() {
      var controller = typeof AbortController !== "undefined" ? new AbortController() : null;
      var timer = null;
      if (controller) timer = setTimeout(function () { controller.abort(); }, timeout);
      var opts = Object.assign({}, req.options);
      if (controller) opts.signal = controller.signal;
      return root.fetch(req.url, opts).then(function (resp) {
        if (!resp.ok) throw new Error("HTTP " + resp.status);
        return resp.json();
      }).then(function (json) {
        var content = json && json.choices && json.choices[0] &&
          json.choices[0].message && json.choices[0].message.content;
        var payload = parsePayload(content);
        if (!payload) throw new Error("返回内容不是合法 JSON");
        var v = validatePayload(payload);
        if (!v.ok) throw new Error("输出校验失败: " + v.errors.slice(0, 3).join(" / "));
        return {
          analysis: v.payload.analysis,
          plans: v.payload.plans,
          categories: categories,
          meta: { isDemo: false, source: "实时 AI" }
        };
      }).then(function (result) {
        if (timer) clearTimeout(timer);
        return result;
      }, function (err) {
        if (timer) clearTimeout(timer);
        throw err;
      });
    }

    function degrade(err, reason) {
      var fb = fallback();
      fb.categories = categories;
      fb.meta = {
        isDemo: true,
        source: "示范数据（实时 AI 不可用）",
        reason: reason,
        error: (reason === "timeout-retry" ? "retry-timeout: " : "") +
          String(err && err.message || err)
      };
      return fb;
    }

    return requestOnce().catch(function (err) {
      var reason = /abort/i.test(String(err && err.message)) ? "timeout" : "error";
      /* 第一次超时多为冷连接 / 服务端首次推理慢，再试一次通常就成功。
         自动重试，不把「再点一次」转嫁给老师；重试仍失败才降级。 */
      if (reason === "timeout" && cfg.noRetry !== true) {
        if (typeof cfg.onRetry === "function") cfg.onRetry();
        return requestOnce().catch(function (err2) { return degrade(err2, "timeout-retry"); });
      }
      return degrade(err, reason);
    });
  }

  /* ---------- 时段提示语改写：把共同约定变成一条可上屏的短句 ----------
     2026-12-03 新增。与 analyze 平行，不动原有五类分析/三方案链路。
     实时 AI 不可用时一律本地整理，并在 meta 里如实标注来源，绝不冒充"实时 AI"。 */
  var TIP_MAX = 40;
  var TIP_SYSTEM_PROMPT = [
    "你是小学班级提示语助手。请把『班级共同约定』改写成一条适合写在教室大屏上的时段提示语。",
    "只输出一句话纯文本，不要 JSON、不要 markdown、不要解释、不要引号。",
    "要求：不超过 40 个汉字；具体可执行、语气友善，用正面、尊重同学的表述，不针对个人做负面评价；不出现姓名或身份信息。",
    "内容要贴合给出的时段（如课间强调安全与休息，午餐强调排队与整洁），不要写成空泛口号。"
  ].join("\n");

  function buildTipRequest(rules, slotName, currentTip, cfg) {
    var lines = (rules || []).map(function (r, i) {
      return (i + 1) + ". " + String(r || "").trim();
    }).filter(function (s) { return s.length > 2; });
    var user = [
      "时段：" + String(slotName || ""),
      "当前提示语：" + String(currentTip || "（无）"),
      "班级共同约定：",
      lines.join("\n"),
      "请输出一条改写后的时段提示语（纯文本，不超过 40 字）："
    ].join("\n");
    return {
      url: endpointUrl(cfg),
      options: {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": "Bearer " + cfg.key
        },
        body: JSON.stringify({
          model: cfg.model || DEFAULT_MODEL,
          messages: [
            { role: "system", content: TIP_SYSTEM_PROMPT },
            { role: "user", content: user }
          ],
          temperature: 0.4
        })
      }
    };
  }

  function validateTipText(text) {
    if (typeof text !== "string" || !text.trim()) return { ok: false, errors: ["提示语为空"] };
    var s = text.trim(), errors = [];
    if (s.length > TIP_MAX) errors.push("超过 " + TIP_MAX + " 字");
    if (/[\r\n]/.test(s)) errors.push("含换行");
    var bad = hasBanned(s);
    if (bad) errors.push("含禁用词: " + bad);
    return { ok: errors.length === 0, errors: errors, text: s };
  }

  /* 本地兜底：直接取共同约定的前两条，不编造、不冒充 AI */
  function localTipDraft(rules, slotName) {
    var arr = (rules || []).map(function (r) { return String(r || "").trim(); }).filter(Boolean);
    var body = arr.slice(0, 2).join("；") || "按班级共同约定，有序活动，互相体谅。";
    return body.length > TIP_MAX ? body.slice(0, TIP_MAX - 1) + "…" : body;
  }

  function rewriteTip(rules, slotName, currentTip, cfgOverride) {
    var cfg = cfgOverride || loadConfig();
    function local(reason) {
      return {
        text: localTipDraft(rules, slotName),
        meta: { isDemo: true, source: "本地整理（未调用实时 AI）", reason: reason }
      };
    }
    if (!cfg.enabled || !cfg.key || !cfg.endpoint) return Promise.resolve(local("not-configured"));
    if (typeof root.fetch !== "function") return Promise.resolve(local("no-fetch"));

    var req = buildTipRequest(rules, slotName, currentTip, cfg);
    var timeout = cfg.timeout || DEFAULT_TIMEOUT;
    var controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    var timer = null;
    if (controller) timer = setTimeout(function () { controller.abort(); }, timeout);
    var opts = Object.assign({}, req.options);
    if (controller) opts.signal = controller.signal;

    return root.fetch(req.url, opts).then(function (resp) {
      if (!resp.ok) throw new Error("HTTP " + resp.status);
      return resp.json();
    }).then(function (json) {
      var content = json && json.choices && json.choices[0] &&
        json.choices[0].message && json.choices[0].message.content;
      if (typeof content !== "string") throw new Error("返回内容不是文本");
      var v = validateTipText(content);
      if (!v.ok) throw new Error("输出校验失败: " + v.errors.join(" / "));
      return { text: v.text, meta: { isDemo: false, source: "实时 AI" } };
    }).catch(function (err) {
      var reason = /abort/i.test(String(err && err.message)) ? "timeout" : "error";
      var r = local(reason);
      r.meta.error = String(err && err.message || err);
      return r;
    }).then(function (result) {
      if (timer) clearTimeout(timer);
      return result;
    });
  }

  /* ---------- 批量改写所有时段提示语（2026-12-03，需求 3/4）----------
     一次实时 AI 请求，为每个时段各生成一条 ≤24 字的短提示语；
     不同时段侧重不同（课间安全、午餐排队…），便于后期按稳定 key 直接改代码。
     实时不可用时按本地侧重生成不同短句兜底，meta 如实标注，绝不冒充实时 AI。 */
  var BATCH_TIP_MAX = 24;
  var BATCH_TIP_SYSTEM = [
    "你是小学班级提示语助手。请把『班级共同约定』改写成一组适合教室大屏的时段提示语。",
    "只输出 JSON，不要 markdown、不要解释。格式：{\"items\":[{\"slot\":\"时段名\",\"text\":\"一条提示语\"}]}",
    "每条提示语不超过 24 个汉字，只写一句短句；具体可执行、语气友善；",
    "用正面、尊重同学的表述，不针对个人做负面评价；不出现姓名或身份信息；不同时段内容必须不同。",
    "必须为每个给定时段各输出一条，slot 必须与给定时段名逐字一致。"
  ].join("\n");

  function slotNameOf(s) {
    return typeof s === "string" ? s : (s && s.name) || "";
  }
  function slotHintOf(s) {
    return (s && typeof s === "object" && s.hint) || "";
  }

  function buildBatchTipRequest(rules, slots, cfg) {
    var lines = (rules || []).map(function (r, i) {
      return (i + 1) + ". " + String(r || "").trim();
    }).filter(function (s) { return s.length > 2; });
    var slotLines = (slots || []).map(function (s) {
      var name = slotNameOf(s), hint = slotHintOf(s);
      return "- " + name + (hint ? "（侧重：" + hint + "）" : "");
    });
    var user = [
      "班级共同约定：",
      lines.join("\n"),
      "需要改写的时段（每个时段各一条，slot 必须逐字一致）：",
      slotLines.join("\n"),
      "请输出 JSON："
    ].join("\n");
    return {
      url: endpointUrl(cfg),
      options: {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": "Bearer " + cfg.key
        },
        body: JSON.stringify({
          model: cfg.model || DEFAULT_MODEL,
          messages: [
            { role: "system", content: BATCH_TIP_SYSTEM },
            { role: "user", content: user }
          ],
          temperature: 0.4
        })
      }
    };
  }

  /* 本地兜底：每个时段按其侧重生成不同的短句，不编造姓名、不冒充 AI */
  function localBatchTips(rules, slots) {
    var arr = (rules || []).map(function (r) { return String(r || "").trim(); }).filter(Boolean);
    var common = arr[0] || "按班级共同约定，有序活动，互相体谅。";
    return (slots || []).map(function (s) {
      var name = slotNameOf(s), hint = slotHintOf(s);
      var text = hint ? (name + "：" + hint + "。") : (name + "：" + common + "。");
      if (text.length > BATCH_TIP_MAX) text = text.slice(0, BATCH_TIP_MAX - 1) + "…";
      return { slot: name, text: text };
    });
  }

  function validateBatchTipText(text) {
    if (typeof text !== "string" || !text.trim()) return { ok: false, errors: ["提示语为空"] };
    var s = text.trim();
    if (s.length > BATCH_TIP_MAX) return { ok: false, errors: ["超过 " + BATCH_TIP_MAX + " 字"] };
    if (/[\r\n]/.test(s)) return { ok: false, errors: ["含换行"] };
    var bad = hasBanned(s);
    if (bad) return { ok: false, errors: ["含禁用词: " + bad] };
    return { ok: true, text: s };
  }

  function rewriteAllTips(rules, slots, cfgOverride) {
    var cfg = cfgOverride || loadConfig();
    var slotArr = (slots || []).map(function (s) {
      return { name: slotNameOf(s), hint: slotHintOf(s) };
    }).filter(function (s) { return !!s.name; });
    function local(reason) {
      return {
        items: localBatchTips(rules, slotArr),
        meta: { isDemo: true, source: "本地整理（未调用实时 AI）", reason: reason }
      };
    }
    if (!slotArr.length) return Promise.resolve(local("no-slots"));
    if (!cfg.enabled || !cfg.key || !cfg.endpoint) return Promise.resolve(local("not-configured"));
    if (typeof root.fetch !== "function") return Promise.resolve(local("no-fetch"));

    var req = buildBatchTipRequest(rules, slotArr, cfg);
    var timeout = cfg.timeout || DEFAULT_TIMEOUT;
    var controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    var timer = null;
    if (controller) timer = setTimeout(function () { controller.abort(); }, timeout);
    var opts = Object.assign({}, req.options);
    if (controller) opts.signal = controller.signal;

    return root.fetch(req.url, opts).then(function (resp) {
      if (!resp.ok) throw new Error("HTTP " + resp.status);
      return resp.json();
    }).then(function (json) {
      var content = json && json.choices && json.choices[0] &&
        json.choices[0].message && json.choices[0].message.content;
      var payload = parsePayload(content);
      if (!payload || !Array.isArray(payload.items)) throw new Error("返回内容不是合法 items 列表");
      var valid = {}, items = [];
      slotArr.forEach(function (s) { valid[s.name] = true; });
      payload.items.forEach(function (it) {
        if (!it || !valid[it.slot] || items.some(function (x) { return x.slot === it.slot; })) return;
        var v = validateBatchTipText(it.text);
        if (v.ok) items.push({ slot: it.slot, text: v.text });
      });
      if (!items.length) throw new Error("没有一条合规的时段提示语");
      return { items: items, meta: { isDemo: false, source: "实时 AI" } };
    }).catch(function (err) {
      var reason = /abort/i.test(String(err && err.message)) ? "timeout" : "error";
      var r = local(reason);
      r.meta.error = String(err && err.message || err);
      return r;
    }).then(function (result) {
      if (timer) clearTimeout(timer);
      return result;
    });
  }

  /* ---------- 教师一句话 → 结构化触发条件（2026-12-03，用户新需求）----------
     教师写「每周二中午提醒大家带跳绳」，AI 输出 {match, text, description}；
     由 UI 逐条呈现给教师确认，确认前不写任何数据。
     match.type 共六类，见 RULE_SYSTEM；未配置实时 AI、超时、非法返回一律本地正则解析兜底，如实标注来源。 */
  var RULE_SYSTEM = [
    "你是小学班级提示语的触发条件解析器。教师会写一句自然语言，说明想在什么时候出示什么提示。",
    "请解析成结构化 JSON，只输出 JSON，不要 markdown、不要解释：",
    '{"items":[{"description":"用中文复述触发时机","match":{"type":"各类型","subject":"科目名（仅 before-subject）","days":[1-5]（weekday/weekday-slot，1=周一）,"slot":"时段名（daily 可选 / weekday 可选 / weekday-slot 必填）","task":"大扫除（仅 task）"},"text":"一条不超过24字的提示语"}]}',
    "type 只能取：" + RULE_TYPE_TEXT + "。",
    "只说星期、没说时段的用 weekday：「每周二出示提醒」「周二出示提醒」「星期二出示提醒」是同一个意思，都按每周重复处理，不要因为没写「每」就当成认不出。配了时段的用 weekday-slot，如「周二中午」。",
    "before-subject 必须填 subject；weekday 和 weekday-slot 必须填 days；weekday-slot 还必须填 slot；task 固定填 task=大扫除；each-break 不需要其他字段。",
    "时段名用这些规范写法：" + SLOT_NAME_TEXT + "。",
    "提示语要具体可执行、语气友善，不超过 24 个汉字；用正面、尊重同学的表述，不针对个人做负面评价；不出现姓名或身份信息。",
    "拿不准条件时宁可少输出，不要猜一个条件。教师写的是多个时机就输出多条。"
  ].join("\n");

  function buildRuleRequest(input, cfg) {
    return {
      url: endpointUrl(cfg),
      options: {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": "Bearer " + cfg.key
        },
        body: JSON.stringify({
          model: cfg.model || DEFAULT_MODEL,
          messages: [
            { role: "system", content: RULE_SYSTEM },
            { role: "user", content: "教师的话：" + String(input || "") }
          ],
          temperature: 0.2
        })
      }
    };
  }

  function parseTipRules(input, cfgOverride) {
    var cfg = cfgOverride || loadConfig();
    var T = root.ClassRulesTips;
    function local(reason) {
      var one = T && T.localParseRule ? T.localParseRule(input) : null;
      var items = one ? [one] : [];
      if (T && T.normalizeRules) items = T.normalizeRules(items, root.RHYTHM_DATA);
      return {
        items: items,
        meta: { isDemo: true, source: "本地解析（未调用实时 AI）", reason: reason }
      };
    }
    if (!String(input || "").trim()) return Promise.resolve(local("empty-input"));
    if (!cfg.enabled || !cfg.key || !cfg.endpoint) return Promise.resolve(local("not-configured"));
    if (typeof root.fetch !== "function") return Promise.resolve(local("no-fetch"));

    var req = buildRuleRequest(input, cfg);
    var timeout = cfg.timeout || DEFAULT_TIMEOUT;
    var controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    var timer = null;
    if (controller) timer = setTimeout(function () { controller.abort(); }, timeout);
    var opts = Object.assign({}, req.options);
    if (controller) opts.signal = controller.signal;

    return root.fetch(req.url, opts).then(function (resp) {
      if (!resp.ok) throw new Error("HTTP " + resp.status);
      return resp.json();
    }).then(function (json) {
      var content = json && json.choices && json.choices[0] &&
        json.choices[0].message && json.choices[0].message.content;
      var payload = parsePayload(content);
      if (!payload || !Array.isArray(payload.items)) throw new Error("返回内容不是合法 items 列表");
      /* 二次校验：字段、禁用词、条件合法性都在 tips.js 里，AI 返回的草稿一律过一遍 */
      var items = T && T.normalizeRules ? T.normalizeRules(payload.items, root.RHYTHM_DATA) : payload.items;
      if (!Array.isArray(items) || !items.length) throw new Error("没有一条合规的触发条件");
      return { items: items, meta: { isDemo: false, source: "实时 AI" } };
    }).catch(function (err) {
      var reason = /abort/i.test(String(err && err.message)) ? "timeout" : "error";
      var r = local(reason);
      r.meta.error = String(err && err.message || err);
      return r;
    }).then(function (result) {
      if (timer) clearTimeout(timer);
      return result;
    });
  }

  /* ---------- 按定稿约定批量生成「不同频率」的条件草稿 ----------
     岗位小任务有每天 / 每周几 / 每个课间 / 大扫除日等不同频率，
     提示语也不该只会按固定时段写。这里让 AI 从定稿约定里提炼出
     一组覆盖多种频率的触发条件；没配实时 AI 时本地给出多样示例。 */
  var RULESET_SYSTEM = [
    "你是小学班级规则共创助手。老师和学生已定好一份课间约定。",
    "请把约定转写成一组「什么时候出示什么」的提示规则，覆盖不同频率，不要都挤在同一时段。",
    "只输出 JSON，不要 markdown、不要解释：",
    '{"items":[{"description":"用中文复述触发时机","match":{"type":"各类型","subject":"科目（仅 before-subject）","days":[1-5]（weekday/weekday-slot，1=周一）,"slot":"时段名（weekday-slot 必填）","task":"大扫除（仅 task）"},"text":"不超过24字的提示语"}]}',
    "type 取：" + RULE_TYPE_TEXT + "。",
    "一组里尽量出现多种 type，体现课间、每天、每周、特定日子的不同频率。",
    "每条 text 必须来自约定内容，不发明新规定；不出现姓名；语气友善、可执行、不超过24字；用正面、尊重同学的表述，不针对个人做负面评价。",
    "拿不准就少输出，不要猜约定里没有的条件。"
  ].join("\n");

  function buildRuleSetRequest(rules, cfg) {
    var lines = (rules || []).map(function (r) { return String(r || "").trim(); }).filter(Boolean);
    return {
      url: endpointUrl(cfg),
      options: {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": "Bearer " + cfg.key
        },
        body: JSON.stringify({
          model: cfg.model || DEFAULT_MODEL,
          messages: [
            { role: "system", content: RULESET_SYSTEM },
            { role: "user", content: "班级约定：\n" + lines.join("\n") }
          ],
          temperature: 0.4
        })
      }
    };
  }

  /* 本地兜底：按不同频率各给一条，短句取自约定，不冒充实时 AI */
  function localRuleSet(rules) {
    var arr = (rules || []).map(function (r) { return String(r || "").trim(); }).filter(Boolean);
    var common = arr[0] || "按班级共同约定，有序活动，互相体谅";
    function short(i) {
      var s = arr.length ? arr[i % arr.length] : common;
      s = s.split(/[。！？；;\n]/)[0].trim() || common;
      return s.length > 24 ? s.slice(0, 23) + "…" : s;
    }
    var seeds = [
      { description: "每个课间", match: { type: "each-break" } },
      { description: "每天", match: { type: "daily" } },
      { description: "每周一", match: { type: "weekday", days: [1] } },
      { description: "每周二午间", match: { type: "weekday-slot", days: [2], slot: "午间" } },
      { description: "每次数学课前", match: { type: "before-subject", subject: "数学" } },
      { description: "大扫除日", match: { type: "task", task: "大扫除" } }
    ];
    return seeds.map(function (s, i) {
      return { description: s.description, match: s.match, text: short(i) };
    });
  }

  function generateRuleSet(rules, cfgOverride) {
    var cfg = cfgOverride || loadConfig();
    var T = root.ClassRulesTips;
    function local(reason) {
      var items = localRuleSet(rules);
      if (T && T.normalizeRules) items = T.normalizeRules(items, root.RHYTHM_DATA);
      return {
        items: items,
        meta: { isDemo: true, source: "本地整理（未调用实时 AI）", reason: reason }
      };
    }
    if (!(rules || []).length) return Promise.resolve(local("empty-rules"));
    if (!cfg.enabled || !cfg.key || !cfg.endpoint) return Promise.resolve(local("not-configured"));
    if (typeof root.fetch !== "function") return Promise.resolve(local("no-fetch"));

    var req = buildRuleSetRequest(rules, cfg);
    var timeout = cfg.timeout || DEFAULT_TIMEOUT;
    var controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    var timer = null;
    if (controller) timer = setTimeout(function () { controller.abort(); }, timeout);
    var opts = Object.assign({}, req.options);
    if (controller) opts.signal = controller.signal;

    return root.fetch(req.url, opts).then(function (resp) {
      if (!resp.ok) throw new Error("HTTP " + resp.status);
      return resp.json();
    }).then(function (json) {
      var content = json && json.choices && json.choices[0] &&
        json.choices[0].message && json.choices[0].message.content;
      var payload = parsePayload(content);
      if (!payload || !Array.isArray(payload.items)) throw new Error("返回内容不是合法 items 列表");
      var items = T && T.normalizeRules ? T.normalizeRules(payload.items, root.RHYTHM_DATA) : payload.items;
      if (!Array.isArray(items) || !items.length) throw new Error("没有一条合规的触发条件");
      return { items: items, meta: { isDemo: false, source: "实时 AI" } };
    }).catch(function (err) {
      var reason = /abort/i.test(String(err && err.message)) ? "timeout" : "error";
      var r = local(reason);
      r.meta.error = String(err && err.message || err);
      return r;
    }).then(function (result) {
      if (timer) clearTimeout(timer);
      return result;
    });
  }

  return {
    LS: LS,
    loadConfig: loadConfig,
    saveConfig: saveConfig,
    clearKey: clearKey,
    categorize: categorize,
    categorizeOne: categorizeOne,
    buildRequest: buildRequest,
    hasBanned: hasBanned,
    validatePayload: validatePayload,
    parsePayload: parsePayload,
    fallback: fallback,
    analyze: analyze,
    friendlyError: friendlyError,
    endpointUrl: endpointUrl,
    TIP_MAX: TIP_MAX,
    buildTipRequest: buildTipRequest,
    validateTipText: validateTipText,
    localTipDraft: localTipDraft,
    rewriteTip: rewriteTip,
    BATCH_TIP_MAX: BATCH_TIP_MAX,
    buildBatchTipRequest: buildBatchTipRequest,
    validateBatchTipText: validateBatchTipText,
    localBatchTips: localBatchTips,
    rewriteAllTips: rewriteAllTips,
    RULE_SYSTEM: RULE_SYSTEM,
    buildRuleRequest: buildRuleRequest,
    parseTipRules: parseTipRules,
    RULESET_SYSTEM: RULESET_SYSTEM,
    buildRuleSetRequest: buildRuleSetRequest,
    localRuleSet: localRuleSet,
    generateRuleSet: generateRuleSet
  };
});
