# 16 · 时段定义同源性审计（2026-12-07）

> 触发：用户质疑「规则共创实验室的时间段，是否和大屏的时间段建立联系」，担心
> 「课间出错只修课间」式单点补丁循环。本文为只读审计结论，不含整改。

## 一、结论

**当前不同源。** 系统里存在三套互不相通的时段体系，靠「中文字符串字面相同」人工对齐：

| 体系 | 真源 | 谁在用 |
|---|---|---|
| 大屏时段 | `app/data.js` 的 `timetable.blocks[]`（`type`/`name`） | 大屏渲染（`app/rhythm.js`） |
| 实验室时段 | 硬编码 `SLOT_META`（`class-rules/tips.js:64-75`） | 实验室下拉（`class-rules/app.js:640`） |
| AI 时段词 | 独立硬编码（prompt + `SLOT_WORD` + 种子） | AI 解析/生成规则 |

实验室页虽然加载了 `../data.js`（`class-rules/index.html:264`），但 `app.js` 全文没有引用
`RHYTHM_DATA`。主屏 `index.html` 又刻意不加载 class-rules 子模块，导致「复制常量 + 复制匹配
逻辑」成为唯一可行写法——这正是单点补丁的结构性来源。

`deriveSlots()`（`tips.js:12-26`）已经写好「从作息表派生时段」的同源机制并导出，但唯一调用者
是测试 `tools/test_tip_rewrite.js:30`，**接了线没插电**。

## 二、重复 / 硬编码清单

| 项 | 定义处 | 重复份数 / 问题 |
|---|---|---|
| 别名表 | `rhythm.js:167` `SLOT_ALIAS`；`tips.js:117` `SLOT_ALIASES` | 2 份逐字相同，改一份不生效 |
| 匹配逻辑 | `rhythm.js:164-203`（生效）；`tips.js:211-241`（影子，生产无调用） | 2 份，改错地方白改 |
| `each-break` | `rhythm.js:181-183`；`tips.js:219-221` | 2 份 `type==='break'` 硬编码 |
| 时段枚举 | `tips.js:64-75` `SLOT_META`；`tips.js:245` `SLOT_WORD`；`ai.js:582` prompt | 3 份，内容还不一致 |
| 规则类型 | `tips.js:108-115` `RULE_TYPES`；`ai.js:579,664` prompt | 3 份 |
| 禁用词 | `ai.js:32`；`tips.js:119` | 2 份，判定强度还不同 |
| 显示标签 | `screen.js:275-279` `BAND`；`screen.js:1140-1149` `CD_KINDS`；`edit.js:926-935` `TT_TYPES` | `action` 一处叫「大扫除」一处叫「活动」 |

## 三、八个断点（改大屏时段，实验室不会跟着变）

| # | 断点 | 证据 | 风险 |
|---|---|---|---|
| A | 老师把时段改名，只迁移 `texts.tips`，不迁移 `tipRules[].match.slot` | `edit.js:1175-1182` | 高 |
| B | 自定义时段（如「午间阅读」）不在下拉、不在 AI 词表；命中靠中文前缀巧合 | `app.js:640`、`ai.js:582`、`rhythm.js:176` | 高 |
| C | `SLOT_ALIAS` / `SLOT_ALIASES` 只改一份 → 写侧存的值读侧不认 | `rhythm.js:167`、`tips.js:117` | 高 |
| D | `each-break` 用 `type==='break'` + `ritual&&/课间/` 硬编码，type 一改就失效 | `rhythm.js:181-183` | 高 |
| E | 午间块名被 `noon.title` 覆盖（默认「午间休息」靠前缀命中，改名即失效） | `engine/schedule.js:211-231` | 中 |
| F | AI 返回任意 slot 字符串，`normalizeRule` 不校验，静默写盘 | `tips.js:153-193` | 中高 |
| G | `BAND`/`CD_KINDS`/`TT_TYPES` 标签漂移 | `screen.js:277,1144`、`edit.js:930` | 中低 |
| H | 两页面不共享模块（架构根因），`deriveSlots` 死代码 | `index.html:1588-1611`、`tips.js:12-26` | 高 |

