# OPL Link Development & Testing

Native iOS/iPadOS development requires macOS, Xcode 16+ (Swift 6; minimum deployment target iOS 17.0), and [XcodeGen](https://github.com/yonaskolb/XcodeGen). Repository validation, Cloud Web (`web/`), and the Relay service (`service/`) require Node.js 22+.

> **Repository Boundary**: Starting in `v0.3.0`, the computer-side standalone multi-harness daemon (`host/`) and macOS menu bar companion (`OPLFleetLinkMenuBar` / `OPL Fleet Link.app`) live in **[`gaofeng21cn/opl-fleet-link`](https://github.com/gaofeng21cn/opl-fleet-link)**. This repository covers the native iOS/iPadOS client (`OPLLink` + `LinkCore`), Cloud Web workbench (`web/`), and containerized Relay + coturn service (`service/`).

## Standard Verification

```sh
npm test
xcodegen generate
xcodebuild -project OPLLink.xcodeproj -scheme OPLLink -destination 'generic/platform=iOS Simulator' -derivedDataPath /tmp/opl-link-derived CODE_SIGNING_ALLOWED=NO build
xcodebuild -project OPLLink.xcodeproj -scheme OPLLink -destination 'platform=iOS Simulator,name=iPhone 17 Pro' -derivedDataPath /tmp/opl-link-derived CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=- DEVELOPMENT_TEAM='' test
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

See [the Relay service guide](../service/README.md) for single-container packaging, environment variables, API endpoints, and public qualification, and [iOS Distribution](ios-distribution.md) for TestFlight archiving (`OPL_APPLE_TEAM_ID`). For computer-side `host/` and `OPL Fleet Link.app` builds, see [`gaofeng21cn/opl-fleet-link`](https://github.com/gaofeng21cn/opl-fleet-link).
