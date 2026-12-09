# OPL Link 产品体验

OPL Link（**One Person Lab / Link**）是 One Person Lab 的跨平台远程控制伴侣，面向离开主工作设备后继续推进工作的人，提供 Web（`link.medopl.com`）、iOS / iPadOS 与 Android 三端一致的专业极简体验。核心对象是目标设备（`Mac`、`Windows`、`Linux`、`Android 平板` 或`云端工作空间`）既有的对话；远程端以同一 thread ID 读取与协作。远程端负责阅读、输入与明确决策，目标设备负责执行环境、文件与计算。

## 定位与可选手机能力

主功能始终是远程协同控制目标工作设备。iOS 端的日历、提醒事项、位置与地图、照片、音乐、健康摘要与一次性闹钟是按需触发的可选扩展，遵循 `one-person-lab-app` 的[扩展合同](https://github.com/gaofeng21cn/one-person-lab-app/blob/main/contracts/app-remote-companion-extensions.json)；本仓不建立第二份产品真相。

所有扩展默认关闭。配对、设备在线、系统权限或模块开关都不自动授权对话使用它们；必须由用户在当前消息面板中显式选择，仅作用于本条消息，发送成功后立即清除，下一条消息不继承。

## 主要路径

首次使用时，在工作设备上的 OPL App / OPL 服务与远程端登录同一 **OPL Cloud** 账号。系统自动发现所属在线设备并按平台标识呈现（Mac、Windows、Linux、Android 平板、云端工作空间）。默认汇总视图按设备聚合待处理事项、运行中任务与最近对话，也可筛选单台设备或单个工具（`Codex`、`Antigravity`、`Claude Code`、`协作工作台`等）。扫码或粘贴配对链接、核对安全指纹作为备用直配入口。

连接自动按「局域网直连 → 点对点直连 → 云端安全中转」择优建立并保持端到端加密，技术细节与流量统计统一收敛于可折叠「连接诊断」视图，避免打断主流程。

## 阅读、输入、审批与文件

对话正文优先，支持一键复制回复、折叠步骤（思考 / 计划 / 执行）、@ScaledMetric 自适应字号、Markdown 表格与代码块横向滚动。多工具切换直接呈现清晰说明并支持指定模型与「思考深度」及一键清除覆盖。

文件改动审批严格遵循安全可读边界：只有完整 diff 同步就绪时才允许移动端直接确认「允许本次」；长变更或未完整取回的 diff 禁用直接放行，支持「重新拉取变更」或回原设备审阅，同时支持结构化多选/单选/文本问题回答。

项目文件浏览器支持工作区目录导航、文本/代码预览、图片预览与系统分享（iOS QuickLook），且以在线原设备工作区为唯一权威。

## Cloud Web 与双端对齐

- **统一视觉与品牌**：Web、iOS 与 Android 统一使用 Swiss Crisp Paper（`#F6F7F9`）与 Obsidian Neutral（`#0C0D10`）双主题与天蓝品牌强调（`#0369A1` / `#38BDF8`），Cloud Web 登录页与主工作台顶部集成标准 OPL 产品矩阵九宫格导航（`OplAppSwitcher`）、`One Person Lab / Link` 锁标与明暗切换按钮。
- **统一目录与只读接力**：多端对话目录统一展示 `Codex`、`Antigravity`、`协作工作台`等完整名称；`Antigravity 桌面版` 只读会话提供醒目的「接力继续」入口跳转至 `Antigravity CLI`；无项目对话按归并后的工具名称分组（`临时对话 · Codex`、`临时对话 · Antigravity`、`临时对话 · 协作工作台`）。
