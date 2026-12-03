"""`--screenshot <dir>`: render every screen with built-in sample data, save PNGs, exit.

No engine or network is used (sample.SampleEngine answers every action). Each scene gets a fresh
window so state never leaks between screenshots; light and dark variants are rendered, and a
high-contrast pass names its files `*-hc.png` (run with ADW_DEBUG_HIGH_CONTRAST=1).
`GARMIN_MCP_UI_SCREENSHOT_ONLY=main,welcome` limits the run to scenes whose names contain those words.
"""
from __future__ import annotations

import logging
import os
import time
from dataclasses import dataclass
from typing import Any, Callable

from gi.repository import Adw, GLib, Gtk

from . import sample, updates
from .engine import EngineError
from .widgets import capture_widget

log = logging.getLogger(__name__)

WINDOW_SIZE = (640, 780)
MAIN_FULL_SIZE = (640, 1640)
SETTLE_SECONDS = 0.9

SAMPLE_SIGN_IN_PAGE = """<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<style>body{font:16px sans-serif;margin:0;padding:28px;background:#fff;color:#111}h1{font-size:24px;margin:8px 0 24px}
label{display:block;font-size:14px;color:#444}input{display:block;width:100%;padding:12px;margin:6px 0 18px;border:1px solid #bbb;
border-radius:6px;font-size:16px;box-sizing:border-box}button{width:100%;padding:14px;background:#111;color:#fff;border:0;border-radius:6px;
font-size:16px}p{color:#666;font-size:13px;text-align:center;margin-top:22px}</style></head><body><h1>Sign In</h1>
<label>Email<input type="email" value="alex@example.com"></label><label>Password<input type="password" value="password"></label>
<button>Sign In</button><p>Sample page for screenshots. The real window shows Garmin's own sign-in page.</p></body></html>"""


@dataclass
class Scene:
    name: str
    scenario: str
    dark: bool = False
    size: tuple[int, int] = WINDOW_SIZE
    setup: Callable[[Any], None] | None = None
    target: str = 'window'   # or 'sign-in-window'


def _sign_in_page(window: Any) -> Any:
    window.onboarding.show_page('sign-in')
    return window.onboarding.sign_in


def _sign_in(window: Any) -> None:
    _sign_in_page(window)


def _sign_in_password(window: Any) -> None:
    page = _sign_in_page(window)
    page.show_password_form('alex@example.com')
    page.password.set_text('correct horse battery')


def _sign_in_code(window: Any) -> None:
    page = _sign_in_page(window)
    page.mode = 'password'
    page.challenge = 'sample-challenge-0123456789'
    page.show_mfa('email')


def _sign_in_error(window: Any) -> None:
    page = _sign_in_page(window)
    page.show_password_form('alex@example.com')
    page.password.set_text('wrong password')
    page.last_action = 'password'
    page.fail(EngineError('invalid_credentials',
                          'Garmin did not accept that email and password. Passwords are case-sensitive.'))


def _signed_in(window: Any) -> None:
    page = _sign_in_page(window)
    page.auto_advance = False
    page.show_done(dict(sample.ACCOUNT))


def _sign_in_window(window: Any) -> None:
    _sign_in_page(window)
    signin = window.open_sign_in_window('global', lambda *_: None, lambda: None)

    def show_sample() -> bool:
        if signin.webview is None:
            return GLib.SOURCE_CONTINUE
        signin.config['allowedHosts'] = ['sso.garmin.com']
        signin.webview.load_html(SAMPLE_SIGN_IN_PAGE, 'https://sso.garmin.com/')
        return GLib.SOURCE_REMOVE

    GLib.timeout_add(100, show_sample)


def _permissions(window: Any) -> None:
    window.onboarding.show_page('permissions')


def _when_rows(page: Any, then: Callable[[], None]) -> None:
    def wait() -> bool:
        if not page.rows:
            return GLib.SOURCE_CONTINUE
        then()
        return GLib.SOURCE_REMOVE

    GLib.timeout_add(50, wait)


def _connect_apps(window: Any) -> None:
    """Claude Desktop just reopened by the app, Claude Code just connected (showing its hint)."""
    window.onboarding.show_page('apps')
    page = window.onboarding.apps
    page.load()

    def connect() -> None:
        claude, code = page.rows['claude-desktop'], page.rows['claude-code']
        claude.update({'configured': True, 'upToDate': True}, just_connected=True, restarted=True)
        page.actions.handle(code, 'connect')
        page._client_changed(claude.client)

    _when_rows(page, connect)


def _restart_dialog(window: Any) -> None:
    window.onboarding.show_page('apps')
    page = window.onboarding.apps
    page.load()
    _when_rows(page, lambda: page.actions.ask_restart(page.rows['claude-desktop']))


def _connect_apps_empty(window: Any) -> None:
    window.onboarding.show_page('apps')
    window.onboarding.apps.load()


def _success(window: Any) -> None:
    window.onboarding.connected_names = ['Claude Desktop', 'Claude Code']
    window.onboarding.show_page('success')
    window.onboarding.success.on_shown()


def _main(window: Any) -> None:
    GLib.timeout_add(100, lambda: window.dashboard is not None and window.dashboard.run_test() and False)


def _main_update(window: Any) -> None:
    window.updates.flow.which = lambda name: f'/usr/bin/{name}'   # as on a desktop with pkexec + apt
    window.updates.check_now(force=False, manual=False)


def _update_notes(window: Any) -> None:
    _main_update(window)
    GLib.timeout_add(150, lambda: window.dashboard.show_notes() and False)


