# OPL Link App Store Submission Metadata

This document owns the editable App Store listing copy, review guidance, and App Privacy mapping for the native iOS / iPadOS client (`OPLLink`). It is not a live status report; verify the live record with `node scripts/asc-appstore.mjs status`.

## Submission Identity

- App name: `OPL Link`
- App Store Connect ID: `6802337539`
- Bundle IDs: `com.onepersonlab.link` (`OPLLink`), `com.onepersonlab.link.notification-service` (`OPLLinkNotificationExtension`)
- SKU: `opl-link-ios`
- Primary category: `Productivity` (`PRODUCTIVITY`)
- Secondary category: `Developer Tools` (`DEVELOPER_TOOLS`)
- Age rating: `4+`
- Copyright: `2026 Feng Gao`
- Availability: Global excluding France (`FRA`), matching `ITSAppUsesNonExemptEncryption: false` in [project.yml](../project.yml) and [ios-distribution.md](ios-distribution.md).

## Store Copy (`zh-Hans`)

Subtitle (17 chars, max 30):

> OPL App 端到端加密远程伴侣

Promotional text:

> 离开电脑后，随时用 iPhone 和 iPad 安全连接你的桌面 OPL App，延续工作会话、审阅改动与审批操作，并按需下载预览工作区文件。

Description:

> OPL Link 是你个人电脑上 OPL App 与 OPL Link Host 的原生 iPhone 与 iPad 远程伴侣客户端，让你离开桌面后依然可以安全、顺畅地继续手头工作。
>
> 核心能力：
>
> • 多电脑同账号发现与聚合：在手机与电脑登录同一 OPL Gateway 账号即可自动连接多台在线电脑，支持「全部电脑」聚合视图或单机筛选；同时支持 120 秒一次性二维码与粘贴链接配对。
> • 跨端同一会话接力：以电脑端工作区的真实会话为准，继续同一工作流、运行中补充指令（Steer）或停止当前任务，支持最多 5 个文件与图片附件。
> • 原生阅读与结构化决策：支持完整 Markdown 表格与可复制代码块；文件改动与命令审批底部弹窗可查看完整 Diff 后单次放行或拒绝；支持多题结构化问答交互。
> • 工作区文件浏览与预览：按需安全下载工作区与会话提及文件，支持 Markdown 原生阅读、QuickLook 预览与系统分享。
> • 端到端加密与自适应路径：固定采用 Noise IK 端到端加密，优先通过局域网直连或点对点直连，按需自动回退 TURN 与 WSS 中继，内置路径与字节诊断。
> • 按需单次手机能力（可选、默认关闭）：可在单条消息中手动附带日历、提醒事项、位置、照片、音乐、最近 24 小时健康摘要或一次性闹钟，发送后即刻清除、不后台常驻。
>
> 内置离线演示模式：无需登录账号或连接电脑，点击首屏「先看看演示」即可完整体验目录聚合、Markdown 阅读、审批面板与结构化问答。

Keywords (`<= 100` chars):

`远程连接,远程协作,桌面伴侣,端到端加密,工作流,文件预览,效率工具,开发者`

## Public URLs

- Privacy Policy URL: `https://github.com/gaofeng21cn/opl-link/blob/main/docs/privacy-policy.md`
- Support URL: `https://github.com/gaofeng21cn/opl-link/blob/main/docs/ios-support.md`
- Marketing URL: `https://remote.medopl.com`

## App Review Notes

> OPL Link 2.0.0 is the native iOS/iPadOS remote-companion client for a user's own desktop computers running OPL App / OPL Link Host. The app itself does not host or provide any generative AI or content-synthesis service; it is strictly an end-to-end encrypted remote continuity tool for the user's own local desktop workspace. There is no in-app purchase, no third-party advertising, and no in-app account registration.
>
> **Offline Demo Mode (No account, computer, or permissions required for review):**
> 1. Launch OPL Link and tap **"先看看演示"** (Try Demo) at the bottom of the welcome screen.
> 2. Browse the task directory grouped by project and temporary workspaces.
> 3. Open **"结直肠癌多组学研究汇报"** to inspect native Markdown rendering, tables, code blocks, referenced/modified files, composer draft persistence, and orientation/iPad split-view adaptation.
> 4. Open **"整理项目参考材料"** and tap the bottom pending banner to inspect the native single-use command approval sheet (Approve Once / Reject).
> 5. Open **"讲课幻灯片：术后随访"** and tap the bottom pending banner to inspect the multi-step structured question sheet.
> 6. Tap the gear icon (**设置**) to inspect Transport Diagnostics, Usage Notes, Privacy Policy, and Support links.
>
> **Optional Permissions & HealthKit (Guideline 5.1.3):**
> - Camera and Local Network permissions are only requested when the user explicitly initiates QR pairing or local computer discovery.
> - Optional phone capabilities (Calendar, Reminders, Location, Photos, Music, HealthKit, Alarms) are strictly off by default and triggered only by explicit single-message user selection inside a live host session. HealthKit is strictly read-only (24h step count, walking/running distance, average heart rate), sent E2EE (Noise IK) only to the user's own paired computer for that single message, never stored on developer servers, never shared with third parties, and never used for ads or data mining.

## App Privacy Questionnaire Checklist (ASC Web UI)

Apple's App Store Connect REST API does not expose write endpoints for App Privacy nutrition labels. Before pressing "Submit for Review", set the following answers in App Store Connect -> **App Privacy**:

1. **Do you or your third-party partners collect data from this app?** -> **Yes**
2. Select ONLY the 3 data types sent to `gateway.medopl.com` / `cloud.medopl.com` / `link.medopl.com` for account login and encrypted push delivery:
   - **Contact Info -> Email Address**
     - Purpose: **App Functionality**
     - Linked to user's identity: **Yes**
     - Used for tracking: **No**
   - **Identifiers -> User ID**
     - Purpose: **App Functionality**
     - Linked to user's identity: **Yes**
     - Used for tracking: **No**
   - **Identifiers -> Device ID**
     - Purpose: **App Functionality**
     - Linked to user's identity: **Yes**
     - Used for tracking: **No**
3. **Do NOT select** Health & Fitness, Location, Contacts, Photos, or User Content as "collected": all conversations, files, and optional one-shot phone capability contexts are transmitted end-to-end encrypted (`Noise_IK_25519_ChaChaPoly_SHA256`) solely to the user's own computer for the immediate user request; relays hold no decryption keys and store no plaintext.
