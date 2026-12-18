#!/usr/bin/env bash
# Exact product source only. The proof commit and harness never enter the product build.
set -euo pipefail
base=84e6cec08d887c1e7dcd5d9935b9c0a26c203311
head=3b68d291aae4fa4ea37b96c6fa3afb4e7d1d876d
base_tree=4cd9a8422449821a0e73c5d89f2c73979e5b50c1
tree=e7fe1cb72c2ea0f98f5c376e03c40b9a68dcc9fa
patch_sha=c8c120c92914b2754c282648ba3f8853281cc70e3e7e5255c02764913650b2df
archive_sha=5c3a0cac6465432902d7494e0b985b0f525c38e91c0101fb91a6bdf0999344ad
workflow=.github/workflows/native-547-audio.yml
proof=.github/native-547-audio
test "${RUNNER_ENVIRONMENT:-}/${RUNNER_ARCH:-}/${GITHUB_ACTIONS:-}" = github-hosted/X64/true
test "${GITHUB_REPOSITORY:-}/${GITHUB_REF:-}/${GITHUB_EVENT_NAME:-}/${GITHUB_RUN_ATTEMPT:-}" = Omnividente/omp-desktop/refs/heads/dot/proof-547-audio/push/1
case "${RUNNER_OS:-}" in
  Windows) tmp="$(cygpath -u "$RUNNER_TEMP")";;
  Linux) tmp="$RUNNER_TEMP";;
  *) exit 20;;
esac
test "$(git rev-parse HEAD)" = "$GITHUB_SHA"
test "$(git show -s --format=%P HEAD)" = "$head"
git diff --exit-code HEAD -- "$workflow" "$proof"
while IFS=$'\t' read -r status path; do
  case "$status/$path" in
    "A/$workflow" | "A/$proof/admit-source.sh" | "A/$proof/check-driver.ps1" | "A/$proof/prepare-smoke.ps1" | \
    "A/$proof/OwnedWebView.cs" | "A/$proof/windows_native.py" | "A/$proof/win_job.py" | \
    "A/$proof/linux-offline.sh" | "A/$proof/linux_identity.py" | "A/$proof/probe.py" | \
    "A/$proof/native_common.py" | "A/$proof/dom.js" | "A/$proof/check_result.py" | "A/$proof/README.md") ;;
    *) exit 21;;
  esac
done < <(git diff --name-status --no-renames "$head" HEAD)
test "$(git diff --name-only --no-renames "$head" HEAD | wc -l)" = 14
test "$(git ls-remote --heads origin main | cut -f1)" = "$base"
git fetch --no-tags --depth=2 origin refs/pull/547/head
test "$(git rev-parse FETCH_HEAD)" = "$head"
test "$(git show -s --format=%P "$head")" = "$base"
test "$(git rev-parse "$base^{tree}")" = "$base_tree"
test "$(git rev-parse "$head^{tree}")" = "$tree"
scratch="$(mktemp -d "$tmp/omp547-source.XXXXXX")"
mkdir -p "$scratch/app" "$tmp/omp547-receipts"
git diff --binary --full-index --no-renames "$base" "$head" > "$scratch/source.patch"
printf '%s  %s\n' "$patch_sha" "$scratch/source.patch" | sha256sum --check
git -c tar.umask=0002 archive --format=tar "$head" > "$scratch/source.tar"
printf '%s  %s\n' "$archive_sha" "$scratch/source.tar" | sha256sum --check
tar -xf "$scratch/source.tar" -C "$scratch/app"
git ls-tree -r --name-only -z "$tree" > "$scratch/source-files.nul"
(cd "$scratch/app"; xargs -0 sha256sum < "$scratch/source-files.nul") > "$scratch/source-files.sha256"
test "$(wc -l < "$scratch/source-files.sha256")" = 576
test ! -e "$scratch/app/$proof" && test ! -e "$scratch/app/$workflow"
if [[ "$RUNNER_OS" == Windows ]]; then scratch="$(cygpath -w "$scratch")"; fi
printf 'OMP_547_SOURCE_ROOT=%s\nOMP_547_SOURCE_ARCHIVE_SHA=%s\n' "$scratch" "$archive_sha" >> "$GITHUB_ENV"
printf 'OMP_547_SOURCE_ADMITTED %s %s %s %s\n' "$head" "$tree" "$patch_sha" "$archive_sha"
