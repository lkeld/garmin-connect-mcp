"""Navigation rules for the Garmin sign-in web view (docs/DESKTOP_APPS.md section 3). Pure Python.

- Garmin's page (and the few hosts it needs, from `sso-config.allowedHosts`) loads in the window.
- A navigation to `serviceUrl?ticket=ST-…` is the fallback sign-in signal: cancel it, use the ticket.
- Links to anything else (help, privacy, "create account" elsewhere) open in the system browser.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Iterable
from urllib.parse import parse_qs, urlsplit

TICKET_PATTERN = re.compile(r'^ST-[A-Za-z0-9._-]{4,512}$')
LOOPBACK_HOSTS = {'127.0.0.1', 'localhost', '[::1]', '::1'}
INTERNAL_SCHEMES = {'about', 'data', 'blob'}
EXTERNAL_SCHEMES = {'http', 'https', 'mailto'}


@dataclass(frozen=True)
class Verdict:
    kind: str                 # 'allow' | 'ticket' | 'external' | 'load-here' | 'block'
    ticket: str | None = None
    service_url: str | None = None


def valid_ticket(value: Any) -> bool:
    return isinstance(value, str) and bool(TICKET_PATTERN.match(value))


def _host(parts: Any) -> str:
    host = (parts.hostname or '').lower()
    if parts.port:
        return f'{host}:{parts.port}'
    return host


def host_allowed(uri: str, allowed_hosts: Iterable[str]) -> bool:
    """https on an allowed host; plain http only for the loopback test server (test mode)."""
    try:
        parts = urlsplit(uri)
    except ValueError:
        return False
    allowed = {h.lower() for h in allowed_hosts}
    if parts.scheme == 'https':
        return _host(parts) in allowed or (parts.hostname or '').lower() in allowed
    if parts.scheme == 'http':
        return _host(parts) in allowed and (parts.hostname or '').lower() in LOOPBACK_HOSTS
    return False


def ticket_from(uri: str, service_url: str, parameter: str = 'ticket') -> str | None:
    """The service ticket when `uri` is `serviceUrl?ticket=…` (scheme, host and path must match)."""
    try:
        target, service = urlsplit(uri), urlsplit(service_url)
    except ValueError:
        return None
    if not service.scheme or (target.scheme, _host(target), target.path.rstrip('/')) != (
            service.scheme, _host(service), service.path.rstrip('/')):
        return None
    values = parse_qs(target.query).get(parameter) or []
    ticket = values[0] if values else None
    return ticket if valid_ticket(ticket) else None


def classify(uri: str, *, allowed_hosts: Iterable[str], service_url: str, ticket_parameter: str = 'ticket',
             user_initiated: bool = False, new_window: bool = False) -> Verdict:
    """Decide what to do with a navigation the web view is about to perform."""
    allowed_hosts = list(allowed_hosts)
    try:
        scheme = urlsplit(uri).scheme.lower()
    except ValueError:
        return Verdict('block')
    ticket = ticket_from(uri, service_url, ticket_parameter) if service_url else None
    if ticket:
        return Verdict('ticket', ticket, service_url)
    if scheme in INTERNAL_SCHEMES:
        return Verdict('block' if new_window else 'allow')
    if host_allowed(uri, allowed_hosts):
        return Verdict('load-here' if new_window else 'allow')
    if new_window or user_initiated:
        return Verdict('external' if scheme in EXTERNAL_SCHEMES else 'block')
    if scheme in {'http', 'https'}:
        # Not user-initiated: a redirect or a sub-frame (CAPTCHA widgets…). The main-frame guard
        # (`main_frame_allowed`) stops top-level loads that leave the allowed hosts.
        return Verdict('allow')
    return Verdict('block')


def main_frame_allowed(uri: str | None, allowed_hosts: Iterable[str]) -> bool:
    """Whether the top-level page may show `uri` inside the sign-in window."""
    if not uri:
        return True
    try:
        scheme = urlsplit(uri).scheme.lower()
    except ValueError:
        return False
    if scheme in INTERNAL_SCHEMES:
        return True
    return host_allowed(uri, allowed_hosts)


def parse_event(value: Any) -> dict[str, Any] | None:
    """Normalise a GMNEventHandler message (object, or JSON string from bridge scripts)."""
    import json

    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            return None
    if not isinstance(value, dict) or not isinstance(value.get('eventType'), str):
        return None
    data = value.get('data')
    return {**value, 'data': data if isinstance(data, dict) else {}}


def communication_of(event: dict[str, Any]) -> tuple[str, str] | None:
    """(message, button label) for a COMMUNICATION event."""
    communication = (event.get('data') or {}).get('communication')
    if not isinstance(communication, dict):
        return None
    message = str(communication.get('message') or '').strip()
    if not message:
        return None
    return message, str(communication.get('confirmationText') or '').strip() or 'OK'
