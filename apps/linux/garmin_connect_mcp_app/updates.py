"""Updates for the Linux app (docs/DESKTOP_APPS.md section 5). Pure Python (no GTK).

The engine checks GitHub Releases, downloads the package for this install and verifies it (SHA-256
and the Ed25519 release signature). As soon as an update is found it is downloaded in the
background, so the single "Install Update" click goes straight to the administrator password
prompt (`pkexec apt-get|dnf|zypper install`). Afterwards the banner offers "Restart App".
"""
from __future__ import annotations

import logging
import os
import shutil
import subprocess
import sys
from dataclasses import dataclass
from typing import Any, Callable

from .config import PACKAGED_LAUNCHER

log = logging.getLogger(__name__)

#: Check on launch and then every six hours while the app is open.
CHECK_INTERVAL_SECONDS = 6 * 60 * 60
#: Delay the launch check a little so it doesn't compete with the first screen.
FIRST_CHECK_DELAY_SECONDS = 3
#: Installs the app can update itself (other kinds get instructions instead).
IN_APP_KINDS = ('deb', 'rpm')

PKEXEC_DISMISSED = 126
PKEXEC_NOT_AUTHORIZED = 127
INSTALL_TIMEOUT_SECONDS = 1800

AI_APPS_RESTART_NOTE = 'Restart Claude and your other AI apps to use the new version.'


@dataclass(frozen=True)
class BannerState:
    title: str
    button: str | None
    action: str | None   # 'install' | 'how' | 'restart' | None (working)
    notes: str | None = None
    version: str | None = None


def latest_version(check: dict[str, Any] | None) -> str | None:
    version = (check or {}).get('latestVersion')
    return str(version) if version else None


def installable_in_app(check: dict[str, Any] | None, which: Callable[[str], str | None] = shutil.which) -> bool:
    """A .deb/.rpm install with a downloadable package and a way to install it (pkexec + apt/dnf/zypper)."""
    check = check or {}
    if not check.get('available') or not check.get('asset') or check.get('installKind') not in IN_APP_KINDS:
        return False
    suffix = '.deb' if check.get('installKind') == 'deb' else '.rpm'
    return installer_command(f'/tmp/update{suffix}', which) is not None


def available_banner(check: dict[str, Any] | None, *, ready: bool = False,
                     which: Callable[[str], str | None] = shutil.which) -> BannerState | None:
    """Banner for a `check-update` result, or None when no update should be offered."""
    version = latest_version(check)
    if not check or not check.get('available') or not version:
        return None
    notes = (check.get('notes') or '').strip() or None
    if installable_in_app(check, which):
        title = f'Version {version} is ready to install' if ready else f'Version {version} is available'
        return BannerState(title, 'Install Update', 'install', notes, version)
    return BannerState(f'Version {version} is available', 'How to Update', 'how', notes, version)


def downloading_banner(version: str | None) -> BannerState:
    return BannerState(f'Downloading version {version}…' if version else 'Downloading the update…', None, None,
                       version=version)


def installing_banner(version: str | None) -> BannerState:
    return BannerState(f'Installing version {version}…' if version else 'Installing the update…', None, None,
                       version=version)


def installed_banner(version: str | None) -> BannerState:
    lead = f'Version {version} is installed.' if version else 'The update is installed.'
    return BannerState(f'{lead} {AI_APPS_RESTART_NOTE}', 'Restart App', 'restart', version=version)


def check_summary(check: dict[str, Any] | None) -> str:
    """Toast text after "Check for Updates…"."""
    check = check or {}
    if check.get('error'):
        return f"Couldn't check for updates: {check['error']}"
    if check.get('available') and check.get('latestVersion'):
        return f'Version {check["latestVersion"]} is available'
    current = check.get('currentVersion')
    return f"You're up to date ({current})" if current else "You're up to date"


def installer_command(path: str, which: Callable[[str], str | None] = shutil.which) -> list[str] | None:
    """`pkexec <package manager> install` for the downloaded package, or None if impossible here."""
    pkexec = which('pkexec')
    if not pkexec or not path:
        return None
    lower = path.lower()
    if lower.endswith('.deb'):
        apt = which('apt-get')
        # Wait (rather than fail) if unattended-upgrades or another installer holds the dpkg lock.
        return [pkexec, apt, '-o', 'DPkg::Lock::Timeout=120', 'install', '-y', path] if apt else None
    if lower.endswith('.rpm'):
        for tool in ('dnf', 'dnf5'):
            found = which(tool)
            if found:
                return [pkexec, found, 'install', '-y', path]
        zypper = which('zypper')
        if zypper:
            # The engine already verified the Ed25519 release signature; the RPM itself is not GPG-signed.
            return [pkexec, zypper, '--non-interactive', 'install', '--allow-unsigned-rpm', path]
    return None


def manual_install_message(path: str) -> str:
    return f"Couldn't install the update automatically. Open {path} with your software installer."


def install_failure(returncode: int, output: str = '') -> str | None:
    """User-facing error for a failed install, or None when the user cancelled the password prompt."""
    if returncode == 0 or returncode == PKEXEC_DISMISSED:
        return None
    if returncode == PKEXEC_NOT_AUTHORIZED:
        return "The update wasn't installed because administrator permission wasn't granted."
    last = next((line.strip() for line in reversed(output.splitlines()) if line.strip()), '')
    detail = f' ({last[:200]})' if last else ''
    return f"The package manager couldn't install the update{detail}."


