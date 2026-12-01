# OPL Link

始终用中文沟通。当前任务、产品合同与真实实现决定范围和事实。源码 SSOT 在远端 canonical main；本地测试、分支和模拟器不等同于发布。

## 端侧开发与维护优先级

- **P0 主战场 — Cloud 端（`web/` + `host/` + `service/`，公网入口 `https://remote.medopl.com` 与本机独立 Host）**：Cloud Web 部署后即时生效、迭代成本最低。所有新功能、体验优化、协议调整与问题修复**优先在 Cloud 端落地并第一时间上线验证**。
- **P1 次优先 — iOS / iPadOS（`Sources/OPLLink`、`Sources/LinkCore`）与 macOS 菜单栏（`Sources/OPLLinkMenuBar`）**：待 Cloud 端方案验证稳定后同步对齐体验与能力，按需打包 iOS TestFlight 或重装 `/Applications/OPL Link.app`。
- **P2 非日常维护 — Android（`gaofeng21cn/opl-link-android`）**：Android 非个人主力设备，仅服务少量外部用户需求，**不属于日常维护与同步发版范围**；默认不随日常改动跟进更新，仅在明确要求阶段性跨端对齐时集中同步与发包。

## Owner 边界

- `one-person-lab-app/contracts/app-remote-companion.json`、`app-remote-companion-wire.json` 与 `app-remote-companion-internet.json` 持有跨端产品、业务 wire 与互联网接入 authority。本仓同时持有独立多 Harness Host（`host/`）、Cloud Web 客户端与 BFF（`web/`）、`service/` 一体化 Relay/coturn 服务、macOS 菜单栏助手（`OPLLinkMenuBar`）以及原生 iOS / iPadOS 客户端。
- `opl-studio` 持有 `/api/link`、桌面配对设置与设备授权，并复用同一 `opl-codex-native` / Codex App Server。手机不启动 runtime、不另存历史真相、不管理模型凭据或 Package 生命周期。
- 当前路线复用固定 DSH Remote v1 WebRTC/Relay、Noise IK 与 loopback HTTP/SSE。`service/` 只持有账户隔离的传输身份、设备授权关系和密文中继；公网域名、证书、持久卷与部署由独立部署实例持有。用户在 OPL App 与 Link 登录同一 OPL Gateway 账号后，Link 分别连接在线电脑，并支持查看全部或筛选单台。扫码核对电脑是备用入口。原生客户端依服务器能力使用 LAN/P2P → TURN → WSS Relay，每次失败重建 connection/Noise；未知业务 mutation 禁止重播。旧 Connector、Ably、腾讯 IM、Worker 和 Go 服务只从 Git 历史追溯。

## 实现

- 主功能是远程操作电脑上的 OPL App。新增能力先明确用途、主功能影响、owner 和验收；可选扩展不得改变主链路默认行为。App 的 `contracts/app-remote-companion-extensions.json` 持有手机扩展 SSOT：模块默认关闭、当前请求显式选择、下一请求恢复关闭；配对、系统权限和来源均不单独授予使用权。Codex 动态工具入口未验证时使用 Link 的一次性原生上下文路径，不向普通对话全局注册手机工具。
- 最低 iOS 17，SwiftUI 原生交互。`project.yml` 是 XcodeGen 工程来源；更改后生成工程并提交锁定的 SwiftPM 版本。
- 每个异步回调绑定连接 epoch 和确切客户端，涉及会话时检查 thread selection。SSE 无 cursor 的 delta 触发 canonical reread，不能和恢复快照重复追加。
- 正常构建只接受系统信任 HTTPS，拒绝全部 redirect。Debug loopback HTTP 必须显式开关，不能扩展到普通 LAN。
- 凭据只进 Keychain；草稿/置顶使用受保护文件。无离线命令队列，未知 mutation 结果不自动重试。审批不扩大 owner 可用动作；文件允许前必须取得精确请求对应的完整可读 diff。
- 原生 WebRTC 使用锁定的持续维护运行时，只创建 DataChannel；ICE/NAT 由库持有，不增加音视频权限。路径证据来自实际 selected ICE candidate pair/Relay 密文字节，日志不含 IP、SDP 或 ICE 凭据。
- 保留系统 Dynamic Type、VoiceOver、浅深色和 iPad 分栏。设计参考用于体验，不代表复制第三方源码。
- Relay 固定复用 `service/vendor/dsh-remote/source.json` 标识的 MIT 上游原字节文件。Gateway token 仅向固定 OPL Gateway 核验，scope header 只做选路；每账户独立 Gateway/Store，客户端只授权给准确 Host。Relay 不持有会话明文、模型凭据或执行权限。
- 生产入口只接受 HTTPS origin；服务以 UID/GID 1000 运行，持久 secret 与账户数据由 Instance 管理。更新复用相同 secret 和持久卷；禁止用移动 tag、临时 secret 或多 writer 替代 immutable digest 与单 writer 部署。

## 文档与验证

`docs/product.md` 持有产品体验，`PRODUCT.md` 为入口；`DESIGN.md` 持有设计规则；`docs/architecture.md` 持有实现与同步；`docs/delivery-plan.md` 区分源码、模拟器、真实 Host、真机和分发。跨端合同链接原 owner，不复制平行 truth。

原生或 macOS 菜单栏改动运行 `npm test`、`swift test` 与相应未签名构建，改变交互时运行受影响 UI test 并查看实际截图。Host 改动运行 `npm test --prefix host && npm run build --prefix host`；Cloud Web 改动运行 `npm run check --prefix web && npm test --prefix web && npm run build --prefix web` 并部署验证线上入口 `https://remote.medopl.com`。Relay 改动运行 `npm run check --prefix service`、`npm test --prefix service` 与 `npm run build --prefix service`；容器变化验证真实运行入口。临时构建与结果放 `/tmp` 或机器缓存，不写入 Git。

原生 CI 只做源码测试和模拟器构建，不发布 Apple App。独立 `link-service.yml` 在 main 发布 Relay/coturn 单容器的 immutable 镜像、provenance 与 receipt；Instance 仅消费准确 digest 并负责部署和公网资格验证。服务镜像发布不构成 iOS、TestFlight、App Store 或桌面安装发布授权。对外 commit / PR / Issue 新文本使用英文。
