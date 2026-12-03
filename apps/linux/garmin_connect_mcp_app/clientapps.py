"""Restarting AI apps that only load Garmin at startup (Claude Desktop's Linux build).

Quitting is a polite request: SIGTERM to the app's main process, which Electron treats as a normal
quit (the same as choosing Quit). Nothing is ever force-killed, and nothing happens unless the user
said yes. Pure Python, unit-tested against a fake /proc.
"""
from __future__ import annotations

import os
import signal
import subprocess
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Iterable

from .models import CLAUDE_STILL_RUNNING

#: Apps the Linux app can restart: client id → process name, launchers and desktop entries.
RESTARTABLE = {
    'claude-desktop': {
        'process': 'claude-desktop',
        'launch': ['/usr/bin/claude-desktop'],
        'desktop_ids': ['claude-desktop.desktop', 'com.anthropic.claude-desktop.desktop', 'claude.desktop',
                        'Claude.desktop'],
    },
}
QUIT_TIMEOUT_SECONDS = 15.0
#: Environment that must not leak from this app (or its tests) into apps it starts.
PRIVATE_ENV_PREFIXES = ('GARMIN_MCP_UI_', 'PYTHON')
PRIVATE_ENV_KEYS = ('GARMIN_MCP_ENGINE',)


@dataclass(frozen=True)
class AppProcess:
    pid: int
    name: str
    argv: tuple[str, ...]
    exe: str | None

    @property
    def is_main(self) -> bool:
        """Electron helpers (renderer, GPU, zygote…) carry `--type=`; the main process doesn't."""
        return not any(arg.startswith('--type=') for arg in self.argv[1:])


class RestartError(Exception):
    pass


def can_restart(client_id: str) -> bool:
    return client_id in RESTARTABLE


def _read(path: Path) -> bytes:
    try:
        return path.read_bytes()
    except OSError:
        return b''


def _in_app_dir(path: str | None, name: str) -> bool:
    """`/usr/lib/claude-desktop/electron`: Electron apps are often started from their own folder."""
    return bool(path) and f'/{name}/' in str(path)


def find_processes(name: str, proc_root: str | os.PathLike[str] = '/proc', uid: int | None = None) -> list[AppProcess]:
    """This user's processes whose command name, executable or argv[0] is `name`, or whose executable
    lives in a folder called `name`."""
    uid = os.getuid() if uid is None else uid
    found: list[AppProcess] = []
    try:
        entries = list(Path(proc_root).iterdir())
    except OSError:
        return found
    for entry in entries:
        if not entry.name.isdigit():
            continue
        try:
            if entry.stat().st_uid != uid:
                continue
        except OSError:
            continue
        comm = _read(entry / 'comm').decode('utf-8', 'replace').strip()
        argv = tuple(part.decode('utf-8', 'replace') for part in _read(entry / 'cmdline').split(b'\0') if part)
        try:
            exe: str | None = os.readlink(entry / 'exe')
        except OSError:
            exe = None
        names = {comm, os.path.basename(argv[0]) if argv else '', os.path.basename(exe or '')}
        if name in names or _in_app_dir(exe, name) or (argv and _in_app_dir(argv[0], name)):
            found.append(AppProcess(int(entry.name), comm, argv, exe))
    return sorted(found, key=lambda process: process.pid)


def stale_engines(engine: str, proc_root: str | os.PathLike[str] = '/proc', uid: int | None = None) -> list[int]:
    """This user's `<engine> serve` processes (started by AI apps) still running a binary that an update has
    since replaced: the kernel shows their executable as "<path> (deleted)". Those AI apps need a restart."""
    uid = os.getuid() if uid is None else uid
    stale = []
    try:
        entries = list(Path(proc_root).iterdir())
    except OSError:
        return stale
    for entry in entries:
        if not entry.name.isdigit():
            continue
        try:
            if entry.stat().st_uid != uid or os.readlink(entry / 'exe') != f'{engine} (deleted)':
                continue
        except OSError:
            continue
        argv = [part.decode('utf-8', 'replace') for part in _read(entry / 'cmdline').split(b'\0') if part]
        if 'serve' in argv[1:]:
            stale.append(int(entry.name))
    return sorted(stale)


def is_running(client_id: str, proc_root: str | os.PathLike[str] = '/proc') -> bool:
    spec = RESTARTABLE.get(client_id)
    return bool(spec and find_processes(spec['process'], proc_root))


def request_quit(processes: Iterable[AppProcess], kill: Callable[[int, int], None] = os.kill) -> list[int]:
    """Ask the main process(es) to quit (SIGTERM). Returns the pids that were asked."""
    asked = []
    for process in processes:
        if process.is_main:
            try:
                kill(process.pid, signal.SIGTERM)
                asked.append(process.pid)
            except (ProcessLookupError, PermissionError):
                pass
    return asked


def wait_until_quit(name: str, timeout: float = QUIT_TIMEOUT_SECONDS, proc_root: str | os.PathLike[str] = '/proc',
                    sleep: Callable[[float], None] = time.sleep, clock: Callable[[], float] = time.monotonic) -> bool:
    deadline = clock() + timeout
    while clock() < deadline:
        if not find_processes(name, proc_root):
            return True
        sleep(0.25)
    return not find_processes(name, proc_root)


def quit_app(client_id: str, proc_root: str | os.PathLike[str] = '/proc', timeout: float = QUIT_TIMEOUT_SECONDS,
             kill: Callable[[int, int], None] = os.kill, sleep: Callable[[float], None] = time.sleep) -> AppProcess | None:
    """Ask a running app to quit and wait for it. Returns its main process (to reopen it), or None if
    it wasn't running. Raises RestartError if it is still running after `timeout`."""
    spec = RESTARTABLE[client_id]
    processes = find_processes(spec['process'], proc_root)
    if not processes:
        return None
    main = next((process for process in processes if process.is_main), processes[0])
    request_quit(processes, kill)
    if not wait_until_quit(spec['process'], timeout, proc_root, sleep):
        raise RestartError(CLAUDE_STILL_RUNNING)
    return main


def launch_command(client_id: str, last_seen: AppProcess | None = None,
                   exists: Callable[[str], bool] = os.path.exists) -> list[str] | None:
    """How to start the app again: its packaged launcher, else the executable it ran from."""
    spec = RESTARTABLE.get(client_id)
    if not spec:
        return None
    for candidate in spec['launch']:
        if exists(candidate):
            return [candidate]
    if last_seen and last_seen.exe and exists(last_seen.exe):
        return [last_seen.exe, *last_seen.argv[1:]]
    if last_seen and last_seen.argv:
        return list(last_seen.argv)
    return None


def is_private_env(key: str) -> bool:
    return key.startswith(PRIVATE_ENV_PREFIXES) or key in PRIVATE_ENV_KEYS


def clean_environment(env: dict[str, str] | None = None) -> dict[str, str]:
    """Our environment minus test hooks and Python settings that shouldn't leak into other apps."""
    env = dict(os.environ) if env is None else dict(env)
    return {key: value for key, value in env.items() if not is_private_env(key)}


def spawn_detached(argv: list[str], env: dict[str, str] | None = None) -> bool:
    try:
        subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                         close_fds=True, start_new_session=True, env=clean_environment(env))
        return True
    except OSError:
        return False
