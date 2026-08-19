# 交付门禁

Owner: `opl-link`
State: `target_source_implemented_deployment_and_live_qualification_pending`

## 流程纠正

此前顺序错误：在没有稳定公网鉴权 endpoint、真实 provider、跨端配对和消息往返时，就先推进 iOS
构建、签名与 TestFlight。该 build 对 OPL Link 核心可用性没有产品验收意义，只能证明 carrier
可以编译、签名和上传。后续不得再用源码、模拟器、IPA 或 TestFlight 上传跳过真实 transport 门禁。

## Gate 0：大陆网络选择探针

用最小 probe 验证 Ably realtime、Worker HTTPS/D1/JWT refresh 和 Ably Push -> APNs，在移动、
联通、电信与代表性 Wi-Fi 上完成建连、双向消息、断网恢复、前后台恢复和通用推送。

Gate 0 只回答技术选型是否可达，不需要先完成全部 App。通过后锁定 Ably cohort；不通过时记录
明确 evidence 和新的 provider decision，选择 Tencent 单一 cohort。不得同时实现两套生产写路径。

## Desktop Connector Package 切换顺序

这是 `opl-link-desktop-connector` 的唯一切换顺序。Package、provider-neutral core、Ably adapter 与
Worker client source 已实现；它们负责关闭 OPL Connect/桌面插件化缺口，但不
代替 Gate 0 的 provider 选择，也不代表 Worker/D1、真实跨端链路或发布资格已经完成。可以把下列
步骤作为一个统一 objective 实施，但必须保持 successor-first 顺序：

1. **建立 Package 边界**：在 `packages/opl-link-desktop-connector` 创建目标 Package，固定
   `opl-link-desktop-connector` identity 和 `remote_companion_connector` 类型；descriptor 只声明
   capability、依赖、`remote_companion_access` contribution 与 action refs，不创建第二个 Host，也不携带
   任意 UI 代码。
2. **迁移 provider-neutral 核心**：把 Shell
   `packages/desktop/src/process/services/remote-companion` 中的 protocol、E2EE envelope、pairing、
   revoke、request dedupe 与 transport orchestration 迁入 Package。Shell 只保留 Framework
   projection renderer 和 admitted canonical App read/action bridge；Package 通过公开边界调用，
   不反向导入 Shell 私有实现。
3. **接入已选择的目标路线**：Package 已实现 desktop Ably adapter 和 Worker/D1 control-plane
   client；Gate 0 通过后才允许把该实现纳入真实 release path。现有 Tencent adapter、broker credential wire 与 Go/SQLite
   client 只用于迁移回归，不能成为自动 fallback、双写或新的 Package 依赖。
4. **接入唯一 Framework Host**：让 OPL Framework 从 current installed descriptor 动态发现、启用
   和调用该 Package，并把 `remote_companion_access` 与 canonical action refs 投影到
   `app_state.ui_contributions`。Framework、App 与 Shell 都不得增加 OPL Link Package ID 白名单。
5. **切换真实 caller**：先用目标 Package 跑通 Gate 1 的 pair、JWT、加密 command/event 和 revoke，
   再把唯一 desktop production caller 从 Shell `remoteCompanionBridge` 切到 Framework-hosted Package。
   Package 不可用时只隐藏 OPL Link 设置并保持普通桌面工作台可用，不回退到旧 Tencent 路径。
6. **退役旧实现**：caller 切换、真实 readback 和回归通过后，删除 Shell 中已经无调用者的 provider、
   pairing、credential 和静态 OPL Link 设置源码；保留 canonical App bridge 与标准
   `remote_companion_access` renderer。Weixin 继续使用既有 `channel_access` renderer，不保留 OPL Link
   的永久兼容层。

完成必须同时满足：

- Package 可以被安装、启用、停用和移除，Framework readback 与实际状态一致；
- 全链路只有一个 Framework Cordis Host，运行时成员来自 descriptor，不来自固定品牌清单；
- Package/Host 未就绪时设置页无 OPL Link 入口；就绪但未配对时显示连接或配对动作；
- provider key、pair master key、conversation 正文和 workspace path 不进入 descriptor、设置投影或日志；
- Gate 1 的真实 iPhone -> Ably -> desktop -> canonical action -> Ably -> iPhone 往返及 terminal revoke
  通过，旧 token 不能继续执行命令；
- Shell 旧业务 caller 为零且目标源码已删除，App/Link 合同中的
  `desktop_connector_target_package_implemented` 和 `legacy_shell_connector_migration_required` 只在上述
  证据闭合后更新。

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

TestFlight 只是 carrier，不是用户准入或容量 owner。验证 cohort 由 Worker/D1 固定为 20 个 active
pair，15 个 active pair 触发 warning；免费额度与真实流量仍须在 qualification 前按 Ably、Workers、
D1 官方当前文档复核。

## Gate 4：公开发布

只有 Gate 0-3 全部闭合，才允许使用 `release-ready`、`TestFlight-qualified` 或 App Store 发布完成
表述。公开发布还需要 production APNs、Review sandbox/demo、隐私文案、support/revoke 流程和
exact public build readback。

## 当前未完成

- 部署 validation Worker/D1、配置 Ably/APNs，并完成大陆网络探针；
- Framework projection/payload、Shell canonical bridge 的 canonical absorption 与 Connector 安装态回读；
- target wire 在 iOS/desktop Connector/Service 的真实 caller cutover；
- 真实 pair/message/revoke 纵向链路；
- Gate 1 通过后的 Tencent、Go/SQLite、CocoaPods 与旧 Shell IPC 退役；
- 功能面 live 验证、APNs、三网和 TestFlight qualification。

旧 Tencent adapters、Go/SQLite Service 和既有 TestFlight build 只保留为迁移与 carrier evidence，
不再出现在任何 Gate 的完成条件中。
