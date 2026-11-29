<p align="center">
  <img src="assets/branding/opl-link-logo.png" alt="OPL Link logo" width="120" />
</p>

<p align="center">
  <a href="./README.md">English</a> | <a href="./README.zh-CN.md"><strong>中文</strong></a>
</p>

<h1 align="center">OPL Link</h1>

<p align="center"><strong>One Person Lab App 的 iPhone / iPad 原生伴侣客户端</strong></p>
<p align="center">随时查看桌面任务进展 · 回复审批与提问 · 发送附件与预览成果 · 全程端到端加密</p>

<p align="center">
  <img src="https://img.shields.io/badge/iOS%20%2F%20iPadOS-17%2B-blue.svg" alt="iOS 与 iPadOS 17+" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" alt="Apache-2.0 许可证" /></a>
  <img src="https://img.shields.io/badge/platform-iPhone%20%26%20iPad-black.svg" alt="iPhone 与 iPad" />
  <a href="https://github.com/gaofeng21cn/one-person-lab-app"><img src="https://img.shields.io/badge/companion-OPL%20App-0969da.svg" alt="OPL App 伴侣" /></a>
</p>

<p align="center">
  <a href="#核心功能">核心功能</a> ·
  <a href="#三步快速连接">三步快速连接</a> ·
  <a href="#隐私与安全承诺">隐私与安全</a> ·
  <a href="#安装与平台支持">安装与支持</a> ·
  <a href="#开发者与自托管">开发者与自托管</a>
</p>

