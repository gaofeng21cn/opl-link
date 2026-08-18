<p align="center">
  <img src="assets/branding/opl-link-logo.png" alt="OPL Link logo" width="144" />
</p>

<h1 align="center">OPL Link</h1>

<p align="center"><strong>把 iPhone 安全连接到电脑上正在运行的 OPL App</strong></p>
<p align="center">随时查看和继续桌面 Codex 对话，而不在手机上复制一套 OPL runtime、历史记录或任务控制面。</p>

<!--
Owner: `opl-link`
Purpose: `public_ios_product_entry`
State: `source_implemented_live_release_qualification_in_progress`
Machine boundary: Human-readable product entry. Current behavior and readiness come from contracts, source, tests, signed artifacts, provider readback, TestFlight/App Store Connect, and real-device network qualification.
-->

## 为什么需要 OPL Link

OPL App 和 Codex App 一样以对话驱动。用户离开电脑后，真正需要的不是在手机上再建一套工作台，
而是快速回到电脑上的 canonical conversation/thread：看进展、继续输入、停止当前 turn、处理允许的
审批，并在必要时撤销连接。

OPL Link 因此是一款原生 iOS 对话连接器，也可以理解为面向 OPL App 的定制化远程 WebUI：
手机提供适合小屏和移动网络的原生交互，电脑继续拥有 runtime、模型、权限、文件、Package 和完整
conversation history。`task` 只可能是桌面对话的元数据、虚拟分组或外部引用，不是由 OPL Link
管理的独立工作对象。

## 用户可以完成什么

- 使用桌面 OPL App 生成的一次性邀请完成扫码、12 位短码或完整配对内容粘贴，并核对两端认证短语。
- 查看、搜索、新建和打开电脑上的 Codex 对话。
- 继续发送文字、查看流式结果、停止当前 turn，并处理桌面明确投影的低/中影响审批。
- 在网络恢复或 App 回到前台后重新连接并刷新 canonical conversation；离线时只显示带时间戳的
  加密只读投影和本地草稿，不排队执行命令。
- 接收不包含对话文本、路径或审批内容的通用更新信号，并在打开 App 后拉取真实内容。
- 从任一端撤销配对，清除 iPhone 上的 pair material；再次使用必须重新邀请和配对。

OPL Link 不提供模型、权限、终端、文件系统、Package 生命周期或任务 owner/deadline/dependency/
stage 管理。这些能力继续留在桌面 OPL App、OPL Flow、OPL Ledger 或 Linear 等各自的 owner 中。

## 系统边界

| 组成 | 负责什么 | 不负责什么 |
| --- | --- | --- |
| **OPL Link on iPhone** | 原生对话 UI、加密只读投影、草稿、允许的远程动作、配对与撤销 | Codex runtime、第二份 history、离线命令队列 |
| **Tencent Cloud IM** | 传递端到端加密的 C2C envelope 和通用推送信号 | 明文对话、canonical history、产品动作执行 |
| **OPL Link Service** | 邀请、pair seat、短时 UserSig、provider identity 生命周期、revoke/reclaim | 对话内容、桌面状态、iPhone 本地密钥 |
| **Desktop OPL App** | canonical conversation readback、turn 执行、模型与权限、文件和 Package truth | 把业务 authority 交给云端 transport |

iPhone 和电脑都只向远端服务发起出站连接，因此用户电脑不需要公网 IP、端口转发、VPN、Tailscale
或局域网配置。业务内容在离开两端前加密；Tencent Cloud IM 和 OPL Link Service 不成为
conversation authority。

## 当前状态

仓库已包含 iOS 17+ SwiftUI 工程、独立 Go Link Service、对话列表与详情、扫码/短码/完整内容配对、撤销、E2EE envelope、Keychain 与受保护
projection、provider-neutral `RemoteTransport`、Tencent IM adapter、APNs 通用信号注册入口、
deterministic demo，以及 unit/UI tests。`canonical_task.*`、`task.snapshot`、`task.list_snapshot` 和
payload `task`/`tasks` 仅作为 `opl_remote_transport.v1` 的兼容值保留在 adapter 边界。

这些是源码与本地测试能力，不是发布完成证明。以下资格仍必须由真实外部 readback 闭合：

- 腾讯云 IM 应用、Secret、账号创建/删除、UserSig 刷新与真实消息投递；
- OPL Link Service 的运行实例，以及 iPhone 与桌面 OPL App 的实机配对和完整对话操作；
- production APNs 的前台、后台和终止态通用通知；
- exact signed build 的 TestFlight 上传、安装与版本/build 回读；
- 中国移动、中国联通、中国电信及 Wi-Fi 切换验证。

在这些证据完成前，本仓不得被描述为 Tencent live-ready、TestFlight-ready、App Store-ready 或
三网已通过。TestFlight 只承担 Beta 分发；用户准入和 40 个 active pair seats 由 Link Service
的 invitation 与 service-owned seat 状态管理。

## 开发与验证

生成 Xcode 工程并安装 Tencent IM SDK 依赖：

```bash
xcodegen generate
pod install
open OPLLink.xcworkspace
```

检查合同、仓内链接和 secret 边界：

```bash
npm test
```

本地合同或 Simulator 测试通过只证明对应 source 路径。签名、APNs、TestFlight、provider、service
运行状态和真实网络必须分别从 Apple、Tencent、Link Service、已安装构建和实机读取。

## 文档

- [产品体验](docs/product.md)
- [系统架构](docs/architecture.md)
- [交付与发布资格](docs/delivery-plan.md)
- [Link Service 运行与 wire](docs/service.md)
- [iOS client profile](contracts/opl-link-client-profile.json)
- [transport contract](contracts/opl-link-transport.json)
- [pairing client contract](contracts/opl-link-pairing-client.json)
