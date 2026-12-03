"""Built-in sample data for `--screenshot` (renders every screen without an engine or network)."""
from __future__ import annotations

import copy
from typing import Any

from .engine import EngineError, glib_dispatch

ACCOUNT = {'fullName': 'Alex Rivera', 'displayName': 'alexruns', 'profileImageUrl': None, 'region': 'global'}

SETTINGS = {'version': 1, 'permissions': 'write', 'region': 'global', 'secretStore': 'secret-service',
            'maxResponseChars': 40000, 'rawApi': False, 'downloadsDir': None, 'onboardingCompleted': True}

ENGINE_PATH = '/usr/lib/garmin-connect-mcp/garmin-connect-mcp'


def _client(cid: str, name: str, *, tier: int = 1, installed: bool = True, configured: bool = False,
            up_to_date: bool | None = None, restart: str = 'automatic', hint: str = '', error: str | None = None) -> dict[str, Any]:
    return {'id': cid, 'name': name, 'tier': tier, 'installed': installed, 'configured': configured,
            'upToDate': configured if up_to_date is None else up_to_date, 'serverName': 'garmin' if configured else None,
            'configPath': f'/home/alex/.config/{cid}/config.json', 'restart': restart, 'restartHint': hint, 'error': error}


def clients(scenario: str) -> list[dict[str, Any]]:
    if scenario == 'no-apps':
        return [_client('claude-desktop', 'Claude Desktop', installed=False, restart='required')]
    onboarding = scenario in {'new', 'onboarding'}
    return [
        _client('claude-desktop', 'Claude Desktop', configured=not onboarding, restart='required',
                hint='Quit Claude completely (closing the window is not enough) and open it again.'),
        _client('chatgpt-codex', 'ChatGPT & Codex', restart='required',
                hint='In ChatGPT open Settings → MCP servers and press Restart (or start a new Codex session). '
                     'Use Codex or Work mode for local tools.'),
        _client('claude-code', 'Claude Code', configured=not onboarding, restart='session',
                hint='Start a new Claude Code session to load Garmin.'),
        _client('vscode', 'VS Code (GitHub Copilot)', configured=not onboarding, up_to_date=onboarding,
                hint='Start a new Copilot chat; Garmin starts automatically when needed.'),
        _client('cursor', 'Cursor', hint='Cursor picks up the change; check Settings → MCP if Garmin is switched off.'),
        _client('zed', 'Zed', installed=not onboarding, hint='Zed reloads its settings automatically.',
                error=None if onboarding else 'The settings file has a syntax error (line 12); fix or remove it first'),
        _client('lm-studio', 'LM Studio', installed=False),
        _client('opencode', 'opencode', tier=2, restart='session', hint='Restart opencode (or run `opencode reload`).'),
        _client('gemini-cli', 'Gemini CLI', tier=2, installed=False, restart='session'),
    ]


