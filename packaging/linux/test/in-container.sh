#!/usr/bin/env bash
# Runs inside a clean distro container (see run.sh): install the package with the distro's package
# manager, then check the engine, the app, the desktop metadata, the screens and unattended
# end-to-end sign-ins against scripts/fake-garmin.mjs.
#   in-container.sh <package file> <version>
# Mounts: /src = repository (read-only), /out = logs and test screenshots, /shots = app screenshots.
set -uo pipefail

PKG="$1"
VERSION="$2"
APP_ID=io.github.lkeld.GarminConnectMCP
ENGINE=/usr/lib/garmin-connect-mcp/garmin-connect-mcp
APP_DIR=/usr/lib/garmin-connect-mcp/app
FAKE_ORIGIN=http://127.0.0.1:4567
RESULTS=/out/results.txt
: >"$RESULTS"
FAILED=0
if command -v apt-get >/dev/null 2>&1; then KIND=deb; else KIND=rpm; fi

pass() { echo "PASS  $1" | tee -a "$RESULTS"; }
fail() { echo "FAIL  $1${2:+ — $2}" | tee -a "$RESULTS"; FAILED=1; }
# check <name> <command…>: run one check in this shell; its output goes to /out/<name>.log.
check() {
  local name="$1"; shift
  if "$@" >"/out/$name.log" 2>&1; then pass "$name"; else fail "$name" "$(tail -n 3 "/out/$name.log" | tr '\n' ' ')"; fi
}
# json <python expression over r>: test the engine's one-line JSON answer on stdin.
json() {
  python3 -c "import json,sys; r=json.loads(sys.stdin.read().strip().splitlines()[-1]); v=$1; print(v); sys.exit(0 if v else 1)"
}
engine() { GARMIN_MCP_HOME=/tmp/gmcp-status GARMIN_MCP_SECRET_STORE=file garmin-connect-mcp app "$@" </dev/null; }
xrun() { timeout 300 xvfb-run -a -s "-screen 0 1600x2000x24" "$@"; }
in_app() { python3 -I -c "import sys; sys.path.insert(0, '$APP_DIR'); $1"; }

# --- 1. Install with dependency resolution (Depends only, no Recommends) ---------------------
install_package() {
  if [[ $KIND == deb ]]; then
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq && apt-get install -y --no-install-recommends "$PKG"
  else
    dnf install -y --setopt=install_weak_deps=False "$PKG"
  fi
}
echo "==> Installing $(basename "$PKG") on $(. /etc/os-release && echo "$PRETTY_NAME") ($(uname -m))"
check install install_package
if ! command -v garmin-connect-mcp >/dev/null 2>&1; then
  echo "The package did not install; stopping." >&2
  exit 1
fi

