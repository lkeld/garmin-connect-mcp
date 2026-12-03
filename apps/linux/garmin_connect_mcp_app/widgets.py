"""Shared widgets and helpers that smooth over libadwaita versions (1.4 → 1.7+).

Text rules (checked against libadwaita): row titles/subtitles, group titles/descriptions, status
page descriptions and toasts are Pango markup, so dynamic text goes through `esc()`. Status page
titles, window titles, labels, dialogs and banners (unless `use_markup` is set) are plain text.
"""
from __future__ import annotations

import logging
from typing import Any, Callable, Iterable

import gi

gi.require_version('Gtk', '4.0')
gi.require_version('Adw', '1')
gi.require_version('Graphene', '1.0')
from gi.repository import Adw, Gdk, Gio, GLib, Graphene, Gtk, Pango  # noqa: E402

from . import models  # noqa: E402
from .config import APP_ID, repo_icon  # noqa: E402

log = logging.getLogger(__name__)


def esc(text: Any) -> str:
    """Escape dynamic text for widgets that render Pango markup (rows, groups, toasts…)."""
    return GLib.markup_escape_text(str(text if text is not None else ''))


def adw_at_least(minor: int) -> bool:
    return (Adw.get_major_version(), Adw.get_minor_version()) >= (1, minor)


def spinner(size: int = 16) -> Gtk.Widget:
    widget = Adw.Spinner() if hasattr(Adw, 'Spinner') else Gtk.Spinner(spinning=True)
    widget.set_size_request(size, size)
    widget.set_valign(Gtk.Align.CENTER)
    widget.set_halign(Gtk.Align.CENTER)
    return widget


def label(text: str = '', *classes: str, xalign: float | None = None, wrap: bool = False,
          justify: Gtk.Justification | None = None, **props: Any) -> Gtk.Label:
    widget = Gtk.Label(label=text, wrap=wrap, css_classes=list(classes), **props)
    if wrap:
        widget.set_wrap_mode(Pango.WrapMode.WORD_CHAR)
    if xalign is not None:
        widget.set_xalign(xalign)
    if justify is not None:
        widget.set_justify(justify)
    return widget


def set_accessible_label(widget: Gtk.Widget, text: str) -> None:
    widget.update_property([Gtk.AccessibleProperty.LABEL], [text])


def presentation(widget: Gtk.Widget) -> Gtk.Widget:
    """Hide a purely decorative widget from screen readers."""
    widget.set_accessible_role(Gtk.AccessibleRole.PRESENTATION)
    return widget


def announce(widget: Gtk.Widget, text: str) -> None:
    """Speak `text` through the screen reader (GTK 4.14+)."""
    if hasattr(widget, 'announce') and hasattr(Gtk, 'AccessibleAnnouncementPriority'):
        widget.announce(text, Gtk.AccessibleAnnouncementPriority.MEDIUM)


# ---------------------------------------------------------------------------------------------
# App icon, toasts, clipboard, launching

def has_icon(name: str) -> bool:
    display = Gdk.Display.get_default()
    return bool(display and Gtk.IconTheme.get_for_display(display).has_icon(name))


def app_icon_paintable() -> Gdk.Paintable | None:
    """The app icon from a source checkout when it isn't installed in the icon theme."""
    path = repo_icon(256)
    if path is None:
        return None
    try:
        return Gdk.Texture.new_from_filename(str(path))
    except GLib.Error:
        return None


def set_app_icon(status_page: Adw.StatusPage) -> None:
    if has_icon(APP_ID):
        status_page.set_icon_name(APP_ID)
        return
    paintable = app_icon_paintable()
    if paintable is not None:
        status_page.set_paintable(paintable)
    else:
        status_page.set_icon_name('avatar-default-symbolic')


def toast(widget: Gtk.Widget, text: str, timeout: int = 3) -> None:
    node: Gtk.Widget | None = widget
    while node is not None and not isinstance(node, Adw.ToastOverlay):
        node = node.get_parent()
    if node is None:
        node = getattr(widget.get_root(), 'toasts', None)
    if node is not None:
        node.add_toast(Adw.Toast(title=esc(text), timeout=timeout))
    announce(widget, text)


