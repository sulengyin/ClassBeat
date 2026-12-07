# PRR-01 · 07 AI 规则共创实验室专项审计

> 本轮只读审计。基于实际源码，检查与原有节律系统的集成边界。

## 1. 功能存在性核对

| 功能 | 存在? | 实现 | 判定 |
|---|---|---|---|
| AI 实时调用 | 是 | ai.js:265-342 analyze；143-173 buildRequest；27-29 默认 DeepSeek；app.js:413-424 | 无问题 |
| 超时与自动重试 | **部分** | ai.js:24-25,284-291 45s；332-341 仅 analyze 自动重试 1 次。其余 4 入口（rewriteTip:403-441、rewriteAllTips:520-569、parseTipRules:608-653、generateRuleSet:714-757）只有超时兜底无重试 | 部分存在 |
| 预生成结果兜底 | 是 | data.js:8-118 DEMO；ai.js:91-102 fallback；app.js:989-995 启动填充；app.js:376 chip 标注 | 无问题（真实性见 4） |
| 草稿自动保存与进度恢复 | 是 | app.js:44-49 独立键；105-141 深拷贝；144-147 1.2s 防抖；160-165 恢复；974-976 pagehide/beforeunload 同步；1008-1009 提示 | 无问题 |
| 定稿确认 | 是 | app.js:890-909，须勾选 confirm-check | 无问题 |
| 定稿自动上屏 | 是 | app.js:903-905 写 rulesDigest；store.js:740-750 patchTexts；rhythm.js:467-473 注入；screen.js:312-315,328-350 轮播 | 无问题 |
| 条件规则 | 是 | tips.js:96-241 六类 match；rhythm.js:164-227 独立镜像 + tipRuleTexts 注入（457-465）；app.js:780-799 逐条确认写入 | 无问题（镜像漂移风险） |
| 全屏状态恢复 | 是 | screen.js:1427-1439 写 flag；app.js:1023-1056 restoreFullFromRules()，flag=1 无条件设全屏 + 回读重试 3 次 | 需真机 IPC 时序 |

## 2. AI 异常场景覆盖（P6-01）

