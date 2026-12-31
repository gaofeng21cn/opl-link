<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/branding/opl-link-logo-dark.webp" />
    <source media="(prefers-color-scheme: light)" srcset="assets/branding/opl-link-logo.webp" />
    <img src="assets/branding/opl-link-logo.webp" alt="OPL Link logo" width="132" decoding="async" />
  </picture>
</p>

<p align="center">
  <a href="./README.md">English</a> | <a href="./README.zh-CN.md"><strong>中文</strong></a>
</p>

<h1 align="center">OPL Link</h1>

<p align="center"><strong>Web · iOS · Android 三端同构通用远程伴侣（Codex / Claude Code / Antigravity / One Person Lab App）</strong></p>
<p align="center">三端共享同一套 <code>web/</code> 核心体验 · 原生超薄安全壳（Keychain / Keystore / OIDC / OTA）· <code>link.medopl.com</code> 全程端到端加密</p>

<p align="center">
  <a href="https://link.medopl.com"><img src="https://img.shields.io/badge/Web-link.medopl.com-0969da.svg" alt="Web 在线工作台" /></a>
  <a href="https://github.com/gaofeng21cn/opl-link/releases"><img src="https://img.shields.io/github/v/release/gaofeng21cn/opl-link?include_prereleases&amp;label=Latest%20release" alt="最新发布版本" /></a>
  <img src="https://img.shields.io/badge/iOS%20%2F%20iPadOS-17%2B-blue.svg" alt="iOS 与 iPadOS 17+" />
  <img src="https://img.shields.io/badge/Android-10%2B%20(API%2029%2B)-4c65ad.svg" alt="Android 10+ (API 29+)" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" alt="Apache-2.0 许可证" /></a>
  <a href="https://github.com/gaofeng21cn/one-person-lab-app"><img src="https://img.shields.io/badge/ecosystem-One%20Person%20Lab-0969da.svg" alt="One Person Lab 生态" /></a>
</p>

<p align="center">
  <a href="#核心功能">核心功能</a> ·
  <a href="#支持的多-harness-范围与真实边界">支持引擎</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#隐私与安全承诺">隐私与安全</a> ·
  <a href="#开发者与自托管">开发者与自托管</a>
</p>