def _update_installed(window: Any) -> None:
    window.updates.flow._set(updates.installed_banner('1.1.0'))


def _sign_out_dialog(window: Any) -> None:
    GLib.timeout_add(100, lambda: window.dashboard is not None and window.dashboard.confirm_sign_out() and False)


SCENES = [
    Scene('01-welcome', 'new'),
    Scene('02-sign-in', 'new', setup=_sign_in),
    Scene('03-sign-in-password', 'new', setup=_sign_in_password),
    Scene('04-sign-in-code', 'new', setup=_sign_in_code),
    Scene('05-sign-in-error', 'new', setup=_sign_in_error),
    Scene('06-signed-in', 'new', setup=_signed_in),
    Scene('07-sign-in-window', 'new', setup=_sign_in_window, target='sign-in-window'),
    Scene('08-permissions', 'new', setup=_permissions),
    Scene('09-connect-apps', 'new', setup=_connect_apps),
    Scene('10-restart-claude', 'new', setup=_restart_dialog),
    Scene('11-connect-apps-empty', 'no-apps', setup=_connect_apps_empty),
    Scene('12-done', 'new', setup=_success),
    Scene('13-main', 'connected', size=MAIN_FULL_SIZE, setup=_main),
    Scene('14-main-update', 'update', setup=_main_update),
    Scene('15-update-notes', 'update', setup=_update_notes),
    Scene('16-update-installed', 'update', setup=_update_installed),
    Scene('17-restart-to-finish-update', 'finish-update'),
    Scene('18-main-sign-in-needed', 'reauth'),
    Scene('19-sign-out', 'connected', setup=_sign_out_dialog),
    Scene('20-welcome-dark', 'new', dark=True),
    Scene('21-sign-in-dark', 'new', dark=True, setup=_sign_in_error),
    Scene('22-permissions-dark', 'new', dark=True, setup=_permissions),
    Scene('23-connect-apps-dark', 'new', dark=True, setup=_connect_apps),
    Scene('24-done-dark', 'new', dark=True, setup=_success),
    Scene('25-main-dark', 'connected', dark=True, size=MAIN_FULL_SIZE, setup=_main),
    Scene('26-main-update-dark', 'update', dark=True, setup=_main_update),
]


def selected_scenes(only: list[str] | None) -> list[Scene]:
    if not only:
        return list(SCENES)
    return [scene for scene in SCENES if any(word in scene.name for word in only)]


class ScreenshotRunner:
    def __init__(self, app: Any, out_dir: str, only: list[str] | None = None):
        self.app = app
        self.out_dir = out_dir
        self.scenes = selected_scenes(only)
        self.index = -1
        self.window: Any = None
        self.ready_since: float | None = None
        self.saved: list[str] = []
        self.failed: list[str] = []
        self._setup_done = False
        self.suffix = '-hc' if Adw.StyleManager.get_default().get_high_contrast() else ''

    def start(self) -> None:
        os.makedirs(self.out_dir, exist_ok=True)
        Gtk.Settings.get_default().set_property('gtk-enable-animations', False)
        GLib.idle_add(self._next)

    def _next(self) -> bool:
        from .window import MainWindow

        if self.window is not None:
            if self.window.sign_in_window is not None:
                self.window.sign_in_window.destroy()
            self.window.destroy()
            self.window = None
        self.index += 1
        if self.index >= len(self.scenes):
            print(f'Saved {len(self.saved)} screenshots to {self.out_dir}', flush=True)
            if self.failed:
                print(f'Failed: {", ".join(self.failed)}', flush=True)
                self.app.exit_code = 1
            self.app.quit()
            return GLib.SOURCE_REMOVE
        scene = self.scenes[self.index]
        Adw.StyleManager.get_default().set_color_scheme(
            Adw.ColorScheme.FORCE_DARK if scene.dark else Adw.ColorScheme.FORCE_LIGHT)
        engine = sample.SampleEngine(scene.scenario)
        self.window = MainWindow(self.app, engine, sample=True)
        self.window.set_default_size(*scene.size)
        self.window.present()
        self.window.start()
        self.ready_since = None
        self._setup_done = False
        GLib.timeout_add(100, self._wait, scene)
        return GLib.SOURCE_REMOVE

    def _wait(self, scene: Scene) -> bool:
        window = self.window
        if window is None:
            return GLib.SOURCE_REMOVE
        if window.stack.get_visible_child_name() not in ('onboarding', 'main'):
            return GLib.SOURCE_CONTINUE
        if not self._setup_done:
            self._setup_done = True
            if scene.setup is not None:
                scene.setup(window)
            self.ready_since = time.monotonic()
            return GLib.SOURCE_CONTINUE
        target = window.sign_in_window if scene.target == 'sign-in-window' else window
        settle = SETTLE_SECONDS * (3 if scene.target == 'sign-in-window' else 1)
        if target is None or time.monotonic() - (self.ready_since or 0) < settle:
            return GLib.SOURCE_CONTINUE
        path = os.path.join(self.out_dir, f'{scene.name}{self.suffix}.png')
        try:
            ok = capture_widget(target, path)
        except Exception as exc:  # keep going; report at the end
            log.warning('capturing %s failed: %s', scene.name, exc)
            ok = False
        (self.saved if ok else self.failed).append(scene.name)
        if ok:
            print(f'  {path}', flush=True)
        GLib.idle_add(self._next)
        return GLib.SOURCE_REMOVE