def copy_text(widget: Gtk.Widget, text: str, message: str | None = 'Copied to the clipboard') -> None:
    clipboard = widget.get_clipboard()
    try:
        clipboard.set_content(Gdk.ContentProvider.new_for_value(text))
    except TypeError:
        clipboard.set_content(Gdk.ContentProvider.new_for_bytes('text/plain;charset=utf-8',
                                                                GLib.Bytes.new(text.encode('utf-8'))))
    if message:
        toast(widget, message)


def _parent_window(widget: Gtk.Widget | None) -> Gtk.Window | None:
    root = widget.get_root() if widget is not None else None
    return root if isinstance(root, Gtk.Window) else None


def open_uri(widget: Gtk.Widget | None, uri: str) -> None:
    """Open a web link in the user's browser."""
    window = _parent_window(widget)

    def done(launcher: Gtk.UriLauncher, result: Gio.AsyncResult) -> None:
        try:
            launcher.launch_finish(result)
        except GLib.Error as error:
            log.info('could not open link: %s', error.message)
            if widget is not None:
                toast(widget, "Couldn't open your web browser")

    if hasattr(Gtk, 'UriLauncher'):
        Gtk.UriLauncher.new(uri).launch(window, None, done)
    else:  # GTK < 4.10
        Gtk.show_uri(window, uri, Gdk.CURRENT_TIME)


def open_folder(widget: Gtk.Widget, path: str) -> None:
    window = _parent_window(widget)
    folder = Gio.File.new_for_path(path)

    def done(launcher: Gtk.FileLauncher, result: Gio.AsyncResult) -> None:
        try:
            launcher.launch_finish(result)
        except GLib.Error as error:
            log.info('could not open folder: %s', error.message)
            toast(widget, "Couldn't open the folder")

    if hasattr(Gtk, 'FileLauncher'):
        Gtk.FileLauncher.new(folder).launch(window, None, done)
    else:
        Gtk.show_uri(window, folder.get_uri(), Gdk.CURRENT_TIME)


# ---------------------------------------------------------------------------------------------
# Dialogs

def alert(parent: Gtk.Widget, heading: str, body: str, responses: Iterable[tuple[str, str]], *,
          default: str | None = None, close: str | None = None, suggested: str | None = None,
          destructive: str | None = None, on_response: Callable[[str], None] | None = None,
          extra: Gtk.Widget | None = None) -> Any:
    """Adw.AlertDialog (1.5+) or Adw.MessageDialog. Heading and body are plain text."""
    if hasattr(Adw, 'AlertDialog'):
        dialog = Adw.AlertDialog(heading=heading, body=body)
    else:
        dialog = Adw.MessageDialog(transient_for=_parent_window(parent), modal=True, heading=heading, body=body)
    for response_id, text in responses:
        dialog.add_response(response_id, text)
    if suggested:
        dialog.set_response_appearance(suggested, Adw.ResponseAppearance.SUGGESTED)
    if destructive:
        dialog.set_response_appearance(destructive, Adw.ResponseAppearance.DESTRUCTIVE)
    if default:
        dialog.set_default_response(default)
    if close:
        dialog.set_close_response(close)
    if extra is not None:
        dialog.set_extra_child(extra)
    if on_response is not None:
        dialog.connect('response', lambda _dialog, response: on_response(response))
    if hasattr(Adw, 'AlertDialog'):
        dialog.present(parent)
    else:
        dialog.present()
    return dialog


def message(parent: Gtk.Widget, heading: str, body: str) -> Any:
    return alert(parent, heading, body, [('ok', 'OK')], default='ok', close='ok')


# ---------------------------------------------------------------------------------------------
# Rows and small building blocks

