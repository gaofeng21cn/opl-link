# OPL Link

始终用中文回复，先给结论；最新直接用户指令是任务 SSOT。

## 开发冻结

2026-09-06 用户决定保留 OPL Link 长线规划，完成基线整理后冻结开发，仅接受用户明确的手动重启。
执行策略归 App `contracts/app-remote-companion.json#delivery_governance.execution_policy`，重启步骤归
`docs/delivery-plan.md`。冻结期间不续派开发、不发起 OAuth、部署、邀请、探针或 TestFlight，
不因登录恢复、CI、巡检、依赖升级建议或旧任务回调自动恢复。本仓未完成项是保留缺口，不是待自动执行的队列。
保留目标源码和迁移证据；冻结不等于项目退役、产品可用或允许删除旧 provider。

## 产品对象边界

- OPL Link 是 OPL App 的原生 iOS 对话连接器。用户可见、可恢复的核心对象是 Codex
  canonical conversation/thread；iOS 不拥有第二份 conversation history、runtime 或任务控制面。
- `task` 只可作为桌面对话元数据或虚拟分组，也可携带可选的 OPL Flow、Ledger、Linear 外部引用。
  OPL Link 不管理 owner、deadline、dependency、stage 或 lifecycle。
- Swift 产品模型和 UI 只使用 conversation/thread 语义。`canonical_task.*`、`task.snapshot`、
  `task.list_snapshot` 以及 payload `task`/`tasks` 仅作为 `opl_remote_transport.v1` 的兼容值留在
  wire adapter；文档和合同不得把它们写成独立任务实体或控制面。

## Authority

- `one-person-lab-app/contracts/app-remote-companion.json` 唯一拥有跨端产品身份、用户可见
  outcome、动作 allowlist、E2EE 与配对安全边界。
- 本仓拥有 iOS 实现、客户端状态、SwiftUI 体验、transport adapter API、iOS 测试和
  Apple carrier。
- `packages/opl-link-desktop-connector` 是目标 desktop Connector Package，归类为 OPL Connect 的
  `remote_companion_connector`；本仓持有其 provider adapter 与配对逻辑。
- OPL Framework 在 runtime/Package graph/App projection 范围的 Cordis Host 持有 Connector lifecycle/composition；`opl-aion-shell` 或其已准入
  successor 只渲染 Framework projection 并提供 canonical App state/action bridge，不持有长期
  Connector 业务逻辑，也不得复制 Framework 的 Connector Host。Studio 自有 DSH Host 的
  profile/plugin/executor 与 delivery composition 属于独立范围，只通过公开合同协作。
- `opl-link/service` 的目标 owner surface 是 Cloudflare Workers + D1，拥有邀请资格、pair
  admission、短期 pair-scoped Ably JWT、设备授权、push registration 和 revoke；它不依赖桌面
  session、OPL Cloud、TKE、Tunnel、VPN、本机常驻服务或用户维护的 24 小时服务器。
- Codex App Server 与桌面 OPL runtime 始终拥有 conversation history、turn 执行、模型、权限和 Package truth。

若本仓合同与 App 产品合同冲突，先按最新用户指令修订 App 产品合同，再更新本仓实现；不得
让现有 Tencent/Go/SQLite source、provider SDK 默认值或 Git 历史反向成为产品 authority。

## Implementation Rules

- 当前目标 transport 是 Ably Free，控制面是 Cloudflare Workers Free + D1 Free；进入真实 release path 前先完成
  Ably、Worker endpoint 与 APNs 的大陆三网选择探针。只有探针证据不达标时，才经明确 decision
  将一个 release cohort 切换为腾讯云 IM。
- 同一 release cohort 只允许一个 provider adapter；不得双写、镜像或运行时自动 fallback。
  provider 切换要求显式 cohort 和重新配对。
- provider SDK 只能存在于 adapter 边界。页面、状态 reducer、加密 envelope、request
  dedupe、pair/revoke 语义不得依赖腾讯或 Ably 类型。
- iPhone 只缓存加密的只读 conversation projection 和用户草稿；不得离线排队发送命令，不得把
  provider history 当 conversation/thread truth，不得嵌入 Ably API key、腾讯 SecretKey 或任何
  长期服务凭据。
- 所有 conversation content 在离开 desktop/iPhone 前端到端加密。推送只携带通用更新信号，不含
  conversation 文本、workspace 路径、审批内容或密钥。
- Link Service 返回准入/配对状态，客户端只渲染状态；不得在本地分配、回收或推断 pair capacity。
  验证阶段的 pair admission 由 D1 固定为 20 个 active pair，15 个 active pair 触发 warning；
  这不是 provider seat limit，也不由 TestFlight 或客户端计数器决定。
- desktop Connector 通过 App-owned `remote_companion_access` 标准视图动态贡献设置；目标 Package 未就绪时
  App 必须完全隐藏入口，不能用静态设置项代替。独立配置面只包含结构化 projection 与 action refs，
  不携带任意 Swift/React UI。
- 未存在真实 caller 前不增加 provider registry、迁移框架、后台常驻连接或第二套协议。
- 当前 Tencent adapters、Go/SQLite Service 和 v1 Tencent credential wire 是 `active_gap`。
  它们可在 successor 纵向链路闭合前保留用于迁移回归，但不得被写成首发方案、fallback 运行路径、
  发布前置或 release-ready evidence。

## Documentation And Verification

README 只作公开入口，`docs/product.md` 持有 iOS 体验，`docs/architecture.md` 持有分层、
E2EE 与设计风险，`docs/service.md` 持有 Worker 控制面，`docs/delivery-plan.md` 持有冻结及重启
顺序，`worker/README.md` 只持有本地开发入口。跨端安全及 wire 由 App 合同持有。

主题改变时同步修改正文与全部入链，删除被替代结论，不追加测试数量、安装快照或会话日志。
历史由 Git 与现有合同引用保存；只有仍影响设计的理由和迁移约束留在正文。
冻结的有效目标不是废弃实现；对应 caller 切换和替代链路证明完成后清理迁移源码与说明，
不因文档整理创建兼容页、恢复旧 provider 或自动重启功能开发。

文档按 OPL Doc 治理：每个语义主题只有一个 current owner；区分 current truth、active gap、
support detail 与 history。脚本只能检查 JSON、链接、资源、secret、构建和测试等确定性边界，
不得用关键词、固定措辞、标题、字数或 Markdown 状态断言裁决文档语义。

合同或文档修改至少运行 `npm test`。有 Swift source 后再增加真实 build/test/UI/accessibility
门禁；本地合同通过不得表述为 Ably/Workers/D1 已实现、真实跨端 pair 已完成、TestFlight 已
qualification 或 App Store 已发布。现有 TestFlight build 只证明 carrier/build，不证明产品可用。

Git 写入保持小而可回读。默认分支为 `main`；完成以远端 canonical `main` 的 commit/tree/blob
回读为准，不以本地分支、测试或 PR 代替。
