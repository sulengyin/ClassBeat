# PRR-01 · 08 性能、长时运行、发布与回滚审计

> 本轮只读审计。本环境无 Windows/WebView2/GPU，性能与真机项 NOT_RUN / BLOCKED。

## 1. 性能与泄漏风险

| 机制 | 清理逻辑 | 风险 | 判定 |
|---|---|---|---|
| 每秒 render 重绘 | screen.js:1909 setInterval 无 clear；boot 只调一次（1920-1921），下游均有签名护栏（setText:110、renderChips:874-877、renderSticky:333-335、renderDuty:552-557） | 无重复创建；重复调 boot 才叠加（仓库无此调用） | 低 |
| 便利贴轮播 | screen.js:352 setInterval(5200)；336 clearInterval+置空；333-335 签名挡重建 | 正确清理 | 低 |
| 值日滚动 ticker | screen.js:550-651 纯 CSS .scroll + --dur；559 innerHTML="" 连带移除监听 | CSS 动画随 DOM 回收 | 低 |
| 倒计时数字滚轮 | screen.js:422-480 建列/clearTicker/setHeroText 值比较 | 有清理 | 低 |
| 花谷 WebGL rAF | classbeat-flower-valley.js:720 启动；665-693 每帧 render 无节流；695-707 dispose 可 cancel 但 **mount.js:39-43 从不调用 dispose**；关动效仅 speed=0（48-50,671,685）仍满帧（692）；无 context loss 处理 | 中（性能非泄漏；无 teardown 不可停止） |
| 粒子数量口径 | 注释 51000（mount.js:12）vs 代码 11040 粒子花（:504）+740 实例花（:448,479） | 文档口径需修正 | 需修正 |
| mount 1s 定时器/load 监听 | mount.js:64,68-70,72 无 clear/remove | 每页一个，无重复 | 低-中 |
| MutationObserver | mount.js:58-63 未 disconnect | 单例 | 低 |
| Remote 3 定时器+SSE | remote.js:289(10min)/294(15s)/299(60s) 无 clear；230 es.close() 先关旧；253-257 断线重连 | EventSource 不叠加 | 低 |
| Store livePoll/liveTimer | store.js:994 setInterval 5s；932-936 clearTimeout | 单例 | 低 |
| 更新面板轮询 | update.js:453(2s)/559(30min)；112/116/127 3s AbortController 均清理 | 单例，超时清理完整 | 低 |
| Backup 快照 | backup.js:99/102 setInterval 无 clear；105 visibilitychange 无移除；88-90 签名护栏 | 单例 | 低 |
| 防休眠线程 | power.rs:8-31 每 30s SetThreadExecutionState 无限循环 | 进程生命周期，退出即止；但阻止自然睡眠 | 低 |

**无法静态测量（NOT_RUN）**：冷启动时间、首屏渲染、CPU/GPU/内存曲线、真实 DOM 节点/监听器计数。关键事实：mount.js:17 在 navigator.webdriver 为真时直接 return，**所有 e2e/soak 都不经过 WebGL 路径**，GPU 性能从未被自动化验证。

## 2. 长时间运行测试现状

| 项 | 证据 | 判定 |
|---|---|---|
| "12 小时" soak | soak.spec.js:8 名"连开 12 小时"，但 :9 setTimeout(180_000) + :18-19 clock.fastForward(30min)×24 | **虚拟快进 3 分钟，非真实 12 小时** |
| 假时钟 | helpers.js:48 page.clock.install；56-57 注释确认页内定时器/Raf 不走 | 定时器行为被冻结，不能测泄漏 |
| 采样维度 | soak.spec.js:20-25 仅 clock/band/nodes；41 断言节点<1.5× | 无内存/CPU/GPU/监听器计数 |
| 1h/8h/24h 真实脚本 | 无 | **NOT_RUN/不存在** |
| 休眠唤醒 | 无脚本；power.rs 主动阻止睡眠 | NOT_RUN/BLOCKED |
| 多页面切换 | 无脚本；soak 只一个 page | NOT_RUN/不存在 |
| 采样脚本 | mem-curve.ps1:23-30 每 60s Get-Process WorkingSet64；25 正则 `chrome\|msedge\|python` | **进程名不匹配桌面版** classbeat.exe/classbeat-server.exe，会采到空数据 |
| 是否真实执行过 | test-results/playwright-report/.last-run.json 均不存在 | 无法证明，NOT_RUN |
| 连续 3 天验收 | desktop/docs/06:75 D8 条目 | 仅条目，无脚本 |

**现场采样方案**：① mem-curve.ps1 进程正则加 classbeat|classbeat-server；② PerfMon 计数器 Process\Working Set-Private、Handle Count 选 classbeat/classbeat-server；③ 1h/8h/24h 用 PowerShell while+Start-Sleep 写 CSV；④ 休眠唤醒后记录时钟追平/SSE 重连/花谷恢复/端口可达；⑤ 反复切编辑/配置/规则页 N 次记录节点数与内存；⑥ 任务管理器 GPU 引擎占用对比关动效前后；⑦ 远程调试 getEventListeners 计数。

## 3. 安装包验证

