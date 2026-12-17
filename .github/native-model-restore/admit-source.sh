#!/usr/bin/env bash
# Run from the separately admitted hosted proof checkout, not a local user's machine.
set -euo pipefail
base=75a734a2b41b06fa4285b868795459386a96d1cc
head=c2c13916eed9b19a862dd6db3dccd56c50b27c6a
prior=165d63ee0f4cf3ec937dcc0f2db83f0c70521429
prior_tree=055e83db434f4f265827d8942ccd7b6bab3684e7
tree=23e5b5ef75dae8c691393f4e16c9f7d61a61c8e6
patch_sha=94785bb1150ca80d8776fc1fd1265790826c650d970d04503840f330dc38652d
test "${RUNNER_ENVIRONMENT:-}/${RUNNER_ARCH:-}/${GITHUB_ACTIONS:-}" = github-hosted/X64/true
test "${GITHUB_REPOSITORY:-}/${GITHUB_REF:-}/${GITHUB_EVENT_NAME:-}/${GITHUB_RUN_ATTEMPT:-}" = Omnividente/omp-desktop/refs/heads/dot/proof-541-model-resume/push/1
case "${RUNNER_OS:-}" in
  Linux) tmp="$RUNNER_TEMP";;
  Windows) tmp="$(cygpath -u "$RUNNER_TEMP")";;
  *) exit 18;;
esac
test "$(git rev-parse HEAD)" = "$GITHUB_SHA"
test "$(git ls-remote --heads origin main | cut -f1)" = "$base"
git fetch --no-tags --depth=3 origin refs/pull/541/head
test "$(git rev-parse FETCH_HEAD)" = "$head"
test "$(git show -s --format=%P "$head")" = "$prior"
test "$(git rev-parse "$prior^{tree}")" = "$prior_tree"
test "$(git show -s --format=%P "$prior")" = "$base"
test "$(git rev-parse "$head^{tree}")" = "$tree"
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
