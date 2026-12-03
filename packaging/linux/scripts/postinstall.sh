#!/bin/sh
# deb postinst / rpm %post: byte-compile the app for the system Python so it starts faster.
# Best effort: the app works without it. (Icon and desktop caches are refreshed by the package
# managers' own triggers.)
APP=/usr/lib/garmin-connect-mcp/app
if [ -x /usr/bin/python3 ] && [ -d "$APP" ]; then
  /usr/bin/python3 -I -m compileall -q -f "$APP" >/dev/null 2>&1 || true
fi
exit 0