## 四、本次 v0.5.41 修复的性质

- `rhythm.js:467-486`：定稿条款不再无条件兜底 → 解决「设了课间却一直显示」。
- `class-rules/app.js:553-565,967-973`：已定稿时保存写回 `rulesDigest` → 解决「改内容不同步」。

**结论：这两处仍是单点补丁，没有触及上述八断点。** 它们修的是本次两个具体症状，
没有建立时段同源机制。

## 五、同源改造方案（待用户批准，本文不实施）

抽公共时段模块 `app/slots.js`，两个页面都加载，职责：

```text
Slots.fromTimetable(RHYTHM_DATA.timetable)  // 取代 SLOT_META 静态枚举
Slots.canon(name)                            // 统一两份别名表
Slots.slotHit(ctx, want)                     // 统一两份匹配逻辑
Slots.eachBreak(ctx)                         // 统一 each-break 判定
Slots.options()                              // 实验室下拉选项
Slots.RULE_TYPES / Slots.BANNED              // 供 tips.js / ai.js 共用
```

落地顺序：

1. 实验室下拉改读 `Slots.options()`（数据来自 `deriveSlots(RHYTHM_DATA.timetable)`）——
   这是用户最直观的「是否和大屏一致」。
2. `rhythm.js` 与 `tips.js` 删除本地别名/匹配，改调 `Slots.*`（去掉影子实现）。
3. AI prompt 与 `SLOT_WORD` 由 `Slots.*` 拼出（消灭第四套硬编码）。
4. `edit.js` 改名分支同时迁移 `tipRules[].match.slot` 与 `noon.title` 变化。
5. `normalizeRule` 增加 slot 合法性校验（无效不写盘）。
6. 扩充测试：下拉选项 ⊆ 大屏实际时段、两份 canon 结果一致、改名后 tipRules.slot 被迁移。

存储结构不变（`tipRules[].match.slot` 仍是中文字符串），旧数据兼容。

## 六、改造实施（2026-12-07，用户批准后完成）

**已实施完整同源改造**， Eight 断点处理如下：

| 断点 | 处理 |
|---|---|
| A 改名不迁移 | `edit.js:1171-1202` 改名分支同时迁移 `tipRules[].match.slot`，用公共 `canon` 比对别名 |
| B 自定义时段 | 下拉改读 `Slots.options(RHYTHM_DATA)`，作息里新增时段立刻出现；`normalizeRule` 收 rhythmData 校验合法 |
| C 双别名表 | 合并为 `slots.js` 的 `ALIASES`，`rhythm.js`/`tips.js` 均转调 `Slots.canon` |
| D each-break 双份 | 合并为 `slots.js` 的 `eachBreak`/`matchRule`，两份影子实现删除 |
| E 午间标题覆盖 | `slots.js` 的 `slotHit` 对 `noon` 类型始终认规范名「午间」，改标题不失效 |
| F AI 第四套词表 | prompt 的 type/时段名由 `Slots.RULE_TYPES`/`SLOT_NAME_TEXT` 拼出；禁用词共用 `Slots.BANNED` |
| G 标签漂移 | 属显示层文案，不影响匹配，本轮未改（风险中低，留后续） |
| H 架构根因 | 新增 `app/slots.js`，两个页面都加载；`single.rs` 内联列表同步加入 `slots.js` |

改动文件：`app/slots.js`（新）、`app/rhythm.js`、`app/class-rules/tips.js`、`app/class-rules/ai.js`、
`app/class-rules/app.js`、`app/edit.js`、两个 index.html、`desktop/tools-rs/src/single.rs`，
及 7 个测试的加载列表。

**回归**：新增 `tools/test_slots_source.js`（30 项），全量 25 Node + 3 Python 全 PASS。
