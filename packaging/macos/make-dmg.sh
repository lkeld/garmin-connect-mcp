#!/usr/bin/env bash
# Wrap an app in the branded installer disk image: background artwork, icon layout, Applications shortcut
# and volume icon (artwork and settings in packaging/macos/dmg). The volume is named after the app.
#
#   packaging/macos/make-dmg.sh "dist/macos/Garmin Connect MCP.app" dist/Garmin-Connect-MCP-1.0.1-mac.dmg
#
# Uses dmgbuild, which writes the Finder layout (.DS_Store) directly: no Finder scripting, no automation
# prompts. It is installed once into a private virtualenv (build/.venv-dmg).
set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "usage: $0 <path/to/App.app> <output.dmg>" >&2
  exit 64
fi

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
ART="$ROOT/packaging/macos/dmg"
VENV="$ROOT/build/.venv-dmg"
PACKAGES=(dmgbuild==1.6.5 ds_store==1.3.1 mac_alias==2.2.2)

[[ -d "$1" ]] || { echo "error: app not found: $1" >&2; exit 66; }
APP="$(cd "$1" && pwd)"
mkdir -p "$(dirname "$2")"
OUT="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"

if ! "$VENV/bin/python" -c 'import importlib.metadata as m, sys; sys.exit(m.version("dmgbuild") != "1.6.5")' 2>/dev/null; then
  echo "==> Installing dmgbuild into build/.venv-dmg"
  python3 -m venv --clear "$VENV"
  "$VENV/bin/python" -m pip install --quiet --disable-pip-version-check "${PACKAGES[@]}"
fi

rm -f "$OUT"
LOG="$(mktemp)"
trap 'rm -f "$LOG"' EXIT
# hdiutil prints deprecation notices on macOS 26+; show the full log only if the build fails.
if ! "$VENV/bin/dmgbuild" -s "$ART/settings.py" \
  -D app="$APP" -D icon="$ROOT/assets/icons/AppIcon.icns" -D background="$ART/background.png" \
  "$(basename "$APP" .app)" "$OUT" >"$LOG" 2>&1; then
  cat "$LOG" >&2
  exit 1
fi
grep -v 'is deprecated' "$LOG" >&2 || true
