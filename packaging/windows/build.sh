#!/usr/bin/env bash
# Build the per-user Windows installer:
#   dist/Garmin-Connect-MCP-<version>-windows-<x64|arm64>-setup.exe
#
#   packaging/windows/build.sh x64|arm64
#
# Works on macOS, Linux and Windows (Git Bash). Needs Node.js, Bun (engine), the .NET 10 SDK and NSIS
# (`brew install makensis`, `apt-get install nsis`, or NSIS on Windows).
#   SKIP_ENGINE_BUILD=1            reuse build/bin/windows-<arch>/garmin-connect-mcp.exe
#   WEBVIEW2_BOOTSTRAPPER=<file>   use this MicrosoftEdgeWebview2Setup.exe instead of the cached download
#   MAKENSIS=<path>                makensis to use (otherwise a working local one, else NSIS in Docker)
set -euo pipefail

ARCH="${1:-x64}"
case "$ARCH" in
  x64|arm64) ;;
  *) echo "usage: $0 x64|arm64" >&2; exit 64 ;;
esac

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
VERSION="$(node -p "require('./package.json').version")"
VERSION4="$(node -p "const [a,b,c]=require('./package.json').version.split('-')[0].split('.').map(Number); [a,b,c,0].join('.')")"
STAGE="$ROOT/build/windows/$ARCH"
APP_DIR="$STAGE/app"
CACHE="$ROOT/build/windows/cache"
ENGINE="$ROOT/build/bin/windows-$ARCH/garmin-connect-mcp.exe"
OUTFILE="$ROOT/dist/Garmin-Connect-MCP-$VERSION-windows-$ARCH-setup.exe"
BOOTSTRAPPER_URL="https://go.microsoft.com/fwlink/p/?LinkId=2124703"

echo "==> Garmin Connect MCP $VERSION for Windows $ARCH"

# Paths handed to Windows programs (makensis.exe) must be Windows paths when running in Git Bash.
native_path() {
  if command -v cygpath >/dev/null 2>&1; then cygpath -w "$1"; else printf '%s' "$1"; fi
}

if [[ -z "${SKIP_ENGINE_BUILD:-}" ]]; then
  echo "==> Compiling the engine (windows-$ARCH)"
  node scripts/compile.mjs --targets "windows-$ARCH"
fi
[[ -f "$ENGINE" ]] || { echo "Engine not found: $ENGINE (run node scripts/compile.mjs --targets windows-$ARCH)" >&2; exit 1; }

echo "==> Publishing the app (self-contained, single file, win-$ARCH)"
rm -rf "$STAGE"
mkdir -p "$APP_DIR" "$CACHE" "$ROOT/dist"
dotnet publish "$ROOT/apps/windows/src/GarminConnectMCP/GarminConnectMCP.csproj" \
  -c Release -r "win-$ARCH" -o "$APP_DIR" -p:Version="$VERSION" --nologo -v quiet
cp "$ENGINE" "$APP_DIR/garmin-connect-mcp.exe"
[[ -f "$APP_DIR/Garmin Connect MCP.exe" ]] || { echo "Publishing did not produce Garmin Connect MCP.exe" >&2; exit 1; }
[[ -f "$APP_DIR/WebView2Loader.dll" ]] || { echo "Publishing did not produce WebView2Loader.dll" >&2; exit 1; }

echo "==> WebView2 bootstrapper"
BOOTSTRAPPER="${WEBVIEW2_BOOTSTRAPPER:-$CACHE/MicrosoftEdgeWebview2Setup.exe}"
if [[ ! -s "$BOOTSTRAPPER" ]]; then
  echo "    downloading from Microsoft"
  curl -fsSL --retry 3 --retry-delay 2 -o "$BOOTSTRAPPER.part" "$BOOTSTRAPPER_URL"
  mv "$BOOTSTRAPPER.part" "$BOOTSTRAPPER"
fi
if [[ "$(head -c 2 "$BOOTSTRAPPER")" != "MZ" || "$(wc -c < "$BOOTSTRAPPER")" -lt 100000 ]]; then
  echo "The WebView2 bootstrapper at $BOOTSTRAPPER is not a Windows program; delete it and try again." >&2
  exit 1
fi
if command -v osslsigncode >/dev/null 2>&1; then
  osslsigncode verify -in "$BOOTSTRAPPER" 2>/dev/null | grep -q "Microsoft Corporation" \
    || { echo "The WebView2 bootstrapper is not signed by Microsoft; refusing to bundle it." >&2; exit 1; }
fi

# makensis: $MAKENSIS, else one on PATH or in Program Files that can actually build (Homebrew's 3.13
# aborts on some macOS versions), else NSIS in a Debian container (packaging/windows/nsis.Dockerfile).
makensis_works() {
  local probe
  probe="$(mktemp -d)"
  printf 'Unicode true\nName "probe"\nOutFile "%s"\nRequestExecutionLevel user\nSection\nSectionEnd\n' "$(native_path "$probe/probe.exe")" > "$probe/probe.nsi"
  "$1" -V1 "$(native_path "$probe/probe.nsi")" >/dev/null 2>&1 && [[ -f "$probe/probe.exe" ]]
  local status=$?
  rm -rf "$probe"
  return $status
}

NSIS=()
if [[ -n "${MAKENSIS:-}" ]]; then
  NSIS=("$MAKENSIS")
else
  for candidate in makensis "/c/Program Files (x86)/NSIS/makensis.exe" "/c/Program Files/NSIS/makensis.exe"; do
    if command -v "$candidate" >/dev/null 2>&1 && { makensis_works "$candidate"; } 2>/dev/null; then NSIS=("$candidate"); break; fi
  done
fi
if [[ ${#NSIS[@]} -eq 0 ]]; then
  if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
    echo "    no working makensis here; using NSIS in Docker"
    docker build -q -t garmin-connect-mcp-nsis -f "$ROOT/packaging/windows/nsis.Dockerfile" "$ROOT/packaging/windows" >/dev/null
    # Same absolute paths inside the container, so every -D path works unchanged.
    NSIS=(docker run --rm -v "$ROOT:$ROOT" -w "$ROOT" garmin-connect-mcp-nsis)
  else
    echo "NSIS (makensis) is required: brew install makensis | apt-get install nsis | choco install nsis (or install Docker)" >&2
    exit 1
  fi
fi

echo "==> Building the installer with NSIS $("${NSIS[@]}" -VERSION)"
rm -f "$OUTFILE"
"${NSIS[@]}" -V2 -WX -INPUTCHARSET UTF8 \
  "-DVERSION=$VERSION" "-DVERSION4=$VERSION4" "-DARCH=$ARCH" \
  "-DAPP_DIR=$(native_path "$APP_DIR")" \
  "-DBOOTSTRAPPER=$(native_path "$BOOTSTRAPPER")" \
  "-DICON=$(native_path "$ROOT/assets/icons/app.ico")" \
  "-DOUTFILE=$(native_path "$OUTFILE")" \
  "$(native_path "$ROOT/packaging/windows/installer.nsi")"

[[ -f "$OUTFILE" ]] || { echo "makensis did not produce $OUTFILE" >&2; exit 1; }
SIZE="$(wc -c < "$OUTFILE" | tr -d ' ')"
SHA="$(node -e "process.stdout.write(require('crypto').createHash('sha256').update(require('fs').readFileSync(process.argv[1])).digest('hex'))" "$OUTFILE")"
echo "==> $OUTFILE"
echo "    $((SIZE / 1048576)) MiB, sha256 $SHA"
