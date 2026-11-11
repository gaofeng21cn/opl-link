# 系统架构

Owner: `opl-link`（iOS 与 Service 实施架构）
State: `validation_worker_source_present_not_live_qualified`

执行已冻结，只有用户手动重启才推进；见 [交付门禁](delivery-plan.md)。本文持有保留方案的理由与技术缺口。

## 结论

OPL Link 是 desktop-authoritative 的薄客户端。当前目标是 **Ably Free + Cloudflare Workers Free +
D1 Free**：Ably 负责实时密文和 APNs 通用信号，Worker/D1 负责邀请、配对、短期 JWT、设备授权
和撤销。没有用户维护的 24 小时服务器，也不依赖公网桌面地址、Tunnel、VPN、OPL Cloud 或 TKE。

当前 iOS Ably adapter、Worker successor 和 desktop Connector Package source 已实现；Shell legacy
caller、`service/*.go`、SQLite 与 Tencent source 仍作为 successor 纵向链路闭合前的迁移缺口保留，
不是生产 fallback 或发布前置。Worker 的 placeholder origin 与
`deployment_state=not_live_qualified` 不代表已部署，源码和模拟器测试也不证明真实跨端可用。

## Authority

| 主题 | 唯一 owner |
| --- | --- |
| 产品、安全与发布门禁 | `one-person-lab-app` |
| iOS UI、状态、E2EE、transport adapter | `opl-link` |
| 邀请、pair admission、JWT、授权、push registration 与 revoke | `opl-link/worker` on Workers/D1 |
| desktop Connector Package 与 provider/pairing adapter | `opl-link/packages/opl-link-desktop-connector` |
| Connector lifecycle/composition | OPL Framework 的 runtime/Package graph/App projection Host |
| Shell renderer 与 canonical App bridge | App 准入的 active Shell，当前为 `opl-studio` |
| realtime 与 push transport | Ably |
| conversation history、turn、模型与权限 | Codex App Server + desktop OPL runtime |

