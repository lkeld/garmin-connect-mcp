"""Garmin's own sign-in page in a WebKitGTK 6 web view (docs/DESKTOP_APPS.md section 3).

Garmin's mobile sign-in page runs in "thick client" mode and posts events to a native handler
named `GMNEventHandler` (`window.webkit.messageHandlers.GMNEventHandler.postMessage(obj)`).
USER_AUTHENTICATED carries the service ticket, which the engine exchanges for tokens; the password
never passes through this app. Cookies live in a persistent, app-private WebKit network session
("trust this browser" survives restarts); signing out clears it.
"""
from __future__ import annotations

import json
import logging
import os
import shutil
import subprocess
from typing import Any, Callable

import gi

gi.require_version('WebKit', '6.0')
from gi.repository import Adw, GLib, Gtk, WebKit  # noqa: E402

from . import config, signin_policy  # noqa: E402
from .engine import EngineError, run_in_background  # noqa: E402
from .widgets import capture_widget, esc, label, open_uri, spinner  # noqa: E402

log = logging.getLogger(__name__)

LOAD_TIMEOUT_SECONDS = 30
_session: WebKit.NetworkSession | None = None
_sandbox_problem: str | None | bool = False   # False = not probed yet


def network_session() -> WebKit.NetworkSession:
    global _session
    if _session is None:
        data, cache = config.web_data_dirs()
        for directory in (data, cache):
            directory.mkdir(parents=True, exist_ok=True)
            os.chmod(directory, 0o700)
        _session = WebKit.NetworkSession.new(str(data), str(cache))
        # WebKit keeps cookies in memory unless told where to store them.
        cookies = _session.get_cookie_manager()
        cookies.set_persistent_storage(str(data / 'cookies.sqlite'), WebKit.CookiePersistentStorage.SQLITE)
        cookies.set_accept_policy(WebKit.CookieAcceptPolicy.NO_THIRD_PARTY)
    return _session


def clear_web_data() -> None:
    """Forget Garmin's cookies and "trust this browser" (Sign Out)."""
    if _session is not None:
        _session.get_website_data_manager().clear(WebKit.WebsiteDataTypes.ALL, 0, None, None)
        return
    for directory in config.web_data_dirs():
        shutil.rmtree(directory, ignore_errors=True)


def sandbox_problem() -> str | None:
    """Why WebKit's bubblewrap sandbox can't start here, or None. Without the sandbox WebKitGTK
    aborts the whole process, so the window offers email sign-in instead. Blocking: run off the UI
    thread. Probed once per run."""
    global _sandbox_problem
    if _sandbox_problem is not False:
        return _sandbox_problem  # type: ignore[return-value]
    problem: str | None = None
    if not (os.environ.get('WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS') or os.path.exists('/.flatpak-info')):
        bwrap = shutil.which('bwrap')
        true = shutil.which('true') or '/bin/true'
        if bwrap:
            try:
                result = subprocess.run([bwrap, '--ro-bind', '/', '/', '--dev', '/dev', '--unshare-pid', '--unshare-ipc',
                                         '--unshare-uts', '--die-with-parent', true],
                                        stdin=subprocess.DEVNULL, capture_output=True, timeout=10)
                if result.returncode != 0:
                    problem = result.stderr.decode('utf-8', 'replace').strip()[-300:] or f'exit {result.returncode}'
            except (OSError, subprocess.TimeoutExpired) as exc:
                problem = str(exc)
    if problem:
        log.warning('WebKit sandbox unavailable: %s', problem)
    _sandbox_problem = problem
    return problem


AUTOTEST_SUBMIT = "document.getElementById('signin').click();"
AUTOTEST_WRONG = "document.getElementById('password').value='wrong';document.getElementById('signin').click();"
AUTOTEST_RIGHT = "document.getElementById('password').value='secret';document.getElementById('signin').click();"


