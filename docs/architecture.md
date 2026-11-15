# OPL Link 架构

OPL Link 是 SwiftUI 客户端。`LinkCore` 负责 wire、投影、配对链接校验和受限文件引用；App 层负责 Keychain、本机偏好与原生界面。手机经选定 Studio Host 的 `/api/link` 连接已有 `opl-codex-native` 实例，Host 转发到同一 Codex App Server，手机与桌面使用相同 thread、turn、item 与 pending request ID。

App 产品合同位于 [one-person-lab-app](https://github.com/gaofeng21cn/one-person-lab-app/blob/main/contracts/app-remote-companion.json)，跨端字段位于其 [wire contract](https://github.com/gaofeng21cn/one-person-lab-app/blob/main/contracts/app-remote-companion-wire.json)。Studio 持有路由、桌面配对设置、设备授权、方法白名单和 workspace 访问边界。本仓不另建独立 Connector、云服务、通用协议或 runtime。

## 连接与信任

配对链接仅包含显式 endpoint 和 120 秒单次 secret。claim 后的设备 bearer 只存于 `kSecAttrAccessibleWhenUnlockedThisDeviceOnly` Keychain；Host 仅持有 token hash 与设备元数据。30 天凭据过期或撤销后重新配对。claim 成功但 Keychain 保存失败时，客户端会尽力撤销刚获得的自身授权，并显示连接错误。设备 bearer 只可访问 Link 路由，不能调用通用 App API。

正常构建仅接受系统信任的 HTTPS origin，拒绝用户信息、查询、fragment 和路径穿越，所有 HTTP redirect 都被拒绝。HTTPS 终止点属于用户信任边界；这是到选定 OPL endpoint 的 TLS，不声称应用层中继 E2EE。仅 Debug、显式环境开关且 loopback origin 时允许 HTTP，普通局域网 HTTP 不获例外。endpoint 改变必须重新配对。

## 同步与写入

JSON 承载 bootstrap、invoke 与文件操作，SSE 承载 canonical 事件。每次选定连接建立新 epoch，所有异步回调同时检查 epoch、客户端对象和需要时的 thread selection，避免旧电脑或旧会话响应覆盖当前界面。

SSE 直接按 UTF-8 字节保留 LF/CRLF 空行帧边界，不使用会跳过空行的 `AsyncBytes.lines`。SSE 不提供可恢复 cursor，因此文本 delta 只触发 350 ms 合并后的 canonical reread，不在恢复快照后追加可能重复的文本。连接恢复先读 bootstrap、目录、活动对话和 pending requests，再允许发送。应用进入后台时记录 suspended 状态并断开实时读取，下一次 active 时重新同步，覆盖 background → inactive → active 的系统转换。取消的旧同步请求不会将恢复中的连接再次标为断开。

每次写操作有唯一 requestId，Host 执行去重和冲突检查。请求结果未知时读取 canonical 状态并要求用户核对，不自动重放 mutation。手机没有离线命令队列。模型和权限来自 owner，不在手机保存凭据或创建平行策略。

## 文件与本机数据

附件最多五个、每个 10 MiB。下载使用 URLSession 文件流，不将 256 MiB 文件整体载入内存。Host 校验 canonical workspace 的 realpath、symlink 和尺寸；手机只接受安全相对路径，下载后放在具文件保护的临时目录，Markdown 文件使用同一原生 Markdown 阅读器预览（最多 2 MiB；更大文件使用系统分享），其余文件由 QuickLook 预览，并可由系统分享。历史只保留本次运行的内存投影；草稿和置顶写入受文件保护的偏好文件，凭据独立放在 Keychain。

## 已删除路线

旧 Ably / 腾讯 IM adapters、Cloudflare Worker、Go 配对服务、桌面 Connector Package、独立加密 envelope 和 provider cohort 发布路径已由本次重构移除。历史保留于 Git。当前路径只使用 Studio HTTPS + SSE，不保留运行时 fallback。