def button_row(title: str, on_activate: Callable[[], None], *, destructive: bool = False) -> Adw.PreferencesRow:
    """A full-width centred button row (Adw.ButtonRow on 1.6+, an equivalent row before)."""
    if hasattr(Adw, 'ButtonRow'):
        row = Adw.ButtonRow(title=esc(title))
        if destructive:
            row.add_css_class('destructive-action')
        row.connect('activated', lambda *_: on_activate())
        return row
    # Only Adw.PreferencesRow subclasses go inside a PreferencesGroup's boxed list.
    row = Adw.PreferencesRow(activatable=True, title=esc(title), css_classes=['button-row-compat'])
    text = label(title, 'destructive' if destructive else 'accent', halign=Gtk.Align.CENTER, hexpand=True)
    row.set_child(text)

    def attach(*_: Any) -> None:
        parent = row.get_parent()
        if isinstance(parent, Gtk.ListBox) and not getattr(row, '_compat_connected', False):
            row._compat_connected = True  # type: ignore[attr-defined]
            parent.connect('row-activated', lambda _box, activated: activated is row and on_activate())

    row.connect('notify::parent', attach)
    return row


class StepDots(Gtk.Box):
    """The 4-dot onboarding step indicator."""

    def __init__(self, current: int, total: int = 4):
        super().__init__(spacing=6, valign=Gtk.Align.CENTER, css_classes=['step-dots'],
                         accessible_role=Gtk.AccessibleRole.IMG)
        for index in range(1, total + 1):
            dot = Gtk.Box(valign=Gtk.Align.CENTER, css_classes=['step-dot'])
            if index < current:
                dot.add_css_class('done')
            elif index == current:
                dot.add_css_class('current')
            self.append(dot)
        self.set_tooltip_text(f'Step {current} of {total}')
        set_accessible_label(self, f'Step {current} of {total}')


def feature_row(icon: str, title: str, subtitle: str) -> Gtk.Widget:
    """Welcome screen row: brand-tinted icon tile, bold title, one line of explanation."""
    row = Gtk.Box(spacing=16)
    # A sized Gtk.Image centres its icon; no expanding children, so every tile stays 40 × 40.
    tile = presentation(Gtk.Image(icon_name=icon, pixel_size=20, css_classes=['feature-icon'], valign=Gtk.Align.CENTER))
    tile.set_size_request(40, 40)
    text = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=2, valign=Gtk.Align.CENTER, hexpand=True)
    text.append(label(title, 'heading', xalign=0, wrap=True))
    text.append(label(subtitle, 'dim-label', xalign=0, wrap=True))
    row.append(tile)
    row.append(text)
    return row


def brand_avatar(size: int, name: str = '') -> Adw.Avatar:
    """Initials on the brand gradient (the account is the one place the brand appears in the UI)."""
    avatar = Adw.Avatar(size=size, text=name, show_initials=True, valign=Gtk.Align.CENTER, css_classes=['brand'])
    presentation(avatar)
    return avatar


class InlineError(Gtk.Box):
    """An inline error callout with an optional Try Again button (announced to screen readers)."""

    def __init__(self, on_button: Callable[[], None] | None = None):
        super().__init__(spacing=12, css_classes=['inline-error'], visible=False,
                         accessible_role=Gtk.AccessibleRole.ALERT)
        self.append(presentation(Gtk.Image(icon_name='dialog-warning-symbolic', valign=Gtk.Align.CENTER)))
        self.text = label('', xalign=0, wrap=True, hexpand=True, valign=Gtk.Align.CENTER)
        self.append(self.text)
        self.button = Gtk.Button(valign=Gtk.Align.CENTER, css_classes=['flat'])
        self.button.connect('clicked', lambda *_: on_button and on_button())
        self.append(self.button)

    def show_message(self, text: str, button: str | None = 'Try Again') -> None:
        self.text.set_text(text)
        set_accessible_label(self, text)
        self.button.set_visible(bool(button))
        self.button.set_label(button or '')
        self.set_visible(True)
        announce(self, text)

    def clear(self) -> None:
        self.set_visible(False)


