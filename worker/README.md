# OPL Link Worker

开发与云端部署已冻结，等待用户手动重启；本页只保留技术说明，执行入口见
[交付门禁](../docs/delivery-plan.md)。

这是 OPL Link 的 Cloudflare Workers + D1 validation cohort successor source。当前
仓库根 `release-cohort.json` 使用 `https://validation.invalid` 占位，`deployment_state` 保持
`not_live_qualified`；它不表示 Worker、D1 或 Ably 已部署。

本地验证：

```bash
npm install
npm test
npm run typecheck
npm run dry-run
```

部署前由 owner 提供真实 Cloudflare account/project、D1 database id、HTTPS service origin 和
四个 secret bindings：`OPL_LINK_TOKEN_HASH_KEY`、`OPL_LINK_IDEMPOTENCY_ENCRYPTION_KEY`、
`OPL_LINK_OPERATOR_TOKEN`、`ABLY_API_KEY`。真实 origin 配置后运行 `npm run release:cohort`，
再用生成的无 secret 根 `release-cohort.json` 做 config digest/readback；不要把 secret 写入仓库或
`wrangler.toml`。

固定 D1 migration 表：`schema_migrations`、`service_capacity`、`invitations`、`pairings`、
`device_authorizations`、`push_registrations`、`revocations`、`idempotency_responses`。
所有 mutation 都要求 `Idempotency-Key`；一次性 response 以 AES-GCM 密文写入 D1，route、actor
和 request digest 绑定 AAD，最多保留 10 分钟。Worker 只接收 opaque Ably `push_recipient_id`，
不接收或保存 APNs/device token。
