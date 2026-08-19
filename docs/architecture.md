# 系统架构

Owner: `opl-link`（iOS implementation architecture）
State: canonical conversation client boundary and deterministic path are verified; desktop Connector Package migration and live Link Service/provider path remain open

## 结论

OPL Link 是 desktop-authoritative 的薄客户端，核心对象是 Codex canonical conversation/thread。
当前仓库已有 canonical conversation 产品模型、双页签 SwiftUI client、provider-neutral transport、
E2EE envelope、配对状态和 deterministic fake vertical path；官方 Tencent SDK source 已集成，Link Service
与 desktop connector 也已有 canonical source，但 Tencent app credentials 和真实跨仓 pair 仍未
配置或证明。
iPhone 和桌面都只向云服务发起出站连接，因此用户电脑不需要公网 IP、端口转发、VPN、Tailscale 或
局域网配置。腾讯云 IM 首发只承担加密 envelope 的可达性；Link Service 只承担邀请、席位、pair
provisioning、短时 UserSig 和撤销。两者都不成为 conversation history、action execution 或明文
业务内容 authority。

`task` 在 iOS 侧只能是桌面对话元数据、虚拟分组或可选 OPL Flow/Ledger/Linear 外部引用。owner、
deadline、dependency、stage、lifecycle 仍归对应桌面/外部 owner，OPL Link 不复制或管理这些字段。

## Conversation 模型与 v1 兼容边界

目标模型只有一个 canonical identity：`canonical_thread_id`，由桌面 Codex App Server/OPL App
readback 提供。列表行可以带标题、状态、更新时间、needs-user-action 等投影元数据，但这些字段
不能产生第二个 history 或控制面。`task` 仅是兼容显示/分组标签或外部引用容器。

Swift 产品层使用 `ConversationListView`、`ConversationSummary`、`ConversationView` 和
`selectedConversationID`。产品 action/event 在 `RemoteWire` adapter 中映射到
`canonical_task.*`、`task.snapshot`、`task.list_snapshot` 以及 payload `task`/`tasks`，只为保持
`opl_remote_transport.v1` 与当前桌面 connector 兼容；这些值不得越过 adapter 成为 UI 或状态模型。
本地 projection 可以读取旧根键 `tasks`，新写入只使用 `conversations`，该读取路径只承担升级兼容。

这条边界保持 canonical thread identity、E2EE、request dedupe、unknown-result refresh 和桌面 action
bridge，不增加 task owner、deadline、dependency、stage、lifecycle 状态，也不建立第二份 history。

## Authority 图

| 主题 | 唯一 owner | OPL Link 的角色 |
| --- | --- | --- |
| 跨端产品身份、动作与安全边界 | `one-person-lab-app` | 消费并实现 |
| iOS UI、状态、加密存储、adapter API、Apple carrier | `opl-link` | 持有 |
| desktop Connector Package 与 provider/pairing adapter | `opl-link/packages/opl-link-desktop-connector` | 归类为 OPL Connect 的 `remote_companion_connector` |
| Connector lifecycle/composition | OPL Framework 唯一 Cordis Host | 动态托管 Package 并投影贡献 |
| Shell renderer 与 canonical App bridge | `opl-aion-shell` 或已准入 successor | 只渲染投影和桥接 read/action |
| 邀请、pair seat、UserSig、腾讯账号、revoke/reclaim | `opl-link/service` | 渲染 service 状态 |
| conversation/thread history、turn 执行、模型、权限、Package | Codex App Server + desktop OPL runtime | 只读 projection/有限 action |
| 实时消息投递 | 当前 provider adapter | 不成为业务 truth |

## OPL Connect 与设置贡献

OPL Connect 归类并托管的是 Connector Package，不接管被连接的完整产品。OPL Link iOS App 与
`opl-link/service` 仍是独立 OPL Link 产品面；只有 desktop Connector 归入 OPL Connect。目标 Package
ID 为 `opl-link-desktop-connector`，目标路径为 `packages/opl-link-desktop-connector`。

该 Package 必须复用 OPL Framework 唯一 Cordis Host。Shell 只消费 `app_state.ui_contributions` 并通过
canonical App action bridge 执行动作，不做独立 Package discovery、provider lifecycle 或配对状态持久化。
当前 Connector 业务 source 仍在 Shell，目标 Package 尚未实现，因此这是明确的迁移缺口而非完成态。

Connector 的配置通过 `channel_access` 标准声明式视图贡献到
`设置 > 资源 > 消息与连接`。Package descriptor 当前、已安装、已启用、可调用，Framework Host 已接入，
且 contribution/data/action refs 均有效时才显示。Connector 就绪但尚未连接时仍显示配对动作；Package
或 Host 未就绪时完全隐藏。App renderer 拥有页面结构，Package 只提供结构化数据与 action refs，
不下发任意 UI 代码。

