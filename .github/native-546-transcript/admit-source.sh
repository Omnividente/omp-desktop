#!/usr/bin/env bash
# Exact product source only. The proof commit and harness never enter the product build.
set -euo pipefail
base=4ec4276454a938434e3e27114276fa80e3d8c647
head=2267655e415badc74599c3d69c9ed3d13f6a712d
base_tree=ae1cb99170733fea4258e696a8d11794f3416452
tree=69dcad2ff69260baccfd1a8a6db6c15fcb7ef703
patch_sha=c8506d04babd03cde9c646e57c273b0e0f3a99703106fc4596971b556f2e20b1
archive_sha=f6e73a375b5b3af825e2846dfd717d7d4a5f3d314184e356325ea3e9f14624e8
previous=9cab2320783fd694f9ec370b127770145380f2ef
previous_tree=2cc2dc673317d2af6998ee1c6cc6fe857657c100
workflow=.github/workflows/native-546-transcript.yml
proof=.github/native-546-transcript
test "${RUNNER_ENVIRONMENT:-}/${RUNNER_ARCH:-}/${GITHUB_ACTIONS:-}" = github-hosted/X64/true
test "${GITHUB_REPOSITORY:-}/${GITHUB_REF:-}/${GITHUB_EVENT_NAME:-}/${GITHUB_RUN_ATTEMPT:-}" = Omnividente/omp-desktop/refs/heads/dot/proof-546-transcript/push/1
test "${RUNNER_OS:-}" = Windows
tmp="$(cygpath -u "$RUNNER_TEMP")"
test "$(git rev-parse HEAD)" = "$GITHUB_SHA"
test "$(git show -s --format=%P HEAD)" = "$previous"
test "$(git rev-parse "$previous^{tree}")" = "$previous_tree"
test "$(git show -s --format=%P "$previous")" = "$head"
git diff --exit-code HEAD -- "$workflow" "$proof"
while IFS=$'\t' read -r status path; do
  case "$status/$path" in
    "M/$workflow" | "M/$proof/admit-source.sh" | "M/$proof/native_common.py" | \
    "M/$proof/probe.py" | "M/$proof/win_clipboard.py" | "M/$proof/dom.js" | \
    "A/$proof/clipboard_diagnostic.py" | "A/$proof/diagnostic_controls.py" | \
    "M/$proof/README.md") ;;
    *) exit 21;;
  esac
done < <(git diff --name-status --no-renames "$previous" HEAD)
test "$(git ls-remote --heads origin main | cut -f1)" = "$base"
git fetch --no-tags --depth=2 origin refs/pull/546/head
test "$(git rev-parse FETCH_HEAD)" = "$head"
test "$(git show -s --format=%P "$head")" = "$base"
test "$(git rev-parse "$base^{tree}")" = "$base_tree"
test "$(git rev-parse "$head^{tree}")" = "$tree"
scratch="$(mktemp -d "$tmp/omp546-source.XXXXXX")"
mkdir -p "$scratch/app" "$tmp/omp546-receipts"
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
printf 'OMP_546_SOURCE_ROOT=%s\nOMP_546_SOURCE_ARCHIVE_SHA=%s\n' "$scratch" "$archive_sha" >> "$GITHUB_ENV"
printf 'OMP_546_SOURCE_ADMITTED %s %s %s %s\n' "$head" "$tree" "$patch_sha" "$archive_sha"
