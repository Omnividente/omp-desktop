#!/usr/bin/env bash
# Run from the separately admitted hosted proof checkout, not a local user's machine.
set -euo pipefail
base=dd4d7a8f598909596737612f4431ed8770766dbe
head=b0153e31b99d11c2f3f8a316a08d594d6af495b4
base_tree=23e5b5ef75dae8c691393f4e16c9f7d61a61c8e6
tree=98259a349d7cc460d99614931582d0933f366bc2
patch_sha=fa85007e0f791cd072963b20e6f976a6170aaf3d966906a345a2df0fe110a477
test "${RUNNER_ENVIRONMENT:-}/${RUNNER_ARCH:-}/${GITHUB_ACTIONS:-}" = github-hosted/X64/true
test "${GITHUB_REPOSITORY:-}/${GITHUB_REF:-}/${GITHUB_EVENT_NAME:-}/${GITHUB_RUN_ATTEMPT:-}" = Omnividente/omp-desktop/refs/heads/dot/proof-541-model-resume/push/1
case "${RUNNER_OS:-}" in
  Linux) tmp="$RUNNER_TEMP";;
  Windows) tmp="$(cygpath -u "$RUNNER_TEMP")";;
  *) exit 18;;
esac
test "$(git rev-parse HEAD)" = "$GITHUB_SHA"
test "$(git ls-remote --heads origin main | cut -f1)" = "$base"
git fetch --no-tags --depth=3 origin refs/pull/542/head
test "$(git rev-parse FETCH_HEAD)" = "$head"
test "$(git show -s --format=%P "$head")" = "$base"
test "$(git rev-parse "$base^{tree}")" = "$base_tree"
test "$(git show -s --format=%P "$base")" = "75a734a2b41b06fa4285b868795459386a96d1cc"
test "$(git rev-parse "$head^{tree}")" = "$tree"
test "$(git diff --name-status --no-renames "$base" "$head")" = "$(printf 'M\tsrc-tauri/Cargo.lock\n')"
test "$(git rev-parse "$head:src-tauri/Cargo.lock")" = 33fe7fd5db72e74e8b9e8e128ebb82d3749ad614
scratch="$(mktemp -d "$tmp/omp541-source.XXXXXX")"
git diff --binary --full-index --no-renames "$base" "$head" > "$scratch/source.patch"
printf '%s  %s\n' "$patch_sha" "$scratch/source.patch" | sha256sum --check
mkdir "$scratch/app"
git archive "$tree" | tar -xf - -C "$scratch/app"
git ls-tree -r --name-only -z "$tree" > "$scratch/source-files.nul"
(cd "$scratch/app"; xargs -0 sha256sum < "$scratch/source-files.nul") > "$scratch/source-files.sha256"
test ! -e "$scratch/app/.github/native-v31" && test ! -e "$scratch/app/.github/native-model-restore"
if [[ "$RUNNER_OS" == Windows ]]; then scratch="$(cygpath -w "$scratch")"; fi
printf 'OMP_541_SOURCE_ROOT=%s\nOMP_541_APP_TREE=%s\n' "$scratch" "$tree" >> "$GITHUB_ENV"
printf 'OMP_541_SOURCE_ADMITTED %s %s %s\n' "$head" "$tree" "$patch_sha"
