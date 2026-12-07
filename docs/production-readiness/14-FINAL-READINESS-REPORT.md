# 14 · 最终生产就绪度报告

# ClassBeat PRR-01 第一轮生产就绪度审计报告

> 审计轮次：第一轮（先审计后整改，只读）
> 审计时间：2026-12-07（北京时间）
> 冻结候选：v0.5.39（Commit `d9f9bf2`）
> 审计范围：11 个 Phase 全覆盖；23 项本地测试实际执行；7 份专题审计 + 基线/清单/矩阵/登记/现场卡

---

## 一、结论

> **第二轮整改更新（2026-12-07）**：用户授权整改后，8 项 P0 FAIL 已全部实施代码修复并有可复现测试
> （25 项 Node/Python 全 PASS，其中新增备份恢复往返 18 项、整改守卫 38 项）；
> 2 项 P0 BLOCKED 仍是现场条件（还原卡、教学软件共存），代码无法消除。
> **当前结论更新为 CONDITIONAL GO（G1 同校小范围试点）**，准入条件见
> `15-REMEDIATION-ROUND2.md` §五；正式批量部署（G2/G3）仍为 NO-GO。
> 下方为第一轮审计的原始结论，保留作为历史基线。

# **NO-GO（第一轮结论，已被上方更新取代）**

**当前版本不适合直接批量部署。** 存在多项已确认的 P0 阻断缺陷（8 项 FAIL + 2 项 BLOCKED），覆盖网络安全、数据可靠性、核心业务正确性、桌面运行、发布回滚五个维度。软件的核心节律功能与离线能力设计良好，但"能正常显示"不等于"内容正确、数据安全、可恢复、可运维"——PRR-01 提示词的最高优先级原则在本轮审计中被多项证据触发。

**但可 CONDITIONAL GO（仅限受控试点）**：在不连校园网、单机单班、教师全程在场、已做数据备份、且关闭公网 AI 功能的前提下，可在 1-2 台基准设备上做功能验证性试用（G0），不作为正式部署。

---

## 二、回答审计指令的十个问题

**1. 当前版本是否适合直接部署？**
否。10 项 P0 未闭环（见 `13-ISSUE-REGISTER.md`）。核心离线节律可用，但网络边界安全基本缺失，且存在多项静默业务错误与数据恢复缺口。

**2. 哪些风险最值得关注？**
按风险 = 发生概率 × 影响排序：
1. **局域网无鉴权 + CORS 全开**（SEC-01~04）：任意同网段设备/恶意网页可读取含学生真名的完整配置、推送消息、覆盖配置。这是最直接的学生隐私泄露与教学干扰面。
2. **校时失败静默 + 时钟异常**（BIZ-01）：大屏照常运行但教师/课程/时间全错，且无任何提示——典型的"静默错误"。
3. **还原卡未确认**（DATA-02）：若学校一体机有还原卡且数据目录在保护范围，班级数据重启即失，整个持久化方案失效。
4. **任意分支 tag 覆盖生产更新清单**（REL-01）：比赛版可覆盖生产 latest.json，导致教室批量升到实验版。
5. **备份≠能恢复**（DATA-01）：无真实恢复演练，导出范围小于资产。

**3. 哪些缺陷已经确认存在？**
本轮以静态代码证据 + 只读计算 + 测试执行确认了 8 项 P0 FAIL（SEC-01~04、DATA-01、BIZ-01、DESK-01、REL-01、REL-02 中的多项）、22 项 P1（详见登记表）。其中多个是"代码层直接可见"而非推测：0.0.0.0 监听、CORS *、5 个无 loopback 写接口、config/live 返回名册、stopping 不复位、weekNo=0、until="24:xx"、规则 confirmed 不回退、AI 竞态等。

**4. 哪些问题必须上线前解决？**
全部 P0（10 项）。特别是：网络四件套（监听/认证/CORS/loopback）、校时提示、恢复演练、还原卡确认、发布分支守卫、更新健康检查与回滚。

**5. 哪些功能可以通过关闭或降级降低风险？**
- 关闭公网 AI（BYOK 默认关闭，现场不要开启）——降低数据外传与端点篡改风险。
- 服务改监听 127.0.0.1 + 手机仅通过大屏二维码连接（短期缓解，但无认证仍是隐患）。
- 关闭教学软件共存场景下的 always_on_top（需改代码，第二轮）。
- 关闭花谷动效（reduce）以降低无 GPU 机器负载（但当前关动效仍满帧，需修）。
- 不使用手机远程编辑配置功能（走大屏本地编辑）。
- 比赛/实验功能不进入生产分支（版本隔离建议见 09 报告）。

**6. 哪些测试必须在真实教室完成？**
见 `12-CLASSROOM-ACCEPTANCE.md`：数据恢复演练、教学软件共存 12 场景、显示/触摸 8 场景、网络安全 6 场景、1h/8h/24h 长时运行、7 教学日开关机记录、教师试用 7 项计时。以上全部 NOT_RUN/BLOCKED。

**7. 如何隔离生产版本与比赛版本？**
建立 `stable`（生产）/`main`（开发）/`competition`（比赛）三分支；`release.yml` 增加 tag 提交必须属于 stable/main 的守卫；比赛版用独立 tag 前缀（c-v*）+ 独立 Release + 独立 latest 清单（latest-competition.json），经 update-source.txt 或编译期端点分流；GitHub 设 tag/branch protection。详见 `09-FLEET-FEEDBACK-RESEARCH.md` §7。本轮未创建/删除/修改任何远程分支。

