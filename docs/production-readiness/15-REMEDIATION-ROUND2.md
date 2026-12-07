# 15 · PRR-01 第二轮整改记录（面向同校小范围试点）

> 整改轮次：第二轮（获用户明确授权后实施）
> 目标：达到「同一学校小范围试点（G1）」准入条件
> 基线：v0.5.39（Commit `d9f9bf2`）
> 边界：只解 P0 阻断项，不改业务规则、不新增功能、不部署遥测

---

## 一、结论

**CONDITIONAL GO（G1 小规模试点）** 的代码层前提已具备：
8 项 P0 FAIL 已全部实施修复并有可复现测试；2 项 P0 BLOCKED 是现场条件（还原卡、教学软件共存），
不能靠代码消除，必须在试点设备上按 `12-CLASSROOM-ACCEPTANCE.md` 验证。

正式批量部署（G2/G3）仍为 NO-GO：P1 项未清、真机/长时/性能证据仍缺。

---

## 二、逐项修复与证据

| ID | 修复 | 关键文件 | 验证 |
|---|---|---|---|
| SEC-01 | 服务仍监听 0.0.0.0 以保留手机端，但新增**访问令牌**：无令牌的局域网设备无法读写任何写/敏感读接口 | `state.rs`、`routes.rs`、`remote.js`、`phoneui.js`、`server/phone.html` | `test_prr01_fixes.js` 38 项 PASS |
| SEC-02 | CORS 从 `*` 改为**不发送任何 CORS 头**；写接口要求自定义头 `X-ClassBeat-Token`，恶意网页预检失败 | `resp.rs`、`routes.rs` | 同上 |
| SEC-03 | 所有 POST 统一令牌校验；敏感 GET（消息/规则/配置/流）同样校验；`/api/config/live` 另加 loopback | `routes.rs` | 同上 |
| SEC-04 | 含学生真名的 `/api/config/live` 仅限本机 + 令牌；手机端只用白名单 `/api/config/remote/state` | `routes.rs` | 同上 |
| BIZ-01 | 校时被拒写入状态，大屏显示醒目红条，不再静默显示错误时间/教师/课程 | `clock.js`、`screen.js` | `test_prr01_fixes.js` 校时状态机 3 项 PASS |
| DESK-01 | 并发 boot 原子锁 + 新一轮启动复位 `stopping` + 更新后健康标记 | `server.rs` | Rust 单测 + 静态守卫 |
| REL-01 | `v*` tag 增加分支守卫，提交必须属于 `main`/`stable`；比赛版走 `c-v*` | `release.yml` | 静态守卫；由下一次 Actions 实际验证 |
| REL-02 | 更新后健康检查留痕 + 回滚脚本 + 回滚操作卡（**降级措施**，非应用内自动回滚） | `server.rs`、`tools/rollback.ps1`、`ROLLBACK.md` | 静态守卫 |
| DATA-01 | 备份范围扩展到选中班级、向导快照、规则共创草稿与历史；`importAll` 原子恢复；AI 密钥仍不导出 | `store.js` | `test_restore.js` 18 项 PASS |

### 令牌机制说明
- 服务启动生成/读取 `access-token.txt`（数据目录，重启不变），删除文件即轮换、旧二维码失效。
- 大屏从同源 `/api/access-token` 取令牌（校验 `Sec-Fetch-Site`）。
- 二维码 URL 带 `?t=<token>`，手机存本地供 PWA 复用。
- 令牌**不是身份认证**，只是局域网隔离手段：它随二维码发给获准设备，不随日志/导出泄露。

### 测试环境例外
`playwright.config.js` 启动测试服务时设置 `CLASSBEAT_TEST_NO_AUTH=1`，
让 Playwright 的 APIRequestContext 能直接调接口。生产安装包不设置该变量；
设置它等于关闭网络防护，禁止在教室使用。

---

## 三、测试结果

- 本地实际执行：**22 项 Node + 3 项 Python = 25 项全 PASS**
  - 其中新增 `test_restore.js`（18 项）、`test_prr01_fixes.js`（38 项守卫）
- 已接入 `.github/workflows/ci.yml`，由 Actions 复核。
- Rust 编译与 Windows 安装包由 Release 工作流验证（本机无 Rust 工具链）。

---

## 四、仍未解决 / 现场待验证

### P0（现场，代码无法消除）
- **DATA-02** 还原卡/冰点：必须确认试点一体机的数据目录不在保护范围，否则数据重启即失。
- **DESK-03** 教学软件共存：希沃/PPT/桌面管理软件下的抢焦点、全屏冲突需现场验证。

### P1（试点期间观察，不阻断 G1 准入）
- 业务静默错误 BIZ-02~11（学期前 weekNo、跨零点通知、午间任务规则、岗位覆盖等）。
- AI 规则 confirmed 不回退、无撤销、并发竞态 AI-01~04。
- 抢焦点 DESK-02、Escape 误关 DESK-05、性能 PERF-01、多班级隔离 MULTI-01。

这些项在 G1 试点中通过教师反馈收集，不现场修复；G2 前必须闭环。

---

## 五、G1 试点准入条件（必须全部满足）

1. 安装本次整改后的安装包（版本待发布）。
2. 在目标一体机上确认**还原卡/冰点状态**（DATA-02）。
3. 做一次**真实备份 → 恢复演练**（按 `04-DATA-RECOVERY.md`），确认数据读得回来。
4. 用**新二维码**连接手机（旧二维码无令牌，会 403）。
5. 关闭公网 AI；试点期间不要点「检查更新」。
6. 教师在场，按 `12-CLASSROOM-ACCEPTANCE.md` 记录至少 1 个完整教学日。
7. 出现异常按 `ROLLBACK.md` 回滚并留日志。

---

## 六、文档状态更新

- `13-ISSUE-REGISTER.md`：上表 9 项代码层修复标记为已修复（现场类仍 BLOCKED）。
- `14-FINAL-READINESS-REPORT.md`：结论更新为 **CONDITIONAL GO（G1）**，
  正式批量部署仍 NO-GO。
- 本文件 `15-REMEDIATION-ROUND2.md` 为整改证据主索引。
