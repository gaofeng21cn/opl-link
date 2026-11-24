# OPL Link 交付边界

本仓交付原生 iOS / iPadOS 客户端（`OPLLink` + `LinkCore`）及一体化的托管
Node Relay / coturn 服务镜像（`service/`），并通过跨端合同与 `opl-studio`、
`one-person-lab-app` 保持协同。Apple TestFlight / App Store 发布与实例公网
部署保持各自独立权限。

## 核心源码范围

- **桌面协同**：同一 OPL Gateway 账号免扫码自动连接在线电脑，聚合「全部电脑」或
  按单台筛选继续同一 `threadId` 对话（保留扫码/粘贴配对作为备用入口），支持文字、
  最多 5 个（单个 <=10 MiB）照片/文件附件、中途补充要求与停止、底部单次审批与
  结构化问题、工作区文件分段下载 / QuickLook / 分享。
- **传输协议**：固定 DSH Remote v1（`LAN/P2P -> TURN -> WSS Relay` 自适应选择，
  `Noise_IK_25519_ChaChaPoly_SHA256`、`clatterjs` 互通），128 KiB 托管分片上传与
  `If-Match` 512 KiB 范围下载，断网保留本地受保护草稿并禁止自动重放未知 mutation。
- **可选手机能力**：受 `one-person-lab-app/contracts/app-remote-companion-extensions.json`
  约束，默认关闭，每次显式选择并作为当前消息受限上下文发出后立即清除（不全局注册工具）。

## 独立验证层级（各自证明，互不替代）

| 层次 | 权威验证入口与证明范围 |
| --- | --- |
| 客户端核心 & 合同 | `npm test` 验证必需资源、本地文档链接、Relay/Noise/RTCH 帧解码与 `LinkCore` 状态边界 |
| 托管 Relay 服务 | `npm run check --prefix service && npm test --prefix service && npm run build --prefix service` 校验账户隔离、`account/*` / `invitations` / `enroll` / `devices` API 与 GRANT 控制 |
| 一体化服务镜像 | `.github/workflows/link-service.yml` 发布 `ghcr.io/gaofeng21cn/opl-link-service` immutable digest 与 provenance receipt |
| 公网基础设施 | `opl-instance-medopl` 运行 `service/scripts/qualify-public.mjs` 验证真实公网 WSS、Noise、双账号隔离、撤销与 TURN |
| 原生模拟器 / 真机 | Xcode 未签名模拟器构建及 iPhone / iPhone Duo / iPad UI 测试覆盖排版、键盘、横竖屏与折叠连续性；真机业务及 TestFlight 需独立安装回读 |
