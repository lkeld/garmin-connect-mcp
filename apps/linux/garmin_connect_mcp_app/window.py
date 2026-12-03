"""The single app window: loading → onboarding wizard or main view, plus updates and sign-in."""
from __future__ import annotations

import logging
import subprocess
from typing import Any, Callable

from gi.repository import Adw, Gio, GLib, Gtk

from . import clientapps, models, updates
from .background import BackgroundAgent
from .client_flow import relaunch
from .config import APP_NAME
from .dashboard import DashboardView
from .engine import EngineError, run_in_background
from .onboarding import OnboardingView
from .signin import SignInWindow, clear_web_data
from .widgets import message, spinner, toast

log = logging.getLogger(__name__)


class UpdateController:
    """GTK glue for updates.UpdateFlow: timers (launch + every 6 h), the banner, toasts and dialogs."""

    def __init__(self, window: 'MainWindow'):
        self.window = window
        self.flow = updates.UpdateFlow(window.engine, background=lambda work, done: run_in_background(work, done),
                                       on_change=self._on_change, notify=self._notify)
        self._first_id = 0
        self._periodic_id = 0

    @property
    def state(self) -> updates.BannerState | None:
        return self.flow.state

    def start(self) -> None:
        self.stop()
        self._first_id = GLib.timeout_add_seconds(updates.FIRST_CHECK_DELAY_SECONDS, self._first_check)
        self._periodic_id = GLib.timeout_add_seconds(updates.CHECK_INTERVAL_SECONDS, self._periodic_check)

    def stop(self) -> None:
        for timer in (self._first_id, self._periodic_id):
            if timer:
                GLib.source_remove(timer)
        self._first_id = self._periodic_id = 0

    def _first_check(self) -> bool:
        self._first_id = 0
        self.flow.check_now(force=False)   # reuses a check from the last 6 h (the engine caches it)
        return GLib.SOURCE_REMOVE

    def _periodic_check(self) -> bool:
        self.flow.check_now(force=True)
        return GLib.SOURCE_CONTINUE

    def check_now(self, *, force: bool, manual: bool) -> None:
        self.flow.check_now(force=force, manual=manual)

    def on_banner_button(self) -> None:
        self.flow.on_banner_button()

    def apply(self) -> None:
        self._on_change(self.flow.state)

    def _on_change(self, state: updates.BannerState | None) -> None:
        if self.window.dashboard is not None:
            self.window.dashboard.set_banner(state)

    def _notify(self, kind: str, title: str, text: str) -> None:
        if kind == 'toast':
            toast(self.window, text)
        elif kind == 'restart':
            self.restart()
        else:
            message(self.window, title, text)

    def restart(self) -> None:
        try:
            subprocess.Popen(updates.restart_argv(), stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL, start_new_session=True, close_fds=True)
        except OSError:
            message(self.window, "Couldn't restart", f'Close {APP_NAME} and open it again.')
            return
        self.window.get_application().quit()


