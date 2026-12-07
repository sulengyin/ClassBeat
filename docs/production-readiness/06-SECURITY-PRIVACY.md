# PRR-01 · 06 网络安全与隐私专项审计

> 本轮只读审计，未进行任何网络扫描或攻击。
> **总体判定：网络边界安全基本缺失——无认证、无授权、无班级隔离、CORS 全开、部分写接口无来源校验。多项已确认缺陷，属上线阻断。**

## 1. 网络通信清单

| 组件 | 用途 | 目标 | 发送数据 | 认证 | 断网影响 |
|---|---|---|---|---|---|
| remote.js:51-54 pingAt | 端口探测 | 127.0.0.1:8765~8774 | 无 | 无 | 静默降级 |
| remote.js:116-124 retract | 撤回 | HUB/api/retract | 无 | 无 | 静默失败 |
| remote.js:129-142 syncClock | 校时 | HUB/api/time | 无 | 无 | 用系统时间 |
| remote.js:171-205 pullConfig | 15s 拉配置 | HUB/api/config/remote | 无 | 无 | 用本机配置 |
| remote.js:229-258 connect | SSE | HUB/api/stream | 无 | 无 | 无消息屏照常 |
| remote.js:262-282 probe | 取 LAN 地址画二维码 | HUB/api/ping | 无 | 无 | 不画二维码 |
| update.js:107-130 check | 30min 更新检查 | 同源 /api/update | 无 | 无 | 静默 |
| ai.js:294,422,543,632,737 | AI | 默认 api.deepseek.com（ai.js:27） | 匿名意见+Bearer 密钥 | BYOK | 本地兜底 |
| main.rs:46,203 | 服务监听 | **0.0.0.0:8765** | — | **无** | — |
| server.rs:78-87 | 壳拉起服务 | 显式 --host 0.0.0.0 | — | 无 | — |
| update.rs:413-525 | Tauri 更新器 | ghfast/gh-proxy/GitHub | 无个人信息 | minisign 验签 | 大屏照常用 |

**核心节律离线能力：PASS**。`app/rhythm.js`、`runtime.js`、`clock.js`、`engine/` 中 fetch 出现 0 次；所有网络失败路径安静降级（remote.js:1-5 设计原则"服务不在=和没有它一样"）。

## 2. 多班级隔离评估

### 四种概念区分

| 概念 | 实现 | 证据 | 判定 |
|---|---|---|---|
| 防误触 | 前端口算小数除法验证码（3 错锁 60s）+ 紧急消息 armed 二次确认 | store.js:653-702；edit.js:175-199；phone.html:330,413-417 | 仅 UI 防误触，**不是认证** |
| 身份认证 | **完全不存在**（无账号/口令/token/设备绑定，二维码是纯 URL） | phoneui.js:56-72；server-rs 全目录 grep auth 无结果 | **已确认缺陷** |
| 访问授权 | 仅粗粒度 loopback 网络来源检查，且未覆盖全部写接口；CORS * 可使其失效 | routes.rs:83-92,148,354；resp.rs:9-11 | **已确认缺陷** |
| 班级隔离 | 无；/api/ping 的 class 仅标题展示，不参与授权 | routes.rs:170-204 | **已确认缺陷** |

### 未授权可达路径（均无需凭据）

- A1 `POST /api/messages`：任意局域网设备推全班消息（routes.rs:561-589 无 loopback）。
- A2 `POST /api/retract`：任意设备撤回（routes.rs:373-379 无 loopback）。
- A3 `POST /api/config/live`：任意设备整份覆盖权威配置（含名册），15s 内大屏采纳（routes.rs:414-438）。
- A4/A5 `POST /api/config/remote[/patch]`：任意设备投递配置，大屏 15s 内拉取 importAll（routes.rs:463-497）。
- A6 `GET /api/config/live`：任意设备读取完整配置含学生真名（routes.rs:268-278）。
- A7 `GET /api/stream`/`/api/messages`：任意设备实时/历史读教师通知。
- A8 **任意网站 + 浏览器（CORS *）**：教师浏览恶意网页即可读写所有接口，包括有 loopback 检查的 /api/screen/exit、/api/config/snapshot、/api/update/restart——浏览器本身来自 127.0.0.1，loopback 检查通过（resp.rs:9-11,18-20；routes.rs:58,356-371,440-461,499-542）。

A1~A7 为已确认缺陷；A8 代码层已确认，端到端利用需真机。

## 3. 应用安全审计