# --- 2. Engine ---------------------------------------------------------------------------------
engine_version() { [ "$(garmin-connect-mcp --version)" = "$VERSION" ]; }
engine_symlink() { [ "$(readlink -f /usr/bin/garmin-connect-mcp)" = "$ENGINE" ]; }
install_json() { python3 -c "import json; assert json.load(open('/usr/lib/garmin-connect-mcp/install.json')) == {'kind': '$KIND'}"; }
app_status() { engine status | json "r['ok'] and r['result']['version'] == '$VERSION' and r['result']['account']['connected'] is False"; }
install_kind() { GARMIN_MCP_UPDATE_URL=http://127.0.0.1:9/latest.json engine check-update | json "r['result']['installKind'] == '$KIND'"; }
engine_command() { engine manual-config | json "r['result']['config']['mcpServers']['garmin'] == {'command': '$ENGINE', 'args': ['serve']}"; }
check engine-version engine_version
check engine-symlink engine_symlink
check install-json install_json
check app-status app_status
check install-kind install_kind
check engine-command engine_command

# --- 3. The app, with only the package's dependencies installed -----------------------------
app_imports() {
  in_app "
from garmin_connect_mcp_app.application import check_versions
assert check_versions() is None, check_versions()
import garmin_connect_mcp_app.window, garmin_connect_mcp_app.signin, garmin_connect_mcp_app.screenshots
from garmin_connect_mcp_app.config import app_version
assert app_version() == '$VERSION', app_version()
print('imports ok')"
}
app_version() { [ "$(garmin-connect-mcp-app --version)" = "garmin-connect-mcp-app $VERSION" ]; }
app_help() { garmin-connect-mcp-app --help | grep -q -- '--screenshot'; }
app_bytecode() { ls "$APP_DIR"/garmin_connect_mcp_app/__pycache__/*.pyc; }
# The exact command the app runs to install an update, minus pkexec (we are root here):
# reinstalling the same package must succeed.
update_command() {
  in_app "
import shutil, subprocess
from garmin_connect_mcp_app.updates import installer_command
command = installer_command('$PKG', which=lambda name: '/usr/bin/pkexec' if name == 'pkexec' else shutil.which(name))
print(command)
sys.exit(subprocess.run(command[1:]).returncode)"
}
check app-imports app_imports
check app-version app_version
check app-help app_help
check app-bytecode app_bytecode
check update-command update_command

# --- 4. Test tools ---------------------------------------------------------------------------
echo "==> Installing test tools"
install_tools() {
  if [[ $KIND == deb ]]; then
    apt-get install -y --no-install-recommends xvfb xauth desktop-file-utils appstream python3-pytest nodejs \
      fonts-cantarell libgl1-mesa-dri procps systemd
  else
    dnf install -y --setopt=install_weak_deps=False xorg-x11-server-Xvfb xorg-x11-xauth which util-linux \
      desktop-file-utils appstream python3-pytest nodejs abattis-cantarell-fonts mesa-dri-drivers procps-ng systemd
  fi
}
check tools install_tools
check desktop-file-validate desktop-file-validate "/usr/share/applications/$APP_ID.desktop"
check appstream-validate appstreamcli validate --no-net "/usr/share/metainfo/$APP_ID.metainfo.xml"
check unit-tests env GCM_APP_PATH="$APP_DIR" PYTHONDONTWRITEBYTECODE=1 python3 -m pytest -q -p no:cacheprovider /src/apps/linux/tests

# --- 5. Screens (sample data, light + dark, then high contrast) ---------------------------------
export GTK_A11Y=none GSK_RENDERER=cairo LIBGL_ALWAYS_SOFTWARE=1 NO_AT_BRIDGE=1
# Containers can't create the namespaces WebKit's bubblewrap sandbox needs (test runs only).
export WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS=1 WEBKIT_DISABLE_DMABUF_RENDERER=1
icon_theme() {
  xrun python3 -c "
import gi; gi.require_version('Gtk', '4.0'); from gi.repository import Gtk, Gdk
Gtk.init(); assert Gtk.IconTheme.get_for_display(Gdk.Display.get_default()).has_icon('$APP_ID')"
}
screenshots() { xrun garmin-connect-mcp-app --screenshot /shots && [ "$(ls /shots/*.png | wc -l)" -ge 26 ]; }
screenshots_hc() {
  ADW_DEBUG_HIGH_CONTRAST=1 GARMIN_MCP_UI_SCREENSHOT_ONLY=01-welcome,09-connect,13-main \
    xrun garmin-connect-mcp-app --screenshot /shots && [ -s /shots/13-main-hc.png ]
}
check icon-theme icon_theme
check screenshots screenshots
check screenshots-hc screenshots_hc

# --- 6. End to end against the fake Garmin ---------------------------------------------------
node /src/scripts/fake-garmin.mjs --port 4567 >/out/fake-garmin.log 2>&1 &
FAKE_PID=$!
cleanup() {
  kill "$FAKE_PID" 2>/dev/null
  pkill -x claude-desktop 2>/dev/null
  return 0
}
trap cleanup EXIT
for _ in $(seq 1 50); do grep -q listening /out/fake-garmin.log 2>/dev/null && break; sleep 0.2; done

# autotest <mode> <home>: drive the real UI against the real engine (GARMIN_MCP_UI_AUTOTEST).
autotest() {
  rm -rf "$2"
  GARMIN_MCP_HOME="$2" GARMIN_MCP_SECRET_STORE=file GARMIN_MCP_TEST_MODE=1 GARMIN_MCP_TEST_ORIGIN=$FAKE_ORIGIN \
    GARMIN_MCP_UI_AUTOTEST="$1" GARMIN_MCP_UI_AUTOTEST_OUT="/out/autotest-$1" xrun garmin-connect-mcp-app \
    && grep -q '^AUTOTEST PASS' "/out/e2e-$1.log"
}
# The engine itself must now report the account as connected, as "Test Runner".
signed_in() {
  GARMIN_MCP_HOME="$1" GARMIN_MCP_SECRET_STORE=file garmin-connect-mcp app status </dev/null \
    | json "r['result']['account']['connected'] and r['result']['account']['account']['fullName'] == 'Test Runner'"
}
check e2e-signin autotest signin /tmp/gmcp
check e2e-signin-status signed_in /tmp/gmcp
check e2e-signin-cookies test -s /tmp/gmcp/app/webkit-data/cookies.sqlite
check e2e-signin-error autotest signin-error /tmp/gmcp-error
check e2e-password autotest password /tmp/gmcp-password
check e2e-password-status signed_in /tmp/gmcp-password

# Background agent: valid systemd user units whose ExecStart works with the packaged engine (signed in, it
# refreshes the session; a .deb/.rpm never tries a silent install), and the app's agent flags are quiet
# without a user manager (none runs in a container).
UNITS=/usr/lib/systemd/user/$APP_ID.keepalive
units_valid() { systemd-analyze verify "$UNITS.service" "$UNITS.timer"; }
keepalive_runs() {
  local command
  command="$(sed -n 's/^ExecStart=//p' "$UNITS.service")"
  GARMIN_MCP_HOME=/tmp/gmcp GARMIN_MCP_SECRET_STORE=file GARMIN_MCP_TEST_MODE=1 GARMIN_MCP_TEST_ORIGIN=$FAKE_ORIGIN \
    $command </dev/null | tail -n 1 | json "r['update'] == 'unsupported' and r['session'] in ('fresh', 'refreshed')"
}
agent_flags() {
  GARMIN_MCP_HOME=/tmp/gmcp-agent garmin-connect-mcp-app --register-background-agent \
    && GARMIN_MCP_HOME=/tmp/gmcp-agent garmin-connect-mcp-app --unregister-background-agent \
    && [ ! -e /tmp/gmcp-agent/app/background-agent-off ]
}
check agent-units-valid units_valid
check agent-keepalive keepalive_runs
check agent-flags agent_flags

# Full run: Claude Desktop is running (a stand-in started like the real app: a launcher that runs an
# ELF named claude-desktop, which quits on SIGTERM), so the app must ask, quit it, connect and reopen
# it; Cursor is detected by ~/.cursor. Then Done and Test Connection in the main window.
mkdir -p /usr/lib/claude-desktop
cp "$(command -v sleep)" /usr/lib/claude-desktop/claude-desktop
printf '#!/bin/sh\nexec /usr/lib/claude-desktop/claude-desktop 100000\n' >/usr/bin/claude-desktop
chmod 0755 /usr/bin/claude-desktop
mkdir -p "$HOME/.cursor"
/usr/bin/claude-desktop >/dev/null 2>&1 </dev/null &
sleep 0.5
FIRST_CLAUDE="$(pgrep -x claude-desktop | head -1)"
claude_config() {
  python3 -c "
import json, os
config = json.load(open(os.path.expanduser('~/.config/Claude/claude_desktop_config.json')))
assert config['mcpServers']['garmin']['command'] == '$ENGINE', config"
}
cursor_config() {
  python3 -c "
import json, os
assert json.load(open(os.path.expanduser('~/.cursor/mcp.json')))['mcpServers']['garmin']['command'] == '$ENGINE'"
}
claude_reopened() { [ -n "$FIRST_CLAUDE" ] && pgrep -x claude-desktop | grep -vx "$FIRST_CLAUDE" | grep -q .; }
check e2e-full autotest full /tmp/gmcp-full
check e2e-full-status signed_in /tmp/gmcp-full
check e2e-full-claude-config claude_config
check e2e-full-cursor-config cursor_config
check e2e-full-claude-reopened claude_reopened
grep -h 'AUTOTEST' /out/e2e-*.log | sed 's/^/      /' | tee -a "$RESULTS"

# --- 7. Removal leaves nothing behind ---------------------------------------------------------
cleanup
remove_package() { if [[ $KIND == deb ]]; then apt-get remove -y garmin-connect-mcp; else dnf remove -y garmin-connect-mcp; fi; }
removed_cleanly() { [ ! -e /usr/lib/garmin-connect-mcp ] && [ ! -e /usr/bin/garmin-connect-mcp ] && [ ! -e /usr/bin/garmin-connect-mcp-app ]; }
check remove remove_package
check removed-cleanly removed_cleanly

echo "==> $(grep -c '^PASS' "$RESULTS") passed, $(grep -c '^FAIL' "$RESULTS") failed"
exit $FAILED