| 场景 | 代码处理 | 如实标注兜底? | 判定 |
|---|---|---|---|
| 无 API 密钥 | ai.js:273-275 直接 fallback | 是：isDemo:true、source:"示范数据" | 无问题 |
| 错误密钥 401 | ai.js:64 "密钥无效或已过期"；degrade 319-330 | 是，meta.error 保留原文 | 无问题（真机） |
| 余额不足 402 | ai.js:65 "账户余额不足" | 是 | 无问题（真机） |
| 网络断开 | fetch reject → degrade 319-330；ai.js:72 | 是 | 无问题 |
| DNS 异常 | 同 ai.js:72 enotfound 正则 | 是 | 疑似：浏览器常只报 Failed to fetch，文案笼统 |
| 服务不可达 | 同 ai.js:72 econn 正则 | 是 | 无问题 |
| HTTP 错误 | ai.js:294-296 throw "HTTP "+status；friendlyError 62-80 仅 401/402/403/429 | 是（原文入 meta.error） | 疑似：5xx 只显示裸 HTTP 500 |
| 超时 | ai.js:291 abort → 332-341；onRetry UI（app.js:414-420）；文案 ai.js:70 | 是：reason:"timeout-retry" | 部分（仅 analyze） |
| 响应格式错误 | ai.js:256-262 parsePayload 返回 null → throw | 是 | 无问题 |
| 缺字段 | ai.js:213-230 analysis 补 []、字符串转对象；231-250 plans 严格校验 | 是 | 无问题（behaviors≥2 要求只校验 ≥1，略宽） |
| 空响应 | ai.js:260-261 无 { → null → 兜底 | 是 | 无问题 |
| 内容不符合规则 | ai.js:32 10 禁用词；181-201 否定语境豁免；tips.js:119-124 规则禁用词 | 是 | 疑似：禁用词表仅 10；tips.js:120-123 无否定豁免，"不应该罚站"被拒 |
| 连续请求/重复点击 | runAnalysis 有 state.analyzing 守卫（app.js:380,386）+ 禁用按钮；**parseRules:747-767、generateAllTips:803-820 无守卫、按钮不禁用** | — | **已确认缺陷**：条件解析/批量生成可并发重复请求 |
| 生成中退出 | app.js:974-976 存草稿；153 applyDraft 将 analyzing 置 false | — | 部分：草稿不丢，但在途请求未取消，卸载后 .then 仍操作 DOM |
| 旧请求晚于新请求（竞态） | ai.js 各入口未暴露 AbortController，无请求序号；app.js:753-766、807-819 直接覆盖 state.ruleDrafts | — | **已确认缺陷**：首次解析后返回会覆盖后一次结果 |

**兜底与真实 AI 区分**：ai.js:98,308,324 与 app.js:359-376 通过 meta.isDemo/source 区分，状态行显示"实时 AI"或"示范数据·原因"+friendlyError。rewriteTip 等 4 入口兜底标 source:"本地整理（未调用实时 AI）"（ai.js:408,528,617,722），未冒充实时 AI。

## 3. 正式规则安全（P6-02）

| # | 要求 | 判定 | 证据 |
|---|---|---|---|
| ① | 未经确认不自动上屏 | 无问题 | app.js:893-898 须勾选；903-905 唯一写入点；条件规则须点"确定修改"才写 tipRules（780-799） |
| ② | 草稿与正式规则区分 | 无问题 | 草稿 classbeat.lab.draft.v1/history.v1；正式 store.js:14 rhythm.texts.v1 内 rulesDigest/tipRules，键空间隔离 |
| ③ | 修改已审核内容后状态更新 | **已确认缺陷** | app.js:508-518 条款编辑只 syncDraft；543-549 不重置 state.confirmed；561-572 仍显示"已确认"且按钮禁用。须手动取消勾选才能重新确认 |
| ④ | 删除规则无残留 | 无问题（条件）/疑似（定稿） | 删除 app.js:608-616 patchTexts({tipRules:next})；rhythm.js:208-227 实时读 texts；定稿条款无单独删除入口只能覆盖 |
| ⑤ | 撤销能恢复 | **已确认缺陷** | store.js:126-139 undo 仅作用 overrides；patchTexts 不写撤销栈；规则页无 undo 入口；app.js:166-202 历史恢复只恢复草稿 |
| ⑥ | 多条规则优先级 | 部分 | 类型间"条件>定稿digest>时段默认>note"正确（tips.js:107；rhythm.js:457-473；screen.js:306-321）；同类型多条按数组顺序轮播无显式排序/去重（rhythm.js:218-225；screen.js:328-350） |
| ⑦ | 规则不改权威业务数据 | 无问题 | 唯一写入 app.js:612,793,904 的 patchTexts 只写 KEY.texts，不碰 timetable/schedule/config |
| ⑧ | AI 失败不影响核心 | 无问题 | rhythm.js:164-166 独立实现 matchTipRule 不加载规则页模块；rhythm/store 不引用 ClassRulesAI |
| ⑨ | 不用 AI 可完整用基础功能 | 无问题 | ai.js:48 默认关闭；273-275 无密钥兜底；本地解析 tips.js:245-293 提供非 AI 路径 |

## 4. AI 真实性风险

1. **兜底伪装（疑似）**：来源标注总体真实（ai.js:98/308/324、app.js:359-376），但 data.js:24-25 DEMO_ANALYSIS 把固定演示文本标为 type:"quote"，app.js:332,345 渲染显示"学生原话"标签。兜底启动时老师刚录入自己意见却看到固定"学生原话：…"，条目级标签有误导性。fallback 的 categories 用当前意见实时计算（ai.js:97,270,321）与固定 analysis/plans 混合，进一步模糊边界。
2. **密钥**：仅 localStorage classrules.ai.key（ai.js:19,44-57），独立于 rhythm.*；仅进 Authorization Bearer（ai.js:168,372,484,594,678）；exportAll 不含（store.js:1329-1350）；无硬编码 sk- 密钥。风险：localStorage 明文（同机程序/浏览器同步可读）、无备份、清除无二次确认（app.js:937-941）。
3. **数据外传**：请求只发匿名内容（ai.js:143-155,355-383,587-606,670-690），无姓名/名册/学号/班级/学校字段，test_ai_robust.js:239 验证。**但无自动 PII 脱敏**：教师/学生若在意见里写名字会原文发出（ai.js:145），依赖自觉。

## 5. 测试缺口

现有：test_ai_robust.js、test_class_rules.js、test_lab_save.js、test_rules_ui.js、test_tip_rewrite.js、test_tip_rules.js、test_rules_fullscreen.js、test_phone_rules.js。
未覆盖：并发/竞态（全是串行 mock）、生成中退出、③审核状态回退（test_lab_save.js:94 反而固化"保存 confirmed=true"）、⑤正式规则撤销、⑥同类型多条优先级、异常细分（DNS/5xx/空响应/缺字段无独立断言）、兜底真实性（无断言"DEMO quote 不得标学生原话"）、真机 E2E。

## 6. 本环境可确认 vs 需真机确认

- 可确认：8 项功能存在性、兜底标注机制、密钥路径、定稿唯一写入点、③⑤缺陷、连续点击无守卫、竞态覆盖、同类型无排序。
- 需真机：HTTP 错误码映射（401/402/403/429）、网络异常错误串命中 ai.js:72 正则、全屏恢复 IPC 时序、便利贴删除无残留刷新、本地解析对真实口语覆盖度、45s+45s 冷连接重试成功率。

**判定汇总**：已确认缺陷 4 项（③审核状态不回退、⑤正式规则无撤销、连续点击无守卫、竞态覆盖）；疑似 5 项；需真机 3 项；主链路（密钥隐私、权威数据隔离、AI 失败降级、无 AI 基础功能）无问题。
