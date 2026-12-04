#!/bin/bash
set -euo pipefail

usage() {
  echo "Usage: $0 [--output DIR] [--bundle-node [auto|PATH]] [--sign-identity ID]"
  echo 'Set OPL_LINK_ARCHS="arm64 x86_64" to build a universal app with a bundled Node runtime.'
}

fail() {
  echo "$*" >&2
  exit 1
}

ROOT="$(cd "$(dirname "$0")/.." && pwd -P)"
OUTPUT="$ROOT/dist"
BUNDLE_NODE=""
SIGN_IDENTITY="-"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --output)
      [[ $# -ge 2 && -n "$2" && "$2" != --* ]] || fail "--output requires a directory"
      OUTPUT="$2"
      shift 2
      ;;
    --bundle-node)
      BUNDLE_NODE=auto
      shift
      if [[ $# -gt 0 && "$1" != --* ]]; then
        BUNDLE_NODE="$1"
        shift
        [[ -n "$BUNDLE_NODE" ]] || fail "--bundle-node requires a Node executable or auto"
      fi
      ;;
    --sign-identity)
      [[ $# -ge 2 && -n "$2" && "$2" != --* ]] || fail "--sign-identity requires an identity"
      SIGN_IDENTITY="$2"
      shift 2
      ;;
    --help|-h) usage; exit 0 ;;
    *) usage >&2; fail "Unknown option: $1" ;;
  esac
done

[[ "$(uname -s)" == Darwin ]] || fail "A macOS build machine is required"
mkdir -p "$OUTPUT"
OUTPUT="$(cd "$OUTPUT" && pwd -P)"
APP_DIR="$OUTPUT/OPL Link.app"
[[ ! -L "$APP_DIR" && ( ! -e "$APP_DIR" || -d "$APP_DIR" ) ]] || fail "Invalid app output path: $APP_DIR"
if [[ -n "$BUNDLE_NODE" && "$BUNDLE_NODE" != auto ]]; then
  BUNDLE_NODE="$(cd "$(dirname "$BUNDLE_NODE")" && pwd -P)/$(basename "$BUNDLE_NODE")"
fi

# Keep the default native build unchanged and use SwiftPM's universal build for releases.
SWIFT_BUILD_ARGS=(-c release --product OPLLinkMenuBar)
UNIVERSAL=false
if [[ -n "${OPL_LINK_ARCHS:-}" ]]; then
  read -r -a ARCHS <<< "$OPL_LINK_ARCHS"
  case "${ARCHS[*]}" in
    "arm64 x86_64"|"x86_64 arm64") UNIVERSAL=true ;;
    arm64|x86_64) ;;
    *) fail 'OPL_LINK_ARCHS must list arm64, x86_64, or both' ;;
  esac
  for arch in "${ARCHS[@]}"; do
    SWIFT_BUILD_ARGS+=(--arch "$arch")
  done
  BUNDLE_NODE="${BUNDLE_NODE:-auto}"
fi

STAGING="$(mktemp -d "$OUTPUT/.opl-link.XXXXXX")"
trap 'rm -rf "$STAGING"' EXIT
cd "$ROOT"

BUILD_NODE="$(command -v node)" || fail "Node.js 24 or newer is required on PATH"
NODE_VERSION="$("$BUILD_NODE" -p 'process.version')"
node_major="${NODE_VERSION#v}"
[[ "${node_major%%.*}" -ge 24 ]] || fail "Node.js 24 or newer is required on PATH"

if [[ ! -x host/node_modules/.bin/tsc ]]; then
  npm ci --prefix host
fi
npm run build --prefix host
swift build "${SWIFT_BUILD_ARGS[@]}"
SWIFT_BIN="$(swift build "${SWIFT_BUILD_ARGS[@]}" --show-bin-path)/OPLLinkMenuBar"

SPARKLE_SOURCE="$(find "$ROOT/.build/artifacts" -type d \
  -path '*/Sparkle.xcframework/macos-arm64_x86_64/Sparkle.framework' -print -quit)"
