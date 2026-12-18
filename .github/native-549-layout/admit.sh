#!/usr/bin/env bash
set -euo pipefail
base=a832053901dfad590ee96988ace994d237424dcc
head=b39ec6a733be1700d93bc963d2ef8433a4ec1253
tree=0dcaf5f81cf7d57d41482687e20014dbb0ac622a
dir=.github/native-549-layout
wf=.github/workflows/native-549-layout.yml
[[ "$RUNNER_ENVIRONMENT/$RUNNER_ARCH/$GITHUB_ACTIONS" = github-hosted/X64/true ]]
[[ "$GITHUB_REPOSITORY/$GITHUB_REF/$GITHUB_EVENT_NAME/$GITHUB_RUN_ATTEMPT" = Omnividente/omp-desktop/refs/heads/dot/proof-549-layout/push/1 ]]
[[ "$(git rev-parse HEAD)" = "$GITHUB_SHA" && "$(git show -s --format=%P HEAD)" = "$head" ]]
[[ "$(git show -s --format=%P "$head")" = "$base" && "$(git rev-parse "$head^{tree}")" = "$tree" ]]
[[ "$(git rev-parse "$base^{tree}")" = 051ca48d4c8227b357c57f481a2f5738757e1ea8 ]]
[[ "$(git diff --binary --full-index --no-renames "$base" "$head" | sha256sum | cut -d' ' -f1)" = cddcf5b41e03e87ed4837c3b565c6bd9c62f46cb78969521746f6e3b25ba24ce ]]
[[ "$(git ls-remote origin refs/pull/549/head | cut -f1)" = "$head" ]]
[[ "$(git ls-remote --heads origin main | cut -f1)" = "$base" ]]
expected=$(printf "A\t%s\n" "$wf" "$dir/admit.sh" "$dir/build.mjs" "$dir/probe.tsx" "$dir/verify.mjs" "$dir/host.py" "$dir/windows.ps1" "$dir/Layout.cs" | LC_ALL=C sort)
[[ "$(git diff --name-status --no-renames "$head" HEAD | LC_ALL=C sort)" = "$expected" ]]
if [[ "$RUNNER_OS" = Windows ]];then temp=$(cygpath -u "$RUNNER_TEMP");else temp="$RUNNER_TEMP";fi
scratch=$(mktemp -d "$temp/omp549.XXXXXXXX")
mkdir "$scratch/app" "$scratch/results"
git archive --format=tar "$tree" | tar -xf - -C "$scratch/app"
printf 'SOURCE %s TREE %s, %s tracked files\n' "$head" "$tree" "$(git ls-tree -r --name-only "$tree"|wc -l)"
if [[ "$RUNNER_OS" = Windows ]];then scratch=$(cygpath -w "$scratch");fi
printf 'RATES_SCRATCH=%s\n' "$scratch" >> "$GITHUB_ENV"