def restart_argv(pid: int | None = None, launcher: str = PACKAGED_LAUNCHER,
                 exists: Callable[[str], bool] = os.path.exists, python: str = sys.executable) -> list[str]:
    """Command that waits for this process to exit, then starts the (updated) app again."""
    pid = os.getpid() if pid is None else pid
    app = [launcher] if exists(launcher) else [python, '-m', 'garmin_connect_mcp_app']
    script = 'while kill -0 "$0" 2>/dev/null; do sleep 0.2; done; exec "$@"'
    return ['/bin/sh', '-c', script, str(pid), *app]


Callback = Callable[[Any, Any], None]


class UpdateFlow:
    """Check → background download → one-click install → Restart App.

    `engine.call(action, payload, callback)` and `background(work, callback)` deliver
    `callback(result, error)` on the UI thread. `on_change(BannerState | None)` shows the banner;
    `notify(kind, title, text)` shows a toast (`kind == 'toast'`) or an error dialog (`'error'`).
    """

    def __init__(self, engine: Any, *, background: Callable[[Callable[[], Any], Callback], Any],
                 on_change: Callable[[BannerState | None], None], notify: Callable[[str, str, str], None],
                 which: Callable[[str], str | None] = shutil.which,
                 run: Callable[..., Any] = subprocess.run):
        self.engine = engine
        self.background = background
        self.on_change = on_change
        self.notify = notify
        self.which = which
        self.run = run
        self.check: dict[str, Any] | None = None
        self.download: dict[str, Any] | None = None   # `download-update` result for latestVersion
        self.downloading = False
        self.install_requested = False
        self.installing = False
        self.installed_version: str | None = None
        self.checking = False
        self.state: BannerState | None = None

    # -- state ------------------------------------------------------------------------------
    @property
    def version(self) -> str | None:
        return latest_version(self.check)

    @property
    def busy(self) -> bool:
        return self.installing or self.install_requested

    def _set(self, state: BannerState | None) -> None:
        self.state = state
        self.on_change(state)

    def _show_available(self) -> None:
        ready = bool(self.download and self.download.get('version') == self.version)
        self._set(available_banner(self.check, ready=ready, which=self.which))

    # -- checking ---------------------------------------------------------------------------
    def check_now(self, *, force: bool = False, manual: bool = False) -> None:
        if self.installed_version:
            if manual:
                self.notify('toast', '', 'Restart the app to finish updating')
            return
        if self.busy or self.checking:
            if manual:
                self.notify('toast', '', 'An update is already in progress')
            return
        self.checking = True

        def done(result: Any, error: Any) -> None:
            self.checking = False
            if error is not None:
                log.info('update check failed: %s', getattr(error, 'code', error))
                if manual:
                    self.notify('toast', '', f"Couldn't check for updates: {getattr(error, 'message', error)}")
                return
            check = result if isinstance(result, dict) else None
            if self.version and latest_version(check) != self.version:
                self.download = None   # a newer release replaced the one already downloaded
            self.check = check
            if manual:
                self.notify('toast', '', check_summary(check))
            if not (check or {}).get('available'):
                self._set(None)
                return
            self._show_available()
            if installable_in_app(check, self.which) and not self.download:
                self._download()

        self.engine.call('check-update', {'force': bool(force)}, done)

    # -- downloading ------------------------------------------------------------------------
    def _download(self) -> None:
        if self.downloading:
            return
        self.downloading = True
        version = self.version

        def done(result: Any, error: Any) -> None:
            self.downloading = False
            if error is not None or not isinstance(result, dict) or not result.get('path'):
                log.info('update download failed: %s', getattr(error, 'code', error))
                if self.install_requested:
                    self.install_requested = False
                    self._show_available()
                    message = getattr(error, 'message', None) or 'The download did not finish. Try again.'
                    self.notify('error', "Couldn't download the update", message)
                return
            if result.get('version') and version and result['version'] != version:
                log.info('downloaded %s while %s is current', result['version'], version)
            self.download = result
            if self.install_requested:
                self.install_requested = False
                self._install(result)
            elif not self.busy:
                self._show_available()

        self.engine.call('download-update', None, done)

    # -- installing -------------------------------------------------------------------------
    def on_banner_button(self) -> None:
        action = self.state.action if self.state else None
        if action == 'install':
            self.install()
        elif action == 'how':
            self.notify('info', f'Version {self.version} is available',
                        (self.check or {}).get('howToUpdate') or 'Download the new version from the releases page.')
        elif action == 'restart':
            self.notify('restart', '', '')

    def install(self) -> None:
        if self.busy:
            return
        if self.download and self.download.get('path'):
            self._install(self.download)
            return
        self.install_requested = True
        self._set(downloading_banner(self.version))
        self._download()

    def _install(self, download: dict[str, Any]) -> None:
        path = str(download.get('path') or '')
        version = str(download.get('version') or self.version or '') or None
        command = installer_command(path, self.which)
        if command is None:
            self._show_available()
            self.notify('error', "Couldn't install the update", manual_install_message(path))
            return
        self.installing = True
        self._set(installing_banner(version))
        log.info('installing update with %s', os.path.basename(command[1]))

        def work() -> Any:
            return self.run(command, stdin=subprocess.DEVNULL, capture_output=True, text=True,
                            timeout=INSTALL_TIMEOUT_SECONDS)

        def done(completed: Any, error: Any) -> None:
            self.installing = False
            if error is not None or completed is None:
                log.info('installer failed to run: %s', error)
                self._show_available()
                self.notify('error', "Couldn't install the update", manual_install_message(path))
                return
            if completed.returncode == 0:
                self.installed_version = version
                self._set(installed_banner(version))
                return
            failure = install_failure(completed.returncode, (completed.stdout or '') + (completed.stderr or ''))
            self._show_available()
            if failure is None:
                self.notify('toast', '', 'Update cancelled')
            else:
                self.notify('error', "Couldn't install the update", failure)

        self.background(work, done)
