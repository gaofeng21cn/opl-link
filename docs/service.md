# OPL Link Service

Owner: `opl-link/service`
State: `workers_d1_validation_source_present_not_live_qualified`

开发与部署已冻结，重启入口见 [交付门禁](delivery-plan.md)。以下是保留的技术设计，不是部署指令。

## 目标

OPL Link Service 是部署在 Cloudflare Workers Free + D1 Free 上的轻量控制面，不是 24 小时常驻
的应用服务器。它只在请求到达时运行，负责：

- 一次性邀请、短码解析和原子 pairing claim；
- 验证 cohort 的 pair admission（20 个 active pair，15 个 active pair warning）；
- pair/device authorization 与短期 scoped Ably JWT；
- push registration authorization；
- revoke、token renewal denial 和 terminal readback。

当前 successor source 位于 `worker/`，可用 Wrangler 本地 dry-run 和 Vitest/Miniflare 测试。它是
validation cohort source，不是已部署或 live-qualified endpoint；仓库根 `release-cohort.json` 使用
`https://validation.invalid` 明确占位，并由 `npm run release:cohort` 在获得真实 origin 后确定性重算
`config_digest`。旧 `service/*.go` 与 SQLite migration 保留为迁移回归，不是 runtime fallback。

它不运行 Codex/OPL runtime，不保存 conversation history，不需要本机在线、Cloudflare Tunnel、VPN、
OPL Cloud、TKE、VM、Docker 常驻容器或 SQLite persistent volume。

目标 desktop Connector 是本仓 `packages/opl-link-desktop-connector`，归类为 OPL Connect 的
`remote_companion_connector`，由 OPL Framework 唯一 Cordis Host 托管。Shell 只渲染 Framework
projection 并提供 canonical App bridge。Package、Framework Host 和 Aion Shell bridge 已有主线源码，
2026-08-19 有安装与投影回读；重启时仍需按当前 App carrier 验证有效态，真实链路尚未闭合。

## 部署与配置边界

目标部署只需要 Worker、D1 binding 和 HTTPS route。服务端 secrets 是
`OPL_LINK_TOKEN_HASH_KEY`、`OPL_LINK_IDEMPOTENCY_ENCRYPTION_KEY`、`OPL_LINK_OPERATOR_TOKEN` 与
`ABLY_API_KEY`；D1 binding 为 `OPL_LINK_DB`。这些值只进入 Cloudflare secret bindings，不进入仓库、
iOS、desktop binary、QR、JWT payload 或日志。环境、cohort、origin、20/15 限额和 TTL 只从仓库根
`release-cohort.json` 打包；`wrangler.toml` 不复制这些值。真实 origin 未提供时只能使用 validation
placeholder，不能当作已部署。

Worker 必须从部署配置得到 canonical `service_url`，并把它写入一次性 pairing payload。localhost、
LAN 地址、Tunnel 临时地址和带 query 的 URL 都不是发布配置。

## HTTP 与状态

目标 wire 继续使用 `/v1/remote-companion` 和 `Idempotency-Key`。主要 route：

- operator 创建邀请并读取 20 active / 15 warning 的 pair admission；
- desktop 创建 pairing；
- iOS 解析短码并 claim 同一 pairing；
- desktop 确认两端认证短语；
- 两端读取 activation 并刷新 scoped Ably JWT；
- 任一端撤销，desktop 使用旧撤销 credential 调用 detach ACK，随后读取 terminal revoke receipt；
- 设备只能 PATCH 自己的 `display_name`，并 PUT/DELETE 自己的 opaque Ably push recipient。请求只接受
  `push_recipient_id`，明确拒绝 APNs/device token。

D1 是 invitation、pairing、device authorization、channel epoch、push registration 和 revoke 的唯一
控制面 owner。固定 migration 表为 `schema_migrations`、`service_capacity`、`invitations`、
`pairings`、`device_authorizations`、`push_registrations`、`revocations`、`idempotency_responses`。
validation cohort 的 hard limit 为 20、warning threshold 为 15；pair TTL 为 5 分钟，邀请默认 72 小时、
最长 7 天。这是固定验证 cohort，不是 provider seat limit。单次 invitation 消费、capacity 预留和
pairing 创建由一个 D1 batch 条件事务提交；
客户端不得维护 seat/capacity counter，也不得因为请求重试创建第二个 pairing。

