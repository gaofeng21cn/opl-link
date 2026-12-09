# OPL Link 设计规范

OPL Link 采用 **One Person Lab Swiss Precision（极简瑞士风）** 全平台统一设计系统，与 Web 控制台（`link.medopl.com`）、Cloud 管理台（`cloud.medopl.com`）及 Android 伴侣客户端共享同一套视觉语法：冷调瑞士纸白 / 曜石暗黑中性阅读画布、天蓝品牌操作色、克制卡片与过程折叠。iOS / iPadOS 端仍坚持 SwiftUI 原生导航、系统字体、SF Symbols 与系统面板，适配 iPhone、iPad 与可折叠窗口。

## 色彩与层级

| 角色 | 浅色（Swiss Crisp Paper） | 深色（Obsidian Neutral） | 用途 |
| --- | --- | --- | --- |
| 画布底色 | `#F6F7F9` | `#0C0D10` | 主阅读与列表中性底色 |
| 侧栏底色 | `#F8F8F8` | `#101218` | 目录与主机导航底色 |
| 卡片 / 表面 | `#FFFFFF` | `#161921` | 输入区、面板、文件卡表面 |
| 内嵌表面 | `#F0F0F0` | `#1C202B` | 代码块、标签胶囊、次级表面 |
| 边线 | `#E5E5E5` | `#262B36` | 1px / 0.5pt 理性结构分割 |
| 用户消息 | `#EAF5FC` | `#142233` | 与助手正文区分 |
| 品牌操作蓝 | `#0369A1` | `#38BDF8`（文字/图标） / `#0284C7`（实心按钮底） | 主操作、选中、链接 |
| 次要说明字 | `#575757` | `#B4BAC8` | 状态、元信息、说明（与底色 >= 4.5:1） |
| 待处理 / 注意 | `#B45309`（底 `#FFFBEB`） | `#FBBF24`（底 `#2B2212`） | 审批与待处理提示（配合图标与文字） |
| 危险 / 错误 | `#B91C1C`（底 `#FEF2F2`） | `#F87171`（底 `#2D171A`） | 失败横幅、危险操作 |
| 已校验状态 | `#15803D` | `#4ADE80` | 仅与图标+文字成对使用，不单独作主题色 |

设备按平台标识展示对应原生符号：`Mac`（`laptopcomputer`）、`Windows`（`desktopcomputer`）、`Linux`（`server.rack`）、`Android 平板`（`ipad`）、`云端工作空间`（`cloud`）。连接路径统一使用自然语义标签：`局域网直连`、`点对点直连`、`云端安全中转`；底层协议细节（Noise / ICE / WebRTC）收敛于设置中的可折叠「连接诊断」面板。

App 图标与品牌徽标为「`One Person Lab / Link`」双相接几何环（`scripts/render-app-icon.swift`）。

## 桌面端状态栏与舰桥协同（归属 `opl-fleet-bridge`）

电脑端独立宿主（`modules/fleet-link/host/`）与 macOS 菜单栏伴侣统一整合于 [`gaofeng21cn/opl-fleet-bridge`](https://github.com/gaofeng21cn/opl-fleet-bridge)（`OPL Fleet Bridge.app`，基于全家族统一底座 `OPLMenuBarKit`）：
- **统一舰桥状态栏**：`OPL Fleet Bridge` 将远程伴侣开关、120s 配对二维码、已授权设备与多引擎状态整合于统一舰桥面板的「跨设备远控」视图，并与 OPL App（`opl-app-bridge.sock`）自动协同避让。
- **单图标极简呈现**：使用 18×18pt 单色模板矢量图形（`isTemplate = true`），避免电脑状态栏出现重复托盘图标。

## 原生导航与可用空间

目录保留系统大标题、项目分组、搜索、左右滑动置顶/归档、上下文菜单与返回手势。会话使用原生标题与平台/状态副标题；iOS 26 起使用 `navigationSubtitle`。

窗口可用宽度达到 840 pt 且未使用辅助功能大字体时，优先显示目录与会话两栏；空间收紧或使用辅助功能大字体时，交由同一 `NavigationSplitView` 自动决定紧凑导航。目录宽度在 240–320 pt 之间，正文最大 760 pt；审批正文最大 640 pt，动作区最大 680 pt。折叠、展开、旋转和窗口改变只调整布局，不重建 `AppModel`。

## 阅读、输入与决策

助手正文使用 `@ScaledMetric` 自适应系统字号直接排版并提供一键复制；用户输入以轻蓝底色聚合；步骤过程区分「思考 / 计划 / 执行」图标并折叠呈现；Markdown 支持列表、表格与可复制代码块。

审批理由与变更范围在上，动作在底部；文件变更只有完整 diff 同步可读时才开放「允许本次」，变更截断或未完整取回时禁用直接允许并支持「重新拉取变更」或回原设备处理。结构化问题支持单选、多选与自由输入。

## 连接与账号

首次入口通过 **OPL Cloud** 同账号登录并自动发现所属在线设备（支持 Mac、Linux、Windows、Android 平板与云端工作空间），同时保留「扫码连接设备」与粘贴配对作为备用入口。技术诊断与流量统计折叠收入设置次级分组。
