# PRR-01 · 05 桌面运行、设备共存与显示兼容审计

> 本轮只读审计。本环境无 Windows 真机，真机项一律 NOT_RUN / BLOCKED。

## 1. 桌面机制审计

| 机制 | 实现 | 风险 | 判定 |
|---|---|---|---|
| 单实例控制 | lib.rs:61-66；update.rs:437-445 | 第二实例被拦后转 show_or_open → SetForegroundWindow + set_focus（window.rs:81-107,163-181）抢前台 | 通过（有焦点副作用） |
| 开机自启 | autostart.rs:143-172；lib.rs:112-115；server.rs:37-42（延迟 8s） | 无面向教师的关闭入口（disable 为 dead_code） | 通过；关闭能力需真机 |
| 系统托盘 | tray.rs:11-64 | 退出有"更新中"闸门（:52-53），但热键退出（hotkey.rs:64-71）与 IPC quit_app（commands.rs:86-89）无此闸门 | 通过（闸门不一致） |
| 全屏切换 | window.rs:36-49,97-107；commands.rs:43-73；screen.js:42-87,1354-1373；app.js:1014-1055 | reveal() 的 set_fullscreen(true) 是 `let _ =` 静默失败；always_on_top(true) 从不关闭 | 已加固，残留不一致 |
| 窗口焦点 | window.rs:81-107,163-181；server.rs:43-48 | 自启 8s 后无条件 reveal() 抢焦点并全屏覆盖 | **刻意抢焦点，共存高风险** |
| 自动恢复 | window.rs:183-204（误关收托盘）；217-245（等就绪 10s 只开一次）；tools/launcher/ 已空 | 无无限拉起；隐藏后因 skip_taskbar 只能靠托盘/热键/图标恢复 | 通过（恢复入口单一） |
| 服务崩溃恢复 | server.rs:160-204（5s ping、3 次失败重启、退避 1→30s）；206-224（kill 3s） | 休眠唤醒后首个 ping 失败计入 miss | 机制存在；休眠需真机 |
| **服务重启状态机** | server.rs:252-258（stopping=true）；commands.rs:31-36；server.rs:155-158,166-168 | **stopping 置位后全项目无复位**。手动"重启后台服务"后：①首次 ping 未在 250ms 成功则 start() 放弃；②新守护线程下一轮 5s 因 stopping=true 退出，服务失去监护；③快速重启两个 boot 线程各 spawn 子进程，child 槽只存最后一个，留孤儿 | **已确认缺陷**（本轮只记录） |
| 正常/异常退出 | lib.rs:140-162；config.rs:18-20；win.rs:69-79；routes.rs:364-371 | 退出标志+quitting 双判据阻止服务复活；更新器 process::exit 前释放单实例锁 | 通过 |
| 防休眠/电源 | power.rs:8-31（ES_CONTINUOUS\|DISPLAY_REQUIRED\|SYSTEM_REQUIRED，30s 刷新） | 不处理 WM_WTSSESSION_CHANGE；无锁屏/解锁显式逻辑 | 防休眠通过；锁屏链路缺位 |
| 注销/关机 | 仅依赖 Tauri RunEvent::Exit（lib.rs:140-144） | 无 WM_QUERYENDSESSION 显式处理；强杀时服务可能残留 | 需真机 |
| 能力清单 | capabilities/default.json:5-8（仅 core:default + remote.urls 回环） | 全屏 IPC 可用 | 通过 |

## 2. 自动恢复/抢焦点风险清单

1. **无限拉起窗口 — 未发现**：window.rs:187-204 只 hide() 不重开；show_or_open 等待线程上限 10s 只开一次；规则页恢复全屏最多 3 次。
2. **抢占焦点 — 存在，触发点固定**：自启后 8s、第二实例、托盘"打开大屏"均走 reveal() 的 SetForegroundWindow。判定：启动/手动触发抢焦点，非消息触发。
3. **重复实例 — 已防护**：单实例插件 + 更新前 destroy。
4. **教师无法主动退出 — 未发现**：托盘、Ctrl+Alt+Q、页面 /api/screen/exit 三条路径，且 quitting 终止守护。
5. **关机被阻断 — 代码层未见**：power.rs 只防睡眠。
6. **全屏状态与真实窗口不一致 — 大幅加固但残余**：查询失败回 false（commands.rs:49-59）、前端回读+600ms 兜底（screen.js:60-87）、规则页 3 次重试；但 reveal() set_fullscreen 静默失败。
7. **后台服务重复启动 — 已确认缺陷**：stopping 不复位 + 并发 boot 多子进程。
8. **消息来时抢前台 — 未实现保护**：SSE 到达只 render + showMessage（remote.js:209-227,239-250）；showMessage 无条件 el.msgClose.focus()（screen.js:1010-1062,1060）；全项目无 document.hasFocus()。因窗口 always_on_top，即使 OS 焦点未转移，弹窗也视觉覆盖其他全屏应用。**判定：不通过。**
9. **休眠唤醒误重启 — 存在可能**：server.rs:160-204 不区分休眠，15s 内 3 次失败即重启。需真机。

## 3. 教学软件共存