class PermissionChooser(Adw.PreferencesGroup):
    """Three radio rows: View only / View and make changes (Recommended) / Full access."""

    def __init__(self, on_changed: Callable[[str], None] | None = None, **props: Any):
        super().__init__(**props)
        self._on_changed = on_changed
        self._silent = False
        self.checks: dict[str, Gtk.CheckButton] = {}
        self.rows: dict[str, Adw.ActionRow] = {}
        leader: Gtk.CheckButton | None = None
        for permission in models.PERMISSIONS:
            row = Adw.ActionRow(title=esc(permission.title), subtitle=esc(permission.description), activatable=True,
                                css_classes=['permission-row'])
            check = Gtk.CheckButton(valign=Gtk.Align.CENTER)
            set_accessible_label(check, permission.title)
            if leader is None:
                leader = check
            else:
                check.set_group(leader)
            row.add_prefix(check)
            row.set_activatable_widget(check)
            if permission.recommended:
                row.add_suffix(label('Recommended', 'tag', valign=Gtk.Align.CENTER))
            check.connect('toggled', self._toggled, permission.level)
            self.checks[permission.level] = check
            self.rows[permission.level] = row
            self.add(row)
        self.set_selected(models.DEFAULT_PERMISSION)

    def _toggled(self, check: Gtk.CheckButton, level: str) -> None:
        for name, row in self.rows.items():
            if self.checks[name].get_active():
                row.add_css_class('selected-choice')
            else:
                row.remove_css_class('selected-choice')
        if check.get_active() and not self._silent and self._on_changed is not None:
            self._on_changed(level)

    @property
    def selected(self) -> str:
        return next((level for level, check in self.checks.items() if check.get_active()), models.DEFAULT_PERMISSION)

    def set_selected(self, level: str) -> None:
        self._silent = True
        try:
            self.checks.get(level, self.checks[models.DEFAULT_PERMISSION]).set_active(True)
        finally:
            self._silent = False

    def set_locked(self, locked: bool, reason: str | None = None) -> None:
        for row in self.rows.values():
            row.set_sensitive(not locked)
        if locked and reason:
            self.set_description(esc(reason))


# ---------------------------------------------------------------------------------------------
# AI apps

#: Desktop entries for each AI app (their icon is the app's real icon), then icon names to try.
CLIENT_DESKTOP_IDS = {
    'claude-desktop': ['claude-desktop.desktop', 'com.anthropic.claude-desktop.desktop', 'claude.desktop', 'Claude.desktop'],
    'chatgpt-codex': ['chatgpt.desktop', 'com.openai.chatgpt.desktop', 'codex.desktop'],
    'vscode': ['code.desktop', 'com.visualstudio.code.desktop', 'code-insiders.desktop', 'visual-studio-code.desktop',
               'code-oss.desktop', 'codium.desktop'],
    'cursor': ['cursor.desktop', 'co.anysphere.cursor.desktop'],
    'devin-desktop': ['devin.desktop', 'devin-desktop.desktop', 'windsurf.desktop'],
    'zed': ['dev.zed.Zed.desktop', 'zed.desktop'],
    'lm-studio': ['lm-studio.desktop', 'lmstudio.desktop'],
    'jan': ['jan.desktop', 'Jan.desktop'],
    'anythingllm': ['anythingllm-desktop.desktop', 'anythingllm.desktop'],
    'goose': ['goose.desktop', 'Goose.desktop'],
    'kiro': ['kiro.desktop'],
    'warp': ['dev.warp.Warp.desktop', 'warp-terminal.desktop', 'warp.desktop'],
}
CLIENT_ICON_NAMES = {
    'claude-desktop': ['claude-desktop', 'com.anthropic.claude-desktop', 'claude'],
    'vscode': ['com.visualstudio.code', 'vscode', 'visual-studio-code', 'code'],
    'cursor': ['cursor', 'co.anysphere.cursor'],
    'zed': ['dev.zed.Zed', 'zed'],
    'warp': ['dev.warp.Warp', 'warp-terminal'],
}
#: Command-line tools get a terminal tile when no icon is installed.
TERMINAL_CLIENTS = {'claude-code', 'gemini-cli', 'opencode', 'junie', 'kilo'}
_icon_cache: dict[str, Gio.Icon | str | None] = {}


def _desktop_icon(client_id: str) -> Gio.Icon | str | None:
    if client_id in _icon_cache:
        return _icon_cache[client_id]
    found: Gio.Icon | str | None = None
    for desktop_id in CLIENT_DESKTOP_IDS.get(client_id, []):
        try:
            info = Gio.DesktopAppInfo.new(desktop_id)
        except TypeError:  # PyGObject raises for a NULL constructor result
            info = None
        if info is not None and info.get_icon() is not None:
            found = info.get_icon()
            break
    if found is None:
        found = next((name for name in CLIENT_ICON_NAMES.get(client_id, []) if has_icon(name)), None)
    _icon_cache[client_id] = found
    return found


