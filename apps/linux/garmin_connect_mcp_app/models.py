"""View-model helpers: turn engine JSON into the exact strings and states the screens show.

Pure Python (no GTK) so the copy and the decisions are unit-tested.
"""
from __future__ import annotations

import html
import json
import re
from dataclasses import dataclass
from typing import Any, Iterable, Sequence

# ---------------------------------------------------------------------------------------------
# Copy (docs/DESKTOP_APPS.md section 1)

WELCOME_TITLE = 'Bring your Garmin data to your AI'
WELCOME_BODY = ('Ask Claude and other AI apps about your sleep, training and health — '
                'and let them build workouts and log data for you.')
WELCOME_FEATURES = (
    ('gcm-chat-symbolic', 'Answers from your real data', 'Sleep, HRV, training load, activities and more.'),
    ('gcm-watch-symbolic', 'Plans that land on your watch', 'Create and schedule workouts in Garmin Connect.'),
    ('gcm-shield-symbolic', 'Private by design', 'Runs on this computer. Your password goes only to Garmin.'),
)
FOOTNOTE = 'Unofficial app · not affiliated with Garmin'

SIGN_IN_TITLE = 'Sign in to Garmin Connect'
SIGN_IN_BODY = "You'll sign in on Garmin's own page. Two-step verification works as usual."
SIGN_IN_PASSWORD_BODY = 'Your password is sent only to Garmin and is never saved.'
SIGN_IN_BUSY = 'Finishing sign-in…'
SIGN_IN_WEB_UNAVAILABLE = ("Garmin's sign-in page can't open on this computer because its secure web view "
                           "isn't available. Sign in with your email and password instead.")

PERMISSIONS_TITLE = 'What can your AI do?'
PERMISSIONS_BODY = 'Choose how much access your AI apps get to your Garmin account.'
PERMISSIONS_NOTE = 'You can change this any time. Your AI app will still ask before it uses Garmin.'

APPS_TITLE = 'Connect your AI apps'
APPS_BODY = 'Choose where you want to use Garmin. You can add more later.'
APPS_EMPTY_TITLE = 'No AI apps found yet'
APPS_EMPTY_BODY = 'Install Claude Desktop, then come back here.'
OTHER_APPS_TITLE = 'Other apps'
OTHER_APPS_HINT = "Paste this into your app's MCP settings."
DEVELOPER_TOOLS_TITLE = 'Developer tools'

SUCCESS_TITLE = "You're all set"
TRY_ASKING = (
    'How did I sleep last night?',
    "How's my training load this week?",
    'Create a 5 × 1 km interval run for Thursday',
    'Log 500 ml of water',
)

SIGN_OUT_HEADING = 'Sign out of Garmin?'
SIGN_OUT_BODY = 'Your AI apps will lose access until you sign in again.'

CLAUDE_RESTART_HEADING = 'Restart Claude now?'
CLAUDE_RESTART_BODY = 'Claude needs to restart to load Garmin. Unsent messages in Claude may be lost.'
CLAUDE_STILL_RUNNING = 'Claude is still running. Quit Claude from its menu, then click Connect again.'

BACKGROUND_TITLE = 'Keep Garmin connected in the background'
BACKGROUND_BODY = ('Runs quietly when you log in and every hour to keep your Garmin sign-in fresh, so your AI apps '
                   'can always reach Garmin, even if you don’t use it for weeks.')
FINISH_UPDATE_TITLE = 'Restart Claude to finish updating'
FINISH_UPDATE_OTHER_TITLE = 'Restart your AI apps to finish updating'


def finish_update_body(version: str | None) -> str:
    """An AI app is still running the Garmin helper from before this update."""
    installed = f'Garmin Connect MCP {version}' if version else 'The update'
    return f'{installed} is installed, but your AI app is still using the previous version until it restarts.'


@dataclass(frozen=True)
class Permission:
    level: str
    title: str
    description: str
    recommended: bool


PERMISSIONS = (
    Permission('read', 'View only', 'Read your activities, sleep, health and training data.', False),
    Permission('write', 'View and make changes',
               'Also create and schedule workouts, log weight, water and food, and edit activities.', True),
    Permission('full', 'Full access', 'Also delete things like activities, workouts and weigh-ins.', False),
)
DEFAULT_PERMISSION = 'write'

REGIONS = (('global', 'International'), ('china', 'China'))


def permission_title(level: str) -> str:
    return next((p.title for p in PERMISSIONS if p.level == level), level)


def region_label(region: str | None) -> str:
    return dict(REGIONS).get(region or 'global', 'International')


def region_index(region: str | None) -> int:
    keys = [key for key, _ in REGIONS]
    return keys.index(region) if region in keys else 0


def region_at(index: int) -> str:
    return REGIONS[index][0] if 0 <= index < len(REGIONS) else 'global'


# ---------------------------------------------------------------------------------------------
# Account

