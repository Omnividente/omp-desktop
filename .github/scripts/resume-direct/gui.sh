#!/bin/bash
set -euo pipefail
umask 077
test "$(id -u)" = 62020
test "$(id -g)" = 62020
if [[ "${1:-}" != "inside" ]]; then
  mkdir -m700 /tmp/private-home /tmp/user-runtime
  exec /usr/bin/xvfb-run -a -e /dev/null -s '-screen 0 1680x1050x24 -nolisten tcp' /bin/bash /case/gui.sh inside
fi
# All sockets and HOME are new tmpfs within the isolated PID, mount and network namespaces.
export DBUS_SESSION_BUS_ADDRESS=unix:path=/tmp/user-runtime/session
/usr/bin/dbus-daemon --session --address="$DBUS_SESSION_BUS_ADDRESS" --fork
/usr/bin/openbox >/dev/null 2>&1 &
exec /usr/bin/env -i PATH=/usr/bin:/bin HOME=/tmp/private-home TMPDIR=/tmp LANG=C.UTF-8 XDG_RUNTIME_DIR=/tmp/user-runtime \
  DISPLAY="$DISPLAY" XAUTHORITY="$XAUTHORITY" DBUS_SESSION_BUS_ADDRESS="$DBUS_SESSION_BUS_ADDRESS" \
  GITHUB_RUN_ID="$GITHUB_RUN_ID" GITHUB_SHA="$GITHUB_SHA" MAIN_NETNS="$MAIN_NETNS" /case/node /case/linux-direct.mjs