## 数据路径

```mermaid
flowchart LR
  I["OPL Link on iPhone"] -->|"outbound TLS/WSS; E2EE envelope"| T["Tencent Cloud IM"]
  D["opl-link-desktop-connector via Framework Host"] -->|"outbound TLS/WSS; E2EE envelope"| T
  I -->|"invite, pair, UserSig, revoke"| C["OPL Link Service"]
  D -->|"pair confirmation and revoke"| C
  D -->|"canonical read/action"| R["Desktop OPL runtime + Codex App Server"]
```

腾讯 IM 和 Link Service 只能看到路由所需的不透明 pair/device 标识、密文、时间和有限生命周期
状态。conversation 文本、workspace 路径、审批正文和 pair master key 不得以明文进入服务或 provider。

## Provider-neutral transport

业务层只依赖 `RemoteTransport`，其稳定协议为 `opl_remote_transport.v1`：连接/断开、发送加密
command、接收加密 event、heartbeat、credential refresh 和 terminal error。Provider SDK 类型、
channel/topic 命名、presence、history 与 push API 不得越过 adapter。

首发 Tencent adapter source 使用 pair-specific desktop/iOS `UserID`、C2C custom message 和 Link Service
签发的短时 `UserSig`；真实 Tencent application 与凭据尚未配置。command 按在线投递处理；断线或未知终态依赖 canonical refresh，不使用
腾讯漫游消息或离线队列作为业务 history。在线状态由加密 heartbeat + timeout 投影，不依赖可能受
版本限制的 provider presence。APNs/腾讯推送放在单独的可选 generic-signal adapter 中。

Ably adapter 当前不实现。真正切换时先在独立 cohort 证明 `RemoteTransport` 全部 contract tests，
再把单一 production provider 切到 Ably，并要求既有 pair 明确重新配对。不得长期双写、后台镜像
或在一次请求中自动跨 provider fallback。

## 加密与重放保护

源码中配对时 desktop 和 iPhone 为每个 pair 生成 X25519 key pair，使用 HKDF-SHA256 派生两个方向的
AES-256-GCM key。AEAD associated data 绑定 protocol version、pair ID、sender device ID、recipient device ID、key epoch、
sender sequence 和方向；每个方向使用随机 96-bit nonce，并以 key epoch、单调 sender sequence
和 request ID 拒绝重放。重新配对或显式 rekey 生成新 key material。桌面 connector 必须与该字段
保持相同的规范化顺序，否则密文认证会失败。

私钥、active bearer、broker route、pending revocation receipt 和 key epoch 进入 iOS Keychain；只读 projection 与草稿使用系统数据
保护下的加密存储。UserSig 只保存在内存或短时受保护凭据中。腾讯 SDKApp SecretKey、Ably API
key、pair master key 和邀请明文都不得持久化在客户端或日志中。

## Pair seat 与账号生命周期

腾讯云 IM 体验版的规划快照以 100 个注册 UserID、峰值 DAU 100 为上限；该数字属于 provider
官方文档的 dated planning input，不是本仓 runtime truth，接近 Beta 和公开发布前必须重新核验。
Link Service 将一个 active pair seat 映射为一对 pair-specific desktop/iOS UserID：40 席最多占用 80 个
UserID，余量用于审核、内测、换机和回收；35 席预警，40 席停止新配对。

邀请发放不占席位。Link Service 在 pairing create 时原子预留一个 seat，短 TTL 过期自动释放；只有确认流程进入
provisioning 才创建 provider identities。撤销时先禁止新 UserSig、踢下线并 detach desktop；只有
两个 Tencent UserID 的删除和 owner readback 都成功后才释放 seat。iOS 只消费
`capacity_unavailable`、`revoking` 等 broker 状态，不维护本地计数器。

## 故障边界

- Link Service 不可达：不新建/撤销 pair，不猜测席位，但现有桌面工作台不受影响。
- Tencent 不可达：显示 transport unavailable；保留只读 projection/草稿，不重路由到 Ably。
- Desktop 不可达：状态标记 stale；不接受新 command，直到 canonical refresh 成功。
- UserSig 过期：向 Link Service 刷新；失败时停止发送，不嵌入或降级使用长期密钥。
- Revoke 部分完成：保持 `provider_reclaim_pending` 且 seat 不释放，由 Link Service owner reconcile。
- Push 失败/未授权：前台功能继续可用，打开 App 后主动 resync。

## Provider 参考

- [腾讯云 IM 套餐说明](https://cloud.tencent.com/document/product/269/11673)
- [腾讯云 IM UserSig](https://cloud.tencent.com/document/product/269/32688)
- [Ably pricing](https://ably.com/pricing)

这些外部页面决定服务当前能力与配额；仓内文档只记录本次规划采用的 dated snapshot。