每个 mutation 都要求 `Idempotency-Key`。相同 route/actor/request digest 在 10 分钟内重放原响应；
同 key 不同 digest 返回 409。响应中包含一次性 secret 时，D1 只保存 AES-256-GCM 密文，AAD 绑定
route、actor 和 digest，密钥为 `OPL_LINK_IDEMPOTENCY_ENCRYPTION_KEY`；invitation、claim、manual、
bearer 和 receipt 只保存 HMAC/SHA-256 hash。

## JWT 与 channel

每个 active pair 使用两条带 channel epoch 的 directional Ably channels。Worker 为调用设备签发
最多 60 分钟的 JWT，只允许 publish 自己的 outbound channel、subscribe 自己的 inbound channel，
并在该设备的 scope 下使用 push-subscribe。raw capability token 不进入 D1；Ably API key 永远不发
给客户端。

revoke 后 D1 立即拒绝新 JWT，并向两条旧 directional channel publish 无正文 `pair.revocation_requested` 事件。
desktop connector 只能用已撤销的旧 desktop credential 调用 detach ACK；其他 route 均拒绝该 credential。
没有 ACK 时，在最新 JWT expiry + clock skew 后具备以 `detachment_basis=authorization_expired` terminalize 的条件；
当前由 receipt read 触发，尚不能承诺无人访问时自动释放容量。
即使旧 JWT 尚未过期，它也不能再触发 control-plane action。terminal receipt 只有在 token renewal 已
拒绝、desktop 已 detach/过期收敛、push registration 已移除、channel epoch 已退役且 pair admission
已释放后返回完成。

## 当前实现缺口

`service/*.go`、SQLite migrations、Docker Compose 和 `TencentProvider` 是旧方案源码。它们可用
`go test ./...` 做迁移回归，但不是目标 runtime、部署说明、fallback 或发布前置。Worker source、
D1 schema、Ably JWT issuer 和本地验证已存在；真实 endpoint、真实 origin、Cloudflare secret/D1
binding、Ably probe、跨端 pair/message/revoke 与 owner readback 仍未完成。保留期清理当前依赖请求触发，
冻结后不继续轮询；重启需补验授权过期的无人值守收敛，详见 [架构评估](architecture.md#重启前必须验证的设计缺口)。

## 免费额度与依赖证据

2026-08-19 官方回读基线：Ably Free 为 600 万消息/月、200 并发连接、200 并发频道、500 msg/s；
Workers Free 为 10 万请求/日、每次 HTTP 请求 10 ms CPU 和 50 个 subrequest；D1 Free 为 500 万行读/日、
10 万行写/日、5 GB 总存储、单库 500 MB。精确数字和官方链接归
`contracts/opl-link-service-contract.json#free_quota_snapshot`；这些额度只证明免费验证容量，不证明大陆网络
可达、服务等级或发布资格。

JS、Swift 与 Worker 工具链版本分别以 Connector `package-lock.json`、Xcode `Package.resolved` 和
`worker/package-lock.json` 为唯一依赖锁。Ably 官方建议客户端使用短期、细粒度 JWT，SDK 可通过 auth
callback 自动刷新；Push 的 APNs 注册由 iPhone 与 Ably 直接完成，Worker 只接收 opaque
`push_recipient_id`。最终 IPA 的 Privacy Manifest、第三方 framework 与出口加密仍须重新检查；不能预设
`ITSAppUsesNonExemptEncryption=NO`。

本地 Worker tests/typecheck/dry-run、Go tests 或 JSON contracts 通过，不能证明真实 Workers/D1、
Ably、APNs、跨端 pair 或 release qualification。真实部署前必须提供 Cloudflare account/project、
D1 database id、真实 HTTPS origin 和四个 secret bindings；先部署有界 validation，才能取得大陆三网
和实机 APNs 探针结果。这些结果是后续 Beta 的前置，不能反过来阻止首次 validation 部署。
