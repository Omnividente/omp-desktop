#!/usr/bin/env bash
# Intended exclusively for a single hosted proof branch.
set -euo pipefail
base=75a734a2b41b06fa4285b868795459386a96d1cc
base_tree=779a53c06006fb495f90ba00b34be0b9bb828a27
head=c2c13916eed9b19a862dd6db3dccd56c50b27c6a
head_tree=23e5b5ef75dae8c691393f4e16c9f7d61a61c8e6
prior=165d63ee0f4cf3ec937dcc0f2db83f0c70521429
prior_tree=055e83db434f4f265827d8942ccd7b6bab3684e7
patch_sha=94785bb1150ca80d8776fc1fd1265790826c650d970d04503840f330dc38652d
test "${RUNNER_ENVIRONMENT:-}/${RUNNER_ARCH:-}/${RUNNER_OS:-}/${GITHUB_ACTIONS:-}" = github-hosted/X64/Windows/true
test "${GITHUB_REPOSITORY:-}/${GITHUB_REF:-}/${GITHUB_EVENT_NAME:-}/${GITHUB_RUN_ATTEMPT:-}" = Omnividente/omp-desktop/refs/heads/dot/proof-541-webview2/push/1
test "$(git rev-parse HEAD)" = "$GITHUB_SHA"
test "$(git cat-file -p "$GITHUB_SHA" | awk 'NF==0{body=1} !body && $1=="parent"{print $2}')" = "$base"
export OMP_PROOF_PARENT="$base"
pwsh -NoLogo -NoProfile -NonInteractive -Command '
  $ErrorActionPreference="Stop"
  $p=Get-Content -LiteralPath $env:GITHUB_EVENT_PATH -Raw | ConvertFrom-Json
  if ($p.before -cne $env:OMP_PROOF_PARENT -or $p.after -cne $env:GITHUB_SHA -or
      $p.ref -cne $env:GITHUB_REF -or $p.created -ne $false -or
      $p.deleted -ne $false -or $p.forced -ne $false) {
    throw "Proof branch must already exist at the exact base and receive a direct, non-forced push"
  }
'
printf 'OMP_541_PROOF_TREE %s\n' "$(git rev-parse HEAD^{tree})"
test "$(git ls-remote --heads origin main | cut -f1)" = "$base"
git fetch --no-tags --depth=3 origin refs/pull/541/head
test "$(git rev-parse FETCH_HEAD)" = "$head"
test "$(git show -s --format=%P "$head")" = "$prior"
test "$(git show -s --format=%P "$prior")" = "$base"
test "$(git rev-parse "$base^{tree}")" = "$base_tree"
test "$(git rev-parse "$prior^{tree}")" = "$prior_tree"
test "$(git rev-parse "$head^{tree}")" = "$head_tree"
scratch="$(mktemp -d "$(cygpath -u "$RUNNER_TEMP")/omp541-geometry.XXXXXX")"
git diff --binary --full-index --no-renames "$base" "$head" > "$scratch/source.patch"
printf '%s  %s\n' "$patch_sha" "$scratch/source.patch" | sha256sum --check
for side in base candidate; do
  tree="$base_tree"; if [[ "$side" == candidate ]]; then tree="$head_tree"; fi
  mkdir "$scratch/$side"
  git archive "$tree" | tar -xf - -C "$scratch/$side"
  git ls-tree -r --name-only -z "$tree" > "$scratch/$side.files.nul"
  (cd "$scratch/$side"; xargs -0 sha256sum < "$scratch/$side.files.nul") > "$scratch/$side.files.sha256"
done
printf 'OMP_541_GEOMETRY_ROOT=%s\n' "$(cygpath -w "$scratch")" >> "$GITHUB_ENV"
printf 'OMP_541_GEOMETRY_SOURCE %s %s %s %s %s\n' "$base" "$base_tree" "$head" "$head_tree" "$patch_sha"
