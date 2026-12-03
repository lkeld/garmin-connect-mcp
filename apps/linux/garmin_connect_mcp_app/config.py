"""Constants, URLs and per-user paths. Pure Python (no GTK) so tests can import it."""
from __future__ import annotations

import json
import os
from pathlib import Path

from . import APP_ID

APP_NAME = 'Garmin Connect MCP'
DEVELOPER = 'Garmin Connect MCP contributors'
REPO_URL = 'https://github.com/lkeld/garmin-connect-mcp'
HELP_URL = 'https://github.com/lkeld/garmin-connect-mcp#readme'
ISSUES_URL = 'https://github.com/lkeld/garmin-connect-mcp/issues'
RELEASES_URL = 'https://github.com/lkeld/garmin-connect-mcp/releases'
GET_CLAUDE_URL = 'https://claude.ai/download'

#: Where the .deb/.rpm install the engine and the app launcher (docs/DESKTOP_APPS.md section 6).
PACKAGED_ENGINE = '/usr/lib/garmin-connect-mcp/garmin-connect-mcp'
PACKAGED_LAUNCHER = '/usr/bin/garmin-connect-mcp-app'

PACKAGE_DIR = Path(__file__).resolve().parent
ICONS_DIR = PACKAGE_DIR / 'icons'
#: Present only when running from a source checkout (apps/linux/garmin_connect_mcp_app).
REPO_ROOT = PACKAGE_DIR.parent.parent.parent

__all__ = ['APP_ID', 'APP_NAME']


def app_version() -> str:
    """Version stamped by packaging/linux/build.sh, else package.json of a source checkout."""
    try:
        from ._build import VERSION  # type: ignore[import-not-found]
        return str(VERSION)
    except ImportError:
        pass
    try:
        return str(json.loads((REPO_ROOT / 'package.json').read_text(encoding='utf-8'))['version'])
    except (OSError, ValueError, KeyError):
        return '0.0.0-dev'


def repo_icon(size: int = 256) -> Path | None:
    """The app icon PNG from a source checkout (packaged installs use the hicolor theme)."""
    candidate = REPO_ROOT / 'assets' / 'icons' / f'icon-{size}.png'
    return candidate if candidate.is_file() else None


def web_data_dirs(env: dict[str, str] | None = None, home: Path | None = None) -> tuple[Path, Path]:
    """Private, persistent WebKit storage for Garmin's sign-in page (remembers "trust this browser").

    `GARMIN_MCP_HOME` (tests, portable setups) keeps it next to the engine's data.
    """
    env = dict(os.environ) if env is None else env
    home = Path.home() if home is None else home
    override = (env.get('GARMIN_MCP_HOME') or '').strip()
    if override:
        base = Path(override) / 'app'
        return base / 'webkit-data', base / 'webkit-cache'
    data = Path((env.get('XDG_DATA_HOME') or '').strip() or home / '.local' / 'share')
    cache = Path((env.get('XDG_CACHE_HOME') or '').strip() or home / '.cache')
    return data / 'garmin-connect-mcp' / 'webkit', cache / 'garmin-connect-mcp' / 'webkit'


def app_state_dir(env: dict[str, str] | None = None, home: Path | None = None) -> Path:
    """The app's own small state (not engine data): `$GARMIN_MCP_HOME/app` or `$XDG_STATE_HOME/garmin-connect-mcp`."""
    env = dict(os.environ) if env is None else env
    home = Path.home() if home is None else home
    override = (env.get('GARMIN_MCP_HOME') or '').strip()
    if override:
        return Path(override) / 'app'
    return Path((env.get('XDG_STATE_HOME') or '').strip() or home / '.local' / 'state') / 'garmin-connect-mcp'


def autotest_mode(env: dict[str, str] | None = None) -> str | None:
    """`GARMIN_MCP_UI_AUTOTEST=signin|signin-error|full` drives the real UI unattended (tests only)."""
    env = dict(os.environ) if env is None else env
    value = (env.get('GARMIN_MCP_UI_AUTOTEST') or '').strip().lower()
    return value or None
