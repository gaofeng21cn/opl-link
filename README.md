<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/branding/opl-link-logo-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="assets/branding/opl-link-logo.png" />
    <img src="assets/branding/opl-link-logo.png" alt="OPL Link logo" width="120" />
  </picture>
</p>

<p align="center">
  <a href="./README.md"><strong>English</strong></a> | <a href="./README.zh-CN.md">中文</a>
</p>

<h1 align="center">OPL Link</h1>

<p align="center"><strong>Universal mobile companion for Codex, Claude Code, Antigravity, and One Person Lab App</strong></p>
<p align="center">Continue live desktop &amp; CLI sessions · Instant mobile cache &amp; pagination · Approvals &amp; file delivery · End-to-end encrypted</p>

<p align="center">
  <a href="https://github.com/gaofeng21cn/opl-link/releases/latest"><img src="https://img.shields.io/github/v/release/gaofeng21cn/opl-link?label=Latest%20release" alt="Latest release" /></a>
  <img src="https://img.shields.io/badge/iOS%20%2F%20iPadOS-17%2B-blue.svg" alt="iOS and iPadOS 17+" />
  <img src="https://img.shields.io/badge/Node.js-24%2B%20Standalone%20Host-339933.svg" alt="Node.js 24+ Standalone Host" />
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

OPL Link brings your computers' local AI coding and research sessions to your iPhone and iPad. Whether your desktop runs **[One Person Lab App](https://github.com/gaofeng21cn/one-person-lab-app)** or the lightweight computer-side **[OPL Fleet Link](https://github.com/gaofeng21cn/opl-fleet-link)** companion (`host/` & macOS menu bar), you can pick up work anywhere over fast domestic or cross-network Noise-encrypted connections — watching live progress, sending follow-ups or mid-run steering, answering approvals, attaching files, and downloading workspace results while every file, key, and runtime stays on your own computer.

<table>
  <tr>
    <td width="33%" valign="top">
      <strong>Multi-Computer, Multi-Harness</strong><br/>
      Aggregate sessions across your Mac, Windows, and headless Linux hosts, filter by Codex, Claude Code, or Antigravity, and launch new sessions on any writable target.
    </td>
    <td width="33%" valign="top">
      <strong>Built for Mobile Bandwidth</strong><br/>
      Slim process projection, `gzip` JSON compression, tail-window turn pagination with on-demand `readThreadItem`, and an encrypted read-through disk cache keep even multi-megabyte threads fast.
    </td>
    <td width="33%" valign="top">
      <strong>End-to-End Encrypted</strong><br/>
      Connects automatically via LAN/P2P, TURN, or WSS Relay with pinned `Noise_IK` encryption. Relay servers forward ciphertext only and never read conversation plaintext.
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

