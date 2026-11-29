<p align="center">
  <img src="assets/branding/opl-link-logo.png" alt="OPL Link logo" width="120" />
</p>

<p align="center">
  <a href="./README.md"><strong>English</strong></a> | <a href="./README.zh-CN.md">中文</a>
</p>

<h1 align="center">OPL Link</h1>

<p align="center"><strong>Your iPhone and iPad companion for One Person Lab App</strong></p>
<p align="center">Continue live desktop runs · Answer approvals & questions · Attach files & share outputs · End-to-end encrypted</p>

<p align="center">
  <img src="https://img.shields.io/badge/iOS%20%2F%20iPadOS-17%2B-blue.svg" alt="iOS and iPadOS 17+" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" alt="Apache-2.0 License" /></a>
  <img src="https://img.shields.io/badge/platform-iPhone%20%26%20iPad-black.svg" alt="iPhone and iPad" />
  <a href="https://github.com/gaofeng21cn/one-person-lab-app"><img src="https://img.shields.io/badge/companion-OPL%20App-0969da.svg" alt="Companion for OPL App" /></a>
</p>

<p align="center">
  <a href="#features">Features</a> ·
  <a href="#how-it-works">How It Works</a> ·
  <a href="#privacy--security">Privacy & Security</a> ·
  <a href="#install--availability">Install & Availability</a> ·
  <a href="#for-developers--self-hosting">For Developers</a>
</p>

