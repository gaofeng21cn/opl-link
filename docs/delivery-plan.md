# OPL Link 交付边界

本轮交付目标是原生伴侣与托管 Relay 源码、当前跨端合同和可执行回归入口进入远端 canonical main，并发布固定摘要的 Node Relay 镜像供 Instance 部署与公网验收。Apple 分发和已安装桌面 App 更新属于单独交付。

## 已实现的源码范围

原生 iPhone / iPad 客户端包含扫码/粘贴配对、Keychain 设备连接、项目/对话目录、历史和实时同步、文字/照片/文件输入、补充与停止、单次审批及结构化问题、workspace 文件下载/QuickLook/系统分享，以及断网草稿和未知结果处理。Studio 端同一 owner 的接入由 `opl-studio` 实现。

本次新增手机能力面板和一次性上下文路径：用户明确选择日历、提醒事项、位置/地图、用户选图、音乐、健康摘要或 AlarmKit 闹钟后，Link 在前台执行对应 Apple API，把受限结果附加到当前消息，发送后清除。此路径不改变 Codex 工具目录，也不要求 Studio 全局注册 DSH 手机工具。源码已通过 iOS Simulator 编译；真实权限提示、健康数据返回、音乐资料库和 AlarmKit 呈现仍需物理 Duo 验收。

## 可选能力的交付顺序

