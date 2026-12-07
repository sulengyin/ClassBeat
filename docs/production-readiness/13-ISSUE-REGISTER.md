# PRR-01 · 13 缺陷与风险登记表

> 状态：PASS（已验证满足）/ FAIL（已执行未满足，即已确认缺陷）/ 疑似 / NOT_RUN / BLOCKED / N/A / RISK_ACCEPTED
> 分级：Blocker(P0) / P1 / P2

## A. P0 阻断项（阻止批量部署）

| ID | 问题 | 分级 | 状态 | 证据 | 影响 |
|---|---|---|---|---|---|
| SEC-01 | 服务监听 0.0.0.0 且无认证/授权/班级隔离 | P0 | 已修复（代码层） | 访问令牌随二维码分发，无令牌一律 403；见 `15-REMEDIATION-ROUND2.md` | 局域网未授权访问被挡；令牌非身份认证 |
| SEC-02 | CORS 全开 + 无 CSRF | P0 | 已修复（代码层） | resp.rs 不再发 CORS 头；写接口要求 X-ClassBeat-Token | 第三方网页预检失败 |
| SEC-03 | 5 个写接口无 loopback/鉴权 | P0 | 已修复（代码层） | routes.rs 所有 POST 统一令牌校验；敏感 GET 同校验 | 未授权推消息/覆盖配置已挡住 |
| SEC-04 | config/live 返回完整配置（含学生真名） | P0 | 已修复（代码层） | config/live 本机+令牌；手机走白名单接口 | 名册不再经局域网暴露 |
| DATA-01 | 备份范围小 + 无恢复演练 | P0 | 已修复（代码层） | store.js 导出扩展 4 项；test_restore.js 18 项 PASS | 往返恢复可验证；真机演练仍需现场 |
| DATA-02 | 还原卡/冰点未确认 | P0 | BLOCKED（现场） | ROADMAP.md:388 | 必须在试点一体机确认数据目录不在保护范围 |
| BIZ-01 | 校时失败静默、时钟异常无提示 | P0 | 已修复（代码层） | clock.js status + screen.js 红条；状态机测试 PASS | 错误时间不再静默显示 |
| DESK-01 | stopping 不复位 + 并发 boot 孤儿 | P0 | 已修复（代码层） | server.rs 原子启动锁 + stopping 复位 + 健康标记 | 重启后仍受监护 |
| REL-01 | 任意 v* tag 覆盖生产 latest.json | P0 | 已修复（待 Actions 实证） | release.yml 分支守卫；比赛版走 c-v* | 实验版无法覆盖生产更新 |
| REL-02 | 无更新后健康检查/回滚 | P0 | 降级措施已就位 | update-health.json + tools/rollback.ps1 + ROLLBACK.md | 手动回滚路径明确；非应用内自动回滚 |

## B. P1 显著影响使用

| ID | 问题 | 状态 | 证据 |
|---|---|---|---|
| BIZ-02 | 学期开始前 weekNo=0/even 错显老师 | FAIL | schedule.js:64-69,481-483；golden base.json:2026-08-27 |
| BIZ-03 | 无 termEnd/自动切学期，单双周沿用旧起点 | FAIL（缺口） | schedule.js:481；setup.js:3310 |
| BIZ-04 | 跨零点通知 until="24:xx" 显示到午夜 | FAIL | edit.js:471-485；rhythm.js:57-59 |
| BIZ-05 | 当天午间选"大扫除"不触发任务规则与前置动作 | FAIL | edit.js:419-430；store.js:172-180；rhythm.js:212-216 |
| BIZ-06 | 岗位覆盖只改 at 不改 end，窗口缩短 | FAIL | store.js:190-199 |
| BIZ-07 | 覆盖无法为 unset 岗位新增值日 | FAIL | schedule.js:403-411；store.js:182-200 |
| BIZ-08 | 课表缺失警告不上屏，只显示占位 | FAIL | schedule.js:514-517,545-566；screen.js:722-762 |
| BIZ-09 | 科目归一"阅读→语文"可能带错准备书 | FAIL（场景） | schedule.js:153-177；subjects.js:17-31,50-73 |
| BIZ-10 | A/B 手动点组钉死岗位，放假后不恢复轮换 | FAIL（需真机现场语义） | edit.js:1263-1274,1995-2002；schedule.js:304-306；data.js:2 |
| BIZ-11 | SchoolNotice 优先级链未实现 | FAIL（未实现） | PLAN.md:2352；全项目 grep 无 |
| AI-01 | 规则③修改已确认条款后 confirmed 不重置 | FAIL | app.js:508-518,543-549,561-572 |
| AI-02 | 规则⑤正式规则无撤销 | FAIL | store.js:126-139,740-750；app.js:166-202 |
| AI-03 | 条件解析/批量生成连续点击无守卫（重复请求） | FAIL | app.js:747-767,803-820 |
| AI-04 | 旧请求晚返回竞态覆盖新结果 | FAIL | app.js:753-766,807-819；ai.js 无请求序号 |
| DESK-02 | 消息来时无"不抢前台"保护，always_on_top 遮挡教学软件 | FAIL | screen.js:1010-1062,1060；window.rs:41,106；无 document.hasFocus |
| DESK-03 | 教学软件共存现场未验证（希沃/PPT/桌面管理） | BLOCKED | 5 报告现场 12 条 |
| DESK-04 | 休眠唤醒可能误重启服务 | 疑似/需真机 | server.rs:160-204 |
| DESK-05 | Escape 关弹窗不判断输入法合成，误关风险 | FAIL | screen.js:1297-1299,1443-1450 |
| REL-03 | Authenticode 签名要求未落地 release.yml | FAIL | 05:10,231 vs release.yml 无 signtool |
| REL-04 | MSI 构建但未挂 Release | FAIL | tauri.conf.json:21-24；release.yml:211-218 |
| REL-05 | 更新源文档与配置不符（文档说一条，配置三条） | FAIL（文档） | 05:191-194 vs tauri.conf.json:57-61 |
| PERF-01 | 花谷关动效仍满帧渲染，无 dispose，无 GPU 兜底真机 | FAIL/需真机 | classbeat-flower-valley.js:665-693；mount.js:11-17,39-43 |
| MULTI-01 | 无班级身份/隔离，多班级并机数据串扰 | FAIL | 03 报告；routes.rs:170-204 |

