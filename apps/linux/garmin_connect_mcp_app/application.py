"""Adw.Application: actions, keyboard shortcuts, styles and the window (or a test driver)."""
from __future__ import annotations

import importlib
import logging
import os
import signal
from typing import Any

import gi

gi.require_version('Gtk', '4.0')
gi.require_version('Adw', '1')
from gi.repository import Adw, Gdk, Gio, GLib, Gtk  # noqa: E402

from . import APP_ID, config  # noqa: E402
from .config import APP_NAME, DEVELOPER, HELP_URL, ISSUES_URL, PACKAGE_DIR, REPO_URL, app_version  # noqa: E402
from .engine import EngineClient  # noqa: E402

log = logging.getLogger(__name__)

MIN_ADW = (1, 4)


class StyleLoader:
    """style.css always; style-dark.css / style-hc.css follow the system appearance."""

    def __init__(self) -> None:
        self.display = Gdk.Display.get_default()
        self.providers: dict[str, Gtk.CssProvider] = {}
        for name in ('style', 'style-dark', 'style-hc'):
            provider = Gtk.CssProvider()
            provider.load_from_path(str(PACKAGE_DIR / f'{name}.css'))
            self.providers[name] = provider
        self.active: set[str] = set()
        self._set('style', True)
        manager = Adw.StyleManager.get_default()
        manager.connect('notify::dark', self.update)
        manager.connect('notify::high-contrast', self.update)
        self.update()

    def _set(self, name: str, on: bool) -> None:
        if on and name not in self.active:
            Gtk.StyleContext.add_provider_for_display(self.display, self.providers[name],
                                                      Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
            self.active.add(name)
        elif not on and name in self.active:
            Gtk.StyleContext.remove_provider_for_display(self.display, self.providers[name])
            self.active.discard(name)

    def update(self, *_: Any) -> None:
        manager = Adw.StyleManager.get_default()
        self._set('style-dark', manager.get_dark())
        self._set('style-hc', manager.get_high_contrast())


class GarminApp(Adw.Application):
    def __init__(self, *, screenshot_dir: str | None = None, autotest: str | None = None):
        flags = getattr(Gio.ApplicationFlags, 'DEFAULT_FLAGS', Gio.ApplicationFlags.FLAGS_NONE)
        if screenshot_dir or autotest:
            flags |= Gio.ApplicationFlags.NON_UNIQUE
        super().__init__(application_id=APP_ID, flags=flags)
        self.screenshot_dir = screenshot_dir
        self.autotest = autotest
        self.exit_code = 0
        self.window: Any = None
        self.engine: EngineClient | None = None
        self.styles: StyleLoader | None = None

    def do_startup(self) -> None:
        Adw.Application.do_startup(self)
        GLib.set_application_name(APP_NAME)
        Gtk.Window.set_default_icon_name(APP_ID)
        display = Gdk.Display.get_default()
        if display is not None:
            # icons/hicolor/scalable/actions/gcm-*-symbolic.svg (a theme layout, so they recolour).
            Gtk.IconTheme.get_for_display(display).add_search_path(str(config.ICONS_DIR))
        self.styles = StyleLoader()
        for name, callback, accels in (
            ('quit', lambda *_: self.quit(), ['<Control>q']),
            ('about', lambda *_: self.show_about(), []),
            ('help', lambda *_: self._open_help(), ['F1']),
            ('check-updates', lambda *_: self.window and self.window.updates.check_now(force=True, manual=True), []),
        ):
            action = Gio.SimpleAction.new(name, None)
            action.connect('activate', callback)
            self.add_action(action)
            if accels:
                self.set_accels_for_action(f'app.{name}', accels)
        self.set_accels_for_action('window.close', ['<Control>w'])
        GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGINT, lambda *_: self.quit() or GLib.SOURCE_REMOVE)
        GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGTERM, lambda *_: self.quit() or GLib.SOURCE_REMOVE)

    def do_activate(self) -> None:
        if self.window is not None:
            self.window.present()
            return
        if self.screenshot_dir:
            from .screenshots import ScreenshotRunner

            only = [name for name in (os.environ.get('GARMIN_MCP_UI_SCREENSHOT_ONLY') or '').split(',') if name]
            self.hold()
            ScreenshotRunner(self, self.screenshot_dir, only).start()
            return
        from .window import MainWindow

        self.engine = EngineClient()
        self.window = MainWindow(self, self.engine, autotest=self.autotest)
        self.window.present()
        self.window.start()
        if self.autotest:
            from .autotest import AutotestRunner

            out = (os.environ.get('GARMIN_MCP_UI_AUTOTEST_OUT') or '').strip() or None
            AutotestRunner(self, self.window, self.autotest, out).start()

    def do_shutdown(self) -> None:
        if self.engine is not None:
            self.engine.close()
        Adw.Application.do_shutdown(self)

    def _open_help(self) -> None:
        from .widgets import open_uri

        open_uri(self.get_active_window(), HELP_URL)

    def show_about(self) -> None:
        from .widgets import has_icon

        parent = self.get_active_window()
        properties = dict(application_name=APP_NAME, application_icon=APP_ID if has_icon(APP_ID) else 'help-about-symbolic',
                          developer_name=DEVELOPER, version=app_version(), website=REPO_URL, issue_url=ISSUES_URL,
                          license_type=Gtk.License.MIT_X11, copyright=f'© 2026 {DEVELOPER}',
                          comments='Use your Garmin Connect data in Claude and other AI apps.\n\n'
                                   'Unofficial app · not affiliated with Garmin.')
        if hasattr(Adw, 'AboutDialog'):
            Adw.AboutDialog(**properties).present(parent)
        else:
            Adw.AboutWindow(transient_for=parent, **properties).present()


def check_versions() -> str | None:
    """A message when the installed libraries are too old or missing, else None."""
    if (Adw.get_major_version(), Adw.get_minor_version()) < MIN_ADW:
        return f'{APP_NAME} needs libadwaita {MIN_ADW[0]}.{MIN_ADW[1]} or newer.'
    try:
        gi.require_version('WebKit', '6.0')
    except ValueError:
        return f'{APP_NAME} needs WebKitGTK 6.0 (gir1.2-webkit-6.0 or webkitgtk6.0).'
    return None


def run(argv0: str, *, screenshot_dir: str | None, autotest: str | None) -> int:
    problem = check_versions()
    if problem:
        log.error(problem)
        return 1
    # Load every module now: after an in-place package update, later imports would mix versions.
    importlib.import_module(f'{__package__}.window')

    app = GarminApp(screenshot_dir=screenshot_dir, autotest=autotest)
    status = app.run([argv0])
    return app.exit_code or status
