# 冻结基线与重启计划

Owner: `opl-link`（实施顺序与重启入口）
State: `frozen_pending_manual_restart`
Decision date: `2026-09-06`
产品执行策略：`one-person-lab-app/contracts/app-remote-companion.json#delivery_governance.execution_policy`。

## 当前决定

OPL Link 长线保留，本次只整理方案与基线，随后停止开发，等待用户明确手动重启。
此前“一口气交付外部 TestFlight”的连续执行要求已被本决定替代；没有预定重启时间、自动续派、
定期探针或提醒。登录恢复、旧回调、CI 和跨仓更新均不构成重启。

冻结保留源码、协议、依赖锁和迁移证据，不代表产品完成。不会继续 OAuth、创建云资源或密钥、
邀请配对、实机探针、发布及 TestFlight；也不会为了冻结卸载用户已有 Package、撤销账号或删除云数据。
本次本机未发现 OPL Link 专属 automation；共享仓库维护不授权恢复 Link 功能开发。

## 可恢复基线

| Surface | 基线与证据边界 |
| --- | --- |
| App 产品与 wire | `app-remote-companion.json`、`app-remote-companion-wire.json` 是跨端 authority；`remote_companion_access` 已定义八态与六动作 |
| Link 源码 | 冻结整理前 main `e05a456862310a5d9df3909a6e6c426a76ef2839`：SwiftUI、E2EE、provider-neutral credential、Ably Swift adapter、Connector、Worker/D1 已存在 |
| Framework 与桌面 bridge | 2026-08-19 的 Framework `29bcf4d`、Shell `a30a652d` 已含 Host ABI、protected blob、canonical bridge 和 renderer；这是历史集成证据，不是未来 installed/current 证明 |
| 安装与测试 | 2026-08-19 回读 Connector 已安装/启用、设置贡献有效；iOS 54 单元 + 2 UI、Worker 23、Connector 45 通过。重启时按实际改动决定哪些证据仍有效，不为刷新日期全面重跑 |
| 部署 | `release-cohort.json` 仍是 `https://validation.invalid`，Wrangler D1 ID 为零占位；没有绑定该源码的真实 deployment/qualification 证据。本次不重新登录云账户，不把未知外部资源说成不存在 |
| 迁移 | Tencent adapters、CocoaPods、Go/SQLite/Docker 和旧 Shell 路径仍是保留缺口；Gate 1 成功、caller 切换后才做对应删除，禁止 runtime fallback |
| 发布 | 旧 Tencent TestFlight build 只有历史 carrier 价值；真实 pair、密文往返、APNs、三网与 TestFlight qualification 均未完成，App Store 未发布 |

本次整理后的权威是两仓远端 `main`；提交和树身份由 Git 解析，不为冻结建立第二份代码快照。
旧 iOS/Worker/Connector worktree 已于 2026-08-19 通过可恢复 bundle 与 `close-superseded` 收尾。
恢复旧 bundle 不是重启步骤，避免将已被替代的 typed credential 或旧 content digest 写回主线。

## 方案评估与范围优化

保留 **Ably Free + Cloudflare Workers Free + D1 Free** 作为唯一待验证路线。它让手机与电脑只建立
出站连接，免去公网 IP、VPN、Tunnel、常驻服务器与 OPL Cloud/TKE；仍有账号、额度、密钥和服务
配置维护。电脑仍须在线运行 OPL App，服务托管不能让离线电脑执行对话。