当前 Shell 选择由 [App Shell adapter](https://github.com/gaofeng21cn/one-person-lab-app/blob/main/contracts/app-shell-adapter.json)
持有。旧 Aion bridge 只作为迁移基线保留；Link 的 caller 切换和纵向验收仍是冻结的实现缺口。

## OPL Connect 与设置贡献

OPL Connect 管理 Connector Package，不接管被连接的完整产品。OPL Link iOS App 与
Worker 控制面仍是独立 OPL Link 产品面；只有 desktop Connector 归入 OPL Connect，类型为
`remote_companion_connector`。目标 Package ID 为 `opl-link-desktop-connector`，目标路径为
`packages/opl-link-desktop-connector`。

桌面 Connector 是本机运行组件，使用 `management_scope=local_component` 进入软件中心的运行组件视图。它通过获授权的 OCI Package 分发，仓库为 `ghcr.io/gaofeng21cn/one-person-lab-private-packages/opl-link-desktop-connector`，安装入口为 `opl packages install opl-link-desktop-connector --json`。Framework 复用 `github_packages` 凭据 provider 核对制品权限，安装绑定精确 digest；开发 checkout 只作显式覆盖。软件包分发独立于 iOS、Worker 的部署和配对资格，不解除功能开发冻结，也不产生可用的远端服务或已完成配对。

该 Package 复用 Framework 对应范围的 Cordis Host。Studio 的 DSH Host 持有自己的
profile/plugin/executor 与 delivery composition，不接管 Link Connector 或 Framework Package graph。
两者只通过公开 App/authentication/channel callback 合同协作。Shell 只消费
`app_state.ui_contributions` 并通过 canonical App action bridge 执行动作，不做独立 Package
discovery、provider lifecycle 或配对状态持久化。目标 Package source 已在本仓实现；Framework
projection/payload、Shell caller 切换、安装态和真实纵向链路仍分别以 owner 仓和运行时回读为准。

Connector 使用 `remote_companion_access` 标准声明式视图贡献到 `设置 > 资源 > 消息与连接`。Package
descriptor 当前、已安装、已启用且可调用，Framework Host 已接入，贡献与 data/action refs 均有效
时才显示。Connector 已就绪但未连接时仍显示配对动作；Package 或 Host 未就绪时完全隐藏。App
renderer 持有页面结构，Package 只提供结构化数据与 action refs，不下发任意 UI 代码。

## 目标数据路径

```mermaid
flowchart LR
  I["OPL Link on iPhone"] -->|"HTTPS: pair and short JWT"| W["Cloudflare Worker"]
  D["opl-link-desktop-connector via Framework Host"] -->|"HTTPS: pair and short JWT"| W
  W -->|"atomic pair state"| DB["Cloudflare D1"]
  W -->|"server-side JWT signing"| A["Ably Free"]
  I <-->|"WSS: E2EE directional channels"| A
  D <-->|"WSS: E2EE directional channels"| A
  A -->|"generic signal"| P["APNs"]
  D -->|"canonical read/action"| R["Desktop OPL runtime + Codex App Server"]
```

Worker/D1 只看到不透明 pair/device 标识、公钥、token hash、授权状态和必要的 opaque push reference。Ably
只看到不透明 channel/client ID、密文、时间与通用 signal。conversation 文本、workspace path、
审批正文和 pair master key 不以明文进入任一服务。

## Provider 选择门

Ably 是当前目标，不是已验证的 active provider。将 adapter 纳入真实 release path 前，先在移动、联通、电信和
代表性 Wi-Fi 上验证：

- Ably DNS/TLS/WSS 建连、双向 publish/subscribe、断网恢复和 foreground resume；
- Worker HTTPS、D1-backed claim、JWT issue/refresh；
- Ably Push -> APNs 的真实设备通用信号；
- 长连接与流式 batching 在真实移动网络下的消息量和延迟。

若目标路径不达标，必须记录新的明确 decision，选择一个 Tencent cohort 并要求重新配对。代码不得
双写、mirror 或在一次请求中自动跨 provider fallback。

## Transport 与凭据

业务层只依赖 `RemoteTransport` 和 `opl_remote_transport.v1`。目标 Ably adapter 使用每个 pair
两条不透明 directional channels：

- iOS 只能 publish `ios_to_desktop`、subscribe `desktop_to_ios`；
- desktop 权限相反；
- Worker 使用服务端 Ably API key 签发最多 60 分钟的 scoped JWT；
- 客户端不持有 Ably API key、push admin capability 或其他 pair 的 channel 权限。

provider SDK 类型、channel API、history、presence 和 push admin API 不越过 adapter。在线状态仍由
加密 heartbeat + timeout 投影；provider history 不作 conversation truth；断线或未知发送终态依赖
desktop canonical refresh。

## E2EE 与重放保护

每个 pair 在 desktop 和 iPhone 上生成 X25519 key pair，使用 HKDF-SHA256 派生两个方向的
AES-256-GCM key。AEAD associated data 绑定 protocol version、pair ID、两端 device ID、key epoch、
sender sequence 和方向；随机 96-bit nonce、单调 sequence 和 request ID 共同拒绝重放。

私钥、active device bearer、service URL、pending revoke receipt 和 key epoch 进入 iOS Keychain。
只读 projection 与草稿使用系统数据保护。Ably API key、Cloudflare secrets、pair master key 和邀请
明文不得持久化在客户端或日志中。

## 控制面边界

Pair admission、JWT 签发、设备 scope、幂等、push registration 和 revoke 顺序只在
[Service](service.md)维护。D1 决定授权与容量，客户端不推断配额或把本地删除密钥当作远端
撤销完成。旧 JWT 的密码学生命周期与 desktop detach/授权过期收敛窗口必须保留区别。

## 免费额度边界

免费额度历史快照归 `contracts/opl-link-service-contract.json#free_quota_snapshot`，
重启时须重新核验官方条件。当前 20 active / 15 warning 是
验证 cohort 的固定 admission，而不是对免费额度的永久承诺。Beta 和公开发布前必须重新核验额度、
实测流量和是否需要调整 admission。

20 pair 最多通常需要 40 个双端连接与 40 个方向频道，但配对数不能约束流式消息量。
按 30 天、20 pair、桌面每 30 秒一条 heartbeat 连续在线估算，仅 publish 就有
`20 × 86400 × 30 / 30 = 1,728,000` 条；若每条都送达一台手机且按发布与投递分别计费，
则为约 346 万计费消息，尚未计命令、响应、恢复与流式输出。此为预算示例，不是当前账单。
100-250 ms batching 对持续输出相当于每秒 4-10 次发送，仍可能耗尽历史 600 万/月额度。
重启时先用实际连接时长、批大小与 provider 计费口径测算；先优化闲置 heartbeat 和更新合并，
不靠盲目增加容量或增加第二 provider 解决。Free 仅是验证预算，Apple 开发者资格等成本另计。

## 重启前必须验证的设计缺口

以下是源码支持的保留风险，不在冻结期继续实现：

| 决策 | 已观察到的依据与影响 | 重启时的最小处理 |
| --- | --- | --- |
| 托管控制面合理，`workers.dev` 可达性待证 | `worker/wrangler.toml` 的 D1 ID 与 cohort origin 仍占位；服务端 REST probe 不能证明手机 WSS、APNs 或大陆直连 | 先部署 validation，再在真实网络测端到端；记录是否经过代理，不能用代理成功代替大陆直连；失败后由用户决定路线 |
| APNs 是提示，不保证后台持续运行 | `src/ably-adapter.ts` 的 push extras 是 background/content-available；`controller.ts` 对非 heartbeat 事件默认附带 push，包含流式事件 | 对完成/审批等需要注意的变化合并、节流推送；区分静默刷新与可见提醒；前台恢复始终 canonical refresh，不能承诺每个 delta 唤醒手机 |
| revoke 是有界收敛，不是所有网络分区下立即失效 | Worker 拒绝 JWT 续签；已有 JWT 最长仍有 60 分钟寿命，control signal 可能丢失 | 验证 signal 丢失与旧 JWT 的命令拒绝；明确等待 ACK 或授权过期的窗口，需要更短窗口时再选择短 TTL/owner 授权检查，不能把 D1 标记当作远端已删除密钥 |
| 过期回收需要真实执行入口 | `worker/src/index.ts` 只有 fetch；retention 随请求执行，授权过期 terminalize 在 receipt read 中触发 | 补验无客户端继续轮询时的容量释放和保留期；先复用 capacity/admission 请求做 reconcile，只有需要无流量时限保证才加托管定时任务 |
| Host 绑定必须基于重启时的 App authority | Framework 托管 Connector；Studio 是当前 App Shell，旧 Aion bridge 只提供迁移基线 | 重启时按 App active-shell 选择一个真实桌面构建，完成 caller 切换并验证公开 ABI，不同时为每个 renderer 重建 Link，也不把 Link 放入 Studio 自有 DSH Host |

表中 Connector 源码路径相对 `packages/opl-link-desktop-connector/`。上述问题不需要推翻
provider-neutral core、E2EE、唯一 Connector lifecycle 或独立 Worker/D1；它们说明“源代码存在”与“产品可用”之间
仍有可验证的差距。20/15、TTL 和 wire 内容锁继续由现有合同持有，冻结期间不重新生成占位 cohort。

## 故障边界

- Worker/D1 不可达：不新建 pair、不刷新 JWT、不猜测 capacity；桌面本地工作台继续可用。
- Ably 不可达：Companion 显示 transport unavailable，不自动切腾讯或 WebUI。
- desktop 不可达：projection 标记 stale，不接受新 command。
- JWT 过期且 refresh 失败：停止发送，不降级使用长期 key。
- APNs 未授权或失败：foreground 功能继续可用，打开 App 后主动 resync。
- revoke 部分完成：保持 revoking，禁止命令并继续 owner reconcile，不提前释放 admission。

## 参考

- [Ably pricing](https://ably.com/pricing)
- [Ably token auth](https://ably.com/docs/auth/token)
- [Ably push](https://ably.com/docs/push)
- [Cloudflare Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/)
- [Cloudflare D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/)