class SampleEngine:
    """Answers engine actions with canned data on the main loop, like EngineClient.call()."""

    available = True
    sample = True
    path = ENGINE_PATH

    def __init__(self, scenario: str = 'connected', dispatch: Any = None):
        # scenarios: new | connected | update | finish-update | reauth | no-apps
        self.scenario = scenario
        self._dispatch = dispatch or glib_dispatch
        self.settings = copy.deepcopy(SETTINGS)
        if scenario in {'new', 'no-apps'}:
            self.settings['onboardingCompleted'] = False
        self.clients = clients(scenario)
        self.connected = scenario not in {'new', 'no-apps'}
        # Background agent (available, on), helpers left over from before an update, Claude running.
        self.extras = {'background': (True, True), 'stale': scenario == 'finish-update',
                       'claude': scenario == 'finish-update'}

    def status(self) -> dict[str, Any]:
        reauth = self.scenario == 'reauth'
        return {
            'app': 'Garmin Connect MCP', 'version': '1.0.0', 'platform': 'linux', 'arch': 'x64',
            'dataDir': '/home/alex/.config/garmin-connect-mcp',
            'engine': {'command': self.path, 'args': ['serve']},
            'account': {
                'connected': self.connected, 'needsReauth': reauth,
                'reauthReason': 'Your Garmin sign-in has expired. Sign in again to keep your AI apps working.' if reauth else None,
                'account': copy.deepcopy(ACCOUNT) if self.connected else None,
                'secretStore': 'secret-service',
            },
            'settings': copy.deepcopy(self.settings), 'overriddenSettings': [],
        }

    def update_check(self) -> dict[str, Any]:
        available = self.scenario == 'update'
        return {'currentVersion': '1.0.0', 'latestVersion': '1.1.0' if available else '1.0.0', 'available': available,
                'installKind': 'deb', 'releasedAt': '2026-12-01T00:00:00Z',
                'notes': ('- Sign in faster with Garmin\'s page\n- Connect Zed and Goose\n- Fixes for VS Code setup'
                          if available else None),
                'howToUpdate': 'Open the Garmin Connect MCP app and choose Install update.',
                'asset': {'key': 'linux-x64-deb', 'name': 'garmin-connect-mcp_1.1.0_amd64.deb'} if available else None,
                'checkedAt': '2026-12-03T00:00:00Z'}

    def run(self, action: str, payload: Any = None, timeout: float | None = None) -> Any:
        payload = payload or {}
        if action == 'status':
            return self.status()
        if action == 'clients':
            return {'clients': copy.deepcopy(self.clients), 'engine': {'command': self.path, 'args': ['serve']}}
        if action in {'connect-client', 'disconnect-client'}:
            for client in self.clients:
                if client['id'] == payload.get('id'):
                    client['configured'] = client['upToDate'] = action == 'connect-client'
                    return {**copy.deepcopy(client), 'changed': True, 'backupPath': None}
            raise EngineError('error', f'Unknown AI app "{payload.get("id")}"')
        if action == 'repair-clients':
            return {'repaired': []}
        if action == 'manual-config':
            return {'config': {'mcpServers': {'garmin': {'command': self.path, 'args': ['serve']}}}}
        if action in {'set-settings', 'complete-onboarding'}:
            self.settings.update(payload if action == 'set-settings' else {'onboardingCompleted': True})
            return copy.deepcopy(self.settings)
        if action == 'settings':
            return copy.deepcopy(self.settings)
        if action == 'test':
            return {'ok': True, 'latencyMs': 182, 'name': 'Alex Rivera',
                    'today': {'date': '2026-12-03', 'steps': 8421, 'restingHeartRate': 52},
                    'lastActivity': {'name': 'Morning Run', 'type': 'running', 'distanceKm': 10.01,
                                     'start': '2026-12-02 06:01:00'}}
        if action == 'check-update':
            return self.update_check()
        if action == 'download-update':
            return {'path': '/home/alex/.config/garmin-connect-mcp/updates/garmin-connect-mcp_1.1.0_amd64.deb',
                    'version': '1.1.0', 'asset': 'linux-x64-deb', 'verified': True}
        if action == 'diagnostics':
            return {'version': '1.0.0', 'platform': 'linux x64', 'connected': self.connected}
        if action == 'login-password':
            return {'status': 'mfa', 'method': 'email', 'challenge': 'sample-challenge-0123456789'}
        if action in {'login-mfa', 'login-ticket'}:
            self.connected = True
            return {'account': copy.deepcopy(ACCOUNT)}
        if action == 'logout':
            self.connected = False
            return {'signedOut': True}
        if action == 'sso-config':
            return {'region': 'global', 'signInUrl': 'about:blank', 'serviceUrl': 'https://mobile.integration.garmin.com/gcm/ios',
                    'messageHandlerName': 'GMNEventHandler', 'allowedHosts': [], 'ticketQueryParameter': 'ticket'}
        raise EngineError('error', f'Sample engine has no answer for {action}')

    def call(self, action: str, payload: Any = None, callback: Any = None, timeout: float | None = None) -> None:
        try:
            result, error = self.run(action, payload), None
        except EngineError as exc:
            result, error = None, exc
        if callback is not None:
            self._dispatch(callback, result, error)

    def close(self) -> None:
        pass