**代码层保护（已实现）**：
- 旧"节律时刻抢前台"看门狗已移除（window.rs:183-186 以收托盘替代；tools/launcher/ 空）。
- 消息路径无 OS 置前调用（remote.js:209-227 → screen.js:1010-1062 全链路无 SetForegroundWindow）。
- 最小化不激活窗口（screen.js:1308-1311 → routes.rs:356-362 → win.rs:56-67 仅 SW_MINIMIZE）。
- 消息重放去重（remote.js:242-257 lastSeq）。
- 逃生热键 Ctrl+Alt+Q/M/U（hotkey.rs:20-22,61-83）。

**明确缺失**：
- 无"消息来时不抢前台"开关/判断（document.hasFocus 全项目 0 处）。
- always_on_top(true) 无关闭路径（window.rs:41,106），与希沃白板/PPT 全屏置顶 z-order 冲突。
- skip_taskbar(true)（window.rs:43-46）导致最小化后无任务栏入口，且说明书文案错误（screen.js:1476 仍写"收到任务栏"）。

**现场待验证场景（12 条）**：希沃白板/PPT 全屏下消息弹窗是否遮挡抢焦点；PPT 放映中时段切换是否置前；浏览器/视频全屏+Ctrl+Alt+M 最小化后消息是否恢复窗口；开机自启后 8s 是否覆盖已开教学软件；第二实例抢焦点；Alt+Tab 下 always_on_top 是否始终盖顶；电子教室/桌面管理软件共存 z-order 与热键冲突；锁屏/休眠后服务误重启与窗口闪回；注销/关机阻断与进程残留；主动退出是否真退出；双屏全屏落屏；输入法/远程桌面下热键是否被拦截。

## 4. 显示与触摸兼容

**已处理**：vmin 尺度基准（index.html:57-58,103-123）；深浅色 data-theme（index.html:75-96；screen.js:666-683）；动态字号+word-break（screen.js:209-253,1001-1008；index.html:303-304,317,586）；大量岗位跑马灯+minmax(0,1fr)（screen.js:620-650；index.html:108-111,634-641）；便利贴签名轮播 5.2s（screen.js:327-362）；Pointer Events+按住 900ms、44px 触控目标、touch-action:none（screen.js:939-960；edit.css:83-101,277-286；index.html:502,601,1037-1046）；回前台重绘（screen.js:1910-1912）。

**发现的断点**：
| 断点 | 证据 | 判定 |
|---|---|---|
| 无响应式媒体查询（全项目仅 1 处 prefers-reduced-motion） | index.html:694；setup.css/edit.css/styles.css 全文 | 4:3/21:9/竖屏无专门适配 |
| body overflow:hidden + 固定 padding，提醒多时裁切无法滚动 | index.html:101-112,211-215,393-396 | 断点 |
| 消息卡 80vh 封顶 + overflow:hidden，矮屏/4:3 底部裁切 | screen.js:1040；index.html:540 | 断点 |
| 右侧便利贴固定定位 + min-width:23vmin，窄屏与主视觉重叠 | index.html:349-359 | 需真机 |
| Escape 关弹窗无输入法合成判断（全项目无 compositionstart/end） | screen.js:1297-1299,1443-1450 | ESC 取消输入法误关弹窗 |
| 多点触控无 pointerId 校验 | screen.js:939-960,1719-1764 | 双指互扰 |
| 屏幕边缘手势无拦截 | index.html:502,601 | 需真机 |
| 规则历史面板 width:min(76vmin,720px) 在 200%DPI 4K 偏小 | styles.css:632 | 轻微需真机 |

## 5. 动画性能风险

- **粒子规模**：注释称 51000（mount.js:12），代码实际 F=48×PER=230=11040 粒子花（classbeat-flower-valley.js:504）+ 740 实例花（:448,479）；antialias:true、high-performance（:32-35）。历史曾因 51000 粒子在无 GPU runner 卡死 e2e。
- **兜底只保护自动化**：mount.js:11-17 用 navigator.webdriver 直接 return，真实无 GPU 一体机不受保护。
- **reduce 仍全速渲染**：classbeat-flower-valley.js:665-693 中 reduced 仅 speed=0 停止 uniform 更新，rAF 与 renderer.render 每帧照跑（:692）；mount 层从不调用 dispose（mount.js:39-43）。
- **系统偏好不一致**：CSS prefers-reduced-motion（index.html:694-697）会关部分动画，但 JS 刻意忽略系统设置（screen.js:1096-1101,1494-1502），花谷仍满速 → 系统关动画时画面"半死不活"。

## 6. 本环境可确认 vs 需真机确认

- 可确认：单实例/自启/托盘/热键/退出标志/服务守护参数；无消息路径 SetForegroundWindow；无 document.hasFocus；无 composition 处理；无多点触控 pointerId；无响应式 @media；stopping 不复位缺陷；粒子/webdriver/reduce 默认 false。
- 需真机（全部 NOT_RUN）：自启抢焦点、教学软件共存、锁屏/休眠/注销/关机、DPI 125-200%、16:9/4:3/21:9/扩展屏、大量岗位/提醒、多点触控/边缘手势/输入法 ESC、重启后台服务后的监护与孤儿进程、主动退出。

**结论**：桌面退出/单实例/守护基础链路完整，但有 1 项状态机缺陷（stopping 不复位）、1 项缺失保护（消息来时不抢前台）、always_on_top+skip_taskbar 结构性共存风险；显示层无响应式断点；动画层关动效不降渲染负载。
