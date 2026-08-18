# 产品体验

Owner: `opl-link`（iOS 体验实施）
Cross-surface authority: `one-person-lab-app/contracts/app-remote-companion.json`
State: canonical conversation source and deterministic demo are verified; Link Service/Tencent live path remains open

## 产品定位

OPL Link 面向已经在个人电脑上使用 OPL App 的用户。手机端解决离开电脑后的轻量连续工作：
查看桌面 canonical conversation/thread、继续文字对话、停止当前 turn、处理允许的审批和接收
通用更新提醒。它不是移动版 OPL App，也不暴露模型、权限、Package、终端或文件系统管理。

OPL Link 的核心对象始终是 Codex canonical conversation/thread。`task` 只可作为桌面对话的标题、
状态等元数据或虚拟分组，也可保存可选的 OPL Flow、Ledger、Linear 外部引用；它不代表一个由
iPhone 管理的工作项。OPL Link 不创建或管理 owner、deadline、dependency、stage、lifecycle，
也不提供任务控制面。

App Store 和主屏名称均使用 **OPL Link**。首次打开直接进入连接流程，不使用营销落地页。
应用内以 **One Person Lab** 作为母品牌；`remote_companion` 仅为内部 surface ID。

## 核心流程

1. 用户从邀请入口取得一次性资格，在桌面 OPL App 的 Settings 中选择“连接 OPL Link”。
2. iPhone 扫描桌面生成的短时一次性 QR；无相机权限时可输入桌面显示的 12 位配对码，或粘贴完整配对内容。短码只经配置的 Link Service origin 解析出一次性 pairing context，再走同一 claim、认证短语和桌面确认流程。
3. 两端显示同一认证短语，用户在桌面本地确认后，Link Service 才创建 pair-specific 腾讯 IM 身份。
4. iPhone 首次同步桌面 canonical conversation projection；同步完成前保持只读。
5. 用户进入 conversation、发送文本或执行允许动作。未知终态先刷新 canonical thread，不盲目重发。
6. 任一端撤销配对后，iPhone 清除 Keychain pair material；再次使用必须重新受邀配对。

上述流程的本地实现由 deterministic fake service/transport 覆盖；官方 Tencent SDK source 已接入，
但真实 Link Service、Tencent app credentials、桌面 connector 和 Tencent IM provider readback 仍需跨仓 owner
readback。当前 iOS 产品 model 和 UI 已统一为 canonical conversation/thread；v1 协议中的 task-named
值只承担桌面兼容，不进入用户信息架构，也不形成任务控制面。安装、启动或查看邀请页都不创建
腾讯 IM UserID，也不占用 active pair seat。TestFlight 名额不参与产品准入判断。

## 信息架构

### 连接

未配对时只显示邀请验证、扫码/12 位短码/完整配对内容粘贴、认证短语确认和明确错误状态。容量已满、邀请无效、
二维码过期、桌面拒绝和网络错误必须是不同状态；不得用假在线状态掩盖 Link Service 失败。

### 对话入口

默认页是桌面 canonical conversation projection 的列表，显示标题、最近状态、更新时间和是否需要
用户操作，并可搜索、新建、下拉刷新和进入详情。主导航只保留“对话”和“设置”，不提供独立任务页。
离线或 desktop 不可达时可以显示带时间戳的本地只读 projection，但不能显示为正在运行或已完成。

### 对话

对话页承载已有消息、流式输出、文本 composer、停止 turn 和刷新。iPhone 只保存未发送草稿；
应用恢复前台后先重连并刷新 canonical thread，再允许发送。conversation ID 只能来自桌面
canonical thread readback，不能从 task 标签或 provider history 推断。

### 审批

只呈现 desktop owner 明确投影的低/中影响审批，并在提交前要求显式确认。高影响审批、任意 shell、
文件写入、provider/model/permission 修改和 Package 生命周期操作始终留在桌面。

### 设置

设置只包含连接状态、设备信息、隐私说明、兼容信息和撤销配对。它不复制桌面 OPL Settings，
也不展示腾讯或 Ably 的 provider 配置。

## 状态与失败原则

- `paired_ready` 只能由 transport 已连接且 canonical refresh 成功共同建立。
- transport connected 不证明 conversation、provider 或 desktop runtime readiness。
- command 返回未知终态时禁用重复发送，先刷新对应 canonical thread。
- desktop 不可达时保留草稿和只读 projection，不创建云端命令队列。
- 推送只说“OPL Link 有更新”；用户打开 App 后重新拉取真实内容。
- invite/capacity/revoke 的终态来自 Link Service，客户端不得本地推断席位已释放。

## 可访问性与隐私

所有核心动作必须有 VoiceOver label、Dynamic Type、足够对比度和不依赖颜色的状态表达。扫码必须
有 12 位短码和完整配对内容粘贴 fallback。日志过滤同时覆盖 conversation 与旧 v1 task
字段，只记录不透明 ID、状态和错误分类，不记录 conversation 文本、workspace 路径、密钥、UserSig
或邀请凭据。通知、系统截图和 app switcher snapshot 的 carrier 级隐私验收仍属于 TestFlight 前工作，
当前本地 source/test 不能替代该证据。

## 非目标

MVP 不支持本地 Codex runtime、多用户协作、云端 conversation 迁移、文件上传、任意终端、离线命令、
provider/model 编辑、Package 管理、任务 owner/deadline/dependency/stage/lifecycle 管理、iPad 专用
工作台或 Apple Watch 客户端。
