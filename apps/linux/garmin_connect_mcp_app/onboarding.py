"""First-run wizard: Welcome → Sign in → Permissions → Connect apps → You're all set."""
from __future__ import annotations

import logging
from typing import Any

from gi.repository import Adw, GLib, Gtk

from . import models
from .client_flow import ClientActions
from .config import GET_CLAUDE_URL
from .engine import EngineError
from .widgets import (ClientRow, InlineError, OtherAppsRow, PermissionChooser, SignedInCard, StepDots, copy_text,
                      esc, feature_row, label, open_uri, prompt_chips, set_app_icon, spinner)

log = logging.getLogger(__name__)

AUTO_ADVANCE_MS = 1100
STEPS = {'sign-in': 1, 'permissions': 2, 'apps': 3, 'success': 4}
ORDER = ['welcome', 'sign-in', 'permissions', 'apps', 'success']


class WizardPage(Adw.NavigationPage):
    """Header (Back + step dots), a centred status page body that starts with an inline error, and a
    bottom bar whose right side holds the page's single primary button."""

    def __init__(self, view: 'OnboardingView', tag: str, title: str, primary: str, *, clamp: int = 420):
        super().__init__(title=title, tag=tag)
        self.view = view
        toolbar = Adw.ToolbarView()
        header = Adw.HeaderBar()
        if tag in STEPS:
            header.set_title_widget(StepDots(STEPS[tag]))
        else:
            header.set_show_title(False)
        toolbar.add_top_bar(header)
        self.status = Adw.StatusPage(css_classes=['wizard-page', f'{tag}-page'], vexpand=True)
        self.body = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=18)
        self.error = InlineError(self.on_error_button)
        self.body.append(self.error)
        self.status.set_child(Adw.Clamp(maximum_size=clamp, tightening_threshold=clamp - 40, child=self.body))
        toolbar.set_content(self.status)
        bar = Gtk.Box(spacing=12, css_classes=['wizard-bar'])
        self.bar_start = Gtk.Box(spacing=8, hexpand=True, valign=Gtk.Align.CENTER)
        bar.append(self.bar_start)
        self.primary = Gtk.Button(label=primary, css_classes=['suggested-action', 'pill', 'wizard-primary'],
                                  valign=Gtk.Align.CENTER)
        self.primary.connect('clicked', lambda *_: self.on_primary())
        bar.append(self.primary)
        toolbar.add_bottom_bar(bar)
        self.set_child(toolbar)
        self.connect('shown', lambda *_: self.on_shown())

    @property
    def window(self) -> Any:
        return self.view.window

    @property
    def engine(self) -> Any:
        return self.view.window.engine

    def set_header(self, title: str, description: str | None = None) -> None:
        self.status.set_title(title)                                  # plain text
        self.status.set_description(esc(description) if description else None)  # markup

    def set_primary(self, text: str, *, suggested: bool = True, sensitive: bool = True) -> None:
        self.primary.set_label(text)
        if suggested:
            self.primary.add_css_class('suggested-action')
        else:
            self.primary.remove_css_class('suggested-action')
        self.primary.set_sensitive(sensitive)

    def show_error(self, text: str, button: str | None = 'Try Again') -> None:
        self.error.show_message(text, button)

    def hide_error(self) -> None:
        self.error.clear()

    def on_error_button(self) -> None:
        self.hide_error()

    def on_primary(self) -> None:
        raise NotImplementedError

    def on_shown(self) -> None:
        if self.primary.get_sensitive():
            self.primary.grab_focus()


class WelcomePage(WizardPage):
    def __init__(self, view: 'OnboardingView'):
        super().__init__(view, 'welcome', 'Welcome', 'Get Started', clamp=400)
        self.set_header(models.WELCOME_TITLE, models.WELCOME_BODY)
        set_app_icon(self.status)
        features = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=20, margin_top=6)
        for icon, title, subtitle in models.WELCOME_FEATURES:
            features.append(feature_row(icon, title, subtitle))
        self.body.append(features)
        self.bar_start.append(label(models.FOOTNOTE, 'caption', 'dim-label', xalign=0, wrap=True))

    def on_primary(self) -> None:
        self.view.go('sign-in')


