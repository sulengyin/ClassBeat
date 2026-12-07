# PRR-01 · 01 全功能审计清单

> 来源：从当前源码盘点，非依据 README/PLAN。证据均为 `file_path:line_number`。
> 审计方式：只读。

## 1. 页面与功能清单

### 1.1 大屏主页面（app/index.html、app/screen.js）

| 功能 | 源码位置 | 输入 | 输出 | 数据影响 | 已有测试 | 缺失测试 |
|---|---|---|---|---|---|---|
| 24 脚本装配 | `app/index.html:1588-1611` | 无 | DOM+运行时 | 无 | e2e/screen.spec.js | 加载顺序回归 |
| 角落菜单（演练/更新/配置/帮助/关动效/深色/全屏/倒计时/规则共创/退出） | `app/index.html:1403-1443` | 点击 | 导航/模式切换 | 跳转 prefs/rules | test_fullscreen.js、test_rules_fullscreen.js | 逐项菜单 E2E |
| 常用三键（最小化/手机/编辑） | `app/index.html:1447-1458` | 点击 | 面板/服务动作 | 无 | test_ipc_acl.js | 无服务降级 |
| 菜单悬停展开/点击钉住 | `app/screen.js:1226-1300` | 鼠标/键盘 | `.show/.open` | 无 | test_fullscreen.js | — |
| 最小化 | `app/screen.js:1308-1311` | 点击 | POST /api/screen/minimize | 无 | test_ipc_acl.js | 无服务降级 |
| 退出弹窗 | `app/screen.js:1313-1352` | 点击 | POST /api/screen/exit | exit-request.flag | test_ipc_acl.js | 失败提示 |
| 全屏切换 + 回读 | `app/screen.js:1354-1373`、`42-87` | 点击 | Tauri screen_set_fullscreen | 无 | test_fullscreen.js、test_fullscreen_runtime.js | 连点幂等 |
| 倒计时时段选择 | `app/screen.js:1125-1149,1375-1389` | 勾选 | cdPicks | `rhythm.prefs.v1` | test_rhythm.js | — |
| 关闭动效 | `app/screen.js:1391-1404` | 点击 | `body.dataset.reduce` | prefs | — | 专项 |
| 深色/浅色主题 | `app/screen.js:1406-1415` | 点击 | applyTheme | prefs | — | 专项 |
| 编辑面板入口 | `app/screen.js:1417-1421` | 点击 | Edit.open() | demo 暂停 | test_setup.js | — |
| 规则共创跳转 + 全屏态存 sessionStorage | `app/screen.js:1427-1439` | 点击 | 导航 class-rules | `classbeat.fullBeforeRules` | test_rules_fullscreen.js | 全屏恢复真机 |
| 首次引导翻书动画 | `app/screen.js:1452-1460,1563-1620,1672-1813` | 翻页/拖动 | 说明书翻页 | `cb-guide-v1` | e2e/screen.spec.js | 动画性能 |
| 消息"按住关闭" | `app/screen.js:940-962,1442` | 长按 | 关闭消息卡 | 无 | test_phone_rules.js | — |
| 值日滚动/sticky 轮播 | `app/screen.js:328-364,422-468` | 定时 | 滚动动画 | 无 | e2e/duty-scroll.spec.js | — |
| 晨昏色温 | `app/screen.js:174-213` | 当前分钟 | 色彩混合 | 无 | — | 专项 |
| 主渲染（每秒重绘） | `app/screen.js:722-868` | day+时间 | 大屏各区 | 无 | e2e/screen.spec.js | — |
| 9 个弹窗（提示/更新/退出/倒计时/引导/消息/二维码/演练/警告） | `app/index.html:1466-1586` | 各控件 | 面板 | 视面板 | 分散 | 弹窗互斥回归 |

### 1.2 节律引擎与数据层

| 模块 | 功能 | 源码位置 | 已有测试 | 缺失测试 |
|---|---|---|---|---|
| rhythm.js | 时段状态/倒计时/提示语/值日 | `app/rhythm.js:282-476,497-556,584-649` | test_rhythm.js | 时段两端边界、秒级 |
| rhythm.js | 条件规则匹配 | `app/rhythm.js:164-227` | test_tip_rules.js、test_tip_rewrite.js | — |
| engine/schedule.js | timeline/duties/warnings | `app/engine/schedule.js:456-596` | test_engine.js | 校历冲突 |
| engine/schedule.js | 周次/单双周/校历/值日组 | `app/engine/schedule.js:83-140,65,125` | test_engine.js | — |
| engine/schedule.js | 课节→科目→准备清单 | `app/engine/schedule.js:141-180,153` | — | 专项（归一误配） |
| runtime.js | 出厂配置+本机改动合并 | `app/runtime.js:48-71` | test_store.js | — |
| runtime.js | 单日缓存 | `app/runtime.js:80-112` | test_engine.js | — |
| templates.js | 三套作息模板 | `app/templates.js:18-82` | test_setup.js | — |
| subjects.js | 科目词典/同义归并 | `app/subjects.js:17-31,53-120` | test_engine.js | — |
| pinyin.js | 拼音检索（2598 行） | `app/pinyin.js` 全文 | test_store.js(rankStudents) | 逐行核验不足 |
| config.js | 班级信息统一来源 | `app/config.js:24-51` | test_rhythm.js | — |
| clock.js | 北京时间/校时/演示注入 | `app/clock.js:18-19,85-95` | test_clock.js | URL 注入、nosync、秒级 |
| version.js | 版本号唯一定义（v0.5.39） | `app/version.js:7-16` | e2e/update.spec.js | — |

