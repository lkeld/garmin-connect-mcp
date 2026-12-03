"""Test setup: import the app from the source tree, or from an installed copy.

`GCM_APP_PATH=/usr/lib/garmin-connect-mcp/app` tests the files a .deb/.rpm actually installed.
These tests need only Python 3.9+ (no GTK): the GTK screens are exercised by `--screenshot` and the
`GARMIN_MCP_UI_AUTOTEST` end-to-end runs in packaging/linux/test/.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

APP_PATH = os.environ.get('GCM_APP_PATH') or str(Path(__file__).resolve().parent.parent)
sys.path.insert(0, APP_PATH)
os.environ.pop('GARMIN_MCP_ENGINE', None)