def client_icon(client: dict[str, Any], size: int = 32) -> Gtk.Widget:
    """The AI app's own icon when it's installed with one, else a neutral tile (initial or terminal)."""
    client_id = str(client.get('id') or '')
    icon = _desktop_icon(client_id)
    if isinstance(icon, Gio.Icon):
        return presentation(Gtk.Image(gicon=icon, pixel_size=size, valign=Gtk.Align.CENTER, css_classes=['lowres-icon']))
    if isinstance(icon, str):
        return presentation(Gtk.Image(icon_name=icon, pixel_size=size, valign=Gtk.Align.CENTER, css_classes=['lowres-icon']))
    return app_tile(size, letter=None if client_id in TERMINAL_CLIENTS else str(client.get('name') or '?')[:1],
                    icon='utilities-terminal-symbolic')


def app_tile(size: int = 32, *, letter: str | None = None, icon: str | None = None) -> Gtk.Widget:
    """A neutral rounded tile with a letter or a symbolic icon (sized widgets centre their content)."""
    if letter:
        tile: Gtk.Widget = Gtk.Label(label=letter.upper(), xalign=0.5, yalign=0.5,
                                     css_classes=['app-tile', 'app-tile-letter'])
    else:
        tile = Gtk.Image(icon_name=icon or 'application-x-executable-symbolic', pixel_size=16, css_classes=['app-tile'])
    tile.set_size_request(size, size)
    tile.set_valign(Gtk.Align.CENTER)
    tile.set_halign(Gtk.Align.CENTER)
    return presentation(tile)


class ClientRow(Adw.ActionRow):
    """An AI app: icon, name, status line, then Connect / Repair, or a check plus a menu with Disconnect."""

    def __init__(self, client: dict[str, Any], on_action: Callable[['ClientRow', str], None]):
        super().__init__(css_classes=['client-row'])
        self.client = client
        self.just_connected = False
        self.restarted = False
        self.view = models.client_view(client)
        self._on_action = on_action
        self.add_prefix(client_icon(client))

        box = Gtk.Box(spacing=6, valign=Gtk.Align.CENTER)
        self.busy = spinner(16)
        self.busy.set_visible(False)
        self.check = presentation(Gtk.Image(icon_name='gcm-check-round-symbolic', pixel_size=18,
                                            css_classes=['client-check'], valign=Gtk.Align.CENTER))
        self.button = Gtk.Button(valign=Gtk.Align.CENTER)
        self.button.connect('clicked', self._clicked)
        menu = Gio.Menu()
        menu.append('Disconnect', 'row.disconnect')
        self.menu = Gtk.MenuButton(icon_name='view-more-symbolic', menu_model=menu, valign=Gtk.Align.CENTER,
                                   css_classes=['flat'])
        actions = Gio.SimpleActionGroup()
        disconnect = Gio.SimpleAction.new('disconnect', None)
        disconnect.connect('activate', lambda *_: self._on_action(self, 'disconnect'))
        actions.add_action(disconnect)
        self.insert_action_group('row', actions)
        for widget in (self.busy, self.check, self.button, self.menu):
            box.append(widget)
        self.add_suffix(box)
        self.update(client)

    def _clicked(self, *_: Any) -> None:
        if self.view.action:
            self._on_action(self, self.view.action)

    def update(self, client: dict[str, Any] | None = None, *, just_connected: bool | None = None,
               restarted: bool | None = None) -> None:
        if client is not None:
            self.client = {**self.client, **client}
        if just_connected is not None:
            self.just_connected = just_connected
        if restarted is not None:
            self.restarted = restarted
        view = models.client_view(self.client, just_connected=self.just_connected, restarted=self.restarted)
        self.view = view
        self.set_title(esc(view.name))
        self.set_subtitle(esc(view.subtitle))
        for tone in ('success', 'warning', 'error'):
            self.remove_css_class(f'tone-{tone}')
        if view.tone:
            self.add_css_class(f'tone-{view.tone}')
        self.check.set_visible(view.connected)
        self.button.set_visible(bool(view.action))
        if view.action:
            self.button.set_label(view.action_label or '')
            set_accessible_label(self.button, f'{view.action_label} {view.name}')
        self.menu.set_visible(bool(self.client.get('configured')) and view.state != 'error')
        self.menu.set_tooltip_text(f'More options for {view.name}')
        set_accessible_label(self.menu, f'More options for {view.name}')

    def set_busy(self, busy: bool) -> None:
        self.busy.set_visible(busy)
        for widget in (self.button, self.menu):
            widget.set_sensitive(not busy)
        if busy:
            self.check.set_visible(False)
        else:
            self.check.set_visible(self.view.connected)