| 接口/机制 | 防护 | 缺口 | 判定 |
|---|---|---|---|
| 服务监听 | 可 --host 覆盖 | main.rs:46 默认 0.0.0.0；server.rs:80-81 显式 0.0.0.0，全县网可达 | **已确认缺陷** |
| CORS | OPTIONS 204 | resp.rs:9-11,18-20 Access-Control-Allow-Origin:* 允许 POST+Content-Type | **已确认缺陷** |
| CSRF | 无 token/Referer 校验 | 配合 CORS*，loopback 检查对浏览器无效 | **已确认缺陷** |
| loopback 覆盖（写） | screen/*、class-rules、config/snapshot、config/remote/ack、update/* 有 | **缺失**：retract(373-379)、config/live(414-438)、config/remote(463-479)、remote/patch(481-497)、messages(561-589) | **已确认缺陷** |
| loopback 覆盖（读） | config/backup*、config/remote GET 有 | **缺失**：config/live(268-278)、config/remote/state(326-331)、stream(332-334) | **已确认缺陷** |
| 输入校验 | 消息 60 字/level 白名单/minutes 0-180/forWhom 白名单（messages.rs:9-15,91-115）；配置 format/valid_patch 形状 | config/live 仅校验顶层对象无深度 schema（routes.rs:418-427） | 部分，疑似 |
| 并发控制 | live.rs:24-25,96-105 rev 乐观锁 | 攻击者可先 GET rev 再带正确 baseRev 写入，乐观锁不防越权 | 并发本身无问题 |
| 请求大小 | BODY_MAX=8MB、BACKUP_MAX=512KB、MESSAGE_MAX=4096（routes.rs:25-29,565-571,592-597） | — | 无问题 |
| 频率限制 | 无 | routes.rs 无任何写接口限流 | **已确认缺陷** |
| XSS | 手机端消息/配置全 textContent；innerHTML 仅静态或清空 | 501 错误页 method 原样插入 HTML 未转义（resp.rs:75-99,86） | 数据路径无问题；501 疑似 |
| 路径遍历 /app/* | trim_start_matches('/')+abspath()+starts_with（routes.rs:338-340,679-685） | 不解析符号链接（util.rs:50-53） | 词法穿越无问题；符号链接需真机 |
| Tauri IPC | capabilities/default.json:5-11 仅 core:default + 回环 remote.urls；8 个命令无高危（lib.rs:128-137） | — | 无问题 |
| CSP | tauri.conf.json:16 csp:null | 依赖 Tauri 自身隔离 | 疑似需真机 |
| 更新签名 | pubkey（tauri.conf.json:62）；update.rs:481 注释 download() 内验签；make_latest.rs:29-45 缺 .sig 失败；update.rs:393-411 拒绝非 GitHub 起点 | 源前缀可由可写 update-source.txt 改，但签名仍强制 | 无问题 |

## 4. 隐私风险确认

| 项 | 结论 | 证据 |
|---|---|---|
| **真实学生名册经 /api/config/live 暴露** | **已确认缺陷（高危）**：exportAll 将 students{id,name,active} 写进 config（store.js:1329-1349,249-271），POST 到 /api/config/live（store.js:967-972），GET 无 loopback/脱敏/鉴权直接回整份（routes.rs:268-278），服务 0.0.0.0 → 任意同网段设备 + 恶意网页可读 | routes.rs:268-278；store.js:1329-1349；resp.rs:9-11 |
| 手机端配置编辑 | UI 走白名单 /api/config/remote/state（仅 meta/timetable/schedule/texts/phrases，backup.rs:185-231，注释"名册一律不出服务"），但攻击者可绕过 UI 直接请求 /api/config/live | phone.html:851-876；backup.rs:185-231 |
| 学生信息写日志 | **无问题**：AppState.log 只记启动/地址/损坏提示（state.rs:219-230）；server-rs grep students 无结果 | state.rs:219-230 |
| AI 密钥进前端/安装包/导出 | **无问题**：仅 localStorage classrules.ai.key（ai.js:18-23,44-57），导出不含（store.js:1340-1349），无硬编码 sk- 密钥 | ai.js:18-23；store.js:1329-1349 |
| AI 密钥出站 | 以 Bearer 发往教师配置端点（ai.js:168,372,484,594,678），端点可任意改（ai.js:84-88），填恶意地址则密钥外泄 | 需真机/低风险 |
| AI 请求含个人信息 | buildRequest 只发匿名意见文本（ai.js:143-155），系统提示词要求不出现姓名（ai.js:140,351,452,583），但**无技术性姓名过滤**——学生若自己写名字会原文发送 | 疑似 |
| 不同班级交叉暴露 | **已确认缺陷**：协议无班级身份字段，0.0.0.0 使同网段任意设备访问每个教室实例 | routes.rs:170-204,46 |

## 5. 本环境可确认 vs 需真机确认

- 可确认：0.0.0.0 监听、CORS 全开、5 个写接口无 loopback、config/live GET 无脱敏、二维码纯 URL、验证码非认证、核心节律零网络依赖、AI 密钥仅 localStorage 不进导出、更新验签、日志不写学生姓名、textContent 无数据型 XSS、请求大小硬限、/app/* 词法防护。
- 需真机：浏览器端到端 CORS/CSRF 利用、Windows 防火墙实际暴露面、多班级串扰实测、历史二维码 IP 变更行为、DNS rebinding/本地恶意进程伪造 ping、符号链接逃逸、AI 恶意端点、更新验签端到端、CSP null 实际影响、501 method 反射 XSS。

**修复优先级建议（本轮不实施）**：
1. P0：关闭 /api/config/live 的局域网读写（加 loopback + 脱敏 students），服务默认改 127.0.0.1。
2. P0：CORS 改严格同源 + 带 token 的 CSRF 防护。
3. P1：补齐 5 个写接口的 loopback/鉴权；消息接口加频率限制。
4. P1：引入班级 ID 与访问令牌，分离"防误触"与"认证授权"。
