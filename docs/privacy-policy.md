# OPL Link Privacy Policy / 隐私政策

Last updated: December 7, 2026

OPL Link is the native iOS and iPadOS companion app for your own computers running **OPL App** or **OPL Link Host**. Privacy and end-to-end encryption are built into the protocol: conversations, approvals, files, and optional one-shot phone context belong to you and your authorized computers.

OPL Link 是你个人电脑上 **OPL App** 或 **OPL Link Host** 的原生 iOS / iPadOS 伴侣应用。隐私与端到端加密内建于传输协议之中：对话内容、审批决策、工作区文件以及你单次显式选择的手机上下文仅在你与你本人授权的电脑之间流转。

## 1. Data Used for Account & Relay Functionality / 用于账号与加密连接的数据

When you choose to sign in with an **OPL Gateway** account or enable encrypted push alerts, OPL Link handles only the minimum identifiers required to operate the service:

- **Account Identity（账号邮箱与用户标识）**：用于验证你在 `gateway.medopl.com` 上的 OPL Gateway 登录状态，并在 `cloud.medopl.com` / `link.medopl.com` 上自动发现你名下的在线电脑。
- **Device & Push Registration（设备标识与推送令牌）**：本机生成的应用级设备公钥与设备 ID、Apple Push Notification service (APNs) 设备令牌及设备显示名称，用于登记已授权设备并向本机投递端到端加密（HPKE）的静默/告警推送通知。

当电脑端配置并开启本地连接或直接扫描电脑二维码配对时，你无需登录 OPL Gateway 账号也可以仅在本地或通过你指定的托管中继建立连接。应用还提供免账号、免网络的 **演示模式（「先看看演示」）**。

## 2. End-to-End Encryption & Zero Plaintext Access / 端到端加密与中继零明文原则

- All business payloads between your iPhone/iPad and your authorized computer use **Noise IK (`Noise_IK_25519_ChaChaPoly_SHA256`)** over LAN/P2P, TURN, or WSS Relay.
- Managed relays (`link.medopl.com`) and APNs notification payloads carry encrypted ciphertext only. Neither the relay nor the developer holds your computer's Noise static private key or your conversation/file plaintext.
- Local read-through cache and drafts are stored strictly on-device using **iOS Keychain** (`kSecAttrAccessibleWhenUnlockedThisDeviceOnly`) for keys/tokens and **Complete File Protection** for cached conversation snapshots and drafts.

## 3. Optional One-Shot Phone Capabilities / 可选手机能力（默认关闭、单次授权）

OPL Link's core functionality is encrypted remote continuity for your own desktop OPL App / OPL Link Host sessions. Calendar, Reminders, Location & Maps, Photos, Music, HealthKit, and AlarmKit are **strictly optional** and **disabled by default**:

- Each capability runs **only** when you manually open the "手机能力" sheet inside a specific message and trigger a single request.
- The result is attached only to that single message as explicit context and is cleared immediately after sending. The next message reverts to disabled.
- Permissions are requested only when you trigger the corresponding module. Denying any optional permission never blocks pairing, chatting, approvals, or file previews.

### HealthKit Data Notice (Apple App Store Guideline 5.1.3) / 健康数据特别声明

- **What is read（读取范围）**：仅在你单次手动选择「健康摘要」并授予系统只读权限后，读取最近 24 小时的三项聚合摘要——步数（`stepCount`）、步行/跑步距离（`distanceWalkingRunning`）与平均心率（`heartRate`）。OPL Link **不请求也不具备任何 HealthKit 写入权限**。
- **How it is used（用途限制）**：读取结果仅由你预览后作为当前单条消息的上下文，经 Noise IK 端到端加密直接发送给你本人授权的电脑以辅助个人健康或日程问答。
- **Strict prohibitions（严格禁止）**：HealthKit 数据**绝不**在后台自动读取，**绝不**写入或存储于开发者服务器，**绝不**用于广告、营销、用户画像或数据挖掘，也**绝不**出售或共享给任何第三方、数据经纪人或信息中介。

## 4. Tracking & Third-Party Analytics / 追踪与第三方统计

OPL Link **does not** track you across apps or websites, **does not** display ads, and **does not** embed third-party advertising SDKs or behavioral analytics SDKs.

## 5. Revocation, Data Deletion & Retention / 撤销授权与数据删除

- You can revoke any paired computer directly inside OPL Link (**设置 -> 撤销与该电脑的连接**), which deletes the pairing credentials from the local Keychain and revokes device access on the host.
- You can sign out of your OPL Gateway account (**账号和电脑 -> 退出 OPL Gateway**) to clear your session tokens from the Keychain and terminate active relay sessions.
- You can revoke any optional system permission (Camera, Local Network, Calendar, Reminders, Location, Media Library, Health, Alarms, Notifications) at any time in **iOS Settings -> OPL Link**.
- Uninstalling OPL Link deletes all local drafts, cached snapshots, Keychain credentials, and local preferences. To request deletion of your OPL Gateway account, follow your OPL Gateway operator's account deletion process or contact us via GitHub Issues.

## 6. Contact / 联系方式

For privacy questions, security reports, or support requests, please open an issue at:

https://github.com/gaofeng21cn/opl-link/issues