class OtherAppsRow(Adw.ExpanderRow):
    """Collapsed "Other apps" row with the JSON to paste into any other MCP-capable app."""

    def __init__(self) -> None:
        super().__init__(title=esc(models.OTHER_APPS_TITLE), subtitle='For apps not listed here')
        self.add_prefix(app_tile(32, icon='view-more-horizontal-symbolic'))
        inner = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12, margin_top=12, margin_bottom=12,
                        margin_start=12, margin_end=12)
        inner.append(label(models.OTHER_APPS_HINT, xalign=0, wrap=True))
        self.code = label('', 'monospace', 'code-block', xalign=0, wrap=True, selectable=True)
        self.code.set_wrap_mode(Pango.WrapMode.CHAR)  # long paths wrap anywhere
        set_accessible_label(self.code, 'Configuration to paste')
        inner.append(self.code)
        copy = Gtk.Button(halign=Gtk.Align.END)
        copy.set_child(Adw.ButtonContent(icon_name='edit-copy-symbolic', label='Copy'))
        set_accessible_label(copy, 'Copy the configuration')
        copy.connect('clicked', lambda *_: copy_text(self, self.text, 'Configuration copied'))
        inner.append(copy)
        holder = Gtk.ListBoxRow(activatable=False, selectable=False)
        holder.set_child(inner)
        self.add_row(holder)
        self.text = ''

    def set_config(self, result: dict[str, Any] | None) -> None:
        self.text = models.manual_config_text(result)
        self.code.set_text(self.text)


class SignedInCard(Gtk.Box):
    """"Signed in as {fullName}" with initials avatar and a check."""

    def __init__(self) -> None:
        super().__init__(spacing=14, css_classes=['card', 'signed-in-card'])
        self.avatar = brand_avatar(48)
        text = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=2, valign=Gtk.Align.CENTER, hexpand=True)
        self.title = label('', 'heading', xalign=0, wrap=True)
        self.subtitle = label('', 'dim-label', xalign=0, wrap=True)
        text.append(self.title)
        text.append(self.subtitle)
        check = presentation(Gtk.Image(icon_name='gcm-check-round-symbolic', pixel_size=24, css_classes=['success'],
                                       valign=Gtk.Align.CENTER))
        self.append(self.avatar)
        self.append(text)
        self.append(check)

    def update(self, account: dict[str, Any] | None) -> None:
        self.avatar.set_text(models.account_name(account))
        self.title.set_text(models.signed_in_text(account))
        self.subtitle.set_text(models.account_subtitle(account))


