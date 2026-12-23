#!/bin/bash
set -euo pipefail
umask 077
test "$(id -u)" = 62020
test "$(id -g)" = 62020
mode="${1:-}"
case "$mode" in pilot|native) ;; *) exit 1 ;; esac
if [[ "${2:-}" != "inside" ]]; then
  printf '%s\n' OMP588_PHASE_GUI >&2
  mkdir -m700 /tmp/private-home /tmp/user-runtime
  exec /usr/bin/xvfb-run -a -e /dev/null -s '-screen 0 1680x1050x24 -nolisten tcp' /bin/bash /case/gui.sh "$mode" inside
fi
# All sockets and HOME are new tmpfs within the isolated PID, mount and network namespaces.
printf '%s\n' OMP588_PHASE_X_READY >&2
export DBUS_SESSION_BUS_ADDRESS=unix:path=/tmp/user-runtime/session
/usr/bin/dbus-daemon --session --address="$DBUS_SESSION_BUS_ADDRESS" --fork
printf '%s\n' OMP588_PHASE_BUS_READY >&2
/usr/bin/openbox >/dev/null 2>&1 &
entry=(/case/linux-direct.mjs)
if [[ "$mode" == pilot ]]; then entry=(/case/host-admission.mjs --pilot); fi
exec /usr/bin/env -i PATH=/usr/bin:/bin HOME=/tmp/private-home TMPDIR=/tmp LANG=C.UTF-8 XDG_RUNTIME_DIR=/tmp/user-runtime \
  DISPLAY="$DISPLAY" XAUTHORITY="$XAUTHORITY" DBUS_SESSION_BUS_ADDRESS="$DBUS_SESSION_BUS_ADDRESS" \
  GITHUB_RUN_ID="$GITHUB_RUN_ID" GITHUB_SHA="$GITHUB_SHA" MAIN_NETNS="$MAIN_NETNS" /case/node "${entry[@]}"