class SignInWindow(Adw.Window):
    def __init__(self, parent: Gtk.Window, engine: Any, region: str, on_ticket: Callable[[str, str | None], None],
                 on_cancel: Callable[[], None], *, on_use_password: Callable[[], None] | None = None,
                 autotest: str | None = None):
        super().__init__(modal=True, transient_for=parent, destroy_with_parent=True, title='Sign in to Garmin',
                         default_width=460, default_height=700)
        self.set_size_request(360, 480)
        self.engine = engine
        self.region = region
        self.on_ticket = on_ticket
        self.on_cancel = on_cancel
        self.on_use_password = on_use_password
        self.autotest = autotest
        self.autotest_out = (os.environ.get('GARMIN_MCP_UI_AUTOTEST_OUT') or '').strip() or None
        self._autotest_step = 0
        self.config: dict[str, Any] = {}
        self.webview: WebKit.WebView | None = None
        self.finished = False
        self.committed = False
        self._timeout_id = 0
        self._pending: dict[str, Any] = {}

        toolbar = Adw.ToolbarView()
        header = Adw.HeaderBar(show_end_title_buttons=False, show_start_title_buttons=False)
        self.title_widget = Adw.WindowTitle(title='Sign in to Garmin')
        header.set_title_widget(self.title_widget)
        cancel = Gtk.Button(label='Cancel')
        cancel.connect('clicked', lambda *_: self.cancel())
        header.pack_start(cancel)
        self.reload_button = Gtk.Button(icon_name='view-refresh-symbolic', tooltip_text='Reload', sensitive=False)
        self.reload_button.connect('clicked', lambda *_: self.load())
        header.pack_end(self.reload_button)
        toolbar.add_top_bar(header)
        # In a plain box, not the top bars (see DashboardView: wrapped banners overlap on libadwaita < 1.7).
        self.banner = Adw.Banner(revealed=False, use_markup=True)
        self.banner.connect('button-clicked', lambda banner: banner.set_revealed(False))

        self.stack = Gtk.Stack(transition_type=Gtk.StackTransitionType.CROSSFADE)
        loading = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12, valign=Gtk.Align.CENTER,
                          halign=Gtk.Align.CENTER)
        loading.append(spinner(32))
        loading.append(label('Opening Garmin sign-in…', 'dim-label'))
        self.stack.add_named(loading, 'loading')
        self.overlay = Gtk.Overlay()
        self.progress = Gtk.ProgressBar(css_classes=['osd'], valign=Gtk.Align.START, visible=False)
        self.overlay.add_overlay(self.progress)
        self.stack.add_named(self.overlay, 'web')
        self.error_page = Adw.StatusPage(icon_name='network-offline-symbolic')
        actions = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12, halign=Gtk.Align.CENTER)
        self.retry_button = Gtk.Button(label='Try Again', css_classes=['pill', 'suggested-action'])
        self.retry_button.connect('clicked', lambda *_: self.retry())
        self.password_button = Gtk.Button(label='Sign In with Email Instead', css_classes=['pill'], visible=False)
        self.password_button.connect('clicked', lambda *_: self.use_password())
        actions.append(self.retry_button)
        actions.append(self.password_button)
        self.error_page.set_child(actions)
        self.stack.add_named(self.error_page, 'error')
        self.stack.set_vexpand(True)
        content = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
        content.append(self.banner)
        content.append(self.stack)
        toolbar.set_content(content)
        self.set_content(toolbar)

        shortcuts = Gtk.ShortcutController()
        shortcuts.add_shortcut(Gtk.Shortcut.new(Gtk.ShortcutTrigger.parse_string('Escape'),
                                                Gtk.CallbackAction.new(lambda *_: self.cancel() or True)))
        self.add_controller(shortcuts)
        self.connect('close-request', self._on_close_request)
        self._prepare()

    # -- setup ------------------------------------------------------------------------------
    def _prepare(self) -> None:
        """`sso-config` and the sandbox probe run side by side off the UI thread."""
        self._pending = {}
        self.stack.set_visible_child_name('loading')

        def got(key: str, value: Any) -> None:
            self._pending[key] = value
            if len(self._pending) == 2 and not self.finished:
                self._ready(*self._pending['config'], self._pending['sandbox'])

        self.engine.call('sso-config', {'region': self.region}, lambda result, error: got('config', (result, error)))
        if self.webview is not None or getattr(self.engine, 'sample', False):
            got('sandbox', None)
        else:
            run_in_background(sandbox_problem, lambda problem, _error: got('sandbox', problem))

    def _ready(self, result: Any, error: EngineError | None, sandbox: str | None) -> None:
        if error is not None or not isinstance(result, dict) or not result.get('signInUrl'):
            self.show_error("Couldn't start sign-in", error.message if error else 'Please try again.')
            return
        if sandbox:
            self.show_error("Garmin's sign-in page can't open here",
                            "This computer doesn't allow the secure web view Garmin's page needs.",
                            retry=False, offer_password=True)
            return
        self.config = result
        if self.webview is None:
            self._create_webview()
        self.load()

    def _create_webview(self) -> None:
        handler = str(self.config.get('messageHandlerName') or 'GMNEventHandler')
        self.content_manager = WebKit.UserContentManager()
        self.content_manager.connect(f'script-message-received::{handler}', self._on_message)
        self.content_manager.register_script_message_handler(handler, None)
        webview = WebKit.WebView(network_session=network_session(), user_content_manager=self.content_manager)
        settings = webview.get_settings()
        settings.set_enable_developer_extras(bool(os.environ.get('GARMIN_MCP_APP_DEBUG')))
        settings.set_javascript_can_open_windows_automatically(False)
        settings.set_enable_back_forward_navigation_gestures(False)
        webview.set_vexpand(True)
        webview.set_hexpand(True)
        webview.connect('decide-policy', self._on_decide_policy)
        webview.connect('load-changed', self._on_load_changed)
        webview.connect('load-failed', self._on_load_failed)
        webview.connect('load-failed-with-tls-errors', self._on_tls_error)
        webview.connect('notify::estimated-load-progress', self._on_progress)
        webview.connect('web-process-terminated', self._on_crashed)
        webview.connect('permission-request', self._on_permission_request)
        webview.connect('context-menu', self._on_context_menu)
        self.overlay.set_child(webview)
        self.webview = webview

    @property
    def allowed_hosts(self) -> list[str]:
        return [str(host) for host in self.config.get('allowedHosts') or []]

    # -- loading ----------------------------------------------------------------------------
    def load(self) -> None:
        if self.webview is None or self.finished:
            return
        self.committed = False
        self.banner.set_revealed(False)
        self.stack.set_visible_child_name('loading')
        self.webview.load_uri(str(self.config['signInUrl']))
        self._arm_timeout()

    def retry(self) -> None:
        if self.webview is None:
            self._prepare()
        else:
            self.load()

    def use_password(self) -> None:
        callback = self.on_use_password
        self.on_cancel = lambda: None
        self.cancel()
        if callback is not None:
            GLib.idle_add(lambda: callback() and False)

    def _arm_timeout(self) -> None:
        self._disarm_timeout()
        self._timeout_id = GLib.timeout_add_seconds(LOAD_TIMEOUT_SECONDS, self._on_timeout)

    def _disarm_timeout(self) -> None:
        if self._timeout_id:
            GLib.source_remove(self._timeout_id)
            self._timeout_id = 0

    def _on_timeout(self) -> bool:
        self._timeout_id = 0
        if not self.committed and self.webview is not None:
            self.webview.stop_loading()
            self.show_offline()
        return GLib.SOURCE_REMOVE

    def show_offline(self) -> None:
        self.show_error("Couldn't reach Garmin", 'Check your connection.')

    def show_error(self, title: str, description: str, *, retry: bool = True, offer_password: bool = False) -> None:
        self._disarm_timeout()
        self.progress.set_visible(False)
        self.error_page.set_title(title)                 # plain text
        self.error_page.set_description(esc(description))  # markup
        self.retry_button.set_visible(retry)
        self.password_button.set_visible(offer_password and self.on_use_password is not None)
        if offer_password and self.on_use_password is not None:
            self.password_button.add_css_class('suggested-action')
        self.stack.set_visible_child_name('error')
        self.reload_button.set_sensitive(False)

    def _on_progress(self, webview: WebKit.WebView, _pspec: Any) -> None:
        fraction = webview.get_estimated_load_progress()
        self.progress.set_fraction(fraction)
        self.progress.set_visible(0 < fraction < 1)

    def _on_load_changed(self, webview: WebKit.WebView, event: WebKit.LoadEvent) -> None:
        uri = webview.get_uri()
        if event in (WebKit.LoadEvent.STARTED, WebKit.LoadEvent.REDIRECTED):
            ticket = signin_policy.ticket_from(uri or '', str(self.config.get('serviceUrl') or ''),
                                               str(self.config.get('ticketQueryParameter') or 'ticket'))
            if ticket:
                webview.stop_loading()
                self.finish(ticket, str(self.config.get('serviceUrl')))
                return
            if not signin_policy.main_frame_allowed(uri, self.allowed_hosts):
                # The top-level page tried to leave Garmin: show it in the browser instead.
                webview.stop_loading()
                if uri and uri.startswith(('https://', 'http://')):
                    open_uri(self, uri)
                return
        elif event == WebKit.LoadEvent.COMMITTED:
            self.committed = True
            self._disarm_timeout()
            self.stack.set_visible_child_name('web')
            self.reload_button.set_sensitive(True)
            try:
                host = GLib.Uri.parse(uri, GLib.UriFlags.NONE).get_host() if uri else None
            except GLib.Error:
                host = None
            self.title_widget.set_subtitle(host or '')
        elif event == WebKit.LoadEvent.FINISHED:
            self.progress.set_visible(False)
            self._autotest_on_load()

    def _on_load_failed(self, webview: WebKit.WebView, _event: Any, uri: str, error: GLib.Error) -> bool:
        if self.finished:
            return True
        if (error.matches(WebKit.network_error_quark(), WebKit.NetworkError.CANCELLED)
                or error.matches(WebKit.policy_error_quark(), WebKit.PolicyError.FRAME_LOAD_INTERRUPTED_BY_POLICY_CHANGE)):
            return True  # we stopped it (ticket fallback, external link) or the user navigated
        log.info('sign-in page failed to load: %s', error.message)
        self.show_offline()
        return True

    def _on_tls_error(self, *_: Any) -> bool:
        self.show_error("Couldn't reach Garmin securely", 'Check your connection and the date and time on this computer.')
        return True

    def _on_crashed(self, *_: Any) -> None:
        if not self.finished:
            self.show_error('The sign-in page stopped working', 'Try again.')

    @staticmethod
    def _on_permission_request(_webview: WebKit.WebView, request: Any) -> bool:
        request.deny()
        return True

    @staticmethod
    def _on_context_menu(_webview: WebKit.WebView, _menu: Any, hit: Any) -> bool:
        # Copy/paste in form fields only; no "open in new window", downloads or inspector.
        return not hit.context_is_editable()

    # -- navigation policy ------------------------------------------------------------------
    def _on_decide_policy(self, webview: WebKit.WebView, decision: Any, kind: WebKit.PolicyDecisionType) -> bool:
        if kind in (WebKit.PolicyDecisionType.NAVIGATION_ACTION, WebKit.PolicyDecisionType.NEW_WINDOW_ACTION):
            action = decision.get_navigation_action()
            uri = action.get_request().get_uri() or ''
            user = bool(action.is_user_gesture()) or action.get_navigation_type() == WebKit.NavigationType.LINK_CLICKED
            verdict = signin_policy.classify(
                uri, allowed_hosts=self.allowed_hosts, service_url=str(self.config.get('serviceUrl') or ''),
                ticket_parameter=str(self.config.get('ticketQueryParameter') or 'ticket'), user_initiated=user,
                new_window=kind == WebKit.PolicyDecisionType.NEW_WINDOW_ACTION)
            if verdict.kind == 'allow':
                decision.use()
                return True
            decision.ignore()
            if verdict.kind == 'ticket' and verdict.ticket:
                self.finish(verdict.ticket, verdict.service_url)
            elif verdict.kind == 'external':
                open_uri(self, uri)
            elif verdict.kind == 'load-here':
                GLib.idle_add(lambda: webview.load_uri(uri) and False)
            return True
        if kind == WebKit.PolicyDecisionType.RESPONSE and not decision.is_mime_type_supported():
            decision.ignore()  # no downloads from the sign-in window
            return True
        return False

    # -- the GMNEventHandler bridge ---------------------------------------------------------
    def _on_message(self, _manager: WebKit.UserContentManager, value: Any) -> None:
        try:
            raw: Any = value.to_string() if value.is_string() else json.loads(value.to_json(0) or 'null')
        except (ValueError, TypeError):
            return
        event = signin_policy.parse_event(raw)
        if event is None:
            return
        kind = event['eventType']
        log.debug('sign-in event %s', kind)  # never log event data (it carries the ticket)
        data = event['data']
        if kind == 'USER_AUTHENTICATED':
            ticket = data.get('serviceTicket')
            service = data.get('serviceUrl') or self.config.get('serviceUrl')
            if signin_policy.valid_ticket(ticket):
                self.finish(str(ticket), str(service) if service else None)
            else:
                self.show_banner("Garmin didn't finish signing you in. Please try again.", 'OK')
        elif kind == 'COMMUNICATION':
            communication = signin_policy.communication_of(event)
            if communication:
                self.show_banner(*communication)
                self._autotest_on_message()
        elif kind == 'USER_EXIT':
            self.cancel()
        elif kind == 'SESSION_EXPIRED':
            self.load()

    def show_banner(self, text: str, button: str) -> None:
        self.banner.set_title(esc(text))
        self.banner.set_button_label(button)
        self.banner.set_revealed(True)

    # -- finishing --------------------------------------------------------------------------
    def finish(self, ticket: str, service_url: str | None) -> None:
        if self.finished:
            return
        self.finished = True
        self._teardown()
        self.close()
        GLib.idle_add(lambda: self.on_ticket(ticket, service_url) and False)

    def cancel(self) -> None:
        if self.finished:
            return
        self.finished = True
        self._teardown()
        self.close()
        callback = self.on_cancel
        GLib.idle_add(lambda: callback() and False)

    def _on_close_request(self, *_: Any) -> bool:
        if not self.finished:
            self.finished = True
            self._teardown()
            callback = self.on_cancel
            GLib.idle_add(lambda: callback() and False)
        return False

    def _teardown(self) -> None:
        self._disarm_timeout()
        if self.webview is not None:
            self.webview.stop_loading()

    # -- unattended UI test hooks (GARMIN_MCP_UI_AUTOTEST) ----------------------------------
    def _autotest_capture(self, name: str) -> None:
        if self.autotest_out:
            capture_widget(self, os.path.join(self.autotest_out, name))

    def _run_js(self, script: str) -> None:
        if self.webview is not None:
            self.webview.evaluate_javascript(script, -1, None, None, None, None, None)

    def _autotest_on_load(self) -> None:
        if self._autotest_step or self.autotest not in ('signin', 'signin-error', 'full'):
            return
        self._autotest_step = 1

        def submit() -> bool:
            self._autotest_capture('signin-window.png')
            self._run_js(AUTOTEST_WRONG if self.autotest == 'signin-error' else AUTOTEST_SUBMIT)
            return GLib.SOURCE_REMOVE

        GLib.timeout_add(1200, submit)

    def _autotest_on_message(self) -> None:
        if self.autotest != 'signin-error' or self._autotest_step != 1:
            return
        self._autotest_step = 2

        def retry() -> bool:
            self._autotest_capture('signin-window-communication.png')
            self._run_js(AUTOTEST_RIGHT)
            return GLib.SOURCE_REMOVE

        GLib.timeout_add(1000, retry)
