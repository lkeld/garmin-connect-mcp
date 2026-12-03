#!/bin/sh
# deb prerm / rpm %preun: on removal (not upgrade), delete the byte-code postinstall wrote so the
# package's directories can be removed. deb passes "remove"; rpm passes 0 (1 means upgrade).
case "$1" in
  remove|purge|0)
    find /usr/lib/garmin-connect-mcp/app -type d -name __pycache__ -prune -exec rm -rf {} + 2>/dev/null || true
    ;;
esac
exit 0
