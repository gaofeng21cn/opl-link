# 产品体验

Owner: `opl-link`（iOS 体验实施）
Cross-surface authority: `one-person-lab-app/contracts/app-remote-companion.json`
State: `conversation_and_target_transport_source_present_not_live_qualified`

产品规划长期保留，开发已冻结；仅由用户手动重启。执行范围与验收顺序见 [交付门禁](delivery-plan.md)。

## 产品定位

OPL Link 面向已经在个人电脑上使用 OPL App 的用户。手机端解决离开电脑后的轻量连续工作：
查看桌面 canonical conversation/thread、继续文字对话、停止当前 turn、处理允许的审批和接收
通用更新提醒。它不是移动版 OPL App，也不暴露模型、权限、Package、终端或文件系统管理。

主导航只保留“对话”和“设置”。`task` 只可作为桌面对话元数据、虚拟分组或可选外部引用，
不创建 owner、deadline、dependency、stage 或 lifecycle。

## 核心流程

1. 用户取得一次性邀请，在桌面 OPL App 中选择“连接 OPL Link”。
2. iPhone 扫描短时 QR；无相机权限时输入 12 位短码或粘贴完整配对内容。三种入口都指向同一
   Worker/D1 pairing record。
3. 两端显示同一认证短语；用户在桌面确认后，Worker 才激活 D1 device authorization 并为两端
   签发短期、pair-scoped、direction-scoped Ably JWT。
4. 两端连接各自允许的 Ably directional channel。iPhone 完成 desktop canonical refresh 前保持只读。
5. 用户进入 conversation、发送文字或执行允许动作。未知终态先刷新 canonical thread，不盲目重发。
6. 任一端撤销后，D1 拒绝 token 续签；desktop connector 收到撤销或确认授权失效后阻断命令并
   删除 pair key。手机区分“撤销中”与已收敛终态，不能在桌面失联时声称已远程删除密钥。
   iPhone 清除本地 material，再次使用必须重新受邀配对。

Worker/D1 control plane、provider-neutral credential、Ably iOS adapter 与 desktop Connector source 已实现。
Tencent、Go/SQLite 与旧 broker source 仍在 Gate 1 caller 切换前作为迁移缺口保留，不是运行时 fallback。
源码、UI demo、模拟器或 TestFlight carrier build 都不能代替真实部署和跨端验收。

验证阶段只开放 20 个 active pair；达到 15 个 active pair 时由 Worker/D1 返回 warning。该 admission
是控制面验证 cohort 的运营边界，不是 TestFlight 名额、provider seat 或 iOS 本地计数器。

## 信息架构

### 连接

未配对时只显示邀请、扫码/短码/完整内容、认证短语和明确错误状态。邀请无效、容量已满、二维码
过期、Worker 不可达、provider 不可达和桌面拒绝必须是不同状态。

### 对话入口

默认页显示桌面 canonical conversation projection 的标题、最近状态、更新时间和是否需要用户操作，
支持本地过滤、新建、下拉刷新和进入详情。离线或 desktop 不可达时只显示带时间戳的只读缓存。

### 对话

对话页承载消息、流式输出、composer、停止 turn、审批和刷新。iPhone 只保存未发送草稿；恢复前台
后先重连并刷新 canonical thread，再允许发送。

### 设置

设置只包含连接状态、设备、通知、隐私、兼容信息和撤销。Ably、Cloudflare 或腾讯配置不暴露给
普通用户；provider 选择是产品/运营 decision，不是客户端偏好。

## 状态规则

- `paired_ready` 只能由 selected transport 已连接且 canonical refresh 成功共同建立。
- transport connected 不证明 desktop runtime、conversation 或 provider release readiness。
- command 未知终态时禁用重复发送并先刷新 canonical state。
- desktop 不可达时保留草稿和只读 projection，不创建云端命令队列。
- 推送只说“OPL Link 有更新”；打开 App 后再读取真实内容。
- revoke 开始后立即停止新命令；终态要求 D1 token renewal denial 与 desktop detach readback。

## 当前证据边界

conversation-first SwiftUI、E2EE、Ably adapter、Worker/D1、desktop Connector 和 deterministic tests
是 current source truth。真实 endpoint、跨端配对、消息往返、APNs、三网和 TestFlight qualification
仍是 `active_gap`。已上传的 TestFlight build 只属于 carrier evidence，不属于产品可用性证据。
