# OPL Link Development & Testing

Native development requires macOS, Xcode 16+ (Swift 6; minimum deployment target iOS 17.0), and [XcodeGen](https://github.com/yonaskolb/XcodeGen). Repository validation and the bundled Relay service require Node.js 22+.

## Standard Verification

```sh
npm test
xcodegen generate
xcodebuild -project OPLLink.xcodeproj -scheme OPLLink -destination 'generic/platform=iOS Simulator' -derivedDataPath /tmp/opl-link-derived CODE_SIGNING_ALLOWED=NO build
xcodebuild -project OPLLink.xcodeproj -scheme OPLLink -destination 'platform=iOS Simulator,name=iPhone 17 Pro' -derivedDataPath /tmp/opl-link-derived CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=- DEVELOPMENT_TEAM='' test
```

- `npm test` validates repository JSON files, `Package.resolved` lockfiles, required native and Relay files, every local relative Markdown link, and runs `LinkCore` state and security-boundary tests (`swift test`).
- SwiftPM package revisions are locked in `Package.resolved` and `OPLLink.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved`.
- Launch a Debug build with `--demo` to inspect realistic sample conversations without connecting to a real computer.
- Native source CI runs the Swift tests, the macOS Sparkle contract test, and an unsigned iOS Simulator build. Simulator runs that exercise Keychain persistence use local ad-hoc signing (`CODE_SIGN_IDENTITY=- DEVELOPMENT_TEAM=''`).
- Keep prior native UI evidence distinct from internet transport qualification; see [the delivery plan](delivery-plan.md) for qualification boundaries.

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

## Relay Service & Standalone Host Local Checks

```sh
# Relay service (service/)
npm ci --prefix service --ignore-scripts
npm run check --prefix service
npm test --prefix service
npm run build --prefix service

# Standalone multi-harness Host (host/)
npm ci --prefix host --ignore-scripts
npm run check --prefix host
npm test --prefix host
node host/dist/cli.js status --json

# macOS native menu bar assistant (OPLLinkMenuBar -> dist/OPL Link.app)
swift build --product OPLLinkMenuBar
./scripts/build-macos-app.sh
```

See [the Relay service guide](../service/README.md) for container packaging, environment variables, API endpoints, and public qualification. Use `./scripts/build-macos-app.sh --bundle-node` to produce a standalone signed macOS `OPL Link.app` bundle, or use `node host/dist/cli.js start` / `node host/dist/cli.js service install` on headless servers.

## macOS Release and Updater

`Resources/OPLLinkMenuBar/Info.plist` defines the menu bar version, build number, and Sparkle feed. Sparkle 2 checks for updates every six hours by default and leaves installation to the user. The app records scheduled update availability for the menu bar panel. XCTest and bare Swift executables keep Sparkle disabled.

```sh
swift test
./Tests/sparkle-updater-contract.test.sh
OPL_LINK_ARCHS="arm64 x86_64" ./scripts/build-macos-app.sh --bundle-node auto
```

The universal build places `OPL Link.app` in `dist/` by default and embeds Sparkle, Node, and the lockfile-pinned WebRTC addons for Apple Silicon and Intel. Pass `--sign-identity "Developer ID Application: FENG GAO (SVVC4TA784)"` for hardened-runtime signing. When a running Host reports a different bundle version or build, the menu bar restarts it on launch using the same data directory and saved configuration.

The bundled Node runtime for releases requires macOS 13.5 or later.

The macOS release workflow runs for the tag matching `v` plus the bundle version. The shared OPL workflow signs and notarizes the universal app and DMG, then creates a signed Sparkle appcast. The release publishes `OPL-Link.dmg`, its SHA-256 checksum, and `appcast.xml`. Readback verifies the public assets, the Ed25519 signature, and the latest-release feed.
