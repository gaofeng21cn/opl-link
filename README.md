# OPL Link

OPL Link 是 One Person Lab 的原生 iOS 对话连接器。它连接用户自己电脑上正在运行的
OPL App，显示并继续桌面 Codex 的 canonical conversation/thread；它不在 iPhone 上运行
OPL runtime，也不建立第二份 conversation history、云端工作台或任务控制面。

当前仓库已包含 iOS 17+ Xcode 工程、SwiftUI source、provider-neutral transport、E2EE
envelope、Keychain/storage、配对与撤销流程，以及 unit/UI tests。deterministic fake
transport 已在 Simulator 验证真实 UI action 到加密 request/event 的纵向链路，官方 Tencent IM
iOS SDK source 也已接入 CocoaPods workspace。产品 model、双页签 UI 和本地 projection 已统一为
conversation/thread 语义；`canonical_task.*`、`task.snapshot`、`task.list_snapshot` 与 payload
`task`/`tasks` 仅作为 `opl_remote_transport.v1` 兼容值保留在 adapter 边界。Cloud broker 与桌面
connector 已有 canonical source，但 Tencent app credentials、真实跨仓 pair、live provider readback、
签名、TestFlight 或 App Store 仍未配置或证明。跨端产品真相继续由
`one-person-lab-app/contracts/app-remote-companion.json` 持有，本仓合同补充 iOS 侧的 conversation
对象边界。

## 当前决定

- App Store 与主屏名称均为 **OPL Link**，应用内母品牌为 **One Person Lab**。
- 首发 transport 是腾讯云 IM 体验版；生产只运行一个 provider adapter。
- `opl_remote_transport.v1`、E2EE envelope、配对生命周期和动作语义保持 provider-neutral。
- Ably 是后续替换候选，不在 MVP 中双写、自动 fallback 或同步实现第二条生产路径。
- App 可公开上架；邀请资格和 Cloud broker 的 active pair seat 才是准入边界。TestFlight
  只承担 Beta 分发，不承担长期容量控制。
- `task` 只表示桌面对话元数据或虚拟分组，也可引用 OPL Flow、Ledger、Linear；OPL Link
  不管理 owner、deadline、dependency、stage 或 lifecycle。

## 仓库边界

本仓拥有 iOS source、SwiftUI 页面与状态、客户端加密存储、transport adapter API、
iOS 测试、签名和 App Store/TestFlight carrier。它不拥有桌面 connector、Codex runtime、
canonical conversation history、Cloud 邀请/席位账本、腾讯账号管理或跨端产品动作清单。

从以下文档开始：

- [产品体验](docs/product.md)
- [系统架构](docs/architecture.md)
- [交付计划](docs/delivery-plan.md)

机器边界位于 [`contracts/`](contracts/)。运行 `npm test` 可检查 JSON 可解析性、合同间的
确定性引用、conversation/task boundary 字段、仓内链接和明显 secret 泄漏；它不裁决 Markdown 的产品语义，也不证明任何
运行时、云端或发布状态。
