"""Client for the engine's JSON protocol: `garmin-connect-mcp app <action>`.

One JSON object goes to stdin, one JSON line comes back on stdout:
`{"ok":true,"result":…}` or `{"ok":false,"error":{"code":"…","message":"…"}}` (exit code 0 either way;
non-zero means the engine crashed). Calls run on worker threads and their results are delivered on
the GTK main loop, so the UI never blocks. stdin may contain a password: it is never logged.
"""
from __future__ import annotations

import json
import logging
import os
import shutil
import subprocess
import threading
from typing import Any, Callable

from .config import PACKAGED_ENGINE

log = logging.getLogger(__name__)

ENGINE_ENV = 'GARMIN_MCP_ENGINE'
GENERIC_MESSAGE = 'Garmin Connect MCP ran into a problem. Please try again.'
MISSING_MESSAGE = 'Part of Garmin Connect MCP is missing. Reinstall the app and try again.'
TIMEOUT_MESSAGE = 'This is taking longer than expected. Check your internet connection and try again.'

#: Seconds before a call is abandoned. Sign-in, test and updates talk to the network.
TIMEOUTS = {
    'login-ticket': 180, 'login-password': 180, 'login-mfa': 180, 'test': 120,
    'check-update': 90, 'download-update': 1800, 'diagnostics': 60,
    'connect-client': 120, 'disconnect-client': 120, 'repair-clients': 180,
}
DEFAULT_TIMEOUT = 60

Callback = Callable[[Any, 'EngineError | None'], None]
Dispatch = Callable[..., None]


class EngineError(Exception):
    """A user-presentable failure: `code` from the engine (or local), `message` safe to show."""

    def __init__(self, code: str, message: str, details: str | None = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.details = details

    def __repr__(self) -> str:  # never includes request data
        return f'EngineError({self.code!r}, {self.message!r})'


def locate_engine(env: dict[str, str] | None = None,
                  which: Callable[[str], str | None] = shutil.which,
                  is_executable: Callable[[str], bool] = lambda path: os.path.isfile(path) and os.access(path, os.X_OK)) -> str | None:
    """`GARMIN_MCP_ENGINE` override → packaged engine → `garmin-connect-mcp` on PATH."""
    env = dict(os.environ) if env is None else env
    override = (env.get(ENGINE_ENV) or '').strip()
    if override:
        return override
    if is_executable(PACKAGED_ENGINE):
        return PACKAGED_ENGINE
    return which('garmin-connect-mcp')


def parse_response(stdout: bytes | str, returncode: int, stderr: bytes | str = b'') -> Any:
    """Turn one engine run into its result, or raise EngineError."""
    text = stdout.decode('utf-8', 'replace') if isinstance(stdout, bytes) else stdout
    err = stderr.decode('utf-8', 'replace') if isinstance(stderr, bytes) else stderr
    details = err.strip()[-2000:] or None
    if returncode != 0:
        raise EngineError('engine_crashed', GENERIC_MESSAGE, details or f'exit code {returncode}')
    # The protocol is one JSON line; tolerate stray output before it.
    for line in reversed([line.strip() for line in text.splitlines() if line.strip()]):
        if not line.startswith('{'):
            continue
        try:
            payload = json.loads(line)
        except ValueError:
            continue
        if not isinstance(payload, dict) or 'ok' not in payload:
            continue
        if payload.get('ok') is True:
            return payload.get('result')
        error = payload.get('error') if isinstance(payload.get('error'), dict) else {}
        code = str(error.get('code') or 'error')
        message = str(error.get('message') or GENERIC_MESSAGE)
        raise EngineError(code, message)
    raise EngineError('engine_invalid_output', GENERIC_MESSAGE, details or 'no JSON response')


def glib_dispatch(function: Callable[..., Any], *args: Any) -> None:
    """Run `function(*args)` on the GLib main loop."""
    from gi.repository import GLib

    def invoke() -> bool:
        function(*args)
        return GLib.SOURCE_REMOVE

    GLib.idle_add(invoke)


def run_in_background(work: Callable[[], Any], callback: Callable[[Any, Exception | None], None] | None,
                      dispatch: Dispatch | None = None, name: str = 'worker') -> threading.Thread:
    """Run `work()` on a daemon thread; deliver `callback(result, error)` through `dispatch`."""
    deliver = dispatch or glib_dispatch

    def runner() -> None:
        try:
            result, error = work(), None
        except Exception as exc:  # delivered to the caller, never raised on the worker
            result, error = None, exc
        if callback is not None:
            deliver(callback, result, error)

    thread = threading.Thread(target=runner, name=name, daemon=True)
    thread.start()
    return thread


class EngineClient:
    """Runs engine actions as short-lived subprocesses."""

    def __init__(self, path: str | None = None, env: dict[str, str] | None = None,
                 dispatch: Dispatch | None = None):
        self.path = path if path is not None else locate_engine()
        self.env = env
        self._dispatch = dispatch or glib_dispatch
        self._lock = threading.Lock()
        self._running: set[subprocess.Popen[bytes]] = set()
        self._closed = False

    @property
    def available(self) -> bool:
        return bool(self.path)

    def run(self, action: str, payload: Any = None, timeout: float | None = None) -> Any:
        """Blocking call (use from worker threads only)."""
        if not self.path or not (os.path.isfile(self.path) and os.access(self.path, os.X_OK)):
            raise EngineError('engine_missing', MISSING_MESSAGE)
        data = b'' if payload is None else json.dumps(payload).encode('utf-8')
        try:
            process = subprocess.Popen([self.path, 'app', action], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                       stderr=subprocess.PIPE, env=self.env, close_fds=True)
        except OSError as exc:
            log.warning('engine %s could not start: %s', action, exc.__class__.__name__)
            raise EngineError('engine_missing', MISSING_MESSAGE, str(exc)) from None
        with self._lock:
            self._running.add(process)
        try:
            stdout, stderr = process.communicate(data, timeout=timeout or TIMEOUTS.get(action, DEFAULT_TIMEOUT))
        except subprocess.TimeoutExpired:
            process.kill()
            process.communicate()
            log.warning('engine %s timed out', action)
            raise EngineError('timeout', TIMEOUT_MESSAGE) from None
        finally:
            with self._lock:
                self._running.discard(process)
        try:
            result = parse_response(stdout, process.returncode, stderr)
        except EngineError as error:
            log.info('engine %s failed: %s', action, error.code)
            raise
        log.debug('engine %s ok', action)
        return result

    def call(self, action: str, payload: Any = None, callback: Callback | None = None,
             timeout: float | None = None) -> threading.Thread:
        """Asynchronous call; `callback(result, error)` runs on the main loop."""

        def work() -> Any:
            return self.run(action, payload, timeout)

        def done(result: Any, error: Exception | None) -> None:
            if self._closed or callback is None:
                return
            if error is not None and not isinstance(error, EngineError):
                log.exception('engine %s raised', action, exc_info=error)
                error = EngineError('error', GENERIC_MESSAGE)
            callback(result, error)  # type: ignore[arg-type]

        return run_in_background(work, done, self._dispatch, name=f'engine-{action}')

    def close(self) -> None:
        """Stop delivering results and end running engine processes (app shutdown)."""
        self._closed = True
        with self._lock:
            running = list(self._running)
        for process in running:
            try:
                process.terminate()
            except OSError:
                pass