class SignInPage(WizardPage):
    """Sign in with Garmin's page (default), or with email/password (+ verification code)."""

    def __init__(self, view: 'OnboardingView'):
        super().__init__(view, 'sign-in', 'Sign In', 'Sign in with Garmin', clamp=400)
        self.state = 'web'
        self.mode = 'web'
        self.account: dict[str, Any] | None = None
        self.challenge: str | None = None
        self.mfa_method: str | None = None
        self.last_action: str | None = None
        self.error_action = models.ErrorAction('retry', 'Try Again')
        self.auto_advance = True
        self._advance_id = 0
        self._region_silent = False
        self.status.set_icon_name('avatar-default-symbolic')
        self.set_header(models.SIGN_IN_TITLE, models.SIGN_IN_BODY)

        self.stack = Gtk.Stack(transition_type=Gtk.StackTransitionType.CROSSFADE, vhomogeneous=False,
                               interpolate_size=True)
        self.body.append(self.stack)
        self.stack.add_named(Gtk.Box(), 'web')   # the primary button opens Garmin's page

        # Email and password
        password = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12)
        entries = Adw.PreferencesGroup()
        self.email = Adw.EntryRow(title='Email')
        self.email.set_input_purpose(Gtk.InputPurpose.EMAIL)
        self.email.connect('entry-activated', lambda *_: self.password.grab_focus())
        self.password = Adw.PasswordEntryRow(title='Password')
        self.password.connect('entry-activated', lambda *_: self.on_primary())
        entries.add(self.email)
        entries.add(self.password)
        password.append(entries)
        self.stack.add_named(password, 'password')

        # Verification code
        mfa = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12)
        self.mfa_prompt = label('', 'heading', wrap=True, justify=Gtk.Justification.CENTER)
        mfa.append(self.mfa_prompt)
        codes = Adw.PreferencesGroup()
        self.code = Adw.EntryRow(title='Verification code')
        self.code.set_input_purpose(Gtk.InputPurpose.DIGITS)
        self.code.connect('entry-activated', lambda *_: self.on_primary())
        codes.add(self.code)
        mfa.append(codes)
        self.stack.add_named(mfa, 'mfa')

        # Working
        busy = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12, margin_top=12, margin_bottom=12)
        busy.append(spinner(32))
        self.busy_label = label(models.SIGN_IN_BUSY, 'dim-label')
        busy.append(self.busy_label)
        self.stack.add_named(busy, 'busy')

        # Done
        self.card = SignedInCard()
        self.stack.add_named(self.card, 'done')

        # "Account region": International / China
        self.region_group = Adw.PreferencesGroup()
        self.region = Adw.ComboRow(title='Account region',
                                   model=Gtk.StringList.new([name for _, name in models.REGIONS]))
        self.region.connect('notify::selected', self._region_changed)
        self.region_group.add(self.region)
        self.body.append(self.region_group)

        self.switch = Gtk.Button(label='Sign in with email and password instead', halign=Gtk.Align.CENTER,
                                 css_classes=['flat', 'link-button'])
        self.switch.connect('clicked', lambda *_: self.toggle_mode())
        self.body.append(self.switch)
        self._apply()

    # -- state ------------------------------------------------------------------------------
    def reset(self, status: dict[str, Any] | None) -> None:
        self._cancel_advance()
        self.hide_error()
        self._region_silent = True
        self.region.set_selected(models.region_index(models.account_region(status)))
        self._region_silent = False
        self.password.set_text('')
        self.code.set_text('')
        if models.is_connected(status) and not models.needs_reauth(status):
            self.account = models.account_info(status)
            self.card.update(self.account)
            self._set_state('done')
        else:
            self.account = None
            self.mode = 'web'
            self._set_state('web')

    def _set_state(self, state: str) -> None:
        self.state = state
        self._apply()

    def _apply(self) -> None:
        state = self.state
        self.stack.set_visible_child_name(state)
        self.region_group.set_visible(state in {'web', 'password'})
        self.switch.set_visible(state in {'web', 'password', 'mfa'})
        self.switch.set_label({'web': 'Sign in with email and password instead',
                               'password': "Use Garmin's sign-in page instead",
                               'mfa': 'Start over'}.get(state, ''))
        password_mode = state in {'password', 'mfa'} or (state == 'busy' and self.mode == 'password')
        self.status.set_description(esc(models.SIGN_IN_PASSWORD_BODY if password_mode else models.SIGN_IN_BODY))
        labels = {'web': 'Sign in with Garmin', 'password': 'Sign In', 'mfa': 'Verify', 'done': 'Continue'}
        if state == 'busy':
            self.primary.set_sensitive(False)
        else:
            self.set_primary(labels[state])
        self.set_can_pop(state != 'busy')

    def toggle_mode(self) -> None:
        self.hide_error()
        if self.state == 'web':
            self.show_password_form()
            self.email.grab_focus()
        else:
            self.mode = 'web'
            self.challenge = None
            self._set_state('web')
            self.primary.grab_focus()

    @property
    def region_key(self) -> str:
        return models.region_at(self.region.get_selected())

    def _region_changed(self, *_: Any) -> None:
        if not self._region_silent:
            self.engine.call('set-settings', {'region': self.region_key}, None)

    # -- actions ----------------------------------------------------------------------------
    def on_primary(self) -> None:
        if self.state == 'web':
            self.start_web()
        elif self.state == 'password':
            self.submit_password()
        elif self.state == 'mfa':
            self.submit_mfa()
        elif self.state == 'done':
            self._cancel_advance()
            self.view.go('permissions')

    def start_web(self) -> None:
        self.hide_error()
        self.last_action = 'web'
        self.mode = 'web'
        region = self.region_key

        def on_ticket(ticket: str, service_url: str | None) -> None:
            self._busy()
            payload = {'ticket': ticket, 'region': region}
            if service_url:
                payload['serviceUrl'] = service_url
            self.engine.call('login-ticket', payload, self._signed_in)

        def on_cancel() -> None:
            self._set_state('web')
            self.primary.grab_focus()

        def on_use_password() -> None:
            self.show_password_form()
            self.show_error(models.SIGN_IN_WEB_UNAVAILABLE, None)
            self.email.grab_focus()

        self.window.open_sign_in_window(region, on_ticket, on_cancel, on_use_password)

    def submit_password(self) -> None:
        email, password = self.email.get_text().strip(), self.password.get_text()
        if not email or not password:
            self.show_error('Enter your Garmin email and password.', None)
            (self.email if not email else self.password).grab_focus()
            return
        self.hide_error()
        self.last_action = 'password'
        self.mode = 'password'
        self._busy()
        self.engine.call('login-password', {'email': email, 'password': password, 'region': self.region_key},
                         self._password_result)

    def submit_mfa(self) -> None:
        code = self.code.get_text().strip()
        if not code:
            self.show_error('Enter the verification code.', None)
            self.code.grab_focus()
            return
        self.hide_error()
        self.last_action = 'mfa'
        self._busy()
        self.engine.call('login-mfa', {'challenge': self.challenge, 'code': code}, self._signed_in)

    def _busy(self) -> None:
        self.busy_label.set_text(models.SIGN_IN_BUSY)
        self._set_state('busy')

    def _password_result(self, result: Any, error: EngineError | None) -> None:
        if error is None and isinstance(result, dict) and result.get('status') == 'mfa':
            self.challenge = str(result.get('challenge') or '')
            self.show_mfa(str(result.get('method') or ''))
            return
        self._signed_in(result, error)

    def show_mfa(self, method: str) -> None:
        self.mfa_method = method
        self.mfa_prompt.set_text(models.mfa_prompt(method))
        self.code.set_text('')
        self.password.set_text('')
        self._set_state('mfa')
        self.code.grab_focus()

    def show_password_form(self, email: str = '') -> None:
        self.mode = 'password'
        if email:
            self.email.set_text(email)
        self._set_state('password')

    def _signed_in(self, result: Any, error: EngineError | None) -> None:
        if error is not None:
            self.fail(error)
            return
        account = (result or {}).get('account') if isinstance(result, dict) else None
        self.challenge = None
        self.show_done(account if isinstance(account, dict) else {})
        self.view.refresh_status()

    def show_done(self, account: dict[str, Any]) -> None:
        self.account = account
        self.card.update(account)
        self.password.set_text('')
        self.code.set_text('')
        self._set_state('done')
        self.primary.grab_focus()
        self._cancel_advance()
        if self.auto_advance:
            self._advance_id = GLib.timeout_add(AUTO_ADVANCE_MS, self._auto_continue)

    def _auto_continue(self) -> bool:
        self._advance_id = 0
        if self.state == 'done' and self.view.visible_tag() == 'sign-in':
            self.view.go('permissions')
        return GLib.SOURCE_REMOVE

    def _cancel_advance(self) -> None:
        if self._advance_id:
            GLib.source_remove(self._advance_id)
            self._advance_id = 0

    def fail(self, error: EngineError) -> None:
        self.error_action = models.sign_in_error_action(error.code, self.mode)
        kind = self.error_action.kind
        if kind == 'mfa' and self.challenge:
            self._set_state('mfa')
        elif kind == 'password' or (kind == 'retry' and self.mode != 'web'):
            self._set_state('mfa' if self.last_action == 'mfa' and error.code != 'mfa_expired' and self.challenge
                            else 'password')
        else:
            self.mode = 'web'
            self._set_state('web')
        self.show_error(error.message, self.error_action.label)

    def on_error_button(self) -> None:
        self.hide_error()
        kind = self.error_action.kind
        if kind == 'web':
            self.mode = 'web'
            self._set_state('web')
            self.start_web()
        elif kind == 'password':
            self._set_state('password')
            self.password.grab_focus()
        elif kind == 'mfa':
            self._set_state('mfa')
            self.code.grab_focus()
        elif self.last_action == 'web':
            self.start_web()
        elif self.last_action == 'password':
            self.submit_password()
        elif self.last_action == 'mfa':
            self.submit_mfa()

    def on_shown(self) -> None:
        if self.state == 'password':
            self.email.grab_focus()
        elif self.state == 'mfa':
            self.code.grab_focus()
        else:
            super().on_shown()