def account_info(status: dict[str, Any] | None) -> dict[str, Any] | None:
    """`status.account.account` (name, region…) or None when signed out."""
    account = ((status or {}).get('account') or {})
    info = account.get('account')
    return info if isinstance(info, dict) else None


def account_name(account: dict[str, Any] | None) -> str:
    account = account or {}
    for key in ('fullName', 'displayName'):
        value = account.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return 'Garmin user'


def initials(name: str | None) -> str:
    words = [word for word in (name or '').replace('-', ' ').split() if word[:1].isalnum()]
    if not words:
        return 'G'
    if len(words) == 1:
        return words[0][:1].upper()
    return (words[0][:1] + words[-1][:1]).upper()


def account_subtitle(account: dict[str, Any] | None, region: str | None = None) -> str:
    return f'Garmin Connect · {region_label((account or {}).get("region") or region)}'


def signed_in_text(account: dict[str, Any] | None) -> str:
    return f'Signed in as {account_name(account)}'


def is_connected(status: dict[str, Any] | None) -> bool:
    return bool(((status or {}).get('account') or {}).get('connected'))


def needs_reauth(status: dict[str, Any] | None) -> bool:
    return bool(((status or {}).get('account') or {}).get('needsReauth'))


def reauth_reason(status: dict[str, Any] | None) -> str | None:
    reason = ((status or {}).get('account') or {}).get('reauthReason')
    return reason if isinstance(reason, str) and reason.strip() else None


def settings_of(status: dict[str, Any] | None) -> dict[str, Any]:
    settings = (status or {}).get('settings')
    return settings if isinstance(settings, dict) else {}


def account_region(status: dict[str, Any] | None) -> str:
    """The signed-in account's region, else the saved setting (for "Sign In Again")."""
    return (account_info(status) or {}).get('region') or settings_of(status).get('region') or 'global'


def onboarding_needed(status: dict[str, Any] | None) -> bool:
    """The wizard runs until onboarding is completed and while no Garmin account is saved."""
    return not is_connected(status) or not settings_of(status).get('onboardingCompleted')


def onboarding_start(status: dict[str, Any] | None) -> str:
    """Where the wizard opens: returning users skip Welcome; signed-in users go to Permissions."""
    if is_connected(status) and not needs_reauth(status):
        return 'permissions'
    return 'sign-in' if settings_of(status).get('onboardingCompleted') else 'welcome'


def permission_level(status_or_settings: dict[str, Any] | None) -> str:
    settings = status_or_settings or {}
    if 'settings' in settings:
        settings = settings_of(settings)
    level = settings.get('permissions')
    return level if level in {p.level for p in PERMISSIONS} else DEFAULT_PERMISSION


def permissions_locked(status: dict[str, Any] | None) -> bool:
    """`GARMIN_MCP_PERMISSIONS` overrides the stored choice; the UI can't change it then."""
    return 'permissions' in ((status or {}).get('overriddenSettings') or [])


# ---------------------------------------------------------------------------------------------
# Sign-in errors and MFA

def mfa_prompt(method: str | None) -> str:
    method = (method or '').lower()
    if 'mail' in method:
        label = 'email'
    elif method in {'sms', 'phone', 'text', 'voice'}:
        label = 'SMS'
    elif method in {'totp', 'app', 'authenticator'} or 'app' in method:
        label = 'app'
    else:
        return 'Enter the code Garmin sent you'
    return f'Enter the code Garmin sent you ({label})'


@dataclass(frozen=True)
class ErrorAction:
    """What the inline error's Try Again button does after a failed sign-in step."""
    kind: str      # 'retry' (repeat the last step) | 'web' (open Garmin's page) | 'password' | 'mfa'
    label: str


def sign_in_error_action(code: str | None, mode: str) -> ErrorAction:
    if code == 'captcha_required':
        return ErrorAction('web', 'Sign in with Garmin')
    if code == 'invalid_ticket':
        return ErrorAction('web', 'Try Again')
    if code == 'mfa_expired':
        return ErrorAction('password', 'Try Again')
    if code == 'invalid_mfa':
        return ErrorAction('mfa', 'Try Again')
    if code in {'invalid_credentials', 'invalid_input', 'invalid_request'}:
        return ErrorAction('password' if mode != 'web' else 'web', 'Try Again')
    return ErrorAction('retry', 'Try Again')


# ---------------------------------------------------------------------------------------------
# AI apps

@dataclass(frozen=True)
class ClientView:
    id: str
    name: str
    state: str              # 'available' | 'connected' | 'repair' | 'error'
    subtitle: str
    tone: str | None        # colours the status line: None | 'success' | 'warning' | 'error'
    action: str | None      # trailing button: 'connect' | 'repair' | None (connected → menu)
    action_label: str | None
    tier: int

    @property
    def connected(self) -> bool:
        return self.state == 'connected'


def client_tier(client: dict[str, Any]) -> int:
    try:
        return 2 if int(client.get('tier') or 1) == 2 else 1
    except (TypeError, ValueError):
        return 1


