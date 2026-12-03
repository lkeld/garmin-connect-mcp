"""Unattended UI test driver: `GARMIN_MCP_UI_AUTOTEST=signin|signin-error|password|full`.

Drives the real window against the real engine (in test mode against scripts/fake-garmin.mjs):
- `signin`: Welcome → Sign in with Garmin → the sign-in window loads the fake page and clicks
  `#signin` by itself → "Signed in as …".
- `signin-error`: as `signin`, but the page first rejects a wrong password (COMMUNICATION banner).
- `password`: email + password with MFA (`mfa@example.com`, code 123456).
- `full`: `signin`, then Permissions, connects every installed AI app (answering "Restart Claude now?"
  with Restart Claude), Done, and Test Connection in the main window.
Screenshots of each step go to `GARMIN_MCP_UI_AUTOTEST_OUT` when set. Prints one
`AUTOTEST PASS|FAIL: …` line; exit code 0 = pass, 1 = fail, 2 = timeout.
"""
from __future__ import annotations

import os
import sys
import time
from typing import Any

from gi.repository import GLib, Gtk

from .widgets import capture_widget, find_descendant

TIMEOUT_SECONDS = 180
SETTLE_SECONDS = 0.8
MODES = ('signin', 'signin-error', 'password', 'full')


class AutotestRunner:
    def __init__(self, app: Any, window: Any, mode: str, out_dir: str | None):
        self.app = app
        self.window = window
        self.mode = mode
        self.out_dir = out_dir
        self.step = 'start'
        self.started = time.monotonic()
        self._seen: dict[str, float] = {}
        self.client_row: Any = None
        self.connected: list[str] = []
        if out_dir:
            os.makedirs(out_dir, exist_ok=True)

    def start(self) -> None:
        if self.mode not in MODES:
            self.finish(1, f'unknown mode {self.mode!r} (use {", ".join(MODES)})')
            return
        GLib.timeout_add(200, self._tick)

    # -- helpers ----------------------------------------------------------------------------
    def capture(self, name: str) -> None:
        if self.out_dir:
            capture_widget(self.window, os.path.join(self.out_dir, name))

    def settled(self, key: str, seconds: float = SETTLE_SECONDS) -> bool:
        """True once `key` has been observed for `seconds` (lets the screen render)."""
        now = time.monotonic()
        first = self._seen.setdefault(key, now)
        return now - first >= seconds

    def finish(self, code: int, text: str) -> bool:
        print(f'AUTOTEST {"PASS" if code == 0 else "FAIL"}: {text}', flush=True)
        sys.stdout.flush()
        self.app.exit_code = code
        GLib.timeout_add(300, lambda: self.app.quit() or False)
        return False

    @property
    def onboarding(self) -> Any:
        return self.window.onboarding

    def visible(self) -> str | None:
        return self.window.stack.get_visible_child_name()

    def tag(self) -> str | None:
        return self.onboarding.visible_tag() if self.onboarding is not None else None

    # -- state machine ----------------------------------------------------------------------
    def _tick(self) -> bool:
        if time.monotonic() - self.started > TIMEOUT_SECONDS:
            self.capture('timeout.png')
            return self.finish(2, f'timed out at step {self.step}')
        try:
            result = getattr(self, f'step_{self.step.replace("-", "_")}')()
        except Exception as exc:  # report, don't hang
            self.capture('exception.png')
            return self.finish(1, f'{type(exc).__name__} at step {self.step}: {exc}')
        return GLib.SOURCE_CONTINUE if result is not False else GLib.SOURCE_REMOVE

    def step_start(self) -> Any:
        if self.visible() == 'error':
            return self.finish(1, 'the app could not start (engine error)')
        if self.visible() == 'main':
            return self.finish(1, 'already signed in; run with an empty GARMIN_MCP_HOME')
        if self.visible() != 'onboarding' or not self.settled('start'):
            return True
        if self.tag() == 'welcome':
            self.capture('01-welcome.png')
            self.onboarding.welcome.on_primary()
        self.step = 'open-sign-in'
        return True

    def step_open_sign_in(self) -> Any:
        page = self.onboarding.sign_in
        if self.tag() != 'sign-in' or page.state != 'web' or not self.settled('sign-in'):
            return True
        self.capture('02-sign-in.png')
        if self.mode == 'password':
            page.toggle_mode()
            page.email.set_text('mfa@example.com')
            page.password.set_text('any-password')
            self.step = 'password'
        else:
            page.on_primary()   # "Sign in with Garmin": the window clicks the fake page's #signin
            self.step = 'wait-signed-in'
        return True

    def step_password(self) -> Any:
        if not self.settled('password'):
            return True
        self.capture('03-password.png')
        self.onboarding.sign_in.on_primary()
        self.step = 'mfa'
        return True

    def step_mfa(self) -> Any:
        page = self.onboarding.sign_in
        if page.error.get_visible():
            return self.finish(1, f'password sign-in failed: {page.error.text.get_text()}')
        if page.state != 'mfa' or not self.settled('mfa'):
            return True
        page.code.set_text('123456')
        self.step = 'code'
        return True

    def step_code(self) -> Any:
        if not self.settled('code'):
            return True
        self.capture('04-code.png')
        self.onboarding.sign_in.on_primary()
        self.step = 'wait-signed-in'
        return True

    def step_wait_signed_in(self) -> Any:
        page = self.onboarding.sign_in
        if page.error.get_visible():
            if self.settled('sign-in-error'):
                self.capture('sign-in-error.png')
                return self.finish(1, f'sign-in failed: {page.error.text.get_text()}')
            return True
        if page.state != 'done' or not self.settled('signed-in'):
            return True
        self.capture('05-signed-in.png')
        name = page.card.title.get_text()
        if self.mode != 'full':
            return self.finish(0, name)
        page.auto_advance = False
        page.on_primary()
        self.step = 'permissions'
        return True

    def step_permissions(self) -> Any:
        if self.tag() != 'permissions' or not self.settled('permissions'):
            return True
        self.capture('06-permissions.png')
        self.onboarding.permissions.on_primary()
        self.step = 'apps'
        return True

    def step_apps(self) -> Any:
        page = self.onboarding.apps
        if self.tag() != 'apps' or not page.loaded or not self.settled('apps'):
            return True
        if self.client_row is None:
            self.capture('07-apps.png')
        row = next((row for row in page.rows.values()
                    if row.view.action == 'connect' and row.client.get('id') not in self.connected), None)
        if row is None:
            self.capture('09-apps-connected.png')
            page.on_primary()
            self.step = 'success'
            return True
        self.client_row = row
        self.connected.append(str(row.client.get('id')))
        page.actions.handle(row, 'connect')
        self.step = 'apps-connecting'
        return True

    def step_apps_connecting(self) -> Any:
        actions = self.onboarding.apps.actions
        if actions.dialog is not None:
            if not self.settled(f'dialog-{self.client_row.client.get("id")}'):
                return True
            self.capture('08-restart-claude.png')
            button = find_descendant(actions.dialog, Gtk.Button, lambda b: b.get_label() == 'Restart Claude')
            if button is None:
                return self.finish(1, 'the Restart Claude button was not found in the dialog')
            button.emit('clicked')
            return True
        client_id = self.client_row.client.get('id')
        if self.client_row.busy.get_visible():
            return True
        if self.client_row.view.state != 'connected':
            if self.settled(f'not-connected-{client_id}', 3.0):
                self.capture('apps-error.png')
                return self.finish(1, f'could not connect {client_id}: {self.client_row.view.subtitle}')
            return True
        if not self.settled(f'connected-{client_id}'):
            return True
        print(f'AUTOTEST connected {self.client_row.client.get("id")}: {self.client_row.view.subtitle}', flush=True)
        self.step = 'apps'
        return True

    def step_success(self) -> Any:
        if self.tag() != 'success' or not self.settled('success'):
            return True
        self.capture('10-done.png')
        self.onboarding.success.on_primary()
        self.step = 'main'
        return True

    def step_main(self) -> Any:
        dashboard = self.window.dashboard
        if self.visible() != 'main' or dashboard is None or dashboard.apps_spinner.get_visible() or not self.settled('main'):
            return True
        dashboard.run_test()
        self.step = 'test'
        return True

    def step_test(self) -> Any:
        row = self.window.dashboard.test_row
        if row.has_css_class('tone-error'):
            self.capture('11-main.png')
            return self.finish(1, f'Test Connection failed: {row.get_subtitle()}')
        if not row.has_css_class('tone-success') or not self.settled('test'):
            return True
        self.capture('11-main.png')
        name = self.onboarding.sign_in.card.title.get_text()
        return self.finish(0, f'{name}; connected {", ".join(self.connected) or "no apps"}; {row.get_subtitle()}')