[[ -d "$SPARKLE_SOURCE" ]] || fail "Sparkle.framework not found in SwiftPM artifacts"

APP="$STAGING/OPL Link.app"
CONTENTS="$APP/Contents"
RESOURCES="$CONTENTS/Resources"
HOST="$RESOURCES/host"
SPARKLE="$CONTENTS/Frameworks/Sparkle.framework"
PLIST="$CONTENTS/Info.plist"
MACOS_RESOURCES="$ROOT/Resources/OPLLinkMenuBar"
MAIN_BINARY="$CONTENTS/MacOS/OPLLinkMenuBar"
mkdir -p "$CONTENTS/MacOS" "$CONTENTS/Frameworks" "$HOST"
install -m 0755 "$SWIFT_BIN" "$MAIN_BINARY"
ditto "$SPARKLE_SOURCE" "$SPARKLE"
cp "$MACOS_RESOURCES/Info.plist" "$PLIST"
plutil -lint "$PLIST"
FEED_URL="$(plutil -extract SUFeedURL raw "$PLIST")"
PUBLIC_ED_KEY="$(plutil -extract SUPublicEDKey raw "$PLIST")"
[[ -n "$FEED_URL" && -n "$PUBLIC_ED_KEY" ]] || fail "Sparkle SUFeedURL and SUPublicEDKey must be configured in Info.plist"

cp -R host/dist host/vendor host/package.json host/package-lock.json "$HOST/"
"$BUILD_NODE" -e 'process.stdout.write(JSON.stringify({appVersion: process.argv[1], appBuild: process.argv[2]}) + "\n")' \
  "$(plutil -extract CFBundleShortVersionString raw "$PLIST")" \
  "$(plutil -extract CFBundleVersion raw "$PLIST")" >"$HOST/build-info.json"

VERIFY_ARCHS=()
if [[ -n "${OPL_LINK_ARCHS:-}" ]]; then
  VERIFY_ARCHS=("${ARCHS[@]}")
fi
npm ci --omit=dev --prefix "$HOST"
rm -f "$HOST/node_modules/.package-lock.json"

# npm installs optional native packages for its own CPU. For another CPU, unpack
# exactly the tarball and integrity pinned in the Host lockfile.
bundle_wrtc() {
  local node_arch="$1" mach_arch="$2"
  local name="@roamhq/wrtc-darwin-$node_arch"
  local target="$HOST/node_modules/$name"
  local metadata version url integrity archive actual

  metadata="$("$BUILD_NODE" -e '
    const lock = require(process.argv[1]);
    const {version, resolved, integrity} = lock.packages["node_modules/" + process.argv[2]];
    console.log(version, resolved, integrity);
  ' "$HOST/package-lock.json" "$name")"
  read -r version url integrity <<< "$metadata"
  if [[ ! -f "$target/wrtc.node" ]]; then
    archive="$STAGING/wrtc-darwin-$node_arch.tgz"
    curl -fsS --proto '=https' "$url" -o "$archive" || fail "Could not download locked $name@$version"
    actual="sha512-$(openssl dgst -sha512 -binary "$archive" | openssl base64 -A)"
    [[ "$integrity" == "$actual" ]] || fail "Integrity check failed for $name@$version"
    mkdir -p "$target"
    tar -xzf "$archive" --strip-components 1 -C "$target"
  fi
  [[ -f "$target/wrtc.node" ]] || fail "$name@$version is missing its native addon"
  [[ "$("$BUILD_NODE" -p 'require(process.argv[1]).version' "$target/package.json")" == "$version" ]] ||
    fail "Unexpected bundled version for $name"
  lipo "$target/wrtc.node" -verify_arch "$mach_arch"
}

for arch in ${VERIFY_ARCHS[@]+"${VERIFY_ARCHS[@]}"}; do
  lipo "$MAIN_BINARY" -verify_arch "$arch"
  lipo "$SPARKLE/Versions/B/Sparkle" -verify_arch "$arch"
  node_arch="$arch"
  [[ "$arch" != x86_64 ]] || node_arch=x64
  bundle_wrtc "$node_arch" "$arch"
