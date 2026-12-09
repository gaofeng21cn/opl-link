# OPL Link 交付与三仓职责边界

`OPL Link` 远端连接体系按端侧运行载体拆分为三个正交仓库，通过 `one-person-lab-app/contracts/app-remote-companion*.json` 契约协同：

| 仓库 | 对外产品名 | 核心交付面 | 部署与分发渠道 |
| --- | --- | --- | --- |
| **`gaofeng21cn/opl-link`（本仓）** | **OPL Link** | 三端同构 `web/` 核心 + `shared/` 契约、iOS 原生薄壳（`Sources/`）、Android 原生薄壳（`android/`，`base`）及单容器 Relay + coturn 服务（`service/`） | iOS TestFlight / Xcode、Android APK 发布（含 OTA `dl.medopl.com/link-releases/`）及 `opl-hub-hk` 托管统一入口 `https://link.medopl.com` |
| **`gaofeng21cn/opl-fleet-bridge`** | **OPL Fleet Bridge** | 电脑端多 Harness 守护进程（`modules/fleet-link/host/`）与 macOS 原生菜单栏伴侣（`OPLFleetBridgeKit`） | 签名公证通用 DMG、Homebrew Cask `opl-fleet-bridge` 及 Linux Node.js 24+ CLI |
| **`gaofeng21cn/opl-link-android`（已合并归档）** | **OPL Link** | 历史独立 Android 仓库，现已收敛至 `gaofeng21cn/opl-link`（`android/`）同构薄壳 | 新版从本仓发布 `v0.5.0+` |

## 核心源码范围（本仓）

- **跨电脑会话接力**：同一 OPL Gateway 账号免扫码自动发现并连接在线电脑，聚合「全部电脑」或按单台电脑与引擎（`Codex` / `Claude Code` / `AGY`）筛选继续同一 `threadId` 对话（保留 120 秒一次性二维码与粘贴配对备用入口），支持文字、最多 5 个（单个不超过 10 MiB）附件、运行中插话（`steer`）与停止、底部单次审批与结构化问答、工作区文件分段下载 / QuickLook / 分享。
- **端到端加密传输协议**：固定 DSH Remote v1（`LAN/P2P -> TURN -> WSS Relay` 自适应选路，`Noise_IK_25519_ChaChaPoly_SHA256`、`clatterjs` 互通），128 KiB 托管分片上传与 `If-Match` 512 KiB 范围下载，断网保留本地受保护草稿并禁止自动重放未知写入。
- **可选手机能力**：受 `one-person-lab-app/contracts/app-remote-companion-extensions.json` 约束，默认关闭，每次由用户在手机前台显式选择并作为单条消息受限上下文发出后立即清除，不注册全局桌面工具。

## 独立验证层级（各自证明，互不替代）

| 层次 | 权威验证入口与证明范围 |
| --- | --- |
| 本仓契约与客户端核心 | `npm test` 验证 JSON 语法、本地相对文档链接、必需原生与 Relay 资源，并运行 `LinkCore` 状态与安全边界单测（`swift test`） |
| Cloud Web BFF & UI | `npm run check --prefix web && npm test --prefix web && npm run build --prefix web` 校验类型、Relay E2EE 会话、目录投影与 CSP 合规产物 |
| 托管 Relay 服务 | `npm run check --prefix service && npm test --prefix service && npm run build --prefix service` 校验账户隔离、`account/*` / `invitations` / `enroll` / `devices` API 与 Host-grant 控制 |
| 一体化服务镜像 | `.github/workflows/link-service.yml` 构建发布 `ghcr.io/gaofeng21cn/opl-link-service` 不可变摘要镜像与 SLSA provenance |
| 公网基础设施 | 生产运维实例运行 `service/scripts/qualify-public.mjs` 验证 `https://link.medopl.com`（及过渡域名 `remote.medopl.com`）真实公网 WSS、Noise、双账号隔离、撤销与 TURN |
| 原生薄壳（iOS & Android） | Xcode 未签名模拟器构建验证 `OPLLink` 薄壳，Gradle `:app:testBaseDebugUnitTest :app:assembleBaseDebug` 与 `check-apk.py` 验证 Android 16KB 对齐、OTA 自更新及旧数据无损收编清理；真机权限与 TestFlight 独立回读 |
| 电脑端独立宿主与菜单栏 | 在 [`gaofeng21cn/opl-fleet-bridge`](https://github.com/gaofeng21cn/opl-fleet-bridge) 运行 `npm test --prefix modules/fleet-link/host` 与 `swift test` 验证多 Harness 路由与舰桥状态栏协同 |
