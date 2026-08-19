# 交付门禁

Owner: `opl-link`
State: `target_selected_execution_not_started`

## 流程纠正

此前顺序错误：在没有稳定公网鉴权 endpoint、真实 provider、跨端配对和消息往返时，就先推进 iOS
构建、签名与 TestFlight。该 build 对 OPL Link 核心可用性没有产品验收意义，只能证明 carrier
可以编译、签名和上传。后续不得再用源码、模拟器、IPA 或 TestFlight 上传跳过真实 transport 门禁。

## Gate 0：大陆网络选择探针

用最小 probe 验证 Ably realtime、Worker HTTPS/D1/JWT refresh 和 Ably Push -> APNs，在移动、
联通、电信与代表性 Wi-Fi 上完成建连、双向消息、断网恢复、前后台恢复和通用推送。

Gate 0 只回答技术选型是否可达，不需要先完成全部 App。通过后锁定 Ably cohort；不通过时记录
明确 evidence 和新的 provider decision，选择 Tencent 单一 cohort。不得同时实现两套生产写路径。

## Gate 1：最小真实纵向链路

在 canonical Worker/D1、Ably、Framework-hosted `opl-link-desktop-connector` 与 iPhone 上完成：

1. 邀请、QR/短码、两端认证短语和桌面确认；
2. D1 原子 claim 与 device authorization；
3. Worker 签发 pair/direction-scoped short-lived JWT；
4. 双端连接 Ably；
5. iPhone 发一条加密 command，desktop 执行 canonical read/action 并回一条加密 event；
6. revoke 后拒绝 JWT refresh，desktop detach，旧 token 不能执行命令。

Gate 1 的 owner readback 是后续功能开发和发布资格的共同前置。

## Gate 2：功能面完成

在 Gate 1 的真实 transport 上验证 conversation directory、本地过滤、新建/打开、历史、流式输出、
发送、停止、审批、刷新、stale projection、前后台恢复、通知拒绝和撤销。mock 与 deterministic
transport 只作回归，不代替 live path。

## Gate 3：Release qualification

完成 exact signed build、clean install、升级、真实 iPhone + desktop pair、Ably Push/APNs、
移动/联通/电信/Wi-Fi 切换、弱网恢复、崩溃与隐私日志检查，再通过 TestFlight 分发同一 build。

TestFlight 只是 carrier，不是用户准入或容量 owner。邀请和 validation cohort 由 Worker/D1 控制；
免费额度与 admission limit 在 qualification 前按 Ably、Workers、D1 官方当前文档和实测流量复核。

## Gate 4：公开发布

只有 Gate 0-3 全部闭合，才允许使用 `release-ready`、`TestFlight-qualified` 或 App Store 发布完成
表述。公开发布还需要 production APNs、Review sandbox/demo、隐私文案、support/revoke 流程和
exact public build readback。

## 当前未完成

- Ably/Worker/APNs 大陆网络探针；
- Ably iOS 与 desktop adapters；
- Worker routes、D1 schema、JWT 与 revoke；
- 实现 `packages/opl-link-desktop-connector`，并把 provider/pairing 业务逻辑从 Shell 迁入该 Package；
- target wire 在 iOS/desktop Connector/Service 的 caller cutover；
- 真实 pair/message/revoke 纵向链路；
- 功能面 live 验证、APNs、三网和 TestFlight qualification。

旧 Tencent adapters、Go/SQLite Service 和既有 TestFlight build 只保留为迁移与 carrier evidence，
不再出现在任何 Gate 的完成条件中。
