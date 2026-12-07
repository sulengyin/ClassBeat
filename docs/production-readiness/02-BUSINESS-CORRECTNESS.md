# PRR-01 · 02 业务正确性审计（节律引擎与规则优先级）

> 本轮只读审计。判定：PASS / FAIL（已确认缺陷）/ 疑似 / 需真机 / 无问题。
> 核心关注：静默错误——系统正常运行，但显示错误教师、课程、时间、岗位或准备事项。

## 1. 时间与时区

| 发现 | 证据 | 判定 |
|---|---|---|
| 北京时间换算不读本地时区：`shifted()` 用 `ms+8h` 取 UTC 字段 | `app/clock.js:33-57`、`app/engine/schedule.js:39-52`、`tools/test_clock.js:23-37` | 无问题 |
| 跨零点日切换正确，Runtime 按日期 key 缓存重算 | `app/clock.js:59-81`、`app/runtime.js:80-92` | 无问题 |
| **校时失败/偏差 >12h 被静默拒绝，界面无提示；服务离线完全依赖本机时钟** | `app/clock.js:83-95`、`app/remote.js:129-142`、`app/screen.js:722-762`（render 未读 skewMs） | **已确认缺陷（静默错误源）** |
| 校时开机一次 + 每 10 分钟一次，期间手动改系统时间可错显最长约 10 分钟 | `app/remote.js:284-294` | 需真机 |
| `?t=abc` 无校验产生 NaN 分钟，屏面走"放学了"分支 | `app/clock.js:30-31,68-81`、`app/rhythm.js:304-368` | 疑似 |
| **学期开始前 `weekInfo` 返回 weekNo=0/parity=even，按 even 取课，周五第 7 节判给双周老师** | `app/engine/schedule.js:64-69,481-483`；golden `tools/golden/base.json:2026-08-27` | **已确认缺陷** |
| 无 termEnd、无按 effectiveFrom 自动切学期，新学期单双周沿用旧起点 | `app/engine/schedule.js:481`、`app/setup.js:3310` | **已确认设计缺口**，影响需真机 |
| **跨零点通知 `until="24:05"`，字符串比较使通知显示到午夜而非设定时长** | `app/edit.js:471-485`、`app/rhythm.js:57-59`、`app/screen.js:1081-1087`；只读验证 `m2t(1445)="24:05"` | **已确认缺陷** |

## 2. 节律边界

- 时段选择左闭右开 `m >= start && m < end`（`app/rhythm.js:76-82`），值日窗口同（`584-589`），timeline 排序去重叠（`schedule.js:246-257`）：语义无问题。
- **边界测试覆盖稀疏**：`tools/test_rhythm.js` 覆盖了 07:29/07:30/08:09/08:10 等少量点，但眼操 10:10-10:15、午餐 11:40-12:50、放学 15:50-17:20 的两端（开始前1分/结束/结束后1分）基本空白；值日窗口两端（17:09/17:10/17:25/17:26）无测试。
- 测试用整数分钟，运行时 `Clock.minutes()` 带秒小数（`app/clock.js:54-57`），分数秒边界无覆盖。

## 3. 岗位与轮岗

| 发现 | 证据 | 判定 |
|---|---|---|
| 频率是岗位属性（role.freq），unset 明确跳过不默认每天 | `app/engine/schedule.js:343-396,403-411`；`tools/check_p1.py:71-76` | 无问题 |
| 出人优先级 people > group > weekday，空数组继续下找 | `app/engine/schedule.js:304-341` | 无问题 |
| 放假轮岗算法正确（只数有课的周） | `app/engine/schedule.js:104-137`；`tools/test_calendar.py:74-89` | 无问题（算法） |
| JS 侧对整周放假恢复无覆盖（样例校历国庆周仍上课） | `tools/golden/gen.py:31-39`、`sample/calendar.json:5-11` | 测试覆盖缺口 |
| 出厂 `dutyCycle.status="unconfirmed"`、`anchorGroup=null`，编辑面板无确认全局 anchor 入口，自动按周 A/B 轮换默认不生效 | `app/data.js:2`、`app/engine/schedule.js:125-137` | **已确认设计缺口**，现场需真机 |
| **老师手动点 A/B 只写 role.cycle.current，不改全局 dutyCycle，岗位被钉死不再随周推进** | `app/edit.js:1263-1274,1995-2002`、`app/engine/schedule.js:304-306` | **已确认缺陷**，现场需真机 |
| 同组一人排上则整组 unknown=false，未排项只进 pending 收起不可见 | `app/rhythm.js:605-631`、`app/screen.js:614,654-655` | 疑似静默风险 |

## 4. 业务规则优先级

目标链 `SchoolNotice > DayOverride > WeekRule > Default`（`docs/PLAN.md:2213,2242`）。