class MainWindow(Adw.ApplicationWindow):
    def __init__(self, app: Adw.Application, engine: Any, *, sample: bool = False, autotest: str | None = None):
        super().__init__(application=app, title=APP_NAME, icon_name=app.get_application_id())
        self.set_default_size(640, 780)
        self.set_size_request(560, 640)
        self.engine = engine
        self.sample = sample
        self.autotest = autotest
        self.status: dict[str, Any] | None = None
        self.onboarding: OnboardingView | None = None
        self.dashboard: DashboardView | None = None
        self.sign_in_window: SignInWindow | None = None
        self._started = False
        self.updates = UpdateController(self)

        self.toasts = Adw.ToastOverlay()
        self.stack = Gtk.Stack(transition_type=Gtk.StackTransitionType.CROSSFADE)
        self.toasts.set_child(self.stack)
        self.set_content(self.toasts)
        self.stack.add_named(self._loading_view(), 'loading')
        self.stack.add_named(self._error_view(), 'error')

        for name, callback in (('open-data-folder', lambda: self.dashboard and self.dashboard.open_data_folder()),
                               ('copy-diagnostics', lambda: self.dashboard and self.dashboard.copy_diagnostics())):
            action = Gio.SimpleAction.new(name, None)
            action.connect('activate', lambda _action, _param, cb=callback: cb())
            self.add_action(action)
        self.connect('close-request', self._on_close)
        self.connect('notify::is-active', self._on_active_changed)

    # -- views ------------------------------------------------------------------------------
    def _loading_view(self) -> Gtk.Widget:
        toolbar = Adw.ToolbarView()
        header = Adw.HeaderBar()
        header.set_show_title(False)
        toolbar.add_top_bar(header)
        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12, valign=Gtk.Align.CENTER, halign=Gtk.Align.CENTER)
        box.append(spinner(32))
        toolbar.set_content(box)
        return toolbar

    def _error_view(self) -> Gtk.Widget:
        toolbar = Adw.ToolbarView()
        toolbar.add_top_bar(Adw.HeaderBar())
        self.error_page = Adw.StatusPage(icon_name='dialog-warning-symbolic', title='Something went wrong')
        retry = Gtk.Button(label='Try Again', halign=Gtk.Align.CENTER, css_classes=['pill', 'suggested-action'])
        retry.connect('clicked', lambda *_: self.start())
        self.error_page.set_child(retry)
        toolbar.set_content(self.error_page)
        return toolbar

    def start(self) -> None:
        self.stack.set_visible_child_name('loading')
        self.engine.call('status', None, self._on_status)

    def _on_status(self, status: Any, error: EngineError | None) -> None:
        if error is not None:
            self.error_page.set_description(GLib.markup_escape_text(error.message))
            self.stack.set_visible_child_name('error')
            return
        self.status = status
        if models.onboarding_needed(status):
            self.show_onboarding(models.onboarding_start(status))
        else:
            self.show_main()
        if not self._started:
            self._started = True
            # Re-point AI-app entries at this engine (moved or updated app); silent by design.
            self.engine.call('repair-clients', None, self._on_repaired)
            if not self.sample:
                self.updates.start()

    def _on_repaired(self, result: Any, error: EngineError | None) -> None:
        if error is None and isinstance(result, dict) and result.get('repaired'):
            log.info('repaired %d AI app entries', len(result['repaired']))
            if self.dashboard is not None and self.stack.get_visible_child_name() == 'main':
                self.dashboard.load_clients()

    def show_onboarding(self, start: str = 'welcome') -> None:
        if self.onboarding is None:
            self.onboarding = OnboardingView(self)
            self.stack.add_named(self.onboarding, 'onboarding')
        self.onboarding.begin(self.status, start)
        self.set_title('Welcome')
        self.stack.set_visible_child_name('onboarding')

    def show_main(self) -> None:
        if self.dashboard is None:
            self.dashboard = DashboardView(self)
            self.stack.add_named(self.dashboard, 'main')
        self.set_title(APP_NAME)
        self.dashboard.load(self.status)
        self.updates.apply()
        self.stack.set_visible_child_name('main')
        self.check_background()

    # -- background agent and "restart to finish updating" ----------------------------------
    def check_background(self) -> None:
        """Turn the keep-alive timer on (unless switched off) and look for AI apps still running the
        pre-update helper. Blocking checks run off the UI thread."""
        if self.sample:
            extras = getattr(self.engine, 'extras', {})
            self._background_checked((extras.get('background', (True, True)), extras.get('stale', False),
                                      extras.get('claude', False)), None)
            return
        engine_path = getattr(self.engine, 'path', None) or ''

        def work() -> Any:
            agent = BackgroundAgent()
            on = agent.ensure_registered()
            return ((agent.available(), on), bool(engine_path and clientapps.stale_engines(engine_path)),
                    clientapps.is_running('claude-desktop'))

        run_in_background(work, self._background_checked)

    def _background_checked(self, result: Any, error: Exception | None) -> None:
        if error is not None or result is None or self.dashboard is None:
            log.info('background checks failed: %s', error)
            return
        (available, on), stale, claude = result
        self.dashboard.set_background(available, on)
        self.dashboard.set_finish_update(stale, claude)

    def set_background_agent(self, on: bool) -> None:
        def done(now_on: Any, error: Exception | None) -> None:
            if self.dashboard is None:
                return
            if error is not None:
                toast(self, "Couldn't change the background setting")
                now_on = not on
            self.dashboard.set_background(True, bool(now_on))
            if bool(now_on) != on and error is None:
                toast(self, "Couldn't change the background setting")

        run_in_background(lambda: BackgroundAgent().set_on(on), done)

    def restart_claude_to_finish_update(self) -> None:
        """Quit Claude politely and open it again, so it starts the updated Garmin helper."""
        if self.dashboard is None:
            return
        self.dashboard.set_finish_update(True, True, busy=True)

        def work() -> Any:
            last_seen = clientapps.quit_app('claude-desktop')
            return last_seen

        def quit_done(last_seen: Any, error: Exception | None) -> None:
            if error is not None:
                message(self, "Claude didn't quit", str(error) if isinstance(error, clientapps.RestartError)
                        else models.CLAUDE_STILL_RUNNING)
                self.check_background()
                return
            if last_seen is not None and relaunch('claude-desktop', last_seen):
                toast(self, 'Claude restarted with the updated Garmin helper')
            elif last_seen is not None:
                toast(self, "Couldn't open Claude again. Open it from your apps.")
            # Claude's old helpers exit once it has quit; look again when they are gone.
            GLib.timeout_add_seconds(3, lambda: self.check_background() or GLib.SOURCE_REMOVE)

        run_in_background(work, quit_done)

    def _on_active_changed(self, *_: Any) -> None:
        # Coming back to the app (perhaps after restarting an AI app): refresh the "finish updating" card.
        if (self.is_active() and self.dashboard is not None and not self.sample
                and self.stack.get_visible_child_name() == 'main' and self.dashboard.finish_group.get_visible()):
            self.check_background()

    def finish_onboarding(self) -> None:
        def done(status: Any, error: EngineError | None) -> None:
            if error is None:
                self.status = status
            self.show_main()

        self.engine.call('status', None, done)

    def refresh_status(self, callback: Callable[[], None] | None = None) -> None:
        def done(status: Any, error: EngineError | None) -> None:
            if error is None:
                self.status = status
                if self.dashboard is not None and self.stack.get_visible_child_name() == 'main':
                    self.dashboard.set_status(status)
            if callback is not None:
                callback()

        self.engine.call('status', None, done)

    # -- sign-in ----------------------------------------------------------------------------
    def open_sign_in_window(self, region: str, on_ticket: Callable[[str, str | None], None],
                            on_cancel: Callable[[], None],
                            on_use_password: Callable[[], None] | None = None) -> SignInWindow:
        if self.sign_in_window is not None and not self.sign_in_window.finished:
            self.sign_in_window.present()
            return self.sign_in_window
        self.sign_in_window = SignInWindow(self, self.engine, region, on_ticket, on_cancel,
                                           on_use_password=on_use_password, autotest=self.autotest)
        self.sign_in_window.present()
        return self.sign_in_window

    def sign_in_again(self) -> None:
        """Main window "Sign In Again": Garmin's page, same region, then refresh the account card."""
        region = models.account_region(self.status)

        def on_ticket(ticket: str, service_url: str | None) -> None:
            payload = {'ticket': ticket, 'region': region}
            if service_url:
                payload['serviceUrl'] = service_url
            button = self.dashboard.account.sign_in if self.dashboard else None
            if button is not None:
                button.set_sensitive(False)

            def done(result: Any, error: EngineError | None) -> None:
                if button is not None:
                    button.set_sensitive(True)
                if error is not None:
                    message(self, "Couldn't sign in", error.message)
                    return
                toast(self, models.signed_in_text((result or {}).get('account')))
                self.refresh_status()

            self.engine.call('login-ticket', payload, done)

        def on_use_password() -> None:
            # Garmin's page can't open here: continue in the wizard's email sign-in.
            self.show_onboarding('sign-in')
            if self.onboarding is not None:
                self.onboarding.sign_in.show_password_form()
                self.onboarding.sign_in.show_error(models.SIGN_IN_WEB_UNAVAILABLE, None)

        self.open_sign_in_window(region, on_ticket, lambda: None, on_use_password)

    def sign_out(self) -> None:
        def done(result: Any, error: EngineError | None) -> None:
            if error is not None:
                message(self, "Couldn't sign out", error.message)
                return
            if not self.sample:
                clear_web_data()

            def after(status: Any, status_error: EngineError | None) -> None:
                self.status = status if status_error is None else self.status
                self.show_onboarding('sign-in')

            self.engine.call('status', None, after)

        self.engine.call('logout', None, done)

    def _on_close(self, *_: Any) -> bool:
        self.updates.stop()
        return False
