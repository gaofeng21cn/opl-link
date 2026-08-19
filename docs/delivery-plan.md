# 交付计划

Owner: `opl-link`（iOS delivery）
State: local conversation client and Link Service baseline verified; external live carriers remain unconfigured

## 当前基线

OPL Link 已形成可构建、可测试的 iOS source baseline：产品模型和 UI 以 Codex canonical
conversation/thread 为核心，主导航只有“对话”和“设置”；列表、搜索、新建、详情、发送、停止、审批、
刷新、配对和撤销均通过同一个 desktop-authoritative 链路。客户端只缓存加密的只读 projection 与草稿，
不拥有第二份 history、离线命令队列或任务控制面。

provider-neutral transport、E2EE envelope、Keychain/storage、deterministic fake service/transport 和官方
Tencent IM iOS SDK source 已存在。`canonical_task.*`、`task.snapshot`、`task.list_snapshot` 与 payload
`task`/`tasks` 仅是 `opl_remote_transport.v1` adapter 兼容值；产品 model、SwiftUI 和新写入的本地
projection 均使用 conversation 语义。

本地 source、合同、Simulator unit/UI test、Link Service focused tests 和 deterministic demo 只能证明源码实现。Tencent app
credentials、真实 Service/Shell pair、Apple 签名、TestFlight 安装和 App Store 发布均尚未配置或证明，
不能由本地门禁代替。

## Gate 1：真实 Tencent 配置

为 Link Service 的 Tencent adapter 配置受控测试 application、iOS/desktop pair-specific identity、短时 UserSig
和 C2C custom encrypted messages。SecretKey 只存在于 Service owner 的受保护运行环境，不能进入
iOS、desktop binary、仓库或日志。

验收以 Link Service 与 Tencent owner readback 为准：账号创建与删除、登录、消息投递、UserSig 刷新、重复/乱序消息、
断网恢复、未知发送终态和 revoke 后拒绝重连均符合合同；provider history 不参与 canonical
conversation read。

## Gate 2：跨仓 live pair

使用 canonical Link Service、Framework-hosted `opl-link-desktop-connector` Package 和 OPL Link client，在一台真实 desktop 与一台
iPhone 上完成邀请、扫码或完整配对内容粘贴、认证短语、桌面确认、首次同步、新建/打开对话、发送、
流式输出、停止、审批和撤销。

验收要求三方 canonical `main` 与目标运行环境同时可回读。任一仓的 mock、单元测试或 provider 登录
成功都不能单独证明跨端链路完成；撤销后还必须确认 UserSig 禁发、双方下线、Tencent identities 删除
并由 Link Service 释放 pair seat。

## Gate 3：TestFlight Beta

预留 Apple bundle identifier、签名与 App Store Connect 记录，先通过邀请制 TestFlight 验证真实设备
前后台恢复、移动/联通/电信与 Wi-Fi 切换、通知拒绝、换机、升级、seat 回收、崩溃和隐私日志。
TestFlight 只负责软件分发，用户准入与 40 active pair seats 继续由 Link Service invitation/seat 管理。

验收包括 exact build/TestFlight readback、真实腾讯 quota/账号 readback、三网 smoke、撤销后无法重连、
Review sandbox 可完成完整流程，以及隐私文案与真实 payload/retention 一致。

## Gate 4：App Store carrier

App 可以公开上架和被发现；未获邀请或达到 active pair seat 上限时不能创建新 pair。35 席触发运营
预警，40 席停止新配对；现有 pair 在配额告警时继续工作，除非 provider 实际拒绝服务。公开发布前
重新核验腾讯体验版配额、App Review 和数据政策。

验收以公开 App Store 页面、production APNs/Tencent 配置、邀请与 Review 路径、Link Service seat ledger、
监控告警、支持/撤销流程和 exact public build 的 owner-authoritative readback 为准。

## Ably 切换门槛

只有真实监控证明腾讯的硬配额、成本、可靠性、海外可达性或产品能力不再满足用户时才启动切换。
届时实现一个符合现有 `RemoteTransport` contract suite 的 Ably adapter，在独立 cohort 验证后切换
单一 production provider，并要求既有 pair 明确重新配对。当前不维护双 SDK、双写、message mirror
或运行时自动 fallback。

## 当前未完成项

- OPL Link：真实 Tencent credentials/provider readback、真实跨端设备 QA、Apple 签名与 carrier。
- Link Service：真实 Tencent application/Secret 配置、identity deletion/absence 与服务运行证据。
- Desktop Connector：实现 `packages/opl-link-desktop-connector`，从 Shell 迁出 provider/pairing 业务逻辑，
  通过 OPL Framework 唯一 Cordis Host 动态投影 `channel_access`，再完成真实 provider 配置下的
  installed/runtime pair readback。
- External：Tencent application、Apple namespace、APNs、TestFlight 与 App Store。
