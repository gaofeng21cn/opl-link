# OPL Link 交付边界

本轮交付目标是原生伴侣源码、当前跨端合同与可执行回归入口进入远端 canonical main。Apple 分发和已安装桌面 App 更新属于后续单独交付。

## 已实现的源码范围

原生 iPhone / iPad 客户端包含扫码/粘贴配对、Keychain 设备连接、项目/对话目录、历史和实时同步、文字/照片/文件输入、补充与停止、单次审批及结构化问题、workspace 文件下载/QuickLook/系统分享，以及断网草稿和未知结果处理。Studio 端同一 owner 的接入由 `opl-studio` 实现。

## 验证层次

| 层次 | 证据与完成含义 |
| --- | --- |
| 本仓源码 | `npm test` 验证确定性结构与 LinkCore 状态边界；CI 执行同一入口及未签名 iOS Simulator build |
| 原生模拟器 | Xcode 构建和 UI tests 覆盖项目目录、正文、Markdown 与审批面板；原生截图用于 iPhone/iPad 视觉回读 |
| source Host 联调 | 已在本地 Debug loopback 完成真实 Studio Host → ad-hoc 签名 iPhone 模拟器配对/Keychain、同一 canonical thread 续发、桌面 owner 回读、前后台重新同步、workspace 文件下载与 Markdown 正文预览；正常产品 HTTPS 的真机验证另列 |
| 真实 iPhone | 需手机可达、系统信任 HTTPS endpoint，验证扫码、前后台恢复、文件分享和撤销；尚未完成 |
| 大陆网络 | 需在实际移动网络和切网恢复中验收；尚未完成 |
| 已安装与分发 | 本轮不替换 `/Applications/One Person Lab.app`，未完成 Apple 签名、TestFlight 或 App Store 发布 |

本轮原生视觉以 DSH Go 为主要参考，已完成下列模拟器运行与截图回读：

| 设备 | 已验证范围 |
| --- | --- |
| 普通 iPhone / iOS 26.5 | 浅色默认字体目录、正文、Markdown、文件区；深色辅助功能大字体、审批动作、输入和旋转后的草稿连续性 |
| iPhone Duo / 专用 iOS 27.2 `24B91016s` | 通过 Device Hub 原生 Closed、Partially Open、Open 和 Rotate 控件运行；外屏/内屏、竖向系统栏、safe area、软件键盘避让；同一选中对话、实际键入草稿及当前审批在开合后保留；深色辅助功能大字体的结构化问题输入、翻题保留与提交动作可达 |
| 独立 iPad / iPadOS 27.2 | 目录、正文、Markdown、文件区；原生旋转和横竖屏分栏；作为独立设备类别，不代替 Duo |

Duo 的多显示器截图通过 `simctl io --display` 明确选择当前屏幕，未将默认截图得到的黑屏作为有效证据。UI tests 保留原生方向操作与草稿/关键控件断言；实际方向与布局以 Device Hub 和指定屏幕的截图回读为准。辅助功能大字体问题面板曾因 medium 高度不足使输入落在可见区外，已改用原生 large detent，并通过同一路径验证键盘输入、翻题和动作触达。以上覆盖不包含所有窗口尺寸或真机行为。

Duo 原生运行验收使用 iOS 27.2 SDK。当前源码 CI 的 Xcode 16.4 使用兼容标题栏验证最低系统构建；新导航 API 同时按编译器和运行系统分支，Xcode 26 起使用系统副标题。旧 SDK 的构建结果只证明兼容路径，Duo 分发候选须沿用现代 SDK 并完成对应原生验收。

模拟器演示明确标注示例数据，不用于证明真实连接、执行或文件可用。本版没有 APNs、Widget 和 Live Activity。产品源码可继续开发，release-ready 仍为 false。