done

ICON_SOURCE="$MACOS_RESOURCES/AppIcon.png"
[[ -f "$ICON_SOURCE" ]] || ICON_SOURCE="$ROOT/assets/branding/opl-link-logo.png"
ICON_SET="$STAGING/AppIcon.iconset"
mkdir "$ICON_SET"
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" "$ICON_SOURCE" --out "$ICON_SET/icon_${size}x${size}.png" >/dev/null
  sips -z "$((size * 2))" "$((size * 2))" "$ICON_SOURCE" --out "$ICON_SET/icon_${size}x${size}@2x.png" >/dev/null
done
if ! iconutil -c icns "$ICON_SET" -o "$RESOURCES/AppIcon.icns" 2>/dev/null; then
  python3 - "$ICON_SET" "$RESOURCES/AppIcon.icns" <<'PY'
import os, struct, sys
d, out = sys.argv[1], sys.argv[2]
entries = [(b"icp4","icon_16x16.png"),(b"ic11","icon_16x16@2x.png"),(b"icp5","icon_32x32.png"),(b"ic12","icon_32x32@2x.png"),(b"ic07","icon_128x128.png"),(b"ic13","icon_128x128@2x.png"),(b"ic08","icon_256x256.png"),(b"ic14","icon_256x256@2x.png"),(b"ic09","icon_512x512.png"),(b"ic10","icon_512x512@2x.png")]
body = b"".join(t + struct.pack(">I", 8 + len(b)) + b for t, f in entries for b in [open(os.path.join(d, f), "rb").read()])
open(out, "wb").write(b"icns" + struct.pack(">I", 8 + len(body)) + body)
PY
fi

is_standalone_node() {
  local dependencies
  dependencies="$(otool -L "$1")" || return 1
  awk '/^[[:space:]]/ && $1 !~ /^\/(usr\/lib|System\/Library)\// { external = 1 } END { exit external }' <<<"$dependencies"
}

download_node() {
  local arch="$1" archive="node-$NODE_VERSION-darwin-$1.tar.gz"
  curl -fsS --proto '=https' "$NODE_URL/$archive" -o "$STAGING/$archive"
  (
    cd "$STAGING"
    awk -v archive="$archive" '$2 == archive { print }' SHASUMS256.txt | shasum -a 256 -c -
    tar -xzf "$archive" "node-$NODE_VERSION-darwin-$arch/bin/node"
  )
}

if [[ "$BUNDLE_NODE" == auto ]]; then
  BUNDLE_NODE="$BUILD_NODE"
  if "$UNIVERSAL" || [[ -n "${OPL_LINK_ARCHS:-}" ]] || ! is_standalone_node "$BUNDLE_NODE"; then
    NODE_URL="https://nodejs.org/dist/$NODE_VERSION"
    curl -fsS --proto '=https' "$NODE_URL/SHASUMS256.txt" -o "$STAGING/SHASUMS256.txt"
    if "$UNIVERSAL"; then
      download_node arm64
      download_node x64
      BUNDLE_NODE="$STAGING/node"
      lipo -create "$STAGING/node-$NODE_VERSION-darwin-x64/bin/node" \
        "$STAGING/node-$NODE_VERSION-darwin-arm64/bin/node" -output "$BUNDLE_NODE"
    else
      NODE_ARCH="${OPL_LINK_ARCHS:-$("$BUILD_NODE" -p 'process.arch')}"
      [[ "$NODE_ARCH" != x86_64 ]] || NODE_ARCH=x64
      [[ "$NODE_ARCH" == arm64 || "$NODE_ARCH" == x64 ]] || fail "Unsupported Node architecture: $NODE_ARCH"
      download_node "$NODE_ARCH"
      BUNDLE_NODE="$STAGING/node-$NODE_VERSION-darwin-$NODE_ARCH/bin/node"
    fi
  fi
