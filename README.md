# OPL Link

OPL Link 是 OPL App 的原生 iPhone / iPad 伴侣：离开电脑后继续同一段对话，查看运行进展、回复审批与问题、补充材料，并预览和分享工作成果。工作仍由电脑上既有的 OPL Codex 环境执行。

## 连接

在支持 OPL Link 的 OPL App 中打开「设置 → 资源 → OPL Link」，填入手机可访问、系统信任证书的 HTTPS 地址，生成一次性配对二维码。用手机扫描，或粘贴配对链接。配对链接 120 秒有效；电脑可随时撤销设备。电脑需开机、联网并运行 OPL App。

本版直接连接选定的 Studio Host，使用 HTTPS JSON 与 SSE。公网访问需要用户已有的可达 HTTPS 入口；本版不自动穿透 NAT，也没有独立云服务、消息中继或远程推送。返回前台会重新同步。

## 开发

需要 macOS、Xcode（支持 iOS 17+）、XcodeGen 与 Node.js 20+。

```sh
npm test
xcodegen generate
xcodebuild -project OPLLink.xcodeproj -scheme OPLLink -destination 'generic/platform=iOS Simulator' -derivedDataPath /tmp/opl-link-derived CODE_SIGNING_ALLOWED=NO build
xcodebuild -project OPLLink.xcodeproj -scheme OPLLink -destination 'platform=iOS Simulator,name=iPhone 17 Pro' -derivedDataPath /tmp/opl-link-derived CODE_SIGNING_ALLOWED=NO test
```

`npm test` 验证本仓 JSON、资源与本地文档链接，并运行 LinkCore 状态及安全边界测试。构建的 SwiftPM 依赖由项目锁文件固定。Debug 构建传入 `--demo` 可审看示例数据；示例请求不会发送给电脑。源码 CI 只运行测试与未签名模拟器构建，不上传或发布 App。

本次重构已在 iOS 26.5 模拟器完成原生构建、状态测试和对话/审批交互检查。源码 Host 联调、真机 HTTPS、网络恢复与 Apple 分发的完成边界见[交付说明](docs/delivery-plan.md)。测试或演示数据通过只证明对应层面。

## 文档与归属

- [产品体验](docs/product.md)：本仓产品正文，`PRODUCT.md` 是其入口。
- [设计规范](DESIGN.md)：原生交互与阅读层级。
- [架构](docs/architecture.md)：authority、配对、同步和存储。
- [交付边界](docs/delivery-plan.md)：源码、模拟器、真机与分发。
- [第三方许可](THIRD_PARTY_NOTICES.md)。

跨端产品与 wire 的唯一合同由 [one-person-lab-app](https://github.com/gaofeng21cn/one-person-lab-app/blob/main/contracts/app-remote-companion.json) 及其 [wire contract](https://github.com/gaofeng21cn/one-person-lab-app/blob/main/contracts/app-remote-companion-wire.json) 持有。桌面接入由 `opl-studio` 持有。本仓不复制跨端协议真相，也不拥有第二套对话历史、执行器、模型或 Package 管理。
