<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/branding/opl-link-logo-dark.webp" />
    <source media="(prefers-color-scheme: light)" srcset="assets/branding/opl-link-logo.webp" />
    <img src="assets/branding/opl-link-logo.webp" alt="OPL Link logo" width="132" decoding="async" />
  </picture>
</p>

<p align="center">
  <a href="./README.md"><strong>English</strong></a> | <a href="./README.zh-CN.md">中文</a>
</p>

<h1 align="center">OPL Link</h1>

<p align="center"><strong>Unified Web, iOS, and Android Remote Companion for Codex, Claude Code, Antigravity &amp; One Person Lab App</strong></p>
<p align="center">One isomorphic <code>web/</code> SPA core · Thin native iOS &amp; Android shells · End-to-end encrypted via <code>link.medopl.com</code></p>

<p align="center">
  <a href="https://link.medopl.com"><img src="https://img.shields.io/badge/Web-link.medopl.com-0969da.svg" alt="Web App" /></a>
  <a href="https://github.com/gaofeng21cn/opl-link/releases"><img src="https://img.shields.io/github/v/release/gaofeng21cn/opl-link?include_prereleases&amp;label=Latest%20release" alt="Latest release" /></a>
  <img src="https://img.shields.io/badge/iOS%20%2F%20iPadOS-17%2B-blue.svg" alt="iOS and iPadOS 17+" />
  <img src="https://img.shields.io/badge/Android-10%2B%20(API%2029%2B)-4c65ad.svg" alt="Android 10+ (API 29+)" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" alt="Apache-2.0 License" /></a>
  <a href="https://github.com/gaofeng21cn/one-person-lab-app"><img src="https://img.shields.io/badge/ecosystem-One%20Person%20Lab-0969da.svg" alt="One Person Lab Ecosystem" /></a>
</p>

<p align="center">
  <a href="#features">Features</a> ·
  <a href="#supported-harnesses">Supported Harnesses</a> ·
  <a href="#how-it-works">How It Works</a> ·
  <a href="#privacy--security">Privacy & Security</a> ·
  <a href="#for-developers--self-hosting">For Developers</a>
</p>

OPL Link brings your computers' local AI coding and research sessions to the Web (`link.medopl.com`), iPhone, iPad, and Android. Whether your desktop runs **[One Person Lab App](https://github.com/gaofeng21cn/one-person-lab-app)** or the lightweight computer-side **[OPL Fleet Bridge](https://github.com/gaofeng21cn/opl-fleet-bridge)** companion (`modules/fleet-link/` & macOS menu bar), you can pick up work anywhere over fast domestic or cross-network Noise-encrypted connections — watching live progress, sending follow-ups or mid-run steering, answering approvals, attaching files, and downloading workspace results while every file, key, and runtime stays on your own computer.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/branding/opl-link-overview-dark.webp" />
    <source media="(prefers-color-scheme: light)" srcset="assets/branding/opl-link-overview.webp" />
    <img src="assets/branding/opl-link-overview.webp" alt="OPL Link architecture overview" width="100%" decoding="async" loading="lazy" />
  </picture>
</p>

<table>
  <tr>
    <td width="33%" valign="top">
      <strong>Multi-Computer, Multi-Harness</strong><br/>
      Aggregate sessions across your Mac, Windows, and headless Linux hosts, filter by Codex, Claude Code, or Antigravity, and launch new sessions on any writable target.
    </td>
    <td width="33%" valign="top">
      <strong>Built for Mobile Bandwidth</strong><br/>
      Slim process projection, <code>gzip</code> JSON compression, tail-window turn pagination with on-demand <code>readThreadItem</code>, and an encrypted read-through disk cache keep even multi-megabyte threads fast.
    </td>
    <td width="33%" valign="top">
      <strong>End-to-End Encrypted</strong><br/>
      Connects automatically via LAN/P2P, TURN, or WSS Relay with pinned <code>Noise_IK</code> encryption. Relay servers forward ciphertext only and never read conversation plaintext.
    </td>
  </tr>
</table>

---

## Features