OPL Link brings your [One Person Lab App](https://github.com/gaofeng21cn/one-person-lab-app) desktop sessions to your pocket. Step away from your desk and keep your Codex workflows moving: watch live progress, steer or stop active runs, respond to approvals and structured prompts, send photos or files, and preview finished workspace deliverables — while your computer keeps all files, credentials, and execution authority.

<table>
  <tr>
    <td width="33%" valign="top">
      <strong>Multi-Computer Companion</strong><br/>
      Sign in with the same OPL Gateway account on desktop and mobile to auto-connect online computers in one unified view — or scan a 120s QR code as fallback.
    </td>
    <td width="33%" valign="top">
      <strong>Full Session Control</strong><br/>
      Continue existing threads, review exact file diffs before approving, send mid-run steering instructions, attach up to 5 files (10 MiB each), and download/share results.
    </td>
    <td width="33%" valign="top">
      <strong>End-to-End Encrypted</strong><br/>
      Connects automatically via LAN/P2P, TURN, or WSS Relay with Noise IK encryption. Relay servers forward ciphertext only and never read conversation plaintext.
    </td>
  </tr>
</table>

---

## Features

- **Unified or Per-Computer View**: Follow conversations and pending actions across **All Computers** at once, or filter down to a single Mac, Windows, or Linux machine running OPL App.
- **Readable Mobile Native UI**: Clean typography with native GitHub Flavored Markdown rendering, horizontal scrolling for wide code blocks and tables, adaptive single/two-column layout across iPhone, foldable/Duo, and iPad, plus Light/Dark mode, Dynamic Type, and VoiceOver support.
- **Safe Approvals & Prompts**: File-change and command approvals appear in a focused bottom sheet with the exact readable diff when available — incomplete diffs can be rejected immediately or deferred back to your desktop.
- **Workspace File Delivery**: Browse and download conversation outputs (`If-Match` ranged downloads up to 256 MiB), preview Markdown natively, or inspect and export other files via QuickLook and the iOS Share Sheet.
- **Optional Phone Capabilities (Off by Default)**: Explicitly attach one-shot context from your Calendar, Reminders, Location/Maps, Photo Library, Music, HealthKit summary, or iOS 26+ AlarmKit for the single message you choose — cleared immediately after sending, with zero global tools injected into normal sessions.

---

## How It Works

Get connected in three simple steps:

1. **Keep OPL App running on your computer**: Open [One Person Lab App](https://github.com/gaofeng21cn/one-person-lab-app) on your desktop and sign in with your OPL Gateway account (Mobile Access is enabled by default).
2. **Open OPL Link on iPhone or iPad**: Sign in with the **same OPL Gateway account** to discover and connect to your online computers automatically — or scan the 120-second one-time QR code shown in desktop settings.
3. **Continue right where you left off**: Open any active project or temporary conversation, send follow-ups, handle approvals, and return to foreground anytime to re-sync automatically.

> **Transport selection is automatic**: OPL Link tries local-network or direct P2P (`WebRTC DataChannel`) first, falls back through TURN if needed, and drops seamlessly to encrypted WebSocket Relay — no VPN, port forwarding, or manual firewall setup required.

---

## Privacy & Security

- **Your computer remains the source of truth**: Execution, conversation history databases, model credentials, and workspace boundaries stay on your desktop — your phone never stores a duplicate history database or separate API keys.
- **Encrypted end to end**: Every session establishes a per-connection `Noise_IK_25519_ChaChaPoly_SHA256` encrypted channel pinned to your computer's public key before any session claim or file transfer occurs.
- **Isolated per-computer credentials**: Mobile transport identities are stored per computer inside iOS Keychain (`kSecAttrAccessibleWhenUnlockedThisDeviceOnly`). Revoking one computer never affects your other machines.
- **No silent offline replays**: If a connection drops mid-action, your draft stays safe locally and ambiguous actions prompt you to verify desktop state instead of silently re-sending turns or approvals.

---

## Install & Availability

| Platform | Status | Notes |
| --- | --- | --- |
| **iPhone & iPad (iOS 17+)** | External Beta / Source Build | TestFlight external beta distribution; developers can also archive and sign locally with Xcode 16+ |
| **Relay Service** | Containerized (`service/`) | Single container image bundling the Node Relay + coturn for hosted or self-hosted deployments |
| **Android** | Early Development | Tracked separately in [`opl-link-android`](https://github.com/gaofeng21cn/opl-link-android) |

> Background push notifications (APNs), home-screen Widgets, and Live Activities are planned future additions; today OPL Link re-syncs all online computers immediately when brought to the foreground.

---

## For Developers & Self-Hosting

<details>
<summary><strong>Click to expand local build, test, and Relay self-hosting instructions</strong></summary>

### Prerequisites

- **iOS / Swift**: macOS, Xcode 16+ (Swift 6, targeting iOS 17+), [XcodeGen](https://github.com/yonaskolb/XcodeGen)
- **Checks & Relay Service**: Node.js 22+

### Quick Local Verification

```sh
# 1. Validate JSON schemas, local doc links, required assets, and run Swift LinkCoreTests
npm test

# 2. Regenerate Xcode project from project.yml (no personal Apple Team ID hardcoded)
xcodegen generate

# 3. Unsigned iOS Simulator build
xcodebuild -project OPLLink.xcodeproj -scheme OPLLink \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath /tmp/opl-link-derived CODE_SIGNING_ALLOWED=NO build
```

For real-host live integration, `@lukeburns/clatterjs` Noise interoperability, Keychain/UI live lanes, and TestFlight archiving (via `OPL_APPLE_TEAM_ID`), see [Development & Testing](docs/development.md) and [iOS Distribution](docs/ios-distribution.md).

### Hosted Relay Service (`service/`)

```sh
npm ci --prefix service --ignore-scripts
npm run check --prefix service
npm test --prefix service
npm run build --prefix service
```

The [image workflow](.github/workflows/link-service.yml) builds an immutable single-container OCI image publishing `ghcr.io/gaofeng21cn/opl-link-service` with BuildKit SLSA provenance. See [`service/README.md`](service/README.md) for deployment configuration, environment tables, and public qualification.

</details>

---

## Documentation & Ecosystem

| Document / Repository | Purpose |
| --- | --- |
| [Product Experience (`docs/product.md`)](docs/product.md) | Detailed mobile workflows, offline recovery, and optional extension boundaries |
| [Design System (`DESIGN.md`)](DESIGN.md) | Adaptive iPhone / Duo / iPad layouts, typography, and interaction rules |
| [Architecture (`docs/architecture.md`)](docs/architecture.md) | Pairing, Noise IK, WebRTC/TURN/WSS fallback, sync, and file transfer internals |
| [Delivery Plan (`docs/delivery-plan.md`)](docs/delivery-plan.md) | Verification tiers across unit tests, Relay, Simulator, real devices, and distribution |
| [Development Guide (`docs/development.md`)](docs/development.md) | Local builds, Simulator tests, `--demo` mode, and live test lanes |
| [Relay Service (`service/README.md`)](service/README.md) | Single-container Relay + coturn packaging, config table, APIs, and image workflow |
| [Cross-Repo Contracts (`one-person-lab-app`)](https://github.com/gaofeng21cn/one-person-lab-app/blob/main/contracts/app-remote-companion.json) | Canonical product, wire, internet, and companion-extension contracts |
| [Third-Party Notices](THIRD_PARTY_NOTICES.md) & [License (`LICENSE`)](LICENSE) | Upstream attributions (MarkdownUI, swift-noise, WebRTC, DSH Remote) and Apache-2.0 license |
