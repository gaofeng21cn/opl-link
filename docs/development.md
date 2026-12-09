# OPL Link Development & Testing

`gaofeng21cn/opl-link` is the unified tri-platform repository for the isomorphic Web workbench (`web/` + `shared/`), thin native iOS/iPadOS shell (`Sources/OPLLink` + `Sources/LinkCore`), thin native Android shell (`android/`, `cn.onepersonlab.opl.link`), and single-container Relay + coturn service (`service/`).

- **iOS / Swift**: macOS, Xcode 16+ (Swift 6; minimum deployment target iOS 17.0), and [XcodeGen](https://github.com/yonaskolb/XcodeGen).
- **Android**: JDK 21 and Android SDK API 35 (`android/`).
- **Cloud Web, Bundle Sync & Relay Service**: Node.js 24+ (minimum 22+).

> **Repository Boundary**: The computer-side standalone multi-harness daemon (`modules/fleet-link/host/`) and macOS menu bar companion (`OPL Fleet Bridge.app`) live in **[`gaofeng21cn/opl-fleet-bridge`](https://github.com/gaofeng21cn/opl-fleet-bridge)**.

## Standard Verification

```sh
# 1. Build shared Web core and sync bundle into iOS & Android thin shells
npm ci --prefix web --ignore-scripts
npm run check --prefix web && npm test --prefix web && npm run build --prefix web
node scripts/sync-web-bundle.mjs

# 2. Validate contracts, links, release helpers, and LinkCore Swift tests
npm test

# 3. iOS Simulator build & UI tests
xcodegen generate
xcodebuild -project OPLLink.xcodeproj -scheme OPLLink -destination 'generic/platform=iOS Simulator' -derivedDataPath /tmp/opl-link-derived CODE_SIGNING_ALLOWED=NO build

# 4. Android unit tests, Debug APK build & 16KB page-alignment check
(cd android && ./gradlew :app:testBaseDebugUnitTest :app:assembleBaseDebug)
python3 android/scripts/check-apk.py android/app/build/outputs/apk/base/debug/app-base-debug.apk
```

- `npm test` validates repository JSON files, `Package.resolved` lockfiles, required native and Relay files, every local relative Markdown link, App Store Connect TestFlight helper scripts, and `LinkCore` state and security-boundary tests (`swift test`).
- SwiftPM package revisions are locked in `Package.resolved` and `OPLLink.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved`.
- Launch a Debug build with `--demo` to inspect realistic sample conversations without connecting to a real computer.
- Simulator runs that exercise Keychain persistence use local ad-hoc signing (`CODE_SIGN_IDENTITY=- DEVELOPMENT_TEAM=''`).
- Keep native UI evidence distinct from public internet transport qualification; see [the delivery plan](delivery-plan.md) for qualification boundaries.

## Live Host, Relay & Noise Interoperability Tests

External live integration suites are skipped by default during `npm test` and run only when explicitly configured via environment variables (kept out of source and logs).

### Live Node Relay / Studio Integration (`RemoteLiveTests/testManagedRelayRealHost`)

Set `OPL_LINK_PAIRING_FILE` to a file (`chmod 600`) containing a fresh pairing link. Optional variables:

- `OPL_LINK_TEST_THREAD_ID`: Existing thread ID to read back.
- `OPL_LINK_TEST_FILE_PATH`: Workspace-relative file path for download/compare checks.
- `OPL_LINK_TEST_FILE_SOURCE`: Local comparison file path.
- `OPL_LINK_ALLOW_LOOPBACK_HTTP=1`: Debug-only override to allow local loopback HTTP Relay testing.
- `OPL_LINK_EXPECT_TRANSPORT=lan|p2p|turn|relay`: Asserts the selected ICE candidate pair or encrypted relay path and prints redacted path evidence (no IPs, SDP, or credentials).
- `OPL_LINK_TEST_TRANSPORT=turn|relay`: Debug-only override to isolate TURN or WSS Relay fallback paths.

This suite exercises device enrollment, host claim inside Noise IK, canonical readback, 1 MiB chunked upload/inspect/delete, SSE readiness, reconnect recovery, and client self-revocation without sending a new turn.

### Cross-Language Noise Interop (`@lukeburns/clatterjs`)

Pinned upstream vectors, strict wire decoding, and Noise fragmentation boundary checks always run in `npm test`. To verify live bidirectional interop against `@lukeburns/clatterjs@1.0.0`, point `OPL_NOISE_NODE_MODULE_ROOT` to a temporary install directory and run:

```sh
OPL_NOISE_NODE_MODULE_ROOT=/path/to/node_modules/root \
  swift test --filter RemoteLiveTests/testLiveNodeSwiftBidirectionalNoise
```

### Native UI / Keychain Live Lanes

- `testManagedRelayNativeKeychainAndResumeWhenConfigured`: Verifies Keychain persistence, foreground/background transitions, and app-termination resume without sending turns.
- `testSourceHostCanonicalLoopWhenExplicitlyConfigured`: Legacy source-Host UI canonical loop lane.

Both require `OPL_LINK_LIVE_PAIRING_FILE` and `OPL_LINK_LIVE_THREAD`. Set `OPL_LINK_LIVE_READONLY=1` to inspect existing responses, restore connections, and preview files in read-only mode.

## Cloud Web (`web/`) & Relay Service (`service/`) Checks

```sh
# Relay service (service/)
npm ci --prefix service --ignore-scripts
npm run check --prefix service
npm test --prefix service
npm run build --prefix service

# Stateless Cloud Web workbench (web/)
npm ci --prefix web --ignore-scripts
npm run check --prefix web
npm test --prefix web
npm run build --prefix web
```

See [the Relay service guide](../service/README.md) for single-container packaging, environment variables, API endpoints, and public qualification, and [iOS Distribution](ios-distribution.md) for TestFlight archiving (`OPL_APPLE_TEAM_ID`). For computer-side `modules/fleet-link/host/` and `OPL Fleet Bridge.app` builds, see [`gaofeng21cn/opl-fleet-bridge`](https://github.com/gaofeng21cn/opl-fleet-bridge).