class PermissionsPage(WizardPage):
    def __init__(self, view: 'OnboardingView'):
        super().__init__(view, 'permissions', 'Permissions', 'Continue', clamp=460)
        self.status.set_icon_name('gcm-shield-symbolic')
        self.set_header(models.PERMISSIONS_TITLE, models.PERMISSIONS_BODY)
        self.chooser = PermissionChooser()
        self.body.append(self.chooser)
        self.body.append(label(models.PERMISSIONS_NOTE, 'dim-label', wrap=True, justify=Gtk.Justification.CENTER))

    def reset(self, status: dict[str, Any] | None) -> None:
        self.chooser.set_selected(models.permission_level(status))
        self.chooser.set_locked(models.permissions_locked(status),
                                'Set by the GARMIN_MCP_PERMISSIONS environment variable.')

    def on_primary(self) -> None:
        if models.permissions_locked(self.view.status):
            self.view.go('apps')
            return
        self.hide_error()
        self.set_primary('Continue', sensitive=False)

        def done(result: Any, error: EngineError | None) -> None:
            self.set_primary('Continue')
            if error is not None:
                self.show_error(error.message)
                return
            self.view.go('apps')

        self.engine.call('set-settings', {'permissions': self.chooser.selected}, done)

    def on_error_button(self) -> None:
        self.hide_error()
        self.on_primary()