保留原生薄客户端、独立 Connector、唯一 Framework Host、E2EE、canonical conversation authority、
幂等与撤销。暂不增加任务管理、文件/终端控制、多个 provider、第二套 runtime、跨 host 同步或通用 UI 平台。
具体风险与最小处理归 [架构评估](architecture.md#重启前必须验证的设计缺口)：大陆真实直连、
按消息计费的预算、APNs 节流、JWT 撤销窗口、无人访问时的容量/保留期收敛。

20 active pair / 15 warning 保留为未来验证上限，不是要求立即招满 20 对设备，也不是免费保证。
先用 1 对真实设备证实路径，再用少量受邀用户验证功能；消息量与成本决定是否扩大到上限。
免费数字和 SDK 版本是 2026-08-19 的锁定快照，重启时复核，不自动升级，不宣称现在依然免费可用。

## 手动重启

用户明确要求重启时，先确定本次终点。未指定扩大范围时只推进阶段 A，完成后汇报结果，
不默认继续到外部 Beta。实施首先消费当前 App active-shell 与公开 Host ABI；不要求同步支持
Aion、Studio 及未来所有 carrier，不把 Link Connector 移入 Studio 自有 DSH Host。

### 阶段 A：证明可行性（Gate 0 + Gate 1）

1. 读取两仓产品/wire 与 Link 源码；核对当前 Framework、桌面 carrier、设备及账号。
   先回读外部资源再复用或创建，避免重建未知部署。保留精确依赖锁，按实际兼容缺口更新。
2. 复核 Ably/Workers/D1 免费资格、额度、SDK 和 APNs 配置；部署独立 validation Worker/D1。
   先取得真实 origin 与 metadata，再重算一个共享 cohort 内容锁并构建双端。健康检查不等于就绪：
   `/readyz` 验证 D1/JWT，REST `/probe` 只证明 Worker 到 Ably 的服务器路径。
3. Gate 0 在移动、联通、电信及代表性 Wi-Fi 各做三个独立会话，覆盖 DNS/TLS、Worker issue/refresh、
   双向 WSS、断网与前后台恢复，以及真实 APNs 信号。记录设备、时间、网络和代理情况。
   每类网络存在完整成功链路且没有可重复系统性阻断即可通过；延迟记录但不在本门淘汰。
   两个时间窗仍无法完成则停止当前路线，交用户决定是否采用 Tencent 单一 cohort，不自动切换。
4. Gate 1 在一台真实 iPhone 与指定桌面上完成：邀请 -> QR/12 位短码 -> 一致的 6 位认证数字 ->
   桌面确认 -> D1 activation -> 双端 JWT/WSS -> 加密 `conversation.list`（wire 保留 v1 alias）->
   canonical App readback -> 加密 event -> revoke -> refresh 拒绝 -> detach/授权过期 -> terminal receipt。
   同时补验 control signal 丢失、离线 revoke 和无人继续轮询的收敛。终态不得冒充已中止此前提交的 turn。

阶段 A 终点是选型与一条真实可撤销链路的证据。失败时修复已证断点或回报需要用户决定的选型问题；
不靠继续 UI、签名或上传 TestFlight 绕过。通过后再确认是否进入小范围自用。

### 阶段 B：小范围自用（Gate 2）

Gate 1 通过后切换唯一 caller，验证并删除已无调用者的 Tencent、Pod、Go/SQLite/Docker 和旧 Shell
静态设置/IPC/credential 路径，不保留 runtime fallback。旧 credential 一次性清除并重新邀请配对。

在真实路径上验证目录、本地过滤、新建/打开、历史、发送、流式输出、停止、审批、刷新、草稿；
覆盖 sequence gap、unknown send result、stale projection、JWT 自动刷新、服务/桌面/provider 不可达、
重启和前后台恢复、通知拒绝及 revoke 恢复。未知终态只做 canonical refresh，不自动重发，不排队离线命令。
按实测消息量调整 heartbeat/batching，通知按需要用户关注的变化合并；用少量受邀设备验证后再考虑扩大。

### 阶段 C：外部 TestFlight（Gate 3，另行明确启动）

阶段 C 保留完整资格要求，不能把阶段 A/B 或旧 carrier 测试作为等价替代：

- 同一 cohort 锁定 Service deployment、Connector artifact、桌面 App 和 iOS archive；摘要不一致拒绝配对。
- 各类网络 100 次真实前台往返，成功率至少 99%、RTT p95 ≤ 3 秒；10 次恢复 p95 ≤ 15 秒。
  APNs 10 次至少 9 次在 60 秒内到达，区分静默信号到达、可见通知和 canonical refresh；该指标是验收目标，非系统送达保证。
- 验证 production APNs、30 分钟流式输出、JWT refresh 10/10、clean install、升级、崩溃、通知拒绝、
  在线/离线 revoke 与无重复 action；移除旧 provider material，不把 UserSig 映射成 Ably credential。
- 检查最终 IPA 的 Privacy Manifest、第三方 framework 与出口加密，不预设 `ITSAppUsesNonExemptEncryption=NO`。
- 同一 archive 先做内部 TestFlight 复验，再提交外部 Beta Review；明确标注 deterministic reviewer demo，
  真实 cohort 仍须邀请。提交前满足 Apple 对该 Beta 必需的隐私、测试信息和支持信息要求，不以 Gate 4 延后必需材料。
- 外部测试组可安装、20/15 admission 有效且证据进入 App refs-only release bundle 后，才设置
  `testflight_product_qualification_completed=true`。`app_store_published=false`。

Gate 4 为 App Store 公开发布与正式 support/revoke SLA，继续单独立项。

## 冻结期间的完成标准

本轮完成意味着方案与事实一致、两仓基线进入 main、自有 worktree/ref 收尾；产品未完成项仍保留。
不部署、不新增提醒或轮询，不自动重启、不归档为已交付产品；只有用户明确手动启动才离开冻结状态。