When paired with the computer-side **[`opl-fleet-link`](https://github.com/gaofeng21cn/opl-fleet-link)** daemon (`opl-link-host`), each computer exposes only the capabilities each local Harness genuinely supports:

| Harness | Mode | Local Backing | Mobile Capabilities |
| --- | --- | --- | --- |
| **Codex / OPL App** | Read / Write | Shared `codex app-server daemon` (`proxy --sock`) or `codex app-server --stdio` | Full control: list, read, start, steer, stop, approvals, questions, models, workspace files, rename, archive |
| **Claude Code (`claude`)** | Read / Write | Native `~/.claude/projects` sessions + `claude -p --output-format stream-json` | List, read, start & continue (`--resume`), model switch, live partial message stream, workspace files, local archive |
| **Antigravity CLI (`agy`)** | Read / Write | Official `agy acp --stdio` (`session/list`, `load`, `new`, `prompt`, `cancel`) | List, read, start & continue sessions, live tool/thinking stream, stop, workspace files, CLI handoff |
| **Antigravity Desktop 2.0** | Read-Only Monitor | Read-only tail watcher over local desktop `transcript.jsonl` logs | Live read-only monitoring, history, workspace files, plus one-tap **"CLI 接力"** into `antigravity-cli` |

---

## How It Works

### Option 1: macOS Menu Bar Companion ([`opl-fleet-link`](https://github.com/gaofeng21cn/opl-fleet-link), Zero-Terminal Recommended)

Starting in `v0.3.0`, the computer-side remote host and macOS menu bar companion live in **[`gaofeng21cn/opl-fleet-link`](https://github.com/gaofeng21cn/opl-fleet-link)** (**OPL Fleet Link**, integrating into `OPLFleetBridgeKit` single-icon election). Install the signed and notarized universal app (`macOS 13.5+`, Apple Silicon & Intel, embedded Node.js runtime) via Homebrew or fixed direct DMG:

Install the signed macOS menu bar assistant through either route. Both install the same universal app for Apple Silicon and Intel, require macOS 13.5+, and include a bundled Node runtime for the local Host:

1. **Option A (Homebrew, recommended)**: install the cask and launch the app:

   ```sh
   brew tap gaofeng21cn/one-person-lab && brew install --cask opl-fleet-link && open -a "OPL Fleet Link"
   ```

2. **Option B (fixed direct DMG)**: download [OPL-Fleet-Link.dmg](https://github.com/gaofeng21cn/opl-fleet-link/releases/latest/download/OPL-Fleet-Link.dmg) and [OPL-Fleet-Link.dmg.sha256](https://github.com/gaofeng21cn/opl-fleet-link/releases/latest/download/OPL-Fleet-Link.dmg.sha256). The universal build supports Apple Silicon and Intel, requires macOS 13.5+, and ships with Apple signing and notarization plus Sparkle 2 automatic updates. Put both files in the same folder and verify the download:

   ```sh
   shasum -a 256 -c OPL-Fleet-Link.dmg.sha256
   ```

   After the checksum reports `OK`, open the DMG and drag **`OPL Fleet Link.app`** into `/Applications`.

After installation, launch **`OPL Fleet Link.app`** for a lightweight menu bar icon that manages `opl-link-host` automatically:

- **One-click account & QR setup**: Reuse an existing local OPL session, sign in with your OPL account (with 2FA support), or pop open a 120-second QR code and fingerprint directly inside the menu bar card.
- **Per-Harness toggles & Launch at Login**: Enable or pause remote access and toggle Codex, Claude Code, Antigravity CLI, or Antigravity Desktop (read-only) individually.
- **Sparkle 2 updates**: The signed universal macOS app checks for Ed25519-verified updates through the GitHub Releases feed.
- **Four-state single-icon cooperation with OPL App**:
  - When **only OPL App** is used (without background Link), OPL App keeps its standard Electron tray and quits cleanly with zero background processes.
  - When **only OPL Link** is active, the menu bar renders the clean interlocking Link rings (`connecting`, `paused`, and `attention` cues).
  - When **both OPL App and OPL Link** run together, OPL App automatically yields its duplicate tray icon into a single unified icon (centering the OPL workbench core inside the Link rings), adds an inline One Person Lab quick bar to the popover, and keeps remote access online after you quit OPL App.

### Option 2: Headless Linux / Server CLI ([`opl-fleet-link`](https://github.com/gaofeng21cn/opl-fleet-link))

For Linux workstations, GPU servers, or automated setups without a desktop GUI, clone **[`opl-fleet-link`](https://github.com/gaofeng21cn/opl-fleet-link)** and run the Node.js 24+ `host/` CLI:

```sh
git clone https://github.com/gaofeng21cn/opl-fleet-link.git
cd opl-fleet-link
npm ci --prefix host --ignore-scripts
npm run build --prefix host
node host/dist/cli.js status --json
node host/dist/cli.js start
node host/dist/cli.js service install
node host/dist/cli.js pair
```

### Option 3: Built Into One Person Lab App

1. **Open [One Person Lab App](https://github.com/gaofeng21cn/one-person-lab-app)** and sign in with your OPL Gateway account (Settings → **OPL Link**).
2. Enable **"Keep phone online after closing OPL App"** anytime to hand off smoothly to the unified standalone daemon & menu bar icon, or stay in lightweight embedded mode while the app window is open.
3. **Open OPL Link on iPhone or iPad** with the **same OPL Gateway account** — or scan the 120-second one-time QR code.

> **Zero network setup**: OPL Link tries local-network or direct P2P (`WebRTC DataChannel`) first, falls back through TURN when needed, and drops seamlessly to encrypted WebSocket Relay — no VPN or router port forwarding required.

---

## Privacy & Security

- **Your computer remains the source of truth**: Execution, history databases, model credentials, and workspace boundaries stay on your computer. The mobile disk cache is strictly non-authoritative read acceleration.
- **Encrypted end to end**: Every session establishes a per-connection `Noise_IK_25519_ChaChaPoly_SHA256` encrypted channel pinned to your computer's public key before any business request or file transfer occurs.
- **Isolated per-computer credentials**: Transport identities are stored per computer inside iOS Keychain (`kSecAttrAccessibleWhenUnlockedThisDeviceOnly`).
- **No silent offline replays**: Drafts remain safe locally when offline, and ambiguous mutations require online readback rather than silently re-sending turns or approvals.

---

## Install & Availability

| Component | Status | Notes |
| --- | --- | --- |
| **macOS Menu Bar Companion ([`opl-fleet-link`](https://github.com/gaofeng21cn/opl-fleet-link), macOS 13.5+)** | Signed Universal DMG & Homebrew Cask | Extracted to [`opl-fleet-link`](https://github.com/gaofeng21cn/opl-fleet-link) in `v0.3.0+`; Homebrew Cask `opl-fleet-link` or fixed direct `OPL-Fleet-Link.dmg` |
| **iPhone & iPad (iOS 17+)** | Maintainer TestFlight Invite / Source Build | Available through a maintainer TestFlight invitation or a local Xcode 16+ build; see [iOS Distribution](docs/ios-distribution.md). Computer-side DMG releases are published in [`opl-fleet-link`](https://github.com/gaofeng21cn/opl-fleet-link). |
| **Cloud Web Workbench (`web/`)** | Browser / Stateless Container | Stateless Auth BFF (`remote.medopl.com`) + browser-side Noise IK E2EE direct to Relay (`wss://`) |
| **Standalone Computer Host ([`opl-fleet-link`](https://github.com/gaofeng21cn/opl-fleet-link) `host/`)** | Node.js 24+ (`macOS` / `Linux`) | Maintained in [`opl-fleet-link`](https://github.com/gaofeng21cn/opl-fleet-link) for Codex, Claude Code, and Antigravity CLI/Desktop |
| **Relay Service (`service/`)** | Containerized | Single container bundling the Node Relay + coturn for hosted or self-hosted deployments |
| **Android** | Early Development | Tracked separately in [`opl-link-android`](https://github.com/gaofeng21cn/opl-link-android) |

---

## For Developers & Self-Hosting

<details>
<summary><strong>Click to expand local build, test, standalone Host, and Relay service commands</strong></summary>

### Prerequisites

- **iOS / Swift**: macOS, Xcode 16+ (Swift 6, targeting iOS 17+), [XcodeGen](https://github.com/yonaskolb/XcodeGen)
- **Standalone Host & Relay Service**: Node.js 24+ (Relay checks also support Node 22+)

### Quick Local Verification

```sh
# 1. Validate JSON, local doc links, assets, and run Swift LinkCoreTests
npm test

# 2. Regenerate Xcode project from project.yml (no hardcoded Apple Team ID)
xcodegen generate

# 3. Unsigned iOS Simulator build
xcodebuild -project OPLLink.xcodeproj -scheme OPLLink \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath /tmp/opl-link-derived CODE_SIGNING_ALLOWED=NO build

```

Computer-side standalone Host (`host/`) and macOS menu bar companion (`Sources/OPLFleetLinkMenuBar/`) builds now live in **[`opl-fleet-link`](https://github.com/gaofeng21cn/opl-fleet-link)**.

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
| [Product Experience (`docs/product.md`)](docs/product.md) | Detailed mobile workflows, offline recovery, and optional extension boundaries |
| [Design System (`DESIGN.md`)](DESIGN.md) | Adaptive iPhone / Duo / iPad layouts, typography, and interaction rules |
| [Architecture (`docs/architecture.md`)](docs/architecture.md) | Pairing security, Noise IK, WebRTC/TURN/WSS fallback, mobile optimization, and standalone Host |
| [Delivery Plan (`docs/delivery-plan.md`)](docs/delivery-plan.md) | Verification tiers across unit tests, Relay, Simulator, real devices, and distribution |
| [Development Guide (`docs/development.md`)](docs/development.md) | Local builds, Simulator tests, standalone Host testing, and live lanes |
| [Relay Service (`service/README.md`)](service/README.md) | Single-container Relay + coturn packaging, config table, APIs, and image workflow |
| [Cross-Repo Contracts (`one-person-lab-app`)](https://github.com/gaofeng21cn/one-person-lab-app/blob/main/contracts/app-remote-companion.json) | Canonical product, wire, internet, universal host, and extension contracts |
| [Third-Party Notices](THIRD_PARTY_NOTICES.md) & [License (`LICENSE`)](LICENSE) | Upstream attributions (MarkdownUI, swift-noise, WebRTC, DSH Remote) and Apache-2.0 license |
