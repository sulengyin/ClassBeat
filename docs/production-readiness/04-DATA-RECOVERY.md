# PRR-01 · 04 数据持久化与灾难恢复审计

> 本轮只读审计，未执行任何会改变数据的备份/恢复/导入命令。
> 总体判定：**不通过，存在上线阻断项**。核心问题不是"没有备份代码"，而是备份范围小于持久化资产、恢复链路无真实往返验证、还原卡未确认。

## 1. 数据资产清单

| 数据资产 | 存储位置/格式 | 读写入口 | 备份 | 迁移 | 敏感信息 | 证据 |
|---|---|---|---|---|---|---|
| 班级配置核心 | localStorage `rhythm.config.v1` + 权威 `config.json` | store.js:779-831,956-1006；live.rs:29-58 | 每日快照 | 导出/导入 JSON | 班级/学校/教师姓名 | store.js:7-18；live.rs:11-14 |
| 学生名册/人群组 | `rhythm.config.v1.students/peopleGroups` | setup.js commitRoster；store.js:1332-1339 | 随整份 | 是 | **真实学生姓名（最高敏感）** | runtime.js:42-70；store.js:967 |
| 岗位与轮岗 | `rhythm.config.v1.roles` | store.js:793-808,1032-1061 | 随整份 | 是 | 教师/学生姓名 | store.js:1372-1423 |
| 临时调整+撤销栈 | `rhythm.overrides.v1`/`history.v1` | store.js:98-139 | 导出有 overrides，**history 不导出** | 部分 | 教师名/换人 | store.js:8-9 |
| 提醒文案/便利贴（rulesDigest/tipRules） | `rhythm.texts.v1` | store.js:704-766；app.js:900-904 | 随整份 | 是 | 规则条款文本 | store.js:1344 |
| 常用话术 | `rhythm.phrases.v1` | store.js:577-624 | 随整份 | 是 | 教师常用语 | store.js:10 |
| 本机偏好/点名/验证码锁 | `rhythm.prefs/picked/lock.v1` | store.js:562-577,685-702 | prefs 随导出，**picked/lock 不备份** | 部分 | 低 | store.js:11-13 |
| 向导草稿/快照 | `rhythm.setup.draft/snapshot.v1` | setup.js:1684-1704,3189-3207 | **不进 exportAll** | 否 | 录入中的名单 | setup.js:29 |
| 规则实验室草稿/历史 | `classbeat.lab.draft.v1`/`history.v1` | app.js:41-147 | **不进 exportAll** | 否 | **学生原话** | app.js:44-45 |
| AI 连接配置（含密钥） | `classrules.ai.key/endpoint/enabled/model` | ai.js:18-58 | **不进 exportAll** | 否 | **API 密钥** | ai.js:18-23 |
| 规则定稿视图 | `%APPDATA%/ClassBeat/class-rules-view.json` | routes.rs:250-266,382-412 | 无 | 低（可由 texts 重发） | 条款文本 | app.js:204-221 |
| 权威配置 | `%APPDATA%/ClassBeat/config.json` | live.rs:29-105 | 快照间接覆盖 | 是 | 全量班级数据 | state.rs:40-64 |
| 每日配置快照 | `backups/config/rhythm-YYYY-MM-DD.json`（保留 14 天） | backup.rs:23-67；routes.rs:440-461 | 自身 | 是 | 全量班级数据 | backup.rs:11 |
| file:// 单格副本 | `rhythm.autobak.v1`（≤400KB） | backup.js:74-83,189-196 | 单格 | 有限 | 全量配置 | backup.js:15 |
| 手机待应用配置 | `backups/config/remote-pending.json` | backup.rs:121-175 | 无 | 是 | 可能含全量 | routes.rs:463-524 |
| 消息/撤回 | `server/messages.json` | messages.rs:17-65 | 仅 tools/backup.py | 低 | 老师输入文本 | state.rs:59 |
| 日志诊断 | server.log / app.log / net.json | state.rs:219-230；logging.rs:12-61 | 无 | 否 | 路径/URL，**未见学生姓名** | state.rs:12-83 |

## 2. 异常数据防护能力

| 场景 | 代码兜底 | 测试覆盖 | 判定 |
|---|---|---|---|
| localStorage 不可写/配额满/"写成功但没存住" | ls() 探测 + write 回读失败留内存 | test_store.js 无 localStorage stub；test_lab_save.js:134-141 仅规则草稿 | **有兜底，无测试** |
| JSON 坏数据留存 | catch 写 `.broken.{ts}` 后回退默认（store.js:46-53） | 无 `.broken.` 用例 | **有兜底，无测试** |
| 字段缺失/类型错误 | cleanBlock/cleanConfig（store.js:793-808,1489-1510） | test_store.js:198-211 | 有兜底，有测试 |
| 旧版本数据 | SCHEMA_VERSION=2，MIGRATIONS 0→1→2（store.js:1520-1550） | test_store.js:371-448 | 有兜底，有测试 |
| 新版本数据 | schemaVersion>2 直接拒绝（store.js:1566-1568） | test_store.js:442-445 | 有兜底，有测试 |
| config.json 损坏 | parse 失败→rev=0/config=null，客户端推本地（live.rs:29-43） | live.rs:107-147 5 个 Rust 单测 | 有兜底有单测，**缺端到端** |
| messages.json 损坏 | 改名 .bad 从空开始（messages.rs:17-47） | 无 #[cfg(test)] | 有兜底，无测试 |
| 备份额度超限 | 超 400KB 放弃本地格（backup.js:21,74-83） | test_backup.js:58-62 桩永远成功 | 有降级，无测试 |
| 多窗口/多设备重复保存 | baseRev 乐观锁 + mergeBlocks（store.js:869-895；live.rs:96-105） | test_live.js:137-149 | 有兜底有单测，**缺真机双窗口 E2E** |
| 向导写入中途失败 | 写前快照 + verifyWrite + rollback（setup.js:3189-3207） | test_setup.js:197-207 | 有兜底，有测试 |