| 发现 | 证据 | 判定 |
|---|---|---|
| **SchoolNotice 运行时代码中不存在**，只有老师消息在 DayOverride.notice；四级链无法验证 | 全项目 grep 无 SchoolNotice；`docs/PLAN.md:2352`、`app/remote.js:209-226` | **已确认未实现** |
| WeekRule > Default 正确 | `app/engine/schedule.js:141-149,181-191` | 无问题 |
| DayOverride 课程覆盖生效且不污染原数据 | `app/store.js:150-170`、`tools/test_store.js:50-75` | 无问题 |
| **当天午间选"大扫除"只改 title/tip/items，不改 day.noon.preset，不触发任务规则与前置动作** | `app/edit.js:419-430`、`app/store.js:172-180`、`app/rhythm.js:212-216`、`app/engine/schedule.js:495` | **已确认缺陷** |
| **岗位覆盖只改 at 不改 end：r04 从 07:50-08:06 改成 at=08:00 后 end 仍 08:06，窗口从 16 分钟缩成 6 分钟** | `app/store.js:190-199`，只读验证 | **已确认缺陷** |
| **覆盖无法为 unset 岗位"新增"值日（buildDuties 已跳过，applyOverrides 只遍历已存在 duties）** | `app/engine/schedule.js:403-411`、`app/store.js:182-200` | **已确认缺陷** |
| 覆盖不支持 cancel/extra（不能取消或新增一节课） | `app/store.js:154-170`、`docs/PLAN.md:2227` | 已确认缺口 |
| 远程消息与老师手发通知共用 ov.notice，后到覆盖；clear 连老师通知一起清 | `app/remote.js:108-113,209-226`、`app/edit.js:154-157,467-485`、`app/store.js:98-139` | 疑似互相污染 |
| **引擎生成 LESSON_MISSING/DUTY_PEOPLE_UNKNOWN 警告，但大屏渲染从不读 day.warnings；课表缺失只显示"第 N 节 · —"** | `app/engine/schedule.js:514-517,545-566`、`app/screen.js:722-762`（grep 无 warnings） | **已确认缺陷（静默错误）** |
| undo/clearDayOverride 机制存在且测试基本覆盖 | `app/store.js:98-144`、`tools/test_store.js:157-160` | 无问题（机制层） |
| Node 对拍不加载 subjects.js，浏览器加载；归一匹配分支在对拍中不可见 | `app/engine/schedule.js:153-177`、`app/index.html:1595`、`tools/test_engine.js:11-14` | 环境差异/测试缺口 |

## 5. 静默错误风险清单（汇总）

1. 设备时钟异常 + 服务离线/偏差>12h：全错无提示（已确认，频率需真机）。
2. 学期开始前打开：`weekNo=0/even` 错显老师（已确认）。
3. 新学期未更新 termStart：单双周沿用旧学期（已确认缺口）。
4. 当天午间选"大扫除"：无前置动作/任务清单/条件规则（已确认）。
5. 当天改岗位触发时刻：窗口未同步延长，值日条过早消失（已确认）。
6. 给 unset 岗位当天换人：屏上不出现也无提示（已确认）。
7. 课表某节缺失：显示"第 N 节 · —"，警告不上屏（已确认）。
8. 科目归一误配：若内容包另有"阅读"，因 Subjects 并入"语文"，会带错书（已确认场景）。
9. 23:xx 发通知：until="24:xx"，显示到午夜（已确认）。
10. A/B 全局轮换未确认 + 手动点组：岗位钉死，放假后不恢复（已确认，需真机）。
11. 同组部分岗位未排人：收起状态只显示已排人名（疑似）。

## 6. 测试独立性评估

- `test_clock.js`：独立硬编码预期，质量好；未测 URL 注入/nosync/秒级/校时跳变。
- `test_engine.js`：跨实现一致性对拍（golden 由 Python 生成），**不验证业务预期是否正确**，会固化 Python 侧缺陷（如 weekNo=0）。
- `test_rhythm.js`：多数文案独立；存在一处自证式 `s.sub === first.teacher`（预期来自被测 RT.day）。
- `check_p1.py`：③ 只断言 `t_even != t_odd`，两人都错但不同仍通过；⑦ 用 roles.json 自身作 EXPECT（自洽校验）。
- `test_calendar.py`：A/B 预期独立硬编码，质量好；但只测 Python 模块。
- `test_store.js`：覆盖覆盖层与撤销，未覆盖 at 覆盖/noon.preset/unset 新增等缺陷场景。

## 7. 本环境可确认 vs 需真机确认

- 可确认：时区换算、weekNo=0、m2t(1445)="24:05"、岗位 at 覆盖 end 不变、SchoolNotice 无实现、警告不上屏、全局 dutyCycle 无确认入口、unset 覆盖不可创建值日、测试自证断言。
- 需真机：时钟被改/NTP 跳变/服务不可达的实际错显时长；A/B 手动点组的现场语义理解；学期切换是否记得改 termStart；pending 展开详情是否醒目。

**结论**：基础时区与跨日处理可靠，但存在多类高优先级静默错误源，且测试体系以"跨实现对拍"为主、独立业务断言不足——这正是"自动化测试通过 ≠ 真实教室环境可用"的典型体现。