OPL Link 是 [One Person Lab App](https://github.com/gaofeng21cn/one-person-lab-app) 的原生 iPhone / iPad 伴侣客户端。当你离开电脑前时，可以继续同一段桌面 Codex 对话：实时查看执行进展、随时追加要求或停止运行、审批关键操作与回答提问、发送图片和文件，并下载或分享工作区产出成果——同时所有文件、密钥和执行权威始终保留在你自己的电脑上。

<table>
  <tr>
    <td width="33%" valign="top">
      <strong>多台电脑自动协同</strong><br/>
      手机与电脑登录同一个 OPL Gateway 账号即可自动发现并连接在线电脑，聚合查看或按单台筛选；也支持 120 秒一次性扫码配对。
    </td>
    <td width="33%" valign="top">
      <strong>完整对话与文件控制</strong><br/>
      延续同一会话继续对话、审阅清晰 diff 后再决定允许或拒绝、支持一次最多 5 个（单个 ≤10 MiB）附件，并可下载、QuickLook 预览与分享成果。
    </td>
    <td width="33%" valign="top">
      <strong>端到端加密、直连优先</strong><br/>
      自动按局域网/P2P → TURN → 加密 WSS Relay 协商通道，全程使用 Noise IK 加密；中继服务只转发密文，不读取任何对话明文。
    </td>
  </tr>
</table>

---

## 核心功能

- **多机聚合与单机筛选**：默认在「全部电脑」中按设备分组浏览对话与待处理事项，也能切换筛选单台 Mac、Windows 或 Linux 桌面主机。
- **为移动端打磨的原生阅读体验**：正文优先、自动折叠冗长工具输出，支持原生 Markdown（含宽表格与代码块横向滚动）、iPhone / 折叠双屏 / iPad 单双栏自适应、浅深色模式、动态大字体（Dynamic Type）与 VoiceOver 无障碍访问。
- **审慎安全的审批面板**：需要确认命令执行或文件变更时，底部弹出清晰可读的理由与精确文件 diff；若 diff 不完整，可直接在手机拒绝或留回电脑处理，杜绝盲目放行。
- **工作区文件下载与分享**：支持分段断点校验下载（最大 256 MiB）、Markdown 原生内页阅读，以及其余格式通过系统 QuickLook 预览和 iOS 分享面板转发。
- **可选的手机能力扩展（默认关闭）**：仅当你为当前这一条消息明确挑选时，才会前台读取一次日历、提醒事项、位置/地图、相册选图、音乐、健康摘要或 iOS 26+ 一次性闹钟作为当次上下文，发出后立即清除；普通远程对话不会注入额外手机工具或提示词。

---

## 三步快速连接

1. **电脑端保持 OPL App 运行**：在你的电脑打开 [One Person Lab App](https://github.com/gaofeng21cn/one-person-lab-app) 并登录 OPL Gateway 账号（桌面端默认开启「手机访问」）。
2. **手机端登录同一账号**：在 iPhone 或 iPad 打开 OPL Link，登录**同一 OPL Gateway 账号**即可自动识别在线电脑；也可通过桌面端设置页的 120 秒一次性二维码扫码配对。
3. **无缝接续工作**：点开任意已有对话（或指定执行电脑新建对话）即可查看进展、回复审批或发送附件；应用切回前台时自动重新同步最新状态。

> **免配置自动选路**：OPL Link 会自动先尝试局域网与 P2P 直连（`WebRTC DataChannel`），必要时自动切至 TURN 或加密 WSS Relay——无需自配 VPN、路由器端口映射或手动填写复杂网络参数。

---

## 隐私与安全承诺

- **电脑端保留全部数据与执行权威**：对话历史数据库、模型凭据、工具执行与工作区文件边界始终留在电脑本地，手机不会另存第二套完整历史库或模型 API Key。
- **全程端到端加密**：每次会话建连后都会先基于电脑固定的公钥完成 `Noise_IK_25519_ChaChaPoly_SHA256` 握手，本机授权与所有消息/文件收发全部在密文通道内完成。
- **每台电脑独立设备凭据**：各台电脑的传输密钥与授权令牌隔离保存在 iOS Keychain（`kSecAttrAccessibleWhenUnlockedThisDeviceOnly`）中，撤销一台电脑的授权不影响其他设备。
- **断网绝不静默重放敏感操作**：网络中断时，你的输入草稿会安全保留在本地；对于发送或审批等结果不确定的写入动作，界面会提示核对电脑状态，绝不离线排队或擅自重复提交。

---

## 安装与平台支持

| 平台 / 组件 | 当前状态 | 说明 |
| --- | --- | --- |
| **iPhone & iPad (iOS 17+)** | 外部测试 / 源码构建 | 面向 TestFlight 外部测试分发；开发者也可使用 Xcode 16+ 本地打包签名 |
| **Relay 中继服务** | 单容器镜像 (`service/`) | 集成 Node Relay 与官方 coturn，可用于托管实例或自行部署 |
| **Android** | 早期开发中 | 蓝图与跨端协议规划见独立仓库 [`opl-link-android`](https://github.com/gaofeng21cn/opl-link-android) |

> 后台系统推送通知（APNs）、桌面小组件与灵动岛/Live Activity 属于后续规划能力；当前版本在切换回前台时自动同步所有在线电脑的最新对话与待审批事项。

---

## 开发者与自托管

<details>
<summary><strong>点击展开本地构建、测试命令与 Relay 服务开发指南</strong></summary>

### 环境要求

- **iOS / Swift 开发**：macOS、Xcode 16+（Swift 6，最低部署 iOS 17.0）、[XcodeGen](https://github.com/yonaskolb/XcodeGen)
- **工程检查与 Relay 服务**：Node.js 22+

### 快速本地验证

```sh
# 1. 检查全仓 JSON、Markdown 本地链接、必需资源，并运行 Swift LinkCoreTests
npm test

# 2. 基于 project.yml 重新生成 Xcode 工程（不硬编码任何个人 Apple Team ID）
xcodegen generate

# 3. 执行未签名 iOS 模拟器构建
xcodebuild -project OPLLink.xcodeproj -scheme OPLLink \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath /tmp/opl-link-derived CODE_SIGNING_ALLOWED=NO build
```

真实主机联调、`@lukeburns/clatterjs` 跨语言 Noise 互操作验证、原生 Keychain/UI live 用例以及传入 `OPL_APPLE_TEAM_ID` 打包 TestFlight 的完整流程，请参阅 [开发与测试指南](docs/development.md) 与 [iOS 安装与分发说明](docs/ios-distribution.md)。

### 托管 Relay 服务 (`service/`)

```sh
npm ci --prefix service --ignore-scripts
npm run check --prefix service
npm test --prefix service
npm run build --prefix service
```

[服务镜像工作流](.github/workflows/link-service.yml) 会在 `main` 分支发布带 BuildKit SLSA provenance 的 `ghcr.io/gaofeng21cn/opl-link-service` 单容器固定摘要镜像。部署配置表、API 列表与公网资格验证详见 [Relay 服务工程说明](service/README.md)。

</details>

---

## 文档与生态关联

| 文档 / 仓库 | 说明 |
| --- | --- |
| [产品体验规范 (`docs/product.md`)](docs/product.md) | 完整产品路径、断网恢复与可选手机扩展规则（[`PRODUCT.md`](PRODUCT.md) 为入口） |
| [界面与交互设计 (`DESIGN.md`)](DESIGN.md) | iPhone / 折叠屏 / iPad 自适应排版、字号与无障碍规范 |
| [系统架构 (`docs/architecture.md`)](docs/architecture.md) | 配对安全、Noise IK、WebRTC/TURN/WSS 回退、SSE 同步与文件分段传输 |
| [交付与验证分层 (`docs/delivery-plan.md`)](docs/delivery-plan.md) | 单元测试、Relay、模拟器、真机与分发的独立证明边界 |
| [开发与联调指南 (`docs/development.md`)](docs/development.md) | 本地构建、`--demo` 示例模式、Live Host 与跨语言 Noise 联调 |
| [Relay 服务说明 (`service/README.md`)](service/README.md) | 单容器 Relay + coturn 打包、配置参数表、账号/配对接口与镜像发布 |
| [跨端权威合同 (`one-person-lab-app`)](https://github.com/gaofeng21cn/one-person-lab-app/blob/main/contracts/app-remote-companion.json) | 跨端产品、业务 wire、互联网接入与手机扩展的唯一合同来源 |
| [第三方开源许可声明](THIRD_PARTY_NOTICES.md) · [Apache-2.0 许可证](LICENSE) | MarkdownUI、swift-noise、WebRTC、DSH Remote 等开源致谢与仓库根许可证 |
