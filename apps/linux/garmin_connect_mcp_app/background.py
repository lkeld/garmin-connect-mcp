"""The background agent: a systemd user timer that runs `garmin-connect-mcp keepalive` at login and hourly
(docs/DESKTOP_APPS.md section 5), so the Garmin sign-in never lapses while no AI app uses Garmin.

The package installs the units in /usr/lib/systemd/user; the app turns the timer on for this user when
onboarding finishes and on every launch, unless the person switched it off in the app (that sticks).
Pure Python apart from running `systemctl --user`: blocking, so call it off the UI thread.
"""
from __future__ import annotations

import logging
import os
import shutil
import subprocess
from pathlib import Path
from typing import Any, Callable

from .config import app_state_dir

log = logging.getLogger(__name__)

TIMER = 'io.github.lkeld.GarminConnectMCP.keepalive.timer'
UNIT_DIRS = ('/usr/lib/systemd/user', '/usr/local/lib/systemd/user', '/etc/systemd/user', '/lib/systemd/user')
OFF_MARKER = 'background-agent-off'


class BackgroundAgent:
    def __init__(self, run: Callable[..., Any] = subprocess.run, which: Callable[[str], str | None] = shutil.which,
                 state_dir: Path | None = None, unit_dirs: tuple[str, ...] = UNIT_DIRS):
        self._run = run
        self._which = which
        self.state_dir = state_dir if state_dir is not None else app_state_dir()
        self.unit_dirs = unit_dirs

    def _systemctl(self, *args: str) -> Any:
        systemctl = self._which('systemctl')
        if not systemctl:
            return None
        try:
            return self._run([systemctl, '--user', *args], stdin=subprocess.DEVNULL, capture_output=True, text=True,
                             timeout=20)
        except (OSError, subprocess.TimeoutExpired) as exc:
            log.info('systemctl --user %s failed: %s', args[0], exc)
            return None

    @property
    def installed(self) -> bool:
        return any(os.path.isfile(os.path.join(directory, TIMER)) for directory in self.unit_dirs)

    def available(self) -> bool:
        """The units are installed and this session has a systemd user manager."""
        if not self.installed:
            return False
        result = self._systemctl('show-environment')
        return bool(result is not None and result.returncode == 0)

    def is_on(self) -> bool:
        result = self._systemctl('is-enabled', TIMER)
        return bool(result is not None and result.stdout.strip() == 'enabled')

    @property
    def turned_off(self) -> bool:
        return (self.state_dir / OFF_MARKER).exists()

    def ensure_registered(self) -> bool:
        """Turn the timer on unless the person switched it off. Returns whether it is on. Safe to call often."""
        if not self.available():
            return False
        if self.is_on():
            return True
        if self.turned_off:
            return False
        return self._enable(True)

    def set_on(self, on: bool) -> bool:
        """The main window switch. Returns whether the timer is on afterwards."""
        marker = self.state_dir / OFF_MARKER
        if on:
            marker.unlink(missing_ok=True)
        else:
            self.state_dir.mkdir(parents=True, exist_ok=True)
            marker.write_text('Switched off in the app.\n', encoding='utf-8')
        if not self.available():
            return False
        self._enable(on)
        return self.is_on()

    def unregister(self) -> None:
        """Turn the timer off without recording a choice (`--unregister-background-agent`, uninstalling)."""
        if self.available():
            self._enable(False)

    def _enable(self, on: bool) -> bool:
        result = self._systemctl('enable' if on else 'disable', '--now', TIMER)
        ok = bool(result is not None and result.returncode == 0)
        if not ok:
            log.info('could not %s the background agent: %s', 'enable' if on else 'disable',
                     (result.stderr.strip() if result is not None else 'systemctl unavailable'))
        return ok and on