def visible_clients(clients: Iterable[dict[str, Any]], context: str = 'onboarding') -> list[dict[str, Any]]:
    """Installed apps in engine (rank) order, tier 1 before tier 2 (developer tools).

    The main window also keeps apps that are configured but no longer detected, so Garmin can be
    removed from them.
    """
    shown = [c for c in clients if c.get('installed') or (context == 'main' and c.get('configured'))]
    return sorted(shown, key=client_tier)  # stable: keeps rank order within a tier


def split_tiers(clients: Sequence[dict[str, Any]]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    return [c for c in clients if client_tier(c) == 1], [c for c in clients if client_tier(c) == 2]


def restart_text(client: dict[str, Any]) -> str:
    """Shown right after connecting: "Connected" plus the engine's restart hint (always shown), led by
    "Restart {name} to finish" when the app must be restarted."""
    name = client.get('name') or 'the app'
    hint = (client.get('restartHint') or '').strip()
    if client.get('restart') == 'required':
        lead = f'Connected · Restart {name} to finish'
        return f'{lead}. {hint}' if hint else f'{lead}.'
    return f'Connected · {hint}' if hint else 'Connected'


def client_view(client: dict[str, Any], *, just_connected: bool = False, restarted: bool = False) -> ClientView:
    cid = str(client.get('id') or '')
    name = str(client.get('name') or cid or 'AI app')
    tier = client_tier(client)
    if client.get('error'):
        return ClientView(cid, name, 'error', str(client['error']), 'error', None, None, tier)
    if client.get('configured') and not client.get('upToDate'):
        return ClientView(cid, name, 'repair', 'Needs repair — Garmin Connect MCP moved or was updated', 'warning',
                          'repair', 'Repair', tier)
    if client.get('configured'):
        if restarted:
            return ClientView(cid, name, 'connected', f'{name} reopened with Garmin connected', 'success', None, None, tier)
        if just_connected:
            tone = 'warning' if client.get('restart') == 'required' else 'success'
            return ClientView(cid, name, 'connected', restart_text(client), tone, None, None, tier)
        return ClientView(cid, name, 'connected', 'Connected', 'success', None, None, tier)
    if not client.get('installed'):
        return ClientView(cid, name, 'available', 'Not installed', None, 'connect', 'Connect', tier)
    return ClientView(cid, name, 'available', 'Not connected', None, 'connect', 'Connect', tier)


def connected_names(clients: Iterable[dict[str, Any]]) -> list[str]:
    return [str(c.get('name')) for c in clients if c.get('configured') and c.get('name')]


def join_names(names: Sequence[str]) -> str:
    names = [name for name in names if name]
    if not names:
        return ''
    if len(names) == 1:
        return names[0]
    return f'{", ".join(names[:-1])} and {names[-1]}'


def success_body(names: Sequence[str]) -> str:
    joined = join_names(names)
    if joined:
        return f'Garmin is ready in {joined}.'
    return 'Garmin is ready. Connect an AI app any time from this app.'


def continue_label(clients: Iterable[dict[str, Any]]) -> str:
    return 'Continue' if any(c.get('configured') for c in clients) else 'Skip for now'


def manual_config_text(result: dict[str, Any] | None) -> str:
    """Pretty JSON for the "Other apps" row (the `manual-config` result's `config`)."""
    config = (result or {}).get('config', result or {})
    return json.dumps(config, indent=2, ensure_ascii=False)


# ---------------------------------------------------------------------------------------------
# Account section

def test_summary(result: dict[str, Any] | None) -> str:
    result = result or {}
    latency = result.get('latencyMs')
    parts = [f'Garmin responded in {int(latency)} ms' if isinstance(latency, (int, float)) else 'Garmin responded']
    last = result.get('lastActivity')
    if isinstance(last, dict) and last.get('name'):
        distance = last.get('distanceKm')
        if isinstance(distance, (int, float)) and not isinstance(distance, bool) and distance > 0:
            parts.append(f'Last activity: {last["name"]}, {distance:.1f} km')
        else:
            parts.append(f'Last activity: {last["name"]}')
    return ' · '.join(parts)


def notes_markup(notes: str | None) -> str:
    """Release notes (CHANGELOG markdown) as Pango markup: bullets, **bold** and `code`."""
    lines = []
    for raw in (notes or '').splitlines():
        line = raw.strip()
        if not line:
            continue
        bullet = line.startswith(('- ', '* '))
        text = html.escape(line[2:] if bullet else line.lstrip('#').strip(), quote=False)
        text = re.sub(r'\*\*(.+?)\*\*', r'<b>\1</b>', text)
        text = re.sub(r'`([^`]+)`', r'<tt>\1</tt>', text)
        lines.append(f'•  {text}' if bullet else text)
    return '\n'.join(lines)


def diagnostics_text(result: Any) -> str:
    return json.dumps(result, indent=2, ensure_ascii=False, sort_keys=True)