OPL Link 让你的浏览器（`link.medopl.com`）、iPhone、iPad 与 Android 设备随时接管自己电脑上的 AI 工作流。无论电脑端运行的是 **[One Person Lab App](https://github.com/gaofeng21cn/one-person-lab-app)**，还是电脑端统一伴侣 **[OPL Fleet Bridge](https://github.com/gaofeng21cn/opl-fleet-bridge)**（`modules/fleet-link/` 与 macOS 菜单栏），都能免翻墙高速连回本地或远端主机——实时查看任务进度、续发消息或运行中插话、回应关键审批与提问、上传附件，并下载或分享产出文件；而对话历史、模型凭据与执行权限始终保留在你自己的电脑上。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/branding/opl-link-overview-dark.webp" />
    <source media="(prefers-color-scheme: light)" srcset="assets/branding/opl-link-overview.webp" />
    <img src="assets/branding/opl-link-overview.webp" alt="OPL Link 端到端远控总览" width="100%" decoding="async" loading="lazy" />
  </picture>
</p>

<table>
  <tr>
    <td width="33%" valign="top">
      <strong>多电脑、多 Harness 统一聚合</strong><br/>
      一台手机同时汇聚 Mac、Windows 与无界面 Linux 主机上的对话，可按 <strong>Codex</strong>、<strong>Claude Code</strong>、<strong>Antigravity</strong> 一键筛选，并按目标引擎新建对话。
    </td>
    <td width="33%" valign="top">
      <strong>专为移动网络优化的加载体验</strong><br/>
      服务端瘦身投影 + <code>gzip</code> 压缩 + 尾部轮次分页 + 加密只读本地缓存，让数十 MB 的超长对话也能首屏秒开，按需点击再查看完整单步日志。
    </td>
    <td width="33%" valign="top">
      <strong>端到端加密、直连优先</strong><br/>
      自动按局域网/P2P → TURN → 加密 WSS Relay 协商通道，全程使用 Noise IK 加密；中继服务只转发密文，绝不读取任何对话明文。
    </td>
  </tr>
</table>

---

## 核心功能

- **多机聚合与引擎筛选**：默认在「全部电脑」中按设备和项目浏览对话，多引擎上线时可按 `全部` · `Codex` · `Claude Code` · `Antigravity` 快速筛选，新建对话时自由指定目标电脑与执行引擎。
- **四层移动加载优化（38 MB 超长对话直降至几百 KB）**：
  1. **过程瘦身 + 按需展开 (`readThreadItem`)**：历史轮次冗长的命令输出、终端日志与 diff 默认只传摘要预览（同时保证进行中的待审批文件 diff `<= 64 KiB` 100% 完整）；需要排查细节时再点击「查看完整内容」单独拉取该步骤全文。
  2. **JSON 响应 `gzip` 压缩**：在直接 HTTP 与托管 Noise Loopback 隧道间自动协商 `gzip` 压缩，显著节省移动流量与中继延迟。
  3. **尾部窗口分页 & 活跃轮次局部同步**：打开对话先拉最近一屏轮次（`tailTurns`），向上翻阅点击「加载更早的消息」分页补全且保持当前阅读位置不跳动；流式回复期间只刷新当前活跃尾轮（`afterTurnId` / `ifRevision`），告别每次重拉全量历史。
  4. **手机端加密加速缓存**：按电脑隔离的 LRU 磁盘缓存（上限 `50 MiB` / `100` 条对话，iOS 启用 `.completeFileProtection` 加密保护），点开对话 0 ms 先显缓存、同时后台携带 `revision` 与电脑核对，断连或退出账号自动清理。
- **为移动端打磨的原生阅读体验**：正文优先、自动折叠冗长过程、原生 Markdown（含宽表格与代码块横向滚动）、iPhone / 折叠屏 / iPad 自适应分栏、浅深色模式与无障碍支持。
- **审慎安全的审批面板**：命令执行与文件改动审批需在取得完整可读 diff 后才允许单次放行；若数据不完整，会阻止盲目放行并提示回电脑确认。
- **工作区文件交付与可选手机扩展**：支持断点校验分片下载（最大 256 MiB）、QuickLook 预览、系统分享，以及默认关闭的请求级一次性手机能力上下文（日历、提醒、位置、相册、音乐、健康、iOS 26+ 闹钟）。

---

## 支持的多 Harness 范围与真实边界

配合电脑端 **[`OPL Fleet Bridge`](https://github.com/gaofeng21cn/opl-fleet-bridge)** 内置的 `fleet-link` 宿主模块（`opl-link-host`）使用时，界面会根据各引擎实际公开能力动态适配，不提供无法执行的假按钮：

| Harness | 权限模式 | 本地对接机制 | 手机端能力说明 |
| --- | --- | --- | --- |
| **Codex / OPL App** | 完整读写 | 优先接入本机共享 `codex app-server daemon`（`proxy --sock`），兼容回退 `codex app-server --stdio` | 全功能：历史读取、新建、续聊、run 中插话（steer）、停止、审批/问答、模型选择、工作区浏览下载、重命名、归档 |
| **Claude Code (`claude`)** | 完整读写 | 扫描 `~/.claude/projects` 原生会话，执行期调用 `claude -p --output-format stream-json` | 历史读取、新建与续聊（`--resume`）、模型切换、实时消息流、工作区浏览与本地归档 |
| **Antigravity CLI (`agy`)** | 完整读写 | 对接官方 `agy acp --stdio`（`session/list` / `load` / `new` / `prompt` / `cancel`） | 列出历史、新建与续聊、实时思考/工具流监控、停止执行、工作区文件浏览与接力 |
| **Antigravity 桌面端 2.0** | 实时只读监控 | 合规只读监听本地桌面会话 `transcript.jsonl` 与产物目录 | 实时监控对话与进度、查看历史与产物文件；当同机 `agy CLI` 在线时提供一键**「CLI 接力」**继续工作 |

---

## 快速开始

### 方式一：macOS 菜单栏伴侣（[`opl-fleet-bridge`](https://github.com/gaofeng21cn/opl-fleet-bridge)，推荐，零命令行）

电脑端远程宿主（`modules/fleet-link/`）与 macOS 菜单栏伴侣现已统一整合至 **[`gaofeng21cn/opl-fleet-bridge`](https://github.com/gaofeng21cn/opl-fleet-bridge)**（**OPL Fleet Bridge**）。可通过 Homebrew 或固定直链安装已签名公证的 Apple Silicon 伴侣应用（`macOS 14+`，内置 `fleet-link` 宿主）：

1. **方式 A（Homebrew，推荐）**：安装 Cask 并启动应用：

   ```sh
   brew tap gaofeng21cn/one-person-lab && brew install --cask opl-fleet-bridge && open -a "OPL Fleet Bridge"
   ```

2. **方式 B（固定直链 DMG）**：下载 [OPL-Fleet-Bridge.dmg](https://github.com/gaofeng21cn/opl-fleet-bridge/releases/latest/download/OPL-Fleet-Bridge.dmg) 与 [OPL-Fleet-Bridge.dmg.sha256](https://github.com/gaofeng21cn/opl-fleet-bridge/releases/latest/download/OPL-Fleet-Bridge.dmg.sha256)。将两个文件放在同一目录并校验下载：

   ```sh
   shasum -a 256 -c OPL-Fleet-Bridge.dmg.sha256
   ```

   校验结果显示 `OK` 后，打开 DMG，将 **`OPL Fleet Bridge.app`** 拖入 `/Applications`。

安装完成后启动 **`OPL Fleet Bridge.app`**，即可使用统一菜单栏图标自动拉起并托管 `opl-link-host` 与其他伴侣插件：

- **点击即连**：一键复用本机 OPL 登录态、支持邮箱密码/2FA 直接登录 OPL 账号，或在弹窗内直接展示 120 秒配对二维码与安全指纹，管理已配对手机与开机自启。
- **按引擎单独开关**：Codex、Claude Code、Antigravity CLI 与 Antigravity 桌面（只读）状态一目了然、随时单独启停。

### 方式二：Linux 无界面工作站 / 服务器命令行（[`opl-fleet-bridge`](https://github.com/gaofeng21cn/opl-fleet-bridge)）

适合 GPU 工作站或无图形界面的服务器环境，克隆 **[`opl-fleet-bridge`](https://github.com/gaofeng21cn/opl-fleet-bridge)** 并运行 Node.js 24+ `modules/fleet-link/host/` 命令行：

```sh
git clone https://github.com/gaofeng21cn/opl-fleet-bridge.git
cd opl-fleet-bridge
npm ci --prefix modules/fleet-link/host --ignore-scripts
npm run build --prefix modules/fleet-link/host

# 查看本机检测到的 Codex / Claude Code / Antigravity 状态
node modules/fleet-link/host/dist/cli.js status --json

# 前台启动，或安装为系统开机后台服务（macOS LaunchAgent / Linux systemd --user）
node modules/fleet-link/host/dist/cli.js start
node modules/fleet-link/host/dist/cli.js service install

# 生成一次性 120 秒配对二维码与指纹
node modules/fleet-link/host/dist/cli.js pair
```

### 方式三：从 One Person Lab App 设置页一键开启

1. **在电脑打开 [One Person Lab App](https://github.com/gaofeng21cn/one-person-lab-app)** 并进入「设置 → **OPL Link**」。
2. **随时无缝切换常驻**：可保持传统“随 App 启停”，或一键打开 **「退出 OPL App 后保持手机在线（状态栏常驻）」**，由同一个独立后台接管，手机不会看到两台重复电脑。
3. **任意终端登录同一账号**：在浏览器（`link.medopl.com`）、iPhone、iPad 或 Android 打开 OPL Link 登录同一 OPL 账号即可自动发现电脑，也可随时扫描 120 秒一次性配对二维码。

> **免配置自动选路**：自动优先局域网或 P2P 直连（`WebRTC DataChannel`），必要时切至 TURN，再兜底加密 WSS Relay——无需配置 VPN、路由器端口映射或公网域名。

---

## 隐私与安全承诺

- **电脑端保留全部数据与执行权威**：执行器、原始历史数据库、模型凭据与工作区权限边界始终留在电脑本地；手机本地加密缓存仅为非权威只读加速层。
- **全程端到端加密**：每次会话基于固定电脑公钥完成 `Noise_IK_25519_ChaChaPoly_SHA256` 握手，业务消息与文件片段全在密文内收发。
- **每台电脑独立设备凭据**：凭据按设备隔离保存在 iOS Keychain（`kSecAttrAccessibleWhenUnlockedThisDeviceOnly`）或 Android Keystore，撤销单台电脑互不影响。
- **断网绝不静默重放敏感操作**：离线期间草稿保留本地；发送、停止与审批等写入发生未知结果时，要求在线核对电脑实际状态，绝不离线排队自动重放。

---

## 安装与平台支持

| 平台 / 组件 | 当前状态 | 说明 |
| --- | --- | --- |
| **macOS 菜单栏伴侣（[`opl-fleet-bridge`](https://github.com/gaofeng21cn/opl-fleet-bridge)，macOS 14+）** | Signed DMG & Homebrew Cask（正式签名分发） | 已整合至 [`opl-fleet-bridge`](https://github.com/gaofeng21cn/opl-fleet-bridge)；Homebrew Cask `opl-fleet-bridge` 或固定直链 `OPL-Fleet-Bridge.dmg` |
| **iPhone & iPad (iOS 17+)** | 原生薄壳（`Sources/`） | 复用 `web/` 同构 SPA + `ASWebAuthenticationSession` OIDC + Keychain + APNs HPKE 推送 + 单次手机能力 |
| **浏览器云端工作台 (`web/`)** | 统一核心 / `link.medopl.com` | 统一工作台核心（Auth BFF + 加密中继）+ `Noise_IK` 端到端加密与 WebRTC P2P 直连 |
| **Android 手机与平板（`android/`）** | 原生薄壳（`cn.onepersonlab.opl.link`） | 复用 `web/` 同构 SPA + Custom Tabs OIDC + Keystore + `AppUpdater` 自更新 + 16KB 对齐纯远控 APK（合并自 `opl-link-android`） |
| **电脑端独立后台宿主（[`opl-fleet-bridge`](https://github.com/gaofeng21cn/opl-fleet-bridge) `modules/fleet-link/host/`）** | Node.js 24+ (`macOS` / `Linux`) | 由 [`opl-fleet-bridge`](https://github.com/gaofeng21cn/opl-fleet-bridge) 维护，统一接入 Codex、Claude Code 与 Antigravity |
| **Relay 中继服务 (`service/`)** | 单容器镜像 | 集成 Node Relay 与官方 coturn，用于托管服务或自行部署 |

---

## 开发者与自托管

<details>
<summary><strong>点击展开本地构建、测试命令、独立后台与 Relay 服务开发指南</strong></summary>

### 环境要求

- **iOS / Swift 开发**：macOS、Xcode 16+（Swift 6，最低部署 iOS 17.0）、[XcodeGen](https://github.com/yonaskolb/XcodeGen)
- **Cloud Web 与 Relay 服务**：Node.js 22+（电脑端独立宿主见 [`opl-fleet-bridge`](https://github.com/gaofeng21cn/opl-fleet-bridge)）

### 快速本地验证

```sh
# 1. 构建共享 Web 核心并同步至 iOS Resources/WebApp 与 android/app/src/main/assets/web
npm ci --prefix web --ignore-scripts
npm run check --prefix web && npm test --prefix web && npm run build --prefix web
node scripts/sync-web-bundle.mjs

# 2. 检查全仓 JSON、Markdown 链接、shared/ SSOT 契约，并运行 Swift LinkCoreTests
npm test

# 3. 基于 project.yml 重新生成 Xcode 工程并执行未签名 iOS 模拟器构建
xcodegen generate
xcodebuild -project OPLLink.xcodeproj -scheme OPLLink \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath /tmp/opl-link-derived CODE_SIGNING_ALLOWED=NO build

# 4. 验证并构建 Android 超薄原生壳与 16KB 对齐校验
(cd android && ./gradlew :app:testBaseDebugUnitTest :app:assembleBaseDebug)
python3 android/scripts/check-apk.py android/app/build/outputs/apk/base/debug/app-base-debug.apk
```

电脑端独立宿主（`modules/fleet-link/host/`）与 macOS 菜单栏伴侣（`OPL Fleet Bridge.app`）现已统一整合至 **[`opl-fleet-bridge`](https://github.com/gaofeng21cn/opl-fleet-bridge)**。

真实主机联调、跨语言 Noise 互操作验证以及传入 `OPL_APPLE_TEAM_ID` 打包 TestFlight 的流程，请参阅 [开发与测试指南](docs/development.md) 与 [iOS 安装与分发说明](docs/ios-distribution.md)。

### 托管 Relay 服务 (`service/`) 与浏览器云端工作台 (`web/`)

```sh
npm ci --prefix service --ignore-scripts
npm run check --prefix service
npm test --prefix service
npm run build --prefix service

npm ci --prefix web --ignore-scripts
npm run check --prefix web
npm test --prefix web
npm run build --prefix web
```

[服务镜像工作流](.github/workflows/link-service.yml) 会在 `main` 分支发布带 BuildKit SLSA provenance 的 `ghcr.io/gaofeng21cn/opl-link-service` 单容器固定摘要镜像。部署配置表、API 列表与公网资格验证详见 [Relay 服务工程说明](service/README.md)。

</details>

---

## 文档与生态关联

| 文档 / 仓库 | 说明 |
| --- | --- |
| [完整文档总索引 (`docs/README.md`)](docs/README.md) | 产品、架构、Relay 服务、TestFlight 分发、App Store 元数据真源与隐私支持文档导航 |
| [产品体验规范 (`docs/product.md`)](docs/product.md) | 完整产品路径、断网恢复与可选手机扩展规则（[`PRODUCT.md`](PRODUCT.md) 为入口） |
| [界面与交互设计 (`DESIGN.md`)](DESIGN.md) | iPhone / 折叠屏 / iPad 自适应排版、字号与无障碍规范 |
| [系统架构 (`docs/architecture.md`)](docs/architecture.md) | 配对安全、Noise IK、移动加载优化、多 Harness 独立后台宿主与文件分段传输 |
| [交付与验证分层 (`docs/delivery-plan.md`)](docs/delivery-plan.md) | 单元测试、Relay、模拟器、真机与分发的独立证明边界 |
| [开发与联调指南 (`docs/development.md`)](docs/development.md) | 本地构建、`--demo` 示例模式、独立宿主与联调测试车道 |
| [Relay 服务说明 (`service/README.md`)](service/README.md) | 单容器 Relay + coturn 打包、配置参数表、账号/配对接口与镜像发布 |
| [跨端权威合同 (`one-person-lab-app`)](https://github.com/gaofeng21cn/one-person-lab-app/blob/main/contracts/app-remote-companion.json) | 跨端产品、业务 wire、互联网接入、通用宿主与手机扩展合同来源 |
| [第三方开源许可声明](THIRD_PARTY_NOTICES.md) · [Apache-2.0 许可证](LICENSE) | `swift-crypto`、DSH Remote 及 Web 依赖开源致谢与 Apache-2.0 许可证 |
