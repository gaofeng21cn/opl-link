# 交付计划

Owner: `opl-link`（iOS delivery）
State: provider-neutral source and deterministic fake/demo exist; conversation migration and external live dependencies remain unconfigured

## 当前基线

本阶段完成品牌、仓库 authority、canonical conversation/thread 目标、provider-neutral adapter、
腾讯首发约束、邀请/席位消费语义和跨仓交付边界。当前已有 Xcode project、客户端 source、
deterministic fake transport 和既有 Simulator unit/UI 证据；官方 Tencent SDK source 已集成，但
Swift 的 `TaskListView`、`TaskSummary`、`canonical_task.*` 仍是实现别名，conversation 迁移尚未完成。
Cloud broker 与 desktop connector 已有 canonical source；Tencent app credentials、真实跨仓 pair、
Apple 签名、TestFlight 和安装后运行时仍未配置或未证明。

交付按最小纵向链路推进。每阶段必须以 source/tests 和真实 owner readback 验收，不能把本文的
状态文字、合同 parse 通过或 mock 演示当成下一层终态。

## Phase 1：iOS 基础与本地纵向链路

本仓已创建 SwiftUI iOS project，建立 provider-neutral domain state、`RemoteTransport`、E2EE
envelope、Keychain/storage、pair/conversation UI 和 deterministic fake transport。真实 SwiftUI
action 到 encrypted request，再由 fake desktop event 回到 UI 的最小链路已验证；该链路仍使用
`TaskListView`、`TaskSummary`、`canonical_task.*` 兼容命名，不能当作目标 conversation 合同已完成。

验收：当前单元测试覆盖状态转换、固定 AES-GCM/HKDF vector、nonce/sequence/replay、request
dedupe、unknown-result refresh、冷启动/前台恢复、配对 claim 响应丢失后的幂等重试、配对密钥保留、可恢复 revocation receipt 和敏感日志；UI test
覆盖完整配对内容粘贴（demo-only `DEMO-PAIR`）、首次同步、对话、停止、设置和撤销。Dynamic Type、VoiceOver、深浅色和常见
iPhone viewport 的完整矩阵仍是后续 Apple carrier QA；该阶段不声称腾讯网络可用。

## Phase 2：canonical conversation source migration

由本仓 Swift owner 在独立改动中把 UI/model/wire 的 task 兼容命名迁移到 canonical conversation/thread
语义，保持 `canonical_thread_id` 来自桌面 readback。task 只保留显示元数据/虚拟分组/外部引用，不能
加入 owner、deadline、dependency、stage、lifecycle writer 或独立控制面。迁移前不得把本阶段的合同
收敛写成 source 完成。

验收：Swift source、wire、既有 caller 和测试以同一 canonical thread identity 通过；未知发送终态仍
只 refresh；本地存储仍是加密只读 projection/草稿；无第二 history、任务 ledger 或离线命令队列。

## Phase 3：腾讯云 IM adapter

在 adapter 内接入腾讯 IM iOS SDK，实现 pair-specific login、short-lived UserSig refresh、C2C
custom encrypted messages、reconnect、heartbeat/timeout 和 generic push signal。用本地 broker
fixture 和 Tencent test app 做可回收集成测试，不引入 Ably runtime 依赖。

当前 source 已在 adapter 内接入官方 Tencent IM iOS SDK；未链接 CocoaPods workspace 的裸工程仍明确返回 unavailable。Tencent app credentials、live Cloud broker endpoint 和真实 provider readback 尚未配置。验收：provider SDK 类型不泄漏到 UI/domain；SecretKey 不在 repo/binary/log；断网、UserSig 过期、
重复消息、乱序、未知发送结果和 revoke 后重连均符合合同；provider history 不参与 canonical conversation read。

## Phase 4：跨仓真实 pair

Cloud owner 已实现邀请、40 席原子预留、Tencent identity provisioning、UserSig broker、delete
readback 与 revoke/reclaim 的 canonical source；Shell owner 已实现 desktop connector 和 App
read/action bridge source。本仓实现对应客户端。剩余工作是配置真实 Tencent application，并以一台
真实 desktop + 一台 iPhone 跑通邀请、扫码、认证短语、首同步、发送、流式输出、停止、允许审批和撤销。

吸收顺序由真实接口依赖决定，但各仓独立完成 source/tests。任何一仓的 mock 通过都不能替代
Cloud/Shell/App canonical main 和目标环境 readback。

## Phase 5：TestFlight Beta

预留 Apple bundle identifier、App Store Connect 记录和真实 Review sandbox pair。先做小规模
邀请制 TestFlight，验证移动/联通/电信与 Wi-Fi 切换、前后台恢复、推送拒绝、换机、seat 回收、
崩溃/隐私日志和升级。Beta 用户仍由 Cloud invite 管理，TestFlight 不是席位 authority。

验收：exact build/TestFlight readback、真实腾讯 quota/账号 readback、三网 smoke、撤销后无法重连、
App Review 可完成完整流程、隐私文案与真实 payload/retention 一致。

## Phase 6：App Store 公开 carrier

App 可以正常上架和被发现，但未获邀请或达到 40 active pair seats 时不能创建新 pair。35 席触发
运营预警，40 席停止新配对；现有 pair 在配额告警时继续工作，除非 provider 实际拒绝服务。
发布前重新核验腾讯体验版配额与政策，并准备升级腾讯套餐或切换 Ably 的成本/时间决策。

验收：公开 App Store 页面、production APNs/腾讯配置、邀请与 Review 路径、Cloud seat ledger、
监控告警、支持/撤销流程和 exact public build 均有 owner-authoritative readback。

## Ably 切换门槛

只有监控证明腾讯的硬配额、成本、可靠性、海外可达性或产品能力不再满足实际用户时才启动。切换
任务先实现 Ably adapter 并复用同一 contract suite，再发布单 provider cohort；既有 pair 明确
重新配对。不得为了“随时可切换”提前维护双 SDK、双写、跨 provider message mirror 或自动 fallback。

## 未完成依赖

- App：canonical product contract 已决定；后续动作/页面变化仍先更新 App authority。
- OPL Link：provider-neutral iOS source、官方 Tencent SDK source、确定性单元/UI 测试和本地 Simulator build 已实现并验证；`TaskListView`/`TaskSummary`/`canonical_task.*` 到 canonical conversation/thread 的迁移仍未实现；Tencent app credentials、真实 Cloud/Shell pair、provider readback、签名、TestFlight 和 App Store carrier 尚未实现或证明。
- Cloud：broker source 已实现；真实 Tencent application/Secret 配置、provider identity/absence readback
  与部署运行证据尚未完成。
- Shell：desktop connector、pairing Settings 和 action bridge source 已实现；真实 provider 配置下的
  installed/runtime pair readback 尚未完成。
- External：腾讯 IM application、Apple namespace、APNs/TestFlight/App Store 尚未配置。
