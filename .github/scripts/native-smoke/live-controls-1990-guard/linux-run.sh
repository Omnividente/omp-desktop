#!/usr/bin/env bash
# Invoked ONLY by the new private PID1 supervisor after setpriv.
set -euo pipefail
[[ "$EUID" -gt 0 && "$RUNNER_OS" = Linux && "$RUNNER_ARCH" = X64 && "$RUNNER_ENVIRONMENT" = github-hosted ]]
[[ "$GITHUB_ACTIONS" = true && "$GITHUB_REPOSITORY" = Omnividente/omp-desktop && "$GITHUB_EVENT_NAME" = push ]]
[[ "$GITHUB_REF" = refs/heads/dot/proof-live-controls-1990-guard-w6-linux-once && "$GITHUB_RUN_ATTEMPT" = 1 ]]
[[ "$(readlink /proc/self/ns/pid)" != "$OMP_WITNESS_OUTER_PIDNS" && "$(readlink /proc/self/ns/net)" != "$OMP_WITNESS_OUTER_NETNS" ]]
[[ "$NODE_BIN" = /* && -x "$NODE_BIN" && -z "${DISPLAY:-}" ]]
umask 077
exec /usr/bin/xvfb-run -a -s '-screen 0 1680x1050x24 -nolisten tcp' /usr/bin/dbus-run-session -- /bin/bash -euc '
  /usr/bin/openbox >/dev/null 2>&1 &
  manager=$!
  finish() {
    status=$?
    trap - EXIT
    # Exact shell-owned WM job only; never signal a product process or group.
    if [[ "$(jobs -pr)" = "$manager" ]]; then
      kill -TERM %1 2>/dev/null || status=1
      code=0
      wait "$manager" || code=$?
      [[ "$code" = 0 || "$code" = 143 ]] || status=1
    else
      status=1
      wait "$manager" 2>/dev/null || true
    fi
    exit "$status"
  }
  trap finish EXIT
  "$NODE_BIN" .github/scripts/native-smoke/live-controls-1990-guard/run.mjs
'
