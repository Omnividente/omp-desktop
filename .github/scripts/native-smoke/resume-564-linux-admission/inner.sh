#!/bin/bash
set -euo pipefail
umask 077
export PATH=/usr/bin:/bin LANG=C.UTF-8 LC_ALL=C.UTF-8
case "$#" in 1) ;; *) exit 78;; esac
[[ "$1" =~ ^net:\[[0-9]+\]$ ]] || exit 78
# Direct container entrypoint: require PID 1 in the private PID namespace.
[[ "$$" == 1 ]] || exit 78
root=$(mktemp -d /tmp/p564-x-XXXXXXXX)
export HOME="$root/home" XDG_RUNTIME_DIR="$root/runtime"
export DISPLAY=:93 XAUTHORITY="$root/Xauthority" DBUS_SESSION_BUS_ADDRESS="unix:path=$root/bus"
mkdir -m 700 -- "$HOME" "$XDG_RUNTIME_DIR"
touch "$XAUTHORITY"
xpid= bpid= wpid=
cleanup() {
  local r=$? p
  trap - EXIT
  for p in "$wpid" "$xpid" "$bpid"; do
    if [[ -n "$p" ]]; then kill "$p" 2>/dev/null || :; fi
  done
  for p in "$wpid" "$xpid" "$bpid"; do
    if [[ -n "$p" ]]; then wait "$p" 2>/dev/null || :; [[ ! -e "/proc/$p" ]] || r=78; fi
  done
  rm -f -- "$root/bus"
  [[ ! -S "$root/bus" && ! -S /tmp/.X11-unix/X93 && ! -e /tmp/.X93-lock ]] || r=78
  rm -rf -- "$root"
  [[ ! -e "$root" ]] || r=78
  exit "$r"
}
trap cleanup EXIT
trap 'exit 78' TERM INT
# Cookie is disposable display authentication, piped through stdin only.
python3 -I -B -c 'import secrets; print("add :93 MIT-MAGIC-COOKIE-1 "+secrets.token_hex(16))' | xauth -q -f "$XAUTHORITY" source -
dbus-daemon --session --nofork --address="$DBUS_SESSION_BUS_ADDRESS" >/dev/null 2>&1 & bpid=$!
Xvfb "$DISPLAY" -nolisten tcp -auth "$XAUTHORITY" -screen 0 1280x800x24 >/dev/null 2>&1 & xpid=$!
for ((i=0;i<80;i++)); do
  if [[ -S "$root/bus" ]] && timeout 1 xprop -root >/dev/null 2>&1; then break; fi
  kill -0 "$xpid" "$bpid" 2>/dev/null || exit 78
  sleep 0.1
done
[[ "$i" -lt 80 ]] || exit 78
openbox --sm-disable --config-file /etc/xdg/openbox/rc.xml >/dev/null 2>&1 & wpid=$!
for ((i=0;i<80;i++)); do
  if timeout 1 wmctrl -m 2>/dev/null | grep -q '^Name: Openbox$'; then break; fi
  kill -0 "$wpid" 2>/dev/null || exit 78
  sleep 0.1
done
[[ "$i" -lt 80 ]] || exit 78
/usr/bin/python3 -I -B /opt/admission/probe.py --inert-check --outer-netns "$1" \
  --display-root "$root" --xvfb-pid "$xpid" --bus-pid "$bpid"