- **Unified or Filtered Directory**: Browse conversations across **All Computers** at once, filter to one computer, or filter across **Codex**, **Claude Code**, and **Antigravity**.
- **Four-Layer Mobile Speed Optimization**:
  1. **Host Slim Projection**: Oversized command outputs, diffs, and reasoning traces are trimmed to previews (`truncated: true`) while keeping user/assistant replies and active pending approval diffs (`<= 64 KiB`) intact; tap **"查看完整内容"** to load the full step via `readThreadItem` on demand.
  2. **JSON `gzip` Compression**: Automatic `Accept-Encoding: gzip` negotiation over both direct HTTP and Noise `LinkLoopback`.
  3. **Turn Pagination & Active-Tail Sync**: Opens the latest turn window immediately (`tailTurns`), loads older turns cleanly upward (`beforeTurnId`), and coalesces live streaming events into lightweight active-tail refreshes (`afterTurnId` / `ifRevision`) instead of re-fetching full history.
  4. **Encrypted Read-Through Cache**: Per-host LRU cache (`50 MiB` / `100` threads, `.completeFileProtection` on iOS) renders threads immediately on tap, validates `revision` with the online host, and clears cleanly on disconnect or sign-out.
- **Readable Mobile Native UI**: Native GitHub Flavored Markdown rendering, horizontal scrolling for wide code blocks and tables, adaptive iPhone / foldable / iPad layouts, Light/Dark mode, Dynamic Type, and VoiceOver support.
- **Safe Approvals & Prompts**: File-change and command approvals open in a bottom sheet; if a diff is oversized (`> 64 KiB`) or only partially retrieved, a clear notice is shown while still allowing one-tap approval or desktop review.
- **Workspace File Delivery**: Ranged `If-Match` downloads up to 256 MiB, native Markdown reading, QuickLook preview, and iOS Share Sheet export.
- **Optional Phone Capabilities (Off by Default)**: Explicitly attach one-shot context from Calendar, Reminders, Location/Maps, Photos, Music, HealthKit summary, or iOS 26+ AlarmKit for a single message and clear immediately after send.

---

## Supported Harnesses