**8. 如何建立稳定、低成本的多班级反馈渠道？**
三阶段路线：A 离线脱敏诊断报告（零网络、最低隐私风险，首选）→ B 轻量反馈中心（需校方授权）→ C 设备健康监测（Uptime Kuma MIT 单容器 push 心跳，需校方书面授权 + 红线复核）。严禁演化为远程控制。详见 09 报告。

**9. 后续修复需要修改哪些文件？**
按优先级：
- 网络安全：`desktop/server-rs/src/main.rs`（监听地址）、`routes.rs`（loopback/脱敏/接口校验）、`util.rs`/`resp.rs`（CORS/路径）。
- 业务正确性：`app/clock.js`（校时提示）、`app/engine/schedule.js`（weekNo/termEnd/轮岗）、`app/rhythm.js`（warnings 上屏）、`app/store.js`（override at/noon/unset 覆盖）、`app/edit.js`（跨零点通知/午间/岗位覆盖）。
- 数据安全：`app/backup.js`、`app/store.js`（导出范围/恢复校验）、`desktop/server-rs/src/backup.rs`（恢复往返校验）。
- 桌面：`desktop/src-tauri/src/server.rs`（stopping 复位）、`window.rs`（always_on_top/焦点）、`app/screen.js`（消息 focus 保护、输入法合成）。
- AI：`app/class-rules/app.js`（confirmed 回退、正式规则撤销、请求守卫/竞态）、`app/class-rules/ai.js`（重试覆盖、错误细分）。
- 发布：`.github/workflows/release.yml`（分支守卫、Authenticode）、`desktop/src-tauri/tauri.conf.json`（channel 端点）。
- 测试：`tools/test_*.js` 补充 `11-TEST-MATRIX.md` §4 的复现测试。

**10. 当前生产就绪度结论是 GO/CONDITIONAL GO/NO-GO？**
**NO-GO**（正式批量部署）；**CONDITIONAL GO** 仅限 G0 基准设备的受控功能验证（ neutered 环境：单机、断网、无 AI、有备份、教师在场）。

---

## 三、门禁评估

| 门禁 | 结论 | 依据 |
|---|---|---|
| 核心节律正确性 | FAIL | 多项静默错误（BIZ-01~11） |
| 数据安全与隐私 | FAIL | SEC-01~04、DATA-01/02 |
| 系统稳定与可恢复 | FAIL | DESK-01、REL-02、DATA-01 |
| 设备兼容性 | BLOCKED | 真机全 NOT_RUN |
| 教师独立使用 | BLOCKED | 无真实教师试用 |
| 发布与回滚 | FAIL | REL-01/02 |
| 自动化测试充分性 | FAIL | 自证式/桩测试/真机路径未覆盖（11 报告） |

**7 项门禁中 5 项 FAIL、2 项 BLOCKED，0 项 PASS。**

---

## 四、测试执行摘要

- 实际执行：20 项 Node + 3 项 Python = **23 项全 PASS**（详见 `11-TEST-MATRIX.md`）。
- 未执行：e2e、真机 A~E、长时运行、性能、恢复演练、网络实测、共存、更新回滚——全部 NOT_RUN/BLOCKED。
- **必须强调**：23 项逻辑测试通过不能替代生产就绪证据，因存在自证式断言、桩测试、对拍固化缺陷、真机路径未覆盖等结构性问题。

---

## 五、灰度发布建议（未来，需先清零 P0）

- **G0 基准设备**：1-2 台，完成核心正确性、安装、恢复、教学软件共存验证；当前仅允许 neutered 功能验证。
- **G1 少量代表性班级**：不同年级/设备/教师习惯，观察完整教学日；须 P0 清零 + 校方授权。
- **G2 扩大试点**：检查多班级隔离、配置差异、故障、维护成本。
- **G3 全面推广**：前置条件——无未解决 P0、核心验收通过、剩余风险明确、恢复路径有效、具备回滚条件、教师反馈渠道明确、**用户批准**。

---

## 六、审计元信息

- 本轮严格只读：未修改任何生产业务源码、未发版、未操作真实教室设备、未部署远程数据采集。
- 允许的例外：创建 `docs/production-readiness/` 审计文档（14 份），并在审计启动前依用户明确指令完成 v0.5.39 Release 与 main 快进（非本轮审计行为，已在基线如实记录）。
- 所有证据脱敏；所有 PASS 有实际输出；所有 NOT_RUN 标注原因。
- 完成第一轮后**停止，等待用户审核整改计划**，不进入大规模修复或正式发布阶段。

---

## 七、文档索引

| 文件 | 内容 |
|---|---|
| 00-AUDIT-BASELINE.md | 冻结基线、版本/提交/发布证据 |
| 01-FUNCTION-INVENTORY.md | 全功能/接口/存储/网络清单 |
| 02-BUSINESS-CORRECTNESS.md | 节律引擎与规则优先级 |
| 03-MULTI-CLASS-COMPATIBILITY.md | 多班级泛化与配置 |
| 04-DATA-RECOVERY.md | 数据持久化与灾难恢复 |
| 05-DESKTOP-COMPATIBILITY.md | 桌面运行与设备兼容 |
| 06-SECURITY-PRIVACY.md | 网络安全与隐私 |
| 07-AI-RELIABILITY.md | AI 规则共创实验室 |
| 08-PERFORMANCE-RELEASE.md | 性能/长时/发布回滚 |
| 09-FLEET-FEEDBACK-RESEARCH.md | 运维调研与版本隔离建议 |
| 10-TEACHER-USABILITY.md | 教师真实使用体验 |
| 11-TEST-MATRIX.md | 测试覆盖矩阵与缺口 |
| 12-CLASSROOM-ACCEPTANCE.md | 现场待验收清单 |
| 13-ISSUE-REGISTER.md | 缺陷风险登记表 |
| 14-FINAL-READINESS-REPORT.md | 本文件 |