class AccountCard(Gtk.Box):
    """Main window: who is signed in and whether Garmin still accepts the sign-in."""

    def __init__(self, on_sign_in: Callable[[], None]):
        super().__init__(spacing=16, css_classes=['card', 'account-card'])
        self.avatar = brand_avatar(56)
        text = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=2, valign=Gtk.Align.CENTER, hexpand=True)
        self.name = label('', 'title-3', xalign=0, ellipsize=Pango.EllipsizeMode.END)
        self.detail = label('', 'dim-label', xalign=0, ellipsize=Pango.EllipsizeMode.END)
        self.state = Gtk.Box(spacing=6, margin_top=4)
        self.dot = presentation(Gtk.Box(css_classes=['status-dot'], valign=Gtk.Align.CENTER))
        self.state_label = label('', 'caption-heading', xalign=0, wrap=True)
        self.state.append(self.dot)
        self.state.append(self.state_label)
        text.append(self.name)
        text.append(self.detail)
        text.append(self.state)
        self.reason = label('', 'caption', 'dim-label', xalign=0, wrap=True, visible=False)
        text.append(self.reason)
        self.sign_in = Gtk.Button(label='Sign In Again', valign=Gtk.Align.CENTER,
                                  css_classes=['suggested-action', 'pill'], visible=False)
        self.sign_in.connect('clicked', lambda *_: on_sign_in())
        self.append(self.avatar)
        self.append(text)
        self.append(self.sign_in)

    def update(self, status: dict[str, Any] | None) -> None:
        account = models.account_info(status)
        name = models.account_name(account) if account else 'Not signed in'
        self.avatar.set_text(name)
        self.name.set_text(name)
        self.detail.set_text(models.account_subtitle(account, models.settings_of(status).get('region')))
        reauth = models.needs_reauth(status) or not models.is_connected(status)
        for widget in (self.state, self.dot):
            widget.remove_css_class('success' if reauth else 'warning')
            widget.add_css_class('warning' if reauth else 'success')
        self.state_label.set_text('Sign-in needed' if reauth else 'Connected')
        reason = models.reauth_reason(status) if reauth else None
        self.reason.set_text(reason or '')
        self.reason.set_visible(bool(reason))
        self.sign_in.set_visible(reauth)


def prompt_chips(on_copy: Callable[[str], None]) -> Gtk.Widget:
    """The four "Try asking" prompts as chips; clicking one copies it."""
    if hasattr(Adw, 'WrapBox'):
        box: Gtk.Widget = Adw.WrapBox(child_spacing=8, line_spacing=8, halign=Gtk.Align.CENTER)
        box.set_justify(Adw.JustifyMode.NONE)
        box.set_align(0.5)
        add = box.append
    else:
        box = Gtk.FlowBox(selection_mode=Gtk.SelectionMode.NONE, homogeneous=False, column_spacing=8, row_spacing=8,
                          max_children_per_line=2, min_children_per_line=1, halign=Gtk.Align.CENTER)

        def add(widget: Gtk.Widget) -> None:
            child = Gtk.FlowBoxChild(focusable=False)
            child.set_child(widget)
            box.append(child)

    for prompt in models.TRY_ASKING:
        chip = Gtk.Button(css_classes=['prompt-chip'], tooltip_text='Copy this question')
        content = Gtk.Box(spacing=8)
        content.append(presentation(Gtk.Image(icon_name='gcm-chat-symbolic', css_classes=['chip-icon'])))
        content.append(label(prompt, wrap=True, xalign=0))
        chip.set_child(content)
        set_accessible_label(chip, f'Copy “{prompt}”')
        chip.connect('clicked', lambda _button, text=prompt: on_copy(text))
        add(chip)
    return box


# ---------------------------------------------------------------------------------------------
# Rendering widgets to PNG (screenshot mode and UI autotests)

def capture_widget(widget: Gtk.Widget, path: str) -> bool:
    """Render `widget` as currently shown into a PNG at `path`."""
    width, height = widget.get_width(), widget.get_height()
    native = widget.get_native()
    if width <= 0 or height <= 0 or native is None:
        log.warning('cannot capture %s: not shown', path)
        return False
    paintable = Gtk.WidgetPaintable.new(widget)
    snapshot = Gtk.Snapshot.new()
    paintable.snapshot(snapshot, width, height)
    node = snapshot.to_node()
    if node is None:
        log.warning('cannot capture %s: nothing rendered', path)
        return False
    renderer = native.get_renderer()
    texture = renderer.render_texture(node, Graphene.Rect().init(0, 0, width, height))
    texture.save_to_png(path)
    return True


def find_descendant(widget: Gtk.Widget, kind: type, predicate: Callable[[Any], bool] | None = None) -> Any:
    child = widget.get_first_child()
    while child is not None:
        if isinstance(child, kind) and (predicate is None or predicate(child)):
            return child
        found = find_descendant(child, kind, predicate)
        if found is not None:
            return found
        child = child.get_next_sibling()
    return None
