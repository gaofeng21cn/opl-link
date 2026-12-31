# OPL Link Documentation Index (`docs/README.md`)

All product, architecture, development, distribution, and App Store compliance documents for `opl-link` (iOS/iPadOS thin shell, Android thin shell, Cloud Web Workbench `web/`, and single-container Relay + coturn `service/`).

## 1. Product Experience & System Architecture

| Document | Purpose |
| :--- | :--- |
| [../PRODUCT.md](../PRODUCT.md) & [product.md](product.md) | Product positioning, mobile companion workflows, offline session recovery, and optional extension boundaries |
| [../DESIGN.md](../DESIGN.md) | Adaptive iPhone, foldable/Duo, and iPad layout rules, typography, design tokens, and interaction guidelines |
| [architecture.md](architecture.md) | Pairing security, Noise IK end-to-end encryption, WebRTC/TURN/WSS transport fallback, chunked file transfer, and standalone Host integration |

## 2. Engineering, Verification & Relay Operations

| Document | Purpose |
| :--- | :--- |
| [development.md](development.md) | Local Web/iOS/Android builds, `--demo` mode, Simulator & standalone Host testing, and `scripts/validate.mjs` contract checks |
| [delivery-plan.md](delivery-plan.md) | Verification tiers across unit tests, Relay integration, Simulator, physical devices, and cross-repo responsibility boundaries |
| [../service/README.md](../service/README.md) | Single-container Node Relay + coturn packaging, environment variables, HTTP/WS endpoints, and GHCR OCI release workflow |

## 3. Distribution, App Store & User Compliance (SSOT)

> Note: `scripts/asc-appstore.mjs` and `scripts/validate.mjs` parse and validate `app-store-submission.md`, `ios-support.md`, and `privacy-policy.md` directly as single sources of truth.

| Document | Purpose |
| :--- | :--- |
| [ios-distribution.md](ios-distribution.md) | TestFlight archiving (`OPL_APPLE_TEAM_ID`), installation, and update workflows |
| [app-store-submission.md](app-store-submission.md) | Machine-validated App Store Connect submission metadata, descriptions, keywords, and review notes |
| [ios-support.md](ios-support.md) | Bilingual (`EN` / `中文`) user support & troubleshooting reference |
| [privacy-policy.md](privacy-policy.md) | Bilingual (`EN` / `中文`) privacy policy matching `Resources/PrivacyInfo.xcprivacy` |
