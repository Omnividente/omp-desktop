#!/usr/bin/env bash
# Run from the repository root on x86_64 Linux: bash .github/scripts/lint-workflows.sh
set -euo pipefail
shopt -s nullglob dotglob
workflows=(.github/workflows/*.{yml,yaml})
if ((${#workflows[@]} == 0)); then
  echo 'No GitHub workflows found.' >&2
  exit 1
fi

tools=$(mktemp -d)
trap 'rm -rf -- "$tools"' EXIT

# Verify the release archive before extracting only the requested executable.
install_tool() {
  local asset=$1 digest=$2 member=$3
  curl --proto '=https' --fail --silent --show-error --location --retry 3 \
    "https://github.com/$asset" -o "$tools/archive.tar.gz"
  printf '%s  %s\n' "$digest" "$tools/archive.tar.gz" | sha256sum --check
  tar -xzf "$tools/archive.tar.gz" -O "$member" > "$tools/${member##*/}"
  chmod 700 "$tools/${member##*/}"
}

install_tool rhysd/actionlint/releases/download/v1.7.12/actionlint_1.7.12_linux_amd64.tar.gz \
  8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8 actionlint
install_tool koalaman/shellcheck/releases/download/v0.12.0/shellcheck-v0.12.0.linux.x86_64.tar.gz \
  11b3672390576d2dc9d7172d52d51a90f917100b07e0f840a1a96bcc6bc9294e shellcheck-v0.12.0/shellcheck
install_tool zizmorcore/zizmor/releases/download/v1.33.1/zizmor-x86_64-unknown-linux-gnu.tar.gz \
  3e6a301c7a820a2501915f5a9de8c0486da82bdec7965f068477538a98743d43 zizmor

# Report both sets of diagnostics even when one check fails.
status=0
"$tools/actionlint" -shellcheck "$tools/shellcheck" "${workflows[@]}" || status=1
"$tools/zizmor" --offline "${workflows[@]}" || status=1
exit "$status"
