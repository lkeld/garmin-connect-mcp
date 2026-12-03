"""Garmin Connect MCP for Linux: a GTK 4 + libadwaita shell over the `garmin-connect-mcp` engine.

The app never talks to Garmin's API itself. Everything (sign-in, storage, AI-app configuration,
updates) goes through `garmin-connect-mcp app <action>` (see docs/DESKTOP_APPS.md); the only
direct Garmin contact is hosting Garmin's own sign-in page in a WebKitGTK web view.
"""

APP_ID = 'io.github.lkeld.GarminConnectMCP'
