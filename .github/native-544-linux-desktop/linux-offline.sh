#!/usr/bin/env bash
# Only a disposable Linux-hosted proof job may Create a network namespace. The tool inside is never root.
set -euo pipefail
test "${RUNNER_ENVIRONMENT:-}/${RUNNER_OS:-}/${RUNNER_ARCH:-}" = github-hosted/Linux/X64
test "${GITHUB_REPOSITORY:-}/${GITHUB_REF:-}/${GITHUB_EVENT_NAME:-}/${GITHUB_RUN_ATTEMPT:-}" = Omnividente/omp-desktop/refs/heads/dot/proof-544-linux-desktop/push/1
test "$(id -u)" -ne 0
test -x /usr/bin/unshare && test -x /usr/sbin/ip && test -x /usr/sbin/runuser
user="$(id -un)"
xvfb=1
if [[ "${1:-}" == --cli-only ]]; then
  shift
  xvfb=0
fi
test "$#" -gt 0
sudo -n --preserve-env=RUNNER_TEMP,RUNNER_ENVIRONMENT,RUNNER_OS,RUNNER_ARCH,GITHUB_ACTIONS,GITHUB_REPOSITORY,GITHUB_REF,GITHUB_EVENT_NAME,GITHUB_RUN_ATTEMPT \
  /usr/bin/unshare --net -- /bin/bash -euo pipefail -c '
    user="$1"; xvfb="$2"; shift 2
    /usr/sbin/ip link set dev lo up
    test "$(/usr/sbin/ip -o link show | wc -l)" = 1
    test -z "$(/usr/sbin/ip -o -4 route show default)"
    test -z "$(/usr/sbin/ip -o -6 route show default)"
    if [[ "$xvfb" == 1 ]]; then
      set -- /usr/bin/xvfb-run -a -s "-screen 0 1600x1000x24 -nolisten tcp" "$@"
    fi
    exec /usr/sbin/runuser --preserve-environment -u "$user" -- /usr/bin/env -i PATH=/usr/bin:/bin LANG=C.UTF-8 \
      HOME="$RUNNER_TEMP" TMPDIR="$RUNNER_TEMP" OMP_544_OFFLINE=1 RUNNER_TEMP="$RUNNER_TEMP" \
      RUNNER_ENVIRONMENT="$RUNNER_ENVIRONMENT" RUNNER_OS="$RUNNER_OS" RUNNER_ARCH="$RUNNER_ARCH" \
      GITHUB_ACTIONS="$GITHUB_ACTIONS" GITHUB_REPOSITORY="$GITHUB_REPOSITORY" GITHUB_REF="$GITHUB_REF" \
      GITHUB_EVENT_NAME="$GITHUB_EVENT_NAME" GITHUB_RUN_ATTEMPT="$GITHUB_RUN_ATTEMPT" \
      "$@"
  ' omp544-desktop-proof "$user" "$xvfb" "$@"
