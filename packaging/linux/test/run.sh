#!/usr/bin/env bash
# Install and test the Linux packages in clean distro containers (Docker): engine, app, desktop
# metadata, unit tests, screenshots and an unattended end-to-end sign-in against the fake Garmin.
#
#   packaging/linux/test/run.sh                    # host architecture; ubuntu:24.04, debian:13, fedora:41
#   packaging/linux/test/run.sh --arch amd64       # emulated on arm64 hosts (slow)
#   packaging/linux/test/run.sh --build            # (re)build the packages first
#   DISTROS="debian:13" packaging/linux/test/run.sh
#
# Results and logs: build/test/linux/<arch>/<distro>/; app screenshots: build/screenshots/linux/<distro>/.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$ROOT"
DISTROS="${DISTROS:-ubuntu:24.04 debian:13 fedora:41}"
BUILD=""
case "$(docker info --format '{{.Architecture}}' 2>/dev/null)" in
  aarch64|arm64) ARCH=arm64 ;;
  *) ARCH=amd64 ;;
esac
while [[ $# -gt 0 ]]; do
  case "$1" in
    --arch) ARCH="$2"; shift 2 ;;
    --build) BUILD=1; shift ;;
    *) echo "usage: packaging/linux/test/run.sh [--arch amd64|arm64] [--build]" >&2; exit 2 ;;
  esac
done
case "$ARCH" in
  amd64|x64|x86_64) ARCH=amd64 RPM_ARCH=x86_64 ;;
  arm64|aarch64) ARCH=arm64 RPM_ARCH=aarch64 ;;
esac

VERSION="$(node -p "require('./package.json').version" 2>/dev/null \
  || python3 -c 'import json; print(json.load(open("package.json"))["version"])')"
DEB="dist/garmin-connect-mcp_${VERSION}_${ARCH}.deb"
RPM="dist/garmin-connect-mcp-${VERSION}-1.${RPM_ARCH}.rpm"
if [[ -n "$BUILD" || ! -s "$DEB" || ! -s "$RPM" ]]; then
  packaging/linux/build.sh "$ARCH"
fi

pids=()
names=()
for image in $DISTROS; do
  tag="${image//[:\/]/-}"
  case "$image" in
    fedora*|*rhel*|*centos*|*opensuse*) package="$RPM" ;;
    *) package="$DEB" ;;
  esac
  out="build/test/linux/$ARCH/$tag"
  shots="build/screenshots/linux/$tag"
  rm -rf "$out" "$shots"
  mkdir -p "$out" "$shots"
  echo "==> $image: testing $(basename "$package") (log: $out/log.txt)"
  docker run --rm --platform "linux/$ARCH" --shm-size=512m \
    -v "$ROOT:/src:ro" -v "$ROOT/$out:/out" -v "$ROOT/$shots:/shots" \
    "$image" bash /src/packaging/linux/test/in-container.sh "/src/$package" "$VERSION" >"$out/log.txt" 2>&1 &
  pids+=($!)
  names+=("$image")
done

status=0
for index in "${!pids[@]}"; do
  if wait "${pids[$index]}"; then result=passed; else result=FAILED; status=1; fi
  tag="${names[$index]//[:\/]/-}"
  echo
  echo "=== ${names[$index]}: $result"
  if [[ -s "build/test/linux/$ARCH/$tag/results.txt" ]]; then
    cat "build/test/linux/$ARCH/$tag/results.txt"
  else
    tail -n 20 "build/test/linux/$ARCH/$tag/log.txt"
  fi
done
exit $status
