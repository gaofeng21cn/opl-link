#!/bin/bash
set -euo pipefail

usage() {
  echo "Usage: $0 [--output DIR] [--bundle-node [auto|PATH]] [--sign-identity ID]"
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
swift build -c release --product OPLLinkMenuBar
SWIFT_BIN="$(swift build -c release --show-bin-path)/OPLLinkMenuBar"

CONTENTS="$STAGING/OPL Link.app/Contents"
APP="$STAGING/OPL Link.app"
RESOURCES="$CONTENTS/Resources"
mkdir -p "$CONTENTS/MacOS" "$RESOURCES/host"
install -m 0755 "$SWIFT_BIN" "$CONTENTS/MacOS/OPLLinkMenuBar"
cp -R host/dist host/vendor host/package.json host/package-lock.json "$RESOURCES/host/"
npm ci --omit=dev --prefix "$RESOURCES/host"
rm -f "$RESOURCES/host/node_modules/.package-lock.json"

ICON_SOURCE="$ROOT/Resources/Assets.xcassets/AppIcon.appiconset/AppIcon.png"
ICON_SET="$STAGING/AppIcon.iconset"
mkdir "$ICON_SET"
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" "$ICON_SOURCE" --out "$ICON_SET/icon_${size}x${size}.png" >/dev/null
  sips -z "$((size * 2))" "$((size * 2))" "$ICON_SOURCE" --out "$ICON_SET/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$ICON_SET" -o "$RESOURCES/AppIcon.icns"

is_standalone_node() {
  local dependencies
  dependencies="$(otool -L "$1")" || return 1
  awk '/^[[:space:]]/ && $1 !~ /^\/(usr\/lib|System\/Library)\// { external = 1 } END { exit external }' <<<"$dependencies"
}

if [[ "$BUNDLE_NODE" == auto ]]; then
  BUNDLE_NODE="$BUILD_NODE"
  if ! is_standalone_node "$BUNDLE_NODE"; then
    # Homebrew Node commonly links to libraries outside the app bundle.
    NODE_ARCH="$("$BUILD_NODE" -p 'process.arch')"
    [[ "$NODE_ARCH" == arm64 || "$NODE_ARCH" == x64 ]] || fail "Unsupported Node architecture: $NODE_ARCH"
    NODE_DIST="node-$NODE_VERSION-darwin-$NODE_ARCH"
    NODE_URL="https://nodejs.org/dist/$NODE_VERSION"
    (
      cd "$STAGING"
      curl -fsS --proto '=https' "$NODE_URL/$NODE_DIST.tar.gz" -o "$NODE_DIST.tar.gz"
      curl -fsS --proto '=https' "$NODE_URL/SHASUMS256.txt" -o SHASUMS256.txt
      awk -v archive="$NODE_DIST.tar.gz" '$2 == archive { print }' SHASUMS256.txt | shasum -a 256 -c -
      tar -xzf "$NODE_DIST.tar.gz" "$NODE_DIST/bin/node"
    )
    BUNDLE_NODE="$STAGING/$NODE_DIST/bin/node"
  fi
fi
if [[ -n "$BUNDLE_NODE" ]]; then
  [[ -x "$BUNDLE_NODE" ]] || fail "Node executable is unavailable: $BUNDLE_NODE"
  "$BUNDLE_NODE" -e 'if (Number(process.versions.node.split(".")[0]) < 24 || process.platform !== "darwin") process.exit(1)' ||
    fail "Choose a macOS Node.js 24 or newer executable"
  is_standalone_node "$BUNDLE_NODE" || fail "Use a standalone Node binary from nodejs.org or --bundle-node auto"
  mkdir "$RESOURCES/runtime"
  install -m 0755 "$BUNDLE_NODE" "$RESOURCES/runtime/node"
  codesign --force --sign "$SIGN_IDENTITY" "$RESOURCES/runtime/node"
  "$RESOURCES/runtime/node" "$RESOURCES/host/dist/cli.js" --help >/dev/null
fi

cat > "$CONTENTS/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key><string>OPLLinkMenuBar</string>
  <key>CFBundleIdentifier</key><string>com.onepersonlab.link.menubar</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>OPL Link</string>
  <key>CFBundleDisplayName</key><string>OPL Link</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSUIElement</key><true/>
  <key>CFBundleURLTypes</key>
  <array>
    <dict>
      <key>CFBundleURLName</key><string>com.onepersonlab.link.menubar</string>
      <key>CFBundleTypeRole</key><string>Viewer</string>
      <key>CFBundleURLSchemes</key><array><string>opllink-menubar</string></array>
    </dict>
  </array>
</dict>
</plist>
PLIST

plutil -lint "$CONTENTS/Info.plist"
codesign --force --sign "$SIGN_IDENTITY" --deep "$APP"
codesign --verify --deep --strict "$APP"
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