### 1.3 配置/编辑/备份/更新/远程/手机面板

| 页面 | 功能 | 源码位置 | 已有测试 | 缺失测试 |
|---|---|---|---|---|
| setup.js | 五步配置向导 | `app/setup.js:38-44,1922-2180` | test_setup.js、e2e/setup.spec.js | 导入导出 |
| setup.js | 草稿保存、导入导出全量 | `app/setup.js:1690-1703,3400-3476` | test_setup.js | 坏文件恢复 |
| edit.js | 编辑面板 5 tab | `app/edit.js:83-100,147-150` | test_setup.js | — |
| edit.js | 备份列表/导出/导入 | `app/edit.js:2250-2311` | test_backup.js | — |
| backup.js | 自动备份与恢复 | `app/backup.js:15-16,60-65,191-204` | test_backup.js（桩） | 真实恢复往返 |
| update.js | 版本/更新轮询/面板 | `app/update.js:12-16,110-113,416` | e2e/update.spec.js | — |
| remote.js | 服务发现/SSE/校时/配置拉取 | `app/remote.js:30,234,131,176,294,308` | test_remote.js | 断线重连续号 |
| phoneui.js | 手机二维码面板 | `app/phoneui.js:47-63` | — | 专项 |
| demo.js | 演示模式 | `app/demo.js:12-14,177-183` | e2e/screen.spec.js | — |

### 1.4 规则共创实验室（app/class-rules/）

| 功能 | 源码位置 | 已有测试 | 缺失测试 |
|---|---|---|---|
| 六页向导 | `app/class-rules/index.html:43-228` | test_rules_ui.js、test_class_rules.js | — |
| 顶栏状态/历史/返回 | `app/class-rules/index.html:12-25` | test_rules_fullscreen.js | — |
| 草稿（最多 10 份历史） | `app/class-rules/app.js:44-46,54-96` | test_lab_save.js | — |
| 发布只读视图到服务端 | `app/class-rules/app.js:215-219` | test_phone_rules.js | — |
| 定稿写入大屏文案 | `app/class-rules/app.js:903-905` | test_lab_save.js | — |
| 返回大屏恢复全屏 | `app/class-rules/app.js:1027-1028` | test_rules_fullscreen.js | 真机 IPC 时序 |
| 六类时段规则解析（本地兜底） | `app/class-rules/tips.js:108-115,243-293` | test_tip_rules.js | — |
| 示范数据兜底 | `app/class-rules/data.js:8-118` | test_class_rules.js | — |
| BYOK AI（默认关闭，直连 DeepSeek） | `app/class-rules/ai.js:18-29,166-170,294-737` | test_ai_robust.js | 密钥泄漏面、竞态 |

### 1.5 手机端（server/phone.html）

| 功能 | 源码位置 | 已有测试 |
|---|---|---|
| 消息发送（普通/紧急，60 字上限） | `server/phone.html:208-232,482` | e2e/phone.spec.js、test_phone_rules.js |
| 显示时长 | `server/phone.html:217-228` | e2e/phone.spec.js |
| 教室设置编辑 | `server/phone.html:240-271,528,894` | e2e/live.spec.js |
| 班级约定只读视图 | `server/phone.html:273-283,838` | test_phone_rules.js |
| 撤回消息/历史（8 条） | `server/phone.html:947,958` | e2e/phone.spec.js |
| PWA（manifest/sw/icons） | `server/sw.js:30,43`；`routes.rs:614-677` | — |

## 2. HTTP 接口清单（desktop/server-rs/src/routes.rs）

服务默认端口 8765，探测 10 个端口（main.rs:30-31），用 `Router::fallback` 手写路径匹配。

