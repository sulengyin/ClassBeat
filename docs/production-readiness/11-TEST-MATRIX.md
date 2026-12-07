# PRR-01 · 11 测试覆盖矩阵与测试体系评估

## 1. 本轮实际执行的测试（有证据）

环境：OpenHarmony 容器，Node v24.13.0，app/data.js 存在。执行时间：2026-12-07。

| 测试 | 类型 | 结果 |
|---|---|---|
| tools/test_rhythm.js | Node 逻辑 | PASS |
| tools/test_clock.js | Node 逻辑 | PASS |
| tools/test_store.js | Node 逻辑 | PASS |
| tools/test_class_rules.js | Node 逻辑 | PASS |
| tools/test_lab_save.js | Node 逻辑 | PASS |
| tools/test_phone_rules.js | Node 逻辑 | PASS |
| tools/test_ai_robust.js | Node 逻辑 | PASS |
| tools/test_dom.js | Node 逻辑 | PASS |
| tools/test_fullscreen.js | Node 逻辑 | PASS |
| tools/test_ipc_acl.js | Node 逻辑 | PASS |
| tools/test_fullscreen_runtime.js | Node 逻辑 | PASS |
| tools/test_rules_fullscreen.js | Node 逻辑 | PASS |
| tools/test_tip_rewrite.js | Node 逻辑 | PASS |
| tools/test_rules_ui.js | Node 逻辑 | PASS |
| tools/test_tip_rules.js | Node 逻辑 | PASS |
| tools/test_remote.js | Node 逻辑 | PASS |
| tools/test_setup.js | Node 逻辑 | PASS |
| tools/test_engine.js | Node 逻辑 | PASS |
| tools/test_backup.js | Node 逻辑 | PASS |
| tools/test_live.js | Node 逻辑 | PASS |
| tools/check_p1.py | Python 规则自洽 | PASS |
| tools/test_calendar.py | Python 校历/轮岗 | PASS |
| tools/test_variants.py | Python 80 套配置矩阵 | PASS |

**合计：20 项 Node + 3 项 Python 全通过。**

## 2. 未执行（NOT_RUN / BLOCKED）

| 测试 | 状态 | 原因 |
|---|---|---|
| e2e（screen/setup/phone/live/duty-roles/duty-scroll/update/soak 87 用例 7 视口） | NOT_RUN | 无浏览器/无系统依赖；本环境不具备 Playwright 条件 |
| CI variants 双 Python 版本矩阵 | 部分（本环境只跑 3.12 默认） | 多版本需 GitHub Actions |
| parity（data.js 双实现逐字节比对） | NOT_RUN | 需 Rust 编译 classbeat-tools |
| 桌面 A/B/C/D/E 验收（冷启动/误关/强杀自愈/断网/7 天） | BLOCKED | 无 Windows 真机 |
| 1h/8h/24h 长时运行 | NOT_RUN | 无脚本/无真机 |
| 性能测量（启动/CPU/GPU/内存） | NOT_RUN | 无真机 |
| 恢复演练（写快照→清空→恢复→比对） | BLOCKED | 会改数据，本轮只读边界 |
| 更新回滚实测 | NOT_RUN | 无真机/无发布操作 |
| 教学软件共存 | BLOCKED | 无希沃/PPT/桌面管理软件环境 |
| 多班级网络串扰 | BLOCKED | 无多教室局域网 |
| 签名/更新验签端到端 | NOT_RUN | 无 Windows 客户端 |

## 3. 现有测试体系的结构性问题（审计发现）

1. **跨实现对拍 ≠ 业务正确性**：test_engine.js 用 Python golden 做基准，本质是"移植对拍"，会固化 Python 侧缺陷（如 weekNo=0/even 学期前错误）。历史 UI 自检也承认"test_fullscreen.js 先写 afterNav=beforeNav 再断言相等"的自证式测试曾全绿却漏掉真 bug（UI自检流程.md:54-58,87-97,129-130）。
2. **断言过于宽松**：check_p1.py ③ 只断言 t_even != t_odd，两人都错但不同仍通过；⑦ 用 roles.json 自身作 EXPECT（自洽校验）。
3. **桩测试掩盖真实路径**：test_backup.js 的 localStorage 桩永远成功，无法覆盖配额满/写失败；test_lab_save.js:94 反而固化"保存 confirmed=true"（与缺陷③冲突）。
4. **测试覆盖旧版本/口径打架**：测试计数跨文档互相矛盾（test_dom 254/437/441/403/365；test_class_rules 25/31；test_rules_ui 36/43/46/51/54；e2e 87/94/98），未标注统计时点。
5. **异常路径跳过**：DNS/5xx/空响应/缺字段在 test_ai_robust.js 无独立断言；时段两端边界与值日窗口两端基本空白；生成中退出、并发竞态无测试。
6. **测试与真实运行不一致**：Node 对拍不加载 subjects.js（浏览器加载），归一匹配分支在对拍中不可见；navigator.webdriver 使所有 e2e/soak 跳过 WebGL 路径，GPU 相关从未被自动化验证。
7. **Rust 单测稀疏**：仅 live.rs 有 5 个单测，backup.rs/messages.rs 等无 #[cfg(test)]。
8. **无恢复演练记录**：备份存在 ≠ 能恢复（见 04 报告）。

## 4. 关键问题复现测试建议（第二轮实施，本轮只列出）

按"发现问题→保留证据→稳定复现→定位根因→最小修复→专项测试→全局回归→独立复审→记录结果"流程：

| 缺陷 | 建议新增测试 |
|---|---|
| 校时失败无提示 | 模拟 /api/time 失败 + 本机时钟偏移，断言 UI 给出明确警示 |
| 学期前 weekNo=0 | 独立预期断言 2026-08-27 不按 even 取课 |
| 跨零点通知 until=24:xx | 断言 23:55 发通知时长在跨零点处正确截断 |
| 午间大扫除 override 不贯通 | 断言当天 preset 改变触发任务规则与前置动作 |
| 岗位 at 覆盖 end 不变 | 断言覆盖 at 后 end 同步平移 |
| unset 岗位覆盖新增 | 断言覆盖可为 unset 岗位创建值日 |
| 警告不上屏 | 断言 LESSON_MISSING 在大屏可见 |
| 规则③审核状态回退 | 断言修改已确认条款后 confirmed 重置、Store 同步 |
| 规则⑤撤销 | 断言正式规则可撤销恢复 |
| AI 并发/竞态 | 断言重复点击只发一次请求；旧请求晚返回不覆盖新结果 |
| 网络越权 | 断言 5 个写接口拒绝非 loopback；CORS 不再全开 |
| 恢复往返 | 真实文件：写快照→清空→恢复→importAll→比对 |

## 5. 结论

当前自动化测试数量庞大且本轮执行的 23 项全绿，但**测试通过不能替代生产就绪证据**：存在自证式断言、桩测试、跨实现对拍固化缺陷、真机路径（GPU/时钟/网络/恢复）完全未覆盖等结构性问题。建议第二轮先补上表中的复现测试，再谈修复。