class AppsPage(WizardPage):
    def __init__(self, view: 'OnboardingView'):
        super().__init__(view, 'apps', 'Connect Apps', 'Skip for now', clamp=500)
        self.clients: list[dict[str, Any]] = []
        self.rows: dict[str, ClientRow] = {}
        self.actions = ClientActions(view.window, self._client_changed)
        self.status.set_icon_name('view-app-grid-symbolic')
        self.set_header(models.APPS_TITLE, models.APPS_BODY)
        self.loading = spinner(32)
        self.body.append(self.loading)
        self.empty = self._empty_state()
        self.body.append(self.empty)
        self.apps_group = Adw.PreferencesGroup()
        self.body.append(self.apps_group)
        self.dev_group = Adw.PreferencesGroup(title=esc(models.DEVELOPER_TOOLS_TITLE))
        self.body.append(self.dev_group)
        other = Adw.PreferencesGroup()
        self.other = OtherAppsRow()
        other.add(self.other)
        self.body.append(other)
        self.loaded = False
        self._set_lists_visible(False)

    def _empty_state(self) -> Gtk.Widget:
        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6, css_classes=['card', 'empty-card'], visible=False)
        box.append(label(models.APPS_EMPTY_TITLE, 'heading', wrap=True, justify=Gtk.Justification.CENTER))
        box.append(label(models.APPS_EMPTY_BODY, 'dim-label', wrap=True, justify=Gtk.Justification.CENTER))
        buttons = Gtk.Box(spacing=8, halign=Gtk.Align.CENTER, margin_top=10)
        get = Gtk.Button(label='Get Claude', css_classes=['suggested-action', 'pill'])
        get.connect('clicked', lambda *_: open_uri(self, GET_CLAUDE_URL))
        again = Gtk.Button(label='Check Again', css_classes=['flat', 'pill'])
        again.connect('clicked', lambda *_: self.load())
        buttons.append(get)
        buttons.append(again)
        box.append(buttons)
        return box

    def _set_lists_visible(self, visible: bool) -> None:
        tier1 = [row for row in self.rows.values() if row.view.tier == 1]
        tier2 = [row for row in self.rows.values() if row.view.tier == 2]
        self.apps_group.set_visible(visible and bool(tier1))
        self.dev_group.set_visible(visible and bool(tier2))
        self.empty.set_visible(visible and not tier1)

    def load(self) -> None:
        self.loading.set_visible(True)
        self.engine.call('clients', None, self._loaded)
        self.engine.call('manual-config', None, lambda result, error: error is None and self.other.set_config(result))

    def _loaded(self, result: Any, error: EngineError | None) -> None:
        self.loading.set_visible(False)
        if error is not None:
            self.show_error(error.message)
            return
        self.loaded = True
        self.clients = list((result or {}).get('clients') or [])
        previous = {cid: (row.just_connected, row.restarted) for cid, row in self.rows.items()}
        for row in self.rows.values():
            (self.dev_group if row.view.tier == 2 else self.apps_group).remove(row)
        self.rows.clear()
        tier1, tier2 = models.split_tiers(models.visible_clients(self.clients, 'onboarding'))
        for client in tier1 + tier2:
            row = ClientRow(client, self.actions.handle)
            state = previous.get(str(client.get('id')))
            if state:
                row.update(just_connected=state[0], restarted=state[1])
            (self.dev_group if models.client_tier(client) == 2 else self.apps_group).add(row)
            self.rows[str(client.get('id'))] = row
        self._set_lists_visible(True)
        self._update_primary()

    def _client_changed(self, client: dict[str, Any]) -> None:
        self.clients = [{**c, **client} if c.get('id') == client.get('id') else c for c in self.clients]
        self._update_primary()

    def _update_primary(self) -> None:
        text = models.continue_label(self.clients)
        self.set_primary(text, suggested=text == 'Continue')

    def on_shown(self) -> None:
        if not self.loaded:
            self.load()
        super().on_shown()

    def on_error_button(self) -> None:
        self.hide_error()
        self.load()

    def on_primary(self) -> None:
        self.view.connected_names = models.connected_names(self.clients)
        self.view.go('success')