| 方法 | 路径 | 作用 | 认证/来源校验 | 证据 |
|---|---|---|---|---|
| GET | `/`、`/index.html`、`/phone` | 手机页 | 无 | routes.rs:151-153 |
| GET | `/manifest.json`、`/phone-sw.js`、`/icons/*` | PWA 静态 | 无 | routes.rs:154-162,614-677 |
| GET | `/version`、`/api/version` | 版本 | 无 | routes.rs:163-169 |
| GET | `/api/ping` | 发现/校时/班级/LAN | 无 | routes.rs:170-204 |
| GET | `/api/time` | 北京时 | 无 | routes.rs:226-236 |
| GET | `/api/messages?n=` | 最近消息 | 无 | routes.rs:237-246 |
| GET | `/api/class-rules` | 规则只读视图 | 无 | routes.rs:250-267 |
| GET | `/api/config/live` | 权威配置（含名册） | **无** | routes.rs:268-278 |
| GET | `/api/config/backup[/day]` | 备份列表/读取 | loopback 403 | routes.rs:279-301 |
| GET | `/api/config/remote` | 远程配置待办 | loopback 403 | routes.rs:302-325 |
| GET | `/api/stream` | SSE 推送 | 无 | routes.rs:332-334,740-805 |
| GET | `/screen`、`/app/*` | 大屏/静态 | 路径穿越防护 | routes.rs:335-340,679-696 |
| POST | `/api/screen/minimize`、`/exit` | 窗口控制 | loopback 403 | routes.rs:356-371 |
| POST | `/api/retract` | 撤回消息 | **无** | routes.rs:373-379 |
| POST | `/api/class-rules` | 写规则视图 | loopback 403，≤512KB | routes.rs:382-412 |
| POST | `/api/config/live` | 写权威配置 | **无 loopback**，≤512KB | routes.rs:414-438 |
| POST | `/api/config/snapshot` | 写每日快照 | loopback 403 | routes.rs:440-461 |
| POST | `/api/config/remote`、`/patch` | 远程配置 | **无 loopback** | routes.rs:463-497 |
| POST | `/api/config/remote/ack` | 确认配置 | loopback 403 | routes.rs:499-524 |
| POST | `/api/update/*` | 重启/检查/应用/回滚 | loopback 403 | routes.rs:526-559 |
| POST | `/api/messages` | 发消息 | **无 loopback**，≤4KB | routes.rs:561-589 |

后台服务/定时任务：SSE 心跳 15s + 断线重连 2s（routes.rs:763-796）；大屏配置轮询 5s（store.js:994-1005）；Tauri 服务监督 5s ping、连续 3 次失败重启（server.rs:58-118,160-204）。

## 3. 存储与数据路径清单

详见 `04-DATA-RECOVERY.md`。摘要：

- localStorage 键：`rhythm.{overrides,history,phrases,prefs,picked,lock,texts,config,schema,snapshot}.v1`（store.js:7-18）、`rhythm.autobak.v1`/`rhythm.export.v1`（backup.js:15-16）、`rhythm.setup.draft.v1`（setup.js:29）、`classbeat.lab.draft.v1`/`...history.v1`（app.js:44-45）、`classrules.ai.key/endpoint/enabled/model`（ai.js:18-23，**含密钥**）。
- sessionStorage：`classbeat.fullBeforeRules`（screen.js:1432 写，app.js:1027 读并清除）。
- 服务端文件：`config.json`、`messages.json`、`net.json`、`server.log`、`backups/config/rhythm-YYYY-MM-DD.json`（保留 14 天）、`remote-pending.json`、`class-rules-view.json`（state.rs:59-64；backup.rs:11,23-25,121-123；routes.rs:251）。
- Tauri 数据目录：`%APPDATA%/ClassBeat`（可 CLASSBEAT_DATA_DIR 覆盖，config.rs:36-44）。

## 4. 网络请求清单

| 请求 | 目标 | 数据 | 认证 | 作用域 |
|---|---|---|---|---|
| `/api/*`（多数） | `HUB`=127.0.0.1:8765 或 LAN（remote.js:30） | 消息/配置/控制 | 部分 loopback | 本地/局域网 |
| EventSource `/api/stream` | HUB | SSE | 无 | 本地/局域网 |
| `POST /api/config/snapshot` | location.origin | 配置快照 | loopback | 本地 |
| `POST /api/class-rules` | origin | rulesDigest | loopback 写 | 本地 |
| 手机页 `/api/*` | location.origin | 消息/配置/规则 | 部分 loopback | 局域网 |
| AI 请求 | `https://api.deepseek.com`（可改，ai.js:27） | 匿名意见 + Bearer 密钥 | BYOK | **公网** |
| 更新源 | GitHub + ghfast.top + gh-proxy.com（tauri.conf.json:57-61） | 版本包 | 无 | **公网** |

## 5. 盘点缺口

1. Rust 端单测仅 live.rs 有 5 项，其余模块无 `#[cfg(test)]`。
2. pinyin.js（2598 行）、flower-valley 渲染细节未逐行核验。
3. setup.js（3562 行）、edit.js（2319 行）、store.js（1698 行）、phone.html（993 行）仅读关键片段，未穷举每个分支。
4. 运行时产物（messages.json/net.json/server.log）实际生产内容需现场确认。
5. 权限白名单（capabilities/default.json:6-8 仅回环）与手机 LAN 访问的实际边界需运行时确认。
