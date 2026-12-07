# OPL Link Support / 技术支持

OPL Link 是 OPL App / OPL Link Host 的原生 iOS 与 iPadOS 伴侣客户端。如果你在安装、连接电脑、扫码配对、文件预览或手机能力使用中遇到问题，请通过公开仓库提交反馈：

For installation, pairing, connectivity, file preview, or privacy questions, please open an issue at:

https://github.com/gaofeng21cn/opl-link/issues

## 常见问题排查（Troubleshooting）

- **无需电脑先体验界面**：在登录欢迎页点击底部 **「先看看演示」**（或在设置页点击「查看演示」），即可在完全离线状态下体验多项目目录、Markdown 对话渲染、审批面板、结构化问答与连接诊断。
- **同一 OPL Gateway 账号未发现电脑**：确认电脑端已启动 OPL App 或 OPL Link Host 并登录同一 OPL Gateway 账号，且已开启「手机访问」；在手机上可下拉刷新或进入「账号和电脑 -> 刷新电脑」。
- **局域网直连或网络切换后暂不可写**：可在会话列表下拉刷新，或点击「设置 -> 连接诊断」查看当前传输路径（局域网直连 / 互联网直连 / TURN 中继 / 兼容中继）；结果未知的操作不会在后台静默重发，请核对电脑端状态。
- **可选手机能力权限被拒绝**：如需重新启用相机扫码、本地网络、日历、提醒事项、位置、音乐、健康或闹钟权限，可前往系统 **「设置 -> OPL Link」** 调整对应权限。

提交 Issue 时请尽量附上：iOS / iPadOS 版本、OPL Link 版本号（如 `2.0.0 (23)`）、复现步骤以及是否处于演示模式。**请勿**在公开 Issue 中粘贴任何配对链接、访问令牌、账号密码或私人对话内容。
