"""Command line: `garmin-connect-mcp-app [--screenshot DIR] [--debug] [--version]`."""
from __future__ import annotations

import argparse
import logging
import os
import sys

from . import APP_ID
from .config import APP_NAME, app_version, autotest_mode

DESCRIPTION = f'{APP_NAME}: sign in to Garmin Connect and connect Claude and other AI apps.'
EPILOG = """environment:
  GARMIN_MCP_ENGINE=<path>             use this engine binary instead of the installed one
  GARMIN_MCP_HOME=<dir>                keep all data (sign-in, settings) in <dir>
  GARMIN_MCP_UI_SCREENSHOT_DIR=<dir>   same as --screenshot <dir>
  GARMIN_MCP_UI_AUTOTEST=<mode>        drive the UI unattended for tests: signin, signin-error,
                                       password or full (see autotest.py)"""


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(prog='garmin-connect-mcp-app', description=DESCRIPTION, epilog=EPILOG,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--screenshot', metavar='DIR',
                        help='render every screen with sample data, save PNGs to DIR and exit')
    parser.add_argument('--debug', action='store_true', help='verbose logging (never includes passwords or tokens)')
    parser.add_argument('--version', action='version', version=f'%(prog)s {app_version()}')
    # macOS/Windows engines start their app with this to update silently. Linux packages need an
    # administrator password, so updates stay with the in-app banner: accept it and do nothing.
    parser.add_argument('--background-update', action='store_true', help=argparse.SUPPRESS)
    # Turn the keep-alive timer (systemd user unit) on/off without a window, as the macOS app does.
    parser.add_argument('--register-background-agent', action='store_true', help=argparse.SUPPRESS)
    parser.add_argument('--unregister-background-agent', action='store_true', help=argparse.SUPPRESS)
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(sys.argv[1:] if argv is None else argv)
    if args.background_update:
        return 0
    if args.register_background_agent or args.unregister_background_agent:
        from .background import BackgroundAgent

        agent = BackgroundAgent()
        if args.register_background_agent:
            agent.ensure_registered()
        else:
            agent.unregister()
        return 0
    debug = args.debug or bool(os.environ.get('GARMIN_MCP_APP_DEBUG'))
    logging.basicConfig(level=logging.DEBUG if debug else logging.WARNING, format='%(name)s: %(message)s')
    screenshot_dir = args.screenshot or (os.environ.get('GARMIN_MCP_UI_SCREENSHOT_DIR') or '').strip() or None
    try:
        from gi.repository import GLib

        # Before GTK starts: X11's WM_CLASS then matches the desktop file's StartupWMClass.
        GLib.set_prgname(APP_ID)
        from .application import run
    except (ImportError, ValueError) as exc:
        print(f'{APP_NAME} needs GTK 4, libadwaita and WebKitGTK 6.0 for Python (python3-gi): {exc}', file=sys.stderr)
        return 1
    return run('garmin-connect-mcp-app', screenshot_dir=os.path.abspath(screenshot_dir) if screenshot_dir else None,
               autotest=None if screenshot_dir else autotest_mode())
