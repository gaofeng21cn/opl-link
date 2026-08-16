# OPL Link

OPL Link 是 One Person Lab 的原生 iOS 远程伴侣。它连接用户自己电脑上正在运行的
OPL App，显示桌面 canonical task projection，并提交少量明确允许的操作；它不在
iPhone 上运行 OPL runtime，也不建立第二份任务历史或云端工作台。

当前仓库已包含 iOS 17+ Xcode 工程、SwiftUI source、provider-neutral transport、E2EE
envelope、Keychain/storage、配对与撤销流程，以及 unit/UI tests。deterministic fake
transport 已在 Simulator 验证真实 UI action 到加密 request/event 的纵向链路，官方 Tencent IM
iOS SDK source 也已接入 CocoaPods workspace；这不等于 Cloud broker、Tencent app credentials、
live provider readback、桌面 connector、签名、TestFlight 或 App Store 已配置。跨端产品真相继续由
`one-person-lab-app/contracts/app-remote-companion.json` 持有。

## 当前决定

- App Store 与主屏名称均为 **OPL Link**，应用内母品牌为 **One Person Lab**。
- 首发 transport 是腾讯云 IM 体验版；生产只运行一个 provider adapter。
- `opl_remote_transport.v1`、E2EE envelope、配对生命周期和动作语义保持 provider-neutral。
- Ably 是后续替换候选，不在 MVP 中双写、自动 fallback 或同步实现第二条生产路径。
- App 可公开上架；邀请资格和 Cloud broker 的 active pair seat 才是准入边界。TestFlight
  只承担 Beta 分发，不承担长期容量控制。

## 仓库边界

本仓拥有 iOS source、SwiftUI 页面与状态、客户端加密存储、transport adapter API、
iOS 测试、签名和 App Store/TestFlight carrier。它不拥有桌面 connector、Codex runtime、
Cloud 邀请/席位账本、腾讯账号管理或跨端产品动作清单。

从以下文档开始：

- [产品体验](docs/product.md)
- [系统架构](docs/architecture.md)
- [交付计划](docs/delivery-plan.md)

机器边界位于 [`contracts/`](contracts/)。运行 `npm test` 可检查 JSON 可解析性、合同间的
确定性引用、仓内链接和明显 secret 泄漏；它不裁决 Markdown 的产品语义，也不证明任何
运行时、云端或发布状态。