| 项 | 证据 | 判定 |
|---|---|---|
| 触发 | release.yml:17-18 tags:["v*"] + workflow_dispatch（任意分支 tag 均可触发） | 确认 |
| 签名密钥守卫 | release.yml:58-67 空 key exit 1 | 确认 |
| minisign 更新签名 | release.yml:89-92；make_latest.rs:29-45 缺 .sig 失败 | 确认 |
| Authenticode | 05-构建与发布.md:10,231 要求；release.yml 全文无 signtool | **缺口：文档要求未落地** |
| 版本一致性 | tauri.conf.json:4、三个 Cargo.toml:3、package.json:4、app/version.js:7 全 0.5.39；verify.rs:412-437；release.yml:151,173-174 | 确认 |
| 发布前自检 | release.yml:139-189 清单版本/tag 地址/加速域名/文件/.sig/ProductVersion/包体/单文件版 6+ 项 | 确认（设计完整） |
| perUser 安装 | tauri.conf.json:43 currentUser；hooks.nsh:270,274 HKCU | 确认 |
| 卸载 | hooks.nsh:368-430 问数据去留/停进程/删注册/删快捷方式/静默默认保留 | 确认 |
| 数据保留 | hooks.nsh:22 CB_DATA；迁移仅补缺失；卸载默认 keep；POSTUNINSTALL 兜底 | 确认 |
| 旧版清场 | hooks.nsh:137-169 + stop-legacy.ps1:35-64 精确匹配；taskkill 兜底；占用检查 | 确认 |
| 发布后回读 | release.yml:224-244 加速域名 latest.json 6 次非阻断 | 确认 |
| MSI 产物 | tauri.conf.json:21-24 构建 nsis+msi；release.yml:198 上传 artifact，但 :211-218 Release 只挂 setup.exe/.sig/latest.json/single.html | **缺口：MSI 构建未发布** |
| 本地 release/ 目录 | 仅 0.5.24 陈旧 untracked 产物 | 陈旧留痕，非发布源 |
| 实际安装/卸载/权限/杀软 | 静态配置 | NOT_RUN |

## 4. 更新与回滚链路

| 环节 | 证据 | 判定 |
|---|---|---|
| 更新源 | tauri.conf.json:57-61 三端点；update.rs:286-287 MANIFEST_URL=releases/latest/download/latest.json；310-329 支持 update-source.txt 覆盖 | 确认（文档 05:191-194 称"只剩一条 GitHub"与配置不符） |
| 版本比较 | update.rs:448 委托 tauri-plugin-updater | 确认（静态不可细查） |
| 签名验证 | pubkey；update.rs:481 注释；make_latest.rs:29-45 | 确认 |
| 下载失败 | update.rs:482-508 逐镜像尝试；510 全失败报错；393-411 拒绝非 GitHub 起点 | 确认 |
| 防缓存 | update.rs:331-372 cb= 分钟级 | 确认 |
| 安装前准备 | update.rs:437-445 停服务 + destroy 单实例锁 | 确认 |
| 安装 | update.rs:522-524 passive | 确认 |
| **更新后健康检查** | **无代码**；05-构建与发布.md:187 声称有；README.md:26、CHANGELOG.md:746 声称自动回滚 | **缺口/文档夸大** |
| **自动回滚** | **无**；仅 update.rs:509-517,528-548 keep_installer 保存本次新包，注释明说"人工回滚" | **缺口** |
| 离线更新 | 无入口；需联网；本地留底仅支持人工重装 | 缺口 |
| 静默检查 | lib.rs:124 启动 120s 后 check_quiet_after；update.rs:36-48 只记日志 | 确认 |
| 前端更新面板 | update.js:107-130(3s)、451-456(2s)、543-562(30min)、16 GitHub 兜底；面板不执行安装 | 确认 |

缺口汇总：G1 无更新后健康检查；G2 无自动回滚（文档声称有）；G3 无离线更新；G4 更新源文档与配置不符；G5 Authenticode 要求未落地；G6 MSI 构建未发布；G7 keep_installer 保存的是本次新包，"留着上一版"表述需澄清。

## 5. 版本隔离现状评估

**现状**：main 与 tag v0.5.39 同指向 d9f9bf2；本地多个 feat/* 分支；CI 仅 main push/PR/手动触发；release.yml 对任意 v* tag 触发，仅 --verify-tag，**无"tag 必须来自 main/stable"守卫**；所有更新端点指向同一个 latest.json，make_latest.rs 生成单平台单版本单签名清单，无 channel 字段；无 stable/competition 分支，仓库全文无"比赛"字样。

**隔离缺口**：
- I1 比赛版覆盖生产更新清单风险：**存在（高）**——任意分支打 v* tag 即发布到同一 latest Release 并覆盖 latest.json，全部生产客户端下次检查升到该包。
- I2 无 stable/main/competition 三通道，无法让比赛机只收比赛版、生产机只收稳定版。
- I3 latest.json 单通道事实：一个 version/url/signature，无法并存两版本。
- I4 tag/branch protection 设置本地无法确认，需 GitHub 平台确认。
- I5 当前工作树在 feat 分支且有未跟踪文件，verify.rs:406-409 用 git HEAD 写 build 号，从该状态打 tag 会带入不一致 build 号。

**建议（本轮不实施）**：① 建立 stable/competition/main 分支策略，release.yml 增加 tag 提交必须属于稳定分支的断言（git merge-base --is-ancestor 或校验 base_ref）；② 通道隔离：比赛版独立 tag 前缀（c-v*）+ 独立 Release + 独立清单（latest-competition.json），经 update-source.txt 或编译期端点分流；③ GitHub 设 tag protection rule + branch protection；④ release.yml 发布前自检增加"tag 属于稳定分支"一条。

## 6. 本环境可确认 vs 需真机确认

- 可确认：定时器/监听器配对、版本全线一致 0.5.39、soak 用 fastForward、mem-curve 进程正则不含桌面进程名、无 test-results、分支/tag 指向、release.yml 触发条件、latest.json 单通道结构。
- 需真机：启动/CPU/GPU/内存、1h/8h/24h、休眠唤醒、多页面切换、安装卸载权限杀软、更新下载验签安装重启回滚、花谷满帧 GPU、GitHub tag/branch protection。
