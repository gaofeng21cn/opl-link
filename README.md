# OPL Link

OPL Link 是 OPL App 的原生 iPhone / iPad 伴侣：离开电脑后继续同一段对话，查看运行进展、回复审批与问题、补充材料，并预览和分享工作成果。工作仍由电脑上既有的 OPL Codex 环境执行。

手机日历、位置等连接器属于默认关闭的可选扩展。当前已提供“手机能力”面板：用户明确选择后，Link 将一次性原生结果附加到当前消息，发送后清除；普通电脑或手机远程对话不增加工具和提示词。详见[产品定位](docs/product.md#定位与可选手机能力)及 App 的[扩展合同](https://github.com/gaofeng21cn/one-person-lab-app/blob/main/contracts/app-remote-companion-extensions.json)。

## 连接

在电脑 OPL App 和手机 OPL Link 登录同一 OPL Gateway 账号，手机自动连接在线的电脑。可在「全部电脑」查看各台电脑的对话和待处理请求，也可筛选单台。电脑需联网并运行 OPL App。若使用扫码备用方式，电脑生成的一次性二维码有效期为 120 秒，手机扫码后核对电脑身份并确认。

手机通过内置 OPL Link 服务协商 DSH Remote v1 LAN/P2P → TURN → WSS Relay 连接，以二维码固定的电脑公钥完成 Noise IK 加密。传输 enrollment 与电脑本机的会话 claim 分别授权；本机 claim、会话和文件均在加密通道中发送。手机与桌面继续同一 Codex 会话。返回前台和断线恢复后重新同步。

## 原生界面

DSH Go 是主要视觉参考：中性底色、清晰正文、克制蓝色交互。设备与运行状态用文字和符号表达，待处理使用琥珀提示。窗口按可用空间显示单栏或目录＋对话两栏，折叠、旋转和大字体沿用同一对话与草稿。实际设备与截图验收范围见[交付说明](docs/delivery-plan.md)。

## 开发

原生开发需要 macOS、Xcode 16+（Swift 6；最低部署 iOS 17）与 XcodeGen；工程检查和 Relay 开发使用 Node.js 22+。

```sh
npm test
xcodegen generate
xcodebuild -project OPLLink.xcodeproj -scheme OPLLink -destination 'generic/platform=iOS Simulator' -derivedDataPath /tmp/opl-link-derived CODE_SIGNING_ALLOWED=NO build
xcodebuild -project OPLLink.xcodeproj -scheme OPLLink -destination 'platform=iOS Simulator,name=iPhone 17 Pro' -derivedDataPath /tmp/opl-link-derived CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=- DEVELOPMENT_TEAM='' test
```

`npm test` 验证本仓 JSON、原生与 Relay 必需资源、本地文档链接，并运行 LinkCore 状态及安全边界测试。构建的 SwiftPM 依赖由项目锁文件固定。Debug 构建传入 `--demo` 可审看示例数据；示例请求不会发送给电脑。原生源码 CI 只运行测试与未签名模拟器构建，不上传或发布 App。实际连接的模拟器构建需保留 Xcode 的本地 ad-hoc 签名，使 Keychain 正常工作；不需要 Apple 设备分发签名。

状态与原生 UI 的既有验证保留；新的互联网路径单独验证，不能用先前 Debug 直连结果证明公网接入。当前边界见[交付说明](docs/delivery-plan.md)。

真实 Node Relay / Studio 联调用 `RemoteLiveTests/testManagedRelayRealHost`。设置 `OPL_LINK_PAIRING_FILE` 为权限 600 的新配对链接文件，可选 `OPL_LINK_TEST_THREAD_ID`、`OPL_LINK_TEST_FILE_PATH`（workspace 内相对路径）和 `OPL_LINK_TEST_FILE_SOURCE`（本机比对文件）。它执行 enrollment、Noise 内 claim、canonical 读回、1 MiB 多段上传/inspect/delete、SSE ready、重新连接和本机授权撤销，不发送 turn。Debug loopback 服务另需显式 `OPL_LINK_ALLOW_LOOPBACK_HTTP=1`。普通测试跳过外部联调。`OPL_LINK_EXPECT_TRANSPORT=lan|p2p|turn|relay` 校验真实候选 pair 与密文字节，输出不含地址或凭据的路径证据；Debug `OPL_LINK_TEST_TRANSPORT=turn|relay` 可隔离对应路径。

跨语言 Noise 检查使用临时安装的 `@lukeburns/clatterjs@1.0.0`：将安装目录传入 `OPL_NOISE_NODE_MODULE_ROOT`，运行 `RemoteLiveTests/testLiveNodeSwiftBidirectionalNoise`。固定上游向量、严格 wire 解码和分片边界始终包含在 `npm test` 中。配对 secret、token 和私钥不放进源码或日志。

原生托管 Relay 的 Keychain/前后台/终止后恢复用例为 `testManagedRelayNativeKeychainAndResumeWhenConfigured`，不发送 turn；旧 source Host UI lane 为 `testSourceHostCanonicalLoopWhenExplicitlyConfigured`。两者均需显式配置 runner 的 `OPL_LINK_LIVE_PAIRING_FILE`、`OPL_LINK_LIVE_THREAD`，扫码身份页需确认后才连接。`OPL_LINK_LIVE_READONLY=1` 只读已有测试回答、恢复连接和预览文件。

## 托管 Relay

`service/` 以一个镜像、一个容器交付 Node Relay 与固定官方 coturn，统一启动、健康检查和停止。Relay 复用固定 DSH Remote Gateway/Store，按 OPL Gateway 普通用户身份隔离账户，提供短时设备 enrollment、准确电脑授权、WSS 密文转发与撤销。对话和执行仍由桌面持有。服务开发、持久化和公网资格入口见[Relay 工程说明](service/README.md)。

```sh
npm ci --prefix service --ignore-scripts
npm run check --prefix service
npm test --prefix service
npm run build --prefix service
```

[镜像 workflow](.github/workflows/link-service.yml) 在 main 发布 `ghcr.io/gaofeng21cn/opl-link-service` 的固定摘要镜像、构建 provenance 和 `link-service-image/receipt.json`。`opl-instance-medopl` 负责公网域名、证书、持久 secret/volume、单 writer 部署和公网资格验证；这些是服务运营配置，用户无需处理。此流程独立于 Apple 分发。

## 文档与归属

- [产品体验](docs/product.md)：本仓产品正文，`PRODUCT.md` 是其入口。
- [设计规范](DESIGN.md)：原生交互与阅读层级。
- [架构](docs/architecture.md)：authority、配对、同步和存储。
- [交付边界](docs/delivery-plan.md)：源码、模拟器、真机与分发。
- [第三方许可](THIRD_PARTY_NOTICES.md)。
- [Relay 工程](service/README.md)：服务实现、容器、镜像与公网资格验证。

跨端产品与 wire 的唯一合同由 [one-person-lab-app](https://github.com/gaofeng21cn/one-person-lab-app/blob/main/contracts/app-remote-companion.json)、[wire contract](https://github.com/gaofeng21cn/one-person-lab-app/blob/main/contracts/app-remote-companion-wire.json)与[互联网接入合同](https://github.com/gaofeng21cn/one-person-lab-app/blob/main/contracts/app-remote-companion-internet.json)持有。桌面接入由 `opl-studio` 持有。本仓持有原生客户端和托管 Relay 实现，不复制跨端协议真相，也不拥有第二套对话历史、执行器、模型或 Package 管理。
