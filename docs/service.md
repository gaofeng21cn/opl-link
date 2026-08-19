# OPL Link Service

Owner: `opl-link/service`
State: `workers_d1_target_legacy_go_sqlite_source_gap`

## 目标

OPL Link Service 是部署在 Cloudflare Workers Free + D1 Free 上的轻量控制面，不是 24 小时常驻
的应用服务器。它只在请求到达时运行，负责：

- 一次性邀请、短码解析和原子 pairing claim；
- 验证 cohort 的 pair admission（20 个 active pair，15 个 active pair warning）；
- pair/device authorization 与短期 scoped Ably JWT；
- push registration authorization；
- revoke、token renewal denial 和 terminal readback。

它不运行 Codex/OPL runtime，不保存 conversation history，不需要本机在线、Cloudflare Tunnel、VPN、
OPL Cloud、TKE、VM、Docker 常驻容器或 SQLite persistent volume。

目标 desktop Connector 是本仓 `packages/opl-link-desktop-connector`，归类为 OPL Connect 的
`remote_companion_connector`，由 OPL Framework 唯一 Cordis Host 托管。Shell 只渲染 Framework
projection 并提供 canonical App bridge。该目标 Package 尚未实现，当前 Shell Connector 源码仍是
待迁移缺口。

## 部署与配置边界

目标部署只需要 Worker、D1 binding 和 HTTPS route。服务端 secrets 是
`OPL_LINK_TOKEN_HASH_KEY`、`OPL_LINK_OPERATOR_TOKEN` 与 `ABLY_API_KEY`；D1 binding 为
`OPL_LINK_DB`。这些值只进入 Cloudflare secret bindings，不进入仓库、iOS、desktop binary、QR、
JWT payload 或日志。

Worker 必须从部署配置得到 canonical `service_url`，并把它写入一次性 pairing payload。localhost、
LAN 地址、Tunnel 临时地址和带 query 的 URL 都不是发布配置。

## HTTP 与状态

目标 wire 继续使用 `/v1/remote-companion` 和 `Idempotency-Key`。主要 route：

- operator 创建邀请并读取 20 active / 15 warning 的 pair admission；
- desktop 创建 pairing；
- iOS 解析短码并 claim 同一 pairing；
- desktop 确认两端认证短语；
- 两端读取 activation 并刷新 scoped Ably JWT；
- 任一端撤销，随后读取 terminal revoke receipt。

D1 是 invitation、pairing、device authorization、channel epoch 和 revoke 的唯一控制面 owner。
验证阶段的 admission 固定为 20 个 active pair，15 个 active pair 触发 warning；这不是 provider
seat limit。单次 invitation 消费、pair admission 与 claim 必须通过一个条件更新或事务语义原子提交。客户端
不得维护 seat/capacity counter，也不得因为请求重试创建第二个 pairing。

## JWT 与 channel

每个 active pair 使用两条 directional Ably channels。Worker 为调用设备签发最多 60 分钟的 JWT，
只允许 publish 自己的 outbound channel、subscribe 自己的 inbound channel，并管理自己的 push
registration。raw capability token 不进入 D1；Ably API key 永远不发给客户端。

revoke 后 D1 立即拒绝新 JWT，desktop connector detach 并删除 pair key。即使旧 JWT 尚未过期，
它也不能再触发 desktop action。terminal receipt 只有在 token renewal 已拒绝、desktop 已 detach、
push registration 已移除且 pair admission 已释放后返回完成。

## 当前实现缺口

`service/*.go`、SQLite migrations、Docker Compose 和 `TencentProvider` 是旧方案源码。它们可用
`go test ./...` 做迁移回归，但不是目标 runtime、部署说明、fallback 或发布前置。当前尚无 Worker
source、D1 schema、Ably JWT issuer、真实 endpoint 或 owner readback。

本地 Go tests、JSON contracts 或 fake provider 通过，不能证明 Workers/D1、Ably、APNs、跨端 pair
或 release qualification。
