"""Main window after onboarding: account, AI apps, permissions, account actions and about."""
from __future__ import annotations

import logging
from typing import Any

from gi.repository import Adw, Gio, Gtk

from . import models
from .client_flow import ClientActions
from .config import APP_NAME, GET_CLAUDE_URL, HELP_URL, app_version
from .engine import EngineError
from .updates import BannerState
from .widgets import (AccountCard, ClientRow, OtherAppsRow, PermissionChooser, alert, button_row, copy_text, esc,
                      label, message, open_folder, open_uri, presentation, spinner, toast)

log = logging.getLogger(__name__)

NOTES_LINK = 'notes:'


def primary_menu() -> Gio.Menu:
    menu = Gio.Menu()
    actions = Gio.Menu()
    actions.append('Check for Updates…', 'app.check-updates')
    actions.append('Open Data Folder', 'win.open-data-folder')
    actions.append('Copy Diagnostics', 'win.copy-diagnostics')
    menu.append_section(None, actions)
    about = Gio.Menu()
    about.append('Help', 'app.help')
    about.append(f'About {APP_NAME}', 'app.about')
    menu.append_section(None, about)
    return menu


class DashboardView(Adw.Bin):
    def __init__(self, window: Any):
        super().__init__()
        self.window = window
        self.status: dict[str, Any] | None = None
        self.clients: list[dict[str, Any]] = []
        self.rows: dict[str, ClientRow] = {}
        self.banner_state: BannerState | None = None
        self.actions = ClientActions(window, self._client_changed)

        toolbar = Adw.ToolbarView()
        header = Adw.HeaderBar()
        header.set_title_widget(Adw.WindowTitle(title=APP_NAME))
        menu = Gtk.MenuButton(icon_name='open-menu-symbolic', menu_model=primary_menu(), tooltip_text='Main Menu')
        if hasattr(menu, 'set_primary'):
            menu.set_primary(True)
        header.pack_end(menu)
        toolbar.add_top_bar(header)
        # The banner sits in a plain box above the page, not in the toolbar's top bars: libadwaita
        # 1.5/1.6 allocate a wrapped (two-line) top-bar banner too little height and it covers the page.
        self.banner = Adw.Banner(revealed=False, use_markup=True)
        self.banner.connect('button-clicked', lambda *_: self.window.updates.on_banner_button())

        page = Adw.PreferencesPage(vexpand=True)
        self.page = page

        # Account card
        top = Adw.PreferencesGroup()
        self.account = AccountCard(self.window.sign_in_again)
        top.add(self.account)
        page.add(top)

        # An AI app still runs the Garmin helper from before an update: it must restart to use the new one.
        self.finish_group = Adw.PreferencesGroup(visible=False)
        self.finish_row = Adw.ActionRow(title=esc(models.FINISH_UPDATE_TITLE), css_classes=['finish-update'])
        self.finish_row.add_prefix(presentation(Gtk.Image(icon_name='software-update-available-symbolic',
                                                          pixel_size=24, css_classes=['warning'])))
        self.finish_button = Gtk.Button(label='Restart Claude', valign=Gtk.Align.CENTER,
                                        css_classes=['suggested-action'])
        self.finish_button.connect('clicked', lambda *_: self.window.restart_claude_to_finish_update())
        self.finish_spinner = spinner(16)
        self.finish_spinner.set_visible(False)
        self.finish_row.add_suffix(self.finish_spinner)
        self.finish_row.add_suffix(self.finish_button)
        self.finish_group.add(self.finish_row)
        page.add(self.finish_group)

        # AI apps (tier 1) with "Other apps", then developer tools (tier 2)
        self.apps_group = Adw.PreferencesGroup(title='AI apps',
                                               description='Connected apps can use Garmin in their chats.')
        refresh = Gtk.Button(icon_name='view-refresh-symbolic', tooltip_text='Look for AI apps again',
                             css_classes=['flat'], valign=Gtk.Align.CENTER)
        refresh.connect('clicked', lambda *_: self.load_clients())
        self.apps_spinner = spinner(16)
        self.apps_spinner.set_visible(False)
        suffix = Gtk.Box(spacing=6)
        suffix.append(self.apps_spinner)
        suffix.append(refresh)
        self.apps_group.set_header_suffix(suffix)
        self.empty_row = Adw.ActionRow(title=esc(models.APPS_EMPTY_TITLE), subtitle=esc(models.APPS_EMPTY_BODY))
        get = Gtk.Button(label='Get Claude', valign=Gtk.Align.CENTER, css_classes=['suggested-action'])
        get.connect('clicked', lambda *_: open_uri(self, GET_CLAUDE_URL))
        self.empty_row.add_suffix(get)
        self.empty_row.set_visible(False)
        self.apps_group.add(self.empty_row)
        self.other = OtherAppsRow()
        self.apps_group.add(self.other)
        page.add(self.apps_group)
        self.dev_group = Adw.PreferencesGroup(title=esc(models.DEVELOPER_TOOLS_TITLE), visible=False)
        page.add(self.dev_group)

        # Permissions
        self.permissions = PermissionChooser(
            self._permission_changed, title='Permissions',
            description='Takes effect immediately. Your AI app still asks before it uses Garmin.')
        page.add(self.permissions)

        # Account actions
        account = Adw.PreferencesGroup(title='Account')
        self.test_row = Adw.ActionRow(title='Test Connection', subtitle='Check that Garmin responds', activatable=True)
        self.test_spinner = spinner(16)
        self.test_spinner.set_visible(False)
        self.test_icon = presentation(Gtk.Image(icon_name='go-next-symbolic', css_classes=['dim-label']))
        self.test_row.add_suffix(self.test_spinner)
        self.test_row.add_suffix(self.test_icon)
        self.test_row.connect('activated', lambda *_: self.run_test())
        account.add(self.test_row)
        # The background agent (systemd user timer running `garmin-connect-mcp keepalive`).
        self.background_row = Adw.SwitchRow(title=esc(models.BACKGROUND_TITLE), subtitle=esc(models.BACKGROUND_BODY),
                                            visible=False)
        self._background_silent = False
        self.background_row.connect('notify::active', self._background_toggled)
        account.add(self.background_row)
        self.sign_out_row = button_row('Sign Out', self.confirm_sign_out, destructive=True)
        account.add(self.sign_out_row)
        page.add(account)

        # About
        about = Adw.PreferencesGroup(title='About')
        self.version_row = Adw.ActionRow(title=esc(APP_NAME), subtitle=esc(f'Version {app_version()}'))
        check = Gtk.Button(label='Check for Updates…', valign=Gtk.Align.CENTER)
        check.connect('clicked', lambda *_: self.window.updates.check_now(force=True, manual=True))
        self.version_row.add_suffix(check)
        about.add(self.version_row)
        for title, icon, callback in (
            ('Open Data Folder', 'folder-open-symbolic', self.open_data_folder),
            ('Copy Diagnostics', 'edit-copy-symbolic', self.copy_diagnostics),
            ('Help', 'adw-external-link-symbolic', lambda: open_uri(self, HELP_URL)),
        ):
            row = Adw.ActionRow(title=esc(title), activatable=True)
            row.add_suffix(presentation(Gtk.Image(icon_name=icon, css_classes=['dim-label'])))
            row.connect('activated', lambda _row, cb=callback: cb())
            about.add(row)
        page.add(about)
        footer = Adw.PreferencesGroup()
        footer.add(label(f'{models.FOOTNOTE}. Works with AI apps that support MCP.', 'caption', 'dim-label',
                         wrap=True, justify=Gtk.Justification.CENTER))
        page.add(footer)

        content = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
        content.append(self.banner)
        content.append(page)
        toolbar.set_content(content)
        self.set_child(toolbar)

    # -- data -------------------------------------------------------------------------------
    def load(self, status: dict[str, Any] | None) -> None:
        self.set_status(status)
        self.load_clients()

    def set_status(self, status: dict[str, Any] | None) -> None:
        self.status = status
        self.account.update(status)
        self.permissions.set_selected(models.permission_level(status))
        self.permissions.set_locked(models.permissions_locked(status),
                                    'Set by the GARMIN_MCP_PERMISSIONS environment variable.')
        self.test_row.set_sensitive(models.is_connected(status))
        version = (status or {}).get('version') or app_version()
        self.version_row.set_subtitle(esc(f'Version {version}'))

    def load_clients(self) -> None:
        self.apps_spinner.set_visible(True)
        self.window.engine.call('clients', None, self._clients_loaded)
        self.window.engine.call('manual-config', None,
                                lambda result, error: error is None and self.other.set_config(result))

    def _clients_loaded(self, result: Any, error: EngineError | None) -> None:
        self.apps_spinner.set_visible(False)
        if error is not None:
            toast(self, error.message)
            return
        self.clients = list((result or {}).get('clients') or [])
        previous = {cid: (row.just_connected, row.restarted) for cid, row in self.rows.items()}
        for row in self.rows.values():
            (self.dev_group if row.view.tier == 2 else self.apps_group).remove(row)
        self.rows.clear()
        tier1, tier2 = models.split_tiers(models.visible_clients(self.clients, 'main'))
        # App rows go above "Other apps": take it out and add it back last.
        self.apps_group.remove(self.other)
        for client in tier1 + tier2:
            row = ClientRow(client, self.actions.handle)
            state = previous.get(str(client.get('id')))
            if state:
                row.update(just_connected=state[0], restarted=state[1])
            (self.dev_group if models.client_tier(client) == 2 else self.apps_group).add(row)
            self.rows[str(client.get('id'))] = row
        self.apps_group.add(self.other)
        self.empty_row.set_visible(not tier1)
        self.dev_group.set_visible(bool(tier2))

    def _client_changed(self, client: dict[str, Any]) -> None:
        self.clients = [{**c, **client} if c.get('id') == client.get('id') else c for c in self.clients]

    # -- permissions ------------------------------------------------------------------------
    def _permission_changed(self, level: str) -> None:
        previous = models.permission_level(self.status)

        def done(result: Any, error: EngineError | None) -> None:
            if error is not None:
                self.permissions.set_selected(previous)
                message(self.window, "Couldn't change permissions", error.message)
                return
            if isinstance(self.status, dict) and isinstance(result, dict):
                self.status = {**self.status, 'settings': result}
            toast(self, f'AI apps now have “{models.permission_title(level)}” access')

        self.window.engine.call('set-settings', {'permissions': level}, done)

    # -- account actions --------------------------------------------------------------------
    def set_background(self, available: bool, on: bool) -> None:
        self._background_silent = True
        try:
            self.background_row.set_active(on)
        finally:
            self._background_silent = False
        self.background_row.set_visible(available)

    def _background_toggled(self, row: Adw.SwitchRow, _pspec: Any) -> None:
        if not self._background_silent:
            self.window.set_background_agent(row.get_active())

    def set_finish_update(self, needed: bool, claude_running: bool = False, busy: bool = False) -> None:
        """"Restart Claude to finish updating" while an AI app still runs the pre-update helper."""
        version = (self.status or {}).get('version')
        self.finish_row.set_title(esc(models.FINISH_UPDATE_TITLE if claude_running else models.FINISH_UPDATE_OTHER_TITLE))
        self.finish_row.set_subtitle(esc(models.finish_update_body(version)))
        self.finish_button.set_visible(claude_running and not busy)
        self.finish_spinner.set_visible(busy)
        self.finish_group.set_visible(needed)

    def run_test(self) -> None:
        if self.test_spinner.get_visible():
            return
        self.test_spinner.set_visible(True)
        self.test_icon.set_visible(False)
        for name in ('tone-error', 'tone-success'):
            self.test_row.remove_css_class(name)
        self.test_row.set_subtitle('Contacting Garmin…')

        def done(result: Any, error: EngineError | None) -> None:
            self.test_spinner.set_visible(False)
            self.test_icon.set_visible(True)
            if error is not None:
                self.test_row.set_subtitle(esc(error.message))
                self.test_row.add_css_class('tone-error')
                if error.code in {'reauth_required', 'not_connected', 'invalid_grant'}:
                    self.window.refresh_status()
                return
            self.test_row.set_subtitle(esc(models.test_summary(result)))
            self.test_row.add_css_class('tone-success')

        self.window.engine.call('test', None, done)

    def confirm_sign_out(self) -> Any:
        def respond(response: str) -> None:
            if response == 'sign-out':
                self.window.sign_out()

        return alert(self.window, models.SIGN_OUT_HEADING, models.SIGN_OUT_BODY,
                     [('cancel', 'Cancel'), ('sign-out', 'Sign Out')], default='cancel', close='cancel',
                     destructive='sign-out', on_response=respond)

    def open_data_folder(self) -> None:
        path = (self.status or {}).get('dataDir')
        if path:
            open_folder(self, path)

    def copy_diagnostics(self) -> None:
        def done(result: Any, error: EngineError | None) -> None:
            if error is not None:
                toast(self, error.message)
                return
            copy_text(self, models.diagnostics_text(result), 'Diagnostics copied (no passwords or tokens)')

        self.window.engine.call('diagnostics', None, done)

    # -- updates ----------------------------------------------------------------------------
    def set_banner(self, state: BannerState | None) -> None:
        self.banner_state = state
        if state is None:
            self.banner.set_revealed(False)
            return
        title = esc(state.title)
        if state.notes and state.action in {'install', 'how'}:
            title = f'{title} · <a href="{NOTES_LINK}">What’s new</a>'
        self.banner.set_title(title)
        self.banner.set_button_label(state.button)
        self.banner.set_revealed(True)
        self._hook_banner_links()

    def _hook_banner_links(self) -> None:
        """"What's new" opens the release notes in a dialog (the banner title is markup)."""
        node = self.banner.get_first_child()
        stack = [node] if node is not None else []
        while stack:
            widget = stack.pop()
            if isinstance(widget, Gtk.Label) and not getattr(widget, '_notes_hooked', False):
                widget._notes_hooked = True  # type: ignore[attr-defined]
                widget.connect('activate-link', self._on_banner_link)
            child = widget.get_first_child()
            while child is not None:
                stack.append(child)
                child = child.get_next_sibling()

    def _on_banner_link(self, _label: Gtk.Label, uri: str) -> bool:
        if uri != NOTES_LINK:
            return False
        self.show_notes()
        return True

    def show_notes(self) -> Any:
        state = self.banner_state
        if state is None or not state.notes:
            return None
        responses = [('close', 'Close')]
        if state.action == 'install':
            responses.append(('install', 'Install Update'))
        notes = Gtk.Label(use_markup=True, wrap=True, xalign=0, yalign=0, css_classes=['release-notes'])
        notes.set_markup(models.notes_markup(state.notes))
        scroller = Gtk.ScrolledWindow(hscrollbar_policy=Gtk.PolicyType.NEVER, propagate_natural_height=True,
                                      max_content_height=320, child=notes)
        return alert(self.window, f'What’s new in {state.version}' if state.version else 'What’s new', '',
                     responses, default='install' if state.action == 'install' else 'close', close='close',
                     suggested='install' if state.action == 'install' else None, extra=scroller,
                     on_response=lambda response: response == 'install' and self.window.updates.on_banner_button())
