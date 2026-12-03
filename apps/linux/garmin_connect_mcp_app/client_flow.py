"""Connect / disconnect / repair AI apps, including the Claude Desktop restart flow.

Claude Desktop loads MCP servers only at startup and rewrites its settings file while it runs, so
Garmin is added while it is closed: if Claude is running when the user clicks Connect (or Repair)
we ask "Restart Claude now?", ask Claude to quit (never force-killed), connect, and open it again.
"""
from __future__ import annotations

import logging
import os
from typing import Any, Callable

from gi.repository import Gdk, Gio, GLib

from . import clientapps, models
from .engine import EngineError, run_in_background
from .widgets import ClientRow, alert, message, toast

log = logging.getLogger(__name__)


def _launch_context() -> Gio.AppLaunchContext:
    display = Gdk.Display.get_default()
    context = display.get_app_launch_context() if display is not None else Gio.AppLaunchContext()
    for key in os.environ:
        if clientapps.is_private_env(key):
            context.unsetenv(key)
    return context


def _desktop_entry(client_id: str, process: str) -> Gio.AppInfo | None:
    spec = clientapps.RESTARTABLE.get(client_id) or {}
    for desktop_id in spec.get('desktop_ids', []):
        try:
            info = Gio.DesktopAppInfo.new(desktop_id)
        except TypeError:
            info = None
        if info is not None:
            return info
    # Any installed entry that starts the same program (e.g. a differently named .desktop file).
    for info in Gio.AppInfo.get_all():
        executable = info.get_executable() or ''
        if os.path.basename(executable) == process:
            return info
    return None


def relaunch(client_id: str, last_seen: clientapps.AppProcess | None) -> bool:
    """Open the app again: its desktop entry if installed, else its launcher/executable."""
    spec = clientapps.RESTARTABLE.get(client_id) or {}
    info = _desktop_entry(client_id, spec.get('process', ''))
    if info is not None:
        try:
            if info.launch([], _launch_context()):
                return True
        except GLib.Error as error:
            log.info('could not launch %s: %s', info.get_id(), error.message)
    argv = clientapps.launch_command(client_id, last_seen)
    return bool(argv) and clientapps.spawn_detached(argv)


class ClientActions:
    """Runs a row's action and keeps the row (and its owner, via `on_changed`) up to date."""

    def __init__(self, window: Any, on_changed: Callable[[dict[str, Any]], None]):
        self.window = window
        self.on_changed = on_changed
        self.dialog: Any = None   # the open "Restart Claude now?" question (tests answer it)

    @property
    def engine(self) -> Any:
        return self.window.engine

    def handle(self, row: ClientRow, action: str) -> None:
        if action in ('connect', 'repair'):
            self.connect(row)
        elif action == 'disconnect':
            self._run(row, 'disconnect-client')

    def connect(self, row: ClientRow) -> None:
        client_id = str(row.client.get('id'))
        if getattr(self.window, 'sample', False) or not clientapps.can_restart(client_id):
            self._run(row, 'connect-client', just_connected=True)
            return
        row.set_busy(True)
        run_in_background(lambda: clientapps.is_running(client_id),
                          lambda running, error: self._after_probe(row, bool(running) and error is None))

    def _after_probe(self, row: ClientRow, running: bool) -> None:
        if not running:
            self._run(row, 'connect-client', just_connected=True)
            return
        row.set_busy(False)
        self.ask_restart(row)

    def ask_restart(self, row: ClientRow) -> Any:
        def respond(response: str) -> None:
            self.dialog = None
            if response == 'restart':
                self._restart_and_connect(row)

        self.dialog = alert(self.window, models.CLAUDE_RESTART_HEADING, models.CLAUDE_RESTART_BODY,
                            [('cancel', 'Not Now'), ('restart', 'Restart Claude')],
                            default='restart', close='cancel', suggested='restart', on_response=respond)
        return self.dialog

    def _restart_and_connect(self, row: ClientRow) -> None:
        client_id = str(row.client.get('id'))
        row.set_busy(True)

        def quit_done(last_seen: Any, error: Exception | None) -> None:
            if error is not None:
                row.set_busy(False)
                if isinstance(error, clientapps.RestartError):
                    message(self.window, "Claude didn't quit", str(error))
                else:
                    log.warning('quitting %s failed: %s', client_id, error)
                    message(self.window, "Couldn't restart Claude", models.CLAUDE_STILL_RUNNING)
                return

            def connected(result: Any, engine_error: EngineError | None) -> None:
                # Claude was closed for this, so reopen it whatever happened.
                reopened = relaunch(client_id, last_seen) if last_seen is not None else False
                row.set_busy(False)
                if engine_error is not None:
                    self._report(row, engine_error)
                    return
                row.update(result, just_connected=True, restarted=reopened)
                if last_seen is not None and not reopened:
                    toast(row, "Couldn't open Claude again. Open it from your apps.")
                if isinstance(result, dict):
                    self.on_changed(row.client)

            self.engine.call('connect-client', {'id': client_id}, connected)

        run_in_background(lambda: clientapps.quit_app(client_id), quit_done)

    def _run(self, row: ClientRow, action: str, *, just_connected: bool = False) -> None:
        client_id = str(row.client.get('id'))
        row.set_busy(True)

        def done(result: Any, error: EngineError | None) -> None:
            row.set_busy(False)
            if error is not None:
                self._report(row, error)
                return
            row.update(result if isinstance(result, dict) else None,
                       just_connected=just_connected and action == 'connect-client', restarted=False)
            if action == 'disconnect-client':
                toast(row, f'Garmin removed from {row.client.get("name")}')
            self.on_changed(row.client)

        self.engine.call(action, {'id': client_id}, done)

    def _report(self, row: ClientRow, error: EngineError) -> None:
        name = row.client.get('name') or 'the app'
        message(self.window, f"Couldn't update {name}", error.message)
