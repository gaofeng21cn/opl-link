<p align="center">
  <img src="assets/branding/opl-link-logo.png" alt="OPL Link logo" width="144" />
</p>

<h1 align="center">OPL Link</h1>

<p align="center"><strong>把 iPhone 安全连接到电脑上正在运行的 OPL App</strong></p>
<p align="center">随时查看和继续桌面 Codex 对话，不在手机上复制 runtime、历史记录或任务控制面。</p>

<!--
Owner: opl-link
Purpose: public_ios_product_entry
State: frozen_pending_manual_restart
-->

当前为长期保留、暂停开发状态（2026-09-06）。目标源码已存在，真实部署与跨端可用性尚未验收。
只有用户明确要求才重启；[冻结基线与分阶段重启计划](docs/delivery-plan.md) 是下一次开发入口。

## 产品边界

OPL Link 是原生 iOS 对话连接器。电脑继续拥有 Codex runtime、模型、权限、文件、Package 和
canonical conversation history；iPhone 只显示桌面投影并提交有限的对话动作。

用户可以安全配对、查看和过滤当前对话目录、打开或新建对话、发送文字、阅读流式输出、停止
turn、处理允许的审批、接收通用更新提醒并撤销连接。`task` 只可能是桌面对话元数据、虚拟分组
或外部 OPL Flow/Ledger/Linear 引用，不是 OPL Link 管理的工作对象。

## 当前目标架构

| 组成 | 责任 | 不负责 |
| --- | --- | --- |
| **OPL Link on iPhone** | 原生 UI、E2EE、只读 projection、草稿和允许动作 | Codex runtime、第二份 history、离线命令队列 |
| **Desktop OPL Connector** | canonical read/action bridge、加密事件和 pair detach | provider 策略、云端 history |
| **Ably Free** | 实时密文、连接恢复、Ably Push -> APNs | 明文对话、业务状态、action execution |
| **Cloudflare Workers Free + D1 Free** | 邀请、配对、短期 scoped JWT、设备授权、撤销 | 对话正文、pair master key、桌面 runtime |

两端只发起出站 TLS/WSS/HTTPS 连接，因此用户电脑不需要公网 IP、端口转发、VPN、Tailscale、
Cloudflare Tunnel、本机常驻公网 Service 或 OPL Cloud。Workers 按请求运行，D1 提供控制面状态；
免费额度内没有固定服务器费用。这里不承诺长期零费用或零维护；免费条款采用历史快照，
重启时复核账号、配额与真实流量。被连接的电脑仍须在线并运行 OPL App，睡眠或离线时手机只读。

验证阶段的 pair admission 由 Worker/D1 固定控制为 20 个 active pair，达到 15 个 active pair
触发 warning。这个验证 cohort 上限不属于 TestFlight，也不是 Ably provider seat limit；最终
公开发布前必须按真实流量和最新免费额度重新核验。

Ably 是目标 provider，不是已验证事实。第一道实施门是移动、联通、电信和代表性 Wi-Fi 下的
Ably realtime、Worker token endpoint 与 Ably Push/APNs 探针。只有探针证据不达标时，才允许
通过明确 decision 切换单一腾讯 IM cohort；不双写、不自动 fallback，已有 pair 重新配对。

## 当前状态

已存在：

- iOS 17+ SwiftUI conversation client、E2EE envelope、Keychain/projection 和 deterministic tests；
- provider-neutral transport/credential 外层和 Ably iOS adapter；
- `opl-link-desktop-connector` Package、Ably JS adapter、可靠性与幂等恢复；
- Worker/D1 routes、migration、scoped JWT、push registration、revoke 与本地测试；
- 旧 Tencent iOS/desktop adapters；
- 旧 Go + SQLite Link Service；
- 一份 TestFlight carrier build 证据。

旧 Tencent adapters、Go/SQLite Service 和 Tencent credential wire 不符合当前目标，均为待 Gate 1
后退役的迁移缺口，不是 runtime fallback。真实 Worker/D1 endpoint、真实跨端 pair/message/revoke、
APNs 与大陆三网仍未完成。`release-cohort.json` 使用 validation placeholder，不能当作已部署或 live qualification。现有
TestFlight build 只证明编译、签名和上传，对判断 OPL Link 能否工作没有产品验收意义。

未来按可行性验证、小范围自用和外部 Beta 三段推进，每段有独立终点。
Gate 0-3 的质量要求保留，重启不默认授权一次完成全部发布工作；具体要求只在
[交付门禁](docs/delivery-plan.md) 维护。

## 开发验证

当前仓库的本地门禁：

```bash
npm test
```

当前 iOS 工程使用精确锁定的 Ably SPM 依赖：

```bash
xcodegen generate
open OPLLink.xcodeproj
```

旧 CocoaPods/Tencent 文件仅保留为迁移证据，不是当前构建入口。冻结不要求定时运行以上命令。
这些命令只证明对应源码与合同，不证明 Ably、Workers/D1、APNs、实机网络或发布状态。

## 文档

- [产品体验](docs/product.md)
- [系统架构](docs/architecture.md)
- [Service 与控制面](docs/service.md)
- [交付门禁](docs/delivery-plan.md)
- [iOS client profile](contracts/opl-link-client-profile.json)
- [transport contract](contracts/opl-link-transport.json)
- [pairing client contract](contracts/opl-link-pairing-client.json)
- [service contract](contracts/opl-link-service-contract.json)
