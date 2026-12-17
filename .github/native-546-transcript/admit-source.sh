#!/usr/bin/env bash
# Exact product source only. The proof commit and harness never enter the product build.
set -euo pipefail
base=84e6cec08d887c1e7dcd5d9935b9c0a26c203311
head=a40fb7c6cdd81894cff8f9ea1a165b554eefc658
base_tree=4cd9a8422449821a0e73c5d89f2c73979e5b50c1
tree=ba96883080e42969fea64385c1b28b6d65def092
patch_sha=c8506d04babd03cde9c646e57c273b0e0f3a99703106fc4596971b556f2e20b1
archive_sha=0410c5576eab11d4bfdee4d4b9ed5585f651fdf6b50a712e856990dbb5856fc9
previous=d180af8c7f09d929c5b68787dc0a09e1886010b8
previous_tree=470b48cb380cb847cddaf7710b36cefc127574c0
earlier_proof=a1199742c0561b4774ae76a256d2c1702f063b90
initial_proof=9cab2320783fd694f9ec370b127770145380f2ef
old_product=2267655e415badc74599c3d69c9ed3d13f6a712d
workflow=.github/workflows/native-546-transcript.yml
proof=.github/native-546-transcript
test "${RUNNER_ENVIRONMENT:-}/${RUNNER_ARCH:-}/${GITHUB_ACTIONS:-}" = github-hosted/X64/true
test "${GITHUB_REPOSITORY:-}/${GITHUB_REF:-}/${GITHUB_EVENT_NAME:-}/${GITHUB_RUN_ATTEMPT:-}" = Omnividente/omp-desktop/refs/heads/dot/proof-546-transcript/push/1
test "${RUNNER_OS:-}" = Windows
tmp="$(cygpath -u "$RUNNER_TEMP")"
test "$(git rev-parse HEAD)" = "$GITHUB_SHA"
test "$(git show -s --format=%P HEAD)" = "$previous"
test "$(git rev-parse "$previous^{tree}")" = "$previous_tree"
test "$(git show -s --format=%P "$previous")" = "$earlier_proof"
test "$(git show -s --format=%P "$earlier_proof")" = "$initial_proof"
test "$(git show -s --format=%P "$initial_proof")" = "$old_product"
git diff --exit-code HEAD -- "$workflow" "$proof"
while IFS=$'\t' read -r status path; do
  case "$status/$path" in
    "M/$workflow" | "M/$proof/admit-source.sh" | "M/$proof/clipboard_diagnostic.py" | \
    "M/$proof/diagnostic_controls.py" | "M/$proof/win_clipboard.py" | "M/$proof/README.md" | \
    "A/$proof/passive_clipboard.py" | "A/$proof/passive_controls.py" | "A/$proof/review_controls.py") ;;
    *) exit 21;;
  esac
done < <(git diff --name-status --no-renames "$previous" HEAD)
test "$(git ls-remote --heads origin main | cut -f1)" = "$base"
git fetch --no-tags --depth=2 origin refs/pull/546/head
test "$(git rev-parse FETCH_HEAD)" = "$head"
test "$(git show -s --format=%P "$head")" = "$old_product $base"
test "$(git diff --name-status "$old_product" "$head")" = "$(printf 'M\t.github/workflows/codeql.yml')"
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
