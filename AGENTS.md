# OPL Link

始终用中文沟通。当前任务、产品合同与真实实现决定范围和事实。源码 SSOT 在远端 `gaofeng21cn/opl-link` canonical `main`；本地测试、分支和模拟器不等同于发布。

## 三端同构架构与开发优先级

- **单一业务核心（`web/` + `shared/`）**：Web 工作台（`https://link.medopl.com`）、iOS（`Sources/OPLLink`）与 Android（`android/`）三端执行完全同一套 `web/` React + TypeScript + `Noise_IK` + WebRTC 业务与 UI 核心。`shared/` 持有原生桥契约（`native-bridge-contract.json`）、设计令牌（`design-tokens.json`）、中文术语（`strings.zh-CN.json`）和协议向量（`protocol-vectors.json`）；构建后由 `node scripts/sync-web-bundle.mjs` 同步至 `Resources/WebApp/` 与 `android/app/src/main/assets/web/`。
- **P0 主战场 — Cloud Web 与 Relay（`web/` + `service/`，统一公网入口 `https://link.medopl.com`）**：所有新功能、体验优化、协议调整与问题修复**在 `web/` 一次落地并部署生效**，iOS 与 Android 仅打包同步构建产物。
- **P1 原生薄壳 — iOS / iPadOS（`Sources/OPLLink`、`Sources/LinkCore`）**：`WKWebView` + 本机环回资源服务 + `NativeBridge` 注入 `window.__OPL_LINK_NATIVE__`，保留 Keychain、`ASWebAuthenticationSession` OIDC PKCE、HPKE APNs 通知扩展与按次「手机能力」面板；严禁重新引入 `swift-noise`、`WebRTC` 或重复 SwiftUI 业务视图。
- **P2 原生薄壳 — Android（`android/`，包名 `cn.onepersonlab.opl.link`，唯一风味 `base`）**：`WebView` + `WebViewAssetLoader` + `NativeBridge` 注入 `window.__OPL_LINK_NATIVE__`，保留 Keystore、OIDC Custom Tabs PKCE、16KB 页对齐与 `AppUpdater` 自更新（原独立仓 `gaofeng21cn/opl-link-android` 已合并并归档）；严禁回流 PRoot、本机运行时、`libwebrtc.so` 或双份协议实现。

## Owner 边界

- `one-person-lab-app/contracts/app-remote-companion*.json` 持有跨端产品、wire、互联网接入与扩展 authority。本仓同时持有 `web/`（前端 SPA + 无状态 Auth BFF）、`service/`（一体化 Relay/coturn 服务）、`shared/`、`Sources/`（iOS 薄壳）及 `android/`（Android 薄壳）。
- `opl-studio` 与 `opl-fleet-bridge` 持有电脑端 `/api/link`、配对与设备授权；手机与网页客户端不持有第二套本地运行时、不另存历史真相、不管理模型凭据。
- `service/` 只持有账户隔离的传输身份、设备授权与密文中继（`Noise_IK_25519_ChaChaPoly_SHA256`、`DSHF`/`RTCH`，禁复用 nonce 与离线重放）。
- Normal/Release 构建仅信任系统 HTTPS 并拒绝 HTTP 重定向；原生 Relay HTTP/WSS 桥严格白名单锁定 `https://link.medopl.com/api/v1/` 与 `wss://link.medopl.com/ws/v1/connect`（且原生 WebSocket 不发送伪造 `Origin` 头）。Debug loopback HTTP 必须显式开关，绝不可外溢到 Release。

## 验证与发布纪律

- 全仓校验：`npm test`（`scripts/validate.mjs` + Release 脚本单测 + `swift test`）
- Web 端：`npm run check --prefix web && npm test --prefix web && npm run build --prefix web && node scripts/sync-web-bundle.mjs`
- Relay 服务：`npm run check --prefix service && npm test --prefix service && npm run build --prefix service`
- iOS 薄壳：`swift test && swift test --configuration release --filter testDecodedEndpointIsRevalidatedBeforeRequest`、`xcodegen generate && xcodebuild -project OPLLink.xcodeproj -scheme OPLLink -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build`
- Android 薄壳：`cd android && ./gradlew :app:testBaseDebugUnitTest :app:assembleBaseDebug && python3 scripts/check-apk.py app/build/outputs/apk/base/debug/app-base-debug.apk`
- 对外 commit / PR / Release Notes 新文本使用英文；日常沟通始终使用中文。