When paired with the computer-side **`fleet-link`** host module inside **[`OPL Fleet Bridge`](https://github.com/gaofeng21cn/opl-fleet-bridge)** (`opl-link-host`), each computer exposes only the capabilities each local Harness genuinely supports:

| Harness | Mode | Local Backing | Mobile Capabilities |
| --- | --- | --- | --- |
| **Codex / OPL App** | Read / Write | Shared `codex app-server daemon` (`proxy --sock`) or `codex app-server --stdio` | Full control: list, read, start, steer, stop, approvals, questions, models, workspace files, rename, archive |
| **Claude Code (`claude`)** | Read / Write | Native `~/.claude/projects` sessions + `claude -p --output-format stream-json` | List, read, start & continue (`--resume`), model switch, live partial message stream, workspace files, local archive |
| **Antigravity CLI (`agy`)** | Read / Write | Official `agy acp --stdio` (`session/list`, `load`, `new`, `prompt`, `cancel`) | List, read, start & continue sessions, live tool/thinking stream, stop, workspace files, CLI handoff |
| **Antigravity Desktop 2.0** | Read-Only Monitor | Read-only tail watcher over local desktop `transcript.jsonl` logs | Live read-only monitoring, history, workspace files, plus one-tap **"CLI 接力"** into `antigravity-cli` |

---

## How It Works

### Option 1: macOS Menu Bar Companion ([`opl-fleet-bridge`](https://github.com/gaofeng21cn/opl-fleet-bridge), Zero-Terminal Recommended)

The computer-side remote host (`modules/fleet-link/`) and macOS menu bar companion are unified in **[`gaofeng21cn/opl-fleet-bridge`](https://github.com/gaofeng21cn/opl-fleet-bridge)** (**OPL Fleet Bridge**). Install the signed and notarized Apple Silicon app (`macOS 14+`, bundled `fleet-link` host) via Homebrew or direct DMG:

1. **Option A (Homebrew, recommended)**: install the cask and launch the app:

   ```sh
   brew tap gaofeng21cn/one-person-lab && brew install --cask opl-fleet-bridge && open -a "OPL Fleet Bridge"
   ```

2. **Option B (direct DMG)**: download [OPL-Fleet-Bridge.dmg](https://github.com/gaofeng21cn/opl-fleet-bridge/releases/latest/download/OPL-Fleet-Bridge.dmg) and [OPL-Fleet-Bridge.dmg.sha256](https://github.com/gaofeng21cn/opl-fleet-bridge/releases/latest/download/OPL-Fleet-Bridge.dmg.sha256). Put both files in the same folder and verify the download:

   ```sh
   shasum -a 256 -c OPL-Fleet-Bridge.dmg.sha256
   ```

   After the checksum reports `OK`, open the DMG and drag **`OPL Fleet Bridge.app`** into `/Applications`.

After installation, launch **`OPL Fleet Bridge.app`** for a single menu bar assistant that manages `opl-link-host` alongside Fuel, Gateway, and Fleet plugins:

- **One-click account & QR setup**: Reuse an existing local OPL session, sign in with your OPL account (with 2FA support), or pop open a 120-second QR code and fingerprint directly inside the menu bar card.
- **Per-Harness toggles & Launch at Login**: Enable or pause remote access and toggle Codex, Claude Code, Antigravity CLI, or Antigravity Desktop (read-only) individually.
- **Sparkle 2 updates**: The signed macOS app checks for Ed25519-verified updates through the GitHub Releases feed.

### Option 2: Headless Linux / Server CLI ([`opl-fleet-bridge`](https://github.com/gaofeng21cn/opl-fleet-bridge))

For Linux workstations, GPU servers, or automated setups without a desktop GUI, clone **[`opl-fleet-bridge`](https://github.com/gaofeng21cn/opl-fleet-bridge)** and run the Node.js 24+ `modules/fleet-link/host/` CLI (see `linux/` and `modules/fleet-link/host/` in that repository):

```sh
git clone https://github.com/gaofeng21cn/opl-fleet-bridge.git
cd opl-fleet-bridge
npm ci --prefix modules/fleet-link/host --ignore-scripts
npm run build --prefix modules/fleet-link/host
node modules/fleet-link/host/dist/cli.js status --json
node modules/fleet-link/host/dist/cli.js start
node modules/fleet-link/host/dist/cli.js service install
node modules/fleet-link/host/dist/cli.js pair
```

### Option 3: Built Into One Person Lab App

1. **Open [One Person Lab App](https://github.com/gaofeng21cn/one-person-lab-app)** and sign in with your OPL Gateway account (Settings → **OPL Link**).
2. Enable **"Keep phone online after closing OPL App"** anytime to hand off smoothly to the unified standalone daemon & menu bar icon, or stay in lightweight embedded mode while the app window is open.
3. **Open OPL Link on the Web (`link.medopl.com`), iPhone, iPad, or Android** with the **same OPL account** — or scan the 120-second one-time QR code.

> **Zero network setup**: OPL Link tries local-network or direct P2P (`WebRTC DataChannel`) first, falls back through TURN when needed, and drops seamlessly to encrypted WebSocket Relay — no VPN or router port forwarding required.

---

## Privacy & Security

- **Your computer remains the source of truth**: Execution, history databases, model credentials, and workspace boundaries stay on your computer. The mobile disk cache is strictly non-authoritative read acceleration.
- **Encrypted end to end**: Every session establishes a per-connection `Noise_IK_25519_ChaChaPoly_SHA256` encrypted channel pinned to your computer's public key before any business request or file transfer occurs.
- **Isolated per-computer credentials**: Transport identities are stored per computer inside iOS Keychain (`kSecAttrAccessibleWhenUnlockedThisDeviceOnly`) or Android Keystore.
- **No silent offline replays**: Drafts remain safe locally when offline, and ambiguous mutations require online readback rather than silently re-sending turns or approvals.

---

## Install & Availability

| Component | Status | Notes |
| --- | --- | --- |
| **macOS Menu Bar Companion ([`opl-fleet-bridge`](https://github.com/gaofeng21cn/opl-fleet-bridge), macOS 14+)** | Signed DMG & Homebrew Cask | Consolidated into [`opl-fleet-bridge`](https://github.com/gaofeng21cn/opl-fleet-bridge); Homebrew Cask `opl-fleet-bridge` or direct `OPL-Fleet-Bridge.dmg` |
| **iPhone & iPad (iOS 17+)** | Thin Native Shell (`Sources/`) | Shared `web/` SPA inside `WKWebView` + `ASWebAuthenticationSession` + Keychain + APNs HPKE + PhoneCapabilities |
| **Cloud Web Workbench (`web/`)** | Browser / Stateless Container | Stateless Auth BFF + Relay (`link.medopl.com`) + browser/JS `Noise_IK` E2EE & WebRTC P2P (`wss://`) |
| **Android (`android/`, API 29+)** | Thin Native Shell (`cn.onepersonlab.opl.link`) | Shared `web/` SPA inside `WebView` + Custom Tabs OIDC + Keystore + `AppUpdater` OTA + 16KB aligned APK (consolidated from `opl-link-android`) |
| **Standalone Computer Host ([`opl-fleet-bridge`](https://github.com/gaofeng21cn/opl-fleet-bridge) `modules/fleet-link/host/`)** | Node.js 24+ (`macOS` / `Linux`) | Maintained in [`opl-fleet-bridge`](https://github.com/gaofeng21cn/opl-fleet-bridge) for Codex, Claude Code, and Antigravity CLI/Desktop |
| **Relay Service (`service/`)** | Containerized | Single container bundling the Node Relay + coturn for hosted or self-hosted deployments |

---

## For Developers & Self-Hosting

<details>
<summary><strong>Click to expand local build, test, standalone Host, and Relay service commands</strong></summary>

### Prerequisites

- **iOS / Swift**: macOS, Xcode 16+ (Swift 6, targeting iOS 17+), [XcodeGen](https://github.com/yonaskolb/XcodeGen)
- **Standalone Host & Relay Service**: Node.js 24+ (Relay checks also support Node 22+)

### Quick Local Verification

```sh
# 1. Build shared web core & sync into iOS Resources/WebApp and android/app/src/main/assets/web
npm ci --prefix web --ignore-scripts
npm run check --prefix web && npm test --prefix web && npm run build --prefix web
node scripts/sync-web-bundle.mjs

# 2. Validate JSON, local doc links, shared SSOT contracts, and run Swift LinkCoreTests
npm test

# 3. Regenerate Xcode project & build unsigned iOS Simulator shell
xcodegen generate
xcodebuild -project OPLLink.xcodeproj -scheme OPLLink \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath /tmp/opl-link-derived CODE_SIGNING_ALLOWED=NO build

# 4. Verify & build thin Android shell (16KB page-aligned Base APK)
(cd android && ./gradlew :app:testBaseDebugUnitTest :app:assembleBaseDebug)
python3 android/scripts/check-apk.py android/app/build/outputs/apk/base/debug/app-base-debug.apk
```

Computer-side standalone Host (`modules/fleet-link/host/`) and macOS menu bar companion (`OPL Fleet Bridge.app`) builds now live in **[`opl-fleet-bridge`](https://github.com/gaofeng21cn/opl-fleet-bridge)**.

See [Development & Testing](docs/development.md) and [iOS Distribution](docs/ios-distribution.md) for live integration lanes and TestFlight archiving (`OPL_APPLE_TEAM_ID`).

### Hosted Relay Service (`service/`) & Cloud Web Workbench (`web/`)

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

The [image workflow](.github/workflows/link-service.yml) builds an immutable single-container OCI image publishing `ghcr.io/gaofeng21cn/opl-link-service` with BuildKit SLSA provenance. See [`service/README.md`](service/README.md) for deployment details.

</details>

---

## Documentation & Ecosystem

| Document / Repository | Purpose |
| --- | --- |
| [Documentation Index (`docs/README.md`)](docs/README.md) | Complete index of product, architecture, Relay, TestFlight, App Store SSOT, and privacy docs |
| [Product Experience (`docs/product.md`)](docs/product.md) | Detailed mobile workflows, offline recovery, and optional extension boundaries |
| [Design System (`DESIGN.md`)](DESIGN.md) | Adaptive iPhone / Duo / iPad layouts, typography, and interaction rules |
| [Architecture (`docs/architecture.md`)](docs/architecture.md) | Pairing security, Noise IK, WebRTC/TURN/WSS fallback, mobile optimization, and standalone Host |
| [Delivery Plan (`docs/delivery-plan.md`)](docs/delivery-plan.md) | Verification tiers across unit tests, Relay, Simulator, real devices, and distribution |
| [Development Guide (`docs/development.md`)](docs/development.md) | Local builds, Simulator tests, standalone Host testing, and live lanes |
| [Relay Service (`service/README.md`)](service/README.md) | Single-container Relay + coturn packaging, config table, APIs, and image workflow |
| [Cross-Repo Contracts (`one-person-lab-app`)](https://github.com/gaofeng21cn/one-person-lab-app/blob/main/contracts/app-remote-companion.json) | Canonical product, wire, internet, universal host, and extension contracts |
| [Third-Party Notices](THIRD_PARTY_NOTICES.md) & [License (`LICENSE`)](LICENSE) | Upstream attributions (`swift-crypto`, DSH Remote, Web dependencies) and Apache-2.0 license |