fi
RUNTIME="$RESOURCES/runtime/node"
if [[ -n "$BUNDLE_NODE" ]]; then
  [[ -x "$BUNDLE_NODE" ]] || fail "Node executable is unavailable: $BUNDLE_NODE"
  is_standalone_node "$BUNDLE_NODE" || fail "Use a standalone Node binary from nodejs.org or --bundle-node auto"
  for arch in ${VERIFY_ARCHS[@]+"${VERIFY_ARCHS[@]}"}; do
    lipo "$BUNDLE_NODE" -verify_arch "$arch"
  done
  mkdir "$RESOURCES/runtime"
  install -m 0755 "$BUNDLE_NODE" "$RUNTIME"
fi

SIGN_ARGS=(--force --sign "$SIGN_IDENTITY")
NODE_SIGN_ARGS=()
if [[ "$SIGN_IDENTITY" != "-" ]]; then
  SIGN_ARGS+=(--options runtime --timestamp)
  NODE_SIGN_ARGS+=(--entitlements "$MACOS_RESOURCES/Node.entitlements")
fi

find "$APP" -type f \( -name '*.node' -o -name '*.dylib' \) -print0 > "$STAGING/native-code"
while IFS= read -r -d '' binary; do
  codesign "${SIGN_ARGS[@]}" "$binary"
done < "$STAGING/native-code"

if [[ -n "$BUNDLE_NODE" ]]; then
  codesign "${SIGN_ARGS[@]}" ${NODE_SIGN_ARGS[@]+"${NODE_SIGN_ARGS[@]}"} "$RUNTIME"
  "$RUNTIME" -e 'if (Number(process.versions.node.split(".")[0]) < 24 || process.platform !== "darwin") process.exit(1)' ||
    fail "Choose a working standalone macOS Node.js 24 or newer executable"
  "$RUNTIME" "$HOST/dist/cli.js" --help >/dev/null
  # Load the packaged addon with the signed Node process to verify library validation.
  if [[ -d "$HOST/node_modules/@roamhq/wrtc-darwin-$("$RUNTIME" -p 'process.arch')" ]]; then
    "$RUNTIME" -e 'require(process.argv[1])' "$HOST/node_modules/@roamhq/wrtc"
  fi
fi

SPARKLE_VERSION="$SPARKLE/Versions/B"
codesign "${SIGN_ARGS[@]}" "$SPARKLE_VERSION/XPCServices/Installer.xpc"
codesign "${SIGN_ARGS[@]}" --preserve-metadata=entitlements "$SPARKLE_VERSION/XPCServices/Downloader.xpc"
codesign "${SIGN_ARGS[@]}" "$SPARKLE_VERSION/Autoupdate"
codesign "${SIGN_ARGS[@]}" "$SPARKLE_VERSION/Updater.app"
codesign "${SIGN_ARGS[@]}" "$SPARKLE"
codesign "${SIGN_ARGS[@]}" "$MAIN_BINARY"
codesign "${SIGN_ARGS[@]}" "$APP"
codesign --verify --deep --strict "$APP"

if [[ "$SIGN_IDENTITY" != "-" ]]; then
  SIGNATURE_DETAILS="$(codesign -dv --verbose=4 "$APP" 2>&1)"
  grep -q '^Authority=Developer ID Application:' <<<"$SIGNATURE_DETAILS"
  grep -q 'flags=.*runtime' <<<"$SIGNATURE_DETAILS"
  grep -q '^Timestamp=' <<<"$SIGNATURE_DETAILS"
  if [[ -n "${OPL_EXPECTED_TEAM_ID:-}" ]]; then
    grep -Fxq "TeamIdentifier=$OPL_EXPECTED_TEAM_ID" <<<"$SIGNATURE_DETAILS"
  fi
fi
if [[ -d "$APP_DIR" ]]; then
  mv "$APP_DIR" "$STAGING/previous.app"
  if ! mv "$APP" "$APP_DIR"; then
    mv "$STAGING/previous.app" "$APP_DIR"
    fail "Could not replace $APP_DIR"
  fi
else
  mv "$APP" "$APP_DIR"
fi
printf '%s\n' "$APP_DIR"