## C. P2 一般问题（部分）

| ID | 问题 | 状态 | 证据 |
|---|---|---|---|
| DOC-01 | README 版本写 v0.5.2，实际 v0.5.39 | FAIL（文档） | README.md:309-312；app/version.js:7 |
| DOC-02 | 作息块数矛盾（README 23+7 vs PLAN 21+6） | FAIL（文档） | README.md:5,46；PLAN.md:10-37 |
| DOC-03 | 跨代导入入口位置矛盾（README 第一步 vs 文档末页） | FAIL（文档） | README.md:35-38；跨代升级:52-61 |
| DOC-04 | ROADMAP 仍写 Python embeddable 为现行方案 | FAIL（文档） | ROADMAP.md:80-90,206-210 |
| DOC-05 | 现场操作卡依赖已退役 launcher/.bat，7 教学日记录表空白 | FAIL（文档） | 现场操作卡-0.2.2 全文；-20261119:130-146 |
| DOC-06 | UI自检写"七页手账"/卷角翻页，实际 6 页箭头翻页 | FAIL（文档） | UI自检:219,276 vs CLASS_RULES_P0:99-108,28-34 |
| DOC-07 | 测试计数跨文档矛盾（87/94/98、254/437/441…） | FAIL（文档） | 11 报告 §3-4 |
| AI-05 | 仅 analyze 有超时重试，其余 4 入口无 | 疑似/部分 | ai.js:332-341 vs 403-441,520-569,608-653,714-757 |
| AI-06 | DEMO 兜底 quote 标"学生原话"误导 | 疑似 | data.js:24-25；app.js:332,345 |
| AI-07 | 禁用词表仅 10 个，tips.js 无否定语境豁免 | 疑似 | ai.js:32；tips.js:119-124 |
| TEST-01 | 自证式测试/桩测试/对拍固化缺陷 | FAIL | 11 报告 §3 |
| PERF-02 | mem-curve.ps1 进程正则不含桌面版进程名 | FAIL | mem-curve.ps1:25 |
| DISP-01 | 无响应式媒体查询，4:3/21:9/竖屏无适配 | FAIL | 5 报告 §4 |
| DISP-02 | 大量提醒裁切、消息卡 80vh 底部裁切、便利贴窄屏重叠 | FAIL/需真机 | 5 报告 §4 |

## D. 已声明但本轮确认"已修复/无问题"的历史项

- 全屏三连锁 bug：代码层已加固（回读/IPC ACL/无条件恢复+重试），静态无问题；真机需复验。
- AI 首次超时：关闭 thinking、45s、analyze 自动重试一次已实现（ai.js:24-25,284-291,332-341）。
- 便利贴优先级（ruleTips > digestTips > 时段默认 > note）：代码层正确。
- 隐私：真实名册未入库、AI 密钥不进导出、日志不写学生姓名：本环境确认无问题。
- 更新验签：pubkey + download() 内验签 + 缺 .sig 失败：确认无问题。

## E. 统计

- P0 阻断：10 项（其中 FAIL 8、BLOCKED 2）
- P1：22 项
- P2：15 项（部分）
- 本轮确认无问题/已修复：5 类

**任何 P0 未解决前，不建议批量部署。** 详见 `12-FINAL-READINESS-REPORT.md`。
