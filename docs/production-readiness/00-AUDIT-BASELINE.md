# PRR-01 · 00 生产版本冻结基线

> 审计轮次：第一轮（只读审计，先审计后整改）
> 审计时间：2026-12-07（北京时间）
> 基线状态：**以 v0.5.39 为生产候选冻结线**
> 本轮边界：不改生产业务源码、不发版、不操作真实教室设备、不部署远程数据采集

## 0.1 冻结基线的确定

| 项 | 值 |
|---|---|
| 生产候选版本 | v0.5.39（版本维护版，功能与 v0.5.38 一致，无界面变化） |
| 基线 Commit SHA | `d9f9bf2946df9af4340a52659f1794b4c2cc5011` |
| 基线分支 | `main`（已快进到该提交，与 tag 一致） |
| 基线 Tag | `v0.5.39`（tag object `105b8bad647394b8d354c98e3edbdf016acbde22`） |
| 上一功能版 | v0.5.38（提交 `7e1513c6516581e21f2a531caa707ac08ace7ecb`，历史快照恢复 + 手机只读查看） |
| 版本号分布 | `app/version.js:7`、`desktop/src-tauri/tauri.conf.json:4`、三个 `Cargo.toml:3`、`desktop/package.json:4`、`desktop/package-lock.json` 全部为 `0.5.39`（已逐项核验一致） |

**重要事实（如实记录）**：在本轮 PRR-01 审计指令到达前，依据用户上一条明确指令（"commit 且 push，发新版"），已推送 v0.5.39 的版本维护提交与 tag 并完成 Release。该动作发生在审计启动前，不属于本轮审计行为。本轮审计中，用户再次明确确认"把 0.5.39 release 做完"，并将 `main` 快进到该提交，使主干与 tag 一致。

## 0.2 发布链路状态（审计时可核查证据）

| 项 | 状态 | 证据 |
|---|---|---|
| Release 工作流 | 47675268315 `success`（2026-12-06T16:52:13Z 完成，约 4 分钟） | GitHub Actions API |
| GitHub Release | `v0.5.39` 已发布（2026-12-06T16:52:07Z） | GitHub Releases API |
| Release 资产 | 4 个：安装包 3,109,000 B、单文件版 1,444,161 B、签名 440 B、latest.json 943 B | 同上 |
| latest.json（GitHub 原地址） | `version=0.5.39`，`pub_date=2026-12-06T16:51:59Z`，url 指向 ghfast.top 安装包，signature 长度 440 | `curl releases/latest/download/latest.json` |
| latest.json（加速域名） | `version=0.5.39`，url 一致 | `curl ghfast.top/...` |
| 安装包可达 | HTTP 200，size=3,109,000 | `curl -o /dev/null` |
| CI（main） | 47673765205 `success`（v0.5.38 时点；v0.5.39 为纯版本号变更，无 CI main 推送触发记录，见 0.3） | Actions API |
| Smoke（main） | 47673765282 `success`（同上） | Actions API |

## 0.3 版本/提交关系核对

```
feat/conditional-tip-rules ──┐
main ────────────────────────┼──> d9f9bf2 (v0.5.39, chore: 版本维护)
tag v0.5.39 ─────────────────┘
        │
        └─ parent: 7e1513c (v0.5.38, feat: 历史快照可恢复 + 手机只读查看)
```

- 审计开始时 `origin/main` 停在 `7e1513c`（v0.5.38），v0.5.39 的提交与 tag 仅在 feature 分支上——**主干与最新 tag 不一致**。经用户确认后已快进修复，现 `origin/main = d9f9bf2`。
- v0.5.39 为纯版本号变更（11 文件、15 增 11 删），无功能改动，因此没有独立的 CI main 推送触发；发布前自检由 `release.yml` 的"更新链路自检（发布前）"承担，该步在 Release job 内执行并通过。

## 0.4 构建环境与依赖

| 项 | 值/状态 |
|---|---|
| 前端运行时 | Node v24.13.0（本环境实测） |
| 桌面壳 | Tauri 2（`tauri.conf.json` schema 2） |
| 服务端 | Rust（desktop/server-rs），0.5.0 起替代 Python 服务 |
| 构建工具 | Rust（desktop/tools-rs），负责 stage / verify / make-latest / single |
| 更新签名 | minisign，pubkey 在 `tauri.conf.json:62`，私钥为仓库 Secret |
| 安装包签名 | Authenticode：文档要求，**release.yml 未落地**（见 09 报告缺口 G5） |
| 本地残留产物 | `release/` 仅存 0.5.24 陈旧安装包（untracked，非发布源） |

## 0.5 本轮测试用例与执行环境

- 本环境：OpenHarmony 容器，无 Windows 桌面、无 WebView2、无 GPU、无浏览器真机。
- 已实际执行：`tools/test_*.js` 共 20 项全通过；`check_p1.py` / `test_calendar.py` / `test_variants.py` 共 3 项通过（详见 `10-TEST-MATRIX.md`）。
- 未执行：所有 e2e、真机 A~E 验收、长时运行、性能测量（状态 NOT_RUN / BLOCKED）。
- 所有 PASS 均有输出证据；所有 NOT_RUN 均标注原因。

## 0.6 已知问题清单来源

见 `13-ISSUE-REGISTER.md`。历史声明的已知问题（docs/UI自检流程.md 的 H-01~H-77、desktop/docs/08、10）已逐条对照当前源码，区分"已修复/仍存在/需真机"。

## 0.7 冻结候选结论

v0.5.39 可作为**功能冻结基线**（它只是 v0.5.38 的版本号维护版，功能集一致）。但"适合冻结"不等于"适合批量部署"——后者受 `12-FINAL-READINESS-REPORT.md` 的门禁结论约束。

本轮审计发现多项**上线阻断级**问题（局域网无鉴权暴露学生名册、核心业务规则静默错误、服务重启状态机缺陷等），因此冻结基线的建立与部署许可是两件事，不得混同。
