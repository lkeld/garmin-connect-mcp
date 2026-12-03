#!/usr/bin/env bash
# Build the Linux packages (engine + GTK app):
#   dist/garmin-connect-mcp_<version>_<amd64|arm64>.deb
#   dist/garmin-connect-mcp-<version>-1.<x86_64|aarch64>.rpm
#
#   packaging/linux/build.sh amd64                       # or arm64 (aliases: x64, x86_64, aarch64)
#   SKIP_ENGINE_BUILD=1 packaging/linux/build.sh arm64   # reuse build/bin/linux-arm64/garmin-connect-mcp
#   FORMATS=deb packaging/linux/build.sh amd64           # only one format
#
# The version comes from package.json. Compiling the engine needs Bun (scripts/compile.mjs);
# packaging needs nfpm on PATH, or Docker (runs the pinned goreleaser/nfpm image).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
NFPM_IMAGE="${NFPM_IMAGE:-goreleaser/nfpm:v2.49.0}"
FORMATS="${FORMATS:-deb rpm}"

case "${1:-}" in
  amd64|x64|x86_64) DEB_ARCH=amd64 RPM_ARCH=x86_64 TARGET=linux-x64 ;;
  arm64|aarch64) DEB_ARCH=arm64 RPM_ARCH=aarch64 TARGET=linux-arm64 ;;
  *) echo "usage: packaging/linux/build.sh <amd64|arm64>" >&2; exit 2 ;;
esac

VERSION="$(node -p "require('./package.json').version" 2>/dev/null \
  || python3 -c 'import json; print(json.load(open("package.json"))["version"])')"
[[ -n "$VERSION" ]] || { echo "Could not read the version from package.json" >&2; exit 1; }
# Release date for the AppStream metadata: the CHANGELOG heading "## <version> — <date>", else today.
DATE="$(sed -n "s/^## ${VERSION//./\\.} — \([0-9-]*\).*/\1/p" CHANGELOG.md | head -1)"
DATE="${DATE:-$(date -u +%Y-%m-%d)}"
echo "==> Garmin Connect MCP $VERSION for $DEB_ARCH ($FORMATS)"

ENGINE="build/bin/$TARGET/garmin-connect-mcp"
if [[ -z "${SKIP_ENGINE_BUILD:-}" || ! -x "$ENGINE" ]]; then
  echo "==> Compiling the engine ($TARGET)"
  node scripts/compile.mjs --targets "$TARGET"
fi

STAGE="build/linux/$DEB_ARCH"
echo "==> Staging $STAGE"
rm -rf "$STAGE"
mkdir -p "$STAGE/engine" "$STAGE/app" "$STAGE/icons" "$STAGE/scripts" dist
cp "$ENGINE" "$STAGE/engine/garmin-connect-mcp"
# The Python package without caches; _build.py stamps the version.
COPYFILE_DISABLE=1 tar -C apps/linux --exclude=__pycache__ --exclude='*.pyc' -cf - garmin_connect_mcp_app \
  | tar -C "$STAGE/app" -xf -
printf "VERSION = '%s'\n" "$VERSION" > "$STAGE/app/garmin_connect_mcp_app/_build.py"
printf '{"kind":"deb"}\n' > "$STAGE/install-deb.json"
printf '{"kind":"rpm"}\n' > "$STAGE/install-rpm.json"
cp packaging/linux/garmin-connect-mcp-app packaging/linux/io.github.lkeld.GarminConnectMCP.desktop \
  packaging/linux/io.github.lkeld.GarminConnectMCP.keepalive.service \
  packaging/linux/io.github.lkeld.GarminConnectMCP.keepalive.timer LICENSE "$STAGE/"
sed -e "s/@VERSION@/$VERSION/g" -e "s/@DATE@/$DATE/g" packaging/linux/io.github.lkeld.GarminConnectMCP.metainfo.xml \
  > "$STAGE/io.github.lkeld.GarminConnectMCP.metainfo.xml"
for size in 48 128 256 512; do cp "assets/icons/icon-$size.png" "$STAGE/icons/$size.png"; done
cp assets/icons/icon.svg "$STAGE/icons/scalable.svg"
cp packaging/linux/scripts/*.sh "$STAGE/scripts/"
chmod -R u=rwX,go=rX "$STAGE"
chmod 0755 "$STAGE/engine/garmin-connect-mcp" "$STAGE/garmin-connect-mcp-app" "$STAGE"/scripts/*.sh

target_for() {
  case "$1" in
    deb) echo "dist/garmin-connect-mcp_${VERSION}_${DEB_ARCH}.deb" ;;
    rpm) echo "dist/garmin-connect-mcp-${VERSION}-1.${RPM_ARCH}.rpm" ;;
  esac
}

run_nfpm() {   # run_nfpm <format> <target relative to ROOT>
  if command -v nfpm >/dev/null 2>&1; then
    (cd "$STAGE" && VERSION="$VERSION" NFPM_ARCH="$DEB_ARCH" nfpm package -f "$ROOT/packaging/linux/nfpm.yaml" -p "$1" -t "$ROOT/$2")
  elif command -v docker >/dev/null 2>&1; then
    docker run --rm --user "$(id -u):$(id -g)" -v "$ROOT:/work" -w "/work/$STAGE" -e VERSION="$VERSION" -e NFPM_ARCH="$DEB_ARCH" \
      "$NFPM_IMAGE" package -f /work/packaging/linux/nfpm.yaml -p "$1" -t "/work/$2"
  else
    echo "nfpm is not installed and Docker is not available: https://nfpm.goreleaser.com/install/" >&2
    exit 1
  fi
}

for format in $FORMATS; do
  target="$(target_for "$format")"
  rm -f "$target"
  echo "==> Packaging $target"
  run_nfpm "$format" "$target"
  [[ -s "$target" ]] || { echo "nfpm did not create $target" >&2; exit 1; }
  ls -l "$target"
done
