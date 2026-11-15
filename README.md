# OPL Link

OPL Link 是 OPL App 的原生 iPhone / iPad 伴侣：离开电脑后继续同一段对话，查看运行进展、回复审批与问题、补充材料，并预览和分享工作成果。工作仍由电脑上既有的 OPL Codex 环境执行。

## 连接

在支持 OPL Link 的 OPL App 中打开「设置 → 资源 → OPL Link」，填入手机可访问、系统信任证书的 HTTPS 地址，生成一次性配对二维码。用手机扫描，或粘贴配对链接。配对链接 120 秒有效；电脑可随时撤销设备。电脑需开机、联网并运行 OPL App。

本版直接连接选定的 Studio Host，使用 HTTPS JSON 与 SSE。公网访问需要用户已有的可达 HTTPS 入口；本版不自动穿透 NAT，也没有独立云服务、消息中继或远程推送。返回前台会重新同步。

## 原生界面

DSH Go 是主要视觉参考：中性底色、清晰正文、克制蓝色交互。设备与运行状态用文字和符号表达，待处理使用琥珀提示。窗口按可用空间显示单栏或目录＋对话两栏，折叠、旋转和大字体沿用同一对话与草稿。实际设备与截图验收范围见[交付说明](docs/delivery-plan.md)。

## 开发

需要 macOS、Xcode（支持 iOS 17+）、XcodeGen 与 Node.js 20+。

```sh
npm test
xcodegen generate
xcodebuild -project OPLLink.xcodeproj -scheme OPLLink -destination 'generic/platform=iOS Simulator' -derivedDataPath /tmp/opl-link-derived CODE_SIGNING_ALLOWED=NO build
xcodebuild -project OPLLink.xcodeproj -scheme OPLLink -destination 'platform=iOS Simulator,name=iPhone 17 Pro' -derivedDataPath /tmp/opl-link-derived CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=- DEVELOPMENT_TEAM='' test
```

`npm test` 验证本仓 JSON、资源与本地文档链接，并运行 LinkCore 状态及安全边界测试。构建的 SwiftPM 依赖由项目锁文件固定。Debug 构建传入 `--demo` 可审看示例数据；示例请求不会发送给电脑。源码 CI 只运行测试与未签名模拟器构建，不上传或发布 App。实际连接的模拟器构建需保留 Xcode 的本地 ad-hoc 签名，使 Keychain 正常工作；不需要 Apple 设备分发签名。

本次重构已在 iOS 26.5 模拟器完成原生构建、状态测试和对话/审批交互检查，并与真实 Studio source Host 完成同一对话续发与前后台恢复。真机 HTTPS、网络恢复与 Apple 分发的完成边界见[交付说明](docs/delivery-plan.md)。

Source Host 联调用条件 UI test `testSourceHostCanonicalLoopWhenExplicitlyConfigured`：测试 runner 需显式配置 `OPL_LINK_LIVE_PAIRING_FILE`（权限 600 的一次性链接文件）和 `OPL_LINK_LIVE_THREAD`。普通测试自动跳过它。测试 fixture 是包含 `OPL_LINK_SOURCE_OK` 的任务专用对话及其 workspace 内的 `source-result.md`；`OPL_LINK_LIVE_READONLY=1` 只回读已有回答、恢复连接和预览文件。配对 secret 不放进源码、参数或日志。

## 文档与归属

- [产品体验](docs/product.md)：本仓产品正文，`PRODUCT.md` 是其入口。
- [设计规范](DESIGN.md)：原生交互与阅读层级。
- [架构](docs/architecture.md)：authority、配对、同步和存储。
- [交付边界](docs/delivery-plan.md)：源码、模拟器、真机与分发。
- [第三方许可](THIRD_PARTY_NOTICES.md)。

跨端产品与 wire 的唯一合同由 [one-person-lab-app](https://github.com/gaofeng21cn/one-person-lab-app/blob/main/contracts/app-remote-companion.json) 及其 [wire contract](https://github.com/gaofeng21cn/one-person-lab-app/blob/main/contracts/app-remote-companion-wire.json) 持有。桌面接入由 `opl-studio` 持有。本仓不复制跨端协议真相，也不拥有第二套对话历史、执行器、模型或 Package 管理。