## 3. 备份恢复能力："备份存在" ≠ "能恢复"

**判定：不能等同。**

1. **备份范围小于资产**：`exportAll` 只导出 texts/overrides/config/phrases/prefs（store.js:1340-1349），history/picked/lock/schema/snapshot 不导出；规则草稿/历史、AI 密钥、向导草稿完全不在导出内。每日快照来自 exportAll（backup.js:42-49），所以快照再全也补不回这些。
2. **备份可能不产生**：`usable()` 要求 config.meta.klass/school 非空，否则快照跳过（backup.js:36-49,85-90）。
3. **自动恢复只看最新一天、只看班名**：`bootRestore` 取 items[0].day，班名不同就恢复刷新（backup.js:138-161）；一天内切换班级/端口可能盖错快照，班名相同但内容更旧则不恢复。
4. **恢复端点不校验不演练**：`load_snapshot` 只做 JSON 解析（backup.rs:111-117），`importAll` 只校验标记与骨架（store.js:1555-1629）。仓库无"写快照→清空→读快照→importAll→大屏渲染"的往返测试；test_backup.js 是桩；backup.rs 无单测；无恢复演练记录。
5. **可恢复窗口受限于 14 天**：同一天变化覆盖同一文件，保留 14 天（backup.rs:11,45-67）；file:// 只有一格。
6. **格式兼容：正向兼容，逆向不兼容**。现存快照 `backups/config/rhythm-2026-11-17.json` 为 v1/schemaVersion=1，可经 MIGRATIONS 1→2 导入；快照无 savedAt（backup.js:47 删除用于签名比对），时间来自 mtime，溯源弱；新版本 schemaVersion>2 被旧版拒绝（store.js:1566-1568），升级前不留旧版可读副本会单向阻断。
7. **tools/backup.py 与当前布局脱节**：只收集 data/、assets/source、PLAN.md（tools/backup.py:31-36），本环境根目录无 data//PLAN.md（仅 docs/PLAN.md），执行会得到近空归档；且不覆盖 WebView2 localStorage 与 %APPDATA%。

## 4. 真实恢复能力验证（P3-03）

**本环境未执行**（会改变数据，违反本轮只读边界）。状态：**BLOCKED / 需现场**。现场方案见 `12-CLASSROOM-ACCEPTANCE.md`：
1. 创建测试班级配置 → 2. 导出备份 → 3. 隔离环境删除 config.json 与 localStorage → 4. 从快照恢复 → 5. 逐键比对 → 6. 验证大屏显示与条件规则生效。

## 5. 学校还原卡环境（P3-04）

**判定：代码层无还原卡感知，全部现场待验证。未闭环即为上线阻断。**

| 待验证项 | 证据 |
|---|---|
| 一体机是否装还原卡/冰点，重启是否清空 C 盘 | `ROADMAP.md:388` 标"待确认"；现场操作卡 :25,127-128 |
| `%APPDATA%/ClassBeat` 与 WebView2 目录是否在保护范围 | config.rs:3-5,33-49；docs/接手与继续开发.md:206-213 |
| 还原卡开启时每日快照能否跨重启保留 14 天 | backup.rs:11,45-67 |
| 端口漂移后自动恢复是否仍工作 | main.rs:112-155,214-217 |
| 更新安装后数据目录是否被 NSIS 触碰 | update.rs:3-7,414-438 |
| 局域网地址变化后手机/钉钉链接失效提示 | backup.rs:276-302 |

**不得擅自关闭学校还原保护或修改系统安全策略。**

## 6. 隐私风险（与 06 报告交叉确认）

- 真实学生姓名进公开仓库：`.gitignore:1-13,25-38` 排除 data/assets/backups；`tools/make_sample.py` 化名；本环境未发现真实名册入库（但 data/ 不在本环境，无法 --check 复核）。
- **名册经 /api/config/live 暴露：已确认高危**（routes.rs:268-278 + store.js:1329-1349），详见 06 报告。
- 学生信息写日志：未发现（state.rs:219-230 只记 URL/端口/条数）。
- AI 密钥进前端/安装包/导出：未发现硬编码或导出（ai.js:18-23；store.js:1340-1349）；风险点是 localStorage 明文 + 无备份。

## 7. 本环境可确认 vs 需真机确认

- 可确认：所有持久化键/字段/写入时机、服务端文件路径、兜底代码存在性、测试覆盖事实、快照格式 v1、隐私防护设计、/api/config/live 无 loopback。
- 需真机：还原卡、配额满时内存兜底在真实 WebView2 的生效、完整恢复演练、bootRestore 在端口漂移/换浏览器/多班切换的表现、/api/config/live 在学校局域网的可达性、tools/backup.py 现场产物、make_sample.py --check 对真名册的结果。
