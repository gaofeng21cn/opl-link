# OPL Link App Store Submission Metadata

This document owns the editable App Store listing copy, review guidance, and App Privacy mapping for the native iOS / iPadOS client (`OPLLink`). It is not a live status report; verify the live record with `node scripts/asc-appstore.mjs status`.

The App Store script uses a local copy of the shared `opl-release/scripts/asc/asc-client.mjs` module. Pass `--timeout-sec` to change the default 15-minute build wait or 3-minute budget per screenshot. After a timeout, check the remote result before repeating a write, especially with `--replace`.

## Submission Identity

- App name: `OPL Link`
- App Store Connect ID: `6802337539`
- Bundle IDs: `com.onepersonlab.link` (`OPLLink`), `com.onepersonlab.link.notification-service` (`OPLLinkNotificationExtension`)
- SKU: `opl-link-ios` (immutable App Store Connect SKU created at initial app registration; unified source repository is `gaofeng21cn/opl-link`)
- Primary category: `Productivity` (`PRODUCTIVITY`)
- Secondary category: `Developer Tools` (`DEVELOPER_TOOLS`)
- Age rating: `4+`
- Copyright: `2026 Feng Gao`
- Availability: Global (all territories enabled, including France `FRA`), matching `ITSAppUsesNonExemptEncryption: false` in [project.yml](../project.yml) and [ios-distribution.md](ios-distribution.md).

## Store Copy (`zh-Hans`)

Subtitle (17 chars, max 30):

> OPL App 桌面工作区远程伴侣

Promotional text:

> 离开电脑后，随时用 iPhone 和 iPad 连接你的个人电脑 OPL App，查看任务进度、审批本地操作并浏览下载工作区文件。

Description:

> OPL Link 是你个人电脑上 OPL App 与 OPL Link Host 的原生 iPhone 与 iPad 远程伴侣工具，让你离开桌面后依然可以随时查看任务进度、审批本地操作并浏览工作区文件。
>
> 核心功能：
>
> • 多设备连接与管理：登录与工作端一致的 OPL Cloud / OPL Gateway 账号即可自动发现名下在线设备（Mac、Linux、Windows、云端工作空间与 Android 平板），支持分组浏览与「全部设备」聚合视图；同时支持扫描设备一次性二维码与粘贴链接连接。
> • 跨端工作流接力：同步查看电脑端工作区的任务列表与运行进度，支持补充操作说明、中断当前执行，并可附带最多 5 个图片或文档附件。
> • 原生阅读与单次审批：清晰排版 Markdown 表格与可复制代码块；支持底部原生面板查看命令详情与文件改动 Diff 后单次放行或拒绝，并支持多题结构化确认。
> • 工作区文件浏览与预览：按需从电脑工作区下载任务关联文件，支持原生 Markdown 阅读、QuickLook 预览与系统分享。
> • 自适应连接与路径诊断：优先使用局域网直连，内置连接状态与流量统计诊断视图，方便随时核对连接情况。
> • 按需单次手机能力（可选、默认关闭）：仅在你单次主动选择时附带日历、提醒事项、位置、照片、音乐、最近 24 小时健康摘要或一次性闹钟信息，用完即清，不后台常驻。
>
> 内置离线演示模式：无需账号或电脑，点击首屏「先看看演示」即可体验完整界面与交互。

Keywords (`<= 100` chars):

`远程伴侣,远程协作,桌面工具,工作区,文件预览,效率工具,开发者,审批`

## Public URLs

- Privacy Policy URL: `https://github.com/gaofeng21cn/opl-link/blob/main/docs/privacy-policy.md`
- Support URL: `https://github.com/gaofeng21cn/opl-link/blob/main/docs/ios-support.md`
- Marketing URL: `https://link.medopl.com`

## App Review Notes

> OPL Link 2.1.0 is the native iOS/iPadOS remote companion client for a user's own desktop computers running OPL App / OPL Link Host. It is strictly a single-user remote workspace continuity and approval tool—not a public messaging, social, or content-hosting platform. There is no in-app purchase, no third-party advertising, and no in-app account registration.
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
> - Optional phone capabilities (Calendar, Reminders, Location, Photos, Music, HealthKit, Alarms) are strictly off by default and triggered only by explicit single-message user selection inside a live host session. HealthKit is strictly read-only (24h step count, walking/running distance, average heart rate), sent directly to the user's own paired computer for that single message, never stored on developer servers, never shared with third parties, and never used for ads or data mining.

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
