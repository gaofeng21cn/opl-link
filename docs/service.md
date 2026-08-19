# OPL Link Service

Owner: `opl-link/service`

OPL Link Service 是独立的轻量 Go HTTP 服务，持有 `/v1/remote-companion` 的邀请、pair seat、设备 bearer、UserSig 和 Tencent IM identity 生命周期。它不运行桌面 runtime 或 conversation history，也不依赖云端 session。目标 desktop Connector 是本仓 `packages/opl-link-desktop-connector`，由 OPL Framework 唯一 Cordis Host 托管；Shell 只渲染投影并提供 canonical App bridge。该目标 Package 尚未实现，当前 Shell source 仍是待迁移缺口。iOS 客户端只消费本仓 wire。

## 本地运行

先复制 `service/env.example` 为 `service/.env`，把 `OPL_LINK_PUBLIC_BASE_URL` 改成服务实际可访问的
HTTPS origin，并只在本机或受保护运行环境填入 secret；仓库不提交任何值。这个 origin 会写入桌面生成的
一次性配对内容，不能使用 localhost、局域网地址或带 path/query 的 URL。

```bash
cd service
go test ./...
go test -race ./...
set -a
. ./.env
set +a
go run ./cmd/opllink-service
```

默认监听 `:8080`，SQLite 文件默认位于 `/data/opl-link.sqlite`。可用 `OPL_LINK_DB_PATH` 指向本地临时文件。启动时会自动应用 `service/migrations/`，服务只使用一个 SQLite 持久卷和一个 Go 进程。

容器方式：

```bash
cd service
cp env.example .env
docker compose up --build
```

Compose 的持久卷挂载到 `/data`；`/healthz` 只证明进程和 HTTP 可响应，`/readyz` 还要求 SQLite 可用且 Tencent adapter 已配置。没有真实 Tencent Secret 时，服务不会生成 synthetic UserSig，配对确认和 credential refresh 会返回 `provider_unavailable`。

`OPL_LINK_PUBLIC_BASE_URL`、`OPL_LINK_TOKEN_HASH_KEY` 和 `OPL_LINK_OPERATOR_TOKEN` 是启动必需配置；Tencent 的
`OPL_TENCENT_IM_SDK_APP_ID`、`OPL_TENCENT_IM_ADMIN_IDENTIFIER`、`OPL_TENCENT_IM_SECRET` 和
`OPL_TENCENT_IM_BASE_URL` 在真实 provider 验收前可以留空，留空时服务仍可启动，但 `/readyz`、配对确认和
credential refresh 不会伪装成可用。

## Wire 与状态

所有会改变状态的 POST 请求都必须携带 `protocol_version: opl_remote_transport.v1` 与 `Idempotency-Key`，并拒绝未知 JSON 字段和 trailing JSON value。邀请创建额外要求 `Authorization: Bearer $OPL_LINK_OPERATOR_TOKEN`；pairing create/claim 返回一次性明文 token，服务只持久化带随机 salt 的 HMAC hash。iOS 可向已配置的公开 origin 提交 12 位短码到 `POST /pairings/resolve`，但只在 pairing 尚未被领取的 `reserved` 状态可解析；该只读解析只返回 pairing ID、broker URL、desktop public key 和 expiry。随后 iOS 使用同一短码调用既有 claim，解析响应绝不包含 claim secret、desktop token、iOS token 或 provider credential。后续读取、确认、刷新和撤销使用 pair/device scoped bearer，不能用 operator token 替代。

服务执行以下状态边界：邀请只能消费一次；pairing create 在单事务中回收过期 reservation、检查并递增 40-seat 上限；任何后续 read/claim/confirm/credential/revoke 也会先执行过期判断，过期 reservation 进入 `expired` 并撤销其 device credentials，同时释放 seat。operator 可通过 `GET /v1/remote-companion/capacity` 读取当前 seat、35-seat warning threshold 和 40-seat hard limit。claim 成功进入 `awaiting_desktop_confirmation`，认证短语绑定 pair ID 和两端 public key；只有桌面确认后才调用 Tencent `account_import` 和 account absence readback。

UserSig refresh 将请求身份、provider identity、SDKAppID、签发时间和过期时间存入 `credential_operations`，不存 raw UserSig。相同 pairing/device/idempotency key 在进程重启后重建完全相同的 UserSig；身份或请求漂移会在 provider signing 前拒绝。

撤销顺序固定为 kick、delete、absence readback。任一 provider identity 尚未被权威读回为 absent 时，服务保留 `provider_reclaim_pending` 和 seat，不撤销最终访问凭据；重复 DELETE 可重试未完成 reclaim。两端均 absent 后才进入 `revoked`、释放 seat、撤销 device credentials，并通过 revocation receipt 提供只读回读。

首发只有 `TencentProvider`。不实现 Ably、双写或运行时自动 fallback；切换 provider 必须先有新的明确产品决定和独立 adapter 合同。

## 外部验收边界

本地 `go test`、race test、httptest 和 fake provider 只证明 service source、SQLite 事务、wire 和重启幂等。Tencent app、Secret、真实账号创建/删除/absence、APNs business ID、TLS 入口、桌面 connector、iOS 实机和发布状态必须分别从各自 owner 读取；本仓不把本地测试写成 live 或 release 证明。