class SuccessPage(WizardPage):
    def __init__(self, view: 'OnboardingView'):
        super().__init__(view, 'success', 'All Set', 'Done', clamp=520)
        self.status.set_icon_name('gcm-check-round-symbolic')
        self.set_header(models.SUCCESS_TITLE, models.success_body([]))
        self.body.append(label('Try asking:', 'heading'))
        self.body.append(prompt_chips(lambda text: copy_text(self, text, 'Copied. Paste it into your AI app.')))

    def on_shown(self) -> None:
        self.status.set_description(esc(models.success_body(self.view.connected_names)))
        super().on_shown()

    def on_primary(self) -> None:
        self.set_primary('Done', sensitive=False)

        def done(result: Any, error: EngineError | None) -> None:
            self.set_primary('Done')
            if error is not None:
                self.show_error(error.message)
                return
            self.window.finish_onboarding()

        self.engine.call('complete-onboarding', None, done)

    def on_error_button(self) -> None:
        self.hide_error()
        self.on_primary()


class OnboardingView(Adw.Bin):
    def __init__(self, window: Any):
        super().__init__()
        self.window = window
        self.status: dict[str, Any] | None = None
        self.connected_names: list[str] = []
        self.nav = Adw.NavigationView()
        self.welcome = WelcomePage(self)
        self.sign_in = SignInPage(self)
        self.permissions = PermissionsPage(self)
        self.apps = AppsPage(self)
        self.success = SuccessPage(self)
        self.pages = {page.get_tag(): page for page in (self.welcome, self.sign_in, self.permissions, self.apps,
                                                         self.success)}
        for page in self.pages.values():
            self.nav.add(page)
        self.set_child(self.nav)

    def begin(self, status: dict[str, Any] | None, start: str = 'welcome') -> None:
        self.status = status
        self.sign_in.reset(status)
        self.permissions.reset(status)
        self.apps.loaded = False
        self.show_page(start)

    def show_page(self, tag: str) -> None:
        """Jump to `tag` with the earlier steps underneath (so Back works)."""
        self.nav.replace([self.pages[t] for t in ORDER[: ORDER.index(tag) + 1]])

    def go(self, tag: str) -> None:
        current = self.visible_tag()
        if current == tag:
            return
        if current in ORDER and ORDER.index(tag) < ORDER.index(current):
            self.nav.pop_to_tag(tag)
        else:
            self.nav.push_by_tag(tag)

    def visible_tag(self) -> str | None:
        page = self.nav.get_visible_page()
        return page.get_tag() if page is not None else None

    def refresh_status(self) -> None:
        def done(result: Any, error: EngineError | None) -> None:
            if error is None and isinstance(result, dict):
                self.status = result
                self.window.status = result

        self.window.engine.call('status', None, done)
