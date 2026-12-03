#!/usr/bin/env bash
# Build "Garmin Connect MCP.app" (universal), sign it with the hardened runtime, wrap it in a DMG,
# and optionally notarize + staple both.
#
#   packaging/macos/build.sh                      # Developer ID signing if available, else ad-hoc
#   SIGN_ID="Developer ID Application: …" NOTARY_PROFILE=my-profile packaging/macos/build.sh
#   SKIP_NOTARIZE=1 packaging/macos/build.sh      # local test builds
#
# Notarization uses a notarytool keychain profile (xcrun notarytool store-credentials <name>).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
VERSION="$(node -p "require('./package.json').version")"
BUILD_NUMBER="$(node -e "const [a,b,c]=require('./package.json').version.split('-')[0].split('.').map(Number); console.log(a*10000+b*100+c)")"
APP_NAME="Garmin Connect MCP"
OUT="$ROOT/dist/macos"
APP="$OUT/$APP_NAME.app"
DMG="$ROOT/dist/Garmin-Connect-MCP-$VERSION-mac.dmg"
NOTARY_PROFILE="${NOTARY_PROFILE:-}"

if [[ -z "${SIGN_ID:-}" ]]; then
  SIGN_ID="$(security find-identity -v -p codesigning | sed -n 's/.*"\(Developer ID Application: [^"]*\)".*/\1/p' | head -1)"
  SIGN_ID="${SIGN_ID:--}"
fi
echo "==> Garmin Connect MCP $VERSION ($BUILD_NUMBER), signing identity: $SIGN_ID"

if [[ -z "${SKIP_ENGINE_BUILD:-}" ]]; then
  echo "==> Compiling the engine (arm64 + x86_64)"
  node scripts/compile.mjs --targets darwin-arm64,darwin-x64 >/dev/null
fi
mkdir -p "$OUT"
# `lipo -create` is killed by the OS on some systems for large Bun executables; this writes the same fat format.
node scripts/macos-universal.mjs "$OUT/garmin-connect-mcp" build/bin/darwin-arm64/garmin-connect-mcp build/bin/darwin-x64/garmin-connect-mcp
lipo -info "$OUT/garmin-connect-mcp"

echo "==> Building the app (arm64 + x86_64)"
(cd apps/macos && swift build -c release --arch arm64 --arch x86_64 >/dev/null)
BIN="$(cd apps/macos && swift build -c release --arch arm64 --arch x86_64 --show-bin-path)"

echo "==> Assembling $APP_NAME.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Frameworks" "$APP/Contents/Resources"
cp "$BIN/GarminConnectMCP" "$APP/Contents/MacOS/$APP_NAME"
mv "$OUT/garmin-connect-mcp" "$APP/Contents/MacOS/garmin-connect-mcp"
ditto "$BIN/Sparkle.framework" "$APP/Contents/Frameworks/Sparkle.framework"
cp assets/icons/AppIcon.icns "$APP/Contents/Resources/AppIcon.icns"
# Background agent (registered by the app with SMAppService): keeps the Garmin sign-in fresh and the app up to date.
mkdir -p "$APP/Contents/Library/LaunchAgents"
cp apps/macos/LaunchAgents/*.plist "$APP/Contents/Library/LaunchAgents/"
sed -e "s/__VERSION__/$VERSION/" -e "s/__BUILD__/$BUILD_NUMBER/" apps/macos/Info.plist > "$APP/Contents/Info.plist"
printf 'APPL????' > "$APP/Contents/PkgInfo"
# Strip the build machine's absolute toolchain rpath; the Swift runtime ships with macOS 13+.
install_name_tool -delete_rpath "$(otool -l "$APP/Contents/MacOS/$APP_NAME" | awk '/LC_RPATH/{getline;getline;print $2}' | grep '/Applications/Xcode' | head -1)" "$APP/Contents/MacOS/$APP_NAME" 2>/dev/null || true

echo "==> Signing (hardened runtime, inside-out)"
SIGN=(codesign --force --options runtime --timestamp --sign "$SIGN_ID")
[[ "$SIGN_ID" == "-" ]] && SIGN=(codesign --force --options runtime --sign -)
SPARKLE="$APP/Contents/Frameworks/Sparkle.framework/Versions/B"
"${SIGN[@]}" "$SPARKLE/XPCServices/Installer.xpc"
"${SIGN[@]}" --preserve-metadata=entitlements "$SPARKLE/XPCServices/Downloader.xpc"
"${SIGN[@]}" "$SPARKLE/Autoupdate"
"${SIGN[@]}" "$SPARKLE/Updater.app"
"${SIGN[@]}" "$APP/Contents/Frameworks/Sparkle.framework"
"${SIGN[@]}" --entitlements packaging/macos/engine.entitlements "$APP/Contents/MacOS/garmin-connect-mcp"
"${SIGN[@]}" --entitlements packaging/macos/app.entitlements "$APP"
codesign --verify --deep --strict --verbose=1 "$APP"

notarize() {
  local target="$1"
  echo "==> Notarizing $(basename "$target") (this takes a few minutes)"
  xcrun notarytool submit "$target" --keychain-profile "$NOTARY_PROFILE" --wait --timeout 30m
}

if [[ -n "$NOTARY_PROFILE" && "$SIGN_ID" != "-" && -z "${SKIP_NOTARIZE:-}" ]]; then
  ZIP="$OUT/$APP_NAME.zip"
  ditto -c -k --sequesterRsrc --keepParent "$APP" "$ZIP"
  notarize "$ZIP"
  xcrun stapler staple "$APP"
  rm -f "$ZIP"
fi

echo "==> Creating the disk image"
STAGE="$OUT/dmg"
rm -rf "$STAGE" "$DMG"
mkdir -p "$STAGE"
ditto "$APP" "$STAGE/$APP_NAME.app"
ln -s /Applications "$STAGE/Applications"
hdiutil create -volname "$APP_NAME" -srcfolder "$STAGE" -fs HFS+ -format UDZO -imagekey zlib-level=9 -ov "$DMG" >/dev/null
rm -rf "$STAGE"
if [[ "$SIGN_ID" != "-" ]]; then codesign --force --timestamp --sign "$SIGN_ID" "$DMG"; fi

if [[ -n "$NOTARY_PROFILE" && "$SIGN_ID" != "-" && -z "${SKIP_NOTARIZE:-}" ]]; then
  notarize "$DMG"
  xcrun stapler staple "$DMG"
  echo "==> Gatekeeper assessment"
  spctl --assess --type open --context context:primary-signature --verbose=2 "$DMG"
  spctl --assess --type execute --verbose=2 "$APP"
fi

echo "==> Done: $DMG ($(du -h "$DMG" | cut -f1))"
