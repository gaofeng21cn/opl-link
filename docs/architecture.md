# OPL Link 架构

OPL Link 采用 **Web · iOS · Android 三端同构架构**：`web/` + `shared/` 承载统一的 React + TypeScript 业务界面、`Noise_IK` 端到端加密与 WebRTC/Relay 协议核心；iOS（`Sources/OPLLink` + `LinkCore`）与 Android（`android/`，`cn.onepersonlab.opl.link`）为原生超薄安全壳，仅提供 `window.__OPL_LINK_NATIVE__` 注入、Keychain / Keystore 硬件加密凭据、系统级 OIDC PKCE 登录、iOS HPKE 推送与单次手机能力扩展、Android OTA 自更新，以及老版本升级时的无损会话收编与历史缓存自清洁。各端经 `loopback.call` 桥访问电脑端 `/api/link/`，继续同一个宿主 Harness 的 thread、turn、item 和 pending request，不启动第二个 runtime。

跨端 authority 由 App 的[产品合同](https://github.com/gaofeng21cn/one-person-lab-app/blob/main/contracts/app-remote-companion.json)、[业务 wire](https://github.com/gaofeng21cn/one-person-lab-app/blob/main/contracts/app-remote-companion-wire.json)和[互联网接入合同](https://github.com/gaofeng21cn/one-person-lab-app/blob/main/contracts/app-remote-companion-internet.json)持有。Studio 持有本机配对 claim、设备 bearer、方法白名单和 workspace 边界；Link 服务只持有账户隔离的传输身份与授权关系，不读取对话明文。

## 可选手机扩展边界

App 的[手机扩展合同](https://github.com/gaofeng21cn/one-person-lab-app/blob/main/contracts/app-remote-companion-extensions.json)是唯一权威。主链路不依赖连接器；普通请求不注册手机工具、不追加手机能力提示、不因手机权限失败改变远程执行。模块授权与当前请求选择分开，按精确电脑、手机、thread、请求和活动租约约束；断线、后台、撤权和超时使扩展作用域失效，不能换另一台手机代办或自动重放写入。

复用方向是固定 DSH mobile 原生 Apple API 与 Gateway 的参数/结果校验，保留 OPL 的薄 Swift/Studio 适配；不引入 KMP、第二执行器或全局手机工具目录。上游连接器不是任意 iOS App 的界面自动化。当前 Codex 的 turn start/steer 缺少已验证的按请求动态工具入口，因此 Link 采用安全的显式上下文路径：手机前台执行用户选择的能力，把有界结果附加到一条 outgoing message，发送后清除。照片附件的现有用户主动上传路径继续属于主功能。

本仓 `service/` 实现托管 Node Relay，固定复用 MIT DSH Remote Gateway/Store/crypto/protocol 原字节。每个经 Gateway 验证的有效普通或管理员账户使用独立 Gateway/Store 和虚拟 HTTP server；两种角色取得相同伴侣设备权限，不传递 Gateway 管理权限。公共 upgrade 路径按 scope 分发后，仍由上游设备 token 完成 hello 鉴权。设备目录与连接再按准确 Host grant 过滤。持久文件保存 token hash、账户设备和授权关系，短时 enrollment 响应只保存在内存；不保存 Gateway token、密码或本机业务 claim。

服务构建由本仓镜像 workflow 持有，输出 immutable digest、provenance 与 receipt；独立部署实例（如受托管的生产运维基础设施）持有域名/证书、持久 secret/volume、单副本单 writer 部署及公网资格。更新沿用持久 secret，保持账户 scope 与 Store verifier 稳定。详细环境与验收入口见[服务工程说明](../service/README.md)。

服务端默认交付为一个镜像、一个容器：固定上游 Relay 与官方 coturn 保持独立程序，在同一入口下启动和停止。
配置 TURN 后，任一子进程意外退出都会终止整体；健康检查覆盖两条服务路径。未配置 TURN 时仍可运行 Relay。
Instance 持有公网端口与地址、挂载配置、密钥和持久卷；容器内以 UID/GID 1000、无额外 capabilities 运行。
本地容器验证不替代固定镜像上线与公网原生验收。

## 连接与信任

手机端的 AppModel 管理 Gateway 登录、电脑目录和视图范围。每台电脑各有一个 HostSession，持有独立的 LinkAPI、连接周期、SSE、目录、审批与编辑器状态。聚合视图按电脑和项目呈现，用户打开对话或请求时使用其所属 HostSession。查看范围的变化不重连，网络变化及前后台生命周期分别恢复仍在线的电脑。Keychain 中的传输标识按电脑隔离，桌面仍是会话历史与执行的权威。

二维码携带内置服务 origin、公共 account scope、host device ID、公钥、一次性 enrollment token，以及 120 秒本机 claim code 和到期时间。客户端拒绝重复字段、混入 endpoint、未知参数、非规范密钥和过期链接；扫码直接解析，不打开网页。用户确认电脑身份后，手机先把该 `origin | scope | hostDeviceID` 对应的稳定 X25519 私钥/设备 ID 保存到 Keychain，再 enrollment。每台电脑使用独立的手机传输凭据，撤销一台不会影响其他电脑。scope header 只做路由提示，真正鉴权使用 scoped device token。

正常构建只接受内置 `https://link.medopl.com` 与系统信任证书；HTTP redirect 全部拒绝。Debug 显式环境开关只允许 loopback 服务，普通 LAN HTTP 不获例外。手机使用 `URLSessionWebSocketTask` 连接 `/ws/v1/connect`，按服务器实际能力协商 LAN/P2P → TURN → WSS Relay。首次 Direct 尝试仅使用 STUN 与主机候选；失败后关闭整条旧连接，另建 TURN-only 连接（仅在服务配置和能力存在时），再失败则另建 Relay-only 连接。每次都使用新的 connection ID、Noise 会话和 epoch，在任何业务请求发送前完成选择。无需用户配置外部 VPN、TURN 或网络参数。

WebRTC 使用固定 `stasel/WebRTC` 157.0.0 的 Apple XCFramework，来源为 WebRTC M157 commit `95554e4a0c5c343fdc989387d9d0ce18e2a2294b`，二进制 SHA-256 `ffb1221be2138ecc6bc92300ae4f0157e18694d652db9921e4251992ea91a328`。SwiftPM 两个锁文件同时固定包 revision。libwebrtc 持有 ICE/DTLS/SCTP；原生适配只创建可靠、有序的 `dsh` DataChannel，不创建音视频轨道或申请麦克风/摄像头权限。扫码相机权限沿用原有用途。

扫码预览由 `AVCaptureDevice.RotationCoordinator` 根据实际相机和预览 layer 提供旋转角度，通过 KVO 更新 `AVCaptureConnection.videoRotationAngle`，并在布局及界面旋转完成后重新应用。使用 preview 专属角度，不把屏幕宽高、机型或固定横屏角度作为相机方向来源；观察器随 scanner controller 释放。

`signal.offer`、`signal.answer`、`signal.ice` 与 `transport.selected` 复用固定 DSH Remote v1；ICE 配置从 scoped bearer 鉴权的 `GET /api/v1/turn/credentials?connection_id=...` 获取，短期 TURN 凭据只留在当前连接内存。协商时限按上游服务器提示限在 6–12 秒，无 STUN/TURN 时最多 4 秒尝试同 LAN。DataChannel 密文沿用上游 `RTCH` 12-byte header、8 KiB chunk、4 MiB/8 inflight/30 秒重组上限，并设发送积压与 15 秒发送时限。

控制 WSS 在 DataChannel 使用期间保持活跃。当前客户端不宣告 control-resume/lease 能力；WSS 关闭、超过 75 秒无控制帧、ICE/DataChannel 失败时立即关闭当前会话，后续恢复从新连接重新同步。路径证据仅取实际 succeeded selected/nominated ICE candidate pair；host/private 路径识别 LAN，公网直连为 P2P，至少一端 relay candidate 为 TURN，WSS 密文为 Relay。对外证据仅包含路径、候选类型、状态、实际密文字节计数和 fallback 标志，不含地址、SDP、candidate ID 或凭据。

加密固定为 `Noise_IK_25519_ChaChaPoly_SHA256`。客户端绑定 MIT `swift-libp2p/swift-noise` 的固定 revision；状态机、密钥推导和 UInt64 nonce 全由库持有。prologue 绑定 connection、host 和 client ID，host static key 固定为二维码公钥。业务 claim 只在 IK 完成后发送。新连接使用新的握手和独立双向计数；发送严格串行，发送失败即关闭该通道，不以相同 nonce 重试。

strict wire decoder 在 Foundation 解析前拒绝重复 JSON 名称、无效 UTF-8 和过深嵌套；Base64URL/标准 Base64 都校验规范形式。Relay counter 必须为连续安全整数。Noise 帧不超过 65,535 bytes，分片采用上游 `DSHF` 17-byte header 与 48 KiB chunk，完整消息最多 4 MiB、最多 8 个并行重组；重复、乱序、长度或认证失败关闭通道。

Keychain 使用 `kSecAttrAccessibleWhenUnlockedThisDeviceOnly`。每 host transport context 保存私钥、设备 ID、access/refresh token 与 expiry；Connection 保存固定电脑公钥和本机业务 bearer。刷新后的凭据必须安全保存成功才能使用；只有用户确认新二维码且服务明确返回 `DEVICE_REVOKED` 时，才可生成新的手机身份，自动重连不更换身份。未知 claim 结果要求在电脑生成新二维码。手机移除连接先取得本机 owner 的撤销 ACK，再尽力 REST self-revoke 传输关系，并清理该 host 的 Keychain context；Relay 故障不阻止已确认的本机移除。

## 同步、移动优化与多 Harness 独立宿主

业务仍是 JSON + SSE（`opl_link_studio_wire.v2`）。loopback 使用固定虚拟 origin `http://127.0.0.1:43177`，不创建 HTTP 监听端口，路径只允许 `/api/link/`。`http.open` 放行 `accept-encoding`，允许客户端在 JSON 请求携带 `Accept-Encoding: gzip` 并以 Darwin 原生 `zlib` 在限定上限内解压；SSE `/events` 与二进制 `/download` 保持未压缩流。兼容老版本拒绝 `accept-encoding` 请求头的旧宿主时，客户端会按连接 epoch 自动降级重发该只读请求。

为避免数十 MB 历史对话在移动端重复全量下载，协议与客户端采用四层优化：
1. **瘦身投影与按需展开**：`readThread` 支持 `slim: true`，裁剪已完成历史轮次中冗长的命令输出、工作区工具明细与大段推理内容（保留用户/助手对话正文、全部 turns 归纳生成的 `artifactsSummary` 以及活跃轮待审批且 `<= 65536` 字节的完整 `fileChange` diff）；点开某条截断过程步骤时调用 `readThreadItem` 按需读取全文。审批面板在检测到 `fileChange` diff 超过 65536 字节或尚未完整取回时会展示提示并继续渲染可用预览，同时仍允许用户单次放行或回电脑审阅。
2. **轮次窗口与活跃尾轮同步**：首屏拉取尾部 `tailTurns` 轮次，向上翻历史按 `beforeTurnId` 分页前插且保持阅读锚点；流式增量期间 `SessionProjection` 区分活跃轮刷新（`needsActiveTurnRefresh`）与目录刷新（`needsDirectoryRefresh`），仅带 `afterTurnId` / `ifRevision` 拉取活跃尾轮并在命中 `unchanged: true` 时跳过下载。
3. **加密只读磁盘缓存**：`ThreadCache` 使用 `.completeFileProtection` 在 `Caches/OPLLinkThreadCache/` 按 `ownerKey` 哈希分区保存最近读取的瘦身快照（上限 50 MiB / 100 条对话、按修改时间 LRU 淘汰），供点击对话 0 ms 渲染并用 `ifRevision` 与电脑核对，撤销设备或退出账号即清除。该缓存是非权威只读加速层，不替代电脑权威状态。
4. **电脑端独立后台与多 Harness 适配（归属 [`opl-fleet-bridge`](https://github.com/gaofeng21cn/opl-fleet-bridge) `modules/fleet-link/`）**：除内置于 OPL Studio 外，电脑端独立跨平台 Node.js 常驻后台 `opl-link-host`（复刻固定字节校验的 `ds-harness-remote` carrier，配置与状态统一受 OPL 目录契约管理并兼容收编历史 `~/.opl-link-host`）及 macOS 原生菜单栏伴侣 `OPL Fleet Bridge.app` 统一在 `gaofeng21cn/opl-fleet-bridge` 仓维护，基于 `OPLMenuBarKit` 实现单图标常驻并与 OPL App（`opl-app-bridge.sock`）协同避让。通过统一 `MultiHarnessRouter` 同时接入：
   - **Codex** (`readwrite`)：优先连接共享 `codex app-server daemon`（`proxy --sock`），缺失时平滑回退独立 `codex app-server --stdio`；
   - **Claude Code** (`readwrite` / `readonly`)：扫描 `~/.claude/projects` 原生会话，通过 `claude -p --output-format stream-json` 执行与续聊；
   - **Antigravity CLI** (`readwrite`)：对接官方 `agy acp --stdio`（`session/list` / `load` / `new` / `prompt` / `cancel`），并支持把只读桌面会话一键接力到新的 ACP 会话；
   - **Antigravity 桌面端** (`readonly`)：严格只读监听本地桌面会话 `transcript.jsonl` 日志提供实时进展与产物查看；
   - **历史兼容 DSH** (`readwrite` / `readonly`)：保留对存量 `~/.dsh/sessions` 的只读与兼容桥接能力。
   每个 Harness 在 `/bootstrap` 中声明各自 `mode` 与 `capabilities` 集合，手机端据此精确控制能力展示、屏蔽只读会话写操作，并将各对话路由至所属 Harness。

`http.open` 的 body 与 `http.read` 的 data 使用上游标准 Base64；每个请求句柄绑定确切 Noise session epoch。旧连接的迟到 RPC、分片、stream handle 和取消结果不能进入新连接。

SSE 复用原有 UTF-8 字节 parser，保留 LF/CRLF 空行边界。达到 64 MiB、收到 EOF 或断线后重新建立流。新连接收到 `host/ready` 并读回目录、当前对话和待处理请求后才允许写入，模型列表随后独立读取。重连时保留上次的阅读内容，旧审批句柄失效。没有游标的文本增量触发 350 ms 合并重读，避免在恢复快照上重复追加。

永久关闭客户端前先停止其重连和凭据请求，再关闭系统网络会话。重新连接时，手机从已配对电脑的认证启动响应刷新显示名称，保留现有授权。旧名称的 `.localdomain` 后缀在显示时省略。

未知 turn/审批/停止结果不重放，不建立离线命令队列。未确认状态按稳定电脑/thread 保存在受保护偏好中，切会话、前后台或重建 transport 不会清除；完成当前 owner 读回后，用户可核对桌面并解除提示。回调检查 epoch、精确 client 和 thread；旧异步结果不清空其他会话草稿或替换当前请求。

## 文件与本机数据

每消息最多五个附件，每个 10 MiB。先创建绑定设备与精确 thread/workspace 的 upload，托管连接按 128 KiB、直接 HTTP 按 512 KiB 顺序追加，并检查 receipt offset、总尺寸及 ready 状态。托管 HTTP 将上传 JSON 再编码为 base64；JSON 不额外转义 `/`，单次追加含两层 base64、Noise 与分片开销保持在 256 KiB 内，适配既有 30 秒 RPC 预算，服务端单片上限仍为 512 KiB。turn 只携带 uploadId，接受后释放 upload receipt。未知 append 不推进本机 offset，也不发送引用它的 turn。

下载以 512 KiB 范围请求进行，首片记录 ETag 与总尺寸，后续发送 If-Match，并核对 offset/eof。数据直接写受保护 `.part` 文件；变化、越限、中断或失败删除 partial，最大 256 MiB。文件仍由 Host 的 canonical workspace/realpath/symlink 边界授权。Markdown 使用同一原生阅读器（最多 2 MiB），其余格式 QuickLook/系统分享。

历史仅为当前运行内存投影；草稿、置顶和未知操作提示写受文件保护的本机偏好，按稳定电脑/thread 归属。没有第二套历史数据库、模型凭据或 Package 管理。

## 复用来源

网络、RTC 分片和 loopback 使用 DSH Remote v1 协议；Noise 状态机使用固定版本的 Swift 开源库，ICE/NAT 使用持续维护的 BSD WebRTC 运行时。DSH Go 用于界面研究，未复制其界面源码或素材。旧 Ably、腾讯 IM、Cloudflare Worker、独立 Connector、Go 配对服务和私有加密 envelope 不进入当前运行路径。

原生目录使用 canonical project identity，显式 temporary 标记和 Studio 同源的旧 scratch 目录规则将无项目会话投影到单独的临时对话分组；同一 thread ID 的重叠列表记录仅保留最新 owner 快照。NWPathMonitor 监听前台路由变化，通过原有 connectSelected epoch／Noise 重建路径恢复；不重放业务 mutation。

### 浏览器云端工作台 (`web/`)

`web/` 为 OPL Link 提供任意浏览器可用的无状态云端入口（容器可部署至 `min-instances=0` Serverless 环境）。架构采用「控制鉴权 BFF 与密文数据面分离」设计：
- **无状态 BFF（`web/server/`）**：仅处理 OPL Gateway 账号/2FA 登录与 `cloud.medopl.com` `service-grant` 换票，使用 AES-256-GCM 加密 `HttpOnly; Secure; SameSite=Lax` Cookie，不落地数据库，不接触任何对话内容；通过强 CSP、`Sec-Fetch-Site` 检查与退出时 `Clear-Site-Data` 隔离风险。
- **浏览器端直连 Relay + Noise IK E2EE（`web/src/protocol/`）**：前端在内存生成临时 X25519 密钥对（不写入 `localStorage`），通过带 Origin 白名单的 `wss://link.medopl.com/ws/v1/connect`（`Sec-WebSocket-Protocol: opl-link.v1, opl-account.<scope>`）直连中继并端到端完成 `Noise_IK_25519_ChaChaPoly_SHA256`、`DSHF` 分片与 `loopback.call`，并在标签页关闭或退出时调用 `/api/session/revoke` 吊销临时设备授权。

### 上游 `f214c5a` Host-grant 适配边界

固定的上游 `f214c5a` DSH Remote Gateway 尚未提供内置 Host-grant 授权回调，因此 `service/src/grant-control.ts` 组合了公开的 peer Map 注册点与 WebSocket `EventEmitter` 消息监听器：仅在 `connect.request` 前叠加精确的 OPL Host/client 授权检查，其余协议状态机与连接生命周期完全委托给原始监听器处理。若检测到监听注册顺序漂移会按 fail-closed 拒连；待上游提供原生授权回调时再替换该适配器。socket 替换、迟到帧、监听异常与撤销均有对应自动化测试，日志中抑制 socket 地址且不记录 SDP/ICE 凭据或内容。

## Cloud Web 连接观测与目录投影

`web/src/protocol/RelayTransport` 是当前 Cloud Web 的唯一数据通道，路径固定为 `relay`。它按浏览器可观察到的 WebSocket envelope 与加密 relay frame 的 UTF-8 字节累计业务中转数据，`LinkAPI.transportStats()` 向页面提供只读观测。`BrowserSession` 按 Host 汇总本次登录期间的中转字节（覆盖连接重建和 Host 撤销）；页面层将增量持久化到浏览器 `localStorage`，仅保存聚合计数与重置时间，不存凭据或对话内容，可一键清零。该数据不计 TLS/TCP 等协议开销，不等于服务端账单统计，也不进入业务 wire 或对话内容。

Cloud Web 与 iOS 的 Harness 筛选统一把 `antigravity-cli` 和 `antigravity-desktop` 归一为 `AGY`。目录分组采用三段排序：1）非 `antigravity-cli` 的真实项目分组；2）`AGY CLI` 独立次级分组（`harness:antigravity-cli`，位于项目分组之下、临时对话之上，满足独立管理需求而不占顶部筛选位）；3）临时对话分组（按归并后的 Harness key 划分，防止同名重复分组；Cloud Web 使用 `scratch:antigravity` / `scratch:codex` / `scratch:dsh`，iOS 使用 `projectless:antigravity` / `projectless:codex` / `projectless:dsh`）。Cloud Web 对话行采用单行紧凑结构并接入 `LinkAPI.setArchived`。归档操作按 Harness `capabilities` 中的 `setArchived` 开放，保留旧 Codex Host 的兼容路径，未知 Harness 没有能力声明时不显示操作（包括只读模式下明确声明能力的 DSH）。

DSH session 日志没有归档字段。`DshAdapter` 使用 Host 私有目录中的 owner-only JSON 元数据保存已归档的 session ID，读取时把该集合映射成 canonical `archived` 字段，`setArchived` 只修改元数据并发布目录刷新事件。DSH 日志仍是历史和正文权威。损坏或缺失的元数据按空集合处理，写入采用现有原子 `readPrivateJson`／`writePrivateJson`。