手机连接器的产品 SSOT 位于 App 的[扩展合同](https://github.com/gaofeng21cn/one-person-lab-app/blob/main/contracts/app-remote-companion-extensions.json)。当前状态为原生显式上下文已实现、动态模型工具未启用，主功能仍按上述范围验收。

第一步验证 Codex 的可信请求来源和按请求工具目录隔离，覆盖普通电脑对话、手机普通远程对话、显式开启、下一请求恢复关闭、并发会话与撤权；无法证明时不接入全局工具注册。随后按日历/提醒事项/位置与地图/用户选图，音乐，最后健康摘要与 iOS 26+ 本 App 一次性闹钟的顺序做原生适配。每批独立核对 Apple API、用途说明、权限、前台限制和真机行为；不把合同、编译或模拟器结果写成实机能力已交付。

## 验证层次

| 层次 | 证据与完成含义 |
| --- | --- |
| 本仓源码 | `npm test` 验证确定性结构与 LinkCore 状态边界；CI 执行同一入口及未签名 iOS Simulator build |
| Relay 服务 | 独立 Node 检查、真实 WSS/Noise 测试与容器入口 smoke；镜像 workflow 发布 digest、provenance、source SHA/tree receipt，发布结果由实际 run 回读 |
| 公网部署 | Instance 消费准确镜像 digest，持有证书与持久卷；两组独立普通账号运行 `service/scripts/qualify-public.mjs` 验证公网 WSS、Noise、隔离与撤销，再由原生/Studio 回读同一 canonical 对话 |
| 原生模拟器 | Xcode 构建和 UI tests 覆盖项目目录、正文、Markdown 与审批面板；原生截图用于 iPhone/iPad 视觉回读 |
| source Host 联调 | 已在本地 Debug loopback 完成真实 Studio Host → ad-hoc 签名 iPhone 模拟器配对/Keychain、同一 canonical thread 续发、桌面 owner 回读、前后台重新同步、workspace 文件下载与 Markdown 正文预览；此为历史直连证据，新的互联网路径另列 |
| 真实 iPhone | 2026-11-17 从真实 Duo 回读为开发签名版 2.0.0 (build 5)；真实扫码配对、同一 canonical 对话续话、目录、文件预览、前后台恢复与蜂窝切网的既有业务验收来自 build 4，build 5 的安装回读不替代这些业务验收 |
| 大陆网络 | 真实蜂窝网络收发、build 4 前台关闭 Wi-Fi 后自动恢复均已通过 |
| 已安装与分发 | 本机 `/Applications/One Person Lab.app` 已更新为 26.11.16 本地开发版；iPhone Duo 已覆盖安装开发签名版；未进行 TestFlight 或 App Store 发布 |

本轮原生视觉以 DSH Go 为主要参考，已完成下列模拟器运行与截图回读：

| 设备 | 已验证范围 |
| --- | --- |
| 普通 iPhone / iOS 26.5 | 浅色默认字体目录、正文、Markdown、文件区；深色辅助功能大字体、审批动作、输入和旋转后的草稿连续性 |
| iPhone Duo / 专用 iOS 27.2 `24B91016s` | 通过 Device Hub 原生 Closed、Partially Open、Open 和 Rotate 控件运行；外屏/内屏、竖向系统栏、safe area、软件键盘避让；同一选中对话、实际键入草稿及当前审批在开合后保留；深色辅助功能大字体的结构化问题输入、翻题保留与提交动作可达 |
| 独立 iPad / iPadOS 27.2 | 目录、正文、Markdown、文件区；原生旋转和横竖屏分栏；作为独立设备类别，不代替 Duo |

Duo 的多显示器截图通过 `simctl io --display` 明确选择当前屏幕，未将默认截图得到的黑屏作为有效证据。UI tests 保留原生方向操作与草稿/关键控件断言；实际方向与布局以 Device Hub 和指定屏幕的截图回读为准。辅助功能大字体问题面板曾因 medium 高度不足使输入落在可见区外，已改用原生 large detent，并通过同一路径验证键盘输入、翻题和动作触达。以上覆盖不包含所有窗口尺寸或真机行为。

Duo 原生运行验收使用 iOS 27.2 SDK。当前源码 CI 的 Xcode 16.4 使用兼容标题栏验证最低系统构建；新导航 API 同时按编译器和运行系统分支，Xcode 26 起使用系统副标题。旧 SDK 的构建结果只证明兼容路径，Duo 分发候选须沿用现代 SDK 并完成对应原生验收。

模拟器演示明确标注示例数据，不用于证明真实连接、执行或文件可用。本版没有 APNs、Widget 和 Live Activity。产品源码可继续开发，release-ready 仍为 false。

## 本次互联网接入

此前已实现并验证原生 Relay-only、每 host Keychain identity/refresh、固定 host 公钥的 Noise IK、loopback HTTP/SSE、受限上传与 ETag 范围下载。上游完整 IK fixture 的双方固定 static/ephemeral、两步握手与双向密文逐字节通过；真实 Node clatterjs 1.0.0 与 Swift swift-noise 双向随机握手及最大分片尺寸帧互通通过。未签名 iOS Simulator 构建通过。

本轮任务专用 Duo 模拟器的扫码电脑身份确认、键盘输入与原生旋转草稿连续性 2 项 UI tests 通过，截图已回读。本地实际 Relay + DSH Host 与 Swift 客户端已完成 enrollment、固定公钥 Noise 内 claim、同一 canonical thread 读回、1 MiB + 117 bytes 分段 upload/inspect/delete、Range 下载全文比对、SSE ready、重新连接和双层撤销；执行器使用隔离的 canonical fakeCodex fixture。公网 WSS 与 TURN 补充证据见下；真实模型、物理手机与移动网络切换仍单独验收。服务部署、远端 SSOT 吸收与 Apple 分发分别由当前任务 owner 收口。

原生 App 的实际 Relay/Host UI lane 已通过：扫码后人工确认电脑指纹、真实 Keychain 保存、读取 `thread-source`、键入草稿、Home → active 后重新同步并保留草稿、terminate → launch 不消费 QR 而从 Keychain 恢复，再次打开同一 thread 保留草稿且可写。该用例全程没有发送业务 turn。与上面的 Swift Core 文件/撤销链路共同证明本地真实 transport 和原生持久化；公网服务部署与移动网络仍由相应验收另行证明。

## 直连优先扩展

原生实现已加入成熟 WebRTC DataChannel 和上游信令/RTCH 分片，按服务实际能力依次尝试 LAN/P2P、TURN 和 WSS Relay；失败路径使用 fresh connection/Noise，业务未知结果继续禁止自动重发。`RemoteLiveTests/testManagedRelayRealHost` 对实际选择路径校验候选 pair 与双向密文字节；可用 `OPL_LINK_EXPECT_TRANSPORT` 指定本次应证明的 lan/p2p/turn/relay，并输出不含地址或凭据的 `OPL_LINK_TRANSPORT_EVIDENCE`。Debug `OPL_LINK_TEST_TRANSPORT=turn|relay` 只用于隔离资格验证，Release 沿默认顺序。

本次新增 RTCH 边界、真实 selected candidate 分类、TURN/Direct ICE 过滤、scoped ICE 请求及托管上传预算/多片完整性测试。`npm test` 31 项中 29 项通过、2 项外部联调按未配置跳过；未签名 iOS Simulator 构建通过。

隔离 canonical fakeCodex Host 与任务专用 iPhone Duo / iOS 27.2 的实际原生验证：

| 数据路径 | 真实证据 | 结果 |
| --- | --- | --- |
| LAN | selected host/host、succeeded；1,902,342 bytes 发送 / 724,911 bytes 接收 | 3.347 秒，1 pass / 0 skip |
| Direct 故障后 Relay | Host 不提供 RTC backend，客户端真实 direct attempt 后 fresh Relay/Noise；candidate 字段均 null、relayFallback=true；1,901,902 / 724,915 bytes | 8.555 秒，1 pass / 0 skip |
| TURN | 原生 coturn 4.19 + 官方 werift Host；selected relay/prflx、succeeded；1,902,344 bytes 发送 / 724,915 bytes 接收 | 3.211 秒，1 pass / 0 skip |

已通过的三条 lane 均完成 enrollment、加密 claim、同一 thread 读回、1 MiB + 117 bytes 多段上传/inspect/delete、512 KiB + 31 bytes 范围下载全文比对、SSE、fresh reconnect 与双层撤销；没有发送真实业务 turn。该证据不代表物理 iPhone、真实模型或移动网络验收。

TURN lane 通过 Debug TURN-only 选择隔离数据路径；真实候选和双向业务证明 TURN，不能用配置字段或通道打开替代。最初 Docker loopback 映射可分配候选但返回数据不持续；同一官方 Host/客户端切到同 namespace 的原生 coturn 后完整通过，未修改 RTC/Noise 协议或放过 ICE failed。

## 一体化服务交付（2026-11-16）

服务端交付改为同一镜像内运行 Relay 与固定官方 coturn，统一生命周期和健康检查。
一体化镜像已由 Instance 部署 `43848193586` 上线，公网资格 `43848697943` 通过加密 WSS、双普通账号隔离和撤销。
最终观测 `43858422487` 确认一个容器、完整 34 项 TURN 协议/端口映射、一个 Ready Pod、零重启和联合健康。
固定镜像、回执及实例配置由 [Instance 服务文档](https://github.com/gaofeng21cn/opl-instance-medopl/blob/main/docs/runtime/link-service.md)持有。

新拓扑的原生 TURN 用例因配对过期跳过（0 pass、1 skip），需要重新验收；下文公网 TURN 成功记录属于旧的
分容器拓扑。实体 Duo 的业务验收已完成，但未采集手机实际 selected ICE pair，不能将其算作 P2P/TURN 路径证明。

## 公网 TURN 完整链路

2026-11-16，任务专用 Duo / iOS 27.2 经生产 `https://link.medopl.com` 与生产 coturn，连接外网 Mac Host；客户端源码 `d4b9a450ad57e0faff39ddb985c96e64b24aab23`，Studio `be442af2a3bbf6300cab335395b3db178675f816`，Host 原生 WebRTC provider 为 `@roamhq/wrtc` 0.10.0。实际原生用例 `external-host-managed-upload-be442af-d4b9` 在 168.887 秒内完成 enrollment、固定公钥 Noise 内 claim/bootstrap、同一 thread 读回、1 MiB + 117 bytes 分片 upload/inspect/delete、下载全文比对、SSE、fresh reconnect 与双层撤销；xcresult 为 1 pass / 0 fail / 0 skip，进程正常退出。

首连接实际 selected pair 为 local `relay` / remote `prflx`、`succeeded`，Noise 密文发送 1,890,810 bytes、接收 732,333 bytes，`relayFallback=false`。业务附件确实通过 TURN；末尾重新连接也完成 ICE/DataChannel 与加密业务。此前默认自适应公网用例已完成 direct attempt 后 fresh Relay 的同一完整业务链路。

托管上传使用 128 KiB 顺序追加，既有 30 秒 RPC 与 15 秒单 Noise 帧发送期限保持不变。新增回归对普通数据和全 `0xff` 数据分别验证 1 MiB + 117 bytes 的 9 片完整性：真实双层 base64、DSHF、Noise、RTCH 往返后 offset、全文和 SHA-256 一致；含 1024 bytes 测试 Authorization 值时，每次追加的 DataChannel 总字节最多 235,066，低于 256 KiB。服务端 512 KiB 上限与直接 HTTP 的 512 KiB 分片保持不变。

公网证据使用隔离 canonical fakeCodex fixture；物理 iPhone、真实模型业务、移动网络切换与 Apple 分发仍有各自验收入口。

## 真机请求面板修正

真实 iPhone Duo 已完成开发签名安装与首次启动。身份确认、原生旋转后的草稿保留、结构化问题翻题及键盘输入共 3 项 UI 测试通过；这些用例使用演示内容，桌面实际连接另行验证。

用户在真机上指出选项下半截显示不全。请求面板统一默认展开为大高度，长选项标题与说明按自然高度换行，正文可以滚动，键盘可随滚动收起；底部回答与审批动作保留在安全区域内。新增真机回归检查末个选项说明完整位于底部动作上方。

修复版在同一真实 iPhone Duo / iOS 27.2.1（24B91034）通过 `testStructuredQuestionKeepsAnswersWithKeyboard`，1 passed、0 failed、0 skipped，18.188 秒；末个选项完整可读、动作可点击，输入和翻题保留均通过。原始 xcresult summary 与两张原生截图保存在本次真机证据中。首次回归遇到手机切换应用及方向变化，未据此判定产品通过；独占测试窗口下的上述运行作为本次结果。

本次 Touch ID 请求来自 Xcode UI 测试初始化；用户随后明确标题为 “Enable UI Automation”，与 Apple 的 Xcode/XCTest 自动化授权一致。Link 源码没有接入生物认证，普通启动和配对不触发这项测试授权。

手机图标恢复为 Git `bd37760` 中既有的“手机、电脑与连接环”设计，保留原始 PNG 字节（SHA-256 `fdd99fa097ba161a752dda17fc81dd0299ab0dfe13bcbe529797df09ff9201fe`），替换临时链条图标。开发安装构建号递增为 2，应用标识保持不变，通过覆盖安装保留设备数据。

## 真机扫码取景方向修正（2026-11-16）

用户确认退出 Device Hub 远程控制后，系统相机与 OPL Link 取景均恢复正常；同时指出 Duo 展开后竖屏使用时，扫码画面仍横向显示。源码断点是预览只更新 frame，未设置 capture connection 的旋转角度。

本次使用 iOS 17 起提供的 `AVCaptureDevice.RotationCoordinator` 观察实际相机及预览 layer 的角度，在方向回调、布局及界面旋转完成后应用支持的 preview rotation。构建号升至 3，同一应用标识开发签名覆盖安装，保留原有数据。`npm test` 为 29 passed、2 外部联调环境 skip、0 failed；未签名模拟器构建、真机签名构建及签名校验均通过，CoreDevice 安装回执成功。

用户在退出远控的实体 Duo 上确认：展开竖屏、横放、再竖回时取景均正向。模拟器编译和既有演示 UI 回归不代替这一验收；本次结果来自用户直接操作，没有启动远程控制、手机截图或自动 UI 操作。真实配对与模型续话继续单独计数。

## 真实配对、目录与网络切换（2026-11-16）

公网入口恢复有效健康 JSON 后，用户在退出远控的实体 Duo 扫码并核对电脑，桌面 owner readback 出现新 iPhone 授权。手机于同一 canonical thread `01a1e307-aee6-7832-bc1d-5778ab1a64bd` 续发并收到 `OPL_LINK_IPHONE_OK_20261116`；canonical 记录已回读。用户确认前后台恢复正常；重开 App 后真实蜂窝发送得到 `CELLULAR_OK`，同一记录再次读回。上述结果证明真实配对和业务续话，未测量本次实际 selected ICE pair，不借此声称手机已走 TURN 或 P2P。

实机目录反馈对应 Host 的真实 65 行、37 个唯一 ID；iOS 原实现没有去重并直接按 cwd 分组。build 4 按 thread ID 保留最新快照，以 canonical project identity 优先分组；显式临时标记和 Studio 既有 scratch 路径统一进入临时对话，同名不同 ID 不合并，历史数据不删除。文件入口直接进入对话顶栏，NWPathMonitor 在前台路由变化后调用现有带 epoch 的连接恢复，禁止重放未知 mutation。

31 项核心测试通过、2 项外部环境跳过；未签名模拟器构建、开发签名真机构建和严格签名校验通过。独立 iPhone 17 Pro / iOS 26.5 的目录和文件入口 UI 回归 1 pass、0 fail，3 张截图已查看。真实 Duo 安装回执与应用读取确认 2.0.0 build 4；未使用同名 Duo 模拟器冒充安装，未清除手机数据和配对。用户已确认 build 4 的真实临时分组、重复项消除、device-check.md 正文预览和前台关闭 Wi-Fi 后自动恢复均正常。同一 canonical thread 于 19:37:03 收到切网消息，19:37:15 完成 HANDOVER_OK，已回读。文件分享与手机本次 selected ICE 路径仍不作通过声明。
