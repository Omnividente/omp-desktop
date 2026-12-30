#!/usr/bin/env bash
# Held for independent review. This runs only on a disposable hosted Linux worker.
set -euo pipefail
[[ "${RUNNER_OS:-}" == Linux && "${RUNNER_ENVIRONMENT:-}" == github-hosted && "${GITHUB_ACTIONS:-}" == true && "${GITHUB_REPOSITORY:-}" == Omnividente/omp-desktop && "${GITHUB_REF:-}" == refs/heads/dot/proof-live-controls-1990-guard-once && "${GITHUB_RUN_ATTEMPT:-}" == 1 ]]
uid=$(id -u); gid=$(id -g)
[[ "$uid" -gt 0 ]]
outer=$(readlink /proc/self/ns/net)
[[ "$outer" =~ ^net:\[[0-9]+\]$ ]]
node_bin=$(command -v node)
[[ "$node_bin" == /* && -x "$node_bin" ]]
user_name=$(id -un)
# No host firewall changes. Configure only the isolated network namespace as root.
# Drop UID/GID and privileges before starting Node, X11 or the app.
sudo /usr/bin/unshare --net -- /bin/bash -euc '
  /usr/sbin/ip link set lo up
  exec /usr/bin/setpriv --reuid "$1" --regid "$2" --init-groups --no-new-privs \
    /usr/bin/env -i HOME="$3" USER="$4" LOGNAME="$4" PATH=/usr/bin:/bin NODE_BIN="$5" \
      OMP_WITNESS_OUTER_NETNS="$6" RUNNER_TEMP="$7" RUNNER_OS=Linux RUNNER_ARCH=X64 \
      RUNNER_ENVIRONMENT=github-hosted GITHUB_ACTIONS=true GITHUB_REPOSITORY=Omnividente/omp-desktop \
      GITHUB_EVENT_NAME=push GITHUB_REF=refs/heads/dot/proof-live-controls-1990-guard-once \
      GITHUB_SHA="$8" GITHUB_RUN_ID="$9" GITHUB_RUN_ATTEMPT=1 \
      /usr/bin/xvfb-run -a -s "-screen 0 1680x1050x24 -nolisten tcp" /usr/bin/dbus-run-session -- /bin/bash -euc '\''
        umask 077
        /usr/bin/openbox >/dev/null 2>&1 &
        manager=$!
        trap "kill $manager 2>/dev/null || true" EXIT
        "$NODE_BIN" .github/scripts/native-smoke/live-controls-1990-guard/run.mjs
      '\''
' -- "$uid" "$gid" "$HOME" "$user_name" "$node_bin" "$outer" "$RUNNER_TEMP" "$GITHUB_SHA" "$GITHUB_RUN_ID"
